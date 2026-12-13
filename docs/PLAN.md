# Tuition Billing Sandbox — Build Plan

Phase-by-phase plan. Each phase has: **Goal**, **Scope**, **Automated tests** (written in that phase), **Manual check**
(what you run and what you should see), **Done when**, and a **Prompt** to paste into Claude Code.

Rules and architecture live in `CLAUDE.md`. Phases 0–5 are the demo-ready MVP; 6–8 complete the product.

| Phase | Name | Visible result |
|---|---|---|
| 0 | Repo, tooling, CI | `pnpm test` green locally and in GitHub Actions |
| 1 | Data model, roles, RLS, audit log | Seeded schools/families; pgTAP proves who can see what |
| 2 | Ledger and invoicing | Billing run creates invoices; ledger always balances |
| 3 | Job queue and worker + Monitor v0 | Live jobs table; kill the worker, jobs still finish exactly once |
| 4 | Stripe payments, webhooks, retries | Test-card payments, declines retried, duplicate webhooks ignored |
| 5 | System Monitor and Chaos panel | The demo screen: break things, watch recovery |
| 6 | Staff tools and parent portal | Search/filter/paginate families, adjustments, parent balance & card update |
| 7 | PDF documents and notifications | Statements as PDFs, email/SMS via fake providers with retries |
| 8 | Deploy and polish | Live on Vercel + Fly + Supabase, README with GIF and demo script |

---

## Phase 0 — Repo, tooling, CI

**Goal:** an empty but fully wired monorepo where tests, lint and the local database all work.

**Scope**
- pnpm workspaces: `apps/web` (Next.js, App Router, Tailwind), `apps/worker` (Node 22, TS, `tsx` for dev, `tsup` for build),
  `packages/core`, `packages/db`.
- Shared `tsconfig.base.json` (strict), ESLint, Prettier, `.editorconfig`, `.nvmrc` (22).
- Vitest workspace config; Playwright installed in `apps/web` (one placeholder test).
- `supabase init`; empty first migration `0001_init.sql` enabling `pgcrypto`; pgTAP enabled for tests.
- `packages/db`: `createDb(url)` with postgres.js, `withTransaction(fn)` helper, `healthcheck()`.
- `.env.example` with `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `DEMO_TIME_SCALE`.
- GitHub Actions: install → lint → typecheck → unit tests; a second job starts Supabase (`supabase/setup-cli` action,
  `supabase start`) and runs integration + pgTAP tests.
- Root scripts: `dev`, `lint`, `typecheck`, `test`, `test:db`, `test:e2e`.

**Automated tests**
- `packages/core`: trivial test proving Vitest runs.
- `packages/db`: integration test — `healthcheck()` returns true against local Supabase; `withTransaction` rolls back on throw.
- pgTAP: `select has_extension('pgcrypto')`.
- Playwright: home page renders a heading.

**Manual check**
```bash
supabase start && supabase db reset
pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:e2e
pnpm dev   # open http://localhost:3000 — placeholder page; worker logs "worker started"
```
Push a branch → both CI jobs are green.

**Done when:** all commands pass locally and in CI; README has a "Local setup" section.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 0 only.
Start in plan mode: list the files and configs you will create and the tests you will write, then wait for my approval.
After implementing, run lint, typecheck, test, test:db and test:e2e, fix anything failing, and report the results
plus the manual-check steps from the plan. Do not start Phase 1.
```

---

## Phase 1 — Data model, roles, RLS, audit log

**Goal:** the core business entities exist, with correct access rules proven by tests.

**Scope**
- Migrations:
  - `schools` (name, timezone).
  - `profiles` (id = auth.users.id, full_name, email).
  - `memberships` (profile_id, school_id, role: `admin` | `accountant` | `parent`, family_id nullable — required for parents).
  - `families` (school_id, name, billing_email, phone, stripe_customer_id nullable, status).
  - `guardians` (family_id, profile_id nullable, name, email, phone, is_primary).
  - `students` (family_id, school_id, first_name, last_name, grade, status).
  - `fee_plans` (school_id, name, amount_cents, frequency `monthly`, active).
  - `enrollments` (student_id, fee_plan_id, starts_on, ends_on nullable).
  - `discounts` (school_id, kind `percent` | `fixed`, value, scope `sibling` | `scholarship` | `manual`, rule jsonb)
    and `family_discounts` / `student_discounts` link tables.
  - `audit_log` (actor_id, school_id, action, entity, entity_id, before jsonb, after jsonb, created_at) — insert-only.
- SQL helper functions: `auth_role(school_id)`, `auth_family_ids()`, `is_staff(school_id)` (security definer, stable).
- RLS on every table:
  - admin/accountant: full read in their school; writes per table as listed in the plan's role matrix below.
  - parent: read only their family, its students, guardians and (later) invoices.
  - no cross-school access for anyone.
- Generic audit trigger function attached to families, students, enrollments, fee_plans, discounts links.
- `seed.sql`: 2 schools; per school 1 admin, 1 accountant, 8–10 families (some with siblings), fee plans, a sibling
  discount (10% for the 2nd+ child) and one scholarship. Seeded auth users with known test passwords (documented in README).
- `pnpm db:types` → generated Supabase types into `packages/db/src/types.ts`.

Role matrix (writes): admin — everything in school; accountant — families, guardians, discounts links, (later) invoices,
payments, adjustments; parent — own guardian contact fields only.

**Automated tests**
- pgTAP (`supabase/tests/rls_*.sql`), using `set local role authenticated` + `request.jwt.claims`:
  - parent sees exactly their family and its students; 0 rows from another family or school;
  - accountant of school A sees 0 rows of school B;
  - parent cannot update `families.status`; accountant can;
  - audit_log: authenticated users cannot UPDATE/DELETE; an update to a family writes one audit row with before/after.
- pgTAP schema tests: money columns are `bigint`, FKs and unique constraints exist (`has_table`, `col_type_is`).
- Vitest: seed sanity — counts per school, every parent membership has a family_id.

**Manual check**
```bash
supabase db reset
pnpm test:db
```
Open Supabase Studio (http://localhost:54323) → tables populated; run a query as a parent using the SQL editor
`set request.jwt.claims` example from README → only own family visible.

**Done when:** all RLS tests pass; seed loads cleanly; role matrix documented in `docs/roles.md`.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 1 only (data model, roles, RLS, audit log, seed).
Plan mode first: show the migrations, the RLS policy list per table and the pgTAP test list, then wait for approval.
Write the pgTAP and Vitest tests from the plan. Run all checks, fix failures, report results and the manual-check
steps. Do not start Phase 2.
```

---

## Phase 2 — Ledger and invoicing

**Goal:** a monthly billing run produces correct invoices with discounts, and every amount is reflected in a balanced
double-entry ledger.

**Scope**
- `packages/core`:
  - `money.ts` (cents helpers, formatting, safe add/sub, rounding rule for percentages: round half up to the cent).
  - `discounts.ts` — apply sibling/scholarship/manual discounts in a defined order; never below zero.
  - `invoice.ts` — `buildInvoice(family, students, enrollments, discounts, period)` → lines + totals (pure).
- Migrations:
  - `ledger_accounts` (school_id, family_id nullable, code: `accounts_receivable` | `tuition_revenue` |
    `discounts_given` | `cash_stripe` | `adjustments`).
  - `journal_entries` (school_id, kind, ref_type, ref_id, idempotency_key unique, created_by, created_at).
  - `journal_lines` (entry_id, account_id, amount_cents bigint — debit positive, credit negative).
  - Deferred constraint trigger: lines of each entry sum to 0 and there are ≥ 2 lines.
  - Triggers/revokes: no UPDATE/DELETE on journal tables.
  - `invoices` (family_id, school_id, period `YYYY-MM`, status `open` | `paid` | `past_due` | `void`, total_cents,
    due_date, unique (family_id, period)); `invoice_lines` (invoice_id, student_id, description, amount_cents, kind).
  - View `family_balances` (AR balance per family) and `ledger_health` (global sum, per-entry imbalance count).
- `packages/db/ledger.ts`: `postEntry(tx, {lines, idempotencyKey, ...})`.
- `packages/db/billing.ts`: `runBillingForPeriod(schoolId, period)` — per family in its own transaction: insert invoice
  (ON CONFLICT DO NOTHING), lines, ledger entry (debit AR, credit revenue, debit discounts). Returns a summary.
- Manual adjustment: `postAdjustment(familyId, amountCents, reason, actor)` → ledger entry + audit row.
- Route handler `POST /api/billing/run` (admin/accountant) and a simple staff page "Billing" with a period picker,
  a Run button and the result summary (invoices created / skipped).

**Automated tests**
- Vitest unit (core): discount ordering; percent rounding; sibling discount only from 2nd child; total never negative;
  table-driven cases for 1, 2, 3 children with/without scholarship.
- Vitest integration (db):
  - running billing for the same period twice creates invoices once (second run: all skipped);
  - **concurrency:** run `runBillingForPeriod` 5× in parallel (`Promise.all`) → exactly one invoice per family;
  - after the run: `ledger_health` global sum = 0, imbalanced entries = 0;
  - `family_balances` equals sum of that family's open invoice totals;
  - adjustment of −2500 reduces the balance by 2500 and writes an audit row.
- pgTAP: inserting an unbalanced entry fails at commit; UPDATE/DELETE on journal_lines is rejected.

**Manual check**
```bash
supabase db reset && pnpm dev
```
Sign in as the seeded accountant → Billing → run for the current month → summary shows N invoices created.
Run again → 0 created, N skipped. In Studio: `select * from ledger_health;` → sum 0.

**Done when:** all tests pass, including the parallel-run test.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 2 only (ledger and invoicing).
Plan mode first: show the core functions with signatures, the migrations, the ledger constraints and the test list.
Put all calculation logic in packages/core as pure functions. Every billing write happens in one transaction with its
ledger entry. Include the parallel-run integration test. Run all checks, fix failures, report results and the
manual-check steps. Do not start Phase 3.
```

---

## Phase 3 — Job queue and worker (+ Monitor v0)

**Goal:** a reliable Postgres-backed queue consumed by a separate worker process, safe under concurrency and crashes,
with a first live view of the queue.

**Scope**
- Migration `jobs`: id, school_id, type, payload jsonb, status `queued` | `running` | `succeeded` | `failed` | `dead`,
  priority, run_at, attempts, max_attempts, idempotency_key unique nullable, locked_by, locked_until, last_error,
  created_at, updated_at, finished_at. Indexes on (status, run_at, priority).
- Migration `worker_heartbeats` (worker_id, started_at, last_seen_at, version, jobs_processed).
- `packages/db/queue.ts`:
  - `enqueue(tx, {type, payload, runAt?, idempotencyKey?, maxAttempts?})` — inside the caller's transaction.
  - `claim(workerId, batchSize, leaseMs)` — `UPDATE jobs SET status='running', locked_by, locked_until, attempts=attempts+1
    WHERE id IN (SELECT id FROM jobs WHERE (status='queued' AND run_at<=now()) OR (status='running' AND locked_until<now())
    ORDER BY priority, run_at FOR UPDATE SKIP LOCKED LIMIT $n) RETURNING *`.
  - `complete(id)`, `fail(id, error, now)` → requeue with backoff or `dead` after max_attempts.
- `packages/core/backoff.ts`: exponential with full jitter, capped, multiplied by `DEMO_TIME_SCALE`.
- `apps/worker`: poll loop (configurable interval), handler registry (`type → handler(payload, ctx)` with zod payload
  schema), concurrency limit, heartbeat every 5 s, graceful shutdown on SIGTERM (stop claiming, finish in-flight, exit),
  structured logs.
- Scheduler inside the worker: every minute, for each school, enqueue `billing.run` for the current period with
  idempotency key `billing:{school}:{period}` (only after the configured billing day).
- Move the Phase 2 "Run" button to enqueue `billing.run` instead of running inline.
- Demo handlers: `demo.sleep` (sleeps N ms), `demo.flaky` (fails with probability p).
- **Monitor v0** (`/monitor`, staff only): table of the latest 100 jobs with status badges, live via Supabase Realtime
  on `jobs`; worker heartbeat indicator (green if last_seen < 15 s); buttons to enqueue 50 `demo.sleep` / 20 `demo.flaky`.
- Supabase Realtime enabled for `jobs` and `worker_heartbeats` (with RLS so staff only see their school).

**Automated tests**
- Vitest unit: backoff curve and cap; time scale applied; jitter stays within bounds.
- Vitest integration:
  - **exactly-once under concurrency:** enqueue 500 jobs, start 4 in-process consumers, every job succeeds once
    (count of handler executions per job id = 1);
  - lease expiry: claim a job, don't complete, advance time past `locked_until` → another consumer reclaims it;
  - failing handler: attempts increment, `run_at` moves forward per backoff, after `max_attempts` status = `dead`;
  - idempotency key: enqueueing the same key twice → one row;
  - enqueue inside a rolled-back transaction → no job row (outbox guarantee);
  - graceful shutdown: SIGTERM while a job runs → job finishes, no new claims.
- Playwright: `/monitor` shows a job moving from queued → succeeded after clicking "Enqueue 50".

**Manual check**
```bash
pnpm dev
```
Open `/monitor` → click "Enqueue 50 demo.sleep" → rows go queued → running → succeeded live.
In the worker terminal press Ctrl+C mid-run → heartbeat turns red; start the worker again → stuck `running` jobs are
reclaimed after the lease and finish. Click "Enqueue 20 demo.flaky" → some retry with growing delays, a few end as `dead`.

**Done when:** concurrency and crash tests pass; the manual crash scenario behaves as described.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 3 only (Postgres job queue, worker, scheduler, Monitor v0).
Plan mode first: show the jobs schema, the claim SQL, the worker loop design (polling, concurrency, heartbeat,
graceful shutdown) and the test list. Use FOR UPDATE SKIP LOCKED and leases. Include the 500-jobs/4-consumers
exactly-once test and the lease-expiry test. Run all checks, fix failures, report results and the manual-check steps.
Do not start Phase 4.
```

---

## Phase 4 — Stripe payments, webhooks, retries

**Goal:** invoices are charged automatically to saved test cards; payment results arrive via webhooks and are applied
exactly once; declines are retried on a schedule and end in `past_due` if they keep failing.

**Scope**
- Stripe test mode only. Seed script `pnpm stripe:seed` creates a Stripe customer per family and attaches a test payment
  method (`pm_card_visa` for most; `pm_card_chargeCustomerFail` for two families to simulate declines), stores
  `stripe_customer_id` and `default_payment_method_id`.
- Migrations:
  - `payments` (invoice_id, family_id, amount_cents, status `pending` | `succeeded` | `failed`,
    stripe_payment_intent_id unique, attempt_no, failure_code, created_at).
  - `webhook_events` (inbox): stripe_event_id unique, type, payload jsonb, received_at, processed_at, status
    `received` | `processed` | `ignored_duplicate` | `failed`, error.
- Jobs:
  - `invoice.charge` (enqueued by billing run for each new invoice): creates a PaymentIntent
    (`off_session: true, confirm: true`) with Stripe **idempotency key** `charge:{invoice_id}:{attempt_no}`; records a
    `pending` payment.
  - `stripe.event.process`: applies the event.
    - `payment_intent.succeeded` → payment `succeeded`, invoice `paid`, ledger entry (debit cash_stripe, credit AR)
      with idempotency key `pi:{id}:succeeded`, all in one transaction.
    - `payment_intent.payment_failed` → payment `failed`; if attempt < max → enqueue `invoice.charge` with dunning
      delay (1 h, 1 day, 3 days × `DEMO_TIME_SCALE`); else invoice `past_due` + enqueue `notify.past_due`
      (handler is a stub until Phase 7).
    - unknown types → `ignored`.
- Route handler `POST /api/webhooks/stripe` (Node runtime): read raw body, verify signature with `STRIPE_WEBHOOK_SECRET`,
  in one transaction insert into `webhook_events` (ON CONFLICT on stripe_event_id → mark duplicate, return 200) and
  enqueue `stripe.event.process`. Respond 200 quickly; never process inline. Invalid signature → 400.
- Out-of-order safety: a `payment_failed` arriving after `succeeded` for the same invoice must not downgrade it.
- Monitor v0 gets a second live table: webhook events with status badges.

**Automated tests**
- Vitest unit: dunning schedule; state transition table for invoice/payment (allowed vs. rejected transitions).
- Vitest integration (Stripe SDK mocked at the HTTP boundary or with recorded fixtures):
  - webhook with bad signature → 400, nothing stored;
  - same event delivered 3× → one `webhook_events` row processed, two duplicates, **one** ledger entry;
  - `succeeded` then late `payment_failed` → invoice stays `paid`;
  - failed charge → retry job scheduled with the expected `run_at`; after max attempts → `past_due` + notify job;
  - charge job retried after a crash uses the same Stripe idempotency key (no double charge);
  - ledger_health sum = 0 after all scenarios.
- Optional live test (`pnpm test:stripe`, skipped in CI): against Stripe test mode with `stripe listen` running.

**Manual check**
```bash
pnpm dev
stripe listen --forward-to localhost:3000/api/webhooks/stripe   # copy the whsec_ into .env.local
pnpm stripe:seed
```
Run billing → `/monitor`: `invoice.charge` jobs → webhook events arrive → invoices `paid`. The two "decline" families show
`payment_failed` → retry jobs with countdowns → finally `past_due`. Run
`stripe events resend <evt_id>` for a processed event → it shows as duplicate; ledger unchanged. Check the Stripe
dashboard (test mode) → PaymentIntents match.

**Done when:** all scenarios pass in tests and manually; no double ledger entries under duplicates.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 4 only (Stripe test-mode charges, webhook inbox, event processing,
dunning retries).
Plan mode first: show the migrations, the webhook route flow, the state transitions for invoices and payments, the
idempotency keys you will use, and the test list. The webhook route only verifies, stores and enqueues — processing
happens in the worker. Include the duplicate-delivery and out-of-order tests. Run all checks, fix failures, report
results and the manual-check steps (including stripe listen). Do not start Phase 5.
```

---

## Phase 5 — System Monitor and Chaos panel (MVP complete)

**Goal:** the demo screen. One page that shows the whole system working live and lets you break it on purpose.

**Scope**
- `/monitor` redesign (staff only), Realtime-driven, no page reloads:
  - **Event timeline** — merged stream of webhook events, job state changes, ledger entries, newest first, filterable.
  - **Queue panel** — counts by status, a small chart of throughput (last 10 min), list of scheduled retries with live
    countdowns, dead-letter list with "Retry" button.
  - **Webhooks panel** — received / processed / duplicate / failed counters and the latest events.
  - **Ledger health** — global sum (must show 0), imbalanced entries (must show 0), total AR, cash collected today.
  - **Workers** — heartbeat cards (online/offline, jobs processed, uptime).
- **Chaos panel** (admin only, enabled by `CHAOS_ENABLED=true`):
  - *Decline next charge* for a chosen family (switch its payment method to the failing test card).
  - *Send duplicate webhook* — re-enqueue the last processed Stripe event as a new delivery.
  - *Delay webhooks* — worker holds `stripe.event.process` jobs for N seconds.
  - *Kill worker mid-job* — sets a flag; the next `invoice.charge` handler calls `process.exit(1)` after writing inside
    its transaction (transaction rolls back; lease expires; job is reclaimed; Fly/locally a restart loop brings the
    worker back).
  - *Email provider outage* — fake provider fails for N minutes (used in Phase 7, stub now).
  - Every chaos action writes an audit row and appears on the timeline with a ⚡ marker.
- `chaos_flags` table read by the worker each poll.
- Local restart loop for the worker (`pnpm worker:supervised`) so "kill" is recoverable without Fly.
- `docs/demo-script.md`: a 3-minute demo, step by step, with what to say at each step.

**Automated tests**
- Vitest integration: each chaos flag changes worker behaviour as specified and is cleared after use where applicable;
  kill-mid-job leaves no partial writes (no payment row, no ledger entry) and the job completes on the next worker.
- Playwright e2e (against local stack with Stripe mocked or test mode):
  - enable "Decline next charge" → run billing → timeline shows `payment_failed` → retry countdown → after retries
    invoice shows `past_due`;
  - "Send duplicate webhook" → webhooks panel duplicate counter +1, ledger panel unchanged;
  - ledger health stays at 0 throughout.
- Visual check: Playwright screenshot of `/monitor` saved as an artifact in CI.

**Manual check:** follow `docs/demo-script.md` end to end with `pnpm worker:supervised`; every step should look as described.

**Done when:** the demo script runs without manual DB fixes; e2e passes.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 5 only (System Monitor and Chaos panel).
Plan mode first: show the page layout (panels and their data sources/Realtime channels), the chaos_flags design, how
the worker reads flags, and the test list. Keep the UI clean and readable for a screen share: clear status colours,
live countdowns, no layout jumps. Write docs/demo-script.md. Run all checks including Playwright, fix failures, report
results and the manual-check steps. Do not start Phase 6.
```

---

## Phase 6 — Staff tools and parent portal

**Goal:** the product around the engine: staff manage families and money, parents see and pay their balance.

**Scope**
- Staff (admin/accountant):
  - Families list: server-side search (name, email, student name), filters (status, balance > 0, past_due),
    sorting, cursor pagination; bulk action "send reminder" (enqueues jobs).
  - Family page: guardians, students, enrollments, discounts, invoices, payments, **ledger statement** (running balance),
    audit history; actions: add student, change fee plan, apply discount, manual adjustment (credit / write-off) with
    required reason, retry charge now.
  - Fee plans and discounts CRUD (admin).
- Parent portal (`/portal`):
  - Balance, open invoices, payment history, students.
  - Update card: Stripe SetupIntent + Payment Element (test cards); sets new default payment method.
  - "Pay now" for a past_due invoice (enqueues `invoice.charge`).
- All mutations go through route handlers with zod validation, role/scope checks and audit rows.

**Automated tests**
- Vitest integration: list query with filters + pagination returns stable, correct pages (no duplicates/missing rows
  across pages); adjustment requires reason; accountant cannot edit fee plans; parent API calls for another family → 403.
- Playwright per role:
  - accountant: search a family, apply manual credit, see balance and audit entry update;
  - admin: create a fee plan and enroll a student; next billing run includes it;
  - parent: sign in, see only own data, update card with `4242 4242 4242 4242`, pay a past_due invoice → paid.
- pgTAP: re-run RLS suite (no regressions).

**Manual check:** sign in as each seeded role and walk through the scenarios above; open `/monitor` in a second tab and
watch the jobs/webhooks produced by your clicks.

**Done when:** all role scenarios pass in Playwright.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 6 only (staff tools and parent portal).
Plan mode first: list pages, route handlers (method, path, role, zod schema), the pagination approach and the test
list. Reuse packages/core and packages/db; no money logic in React components. Run all checks including Playwright,
fix failures, report results and the manual-check steps. Do not start Phase 7.
```

---

## Phase 7 — PDF documents and notifications

**Goal:** statements and invoices as PDFs, and email/SMS notifications that survive provider failures.

**Scope**
- PDF generation in the worker (`pdf-lib` or `@react-pdf/renderer`): invoice PDF and monthly statement (opening
  balance, charges, payments, adjustments, closing balance). Job types `document.invoice_pdf`,
  `document.statement_pdf`; stored in Supabase Storage (private bucket); `documents` table with path, kind, period.
  Signed URLs (short TTL) for staff and the owning parent.
- Notifications: `notifications` table (channel `email` | `sms`, template, to, status, provider_message_id, attempts).
  Provider interface with `FakeEmailProvider` / `FakeSmsProvider` writing to a `mailbox` table (viewable at
  `/monitor/mailbox`); optional real email provider behind an env flag.
  Templates: invoice issued, payment succeeded, payment failed (with retry date), past due.
- Wire triggers: billing run → invoice PDF + "invoice issued"; payment results → corresponding notifications;
  `notify.past_due` from Phase 4 becomes real.
- Idempotency key per notification (`notify:{template}:{invoice_id}:{attempt}`); provider outage chaos flag from
  Phase 5 now makes the fake provider fail → retries with backoff, visible on the Monitor.

**Automated tests**
- Vitest unit: statement calculation (opening + movements = closing) for edge cases (no activity, adjustments, refunds).
- Vitest integration: generated PDF text (extract with `pdf-parse`) contains family name, period, totals; the same
  notification event processed twice sends once; provider outage → retries → sent after outage ends.
- Playwright: parent downloads a statement (signed URL works); another parent's document URL → 403/404.

**Manual check:** run billing → Monitor shows document and notification jobs → `/monitor/mailbox` lists emails;
download a statement as staff and as parent; enable "Email provider outage" → notifications retry and go out after it ends.

**Done when:** documents and notifications work end to end, including the outage scenario.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 7 only (PDF documents and notifications).
Plan mode first: show the job types, storage layout, provider interface, templates and the test list. Keep statement
math in packages/core. Run all checks, fix failures, report results and the manual-check steps. Do not start Phase 8.
```

---

## Phase 8 — Deploy and polish

**Goal:** a public demo anyone can open, plus documentation that sells it.

**Scope**
- Supabase cloud project: push migrations (`supabase link`, `supabase db push`), run seed via a script, enable Realtime
  publications, create the Storage bucket.
- Vercel: deploy `apps/web` (root directory set), env vars, Node runtime for the webhook route.
- Fly.io: `apps/worker` Dockerfile (multi-stage, Node 22 slim), `fly.toml` with **no http service**, one machine
  `shared-cpu-1x` 256MB, restart policy `always`, secrets via `fly secrets set`. Check memory after a billing run with
  `fly status` / metrics; move to 512MB only if needed (stays within the $5 Free plan either way).
- Stripe: test-mode webhook endpoint pointing to the Vercel URL; new `STRIPE_WEBHOOK_SECRET`.
- Demo access: a "Try the demo" page with one-click sign-in as admin / accountant / parent (seeded demo users, data
  reset nightly by a scheduled `demo.reset` job).
- README: what it is, architecture diagram (Mermaid), key design decisions (outbox, inbox, SKIP LOCKED leases,
  idempotency keys, double-entry ledger, RLS + API checks), how to run locally, test overview, cost notes, a GIF of the
  Chaos demo, link to `docs/demo-script.md`.
- CI: e2e job runs on PRs; a post-deploy smoke test hits `/api/health` (web) and checks the worker heartbeat is fresh.

**Automated tests**
- Smoke tests (`pnpm test:smoke`, env-driven base URL): health endpoint, sign-in as demo accountant, `/monitor` loads,
  worker heartbeat < 30 s old.
- Full suite green in CI on `main`.

**Manual check:** run the demo script on the live URL from a phone and a laptop; send a test webhook from the Stripe
dashboard; confirm Fly shows one running machine and Supabase/Vercel usage is within free limits.

**Done when:** live URL works for all roles, the demo script runs on production, README is complete.

**Prompt**
```
Read CLAUDE.md and docs/PLAN.md. Implement Phase 8 only (deploy and polish).
Plan mode first: list every config file, env var and command for Supabase, Vercel, Fly.io and Stripe, and which steps
I must do by hand in dashboards. Write the Dockerfile, fly.toml (worker only, no http service, 256MB), smoke tests and
README. Do not run deploy commands yourself — give me the exact commands to run. Report results and the manual-check
steps.
```

---

## After each phase (checklist for me)

1. Review the diff; ask Claude to explain anything unclear.
2. Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db` (+ `pnpm test:e2e` from Phase 3).
3. Do the **Manual check** for the phase.
4. Commit and tag: `git tag phase-N && git push --tags`.
5. Note anything to fix later in `docs/backlog.md` instead of widening the phase.
