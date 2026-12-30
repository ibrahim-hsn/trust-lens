import { initShell } from "../core/nav.js";
import { el, clear } from "../core/dom.js";

initShell("detective");

const stage = document.getElementById("case-stage");
const scorePill = document.getElementById("detective-score-pill");

let cases = [];
let idx = 0;
let totalScore = 0;

async function start() {
  const res = await fetch("/src/data/detective-cases.json");
  cases = await res.json();
  idx = 0;
  totalScore = 0;
  updateScore();
  renderCase();
}

function updateScore() {
  scorePill.textContent = `Sharp Shopper: ${totalScore} / ${cases.length * 20} pts`;
}

function renderCase() {
  clear(stage);
  if (idx >= cases.length) {
    const pct = Math.round((totalScore / (cases.length * 20)) * 100);
    const rank =
      pct >= 85 ? "Senior Shopping Detective" : pct >= 60 ? "Sharp Shopper" : "Rookie Inspector";

    stage.appendChild(
      el("div", {}, [
        el("h2", { style: "margin-top:0;", text: `Challenge Complete — ${rank}` }),
        el("p", { text: `You scored ${totalScore} out of ${cases.length * 20} (${pct}%).` }),
        el("div", { style: "display:flex;gap:0.75rem;margin-top:1rem;" }, [
          el("button", { type: "button", class: "btn btn-primary", text: "Play Again", onClick: start }),
          el("a", { href: "/scan.html", class: "btn btn-secondary", text: "Investigate a Real URL" })
        ])
      ])
    );
    return;
  }

  const c = cases[idx];
  const checked = new Set();

  stage.appendChild(
    el("div", { style: "display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;" }, [
      el("span", { class: "mono", style: "font-size:0.85rem;color:var(--ink-muted);", text: `Case ${idx + 1} of ${cases.length}` }),
      el("span", { class: "stamp stamp-neutral mono", text: c.price })
    ])
  );

  stage.appendChild(el("h2", { style: "margin-top:0;margin-bottom:0.35rem;", text: c.title }));
  stage.appendChild(el("p", { class: "mono", style: "font-size:0.86rem;margin-bottom:0.5rem;", text: c.url }));
  stage.appendChild(el("p", { style: "font-size:0.94rem;margin-bottom:0.65rem;", text: c.domainInfo }));
  stage.appendChild(el("div", { class: "alert alert-warn", text: c.banner }));

  const revList = el("ul", { style: "padding-left:1.25rem;margin:0 0 1.25rem;color:var(--ink-secondary);" });
  c.reviews.forEach((r) => revList.appendChild(el("li", { style: "margin-bottom:0.4rem;", text: r })));
  stage.appendChild(el("strong", { text: "Sample Customer Reviews:" }));
  stage.appendChild(revList);

  const form = el("form");
  const fs = el("fieldset", {}, [el("legend", { text: "Select all genuine warning clues:" })]);

  c.clues.forEach((clue) => {
    const input = el("input", {
      type: "checkbox",
      id: `clue_${clue.id}`,
      style: "width:auto;margin-right:0.6rem;"
    });
    input.addEventListener("change", () => {
      if (input.checked) checked.add(clue.id);
      else checked.delete(clue.id);
    });
    fs.appendChild(
      el("label", {
        for: `clue_${clue.id}`,
        style: "display:flex;align-items:center;padding:0.45rem 0;cursor:pointer;font-weight:500;"
      }, [input, el("span", { text: clue.label })])
    );
  });

  const feedbackBox = el("div", { class: "alert hidden", style: "margin-top:1rem;" });
  const submitBtn = el("button", { type: "submit", class: "btn btn-primary", text: "Reveal TrustLens Analysis" });
  const nextBtn = el("button", {
    type: "button",
    class: "btn btn-secondary hidden",
    text: idx + 1 < cases.length ? "Next Case" : "See Final Score",
    onClick: () => {
      idx++;
      renderCase();
    }
  });

  form.appendChild(fs);
  form.appendChild(el("div", { style: "display:flex;gap:0.75rem;" }, [submitBtn, nextBtn]));
  form.appendChild(feedbackBox);

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submitBtn.disabled = true;

    const correctIds = c.clues.filter((cl) => cl.correct).map((cl) => cl.id);
    const hits = correctIds.filter((id) => checked.has(id)).length;
    const falseAlarms = Array.from(checked).filter((id) => !correctIds.includes(id)).length;
    const earned = Math.max(0, Math.round((hits / correctIds.length) * 20) - falseAlarms * 5);

    totalScore += earned;
    updateScore();

    feedbackBox.className = `alert ${earned >= 15 ? "alert-ok" : "alert-warn"}`;
    feedbackBox.textContent = `+${earned} pts (${hits}/${correctIds.length} clues found${falseAlarms ? `, ${falseAlarms} false alarm` : ""}). ${c.explanation}`;
    nextBtn.classList.remove("hidden");
  });

  stage.appendChild(form);
}

start();
