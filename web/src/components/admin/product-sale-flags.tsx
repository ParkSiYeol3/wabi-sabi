// 개인결제 상품 설정(0087, 대표님 2026-12-17) — 상품 등록·수정 폼 공용 체크 2개.
// 체크박스는 체크됐을 때만 "on" 으로 전송되고, 서버 액션이 === "on" 으로 읽는다.
// uncontrolled(defaultChecked) — 등록 폼은 성공 후 key 로 remount 해 초기화한다.
// 적립금: 사이트에 적립금 기능이 없어 어떤 상품도 쌓이지 않는다(2026-12-18 확인).
// 설명 문구가 '적립금은 쌓이지 않음'을 약속하므로, 적립금을 만들게 되면 coupon_excluded 상품은 적립 대상에서 빼야 한다.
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
            이 상품은 쿠폰 할인이 안 되고, 쿠폰 최소 주문 금액에도 들어가지 않아요.
            적립금은 사이트에 기능이 없어서 원래 쌓이지 않아요.
          </span>
        </span>
      </label>
    </fieldset>
  );
}
