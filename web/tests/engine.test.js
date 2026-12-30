import test from "node:test";
import assert from "node:assert/strict";
import { parseCsvReviews, parseManualReviews, scoreSentiment } from "../src/js/engine/text-utils.js";
import { buildTrustReport } from "../src/js/engine/scoring.js";
import { extractSignalsFromHtml } from "../functions/api/fetch-site.js";

test("parseCsvReviews handles headers, ratings, dates, and quoted commas", () => {
  const csv = [
    'rating,date,author,text',
    '5,2026-10-01,Amina,"Warm cotton hoodie, stitching is neat and true to size."',
    '2,2026-10-05,Bilal,"Zipper jammed after two washes, disappointed."'
  ].join("\n");

  const parsed = parseCsvReviews(csv);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].rating, 5);
  assert.equal(parsed[0].date, "2026-10-01");
  assert.match(parsed[0].text, /stitching is neat/);
  assert.equal(parsed[1].rating, 2);
});

test("parseManualReviews parses pipe-delimited and plain lines", () => {
  const raw = "5 | 2026-11-01 | Solid leather wallet.\nArrived quickly in good packaging.";
  const parsed = parseManualReviews(raw);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].rating, 5);
  assert.equal(parsed[0].date, "2026-11-01");
  assert.equal(parsed[1].rating, null);
});

test("scoreSentiment differentiates positive, negative, and negated text", () => {
  assert.ok(scoreSentiment("Great quality and fast reliable delivery") > 0.5);
  assert.ok(scoreSentiment("Terrible fake junk arrived broken and damaged") < -0.5);
  assert.ok(scoreSentiment("Not good at all, very disappointed") < 0);
});

test("buildTrustReport scores a clean established store as Low Caution", () => {
  const report = buildTrustReport({
    siteData: {
      url: "https://established-books.pk/item/1",
      isHttps: true,
      domainAgeDays: 1200,
      registeredAt: "2023-06-01",
      pageFetched: true,
      policies: {
        hasContact: true,
        hasReturnPolicy: true,
        hasPhysicalAddress: true,
        hasPrivacyPolicy: true,
        hasShippingPolicy: true
      }
    },
    productData: {
      title: "Hardcover Design Systems Handbook",
      description: "320-page hardcover print edition with stitched binding and matte paper.",
      listedPrice: 2800,
      originalPrice: 3200
    },
    reviews: [
      { rating: 5, date: "2026-06-10", text: "Paper quality is thick and diagrams printed sharply." },
      { rating: 4, date: "2026-07-02", text: "Arrived in four days to Lahore, minor corner crease." },
      { rating: 5, date: "2026-07-19", text: "Helpful reference chapters on typography grids." },
      { rating: 3, date: "2026-08-03", text: "Good content overall, wish it included more CSS examples." },
      { rating: 5, date: "2026-08-25", text: "Solid binding and clean packaging from the bookstore." },
      { rating: 4, date: "2026-09-12", text: "Worth the price for university coursework." }
    ]
  });

  assert.ok(report.overallScore >= 80, `Expected >= 80, got ${report.overallScore}`);
  assert.equal(report.cautionBand, "Low Caution");
  assert.equal(report.bingo.hitCount, 0);
  assert.equal(report.dna.length, 6);
});

test("buildTrustReport flags suspicious store with duplicates, burst, young domain, and 85% discount", () => {
  const report = buildTrustReport({
    siteData: {
      url: "http://flash-mega-deals-shop.xyz/promo",
      isHttps: false,
      domainAgeDays: 12,
      registeredAt: "2026-12-15",
      pageFetched: true,
      policies: {
        hasContact: false,
        hasReturnPolicy: false,
        hasPhysicalAddress: false,
        hasPrivacyPolicy: false,
        hasShippingPolicy: false
      }
    },
    productData: {
      title: "Luxury Smartwatch — Only 3 items left! Sale ends in 04:12",
      description: "Best watch.",
      listedPrice: 1500,
      originalPrice: 10000,
      hasCountdownTimer: true
    },
    reviews: [
      { rating: 5, date: "2026-12-16", text: "I was skeptical at first but this watch exceeded all expectations game changer" },
      { rating: 5, date: "2026-12-16", text: "I was skeptical at first but this watch exceeded all expectations must have" },
      { rating: 5, date: "2026-12-16", text: "Exceeded all expectations best product ever highly recommend to everyone" },
      { rating: 5, date: "2026-12-17", text: "Best product ever worth every single penny five stars all the way" },
      { rating: 5, date: "2026-12-17", text: "Terrible broken plastic junk arrived damaged never buying again" },
      { rating: 5, date: "2026-12-17", text: "Amazing product fast shipping look no further top notch quality" }
    ]
  });

  assert.ok(report.overallScore < 50, `Expected < 50, got ${report.overallScore}`);
  assert.equal(report.cautionBand, "High Caution");
  assert.ok(report.bingo.hitCount >= 5, `Expected >= 5 bingo hits, got ${report.bingo.hitCount}`);
  assert.ok(report.evidenceCards.some((c) => c.ruleCode === "REVIEW_BURST"));
  assert.ok(report.evidenceCards.some((c) => c.ruleCode === "DUPLICATE_REVIEWS"));
  assert.ok(report.evidenceCards.some((c) => c.ruleCode === "SENTIMENT_MISMATCH"));
});

test("extractSignalsFromHtml detects footer policies beyond 120KB HTML size", () => {
  const filler = "<div>" + "product catalog item ".repeat(7500) + "</div>"; // > 150KB
  const html = `<!doctype html><html><head><title>Khaadi Style Store</title></head><body>${filler}
    <footer>
      <a href="/pages/contact-us">Contact Us</a>
      <a href="/policies/refund-policy">Returns &amp; Exchanges</a>
      <a href="/policies/shipping-policy">Shipping &amp; Delivery</a>
      <a href="/policies/privacy-policy">Privacy Policy</a>
      <p>Head Office: Gulberg III, Lahore, Pakistan</p>
    </footer></body></html>`;

  const { policies } = extractSignalsFromHtml(html);
  assert.equal(policies.hasContact, true);
  assert.equal(policies.hasReturnPolicy, true);
  assert.equal(policies.hasShippingPolicy, true);
  assert.equal(policies.hasPrivacyPolicy, true);
  assert.equal(policies.hasPhysicalAddress, true);
});
