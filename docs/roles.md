# Roles and access rules

Access is decided by `memberships`: one row per (person, school) with a role. Every rule below is enforced in
Postgres row level security (`supabase/migrations/0004_rls.sql`) and, from Phase 2 on, again in the route handlers.
**No role can see or change another school's data.**

| Role | Who | Scope |
|---|---|---|
| `admin` | School office lead | Everything in their school |
| `accountant` | Bursar / billing staff | Money and family records in their school |
| `parent` | A family's guardian with a login | Their own family only (`memberships.family_id`) |

"Staff" = `admin` or `accountant`.

## Read access

| Table | admin | accountant | parent |
|---|---|---|---|
| schools | own school | own school | own school |
| profiles | self + members of own school | self + members of own school | self |
| memberships | own school | own school | own row |
| families | own school | own school | own family |
| guardians | own school | own school | own family |
| students | own school | own school | own family |
| fee_plans | own school | own school | — |
| enrollments | own school | own school | — |
| discounts | own school | own school | — |
| family_discounts / student_discounts | own school | own school | — |
| family_list (view: family + balance + past-due flag) | own school | own school | own family |
| audit_log | own school | own school | — |
| invoices, invoice_lines | own school | own school | own family |
| family_balances (view) | own school | own school | own family |
| ledger_accounts, journal_lines | own school | own school | own family's AR account and its lines |
| journal_entries, ledger_health (view) | own school | own school | — |
| adjustments | own school | own school | — |
| payments | own school | own school | own family |
| webhook_events | own school (events with no school: nobody) | own school | — |
| jobs | own school (system jobs with no school: nobody) | own school | — |
| worker_heartbeats | all workers | all workers | — |
| chaos_flags, ops_actions | own school | own school | — |
| documents (invoice PDFs, statements) | own school | own school | own family |
| notifications, mailbox | own school | own school | — |

The `documents` Storage bucket is private and has no `storage.objects` policies: no browser role can list or read it.
Downloads go through `GET /api/documents/{id}/download` (below), which signs a 60-second URL with the service role key
after its own check.

## Write access

| Table | admin | accountant | parent |
|---|---|---|---|
| schools | update | — | — |
| memberships | insert / update / delete | — | — |
| families | insert / update / delete | insert / update | — |
| guardians | insert / update / delete | insert / update / delete | update `email`, `phone` of **their own** guardian row |
| students | insert / update / delete | — | — |
| fee_plans | insert / update / delete | — | — |
| enrollments | insert / update / delete | — | — |
| discounts | insert / update / delete | — | — |
| family_discounts / student_discounts | insert / update / delete | insert / update / delete | — |
| profiles | — (created by trigger on sign-up) | — | — |
| audit_log | — (written only by trigger) | — | — |
| invoices (billing run), adjustments | via API | via API | — |
| ledger tables | — (posted by server code only) | — | — |
| jobs | enqueue via API (billing run, demo jobs) | enqueue via API (billing run, demo jobs) | — |
| worker_heartbeats | — (written by the worker only) | — | — |
| payments, webhook_events | — (written by the signature-verified webhook route and the worker only) | — | — |
| chaos_flags | via API (Chaos panel, only with `CHAOS_ENABLED=true`) | — | — |
| ops_actions | via API (chaos actions; retrying a dead job) — append-only | via API (retrying a dead job) — append-only | — |

Notes:

- The parent's column restriction on `guardians` is enforced by the `guardians_guard_parent_update` trigger (RLS is
  row-level only).
- `anon` (not signed in) has no privileges on any app table. `authenticated` never gets `TRUNCATE`.
- `audit_log`, `journal_entries` and `journal_lines` are append-only for every role, including the database
  superuser (`private.forbid_mutation` trigger). Corrections are new entries.
- Money writes (billing run, adjustments) have **no** RLS write policy: the `authenticated` role can only read them.
  Route handlers check the caller's role (`requireStaff`) and then write through the server connection. "via API"
  above means exactly that.
- Service code (the worker, route handlers using the server connection) connects as a privileged role and bypasses
  RLS; it must perform its own role/scope checks (CLAUDE.md rule 5).

## Staff and portal APIs (Phase 6)

Every route checks the role in the handler (`staffCaller` / `parentCaller` in `apps/web/lib/api.ts`), validates its
input with zod, and checks every id against the caller's school (staff: another school's id is a 404) or family
(parents: another family's invoice is a 403). Mutations run in one transaction with the actor set, so the audit
trigger records who did what.

| Method | Path | Who | Body / query |
|---|---|---|---|
| GET | `/api/families` | admin, accountant | `q`, `status`, `balance=positive`, `pastDue`, `sort` (name, balance, created), `dir`, `limit` ≤ 100, `cursor` |
| POST | `/api/families/reminders` | admin, accountant | `{ familyIds: uuid[1..100] }` → one `notify.reminder` per family per day |
| POST | `/api/families/{id}/students` | admin | `{ firstName, lastName, grade (K, 0–12), feePlanId?, startsOn? }` |
| POST | `/api/families/{id}/enrollments` | admin | `{ studentId, feePlanId, effectiveOn }` (change fee plan) |
| POST | `/api/families/{id}/discounts` | admin, accountant | `{ discountId, studentId? }` |
| DELETE | `/api/families/{id}/discounts/{discountId}` | admin, accountant | `?studentId=` |
| POST | `/api/families/{id}/adjustments` | admin, accountant | `{ kind: credit \| write_off \| debit, amountCents > 0, reason (3–500 chars) }` |
| POST | `/api/invoices/{id}/charge` | admin, accountant | — retry charge now (open / past-due invoices) |
| GET, POST | `/api/fee-plans` | GET staff, POST admin | `{ name, amountCents, active? }` |
| PATCH | `/api/fee-plans/{id}` | admin | any of `name`, `amountCents`, `active` |
| GET, POST | `/api/discounts` | GET staff, POST admin | `{ name, kind, value, scope, appliesFromChild?, active? }` |
| PATCH | `/api/discounts/{id}` | admin | any of the above |
| GET | `/api/portal` | parent | — own family only |
| POST | `/api/portal/invoices/{id}/pay` | parent | — own family's open / past-due invoice, else 403 |
| POST | `/api/portal/card/setup-intent` | parent | — real Stripe mode only |
| POST | `/api/portal/card` | parent | `{ setupIntentId }` (real Stripe) or `{ cardNumber }` (fake mode, test numbers only) |

## Documents APIs (Phase 7)

| Method | Path | Who | Body / result |
|---|---|---|---|
| GET | `/api/documents/{id}/download` | staff of the document's school, parent of its family | 302 to a 60 s signed Storage URL; anyone else 404, signed out 401 |
| POST | `/api/families/{id}/statements` | admin, accountant (family of own school, else 404) | `{ period: "YYYY-MM" }`, not a future month → 202 `{ jobId, created }` |
| POST | `/api/portal/statements` | parent (own family) | `{ period }` as above → 202 `{ jobId, created }` |

`notifications`, `mailbox` and `documents` are written only by the worker and these routes (server role); the browser
has `select` only.

## Public endpoints and demo (Phase 8)

| Method | Path | Who | Body / result |
|---|---|---|---|
| GET | `/api/health` | anyone | 200 `{ status, db, worker: { lastSeenAt, ageMs } \| null, commit }`; 503 when the database is unreachable. No worker ids or hosts |
| GET | `/demo` | anyone, only with `DEMO_MODE=true` (else 404) | "Try the demo": one-click sign-in as Maple's accountant, admin or parent1 (server action; the seeded password never reaches the browser) |

`private.seed_demo()` and `private.demo_reset(job_id)` (migration 0012) can be executed by `service_role` only, never
by `anon` or `authenticated` (pgTAP `demo_reset.test.sql`).

## Helper functions (`private` schema, not exposed through the Data API)

| Function | Returns |
|---|---|
| `private.auth_role(school_id)` | the caller's role in that school, or null |
| `private.is_staff(school_id)` | caller is admin or accountant there |
| `private.is_admin(school_id)` | caller is admin there |
| `private.auth_family_ids()` | family ids the caller belongs to as a parent |
| `private.auth_school_ids()` | school ids the caller is a member of |
| `private.is_staff_of_member(profile_id)` | caller is staff in a school where that profile is a member |
| `private.is_any_staff()` | caller is admin or accountant in at least one school |

## Audited tables

`families`, `guardians`, `students`, `memberships`, `fee_plans`, `enrollments`, `discounts`, `family_discounts`,
`student_discounts`, `invoices`, `adjustments`. Each insert, update (except no-op updates) and delete writes one `audit_log` row with the actor
(`auth.uid()` for Data API callers; for server code, the `app.actor_id` the route sets for its transaction; null
for system jobs), school, entity, entity id and before/after JSON.
