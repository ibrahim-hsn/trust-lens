import { initTheme, toggleTheme } from "./theme.js";
import { getProfile, clearSession, refreshProfile } from "./auth.js";

/**
 * Shared header/footer hydration across all semantic multi-page views.
 */
export async function initShell(activePage) {
  initTheme();

  const header = document.querySelector("[data-shell-header]");
  if (header) {
    const links = [
      { href: "/index.html", id: "home", label: "Overview" },
      { href: "/scan.html", id: "scan", label: "New Scan" },
      { href: "/dashboard.html", id: "dashboard", label: "Trust Passport" },
      { href: "/detective.html", id: "detective", label: "Detective Mode" },
      { href: "/methodology.html", id: "methodology", label: "Methodology" },
      { href: "/pricing.html", id: "pricing", label: "Pricing" }
    ];

    const profile = getProfile();
    const isPremium = profile?.plan === "premium";

    header.innerHTML = `
      <div class="container header-inner">
        <a href="/index.html" class="brand-link">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"></path>
              <path d="m9 12 2 2 4-4"></path>
            </svg>
          </span>
          <span>TrustLens</span>
        </a>
        <nav class="site-nav" aria-label="Primary">
          ${links
            .map(
              (l) =>
                `<a href="${l.href}"${l.id === activePage ? ' aria-current="page"' : ""}>${l.label}</a>`
            )
            .join("")}
        </nav>
        <div class="header-controls">
          <button type="button" class="icon-btn" id="shell-theme-btn" aria-label="Toggle light or dark theme" title="Toggle theme">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="4"></circle>
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>
            </svg>
          </button>
          ${
            profile
              ? `<a href="/pricing.html" class="stamp ${isPremium ? "stamp-ok" : "stamp-neutral"}">${isPremium ? "Premium" : "Free"}</a>
                 <button type="button" class="btn btn-secondary btn-sm" id="shell-logout-btn">Log out</button>`
              : `<a href="/login.html" class="btn btn-secondary btn-sm">Log in</a>
                 <a href="/signup.html" class="btn btn-primary btn-sm">Sign up</a>`
          }
        </div>
      </div>
    `;

    header.querySelector("#shell-theme-btn")?.addEventListener("click", () => {
      toggleTheme();
    });

    header.querySelector("#shell-logout-btn")?.addEventListener("click", () => {
      clearSession();
      window.location.href = "/index.html";
    });
  }

  const footer = document.querySelector("[data-shell-footer]");
  if (footer) {
    footer.innerHTML = `
      <div class="container footer-inner">
        <div>
          <strong>TrustLens — Check Before You Buy</strong>
          <p style="margin-top:0.35rem;font-size:0.88rem;">
            Web Technologies semester project. Provides explainable risk signals, not a legal verdict.
          </p>
        </div>
        <nav class="footer-links" aria-label="Footer">
          <a href="/methodology.html">Scoring Methodology</a>
          <a href="/detective.html">Detective Mode</a>
          <a href="/pricing.html">Pricing</a>
          <a href="/admin.html">Admin</a>
        </nav>
      </div>
    `;
  }

  // Silently refresh profile if logged in
  if (getProfile()) {
    refreshProfile();
  }
}
