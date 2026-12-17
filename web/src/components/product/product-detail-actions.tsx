"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Minus, Plus, ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Price } from "@/components/product/price";
import { SignupCouponStrip } from "@/components/account/signup-coupon-card";
import { useCart, type CartItem } from "@/store/cart";
import { won, type Addon } from "@/lib/addons";
import type { OptionGroup, SelectedOption } from "@/lib/product-options";
import { flyToCart } from "@/lib/fly-to-cart";
import { cn } from "@/lib/utils";
import { useDockHeight } from "@/lib/use-dock-height";
import { trackProductEvent } from "@/components/common/visit-beacon";

// 1인 1상품 구매 수량 상한(공개). 실재고를 클라에 노출하지 않기 위해 스텝퍼는 이
// 고정 상한까지만 늘어난다 — 재고보다 많이 담아도 서버 결제 단계에서 out_of_stock 로
// 막힌다(checkout/actions). 재고 숫자를 클라 payload·동작에서 역산할 수 없게 하는 게
// 목적(대표님: 재고는 손님에게 노출 금지).
const MAX_QTY = 10;

type Props = {
  // lineKey 는 담을 때 store 가 만든다(#677) — 상품+옵션+애드온 조합이라 여기선 모른다.
  product: Omit<CartItem, "quantity" | "addons" | "options" | "lineKey">;
  // 재고 숫자 대신 품절 여부만 받는다 — 정확한 재고는 클라로 내려보내지 않는다.
  soldOut: boolean;
  // 상품 커스텀 옵션(색상·모양 등, 0048) — 손님이 골라야 담을 수 있다.
  options: OptionGroup[];
  // 이 상품 상세에 노출할 추가옵션(0048 enabled_addons 로 필터된 것). 비면 블록 숨김.
  addons: Addon[];
  /** 애드온 코드별 썸네일 URL(대표님 어드민 업로드). 없으면 사진 자리만 표시. */
  addonImages?: Record<string, string | undefined>;
  /** 변형 그룹(0061) — 값별로 가격이 다른 옵션 그룹 이름(사이즈 등). 없으면 null. */
  variantGroup?: string | null;
  /** 그 그룹의 값별 판매가. 값이 없으면 기본가(product.price)를 쓴다. */
  variantPrices?: Record<string, number>;
  /** 쿠폰 적용 제외 상품(0087, 개인결제 등) — 가입 쿠폰 띠를 띄우지 않는다. */
  couponExcluded?: boolean;
};

export function ProductDetailActions({
  product,
  soldOut,
  options,
  addons,
  addonImages,
  variantGroup = null,
  variantPrices = {},
  couponExcluded = false,
}: Props) {
  const router = useRouter();
  const add = useCart((s) => s.add);
  const [qty, setQty] = useState(1);
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  // 커스텀 옵션 선택 — 그룹명 → 고른 값. 그룹이 있으면 전부 골라야 담기 활성.
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>(
    {},
  );
  // 담기 직후 잠깐 "담겼습니다 ✓" 로 바꿔 클릭이 먹혔음을 알린다(대표님 요청).
  const [added, setAdded] = useState(false);

  const optionsChosen = options.every((g) => !!selectedOptions[g.name]);
  // 옵션을 안 고른 채 담기·구매를 누른 적이 있으면 안내를 눈에 띄게 한다.
  const [optionNudge, setOptionNudge] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);

  function clamp(n: number) {
    return Math.max(1, Math.min(MAX_QTY, n));
  }

  const toggleAddon = (code: string, checked: boolean) =>
    setSelectedAddons((prev) =>
      checked ? [...prev, code] : prev.filter((c) => c !== code),
    );

  // 선택된 옵션 스냅샷(장바구니·주문에 실린다) — 정의된 그룹 순서로.
  const optionSnapshot = (): SelectedOption[] =>
    options
      .map((g) => ({ name: g.name, value: selectedOptions[g.name] }))
      .filter((o): o is SelectedOption => !!o.value);

  // 값별 가격(0061) — 변형 그룹에서 고른 값에 가격이 있으면 그 가격이 단가.
  // 서버(checkout/actions)가 결제 시 DB 로 다시 계산하므로 여기 값은 표시·전달용.
  const chosenVariant = variantGroup ? selectedOptions[variantGroup] : undefined;
  const unitPrice =
    (chosenVariant ? variantPrices[chosenVariant] : undefined) ?? product.price;
  // 담을 때는 고른 값의 가격으로 담는다(장바구니 표시가 실제 결제가와 맞게).
  const cartProduct = { ...product, price: unitPrice };

  // 스티키 바에 보여줄 합계 — 수량 × 단가 + 선택한 애드온.
  const addonSum = addons
    .filter((a) => selectedAddons.includes(a.code))
    .reduce((s, a) => s + a.price, 0);
  const total = unitPrice * qty + addonSum;

  // 옵션을 안 고르고 누르면 옵션 칸으로 보낸다(11/08). 예전엔 버튼이 회색으로 잠겨
  // 눌러도 반응이 없었고, 휴대폰에선 옵션 칸이 하단 구매 바 뒤에 가려 있었다.
  // 품절은 고를 게 없으니 지금처럼 버튼을 잠근다.
  function guideToOptions() {
    setOptionNudge(true);
    trackProductEvent("need_option", product.id);
    const box = optionsRef.current;
    if (!box) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    const firstOpen = options.findIndex((g) => !selectedOptions[g.name]);
    box
      .querySelectorAll<HTMLFieldSetElement>("fieldset")
      [firstOpen]?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }

  function addToCart(e?: React.MouseEvent<HTMLButtonElement>) {
    if (soldOut) return;
    if (!optionsChosen) return guideToOptions();
    add(cartProduct, qty, selectedAddons, optionSnapshot());
    trackProductEvent("add", product.id);
    // 담기 → 장바구니 고스트 비행(대표님 인터랙션). 버튼 위치에서 헤더 장바구니로.
    if (e) flyToCart(e.currentTarget.getBoundingClientRect(), product.image ?? null);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1500);
  }
  function buyNow() {
    if (soldOut) return;
    if (!optionsChosen) return guideToOptions();
    add(cartProduct, qty, selectedAddons, optionSnapshot());
    trackProductEvent("buy", product.id);
    router.push("/cart");
  }

  // 채팅 버튼(#881)이 모바일 구매 바 위로 비켜 서게 높이를 알린다.
  const buyBarRef = useRef<HTMLDivElement>(null);
  useDockHeight("buybar", buyBarRef);

  return (
    <div className="mt-8 space-y-4">
      {/* 커스텀 옵션(색상·모양 등, #253 확장) — 손님이 상세에서 선택. 그룹마다 하나씩
          고른다. 안 고르고 담기·구매를 누르면 여기로 스크롤한다. */}
      {options.length > 0 && (
        <div ref={optionsRef} className="scroll-mt-24 space-y-3">
          {options.map((g) => (
            <fieldset key={g.name}>
              <legend className="text-sm text-wabi-fg-muted">{g.name}</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {g.values.map((v) => {
                  const active = selectedOptions[g.name] === v;
                  // 이 선택지가 품절 표시됐는지(수동 토글, 0048) — 비활성 + (품절).
                  const valueSoldOut = (g.soldOut ?? []).includes(v);
                  return (
                    <button
                      key={v}
                      type="button"
                      disabled={soldOut || valueSoldOut}
                      aria-pressed={active}
                      onClick={() =>
                        !valueSoldOut &&
                        setSelectedOptions((s) => ({ ...s, [g.name]: v }))
                      }
                      className={cn(
                        "border px-3 py-1.5 text-sm transition-colors disabled:opacity-40",
                        valueSoldOut
                          ? "border-wabi-border text-wabi-fg-muted line-through"
                          : active
                            ? "border-wabi-fg bg-wabi-fg text-white"
                            : "border-wabi-border text-wabi-fg hover:border-wabi-fg",
                      )}
                    >
                      {v}
                      {/* 값별 가격(0061, 대표님 — 사이즈 M/L 금액 차이). 가격이
                          지정된 값에만 붙인다. 미지정 값은 기본가라 표기 생략. */}
                      {g.name === variantGroup &&
                        variantPrices[v] !== undefined && (
                          <span className="ml-1.5 font-numeric text-[0.9em] opacity-80">
                            {variantPrices[v].toLocaleString("ko-KR")}원
                          </span>
                        )}
                      {valueSoldOut && " (품절)"}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ))}
          <p
            aria-live="polite"
            className={cn(
              "empty:hidden",
              optionNudge ? "text-sm font-medium text-red-700" : "text-xs text-wabi-accent",
            )}
          >
            {!optionsChosen && !soldOut
              ? optionNudge
                ? "옵션을 먼저 선택해 주세요."
                : "옵션을 선택해 주세요."
              : null}
          </p>
        </div>
      )}

      {/* 추가 옵션 (#253) — 상세에서 선택 후 담는다. 상품별 노출 토글(0048)로
          걸러진 것만. 노출할 게 없으면 블록 전체를 숨긴다. */}
      {addons.length > 0 && (
        <fieldset>
          <legend className="text-sm text-wabi-fg-muted">추가 옵션</legend>
          <div className="mt-2 space-y-2">
            {addons.map((a) => {
              const img = addonImages?.[a.code];
              return (
                <label
                  key={a.code}
                  className="flex items-center gap-3 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={selectedAddons.includes(a.code)}
                    onChange={(e) => toggleAddon(a.code, e.target.checked)}
                    disabled={soldOut}
                    className="shrink-0"
                  />
                  {/* 옵션 사진 — 대표님 어드민 업로드. 없으면 사진 자리(플레이스홀더). */}
                  <span className="relative size-12 shrink-0 overflow-hidden rounded border border-wabi-border bg-wabi-muted">
                    {img ? (
                      <Image
                        src={img}
                        alt={a.name}
                        fill
                        sizes="48px"
                        className="object-cover"
                      />
                    ) : (
                      <span className="flex size-full items-center justify-center">
                        <ImageIcon
                          className="size-5 text-wabi-fg-muted/40"
                          strokeWidth={1}
                          aria-hidden
                        />
                      </span>
                    )}
                  </span>
                  {/* 이름 + 가격 — 가격은 줄바꿈 방지(nowrap)로 "(+4,000원)"이 쪼개지지 않게. */}
                  <span className="min-w-0 flex-1">
                    {a.name}{" "}
                    <span className="whitespace-nowrap text-wabi-fg-muted">
                      (+<span className="font-numeric">{won(a.price)}</span>)
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {/* 수량 */}
      <div className="flex items-center gap-4">
        <span className="text-sm text-wabi-fg-muted">수량</span>
        <div className="flex items-center border border-wabi-border">
          <button
            type="button"
            aria-label="수량 감소"
            disabled={soldOut}
            onClick={() => setQty((q) => clamp(q - 1))}
            className="flex size-11 items-center justify-center hover:bg-wabi-muted disabled:opacity-40"
          >
            <Minus className="size-3.5" />
          </button>
          <span
            className="w-10 text-center font-numeric text-sm"
            aria-live="polite"
          >
            {qty}
          </span>
          <button
            type="button"
            aria-label="수량 증가"
            disabled={soldOut || qty >= MAX_QTY}
            onClick={() => setQty((q) => clamp(q + 1))}
            className="flex size-11 items-center justify-center hover:bg-wabi-muted disabled:opacity-40"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        {/* 재고 수량은 숨긴다(대표님) — 품절 여부만 표시. 눈에 띄게 빨간색(대표님). */}
        {soldOut && (
          <span className="text-sm font-medium text-red-600">Out of Stock</span>
        )}
      </div>

      {/* 데스크톱 — 인라인 버튼(정보 옆에서 바로 보임). 모바일은 하단 스티키 바로 대체. */}
      <div className="hidden gap-3 md:flex">
        <Button
          type="button"
          variant="outline"
          disabled={soldOut}
          onClick={(e) => addToCart(e)}
          aria-live="polite"
          className="flex-1 rounded-none border-wabi-fg"
        >
          {added ? "담겼습니다 ✓" : "장바구니"}
        </Button>
        <Button
          type="button"
          disabled={soldOut}
          onClick={buyNow}
          className="flex-1 rounded-none bg-wabi-accent hover:bg-wabi-accent/90"
        >
          바로 구매
        </Button>
      </div>

      {/* 모바일 구매 바 — 사진·스펙·리뷰를 스크롤해도 담기/구매가 항상 손닿는 곳에
          있게(커머스 표준). 합계는 수량·애드온 반영. 데스크톱은 위 인라인 사용.
          화면 가장자리에 딱 붙으면 답답해(대표님) 좌우·하단을 띄운 라운드 카드로
          떠 있게 하고, safe-area 로 아이폰 홈 인디케이터를 피한다. 바깥 래퍼는
          투명 여백이 스크롤을 막지 않게 pointer-events-none, 카드만 auto. */}
      <div
        ref={buyBarRef}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-30 md:hidden"
        style={{ paddingBottom: "calc(1.5rem + env(safe-area-inset-bottom))" }}
      >
        {/* 가입 축하 쿠폰 한 줄 띠(#722) — 비로그인일 때만. 같은 컨테이너라 늘 이 바 바로 위.
            쿠폰을 쓸 수 없는 상품(0087)에선 띄우지 않는다(못 쓰는 혜택 광고가 됨). */}
        {!couponExcluded && <SignupCouponStrip />}
        <div
          data-buy-bar
          className="pointer-events-auto mx-3 flex items-center gap-2 rounded-2xl border border-wabi-border bg-wabi-bg/95 px-4 py-3 shadow-[0_6px_28px_rgba(0,0,0,0.12)] backdrop-blur"
        >
          <p className="min-w-0 flex-1 text-lg font-semibold text-wabi-fg">
            <Price value={total} />
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={soldOut}
            onClick={(e) => addToCart(e)}
            aria-live="polite"
            className="rounded-none border-wabi-fg px-4"
          >
            {added ? "담김 ✓" : soldOut ? "품절" : "장바구니"}
          </Button>
          <Button
            type="button"
            disabled={soldOut}
            onClick={buyNow}
            className="rounded-none bg-wabi-accent px-5 hover:bg-wabi-accent/90"
          >
            바로 구매
          </Button>
        </div>
      </div>
    </div>
  );
}
