/**
 * Pure Web-Standard Supabase helper for Cloudflare Pages Functions.
 * Zero Node-only dependencies; auto-sanitizes SUPABASE_URL.
 */
export const FREE_DAILY_LIMIT = 3;

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-admin-secret"
    }
  });
}

export function sanitizeSupabaseUrl(raw) {
  let clean = String(raw || "").trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");
  const dashMatch = clean.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
  if (dashMatch) {
    return `https://${dashMatch[1]}.supabase.co`;
  }
  clean = clean.replace(/\/(rest|auth|storage)\/v1.*$/i, "");
  return clean;
}

export function getEnv(env) {
  const url = sanitizeSupabaseUrl(env.SUPABASE_URL);
  const anonKey = String(env.SUPABASE_ANON_KEY || "").trim();
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !anonKey || !serviceKey) {
    throw new Error("Missing SUPABASE_URL, SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY in Cloudflare Pages environment variables.");
  }
  return { url, anonKey, serviceKey };
}

export function todayPktDate() {
  const pktMs = Date.now() + 5 * 60 * 60 * 1000;
  return new Date(pktMs).toISOString().slice(0, 10);
}

export async function sbRest(env, table, { method = "GET", query = "", body = null, prefer = "" } = {}) {
  const { url, serviceKey } = getEnv(env);
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json"
  };
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(`${url}/rest/v1/${table}${query ? `?${query}` : ""}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

export async function getAuthenticatedProfile(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return { error: "Please log in first.", status: 401 };

  const { url, serviceKey } = getEnv(env);
  const uRes = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${token}` }
  });
  if (!uRes.ok) return { error: "Session expired. Please log in again.", status: 401 };
  const user = await uRes.json();

  const pRes = await sbRest(env, "profiles", {
    query: `id=eq.${encodeURIComponent(user.id)}&select=*`
  });
  let profile = Array.isArray(pRes.data) ? pRes.data[0] : null;

  if (!profile) {
    const ins = await sbRest(env, "profiles", {
      method: "POST",
      prefer: "return=representation",
      body: {
        id: user.id,
        email: user.email || "",
        full_name: user.user_metadata?.full_name || (user.email || "user").split("@")[0]
      }
    });
    profile = Array.isArray(ins.data) ? ins.data[0] : ins.data;
  }

  const today = todayPktDate();
  const patch = {};

  if (
    profile.plan === "premium" &&
    profile.premium_expires_at &&
    new Date(profile.premium_expires_at).getTime() < Date.now()
  ) {
    patch.plan = "free";
    patch.premium_expires_at = null;
    profile.plan = "free";
    profile.premium_expires_at = null;
  }

  if (profile.last_scan_date !== today) {
    patch.daily_scans_used = 0;
    patch.last_scan_date = today;
    profile.daily_scans_used = 0;
    profile.last_scan_date = today;
  }

  if (Object.keys(patch).length > 0) {
    await sbRest(env, "profiles", {
      method: "PATCH",
      query: `id=eq.${encodeURIComponent(user.id)}`,
      body: patch
    });
  }

  return {
    user,
    profile: {
      ...profile,
      daily_limit: FREE_DAILY_LIMIT,
      scans_remaining:
        profile.plan === "premium"
          ? null
          : Math.max(0, FREE_DAILY_LIMIT - (profile.daily_scans_used || 0))
    }
  };
}
