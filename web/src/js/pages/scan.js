import { initShell } from "../core/nav.js";
import { apiRequest, saveReportLocally } from "../core/api.js";
import { parseCsvReviews, parseManualReviews } from "../engine/text-utils.js";
import { buildTrustReport } from "../engine/scoring.js";

initShell("scan");

const urlInput = document.getElementById("scan-url");
const titleInput = document.getElementById("scan-title");
const discountInput = document.getElementById("scan-discount");
const descInput = document.getElementById("scan-desc");
const csvInput = document.getElementById("scan-csv");
const reviewsInput = document.getElementById("scan-reviews");
const alertBox = document.getElementById("scan-alert");
const statusPanel = document.getElementById("scan-status-panel");
const progressEl = document.getElementById("scan-progress");
const runBtn = document.getElementById("btn-run-scan");
const optionalDetails = document.getElementById("optional-details");

let csvReviews = [];
let demoSiteOverride = null;

function setScanStep(stepNum, message) {
  if (statusPanel) statusPanel.classList.remove("hidden");
  if (progressEl) progressEl.textContent = message;
  [1, 2, 3].forEach((n) => {
    document.getElementById(`step-pill-${n}`)?.classList.toggle("active", n === stepNum);
  });
}

const params = new URLSearchParams(window.location.search);
if (params.get("url")) {
  urlInput.value = params.get("url");
}

csvInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) {
    csvReviews = [];
    return;
  }
  const text = await file.text();
  csvReviews = parseCsvReviews(text);
  showAlert(`Loaded ${csvReviews.length} review(s) from ${file.name}.`, "alert-ok");
});

document.getElementById("btn-demo-scam").addEventListener("click", () => {
  urlInput.value = "http://flash-mega-deals-watch.xyz/product/luxury-pro";
  titleInput.value = "Luxury Chronos Smartwatch Pro";
  discountInput.value = "88";
  descInput.value = "HURRY! Only 3 items left! Flash sale ends in 00:05:19. Best watch.";
  reviewsInput.value = [
    "5 | 2026-12-20 | I was skeptical at first but this watch exceeded all expectations game changer!",
    "5 | 2026-12-20 | I was skeptical at first but this watch exceeded all expectations must have!",
    "5 | 2026-12-20 | Best product ever worth every single penny five stars all the way!",
    "5 | 2026-12-21 | Exceeded all expectations highly recommend to everyone look no further!",
    "5 | 2026-12-21 | Terrible cheap plastic arrived broken and seller blocked me.",
    "5 | 2026-12-21 | Amazing product fast shipping top notch quality 100% satisfied!"
  ].join("\n");
  if (optionalDetails) optionalDetails.open = true;
  demoSiteOverride = {
    url: urlInput.value,
    hostname: "flash-mega-deals-watch.xyz",
    isHttps: false,
    domainAgeDays: 14,
    registeredAt: "2026-12-13",
    registrar: "Demo Registrar",
    pageFetched: true,
    safeBrowsingFlagged: false,
    policies: {
      hasContact: false,
      hasReturnPolicy: false,
      hasPhysicalAddress: false,
      hasPrivacyPolicy: false,
      hasShippingPolicy: false
    }
  };
  showAlert("Loaded suspicious sample dataset. Click Run Investigation to generate the report.", "alert-warn");
});

document.getElementById("btn-demo-legit").addEventListener("click", () => {
  urlInput.value = "https://sample-campus-books.pk/books/designing-web-interfaces";
  titleInput.value = "Designing Web Interfaces — Sample Fictional Store";
  discountInput.value = "10";
  descInput.value = "340-page paperback edition with full color illustrations, ISBN 978-0596516253, ships from Gulberg Lahore within 3 business days.";
  reviewsInput.value = [
    "5 | 2026-06-12 | Thick paper quality and crisp diagrams, arrived well packed in cardboard.",
    "4 | 2026-07-18 | Took 4 days to reach Islamabad via TCS, binding is solid.",
    "5 | 2026-08-29 | Original print edition, very useful for our Web Technologies semester course.",
    "3 | 2026-09-14 | Good reference book though some UI screenshots feel dated.",
    "5 | 2026-10-22 | Customer support confirmed stock on WhatsApp before dispatch.",
    "4 | 2026-11-19 | Fair price compared to importing, clean cover with no creases."
  ].join("\n");
  if (optionalDetails) optionalDetails.open = true;
  demoSiteOverride = {
    url: urlInput.value,
    hostname: "sample-campus-books.pk",
    isHttps: true,
    domainAgeDays: 4200,
    registeredAt: "2015-06-10",
    registrar: "PKNIC (Sample)",
    pageFetched: true,
    safeBrowsingFlagged: false,
    policies: {
      hasContact: true,
      hasReturnPolicy: true,
      hasPhysicalAddress: true,
      hasPrivacyPolicy: true,
      hasShippingPolicy: true
    }
  };
  showAlert("Loaded fictional established-store sample dataset. Click Run Investigation to generate the report.", "alert-ok");
});

urlInput.addEventListener("input", () => {
  demoSiteOverride = null;
});

function showAlert(msg, cls = "") {
  alertBox.textContent = msg;
  alertBox.className = `alert ${cls}`.trim();
  alertBox.classList.remove("hidden");
}

document.getElementById("scan-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  runBtn.disabled = true;
  runBtn.textContent = "Investigating...";
  alertBox.classList.add("hidden");
  setScanStep(1, "Querying ICANN RDAP domain age & inspecting storefront policies...");

  const targetUrl = urlInput.value.trim();
  const manualReviews = parseManualReviews(reviewsInput.value);
  const allReviews = [...csvReviews, ...manualReviews];

  try {
    let siteData = demoSiteOverride;
    let fetchedProduct = {};

    if (!siteData) {
      try {
        const res = await apiRequest("/api/fetch-site", {
          method: "POST",
          body: { url: targetUrl }
        });
        if (res.ok && res.data?.siteData) {
          siteData = res.data.siteData;
          fetchedProduct = res.data.productData || {};
        }
      } catch {
        // Offline fallback
      }
    }

    if (!siteData) {
      let parsedUrl = null;
      try {
        parsedUrl = new URL(targetUrl);
      } catch {
        parsedUrl = null;
      }
      siteData = {
        url: targetUrl,
        hostname: parsedUrl?.hostname || targetUrl,
        isHttps: parsedUrl ? parsedUrl.protocol === "https:" : true,
        domainAgeDays: null,
        registeredAt: null,
        pageFetched: false,
        policies: {}
      };
    }

    setScanStep(2, "Evaluating 4-pillar trust rules & review authenticity patterns...");

    const productData = {
      title: titleInput.value.trim() || fetchedProduct.title || siteData.hostname,
      description: descInput.value.trim() || fetchedProduct.description || "",
      discountPct: discountInput.value ? Number(discountInput.value) : fetchedProduct.discountPct,
      listedPrice: fetchedProduct.listedPrice || null,
      originalPrice: fetchedProduct.originalPrice || null,
      hasCountdownTimer: fetchedProduct.hasCountdownTimer || false,
      pageSnippet: fetchedProduct.pageSnippet || ""
    };

    const report = buildTrustReport({
      siteData,
      productData,
      reviews: allReviews
    });

    const fullRecord = {
      url: targetUrl,
      domain: siteData.hostname,
      productTitle: productData.title,
      siteData,
      productData,
      report
    };

    setScanStep(3, "Finalizing Evidence Report...");

    let savedId = null;
    try {
      const saveRes = await apiRequest("/api/reports", {
        method: "POST",
        body: {
          action: "save_report",
          record: fullRecord,
          reviews: allReviews.slice(0, 60)
        }
      });
      if (saveRes.status === 403 && saveRes.data?.code === "LIMIT_REACHED") {
        showAlert(saveRes.data.error, "alert-warn");
        runBtn.disabled = false;
        runBtn.textContent = "Run Investigation";
        statusPanel?.classList.add("hidden");
        return;
      }
      if (saveRes.ok && saveRes.data?.reportId) {
        savedId = saveRes.data.reportId;
      }
    } catch {
      // Guest / offline fallback saves locally
    }

    const stored = saveReportLocally({ ...fullRecord, id: savedId || undefined });
    window.location.href = `/report.html?id=${encodeURIComponent(stored.id)}`;
  } catch (err) {
    showAlert(`Scan error: ${err.message}`, "alert-danger");
    runBtn.disabled = false;
    runBtn.textContent = "Run Investigation";
    statusPanel?.classList.add("hidden");
  }
});
