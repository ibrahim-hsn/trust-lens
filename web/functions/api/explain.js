import { json, getAuthenticatedProfile, getGeminiModelChain } from "./_lib/supabase.js";

/**
 * Optional Gemini plain-English explanation.
 * Strictly explains the rule-based report; never decides or alters the score.
 * Requires a verified signed-in account so the Gemini API key cannot be abused anonymously.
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
            : "Sign in with a verified account to generate an AI summary. Rule-based scans remain unlimited."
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

    const prompt = `Explain this rule-based TrustLens report in 3-4 clear, neutral sentences for a shopper.
Never claim the seller is "definitely a scam" or "100% genuine". Summarize the main deductions and what to check next.
Data: ${JSON.stringify(body)}`;

    let lastStatus = 502;
    for (const model of modelChain) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const isGemini35Or36 = model.startsWith("gemini-3.5") || model.startsWith("gemini-3.6");
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            ...(isGemini35Or36 ? {} : { temperature: 0.2 }),
            maxOutputTokens: 300,
            ...(model.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {})
          }
        })
      });

      if (res.ok) {
        const data = await res.json();
        const explanation = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        return json({ ok: true, model, explanation: explanation || "No summary returned." });
      }
      lastStatus = res.status;
      if (![404, 429, 500, 503].includes(res.status)) break;
    }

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
