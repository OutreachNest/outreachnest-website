# Real Google Sheets validation (non-production)

| What | Where it runs | What it proves |
|---|---|---|
| `tests_price_ext/*.mjs`, including the self-test "smoke" test | Node, with an in-memory stand-in for Sheets, locks and properties | Code logic only. Nothing about real Google services. |
| The three procedures below | A real Apps Script project and real spreadsheets | Real Sheets, Properties, LockService and the execution time limit. **Not yet run.** |

Never add `solar_sheet_selftest.gs` to the production project "OutreachNest Fuel Rates". Never use a real secret or spreadsheet.

## Authorization
The test asks for one scope only: `https://www.googleapis.com/auth/spreadsheets.currentonly` (the spreadsheet the script is bound to). It is set in `appsscript.json` here and checked by the smoke test. Never approve a request for `.../auth/spreadsheets` (all your spreadsheets) or any Drive scope: stop and report it.

## Setup (owner)
1. Google Sheets > new **blank** spreadsheet. Name it `ZZ Solar self-test`.
2. In it: Extensions > Apps Script. This creates a bound project. Do not use script.google.com > New project.
3. Replace the default code with `../apps_script_v40_solar.gs`; add a second script file with `solar_sheet_selftest.gs`.
4. Project Settings: tick "Show appsscript.json manifest file in editor". Replace that file's contents with `appsscript.json` from this folder. Save. Add no script properties; the test keys are generated.
5. Project Overview > Project OAuth Scopes: it must list `.../auth/spreadsheets.currentonly` and nothing else. Check the same on the permission screen before allowing.
6. The script works only in this spreadsheet, in tabs `ZZ-run` and `ZZ-interrupt` (each is replaced on a new run). It refuses to run if the project has web app handlers or another script property, if it is not bound, if the spreadsheet name does not start with `ZZ Solar self-test`, or if another tab holds data. Loading it defines no live function name.

If a run fails or times out, run it again (test markers are cleared at the start).

## Automated (real Sheets)
Run `runSolarSheetSelfTest`. Every line must be PASS and the last line `ALL CHECKS PASSED`. INFO lines report how Sheets stored dates.

## Manual concurrency
Run `selftestHoldLock`. Within 60 seconds run `selftestWhileLocked` from a second tab. Expect PASS (write and read both busy).

## Manual interruption
1. Run `selftestInterrupt`. It should end with "Exceeded maximum execution time" after about 6 minutes.
2. At least 9 minutes after starting it, run `selftestAfterInterrupt`. Do not run anything else in between.

| Last log line | Meaning |
|---|---|
| `PASS interrupted row: unconfirmed, hold present, registry matches row` | The execution stopped after the row was written and registered, before the hold was released, and a re-save recovered it |
| `TOO EARLY` | Wait the stated time and run it again |
| `FAIL: the execution was NOT interrupted` | Both waits finished (a longer time limit). Nothing is proven; report it |
| `FAIL: selftestInterrupt never reached the stall point` | Report it with the first run's log |

This covers one stopping point only. A stop in the middle of writing the cells cannot be produced on demand.

## Not covered; needs a test copy of the live project with its own test deployment
1. `doPost` order: secret check, then the two solar lines, then the script lock.
2. `?type=solar` returns six fields only; a POST with a wrong secret returns no rows.
3. Two saves sent over HTTP at the same moment: no duplicate row.

## Cleanup
1. Record the date, the last log line of each run and any FAIL lines. Do not copy property values.
2. In Google Drive, delete the `ZZ Solar self-test` spreadsheet (its bound script and script properties go with it), then empty the trash.
