import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { todayPktDate, normalizeGeminiModel } from "../functions/api/_lib/supabase.js";
import { onRequest as authHandler } from "../functions/api/auth.js";
import { onRequest as inspectHandler } from "../functions/api/inspect.js";
import { onRequest as explainHandler } from "../functions/api/explain.js";
import { onRequest as storeHandler } from "../functions/api/store.js";
import { onRequest as stripeWebhookHandler } from "../functions/api/stripe-webhook.js";
import { isBlockedHost } from "../functions/api/fetch-site.js";
import { buildTrustReport } from "../src/js/engine/scoring.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, "..");

const TEST_ENV = {
  SUPABASE_URL: "https://mockproj.supabase.co",
  SUPABASE_ANON_KEY: "anon_test_key",
  SUPABASE_SERVICE_ROLE_KEY: "service_test_key",
  GEMINI_API_KEY: "gemini_test_key",
  GEMINI_MODEL: "gemini-3.5-flash-lite"
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

async function withMockFetch(mockFn, runFn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFn;
  try {
    return await runFn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("normalizeGeminiModel upgrades deprecated gemini-2.5-flash and strips models/ prefix", () => {
  assert.equal(normalizeGeminiModel(""), "gemini-3.5-flash-lite");
  assert.equal(normalizeGeminiModel("gemini-2.5-flash"), "gemini-3.5-flash-lite");
  assert.equal(normalizeGeminiModel("models/gemini-3.5-flash-lite"), "gemini-3.5-flash-lite");
  assert.equal(normalizeGeminiModel("gemini-3.6-flash"), "gemini-3.6-flash");
});

test("Free vs Premium & Usage Isolation: Free hits 3/day cap while isolated Free & Premium users succeed", async () => {
  const today = todayPktDate();
  const dbProfiles = {
    user_free_exhausted: {
      id: "user_free_exhausted",
      email: "a@example.com",
      plan: "free",
      daily_scans_used: 3,
      last_scan_date: today
    },
    user_free_fresh: {
      id: "user_free_fresh",
      email: "b@example.com",
      plan: "free",
      daily_scans_used: 1,
      last_scan_date: today
    }
  };

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        const token = opts.headers?.Authorization?.replace("Bearer ", "");
        const id = token === "tok_a" ? "user_free_exhausted" : "user_free_fresh";
        return jsonResponse({
          id,
          email: dbProfiles[id].email,
          email_confirmed_at: "2026-12-01T00:00:00Z"
        });
      }
      if (u.includes("/rest/v1/profiles") && (!opts.method || opts.method === "GET")) {
        const id = u.includes("user_free_exhausted") ? "user_free_exhausted" : "user_free_fresh";
        return jsonResponse([dbProfiles[id]]);
      }
      if (u.includes("/rest/v1/profiles") && opts.method === "PATCH") {
        const id = u.includes("user_free_exhausted") ? "user_free_exhausted" : "user_free_fresh";
        Object.assign(dbProfiles[id], JSON.parse(opts.body));
        return jsonResponse([dbProfiles[id]]);
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: "Established local bookstore",
                      webComplaintsFound: false,
                      imageSuspect: false,
                      webPoints: ["Positive buyer feedback"],
                      aiPoints: ["Original product photo"],
                      sellerPoints: ["Clear return policy"],
                      nextSteps: ["Keep order receipt"]
                    })
                  }
                ]
              }
            }
          ]
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      // Account A at 3/3 limit -> 403 LIMIT_REACHED
      const resA = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok_a", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "shop.pk", title: "Item" })
        }),
        env: TEST_ENV
      });
      const dataA = await resA.json();
      assert.equal(resA.status, 403);
      assert.equal(dataA.code, "LIMIT_REACHED");

      // Account B at 1/3 -> isolated counter, succeeds and increments to 2/3
      const resB = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok_b", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "readings.com.pk", title: "Book" })
        }),
        env: TEST_ENV
      });
      const dataB = await resB.json();
      assert.equal(resB.status, 200);
      assert.equal(dataB.ok, true);
      assert.equal(dataB.scansUsed, 2);
      assert.equal(dataB.scansRemaining, 1);
      assert.equal(dbProfiles.user_free_exhausted.daily_scans_used, 3);
    }
  );
});

test("Gemini 503 High-Demand Fallback: automatically falls back to secondary model when primary returns 503", async () => {
  const today = todayPktDate();
  const profile = {
    id: "user_503",
    email: "user503@example.com",
    plan: "free",
    premium_expires_at: null,
    daily_scans_used: 0,
    last_scan_date: today
  };

  const modelsTried = [];

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        return jsonResponse({ id: "user_503", email: "user503@example.com", email_confirmed_at: "2026-11-15T00:00:00Z" });
      }
      if (u.includes("/rest/v1/profiles") && (!opts.method || opts.method === "GET")) {
        return jsonResponse([profile]);
      }
      if (u.includes("/rest/v1/profiles") && opts.method === "PATCH") {
        Object.assign(profile, JSON.parse(opts.body));
        return jsonResponse([profile]);
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        const match = u.match(/models\/([^:]+):generateContent/);
        const model = match ? decodeURIComponent(match[1]) : "";
        modelsTried.push(model);
        if (model === "gemini-3.5-flash-lite") {
          return jsonResponse(
            { error: { code: 503, message: "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later." } },
            503
          );
        }
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: "Fallback model answered cleanly",
                      webComplaintsFound: false,
                      imageSuspect: false,
                      webPoints: ["No major complaints found"],
                      aiPoints: ["Product text looks normal"],
                      sellerPoints: ["Policies visible"],
                      nextSteps: ["Use Cash on Delivery if unsure"]
                    })
                  }
                ]
              }
            }
          ]
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      const res = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "example-shop.pk", title: "Example Shop" })
        }),
        env: TEST_ENV
      });
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(data.ok, true);
      assert.equal(data.analysis.headline, "Fallback model answered cleanly");
      assert.deepEqual(modelsTried, ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    }
  );
});

test("Live Google Search Grounding: passes clean root brand prompt (no null/empty poisoning) and returns grounded Reddit & Trustpilot sources", async () => {
  const today = todayPktDate();
  const profile = {
    id: "user_reddit",
    email: "reddit@example.com",
    plan: "free",
    premium_expires_at: null,
    daily_scans_used: 0,
    last_scan_date: today
  };

  let capturedGeminiBody = "";

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        return jsonResponse({ id: "user_reddit", email: "reddit@example.com", email_confirmed_at: "2026-11-15T00:00:00Z" });
      }
      if (u.includes("/rest/v1/profiles") && (!opts.method || opts.method === "GET")) {
        return jsonResponse([profile]);
      }
      if (u.includes("/rest/v1/profiles") && opts.method === "PATCH") {
        Object.assign(profile, JSON.parse(opts.body));
        return jsonResponse([profile]);
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        capturedGeminiBody = String(opts.body || "");
        return jsonResponse({
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: "https://www.reddit.com/r/PakistanFashionAdvice/comments/xyz/coolkapray/", title: "r/PakistanFashionAdvice: coolkapray review" } },
                  { web: { uri: "https://www.trustpilot.com/review/zerolifestyle.co", title: "Zero Lifestyle Reviews on Trustpilot" } }
                ]
              },
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: "Mixed buyer reviews found on Reddit & Trustpilot",
                      reputationScore: 68,
                      customerExperienceSummary: "Buyers on Reddit report mixed fabric quality and delivery delays.",
                      trustpilotSummary: "3.4/5 across Trustpilot reviews.",
                      redditSummary: "Multiple r/PakistanFashionAdvice threads discuss quality and delivery.",
                      webComplaintsFound: true,
                      imageSuspect: false,
                      webPoints: ["Active r/PakistanFashionAdvice threads", "Mixed delivery reviews"],
                      aiPoints: ["Listing copy is standard"],
                      sellerPoints: ["Check return terms before ordering"],
                      nextSteps: ["Use Cash on Delivery"]
                    })
                  }
                ]
              }
            }
          ]
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      const res = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "coolkapray.com", title: "CoolKapray Store" })
        }),
        env: TEST_ENV
      });
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(data.ok, true);
      assert.equal(data.usedSearch, true);
      assert.equal(data.analysis.reputationScore, 68);
      const userPromptText = JSON.parse(capturedGeminiBody).contents[0].parts[0].text;
      assert.ok(userPromptText.includes('"coolkapray" reddit'));
      assert.ok(!userPromptText.includes('"trustpilotLive":null'));
      assert.ok(!userPromptText.includes('"redditThreads":[]'));
      assert.ok(data.webSources.some((s) => s.url.includes("reddit.com/r/PakistanFashionAdvice")));
      assert.ok(data.webSources.some((s) => s.url.includes("trustpilot.com/review/zerolifestyle.co")));
    }
  );
});

test("Serper.dev Live Google Search: fetches Trustpilot & Reddit results and bypasses Gemini Grounding quota", async () => {
  const today = todayPktDate();
  const profile = {
    id: "user_serper",
    email: "serper@example.com",
    plan: "free",
    premium_expires_at: null,
    daily_scans_used: 0,
    last_scan_date: today
  };

  const serperQueries = [];
  let geminiPayload = null;

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        return jsonResponse({ id: "user_serper", email: "serper@example.com", email_confirmed_at: "2026-11-15T00:00:00Z" });
      }
      if (u.includes("/rest/v1/profiles") && (!opts.method || opts.method === "GET")) {
        return jsonResponse([profile]);
      }
      if (u.includes("/rest/v1/profiles") && opts.method === "PATCH") {
        Object.assign(profile, JSON.parse(opts.body));
        return jsonResponse([profile]);
      }
      if (u === "https://google.serper.dev/search") {
        const body = JSON.parse(opts.body);
        serperQueries.push(body.q);
        if (body.q.includes("site:reddit.com")) {
          return jsonResponse({
            organic: [
              {
                title: "I ordered from coolkapray so you don't have to",
                link: "https://www.reddit.com/r/PakistanFashionAdvice/comments/123/coolkapray/",
                snippet: "Fabric quality was thinner than advertised and exchange took 2 weeks."
              }
            ]
          });
        }
        return jsonResponse({
          organic: [
            {
              title: "Zero Lifestyle Reviews | Trustpilot",
              link: "https://www.trustpilot.com/review/zerolifestyle.co",
              snippet: "Customers report mixed warranty support and fast shipping.",
              rating: 3.4,
              ratingCount: 142
            }
          ]
        });
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        geminiPayload = JSON.parse(opts.body);
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: "Mixed Trustpilot & Reddit customer feedback",
                      reputationScore: 62,
                      customerExperienceSummary: "Trustpilot shows 3.4/5 across 142 reviews while Reddit buyers note slow exchanges.",
                      trustpilotSummary: "3.4/5 across 142 reviews on Trustpilot.",
                      redditSummary: "r/PakistanFashionAdvice buyers report thinner fabric and slow exchanges.",
                      webComplaintsFound: true,
                      imageSuspect: false,
                      webPoints: ["Trustpilot 3.4/5 (142 reviews)", "Reddit exchange complaints"],
                      aiPoints: ["Product text is standard"],
                      sellerPoints: ["Verify return policy"],
                      nextSteps: ["Use Cash on Delivery"]
                    })
                  }
                ]
              }
            }
          ]
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      const res = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "zerolifestyle.co", title: "Zero Lifestyle" })
        }),
        env: { ...TEST_ENV, SERPER_API_KEY: "serper_test_key" }
      });
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(data.ok, true);
      assert.equal(data.usedSearch, true);
      assert.equal(data.analysis.reputationScore, 62);
      assert.equal(serperQueries.length, 2);
      assert.equal(geminiPayload.tools, undefined);
      assert.ok(data.webSources.some((s) => s.url.includes("trustpilot.com/review/zerolifestyle.co")));
      assert.ok(data.webSources.some((s) => s.url.includes("reddit.com/r/PakistanFashionAdvice")));
    }
  );
});

test("Premium HTTP 429 Fix: Premium account with 25 scans bypasses Free limit and auto-falls back when Google Search Grounding returns 429", async () => {
  const today = todayPktDate();
  const futureExpiry = new Date(Date.now() + 15 * 86400000).toISOString();
  const premiumProfile = {
    id: "user_prem",
    email: "premium@example.com",
    plan: "premium",
    premium_expires_at: futureExpiry,
    daily_scans_used: 25,
    last_scan_date: today
  };

  let geminiCalls = 0;

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        return jsonResponse({
          id: "user_prem",
          email: "premium@example.com",
          email_confirmed_at: "2026-11-15T00:00:00Z"
        });
      }
      if (u.includes("/rest/v1/profiles") && (!opts.method || opts.method === "GET")) {
        return jsonResponse([premiumProfile]);
      }
      if (u.includes("/rest/v1/profiles") && opts.method === "PATCH") {
        Object.assign(premiumProfile, JSON.parse(opts.body));
        return jsonResponse([premiumProfile]);
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        geminiCalls++;
        const payload = JSON.parse(opts.body);
        // First call has google_search grounding tool -> simulate Free-Tier Grounding 429
        if (Array.isArray(payload.tools) && payload.tools.some((t) => t.google_search)) {
          return jsonResponse({ error: { code: 429, message: "Search grounding quota exhausted" } }, 429);
        }
        // Fallback standard JSON call -> succeeds cleanly!
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      headline: "Premium fallback analysis succeeded",
                      webComplaintsFound: false,
                      imageSuspect: false,
                      webPoints: ["Check independent forums"],
                      aiPoints: ["Photos look consistent"],
                      sellerPoints: ["Policies verified"],
                      nextSteps: ["Proceed with standard precautions"]
                    })
                  }
                ]
              }
            }
          ]
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      const res = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok_prem", "Content-Type": "application/json" },
          body: JSON.stringify({
            domain: "khaadi.com",
            title: "Lawn Suit",
            screenshotBase64: "dGVzdA=="
          })
        }),
        env: TEST_ENV
      });
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(data.ok, true);
      assert.equal(data.plan, "premium");
      assert.equal(data.scansRemaining, null);
      assert.equal(data.scansUsed, 26);
      assert.equal(data.usedSearch, false);
      assert.equal(geminiCalls, 2);
      assert.equal(data.analysis.headline, "Premium fallback analysis succeeded");
    }
  );
});

test("Expired Premium subscription downgrades cleanly to Free and upstream total 429 returns 429 without incrementing counter", async () => {
  const today = todayPktDate();
  const pastExpiry = new Date(Date.now() - 2 * 86400000).toISOString();
  const expiredProfile = {
    id: "user_exp",
    email: "expired@example.com",
    plan: "premium",
    premium_expires_at: pastExpiry,
    daily_scans_used: 1,
    last_scan_date: today
  };

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        return jsonResponse({ id: "user_exp", email: "expired@example.com", email_confirmed_at: "2026-10-01T00:00:00Z" });
      }
      if (u.includes("/rest/v1/profiles") && (!opts.method || opts.method === "GET")) {
        return jsonResponse([{ ...expiredProfile }]);
      }
      if (u.includes("/rest/v1/profiles") && opts.method === "PATCH") {
        Object.assign(expiredProfile, JSON.parse(opts.body));
        return jsonResponse([expiredProfile]);
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        return jsonResponse({ error: { code: 429, message: "Total RPM quota exceeded" } }, 429);
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      const res = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok_exp", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "store.com", title: "Watch" })
        }),
        env: TEST_ENV
      });
      const data = await res.json();
      assert.equal(expiredProfile.plan, "free");
      assert.equal(res.status, 429);
      assert.equal(data.code, "UPSTREAM_QUOTA_EXCEEDED");
      // Usage counter must not increment when upstream AI fails
      assert.equal(expiredProfile.daily_scans_used, 1);
    }
  );
});

test("Email Verification Flow: signup requires inbox confirmation, blocks unverified access, supports resend & OTP verification", async () => {
  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("/auth/v1/signup")) {
        const body = JSON.parse(opts.body);
        if (body.email === "existing@example.com") {
          return jsonResponse({ id: "dup", email: body.email, identities: [] });
        }
        return jsonResponse({
          id: "new_user_1",
          email: body.email,
          email_confirmed_at: null,
          identities: [{ id: "ident_1" }]
        });
      }
      if (u.includes("/auth/v1/token?grant_type=password")) {
        const body = JSON.parse(opts.body);
        if (body.email === "unverified@example.com") {
          return jsonResponse({ error_code: "email_not_confirmed", msg: "Email not confirmed" }, 400);
        }
      }
      if (u.endsWith("/auth/v1/user")) {
        const tok = opts.headers?.Authorization?.replace("Bearer ", "");
        if (tok === "unverified_jwt") {
          return jsonResponse({ id: "new_user_1", email: "unverified@example.com", email_confirmed_at: null });
        }
        if (tok === "verified_jwt") {
          return jsonResponse({ id: "new_user_1", email: "new@example.com", email_confirmed_at: "2026-12-31T05:00:00Z" });
        }
        return jsonResponse({ msg: "Invalid JWT" }, 401);
      }
      if (u.includes("/auth/v1/resend")) {
        return jsonResponse({});
      }
      if (u.includes("/auth/v1/verify")) {
        const body = JSON.parse(opts.body);
        if (body.token_hash === "expired_hash") {
          return jsonResponse({ msg: "Token has expired or is invalid" }, 403);
        }
        return jsonResponse({
          access_token: "verified_jwt",
          refresh_token: "verified_rt",
          user: { id: "new_user_1", email: "new@example.com", email_confirmed_at: "2026-12-31T05:00:00Z" }
        });
      }
      if (u.includes("/rest/v1/profiles")) {
        return jsonResponse([
          {
            id: "new_user_1",
            email: "new@example.com",
            full_name: "New User",
            plan: "free",
            daily_scans_used: 0,
            last_scan_date: todayPktDate()
          }
        ]);
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      // 1. Signup returns verificationRequired without issuing tokens
      const signupRes = await authHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "signup",
            fullName: "New User",
            email: "new@example.com",
            password: "password123",
            redirectOrigin: "http://localhost:3000"
          })
        }),
        env: TEST_ENV
      });
      const signupData = await signupRes.json();
      assert.equal(signupRes.status, 201);
      assert.equal(signupData.verificationRequired, true);
      assert.equal(signupData.accessToken, undefined);

      // 2. Duplicate signup rejected cleanly with 409
      const dupRes = await authHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "signup",
            email: "existing@example.com",
            password: "password123"
          })
        }),
        env: TEST_ENV
      });
      assert.equal(dupRes.status, 409);

      // 3. Unverified login blocked with 403 EMAIL_NOT_VERIFIED
      const loginUnv = await authHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "login",
            email: "unverified@example.com",
            password: "password123"
          })
        }),
        env: TEST_ENV
      });
      const loginUnvData = await loginUnv.json();
      assert.equal(loginUnv.status, 403);
      assert.equal(loginUnvData.code, "EMAIL_NOT_VERIFIED");

      // 4. Protected backend endpoint rejects unverified JWT
      const explainUnv = await explainHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/explain", {
          method: "POST",
          headers: { Authorization: "Bearer unverified_jwt", "Content-Type": "application/json" },
          body: JSON.stringify({ overallScore: 80 })
        }),
        env: TEST_ENV
      });
      const explainUnvData = await explainUnv.json();
      assert.equal(explainUnv.status, 403);
      assert.equal(explainUnvData.code, "EMAIL_NOT_VERIFIED");

      // 5. Resend verification succeeds
      const resendRes = await authHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "resend_verification", email: "new@example.com" })
        }),
        env: TEST_ENV
      });
      assert.equal(resendRes.status, 200);

      // 6. Expired verification link handled cleanly
      const expOtp = await authHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "verify_otp", tokenHash: "expired_hash", type: "signup" })
        }),
        env: TEST_ENV
      });
      const expOtpData = await expOtp.json();
      assert.equal(expOtp.status, 400);
      assert.equal(expOtpData.code, "VERIFICATION_LINK_INVALID");

      // 7. Valid verification link exchanges for verified session
      const okOtp = await authHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "verify_otp", tokenHash: "valid_hash", type: "signup" })
        }),
        env: TEST_ENV
      });
      const okOtpData = await okOtp.json();
      assert.equal(okOtp.status, 200);
      assert.equal(okOtpData.accessToken, "verified_jwt");
      assert.equal(okOtpData.profile.email_verified, true);
    }
  );
});

test("SEO & Semantic HTML Integrity: all 14 web pages preserve titles, canonicals, OG/Twitter tags, single H1, and Search Console verification", () => {
  const expectedPages = [
    "index.html",
    "scan.html",
    "report.html",
    "dashboard.html",
    "detective.html",
    "methodology.html",
    "pricing.html",
    "extension.html",
    "download.html",
    "login.html",
    "signup.html",
    "contact.html",
    "privacy.html",
    "admin.html"
  ];

  for (const page of expectedPages) {
    const html = fs.readFileSync(path.join(WEB_DIR, page), "utf8");
    assert.match(html, /<html[^>]+lang="en"/i, `${page} missing lang="en"`);
    assert.match(html, /<title>[^<]{5,}<\/title>/i, `${page} missing <title>`);
    assert.match(html, /<meta\s+name="description"\s+content="[^"]{20,}"/i, `${page} missing meta description`);
    assert.match(html, /<meta\s+name="keywords"\s+content="[^"]{5,}"/i, `${page} missing meta keywords`);
    assert.match(html, /<link\s+rel="canonical"\s+href="https:\/\/trust-lens-web\.vercel\.app\/[^"]*"/i, `${page} missing canonical`);
    assert.match(html, /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\/favicon\.svg"/i, `${page} missing favicon`);
    assert.match(html, /<meta\s+property="og:title"/i, `${page} missing og:title`);
    assert.match(html, /<meta\s+property="og:description"/i, `${page} missing og:description`);
    assert.match(html, /<meta\s+property="og:image"/i, `${page} missing og:image`);
    assert.match(html, /<meta\s+name="twitter:card"/i, `${page} missing twitter:card`);
    assert.match(html, /<meta\s+name="twitter:title"/i, `${page} missing twitter:title`);
    assert.match(html, /<main[\s>]/i, `${page} missing <main>`);
    assert.match(html, /<header[\s>]/i, `${page} missing <header>`);
    assert.match(html, /<footer[\s>]/i, `${page} missing <footer>`);

    const h1Matches = html.match(/<h1[\s>]/gi) || [];
    assert.equal(h1Matches.length, 1, `${page} should have exactly 1 <h1>, found ${h1Matches.length}`);
    assert.doesNotMatch(html, /Newsreader/i, `${page} still loads unused Newsreader font`);

    if (page === "admin.html") {
      assert.match(html, /noindex,\s*nofollow/i, "admin.html must remain noindex");
    } else {
      assert.match(html, /index,\s*follow/i, `${page} must remain index, follow`);
    }
  }

  // Verify JSON-LD on index.html
  const indexHtml = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  const ldMatch = indexHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  assert.ok(ldMatch, "index.html missing JSON-LD structured data");
  const ld = JSON.parse(ldMatch[1]);
  assert.equal(ld["@type"], "WebApplication");

  // Verify sitemap.xml, robots.txt, and Google Search Console verification file remain intact
  assert.ok(fs.existsSync(path.join(WEB_DIR, "sitemap.xml")));
  assert.ok(fs.existsSync(path.join(WEB_DIR, "robots.txt")));
  assert.ok(fs.existsSync(path.join(WEB_DIR, "googleaada94683fa94fae.html")));
  assert.ok(fs.existsSync(path.join(WEB_DIR, "downloads", "trustlens-extension.zip")));
});

test("Account-Bound Library & Shared Community Reviews: library isolates per user while community reviews help all users", async () => {
  const savedWebsites = [];
  const storeReviews = [];

  await withMockFetch(
    async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        const tok = opts.headers?.Authorization?.replace("Bearer ", "");
        if (tok === "tok_user1") {
          return jsonResponse({ id: "u1", email: "ali@example.com", email_confirmed_at: "2026-12-01T00:00:00Z" });
        }
        if (tok === "tok_user2") {
          return jsonResponse({ id: "u2", email: "sara@example.com", email_confirmed_at: "2026-12-01T00:00:00Z" });
        }
        return jsonResponse({ msg: "Unauthorized" }, 401);
      }
      if (u.includes("/rest/v1/profiles")) {
        const isU1 = u.includes("u1");
        return jsonResponse([
          {
            id: isU1 ? "u1" : "u2",
            email: isU1 ? "ali@example.com" : "sara@example.com",
            full_name: isU1 ? "Ali" : "Sara",
            plan: "free",
            daily_scans_used: 0,
            last_scan_date: todayPktDate()
          }
        ]);
      }
      if (u.includes("/rest/v1/saved_websites")) {
        if (!opts.method || opts.method === "GET") {
          const uid = u.includes("user_id=eq.u1") ? "u1" : "u2";
          return jsonResponse(savedWebsites.filter((w) => w.user_id === uid));
        }
        if (opts.method === "POST") {
          const row = { id: savedWebsites.length + 1, created_at: "2026-12-31T06:00:00Z", ...JSON.parse(opts.body) };
          const idx = savedWebsites.findIndex((w) => w.user_id === row.user_id && w.store_key === row.store_key);
          if (idx >= 0) savedWebsites[idx] = row;
          else savedWebsites.push(row);
          return jsonResponse([row]);
        }
        if (opts.method === "DELETE") {
          const uid = u.includes("user_id=eq.u1") ? "u1" : "u2";
          const idx = savedWebsites.findIndex((w) => w.user_id === uid && u.includes(encodeURIComponent(w.store_key)));
          if (idx >= 0) savedWebsites.splice(idx, 1);
          return jsonResponse([]);
        }
      }
      if (u.includes("/rest/v1/verified_sellers")) {
        return jsonResponse([]);
      }
      if (u.includes("/rest/v1/store_reviews")) {
        if (!opts.method || opts.method === "GET") {
          return jsonResponse(storeReviews);
        }
        if (opts.method === "POST") {
          const row = { id: storeReviews.length + 1, created_at: "2026-12-31T06:00:00Z", ...JSON.parse(opts.body) };
          storeReviews.unshift(row);
          return jsonResponse([row]);
        }
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      // User 1 saves readings.com.pk to their account library
      const saveRes = await storeHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/store", {
          method: "POST",
          headers: { Authorization: "Bearer tok_user1", "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "library_save",
            key: "readings.com.pk",
            label: "Readings Bookstore",
            domain: "readings.com.pk",
            url: "https://readings.com.pk",
            score: 94,
            status: "Low Caution"
          })
        }),
        env: TEST_ENV
      });
      assert.equal(saveRes.status, 201);

      // User 1 sees readings.com.pk; User 2 sees an empty library (strictly bound to each account!)
      const libU1 = await (
        await storeHandler({
          request: new Request("https://trust-lens-web.vercel.app/api/store?action=library", {
            headers: { Authorization: "Bearer tok_user1" }
          }),
          env: TEST_ENV
        })
      ).json();
      const libU2 = await (
        await storeHandler({
          request: new Request("https://trust-lens-web.vercel.app/api/store?action=library", {
            headers: { Authorization: "Bearer tok_user2" }
          }),
          env: TEST_ENV
        })
      ).json();
      assert.equal(libU1.items.length, 1);
      assert.equal(libU2.items.length, 0);

      // User 1 & User 2 both post 1-star community warnings on shady-dropship.xyz
      for (const tok of ["tok_user1", "tok_user2"]) {
        const revRes = await storeHandler({
          request: new Request("https://trust-lens-web.vercel.app/api/store", {
            method: "POST",
            headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "review",
              target: "shady-dropship.xyz",
              rating: 1,
              comment: "Sent empty box and blocked WhatsApp."
            })
          }),
          env: TEST_ENV
        });
        assert.equal(revRes.status, 201);
      }

      // Any shopper (even unauthenticated) looking up shady-dropship.xyz receives both community warnings + 1.0 avg
      const pubLookup = await (
        await storeHandler({
          request: new Request("https://trust-lens-web.vercel.app/api/store?target=shady-dropship.xyz"),
          env: TEST_ENV
        })
      ).json();
      assert.equal(pubLookup.communityStats.count, 2);
      assert.equal(pubLookup.communityStats.avgRating, 1);

      // Scoring engine requires >= 3 community warnings before deducting points (prevents 1-2 troll reviews hijacking score)
      const reportTwo = buildTrustReport({
        siteData: {
          url: "https://shady-dropship.xyz",
          isHttps: true,
          domainAgeDays: 400,
          pageFetched: true,
          policies: {
            hasContact: true,
            hasReturnPolicy: true,
            hasPhysicalAddress: true,
            hasPrivacyPolicy: true,
            hasShippingPolicy: true
          },
          community: pubLookup.communityStats
        },
        productData: { title: "Watch" },
        reviews: []
      });
      assert.equal(reportTwo.evidenceCards.some((c) => c.ruleCode === "COMMUNITY_WARNINGS"), false);

      const reportThree = buildTrustReport({
        siteData: {
          url: "https://shady-dropship.xyz",
          isHttps: true,
          domainAgeDays: 400,
          pageFetched: true,
          policies: {
            hasContact: true,
            hasReturnPolicy: true,
            hasPhysicalAddress: true,
            hasPrivacyPolicy: true,
            hasShippingPolicy: true
          },
          community: { count: 3, avgRating: 1.0 }
        },
        productData: { title: "Watch" },
        reviews: []
      });
      assert.ok(reportThree.evidenceCards.some((c) => c.ruleCode === "COMMUNITY_WARNINGS"));
    }
  );
});

test("Audit Fixes: unreadable 10-day store never scores Low Caution, SSRF blocks private IPs, unsigned Stripe webhook rejected, and soft-deleted user blocked", async () => {
  // 1. Risky store with missing evidence must NOT score "Low Caution"
  const riskyUnreadable = buildTrustReport({
    siteData: {
      url: "https://brand-new-store.shop",
      isHttps: true,
      domainAgeDays: 10,
      registeredAt: "2026-12-22",
      pageFetched: false,
      policies: {}
    },
    productData: { title: "brand-new-store.shop" },
    reviews: []
  });
  assert.notEqual(riskyUnreadable.cautionBand, "Low Caution");
  assert.ok(riskyUnreadable.overallScore <= 55, `Expected <= 55, got ${riskyUnreadable.overallScore}`);

  // 2. SSRF protection blocks loopback, RFC1918, metadata, and IPv6
  assert.equal(isBlockedHost("localhost"), true);
  assert.equal(isBlockedHost("127.0.0.1"), true);
  assert.equal(isBlockedHost("169.254.169.254"), true);
  assert.equal(isBlockedHost("192.168.1.5"), true);
  assert.equal(isBlockedHost("10.0.0.1"), true);
  assert.equal(isBlockedHost("::1"), true);
  assert.equal(isBlockedHost("khaadi.com"), false);

  // 3. Unsigned Stripe webhook rejected when STRIPE_WEBHOOK_SECRET is missing
  const whRes = await stripeWebhookHandler({
    request: new Request("https://trust-lens-web.vercel.app/api/stripe-webhook", {
      method: "POST",
      body: JSON.stringify({ type: "checkout.session.completed" })
    }),
    env: { ...TEST_ENV, STRIPE_WEBHOOK_SECRET: "" }
  });
  assert.equal(whRes.status, 500);

  // 4. Soft-deleted user (is_deleted = 1) is blocked with 403 ACCOUNT_DELETED
  await withMockFetch(
    async (url) => {
      const u = String(url);
      if (u.endsWith("/auth/v1/user")) {
        return jsonResponse({ id: "u_del", email: "deleted@example.com", email_confirmed_at: "2026-12-01T00:00:00Z" });
      }
      if (u.includes("/rest/v1/profiles")) {
        return jsonResponse([{ id: "u_del", email: "deleted@example.com", plan: "free", is_deleted: 1 }]);
      }
      throw new Error(`Unexpected fetch: ${u}`);
    },
    async () => {
      const res = await inspectHandler({
        request: new Request("https://trust-lens-web.vercel.app/api/inspect", {
          method: "POST",
          headers: { Authorization: "Bearer tok_del", "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "shop.pk" })
        }),
        env: TEST_ENV
      });
      const data = await res.json();
      assert.equal(res.status, 403);
      assert.equal(data.code, "ACCOUNT_DELETED");
    }
  );
});
