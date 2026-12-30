import { json, sbRest, getAuthenticatedProfile } from "./_lib/supabase.js";

function normalizeDomain(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  try {
    if (request.method === "GET") {
      const url = new URL(request.url);
      const domain = normalizeDomain(url.searchParams.get("domain"));

      if (domain) {
        const res = await sbRest(env, "verified_sellers", {
          query: `domain=eq.${encodeURIComponent(domain)}&status=eq.approved&order=created_at.desc&limit=1&select=id,store_name,domain,tier,guarantee_pledge,expires_at`
        });
        const seller = Array.isArray(res.data) ? res.data[0] || null : null;
        return json({ ok: true, certifiedSeller: seller });
      }

      const res = await sbRest(env, "verified_sellers", {
        query: "status=eq.approved&order=created_at.desc&limit=24&select=id,store_name,domain,tier,guarantee_pledge,expires_at"
      });
      return json({ ok: true, sellers: Array.isArray(res.data) ? res.data : [] });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const body = await request.json().catch(() => ({}));
    const storeName = String(body.storeName || "").trim();
    const domain = normalizeDomain(body.domain);
    const contactEmail = String(body.contactEmail || "").trim();
    const businessAddress = String(body.businessAddress || "").trim();
    const tier = body.tier === "guaranteed_2x" ? "guaranteed_2x" : "verified";
    const paymentMethod = String(body.paymentMethod || "JazzCash").trim();
    const transactionId = String(body.transactionId || "").trim();
    const guaranteePledge = Boolean(body.guaranteePledge);

    if (!storeName || !domain || !contactEmail || !businessAddress || !transactionId) {
      return json({ ok: false, error: "Please fill in store name, domain, email, address, and transaction ID." }, 400);
    }

    if (tier === "guaranteed_2x" && !guaranteePledge) {
      return json({ ok: false, error: "Please accept the 2x Money-Back Authenticity Pledge for the Guaranteed tier." }, 400);
    }

    let userId = null;
    if (request.headers.get("Authorization")) {
      const auth = await getAuthenticatedProfile(request, env);
      if (!auth.error) userId = auth.user.id;
    }

    const amountPkr = tier === "guaranteed_2x" ? 3000 : 1500;
    const ins = await sbRest(env, "verified_sellers", {
      method: "POST",
      prefer: "return=representation",
      body: {
        user_id: userId,
        store_name: storeName.slice(0, 120),
        domain,
        contact_email: contactEmail.slice(0, 140),
        business_address: businessAddress.slice(0, 240),
        tier,
        amount_pkr: amountPkr,
        payment_method: paymentMethod.slice(0, 40),
        transaction_id: transactionId.slice(0, 80),
        guarantee_pledge: guaranteePledge,
        status: "pending"
      }
    });

    if (!ins.ok) {
      return json({ ok: false, error: ins.data?.message || "Could not submit seller audit application." }, 500);
    }

    return json({
      ok: true,
      message: `Application submitted for ${storeName} (${domain}). Our team reviews Seller Audits within 24 hours.`
    }, 201);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
