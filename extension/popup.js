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
    svg.setAttribute("stroke-width", "1.75");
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
    document.getElementById("link-portal").href = base;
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
    planPill.href = `${base}/pricing.html`;
    planPill.className = `plan-pill${isPremium ? " premium" : ""}`;
    planPill.textContent = isPremium
      ? "PREMIUM"
      : `FREE · ${profile.scans_remaining ?? 5}/${profile.daily_limit ?? 5}`;

    const tabChip = document.getElementById("tab-plan-chip");
    tabChip.textContent = isPremium ? "PREMIUM ACTIVE" : "FREE ACCOUNT";
    document.getElementById("cfg-user-email").textContent = profile.email || "";
    document.getElementById("cfg-user-plan").textContent = isPremium
      ? `Plan: Premium (Active until ${String(profile.premium_expires_at || "").slice(0, 10) || "30d"})`
      : `Plan: Free (${profile.scans_remaining ?? 5} of ${profile.daily_limit ?? 5} daily checks remaining)`;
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
      vPill.textContent = `Verified · ${verifiedInfo.badgeDate || "90d"}`;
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
      { val: report.metrics.domainAgeLabel, lbl: "Seller/Age" },
      { val: report.metrics.reviewCountLabel || String(report.metrics.reviewCount), lbl: "Ratings" },
      { val: String(report.metrics.duplicateCount), lbl: "Overlap" },
      { val: String(report.metrics.aiCueCount), lbl: "AI Cues" }
    ];

    items.forEach((m, idx) => {
      const cap = el("div", "metric-cap");
      cap.style.setProperty("--idx", idx);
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
      stack.appendChild(note);
    }
  }

  function createDrawer({ title, dotState, open = false, index = 0, buildBody }) {
    const drawer = el("section", `drawer${open ? " open" : ""}`);
    drawer.style.setProperty("--idx", index);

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
    const finalStatus = localReport.status;
    const stateCls = aiPending ? "scanning" : statusToState(finalStatus);
    const targetLabel = getDisplayTarget(snapshot, rdap);
    const dbKey = getStoreDbKey(snapshot, rdap);

    const headline = ai?.headline || (aiPending ? "Checking store & web signals..." : targetLabel);
    const subLine = aiPending
      ? `${targetLabel} — Analyzing seller & reviews`
      : snapshot?.detectedPrice
        ? `${targetLabel} · ${snapshot.detectedPrice}`
        : targetLabel;

    setHero(
      stateCls,
      aiPending ? "Scanning..." : `${finalStatus} · ${localReport.score}/100`,
      headline,
      subLine,
      storeData?.verifiedSeller || null,
      aiPending ? null : localReport.score
    );

    renderMetrics(localReport);
    syncSaveButton();

    const stack = document.getElementById("results-stack");
    stack.innerHTML = "";
    let idx = 0;

    // Limit Reached Upgrade Prompt
    if (!aiPending && aiResult?.limitReached) {
      const upCard = el("div", "glass-card");
      upCard.style.borderColor = "var(--warn-border)";
      upCard.appendChild(el("div", "signal-title", "Daily Free Limit Reached (5/5)"));
      upCard.appendChild(
        el(
          "p",
          "body-copy",
          "Upgrade to Premium for Rs. 200/month (send to 03391221222 & upload screenshot) for unlimited AI & live Trustpilot/Reddit checks."
        )
      );
      const upLink = el("a", "btn btn-primary btn-pill full-w", "Upgrade for Rs. 200 / mo");
      upLink.href = `${activeApiBase.replace(/\/+$/, "")}/pricing.html`;
      upLink.target = "_blank";
      upLink.rel = "noopener noreferrer";
      upCard.appendChild(upLink);
      stack.appendChild(upCard);
    }

    // 1. Web Reputation Drawer
    if (aiPending) {
      stack.appendChild(el("div", "skeleton-card"));
    } else {
      stack.appendChild(
        createDrawer({
          title: "Web Reputation (Trustpilot · Reddit)",
          dotState: ai?.webComplaintsFound ? "warn" : "info",
          open: true,
          index: idx++,
          buildBody: (body) => {
            if (ai?.webPoints?.length) {
              appendBullets(body, ai.webPoints);
            } else if (aiResult && !aiResult.ok && !aiResult.limitReached) {
              body.appendChild(el("p", "body-copy", aiResult.error || "Web check unavailable."));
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
                { label: "Google", url: `https://www.google.com/search?q=${encodeURIComponent(`"${q}" reviews OR scam`)}` }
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

    // 2. AI Content & Product Photos Drawer
    if (!aiPending && (ai?.aiPoints?.length || snapshot?.images?.length)) {
      stack.appendChild(
        createDrawer({
          title: "AI Content & Product Photos",
          dotState: localReport.metrics.aiCueCount >= 3 ? "warn" : "info",
          open: Boolean(ai?.aiPoints?.length),
          index: idx++,
          buildBody: (body) => {
            if (ai?.aiPoints?.length) {
              appendBullets(body, ai.aiPoints);
            } else {
              body.appendChild(
                el("p", "body-copy", "Use Lens Check below on any product photo to verify originality.")
              );
            }

            if (snapshot?.images?.length) {
              const strip = el("div", "image-strip");
              snapshot.images.slice(0, 5).forEach((src) => {
                const card = el("div", "thumb-pill");
                const img = document.createElement("img");
                img.src = src;
                img.alt = "Product image";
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

    // 3. Seller & Review Signals Drawer
    const hasWarn = localReport.findings.some((f) => f.level === "warn");
    stack.appendChild(
      createDrawer({
        title: "Seller & Review Signals",
        dotState: hasWarn ? "warn" : "ok",
        open: hasWarn,
        index: idx++,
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

    // 4. Community User Reviews Drawer
    const userReviews = storeData?.reviews || [];
    stack.appendChild(
      createDrawer({
        title: `User Reviews (${userReviews.length})`,
        dotState: userReviews.length ? "ok" : "info",
        open: false,
        index: idx++,
        buildBody: (body) => {
          const listWrap = el("div", "");
          if (userReviews.length === 0) {
            listWrap.appendChild(
              el("p", "body-copy", `No TrustLens user reviews for ${targetLabel} yet. Add yours below.`)
            );
          } else {
            userReviews.slice(0, 4).forEach((rev) => {
              const card = el("div", "user-review-card");
              const meta = el("div", "user-review-meta");
              meta.appendChild(el("span", "", `${rev.author} · ${rev.rating}/5`));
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
          commentInput.placeholder = "Short experience (e.g. arrived genuine)...";
          commentInput.required = true;
          row.appendChild(select);
          row.appendChild(commentInput);

          const submitBtn = el("button", "btn btn-primary btn-pill", "Post Review");
          submitBtn.type = "submit";
          form.appendChild(row);
          form.appendChild(submitBtn);

          form.addEventListener("submit", async (e) => {
            e.preventDefault();
            const comment = commentInput.value.trim();
            if (!comment) return;
            submitBtn.disabled = true;
            submitBtn.textContent = "Posting...";
            const res = await sendMessage({
              type: "SUBMIT_REVIEW",
              payload: { target: dbKey, rating: select.value, comment }
            });
            if (res?.ok && res.entry) {
              currentRun.storeData = currentRun.storeData || { reviews: [] };
              currentRun.storeData.reviews = [res.entry, ...(currentRun.storeData.reviews || [])];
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

    // 5. Practical Next Steps Drawer
    stack.appendChild(
      createDrawer({
        title: "Next Steps",
        dotState: "ok",
        open: true,
        index: idx++,
        buildBody: (body) => {
          const list = el("ol", "steps-list");
          const steps = ai?.nextSteps?.length ? ai.nextSteps : localReport.nextSteps;
          steps.forEach((step) => list.appendChild(el("li", "", step)));
          body.appendChild(list);

          const shareRow = el("div", "share-row");
          const copyBtn = el("button", "chip-btn", "Share Summary");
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
              copyBtn.textContent = "Share Summary";
            }, 1800);
          });
          shareRow.appendChild(copyBtn);
          body.appendChild(shareRow);
        }
      })
    );
  }

  async function inspectCurrentTab(forceRefresh = false) {
    const runId = ++currentRun.id;
    currentRun.aiResult = null;
    currentRun.storeData = null;
    document.getElementById("metrics-row").innerHTML = "";
    setHero("scanning", "Scanning...", "Inspecting storefront", "Reading seller, reviews & database");
    renderLoadingSkeletons("Checking seller & product evidence...");

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        setHero("info", "Ready", "Open any store or Daraz item", "Or check a @handle / link above");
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
        setHero("info", "Unavailable", "Page blocked extraction", "Use 'Check @handle or link' above");
        document.getElementById("results-stack").innerHTML = "";
        return;
      }

      const skipRdap = Boolean(snapshot.sellerSignals?.isSocialStore || snapshot.sellerSignals?.isMarketplace);
      const rdap = skipRdap
        ? null
        : await sendMessage({ type: "LOOKUP_RDAP", hostname: snapshot.hostname });
      if (runId !== currentRun.id) return;

      const localReport = window.TrustLensAnalyzer.analyzeSnapshot(snapshot, rdap);
      currentRun.snapshot = snapshot;
      currentRun.rdap = rdap;
      currentRun.localReport = localReport;

      const dbKey = getStoreDbKey(snapshot, rdap);
      const storePromise = sendMessage({ type: "STORE_LOOKUP", target: dbKey });
      const aiPromise = sendMessage({
        type: "BACKEND_INSPECT",
        payload: {
          forceRefresh,
          cacheKey: snapshot.canonicalUrl || snapshot.url,
          captureVisual: true,
          windowId: tab.windowId,
          url: snapshot.url,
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

      renderFullResults(true);

      const [storeData, aiResult] = await Promise.all([storePromise, aiPromise]);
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
    } catch (err) {
      if (runId !== currentRun.id) return;
      setHero("warn", "Notice", "Could not inspect tab", err.message);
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
    setHero("scanning", "Checking...", `Checking ${parsed.value}`, "Running domain & database check");
    renderLoadingSkeletons("Checking store records & reputation...");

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

  // Auth Gate Handlers
  function setGateMode(mode) {
    gateMode = mode;
    const isSignup = mode === "signup";
    document.getElementById("gate-tab-login").className = `btn ${isSignup ? "btn-glass" : "btn-primary"} btn-pill`;
    document.getElementById("gate-tab-signup").className = `btn ${isSignup ? "btn-primary" : "btn-glass"} btn-pill`;
    document.getElementById("gate-name-wrap").classList.toggle("hidden", !isSignup);
    document.getElementById("gate-title").textContent = isSignup
      ? "Create free TrustLens account"
      : "Sign in to TrustLens";
    document.getElementById("gate-submit").textContent = isSignup ? "Create Account" : "Log In";
  }

  document.getElementById("gate-tab-login").addEventListener("click", () => setGateMode("login"));
  document.getElementById("gate-tab-signup").addEventListener("click", () => setGateMode("signup"));

  document.getElementById("gate-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("gate-submit");
    const status = document.getElementById("gate-status");
    btn.disabled = true;
    status.textContent = gateMode === "signup" ? "Creating account..." : "Signing in...";

    const base = activeApiBase.replace(/\/+$/, "");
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
          email: document.getElementById("gate-email").value.trim(),
          password: document.getElementById("gate-pass").value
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
        status.textContent = `Server returned HTTP ${resp.status} (not JSON). Make sure trustlens-vercel is deployed to ${base}.`;
        return;
      }
      if (!resp.ok || !data.ok) {
        status.textContent = data.error || `Authentication failed (HTTP ${resp.status}).`;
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

  // Website Library (Liked & Trusted Stores)
  async function loadLibrary() {
    const { tlLibrary } = await chrome.storage.local.get(["tlLibrary"]);
    return Array.isArray(tlLibrary) ? tlLibrary : [];
  }

  async function saveLibrary(items) {
    await chrome.storage.local.set({ tlLibrary: items.slice(0, 60) });
  }

  async function syncSaveButton() {
    const btn = document.getElementById("btn-save-site");
    if (!btn) return;
    const key = getStoreDbKey(currentRun.snapshot, currentRun.rdap);
    const list = await loadLibrary();
    const exists = Boolean(key && list.some((item) => item.key === key));
    btn.classList.toggle("saved", exists);
    const label = btn.querySelector("span");
    if (label) label.textContent = exists ? "Saved" : "Save";
  }

  async function renderLibrary() {
    const container = document.getElementById("library-list");
    const countEl = document.getElementById("library-count");
    if (!container || !countEl) return;
    const items = await loadLibrary();
    countEl.textContent = `${items.length} SAVED`;
    container.innerHTML = "";

    if (!items.length) {
      const empty = el("div", "glass-card");
      empty.appendChild(
        el("p", "body-copy", "No saved websites yet. Click Save while inspecting any store you like.")
      );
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
        const openLink = el("a", "source-chip", "Visit");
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
        const next = (await loadLibrary()).filter((x) => x.key !== item.key);
        await saveLibrary(next);
        renderLibrary();
        syncSaveButton();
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
    const items = await loadLibrary();
    const exists = items.some((x) => x.key === key);
    if (exists) {
      await saveLibrary(items.filter((x) => x.key !== key));
    } else {
      const entry = {
        key,
        label: getDisplayTarget(currentRun.snapshot, currentRun.rdap),
        domain: currentRun.rdap?.domain || currentRun.snapshot.hostname || "",
        url: currentRun.snapshot.canonicalUrl || currentRun.snapshot.url || "",
        score: currentRun.localReport.score,
        status: currentRun.localReport.status,
        savedAt: new Date().toISOString().slice(0, 10)
      };
      await saveLibrary([entry, ...items.filter((x) => x.key !== key)]);
    }
    await syncSaveButton();
    await renderLibrary();
  });

  // Pill Tabs
  const pillNav = document.querySelector(".pill-nav");
  document.querySelectorAll(".pill-tab").forEach((tabBtn, idx) => {
    tabBtn.addEventListener("click", () => {
      document.querySelectorAll(".pill-tab").forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
      tabBtn.classList.add("active");
      tabBtn.setAttribute("aria-selected", "true");
      pillNav.classList.toggle("tab-1", idx === 1);
      pillNav.classList.toggle("tab-2", idx === 2);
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
    updateAccountUi(null);
    closeSettingsSheet();
  });

  document.getElementById("btn-save-settings").addEventListener("click", async () => {
    const customApiBase = document.getElementById("cfg-api-base").value.trim().replace(/\/+$/, "");
    await chrome.storage.local.set({ customApiBase });
    activeApiBase = customApiBase || self.TRUSTLENS_CONFIG.DEFAULT_API_BASE;
    const msg = document.getElementById("settings-status");
    msg.textContent = "Backend URL saved!";
    const { tlProfile } = await chrome.storage.local.get(["tlProfile"]);
    updateAccountUi(tlProfile || null);
    setTimeout(() => {
      msg.textContent = "";
      closeSettingsSheet();
    }, 650);
  });

  async function boot() {
    const data = await chrome.storage.local.get([
      "theme",
      "customApiBase",
      "tlAccessToken",
      "tlProfile"
    ]);
    document.documentElement.dataset.theme = data.theme || "dark";
    activeApiBase = data.customApiBase || self.TRUSTLENS_CONFIG.DEFAULT_API_BASE;
    document.getElementById("cfg-api-base").value = data.customApiBase || "";

    if (!data.tlAccessToken) {
      updateAccountUi(null);
      return;
    }

    updateAccountUi(data.tlProfile || null);
    inspectCurrentTab(false);

    // Sync latest plan status silently in case Rs. 200 payment was just approved
    const refreshed = await sendMessage({ type: "AUTH_REFRESH_PROFILE" });
    if (refreshed?.ok && refreshed.profile) {
      updateAccountUi(refreshed.profile);
    }
  }

  boot();
})();
