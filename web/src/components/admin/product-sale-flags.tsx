// 개인결제 상품 설정(0087, 대표님 2026-12-17) — 상품 등록·수정 폼 공용 체크 2개.
// 체크박스는 체크됐을 때만 "on" 으로 전송되고, 서버 액션이 === "on" 으로 읽는다.
// uncontrolled(defaultChecked) — 등록 폼은 성공 후 key 로 remount 해 초기화한다.
export function ProductSaleFlags({
  unlisted = false,
  couponExcluded = false,
  className = "",
}: {
  unlisted?: boolean;
  couponExcluded?: boolean;
  className?: string;
}) {
  return (
    <fieldset
      className={`flex flex-col gap-2 border border-wabi-border p-3 text-xs text-wabi-fg-muted ${className}`}
    >
      <legend className="px-1">개인결제 · 할인 설정</legend>
      <label className="flex items-start gap-2 text-sm text-wabi-fg">
        <input
          type="checkbox"
          name="unlisted"
          defaultChecked={unlisted}
          className="mt-0.5 size-4 shrink-0"
        />
        <span className="break-keep">
          목록에 숨김 (링크로만 구매)
          <span className="mt-0.5 block text-xs leading-5 text-wabi-fg-muted">
            쇼핑몰 목록·검색에 나오지 않고, 상품 링크를 받은 손님만 열어서 결제해요.
            링크만 알면 열리니 상품명에 손님 이름·연락처는 넣지 마세요.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm text-wabi-fg">
        <input
          type="checkbox"
          name="coupon_excluded"
          defaultChecked={couponExcluded}
          className="mt-0.5 size-4 shrink-0"
        />
        <span className="break-keep">
          쿠폰 적용 제외
          <span className="mt-0.5 block text-xs leading-5 text-wabi-fg-muted">
            이 상품 금액은 쿠폰 할인과 최소 주문 금액 계산에서 빠져요.
          </span>
        </span>
      </label>
    </fieldset>
  );
}
