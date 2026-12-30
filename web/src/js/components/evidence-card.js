import { el, clear } from "../core/dom.js";

export function renderEvidenceCards(container, cards = []) {
  clear(container);
  if (!cards.length) {
    container.appendChild(el("p", { text: "No warning or trust signals recorded." }));
    return;
  }

  const grid = el("div", { class: "evidence-grid" });
  for (const c of cards) {
    const pts = c.pointsDelta < 0 ? `${c.pointsDelta} pts` : "Pass";
    grid.appendChild(
      el("article", { class: `evidence-card severity-${c.severity || "warn"}` }, [
        el("div", { class: "evidence-head" }, [
          el("h3", { class: "evidence-title", text: c.title }),
          el("span", { class: "evidence-pts", text: pts })
        ]),
        el("p", { class: "evidence-body", text: c.evidence })
      ])
    );
  }
  container.appendChild(grid);
}
