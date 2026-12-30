import { json, sbRest } from "./_lib/supabase.js";

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  const expected = String(env.ADMIN_SECRET || "").trim();
  const provided = request.headers.get("x-admin-secret") || "";
  if (!expected) return json({ ok: false, error: "ADMIN_SECRET not set in Vercel environment variables." }, 500);
  if (provided !== expected) return json({ ok: false, error: "Invalid admin secret." }, 401);

  try {
    if (request.method === "GET") {
      const [payRes, sellerRes] = await Promise.all([
        sbRest(env, "payment_requests", { query: "order=created_at.desc&limit=50&select=*" }),
        sbRest(env, "verified_sellers", { query: "order=created_at.desc&limit=50&select=*" })
      ]);
      return json({
        ok: true,
        paymentRequests: Array.isArray(payRes.data) ? payRes.data : [],
        sellerApplications: Array.isArray(sellerRes.data) ? sellerRes.data : []
      });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const body = await request.json().catch(() => ({}));
    const reqId = Number(body.requestId);

    if (body.action === "approve_payment") {
      const days = Math.max(1, Number(body.days) || 30);
      const getRow = await sbRest(env, "payment_requests", { query: `id=eq.${reqId}&select=*` });
      const row = Array.isArray(getRow.data) ? getRow.data[0] : null;
      if (!row) return json({ ok: false, error: "Payment request not found." }, 404);

      const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
      await sbRest(env, "profiles", {
        method: "PATCH",
        query: `id=eq.${encodeURIComponent(row.user_id)}`,
        body: { plan: "premium", premium_expires_at: expiresAt }
      });
      await sbRest(env, "payment_requests", {
        method: "PATCH",
        query: `id=eq.${reqId}`,
        body: { status: "approved", admin_note: `Activated for ${days} days`, reviewed_at: new Date().toISOString() }
      });
      return json({ ok: true, message: `Activated ${row.user_email} until ${expiresAt.slice(0, 10)}` });
    }

    if (body.action === "reject_payment") {
      await sbRest(env, "payment_requests", {
        method: "PATCH",
        query: `id=eq.${reqId}`,
        body: { status: "rejected", admin_note: "Could not verify payment.", reviewed_at: new Date().toISOString() }
      });
      return json({ ok: true });
    }

    if (body.action === "approve_seller") {
      const days = Math.max(1, Number(body.days) || 90);
      const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
      await sbRest(env, "verified_sellers", {
        method: "PATCH",
        query: `id=eq.${reqId}`,
        body: { status: "approved", expires_at: expiresAt, reviewed_at: new Date().toISOString() }
      });
      return json({ ok: true, message: `Seller certified until ${expiresAt.slice(0, 10)}` });
    }

    if (body.action === "reject_seller") {
      await sbRest(env, "verified_sellers", {
        method: "PATCH",
        query: `id=eq.${reqId}`,
        body: { status: "rejected", reviewed_at: new Date().toISOString() }
      });
      return json({ ok: true });
    }

    return json({ ok: false, error: "Unknown action." }, 400);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
