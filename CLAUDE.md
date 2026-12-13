# CLAUDE.md — Tuition Billing Sandbox

Read this file and `docs/PLAN.md` before every task. Work on **one phase at a time**, only the phase named in the prompt.

## What this project is

A portfolio-grade billing platform for private schools: families, students, fee plans, discounts, invoices, recurring
card payments (Stripe test mode), a double-entry ledger, staff tools and a parent portal. Its showcase is the
**System Monitor** — a live view of webhooks, the job queue, retries and ledger balance — and a **Chaos panel** that
breaks things on purpose (declined cards, duplicate webhooks, a worker killed mid-job) so you can watch the system recover.

## Architecture

```
apps/web      Next.js (App Router) on Vercel — staff UI, parent portal, Monitor, REST route handlers, Stripe webhook endpoint
apps/worker   Node.js 22 + TypeScript long-running worker on Fly.io (1 × shared-cpu-1x 256MB) — job queue consumer, scheduler
packages/core Pure domain logic (money, discounts, invoice calculation, backoff) — no I/O, fully unit tested
packages/db   Postgres client (postgres.js), typed SQL helpers, ledger posting, queue (enqueue/claim/complete/fail)
supabase/     SQL migrations, seed.sql, pgTAP tests (supabase/tests)
docs/         PLAN.md, architecture notes, demo script
```

- Database: Supabase Postgres. Auth: Supabase Auth. Live updates: Supabase Realtime. Files: Supabase Storage.
- Server code talks to Postgres directly through `packages/db` (postgres.js). On Vercel use the Supabase pooler
  connection string with `prepare: false`.
- Browser code uses the Supabase client only for auth, Realtime subscriptions and RLS-protected reads.

## Non-negotiable rules

1. **Money is integer cents** (`bigint` in SQL, `number` checked as safe integer in TS). Never floats. Currency `USD`.
2. **Every state change that touches money runs in one DB transaction** together with its ledger posting and any jobs it
   enqueues (transactional outbox). No "write then enqueue" across two transactions.
3. **Ledger is append-only double-entry.** A journal entry's lines must sum to zero (enforced in the DB). No UPDATE or
   DELETE on ledger tables — corrections are new reversing entries.
4. **Every job handler and webhook processor is idempotent.** Use unique constraints / idempotency keys, not "check then insert".
5. **Authorization is enforced twice:** in the route handler (role + school/family scope) and in Postgres RLS.
6. **Audit log** records who changed what (actor, action, entity, before/after, time) for staff-facing mutations.
7. Validate all external input with **zod** at the boundary (route handlers, job payloads, webhook payloads).
8. Never commit secrets. Use `.env.local` (gitignored) and keep `.env.example` up to date.
9. TypeScript `strict: true`. No `any` without a comment explaining why.
10. Time-dependent logic takes a `now()` / clock parameter so tests can control time. Retry delays are multiplied by
    `DEMO_TIME_SCALE` (e.g. `0.001` turns hours into seconds for demos).

## Commands

```bash
pnpm install
pnpm dev                 # web + worker locally
pnpm lint && pnpm typecheck
pnpm test                # Vitest unit + integration (needs local Supabase running)
pnpm test:db             # pgTAP: supabase test db
pnpm test:e2e            # Playwright
supabase start           # local Postgres/Auth/Realtime/Storage (Docker)
supabase db reset        # re-run migrations + seed
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

## How to work on a phase

1. Start in **plan mode**: read the phase in `docs/PLAN.md`, list files you will create/change, the migrations, and the tests.
   Wait for approval.
2. Implement in small steps. Write the tests listed in the phase **as part of the phase**, not afterwards.
3. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:db` (and `pnpm test:e2e` from Phase 3 on). All must pass.
4. Report: what was built, test results, anything skipped or changed vs. the plan, and the manual-check steps for me.
5. Do not start the next phase. Do not refactor unrelated code.

## Conventions

- SQL: snake_case, plural table names, `id uuid default gen_random_uuid()`, `created_at timestamptz default now()`.
- One migration per logical change, named `NNNN_description.sql`.
- Errors: domain errors are typed (`class InsufficientScopeError extends DomainError`), route handlers map them to HTTP codes.
- Logs: structured JSON (`pino`) with `job_id`, `event_id`, `family_id` where relevant.
- Commits: conventional commits (`feat(queue): …`). Tag the end of each phase: `phase-N`.
