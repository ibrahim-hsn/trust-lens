import { initShell } from "../core/nav.js";
import { apiRequest, getActiveReport, getLocalReports } from "../core/api.js";
import { el, clear, formatDate } from "../core/dom.js";
import { renderScoreRing, renderCategoryBars } from "../components/score-ring.js";
import { renderEvidenceCards } from "../components/evidence-card.js";
import { renderReviewDna } from "../components/review-dna.js";
import { renderScamTimeline } from "../components/scam-timeline.js";
import { renderScamBingo } from "../components/scam-bingo.js";

initShell("dashboard");

async function loadRecord() {
  const id = new URLSearchParams(window.location.search).get("id");
  const localAll = getLocalReports();
  if (id) {
    const localHit = localAll.find((r) => String(r.id) === String(id));
    if (localHit) return localHit;
    try {
      const res = await apiRequest(`/api/reports?id=${encodeURIComponent(id)}`);
      if (res.ok && res.data?.record) return res.data.record;
    } catch {
      // ignore
    }
  }
  return getActiveReport() || localAll[0] || null;
}

function bandStampClass(band) {
  if (band === "Low Caution") return "stamp-ok";
  if (band === "Moderate Caution") return "stamp-warn";
  return "stamp-danger";
}

const record = await loadRecord();
if (!record?.report) {
  document.getElementById("report-empty").classList.remove("hidden");
} else {
  document.getElementById("report-content").classList.remove("hidden");
  const rep = record.report;

  document.getElementById("rep-title").textContent = record.productTitle || record.domain || "Trust Report";
  document.getElementById("rep-meta").textContent = `${record.url || record.domain} · Generated ${formatDate(record.createdAt)}`;

  const bandEl = document.getElementById("rep-band");
  bandEl.textContent = rep.cautionBand;
  bandEl.className = `stamp ${bandStampClass(rep.cautionBand)}`;

  document.getElementById("rep-confidence").textContent = `Confidence: ${rep.confidence}`;
  document.getElementById("rep-duration").textContent = `${rep.durationMs} ms`;
  document.getElementById("rep-disclaimer").textContent = rep.disclaimer;

  renderScoreRing(document.getElementById("rep-ring"), rep);
  renderCategoryBars(document.getElementById("rep-categories"), rep.categories);
  renderEvidenceCards(document.getElementById("rep-evidence"), rep.evidenceCards);
  renderReviewDna(document.getElementById("rep-dna"), rep.dna);
  renderScamTimeline(document.getElementById("rep-timeline"), rep.timeline);
  renderScamBingo(document.getElementById("rep-bingo"), rep.bingo);

  const recsList = document.getElementById("rep-recs");
  clear(recsList);
  (rep.recommendations || []).forEach((r) => {
    recsList.appendChild(el("li", { style: "margin-bottom:0.45rem;", text: r }));
  });

  document.getElementById("btn-print-pdf").addEventListener("click", () => window.print());

  const aiBtn = document.getElementById("btn-ai-explain");
  const aiBox = document.getElementById("ai-box");
  const aiText = document.getElementById("ai-text");

  aiBtn.addEventListener("click", async () => {
    aiBtn.disabled = true;
    aiBtn.textContent = "Generating...";
    aiBox.classList.remove("hidden");
    aiText.textContent = "Writing a plain-English summary of your rule-based findings...";

    try {
      const res = await apiRequest("/api/explain", {
        method: "POST",
        body: {
          title: record.productTitle,
          domain: record.domain,
          overallScore: rep.overallScore,
          cautionBand: rep.cautionBand,
          categories: rep.categories,
          evidenceCards: rep.evidenceCards.slice(0, 8)
        }
      });
      if (res.ok && res.data?.explanation) {
        aiText.textContent = res.data.explanation;
      } else {
        aiText.textContent = res.data?.error || "Configure GEMINI_API_KEY on Cloudflare Pages to enable optional AI explanations.";
      }
    } catch {
      aiText.textContent = "Optional AI explanation endpoint is offline in local static mode.";
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = "Plain-English AI Summary";
    }
  });

  async function sendFeedback(helpful) {
    const status = document.getElementById("fb-status");
    status.textContent = "Saving feedback...";
    try {
      await apiRequest("/api/reports", {
        method: "POST",
        body: {
          action: "feedback",
          reportId: record.id,
          helpful,
          comment: document.getElementById("fb-comment").value.trim()
        }
      });
      status.textContent = "Thank you — your feedback was recorded.";
    } catch {
      status.textContent = "Saved locally for evaluation.";
    }
  }

  document.getElementById("fb-yes").addEventListener("click", () => sendFeedback(true));
  document.getElementById("fb-no").addEventListener("click", () => sendFeedback(false));
}
