import { el, clear } from "../core/dom.js";

export function renderReviewDna(container, dna = []) {
  clear(container);
  if (!dna.length) {
    container.appendChild(
      el("p", { text: "Add customer reviews during a scan to generate the Review DNA block map." })
    );
    return;
  }

  const legend = el("div", { class: "dna-legend" }, [
    el("span", {}, [el("span", { class: "dna-dot", style: "background:var(--ok)" }), "Distinct / Natural"]),
    el("span", {}, [el("span", { class: "dna-dot", style: "background:var(--danger)" }), "Similarity Cluster"]),
    el("span", {}, [el("span", { class: "dna-dot", style: "background:var(--warn)" }), "Rating-Sentiment Mismatch"]),
    el("span", {}, [el("span", { class: "dna-dot", style: "background:var(--accent)" }), "Generic Promotional"])
  ]);

  const inspector = el("div", {
    class: "dna-inspector",
    text: "Select any block to inspect that review's rating, sentiment score, word count, and cluster."
  });

  const grid = el("div", { class: "dna-grid", role: "list", "aria-label": "Review DNA blocks" });

  dna.forEach((item) => {
    const label = item.rating ? `${item.rating}★` : `#${item.index}`;
    const cell = el(
      "button",
      {
        type: "button",
        class: `dna-cell ${item.type}`,
        title: `Review #${item.index} (${item.type})`,
        onClick: () => {
          clear(inspector);
          inspector.appendChild(
            el("div", {}, [
              el("strong", {
                text: `Review #${item.index} (${item.author}) · ${item.rating ? `${item.rating}/5` : "Unrated"} · ${item.wordCount} words · Sentiment ${item.sentiment}`
              }),
              item.clusterId !== -1
                ? el("span", { class: "stamp stamp-danger", style: "margin-left:0.5rem", text: `Cluster #${item.clusterId}` })
                : null,
              el("p", { style: "margin:0.45rem 0 0;", text: `"${item.excerpt}"` })
            ])
          );
        }
      },
      [
        el("span", { text: label }),
        el("span", { style: "font-size:0.65rem;opacity:0.85", text: `${item.wordCount}w` })
      ]
    );
    grid.appendChild(cell);
  });

  container.appendChild(legend);
  container.appendChild(grid);
  container.appendChild(inspector);
}
