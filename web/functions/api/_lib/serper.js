/**
 * Serper.dev Google Search helper for live Trustpilot & Reddit reputation retrieval.
 * Free tier: 2,500 Google searches without credit card (env.SERPER_API_KEY).
 */

async function serperQuery(apiKey, q, num = 6) {
  const res = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: {
      "X-API-KEY": apiKey,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ q, num }),
    signal: AbortSignal.timeout(5000)
  });
  if (!res.ok) return { ok: false, status: res.status, organic: [] };
  const data = await res.json().catch(() => null);
  return {
    ok: true,
    status: res.status,
    organic: Array.isArray(data?.organic) ? data.organic : []
  };
}

export async function searchExternalWithSerper(env, { domain = "", sellerName = "", targetName = "" } = {}) {
  const apiKey = String(env.SERPER_API_KEY || "").trim();
  if (!apiKey) {
    return { usedSerper: false, redditResults: [], trustpilotResults: [], sources: [] };
  }

  const cleanDomain = String(domain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];

  const rootBrand = cleanDomain
    ? cleanDomain.split(".")[0].replace(/[-_]+/g, " ").trim()
    : "";

  const brand = String(sellerName || "").trim() || (rootBrand.length >= 3 ? rootBrand : cleanDomain) || String(targetName || "").trim();
  if (!brand) {
    return { usedSerper: false, redditResults: [], trustpilotResults: [], sources: [] };
  }

  const redditQ = `site:reddit.com ${brand}`;
  const trustpilotQ = cleanDomain && cleanDomain !== brand
    ? `site:trustpilot.com ${cleanDomain} OR ${brand}`
    : `site:trustpilot.com ${brand}`;

  try {
    const [redditRes, tpRes] = await Promise.all([
      serperQuery(apiKey, redditQ, 6),
      serperQuery(apiKey, trustpilotQ, 5)
    ]);

    if (!redditRes.ok && !tpRes.ok) {
      return { usedSerper: false, redditResults: [], trustpilotResults: [], sources: [] };
    }

    const redditResults = redditRes.organic
      .filter((r) => r?.link && r.link.includes("reddit.com"))
      .slice(0, 5)
      .map((r) => ({
        title: String(r.title || "").slice(0, 140),
        url: String(r.link),
        snippet: String(r.snippet || "").slice(0, 260),
        date: r.date || null
      }));

    const trustpilotResults = tpRes.organic
      .filter((r) => r?.link && r.link.includes("trustpilot.com"))
      .slice(0, 4)
      .map((r) => ({
        title: String(r.title || "").slice(0, 140),
        url: String(r.link),
        snippet: String(r.snippet || "").slice(0, 260),
        rating: typeof r.rating === "number" ? r.rating : null,
        ratingCount: typeof r.ratingCount === "number" ? r.ratingCount : null
      }));

    const sources = [];
    const seen = new Set();
    for (const item of [...trustpilotResults.slice(0, 2), ...redditResults.slice(0, 4)]) {
      if (!item.url || seen.has(item.url)) continue;
      seen.add(item.url);
      const label =
        item.rating != null
          ? `Trustpilot (${item.rating}/5${item.ratingCount ? ` · ${item.ratingCount} reviews` : ""})`
          : item.title.slice(0, 52);
      sources.push({ title: label, url: item.url });
    }

    return { usedSerper: true, redditResults, trustpilotResults, sources };
  } catch {
    return { usedSerper: false, redditResults: [], trustpilotResults: [], sources: [] };
  }
}
