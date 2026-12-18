import { createClient } from "@/lib/supabase/server";
import { createAdminClient, adminConfigured } from "@/lib/supabase/admin";
import { won } from "@/lib/orders";
import { ProductCreateForm } from "@/components/admin/product-create-form";
import { AddonImageField } from "@/components/admin/addon-image-field";
import { ProductGridCard } from "@/components/admin/product-grid-card";
import { ADDONS } from "@/lib/addons";
import { getSiteContent, addonImageKey } from "@/lib/queries/content";
import { PageHeader, SectionHeading, EmptyState } from "@/components/admin/ui";

import { leafCategoryOptions, type CategoryRow } from "./leaf-options";

type Product = {
  id: string;
  name: string;
  price: number;
  stock: number;
  is_active: boolean;
  sold_out: boolean;
  same_day: boolean;
  unlisted: boolean;
  coupon_excluded: boolean;
  images: string[] | null;
  category_id: string | null;
};

export default async function AdminProductsPage() {
  // service_role 있으면 전체(비활성 포함), 없으면 공개 읽기
  const db = adminConfigured() ? createAdminClient() : await createClient();

  const { data: products } = await db
    .from("products")
    .select("id, name, price, stock, is_active, sold_out, same_day, unlisted, coupon_excluded, images, category_id")
    .order("created_at", { ascending: false })
    .returns<Product[]>();

  // 숨김 분류(0036)는 새 상품 연결 선택지에서 제외.
  const { data: categoryRows } = await db
    .from("categories")
    .select("id, name_ko, name_en, parent_id")
    .eq("is_active", true)
    .order("sort_order")
    .returns<CategoryRow[]>();

  // 잎 카테고리 선택지 — 수정 페이지와 공용(leaf-options.ts)
  const categories = leafCategoryOptions(categoryRows ?? []);

  // 상품을 카테고리별로 묶어 점프 내비로 이동하게(대표님 — 콘텐츠 페이지처럼).
  // 그룹 순서는 카테고리 트리(sort_order)를 따르고, 미분류·숨김분류는 뒤에 붙인다.
  const rows = categoryRows ?? [];
  const catName = new Map(rows.map((c) => [c.id, c.name_ko]));
  const byCat = new Map<string | null, Product[]>();
  for (const p of products ?? []) {
    const k = p.category_id ?? null;
    const arr = byCat.get(k);
    if (arr) arr.push(p);
    else byCat.set(k, [p]);
  }
  const groups: {
    key: string;
    anchor: string;
    label: string;
    items: Product[];
  }[] = [];
  const seen = new Set<string>();
  for (const c of rows) {
    const items = byCat.get(c.id);
    if (items?.length) {
      groups.push({ key: c.id, anchor: `cat-${c.id}`, label: c.name_ko, items });
      seen.add(c.id);
    }
  }
  // 트리에 없던 분류(숨김 등)에 달린 상품도 빠짐없이.
  for (const [k, items] of byCat) {
    if (k === null || seen.has(k)) continue;
    groups.push({
      key: k,
      anchor: `cat-${k}`,
      label: catName.get(k) ?? "기타 분류",
      items,
    });
  }
  const uncat = byCat.get(null);
  if (uncat?.length)
    groups.push({
      key: "uncat",
      anchor: "cat-uncat",
      label: "미분류",
      items: uncat,
    });

  // 추가 옵션(애드온) 사진 — 전역 공통. 상품 관리 화면에서 바로 넣게(대표님).
  const addonImages = await Promise.all(
    ADDONS.map((a) => getSiteContent(addonImageKey(a.code))),
  );

  return (
    <>
      <PageHeader title="상품 관리" description="상품 등록·재고·공개·삭제." />

      <div className="space-y-10">
        {/* 새 상품 — 접이식·맨 위(대표님): '새 상품 등록'을 눌러야 폼이 펼쳐진다.
            폼은 클라이언트 컴포넌트라 접힌 상태에서도 마운트를 유지(입력값 보존). */}
        <details className="group rounded-lg border border-wabi-border">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-medium text-wabi-fg marker:content-none">
            <span aria-hidden className="text-lg leading-none text-wabi-accent">
              ＋
            </span>
            새 상품 등록
            <span className="ml-auto text-xs font-normal text-wabi-fg-muted">
              <span className="group-open:hidden">눌러서 펼치기</span>
              <span className="hidden group-open:inline">접기</span>
            </span>
          </summary>
          <div className="border-t border-wabi-border px-4 pt-2 pb-5">
            <ProductCreateForm categories={categories ?? []} />
          </div>
        </details>

        {/* 목록 — 카테고리별로 묶고 점프 내비로 이동(대표님). 카드를 누르면 수정
            페이지로. 재고·사진·삭제 등 관리는 거기서. 모바일 2열(→3·4열). */}
        <section>
          <SectionHeading>상품 목록 ({products?.length ?? 0})</SectionHeading>
          <p className="mt-1 text-xs leading-relaxed text-wabi-fg-muted">
            상품 카드를 누르면 수정 페이지가 열립니다. 재고·사진 순서·삭제 등 모든
            관리는 수정 페이지에서 합니다.
          </p>
          {groups.length === 0 ? (
            <div className="mt-3">
              <EmptyState>등록된 상품이 없습니다.</EmptyState>
            </div>
          ) : (
            <>
              {/* 카테고리 점프 내비 — 원하는 분류로 바로 이동 */}
              <nav className="mt-3 flex flex-wrap gap-2 text-xs">
                {groups.map((g) => (
                  <a
                    key={g.key}
                    href={`#${g.anchor}`}
                    className="rounded-full border border-wabi-border px-3 py-1.5 text-wabi-fg-muted transition hover:border-wabi-fg hover:text-wabi-fg"
                  >
                    {g.label}
                    <span className="ml-1 font-numeric text-wabi-fg-muted/70">
                      {g.items.length}
                    </span>
                  </a>
                ))}
              </nav>

              <div className="mt-6 space-y-10">
                {groups.map((g) => (
                  <div key={g.key} id={g.anchor} className="scroll-mt-6">
                    <h3 className="flex items-baseline gap-2 border-b border-wabi-border pb-2 text-sm font-semibold text-wabi-fg">
                      {g.label}
                      <span className="font-numeric text-xs font-normal text-wabi-fg-muted">
                        {g.items.length}
                      </span>
                    </h3>
                    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                      {g.items.map((p) => (
                        <ProductGridCard key={p.id} product={p} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        {/* 추가 옵션(애드온) 사진 — 상품 상세 "추가 옵션" 옆 썸네일. 전역 공통이라
            한 번 올리면 모든 상품에 함께 적용된다(대표님). */}
        <section>
          <SectionHeading>추가 옵션 사진</SectionHeading>
          <p className="mt-1 text-xs leading-relaxed text-wabi-fg-muted">
            상품 상세의 “추가 옵션”(선물 포장·쇼핑백) 옆에 작은 사진으로
            표시됩니다. <b>모든 상품 공통</b>이며, 정사각형으로 잘려 보이니 가운데
            오도록 올려주세요.
          </p>
          <div className="mt-3 max-w-xl space-y-3">
            {ADDONS.map((a, i) => (
              <AddonImageField
                key={a.code}
                code={a.code}
                label={`${a.name} (+${won(a.price)})`}
                current={addonImages[i] ?? null}
              />
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
