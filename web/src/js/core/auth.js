/**
 * Client-side session storage & auth helpers.
 */
const TOKEN_KEY = "tl_wt_access_token";
const REFRESH_KEY = "tl_wt_refresh_token";
const PROFILE_KEY = "tl_wt_profile";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function getProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(accessToken, refreshToken, profile) {
  if (accessToken) localStorage.setItem(TOKEN_KEY, accessToken);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
  if (profile) localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(PROFILE_KEY);
}

export function isLoggedIn() {
  return Boolean(getToken());
}

export async function refreshProfile() {
  const token = getToken();
  if (!token) return null;
  try {
    const res = await fetch("/api/auth", {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 401) {
      const rt = localStorage.getItem(REFRESH_KEY);
      if (!rt) {
        clearSession();
        return null;
      }
      const r2 = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh", refreshToken: rt })
      });
      if (!r2.ok) {
        clearSession();
        return null;
      }
      const d2 = await r2.json();
      saveSession(d2.accessToken, d2.refreshToken, d2.profile);
      return d2.profile;
    }
    const data = await res.json();
    if (res.status === 403 && data?.code === "EMAIL_NOT_VERIFIED") {
      clearSession();
      return null;
    }
    if (data?.ok && data.profile) {
      saveSession(token, null, data.profile);
      return data.profile;
    }
  } catch {
    return getProfile();
  }
  return getProfile();
}
