import { evaluateWebsiteAndTransparency } from "./website-signals.js";
import { evaluateProductSignals } from "./product-signals.js";
import { evaluateReviewSignals } from "./review-signals.js";
import { evaluateScamBingo } from "./bingo.js";

/**
 * Master explainable rule-based Trust Score engine.
 * Weights: Website 30%, Review 30%, Product 20%, Transparency 20%.
 */
export function buildTrustReport({ siteData = {}, productData = {}, reviews = [] }) {
  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();

  const webEval = evaluateWebsiteAndTransparency(siteData);
  const productEval = evaluateProductSignals(productData);
  const reviewEval = evaluateReviewSignals(reviews, {
    registeredAt: siteData.registeredAt,
    domainAgeDays: siteData.domainAgeDays,
    registrar: siteData.registrar
  });

  const overallScore = Math.round(
    webEval.websiteScore * 0.3 +
      reviewEval.reviewScore * 0.3 +
      productEval.productScore * 0.2 +
      webEval.transparencyScore * 0.2
  );

  let cautionBand = "Low Caution";
  if (overallScore < 50) cautionBand = "High Caution";
  else if (overallScore < 75) cautionBand = "Moderate Caution";

  // Confidence level depends strictly on how much evidence was available
  let dataPoints = 0;
  if (typeof siteData.domainAgeDays === "number") dataPoints += 2;
  if (siteData.pageFetched !== false) dataPoints += 2;
  if (reviewEval.stats.total >= 8) dataPoints += 3;
  else if (reviewEval.stats.total >= 3) dataPoints += 1;

  let confidence = "Low";
  if (dataPoints >= 6) confidence = "High";
  else if (dataPoints >= 3) confidence = "Medium";

  const evidenceCards = [
    ...webEval.websiteSignals,
    ...productEval.productSignals,
    ...reviewEval.reviewSignals,
    ...webEval.transparencySignals
  ].sort((a, b) => a.pointsDelta - b.pointsDelta);

  const bingo = evaluateScamBingo({ siteData, productEval, reviewEval });
  const recommendations = buildRecommendations(evidenceCards, cautionBand);
  const endMs = typeof performance !== "undefined" ? performance.now() : Date.now();

  return {
    overallScore,
    cautionBand,
    confidence,
    categories: {
      website: webEval.websiteScore,
      product: productEval.productScore,
      review: reviewEval.reviewScore,
      transparency: webEval.transparencyScore
    },
    evidenceCards,
    dna: reviewEval.dna,
    timeline: reviewEval.timeline,
    bingo,
    stats: reviewEval.stats,
    recommendations,
    durationMs: Math.max(1, Math.round(endMs - startMs)),
    disclaimer:
      "TrustLens provides an explainable risk assessment based on measurable signals—not a legal declaration that a seller or review is fraudulent."
  };
}

function buildRecommendations(cards, cautionBand) {
  const recs = [];
  const codes = new Set(cards.map((c) => c.ruleCode));

  if (codes.has("NO_HTTPS") || codes.has("SAFE_BROWSING_FLAG")) {
    recs.push("Do not enter card numbers, passwords, or personal details on this URL.");
  }
  if (codes.has("DOMAIN_VERY_NEW") || codes.has("DOMAIN_YOUNG")) {
    recs.push("Prefer Cash on Delivery or a buyer-protected payment method rather than advance transfer.");
  }
  if (codes.has("DUPLICATE_REVIEWS") || codes.has("REVIEW_BURST")) {
    recs.push("Cross-check independent reviews on Trustpilot, Reddit, or Google Maps before ordering.");
  }
  if (codes.has("MISSING_RETURN_POLICY") || codes.has("MISSING_CONTACT")) {
    recs.push("Message the seller for their written return window and physical office/dispatch address.");
  }
  if (codes.has("EXTREME_DISCOUNT") || codes.has("EXCESSIVE_URGENCY")) {
    recs.push("Ignore countdown pressure and compare the product price across at least two established stores.");
  }

  if (recs.length === 0) {
    recs.push(
      cautionBand === "Low Caution"
        ? "Keep a screenshot of the listing price and return policy before completing checkout."
        : "Ask the seller for an unedited photo or short video of the physical product before paying."
    );
  }
  return recs.slice(0, 4);
}
