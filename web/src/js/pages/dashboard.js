import { initShell } from "../core/nav.js";
import { apiRequest, getLocalReports } from "../core/api.js";
import { el, clear, formatDate } from "../core/dom.js";

initShell("dashboard");

let reports = [];

async function fetchReports() {
  const local = getLocalReports();
  try {
    const res = await apiRequest("/api/reports");
    if (res.ok && Array.isArray(res.data?.reports) && res.data.reports.length) {
      const seen = new Set(res.data.reports.map((r) => String(r.id)));
      reports = [...res.data.reports, ...local.filter((r) => !seen.has(String(r.id)))];
      return;
    }
  } catch {
    // fallback to local
  }
  reports = local;
}

function bandClass(band) {
  if (band === "Low Caution") return "stamp-ok";
  if (band === "Moderate Caution") return "stamp-warn";
  return "stamp-danger";
}

function renderTable() {
  const wrap = document.getElementById("passport-list");
  clear(wrap);

  if (!reports.length) {
    wrap.appendChild(
      el("div", { style: "padding:1.5rem;" }, [
        el("p", { style: "margin-bottom:0.75rem;", text: "You have no saved Trust Reports yet." }),
        el("a", { href: "/scan.html", class: "btn btn-primary btn-sm", text: "Run Your First Scan" })
      ])
    );
    return;
  }

  const tbody = el("tbody");
  reports.forEach((item) => {
    const rep = item.report;
    tbody.appendChild(
      el("tr", {}, [
        el("td", {}, [
          el("strong", { text: item.productTitle || item.domain }),
          el("div", { class: "mono", style: "font-size:0.8rem;color:var(--ink-muted);", text: item.domain || item.url })
        ]),
        el("td", { class: "mono", text: `${rep.overallScore}/100` }),
        el("td", {}, [el("span", { class: `stamp ${bandClass(rep.cautionBand)}`, text: rep.cautionBand })]),
        el("td", { class: "mono", text: formatDate(item.createdAt) }),
        el("td", {}, [
          el("a", {
            href: `/report.html?id=${encodeURIComponent(item.id)}`,
            class: "btn btn-secondary btn-sm",
            text: "Open Report"
          })
        ])
      ])
    );
  });

  const table = el("table", {}, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", { text: "Listing / Store" }),
        el("th", { text: "Score" }),
        el("th", { text: "Caution Band" }),
        el("th", { text: "Date" }),
        el("th", { text: "Action" })
      ])
    ]),
    tbody
  ]);

  wrap.appendChild(table);
}

function populateSelectors() {
  const selA = document.getElementById("cmp-a");
  const selB = document.getElementById("cmp-b");
  clear(selA);
  clear(selB);

  reports.forEach((r, idx) => {
    const label = `${r.productTitle || r.domain} (${r.report.overallScore}/100)`;
    selA.appendChild(el("option", { value: String(idx), text: label }));
    selB.appendChild(el("option", { value: String(idx), text: label }));
  });
  if (reports.length > 1) selB.value = "1";
}

document.getElementById("compare-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const out = document.getElementById("compare-output");
  if (reports.length < 2) {
    out.classList.remove("hidden");
    clear(out);
    out.appendChild(el("p", { style: "padding:1rem;margin:0;", text: "Run at least two scans to compare sellers side-by-side." }));
    return;
  }

  const a = reports[Number(document.getElementById("cmp-a").value)];
  const b = reports[Number(document.getElementById("cmp-b").value)];

  const rows = [
    ["Overall Trust Score", `${a.report.overallScore}/100 (${a.report.cautionBand})`, `${b.report.overallScore}/100 (${b.report.cautionBand})`],
    ["Website Trust", `${a.report.categories.website}/100`, `${b.report.categories.website}/100`],
    ["Product Trust", `${a.report.categories.product}/100`, `${b.report.categories.product}/100`],
    ["Review Trust", `${a.report.categories.review}/100`, `${b.report.categories.review}/100`],
    ["Transparency", `${a.report.categories.transparency}/100`, `${b.report.categories.transparency}/100`],
    ["Confidence", a.report.confidence, b.report.confidence],
    ["Scam Bingo Hits", `${a.report.bingo.hitCount} / 7`, `${b.report.bingo.hitCount} / 7`]
  ];

  clear(out);
  out.classList.remove("hidden");
  out.appendChild(
    el("table", {}, [
      el("thead", {}, [
        el("tr", {}, [
          el("th", { text: "Metric" }),
          el("th", { text: a.productTitle || a.domain }),
          el("th", { text: b.productTitle || b.domain })
        ])
      ]),
      el(
        "tbody",
        {},
        rows.map((r) =>
          el("tr", {}, [
            el("td", {}, [el("strong", { text: r[0] })]),
            el("td", { class: "mono", text: r[1] }),
            el("td", { class: "mono", text: r[2] })
          ])
        )
      )
    ])
  );
});

await fetchReports();
renderTable();
populateSelectors();
