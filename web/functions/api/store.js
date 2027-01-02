import { json, sbRest, getAuthenticatedProfile } from "./_lib/supabase.js";

export function normalizeStoreTarget(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s.startsWith("@") || s.includes(":")) return s.slice(0, 120);
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.hostname.replace(/^www\./, "").slice(0, 120);
  } catch {
    return s.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].slice(0, 120);
  }
}

/**
 * Unified Store Intelligence & Account Library API (/api/store)
 * - Public GET ?target=<domain|handle|marketplace:seller>:
 *     Returns Certified Seller status + shared community reviews & average rating.
 * - Authenticated GET ?action=library:
 *     Returns the signed-in user's account-bound Saved Website Library.
 * - Authenticated POST:
 *     - action="review": publishes a community review so other shoppers benefit.
 *     - action="library_save": upserts a website into the user's Supabase library.
 *     - action="library_remove": removes a website from the user's Supabase library.
 */
export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  try {
    const url = new URL(request.url);

    if (request.method === "GET") {
      const action = url.searchParams.get("action") || "lookup";

      if (action === "library") {
        const auth = await getAuthenticatedProfile(request, env);
        if (auth.error) return json({ ok: false, code: auth.code, error: auth.error }, auth.status);

        const libRes = await sbRest(env, "saved_websites", {
          query: `user_id=eq.${encodeURIComponent(auth.user.id)}&order=created_at.desc&limit=100&select=*`
        });
        const items = (Array.isArray(libRes.data) ? libRes.data : []).map((row) => ({
          id: row.id,
          key: row.store_key,
          label: row.label,
          domain: row.domain || "",
          url: row.url || "",
          score: row.score ?? 50,
          status: row.status || "Needs Verification",
          savedAt: String(row.created_at || "").slice(0, 10)
        }));
        return json({ ok: true, items });
      }

      const key = normalizeStoreTarget(url.searchParams.get("target"));
      if (!key) return json({ ok: true, target: "", verifiedSeller: null, reviews: [], communityStats: { count: 0, avgRating: null } });

      const [sellerRes, revRes] = await Promise.all([
        key.includes(".")
          ? sbRest(env, "verified_sellers", {
              query: `domain=eq.${encodeURIComponent(key)}&status=eq.approved&order=created_at.desc&limit=1&select=store_name,domain,tier,guarantee_pledge,expires_at`
            })
          : Promise.resolve({ ok: true, data: [] }),
        sbRest(env, "store_reviews", {
          query: `store_key=eq.${encodeURIComponent(key)}&order=created_at.desc&limit=25&select=id,author_name,rating,comment,created_at`
        })
      ]);

      const cs = Array.isArray(sellerRes.data) ? sellerRes.data[0] : null;
      const activeCert =
        cs && (!cs.expires_at || Date.parse(cs.expires_at) >= Date.now())
          ? {
              storeName: cs.store_name,
              tier: cs.tier,
              badgeDate: cs.tier === "guaranteed_2x" || cs.guarantee_pledge ? "2× Protected" : "Verified"
            }
          : null;

      const rawReviews = Array.isArray(revRes.data) ? revRes.data : [];
      const reviews = rawReviews.map((r) => ({
        id: r.id,
        author: r.author_name,
        rating: r.rating,
        comment: r.comment,
        createdAt: String(r.created_at || "").slice(0, 10)
      }));

      const count = reviews.length;
      const avgRating = count
        ? Number((reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / count).toFixed(2))
        : null;

      return json({
        ok: true,
        target: key,
        verifiedSeller: activeCert,
        reviews,
        communityStats: { count, avgRating }
      });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const auth = await getAuthenticatedProfile(request, env);
    if (auth.error) return json({ ok: false, code: auth.code, error: auth.error }, auth.status);
    const { user, profile } = auth;

    const body = await request.json().catch(() => ({}));
    const action = body.action || "review";

    // 1. Publish a shared community store review
    if (action === "review") {
      const storeKey = normalizeStoreTarget(body.target);
      const rating = Math.min(5, Math.max(1, Math.round(Number(body.rating) || 5)));
      const comment = String(body.comment || "").trim().slice(0, 280);

      if (!storeKey || comment.length < 3) {
        return json({ ok: false, error: "Please enter a short review (at least 3 characters)." }, 400);
      }

      const authorName =
        (profile.full_name || "").trim() ||
        (profile.email || "Verified Shopper").split("@")[0];

      const ins = await sbRest(env, "store_reviews", {
        method: "POST",
        query: "on_conflict=user_id,store_key",
        prefer: "resolution=merge-duplicates,return=representation",
        body: {
          user_id: user.id,
          store_key: storeKey,
          domain: storeKey.includes(".") ? storeKey : null,
          author_name: authorName.slice(0, 60),
          rating,
          comment
        }
      });

      if (!ins.ok) {
        return json({ ok: false, error: ins.data?.message || "Could not save community review." }, 500);
      }

      const saved = Array.isArray(ins.data) ? ins.data[0] : ins.data;
      return json(
        {
          ok: true,
          entry: {
            id: saved?.id,
            author: authorName,
            rating,
            comment,
            createdAt: String(saved?.created_at || new Date().toISOString()).slice(0, 10)
          }
        },
        201
      );
    }

    // 2. Save / upsert a website to the user's account-bound library
    if (action === "library_save") {
      const storeKey = normalizeStoreTarget(body.key || body.domain || body.url);
      if (!storeKey) return json({ ok: false, error: "Valid store domain or key is required." }, 400);

      const label = String(body.label || storeKey).trim().slice(0, 120);
      const domain = String(body.domain || (storeKey.includes(".") ? storeKey : "")).trim().slice(0, 120);
      const targetUrl = String(body.url || "").trim().slice(0, 400);
      const score = Number.isFinite(Number(body.score))
        ? Math.max(0, Math.min(100, Math.round(Number(body.score))))
        : 50;
      const status = String(body.status || "Saved").trim().slice(0, 40);

      const up = await sbRest(env, "saved_websites", {
        method: "POST",
        query: "on_conflict=user_id,store_key",
        prefer: "resolution=merge-duplicates,return=representation",
        body: {
          user_id: user.id,
          store_key: storeKey,
          label,
          domain,
          url: targetUrl,
          score,
          status
        }
      });

      if (!up.ok) {
        return json({ ok: false, error: up.data?.message || "Could not save store to account library." }, 500);
      }

      const row = Array.isArray(up.data) ? up.data[0] : up.data;
      return json(
        {
          ok: true,
          item: {
            id: row?.id,
            key: storeKey,
            label,
            domain,
            url: targetUrl,
            score,
            status,
            savedAt: String(row?.created_at || new Date().toISOString()).slice(0, 10)
          }
        },
        201
      );
    }

    // 3. Remove a website from the user's account-bound library
    if (action === "library_remove") {
      const storeKey = normalizeStoreTarget(body.key);
      if (!storeKey) return json({ ok: false, error: "Missing store key." }, 400);

      await sbRest(env, "saved_websites", {
        method: "DELETE",
        query: `user_id=eq.${encodeURIComponent(user.id)}&store_key=eq.${encodeURIComponent(storeKey)}`
      });

      return json({ ok: true, removedKey: storeKey });
    }

    return json({ ok: false, error: "Unknown store action." }, 400);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
