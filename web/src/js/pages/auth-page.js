import { initShell } from "../core/nav.js";
import { apiRequest } from "../core/api.js";
import { saveSession } from "../core/auth.js";

const mode = document.body.dataset.authMode || "login";
initShell(mode);

const form = document.getElementById("auth-page-form");
const msg = document.getElementById("auth-msg");
const btn = document.getElementById("auth-submit");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  btn.disabled = true;
  msg.textContent = "";

  try {
    const res = await apiRequest("/api/auth", {
      method: "POST",
      body: {
        action: mode,
        fullName: document.getElementById("auth-name")?.value.trim() || "",
        email: document.getElementById("auth-email").value.trim(),
        password: document.getElementById("auth-password").value
      }
    });

    if (!res.ok) {
      msg.textContent = res.data?.error || "Authentication failed.";
      return;
    }

    saveSession(res.data.accessToken, res.data.refreshToken, res.data.profile);
    const next = new URLSearchParams(window.location.search).get("next") || "/dashboard.html";
    window.location.href = next;
  } catch (err) {
    msg.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
