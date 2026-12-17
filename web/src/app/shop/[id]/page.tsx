import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { NOINDEX } from "@/lib/seo";
import { ImageIcon, Truck } from "lucide-react";
import { Container } from "@/components/layout/container";
import { ProductCard } from "@/components/product/product-card";
import { ProductGallery } from "@/components/product/product-gallery";
import { ProductImageZoom } from "@/components/product/product-image-zoom";
import { BackToShop } from "@/components/shop/back-to-shop";
import { ProductDetailActions } from "@/components/product/product-detail-actions";
import { RestockButton } from "@/components/product/restock-button";
import { WishlistButton } from "@/components/product/wishlist-button";
import { ReviewSection } from "@/components/product/review-section";
import { ProductCareGuide } from "@/components/product/product-care-guide";
import { Price } from "@/components/product/price";
import { getCachedProductDetail } from "@/lib/queries/product-detail";
import { splitCare } from "@/lib/product-attributes";
import {
  getPublicContent,
  ADDON_IMAGE_KEYS,
  addonImageKey,
  SHIPPING_INFO_KEY,
  DEFAULT_SHIPPING_INFO,
  SHIPPING_FEE_KEY,
  DEFAULT_SHIPPING_FEE,
  SAME_DAY_NOTICE_THIS,
  SAME_DAY_NOTICE_GENERAL,
  SAME_DAY_NOTE,
} from "@/lib/queries/content";
import { cn } from "@/lib/utils";
import { enabledAddons } from "@/lib/addons";
import { isStockSoldOut } from "@/lib/inventory";
import { SameDayBadge } from "@/components/product/same-day-badge";
import { createClient } from "@/lib/supabase/server";
import { SITE_URL } from "@/lib/site-url";
import { BASE_SHIPPING_FEE } from "@/lib/shipping";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const bundle = await getCachedProductDetail(id);
  if (!bundle) return { title: "상품을 찾을 수 없음", robots: NOINDEX };
  const { product } = bundle;
  // `??` 는 빈 문자열("") 설명을 통과시켜 meta description 이 비어짐(Lighthouse SEO 감점) → `||`
  const description = product.description || `${product.name} | WABI-SABI`;
  return {
    title: product.name,
    description,
    // 링크로만 파는 개인결제 상품(0087)은 검색엔진에 올리지 않는다.
    ...(product.unlisted ? { robots: NOINDEX } : {}),
    // ?layout= 같은 쿼리가 붙은 주소가 색인되지 않게 정규 주소를 못 박는다(#609).
    alternates: { canonical: `/shop/${product.id}` },
    openGraph: {
      title: product.name,
      description,
      // 상품 실사진이 사이트 기본 OG(opengraph-image.tsx)를 덮어씀
      images: product.images.slice(0, 1),
    },
  };
}

// #16 SEO: Product 구조화 데이터 — 검색 결과 리치 스니펫(가격·재고·별점).
// JSON.stringify 결과의 `<` 를 이스케이프해 상품 필드 경유 script 탈출 차단.
function productJsonLd(
  product: {
    id: string;
    name: string;
    price: number;
    stock: number;
    sold_out: boolean;
    description: string | null;
    images: string[];
  },
  stats: { count: number; average: number },
) {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    // meta description 과 동일 폴백 — 빈 설명이어도 리치 스니펫 description 유지
    description: product.description || `${product.name} | WABI-SABI`,
    image: product.images,
    brand: { "@type": "Brand", name: "WABI-SABI" },
    offers: {
      "@type": "Offer",
      url: `${SITE_URL}/shop/${product.id}`,
      priceCurrency: "KRW",
      price: product.price,
      itemCondition: "https://schema.org/NewCondition",
      // 가격 유효기간 — 구글이 없으면 상품 리치결과 경고를 낸다. 연 단위로 넉넉히.
      priceValidUntil: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10),
      availability:
        product.stock > 0 && !product.sold_out
          ? "https://schema.org/InStock"
          : "https://schema.org/OutOfStock",
      // 배송 정보 — 구글 상품 리치결과/무료 리스팅에 "배송비" 노출. 기본 배송비 기준
      // (10만원 이상 무료는 조건부라 schema 로 표현 어려워 기본요금만 명시).
      shippingDetails: {
        "@type": "OfferShippingDetails",
        shippingRate: {
          "@type": "MonetaryAmount",
          value: BASE_SHIPPING_FEE,
          currency: "KRW",
        },
        shippingDestination: {
          "@type": "DefinedRegion",
          addressCountry: "KR",
        },
      },
      // 반품 정책 — 전자상거래법 청약철회(수령 후 7일, 반품비 구매자 부담).
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        applicableCountry: "KR",
        returnPolicyCategory:
          "https://schema.org/MerchantReturnFiniteReturnWindow",
        merchantReturnDays: 7,
        returnMethod: "https://schema.org/ReturnByMail",
        returnFees: "https://schema.org/ReturnShippingFees",
      },
    },
    // 별점은 리뷰가 있을 때만 — reviewCount 0 이면 구글이 리치결과를 거부한다.
    // (undefined 키는 JSON.stringify 가 제거한다.)
    aggregateRating:
      stats.count > 0
        ? {
            "@type": "AggregateRating",
            ratingValue: stats.average,
            reviewCount: stats.count,
            bestRating: 5,
            worstRating: 1,
          }
        : undefined,
  }).replace(/</g, "\\u003c");
}

// 빵부스러기 구조화 데이터 — 검색결과에 SHOP › 카테고리 › 상품 경로 노출(클릭률↑).
// 카테고리 라벨은 name_en 우선(대분류 "-"·빈값이면 name_ko) — shop 라벨 규칙과 통일.
function breadcrumbJsonLd(product: {
  id: string;
  name: string;
  category: { slug: string; name_en: string; name_ko: string } | null;
}) {
  const items: object[] = [
    { "@type": "ListItem", position: 1, name: "SHOP", item: `${SITE_URL}/shop` },
  ];
  if (product.category) {
    const c = product.category;
    const label = c.name_en?.trim() && c.name_en !== "-" ? c.name_en : c.name_ko;
    items.push({
      "@type": "ListItem",
      position: 2,
      name: label,
      item: `${SITE_URL}/shop?category=${c.slug}`,
    });
  }
  items.push({
    "@type": "ListItem",
    position: items.length + 1,
    name: product.name,
    item: `${SITE_URL}/shop/${product.id}`,
  });
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items,
  }).replace(/</g, "\\u003c");
}

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // 공개 데이터(상품·관련상품·평점)는 캐시된 번들로 (#181).
  const bundle = await getCachedProductDetail(id);
  if (!bundle) notFound();
  const { product, related, stats: reviewStats } = bundle;

  // 이 상품 상세에 노출할 추가옵션(0048) — 대표님이 상품별로 켠 것만.
  const productAddons = enabledAddons(product.enabledAddons);
  // 추가 옵션 썸네일 + 배송 안내 문구를 한 번에(site_content). 배송 안내는 미저장 시
  // 기본 문구로 폴백(토스 심사 배송기간 명시 — 대표님이 어드민에서 확정).
  const contentMap = await getPublicContent([
    ...ADDON_IMAGE_KEYS,
    SHIPPING_INFO_KEY,
    SHIPPING_FEE_KEY,
  ]);
  const addonImages = Object.fromEntries(
    productAddons.map((a) => [a.code, contentMap[addonImageKey(a.code)]]),
  );
  const shippingInfo = contentMap[SHIPPING_INFO_KEY] || DEFAULT_SHIPPING_INFO;
  const shippingFee = contentMap[SHIPPING_FEE_KEY] || DEFAULT_SHIPPING_FEE;

  // 위시리스트 초기 상태 (로그인 시) — 사용자별이라 캐시 밖.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // 품절 표시 판단(대표님 3상태) — 판매 가능 수량 0(재고 0개면 품절, #836) 또는
  // 강제 품절(sold_out). 비공개는 이미 is_active 필터로 이
  // 페이지에 도달하지 못한다(404).
  const soldOut = isStockSoldOut(product.stock) || product.sold_out;
  // 당일발송 표시(대표님 #838) — 품절이면 살 수 없으니 숨긴다. 카테고리 줄·배송 안내 공용.
  const sameDay = product.same_day && !soldOut;
  // 값별 가격(0061)이 하나라도 있으면 표시 가격은 '최저가~'가 된다.
  const hasVariantPrices =
    Object.keys(product.variantPrices ?? {}).length > 0;
  let wished = false;
  // 재입고 알림 구독 여부 (#166) — 버튼이 품절일 때만 뜨므로 그때만 조회한다.
  let restockSubscribed = false;
  if (user) {
    const { data: wish } = await supabase
      .from("wishlist")
      .select("id")
      .eq("product_id", id)
      .eq("user_id", user.id)
      .maybeSingle();
    wished = !!wish;

    if (soldOut) {
      const { data: restock } = await supabase
        .from("restock_subscriptions")
        .select("id")
        .eq("product_id", id)
        .eq("user_id", user.id)
        .maybeSingle();
      restockSubscribed = !!restock;
    }
  }

  const main = product.images[0] ?? null;
  // 주의사항만 여러 항목을 " · " 로 이어 붙인 값이라(CareMultiPicker) 항목마다
  // 줄을 나눈다(대표님 2026-09-10, #650). 한 줄로 이어 붙으면 항목 안에도 맨점이
  // 있어("전자레인지·식기세척기 사용 가능") 어디까지가 한 항목인지 안 보인다.
  // 나머지 스펙은 한 값이라 그대로 한 줄.
  const specs = [
    { label: "소재", items: [product.material] },
    { label: "원산지", items: [product.origin] },
    { label: "사이즈", items: [product.size] },
    { label: "주의사항", items: splitCare(product.care) },
  ]
    .map((s) => ({ ...s, items: s.items.filter((v): v is string => !!v) }))
    .filter((s) => s.items.length > 0);

  return (
    // 모바일 하단 스티키 구매 바가 콘텐츠를 가리지 않게 아래 여백 확보(데스크톱은 무바).
    <Container className="pt-16 pb-32 md:pb-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: productJsonLd(product, reviewStats) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: breadcrumbJsonLd(product) }}
      />
      {/* Shop 으로 — 상단에 보일 듯 안 보일 듯 흐리게(대표님) */}
      <BackToShop variant="subtle" className="mb-5" />
      {/* 히어로 — 첫(메인) 사진 + 정보. 스크롤을 내리면 정보와 함께 위로 사라지고
          아래 갤러리 사진만 이어진다(대표님 시안 — 정보를 우측에 고정하지 않음).
          좌우 넘기기(#611)는 대표님 판단으로 되돌렸다(#613) — 한 장 고정. */}
      <div className="grid items-start gap-12 md:grid-cols-2">
        <div className="relative aspect-square overflow-hidden bg-wabi-muted">
          {main ? (
            <ProductImageZoom
              src={main}
              alt={product.name}
              sizes="(max-width: 768px) 100vw, 45vw"
              preload
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <ImageIcon
                className="size-12 text-wabi-fg-muted/40"
                strokeWidth={1}
                aria-hidden
              />
            </div>
          )}
          {/* 품절을 상세에서도 한눈에(대표님) — 히어로 사진 위 오버레이. 목록 카드와
              동일 톤. pointer-events-none 로 아래 조작은 그대로 통과. */}
          {soldOut && (
            <span className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-white/65 text-lg tracking-wide text-wabi-fg backdrop-blur-[1px]">
              Out of Stock
            </span>
          )}
        </div>

        {/* 정보 — 히어로에만. sticky 아님(첫 사진과 함께 스크롤). */}
        <div>
          {/* 카테고리 줄 — 오른쪽 끝에 당일발송 뱃지(대표님 #838). 목록 카드와 같은 자리.
              품절이면 살 수 없으니 숨긴다. */}
          {(product.category || sameDay) && (
            <div className="flex items-center justify-between gap-2">
              {product.category && (
                <Link
                  href={`/shop?category=${product.category.slug}`}
                  className="text-xs text-wabi-fg-muted hover:text-wabi-fg"
                >
                  {product.category.name_en}
                </Link>
              )}
              {sameDay && (
                <SameDayBadge size="md" className="ml-auto" />
              )}
            </div>
          )}
          <div className="mt-2 flex items-start justify-between gap-4">
            <h1 className="text-2xl font-semibold">{product.name}</h1>
            <WishlistButton productId={product.id} initial={wished} />
          </div>
          {/* 값별 가격(0061)이 있으면 대표 가격은 최저가라 '~'를 붙여 '이 금액부터'임을
              알린다(대표님 — 사이즈 M/L 금액 차이). 정확한 값별 금액은 옵션 버튼에. */}
          <p className="mt-4 text-2xl font-semibold">
            <Price value={product.price} />
            {hasVariantPrices && (
              <span className="text-wabi-fg-muted">~</span>
            )}
          </p>
          {/* 쿠폰 적용 제외(0087, 개인결제 등) — 결제 화면에서 쿠폰이 안 되는 이유를 미리. */}
          {product.coupon_excluded && (
            <p className="mt-1 text-xs text-wabi-fg-muted">쿠폰 적용 제외 상품</p>
          )}

          {/* 상세 설명은 아래 갤러리 첫 사진 밑으로 옮겼다(대표님 #613) —
              ProductGallery 의 description prop. */}

          <ProductDetailActions
            product={{
              id: product.id,
              name: product.name,
              price: product.price,
              image: main,
            }}
            soldOut={soldOut}
            options={product.options}
            addons={productAddons}
            addonImages={addonImages}
            variantGroup={product.variantGroup ?? null}
            variantPrices={product.variantPrices ?? {}}
            couponExcluded={product.coupon_excluded}
          />

          {/* 품절이면 재입고 알림 (#166) — 로그인 사용자만(발송 주소 = 계정 이메일) */}
          {soldOut &&
            (user ? (
              <RestockButton
                productId={product.id}
                initial={restockSubscribed}
              />
            ) : (
              <p className="mt-4 text-sm text-wabi-fg-muted">
                <Link
                  href={`/auth?redirect=/shop/${product.id}`}
                  className="underline hover:text-wabi-fg"
                >
                  로그인
                </Link>{" "}
                후 재입고 알림을 받을 수 있습니다.
              </p>
            ))}

          {specs.length > 0 && (
            <dl className="mt-10 divide-y divide-wabi-border border-t border-wabi-border text-sm">
              {specs.map((s) => (
                <div key={s.label} className="flex gap-4 py-3">
                  <dt className="w-20 shrink-0 text-wabi-fg-muted">
                    {s.label}
                  </dt>
                  {/* 항목 간격(space-y-1.5)은 줄 간격보다 넓어야 한 항목이 두 줄로
                      넘어가도 항목 경계가 보인다(#646 에서 배운 것). */}
                  <dd className="space-y-1.5 whitespace-pre-line font-numeric">
                    {s.items.map((v) => (
                      <p key={v}>{v}</p>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {/* 배송 안내 (토스 심사 보완요청 ① — 배송기간 명시). 문구는 대표님이
              어드민에서 편집(SHIPPING_INFO_KEY), 미저장 시 기본값 폴백. 줄바꿈 보존.
              대표님 요청(2026-08-20): 접이식 대신 항상 펼쳐 글자가 바로 보이게. */}
          {/* 스펙 표 바로 아래면 표의 다음 줄처럼 같은 간격으로 붙인다(대표님 2026-10-18:
              주의사항 아래 여백이 44px 로 표 줄 간격 24px 보다 훨씬 벌어져 보였다). */}
          <div
            className={cn(
              "border-t border-wabi-border text-sm",
              specs.length > 0 ? "pt-3" : "mt-8 pt-4",
            )}
          >
            <p className="font-medium text-wabi-fg">배송 안내</p>
            <div className="mt-3 space-y-2 font-numeric text-wabi-fg">
              <p className="whitespace-pre-line">{shippingInfo}</p>
              <p className="whitespace-pre-line">{shippingFee}</p>
            </div>

            {/* 당일발송 안내(대표님 2026-10-18) — 배송 문단에 붙어 있으니 묻혀서(시열님)
                테두리·옅은 바탕의 따로 된 칸으로. 모든 상품에 보이되 당일발송 상품이면
                뱃지와 "이 상품은", 아니면 일반 안내(해당 상품처럼 읽히지 않게, #850). */}
            <div className="mt-4 border border-wabi-border bg-wabi-subtle/70 px-4 py-3.5 font-numeric">
              <p className="flex items-center gap-2 font-medium text-wabi-fg">
                <Truck className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
                당일발송
              </p>
              <p className="mt-1.5 text-wabi-fg">
                {sameDay ? SAME_DAY_NOTICE_THIS : SAME_DAY_NOTICE_GENERAL}
              </p>
              <p className="mt-3 border-t border-wabi-border pt-2.5 text-xs leading-relaxed text-wabi-fg-muted">
                {SAME_DAY_NOTE}
              </p>
            </div>
          </div>

        </div>
      </div>

      {/* 상세 갤러리 — 앞 네 장은 1:2:1(시안 B), 다섯 번째부터 불규칙(대표님 #613).
          상세 설명은 첫 사진 바로 아래에 놓인다. 대표(첫) 사진도 이 영역에 포함해
          노출한다(대표님) — 상단 히어로와 중복되지만 의도된 노출이다. */}
      <ProductGallery
        images={product.images}
        name={product.name}
        description={product.description}
      />

      {/* 사용 및 관리 (대표님 — 사진과 리뷰 사이). 대표님이 정리한 케어 카드
          (소재별 주의 + 자연스러운 변화 + 가전 가이드)를 그대로 옮긴 정적 안내. */}
      <ProductCareGuide />

      {/* 교환·반품 안내 (대표님 — 리뷰 위에 텍스트로 배치). 확정된 것만 요약
          (배송비 금액은 미정이라 제외, 허위표시 방지). 도자기 개체차 고지는
          클레임 예방에 특히 중요. 자세한 내용은 /legal/refund 링크. */}
      <section className="mt-14 max-w-2xl border-t border-wabi-border pt-8 text-sm">
        <h2 className="text-base font-medium text-wabi-fg">교환·반품 안내</h2>
        <div className="mt-4 space-y-3 font-numeric text-wabi-fg-muted">
          <p>
            도자기·유리 등 일부 기물은 소재와 제작 과정의 특성상 색상·질감·크기·
            굽의 형태에{" "}
            <strong className="font-medium text-wabi-fg">
              개체별 미세한 차이
            </strong>
            가 있을 수 있습니다. 이는 하자가 아닌 고유한 특성입니다.
          </p>
          <p>
            단순 변심에 의한 청약철회는 상품 수령 후{" "}
            <strong className="font-medium text-wabi-fg">7일 이내</strong>에
            요청할 수 있으며, 반품 배송비는 고객이 부담합니다.
          </p>
          <Link
            href="/legal/refund"
            className="inline-block underline underline-offset-2 hover:text-wabi-fg"
          >
            교환·환불 안내 자세히 보기 →
          </Link>
        </div>
      </section>

      {/* 리뷰 (대표님 피드백 — 게시판 3종) */}
      <ReviewSection productId={product.id} currentUserId={user?.id ?? null} />

      {/* 관련 상품 (WSB-012) */}
      {related.length > 0 && (
        <section className="mt-20">
          <h2 className="text-lg font-medium">관련 상품</h2>
          <ul className="mt-6 grid grid-cols-2 gap-6 md:grid-cols-4">
            {related.map((p) => (
              <li key={p.id}>
                <ProductCard product={p} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </Container>
  );
}
