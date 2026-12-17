"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin";
import { createAdminClient, adminConfigured } from "@/lib/supabase/admin";
import { parseUuid, numField, uuidSchema } from "@/lib/validation";
import { logAdminAction } from "@/lib/audit";
import { sendRestockMails } from "@/lib/emails/restock";
import { parseOptionGroups } from "@/lib/product-options";
import { ADDON_CODES } from "@/lib/addons";
import {
  uploadProductImages,
  deleteProductImage,
} from "@/lib/storage";
import type { ActionResult } from "./types";

// 상품 입력 검증 — 음수 stock 은 재고 검증(0010)을 무력화하므로 특히 차단.
const stockSchema = z.number().int().min(0).max(1_000_000);
// 등록·수정이 공유하는 본문 필드. stock 은 등록에만 — 수정은 목록의 재고 저장
// 경로(updateStock)로 일원화한다(재입고 알림 판정이 거기 있음, #166).
const productFieldsSchema = z.object({
  name: z.string().trim().min(1).max(120),
  price: z.number().int().min(0).max(100_000_000),
  categoryId: uuidSchema.nullable(),
  // 상품 설명 — 상세 페이지에 노출된다. 비우면 null(설명 없이 렌더).
  description: z.string().trim().max(2000).nullable(),
  // 상세 스펙(소재·사이즈·주의·원산지 0035) — 비우면 null(표시 생략).
  material: z.string().trim().max(500).nullable(),
  size: z.string().trim().max(500).nullable(),
  // 주의사항은 복수 선택 " · " 조인이라 여유롭게(대표님).
  care: z.string().trim().max(1000).nullable(),
  origin: z.string().trim().max(120).nullable(),
});
const productSchema = productFieldsSchema.extend({ stock: stockSchema });

// FormData → 본문 필드 파싱(등록·수정 공용). 빈 문자열은 null 로.
function productFields(formData: FormData) {
  const text = (key: string) => String(formData.get(key) || "").trim() || null;
  return {
    name: String(formData.get("name") || "").trim(),
    price: numField(formData.get("price")),
    categoryId: String(formData.get("category_id") || "") || null,
    description: text("description"),
    material: text("material"),
    size: text("size"),
    care: text("care"),
    origin: text("origin"),
  };
}

// 커스텀 옵션(0048) — hidden `options`(JSON)를 안전 파싱. 깨진 JSON 은 빈 배열.
function optionsField(formData: FormData) {
  try {
    return parseOptionGroups(JSON.parse(String(formData.get("options") || "[]")));
  } catch {
    return [];
  }
}
// 노출 추가옵션(0048) — 체크된 코드만. 유효 코드로 정규화하고 ADDONS 순서를 따른다.
function enabledAddonsField(formData: FormData): string[] {
  const picked = new Set(formData.getAll("enabled_addons").map((c) => String(c)));
  return ADDON_CODES.filter((c) => picked.has(c));
}

// 옵션 값별 재고·가격(0058·0061) — hidden `option_stock`
// (JSON `{group, stocks:{값:수량}, prices:{값:금액|null}}`)를 안전 파싱.
// group 이 지정된 옵션 그룹(=변형 그룹)의 값마다 재고와 가격을 둔다.
//   · products.stock 은 관리 상품에선 값별 재고의 합으로 유지(대시보드·품절 판정 호환)
//   · products.price 는 값별 가격이 하나라도 있으면 그 최저가로 유지(목록 '최저가~' 표시)
// 가격 미입력(빈칸)은 null = 기본가 사용. 깨진/빈 입력은 미관리.
const EMPTY_OPT_STOCK = {
  stockOption: null,
  rows: [] as { value: string; stock: number; price: number | null }[],
  sum: 0,
  minPrice: null as number | null,
};
function optionStockField(formData: FormData): {
  stockOption: string | null;
  rows: { value: string; stock: number; price: number | null }[];
  sum: number;
  minPrice: number | null;
} {
  try {
    const raw = JSON.parse(String(formData.get("option_stock") || "null"));
    const group = typeof raw?.group === "string" ? raw.group.trim() : "";
    const stocks =
      raw?.stocks && typeof raw.stocks === "object" ? raw.stocks : null;
    if (!group || !stocks) return EMPTY_OPT_STOCK;
    const prices =
      raw?.prices && typeof raw.prices === "object" ? raw.prices : {};
    const rows: { value: string; stock: number; price: number | null }[] = [];
    for (const [value, n] of Object.entries(stocks)) {
      const v = String(value).trim().slice(0, 60);
      if (!v) continue;
      const s = Math.max(0, Math.min(1_000_000, Math.floor(Number(n) || 0)));
      // 가격은 빈칸·비수치면 null(기본가 사용). 음수·과대값은 클램프.
      const rawPrice = (prices as Record<string, unknown>)[v];
      const priceNum =
        rawPrice === null || rawPrice === undefined || String(rawPrice).trim() === ""
          ? null
          : Number(rawPrice);
      const price =
        priceNum !== null && Number.isFinite(priceNum)
          ? Math.max(0, Math.min(100_000_000, Math.floor(priceNum)))
          : null;
      rows.push({ value: v, stock: s, price });
    }
    if (rows.length === 0) return EMPTY_OPT_STOCK;
    const set = rows
      .map((r) => r.price)
      .filter((p): p is number => p !== null);
    return {
      stockOption: group.slice(0, 40),
      rows,
      sum: rows.reduce((a, r) => a + r.stock, 0),
      minPrice: set.length ? Math.min(...set) : null,
    };
  } catch {
    return EMPTY_OPT_STOCK;
  }
}

// 값별 가격 확정(0061) — 한 값이라도 가격이 들어오면 나머지 빈칸은 '입력한 기본가'로
// 못박는다. 그러지 않으면 products.price 가 최저가로 덮이면서(목록 '최저가~' 표시)
// 빈칸 값이 그 최저가로 조용히 떨어진다(기본가 25,000 · M 20,000 · L 빈칸 → L 이
// 20,000 이 돼버림). 확정 후의 최저가를 대표 가격으로 쓴다.
function resolveVariantPrices(
  rows: { value: string; stock: number; price: number | null }[],
  basePrice: number,
): {
  rows: { value: string; stock: number; price: number | null }[];
  minPrice: number | null;
} {
  if (!rows.some((r) => r.price !== null)) return { rows, minPrice: null };
  const filled = rows.map((r) => ({ ...r, price: r.price ?? basePrice }));
  return {
    rows: filled,
    minPrice: Math.min(...filled.map((r) => r.price)),
  };
}

// 개인결제(0087) 체크 2개 — 체크박스는 체크됐을 때만 "on" 이 온다. 등록·수정 공용.
function saleFlagsField(formData: FormData) {
  return {
    unlisted: formData.get("unlisted") === "on",
    coupon_excluded: formData.get("coupon_excluded") === "on",
  };
}

function imageFiles(formData: FormData): File[] {
  return formData
    .getAll("images")
    .filter((f): f is File => f instanceof File && f.size > 0);
}

function failureText(failures: { name: string; reason: string }[]): string {
  return failures.map((f) => `${f.name}(${f.reason})`).join(", ");
}

// 새 상품 등록 — useActionState 시그니처. 실패 시 폼 값 유지를 위해 결과 반환.
export async function createProduct(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireAdmin();
  if (!adminConfigured())
    return { ok: false, message: "SUPABASE_SERVICE_ROLE_KEY 미설정" };

  const parsed = productSchema.safeParse({
    ...productFields(formData),
    stock: numField(formData.get("stock")),
  });
  if (!parsed.success)
    return {
      ok: false,
      message: "상품명·가격·재고를 확인해주세요. (가격·재고는 0 이상 정수)",
    };
  const {
    name,
    price,
    stock,
    categoryId,
    description,
    material,
    size,
    care,
    origin,
  } = parsed.data;

  // 옵션 값별 재고(0058) — 관리면 products.stock 은 값별 합, stock_option 지정.
  const optStock = optionStockField(formData);
  // 값별 가격 확정(0061) — 빈칸은 입력한 기본가로 못박고, 그 최저가를 대표 가격으로.
  const variant = resolveVariantPrices(optStock.rows, price);

  const supabase = createAdminClient();
  const { data: inserted, error: insertError } = await supabase
    .from("products")
    .insert({
      name,
      // 값별 가격이 있으면 대표 가격은 최저가로 맞춘다(목록 '최저가~' 표시, 0061).
      price: variant.minPrice ?? price,
      stock: optStock.stockOption ? optStock.sum : stock,
      stock_option: optStock.stockOption,
      category_id: categoryId,
      description,
      material,
      size,
      care,
      origin,
      options: optionsField(formData),
      enabled_addons: enabledAddonsField(formData),
      ...saleFlagsField(formData),
    })
    .select("id")
    .single();
  if (insertError || !inserted)
    return { ok: false, message: `등록 실패: ${insertError?.message ?? "알 수 없는 오류"}` };

  // 값별 재고·가격 행 저장(관리 상품).
  if (optStock.stockOption && variant.rows.length) {
    await supabase.from("product_option_stock").insert(
      variant.rows.map((r) => ({
        product_id: inserted.id,
        value: r.value,
        stock: r.stock,
        price: r.price,
      })),
    );
  }

  // 이미지 업로드 → images 배열 저장. 실패는 메시지로 노출(조용히 넘기지 않음).
  const files = imageFiles(formData);
  let message = `'${name}' 등록 완료`;
  if (files.length) {
    const { urls, failures } = await uploadProductImages(inserted.id, files);
    if (urls.length) {
      await supabase
        .from("products")
        .update({ images: urls })
        .eq("id", inserted.id);
      message += ` (이미지 ${urls.length}장)`;
    }
    if (failures.length) {
      message += `. ⚠ 이미지 업로드 실패: ${failureText(failures)}. 목록에서 '이미지 추가'로 다시 시도하세요.`;
    }
  }
  await logAdminAction(user, {
    action: "product.create",
    targetTable: "products",
    targetId: inserted.id,
    meta: { name, price, stock, ...saleFlagsField(formData) },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  return { ok: true, message };
}

// 기존 상품 본문 수정 (대표님 지시 — 이미 올린 상품 글 수정). 재고는 목록의
// updateStock(재입고 알림 경로), 이미지는 목록의 추가/삭제가 담당 — 여기선 제외.
export async function updateProduct(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireAdmin();
  if (!adminConfigured())
    return { ok: false, message: "SUPABASE_SERVICE_ROLE_KEY 미설정" };

  const id = parseUuid(formData.get("id"));
  if (!id) return { ok: false, message: "잘못된 요청" };

  const parsed = productFieldsSchema.safeParse(productFields(formData));
  if (!parsed.success)
    return { ok: false, message: "상품명·가격을 확인해주세요. (가격은 0 이상 정수)" };
  const {
    name,
    price,
    categoryId,
    description,
    material,
    size,
    care,
    origin,
  } = parsed.data;

  // 옵션 값별 재고(0058) — 관리면 stock_option 지정·stock 을 합으로, 미관리면 null.
  const optStock = optionStockField(formData);
  // 값별 가격 확정(0061) — 빈칸은 입력한 기본가로 못박고, 그 최저가를 대표 가격으로.
  const variant = resolveVariantPrices(optStock.rows, price);

  const supabase = createAdminClient();
  // select 로 매칭 row 를 돌려받아 부재(동시 삭제 등)를 성공으로 오인하지 않는다.
  const { data: updated, error } = await supabase
    .from("products")
    .update({
      name,
      // 값별 가격이 있으면 대표 가격은 최저가로 맞춘다(목록 '최저가~' 표시, 0061).
      price: variant.minPrice ?? price,
      category_id: categoryId,
      description,
      material,
      size,
      care,
      origin,
      options: optionsField(formData),
      enabled_addons: enabledAddonsField(formData),
      ...saleFlagsField(formData),
      stock_option: optStock.stockOption,
      // 관리 상품이면 flat stock 을 값별 합으로 맞춘다(미관리면 기존 stock 유지 —
      // 본문 수정 폼은 flat 재고를 편집하지 않으므로 건드리지 않는다).
      ...(optStock.stockOption ? { stock: optStock.sum } : {}),
    })
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, message: `저장 실패: ${error.message}` };
  if (!updated)
    return { ok: false, message: "상품을 찾을 수 없습니다(이미 삭제되었을 수 있음)." };

  // 값별 재고·가격 행 동기화 — 관리면 교체(전량 삭제 후 재삽입), 미관리면 정리.
  await supabase.from("product_option_stock").delete().eq("product_id", id);
  if (optStock.stockOption && variant.rows.length) {
    await supabase.from("product_option_stock").insert(
      variant.rows.map((r) => ({
        product_id: id,
        value: r.value,
        stock: r.stock,
        price: r.price,
      })),
    );
  }

  await logAdminAction(user, {
    action: "product.update",
    targetTable: "products",
    targetId: id,
    meta: { name, price, category_id: categoryId, ...saleFlagsField(formData) },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  // 상세 캐시(#181) 무효화 — 목록 숨김(0087)을 바꾸면 다른 상품 상세의 '관련 상품'
  // 카드도 달라지므로 이 상품 경로만이 아니라 상세 전체를 비운다(setSameDay 와 같음).
  revalidatePath("/shop/[id]", "page");
  return { ok: true, message: "저장되었습니다." };
}

// 기존 상품에 이미지 추가 (기존 배열 뒤에 append) — useActionState 시그니처.
export async function addProductImages(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireAdmin();
  if (!adminConfigured())
    return { ok: false, message: "SUPABASE_SERVICE_ROLE_KEY 미설정" };

  const id = parseUuid(formData.get("id"));
  const files = imageFiles(formData);
  if (!id) return { ok: false, message: "잘못된 요청" };
  if (!files.length) return { ok: false, message: "파일을 먼저 선택하세요." };

  const supabase = createAdminClient();
  const { data: product } = await supabase
    .from("products")
    .select("images")
    .eq("id", id)
    .single();
  const current: string[] = Array.isArray(product?.images)
    ? (product!.images as string[])
    : [];

  const { urls, failures } = await uploadProductImages(id, files);
  if (urls.length) {
    await supabase
      .from("products")
      .update({ images: [...current, ...urls] })
      .eq("id", id);
  }
  if (urls.length)
    await logAdminAction(user, {
      action: "product.add_images",
      targetTable: "products",
      targetId: id,
      meta: { count: urls.length },
    });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  revalidatePath(`/shop/${id}`);

  if (failures.length)
    return {
      ok: urls.length > 0,
      message: `${urls.length}장 업로드, 실패: ${failureText(failures)}`,
    };
  return { ok: true, message: `이미지 ${urls.length}장 추가됨` };
}

// 이미지 순서 일괄 저장(대표님 — 드래그로 재배치). order 는 현재 이미지 URL 을
// 새 순서로 나열한 JSON 배열. 현재 이미지 집합과 정확히 일치(같은 원소·개수)할
// 때만 반영한다 — 임의 URL 주입·유실을 막는다. 첫 장이 대표(히어로·목록 썸네일).
export async function reorderProductImages(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  if (!id) return;
  let order: unknown;
  try {
    order = JSON.parse(String(formData.get("order") || "[]"));
  } catch {
    return;
  }
  if (!Array.isArray(order) || order.some((u) => typeof u !== "string")) return;
  const next = order as string[];

  const supabase = createAdminClient();
  const { data: product } = await supabase
    .from("products")
    .select("images")
    .eq("id", id)
    .single();
  const current: string[] = Array.isArray(product?.images)
    ? (product!.images as string[])
    : [];

  // 순열 검증 — 개수 같고, 정렬 후 완전히 일치해야 반영(집합 보존).
  if (
    next.length !== current.length ||
    [...next].sort().join("\u0000") !== [...current].sort().join("\u0000")
  )
    return;

  await supabase.from("products").update({ images: next }).eq("id", id);
  await logAdminAction(user, {
    action: "product.reorder_images",
    targetTable: "products",
    targetId: id,
    meta: { count: next.length },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop");
  revalidatePath(`/shop/${id}`);
}

// 상품 이미지 1개 삭제 (배열에서 제거 + 스토리지 삭제).
export async function removeProductImage(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  const url = String(formData.get("url") || "");
  if (!id || !url) return;

  const supabase = createAdminClient();
  const { data: product } = await supabase
    .from("products")
    .select("images")
    .eq("id", id)
    .single();
  const current: string[] = Array.isArray(product?.images)
    ? (product!.images as string[])
    : [];

  await supabase
    .from("products")
    .update({ images: current.filter((u) => u !== url) })
    .eq("id", id);
  await deleteProductImage(url);
  await logAdminAction(user, {
    action: "product.remove_image",
    targetTable: "products",
    targetId: id,
    meta: { url },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  revalidatePath(`/shop/${id}`);
}

// 상품 사진 여러 장 한 번에 삭제 (대표님 #678) — 사진을 통째로 바꿀 때 한 장씩
// ×를 누르는 게 번거롭다. 선택한 것만 지우거나(url 여러 개), all=true 로 전부 지운다.
// 전부 지우면 대표 사진이 없어져 목록·상세가 사진 자리(플레이스홀더)로 표시된다 —
// 새로 올릴 때까지의 정상 상태다.
export async function removeProductImages(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  if (!id) return;
  const all = String(formData.get("all")) === "true";
  const urls = formData.getAll("url").map(String).filter(Boolean);
  if (!all && urls.length === 0) return;

  const supabase = createAdminClient();
  const { data: product } = await supabase
    .from("products")
    .select("images")
    .eq("id", id)
    .single();
  const current: string[] = Array.isArray(product?.images)
    ? (product!.images as string[])
    : [];
  if (current.length === 0) return;

  // 지울 대상은 "지금 DB 에 있는 것" 기준 — 화면이 오래돼 이미 지운 url 이 와도 무시된다.
  const removing = all ? current : current.filter((u) => urls.includes(u));
  if (removing.length === 0) return;
  const next = all ? [] : current.filter((u) => !urls.includes(u));

  await supabase.from("products").update({ images: next }).eq("id", id);
  // 스토리지 파일 회수 — DB 갱신이 끝난 뒤(고아 참조보다 고아 파일이 안전).
  await Promise.all(removing.map((u) => deleteProductImage(u)));
  await logAdminAction(user, {
    action: all ? "product.remove_all_images" : "product.remove_images",
    targetTable: "products",
    targetId: id,
    meta: { count: removing.length, all },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop");
  revalidatePath(`/shop/${id}`);
}

// 상품 이미지 순서 이동 (배열 스왑) — 상세 페이지 스캐터 위치는 images 배열 순서로
// 결정되므로(첫 장=대표 히어로, 이후가 순서대로 불규칙 슬롯), 대표님이 사진 위치를
// 의도해 배치할 수 있게 한 칸씩 앞(left)/뒤(right)로 옮긴다. url 이 중복될 수 있어
// 제거와 달리 인덱스 기반으로 스왑한다.
export async function moveProductImage(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  const from = Number(formData.get("from"));
  const dir = String(formData.get("dir") || ""); // "left" | "right"
  if (!id || !Number.isInteger(from) || (dir !== "left" && dir !== "right")) return;

  const supabase = createAdminClient();
  const { data: product } = await supabase
    .from("products")
    .select("images")
    .eq("id", id)
    .single();
  const current: string[] = Array.isArray(product?.images)
    ? (product!.images as string[])
    : [];

  const to = dir === "left" ? from - 1 : from + 1;
  // 범위 밖(끝단에서 더 못 감)이면 조용히 무시.
  if (from < 0 || from >= current.length || to < 0 || to >= current.length) return;

  const next = [...current];
  [next[from], next[to]] = [next[to], next[from]];
  await supabase.from("products").update({ images: next }).eq("id", id);
  await logAdminAction(user, {
    action: "product.move_image",
    targetTable: "products",
    targetId: id,
    meta: { from, to },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop");
  revalidatePath(`/shop/${id}`);
}

// 기존 상품 이미지 1장 교체 (편집본으로) — 대표님: 이미 올린 상품 사진도 편집 가능하게.
// 클라(ImageEditor)가 크롭·회전·필터한 파일을 배열 index 위치에 덮어쓰고(순서 유지),
// 기존 스토리지 객체는 삭제한다. index 만 믿지 않고 url 을 함께 받아, 그 사이 재정렬로
// 다른 장을 덮어쓰는 사고를 막는다(현재 index 의 url 이 일치할 때만 진행).
export async function replaceProductImage(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireAdmin();
  if (!adminConfigured())
    return { ok: false, message: "SUPABASE_SERVICE_ROLE_KEY 미설정" };

  const id = parseUuid(formData.get("id"));
  const index = Number(formData.get("index"));
  const oldUrl = String(formData.get("url") || "");
  const file = formData
    .getAll("image")
    .find((f): f is File => f instanceof File && f.size > 0);
  if (!id || !Number.isInteger(index) || index < 0 || !oldUrl)
    return { ok: false, message: "잘못된 요청" };
  if (!file) return { ok: false, message: "편집된 이미지가 없습니다." };

  const supabase = createAdminClient();
  const { data: product } = await supabase
    .from("products")
    .select("images")
    .eq("id", id)
    .single();
  const current: string[] = Array.isArray(product?.images)
    ? (product!.images as string[])
    : [];
  if (index >= current.length || current[index] !== oldUrl)
    return {
      ok: false,
      message: "목록이 변경되었습니다. 새로고침 후 다시 시도하세요.",
    };

  const { urls, failures } = await uploadProductImages(id, [file]);
  if (!urls.length)
    return { ok: false, message: `교체 실패: ${failureText(failures)}` };

  const next = [...current];
  next[index] = urls[0];
  await supabase.from("products").update({ images: next }).eq("id", id);
  // 교체가 저장된 뒤에 옛 객체 삭제(먼저 지웠다가 저장 실패 시 원본 유실 방지).
  await deleteProductImage(oldUrl);
  await logAdminAction(user, {
    action: "product.replace_image",
    targetTable: "products",
    targetId: id,
    meta: { index },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop");
  revalidatePath(`/shop/${id}`);
  return { ok: true, message: "사진을 교체했습니다." };
}

// (toggleMonthly 제거 — 월간 기물이 오프라인 매장 전용으로 전환돼 온라인 지정 불필요. 대표님)

export async function updateStock(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  const parsedStock = stockSchema.safeParse(numField(formData.get("stock")));
  if (!id || !parsedStock.success) return;

  const supabase = createAdminClient();
  // 재입고 판정을 위해 이전 재고를 먼저 읽는다 (#166).
  const { data: before } = await supabase
    .from("products")
    .select("stock, stock_option")
    .eq("id", id)
    .maybeSingle<{ stock: number; stock_option: string | null }>();

  // 옵션 값별 재고 관리 상품(0058)은 목록 인라인 재고 편집을 막는다 — flat stock 은
  // 값별 합으로 자동 유지되므로, 여기서 덮어쓰면 값별 재고와 어긋난다. 값별 재고는
  // 상품 수정 폼에서 관리한다.
  if (before?.stock_option) {
    console.warn("[admin] 옵션 재고 관리 상품은 인라인 재고 편집 불가", id);
    return;
  }

  // 저장이 실패하면 감사로그·알림을 남기지 않는다(하지 않은 변경을 기록·통지하지 않도록).
  const { error: updateErr } = await supabase
    .from("products")
    .update({ stock: parsedStock.data })
    .eq("id", id);
  if (updateErr) {
    console.error("[admin] 재고 저장 실패", id, updateErr);
    return;
  }

  await logAdminAction(user, {
    action: "product.update_stock",
    targetTable: "products",
    targetId: id,
    meta: { stock: parsedStock.data },
  });

  // 품절 → 재입고로 바뀐 순간에만 구독자에게 알림(1회성). 발송 실패는 삼켜
  // 재고 저장을 되돌리지 않는다 — 메일은 부가 기능(fail-open).
  if (before?.stock === 0 && parsedStock.data > 0) {
    try {
      await sendRestockMails(id);
    } catch (e) {
      console.error("[restock] 알림 발송 실패", id, e);
    }
  }

  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  revalidatePath(`/shop/${id}`);
}

// 판매 상태 3종(대표님 — 공개/비공개/품절 버튼). 재고 수량은 건드리지 않는다.
//   · public  = is_active=true,  sold_out=false  (정상 판매)
//   · private = is_active=false, sold_out=false  (손님 화면·검색·구매 전면 차단)
//   · soldout = is_active=true,  sold_out=true   (노출은 하되 구매 불가·Out of Stock)
// 저장된 재고와 무관하게 품절 표시가 가능해, 재고 데이터를 보존한 채 판매만 잠근다.
const SALE_STATUS = {
  public: { is_active: true, sold_out: false },
  private: { is_active: false, sold_out: false },
  soldout: { is_active: true, sold_out: true },
} as const;
type SaleStatus = keyof typeof SALE_STATUS;

export async function setSaleStatus(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  const status = String(formData.get("status")) as SaleStatus;
  if (!id || !(status in SALE_STATUS)) return;

  const next = SALE_STATUS[status];
  const supabase = createAdminClient();
  await supabase.from("products").update(next).eq("id", id);
  await logAdminAction(user, {
    action: "product.set_sale_status",
    targetTable: "products",
    targetId: id,
    meta: { status, ...next },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  revalidatePath(`/shop/${id}`); // 상세 캐시(#181) 무효화 — 상태 즉시 반영
}

// 당일발송 표시(대표님 #838) — 재고·판매 상태와 무관하게 켜고 끈다. 켜진 상품은 손님
// 상품 카드·상세에 '당일발송' 뱃지가 붙는다(품절이면 화면에서 숨김).
export async function setSameDay(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  const value = formData.get("same_day");
  if (!id || (value !== "on" && value !== "off")) return;

  const sameDay = value === "on";
  const supabase = createAdminClient();
  const { error } = await supabase
    .from("products")
    .update({ same_day: sameDay })
    .eq("id", id);
  if (error) {
    console.error("[admin] 당일발송 저장 실패", id, error);
    return;
  }
  await logAdminAction(user, {
    action: "product.set_same_day",
    targetTable: "products",
    targetId: id,
    meta: { same_day: sameDay },
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  // 상세 캐시(#181) 무효화 — 이 상품은 다른 상품 상세의 '관련 상품' 카드에도 뜨므로
  // 이 상품 경로만이 아니라 상세 전체를 비운다(CodeRabbit #839).
  revalidatePath("/shop/[id]", "page");
}

export async function deleteProduct(formData: FormData) {
  const user = await requireAdmin();
  if (!adminConfigured()) return;

  const id = parseUuid(formData.get("id"));
  if (!id) return;

  const supabase = createAdminClient();
  await supabase.from("products").delete().eq("id", id);
  await logAdminAction(user, {
    action: "product.delete",
    targetTable: "products",
    targetId: id,
  });
  revalidatePath("/admin/products");
  revalidatePath("/");
  revalidatePath("/shop"); // 상품 목록 탐색 캐시(#185) 무효화
  revalidatePath(`/shop/${id}`); // 상세 캐시(#181) 무효화 — 삭제 즉시 404
  // 수정 페이지에서 삭제하면 현재 상품 경로는 사라지므로 목록으로 돌려보낸다.
  redirect("/admin/products");
}
