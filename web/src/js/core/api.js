import { getToken } from "./auth.js";

/**
 * Unified API client for Cloudflare Pages Functions (/api/*)
 * with graceful localStorage fallback when running offline/static.
 */
const LOCAL_REPORTS_KEY = "tl_wt_local_reports";

export async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && typeof options.body === "object" && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    options = { ...options, body: JSON.stringify(options.body) };
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { ok: false, error: `HTTP ${res.status}` };
  }
  return { ok: res.ok && data?.ok !== false, status: res.status, data };
}

export function saveReportLocally(record) {
  const all = getLocalReports();
  const id = record.id || `local_${Date.now()}`;
  const entry = { ...record, id, createdAt: record.createdAt || new Date().toISOString() };
  const next = [entry, ...all.filter((r) => String(r.id) !== String(id))].slice(0, 30);
  localStorage.setItem(LOCAL_REPORTS_KEY, JSON.stringify(next));
  sessionStorage.setItem("tl_wt_active_report", JSON.stringify(entry));
  return entry;
}

export function getLocalReports() {
  try {
    const raw = localStorage.getItem(LOCAL_REPORTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function getActiveReport() {
  try {
    const raw = sessionStorage.getItem("tl_wt_active_report");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
