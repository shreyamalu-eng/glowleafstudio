import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { env } from "@/lib/env";
import { GMAIL_SCOPES } from "@/lib/gmail/client";
import { hmac, safeEqual } from "@/lib/crypto";
import { problem, safe } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = safe(async (req: Request) => {
  const clientId = env.googleClientId();
  if (!clientId || !env.googleClientSecret()) return problem(503, "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured.");
  if (!env.tokenEncryptionKey()) return problem(503, "TOKEN_ENCRYPTION_KEY is not configured.");
  const passcode = process.env.ADMIN_PASSCODE;
  if (passcode && !safeEqual(new URL(req.url).searchParams.get("passcode") ?? "", passcode))
    return problem(403, "A valid admin passcode is required to connect the sender Gmail account.");
  const nonce = randomBytes(16).toString("base64url");
  const state = `${nonce}.${hmac(nonce)}`;
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", env.googleRedirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GMAIL_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  const res = NextResponse.redirect(url.toString());
  res.cookies.set("gl_oauth_state", state, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 600, path: "/" });
  return res;
});
