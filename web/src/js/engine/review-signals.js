import {
  tokenize,
  buildShingles,
  jaccardSimilarity,
  scoreSentiment,
  findGenericPhrases
} from "./text-utils.js";

/**
 * Pure Review Authenticity Analyzer.
 * Evaluates duplicate clusters, generic wording, rating-sentiment mismatch,
 * five-star concentration, date bursts, uniform review lengths, and timeline anomalies.
 * Also produces Review DNA blocks and Scam Timeline events.
 */
export function evaluateReviewSignals(reviews = [], context = {}) {
  const list = Array.isArray(reviews) ? reviews.filter((r) => r?.text?.trim().length >= 6) : [];
  const signals = [];
  let reviewScore = 100;

  if (list.length === 0) {
    return {
      reviewScore: 65,
      reviewSignals: [
        {
          ruleCode: "NO_REVIEWS_PROVIDED",
          severity: "warn",
          pointsDelta: -35,
          title: "No Reviews Provided for Analysis",
          evidence: "Paste customer reviews or upload a CSV file to run similarity, burst, and sentiment checks."
        }
      ],
      dna: [],
      timeline: buildTimeline(context, [], null),
      stats: {
        total: 0,
        duplicateClustered: 0,
        fiveStarPct: 0,
        burstPct: 0,
        mismatchCount: 0,
        genericCount: 0
      }
    };
  }

  // Precompute per-review metrics
  const shingles = list.map((r) => buildShingles(r.text, 3));
  const sentiments = list.map((r) => scoreSentiment(r.text));
  const wordCounts = list.map((r) => tokenize(r.text).length);
  const genericHits = list.map((r) => findGenericPhrases(r.text));

  // 1. Similarity clustering (Jaccard >= 0.42 on 3-word shingles)
  const clusterId = new Array(list.length).fill(-1);
  let nextCluster = 1;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const sim = jaccardSimilarity(shingles[i], shingles[j]);
      if (sim >= 0.42) {
        if (clusterId[i] === -1 && clusterId[j] === -1) {
          clusterId[i] = nextCluster;
          clusterId[j] = nextCluster;
          nextCluster++;
        } else if (clusterId[i] !== -1) {
          clusterId[j] = clusterId[i];
        } else {
          clusterId[i] = clusterId[j];
        }
      }
    }
  }

  const duplicateClustered = clusterId.filter((c) => c !== -1).length;
  const dupRatio = duplicateClustered / list.length;

  if (duplicateClustered >= 2) {
    const penalty = dupRatio >= 0.4 ? 30 : 18;
    reviewScore -= penalty;
    signals.push({
      ruleCode: "DUPLICATE_REVIEWS",
      severity: dupRatio >= 0.4 ? "danger" : "warn",
      pointsDelta: -penalty,
      title: `Repeated Review Wording (${duplicateClustered} of ${list.length} reviews)`,
      evidence: `${Math.round(dupRatio * 100)}% of reviews share high 3-word shingle overlap, suggesting copied or template feedback.`
    });
  }

  // 2. Five-star concentration
  const rated = list.filter((r) => typeof r.rating === "number" && r.rating >= 1 && r.rating <= 5);
  const fiveStars = rated.filter((r) => r.rating === 5).length;
  const fiveStarPct = rated.length ? Math.round((fiveStars / rated.length) * 100) : 0;

  if (rated.length >= 6 && fiveStarPct >= 92) {
    reviewScore -= 18;
    signals.push({
      ruleCode: "FIVE_STAR_CONCENTRATION",
      severity: "warn",
      pointsDelta: -18,
      title: `Unnatural Five-Star Concentration (${fiveStarPct}%)`,
      evidence: `${fiveStars} of ${rated.length} rated reviews are 5-star with almost no moderate or critical feedback.`
    });
  }

  // 3. Rating and sentiment mismatch
  const mismatches = [];
  list.forEach((r, idx) => {
    if (typeof r.rating !== "number") return;
    const s = sentiments[idx];
    if ((r.rating >= 4 && s <= -0.35) || (r.rating <= 2 && s >= 0.35)) {
      mismatches.push(idx);
    }
  });

  if (mismatches.length >= 1) {
    const penalty = mismatches.length >= 2 ? 16 : 9;
    reviewScore -= penalty;
    signals.push({
      ruleCode: "SENTIMENT_MISMATCH",
      severity: mismatches.length >= 2 ? "danger" : "warn",
      pointsDelta: -penalty,
      title: `Rating & Sentiment Mismatch (${mismatches.length} review${mismatches.length > 1 ? "s" : ""})`,
      evidence: "Text sentiment contradicts the assigned star rating (e.g., negative text paired with a 5-star rating)."
    });
  }

  // 4. Sudden review bursts (within any 2-day window)
  const dated = list
    .map((r, idx) => ({ idx, ms: r.date ? Date.parse(r.date) : NaN, date: r.date }))
    .filter((d) => !Number.isNaN(d.ms))
    .sort((a, b) => a.ms - b.ms);

  let maxBurstCount = 0;
  let burstStartDate = null;
  const TWO_DAYS_MS = 2 * 86400000;

  for (let i = 0; i < dated.length; i++) {
    let j = i;
    while (j < dated.length && dated[j].ms - dated[i].ms <= TWO_DAYS_MS) j++;
    const count = j - i;
    if (count > maxBurstCount) {
      maxBurstCount = count;
      burstStartDate = dated[i].date;
    }
  }

  const burstPct = dated.length >= 4 ? Math.round((maxBurstCount / dated.length) * 100) : 0;
  if (dated.length >= 5 && burstPct >= 65) {
    reviewScore -= 22;
    signals.push({
      ruleCode: "REVIEW_BURST",
      severity: "danger",
      pointsDelta: -22,
      title: "Review Burst Detected",
      evidence: `${burstPct}% of dated reviews (${maxBurstCount} of ${dated.length}) were posted within a 2-day window starting ${burstStartDate}.`
    });
  }

  // 5. Timeline contradiction: reviews pre-dating domain registration
  if (context.registeredAt && dated.length > 0) {
    const regMs = Date.parse(context.registeredAt);
    const beforeDomain = dated.filter((d) => d.ms < regMs - 86400000);
    if (beforeDomain.length > 0) {
      reviewScore -= 20;
      signals.push({
        ruleCode: "REVIEWS_PREDATE_DOMAIN",
        category: "review",
        severity: "danger",
        pointsDelta: -20,
        title: "Reviews Pre-Date Domain Registration",
        evidence: `${beforeDomain.length} review(s) are dated before the domain's registration on ${String(context.registeredAt).slice(0, 10)}.`
      });
    }
  }

  // 6. Generic / promotional wording & lack of product specifics
  const genericCount = genericHits.filter((g) => g.length > 0).length;
  const veryShortCount = wordCounts.filter((wc) => wc <= 5).length;

  if (list.length >= 4 && genericCount / list.length >= 0.35) {
    reviewScore -= 14;
    signals.push({
      ruleCode: "GENERIC_WORDING",
      severity: "warn",
      pointsDelta: -14,
      title: `Excessively Generic Promotional Wording (${genericCount} reviews)`,
      evidence: "Multiple reviews rely on cliché marketing phrases rather than concrete product details."
    });
  } else if (list.length >= 5 && veryShortCount / list.length >= 0.65) {
    reviewScore -= 10;
    signals.push({
      ruleCode: "LOW_DETAIL_REVIEWS",
      severity: "warn",
      pointsDelta: -10,
      title: "Reviews Lack Product-Specific Details",
      evidence: `${veryShortCount} of ${list.length} reviews are 5 words or fewer, offering little real usage evidence.`
    });
  }

  // 7. Suspiciously uniform review lengths
  if (list.length >= 6) {
    const mean = wordCounts.reduce((a, b) => a + b, 0) / wordCounts.length;
    const variance =
      wordCounts.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / wordCounts.length;
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;
    if (cv < 0.16 && mean >= 7) {
      reviewScore -= 10;
      signals.push({
        ruleCode: "UNIFORM_LENGTHS",
        severity: "warn",
        pointsDelta: -10,
        title: "Suspiciously Similar Review Lengths",
        evidence: `Review word counts cluster tightly around ${Math.round(mean)} words (CV ${cv.toFixed(2)}), which can indicate templated generation.`
      });
    }
  }

  if (signals.length === 0) {
    signals.push({
      ruleCode: "REVIEWS_NATURAL",
      severity: "ok",
      pointsDelta: 0,
      title: `Natural Review Distribution (${list.length} analyzed)`,
      evidence: "No duplicate clusters, sudden date bursts, or rating-sentiment contradictions were detected."
    });
  }

  // Build Review DNA blocks (1 colored block per review)
  const mismatchSet = new Set(mismatches);
  const dna = list.map((r, idx) => {
    let type = "normal";
    if (clusterId[idx] !== -1) type = "cluster";
    else if (mismatchSet.has(idx)) type = "mismatch";
    else if (genericHits[idx].length > 0) type = "generic";

    return {
      index: idx + 1,
      rating: r.rating,
      date: r.date || null,
      author: r.author || `Reviewer #${idx + 1}`,
      sentiment: sentiments[idx],
      wordCount: wordCounts[idx],
      clusterId: clusterId[idx],
      type,
      excerpt: r.text.slice(0, 160)
    };
  });

  const timeline = buildTimeline(context, dated, burstPct >= 65 ? { burstStartDate, maxBurstCount, burstPct } : null);

  return {
    reviewScore: Math.max(0, Math.min(100, reviewScore)),
    reviewSignals: signals,
    dna,
    timeline,
    stats: {
      total: list.length,
      duplicateClustered,
      fiveStarPct,
      burstPct,
      mismatchCount: mismatches.length,
      genericCount
    }
  };
}

function buildTimeline(context, datedReviews, burstInfo) {
  const events = [];
  if (context.registeredAt) {
    events.push({
      date: String(context.registeredAt).slice(0, 10),
      label: "Domain Registered",
      detail: context.registrar ? `Registrar: ${context.registrar}` : "ICANN RDAP record",
      severity: typeof context.domainAgeDays === "number" && context.domainAgeDays < 90 ? "warn" : "ok"
    });
  }
  if (datedReviews.length > 0) {
    events.push({
      date: datedReviews[0].date,
      label: "Earliest Review Posted",
      detail: `First of ${datedReviews.length} dated reviews in dataset`,
      severity: "ok"
    });
  }
  if (burstInfo) {
    events.push({
      date: burstInfo.burstStartDate,
      label: `Review Burst (${burstInfo.burstPct}% in 2 days)`,
      detail: `${burstInfo.maxBurstCount} reviews clustered around this date`,
      severity: "danger"
    });
  }
  if (datedReviews.length > 1) {
    events.push({
      date: datedReviews[datedReviews.length - 1].date,
      label: "Most Recent Review",
      detail: "Latest timestamp in submitted reviews",
      severity: "ok"
    });
  }
  events.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return events;
}
