# Demo script — System Monitor and Chaos panel (3 minutes)

A walkthrough for a screen share: what to click, what the audience sees, and what to say. It runs without a Stripe
account. The built-in fake Stripe charges cards and sends signed webhooks back to the app.

## Before the call (5 minutes, off screen)

1. `.env.local` (repo root) contains, besides the Supabase values:
   ```bash
   STRIPE_SECRET_KEY=             # empty → the fake is used
   STRIPE_WEBHOOK_SECRET=whsec_local_fake   # any value; the fake signs with it, the app verifies with it
   STRIPE_FAKE=true
   CHAOS_ENABLED=true
   DEMO_TIME_SCALE=0.0001         # 1 h → 0.4 s, 1 day → 9 s, 3 days → 26 s
   ```
2. Fresh data and cards:
   ```bash
   supabase start
   supabase db reset
   pnpm stripe:seed --fake        # every family gets a card; Carter (Maple) and Jensen (Riverside) always decline
   ```
3. Two terminals, side by side with the browser if you can (the worker terminal is part of the show):
   ```bash
   pnpm --filter @tbs/web dev     # terminal 1
   pnpm worker:supervised         # terminal 2: the worker under a restart loop
   ```
   On start the scheduler bills the current month, so the Monitor already has some history.
4. Browser at 1440 px wide or more: sign in at http://localhost:3000/login as `admin@maple.test` / `Password123!`,
   open **/monitor** in one tab and **/billing** in a second. Wait for **Realtime: live** (top right).
5. Pick three months nobody has billed, e.g. 2027-01, 2027-02 and 2027-03. Each billing step below needs a fresh
   month.

### On the live demo instead

The deployed demo (see [deploy.md](deploy.md)) already runs with `CHAOS_ENABLED=true`, `DEMO_TIME_SCALE=0.0001`, a
worker that Fly.io restarts after a kill, and data that resets every night at 03:00 UTC. Open `https://<vercel-url>/demo`,
click **Sign in as School admin** (you land on the Monitor), and open **/billing** in a second tab. Other visitors may
have billed some months already: pick months later than any listed on the Billing page. Run `pnpm demo:reset --yes`
against the cloud database before an important call if you want a clean timeline. Steps 1–6 are otherwise the same;
in step 5 there is no worker terminal: Fly restarts the process within seconds (same worker id, the container's pid is
always 1), and the killed charge is reclaimed once its 30 s lease expires.

Tip: in the **Event timeline**, click **Jobs** to hide job rows when the stream gets busy. Webhooks, ledger entries,
invoices and ⚡ actions stay.

## 1. A healthy system (0:00–0:25)

**Show:** the four tiles on top, then the timeline.

**Say:** "This is a billing platform for private schools. Tuition is charged to saved cards; Stripe reports the result
by webhook; every money movement is a double-entry ledger posting. This page watches all of it live over Supabase
Realtime, limited by row-level security to my school. Top left are the worker's heartbeats. Next to them is ledger
health: the sum of every journal line in the database must be exactly zero, and it is. Then the webhook inbox and the
job queue."

## 2. Break a card (0:25–1:05)

**Do:** in the **Chaos panel** pick **Hughes family** → **Decline card**. Switch to the Billing tab, enter
**2027-01**, click **Run billing**, and switch back to the Monitor.

**See:**
- ⚡ "Card set to always decline · Hughes family" in the timeline.
- Invoices appear and turn **paid**, each with its **ledger entry** (tuition first, then the payment).
- **Cash collected today** goes up.
- For Hughes and Carter: `payment_intent.payment_failed`. **Scheduled retries** then shows "card retry · charge #2,
  #3, #4" with live countdowns.
- About 35 s later: **Invoice 2027-01 · Hughes family → past due**, followed by a `notify.past_due` job.

**Say:** "The charge and its webhook are two separate steps, like in real Stripe. A declined card isn't an error:
the webhook schedules a retry after an hour, a day, then three days. I've compressed time ten-thousand-fold. After the
fourth decline the invoice goes past due and the family is notified. The ledger is still at zero, because declines
post nothing."

## 3. Duplicate webhook (1:05–1:25)

**Do:** **Send duplicate webhook**.

**See:** the panel says "Re-sent evt_… (duplicate, ignored)". **Duplicates** goes up by 1. In the timeline the event
shows "redelivered (×2) · ignored". The ledger figures don't move.

**Say:** "Stripe delivers at least once, so duplicates are normal. Every event is stored in an inbox with a unique
event id. A redelivery only bumps a counter and is never applied twice."

## 4. Slow webhooks (1:25–1:55)

**Do:** Delay webhooks **15** s → **Delay webhooks**. Run billing for **2027-02**.

**See:** charges succeed at once. **Waiting** under Stripe webhooks rises, and the events sit in **Scheduled
retries** as "held · in 15s". When the countdowns reach zero they apply and the invoices turn paid. Then click
**Clear** next to the flag.

**Say:** "Webhooks can be slow. The inbox decouples receiving from processing: we answer Stripe in milliseconds,
store the event, and apply it when the worker gets to it. Holding an event doesn't count as a failed attempt."

## 5. Kill the worker mid-charge (1:55–2:40)

**Do:** **Kill next charge** (it shows "armed"). Run billing for **2027-03**. Watch the worker terminal.

**See:**
- Terminal: `⚡ chaos: killing the worker mid-job`, then `[supervisor] worker exited (code 1) — restarting in 1s`,
  then a new worker starting.
- **Workers:** a new card turns green. About 15 s later the dead worker's card turns red ("not responding").
- **Scheduled retries:** the jobs the dead worker held show "worker lost · reclaim · in 20s".
- When the leases expire, the new worker reclaims them ("running · attempt 2") and the invoices turn paid.

**Say:** "That process died between charging the card and committing the payment row, the worst possible moment.
The write was inside a transaction, so Postgres rolled it back: nothing half-written. The job's lease expired and
another worker took it. The retry sent the same Stripe idempotency key, so Stripe returned the same payment instead
of charging the card twice. One charge, one payment, one ledger entry."

## 5b. Email provider outage (optional, +1 min)

**Do:** In the Chaos panel, **Start outage** with 2 min. In another tab, open **Monitor → Mailbox**. On the Billing
page, run billing for a fresh month (for example 2027-04).

**Show:** the **Outbox** fills with `invoice issued` emails in `retrying`: attempts go up, the last error reads
`fake-email unavailable: chaos email outage (retry after 15s)`, and the next attempt is 15 s away. The SMS from
earlier steps still arrive, because only email is down.

**Say:** "The email provider is having an incident and answers 'try again in 15 seconds'. The invoices are already
committed, and each email was queued in the same transaction. The worker honours Retry-After even though this demo runs
time 10,000 times faster: we don't hammer a provider that asked us to wait."

**Then:** after the 2 minutes (or **Clear** the flag), the outbox empties into **Delivered**, one email per family,
none twice. Open one: amount, due date, school name. Download the same family's invoice PDF from its family page.

## 6. Close (2:40–3:00)

**Show:** ledger health (**$0.00**, **0** imbalanced), the ⚡ rows in the timeline, the empty **Dead letters** panel.

**Say:** "Four failures in three minutes: a declined card, a duplicate, a slow webhook and a crashed worker. The books
balance, nothing was charged twice, and every chaos action is in the audit log with who did it."

**Afterwards:** **Restore card** for Hughes.

## If something looks off

| Symptom | Cause / fix |
|---|---|
| No Chaos panel | Signed in as accountant (admin only), or `CHAOS_ENABLED` is not `true` for the web app. |
| Chaos actions have no effect | The worker was started without `CHAOS_ENABLED=true` (it ignores flags then). |
| Charges stay queued | Neither `STRIPE_SECRET_KEY` nor `STRIPE_FAKE=true` is set for the worker. |
| Payments never complete | Webhooks can't reach the web app: check it runs on port 3000 (or set `FAKE_STRIPE_WEBHOOK_URL`) and that both processes use the same `STRIPE_WEBHOOK_SECRET`. |
| "Realtime: connecting" forever | Supabase is not running, or Windows reserved its ports (see README, Windows notes). |
| Billing shows "skipped 9" | That month is already billed: pick another month. |
| Old red worker cards | Workers from earlier runs. Cards disappear an hour after a worker was last seen. |
| PDF links never appear / downloads answer 503 | `SUPABASE_SERVICE_ROLE_KEY` (and `SUPABASE_URL`) missing for the worker or the web app. |
| Emails stay in the outbox after the outage | The flag is still on (check the Chaos panel), or the sends ran out of attempts: retry them from **Dead letters**. |
| Mailbox empty after billing | No worker with notification providers is running, or the family has no billing email (SMS needs a guardian phone). |
