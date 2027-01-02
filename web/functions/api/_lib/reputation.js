/**
 * Live external reputation fetcher (Reddit public search JSON + Trustpilot public JSON-LD).
 * Runs with strict 3.5s timeouts and fail-open behavior so scans never hang if a site blocks cloud IPs.
 */

export function extractBrandTerms(domain = "", sellerName = "", targetName = "") {
  const cleanDomain = String(domain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];

  const rootBrand = cleanDomain
    ? cleanDomain.split(".")[0].replace(/[-_]+/g, " ").trim()
    : "";

  const cleanSeller = String(sellerName || "").trim();
  const primaryQuery = cleanSeller || cleanDomain || String(targetName || "").trim();
  const fallbackQuery =
    !cleanSeller && rootBrand && rootBrand.length >= 3 && rootBrand !== cleanDomain
      ? rootBrand
      : "";

  return { cleanDomain, rootBrand, primaryQuery, fallbackQuery };
}

async function queryRedditJson(query) {
  if (!query || query.length < 2) return [];
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=relevance&t=all&limit=6`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "web:TrustLens:v2.0 (consumer-protection-research)",
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(3500)
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => null);
  const children = data?.data?.children;
  if (!Array.isArray(children)) return [];

  return children
    .map((c) => c?.data)
    .filter((p) => p && p.title && p.permalink)
    .slice(0, 5)
    .map((p) => ({
      title: String(p.title).slice(0, 140),
      subreddit: p.subreddit ? `r/${p.subreddit}` : "Reddit",
      score: typeof p.score === "number" ? p.score : 0,
      numComments: typeof p.num_comments === "number" ? p.num_comments : 0,
      snippet: String(p.selftext || "").replace(/\s+/g, " ").trim().slice(0, 220),
      url: `https://www.reddit.com${p.permalink}`
    }));
}

async function fetchRedditThreads(primaryQuery, fallbackQuery) {
  try {
    let threads = await queryRedditJson(primaryQuery);
    if (threads.length === 0 && fallbackQuery) {
      threads = await queryRedditJson(fallbackQuery);
    }
    return threads;
  } catch {
    return [];
  }
}

async function fetchTrustpilotSummary(cleanDomain) {
  if (!cleanDomain || !cleanDomain.includes(".")) return null;
  const url = `https://www.trustpilot.com/review/${encodeURIComponent(cleanDomain)}`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; TrustLens/2.0; +https://trust-lens-web.vercel.app)",
        Accept: "text/html"
      },
      signal: AbortSignal.timeout(3500)
    });
    if (!res.ok) return null;
    const html = await res.text();
    const ratingMatch = html.match(/"ratingValue"\s*:\s*"?([0-9.]+)"?/i);
    const countMatch = html.match(/"reviewCount"\s*:\s*"?([0-9,]+)"?/i);
    if (!ratingMatch && !countMatch) return null;

    const snippets = [];
    const bodyRe = /"reviewBody"\s*:\s*"((?:[^"\\]|\\.){20,240})"/g;
    let m;
    while ((m = bodyRe.exec(html)) !== null && snippets.length < 3) {
      const cleaned = m[1].replace(/\\n/g, " ").replace(/\\"/g, '"').replace(/\s+/g, " ").trim();
      if (cleaned) snippets.push(cleaned);
    }

    return {
      url,
      ratingValue: ratingMatch ? Number(ratingMatch[1]) : null,
      reviewCount: countMatch ? Number(String(countMatch[1]).replace(/,/g, "")) : null,
      sampleSnippets: snippets
    };
  } catch {
    return null;
  }
}

export async function fetchLiveExternalSignals({ domain = "", sellerName = "", targetName = "" } = {}) {
  const { cleanDomain, primaryQuery, fallbackQuery } = extractBrandTerms(domain, sellerName, targetName);
  const [redditRes, tpRes] = await Promise.allSettled([
    fetchRedditThreads(primaryQuery, fallbackQuery),
    fetchTrustpilotSummary(cleanDomain)
  ]);

  const redditThreads = redditRes.status === "fulfilled" ? redditRes.value : [];
  const trustpilotLive = tpRes.status === "fulfilled" ? tpRes.value : null;

  const directSources = [];
  if (trustpilotLive?.url) {
    directSources.push({
      title: trustpilotLive.ratingValue
        ? `Trustpilot (${trustpilotLive.ratingValue}/5)`
        : "Trustpilot Profile",
      url: trustpilotLive.url
    });
  }
  for (const t of redditThreads.slice(0, 3)) {
    directSources.push({
      title: `${t.subreddit}: ${t.title.slice(0, 42)}`,
      url: t.url
    });
  }

  return { redditThreads, trustpilotLive, directSources };
}
