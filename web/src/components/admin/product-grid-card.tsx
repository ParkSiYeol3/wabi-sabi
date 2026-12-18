import Image from "next/image";
import Link from "next/link";
import { ImageIcon } from "lucide-react";
import { won } from "@/lib/orders";
import { isLowStock, isStockSoldOut } from "@/lib/inventory";
import { SameDayBadge } from "@/components/product/same-day-badge";

type Product = {
  id: string;
  name: string;
  price: number;
  stock: number;
  is_active: boolean;
  sold_out: boolean;
  same_day: boolean;
  // 개인결제(0087) — 손님 목록에 안 나오는 상품이라 관리 목록에서 구분해 보여 준다.
  unlisted?: boolean;
  // 쿠폰·적립금 제외(0087) — 목록에 공개된 개인결제 상품도 관리 목록에서 알아보게.
  coupon_excluded?: boolean;
  images: string[] | null;
};

// 상품 목록 카드(대표님 — 모바일에서 한 화면에 여러 개 보이게, 카드=수정 링크).
// 카드 전체가 /admin/products/[id] 수정 페이지로 이동한다. 재고·사진·삭제 등 관리는
// 수정 페이지에서. 여기선 대표 이미지·이름·가격·상태 뱃지만 간결하게.
export function ProductGridCard({ product: p }: { product: Product }) {
  const cover = p.images?.[0] ?? null;
  // 강제 품절(sold_out) 또는 판매 가능 수량 0(재고 0개면 품절, #836)
  // 이면 품절 표시(대표님 3상태). 어드민도 손님과 같은 품절 기준을 보여준다.
  const soldOut = isStockSoldOut(p.stock) || p.sold_out;

  return (
    <Link
      href={`/admin/products/${p.id}`}
      className="group block overflow-hidden rounded-xl border border-wabi-border bg-wabi-bg/50 shadow-sm transition-colors hover:border-wabi-fg/40"
    >
      <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-wabi-muted">
        {/* 비공개가 우선(손님에게 아예 안 보임) → 링크 전용(개인결제 0087) → 품절 덮개. */}
        {!p.is_active ? (
          <span className="absolute right-2 top-2 z-20 rounded-full border border-wabi-border bg-wabi-bg/90 px-2 py-0.5 text-[10px] text-wabi-fg-muted">
            비공개
          </span>
        ) : p.unlisted ? (
          <span className="absolute right-2 top-2 z-20 rounded-full border border-wabi-border bg-wabi-bg/90 px-2 py-0.5 text-[10px] text-wabi-fg-muted">
            링크 전용
          </span>
        ) : null}
        {p.is_active && soldOut ? (
          <span className="absolute inset-0 z-10 flex items-center justify-center bg-white/70 text-xs tracking-wide text-wabi-fg">
            Out of Stock
          </span>
        ) : null}
        {cover ? (
          <Image
            src={cover}
            alt={p.name}
            fill
            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            className="object-cover transition-transform duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <ImageIcon
            className="size-8 text-wabi-fg-muted/40"
            strokeWidth={1}
            aria-hidden
          />
        )}
      </div>

      <div className="space-y-1 p-3">
        <div className="flex items-center gap-1.5">
          <p className="truncate text-sm font-medium text-wabi-fg">{p.name}</p>
          {/* 당일발송 켜진 상품(#838) — 손님 화면과 같은 뱃지. */}
          {p.same_day && <SameDayBadge />}
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold lining-nums tabular-nums text-wabi-fg">
          {won(p.price)}
          {!soldOut && isLowStock(p.stock) && (
            <span className="rounded-full border border-amber-300 px-1.5 py-0.5 text-[10px] font-normal text-amber-800">
              재고 {p.stock}
            </span>
          )}
          {p.coupon_excluded && (
            <span className="whitespace-nowrap rounded-full border border-wabi-border px-1.5 py-0.5 text-[10px] font-normal text-wabi-fg-muted">
              쿠폰·적립금 제외
            </span>
          )}
        </p>
      </div>
    </Link>
  );
}
