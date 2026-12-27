# Solar price collector

Status: built on a branch. Not merged, not deployed, never run against a real website. **Automatic Updates is not operational.**

**The framework is not operational until an authorized real source has been fetched successfully, its data has been written to the actual Google Sheet, and that data has been read back from it.** Passing tests do not change this.

## Flow
Source -> extractor -> category adapter (panel, inverter, battery) -> validation -> "Solar Market" tab (append only) -> read-back -> KV -> `/api/solar-market`.
Runs from the existing hourly cron (once per PKT day, only while enabled) and from Run Now. Manual Add/Edit/Delete use a different tab and are unchanged.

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
1. Written permission. 2. Install the Apps Script routes (`docs/apps-script-install.md`, part A; if a "Solar Market" tab with 11 columns exists, rename it first).
3. Merge and deploy. 4. Set the secret; enable; Run Now. 5. Compare the Sheet rows with the source pages, then decide on public display.

## Production state (read-only check, 27 Dec 2026, about 20:55 PKT)
| Link in the chain | State |
|---|---|
| This Worker code | Not deployed (`main` has the earlier JSON-only collector) |
| Apps Script `solar-market-read` / `solar-market-upsert` | **Absent** from the live project (102,035 characters, SHA-256 `3fc7b7417a6ad859…`) |
| `SOLAR_MARKET_FEEDS`, `SOLAR_MARKET_PUBLIC` | Not set on the Worker |
| `APPS_SCRIPT_URL`, `FUEL_API_SECRET` | Present (value of the secret not read) |
| Cron trigger | Present, hourly |
| Authorized source | None |

## Tests are simulated
`tests_price_ext/test_solar_collector.mjs` runs the real `_worker.js` and the repository `Code.gs` together, through `/api/solar-auto/run` and `scheduled()`. Google Sheets, KV, the network and the source pages are stand-ins (synthetic fixtures). **Actual live-source tests: none.** The Run Now button's call to the route was checked by reading `market.html`; no browser test clicks it with a source configured.

## Security review (self-review by the author, not independent)
Checked: admin session and same-origin needed for Run/Enable/Disable; no request without a recorded permission; HTTPS and listed host only for HTML; no redirects for HTML or JSON; source URLs (which may hold keys) not sent to the browser; formula-like text dropped and new cells stored as text; public and editor output escaped.

Fixed in this review: JSON sources followed redirects; a `robots.txt` rule with many `*` could stall the cron.

Open, to decide before enabling a source:
- Some HTML patterns slow down quadratically on broken markup (32,000 unclosed `<script>` tags: about 1.1 s in Node). A broken or hostile 1.5 MB page could exhaust the CPU limit, and this cron invocation also starts the Fuel, Brent and other jobs.
- The page size limit is applied after the download completes.
- JSON/API sources are not checked against `robots.txt`.
- `permission` is free text; the code cannot verify that permission was really given.
- Run Now and the cron have no shared lock. Apps Script locking and row identity prevent duplicate rows, but one run's status can overwrite the other's.
