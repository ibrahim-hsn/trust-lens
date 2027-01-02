import {
  json,
  sbRest,
  getAuthenticatedProfile,
  getGeminiModelChain,
  todayPktDate,
  FREE_DAILY_LIMIT
} from "./_lib/supabase.js";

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

    const systemPrompt = `You are TrustLens, a factual consumer-verification analyst.
Evaluate "${targetName}". Never claim "100% fake" or "100% AI". Keep every bullet under 14 words.
Output valid JSON ONLY:
{
  "headline": "5-8 word factual summary",
  "webComplaintsFound": false,
  "imageSuspect": false,
  "webPoints": ["Short bullet 1", "Short bullet 2"],
  "aiPoints": ["Short bullet 1", "Short bullet 2"],
  "sellerPoints": ["Short bullet 1", "Short bullet 2"],
  "nextSteps": ["Short action 1", "Short action 2"]
}`;

    const extractedReviews = Array.isArray(body.reviews)
      ? body.reviews.slice(0, 12).map((r) => ({
          rating: r?.rating ?? null,
          date: r?.date ?? null,
          text: String(r?.text || "").slice(0, 220)
        }))
      : [];

    const textPart = {
      text: JSON.stringify({
        target: targetName,
        domain: body.domain || "",
        domainAgeDays: body.domainAgeDays ?? null,
        price: body.detectedPrice || null,
        title: body.title || "",
        reviews: extractedReviews,
        excerpt: String(body.textExcerpt || "").slice(0, 1200)
      })
    };

    const isModernNoTemp = (m) => m.startsWith("gemini-3.5") || m.startsWith("gemini-3.6");

    const buildStandardPayload = (modelId) => ({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [textPart] }],
      generationConfig: {
        ...(isModernNoTemp(modelId) ? {} : { temperature: 0 }),
        maxOutputTokens: isPremium ? 900 : 700,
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
    const searchEnabled = isPremium && String(env.GEMINI_ENABLE_SEARCH_GROUNDING || "true").toLowerCase() !== "false";

    if (searchEnabled) {
      const groundedParts = [textPart];
      const rawShot = typeof body.screenshotBase64 === "string" ? body.screenshotBase64 : "";
      // Cap inline image size (~300KB base64) so multimodal TPM spikes do not trigger avoidable 429s
      if (rawShot && rawShot.length <= 320000) {
        groundedParts.push({ inlineData: { mimeType: "image/jpeg", data: rawShot } });
      }

      const primaryModel = modelChain[0];
      const groundedPayload = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: groundedParts }],
        generationConfig: {
          ...(isModernNoTemp(primaryModel) ? {} : { temperature: 0 }),
          maxOutputTokens: 1000,
          ...(primaryModel.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {})
        },
        tools: [{ google_search: {} }]
      };

      gResult = await callGemini(geminiEndpoint(primaryModel), groundedPayload);
      if (gResult.ok) {
        usedSearch = true;
      } else if ([400, 403, 404, 429, 500, 503].includes(gResult.status)) {
        // Grounding quota, tool rejection, or 503 high-demand spike: fall back across standard JSON model chain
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

    return json({
      ok: true,
      plan: profile.plan,
      scansUsed: newScansUsed,
      dailyLimit: FREE_DAILY_LIMIT,
      scansRemaining: isPremium ? null : Math.max(0, FREE_DAILY_LIMIT - newScansUsed),
      usedSearch,
      webSources: usedSearch ? extractGroundingSources(candidate) : [],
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
