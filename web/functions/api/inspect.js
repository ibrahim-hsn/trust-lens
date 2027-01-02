import {
  json,
  sbRest,
  getAuthenticatedProfile,
  getGeminiModelChain,
  todayPktDate,
  FREE_DAILY_LIMIT
} from "./_lib/supabase.js";
import { fetchLiveExternalSignals } from "./_lib/reputation.js";

function parseLooseJson(rawText) {
  if (!rawText) return null;
  const cleaned = rawText.replace(/```json/gi, "").replace(/```/g, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractGroundingSources(candidate) {
  const chunks = candidate?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];
  const seen = new Set();
  const sources = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    const title = chunk?.web?.title;
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({ title: title || uri, url: uri });
    if (sources.length >= 5) break;
  }
  return sources;
}

async function callGemini(endpoint, payload) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Companion inspection endpoint shared by the TrustLens Chrome Extension.
 *
 * Root-cause fix for Premium HTTP 429:
 * - Previously, Premium requests unconditionally attached `tools: [{ google_search: {} }]`
 *   AND a full-tab base64 screenshot on every scan, exhausting Google Search Grounding /
 *   multimodal TPM quotas on free-tier Gemini keys while Free text-only calls succeeded.
 * - Now, Premium attempts grounded analysis when enabled and automatically falls back to
 *   lightweight structured JSON generation if the grounding tool or multimodal bucket
 *   returns 429/400 — preserving Premium's unlimited daily scan entitlement reliably.
 */
export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  try {
    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) {
      return json({ ok: false, code: auth.code, email: auth.email, error: auth.error }, auth.status);
    }

    const { user, profile } = auth;
    const isPremium = profile.plan === "premium";

    if (!isPremium && (profile.daily_scans_used || 0) >= FREE_DAILY_LIMIT) {
      return json(
        {
          ok: false,
          code: "LIMIT_REACHED",
          plan: "free",
          dailyLimit: FREE_DAILY_LIMIT,
          scansUsed: profile.daily_scans_used,
          error: `Free daily limit (${FREE_DAILY_LIMIT}/day) reached. Upgrade to Premium for unlimited scans.`
        },
        403
      );
    }

    const body = await request.json().catch(() => ({}));
    const geminiKey = String(env.GEMINI_API_KEY || "").trim();
    if (!geminiKey) {
      return json({ ok: false, error: "Server GEMINI_API_KEY is not configured." }, 500);
    }

    const modelChain = getGeminiModelChain(env.GEMINI_MODEL);
    const geminiEndpoint = (modelId) =>
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelId
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;

    const isMarketplace = Boolean(body.sellerSignals?.isMarketplace);
    const sellerName = body.sellerSignals?.sellerName;
    const marketplaceName = body.sellerSignals?.marketplaceName;
    const targetName = isMarketplace
      ? `${sellerName || body.title} on ${marketplaceName}`
      : body.socialHandle || body.domain || body.title || body.queryTarget || "store";

    const systemPrompt = `You are TrustLens, a factual consumer-verification analyst with live web search.
Investigate "${targetName}" (domain: "${body.domain || ""}") using BOTH:
1. The live fetched "redditThreads" and "trustpilotLive" evidence provided in the user JSON below, AND
2. Live Google Search queries including "site:reddit.com" and "site:trustpilot.com" for this brand/store.
Summarize real customer experiences (delivery speed, product authenticity, refunds, customer service, scam reports) AND assess the on-page store/review signals provided.
If "redditThreads" is non-empty, you MUST summarize those discussions in "redditSummary" — NEVER say "No Reddit discussions found" when threads are provided.
Never claim "100% fake" or "100% genuine". Keep bullets under 16 words.
Output valid JSON ONLY (no markdown fences):
{
  "headline": "5-8 word factual verdict",
  "reputationScore": 72,
  "customerExperienceSummary": "2-3 concise sentences summarizing real buyer experiences across Trustpilot, Reddit, and the store page.",
  "trustpilotSummary": "Trustpilot rating/sentiment or 'No Trustpilot listing found.'",
  "redditSummary": "Reddit buyer feedback/threads or 'No Reddit discussions found.'",
  "webComplaintsFound": false,
  "imageSuspect": false,
  "webPoints": ["Key external finding 1", "Key external finding 2", "Key external finding 3"],
  "aiPoints": ["On-page content/photo cue 1", "On-page content/photo cue 2"],
  "sellerPoints": ["Store/policy/review finding 1", "Store/policy/review finding 2"],
  "nextSteps": ["Practical buyer action 1", "Practical buyer action 2"]
}
If no public Trustpilot/Reddit reviews exist anywhere (neither in provided live data nor search), set "reputationScore": null and state that clearly instead of guessing.`;

    const extractedReviews = Array.isArray(body.reviews)
      ? body.reviews.slice(0, 12).map((r) => ({
          rating: r?.rating ?? null,
          date: r?.date ?? null,
          text: String(r?.text || "").slice(0, 220)
        }))
      : [];

    const externalLive = await fetchLiveExternalSignals({
      domain: body.domain || "",
      sellerName: isMarketplace ? sellerName : "",
      targetName
    });

    // Merge Reddit threads fetched directly by the Chrome extension (user's residential IP — never datacenter-blocked)
    const clientReddit = Array.isArray(body.redditThreads)
      ? body.redditThreads
          .filter((t) => t && t.title && typeof t.url === "string" && t.url.includes("reddit.com"))
          .slice(0, 5)
          .map((t) => ({
            title: String(t.title).slice(0, 140),
            subreddit: String(t.subreddit || "Reddit").slice(0, 40),
            score: typeof t.score === "number" ? t.score : null,
            numComments: typeof t.numComments === "number" ? t.numComments : null,
            snippet: String(t.snippet || "").slice(0, 220),
            url: String(t.url)
          }))
      : [];

    const combinedReddit = [];
    const seenRedditUrls = new Set();
    for (const t of [...clientReddit, ...externalLive.redditThreads]) {
      if (!t?.url || seenRedditUrls.has(t.url)) continue;
      seenRedditUrls.add(t.url);
      combinedReddit.push(t);
      if (combinedReddit.length >= 5) break;
    }

    const combinedDirectSources = [...externalLive.directSources];
    for (const t of clientReddit.slice(0, 3)) {
      if (!combinedDirectSources.some((s) => s.url === t.url)) {
        combinedDirectSources.push({
          title: `${t.subreddit}: ${t.title.slice(0, 42)}`,
          url: t.url
        });
      }
    }

    const cleanDomainForBrand = String(body.domain || "").replace(/^www\./i, "").toLowerCase();
    const brandName = cleanDomainForBrand ? cleanDomainForBrand.split(".")[0] : targetName;

    const textPart = {
      text: JSON.stringify({
        target: targetName,
        brandName,
        domain: body.domain || "",
        domainAgeDays: body.domainAgeDays ?? null,
        price: body.detectedPrice || null,
        title: body.title || "",
        reviews: extractedReviews,
        trustpilotLive: externalLive.trustpilotLive,
        redditThreads: combinedReddit,
        excerpt: String(body.textExcerpt || "").slice(0, 1200)
      })
    };

    const isModernNoTemp = (m) => m.startsWith("gemini-3.5") || m.startsWith("gemini-3.6");

    const buildStandardPayload = (modelId) => ({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [textPart] }],
      generationConfig: {
        ...(isModernNoTemp(modelId) ? {} : { temperature: 0 }),
        maxOutputTokens: isPremium ? 1100 : 900,
        ...(modelId.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        responseMimeType: "application/json"
      }
    });

    const callStandardWithFallback = async () => {
      let lastRes = null;
      for (const candidateModel of modelChain) {
        const res = await callGemini(geminiEndpoint(candidateModel), buildStandardPayload(candidateModel));
        lastRes = { ...res, model: candidateModel };
        if (res.ok) return lastRes;
        if (![404, 429, 500, 503].includes(res.status)) break;
      }
      return lastRes;
    };

    let usedSearch = false;
    let gResult = null;
    // Enable live Google Search Grounding (Trustpilot / Reddit) for all signed-in users
    // (Free users are still capped at 3/day and only spend a credit when they click the button)
    const searchEnabled = String(env.GEMINI_ENABLE_SEARCH_GROUNDING || "true").toLowerCase() !== "false";

    if (searchEnabled) {
      const groundedParts = [textPart];
      const rawShot = isPremium && typeof body.screenshotBase64 === "string" ? body.screenshotBase64 : "";
      // Cap inline image size (~300KB base64) so multimodal TPM spikes do not trigger avoidable 429s
      if (rawShot && rawShot.length <= 320000) {
        groundedParts.push({ inlineData: { mimeType: "image/jpeg", data: rawShot } });
      }

      const buildGroundedPayload = (modelId) => ({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: groundedParts }],
        generationConfig: {
          ...(isModernNoTemp(modelId) ? {} : { temperature: 0 }),
          maxOutputTokens: 1100,
          ...(modelId.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {})
        },
        tools: [{ google_search: {} }]
      });

      const primaryModel = modelChain[0];
      gResult = await callGemini(geminiEndpoint(primaryModel), buildGroundedPayload(primaryModel));
      // If primary model has a 503 high-demand spike, try grounded search on the second model before dropping search
      if (!gResult.ok && gResult.status === 503 && modelChain[1]) {
        gResult = await callGemini(geminiEndpoint(modelChain[1]), buildGroundedPayload(modelChain[1]));
      }

      if (gResult.ok) {
        usedSearch = true;
      } else if ([400, 403, 404, 429, 500, 503].includes(gResult.status)) {
        // Grounding quota, tool rejection, or high-demand spike: fall back across standard JSON model chain
        gResult = await callStandardWithFallback();
      }
    } else {
      gResult = await callStandardWithFallback();
    }

    if (!gResult.ok) {
      if (gResult.status === 429) {
        return json(
          {
            ok: false,
            code: "UPSTREAM_QUOTA_EXCEEDED",
            plan: profile.plan,
            error: "AI summary service is temporarily rate-limited by upstream quota. Your deterministic Trust Score remains accurate — please retry in 60 seconds."
          },
          429
        );
      }
      if (gResult.status === 503) {
        return json(
          {
            ok: false,
            code: "UPSTREAM_HIGH_DEMAND",
            plan: profile.plan,
            error: "AI models are experiencing temporary high demand. Your Trust Score and local checks above are accurate — please retry in a moment."
          },
          503
        );
      }
      const upstreamMsg = gResult.data?.error?.message || `Upstream AI service returned HTTP ${gResult.status}.`;
      return json({ ok: false, code: "UPSTREAM_AI_ERROR", error: upstreamMsg }, 502);
    }

    const candidate = gResult.data?.candidates?.[0];
    const rawText = candidate?.content?.parts?.map((p) => p.text || "").join("\n") || "";
    const parsed = parseLooseJson(rawText);

    const newScansUsed = (profile.daily_scans_used || 0) + 1;
    await sbRest(env, "profiles", {
      method: "PATCH",
      query: `id=eq.${encodeURIComponent(user.id)}`,
      body: { daily_scans_used: newScansUsed, last_scan_date: todayPktDate() }
    });

    const mergedSources = [];
    const seenUrls = new Set();
    for (const src of [...combinedDirectSources, ...(usedSearch ? extractGroundingSources(candidate) : [])]) {
      if (!src?.url || seenUrls.has(src.url)) continue;
      seenUrls.add(src.url);
      mergedSources.push(src);
      if (mergedSources.length >= 6) break;
    }

    return json({
      ok: true,
      plan: profile.plan,
      scansUsed: newScansUsed,
      dailyLimit: FREE_DAILY_LIMIT,
      scansRemaining: isPremium ? null : Math.max(0, FREE_DAILY_LIMIT - newScansUsed),
      usedSearch: usedSearch || combinedDirectSources.length > 0,
      webSources: mergedSources,
      analysis: parsed || {
        headline: `Checked ${targetName}`,
        webComplaintsFound: false,
        imageSuspect: false,
        webPoints: ["Compare independent reviews on Trustpilot and Reddit."],
        aiPoints: ["Inspect product images with Lens Check."],
        sellerPoints: ["Verify return and refund terms before checkout."],
        nextSteps: ["Request an unedited photo or confirm Cash on Delivery."]
      }
    });
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
