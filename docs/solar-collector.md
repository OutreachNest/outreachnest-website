# Solar price collector

Status: built on a branch. Not merged, not deployed, never run against a real website. **Automatic Updates is not operational.**

**The framework is not operational until an authorized real source has been fetched successfully, its data has been written to the actual Google Sheet, and that data has been read back from it.** Passing tests do not change this.

## Flow
The collection itself runs inside a Durable Object (instance `solar-market-exec-v1` of `SvLimiter`); the Worker only passes the request on.

Source -> extractor -> category adapter (panel, inverter, battery) -> validation -> "Solar Market" tab (append only) -> read-back -> KV -> `/api/solar-market`.
Runs from its own cron trigger at :30 (once per PKT day, only while enabled) and from Run Now. The hourly :00 trigger keeps the Fuel, Brent and other jobs. Manual Add/Edit/Delete use a different tab and are unchanged.

## Configure a source (`SOLAR_MARKET_FEEDS`, only after written permission)
```
[{"name":"Shop name","permission":"who allowed it, when","type":"html","adapter":"roshanex",
  "pages":[{"category":"inverter","url":"https://roshanex.pk/…"}]}]
```
- JSON/API source: `name`, `permission`, `url`.
- Profiles: `roshanex`, `w11stop`, `solarpriceinpakistan`, `pakistansolarprices`. Extractors: `jsonld`, `woocommerce`, `table` (these need `host`).
- `gst` may be set only to what the source stated in writing. At most 6 sources, 6 pages each.

## Rules
- No permission recorded: no request. Only the listed host; redirects are not followed; robots.txt is obeyed.
- A page needs its own date, at most 14 days old. The fetch date is never used as the price date.
- Jumps above 25% and disagreeing sources are held. A failed source is retried up to twice the same day.
- Public display needs `SOLAR_MARKET_PUBLIC=yes`. Items are shown as a market range with source and date, not as verified records.

## Not verified
- Profiles have not been run against their sites. Check the first authorised run by hand against the pages.
- Cloudflare CPU time for large pages. If the plan's limit is exceeded the run fails; measure on the first run.
- Some sites may refuse requests from Cloudflare.

## To go live
Follow `docs/solar-go-live.md` (approvals, steps, acceptance checklist, rollback). If a "Solar Market" tab with 11 columns exists, rename it first.

## Sources (terms checked 27 Dec 2026; none has given permission)
| Source | What its pages or terms say | Contact |
|---|---|---|
| roshanex.pk | Panel, inverter, battery prices with update dates; written authorization required | info@roshanex.pk |
| w11stop.com | Prior written consent required; some pages contradicted each other | info@w11stop.com |
| solarpriceinpakistan.com | No copying without written permission | contact form |
| pakistansolarprices.com | No republishing or commercial use; dates doubtful | info@pakistansolarprices.com |
| solarpricepakistan.com.pk | Credited reference of the index allowed; substantial commercial reproduction needs written permission; automation not addressed | info@solarpricepakistan.com.pk |
| solarguide.pk | Attributed quoting allowed; no substantial copying or scraping; price ranges, some dates old | info@solarguide.pk |

No authorized API or JSON feed was found for any of them. No profile has been run against a real page.

## Production state (read-only check, 27 Dec 2026, about 20:55 PKT)
| Link in the chain | State |
|---|---|
| This Worker code | Not deployed (`main` has the earlier JSON-only collector) |
| Apps Script `solar-market-read` / `solar-market-upsert` | **Absent** from the live project (102,035 characters, SHA-256 `3fc7b7417a6ad859…`) |
| `SOLAR_MARKET_FEEDS`, `SOLAR_MARKET_PUBLIC` | Not set on the Worker |
| `APPS_SCRIPT_URL`, `FUEL_API_SECRET` | Present (value of the secret not read) |
| Cron trigger | Hourly only; the :30 trigger arrives with a deploy |
| Workers plan | **Free: 10 ms CPU per invocation** (dashboard, 27 Dec) |
| Authorized source | None |

## Tests are simulated
`tests_price_ext/test_solar_run_lock.mjs` covers simultaneous starts, expiry, failures, stale owners, late results and the Sheet fence. `tests_price_ext/test_solar_collector.mjs` runs the real `_worker.js` and the repository `Code.gs` together, through `/api/solar-auto/run` and `scheduled()`. Google Sheets, KV, the network and the source pages are stand-ins (synthetic fixtures). **Actual live-source tests: none.** `tests_price_ext/test_solar_manager_browser.mjs` clicks Enable and Run Now in headless Chrome with a synthetic source and checks the row is written and read back.

## Security review (self-review by the author, not independent)
Checked: admin session and same-origin needed for Run/Enable/Disable; no request without a recorded permission; HTTPS and listed host only for HTML; no redirects for HTML or JSON; source URLs (which may hold keys) not sent to the browser; formula-like text dropped and new cells stored as text; public and editor output escaped.

Fixed in review: JSON sources followed redirects; a `robots.txt` rule with many `*` could stall the cron; quadratic HTML parsing; size limit applied only after download.

## Run lock and fencing (Run Now vs cron)
- **Where:** the existing Durable Object class `SvLimiter` (binding `SV_LIMITER`, SQLite-backed), separate instance `solar-market-run-v1`. No new binding or migration. KV is not used for the lock or the run status.
- **Atomicity:** a Durable Object name maps to one single-threaded instance; each lock operation also runs inside `blockConcurrencyWhile`, so check-and-write is one step. Acquisition returns the run status in the same step, so the once-a-day check cannot race.
- **Ownership:** each run has a random run ID and a rising token. Status, the public snapshot and release need both, on an unexpired lease (5 minutes, renewed before each source and Sheet call). A run that loses the lease writes no status or snapshot and stops.
- **Recovery:** released on success and failure. A run killed by the CPU limit cannot release; the lease expires after 5 minutes.
- **Sheet:** a Durable Object cannot control a write made elsewhere, so `Code.gs` keeps the highest token (`SM_FENCE` script property) under the script lock and refuses older ones. The Worker refuses a script that does not echo the token. If `SM_FENCE` is edited to a value above the current time, collector writes are refused until the property is deleted.
- **Refused run:** "already running" (HTTP 409 `already_running`); the active run's status is not touched. **Lock unreachable:** nothing is fetched or written.
- **Not covered:** hand edits in the Sheet. A run whose lease expires with no successor may have a Sheet write that already left still applied (the next run reads it back). KV is eventually consistent, so the public board can lag about a minute.

## Parsing and limits
The page is read in one forward scan (`smScan`), with no backtracking patterns over the whole page. A page over a limit, or with an unclosed tag, comment, script or style, is rejected and nothing from it is used.

| Limit | Value |
|---|---|
| HTML / JSON / robots.txt, stopped while downloading | 1.5 MB / 500 kB / 100 kB |
| All sources in one run | 4 MB |
| Tags per page / one tag | 30,000 / 64 kB |
| Price entries per page / structured data | 600 / 500 kB and 20,000 nodes |
| robots.txt rules | 1,000 |

## Isolation
Scheduled collection starts only from the `30 * * * *` invocation and runs in the Durable Object. A CPU-limit stop there cannot stop the `0 * * * *` jobs. The attempt is recorded before the work, so a stopped run waits about 6 h instead of repeating hourly. Deploying this adds one cron trigger (Free plan: 5 per account).

## Measured (27 Dec)
`workerd` through miniflare, wall time for one collector run with local stand-ins: 200 kB page 46 ms, 600 kB 60 ms, 1.45 MB 96 ms, 32,000 unclosed `<script>` 26 ms (978 ms before). Parse alone in Node: 600 kB about 5 ms warm, 8 ms cold; 1.45 MB about 18 ms. After the move into the Durable Object (wall time): 200 kB 91 ms, 600 kB 96 ms, 1.45 MB 151 ms.

**Local runtimes do not enforce or report the plan's CPU limit, and edge CPU time is not measured.** Cloudflare documents a 30 s default CPU limit for SQLite-backed Durable Objects, but the same page also says Workers plan limits apply to them. Treat the Free plan as unproven until the first real run. If it fails: use JSON feeds only, or move to Workers Paid.

## Open risks
| Risk | State |
|---|---|
| CPU on the Free plan | **Open.** Collection moved into a Durable Object; unproven until measured after deploy |
| JSON/API sources are not checked against `robots.txt` | **Open** (confirmed: only the feed URL is requested). Decide: apply robots, or treat a written API permission as covering it |
| Permission evidence | **Open.** Any non-empty text is accepted (confirmed with `"x"`). Keep the written permission outside the Worker and review it before adding a source |
| Run Now and cron overlap | **Fixed in this branch**, tested locally (simulated suite and `workerd`); not verified on Cloudflare or a live Apps Script |
| Run Now CPU | Run Now passes the work to the same Durable Object; same open question |
