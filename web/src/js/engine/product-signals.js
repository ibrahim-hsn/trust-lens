/**
 * Pure Product Trust signal evaluator.
 * Detects unrealistic discounts, scarcity/urgency tactics, fake countdowns,
 * and thin product descriptions.
 */

const URGENCY_PATTERNS = [
  { re: /only\s+\d+\s+(items?|pieces?|units?)\s+left/i, label: "Low-stock scarcity pressure" },
  { re: /(sale|offer|deal)\s+ends\s+in/i, label: "Countdown timer pressure" },
  { re: /\bhurry\b|\bact now\b|\blimited time only\b|\btoday only\b/i, label: "Urgency push language" },
  { re: /\d+\s+people\s+(are\s+)?viewing\s+this/i, label: "Live-viewer social pressure" }
];

export function evaluateProductSignals(productData = {}) {
  let productScore = 100;
  const signals = [];

  const listed = Number(productData.listedPrice);
  const original = Number(productData.originalPrice);
  let discountPct = Number(productData.discountPct);

  if ((!discountPct || Number.isNaN(discountPct)) && listed > 0 && original > listed) {
    discountPct = Math.round(((original - listed) / original) * 100);
  }

  if (!Number.isNaN(discountPct) && discountPct >= 75) {
    productScore -= 28;
    signals.push({
      ruleCode: "EXTREME_DISCOUNT",
      category: "product",
      severity: "danger",
      pointsDelta: -28,
      title: `Unrealistic Discount Claim (${discountPct}% Off)`,
      evidence: `A ${discountPct}% price cut is a common bait tactic used to rush buyers without verifying quality.`
    });
  } else if (!Number.isNaN(discountPct) && discountPct >= 55) {
    productScore -= 12;
    signals.push({
      ruleCode: "HIGH_DISCOUNT",
      category: "product",
      severity: "warn",
      pointsDelta: -12,
      title: `Steep Discount Claim (${discountPct}% Off)`,
      evidence: `Compare the listed price against two established retailers to verify the original price is not inflated.`
    });
  }

  const combinedCopy = `${productData.title || ""} ${productData.description || ""} ${productData.pageSnippet || ""}`;
  const matchedUrgency = URGENCY_PATTERNS.filter((p) => p.re.test(combinedCopy));

  if (productData.hasCountdownTimer || matchedUrgency.length >= 2) {
    productScore -= 22;
    signals.push({
      ruleCode: "EXCESSIVE_URGENCY",
      category: "product",
      severity: "danger",
      pointsDelta: -22,
      title: "High-Pressure Urgency & Scarcity Tactics",
      evidence: `Detected ${matchedUrgency.map((m) => m.label).join(", ") || "countdown timer cues"} designed to discourage careful checking.`
    });
  } else if (matchedUrgency.length === 1) {
    productScore -= 10;
    signals.push({
      ruleCode: "URGENCY_LANGUAGE",
      category: "product",
      severity: "warn",
      pointsDelta: -10,
      title: "Urgency Language Detected",
      evidence: `Listing uses "${matchedUrgency[0].label}" phrasing.`
    });
  }

  const descLen = String(productData.description || "").trim().length;
  if (descLen > 0 && descLen < 45) {
    productScore -= 12;
    signals.push({
      ruleCode: "THIN_DESCRIPTION",
      category: "product",
      severity: "warn",
      pointsDelta: -12,
      title: "Minimal Product Specification",
      evidence: "Product description is under 45 characters and lacks concrete materials, dimensions, or model details."
    });
  }

  if (signals.length === 0) {
    signals.push({
      ruleCode: "PRODUCT_SIGNALS_CLEAN",
      category: "product",
      severity: "ok",
      pointsDelta: 0,
      title: "No Extreme Pricing or Pressure Cues",
      evidence: "No unrealistic discount claims or aggressive scarcity language were detected."
    });
  }

  return {
    productScore: Math.max(0, Math.min(100, productScore)),
    discountPct: Number.isNaN(discountPct) ? null : discountPct,
    hasUrgency: matchedUrgency.length > 0 || Boolean(productData.hasCountdownTimer),
    hasCountdown: Boolean(productData.hasCountdownTimer) || /ends\s+in/i.test(combinedCopy),
    hasOnlyLeft: /only\s+\d+\s+(items?|pieces?|units?)\s+left/i.test(combinedCopy),
    productSignals: signals
  };
}
