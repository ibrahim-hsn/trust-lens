import { json, sbRest } from "./_lib/supabase.js";

async function verifyStripeSignature(rawBody, sigHeader, secret) {
  if (!sigHeader || !secret) return false;
  const parts = Object.fromEntries(
    sigHeader.split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k?.trim(), v?.trim()];
    })
  );
  if (!parts.t || !parts.v1) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signed = await crypto.subtle.sign("HMAC", key, encoder.encode(`${parts.t}.${rawBody}`));
  const hex = Array.from(new Uint8Array(signed))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return hex === parts.v1;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const secret = String(env.STRIPE_WEBHOOK_SECRET || "").trim();
  if (!secret) {
    return json({ ok: false, error: "STRIPE_WEBHOOK_SECRET is not configured." }, 500);
  }
  const rawBody = await request.text();
  const sigHeader = request.headers.get("stripe-signature") || "";

  const valid = await verifyStripeSignature(rawBody, sigHeader, secret);
  if (!valid) return json({ ok: false, error: "Invalid Stripe signature" }, 400);

  try {
    const event = JSON.parse(rawBody);
    const obj = event?.data?.object || {};

    if (event.type === "checkout.session.completed") {
      const userId = obj.client_reference_id || obj.metadata?.user_id;
      const customerId = obj.customer || null;
      const subscriptionId = obj.subscription || null;
      const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();

      if (userId) {
        await sbRest(env, "profiles", {
          method: "PATCH",
          query: `id=eq.${encodeURIComponent(userId)}`,
          body: {
            plan: "premium",
            stripe_customer_id: customerId,
            premium_expires_at: expiresAt
          }
        });

        if (subscriptionId) {
          await sbRest(env, "subscriptions", {
            method: "POST",
            query: "on_conflict=stripe_subscription_id",
            prefer: "resolution=merge-duplicates",
            body: {
              user_id: userId,
              stripe_customer_id: customerId,
              stripe_subscription_id: subscriptionId,
              status: "active",
              current_period_end: expiresAt
            }
          });
        }
      }
    }

    if (event.type === "customer.subscription.deleted") {
      const customerId = obj.customer;
      if (customerId) {
        await sbRest(env, "profiles", {
          method: "PATCH",
          query: `stripe_customer_id=eq.${encodeURIComponent(customerId)}`,
          body: { plan: "free", premium_expires_at: null }
        });
      }
    }

    return json({ received: true });
  } catch (err) {
    return json({ ok: false, error: err.message }, 400);
  }
}
