import { json, sbRest } from "./_lib/supabase.js";

const TWO_PART_TLDS = new Set([
  "com.pk", "org.pk", "net.pk", "edu.pk", "gov.pk",
  "co.uk", "org.uk", "com.au", "co.in", "com.br"
]);

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9"
};

export function isBlockedHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost")) {
    return true;
  }
  // Block IPv6 loopback / link-local / unique-local
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd") || h.includes(":")) {
    return true;
  }
  // Block IPv4 loopback, RFC1918 private, link-local metadata (169.254.169.254), and 0.0.0.0/8
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function extractDomain(hostname) {
  const clean = hostname.toLowerCase().replace(/^www\./, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join(".");
  if (TWO_PART_TLDS.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join(".");
  return lastTwo;
}

async function lookupRdap(domain) {
  try {
    const res = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
      headers: { Accept: "application/rdap+json, application/json" }
    });
    if (!res.ok) return {};
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    const reg = events.find((e) => e.eventAction === "registration" || e.eventAction === "created");
    const registeredAt = reg?.eventDate || null;
    let domainAgeDays = null;
    if (registeredAt) {
      const t = Date.parse(registeredAt);
      if (!Number.isNaN(t)) domainAgeDays = Math.max(0, Math.floor((Date.now() - t) / 86400000));
    }
    return { registeredAt, domainAgeDays };
  } catch {
    return {};
  }
}

async function checkSafeBrowsing(targetUrl, apiKey) {
  if (!apiKey) return false;
  try {
    const res = await fetch(
      `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: { clientId: "trustlens-academic", clientVersion: "1.0.0" },
          threatInfo: {
            threatTypes: ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE"],
            platformTypes: ["ANY_PLATFORM"],
            threatEntryTypes: ["URL"],
            threatEntries: [{ url: targetUrl }]
          }
        })
      }
    );
    if (!res.ok) return false;
    const data = await res.json();
    return Array.isArray(data.matches) && data.matches.length > 0;
  } catch {
    return false;
  }
}

export function extractSignalsFromHtml(html) {
  // Scan full document (up to 1.2MB) so footer links & JSON-LD at the bottom are never truncated.
  const bounded = String(html || "").slice(0, 1200000);
  const lower = bounded.toLowerCase();

  // Extract all hrefs + anchor text for reliable footer/nav policy detection
  const linkBlobParts = [];
  const linkRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  let linkCount = 0;
  while ((m = linkRe.exec(bounded)) !== null && linkCount < 600) {
    linkCount++;
    const href = m[1].toLowerCase();
    const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
    if (href || label) linkBlobParts.push(`${href} ${label}`);
  }
  const linkBlob = linkBlobParts.join(" | ");
  const searchPool = `${linkBlob}\n${lower}`;

  const titleMatch = bounded.match(/<title[^>]*>([\s\S]{1,180}?)<\/title>/i);
  const descMatch =
    bounded.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i) ||
    bounded.match(/<meta[^>]+content=["']([^"']{1,300})["'][^>]+name=["']description["']/i);
  const discountMatch = lower.match(/\b([1-9]\d)\s*%\s*off\b/);

  const policies = {
    hasContact:
      /mailto:|tel:|whatsapp|wa\.me|\/contact|contact[\s_-]*us|customer[\s_-]*(care|service|support)|help[\s_-]*center|get\s+in\s+touch|"contactpoint"|"telephone"|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{6,8}/i.test(
        searchPool
      ),
    hasReturnPolicy:
      /\/policies\/refund|\/return|\/refund|\/exchange|return[\s&/-]*(and[\s&/-]*)?(refund|exchange|policy)|refund[\s&/-]*policy|exchange[\s&/-]*policy|returns?\s*&\s*exchanges?|money[\s-]*back|cancellation\s*policy|"merchantreturnpolicy"/i.test(
        searchPool
      ),
    hasPhysicalAddress:
      /"streetaddress"|"postaladdress"|"addresslocality"|head\s*office|store\s*locator|find\s*a\s*store|our\s*stores|flagship\s*store|\b(street|road|rd\.|block|sector|suite|avenue|ave\.|blvd|plaza|tower|floor|gulberg|dha|clifton|f-\d|lahore|karachi|islamabad|rawalpindi|faisalabad|multan|london|new\s*york|postal|zip\s*code)\b/i.test(
        searchPool
      ),
    hasPrivacyPolicy:
      /\/policies\/privacy|\/privacy|privacy[\s_-]*policy|privacy[\s_-]*notice|data[\s_-]*protection|cookie[\s_-]*policy/i.test(
        searchPool
      ),
    hasShippingPolicy:
      /\/policies\/shipping|\/shipping|\/delivery|shipping[\s&/-]*(and[\s&/-]*)?(delivery|policy|info|rates|returns)|delivery[\s&/-]*(policy|info|information|details)|track[\s_-]*(your[\s_-]*)?order|dispatch\s*time|"offershippingdetails"/i.test(
        searchPool
      )
  };

  const visibleText = bounded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    policies,
    productData: {
      title: titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "",
      description: descMatch ? descMatch[1].trim() : "",
      discountPct: discountMatch ? Number(discountMatch[1]) : null,
      hasCountdownTimer: /countdown|ends\s+in\s+\d|flash\s*sale\s*timer/i.test(lower),
      pageSnippet: visibleText.slice(0, 1000)
    }
  };
}

async function fetchHtmlText(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: BROWSER_HEADERS
    });
    if (!res.ok) return null;
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.includes("text/html") && !ct.includes("application/xhtml")) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function inspectHtml(parsedUrl) {
  const html = await fetchHtmlText(parsedUrl.href);
  if (!html) {
    // If deep product path failed, try origin homepage once
    if (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "") {
      const homeHtml = await fetchHtmlText(`${parsedUrl.origin}/`, 6000);
      if (homeHtml) {
        return { pageFetched: true, ...extractSignalsFromHtml(homeHtml) };
      }
    }
    return { pageFetched: false, policies: {}, productData: {} };
  }

  const primary = extractSignalsFromHtml(html);

  // If user scanned a deep product page and footer policies were omitted, merge homepage policies
  const policyValues = Object.values(primary.policies);
  const missingCount = policyValues.filter((v) => v === false).length;
  if (missingCount >= 2 && parsedUrl.pathname !== "/" && parsedUrl.pathname !== "") {
    const homeHtml = await fetchHtmlText(`${parsedUrl.origin}/`, 5000);
    if (homeHtml) {
      const home = extractSignalsFromHtml(homeHtml);
      for (const key of Object.keys(primary.policies)) {
        primary.policies[key] = Boolean(primary.policies[key] || home.policies[key]);
      }
    }
  }

  return { pageFetched: true, ...primary };
}

async function lookupCertifiedSeller(domain, env) {
  if (!env?.SUPABASE_URL || !env?.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const res = await sbRest(env, "verified_sellers", {
      query: `domain=eq.${encodeURIComponent(domain)}&status=eq.approved&order=created_at.desc&limit=1&select=store_name,domain,tier,guarantee_pledge,expires_at`
    });
    const row = Array.isArray(res.data) ? res.data[0] : null;
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
    return row;
  } catch {
    return null;
  }
}

async function lookupCommunityStats(domain, env) {
  if (!env?.SUPABASE_URL || !env?.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const res = await sbRest(env, "store_reviews", {
      query: `store_key=eq.${encodeURIComponent(domain)}&order=created_at.desc&limit=25&select=author_name,rating,comment,created_at`
    });
    const rows = Array.isArray(res.data) ? res.data : [];
    if (!rows.length) return { count: 0, avgRating: null, reviews: [] };
    const avgRating = Number(
      (rows.reduce((s, r) => s + (Number(r.rating) || 0), 0) / rows.length).toFixed(2)
    );
    return {
      count: rows.length,
      avgRating,
      reviews: rows.slice(0, 6).map((r) => ({
        author: r.author_name,
        rating: r.rating,
        comment: r.comment,
        createdAt: String(r.created_at || "").slice(0, 10)
      }))
    };
  } catch {
    return null;
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  try {
    const body = await request.json().catch(() => ({}));
    const rawUrl = String(body.url || "").trim();
    if (!rawUrl) return json({ ok: false, error: "URL is required." }, 400);

    let parsed;
    try {
      parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    } catch {
      return json({ ok: false, error: "Invalid URL format." }, 400);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return json({ ok: false, error: "Only HTTP and HTTPS URLs are supported." }, 400);
    }
    if (isBlockedHost(parsed.hostname)) {
      return json({ ok: false, error: "Private, loopback, or internal network addresses cannot be scanned." }, 400);
    }

    const domain = extractDomain(parsed.hostname);
    const [rdap, safeFlagged, htmlInfo, certifiedSeller, community] = await Promise.all([
      lookupRdap(domain),
      checkSafeBrowsing(parsed.href, env.GOOGLE_SAFE_BROWSING_KEY),
      inspectHtml(parsed),
      lookupCertifiedSeller(domain, env),
      lookupCommunityStats(domain, env)
    ]);

    return json({
      ok: true,
      siteData: {
        url: parsed.href,
        hostname: parsed.hostname.toLowerCase(),
        domain,
        isHttps: parsed.protocol === "https:",
        registeredAt: rdap.registeredAt || null,
        domainAgeDays: rdap.domainAgeDays ?? null,
        safeBrowsingFlagged: safeFlagged,
        pageFetched: htmlInfo.pageFetched,
        policies: htmlInfo.policies,
        certifiedSeller,
        community
      },
      productData: htmlInfo.productData
    });
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
