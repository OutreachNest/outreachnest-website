# Solar Price Manager

The editor (✏️ on the Solar board) has four tabs. Sign-in uses the existing Solar Verifier accounts.

| Tab | Who | What it does |
|---|---|---|
| Add New | editor, admin | New evidence-backed record. Asks before overwriting an existing category + name. |
| Edit Existing | editor, admin | Searchable table. Loads a record into the form and saves the same row. |
| Delete Records | admin | Confirmation shows name, model and price. The Sheet is read again to confirm removal. |
| Automatic Updates | status: any verifier; controls: admin | Enable, Disable, Run Now, history, pending and failed records. |

## Edit rules (enforced by the Worker)
- The item name is the record ID and cannot be changed.
- Any change to price or evidence needs the "re-checked" tick. Legacy rows always need it.
- The verification date is never filled in or moved automatically, cannot move back, and keeps the 14-day limit.
- The row must still match what was loaded (price and date). This check is not a lock: two saves in the same second can both pass.
- Category changes are admin-only. The record is saved in the new category first, then the old row is deleted. If the delete fails, both rows remain and the editor says so.
- Audit records (KV `solar_audit:*`, 400 days) hold the verifier, outcome and the values before the edit.

## Automatic collection
- Off by default. It runs only when an admin enables it AND `SOLAR_MARKET_FEEDS` lists a feed with written permission.
- Collected prices are Pending. They go to the separate "Solar Market" tab and are not public. Publishing one means checking the evidence and saving it with Add New.
- `SOLAR_MARKET_PUBLIC=yes` would show the collected price range publicly. Leave it unset.
- Records whose name starts with `ZZ-TEST` are never public.

### Feed format (JSON over HTTPS)
`{"published":"YYYY-MM-DD","items":[{"category":"panel|inverter|battery","model":"…","spec":"…","unit":"PKR/W|PKR/unit","price":0,"city":"optional","available":true}]}`

`SOLAR_MARKET_FEEDS`: `[{"name":"…","url":"https://…","permission":"who allowed it, and when"}]`

## Not included / still needed
| Item | Status |
|---|---|
| Written permission from a price publisher or distributor | Missing. No source is configured. |
| A JSON feed URL (and its API key, if any) in the format above | Missing. Sources with other formats need a new adapter. |
| `SOLAR_MARKET_FEEDS` Cloudflare secret | Not set. |
| Apps Script "Solar Market" routes (`solar-market-read`, `solar-market-upsert` in `Code.gs`) | In the repo; not installed in the live script. Needed before the first run. |
| Apps Script line for brand/model edits (below) | Not installed. |
| Brand, model or specs from a feed | The feed carries `model` and `spec` only; there is no brand field. |

## Migration
No data migration. Columns, Sheet and secrets are unchanged.
1. Merge the PR; the Worker deploys from `main`.
2. Optional, for brand/model edits: in the Apps Script, add `body.identityChange !== true && ` to the start of the `identity_conflict` condition in `handleSolarWrite_` (see `phase1b/apps_script_v40_solar.gs`), then deploy a new version of the same deployment. Until then those edits are refused and nothing is written.

## Rollback
1. Cloudflare → Workers → Deployments → roll back to the previous version, then revert the merge commit on `main` so the next push does not redeploy it.
2. Apps Script: Manage deployments → select the previous version. The added line has no effect without the new Worker.
3. KV `solar_auto_enabled` is ignored by the old Worker.

Note: after rollback the old Worker shows `ZZ-TEST` records again if any exist, and serves the Solar Market range again if that tab has data.

## Test report (27 Dec 2026)
All results are **simulated**: real Worker code and the repository Apps Script in a sandbox, fake Sheet, KV, feeds and accounts, headless Chromium. **No production test was run.**

Run: `sh tests_price_ext/run_all.sh` (with `set -e` relaxed so every suite runs).

- New: `solar price manager` 41/41, `solar manager browser` 14/14.
- Existing suites pass except three failures that also occur on `main`: brent-reliability 1, solar admin security 2 (byte-identity checks against an old baseline).
- Changed existing tests: fixtures renamed from `ZZ-TEST` to `QA-ITEM` (ZZ-TEST is now hidden from the public); the Solar Market test enables automation and opts in to the public range; the page fetch-list test allows `/api/solar-auto/status`.

| Requested check | Result |
|---|---|
| Add, edit, no duplicate, delete, Sheet read-back, audit | Pass (simulated) |
| Invalid price and date, unauthorized access, replay | Pass (simulated) |
| Duplicate collection, collector failure and recovery | Pass (simulated) |
| Automatic data cannot bypass verification | Pass (simulated) |
| Fuel and Brent unaffected | Existing suites as above (simulated) |
| Production add/edit/delete with a verifier sign-in | **Not run** |
