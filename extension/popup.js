(() => {
  const currentRun = {
    id: 0,
    snapshot: null,
    rdap: null,
    localReport: null,
    aiResult: null,
    storeData: null
  };

  let gateMode = "login";
  let pendingVerifyEmail = "";
  let activeApiBase = self.TRUSTLENS_CONFIG?.DEFAULT_API_BASE || "https://trust-lens-web.vercel.app";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createChevronSvg() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.classList.add("chevron");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "m6 9 6 6 6-6");
    svg.appendChild(path);
    return svg;
  }

  function statusToState(status) {
    if (status === "Low Concern") return "ok";
    if (status === "Needs Verification") return "warn";
    return "info";
  }

  function sendMessage(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(res);
        }
      });
    });
  }

  function cleanTargetInput(raw) {
    const trimmed = (raw || "").trim();
    if (!trimmed) return { isHandle: false, value: "", domain: "" };
    if (trimmed.startsWith("@")) return { isHandle: true, value: trimmed, domain: "" };
    try {
      const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const u = new URL(withProto);
      const host = u.hostname.replace(/^www\./, "").toLowerCase();
      return { isHandle: false, value: trimmed, domain: host };
    } catch {
      return { isHandle: false, value: trimmed, domain: trimmed.toLowerCase() };
    }
  }

  function getDisplayTarget(snapshot, rdap) {
    const s = snapshot?.sellerSignals;
    if (s?.isMarketplace) {
      return s.sellerName ? `${s.sellerName} (${s.marketplaceName})` : `${s.marketplaceName} Listing`;
    }
    if (s?.socialHandle) return s.socialHandle;
    return rdap?.domain || snapshot?.hostname || snapshot?.title || "Store";
  }

  function getStoreDbKey(snapshot, rdap) {
    const s = snapshot?.sellerSignals;
    if (s?.isMarketplace && s.sellerName) {
      return `${s.marketplaceName}:${s.sellerName}`.toLowerCase();
    }
    if (s?.socialHandle) return s.socialHandle.toLowerCase();
    return rdap?.domain || snapshot?.hostname || snapshot?.title || "";
  }

  function updateAccountUi(profile) {
    const authGate = document.getElementById("auth-gate");
    const mainShell = document.getElementById("main-shell");
    const planPill = document.getElementById("plan-pill");
    const accountCard = document.getElementById("account-card");

    const base = activeApiBase.replace(/\/+$/, "");
    document.getElementById("link-upgrade").href = `${base}/pricing.html`;
    document.getElementById("link-portal").href = `${base}/dashboard.html`;
    document.getElementById("link-seller-apply").href = `${base}/pricing.html#seller-audit`;

    if (!profile) {
      authGate.classList.remove("hidden");
      mainShell.classList.add("hidden");
      planPill.classList.add("hidden");
      accountCard.classList.add("hidden");
      return;
    }

    authGate.classList.add("hidden");
    mainShell.classList.remove("hidden");
    planPill.classList.remove("hidden");
    accountCard.classList.remove("hidden");

    const isPremium = profile.plan === "premium";
    const dailyLimit = profile.daily_limit ?? 3;
    const remaining = profile.scans_remaining ?? dailyLimit;

    planPill.href = `${base}/pricing.html`;
    planPill.className = `plan-pill${isPremium ? " premium" : ""}`;
    planPill.textContent = isPremium ? "PREMIUM" : `FREE · ${remaining}/${dailyLimit}`;

    const tabChip = document.getElementById("tab-plan-chip");
    tabChip.textContent = isPremium ? "PREMIUM ACTIVE" : "FREE PLAN";
    document.getElementById("cfg-user-email").textContent = profile.email || "";
    document.getElementById("cfg-user-plan").textContent = isPremium
      ? `Plan: Premium (Unlimited checks${profile.premium_expires_at ? ` · until ${String(profile.premium_expires_at).slice(0, 10)}` : ""})`
      : `Plan: Free (${remaining} of ${dailyLimit} daily AI checks remaining)`;
  }

  function setHero(stateName, pillText, titleText, subText, verifiedInfo = null, score = null) {
    const ring = document.getElementById("lens-ring-wrap");
    const ringProgress = ring.querySelector(".ring-progress");
    const coreIcon = document.getElementById("core-icon");
    const ringScore = document.getElementById("ring-score");
    const pill = document.getElementById("hero-status-pill");
    const vPill = document.getElementById("verified-db-pill");
    const title = document.getElementById("hero-title");
    const sub = document.getElementById("hero-sub");

    ring.dataset.state = stateName;
    if (typeof score === "number" && stateName !== "scanning") {
      coreIcon.classList.add("hidden");
      ringScore.textContent = String(score);
      ringScore.classList.remove("hidden");
      ringProgress.style.strokeDashoffset = String(Math.round(214 * (1 - score / 100)));
    } else {
      ringScore.classList.add("hidden");
      coreIcon.classList.remove("hidden");
      ringProgress.style.strokeDashoffset = "";
    }

    pill.className = `status-pill ${stateName === "scanning" ? "info" : stateName}`;
    pill.textContent = pillText;
    title.textContent = titleText;
    sub.textContent = subText;

    if (verifiedInfo) {
      vPill.textContent = `TrustLens ${verifiedInfo.badgeDate || "Verified"}`;
      vPill.classList.remove("hidden");
    } else {
      vPill.classList.add("hidden");
    }
  }

  function renderMetrics(report) {
    const row = document.getElementById("metrics-row");
    row.innerHTML = "";
    if (!report) return;

    const items = [
      { val: report.metrics.domainAgeLabel, lbl: "Domain / Shop" },
      { val: report.metrics.reviewCountLabel || String(report.metrics.reviewCount), lbl: "Ratings" },
      { val: String(report.metrics.duplicateCount), lbl: "Duplicates" },
      { val: String(report.metrics.aiCueCount), lbl: "Promo Cues" }
    ];

    items.forEach((m) => {
      const cap = el("div", "metric-cap");
      cap.appendChild(el("div", "metric-val", m.val));
      cap.appendChild(el("div", "metric-lbl", m.lbl));
      row.appendChild(cap);
    });
  }

  function renderLoadingSkeletons(message) {
    const stack = document.getElementById("results-stack");
    stack.innerHTML = "";
    for (let i = 0; i < 3; i++) {
      stack.appendChild(el("div", "skeleton-card"));
    }
    if (message) {
      const note = el("p", "body-copy", message);
      note.style.textAlign = "center";
      note.style.marginTop = "4px";
      stack.appendChild(note);
    }
  }

  function createDrawer({ title, dotState, open = false, buildBody }) {
    const drawer = el("section", `drawer${open ? " open" : ""}`);
    const btn = el("button", "drawer-trigger");
    btn.type = "button";
    const left = el("span", "drawer-left");
    left.appendChild(el("span", `drawer-dot ${dotState}`));
    left.appendChild(el("span", "", title));
    btn.appendChild(left);
    btn.appendChild(createChevronSvg());

    const body = el("div", "drawer-body");
    buildBody(body);

    btn.addEventListener("click", () => drawer.classList.toggle("open"));
    drawer.appendChild(btn);
    drawer.appendChild(body);
    return drawer;
  }

  function appendBullets(parent, points) {
    if (!Array.isArray(points) || !points.length) return;
    const ul = el("ul", "bullet-list");
    points.forEach((pt) => ul.appendChild(el("li", "", pt)));
    parent.appendChild(ul);
  }

  function renderFullResults(aiPending = false) {
    const { snapshot, rdap, localReport, aiResult, storeData } = currentRun;
    if (!localReport) return;

    const ai = aiResult?.analysis || null;
    const aiRepScore =
      typeof ai?.reputationScore === "number" && Number.isFinite(ai.reputationScore)
        ? Math.max(0, Math.min(100, Math.round(ai.reputationScore)))
        : null;
    const displayScore =
      aiRepScore !== null ? Math.round(localReport.score * 0.6 + aiRepScore * 0.4) : localReport.score;
    const finalStatus =
      aiRepScore !== null
        ? displayScore >= 75
          ? "Low Caution"
          : displayScore >= 50
            ? "Moderate Caution"
            : "High Caution"
        : localReport.status;
    const stateCls = aiPending ? "scanning" : statusToState(finalStatus);
    const targetLabel = getDisplayTarget(snapshot, rdap);
    const dbKey = getStoreDbKey(snapshot, rdap);

    const headline = ai?.headline || (aiPending ? "Searching Trustpilot, Reddit & store signals..." : targetLabel);
    const subLine = aiPending
      ? `${targetLabel} — Searching live Trustpilot, Reddit & store signals`
      : aiRepScore !== null
        ? `${targetLabel} · Site ${localReport.score} · Web Rep ${aiRepScore}/100`
        : snapshot?.detectedPrice
          ? `${targetLabel} · ${snapshot.detectedPrice}`
          : targetLabel;

    setHero(
      stateCls,
      aiPending ? "Scanning..." : `${finalStatus} · ${displayScore}/100`,
      headline,
      subLine,
      storeData?.verifiedSeller || null,
      aiPending ? null : displayScore
    );

    renderMetrics(localReport);
    syncSaveButton();

    const stack = document.getElementById("results-stack");
    stack.innerHTML = "";

    // Free Daily Limit Prompt
    if (!aiPending && aiResult?.limitReached) {
      const limitCount = aiResult.dailyLimit || 3;
      const upCard = el("div", "card");
      upCard.style.borderColor = "var(--warn-border)";
      upCard.appendChild(el("div", "signal-title", `Daily Free AI Limit Reached (${limitCount}/${limitCount})`));
      upCard.appendChild(
        el(
          "p",
          "body-copy",
          "Deterministic domain and review signals below remain active. Upgrade to Premium (PKR 200/month) for unlimited AI reputation checks."
        )
      );
      const upLink = el("a", "btn btn-primary full-w", "View Premium Plans");
      upLink.href = `${activeApiBase.replace(/\/+$/, "")}/pricing.html`;
      upLink.target = "_blank";
      upLink.rel = "noopener noreferrer";
      upCard.appendChild(upLink);
      stack.appendChild(upCard);
    }

    // 1. Seller & Review Evidence Drawer (Prioritized clearly!)
    const hasWarn = localReport.findings.some((f) => f.level === "warn");
    stack.appendChild(
      createDrawer({
        title: "Store & Review Signals",
        dotState: hasWarn ? "warn" : "ok",
        open: true,
        buildBody: (body) => {
          if (ai?.sellerPoints?.length) appendBullets(body, ai.sellerPoints);
          localReport.findings.forEach((f) => {
            const sig = el("div", `signal-item ${f.level}`);
            sig.appendChild(el("div", "signal-title", f.title));
            sig.appendChild(el("div", "signal-detail", f.detail));
            body.appendChild(sig);
          });
        }
      })
    );

    // 2. Web Reputation & On-Demand AI Check Drawer
    if (aiPending) {
      stack.appendChild(el("div", "skeleton-card"));
    } else {
      const repTitle = aiResult?.fromCache
        ? `External Reputation${aiRepScore !== null ? ` · ${aiRepScore}/100` : ""} (Cached)`
        : `External Reputation (Trustpilot · Reddit)${aiRepScore !== null ? ` · ${aiRepScore}/100` : ""}`;
      stack.appendChild(
        createDrawer({
          title: repTitle,
          dotState: ai?.webComplaintsFound || (aiRepScore !== null && aiRepScore < 50) ? "warn" : aiRepScore !== null && aiRepScore >= 75 ? "ok" : "info",
          open: true,
          buildBody: (body) => {
            if (ai) {
              if (!aiResult?.usedSearch) {
                const notice = el("div", "signal-item warn");
                notice.appendChild(el("div", "signal-title", "Live Web Search Unavailable (On-Page AI Only)"));
                notice.appendChild(
                  el(
                    "div",
                    "signal-detail",
                    "Google Search Grounding quota was temporarily busy, so Trustpilot & Reddit were not queried live. Use the quick links below or retry in a minute."
                  )
                );
                body.appendChild(notice);
              } else {
                if (aiRepScore !== null) {
                  const badge = el(
                    "div",
                    `signal-item ${aiRepScore >= 75 ? "ok" : aiRepScore >= 50 ? "info" : "warn"}`
                  );
                  badge.appendChild(
                    el("div", "signal-title", `AI Customer Reputation Score: ${aiRepScore}/100 · Live Web Search`)
                  );
                  if (ai.customerExperienceSummary) {
                    badge.appendChild(el("div", "signal-detail", ai.customerExperienceSummary));
                  }
                  body.appendChild(badge);
                } else if (ai.customerExperienceSummary) {
                  body.appendChild(el("p", "body-copy", ai.customerExperienceSummary));
                }

                if (ai.trustpilotSummary) {
                  const tp = el("div", "signal-item info");
                  tp.appendChild(el("div", "signal-title", "Trustpilot Experience"));
                  tp.appendChild(el("div", "signal-detail", ai.trustpilotSummary));
                  body.appendChild(tp);
                }
                if (ai.redditSummary) {
                  const rd = el("div", "signal-item info");
                  rd.appendChild(el("div", "signal-title", "Reddit Discussions"));
                  rd.appendChild(el("div", "signal-detail", ai.redditSummary));
                  body.appendChild(rd);
                }
              }
              if (ai.webPoints?.length) {
                appendBullets(body, ai.webPoints);
              }
            } else if (aiResult && !aiResult.ok && !aiResult.limitReached) {
              body.appendChild(el("p", "body-copy", aiResult.error || "External reputation summary unavailable."));
            } else {
              body.appendChild(
                el(
                  "p",
                  "body-copy",
                  "Local store & domain signals above used 0 AI credits. Click below to search Trustpilot & Reddit and score real customer experiences."
                )
              );
              const runAiBtn = el("button", "btn btn-primary full-w", "Run AI & Web Reputation Check");
              runAiBtn.type = "button";
              runAiBtn.style.marginBottom = "8px";
              runAiBtn.addEventListener("click", () => runOnDemandAiCheck(false));
              body.appendChild(runAiBtn);
            }

            const chips = el("div", "source-chips");
            if (aiResult?.webSources?.length) {
              aiResult.webSources.forEach((src) => {
                const a = el("a", "source-chip", src.title);
                a.href = src.url;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                chips.appendChild(a);
              });
            } else if (targetLabel) {
              const q = snapshot?.sellerSignals?.sellerName || rdap?.domain || targetLabel;
              [
                { label: "Trustpilot", url: `https://www.trustpilot.com/search?query=${encodeURIComponent(q)}` },
                { label: "Reddit", url: `https://www.reddit.com/search/?q=${encodeURIComponent(q)}` },
                { label: "Google Reviews", url: `https://www.google.com/search?q=${encodeURIComponent(`"${q}" reviews`)}` }
              ].forEach((item) => {
                const a = el("a", "source-chip", item.label);
                a.href = item.url;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                chips.appendChild(a);
              });
            }
            if (chips.children.length > 0) body.appendChild(chips);
          }
        })
      );
    }

    // 3. Product Photos & AI Cues Drawer
    if (!aiPending && (ai?.aiPoints?.length || snapshot?.images?.length)) {
      stack.appendChild(
        createDrawer({
          title: "Product Photos & Content Cues",
          dotState: localReport.metrics.aiCueCount >= 3 ? "warn" : "info",
          open: Boolean(ai?.aiPoints?.length),
          buildBody: (body) => {
            if (ai?.aiPoints?.length) {
              appendBullets(body, ai.aiPoints);
            } else {
              body.appendChild(
                el("p", "body-copy", "Run reverse-image checks below to see if product photos appear on other sites.")
              );
            }

            if (snapshot?.images?.length) {
              const strip = el("div", "image-strip");
              snapshot.images.slice(0, 5).forEach((src) => {
                const card = el("div", "thumb-pill");
                const img = document.createElement("img");
                img.src = src;
                img.alt = "Product listing photo";
                card.appendChild(img);
                const lens = el("a", "", "Lens Check");
                lens.href = `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(src)}`;
                lens.target = "_blank";
                lens.rel = "noopener noreferrer";
                card.appendChild(lens);
                strip.appendChild(card);
              });
              body.appendChild(strip);
            }
          }
        })
      );
    }

    // 4. Shared Community Shopper Reviews Drawer
    const userReviews = storeData?.reviews || [];
    const avgLabel = storeData?.communityStats?.avgRating
      ? ` · ${storeData.communityStats.avgRating}/5`
      : "";
    stack.appendChild(
      createDrawer({
        title: `Community Reviews (${userReviews.length}${avgLabel})`,
        dotState:
          storeData?.communityStats?.avgRating && storeData.communityStats.avgRating <= 2.4
            ? "warn"
            : userReviews.length
              ? "ok"
              : "info",
        open: userReviews.length > 0,
        buildBody: (body) => {
          const listWrap = el("div", "");
          if (userReviews.length === 0) {
            listWrap.appendChild(
              el("p", "body-copy", `No TrustLens community reviews for ${targetLabel} yet. Share your experience below to help other shoppers.`)
            );
          } else {
            userReviews.slice(0, 5).forEach((rev) => {
              const card = el("div", "user-review-card");
              const meta = el("div", "user-review-meta");
              meta.appendChild(el("span", "", `${rev.author} · ${rev.rating}/5 ★`));
              meta.appendChild(el("span", "", rev.createdAt || ""));
              card.appendChild(meta);
              card.appendChild(el("div", "user-review-text", rev.comment));
              listWrap.appendChild(card);
            });
          }
          body.appendChild(listWrap);

          const form = el("form", "review-form");
          const row = el("div", "review-form-row");
          const select = document.createElement("select");
          [
            { v: "5", t: "5 / 5 Stars" },
            { v: "4", t: "4 / 5 Stars" },
            { v: "3", t: "3 / 5 Stars" },
            { v: "2", t: "2 / 5 Stars" },
            { v: "1", t: "1 / 5 Stars" }
          ].forEach((opt) => {
            const o = document.createElement("option");
            o.value = opt.v;
            o.textContent = opt.t;
            select.appendChild(o);
          });
          const commentInput = document.createElement("input");
          commentInput.type = "text";
          commentInput.placeholder = "Share real order experience for other buyers...";
          commentInput.required = true;
          row.appendChild(select);
          row.appendChild(commentInput);

          const submitBtn = el("button", "btn btn-primary", "Publish Community Review");
          submitBtn.type = "submit";
          form.appendChild(row);
          form.appendChild(submitBtn);

          form.addEventListener("submit", async (e) => {
            e.preventDefault();
            const comment = commentInput.value.trim();
            if (!comment) return;
            submitBtn.disabled = true;
            submitBtn.textContent = "Publishing...";
            const res = await sendMessage({
              type: "SUBMIT_REVIEW",
              payload: { target: dbKey, rating: select.value, comment }
            });
            if (res?.ok && res.entry) {
              const nextRevs = [res.entry, ...(currentRun.storeData?.reviews || [])];
              const avgRating = Number(
                (nextRevs.reduce((s, r) => s + (Number(r.rating) || 0), 0) / nextRevs.length).toFixed(2)
              );
              currentRun.storeData = {
                ...(currentRun.storeData || {}),
                reviews: nextRevs,
                communityStats: { count: nextRevs.length, avgRating }
              };
              currentRun.localReport = window.TrustLensAnalyzer.analyzeSnapshot(snapshot, rdap, {
                verifiedSeller: Boolean(currentRun.storeData?.verifiedSeller),
                communityStats: currentRun.storeData.communityStats,
                webComplaintsFound: Boolean(aiResult?.analysis?.webComplaintsFound),
                imageSuspect: Boolean(aiResult?.analysis?.imageSuspect)
              });
              renderFullResults(false);
            } else {
              submitBtn.disabled = false;
              submitBtn.textContent = res?.error || "Retry";
            }
          });
          body.appendChild(form);
        }
      })
    );

    // 5. Recommended Next Steps Drawer
    stack.appendChild(
      createDrawer({
        title: "Recommended Next Steps",
        dotState: "ok",
        open: true,
        buildBody: (body) => {
          const list = el("ol", "steps-list");
          const steps = ai?.nextSteps?.length ? ai.nextSteps : localReport.nextSteps;
          steps.forEach((step) => list.appendChild(el("li", "", step)));
          body.appendChild(list);

          const shareRow = el("div", "share-row");
          const copyBtn = el("button", "chip-btn", "Copy Summary");
          copyBtn.type = "button";
          copyBtn.addEventListener("click", async () => {
            const txt = window.TrustLensAnalyzer.formatReportForClipboard(
              snapshot?.title,
              targetLabel,
              localReport,
              aiResult
            );
            await navigator.clipboard.writeText(txt);
            copyBtn.textContent = "Copied";
            setTimeout(() => {
              copyBtn.textContent = "Copy Summary";
            }, 1600);
          });
          shareRow.appendChild(copyBtn);
          body.appendChild(shareRow);
        }
      })
    );
  }

  async function runOnDemandAiCheck(forceRefresh = false) {
    const { snapshot, rdap, storeData } = currentRun;
    if (!snapshot) return;
    const runId = currentRun.id;
    renderFullResults(true);

    const skipRdap = Boolean(snapshot.sellerSignals?.isSocialStore || snapshot.sellerSignals?.isMarketplace);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    const aiResult = await sendMessage({
      type: "BACKEND_INSPECT",
      payload: {
        forceRefresh,
        cacheKey: snapshot.canonicalUrl || snapshot.url || snapshot.title,
        captureVisual: snapshot.sourceType !== "query",
        windowId: tab?.windowId,
        url: snapshot.url || "",
        queryTarget: snapshot.sourceType === "query" ? snapshot.title : undefined,
        domain: rdap?.domain || (skipRdap ? "" : snapshot.hostname),
        domainAgeDays: rdap?.ageDays ?? null,
        socialHandle: snapshot.sellerSignals?.socialHandle || null,
        detectedPrice: snapshot.detectedPrice || null,
        title: snapshot.title,
        sellerSignals: snapshot.sellerSignals,
        reviews: snapshot.reviews,
        textExcerpt: snapshot.textExcerpt
      }
    });

    if (runId !== currentRun.id) return;
    if (aiResult?.authRequired) {
      await sendMessage({ type: "AUTH_LOGOUT" });
      updateAccountUi(null);
      if (aiResult.code === "EMAIL_NOT_VERIFIED") {
        document.getElementById("gate-status").textContent = aiResult.error || "Please verify your email address.";
      }
      return;
    }

    currentRun.aiResult = aiResult;
    currentRun.localReport = window.TrustLensAnalyzer.analyzeSnapshot(snapshot, rdap, {
      verifiedSeller: Boolean(storeData?.verifiedSeller),
      communityStats: storeData?.communityStats || null,
      webComplaintsFound: Boolean(aiResult?.analysis?.webComplaintsFound),
      imageSuspect: Boolean(aiResult?.analysis?.imageSuspect)
    });

    const { tlProfile } = await chrome.storage.local.get(["tlProfile"]);
    if (tlProfile) updateAccountUi(tlProfile);
    renderFullResults(false);
  }

  async function inspectCurrentTab(forceRefresh = false) {
    const runId = ++currentRun.id;
    currentRun.aiResult = null;
    currentRun.storeData = null;
    document.getElementById("metrics-row").innerHTML = "";
    setHero("scanning", "Checking...", "Reading active tab", "Loading local signals, RDAP & community data (0 AI credits)");
    renderLoadingSkeletons("Reading store signals...");

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        setHero("info", "Ready", "Open any online store or listing", "Or inspect a domain / @handle above");
        document.getElementById("results-stack").innerHTML = "";
        return;
      }

      const execRes = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });

      if (runId !== currentRun.id) return;
      const snapshot = execRes?.[0]?.result;
      if (!snapshot) {
        setHero("info", "Restricted Page", "Browser blocked script access", "Use 'Check domain / @handle' above");
        document.getElementById("results-stack").innerHTML = "";
        return;
      }

      const skipRdap = Boolean(snapshot.sellerSignals?.isSocialStore || snapshot.sellerSignals?.isMarketplace);
      const rdap = skipRdap
        ? null
        : await sendMessage({ type: "LOOKUP_RDAP", hostname: snapshot.hostname });
      if (runId !== currentRun.id) return;

      const dbKey = getStoreDbKey(snapshot, rdap);
      const cacheKey = snapshot.canonicalUrl || snapshot.url;
      const [storeData, cachedAi] = await Promise.all([
        sendMessage({ type: "STORE_LOOKUP", target: dbKey }),
        forceRefresh ? Promise.resolve(null) : sendMessage({ type: "CHECK_INSPECT_CACHE", cacheKey })
      ]);
      if (runId !== currentRun.id) return;

      currentRun.snapshot = snapshot;
      currentRun.rdap = rdap;
      currentRun.storeData = storeData;
      currentRun.aiResult = cachedAi || null;
      currentRun.localReport = window.TrustLensAnalyzer.analyzeSnapshot(snapshot, rdap, {
        verifiedSeller: Boolean(storeData?.verifiedSeller),
        communityStats: storeData?.communityStats || null,
        webComplaintsFound: Boolean(cachedAi?.analysis?.webComplaintsFound),
        imageSuspect: Boolean(cachedAi?.analysis?.imageSuspect)
      });

      if (forceRefresh) {
        await runOnDemandAiCheck(true);
      } else {
        renderFullResults(false);
      }
    } catch (err) {
      if (runId !== currentRun.id) return;
      setHero("warn", "Notice", "Could not inspect this tab", err.message);
      document.getElementById("results-stack").innerHTML = "";
    }
  }

  async function inspectQuickTarget(rawQuery) {
    const parsed = cleanTargetInput(rawQuery);
    if (!parsed.value) return;

    const runId = ++currentRun.id;
    currentRun.aiResult = null;
    currentRun.storeData = null;
    document.getElementById("metrics-row").innerHTML = "";
    setHero("scanning", "Checking...", `Checking ${parsed.value}`, "Querying RDAP & merchant records");
    renderLoadingSkeletons("Checking domain registration & reputation...");

    const rdap = parsed.domain
      ? await sendMessage({ type: "LOOKUP_RDAP", hostname: parsed.domain })
      : null;
    if (runId !== currentRun.id) return;

    const snapshot = {
      sourceType: "query",
      hostname: parsed.domain || parsed.value,
      title: parsed.value,
      sellerSignals: {
        isSocialStore: parsed.isHandle,
        socialHandle: parsed.isHandle ? parsed.value : null
      },
      reviews: [],
      images: [],
      textExcerpt: ""
    };

    currentRun.snapshot = snapshot;
    currentRun.rdap = rdap;
    currentRun.localReport = window.TrustLensAnalyzer.analyzeSnapshot(snapshot, rdap);

    renderFullResults(true);

    const dbKey = getStoreDbKey(snapshot, rdap);
    const [storeData, aiResult] = await Promise.all([
      sendMessage({ type: "STORE_LOOKUP", target: dbKey }),
      sendMessage({
        type: "BACKEND_INSPECT",
        payload: {
          forceRefresh: false,
          cacheKey: parsed.value.toLowerCase(),
          captureVisual: false,
          queryTarget: parsed.value,
          domain: rdap?.domain || parsed.domain,
          domainAgeDays: rdap?.ageDays ?? null,
          socialHandle: parsed.isHandle ? parsed.value : null,
          title: parsed.value,
          sellerSignals: snapshot.sellerSignals,
          reviews: [],
          textExcerpt: ""
        }
      })
    ]);

    if (runId !== currentRun.id) return;
    if (aiResult?.authRequired) {
      await sendMessage({ type: "AUTH_LOGOUT" });
      updateAccountUi(null);
      return;
    }

    currentRun.storeData = storeData;
    currentRun.aiResult = aiResult;
    currentRun.localReport = window.TrustLensAnalyzer.analyzeSnapshot(snapshot, rdap, {
      verifiedSeller: Boolean(storeData?.verifiedSeller),
      webComplaintsFound: Boolean(aiResult?.analysis?.webComplaintsFound),
      imageSuspect: Boolean(aiResult?.analysis?.imageSuspect)
    });

    const { tlProfile } = await chrome.storage.local.get(["tlProfile"]);
    if (tlProfile) updateAccountUi(tlProfile);

    renderFullResults(false);
  }

  // Auth Gate & Email Verification Handlers
  function setGateMode(mode) {
    gateMode = mode;
    const isSignup = mode === "signup";
    document.getElementById("gate-form-wrap").classList.remove("hidden");
    document.getElementById("gate-verify-pending").classList.add("hidden");
    document.getElementById("gate-resend-wrap").classList.add("hidden");
    document.getElementById("gate-status").textContent = "";

    document.getElementById("gate-tab-login").classList.toggle("active", !isSignup);
    document.getElementById("gate-tab-signup").classList.toggle("active", isSignup);
    document.getElementById("gate-name-wrap").classList.toggle("hidden", !isSignup);
    document.getElementById("gate-title").textContent = isSignup
      ? "Create your TrustLens account"
      : "Sign in to TrustLens";
    document.getElementById("gate-submit").textContent = isSignup ? "Create Account" : "Sign In";
  }

  document.getElementById("gate-tab-login").addEventListener("click", () => setGateMode("login"));
  document.getElementById("gate-tab-signup").addEventListener("click", () => setGateMode("signup"));

  async function resendExtensionVerification(emailToUse, statusNode, btnNode) {
    const email = (emailToUse || document.getElementById("gate-email").value || "").trim();
    if (!email) {
      statusNode.textContent = "Enter your email address first.";
      return;
    }
    const base = activeApiBase.replace(/\/+$/, "");
    const orig = btnNode.textContent;
    btnNode.disabled = true;
    btnNode.textContent = "Sending...";
    try {
      const resp = await fetch(`${base}/api/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resend_verification", email, redirectOrigin: base })
      });
      const data = await resp.json().catch(() => ({}));
      statusNode.textContent = data.message || data.error || "Verification link requested.";
    } catch (err) {
      statusNode.textContent = err.message;
    } finally {
      btnNode.disabled = false;
      btnNode.textContent = orig;
    }
  }

  document.getElementById("btn-gate-resend").addEventListener("click", (e) => {
    resendExtensionVerification(pendingVerifyEmail, document.getElementById("gate-status"), e.target);
  });

  document.getElementById("btn-pending-resend").addEventListener("click", (e) => {
    resendExtensionVerification(pendingVerifyEmail, document.getElementById("gate-pending-msg"), e.target);
  });

  document.getElementById("btn-pending-back").addEventListener("click", () => {
    setGateMode("login");
  });

  document.getElementById("gate-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("gate-submit");
    const status = document.getElementById("gate-status");
    const resendWrap = document.getElementById("gate-resend-wrap");
    btn.disabled = true;
    resendWrap.classList.add("hidden");
    status.textContent = gateMode === "signup" ? "Creating account..." : "Signing in...";

    const base = activeApiBase.replace(/\/+$/, "");
    const email = document.getElementById("gate-email").value.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const resp = await fetch(`${base}/api/auth`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: gateMode === "signup" ? "signup" : "login",
          fullName: document.getElementById("gate-name").value.trim(),
          email,
          password: document.getElementById("gate-pass").value,
          redirectOrigin: base
        })
      });

      const raw = await resp.text();
      let data = null;
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }

      if (!data) {
        status.textContent = `Server returned HTTP ${resp.status} (non-JSON).`;
        return;
      }
      if (!resp.ok || !data.ok) {
        status.textContent = data.error || `Authentication failed (HTTP ${resp.status}).`;
        if (data.code === "EMAIL_NOT_VERIFIED") {
          pendingVerifyEmail = data.email || email;
          resendWrap.classList.remove("hidden");
        }
        return;
      }

      if (data.verificationRequired) {
        pendingVerifyEmail = data.email || email;
        document.getElementById("gate-pending-email").textContent = pendingVerifyEmail;
        document.getElementById("gate-pending-msg").textContent = "";
        document.getElementById("gate-form-wrap").classList.add("hidden");
        document.getElementById("gate-verify-pending").classList.remove("hidden");
        status.textContent = "";
        return;
      }

      await chrome.storage.local.set({
        tlAccessToken: data.accessToken,
        tlRefreshToken: data.refreshToken,
        tlProfile: data.profile
      });

      status.textContent = "";
      updateAccountUi(data.profile);
      inspectCurrentTab(false);
    } catch (err) {
      status.textContent = err.name === "AbortError"
        ? `Timed out connecting to ${base}`
        : `Could not reach ${base}: ${err.message}`;
    } finally {
      clearTimeout(timer);
      btn.disabled = false;
    }
  });

  // Account-Bound Saved Website Library (Supabase Synced)
  let libraryItemsCache = [];

  async function loadLibrary(refreshRemote = false) {
    if (!refreshRemote && libraryItemsCache.length) return libraryItemsCache;
    const res = await sendMessage({ type: "LIBRARY_LIST" });
    libraryItemsCache = Array.isArray(res?.items) ? res.items : [];
    return libraryItemsCache;
  }

  async function syncSaveButton() {
    const btn = document.getElementById("btn-save-site");
    if (!btn) return;
    const key = getStoreDbKey(currentRun.snapshot, currentRun.rdap);
    const list = await loadLibrary(false);
    const exists = Boolean(key && list.some((item) => item.key === key));
    btn.classList.toggle("saved", exists);
    const label = btn.querySelector("span");
    if (label) label.textContent = exists ? "Saved" : "Save";
  }

  async function renderLibrary(refreshRemote = true) {
    const container = document.getElementById("library-list");
    const countEl = document.getElementById("library-count");
    if (!container || !countEl) return;
    const items = await loadLibrary(refreshRemote);
    countEl.textContent = `${items.length} SAVED`;
    container.innerHTML = "";

    if (!items.length) {
      const empty = el("div", "card");
      empty.appendChild(el("div", "signal-title", "Your account library is empty"));
      empty.appendChild(
        el("p", "body-copy", "Click Save while inspecting any store to sync it to your TrustLens account.")
      );
      empty.lastChild.style.marginBottom = "0";
      container.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const card = el("div", "lib-card");
      const top = el("div", "lib-top");
      top.appendChild(el("div", "lib-title", item.label));
      top.appendChild(
        el("span", `status-pill ${statusToState(item.status)}`, `${item.score}/100`)
      );
      card.appendChild(top);
      card.appendChild(el("div", "lib-meta", `${item.domain || item.url} · Saved ${item.savedAt}`));

      const actions = el("div", "lib-actions");
      if (item.url && /^https?:\/\//i.test(item.url)) {
        const openLink = el("a", "source-chip", "Visit Store");
        openLink.href = item.url;
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        actions.appendChild(openLink);
      }
      const checkBtn = el("button", "source-chip", "Re-check");
      checkBtn.type = "button";
      checkBtn.addEventListener("click", () => {
        document.querySelector('.pill-tab[data-tab="inspect"]')?.click();
        inspectQuickTarget(item.url || item.domain || item.label);
      });
      actions.appendChild(checkBtn);

      const removeBtn = el("button", "source-chip", "Remove");
      removeBtn.type = "button";
      removeBtn.addEventListener("click", async () => {
        removeBtn.disabled = true;
        const res = await sendMessage({ type: "LIBRARY_REMOVE", key: item.key });
        if (res?.ok) libraryItemsCache = res.items || [];
        await renderLibrary(false);
        await syncSaveButton();
      });
      actions.appendChild(removeBtn);

      card.appendChild(actions);
      container.appendChild(card);
    });
  }

  document.getElementById("btn-save-site").addEventListener("click", async () => {
    if (!currentRun.snapshot || !currentRun.localReport) return;
    const key = getStoreDbKey(currentRun.snapshot, currentRun.rdap);
    if (!key) return;
    const btn = document.getElementById("btn-save-site");
    btn.disabled = true;
    const items = await loadLibrary(false);
    const exists = items.some((x) => x.key === key);
    if (exists) {
      const res = await sendMessage({ type: "LIBRARY_REMOVE", key });
      if (res?.ok) libraryItemsCache = res.items || [];
    } else {
      const entry = {
        key,
        label: getDisplayTarget(currentRun.snapshot, currentRun.rdap),
        domain: currentRun.rdap?.domain || currentRun.snapshot.hostname || "",
        url: currentRun.snapshot.canonicalUrl || currentRun.snapshot.url || "",
        score: currentRun.localReport.score,
        status: currentRun.localReport.status
      };
      const res = await sendMessage({ type: "LIBRARY_SAVE", entry });
      if (res?.ok) libraryItemsCache = res.items || [];
    }
    btn.disabled = false;
    await syncSaveButton();
  });

  // Segmented Tabs
  document.querySelectorAll(".pill-tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      document.querySelectorAll(".pill-tab").forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
      tabBtn.classList.add("active");
      tabBtn.setAttribute("aria-selected", "true");
      document.getElementById(`view-${tabBtn.dataset.tab}`).classList.add("active");
      if (tabBtn.dataset.tab === "library") renderLibrary();
    });
  });

  document.getElementById("btn-toggle-lookup").addEventListener("click", () => {
    const form = document.getElementById("quick-lookup-form");
    form.classList.toggle("hidden");
    if (!form.classList.contains("hidden")) document.getElementById("quick-query").focus();
  });

  document.getElementById("quick-lookup-form").addEventListener("submit", (e) => {
    e.preventDefault();
    inspectQuickTarget(document.getElementById("quick-query").value);
  });

  document.getElementById("btn-rescan").addEventListener("click", () => inspectCurrentTab(true));

  document.getElementById("btn-theme").addEventListener("click", async () => {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    await chrome.storage.local.set({ theme: next });
  });

  function openSettingsSheet() {
    const sheet = document.getElementById("settings-sheet");
    sheet.classList.add("open");
    sheet.setAttribute("aria-hidden", "false");
  }

  function closeSettingsSheet() {
    const sheet = document.getElementById("settings-sheet");
    sheet.classList.remove("open");
    sheet.setAttribute("aria-hidden", "true");
  }

  document.getElementById("btn-open-settings").addEventListener("click", openSettingsSheet);
  document.getElementById("btn-close-settings").addEventListener("click", closeSettingsSheet);

  async function refreshPlanHandler(btnEl) {
    const orig = btnEl.textContent;
    btnEl.disabled = true;
    btnEl.textContent = "Checking...";
    const res = await sendMessage({ type: "AUTH_REFRESH_PROFILE" });
    btnEl.disabled = false;
    btnEl.textContent = orig;
    if (res?.ok && res.profile) {
      updateAccountUi(res.profile);
    }
  }

  document.getElementById("btn-refresh-plan").addEventListener("click", (e) => refreshPlanHandler(e.target));
  document.getElementById("btn-cfg-refresh").addEventListener("click", (e) => refreshPlanHandler(e.target));

  document.getElementById("btn-cfg-logout").addEventListener("click", async () => {
    await sendMessage({ type: "AUTH_LOGOUT" });
    libraryItemsCache = [];
    updateAccountUi(null);
    closeSettingsSheet();
  });

  document.getElementById("btn-save-settings").addEventListener("click", async () => {
    const customApiBase = document.getElementById("cfg-api-base").value.trim().replace(/\/+$/, "");
    await chrome.storage.local.set({ customApiBase });
    activeApiBase = customApiBase || self.TRUSTLENS_CONFIG.DEFAULT_API_BASE;
    const msg = document.getElementById("settings-status");
    msg.textContent = "Endpoint saved.";
    const { tlProfile } = await chrome.storage.local.get(["tlProfile"]);
    updateAccountUi(tlProfile || null);
    setTimeout(() => {
      msg.textContent = "";
      closeSettingsSheet();
    }, 600);
  });

  async function boot() {
    const data = await chrome.storage.local.get([
      "theme",
      "customApiBase",
      "tlAccessToken",
      "tlProfile"
    ]);
    document.documentElement.dataset.theme = data.theme || "light";
    activeApiBase = data.customApiBase || self.TRUSTLENS_CONFIG.DEFAULT_API_BASE;
    document.getElementById("cfg-api-base").value = data.customApiBase || "";

    if (!data.tlAccessToken) {
      updateAccountUi(null);
      return;
    }

    updateAccountUi(data.tlProfile || null);
    loadLibrary(true).then(() => syncSaveButton());
    inspectCurrentTab(false);

    const refreshed = await sendMessage({ type: "AUTH_REFRESH_PROFILE" });
    if (refreshed?.ok && refreshed.profile) {
      updateAccountUi(refreshed.profile);
    } else if (refreshed?.status === 401 || refreshed?.code === "EMAIL_NOT_VERIFIED") {
      updateAccountUi(null);
    }
  }

  boot();
})();
