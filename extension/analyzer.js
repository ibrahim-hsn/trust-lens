/**
 * TrustLens v0.3.1 deterministic heuristic analyzer.
 * Computes a repeatable numeric score (0-100) and status solely from
 * observable signals so re-opening or re-scanning yields consistent results.
 */
window.TrustLensAnalyzer = (() => {
  const AI_STYLE_PHRASES = [
    "game changer",
    "game-changer",
    "elevate your",
    "exceeded all expectations",
    "exceeded my expectations",
    "look no further",
    "crafted to perfection",
    "unparalleled quality",
    "seamless blend",
    "testament to",
    "revolutionize your",
    "must-have addition",
    "truly remarkable",
    "i was skeptical at first",
    "worth every single penny",
    "cannot recommend this enough",
    "top-notch craftsmanship",
    "redefines excellence"
  ];

  function normalizeText(text) {
    return (text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function findDuplicateReviews(reviews) {
    if (!Array.isArray(reviews) || reviews.length < 2) {
      return { duplicateCount: 0, examples: [] };
    }

    const shingleMap = new Map();
    const duplicates = new Set();

    reviews.forEach((rev, idx) => {
      const words = normalizeText(rev.text).split(" ").filter(Boolean);
      if (words.length < 6) return;

      for (let i = 0; i <= words.length - 6; i++) {
        const shingle = words.slice(i, i + 6).join(" ");
        if (shingleMap.has(shingle)) {
          const prevIdx = shingleMap.get(shingle);
          if (prevIdx !== idx) {
            duplicates.add(idx);
            duplicates.add(prevIdx);
          }
        } else {
          shingleMap.set(shingle, idx);
        }
      }
    });

    const examples = Array.from(duplicates)
      .slice(0, 2)
      .map((i) => reviews[i].text.slice(0, 80) + (reviews[i].text.length > 80 ? "..." : ""));

    return { duplicateCount: duplicates.size, examples };
  }

  function detectDateBursts(reviews) {
    const counts = new Map();
    for (const r of reviews || []) {
      if (!r.date) continue;
      const day = String(r.date).slice(0, 10);
      counts.set(day, (counts.get(day) || 0) + 1);
    }
    let maxSameDay = 0;
    let burstDay = null;
    for (const [day, count] of counts.entries()) {
      if (count > maxSameDay) {
        maxSameDay = count;
        burstDay = day;
      }
    }
    return { maxSameDay, burstDay };
  }

  function detectAiStyleCues(combinedText) {
    const lower = (combinedText || "").toLowerCase();
    return AI_STYLE_PHRASES.filter((phrase) => lower.includes(phrase));
  }

  function formatDomainLabel(rdap, seller) {
    if (seller?.isMarketplace) return `${seller.marketplaceName} Shop`;
    if (seller?.isSocialStore) return "Social Store";
    if (!rdap || !rdap.ok || rdap.ageDays === null || rdap.ageDays === undefined) {
      return "N/A";
    }
    if (rdap.ageDays < 30) return `${rdap.ageDays}d`;
    if (rdap.ageDays < 365) return `${Math.floor(rdap.ageDays / 30)}mo`;
    return `${(rdap.ageDays / 365).toFixed(1)}y`;
  }

  function analyzeSnapshot(snapshot, rdap, options = {}) {
    const findings = [];
    const nextSteps = [];
    let warnCount = 0;
    let infoGaps = 0;

    const isQuickQuery = snapshot.sourceType === "query";
    let score = isQuickQuery ? 55 : 65;

    const seller = snapshot.sellerSignals || {};
    const isSocialStore = Boolean(seller.isSocialStore);
    const isMarketplace = Boolean(seller.isMarketplace);
    const reviews = snapshot.reviews || [];
    const totalRatingsCount = Number(snapshot.aggregateRating?.reviewCount) || 0;

    // 1. Store / Marketplace Seller / Domain Identity
    if (!isQuickQuery) {
      if (!seller.isHttps) {
        warnCount++;
        score -= 25;
        findings.push({
          level: "warn",
          title: "No HTTPS Encryption",
          detail: "Avoid entering passwords or card details on unencrypted pages."
        });
      }

      if (isMarketplace) {
        if (seller.sellerName) {
          if (typeof seller.sellerPositivePct === "number") {
            if (seller.sellerPositivePct >= 90) {
              score += 15;
              findings.push({
                level: "ok",
                title: `${seller.marketplaceName} Seller: ${seller.sellerName} (${seller.sellerPositivePct}%)`,
                detail: seller.sellerScoreText || "High positive seller rating on marketplace."
              });
            } else if (seller.sellerPositivePct >= 80) {
              score += 5;
              findings.push({
                level: "info",
                title: `${seller.marketplaceName} Seller: ${seller.sellerName} (${seller.sellerPositivePct}%)`,
                detail: seller.sellerScoreText || "Moderate seller rating; read recent buyer comments."
              });
            } else {
              warnCount++;
              score -= 20;
              findings.push({
                level: "warn",
                title: `Low Seller Rating: ${seller.sellerName} (${seller.sellerPositivePct}%)`,
                detail: seller.sellerScoreText || "Below 80% positive seller score."
              });
            }
          } else {
            findings.push({
              level: "info",
              title: `${seller.marketplaceName} Seller: ${seller.sellerName}`,
              detail: seller.sellerScoreText || `Third-party shop on ${seller.marketplaceName}.`
            });
          }
        } else {
          infoGaps++;
          findings.push({
            level: "info",
            title: `Marketplace Listing (${seller.marketplaceName})`,
            detail: "Scroll down or open product details to inspect the seller rating."
          });
        }
        nextSteps.push(`Check ${seller.sellerName || "this seller"}'s chat response & 1-star buyer photos.`);
      } else if (isSocialStore) {
        findings.push({
          level: "info",
          title: `Social Store${seller.socialHandle ? ` (${seller.socialHandle})` : ""}`,
          detail: "Check tagged customer photos, comments, and written return terms."
        });
      } else if (rdap?.ok && typeof rdap.ageDays === "number") {
        if (rdap.ageDays < 90) {
          warnCount++;
          score -= 25;
          findings.push({
            level: "warn",
            title: `Young Domain (${rdap.ageDays} days old)`,
            detail: `Registered ${String(rdap.registeredAt).slice(0, 10)}. New sites carry higher risk.`
          });
          nextSteps.push("Use Cash on Delivery or verify independent feedback before paying.");
        } else if (rdap.ageDays < 365) {
          score -= 5;
          findings.push({
            level: "info",
            title: `Domain Age: ${formatDomainLabel(rdap, seller)}`,
            detail: `Registered ${String(rdap.registeredAt).slice(0, 10)}.`
          });
        } else {
          score += 15;
          findings.push({
            level: "ok",
            title: `Established Domain (${formatDomainLabel(rdap, seller)})`,
            detail: `Registered ${String(rdap.registeredAt).slice(0, 10)}.`
          });
        }
      } else {
        infoGaps++;
        findings.push({
          level: "info",
          title: "Domain Age Unavailable",
          detail: rdap?.reason || "Could not look up RDAP registration date."
        });
      }

      if (!isMarketplace) {
        const missing = [];
        if (!seller.hasContact) missing.push("Contact");
        if (!seller.hasReturnPolicy) missing.push("Return Policy");
        if (!isSocialStore && !seller.hasPrivacyPolicy && !seller.hasTerms) missing.push("Terms");

        if (missing.length >= 2) {
          warnCount++;
          score -= 18;
          findings.push({
            level: "warn",
            title: `Missing: ${missing.join(", ")}`,
            detail: "Ask the seller for return rules and contact details before paying."
          });
          nextSteps.push("Confirm return window and dispatch city in writing.");
        } else if (missing.length === 1) {
          score -= 6;
          findings.push({
            level: "info",
            title: `Missing: ${missing[0]}`,
            detail: "Other basic seller policy links were found."
          });
        } else {
          score += 10;
          findings.push({
            level: "ok",
            title: "Contact & Return Info Found",
            detail: "Visible contact channel and return/policy links detected."
          });
        }
      }
    } else if (rdap?.domain) {
      if (rdap.ok && typeof rdap.ageDays === "number") {
        if (rdap.ageDays < 90) {
          warnCount++;
          score -= 20;
        } else if (rdap.ageDays >= 365) {
          score += 15;
        }
        findings.push({
          level: rdap.ageDays < 90 ? "warn" : "ok",
          title: `Domain Age (${rdap.domain}): ${formatDomainLabel(rdap, seller)}`,
          detail: `Registered ${String(rdap.registeredAt).slice(0, 10)}.`
        });
      } else {
        infoGaps++;
        findings.push({
          level: "info",
          title: `Lookup: ${rdap.domain}`,
          detail: rdap.reason || "RDAP age unavailable."
        });
      }
    }

    // 2. Review Volume & Pattern Signals
    if (totalRatingsCount >= 50) score += 10;
    else if (totalRatingsCount >= 10) score += 5;

    const dupes = findDuplicateReviews(reviews);
    const burst = detectDateBursts(reviews);

    if (reviews.length === 0 && totalRatingsCount === 0) {
      infoGaps++;
      findings.push({
        level: "info",
        title: "No On-Page Reviews Extracted",
        detail: "Scroll down to load reviews or rely on TrustLens community checks."
      });
    } else if (reviews.length > 0) {
      if (dupes.duplicateCount > 0) {
        warnCount++;
        score -= 20;
        findings.push({
          level: "warn",
          title: `Repeated Wording (${dupes.duplicateCount} reviews)`,
          detail: `Similar phrasing found: "${dupes.examples[0]}"`
        });
        nextSteps.push("Check 1-star and 3-star reviews for real delivery & quality details.");
      } else {
        score += 5;
        findings.push({
          level: "ok",
          title: `${reviews.length} Checked Reviews — Unique Wording`,
          detail: totalRatingsCount > reviews.length
            ? `${totalRatingsCount} total ratings listed on page.`
            : "No duplicated 6-word review phrasing detected."
        });
      }

      if (burst.maxSameDay >= 4) {
        warnCount++;
        score -= 15;
        findings.push({
          level: "warn",
          title: `Review Spike (${burst.maxSameDay} on ${burst.burstDay})`,
          detail: "Many reviews on a single day can indicate bulk imports."
        });
      }
    } else if (totalRatingsCount > 0) {
      findings.push({
        level: "info",
        title: `${totalRatingsCount} Total Ratings Listed`,
        detail: "Scroll down to the review section and click Re-scan to inspect review text."
      });
    }

    // 3. AI-Content Style Signals
    const combinedText = [
      snapshot.title || "",
      snapshot.textExcerpt || "",
      ...reviews.map((r) => r.text)
    ].join(" ");

    const aiMatches = detectAiStyleCues(combinedText);
    if (aiMatches.length >= 3) {
      warnCount++;
      score -= 12;
      findings.push({
        level: "warn",
        title: `Heavy Promotional / AI Phrasing (${aiMatches.length} cues)`,
        detail: `Phrases like "${aiMatches.slice(0, 3).join('", "')}". Request real product video.`
      });
      nextSteps.push("Ask for an unedited video of the physical product.");
    } else if (aiMatches.length >= 1) {
      findings.push({
        level: "info",
        title: `Mild Template Phrasing (${aiMatches.length} cue${aiMatches.length > 1 ? "s" : ""})`,
        detail: `Found "${aiMatches.join('", "')}".`
      });
    }

    // 4. Image Signals
    if (!isQuickQuery && !isSocialStore) {
      if ((snapshot.reviewImgCount || 0) === 0 && (snapshot.images?.length || 0) > 0) {
        findings.push({
          level: "info",
          title: "No Buyer Photos Loaded",
          detail: "Use Lens Check in the Photos drawer to check if images appear elsewhere."
        });
      } else if ((snapshot.reviewImgCount || 0) > 0) {
        score += 8;
        findings.push({
          level: "ok",
          title: `${snapshot.reviewImgCount} Buyer Photo(s) Found`,
          detail: "Real buyer photos are present on this listing."
        });
      }
    }

    // 5. Verified Registry Bonus, Community Shopper Feedback & AI Signals
    if (options.verifiedSeller) {
      score += 15;
    }
    // Require >= 3 independent community reviews before altering score (prevents single-account review abuse)
    if (options.communityStats && options.communityStats.count >= 3) {
      const { count, avgRating } = options.communityStats;
      if (avgRating <= 2.4) {
        warnCount++;
        score -= 15;
        findings.unshift({
          level: "warn",
          title: `Community Warning (${avgRating}/5 from ${count} shoppers)`,
          detail: "Multiple TrustLens users reported negative delivery or quality experiences with this seller."
        });
      } else if (avgRating >= 4.0) {
        score += 8;
        findings.unshift({
          level: "ok",
          title: `Positive Community Rating (${avgRating}/5 from ${count} shoppers)`,
          detail: "Verified TrustLens shoppers reported positive orders from this seller."
        });
      }
    }
    if (options.webComplaintsFound) {
      warnCount++;
      score -= 15;
    }
    if (options.imageSuspect) {
      warnCount++;
      score -= 12;
    }

    score = Math.max(15, Math.min(98, Math.round(score)));

    let status = "Low Concern";
    if (warnCount >= 1 || score < 60) {
      status = "Needs Verification";
    } else if (infoGaps >= 2 && score < 70) {
      status = "Insufficient Information";
    }

    if (nextSteps.length === 0) {
      nextSteps.push("Save a screenshot of the listing & return policy before ordering.");
    }

    const reviewCountLabel =
      totalRatingsCount > 0 ? String(totalRatingsCount) : String(reviews.length);

    return {
      score,
      status,
      findings,
      nextSteps: Array.from(new Set(nextSteps)).slice(0, 3),
      metrics: {
        reviewCount: reviews.length,
        reviewCountLabel,
        duplicateCount: dupes.duplicateCount,
        aiCueCount: aiMatches.length,
        domainAgeLabel: formatDomainLabel(rdap, seller)
      }
    };
  }

  function formatReportForClipboard(title, target, report, aiRes) {
    const ai = aiRes?.analysis;
    const lines = [
      `TrustLens Report — ${title || target || "Store Check"}`,
      `Trust Score: ${report.score}/100 (${report.status})`,
      target ? `Target: ${target} (${report.metrics.domainAgeLabel})` : null
    ].filter((l) => l !== null);

    if (ai) {
      lines.push("", `Summary: ${ai.headline}`);
      (ai.webPoints || []).forEach((p) => lines.push(`• Web: ${p}`));
      (ai.aiPoints || []).forEach((p) => lines.push(`• AI/Visual: ${p}`));
      (ai.sellerPoints || []).forEach((p) => lines.push(`• Seller: ${p}`));
    }

    lines.push("", "Next Steps:");
    (ai?.nextSteps || report.nextSteps).forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    lines.push("", "Risk signals only — not a guarantee.");
    return lines.join("\n");
  }

  return {
    analyzeSnapshot,
    formatReportForClipboard
  };
})();
