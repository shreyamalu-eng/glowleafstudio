# Glowleaf Creator Desk

An AI-run creator outreach and fee negotiation desk for Glowleaf, a Mumbai D2C skincare brand.

The brand manager uploads one Excel workbook, reviews the validation preview, and launches. Each invitation then gets its own email agent. The agent sends the invitation from a connected Gmail account to the **exact** address in the roster, reads the creator's real replies from that inbox, interprets them with **Google Gemini**, applies deterministic fee rules, and replies in the same thread. It continues until every invitation is `CONFIRMED`, `DECLINED`, `NO_RESPONSE` or `ESCALATED`. The manager gets a separate `ESCALATION [INV-xxx]` email for each decision only they can make, and exactly one `Creator outreach summary` email at the end.

> **Nothing is simulated in the application.** There are no hardcoded or dummy recipients and no fake inbound messages. An email is marked sent only when Gmail's API accepts it, and a creator is marked as having replied only when a real message has been fetched from the inbox. Test doubles exist **only** under `tests/` and are never imported by the app.

---

## 1. How it works

```mermaid
flowchart LR
  subgraph Trigger
    M[Brand manager<br/>uploads .xlsx]
    CR[Creator replies<br/>by email]
    CRON[Supabase Cron<br/>every minute]
  end
  subgraph Input
    V[Workbook parser +<br/>validator]
    G[Gmail History API /<br/>Pub/Sub push]
  end
  subgraph Context
    DB[(Postgres: roster, brief,<br/>fees, thread, history,<br/>do-not-contact)]
  end
  subgraph Processing
    MATCH[Match reply → invitation<br/>thread / Message-ID / [INV] + sender]
    RULES[Deterministic rules engine<br/>fee cap, 1 counter, 1 clarification,<br/>opt-out, escalation]
    GUARD[Send guards: status, DNC,<br/>exact recipient, draft validator]
  end
  subgraph AI
    CLS[Gemini: classify reply<br/>structured JSON]
    DRAFT[Gemini: draft reply<br/>for the decided action]
  end
  subgraph Output
    SEND[Gmail API send<br/>same thread]
    ESC[ESCALATION INV-xxx<br/>to manager]
    SUM[Creator outreach summary<br/>exactly once]
    HUMAN{{Manager decision<br/>human review gate}}
  end
  M --> V --> DB --> SEND
  CR --> G --> MATCH --> CLS --> RULES --> DRAFT --> GUARD --> SEND
  RULES --> ESC --> HUMAN --> SEND
  CRON --> G
  CRON --> RULES
  RULES --> SUM
```

**The AI interprets; the application decides.** Gemini returns a structured classification (`intent`, `requested_fee`, `agreed_fee`, `explicit_fee_acceptance`, …). From there, `src/lib/negotiation/engine.ts` alone chooses the action and the fee, and the database enforces the cap again with `CHECK` constraints and a state-machine trigger. AI drafts can only state the fee the engine allows: `validateDraft()` rejects any other amount, any rights or exclusivity language, or any mention of internal limits, and falls back to a fixed template.

### Negotiation rules (enforced in code and in the database)

| Situation | Action | Outcome |
|---|---|---|
| Opening offer | Always the creator's standard fee | `CONTACTED` |
| Clear "yes" to the fee on the table | Confirmation email | `CONFIRMED` at that fee |
| Asks for a fee ≤ max, as a soft ask ("could you do 13k?") | Agree, then ask them to confirm that exact fee | `AWAITING_RESPONSE`, then `CONFIRMED` |
| Commits to a fee ≤ max ("I'll do it for 13,000") | Confirmation email | `CONFIRMED` at that fee |
| Asks for more than the max (first time) | One counteroffer at exactly the max | `NEGOTIATING` |
| Still above the max after the counter | Polite no | `DECLINED` |
| "Interested", "sounds good", "let me think", anything unclear | One clarification question | `CLARIFICATION` |
| Still unclear after the clarification | Polite close | `DECLINED` |
| Exclusivity, paid-ad or usage rights, any term not in the brief | Pause; neutral "passed to manager" note; `ESCALATION [INV-xxx]` email | `ESCALATED` |
| "Don't contact me" or unsubscribe (beats every other rule) | No reply; reminders cancelled; address added to the do-not-contact list across all campaigns | `DECLINED` |
| No reply 30 min after the invite | One reminder | — |
| No reply to our latest message at the 2 h cutoff | — | `NO_RESPONSE` |
| Out-of-office auto-reply | Ignored; doesn't count as a reply | — |
| Same email sent twice | Second copy ignored | — |
| Reply after the invitation is closed | Recorded only (opt-outs still honoured) | unchanged |
| Invite can't be delivered (bounce, permanent send failure) | Manager escalation | `ESCALATED` |
| AI can't interpret a reply after retries | Manager escalation, never a guess | `ESCALATED` |

The fee a creator "agreed to" must appear in their own words, or be the fee already on the table. The model can't put a number in their mouth, and instructions embedded in a creator's email are treated as data.

---

## 2. Architecture

| Layer | Implementation |
|---|---|
| UI | Next.js 15 App Router, React 19, TypeScript, Tailwind, hand-written shadcn-style components, Lucide icons |
| Engine | Server-side TypeScript in `src/lib/engine/*`, run from Next.js route handlers on Vercel |
| Scheduler | **Supabase Cron** (pg_cron + pg_net) POSTs `/api/cron/tick` every minute. Gmail **Pub/Sub push** to `/api/gmail/push` gives near-real-time inbound |
| Queue | `scheduled_jobs` table: `FOR UPDATE SKIP LOCKED` claiming, dedupe keys, exponential backoff, stale-lock reclaim |
| Concurrency | Per-invitation lease, so the agent turn, the send and the cutoff for one invitation never overlap. Different invitations run in parallel |
| Data | Supabase Postgres via `DATABASE_URL` (transaction pooler), with RLS on every table. OAuth tokens are AES-256-GCM encrypted and have no client-readable policy |
| Storage | Original workbooks go to a private Supabase Storage bucket, `workbooks` |
| Email | Gmail REST API (`gmail.send` + `gmail.readonly`), the History API with a checkpoint, a recent-inbox scan as a safety net, `users.watch` renewed automatically |
| AI | Gemini REST API (`gemini-3.8-flash` by default, low thinking level). Structured JSON via `responseSchema`, re-validated server-side with zod, retries |

**Why route handlers rather than Edge Functions?** The engine is one TypeScript codebase, shared by the UI's "launch" and "check inbox" actions, the cron tick and the Pub/Sub webhook. Running it in Node route handlers avoids keeping two copies of the business rules in Node and Deno. Supabase still drives it (Cron), and all state is in Postgres, so nothing depends on a developer machine or an open browser. A restart loses nothing: the next tick reclaims stale jobs and re-derives due work in `sweep()`.

### Threading and matching

- Each invitation also gets its own **reply address** through Gmail plus-addressing, `you+<16-hex-token>@yourdomain`, set as `Reply-To`. Plus-addresses land in the same inbox, and the token identifies the invitation even if a creator starts a new email thread.
- Every creator email uses the same subject, `[INV-001] Glowleaf Creator Collaboration: <campaign>`, so it starts with the invite ID and Gmail threads it on both sides. Replies are sent with the invitation's `threadId`, `In-Reply-To` and `References`.
- An inbound message is matched to its invitation by, in order: the Gmail thread ID, then the reply-address token, then `In-Reply-To`/`References` against Message-IDs we sent, then the `[INV-xxx]` in the subject combined with the **exact sender address** within live campaigns. It is never matched by name.
- Mail from anyone other than the roster address is recorded but never acted on. Duplicates are de-duplicated by Gmail message ID (unique key) and by a hash of the message body.

### Delivery states

Outbound: `QUEUED → SENDING → ACCEPTED` (Gmail accepted) / `FAILED` (retried with backoff) / `BOUNCED` (bounce received) / `CANCELLED` (a guard blocked it at send time). Before every send the engine re-checks the invitation status, the do-not-contact list, the campaign state, whether a reminder still applies, and that the recipient **equals the roster address**.

---

## 3. Setup

### Prerequisites
Node 20+, a Supabase project, a Google Cloud project (for the Gmail OAuth client), a Gemini API key, and a Vercel account.

### 3.1 Supabase
1. Create a project. Copy the **Project URL**, **anon key** and **service role key** (Settings → API), and the **Transaction pooler** connection string (Connect → port 6543). That string is your `DATABASE_URL`.
2. Enable the extensions **pg_cron** and **pg_net** (Database → Extensions).
3. In the SQL editor, store the app URL and cron secret in Vault:
   ```sql
   select vault.create_secret('https://YOUR-APP.vercel.app', 'app_url');
   select vault.create_secret('YOUR_CRON_SECRET', 'cron_secret');
   ```
4. Apply the migrations, either with `supabase db push` or:
   ```bash
   DATABASE_URL="postgres://..." npm run db:migrate
   ```
   Or paste `supabase/setup.sql`, which combines all the migrations, into the SQL Editor and run it. It is safe to re-run.
   This creates the schema, the RLS policies, the every-minute cron job and the private `workbooks` bucket. If you ran it before enabling pg_cron, rerun `supabase/migrations/20261201000100_cron.sql` in the SQL editor.
5. Optional: if you want a sign-in gate, enable Email (magic link) auth and set `REQUIRE_AUTH=true`. It is off by default, so the evaluation link opens without a login wall.

### 3.2 Google Cloud and Gmail
1. Create or select a project and **enable the Gmail API** (APIs & Services → Library).
2. Set up the **OAuth consent screen**. Choose **Internal** if the project is inside your Google Workspace organisation (no verification needed); otherwise choose **External** and add the sender account as a **test user**. Add these scopes: `.../auth/gmail.send`, `.../auth/gmail.readonly`, `openid`, `email`. If a school or work Workspace blocks unapproved apps, its admin must allow the OAuth client ID (Admin console → Security → API controls).
3. Create **OAuth client ID → Web application**, with the authorised redirect URI `https://YOUR-APP.vercel.app/api/gmail/oauth/callback` (and `http://localhost:3000/api/gmail/oauth/callback` for local work). Copy the client ID and secret.
4. **Push notifications (optional; the app polls every minute regardless):**
   - Create a Pub/Sub topic, e.g. `projects/<id>/topics/gmail-glowleaf`, and grant **`gmail-api-push@system.gserviceaccount.com`** the *Pub/Sub Publisher* role on it.
   - Create a **push subscription** to `https://YOUR-APP.vercel.app/api/gmail/push?token=<PUBSUB_VERIFICATION_TOKEN>`. Optionally enable authentication with a service account and set `PUBSUB_AUDIENCE` and `PUBSUB_SERVICE_ACCOUNT`, so the OIDC JWT is verified too.
   - Set `GMAIL_PUBSUB_TOPIC`. The app calls `users.watch` on connect and renews it automatically when it's within 24 h of expiry.

### 3.3 Gemini (AI)
Create a key in Google AI Studio and set `GEMINI_API_KEY`. The default model is `gemini-3.8-flash` (`gemini-2.5-flash` is no longer available to new keys); change it with `GEMINI_MODEL`. The thinking level defaults to `low` (`GEMINI_THINKING_LEVEL`), which keeps a classification around 2–10 s instead of 20 s or more.

### 3.4 Environment
Copy `.env.example` to `.env.local` and fill it in. Generate the two secrets:
```bash
openssl rand -base64 32
```
Run that once for `TOKEN_ENCRYPTION_KEY` and once for `CRON_SECRET`.

### 3.5 Run locally
```bash
npm install
npm run dev
```
Open http://localhost:3000 → **Settings → Connect Gmail**, and sign in with the sender mailbox.

### 3.6 Deploy to Vercel
1. Push this repo to GitHub and import it in Vercel (framework: Next.js).
2. Add every variable from `.env.example` to the project's environment variables, with `APP_URL` set to the production URL.
3. Deploy. Add the production redirect URI in Google Cloud if you haven't. Then make sure the Vault `app_url` secret matches the deployed URL.
4. Open `/api/health`. It should report `database: ok`, and `gmail: CONNECTED` once you've connected the mailbox.

---

## 4. Using it

1. **Campaigns → New campaign**: upload the `.xlsx`/`.xls` file. Validation runs first. On any error nothing is created or sent, and each problem is listed with its sheet, row and field.
2. Review the preview: creator count, campaigns, standard and maximum budget, and every recipient address exactly as uploaded. Any do-not-contact matches are flagged.
3. **Launch campaign**. The invites go out straight away, the reminder fires at +30 min, and the cutoff at +120 min (both configurable in Settings).
4. Watch the **invitation tracker**, open any invitation to see the full thread with the AI interpretation and rules decision for each reply, and handle **Escalations**.
5. When every invitation is accounted for, the summary is sent once to every distinct manager email in the sheet:
   ```
   INV-001 | CONFIRMED | 12000
   INV-002 | DECLINED | -
   INV-003 | NO_RESPONSE | -
   INV-004 | ESCALATED | -
   ```

### HTTP API (for automated runs)
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/campaigns` | multipart `file` (.xlsx/.xls). Returns `201` with the preview, or `422` with `errors[]` (sheet, row, field, message). Add the field or query `launch=true` to launch immediately when the workbook is valid |
| `POST` | `/api/campaigns/:id/launch` | Launch a validated campaign (`409` if invalid, already launched, or Gmail not connected) |
| `GET` | `/api/campaigns/:id` | Campaign, invitations with status and fees, and the summary |
| `GET` | `/api/campaigns/:id/summary` | `text/plain` summary lines (`X-Summary-Final: true` once sent) |
| `POST` | `/api/escalations/:id/decision` | `{decision: APPROVE_TERMS \| REJECT_TERMS_CONTINUE \| CLOSE_DECLINED \| HANDLED_OFFLINE, notes}` |
| `POST` | `/api/cron/tick` | Engine tick (requires `Authorization: Bearer $CRON_SECRET`) |
| `POST` | `/api/gmail/push` | Pub/Sub push (verified token and/or OIDC) |
| `GET` | `/api/health` | Configuration and connectivity status |

---

## 5. Testing

```bash
npm test
```
This runs the unit tests: validator, rules engine, templates and draft guardrails, MIME. To also run the integration tests on Postgres:
```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/scratch npm test
```
**Warning:** the integration tests drop and recreate the `public` schema, so point them at a throwaway database.

The integration tests run the **real engine and schema** on PostgreSQL 16. Only the Gmail HTTP API and the Gemini call are replaced, by an in-memory mailbox and a deterministic classifier (`tests/support/*`). That lets the full multi-turn loop be asserted without real inboxes.

**Live AI test, no mocks.** This sends the spec scenarios to the real Gemini API and checks the rules-engine outcome:
```bash
GEMINI_API_KEY=... npx vitest run tests/live
```

Coverage against the required cases:

| # | Case | Where |
|---|---|---|
| 1–6 | Valid workbook (including the provided template), missing sheet, missing creator email, missing manager email, unknown creator, duplicate invite ID; plus bad fees, max < standard, bad dates, `.xls`, alternate headers | `tests/unit/workbook.test.ts` |
| 7–11 | Scenarios A–E (accept standard, in-range, above max, accept counter, insist) | unit + integration |
| 12–13 | Exclusivity / paid-ad rights → escalation + `ESCALATION [INV-xxx]` email | unit + integration |
| 14–15 | Ambiguous → one clarification → declined | unit + integration |
| 16 | No reply → one reminder → `NO_RESPONSE` at cutoff | integration |
| 17 | Opt-out: no reply sent, DNC, enforced in the next campaign | integration |
| 18, 22 | Duplicate email / duplicate notification (history replay) | integration |
| 19 | Late reply after close: recorded, no response | integration |
| 20 | Simultaneous replies; three workers ticking at once (no double send or process) | integration |
| 21 | Gmail auth expired → nothing marked sent → resumes after reconnect | integration |
| 23 | Crash recovery: stale `RUNNING` job reclaimed, `SENDING` message reconciled | integration |
| 24–25 | Summary sent exactly once, one line per invitation, to every manager | integration |
| — | Launch blocked until Gmail is connected; fresh emails matched by plus-address or INV + exact sender; stranger quoting an invite ID ignored; mailer-daemon bounce → escalation | integration |
| — | Cutoff vs. in-flight send race; AI outage → escalation; manager approve → creator confirms; DB rejects fee above cap / illegal transitions; prompt injection can't lift the cap; 5,000 randomised decisions never exceed max | unit + integration |

### Live email acceptance test (real Gmail, nothing mocked)
1. Deploy, connect the sender Gmail in Settings, and confirm `/api/health`.
2. Build a workbook whose creator emails are **inboxes you control** (2–3 first, then 12–15).
3. Run:
   ```bash
   node scripts/live-test.mjs https://YOUR-APP.vercel.app workbook.xlsx --launch
   ```
   Or use the UI.
4. Reply from each creator inbox **to the invitation email** (replies must reach the sender mailbox). Try: accept; "could you do 13k?" then "yes"; "my rate is 18k" then "ok 15k" or "need 18k"; "interested"; exclusivity; "please don't email me again"; and leave one unanswered.
5. Watch the script or the tracker. Check each creator's thread in Gmail, the `ESCALATION [INV-xxx]` emails, and the single `Creator outreach summary`.

---

## 6. Status

| Area | Implemented | Verified here | Notes |
|---|---|---|---|
| Schema, RLS, constraints, state-machine trigger, migrations | ✅ | ✅ applied to Postgres 16; constraint tests | Supabase-only parts (pg_cron, Vault, Storage bucket) are skipped on plain Postgres and **not yet run on a live Supabase project** |
| Workbook parsing and validation | ✅ | ✅ unit + HTTP (`curl`) | Accepts the provided template unchanged |
| Rules engine and AI guardrails | ✅ | ✅ unit + integration | |
| Engine: queue, reminders, cutoff, escalations, summary, recovery | ✅ | ✅ integration on Postgres (Gmail and Gemini replaced by test doubles) | |
| Gmail OAuth, send, History sync, watch, push webhook | ✅ | ⚠️ **Not yet run against real Google APIs.** No Google credentials were available in the build environment | Run the live acceptance test above before relying on it |
| Gemini classification and drafting | ✅ | ✅ **live**: 13/13 scenario tests against the real API (A–E, vague, exclusivity, ad rights, opt-out, decline, prompt injection; AI drafts pass the guardrails) | Latency varies 3–37 s per call on Google's side; processing runs in retried background jobs |
| UI (Overview, Campaigns, Escalations, Settings) | ✅ | ✅ production build + screenshots against seeded data; renders safely with no backend | |
| Supabase Auth sign-in | ✅ optional | ⚠️ not exercised | Off by default (`REQUIRE_AUTH`) |
| Vercel deployment | — | ⚠️ not deployed from this environment | Follow §3.6 |

### Security notes
- All credentials are server-side environment variables. The browser never sees service keys, OAuth tokens or the Gemini key.
- OAuth tokens are encrypted at rest. `email_accounts` and `scheduled_jobs` have RLS with no client policies.
- The cron endpoint requires a bearer secret. The Pub/Sub endpoint requires a verification token and/or a Google-signed OIDC JWT. The OAuth flow uses an HMAC-signed `state` cookie.
- Creator email content is untrusted. It is isolated in tags for the model, its classification is schema-validated server-side, fees are checked against the creator's own text, and drafts are validated before sending.
- Because the dashboard is public by default (a requirement for the evaluation link), set `ADMIN_PASSCODE` so nobody else can replace the sender Gmail account, or set `REQUIRE_AUTH=true` after evaluation.
