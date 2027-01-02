import { initShell } from "../core/nav.js";
import { apiRequest, getActiveReport, getLocalReports } from "../core/api.js";
import { isLoggedIn } from "../core/auth.js";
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
    aiText.textContent = "Searching Trustpilot, Reddit & public reviews to summarize customer experience...";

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
        clear(aiText);
        if (typeof res.data.reputationScore === "number") {
          aiText.appendChild(
            el("div", {
              style: "font-weight:700;margin-bottom:0.45rem;color:var(--accent);",
              text: `AI Web Reputation Score (Trustpilot & Reddit): ${res.data.reputationScore}/100${res.data.usedSearch ? " · Live Web Search" : ""}`
            })
          );
        }
        aiText.appendChild(el("p", { style: "margin:0 0 0.55rem 0;", text: res.data.explanation }));
        if (res.data.trustpilotSummary) {
          aiText.appendChild(
            el("p", { style: "margin:0 0 0.35rem 0;font-size:0.88rem;", text: `Trustpilot: ${res.data.trustpilotSummary}` })
          );
        }
        if (res.data.redditSummary) {
          aiText.appendChild(
            el("p", { style: "margin:0 0 0.45rem 0;font-size:0.88rem;", text: `Reddit: ${res.data.redditSummary}` })
          );
        }
        if (Array.isArray(res.data.webSources) && res.data.webSources.length) {
          const srcWrap = el("div", { style: "display:flex;flex-wrap:wrap;gap:0.4rem;margin-top:0.5rem;" });
          res.data.webSources.forEach((s) => {
            const a = el("a", {
              href: s.url,
              target: "_blank",
              rel: "noopener noreferrer",
              class: "btn btn-ghost",
              style: "font-size:0.78rem;padding:0.2rem 0.55rem;",
              text: s.title
            });
            srcWrap.appendChild(a);
          });
          aiText.appendChild(srcWrap);
        }
      } else {
        aiText.textContent = res.data?.error || "Configure GEMINI_API_KEY on Vercel to enable AI Web Reputation analysis.";
      }
    } catch {
      aiText.textContent = "AI Web Reputation endpoint is offline in local static mode.";
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = "AI Web Reputation & Summary";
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

  // Account-Bound Save to Library from Web Report
  const saveLibBtn = document.getElementById("btn-save-library");
  saveLibBtn?.addEventListener("click", async () => {
    if (!isLoggedIn()) {
      window.location.href = `/login.html?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
      return;
    }
    saveLibBtn.disabled = true;
    const res = await apiRequest("/api/store", {
      method: "POST",
      body: {
        action: "library_save",
        key: record.domain || record.url,
        label: record.productTitle || record.domain,
        domain: record.domain || "",
        url: record.url || "",
        score: rep.overallScore,
        status: rep.cautionBand
      }
    });
    saveLibBtn.textContent = res.ok ? "Saved to Library" : "Save Failed";
    if (!res.ok) saveLibBtn.disabled = false;
  });

  // Shared Community Shopper Reviews (Web + Extension)
  const targetDomain = record.siteData?.domain || record.domain || record.url;
  async function loadCommunityReviews() {
    const listEl = document.getElementById("comm-list");
    const statsEl = document.getElementById("comm-stats");
    if (!listEl || !statsEl) return;
    try {
      const res = await apiRequest(`/api/store?target=${encodeURIComponent(targetDomain)}`);
      const revs = res.ok && Array.isArray(res.data?.reviews) ? res.data.reviews : [];
      const avg = res.data?.communityStats?.avgRating;
      statsEl.textContent = revs.length ? `${revs.length} review(s) · ${avg}/5 avg` : "0 reviews";
      clear(listEl);
      if (!revs.length) {
        listEl.appendChild(el("p", { style: "font-size:0.86rem;color:var(--ink-muted);margin:0;", text: "No community shopper reviews for this store yet." }));
        return;
      }
      revs.slice(0, 6).forEach((r) => {
        listEl.appendChild(
          el("div", { class: "cat-item", style: "margin-bottom:0.5rem;" }, [
            el("div", { class: "cat-head", style: "margin-bottom:0.2rem;" }, [
              el("span", { text: `${r.author} · ${r.rating}/5 ★` }),
              el("span", { class: "mono", style: "font-size:0.78rem;color:var(--ink-muted);", text: r.createdAt })
            ]),
            el("p", { style: "margin:0;font-size:0.88rem;", text: r.comment })
          ])
        );
      });
    } catch {
      statsEl.textContent = "Offline";
    }
  }

  loadCommunityReviews();

  document.getElementById("comm-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const commMsg = document.getElementById("comm-msg");
    const commBtn = document.getElementById("btn-comm-submit");
    if (!isLoggedIn()) {
      commMsg.textContent = "Please sign in first to publish a community review.";
      return;
    }
    commBtn.disabled = true;
    const res = await apiRequest("/api/store", {
      method: "POST",
      body: {
        action: "review",
        target: targetDomain,
        rating: document.getElementById("comm-rating").value,
        comment: document.getElementById("comm-comment").value.trim()
      }
    });
    commBtn.disabled = false;
    if (res.ok) {
      document.getElementById("comm-comment").value = "";
      commMsg.textContent = "Published! Your review now helps other TrustLens shoppers on web and Chrome.";
      await loadCommunityReviews();
    } else {
      commMsg.textContent = res.data?.error || "Could not publish review.";
    }
  });
}
