import { json, getEnv, sbRest, getAuthenticatedProfile } from "./_lib/supabase.js";

function base64ToBytes(b64) {
  const clean = b64.includes("base64,") ? b64.split("base64,")[1] : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  try {
    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) return json({ ok: false, code: auth.code, error: auth.error }, auth.status);

    const { user, profile } = auth;

    if (request.method === "GET") {
      const res = await sbRest(env, "payment_requests", {
        query: `user_id=eq.${encodeURIComponent(user.id)}&order=created_at.desc&limit=10&select=*`
      });
      return json({ ok: true, requests: Array.isArray(res.data) ? res.data : [] });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const body = await request.json().catch(() => ({}));
    const paymentMethod = String(body.paymentMethod || "").trim().slice(0, 40);
    const senderPhone = String(body.senderPhone || "").trim().slice(0, 30);
    const transactionId = String(body.transactionId || "").trim().slice(0, 60);
    const screenshotBase64 = String(body.screenshotBase64 || "");
    const ALLOWED_MIME = new Map([
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"]
    ]);
    const rawMime = String(body.mimeType || "image/jpeg").toLowerCase().trim();
    const ext = ALLOWED_MIME.get(rawMime);
    if (!ext) {
      return json({ ok: false, error: "Only JPEG, PNG, or WebP payment screenshots are allowed." }, 400);
    }
    const mimeType = rawMime;

    if (!paymentMethod || !senderPhone || !transactionId || !screenshotBase64) {
      return json({ ok: false, error: "All fields and payment screenshot are required." }, 400);
    }

    const bytes = base64ToBytes(screenshotBase64);
    if (!bytes.length || bytes.length > 3.5 * 1024 * 1024) {
      return json({ ok: false, error: "Screenshot must be under 3.5 MB." }, 400);
    }

    const { url, serviceKey } = getEnv(env);
    const filePath = `${user.id}/${Date.now()}.${ext}`;
    const upRes = await fetch(`${url}/storage/v1/object/payment-proofs/${filePath}`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": mimeType
      },
      body: bytes
    });

    if (!upRes.ok) {
      return json({ ok: false, error: `Storage upload failed (HTTP ${upRes.status}).` }, 500);
    }

    const screenshotUrl = `${url}/storage/v1/object/public/payment-proofs/${filePath}`;
    const ins = await sbRest(env, "payment_requests", {
      method: "POST",
      prefer: "return=representation",
      body: {
        user_id: user.id,
        user_email: profile.email,
        payment_method: paymentMethod,
        sender_phone: senderPhone,
        transaction_id: transactionId,
        amount_pkr: 200,
        screenshot_url: screenshotUrl,
        status: "pending"
      }
    });

    return json(
      {
        ok: true,
        message: "Payment proof uploaded! Your Premium account will be activated within 1 hour.",
        request: Array.isArray(ins.data) ? ins.data[0] : ins.data
      },
      201
    );
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
