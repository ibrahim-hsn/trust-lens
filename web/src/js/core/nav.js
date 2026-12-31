import { initTheme, toggleTheme } from "./theme.js";
import { getProfile, clearSession, refreshProfile } from "./auth.js";

/**
 * Shared header/footer hydration across all semantic multi-page views,
 * including accessible desktop and mobile navigation.
 */
export async function initShell(activePage) {
  initTheme();

  const header = document.querySelector("[data-shell-header]");
  if (header) {
    const links = [
      { href: "/index.html", id: "home", label: "Overview" },
      { href: "/scan.html", id: "scan", label: "Scanner" },
      { href: "/dashboard.html", id: "dashboard", label: "Passport" },
      { href: "/detective.html", id: "detective", label: "Detective" },
      { href: "/methodology.html", id: "methodology", label: "Methodology" },
      { href: "/pricing.html", id: "pricing", label: "Pricing" },
      { href: "/extension.html", id: "extension", label: "Extension" }
    ];

    const profile = getProfile();
    const isPremium = profile?.plan === "premium";

    const navHtml = links
      .map(
        (l) =>
          `<a href="${l.href}"${l.id === activePage ? ' aria-current="page"' : ""}>${l.label}</a>`
      )
      .join("");

    const authButtonsHtml = profile
      ? `<a href="/pricing.html" class="stamp ${isPremium ? "stamp-ok" : "stamp-neutral"}">${isPremium ? "Premium" : "Free Plan"}</a>
         <button type="button" class="btn btn-secondary btn-sm js-logout-btn">Log out</button>`
      : `<a href="/login.html" class="btn btn-ghost btn-sm">Log in</a>
         <a href="/signup.html" class="btn btn-primary btn-sm">Get started</a>`;

    header.innerHTML = `
      <div class="container header-inner">
        <a href="/index.html" class="brand-link" aria-label="TrustLens Home">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 64 64" fill="none">
              <circle cx="28" cy="28" r="15" stroke="#ffffff" stroke-width="5.5"/>
              <line x1="39.5" y1="39.5" x2="52" y2="52" stroke="#ffffff" stroke-width="6" stroke-linecap="round"/>
              <path d="M21.5 28.5l4.8 4.8 9.2-9.8" stroke="#2dd4bf" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
          <span>TrustLens</span>
        </a>

        <nav class="site-nav" aria-label="Primary">
          ${navHtml}
        </nav>

        <div class="header-controls">
          <button type="button" class="icon-btn" id="shell-theme-btn" aria-label="Toggle light or dark theme" title="Toggle theme">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="4"></circle>
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>
            </svg>
          </button>
          <div class="desktop-auth-only" style="display:inline-flex;align-items:center;gap:0.5rem;">
            ${authButtonsHtml}
          </div>
          <button type="button" class="icon-btn mobile-menu-btn" id="shell-menu-btn" aria-label="Open navigation menu" aria-expanded="false" aria-controls="shell-mobile-drawer">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <line x1="3" y1="6" x2="21" y2="6"></line>
              <line x1="3" y1="12" x2="21" y2="12"></line>
              <line x1="3" y1="18" x2="21" y2="18"></line>
            </svg>
          </button>
        </div>
      </div>

      <div id="shell-mobile-drawer" class="mobile-drawer">
        <nav class="mobile-nav-links" aria-label="Mobile Primary">
          ${navHtml}
        </nav>
        <div class="mobile-auth-actions">
          ${authButtonsHtml}
        </div>
      </div>
    `;

    header.querySelector("#shell-theme-btn")?.addEventListener("click", () => {
      toggleTheme();
    });

    const menuBtn = header.querySelector("#shell-menu-btn");
    const mobileDrawer = header.querySelector("#shell-mobile-drawer");
    menuBtn?.addEventListener("click", () => {
      const isOpen = mobileDrawer.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(isOpen));
    });

    header.querySelectorAll(".js-logout-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        clearSession();
        window.location.href = "/index.html";
      });
    });
  }

  const footer = document.querySelector("[data-shell-footer]");
  if (footer) {
    footer.innerHTML = `
      <div class="container footer-inner">
        <div>
          <strong style="color:var(--ink-primary);">TrustLens</strong>
          <p style="margin-top:0.25rem;margin-bottom:0;font-size:0.84rem;color:var(--ink-muted);">
            Explainable store &amp; review verification. Provides risk evidence, not a legal finding of fraud.
          </p>
        </div>
        <nav class="footer-links" aria-label="Footer">
          <a href="/scan.html">Scanner</a>
          <a href="/extension.html">Download Extension</a>
          <a href="/methodology.html">Methodology</a>
          <a href="/pricing.html#seller-audit">Seller Certification</a>
          <a href="/contact.html">Contact</a>
          <a href="/privacy.html">Privacy</a>
          <a href="/admin.html">Admin</a>
        </nav>
      </div>
    `;
  }

  if (getProfile()) {
    refreshProfile();
  }
}
