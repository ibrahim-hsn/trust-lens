importScripts("config.js");

/**
 * TrustLens Manifest V3 background service worker.
 * - Safe replyAsync wrapper so sendResponse is always invoked
 * - Verified-email account authentication & automatic token refresh
 * - Free (3/day) and Premium (unlimited) tier inspection
 * - Certified Seller lookup via /api/sellers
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
      if (res.status === 401 || res.status === 403) await clearStoredAuth();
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
      error: `Backend ${path} returned HTTP ${res.status} (non-JSON).`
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
      quality: 35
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
    if (resp.status === 403 && resp.data?.code === "EMAIL_NOT_VERIFIED") {
      await clearStoredAuth();
    }
    return { ok: false, status: resp.status, code: resp.data?.code, error: resp.data?.error || "Not logged in" };
  }

  try {
    const res = await fetchWithTimeout(`${base}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: message.type === "AUTH_SIGNUP" ? "signup" : "login",
        fullName: message.fullName || "",
        email: message.email,
        password: message.password,
        redirectOrigin: base
      })
    });
    const { parsed: data } = await parseJsonSafe(res);
    if (!data) {
      return {
        ok: false,
        error: `Backend /api/auth returned HTTP ${res.status}.`
      };
    }
    if (!res.ok || !data.ok) {
      return { ok: false, code: data.code, email: data.email, error: data.error || "Authentication failed" };
    }
    if (data.verificationRequired) {
      return { ok: true, verificationRequired: true, email: data.email, message: data.message };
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

function normalizeCacheKey(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return s.split("?")[0].split("#")[0].replace(/\/+$/, "");
  }
}

async function fetchRedditThreadsFromBrowser(domain, sellerName, targetName) {
  const cleanDomain = String(domain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0];
  const rootBrand = cleanDomain ? cleanDomain.split(".")[0].replace(/[-_]+/g, " ").trim() : "";
  const query = String(sellerName || "").trim() || (rootBrand.length >= 3 ? rootBrand : cleanDomain) || String(targetName || "").trim();
  if (!query || query.length < 2) return [];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=relevance&t=all&limit=6`,
      { headers: { Accept: "application/json" }, signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    const children = data?.data?.children;
    if (!Array.isArray(children)) return [];
    return children
      .map((c) => c?.data)
      .filter((p) => p && p.title && p.permalink)
      .slice(0, 5)
      .map((p) => ({
        title: String(p.title).slice(0, 140),
        subreddit: p.subreddit ? `r/${p.subreddit}` : "Reddit",
        score: typeof p.score === "number" ? p.score : 0,
        numComments: typeof p.num_comments === "number" ? p.num_comments : 0,
        snippet: String(p.selftext || "").replace(/\s+/g, " ").trim().slice(0, 220),
        url: `https://www.reddit.com${p.permalink}`
      }));
  } catch {
    return [];
  }
}

async function getCachedInspect(rawKey) {
  const { tlProfile } = await getStoredAuth();
  const plan = tlProfile?.plan || "free";
  const norm = normalizeCacheKey(rawKey);
  if (!norm) return null;
  const cacheKey = `tl_v6_${plan}_${norm}`;
  const cached = await chrome.storage.local.get([cacheKey]);
  const entry = cached?.[cacheKey];
  if (entry && Date.now() - entry.ts < CACHE_TTL_MS) {
    return { ...entry.result, fromCache: true };
  }
  return null;
}

async function runBackendInspect(payload) {
  const { tlProfile } = await getStoredAuth();
  const plan = tlProfile?.plan || "free";
  const norm = normalizeCacheKey(payload.cacheKey || payload.url || payload.queryTarget);
  const cacheKey = `tl_v6_${plan}_${norm}`;

  if (!payload.forceRefresh) {
    const hit = await getCachedInspect(norm);
    if (hit) return hit;
  }

  const [screenshotBase64, redditThreads] = await Promise.all([
    plan === "premium" && payload.captureVisual ? captureTabBase64(payload.windowId) : Promise.resolve(null),
    fetchRedditThreadsFromBrowser(
      payload.domain,
      payload.sellerSignals?.isMarketplace ? payload.sellerSignals?.sellerName : "",
      payload.queryTarget || payload.title
    )
  ]);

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
      redditThreads,
      textExcerpt: payload.textExcerpt,
      screenshotBase64
    })
  });

  if (status === 401 || (status === 403 && data?.code === "EMAIL_NOT_VERIFIED")) {
    return { ok: false, authRequired: true, code: data?.code, error: data?.error || "Please sign in with a verified account." };
  }

  if (status === 403 && data?.code === "LIMIT_REACHED") {
    if (tlProfile) {
      tlProfile.daily_scans_used = data.scansUsed;
      tlProfile.daily_limit = data.dailyLimit || tlProfile.daily_limit || 3;
      tlProfile.scans_remaining = 0;
      await chrome.storage.local.set({ tlProfile });
    }
    return { ok: false, limitReached: true, dailyLimit: data.dailyLimit || 3, error: data.error };
  }

  if (status === 429) {
    return {
      ok: false,
      rateLimited: true,
      error: data?.error || "AI summary service is temporarily rate-limited. Deterministic store signals remain active."
    };
  }

  if (!data?.ok) {
    return { ok: false, error: data?.error || "Inspection failed." };
  }

  if (tlProfile) {
    tlProfile.plan = data.plan;
    tlProfile.daily_limit = data.dailyLimit || tlProfile.daily_limit || 3;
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
  if (!key) return { ok: true, target: "", verifiedSeller: null, reviews: [], communityStats: { count: 0, avgRating: null } };
  const base = await getApiBase();

  try {
    const res = await fetchWithTimeout(
      `${base}/api/store?target=${encodeURIComponent(key)}`,
      {},
      7000
    );
    const { parsed } = await parseJsonSafe(res);
    if (res.ok && parsed?.ok) {
      return parsed;
    }
  } catch {
    // ignore offline
  }

  return { ok: true, target: key, verifiedSeller: null, reviews: [], communityStats: { count: 0, avgRating: null } };
}

async function submitReview(payload) {
  const key = normalizeStoreKey(payload.target);
  if (!key) return { ok: false, error: "Invalid store target." };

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
  return { ok: false, error: data?.error || "Could not publish review." };
}

async function getAccountLibraryCacheKey() {
  const { tlProfile } = await getStoredAuth();
  return tlProfile?.id ? `tl_lib_${tlProfile.id}` : null;
}

async function handleLibrary(message) {
  const cacheKey = await getAccountLibraryCacheKey();
  if (!cacheKey) return { ok: false, items: [], error: "Sign in to view your saved library." };

  if (message.type === "LIBRARY_LIST") {
    const { status, data } = await authedFetch("/api/store?action=library", { method: "GET" });
    if (status === 200 && data?.ok && Array.isArray(data.items)) {
      await chrome.storage.local.set({ [cacheKey]: data.items });
      return { ok: true, items: data.items };
    }
    const cached = await chrome.storage.local.get([cacheKey]);
    return { ok: true, items: Array.isArray(cached?.[cacheKey]) ? cached[cacheKey] : [] };
  }

  if (message.type === "LIBRARY_SAVE") {
    const entry = message.entry || {};
    const { status, data } = await authedFetch("/api/store", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "library_save", ...entry })
    });
    if (status >= 200 && status < 300 && data?.ok && data.item) {
      const cached = await chrome.storage.local.get([cacheKey]);
      const prev = Array.isArray(cached?.[cacheKey]) ? cached[cacheKey] : [];
      const next = [data.item, ...prev.filter((x) => x.key !== data.item.key)];
      await chrome.storage.local.set({ [cacheKey]: next });
      return { ok: true, items: next, item: data.item };
    }
    return { ok: false, error: data?.error || "Could not save store." };
  }

  if (message.type === "LIBRARY_REMOVE") {
    const key = normalizeStoreKey(message.key);
    const { status, data } = await authedFetch("/api/store", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "library_remove", key })
    });
    if (status >= 200 && status < 300 && data?.ok) {
      const cached = await chrome.storage.local.get([cacheKey]);
      const prev = Array.isArray(cached?.[cacheKey]) ? cached[cacheKey] : [];
      const next = prev.filter((x) => x.key !== key);
      await chrome.storage.local.set({ [cacheKey]: next });
      return { ok: true, items: next };
    }
    return { ok: false, error: data?.error || "Could not remove store." };
  }

  return { ok: false, error: "Unsupported library action." };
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
  if (message?.type === "CHECK_INSPECT_CACHE") {
    return replyAsync(getCachedInspect(message.cacheKey), sendResponse);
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
  if (
    message?.type === "LIBRARY_LIST" ||
    message?.type === "LIBRARY_SAVE" ||
    message?.type === "LIBRARY_REMOVE"
  ) {
    return replyAsync(handleLibrary(message), sendResponse);
  }
  return false;
});
