import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { encrypt, hmac, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { exchangeCode, type EmailAccount } from "@/lib/gmail/client";
import { audit } from "@/lib/engine/queue";
import { renewWatchIfNeeded } from "@/lib/engine/tick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const back = (q: string) => NextResponse.redirect(`${env.appUrl()}/settings?${q}`);

export async function GET(req: Request) {
  try {
    const u = new URL(req.url);
    if (u.searchParams.get("error")) return back(`gmail=error&reason=${encodeURIComponent(u.searchParams.get("error")!)}`);
    const state = u.searchParams.get("state") ?? "";
    const jar = await cookies();
    const expected = jar.get("gl_oauth_state")?.value ?? "";
    const [nonce, sig] = state.split(".");
    if (!state || !safeEqual(state, expected) || !nonce || !safeEqual(sig ?? "", hmac(nonce))) return back("gmail=error&reason=invalid_state");
    const code = u.searchParams.get("code");
    if (!code) return back("gmail=error&reason=missing_code");

    const tok = await exchangeCode(code);
    const granted = tok.scope.split(" ");
    if (!granted.includes("https://www.googleapis.com/auth/gmail.send") || !granted.includes("https://www.googleapis.com/auth/gmail.readonly"))
      return back("gmail=error&reason=missing_scopes");
    const sql = db();
    const [existing] = await sql`select refresh_token_enc from email_accounts where provider = 'gmail' order by updated_at desc limit 1`;
    const refresh = tok.refresh_token ? encrypt(tok.refresh_token) : existing?.refresh_token_enc;
    if (!refresh) return back("gmail=error&reason=no_refresh_token");
    // The sender identity comes from the authenticated mailbox itself, never from configuration.
    const temp = { id: "", email: "", refresh_token_enc: refresh, access_token_enc: encrypt(tok.access_token),
      access_token_expires_at: new Date(Date.now() + tok.expires_in * 1000), status: "CONNECTED", history_id: null, watch_expiration: null } as EmailAccount;
    const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${tok.access_token}` } });
    if (!res.ok) return back("gmail=error&reason=profile_failed");
    const profile = (await res.json()) as { emailAddress: string; historyId: string };
    await sql.begin(async (tx: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      await tx`update email_accounts set status = 'DISCONNECTED' where provider = 'gmail' and lower(email) <> lower(${profile.emailAddress})`;
      await tx`insert into email_accounts (provider, email, refresh_token_enc, access_token_enc, access_token_expires_at, scopes, status, history_id)
        values ('gmail', ${profile.emailAddress.toLowerCase()}, ${refresh}, ${temp.access_token_enc}, ${temp.access_token_expires_at}, ${tok.scope}, 'CONNECTED', ${profile.historyId})
        on conflict (email) do update set refresh_token_enc = excluded.refresh_token_enc, access_token_enc = excluded.access_token_enc,
          access_token_expires_at = excluded.access_token_expires_at, scopes = excluded.scopes, status = 'CONNECTED', last_sync_error = null,
          history_id = coalesce(email_accounts.history_id, excluded.history_id)`;
      await audit(tx, { action: "gmail.connected", details: { email: profile.emailAddress } });
    });
    await renewWatchIfNeeded(true).catch(() => null);
    const out = back("gmail=connected");
    out.cookies.delete("gl_oauth_state");
    return out;
  } catch (e) {
    return back(`gmail=error&reason=${encodeURIComponent((e as Error).message.slice(0, 120))}`);
  }
}
