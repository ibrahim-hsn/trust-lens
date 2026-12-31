import { initShell } from "../core/nav.js";
import { apiRequest, getLocalReports } from "../core/api.js";
import { getProfile, isLoggedIn, refreshProfile } from "../core/auth.js";
import { el, clear, formatDate } from "../core/dom.js";

initShell("dashboard");

let reports = [];

function renderAccountOverview(profile) {
  const box = document.getElementById("account-overview");
  if (!box) return;
  clear(box);

  if (!profile) {
    box.appendChild(
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;" }, [
        el("div", {}, [
          el("strong", { text: "Guest Workspace (Local Browser Storage)" }),
          el("p", {
            style: "margin:0.2rem 0 0;font-size:0.86rem;",
            text: "Sign in to sync your saved reports across devices and the TrustLens Chrome extension."
          })
        ]),
        el("div", { style: "display:flex;gap:0.5rem;" }, [
          el("a", { href: "/login.html", class: "btn btn-secondary btn-sm", text: "Sign In" }),
          el("a", { href: "/signup.html", class: "btn btn-primary btn-sm", text: "Create Account" })
        ])
      ])
    );
    return;
  }

  const isPremium = profile.plan === "premium";
  const quotaText = isPremium
    ? `Unlimited saved scans & extension checks${profile.premium_expires_at ? ` · Active until ${String(profile.premium_expires_at).slice(0, 10)}` : ""}`
    : `${profile.scans_remaining ?? profile.daily_limit ?? 3} of ${profile.daily_limit ?? 3} daily cloud-synced scans remaining today`;

  box.appendChild(
    el("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;" }, [
      el("div", {}, [
        el("div", { style: "display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;" }, [
          el("strong", { text: profile.full_name || profile.email }),
          el("span", { class: `stamp ${isPremium ? "stamp-ok" : "stamp-neutral"}`, text: isPremium ? "Premium" : "Free Plan" }),
          el("span", { class: "mono", style: "font-size:0.82rem;color:var(--ink-muted);", text: profile.email })
        ]),
        el("p", { style: "margin:0.25rem 0 0;font-size:0.86rem;", text: quotaText })
      ]),
      !isPremium
        ? el("a", { href: "/pricing.html", class: "btn btn-secondary btn-sm", text: "Upgrade to Premium" })
        : el("a", { href: "/pricing.html", class: "btn btn-ghost btn-sm", text: "Manage Plan" })
    ])
  );
}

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
        el("p", { style: "margin-bottom:0.75rem;", text: "No saved investigations yet." }),
        el("a", { href: "/scan.html", class: "btn btn-primary btn-sm", text: "Run Your First Investigation" })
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
          el("div", { class: "mono", style: "font-size:0.78rem;color:var(--ink-muted);", text: item.domain || item.url })
        ]),
        el("td", { class: "mono", style: "font-weight:600;", text: `${rep.overallScore}/100` }),
        el("td", {}, [el("span", { class: `stamp ${bandClass(rep.cautionBand)}`, text: rep.cautionBand })]),
        el("td", { class: "mono", style: "font-size:0.84rem;color:var(--ink-muted);", text: formatDate(item.createdAt) }),
        el("td", {}, [
          el("a", {
            href: `/report.html?id=${encodeURIComponent(item.id)}`,
            class: "btn btn-secondary btn-sm",
            text: "View Report"
          })
        ])
      ])
    );
  });

  const table = el("table", {}, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", { text: "Store / Listing" }),
        el("th", { text: "Score" }),
        el("th", { text: "Assessment" }),
        el("th", { text: "Date" }),
        el("th", { text: "Report" })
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
    out.appendChild(el("p", { style: "padding:1rem;margin:0;", text: "Save at least two reports to compare sellers side-by-side." }));
    return;
  }

  const a = reports[Number(document.getElementById("cmp-a").value)];
  const b = reports[Number(document.getElementById("cmp-b").value)];

  const rows = [
    ["Overall Trust Score", `${a.report.overallScore}/100 (${a.report.cautionBand})`, `${b.report.overallScore}/100 (${b.report.cautionBand})`],
    ["Website Trust", `${a.report.categories.website}/100`, `${b.report.categories.website}/100`],
    ["Review Trust", `${a.report.categories.review}/100`, `${b.report.categories.review}/100`],
    ["Product Trust", `${a.report.categories.product}/100`, `${b.report.categories.product}/100`],
    ["Transparency", `${a.report.categories.transparency}/100`, `${b.report.categories.transparency}/100`],
    ["Confidence", a.report.confidence, b.report.confidence],
    ["Risk Patterns Triggered", `${a.report.bingo.hitCount} / 7`, `${b.report.bingo.hitCount} / 7`]
  ];

  clear(out);
  out.classList.remove("hidden");
  out.appendChild(
    el("table", {}, [
      el("thead", {}, [
        el("tr", {}, [
          el("th", { text: "Pillar / Metric" }),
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

renderAccountOverview(getProfile());
refreshProfile().then((fresh) => {
  if (fresh) renderAccountOverview(fresh);
});
await fetchReports();
renderTable();
populateSelectors();

async function loadAccountLibrary() {
  const wrap = document.getElementById("web-library-list");
  if (!wrap) return;
  clear(wrap);

  if (!isLoggedIn()) {
    wrap.appendChild(
      el("div", { style: "padding:1.25rem;" }, [
        el("p", { style: "margin:0;", text: "Sign in to view your synced Saved Website Library across the web app and Chrome extension." })
      ])
    );
    return;
  }

  const res = await apiRequest("/api/store?action=library");
  const items = res.ok && Array.isArray(res.data?.items) ? res.data.items : [];

  if (!items.length) {
    wrap.appendChild(
      el("div", { style: "padding:1.25rem;" }, [
        el("p", { style: "margin:0;", text: "No bookmarked websites yet. Click Save in the Chrome extension or on any Trust Report." })
      ])
    );
    return;
  }

  const tbody = el("tbody");
  items.forEach((item) => {
    const cls = item.score >= 75 ? "stamp-ok" : item.score >= 50 ? "stamp-warn" : "stamp-danger";
    const removeBtn = el("button", {
      type: "button",
      class: "btn btn-ghost btn-sm",
      text: "Remove",
      onClick: async () => {
        removeBtn.disabled = true;
        await apiRequest("/api/store", { method: "POST", body: { action: "library_remove", key: item.key } });
        await loadAccountLibrary();
      }
    });

    tbody.appendChild(
      el("tr", {}, [
        el("td", {}, [
          el("strong", { text: item.label }),
          el("div", { class: "mono", style: "font-size:0.78rem;color:var(--ink-muted);", text: item.domain || item.url })
        ]),
        el("td", { class: "mono", style: "font-weight:600;", text: `${item.score}/100` }),
        el("td", {}, [el("span", { class: `stamp ${cls}`, text: item.status })]),
        el("td", { class: "mono", style: "font-size:0.84rem;color:var(--ink-muted);", text: item.savedAt }),
        el("td", { style: "display:flex;gap:0.4rem;flex-wrap:wrap;" }, [
          item.url
            ? el("a", { href: item.url, target: "_blank", rel: "noopener noreferrer", class: "btn btn-secondary btn-sm", text: "Visit" })
            : null,
          el("a", { href: `/scan.html?url=${encodeURIComponent(item.url || `https://${item.domain}`)}`, class: "btn btn-secondary btn-sm", text: "Re-scan" }),
          removeBtn
        ])
      ])
    );
  });

  wrap.appendChild(
    el("table", {}, [
      el("thead", {}, [
        el("tr", {}, [
          el("th", { text: "Store" }),
          el("th", { text: "Score" }),
          el("th", { text: "Status" }),
          el("th", { text: "Saved" }),
          el("th", { text: "Actions" })
        ])
      ]),
      tbody
    ])
  );
}

loadAccountLibrary();
