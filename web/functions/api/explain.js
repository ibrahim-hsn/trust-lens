import { json } from "./_lib/supabase.js";

/**
 * Optional Gemini free-tier plain-English explanation.
 * Strictly explains the rule-based report; never decides or alters the score.
 */
export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return json({ ok: false, error: "GEMINI_API_KEY is not configured in Cloudflare Pages." }, 400);
  }

  try {
    const body = await request.json().catch(() => ({}));
    const model = String(env.GEMINI_MODEL || "gemini-2.5-flash").trim();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const prompt = `Explain this rule-based TrustLens report in 3-4 clear, neutral sentences for a shopper.
Never claim the seller is "definitely a scam" or "100% genuine". Summarize the main deductions and what to check next.
Data: ${JSON.stringify(body)}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 300,
          ...(model.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {})
        }
      })
    });

    if (!res.ok) return json({ ok: false, error: `Gemini returned HTTP ${res.status}` }, 502);
    const data = await res.json();
    const explanation = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return json({ ok: true, explanation: explanation || "No summary returned." });
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
