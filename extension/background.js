importScripts("config.js");

/**
 * TrustLens v1.0.0 background service worker.
 * - Safe replyAsync wrapper so sendResponse is always invoked
 * - 12s fetch timeout + clear non-JSON diagnostics
 * - Account authentication & automatic token refresh
 * - Free (5/day) and Premium tier inspection
 */

const TWO_PART_TLDS = new Set([
  "com.pk", "org.pk", "net.pk", "edu.pk", "gov.pk",
  "co.uk", "org.uk", "ac.uk",
  "com.au", "net.au", "co.in", "com.br", "co.jp"
]);

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonSafe(res) {
  const text = await res.text();
  try {
    return { parsed: JSON.parse(text), raw: text };
  } catch {
    return { parsed: null, raw: text };
  }
}

async function getApiBase() {
  const { customApiBase } = await chrome.storage.local.get(["customApiBase"]);
  const base = (customApiBase || self.TRUSTLENS_CONFIG?.DEFAULT_API_BASE || "").trim();
  return base.replace(/\/+$/, "");
}

async function getStoredAuth() {
  return chrome.storage.local.get(["tlAccessToken", "tlRefreshToken", "tlProfile"]);
}

async function saveStoredAuth(accessToken, refreshToken, profile) {
  await chrome.storage.local.set({
    tlAccessToken: accessToken,
    tlRefreshToken: refreshToken,
    tlProfile: profile
  });
}

async function clearStoredAuth() {
  await chrome.storage.local.remove(["tlAccessToken", "tlRefreshToken", "tlProfile"]);
}

async function refreshSessionIfPossible() {
  const { tlRefreshToken } = await getStoredAuth();
  if (!tlRefreshToken) return null;

  const base = await getApiBase();
  try {
    const res = await fetchWithTimeout(`${base}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "refresh", refreshToken: tlRefreshToken })
    });
    const { parsed: data } = await parseJsonSafe(res);
    if (!res.ok || !data?.ok || !data.accessToken) {
      if (res.status === 401) await clearStoredAuth();
      return null;
    }
    await saveStoredAuth(data.accessToken, data.refreshToken, data.profile);
    return data;
  } catch {
    return null;
  }
}

async function authedFetch(path, options = {}) {
  const base = await getApiBase();
  const { tlAccessToken } = await getStoredAuth();
  if (!tlAccessToken) return { status: 401, data: { ok: false, error: "Please log in first." } };

  const doFetch = async (token) => {
    const headers = {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    };
    const res = await fetchWithTimeout(`${base}${path}`, { ...options, headers }, 18000);
    const { parsed } = await parseJsonSafe(res);
    const data = parsed || {
      ok: false,
      error: `Backend ${path} returned HTTP ${res.status} (non-JSON). Deploy trustlens-vercel to ${base}.`
    };
    return { status: res.status, data };
  };

  let resp = await doFetch(tlAccessToken);
  if (resp.status === 401) {
    const refreshed = await refreshSessionIfPossible();
    if (refreshed?.accessToken) {
      resp = await doFetch(refreshed.accessToken);
    }
  }
  return resp;
}

function extractRegistrableDomain(hostname) {
  if (!hostname) return "";
  const clean = hostname.toLowerCase().replace(/^www\./, "").trim();
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join(".");
  if (TWO_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

async function lookupRdap(rawHost) {
  const domain = extractRegistrableDomain(rawHost);
  if (!domain || !domain.includes(".")) {
    return { ok: false, domain, reason: "Invalid or local hostname." };
  }

  try {
    const res = await fetchWithTimeout(
      `https://rdap.org/domain/${encodeURIComponent(domain)}`,
      { headers: { Accept: "application/rdap+json, application/json" } },
      4500
    );
    if (!res.ok) return { ok: false, domain, reason: `RDAP HTTP ${res.status}` };
    const data = await res.json();
    const events = Array.isArray(data.events) ? data.events : [];
    const regEvent = events.find(
      (e) => e.eventAction === "registration" || e.eventAction === "created"
    );
    const registeredAt = regEvent?.eventDate || null;
    let ageDays = null;
    if (registeredAt) {
      const regTime = Date.parse(registeredAt);
      if (!Number.isNaN(regTime)) {
        ageDays = Math.max(0, Math.floor((Date.now() - regTime) / 86400000));
      }
    }
    return { ok: true, domain, registeredAt, ageDays };
  } catch {
    return { ok: false, domain, reason: "RDAP lookup unavailable." };
  }
}

async function captureTabBase64(windowId) {
  if (typeof windowId !== "number") return null;
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
      format: "jpeg",
      quality: 45
    });
    const idx = dataUrl.indexOf("base64,");
    return idx >= 0 ? dataUrl.slice(idx + 7) : null;
  } catch {
    return null;
  }
}

async function handleAuth(message) {
  const base = await getApiBase();
  if (message.type === "AUTH_LOGOUT") {
    await clearStoredAuth();
    return { ok: true };
  }

  if (message.type === "AUTH_REFRESH_PROFILE") {
    const resp = await authedFetch("/api/auth", { method: "GET" });
    if (resp.status === 200 && resp.data?.profile) {
      const { tlAccessToken, tlRefreshToken } = await getStoredAuth();
      await saveStoredAuth(tlAccessToken, tlRefreshToken, resp.data.profile);
      return { ok: true, profile: resp.data.profile };
    }
    return { ok: false, status: resp.status, error: resp.data?.error || "Not logged in" };
  }

  try {
    const res = await fetchWithTimeout(`${base}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: message.type === "AUTH_SIGNUP" ? "signup" : "login",
        fullName: message.fullName || "",
        email: message.email,
        password: message.password
      })
    });
    const { parsed: data } = await parseJsonSafe(res);
    if (!data) {
      return {
        ok: false,
        error: `Backend /api/auth returned HTTP ${res.status}. Make sure the new backend is deployed to ${base}.`
      };
    }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || "Authentication failed" };
    }
    await saveStoredAuth(data.accessToken, data.refreshToken, data.profile);
    return { ok: true, profile: data.profile };
  } catch (err) {
    return {
      ok: false,
      error: err.name === "AbortError"
        ? `Request timed out reaching ${base}`
        : `Could not reach backend (${base}): ${err.message}`
    };
  }
}

async function runBackendInspect(payload) {
  const { tlProfile } = await getStoredAuth();
  const plan = tlProfile?.plan || "free";
  const cacheKey = `tl_v4_${plan}_${payload.cacheKey || payload.url || payload.queryTarget}`;

  if (!payload.forceRefresh) {
    const cached = await chrome.storage.local.get([cacheKey]);
    const entry = cached?.[cacheKey];
    if (entry && Date.now() - entry.ts < CACHE_TTL_MS) {
      return { ...entry.result, fromCache: true };
    }
  }

  const screenshotBase64 =
    plan === "premium" && payload.captureVisual
      ? await captureTabBase64(payload.windowId)
      : null;

  const { status, data } = await authedFetch("/api/inspect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: payload.url,
      domain: payload.domain,
      domainAgeDays: payload.domainAgeDays,
      socialHandle: payload.socialHandle,
      detectedPrice: payload.detectedPrice,
      title: payload.title,
      queryTarget: payload.queryTarget,
      sellerSignals: payload.sellerSignals,
      reviews: payload.reviews,
      textExcerpt: payload.textExcerpt,
      screenshotBase64
    })
  });

  if (status === 401) {
    return { ok: false, authRequired: true, error: data.error || "Please log in." };
  }

  if (status === 403 && data?.code === "LIMIT_REACHED") {
    if (tlProfile) {
      tlProfile.daily_scans_used = data.scansUsed;
      tlProfile.scans_remaining = 0;
      await chrome.storage.local.set({ tlProfile });
    }
    return { ok: false, limitReached: true, error: data.error };
  }

  if (!data?.ok) {
    return { ok: false, error: data?.error || "Inspection failed." };
  }

  if (tlProfile) {
    tlProfile.plan = data.plan;
    tlProfile.daily_scans_used = data.scansUsed;
    tlProfile.scans_remaining = data.scansRemaining;
    await chrome.storage.local.set({ tlProfile });
  }

  await chrome.storage.local.set({
    [cacheKey]: { ts: Date.now(), result: data }
  });

  return data;
}

function normalizeStoreKey(target) {
  return (target || "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .trim();
}

async function storeLookup(target) {
  const key = normalizeStoreKey(target);
  const base = await getApiBase();
  try {
    const res = await fetchWithTimeout(`${base}/api/store?target=${encodeURIComponent(key)}`, {}, 8000);
    const { parsed } = await parseJsonSafe(res);
    if (res.ok && parsed) return parsed;
  } catch {
    // ignore
  }
  return { ok: true, target: key, verifiedSeller: null, reviews: [] };
}

async function submitReview(payload) {
  const key = normalizeStoreKey(payload.target);
  const { status, data } = await authedFetch("/api/store", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "review",
      target: key,
      rating: Number(payload.rating) || 5,
      comment: String(payload.comment || "").trim()
    })
  });
  if (status >= 200 && status < 300 && data?.ok) return data;
  return { ok: false, error: data?.error || "Could not post review." };
}

function replyAsync(promise, sendResponse) {
  Promise.resolve(promise)
    .then((result) => sendResponse(result))
    .catch((err) => sendResponse({ ok: false, error: err?.message || "Worker error" }));
  return true;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (
    message?.type === "AUTH_SIGNUP" ||
    message?.type === "AUTH_LOGIN" ||
    message?.type === "AUTH_LOGOUT" ||
    message?.type === "AUTH_REFRESH_PROFILE"
  ) {
    return replyAsync(handleAuth(message), sendResponse);
  }
  if (message?.type === "LOOKUP_RDAP") {
    return replyAsync(lookupRdap(message.hostname), sendResponse);
  }
  if (message?.type === "BACKEND_INSPECT") {
    return replyAsync(runBackendInspect(message.payload), sendResponse);
  }
  if (message?.type === "STORE_LOOKUP") {
    return replyAsync(storeLookup(message.target), sendResponse);
  }
  if (message?.type === "SUBMIT_REVIEW") {
    return replyAsync(submitReview(message.payload), sendResponse);
  }
  return false;
});
