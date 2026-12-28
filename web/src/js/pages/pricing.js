import { initShell } from "../core/nav.js";
import { apiRequest } from "../core/api.js";
import { getProfile, isLoggedIn, refreshProfile } from "../core/auth.js";
import { el, clear, formatDate } from "../core/dom.js";

initShell("pricing");

const banner = document.getElementById("pricing-banner");
const stripeBtn = document.getElementById("btn-stripe-checkout");
const portalBtn = document.getElementById("btn-stripe-portal");
let compressedProof = null;

function showBanner(msg, cls = "alert-ok") {
  banner.textContent = msg;
  banner.className = `alert ${cls}`;
  banner.classList.remove("hidden");
}

const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get("checkout") === "success") {
  await refreshProfile();
  showBanner("Stripe Checkout succeeded! Your Premium status will activate via webhook in moments.", "alert-ok");
} else if (urlParams.get("checkout") === "cancel") {
  showBanner("Checkout was cancelled. You can try again anytime or use JazzCash/Easypaisa below.", "alert-warn");
}

const profile = getProfile();
if (profile?.plan === "premium") {
  portalBtn.classList.remove("hidden");
}

stripeBtn.addEventListener("click", async () => {
  if (!isLoggedIn()) {
    window.location.href = "/login.html?next=/pricing.html";
    return;
  }
  stripeBtn.disabled = true;
  stripeBtn.textContent = "Opening Stripe Checkout...";
  try {
    const res = await apiRequest("/api/stripe-checkout", {
      method: "POST",
      body: { action: "checkout" }
    });
    if (res.ok && res.data?.url) {
      window.location.href = res.data.url;
      return;
    }
    showBanner(res.data?.error || "Configure STRIPE_SECRET_KEY and STRIPE_PRICE_ID in Cloudflare Pages env vars.", "alert-warn");
  } catch (err) {
    showBanner(err.message, "alert-danger");
  } finally {
    stripeBtn.disabled = false;
    stripeBtn.textContent = "Pay with Stripe (Test Mode)";
  }
});

portalBtn.addEventListener("click", async () => {
  portalBtn.disabled = true;
  try {
    const res = await apiRequest("/api/stripe-checkout", {
      method: "POST",
      body: { action: "portal" }
    });
    if (res.ok && res.data?.url) {
      window.location.href = res.data.url;
      return;
    }
    showBanner(res.data?.error || "Billing portal unavailable for this account.", "alert-warn");
  } finally {
    portalBtn.disabled = false;
  }
});

document.getElementById("btn-copy-account").addEventListener("click", async (e) => {
  await navigator.clipboard.writeText("03391221222");
  e.target.textContent = "Copied!";
  setTimeout(() => {
    e.target.textContent = "Copy Number";
  }, 1600);
});

document.getElementById("mp-file").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  const preview = document.getElementById("mp-preview");
  if (!file) {
    compressedProof = null;
    preview.classList.add("hidden");
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxW = 1200;
      const scale = img.width > maxW ? maxW / img.width : 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
      compressedProof = { dataUrl, mimeType: "image/jpeg" };
      preview.src = dataUrl;
      preview.classList.remove("hidden");
    };
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
});

document.getElementById("manual-pay-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!isLoggedIn()) {
    window.location.href = "/login.html?next=/pricing.html";
    return;
  }
  const statusEl = document.getElementById("mp-status");
  const btn = document.getElementById("btn-submit-manual");
  if (!compressedProof) {
    statusEl.textContent = "Please attach your payment screenshot first.";
    return;
  }
  btn.disabled = true;
  statusEl.textContent = "Uploading screenshot...";

  try {
    const res = await apiRequest("/api/manual-upgrade", {
      method: "POST",
      body: {
        paymentMethod: document.getElementById("mp-method").value,
        senderPhone: document.getElementById("mp-phone").value.trim(),
        transactionId: document.getElementById("mp-tid").value.trim(),
        screenshotBase64: compressedProof.dataUrl,
        mimeType: compressedProof.mimeType
      }
    });
    if (!res.ok) throw new Error(res.data?.error || "Upload failed");
    statusEl.textContent = res.data.message || "Submitted! Activating within 1 hour.";
    e.target.reset();
    compressedProof = null;
    document.getElementById("mp-preview").classList.add("hidden");
    await loadManualRequests();
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

async function loadManualRequests() {
  if (!isLoggedIn()) return;
  const wrap = document.getElementById("local-requests");
  try {
    const res = await apiRequest("/api/manual-upgrade");
    if (!res.ok || !res.data?.requests?.length) return;
    clear(wrap);
    wrap.appendChild(el("h3", { style: "margin-top:0;font-size:1rem;", text: "Your Local Payment Requests" }));
    res.data.requests.forEach((r) => {
      const cls = r.status === "approved" ? "stamp-ok" : r.status === "rejected" ? "stamp-danger" : "stamp-warn";
      wrap.appendChild(
        el("div", { class: "cat-item", style: "margin-bottom:0.5rem;" }, [
          el("div", { class: "cat-head", style: "margin-bottom:0.2rem;" }, [
            el("span", { text: `${r.payment_method} · Rs. ${r.amount_pkr} · TID ${r.transaction_id}` }),
            el("span", { class: `stamp ${cls}`, text: r.status.toUpperCase() })
          ]),
          el("div", { style: "font-size:0.84rem;color:var(--ink-muted);", text: `Submitted ${formatDate(r.created_at)}` })
        ])
      );
    });
  } catch {
    // ignore
  }
}

loadManualRequests();
