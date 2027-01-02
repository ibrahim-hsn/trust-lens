import { json, sbRest, getAuthenticatedProfile } from "./_lib/supabase.js";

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
    return json({ ok: false, error: "STRIPE_SECRET_KEY is not configured in Vercel environment variables." }, 400);
  }

  try {
    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) return json({ ok: false, code: auth.code, error: auth.error }, auth.status);

    const { user, profile } = auth;
    const body = await request.json().catch(() => ({}));
    const origin = new URL(request.url).origin;

    // Instant verification on return from Stripe Checkout (idempotent — prevents session replay)
    if (body.action === "verify") {
      const sessionId = String(body.sessionId || "").trim();
      if (!sessionId || !sessionId.startsWith("cs_")) {
        return json({ ok: false, error: "Invalid Stripe session ID." }, 400);
      }

      // Replay check: if this checkout session was already redeemed, do not extend expiry again
      const existing = await sbRest(env, "subscriptions", {
        query: `stripe_session_id=eq.${encodeURIComponent(sessionId)}&limit=1&select=id,user_id,current_period_end`
      });
      const prevRow = Array.isArray(existing.data) ? existing.data[0] : null;
      if (prevRow) {
        if (prevRow.user_id !== user.id) {
          return json({ ok: false, error: "This checkout session belongs to another account." }, 403);
        }
        return json({
          ok: true,
          alreadyActivated: true,
          plan: profile.plan,
          expiresAt: prevRow.current_period_end || profile.premium_expires_at
        });
      }

      const sRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
        headers: { Authorization: `Bearer ${stripeKey}` }
      });
      const sData = await sRes.json();
      if (!sRes.ok) {
        return json({ ok: false, error: sData.error?.message || "Could not verify Stripe session." }, 400);
      }

      const sessionUser = sData.client_reference_id || sData.metadata?.user_id;
      if (sessionUser && sessionUser !== user.id) {
        return json({ ok: false, error: "This checkout session belongs to a different account." }, 403);
      }

      if (sData.payment_status !== "paid" && sData.status !== "complete") {
        return json({ ok: false, error: `Payment not completed yet (${sData.payment_status || sData.status}).` }, 400);
      }

      // Anchor 30-day period to Stripe's immutable session creation timestamp (never Date.now() on replay)
      const createdMs = typeof sData.created === "number" ? sData.created * 1000 : Date.now();
      const expiresAt = new Date(createdMs + 30 * 86400000).toISOString();

      await sbRest(env, "profiles", {
        method: "PATCH",
        query: `id=eq.${encodeURIComponent(user.id)}`,
        body: {
          plan: "premium",
          stripe_customer_id: sData.customer || profile.stripe_customer_id || null,
          premium_expires_at: expiresAt
        }
      });

      await sbRest(env, "subscriptions", {
        method: "POST",
        query: sData.subscription ? "on_conflict=stripe_subscription_id" : "on_conflict=stripe_session_id",
        prefer: "resolution=merge-duplicates",
        body: {
          user_id: user.id,
          stripe_customer_id: sData.customer || null,
          stripe_subscription_id: sData.subscription ? String(sData.subscription) : `sess_${sessionId}`,
          stripe_session_id: sessionId,
          status: "active",
          current_period_end: expiresAt
        }
      });

      return json({ ok: true, plan: "premium", expiresAt });
    }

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
      return json({ ok: false, error: "STRIPE_PRICE_ID is not configured in Vercel environment variables." }, 400);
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
        success_url: `${origin}/pricing.html?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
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
