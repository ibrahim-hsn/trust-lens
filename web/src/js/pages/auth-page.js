import { initShell } from "../core/nav.js";
import { apiRequest } from "../core/api.js";
import { saveSession } from "../core/auth.js";

const mode = document.body.dataset.authMode || "login";
initShell(mode);

const form = document.getElementById("auth-page-form");
const msg = document.getElementById("auth-msg");
const btn = document.getElementById("auth-submit");
const banner = document.getElementById("auth-banner");
const pendingPanel = document.getElementById("verify-pending-panel");
const pendingEmailEl = document.getElementById("verify-pending-email");
const resendBtn = document.getElementById("btn-resend-verify");
const resendInlineWrap = document.getElementById("resend-inline-wrap");
const resendInlineBtn = document.getElementById("btn-resend-inline");
const forgotLink = document.getElementById("btn-forgot-toggle");
const resetPanel = document.getElementById("password-reset-panel");
const newPassPanel = document.getElementById("new-password-panel");

let pendingEmail = "";
let recoveryAccessToken = "";

function showBanner(text, variant = "alert-ok") {
  if (!banner) return;
  banner.textContent = text;
  banner.className = `alert ${variant}`;
  banner.classList.remove("hidden");
}

function setMsg(text, isOk = false) {
  if (!msg) return;
  msg.textContent = text;
  msg.style.color = isOk ? "var(--ok)" : "var(--danger)";
}

async function triggerResend(targetBtn, emailToUse) {
  const email = (emailToUse || document.getElementById("auth-email")?.value || "").trim();
  if (!email) {
    setMsg("Enter your email address first so we can resend the verification link.");
    return;
  }
  const orig = targetBtn.textContent;
  targetBtn.disabled = true;
  targetBtn.textContent = "Sending...";
  try {
    const res = await apiRequest("/api/auth", {
      method: "POST",
      body: {
        action: "resend_verification",
        email,
        redirectOrigin: window.location.origin
      }
    });
    if (res.ok) {
      showBanner(res.data?.message || `Verification link sent to ${email}.`, "alert-ok");
      setMsg("");
    } else {
      showBanner(res.data?.error || "Could not resend verification email.", "alert-warn");
    }
  } catch (err) {
    showBanner(err.message, "alert-danger");
  } finally {
    targetBtn.disabled = false;
    targetBtn.textContent = orig;
  }
}

// Handle Supabase Email Verification & Password Recovery Redirects (Hash or Query)
async function handleEmailCallback() {
  const hashRaw = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
  const hashParams = new URLSearchParams(hashRaw);
  const queryParams = new URLSearchParams(window.location.search);

  const errCode = hashParams.get("error_code") || queryParams.get("error_code");
  const errDesc = hashParams.get("error_description") || queryParams.get("error_description");
  if (errCode || errDesc) {
    history.replaceState(null, "", window.location.pathname);
    const friendly =
      errCode === "otp_expired"
        ? "This verification link has expired or has already been used. Enter your email below and click Resend Verification Email."
        : errDesc.replace(/\+/g, " ");
    showBanner(friendly, "alert-warn");
    if (resendInlineWrap) resendInlineWrap.classList.remove("hidden");
    return;
  }

  // Case A: Implicit flow (#access_token=...&type=signup|recovery)
  const hashToken = hashParams.get("access_token");
  const hashRefresh = hashParams.get("refresh_token") || "";
  const hashType = hashParams.get("type") || "";
  if (hashToken) {
    history.replaceState(null, "", window.location.pathname);

    if (hashType === "recovery" && newPassPanel) {
      recoveryAccessToken = hashToken;
      form?.classList.add("hidden");
      newPassPanel.classList.remove("hidden");
      showBanner("Reset link verified. Choose your new password below.", "alert-ok");
      return;
    }

    showBanner("Validating your verified email session...", "alert-ok");
    try {
      const res = await fetch("/api/auth", {
        headers: { Authorization: `Bearer ${hashToken}` }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok && data.profile) {
        saveSession(hashToken, hashRefresh, data.profile);
        showBanner("Email verified! Redirecting to your Trust Passport...", "alert-ok");
        setTimeout(() => {
          window.location.href = "/dashboard.html";
        }, 650);
      } else {
        showBanner(data?.error || "Could not validate verification session. Please log in below.", "alert-warn");
      }
    } catch {
      showBanner("Network error validating session. Please log in below.", "alert-warn");
    }
    return;
  }

  // Case B: PKCE / OTP flow (?token_hash=...&type=signup|email|recovery)
  const tokenHash = queryParams.get("token_hash");
  const otpType = queryParams.get("type") || "signup";
  if (tokenHash) {
    history.replaceState(null, "", window.location.pathname);
    showBanner("Confirming your email verification link...", "alert-ok");
    const res = await apiRequest("/api/auth", {
      method: "POST",
      body: { action: "verify_otp", tokenHash, type: otpType }
    });
    if (res.ok && res.data?.accessToken) {
      if (otpType === "recovery" && newPassPanel) {
        recoveryAccessToken = res.data.accessToken;
        form?.classList.add("hidden");
        newPassPanel.classList.remove("hidden");
        showBanner("Reset link verified. Choose your new password below.", "alert-ok");
        return;
      }
      saveSession(res.data.accessToken, res.data.refreshToken, res.data.profile);
      showBanner("Email verified! Redirecting to your Trust Passport...", "alert-ok");
      setTimeout(() => {
        window.location.href = "/dashboard.html";
      }, 650);
    } else {
      showBanner(
        res.data?.error || "This verification link has expired or has already been used.",
        "alert-warn"
      );
      if (resendInlineWrap) resendInlineWrap.classList.remove("hidden");
    }
    return;
  }

  if (queryParams.get("verified") === "1") {
    showBanner("Email confirmed. Sign in below to access your account.", "alert-ok");
  }
}

handleEmailCallback();

form?.addEventListener("submit", async (e) => {
  e.preventDefault();
  btn.disabled = true;
  setMsg("");
  if (resendInlineWrap) resendInlineWrap.classList.add("hidden");

  const email = document.getElementById("auth-email").value.trim();

  try {
    const res = await apiRequest("/api/auth", {
      method: "POST",
      body: {
        action: mode,
        fullName: document.getElementById("auth-name")?.value.trim() || "",
        email,
        password: document.getElementById("auth-password").value,
        redirectOrigin: window.location.origin
      }
    });

    if (!res.ok) {
      setMsg(res.data?.error || "Authentication failed.");
      if (res.data?.code === "EMAIL_NOT_VERIFIED") {
        pendingEmail = res.data?.email || email;
        if (resendInlineWrap) resendInlineWrap.classList.remove("hidden");
      }
      return;
    }

    if (res.data?.verificationRequired) {
      pendingEmail = res.data.email || email;
      if (pendingEmailEl) pendingEmailEl.textContent = pendingEmail;
      form.classList.add("hidden");
      document.getElementById("auth-switch-copy")?.classList.add("hidden");
      pendingPanel?.classList.remove("hidden");
      return;
    }

    saveSession(res.data.accessToken, res.data.refreshToken, res.data.profile);
    const next = new URLSearchParams(window.location.search).get("next") || "/dashboard.html";
    window.location.href = next;
  } catch (err) {
    setMsg(err.message);
  } finally {
    btn.disabled = false;
  }
});

resendBtn?.addEventListener("click", () => triggerResend(resendBtn, pendingEmail));
resendInlineBtn?.addEventListener("click", () => triggerResend(resendInlineBtn, pendingEmail));

document.getElementById("btn-change-email")?.addEventListener("click", () => {
  pendingPanel?.classList.add("hidden");
  form?.classList.remove("hidden");
  document.getElementById("auth-switch-copy")?.classList.remove("hidden");
});

forgotLink?.addEventListener("click", (e) => {
  e.preventDefault();
  form?.classList.toggle("hidden");
  resetPanel?.classList.toggle("hidden");
});

document.getElementById("btn-cancel-reset")?.addEventListener("click", () => {
  resetPanel?.classList.add("hidden");
  form?.classList.remove("hidden");
});

document.getElementById("reset-request-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const rBtn = document.getElementById("btn-send-reset");
  const rEmail = document.getElementById("reset-email").value.trim();
  rBtn.disabled = true;
  try {
    const res = await apiRequest("/api/auth", {
      method: "POST",
      body: {
        action: "forgot_password",
        email: rEmail,
        redirectOrigin: window.location.origin
      }
    });
    showBanner(
      res.data?.message || res.data?.error || "Password reset instructions sent.",
      res.ok ? "alert-ok" : "alert-warn"
    );
  } finally {
    rBtn.disabled = false;
  }
});

document.getElementById("new-password-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const npBtn = document.getElementById("btn-save-new-pass");
  const newPassword = document.getElementById("new-password-input").value;
  npBtn.disabled = true;
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${recoveryAccessToken}`
      },
      body: JSON.stringify({ action: "update_password", password: newPassword })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      showBanner(data.message || "Password updated. Sign in with your new password.", "alert-ok");
      newPassPanel.classList.add("hidden");
      form?.classList.remove("hidden");
    } else {
      showBanner(data?.error || "Could not update password.", "alert-danger");
    }
  } finally {
    npBtn.disabled = false;
  }
});
