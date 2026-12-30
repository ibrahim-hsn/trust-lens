(() => {
  /**
   * On-demand page snapshot extractor for TrustLens v0.3.1.
   * Extracts canonical URL, marketplace seller stats (Daraz/Amazon),
   * total review counts, and visible reviews/images deterministically.
   */
  const cleanText = (str) => (str || "").replace(/\s+/g, " ").trim();

  const url = window.location.href;
  const canonicalHref =
    document.querySelector('link[rel="canonical"]')?.getAttribute("href") || "";
  let canonicalUrl = url;
  try {
    const parsed = new URL(canonicalHref || url, window.location.origin);
    canonicalUrl = `${parsed.origin}${parsed.pathname}`;
  } catch {
    canonicalUrl = url.split("?")[0];
  }

  const hostname = window.location.hostname.toLowerCase();
  const protocol = window.location.protocol;
  const pathname = window.location.pathname;

  const MARKETPLACES = [
    { match: "daraz.", name: "Daraz" },
    { match: "amazon.", name: "Amazon" },
    { match: "aliexpress.", name: "AliExpress" },
    { match: "ebay.", name: "eBay" },
    { match: "etsy.", name: "Etsy" },
    { match: "temu.", name: "Temu" },
    { match: "shopee.", name: "Shopee" },
    { match: "noon.", name: "Noon" },
    { match: "flipkart.", name: "Flipkart" },
    { match: "walmart.", name: "Walmart" }
  ];

  const marketplaceHit = MARKETPLACES.find((m) => hostname.includes(m.match));
  const isMarketplace = Boolean(marketplaceHit);
  const marketplaceName = marketplaceHit ? marketplaceHit.name : null;

  const isInstagram = hostname.includes("instagram.com");
  const isFacebook = hostname.includes("facebook.com");
  const isTikTok = hostname.includes("tiktok.com");
  const isSocialStore = isInstagram || isFacebook || isTikTok;

  let socialHandle = null;
  if (isInstagram) {
    const seg = pathname.split("/").filter(Boolean)[0];
    if (seg && !["p", "reel", "reels", "stories", "explore", "accounts"].includes(seg)) {
      socialHandle = `@${seg.replace(/^@/, "")}`;
    } else {
      const headerLink = document.querySelector('header a[href^="/"]')?.getAttribute("href");
      const hSeg = headerLink?.split("/").filter(Boolean)[0];
      if (hSeg) socialHandle = `@${hSeg}`;
    }
  } else if (isTikTok) {
    const seg = pathname.split("/").filter(Boolean)[0];
    if (seg && seg.startsWith("@")) socialHandle = seg;
  }

  // Extract individual marketplace seller name & rating metrics
  let sellerName = null;
  let sellerScoreText = null;
  let sellerPositivePct = null;

  if (isMarketplace) {
    const sellerSelectors = [
      ".seller-name__detail-name",
      '[class*="seller-name"] a',
      '[class*="seller-name"]',
      ".pdp-seller-info-pc a",
      "#sellerProfileTriggerId",
      "#bylineInfo",
      '[class*="store-name"]',
      '[data-testid*="seller"]'
    ];
    for (const sel of sellerSelectors) {
      const found = cleanText(document.querySelector(sel)?.innerText);
      if (found && found.length >= 2 && found.length <= 60) {
        sellerName = found.replace(/^(sold by|visit the|store:?)\s+/i, "").trim();
        break;
      }
    }

    if (!sellerName) {
      const soldByMatch = (document.body?.innerText || "").match(
        /Sold by\s*[:\n]?\s*([^\n|]{2,45})/i
      );
      if (soldByMatch?.[1]) sellerName = cleanText(soldByMatch[1]);
    }

    const sellerBox = document.querySelector(
      '.pdp-seller-info-pc, [class*="seller-info"], #merchant-info'
    );
    const sellerBoxText = cleanText(sellerBox?.innerText || "");
    if (sellerBoxText) {
      sellerScoreText = sellerBoxText.slice(0, 160);
      const pctMatch = sellerBoxText.match(/(\d{1,3})\s*%/);
      if (pctMatch) sellerPositivePct = Number(pctMatch[1]);
    }
  }

  const ogTitle = document.querySelector('meta[property="og:title"]')?.content;
  const ogDesc = document.querySelector('meta[property="og:description"]')?.content;
  const h1Text = document.querySelector("h1")?.innerText;
  const title = cleanText(
    socialHandle ? `${socialHandle} — ${ogTitle || document.title}` : ogTitle || h1Text || document.title
  ).slice(0, 160);

  let aggregateRating = null;
  let detectedPrice = null;
  const jsonLdReviews = [];

  document.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
    try {
      const parsed = JSON.parse(script.textContent || "");
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const graph = Array.isArray(item?.["@graph"]) ? item["@graph"] : [item];
        for (const node of graph) {
          if (node?.offers && !detectedPrice) {
            const offer = Array.isArray(node.offers) ? node.offers[0] : node.offers;
            if (offer?.price) {
              detectedPrice = `${offer.priceCurrency || ""} ${offer.price}`.trim();
            }
          }
          if (node?.aggregateRating && !aggregateRating) {
            aggregateRating = {
              ratingValue: node.aggregateRating.ratingValue ?? null,
              reviewCount:
                node.aggregateRating.reviewCount ??
                node.aggregateRating.ratingCount ??
                null
            };
          }
          if (Array.isArray(node?.review)) {
            for (const rev of node.review) {
              const body = cleanText(rev?.reviewBody || rev?.description);
              if (body.length >= 15) {
                jsonLdReviews.push({
                  text: body.slice(0, 600),
                  date: rev?.datePublished || null,
                  rating: rev?.reviewRating?.ratingValue ?? null
                });
              }
            }
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  });

  // Fallback for Daraz / Amazon total ratings link (e.g. "Ratings 321")
  if (!aggregateRating?.reviewCount) {
    const ratingEl = document.querySelector(
      ".pdp-review-summary__link, #acrCustomerReviewText, [class*='review-summary']"
    );
    const ratingTxt = cleanText(ratingEl?.innerText || "");
    const numMatch = ratingTxt.match(/(\d[\d,]*)/);
    if (numMatch) {
      aggregateRating = {
        ratingValue: aggregateRating?.ratingValue ?? null,
        reviewCount: Number(numMatch[1].replace(/,/g, ""))
      };
    }
  }

  if (!detectedPrice) {
    const priceEl = document.querySelector(
      '[itemprop="price"], .pdp-price, [class*="product-price"], [class*="price--"]'
    );
    if (priceEl) {
      const candidate = cleanText(priceEl.getAttribute("content") || priceEl.innerText).slice(0, 36);
      if (candidate) detectedPrice = candidate;
    }
  }

  const links = Array.from(document.querySelectorAll("a[href]")).map((a) => ({
    href: (a.getAttribute("href") || "").toLowerCase(),
    text: cleanText(a.innerText).toLowerCase()
  }));

  const hasLinkOrText = (keywords) =>
    links.some((l) => keywords.some((k) => l.href.includes(k) || l.text.includes(k)));

  const bodyTextLower = cleanText(document.body?.innerText || "").toLowerCase();
  const footerTextLower = cleanText(
    document.querySelector("footer")?.innerText || ""
  ).toLowerCase();

  const sellerSignals = {
    isHttps: protocol === "https:",
    isMarketplace,
    marketplaceName,
    sellerName,
    sellerScoreText,
    sellerPositivePct,
    isSocialStore,
    socialHandle,
    hasContact:
      !isMarketplace &&
      (hasLinkOrText(["contact", "mailto:", "tel:", "whatsapp", "wa.me", "support"]) ||
        /\b(whatsapp|email|helpline|support@|dm for order)\b/.test(bodyTextLower)),
    hasReturnPolicy:
      hasLinkOrText(["return", "refund", "exchange", "warranty"]) ||
      /\b(return policy|refund policy|days? return|no return|exchange policy)\b/.test(bodyTextLower),
    hasPrivacyPolicy: hasLinkOrText(["privacy"]),
    hasTerms: hasLinkOrText(["terms", "conditions", "tos"]),
    hasAddressHint:
      !isMarketplace &&
      /\b(street|road|block|sector|suite|floor|avenue|lahore|karachi|islamabad|rawalpindi|postal|zip)\b/.test(
        footerTextLower || bodyTextLower.slice(-1200)
      )
  };

  const reviewSelectors = isSocialStore
    ? ['ul li span[dir="auto"]', 'div[role="button"] span', 'article span[dir="auto"]']
    : [
        '[itemprop="reviewBody"]',
        '[itemprop="review"]',
        ".mod-reviews .item-content .content",
        ".jdgm-rev__body",
        ".spr-review-content-body",
        '[data-hook="review-body"]',
        '[data-testid*="review"]',
        '[class*="review-body"]',
        '[class*="review-text"]',
        '[class*="review-content"]',
        '[class*="customer-review"]'
      ];

  const seenReviewTexts = new Set();
  const domReviews = [];

  for (const rev of jsonLdReviews) {
    if (!seenReviewTexts.has(rev.text)) {
      seenReviewTexts.add(rev.text);
      domReviews.push(rev);
    }
  }

  for (const sel of reviewSelectors) {
    document.querySelectorAll(sel).forEach((el) => {
      if (domReviews.length >= 20) return;
      const text = cleanText(el.innerText);
      if (text.length < 18 || text.length > 600) return;
      if (seenReviewTexts.has(text)) return;
      seenReviewTexts.add(text);
      domReviews.push({ text, date: null, rating: null });
    });
  }

  const reviewImgCount = document.querySelectorAll(
    '[class*="review"] img, [id*="review"] img, .jdgm-rev__pic-img, .pdp-mod-review img'
  ).length;

  const imageUrls = new Set();
  const ogImage = document.querySelector('meta[property="og:image"]')?.content;
  if (ogImage && ogImage.startsWith("http")) {
    imageUrls.add(ogImage);
  }

  document.querySelectorAll("img").forEach((img) => {
    if (imageUrls.size >= 5) return;
    const src = img.currentSrc || img.src || "";
    if (!src.startsWith("http") || src.endsWith(".svg")) return;
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w >= 170 && h >= 170) {
      imageUrls.add(src);
    }
  });

  const textParts = [
    ogDesc ? `Summary: ${cleanText(ogDesc)}` : "",
    cleanText(document.body?.innerText || "")
  ].filter(Boolean);

  return {
    url,
    canonicalUrl,
    hostname,
    protocol,
    title,
    detectedPrice,
    aggregateRating,
    sellerSignals,
    reviews: domReviews,
    reviewImgCount,
    images: Array.from(imageUrls),
    textExcerpt: textParts.join(" | ").slice(0, 1800)
  };
})();
