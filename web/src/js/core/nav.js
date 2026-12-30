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
        <a href="/index.html" class="brand-link" aria-label="TrustLens Home">
          <span class="brand-mark" style="background:linear-gradient(135deg,#0d2542,#07172b);" aria-hidden="true">
            <svg viewBox="0 0 64 64" fill="none">
              <circle cx="28" cy="28" r="15" stroke="#ffffff" stroke-width="5.5"/>
              <line x1="39.5" y1="39.5" x2="52" y2="52" stroke="#ffffff" stroke-width="6" stroke-linecap="round"/>
              <path d="M21.5 28.5l4.8 4.8 9.2-9.8" stroke="#4ee2b8" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
          <span>Trust<span style="color:var(--accent);">Lens</span></span>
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
          <a href="/methodology.html">Methodology</a>
          <a href="/detective.html">Detective Mode</a>
          <a href="/pricing.html#seller-audit">Seller Audit</a>
          <a href="/contact.html">Contact Us</a>
          <a href="/privacy.html">Privacy Policy</a>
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
