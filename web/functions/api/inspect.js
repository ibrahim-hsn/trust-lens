import {
  json,
  sbRest,
  getAuthenticatedProfile,
  getGeminiModelChain,
  todayPktDate,
  FREE_DAILY_LIMIT
} from "./_lib/supabase.js";
import { searchExternalWithSerper } from "./_lib/serper.js";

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

    const cleanDomainForBrand = String(body.domain || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0];
    const rootBrand = cleanDomainForBrand
      ? cleanDomainForBrand.split(".")[0].replace(/[-_]+/g, " ").trim()
      : "";
    const brandName = (isMarketplace && sellerName) ? sellerName : (rootBrand.length >= 3 ? rootBrand : targetName);

    const systemPrompt = `You are TrustLens, a factual consumer-verification analyst with live Google Search.
Always use Google Search to check real customer reviews on Trustpilot and Reddit BEFORE writing your JSON response.
Never claim "100% fake" or "100% genuine". Keep bullets under 16 words.
Output valid JSON ONLY (no markdown fences, no commentary outside JSON):
{
  "headline": "5-8 word factual verdict",
  "reputationScore": 72,
  "customerExperienceSummary": "2-3 concise sentences summarizing real buyer experiences across Trustpilot, Reddit, and the store page.",
  "trustpilotSummary": "Trustpilot star rating, review count, and common buyer feedback (or 'No Trustpilot listing found.' only if Google Search confirms none).",
  "redditSummary": "Summary of real Reddit buyer discussions and subreddits (or 'No Reddit discussions found.' only if Google Search confirms none).",
  "webComplaintsFound": false,
  "imageSuspect": false,
  "webPoints": ["Key external finding 1", "Key external finding 2", "Key external finding 3"],
  "aiPoints": ["On-page content/photo cue 1", "On-page content/photo cue 2"],
  "sellerPoints": ["Store/policy/review finding 1", "Store/policy/review finding 2"],
  "nextSteps": ["Practical buyer action 1", "Practical buyer action 2"]
}
Only set "reputationScore": null if live Google Search truly finds zero Trustpilot and zero Reddit discussions.`;

    const extractedReviews = Array.isArray(body.reviews)
      ? body.reviews.slice(0, 12).map((r) => ({
          rating: r?.rating ?? null,
          date: r?.date ?? null,
          text: String(r?.text || "").slice(0, 220)
        }))
      : [];

    const serper = await searchExternalWithSerper(env, {
      domain: cleanDomainForBrand,
      sellerName: isMarketplace ? sellerName : "",
      targetName
    });

    const textPart = {
      text: serper.usedSerper
        ? `Analyze "${brandName}" (domain: ${cleanDomainForBrand || targetName}) using the LIVE Google Search results from Trustpilot and Reddit provided below, plus the on-page store context.
Summarize real customer experiences accurately. If liveTrustpilotResults or liveRedditResults contain entries, you MUST summarize them and compute a realistic reputationScore (0-100). Never invent reviews not present below.

Live Google Search Results:
${JSON.stringify({
  liveTrustpilotResults: serper.trustpilotResults,
  liveRedditResults: serper.redditResults
})}

On-page store context:
${JSON.stringify({
  target: targetName,
  brandName,
  domain: cleanDomainForBrand || body.domain || "",
  domainAgeDays: body.domainAgeDays ?? null,
  price: body.detectedPrice || null,
  title: body.title || "",
  reviews: extractedReviews,
  excerpt: String(body.textExcerpt || "").slice(0, 1200)
})}`
        : `Use Google Search right now to investigate "${brandName}" (domain: ${cleanDomainForBrand || targetName}).
Search specifically for:
1) "${brandName}" reddit (check buyer reviews, delivery, quality, and complaints on Reddit)
2) "${cleanDomainForBrand || brandName}" trustpilot AND "${brandName}" trustpilot (check star rating, review count, and customer complaints)
3) "${brandName}" reviews legit OR scam

On-page store context:
${JSON.stringify({
  target: targetName,
  brandName,
  domain: cleanDomainForBrand || body.domain || "",
  domainAgeDays: body.domainAgeDays ?? null,
  price: body.detectedPrice || null,
  title: body.title || "",
  reviews: extractedReviews,
  excerpt: String(body.textExcerpt || "").slice(0, 1200)
})}`
    };

    const isModernNoTemp = (m) => m.startsWith("gemini-3.5") || m.startsWith("gemini-3.6");

    const buildStandardPayload = (modelId) => {
      const parts = [textPart];
      const rawShot = isPremium && typeof body.screenshotBase64 === "string" ? body.screenshotBase64 : "";
      if (serper.usedSerper && rawShot && rawShot.length <= 320000) {
        parts.push({ inlineData: { mimeType: "image/jpeg", data: rawShot } });
      }
      return {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          ...(isModernNoTemp(modelId) ? {} : { temperature: 0 }),
          maxOutputTokens: isPremium ? 1100 : 900,
          ...(modelId.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          responseMimeType: "application/json"
        }
      };
    };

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

    let usedSearch = serper.usedSerper;
    let gResult = null;
    const searchEnabled = !serper.usedSerper && String(env.GEMINI_ENABLE_SEARCH_GROUNDING || "true").toLowerCase() !== "false";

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

      // Try grounded Google Search across the model chain on 503/500/404/400; immediately fall back to standard JSON on 429
      for (const candidateModel of modelChain) {
        gResult = await callGemini(geminiEndpoint(candidateModel), buildGroundedPayload(candidateModel));
        if (gResult.ok) {
          usedSearch = true;
          break;
        }
        if (gResult.status === 429 || gResult.status === 403) break;
        if (![400, 404, 500, 503].includes(gResult.status)) break;
      }

      if (!usedSearch && [400, 403, 404, 429, 500, 503].includes(gResult?.status)) {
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

    const webSources = serper.usedSerper
      ? serper.sources
      : usedSearch
        ? extractGroundingSources(candidate)
        : [];

    return json({
      ok: true,
      plan: profile.plan,
      scansUsed: newScansUsed,
      dailyLimit: FREE_DAILY_LIMIT,
      scansRemaining: isPremium ? null : Math.max(0, FREE_DAILY_LIMIT - newScansUsed),
      usedSearch,
      webSources,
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
