import { initShell } from "../core/nav.js";
import { el, clear, formatDate } from "../core/dom.js";

initShell("admin");

function getSecret() {
  return sessionStorage.getItem("tl_wt_admin_secret") || "";
}

async function adminCall(method, body) {
  const res = await fetch("/api/admin", {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-admin-secret": getSecret()
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

async function loadPayments() {
  if (!getSecret()) return;
  const { ok, data } = await adminCall("GET");
  if (!ok) {
    sessionStorage.removeItem("tl_wt_admin_secret");
    document.getElementById("admin-err").textContent = data.error || "Invalid secret.";
    return;
  }

  document.getElementById("admin-gate").classList.add("hidden");
  document.getElementById("admin-board").classList.remove("hidden");

  const wrap = document.getElementById("admin-payments");
  clear(wrap);
  const rows = data.paymentRequests || [];
  if (!rows.length) {
    wrap.appendChild(el("p", { text: "No local Rs. 200 payment proofs submitted yet." }));
    return;
  }

  rows.forEach((p) => {
    const cls = p.status === "approved" ? "stamp-ok" : p.status === "rejected" ? "stamp-danger" : "stamp-warn";
    const card = el("article", { class: "folio" }, [
      el("div", { style: "display:flex;justify-content:space-between;gap:0.5rem;margin-bottom:0.5rem;" }, [
        el("strong", { text: p.user_email }),
        el("span", { class: `stamp ${cls}`, text: p.status.toUpperCase() })
      ]),
      el("p", {
        class: "mono",
        style: "font-size:0.84rem;margin-bottom:0.5rem;",
        text: `${p.payment_method} · Rs. ${p.amount_pkr} · Sender ${p.sender_phone} · TID ${p.transaction_id} · ${formatDate(p.created_at)}`
      })
    ]);

    if (p.screenshot_url?.startsWith("http")) {
      card.appendChild(
        el("a", { href: p.screenshot_url, target: "_blank", rel: "noopener noreferrer" }, [
          el("img", {
            src: p.screenshot_url,
            alt: "Payment proof",
            style: "width:100%;max-height:200px;object-fit:contain;border:1px solid var(--border-subtle);border-radius:8px;margin-bottom:0.75rem;"
          })
        ])
      );
    }

    if (p.status === "pending") {
      card.appendChild(
        el("div", { style: "display:flex;gap:0.6rem;" }, [
          el("button", {
            type: "button",
            class: "btn btn-primary btn-sm",
            text: "Approve (30 Days)",
            onClick: async (e) => {
              e.target.disabled = true;
              await adminCall("POST", { action: "approve_payment", requestId: p.id, days: 30 });
              await loadPayments();
            }
          }),
          el("button", {
            type: "button",
            class: "btn btn-secondary btn-sm",
            text: "Reject",
            onClick: async (e) => {
              e.target.disabled = true;
              await adminCall("POST", { action: "reject_payment", requestId: p.id });
              await loadPayments();
            }
          })
        ])
      );
    }

    wrap.appendChild(card);
  });

  const sellerWrap = document.getElementById("admin-sellers");
  if (sellerWrap) {
    clear(sellerWrap);
    const sellers = data.sellerApplications || [];
    if (!sellers.length) {
      sellerWrap.appendChild(el("p", { text: "No Certified Seller Audit applications yet." }));
    } else {
      sellers.forEach((s) => {
        const cls = s.status === "approved" ? "stamp-ok" : s.status === "rejected" ? "stamp-danger" : "stamp-warn";
        const tierLabel = s.tier === "guaranteed_2x" ? "2× Guaranteed (Rs. 3,000)" : "Verified (Rs. 1,500)";
        const card = el("article", { class: "folio" }, [
          el("div", { style: "display:flex;justify-content:space-between;gap:0.5rem;margin-bottom:0.5rem;" }, [
            el("strong", { text: `${s.store_name} — ${s.domain}` }),
            el("span", { class: `stamp ${cls}`, text: s.status.toUpperCase() })
          ]),
          el("p", {
            class: "mono",
            style: "font-size:0.84rem;margin-bottom:0.45rem;",
            text: `${tierLabel} · ${s.payment_method} · TID ${s.transaction_id} · ${formatDate(s.created_at)}`
          }),
          el("p", {
            style: "font-size:0.88rem;margin-bottom:0.75rem;",
            text: `${s.contact_email} · ${s.business_address}`
          })
        ]);

        if (s.status === "pending") {
          card.appendChild(
            el("div", { style: "display:flex;gap:0.6rem;" }, [
              el("button", {
                type: "button",
                class: "btn btn-primary btn-sm",
                text: "Approve (90 Days)",
                onClick: async (e) => {
                  e.target.disabled = true;
                  await adminCall("POST", { action: "approve_seller", requestId: s.id, days: 90 });
                  await loadPayments();
                }
              }),
              el("button", {
                type: "button",
                class: "btn btn-secondary btn-sm",
                text: "Reject",
                onClick: async (e) => {
                  e.target.disabled = true;
                  await adminCall("POST", { action: "reject_seller", requestId: s.id });
                  await loadPayments();
                }
              })
            ])
          );
        }
        sellerWrap.appendChild(card);
      });
    }
  }

  // Registered Members Table with Soft-Delete (is_deleted = 0 | 1)
  const usersWrap = document.getElementById("admin-users");
  if (usersWrap) {
    clear(usersWrap);
    const users = data.users || [];
    if (!users.length) {
      usersWrap.appendChild(el("p", { style: "padding:1rem;margin:0;", text: "No registered members found." }));
    } else {
      const tbody = el("tbody");
      users.forEach((u) => {
        const isDel = Number(u.is_deleted) === 1;
        const actionBtn = el("button", {
          type: "button",
          class: isDel ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm",
          text: isDel ? "Restore (0)" : "Soft Delete (1)",
          onClick: async (e) => {
            e.target.disabled = true;
            await adminCall("POST", {
              action: isDel ? "restore_user" : "soft_delete_user",
              userId: u.id
            });
            await loadPayments();
          }
        });

        tbody.appendChild(
          el("tr", {}, [
            el("td", {}, [
              el("strong", { text: u.full_name || "—" }),
              el("div", { class: "mono", style: "font-size:0.78rem;color:var(--ink-muted);", text: u.email })
            ]),
            el("td", {}, [
              el("span", { class: `stamp ${u.plan === "premium" ? "stamp-ok" : "stamp-neutral"}`, text: (u.plan || "free").toUpperCase() })
            ]),
            el("td", {}, [
              el("span", {
                class: `stamp ${isDel ? "stamp-danger" : "stamp-ok"} mono`,
                text: isDel ? "DELETED (1)" : "ACTIVE (0)"
              })
            ]),
            el("td", { class: "mono", style: "font-size:0.82rem;color:var(--ink-muted);", text: formatDate(u.created_at) }),
            el("td", {}, [actionBtn])
          ])
        );
      });

      usersWrap.appendChild(
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", { text: "Member" }),
              el("th", { text: "Plan" }),
              el("th", { text: "Status (is_deleted)" }),
              el("th", { text: "Joined" }),
              el("th", { text: "Action" })
            ])
          ]),
          tbody
        ])
      );
    }
  }
}

document.getElementById("admin-login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  sessionStorage.setItem("tl_wt_admin_secret", document.getElementById("admin-secret-input").value.trim());
  await loadPayments();
});

document.getElementById("btn-admin-refresh").addEventListener("click", loadPayments);
loadPayments();
