import { json, getAuthenticatedProfile, getGeminiModelChain } from "./_lib/supabase.js";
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

/**
 * Gemini AI Web Reputation & Plain-English Explanation.
 * Uses Google Search Grounding to check Trustpilot & Reddit customer experiences
 * alongside the rule-based report, with automatic model fallback on 503/429.
 */
export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const auth = await getAuthenticatedProfile(request, env);
  if (auth.error) {
    return json(
      {
        ok: false,
        code: auth.code,
        error:
          auth.code === "EMAIL_NOT_VERIFIED"
            ? auth.error
            : "Sign in with a verified account to generate an AI Web Reputation & Summary. Rule-based scans remain unlimited."
      },
      auth.status || 401
    );
  }

  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return json({ ok: false, error: "GEMINI_API_KEY is not configured in Vercel environment variables." }, 400);
  }

  try {
    const body = await request.json().catch(() => ({}));
    const modelChain = getGeminiModelChain(env.GEMINI_MODEL);
    const domain = String(body.domain || body.title || "this store").trim();
    const cleanDomain = domain.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
    const brandName = cleanDomain.includes(".") ? cleanDomain.split(".")[0].replace(/[-_]+/g, " ") : domain;

    const serper = await searchExternalWithSerper(env, { domain: cleanDomain, targetName: domain });

    const prompt = serper.usedSerper
      ? `Analyze "${brandName}" (${cleanDomain}) using the LIVE Google Search results from Trustpilot and Reddit below plus the rule-based TrustLens report.
Never claim a seller is "100% scam" or "100% genuine".
Return valid JSON ONLY (no markdown fences):
{
  "reputationScore": 75,
  "trustpilotSummary": "Trustpilot star rating, review count, and key customer experience (or 'No Trustpilot listing found.' if liveTrustpilotResults is empty)",
  "redditSummary": "Summary of real Reddit buyer feedback/threads (or 'No Reddit discussions found.' if liveRedditResults is empty)",
  "explanation": "3-4 clear sentences combining the rule-based score with real Trustpilot/Reddit customer experiences and what to check next."
}
Only set "reputationScore": null if both liveTrustpilotResults and liveRedditResults are empty.
Live Google Search Results: ${JSON.stringify({ liveTrustpilotResults: serper.trustpilotResults, liveRedditResults: serper.redditResults })}
Rule-based report data: ${JSON.stringify(body)}`
      : `Use Google Search right now to investigate "${brandName}" (${cleanDomain}) on Trustpilot and Reddit.
Search specifically for:
1) "${brandName}" reddit (buyer discussions, delivery, product quality, complaints)
2) "${cleanDomain}" trustpilot AND "${brandName}" trustpilot (star rating, review count, customer feedback)
Never claim a seller is "100% scam" or "100% genuine".
Return valid JSON ONLY (no markdown fences):
{
  "reputationScore": 75,
  "trustpilotSummary": "Trustpilot star rating, review count, and key customer experience (or 'No Trustpilot listing found.' only if search confirms none)",
  "redditSummary": "Summary of real Reddit buyer feedback/threads (or 'No Reddit discussions found.' only if search confirms none)",
  "explanation": "3-4 clear sentences combining the rule-based score with real Trustpilot/Reddit customer experiences and what to check next."
}
Only set "reputationScore": null if live Google Search finds zero Trustpilot and zero Reddit discussions.
Rule-based report data: ${JSON.stringify(body)}`;

    const endpointFor = (model) =>
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const callModel = async (model, withSearch) => {
      const isGemini35Or36 = model.startsWith("gemini-3.5") || model.startsWith("gemini-3.6");
      const payload = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          ...(isGemini35Or36 ? {} : { temperature: 0.2 }),
          maxOutputTokens: 550,
          ...(model.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          ...(withSearch ? {} : { responseMimeType: "application/json" })
        },
        ...(withSearch ? { tools: [{ google_search: {} }] } : {})
      };
      const res = await fetch(endpointFor(model), {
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
      return { ok: res.ok, status: res.status, data, model, usedSearch: withSearch };
    };

    const searchEnabled = !serper.usedSerper && String(env.GEMINI_ENABLE_SEARCH_GROUNDING || "true").toLowerCase() !== "false";
    let result = null;

    if (searchEnabled) {
      for (const model of modelChain) {
        result = await callModel(model, true);
        if (result.ok) break;
        if (result.status === 429 || result.status === 403) break;
        if (![400, 404, 500, 503].includes(result.status)) break;
      }
    }

    if (!result || !result.ok) {
      for (const model of modelChain) {
        result = await callModel(model, false);
        if (result.ok) break;
        if (![404, 429, 500, 503].includes(result.status)) break;
      }
    }

    if (result?.ok) {
      const candidate = result.data?.candidates?.[0];
      const rawText = candidate?.content?.parts?.map((p) => p.text || "").join("\n").trim() || "";
      const parsed = parseLooseJson(rawText);
      const repScore =
        typeof parsed?.reputationScore === "number" && Number.isFinite(parsed.reputationScore)
          ? Math.max(0, Math.min(100, Math.round(parsed.reputationScore)))
          : null;
      return json({
        ok: true,
        model: result.model,
        usedSearch: serper.usedSerper || result.usedSearch,
        reputationScore: repScore,
        trustpilotSummary: parsed?.trustpilotSummary || "",
        redditSummary: parsed?.redditSummary || "",
        explanation: parsed?.explanation || rawText || "No summary returned.",
        webSources: serper.usedSerper
          ? serper.sources
          : result.usedSearch
            ? extractGroundingSources(candidate)
            : []
      });
    }

    const lastStatus = result?.status || 502;
    if (lastStatus === 429) {
      return json(
        {
          ok: false,
          code: "UPSTREAM_QUOTA_EXCEEDED",
          error: "AI summary quota is temporarily busy. Please wait 60 seconds and try again — your rule-based Trust Score above is unaffected."
        },
        429
      );
    }
    if (lastStatus === 503) {
      return json(
        {
          ok: false,
          code: "UPSTREAM_HIGH_DEMAND",
          error: "AI models are experiencing temporary high demand. Your rule-based Trust Score above is unaffected — please retry shortly."
        },
        503
      );
    }
    return json({ ok: false, error: `AI service returned HTTP ${lastStatus}.` }, 502);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
