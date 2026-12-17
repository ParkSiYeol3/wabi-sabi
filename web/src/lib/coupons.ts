import { FREE_SHIPPING_THRESHOLD } from "@/lib/shipping";

// 쿠폰(0059·0066) — 할인 계산·사용 가능 판정 공용. 서버가 진실이라 checkout/actions 가
// 이 로직으로 재계산해 total_price 를 확정한다(클라이언트 값 불신). 표시용으로 클라
// 요약에서도 같은 함수를 쓴다.

// 쿠폰 기능 노출 스위치. 대표님이 가입 축하 쿠폰(WELCOME2026)을 만들고 적용을
// 요청해 켠다(#680). 끄면 고객 경로 전부 차단(체크아웃 선택 UI·할인·마이페이지 '내 쿠폰').
export const COUPONS_ENABLED = true;

// fixed=정액(원) · percent=정률(%) · free_shipping=배송비 무료(0066).
export type CouponDiscountType = "fixed" | "percent" | "free_shipping";

export type Coupon = {
  id: string;
  code: string;
  description: string | null;
  discount_type: CouponDiscountType;
  // free_shipping 에선 쓰이지 않는다(할인액 = 그 주문의 배송비).
  discount_value: number; // fixed=원, percent=%
  min_order: number;
  max_discount: number | null; // percent 상한(원)
  starts_at: string | null;
  expires_at: string | null;
  max_uses: number | null;
  used_count: number;
  is_active: boolean;
};

// 쿠폰 계산 기준 금액 — 쿠폰 적용 제외 상품(0087, 개인결제 등) 줄을 뺀 상품+추가옵션
// 합계. 아래 couponUsable·couponDiscount 의 subtotal 자리에 이 값을 넣는다. 배송비는
// 주문 전체 금액으로 정하므로(shippingFeeFor) 여기와 상관없다.
export function couponBaseAmount(
  lines: { amount: number; excluded: boolean }[],
): number {
  return lines.reduce((n, l) => (l.excluded ? n : n + l.amount), 0);
}

// 할인액(원). subtotal=상품+옵션 합계(배송비 제외), shippingFee=그 주문의 배송비.
// 무료배송 쿠폰은 배송비만큼을 깎는다 — 주문 합계가 subtotal+배송비−할인 이라
// 결과적으로 배송비가 0이 된다. 그 외 유형은 subtotal 을 넘지 못한다.
export function couponDiscount(
  coupon: Coupon,
  subtotal: number,
  shippingFee = 0,
): number {
  // 기준 금액 0 = 쿠폰 적용 제외 상품만 담김(0087). couponUsable 과 같은 판정.
  if (subtotal <= 0 || subtotal < coupon.min_order) return 0;
  if (coupon.discount_type === "free_shipping")
    return Math.max(0, shippingFee);

  let d =
    coupon.discount_type === "percent"
      ? Math.floor((subtotal * coupon.discount_value) / 100)
      : coupon.discount_value;
  if (coupon.discount_type === "percent" && coupon.max_discount != null)
    d = Math.min(d, coupon.max_discount);
  return Math.max(0, Math.min(d, subtotal));
}

// 사용 가능 판정(활성·기간·총한도·최소주문). 개별 사용자 사용여부는 지갑(used_at)이 담당.
// shippingFee 를 받는 이유: 무료배송 쿠폰인데 이미 배송비가 0이면 깎을 게 없다.
// 그대로 쓰게 두면 쿠폰만 소모되고 손님은 이득이 없다 → 못 쓰게 막고 이유를 알린다.
export function couponUsable(
  coupon: Coupon,
  subtotal: number,
  shippingFee = 0,
  now: Date = new Date(),
): { ok: true } | { ok: false; reason: string } {
  if (!coupon.is_active) return { ok: false, reason: "사용할 수 없는 쿠폰입니다." };
  if (coupon.starts_at && new Date(coupon.starts_at) > now)
    return { ok: false, reason: "아직 사용 기간이 아닙니다." };
  if (coupon.expires_at && new Date(coupon.expires_at) < now)
    return { ok: false, reason: "사용 기간이 만료된 쿠폰입니다." };
  if (coupon.max_uses != null && coupon.used_count >= coupon.max_uses)
    return { ok: false, reason: "쿠폰이 모두 소진되었습니다." };
  // 담긴 상품이 모두 쿠폰 적용 제외(0087)면 기준 금액이 0 이다. 최소주문 0원 쿠폰이나
  // 무료배송 쿠폰이 여기서 통과하지 않게 먼저 막는다.
  if (subtotal <= 0)
    return { ok: false, reason: "쿠폰 적용 제외 상품이라 쿠폰을 쓸 수 없어요." };
  if (subtotal < coupon.min_order)
    return {
      ok: false,
      reason: `${coupon.min_order.toLocaleString("ko-KR")}원 이상 주문 시 사용할 수 있어요.`,
    };
  if (coupon.discount_type === "free_shipping" && shippingFee <= 0)
    return {
      ok: false,
      reason: `${FREE_SHIPPING_THRESHOLD.toLocaleString("ko-KR")}원 이상 주문은 배송비가 이미 무료예요.`,
    };
  return { ok: true };
}

// 손님에게 보이는 실제 만료 — 쿠폰 정의의 기한(모두에게 같은 날)과 지갑의 기한
// (그 사람이 받은 날 + valid_days, 0068) 중 **이른 쪽**이다. 둘 다 없으면 무기한.
// 한 곳에서 합쳐 두면 사용 판정·표시가 같은 값을 본다.
export function effectiveExpiry(
  couponExpiresAt: string | null,
  walletExpiresAt: string | null,
): string | null {
  if (!couponExpiresAt) return walletExpiresAt;
  if (!walletExpiresAt) return couponExpiresAt;
  return new Date(walletExpiresAt) < new Date(couponExpiresAt)
    ? walletExpiresAt
    : couponExpiresAt;
}

// 화면에 보여 줄 '마지막 사용일'(ISO). 저장된 만료는 **그 시각 이전까지**라는 뜻이고,
// 지갑 기한(0068)은 다음 날 0시로 잡혀 있다 — 그대로 찍으면 하루 더 쓸 수 있는 것처럼
// 보인다. 1ms 를 빼서 실제 마지막 날을 가리키게 한다(어드민이 넣은 '10/31 23:59' 같은
// 값은 같은 날로 그대로 남는다).
export function lastUsableIso(expiresAt: string): string {
  return new Date(new Date(expiresAt).getTime() - 1).toISOString();
}

// 할인 요약 라벨(예: "3,000원 할인", "10% 할인", "무료배송"). 목록·선택 UI 표시용.
export function couponLabel(coupon: Coupon): string {
  if (coupon.discount_type === "free_shipping") return "무료배송";
  return coupon.discount_type === "percent"
    ? `${coupon.discount_value}% 할인`
    : `${coupon.discount_value.toLocaleString("ko-KR")}원 할인`;
}

// 가입 축하 쿠폰 안내(#722) — 가입하면 자동으로 지갑에 들어오는 쿠폰 정의 하나.
// valid_days 는 정의에만 있는 규칙(발급 후 N일, 0068)이라 Coupon 에 더해 둔다.
export type SignupOffer = Coupon & { valid_days: number | null };

// 지금 가입하면 실제로 받아 쓸 수 있는 쿠폰인가 — 활성·자동 지급·기간·총 한도.
// 서버 조회(캐시)와 안내 직전 재확인이 같은 판정을 쓴다. 캐시는 만료 시각을 모르므로
// 만료 직전에 캐시된 정의가 만료 뒤에도 남을 수 있어, 보여 주기 직전에 다시 본다.
export function signupOfferLive(
  offer: (Coupon & { auto_issue_signup?: boolean }) | null,
  now: Date = new Date(),
): boolean {
  if (!offer || !offer.is_active || offer.auto_issue_signup === false) return false;
  if (offer.starts_at && new Date(offer.starts_at) > now) return false;
  if (offer.expires_at && new Date(offer.expires_at) <= now) return false;
  if (offer.max_uses != null && offer.used_count >= offer.max_uses) return false;
  return true;
}

// 안내 문구의 조건 부분(예: "50,000원 이상 구매 시 · 발급 후 30일"). 조건을 빼고
// "무료배송"만 쓰면 과장 광고가 된다 — 안내하는 모든 자리가 이 함수 하나를 쓴다.
// 유효일수와 고정 기한이 둘 다 있으면 둘 다 적는다 — 먼저 오는 쪽에 끝나므로 하나만
// 적으면 실제보다 긴 기간으로 읽힌다(effectiveExpiry 와 같은 규칙).
export function signupOfferTerms(offer: SignupOffer): string {
  const parts: string[] = [];
  if (offer.min_order > 0)
    parts.push(`${offer.min_order.toLocaleString("ko-KR")}원 이상 구매 시`);
  if (offer.valid_days) parts.push(`발급 후 ${offer.valid_days}일`);
  if (offer.expires_at)
    parts.push(
      `${new Date(lastUsableIso(offer.expires_at)).toLocaleDateString("ko-KR", {
        timeZone: "Asia/Seoul",
        month: "long",
        day: "numeric",
      })}까지`,
    );
  return parts.join(" · ");
}
