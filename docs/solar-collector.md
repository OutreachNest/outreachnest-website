# Solar price collector

Status: built on a branch. Not merged, not deployed, never run against a real website. **Automatic Updates is not operational.**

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
