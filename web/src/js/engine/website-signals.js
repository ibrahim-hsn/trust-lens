/**
 * Pure Website Trust & Transparency signal evaluator.
 * Starts each category at 100 and records every deduction with rule code & evidence.
 */

const SUSPICIOUS_TLDS = new Set([
  "xyz", "top", "club", "icu", "buzz", "click", "loan", "win", "gq", "tk", "ml", "cf"
]);

export function evaluateWebsiteAndTransparency(siteData = {}) {
  let websiteScore = 100;
  let transparencyScore = 100;
  const websiteSignals = [];
  const transparencySignals = [];

  const rawUrl = String(siteData.url || "").trim();
  let parsed = null;
  try {
    parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    parsed = null;
  }

  const hostname = (siteData.hostname || parsed?.hostname || "").toLowerCase();
  const isHttps = siteData.isHttps ?? (parsed ? parsed.protocol === "https:" : true);

  // 1. HTTPS availability
  if (!isHttps) {
    websiteScore -= 25;
    websiteSignals.push({
      ruleCode: "NO_HTTPS",
      category: "website",
      severity: "danger",
      pointsDelta: -25,
      title: "Unencrypted Connection (No HTTPS)",
      evidence: "The submitted URL uses plain HTTP instead of HTTPS, exposing checkout and personal data."
    });
  } else {
    websiteSignals.push({
      ruleCode: "HTTPS_OK",
      category: "website",
      severity: "ok",
      pointsDelta: 0,
      title: "HTTPS Encryption Enabled",
      evidence: "Connection to this storefront is encrypted over HTTPS."
    });
  }

  // 2. Google Safe Browsing warning
  if (siteData.safeBrowsingFlagged) {
    websiteScore -= 55;
    websiteSignals.push({
      ruleCode: "SAFE_BROWSING_FLAG",
      category: "website",
      severity: "danger",
      pointsDelta: -55,
      title: "Unsafe URL Warning (Safe Browsing)",
      evidence: "Google Safe Browsing lists this URL under social engineering, phishing, or malware threats."
    });
  }

  // 3. Domain Registration Age (RDAP)
  const ageDays = typeof siteData.domainAgeDays === "number" ? siteData.domainAgeDays : null;
  if (ageDays !== null) {
    if (ageDays < 30) {
      websiteScore -= 30;
      websiteSignals.push({
        ruleCode: "DOMAIN_VERY_NEW",
        category: "website",
        severity: "danger",
        pointsDelta: -30,
        title: `Very Newly Registered Domain (${ageDays} days old)`,
        evidence: `Registered on ${String(siteData.registeredAt || "").slice(0, 10) || "recent date"}. Domains under 30 days old have minimal track record.`
      });
    } else if (ageDays < 90) {
      websiteScore -= 18;
      websiteSignals.push({
        ruleCode: "DOMAIN_YOUNG",
        category: "website",
        severity: "warn",
        pointsDelta: -18,
        title: `Young Domain (${ageDays} days old)`,
        evidence: `Registered on ${String(siteData.registeredAt || "").slice(0, 10) || "recent date"}. Verify independent buyer history before paying upfront.`
      });
    } else if (ageDays < 365) {
      websiteScore -= 6;
      websiteSignals.push({
        ruleCode: "DOMAIN_UNDER_YEAR",
        category: "website",
        severity: "warn",
        pointsDelta: -6,
        title: `Domain Under One Year (${Math.floor(ageDays / 30)} months)`,
        evidence: `Registered on ${String(siteData.registeredAt || "").slice(0, 10)}.`
      });
    } else {
      websiteSignals.push({
        ruleCode: "DOMAIN_ESTABLISHED",
        category: "website",
        severity: "ok",
        pointsDelta: 0,
        title: `Established Domain (${(ageDays / 365).toFixed(1)} years)`,
        evidence: `Registered on ${String(siteData.registeredAt || "").slice(0, 10)}${siteData.registrar ? ` via ${siteData.registrar}` : ""}.`
      });
    }
  } else {
    websiteScore -= 8;
    websiteSignals.push({
      ruleCode: "DOMAIN_AGE_UNAVAILABLE",
      category: "website",
      severity: "warn",
      pointsDelta: -8,
      title: "Domain Registration Age Unavailable",
      evidence: "Public RDAP data did not return a registration date for this domain."
    });
  }

  // 4. Suspicious or unusually complex URL
  const isIpHost = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
  const hyphenCount = (hostname.match(/-/g) || []).length;
  const tld = hostname.split(".").pop() || "";
  const subdomainDepth = hostname.split(".").length - 2;

  if (isIpHost || hyphenCount >= 3 || subdomainDepth >= 3 || rawUrl.length > 150) {
    websiteScore -= 15;
    websiteSignals.push({
      ruleCode: "COMPLEX_URL",
      category: "website",
      severity: "warn",
      pointsDelta: -15,
      title: "Unusually Complex or Obfuscated URL",
      evidence: `Hostname "${hostname}" shows unusual structure (${isIpHost ? "raw IP" : `${hyphenCount} hyphens, depth ${subdomainDepth}`}).`
    });
  }

  if (SUSPICIOUS_TLDS.has(tld)) {
    websiteScore -= 10;
    websiteSignals.push({
      ruleCode: "HIGH_RISK_TLD",
      category: "website",
      severity: "warn",
      pointsDelta: -10,
      title: `Uncommon Retail Top-Level Domain (.${tld})`,
      evidence: `The .${tld} TLD is frequently used by short-lived promotional storefronts.`
    });
  }

  // --- TRANSPARENCY CATEGORY ---
  const policies = siteData.policies || {};
  const checkPolicy = (present, code, points, title, missingMsg) => {
    if (present === false) {
      transparencyScore -= points;
      transparencySignals.push({
        ruleCode: code,
        category: "transparency",
        severity: points >= 18 ? "danger" : "warn",
        pointsDelta: -points,
        title,
        evidence: missingMsg
      });
    }
  };

  if (siteData.pageFetched !== false) {
    checkPolicy(
      policies.hasContact,
      "MISSING_CONTACT",
      22,
      "No Clear Contact Details Detected",
      "Could not detect an email address, phone number, WhatsApp, or Contact Us link."
    );
    checkPolicy(
      policies.hasReturnPolicy,
      "MISSING_RETURN_POLICY",
      22,
      "No Return or Refund Policy Found",
      "No visible link or mention of return, refund, or exchange terms was found."
    );
    checkPolicy(
      policies.hasPhysicalAddress,
      "MISSING_ADDRESS",
      16,
      "No Physical Business Address Detected",
      "No street address, office location, or city details were detected in the storefront footer or contact section."
    );
    checkPolicy(
      policies.hasPrivacyPolicy,
      "MISSING_PRIVACY",
      12,
      "Privacy Policy Missing",
      "No privacy policy link was detected on the page."
    );
    checkPolicy(
      policies.hasShippingPolicy,
      "MISSING_SHIPPING",
      10,
      "Shipping Policy Not Detected",
      "No clear shipping or delivery terms link was detected."
    );

    if (transparencySignals.length === 0) {
      transparencySignals.push({
        ruleCode: "TRANSPARENCY_COMPLETE",
        category: "transparency",
        severity: "ok",
        pointsDelta: 0,
        title: "Core Store Policies & Contact Present",
        evidence: "Contact details, return/refund terms, address cues, privacy, and shipping policies were detected."
      });
    }
  } else {
    transparencyScore -= 20;
    transparencySignals.push({
      ruleCode: "PAGE_FETCH_BLOCKED",
      category: "transparency",
      severity: "warn",
      pointsDelta: -20,
      title: "Website Blocked Automated Inspection",
      evidence: "The storefront did not return readable HTML to the scanner; verify contact and return policies manually."
    });
  }

  if (siteData.inconsistentCompanyInfo) {
    transparencyScore -= 15;
    transparencySignals.push({
      ruleCode: "INCONSISTENT_BRAND",
      category: "transparency",
      severity: "warn",
      pointsDelta: -15,
      title: "Inconsistent Brand or Contact Domain",
      evidence: "The contact email domain or copyright brand name does not match the storefront domain."
    });
  }

  if (siteData.certifiedSeller) {
    const cs = siteData.certifiedSeller;
    const is2x = cs.tier === "guaranteed_2x" || cs.guarantee_pledge;
    transparencyScore = Math.min(100, transparencyScore + 10);
    transparencySignals.unshift({
      ruleCode: "CERTIFIED_SELLER",
      category: "transparency",
      severity: "ok",
      pointsDelta: 0,
      title: is2x
        ? `TrustLens Certified · 2× Money-Back Protected (${cs.store_name})`
        : `TrustLens Verified Seller (${cs.store_name})`,
      evidence: is2x
        ? `This storefront passed a TrustLens Seller Audit and signed the 2× Money-Back Authenticity Pledge (valid until ${String(cs.expires_at || "").slice(0, 10) || "active"}).`
        : `This storefront passed a TrustLens identity and policy audit (valid until ${String(cs.expires_at || "").slice(0, 10) || "active"}).`
    });
  }

  // Require >= 3 independent community reviews before adjusting numeric score (prevents single-account review abuse)
  if (siteData.community && siteData.community.count >= 3) {
    const { count, avgRating } = siteData.community;
    if (avgRating <= 2.4) {
      websiteScore -= 15;
      websiteSignals.push({
        ruleCode: "COMMUNITY_WARNINGS",
        category: "website",
        severity: "danger",
        pointsDelta: -15,
        title: `Low TrustLens Shopper Rating (${avgRating}/5 across ${count} reports)`,
        evidence: "Multiple verified TrustLens users reported negative delivery or authenticity experiences with this seller."
      });
    } else if (avgRating >= 4.0) {
      websiteSignals.push({
        ruleCode: "COMMUNITY_POSITIVE",
        category: "website",
        severity: "ok",
        pointsDelta: 0,
        title: `Positive TrustLens Shopper Feedback (${avgRating}/5 across ${count} reviews)`,
        evidence: "Multiple verified TrustLens community members reported positive experiences with this store."
      });
    }
  }

  return {
    websiteScore: Math.max(0, Math.min(100, websiteScore)),
    transparencyScore: Math.max(0, Math.min(100, transparencyScore)),
    websiteSignals,
    transparencySignals
  };
}
