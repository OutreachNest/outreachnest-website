# Solar collector: go-live and acceptance (for Mariyam)

Nothing here has been done. Each step marked **APPROVAL** needs a clear yes from the owner before it starts. Use only the Mariyam accounts (GitHub `Mariyam-Riaz`, Cloudflare `mariyamriaz.outreachnest@gmail.com`).

## Gate 0: a source (nothing below is useful without it)
A written yes from at least one source. Keep the email. Note who, when, which pages or feed, and any conditions. Prefer a JSON feed over web pages.

## Step 1: Apps Script (**APPROVAL**)
Follow `docs/apps-script-install.md`, part A, exactly. Both route lines pass `body`. Add to the live file; do not replace it. Record the active version first (rollback target).
Check: Executions show no errors; a wrong secret returns `Unauthorized.`

## Step 2: merge PR #13 (**APPROVAL**, this deploys)
Merging `main` deploys the Worker and adds the cron trigger `30 * * * *`. First record the active Worker version (rollback target; `c41c069d` on 27 Dec).
Check: the deploy run succeeds; Triggers shows both crons; `/market` loads; after the next :00 run Fuel and Brent status are normal. The collector stays off.

## Step 3: configure one source (**APPROVAL**)
Mariyam adds the Worker secret `SOLAR_MARKET_FEEDS` herself:
```
[{"name":"<source>","permission":"<who, when>","url":"https://<their feed>"}]
```
Web pages instead of a feed: see `docs/solar-collector.md`, "Configure a source". Start with one source and one page. Leave `SOLAR_MARKET_PUBLIC` unset.

## Step 4: first real run (**APPROVAL**)
Sign in as solar admin, open Automatic Updates, press Enable, then Run Now.
- Look at Cloudflare metrics for CPU-limit errors, for both the Worker and the Durable Object. If the run fails on CPU: stop. Either use a JSON feed only, or move to Workers Paid (from 5 USD a month, a purchase the owner decides).
- Open the "Solar Market" tab. Compare every row (or at least 10 across categories) with the source page: model, brand, spec, price, unit, GST, URL, date. One wrong value: Disable, delete the wrong rows, report.

## Step 5: publish (**APPROVAL**)
Set `SOLAR_MARKET_PUBLIC=yes`. There is one switch for all collected items; there is no per-record approval. Check `/market` shows source, date and range.

## Acceptance checklist
| # | Proof | Result |
|---|---|---|
| 1 | Run Now produces a new history entry and a source request | |
| 2 | An authorized real site gave current prices | |
| 3 | Sheet values match the source page | |
| 4 | Rows are in the real "Solar Market" tab | |
| 5 | Status shows success (the run re-reads the tab) | |
| 6 | Second Run Now adds no duplicate row | |
| 7 | Next day's scheduled run appears without a click | |
| 8 | Public board shows the items | |
| 9 | Add, Edit, Delete of one ZZ-TEST record works, then remove it (**APPROVAL**) | |
| 10 | Fuel, Brent and licensing checks as before | |

The project is complete only when all ten are filled from live evidence.

## Rollback
1. Press Disable (stops all collection).
2. Worker: roll back to the recorded version, **and delete the `30 * * * *` trigger** or revert the merge on `main`. A version rollback may keep the trigger, and the old code would then run the hourly jobs twice an hour.
3. Apps Script: select the recorded version in Manage deployments.
4. The "Solar Market" tab can stay; nothing else reads it.
