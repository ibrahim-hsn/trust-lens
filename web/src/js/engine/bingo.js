/**
 * Scam Pattern Bingo matcher (Proposal Section 4).
 */
export function evaluateScamBingo({ siteData, productEval, reviewEval }) {
  const policies = siteData?.policies || {};
  const ageDays = typeof siteData?.domainAgeDays === "number" ? siteData.domainAgeDays : null;

  const tiles = [
    {
      id: "only_left",
      label: '"Only three items left"',
      hit: Boolean(productEval.hasOnlyLeft),
      reason: "Scarcity pressure phrasing found in listing copy."
    },
    {
      id: "countdown",
      label: "Permanent countdown timer",
      hit: Boolean(productEval.hasCountdown),
      reason: "Countdown or flash-sale urgency detected."
    },
    {
      id: "huge_discount",
      label: "75–90% discount",
      hit: typeof productEval.discountPct === "number" && productEval.discountPct >= 75,
      reason: `Extreme ${productEval.discountPct || 0}% markdown claimed.`
    },
    {
      id: "no_address",
      label: "No physical address",
      hit: siteData?.pageFetched !== false && policies.hasPhysicalAddress === false,
      reason: "No verifiable street or city address detected."
    },
    {
      id: "new_domain",
      label: "Newly registered domain",
      hit: ageDays !== null && ageDays < 90,
      reason: `Domain is ${ageDays ?? "?"} days old.`
    },
    {
      id: "only_five_star",
      label: "Only five-star reviews",
      hit: reviewEval.stats.total >= 5 && reviewEval.stats.fiveStarPct >= 95,
      reason: `${reviewEval.stats.fiveStarPct}% of rated reviews are 5-star.`
    },
    {
      id: "copied_wording",
      label: "Copied review wording",
      hit: reviewEval.stats.duplicateClustered >= 2,
      reason: `${reviewEval.stats.duplicateClustered} reviews share duplicated phrasing.`
    }
  ];

  return {
    tiles,
    hitCount: tiles.filter((t) => t.hit).length
  };
}
