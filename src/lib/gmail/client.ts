import "server-only";
import { db } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { env, requireEnv } from "@/lib/env";
import type { GmailMessage } from "./mime";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email",
];

export class GmailAuthError extends Error {}
export class GmailApiError extends Error {
  constructor(message: string, public status: number, public retryable: boolean) { super(message); }
}

export interface EmailAccount {
  id: string;
  email: string;
  refresh_token_enc: string;
  access_token_enc: string | null;
  access_token_expires_at: Date | null;
  status: string;
  history_id: string | null;
  watch_expiration: Date | null;
}

export async function getActiveAccount(): Promise<EmailAccount | null> {
  const rows = await db()`select * from email_accounts where provider = 'gmail' and status <> 'DISCONNECTED' order by updated_at desc limit 1`;
  return (rows[0] as unknown as EmailAccount) ?? null;
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, string | number>;
  return { ok: res.ok, status: res.status, json };
}

export async function exchangeCode(code: string) {
  const r = await tokenRequest({
    code,
    client_id: requireEnv("GOOGLE_CLIENT_ID", env.googleClientId()),
    client_secret: requireEnv("GOOGLE_CLIENT_SECRET", env.googleClientSecret()),
    redirect_uri: env.googleRedirectUri(),
    grant_type: "authorization_code",
  });
  if (!r.ok) throw new GmailAuthError(`Token exchange failed: ${r.json.error_description ?? r.json.error ?? r.status}`);
  return r.json as { access_token: string; refresh_token?: string; expires_in: number; scope: string };
}

export async function getAccessToken(acct: EmailAccount, force = false): Promise<string> {
  if (!force && acct.access_token_enc && acct.access_token_expires_at && new Date(acct.access_token_expires_at).getTime() > Date.now() + 90_000) {
    return decrypt(acct.access_token_enc);
  }
  const r = await tokenRequest({
    client_id: requireEnv("GOOGLE_CLIENT_ID", env.googleClientId()),
    client_secret: requireEnv("GOOGLE_CLIENT_SECRET", env.googleClientSecret()),
    refresh_token: decrypt(acct.refresh_token_enc),
    grant_type: "refresh_token",
  });
  if (!r.ok) {
    if (r.json.error === "invalid_grant" || r.status === 400 || r.status === 401) {
      await db()`update email_accounts set status = 'REAUTH_REQUIRED', last_sync_error = ${`OAuth refresh failed: ${r.json.error ?? r.status}`} where id = ${acct.id}`;
      throw new GmailAuthError("Gmail authorisation expired or was revoked. Reconnect Gmail in Settings.");
    }
    throw new GmailApiError(`Token refresh failed (${r.status})`, r.status, true);
  }
  const token = String(r.json.access_token);
  const exp = new Date(Date.now() + Number(r.json.expires_in ?? 3600) * 1000);
  await db()`update email_accounts set access_token_enc = ${encrypt(token)}, access_token_expires_at = ${exp}, status = 'CONNECTED' where id = ${acct.id}`;
  acct.access_token_enc = encrypt(token);
  acct.access_token_expires_at = exp;
  return token;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Gmail REST call with token refresh on 401 and exponential backoff on 429/5xx. */
export async function gmail<T = unknown>(acct: EmailAccount, path: string, init: RequestInit & { query?: Record<string, string | string[] | undefined> } = {}): Promise<T> {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) {
    if (v === undefined) continue;
    for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, item);
  }
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const token = await getAccessToken(acct, refreshed);
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
    } catch (e) {
      if (attempt < 3) { await sleep(500 * 2 ** attempt); continue; }
      throw new GmailApiError(`Network error calling Gmail: ${(e as Error).message}`, 0, true);
    }
    if (res.status === 401 && !refreshed) { refreshed = true; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 10) * 1000 : 500 * 2 ** attempt + Math.random() * 250);
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new GmailApiError(`Gmail ${init.method ?? "GET"} ${path} failed (${res.status}): ${text.slice(0, 300)}`, res.status, res.status === 429 || res.status >= 500);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
}

export const gmailApi = {
  profile: (a: EmailAccount) => gmail<{ emailAddress: string; historyId: string }>(a, "profile"),
  send: (a: EmailAccount, raw: string, threadId?: string | null) =>
    gmail<{ id: string; threadId: string; labelIds?: string[] }>(a, "messages/send", { method: "POST", body: JSON.stringify(threadId ? { raw, threadId } : { raw }) }),
  get: (a: EmailAccount, id: string) => gmail<GmailMessage>(a, `messages/${id}`, { query: { format: "full" } }),
  list: (a: EmailAccount, q: string, pageToken?: string) =>
    gmail<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>(a, "messages", { query: { q, pageToken, maxResults: "100" } }),
  history: (a: EmailAccount, startHistoryId: string, pageToken?: string) =>
    gmail<{ history?: { messagesAdded?: { message: { id: string; threadId: string; labelIds?: string[] } }[] }[]; historyId: string; nextPageToken?: string }>(
      a, "history", { query: { startHistoryId, historyTypes: "messageAdded", pageToken, maxResults: "500" } }),
  watch: (a: EmailAccount, topicName: string) =>
    gmail<{ historyId: string; expiration: string }>(a, "watch", { method: "POST", body: JSON.stringify({ topicName, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }) }),
};
