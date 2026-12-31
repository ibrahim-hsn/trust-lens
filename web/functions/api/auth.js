import {
  json,
  getEnv,
  getAuthenticatedProfile,
  isUserEmailVerified,
  FREE_DAILY_LIMIT
} from "./_lib/supabase.js";

const PRODUCTION_ORIGIN = "https://trust-lens-web.vercel.app";

function resolveSafeRedirectUrl(request, rawOrigin, targetPath = "/login.html?verified=1") {
  let reqOrigin = PRODUCTION_ORIGIN;
  try {
    reqOrigin = new URL(request.url).origin;
  } catch {
    reqOrigin = PRODUCTION_ORIGIN;
  }

  const candidate = String(rawOrigin || reqOrigin).trim();
  let safeOrigin = PRODUCTION_ORIGIN;
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    const isLocal =
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (host === "localhost" || host === "127.0.0.1");
    const isAllowedProd =
      parsed.protocol === "https:" &&
      (host === "trust-lens-web.vercel.app" || host.endsWith(".vercel.app"));

    if (isLocal || isAllowedProd) {
      safeOrigin = parsed.origin;
    }
  } catch {
    safeOrigin = PRODUCTION_ORIGIN;
  }

  const cleanPath = targetPath.startsWith("/") ? targetPath : `/${targetPath}`;
  return `${safeOrigin}${cleanPath}`;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") return json({}, 204);

  try {
    if (request.method === "GET") {
      const auth = await getAuthenticatedProfile(request, env);
      if (auth.error) {
        return json({ ok: false, code: auth.code, email: auth.email, error: auth.error }, auth.status);
      }
      return json({ ok: true, profile: auth.profile });
    }

    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const body = await request.json().catch(() => ({}));
    const action = body.action || "login";
    const { url, anonKey } = getEnv(env);

    // 1. SIGNUP WITH SUPABASE EMAIL VERIFICATION
    if (action === "signup") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const fullName = String(body.fullName || "").trim().slice(0, 60) || email.split("@")[0];

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ ok: false, error: "Please enter a valid email address." }, 400);
      }
      if (password.length < 6) {
        return json({ ok: false, error: "Password must be at least 6 characters." }, 400);
      }

      const redirectTo = resolveSafeRedirectUrl(request, body.redirectOrigin, "/login.html?verified=1");
      const signupRes = await fetch(
        `${url}/auth/v1/signup?redirect_to=${encodeURIComponent(redirectTo)}`,
        {
          method: "POST",
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            email,
            password,
            data: { full_name: fullName }
          })
        }
      );

      const created = await signupRes.json().catch(() => ({}));
      if (!signupRes.ok) {
        const errMsg = created.msg || created.error_description || created.message || "Could not create account.";
        if (signupRes.status === 429) {
          return json(
            { ok: false, code: "EMAIL_RATE_LIMIT", error: "Too many signup emails sent recently. Please wait 60 seconds and try again." },
            429
          );
        }
        return json({ ok: false, error: errMsg }, 400);
      }

      const userObj = created.user || created;
      // Supabase returns empty identities[] when an already-confirmed email registers again
      if (Array.isArray(userObj?.identities) && userObj.identities.length === 0) {
        return json(
          {
            ok: false,
            code: "ACCOUNT_EXISTS",
            error: "An account with this email already exists. Please log in or reset your password."
          },
          409
        );
      }

      // Standard verified-email flow: no access_token (or email_confirmed_at is null) until user clicks inbox link
      if (!created.access_token || !isUserEmailVerified(userObj)) {
        return json(
          {
            ok: true,
            verificationRequired: true,
            email,
            message: `We sent a verification link to ${email}. Check your inbox (and spam folder) to activate your account.`
          },
          201
        );
      }

      // Fallback only if Supabase project currently has "Confirm email" disabled in dashboard
      const fakeReq = new Request(request.url, {
        headers: { Authorization: `Bearer ${created.access_token}` }
      });
      const auth = await getAuthenticatedProfile(fakeReq, env);
      if (auth.error) {
        return json(
          {
            ok: true,
            verificationRequired: true,
            email,
            message: `Account created. Please verify ${email} via the link sent to your inbox.`
          },
          201
        );
      }

      return json(
        {
          ok: true,
          verificationRequired: false,
          accessToken: created.access_token,
          refreshToken: created.refresh_token,
          profile: auth.profile || {
            id: userObj.id,
            email,
            full_name: fullName,
            plan: "free",
            daily_scans_used: 0,
            daily_limit: FREE_DAILY_LIMIT,
            scans_remaining: FREE_DAILY_LIMIT
          }
        },
        201
      );
    }

    // 2. RESEND EMAIL VERIFICATION LINK
    if (action === "resend_verification") {
      const email = String(body.email || "").trim().toLowerCase();
      if (!email || !email.includes("@")) {
        return json({ ok: false, error: "Enter your email address to resend the verification link." }, 400);
      }

      const redirectTo = resolveSafeRedirectUrl(request, body.redirectOrigin, "/login.html?verified=1");
      const resendRes = await fetch(
        `${url}/auth/v1/resend?redirect_to=${encodeURIComponent(redirectTo)}`,
        {
          method: "POST",
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            type: "signup",
            email,
            options: { emailRedirectTo: redirectTo }
          })
        }
      );

      if (resendRes.status === 429) {
        return json(
          {
            ok: false,
            code: "EMAIL_RATE_LIMIT",
            error: "Please wait 60 seconds before requesting another verification email."
          },
          429
        );
      }
      const resendData = await resendRes.json().catch(() => ({}));
      if (!resendRes.ok) {
        return json(
          { ok: false, error: resendData.msg || resendData.error_description || resendData.message || "Could not resend verification email." },
          400
        );
      }

      return json({
        ok: true,
        message: `A fresh verification link has been sent to ${email}.`
      });
    }

    // 3. EXCHANGE / VERIFY EMAIL TOKEN HASH (PKCE / OTP Email Links)
    if (action === "verify_otp") {
      const tokenHash = String(body.tokenHash || "").trim();
      const otpType = String(body.type || "signup").trim();
      if (!tokenHash) {
        return json({ ok: false, error: "Missing verification token." }, 400);
      }

      const vRes = await fetch(`${url}/auth/v1/verify`, {
        method: "POST",
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ token_hash: tokenHash, type: otpType })
      });
      const session = await vRes.json().catch(() => ({}));
      if (!vRes.ok || !session.access_token) {
        return json(
          {
            ok: false,
            code: "VERIFICATION_LINK_INVALID",
            error: session.msg || session.error_description || "This verification link has expired or has already been used."
          },
          400
        );
      }

      const fakeReq = new Request(request.url, {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      const auth = await getAuthenticatedProfile(fakeReq, env, {
        allowUnverified: otpType === "recovery"
      });
      if (auth.error) {
        return json({ ok: false, code: auth.code, error: auth.error }, auth.status);
      }

      return json({
        ok: true,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        profile: auth.profile
      });
    }

    // 4. LOGIN (ENFORCES VERIFIED EMAIL)
    if (action === "login") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const tokenRes = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      const session = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !session.access_token) {
        const rawErr = String(session.error_description || session.msg || session.message || "");
        if (session.error_code === "email_not_confirmed" || /email not confirmed/i.test(rawErr)) {
          return json(
            {
              ok: false,
              code: "EMAIL_NOT_VERIFIED",
              email,
              error: "Please verify your email address before signing in. Check your inbox or resend the verification email below."
            },
            403
          );
        }
        return json({ ok: false, error: rawErr || "Invalid email or password." }, 401);
      }

      const fakeReq = new Request(request.url, {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      const auth = await getAuthenticatedProfile(fakeReq, env);
      if (auth.error) {
        return json({ ok: false, code: auth.code, email: auth.email || email, error: auth.error }, auth.status);
      }

      return json({
        ok: true,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        profile: auth.profile
      });
    }

    // 5. TOKEN REFRESH
    if (action === "refresh") {
      const refreshToken = String(body.refreshToken || "");
      const tokenRes = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken })
      });
      const session = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !session.access_token) {
        return json({ ok: false, error: "Session expired." }, 401);
      }
      const fakeReq = new Request(request.url, {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      const auth = await getAuthenticatedProfile(fakeReq, env);
      if (auth.error) {
        return json({ ok: false, code: auth.code, error: auth.error }, auth.status);
      }
      return json({
        ok: true,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        profile: auth.profile
      });
    }

    // 6. PASSWORD RESET REQUEST
    if (action === "forgot_password") {
      const email = String(body.email || "").trim().toLowerCase();
      if (!email || !email.includes("@")) {
        return json({ ok: false, error: "Please enter your account email address." }, 400);
      }
      const redirectTo = resolveSafeRedirectUrl(request, body.redirectOrigin, "/login.html?reset=1");
      const recRes = await fetch(
        `${url}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`,
        {
          method: "POST",
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ email })
        }
      );
      if (recRes.status === 429) {
        return json({ ok: false, error: "Please wait 60 seconds before requesting another reset link." }, 429);
      }
      return json({
        ok: true,
        message: `If an account exists for ${email}, a password reset link has been sent.`
      });
    }

    // 7. COMPLETE PASSWORD RESET
    if (action === "update_password") {
      const newPassword = String(body.password || "");
      if (newPassword.length < 6) {
        return json({ ok: false, error: "New password must be at least 6 characters." }, 400);
      }
      const auth = await getAuthenticatedProfile(request, env, { allowUnverified: true });
      if (auth.error) return json({ ok: false, error: auth.error }, auth.status);

      const upRes = await fetch(`${url}/auth/v1/user`, {
        method: "PUT",
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${auth.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ password: newPassword })
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok) {
        return json({ ok: false, error: upData.msg || upData.message || "Could not update password." }, 400);
      }
      return json({ ok: true, message: "Password updated! You can now sign in with your new password." });
    }

    return json({ ok: false, error: "Unsupported auth action." }, 400);
  } catch (err) {
    return json({ ok: false, error: err.message }, 500);
  }
}
