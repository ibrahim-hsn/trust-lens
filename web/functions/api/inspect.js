import {
  json,
  sbRest,
  getAuthenticatedProfile,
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

/**
 * Companion endpoint so the TrustLens Chrome Extension keeps working
 * with the same Supabase accounts & Free/Premium plans.
 */
export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  try {
    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) return json({ ok: false, error: auth.error }, auth.status);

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
          error: `Free daily limit (${FREE_DAILY_LIMIT}/day) reached. Upgrade to Premium for Rs. 200/month!`
        },
        403
      );
    }

    const body = await request.json().catch(() => ({}));
    const geminiKey = String(env.GEMINI_API_KEY || "").trim();
    if (!geminiKey) {
      return json({ ok: false, error: "Server GEMINI_API_KEY is not configured." }, 500);
    }

    const model = String(env.GEMINI_MODEL || "gemini-2.5-flash").trim();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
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

    const userParts = [{ text: JSON.stringify({ target: targetName, title: body.title || "", excerpt: String(body.textExcerpt || "").slice(0, 1200) }) }];
    if (isPremium && body.screenshotBase64) {
      userParts.push({ inlineData: { mimeType: "image/jpeg", data: String(body.screenshotBase64) } });
    }

    const generationConfig = {
      temperature: 0,
      maxOutputTokens: isPremium ? 1200 : 700,
      ...(model.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      ...(!isPremium ? { responseMimeType: "application/json" } : {})
    };

    const gPayload = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: userParts }],
      generationConfig,
      ...(isPremium ? { tools: [{ google_search: {} }] } : {})
    };

    const gRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(gPayload)
    });

    if (!gRes.ok) return json({ ok: false, error: `AI error (${gRes.status})` }, 502);
    const gData = await gRes.json();
    const candidate = gData?.candidates?.[0];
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
      usedSearch: isPremium,
      webSources: isPremium ? extractGroundingSources(candidate) : [],
      analysis: parsed || {
        headline: `Checked ${targetName}`,
        webComplaintsFound: false,
        imageSuspect: false,
        webPoints: ["Check external reviews below."],
        aiPoints: ["Inspect product images with Lens Check."],
        sellerPoints: ["Verify return terms before checkout."],
        nextSteps: ["Request a real unedited video of the item."]
      }
    });
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
