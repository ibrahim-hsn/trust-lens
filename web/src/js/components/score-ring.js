import { el, clear } from "../core/dom.js";

function bandClass(score) {
  if (score >= 75) return "ok";
  if (score >= 50) return "warn";
  return "danger";
}

export function renderScoreRing(container, report) {
  clear(container);
  const cls = bandClass(report.overallScore);
  const circumference = 2 * Math.PI * 54;
  const offset = Math.round(circumference * (1 - report.overallScore / 100));

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 128 128");
  svg.setAttribute("class", "gauge-svg");
  svg.setAttribute("aria-hidden", "true");

  const track = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  track.setAttribute("class", "gauge-track");
  track.setAttribute("cx", "64");
  track.setAttribute("cy", "64");
  track.setAttribute("r", "54");

  const fill = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  fill.setAttribute("class", `gauge-fill ${cls}`);
  fill.setAttribute("cx", "64");
  fill.setAttribute("cy", "64");
  fill.setAttribute("r", "54");
  fill.setAttribute("stroke-dasharray", String(Math.round(circumference)));
  fill.setAttribute("stroke-dashoffset", String(offset));

  svg.appendChild(track);
  svg.appendChild(fill);

  const wrap = el("div", { class: "gauge-wrap", role: "img", "aria-label": `Overall trust score ${report.overallScore} out of 100, ${report.cautionBand}` }, [
    svg,
    el("div", { class: "gauge-readout" }, [
      el("div", { class: "gauge-score", text: report.overallScore }),
      el("div", { class: "gauge-denom", text: "/ 100" })
    ])
  ]);

  container.appendChild(wrap);
}

export function renderCategoryBars(container, categories) {
  clear(container);
  const rows = [
    { label: "Website Trust (30%)", value: categories.website },
    { label: "Review Trust (30%)", value: categories.review },
    { label: "Product Trust (20%)", value: categories.product },
    { label: "Transparency (20%)", value: categories.transparency }
  ];

  const grid = el("div", { class: "cat-list" });
  for (const r of rows) {
    const cls = bandClass(r.value);
    const fill = el("div", { class: `cat-bar-fill ${cls}` });
    fill.style.width = `${r.value}%`;

    grid.appendChild(
      el("div", { class: "cat-item" }, [
        el("div", { class: "cat-head" }, [
          el("span", { text: r.label }),
          el("span", { class: "mono", text: `${r.value}/100` })
        ]),
        el("div", { class: "cat-bar" }, [fill])
      ])
    );
  }
  container.appendChild(grid);
}
