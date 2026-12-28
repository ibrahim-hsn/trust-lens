import { json, getAuthenticatedProfile } from "./_lib/supabase.js";

function formEncode(obj) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) params.append(k, String(v));
  }
  return params.toString();
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const stripeKey = String(env.STRIPE_SECRET_KEY || "").trim();
  const priceId = String(env.STRIPE_PRICE_ID || "").trim();
  if (!stripeKey) {
    return json({ ok: false, error: "STRIPE_SECRET_KEY is not configured in Cloudflare Pages." }, 400);
  }

  try {
    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) return json({ ok: false, error: auth.error }, auth.status);

    const { user, profile } = auth;
    const body = await request.json().catch(() => ({}));
    const origin = new URL(request.url).origin;

    if (body.action === "portal") {
      if (!profile.stripe_customer_id) {
        return json({ ok: false, error: "No Stripe billing profile found for this account." }, 400);
      }
      const pRes = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: formEncode({
          customer: profile.stripe_customer_id,
          return_url: `${origin}/pricing.html`
        })
      });
      const pData = await pRes.json();
      if (!pRes.ok) return json({ ok: false, error: pData.error?.message || "Stripe portal error" }, 400);
      return json({ ok: true, url: pData.url });
    }

    if (!priceId) {
      return json({ ok: false, error: "STRIPE_PRICE_ID is not configured in Cloudflare Pages." }, 400);
    }

    const sessionRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: formEncode({
        mode: "subscription",
        "line_items[0][price]": priceId,
        "line_items[0][quantity]": 1,
        client_reference_id: user.id,
        customer_email: profile.email,
        "metadata[user_id]": user.id,
        success_url: `${origin}/pricing.html?checkout=success`,
        cancel_url: `${origin}/pricing.html?checkout=cancel`
      })
    });

    const sessionData = await sessionRes.json();
    if (!sessionRes.ok) {
      return json({ ok: false, error: sessionData.error?.message || "Stripe Checkout error" }, 400);
    }

    return json({ ok: true, url: sessionData.url, sessionId: sessionData.id });
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
