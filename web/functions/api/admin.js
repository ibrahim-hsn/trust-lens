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
      const [payRes, sellerRes, usersRes] = await Promise.all([
        sbRest(env, "payment_requests", { query: "order=created_at.desc&limit=50&select=*" }),
        sbRest(env, "verified_sellers", { query: "order=created_at.desc&limit=50&select=*" }),
        sbRest(env, "profiles", {
          query: "order=created_at.desc&limit=100&select=id,email,full_name,plan,daily_scans_used,is_deleted,deleted_at,created_at"
        })
      ]);
      return json({
        ok: true,
        paymentRequests: Array.isArray(payRes.data) ? payRes.data : [],
        sellerApplications: Array.isArray(sellerRes.data) ? sellerRes.data : [],
        users: Array.isArray(usersRes.data) ? usersRes.data : []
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

    // Soft-delete member (sets is_deleted = 1; preserves database row & audit trail)
    if (body.action === "soft_delete_user") {
      const targetUserId = String(body.userId || "").trim();
      if (!targetUserId) return json({ ok: false, error: "userId is required." }, 400);
      await sbRest(env, "profiles", {
        method: "PATCH",
        query: `id=eq.${encodeURIComponent(targetUserId)}`,
        body: { is_deleted: 1, deleted_at: new Date().toISOString() }
      });
      return json({ ok: true, is_deleted: 1, message: "Member soft-deleted (is_deleted = 1)." });
    }

    // Restore soft-deleted member (sets is_deleted = 0)
    if (body.action === "restore_user") {
      const targetUserId = String(body.userId || "").trim();
      if (!targetUserId) return json({ ok: false, error: "userId is required." }, 400);
      await sbRest(env, "profiles", {
        method: "PATCH",
        query: `id=eq.${encodeURIComponent(targetUserId)}`,
        body: { is_deleted: 0, deleted_at: null }
      });
      return json({ ok: true, is_deleted: 0, message: "Member restored (is_deleted = 0)." });
    }

    return json({ ok: false, error: "Unknown action." }, 400);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
