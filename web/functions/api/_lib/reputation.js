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
  // People on Reddit almost always discuss the brand name (e.g. "coolkapray"), not "coolkapray.com"
  const primaryQuery = cleanSeller || (rootBrand.length >= 3 ? rootBrand : cleanDomain) || String(targetName || "").trim();
  const fallbackQuery =
    !cleanSeller && cleanDomain && cleanDomain !== primaryQuery ? cleanDomain : "";

  return { cleanDomain, rootBrand, primaryQuery, fallbackQuery };
}

async function queryDuckDuckGoReddit(query) {
  if (!query || query.length < 2) return [];
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:reddit.com "${query}"`)}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
        Accept: "text/html"
      },
      signal: AbortSignal.timeout(3500)
    });
    if (!res.ok) return [];
    const html = await res.text();
    const threads = [];
    const linkRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html)) !== null && threads.length < 5) {
      let rawHref = m[1].replace(/&amp;/g, "&");
      const uddg = rawHref.match(/[?&]uddg=([^&]+)/);
      if (uddg) {
        try {
          rawHref = decodeURIComponent(uddg[1]);
        } catch {
          // keep rawHref
        }
      }
      if (!rawHref.includes("reddit.com/r/")) continue;
      const title = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
      const subMatch = rawHref.match(/reddit\.com\/(r\/[^/?#]+)/i);
      threads.push({
        title: title || "Reddit discussion",
        subreddit: subMatch ? subMatch[1] : "Reddit",
        score: null,
        numComments: null,
        snippet: "",
        url: rawHref
      });
    }
    return threads;
  } catch {
    return [];
  }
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
    // Vercel/cloud IPs are sometimes 403-blocked by reddit.com/search.json — fall back to DuckDuckGo site:reddit.com
    if (threads.length === 0 && primaryQuery) {
      threads = await queryDuckDuckGoReddit(primaryQuery);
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
