-- 0087 개인결제 상품: 목록 숨김 · 쿠폰 적용 제외 (대표님 2026-12-17, #929).
--
-- 대표님 요청: 답례품을 카드로 결제하려는 손님에게 개인결제창을 만들어 링크로 보낸다.
-- 그 상품은 쿠폰(적립금은 사이트에 없음)을 쓸 수 없어야 한다.
--
-- unlisted        : 쇼핑몰 목록·검색·사이트맵·관련 상품에서 빠진다. 상세 링크로는 열리고
--                   결제도 된다(is_active 는 그대로 true). 비공개(is_active=false)와 다르다.
--                   ⚠ 공개 읽기(RLS is_active)는 그대로라 '비밀'은 아니다. 상품명에 손님
--                   이름·연락처를 넣지 않도록 관리자 화면에 안내한다.
-- coupon_excluded : 그 상품 줄(상품가+추가옵션)은 쿠폰 최소주문·할인 계산에서 빠진다.
--                   서버(checkout/actions)가 다시 계산하는 값이 기준.
--
-- 표시·필터용 불리언이라 same_day(0080)처럼 공개 읽기에 노출돼도 무방하다. 쓰기는 관리자
-- 서버 액션(service_role)만. 기본값 false 라 적용 직후 화면 변화는 없다.
--
-- ⚠ 운영 DB 에 먼저 적용한 뒤 앱을 배포한다(0057 교훈: 없는 컬럼을 select·filter 하면
--   목록·상세 쿼리가 통째로 실패한다).

alter table public.products
  add column if not exists unlisted boolean not null default false,
  add column if not exists coupon_excluded boolean not null default false;
