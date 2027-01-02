import {
  json,
  sbRest,
  getAuthenticatedProfile,
  todayPktDate,
  FREE_DAILY_LIMIT
} from "./_lib/supabase.js";

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  try {
    const url = new URL(request.url);

    if (request.method === "GET") {
      const auth = await getAuthenticatedProfile(request, env);
      if (auth.error) return json({ ok: false, code: auth.code, error: auth.error }, auth.status);

      const singleId = url.searchParams.get("id");
      if (singleId) {
        const res = await sbRest(env, "trust_reports", {
          query: `id=eq.${encodeURIComponent(singleId)}&user_id=eq.${encodeURIComponent(auth.user.id)}&select=*`
        });
        const row = Array.isArray(res.data) ? res.data[0] : null;
        if (!row) return json({ ok: false, error: "Report not found." }, 404);
        return json({ ok: true, record: { ...row.report_payload, id: row.id, createdAt: row.created_at } });
      }

      const limit = auth.profile.plan === "premium" ? 50 : 5;
      const res = await sbRest(env, "trust_reports", {
        query: `user_id=eq.${encodeURIComponent(auth.user.id)}&order=created_at.desc&limit=${limit}&select=id,created_at,report_payload`
      });

      const reports = (Array.isArray(res.data) ? res.data : []).map((r) => ({
        ...r.report_payload,
        id: r.id,
        createdAt: r.created_at
      }));
      return json({ ok: true, reports });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const body = await request.json().catch(() => ({}));
    const action = body.action || "save_report";

    if (action === "feedback") {
      let userId = null;
      if (request.headers.get("Authorization")) {
        const auth = await getAuthenticatedProfile(request, env);
        if (!auth.error) userId = auth.user.id;
      }
      await sbRest(env, "user_feedback", {
        method: "POST",
        body: {
          user_id: userId,
          report_id: Number.isInteger(Number(body.reportId)) ? Number(body.reportId) : null,
          helpful: Boolean(body.helpful),
          comment: String(body.comment || "").slice(0, 300)
        }
      });
      return json({ ok: true });
    }

    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) return json({ ok: false, code: auth.code, error: auth.error }, auth.status);

    const { user, profile } = auth;
    if (profile.plan !== "premium" && (profile.daily_scans_used || 0) >= FREE_DAILY_LIMIT) {
      return json(
        {
          ok: false,
          code: "LIMIT_REACHED",
          error: `Free daily limit (${FREE_DAILY_LIMIT} scans/day) reached. Upgrade to Premium on the Pricing page.`
        },
        403
      );
    }

    const rec = body.record || {};
    const rep = rec.report || {};

    // Upsert website
    const domain = rec.domain || "unknown";
    const siteUp = await sbRest(env, "websites", {
      method: "POST",
      query: "on_conflict=domain",
      prefer: "resolution=merge-duplicates,return=representation",
      body: {
        domain,
        is_https: Boolean(rec.siteData?.isHttps),
        registered_at: rec.siteData?.registeredAt ? String(rec.siteData.registeredAt).slice(0, 10) : null,
        domain_age_days: rec.siteData?.domainAgeDays ?? null,
        safe_browsing_flagged: Boolean(rec.siteData?.safeBrowsingFlagged)
      }
    });
    const websiteId = Array.isArray(siteUp.data) ? siteUp.data[0]?.id : null;

    // Insert product record linked to website
    let productId = null;
    if (websiteId) {
      const prodIns = await sbRest(env, "products", {
        method: "POST",
        prefer: "return=representation",
        body: {
          website_id: websiteId,
          url: rec.url || domain,
          title: String(rec.productTitle || rec.productData?.title || domain).slice(0, 180),
          listed_price: rec.productData?.listedPrice ?? null,
          original_price: rec.productData?.originalPrice ?? null,
          discount_pct: rec.productData?.discountPct ?? null
        }
      });
      productId = Array.isArray(prodIns.data) ? prodIns.data[0]?.id : null;
    }

    // Insert scan
    const scanIns = await sbRest(env, "scans", {
      method: "POST",
      prefer: "return=representation",
      body: {
        user_id: user.id,
        website_id: websiteId,
        product_id: productId,
        input_url: rec.url || domain,
        review_count: rep.stats?.total || 0,
        duration_ms: rep.durationMs || 0
      }
    });
    const scanId = Array.isArray(scanIns.data) ? scanIns.data[0]?.id : null;

    // Persist normalized child tables: reviews, website_signals, review_signals
    if (scanId) {
      const rawReviews = Array.isArray(body.reviews) ? body.reviews.slice(0, 40) : [];
      const cards = Array.isArray(rep.evidenceCards) ? rep.evidenceCards : [];
      const webSigs = cards
        .filter((c) => ["website", "product", "transparency"].includes(c.category))
        .map((c) => ({
          scan_id: scanId,
          rule_code: String(c.ruleCode || "RULE").slice(0, 60),
          category: c.category,
          severity: ["ok", "warn", "danger"].includes(c.severity) ? c.severity : "warn",
          points_delta: Number(c.pointsDelta) || 0,
          title: String(c.title || "").slice(0, 180),
          evidence: String(c.evidence || "").slice(0, 400)
        }));
      const revSigs = cards
        .filter((c) => c.category === "review")
        .map((c) => ({
          scan_id: scanId,
          rule_code: String(c.ruleCode || "REVIEW_RULE").slice(0, 60),
          severity: ["ok", "warn", "danger"].includes(c.severity) ? c.severity : "warn",
          points_delta: Number(c.pointsDelta) || 0,
          title: String(c.title || "").slice(0, 180),
          evidence: String(c.evidence || "").slice(0, 400)
        }));

      await Promise.all([
        rawReviews.length
          ? sbRest(env, "reviews", {
              method: "POST",
              body: rawReviews.map((r) => ({
                scan_id: scanId,
                reviewer_name: r.author ? String(r.author).slice(0, 80) : null,
                rating: r.rating >= 1 && r.rating <= 5 ? Math.round(r.rating) : null,
                review_date: r.date && /^\d{4}-\d{2}-\d{2}/.test(String(r.date)) ? String(r.date).slice(0, 10) : null,
                body: String(r.text || "").slice(0, 800)
              }))
            })
          : Promise.resolve(),
        webSigs.length ? sbRest(env, "website_signals", { method: "POST", body: webSigs }) : Promise.resolve(),
        revSigs.length ? sbRest(env, "review_signals", { method: "POST", body: revSigs }) : Promise.resolve()
      ]);
    }

    // Insert trust_report
    const repIns = await sbRest(env, "trust_reports", {
      method: "POST",
      prefer: "return=representation",
      body: {
        scan_id: scanId,
        user_id: user.id,
        overall_score: rep.overallScore ?? 50,
        caution_band: rep.cautionBand || "Moderate Caution",
        confidence: rep.confidence || "Low",
        website_score: rep.categories?.website ?? 50,
        product_score: rep.categories?.product ?? 50,
        review_score: rep.categories?.review ?? 50,
        transparency_score: rep.categories?.transparency ?? 50,
        report_payload: rec
      }
    });
    const reportId = Array.isArray(repIns.data) ? repIns.data[0]?.id : null;

    // Increment daily_scans_used
    await sbRest(env, "profiles", {
      method: "PATCH",
      query: `id=eq.${encodeURIComponent(user.id)}`,
      body: {
        daily_scans_used: (profile.daily_scans_used || 0) + 1,
        last_scan_date: todayPktDate()
      }
    });

    return json({ ok: true, reportId, scanId }, 201);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
