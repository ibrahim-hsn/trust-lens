import { json } from "./_lib/supabase.js";

const TWO_PART_TLDS = new Set([
  "com.pk", "org.pk", "net.pk", "edu.pk", "gov.pk",
  "co.uk", "org.uk", "com.au", "co.in", "com.br"
]);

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

    const domain = extractDomain(parsed.hostname);
    const [rdap, safeFlagged, htmlInfo] = await Promise.all([
      lookupRdap(domain),
      checkSafeBrowsing(parsed.href, env.GOOGLE_SAFE_BROWSING_KEY),
      inspectHtml(parsed.href)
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
        policies: htmlInfo.policies
      },
      productData: htmlInfo.productData
    });
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}

async function inspectHtml(targetUrl) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    const res = await fetch(targetUrl, {
      signal: controller.signal,
      headers: { "User-Agent": "TrustLensAcademicScanner/1.0" }
    });
    clearTimeout(timer);

    if (!res.ok) return { pageFetched: false, policies: {}, productData: {} };
    const html = (await res.text()).slice(0, 120000);
    const lower = html.toLowerCase();

    const titleMatch = html.match(/<title[^>]*>([^<]{1,180})<\/title>/i);
    const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i);
    const discountMatch = lower.match(/(\d{2})\s*%\s*off/);

    return {
      pageFetched: true,
      policies: {
        hasContact: /contact|mailto:|tel:|whatsapp|wa\.me|support@/i.test(lower),
        hasReturnPolicy: /return\s*policy|refund\s*policy|exchange\s*policy|\/returns|\/refund/i.test(lower),
        hasPhysicalAddress: /\b(street|road|block|sector|suite|avenue|lahore|karachi|islamabad|postal|zip)\b/i.test(lower),
        hasPrivacyPolicy: /privacy\s*policy|\/privacy/i.test(lower),
        hasShippingPolicy: /shipping\s*policy|delivery\s*policy|\/shipping/i.test(lower)
      },
      productData: {
        title: titleMatch ? titleMatch[1].trim() : "",
        description: descMatch ? descMatch[1].trim() : "",
        discountPct: discountMatch ? Number(discountMatch[1]) : null,
        hasCountdownTimer: /countdown|ends\s+in\s+\d|flash\s*sale\s*timer/i.test(lower),
        pageSnippet: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 1000)
      }
    };
  } catch {
    return { pageFetched: false, policies: {}, productData: {} };
  }
}
