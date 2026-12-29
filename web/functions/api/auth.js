import { json, getEnv, sbRest, getAuthenticatedProfile, FREE_DAILY_LIMIT } from "./_lib/supabase.js";

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  try {
    if (request.method === "GET") {
      const auth = await getAuthenticatedProfile(request, env);
      if (auth.error) return json({ ok: false, error: auth.error }, auth.status);
      return json({ ok: true, profile: auth.profile });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const body = await request.json().catch(() => ({}));
    const action = body.action || "login";
    const { url, anonKey, serviceKey } = getEnv(env);

    if (action === "signup") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const fullName = String(body.fullName || "").trim().slice(0, 60) || email.split("@")[0];

      if (!email || !email.includes("@")) return json({ ok: false, error: "Valid email required." }, 400);
      if (password.length < 6) return json({ ok: false, error: "Password must be at least 6 characters." }, 400);

      const createRes = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: fullName }
        })
      });
      const created = await createRes.json().catch(() => ({}));
      if (!createRes.ok) {
        return json({ ok: false, error: created.msg || created.message || "Could not create account." }, 400);
      }

      const tokenRes = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      const session = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !session.access_token) {
        return json({ ok: false, error: session.error_description || "Sign-in failed after signup." }, 400);
      }

      const pRes = await sbRest(env, "profiles", {
        query: `id=eq.${encodeURIComponent(session.user.id)}&select=*`
      });
      const profile = (Array.isArray(pRes.data) && pRes.data[0]) || {
        id: session.user.id,
        email,
        full_name: fullName,
        plan: "free",
        daily_scans_used: 0
      };

      return json(
        {
          ok: true,
          accessToken: session.access_token,
          refreshToken: session.refresh_token,
          profile: { ...profile, daily_limit: FREE_DAILY_LIMIT, scans_remaining: FREE_DAILY_LIMIT }
        },
        201
      );
    }

    if (action === "login") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const tokenRes = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      const session = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !session.access_token) {
        return json({ ok: false, error: session.error_description || "Invalid email or password." }, 401);
      }

      const fakeReq = new Request(request.url, {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      const auth = await getAuthenticatedProfile(fakeReq, env);
      return json({
        ok: true,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        profile: auth.profile
      });
    }

    if (action === "refresh") {
      const refreshToken = String(body.refreshToken || "");
      const tokenRes = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken })
      });
      const session = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !session.access_token) {
        return json({ ok: false, error: "Session expired." }, 401);
      }
      const fakeReq = new Request(request.url, {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      const auth = await getAuthenticatedProfile(fakeReq, env);
      return json({
        ok: true,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        profile: auth.profile
      });
    }

    return json({ ok: false, error: "Unsupported auth action." }, 400);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
