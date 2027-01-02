import { json, getAuthenticatedProfile, getGeminiModelChain } from "./_lib/supabase.js";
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
    const externalLive = await fetchLiveExternalSignals({ domain, targetName: domain });

    const prompt = `You are TrustLens, a consumer-protection analyst.
Investigate "${domain}" using BOTH the live fetched Trustpilot/Reddit data below AND live Google Search ("site:reddit.com" and "site:trustpilot.com").
If "redditThreads" is non-empty, you MUST summarize those threads in "redditSummary" — never say "No Reddit discussions found".
Never claim a seller is "100% scam" or "100% genuine".
Return valid JSON ONLY (no markdown fences):
{
  "reputationScore": 75,
  "trustpilotSummary": "Trustpilot rating and key customer experience (or 'No Trustpilot listing found.')",
  "redditSummary": "Reddit buyer feedback/warnings (or 'No Reddit discussions found.')",
  "explanation": "3-4 clear sentences combining the rule-based score with real Trustpilot/Reddit customer experiences and what to check next."
}
If no public Trustpilot or Reddit reviews exist anywhere, set "reputationScore": null.
Live Trustpilot data: ${JSON.stringify(externalLive.trustpilotLive)}
Live Reddit threads: ${JSON.stringify(externalLive.redditThreads)}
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

    const searchEnabled = String(env.GEMINI_ENABLE_SEARCH_GROUNDING || "true").toLowerCase() !== "false";
    let result = null;

    if (searchEnabled) {
      result = await callModel(modelChain[0], true);
      if (!result.ok && result.status === 503 && modelChain[1]) {
        result = await callModel(modelChain[1], true);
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
      const mergedSources = [];
      const seenUrls = new Set();
      for (const src of [
        ...externalLive.directSources,
        ...(result.usedSearch ? extractGroundingSources(candidate) : [])
      ]) {
        if (!src?.url || seenUrls.has(src.url)) continue;
        seenUrls.add(src.url);
        mergedSources.push(src);
        if (mergedSources.length >= 6) break;
      }
      return json({
        ok: true,
        model: result.model,
        usedSearch: result.usedSearch || externalLive.directSources.length > 0,
        reputationScore: repScore,
        trustpilotSummary: parsed?.trustpilotSummary || "",
        redditSummary: parsed?.redditSummary || "",
        explanation: parsed?.explanation || rawText || "No summary returned.",
        webSources: mergedSources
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
