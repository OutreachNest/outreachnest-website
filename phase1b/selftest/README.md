# Real Google Sheets validation (non-production)

Never add `solar_sheet_selftest.gs` to the production project "OutreachNest Fuel Rates". Never use a real secret or spreadsheet.

## Setup (owner)
1. script.google.com > New project (standalone, not opened from a spreadsheet).
2. Put `solar_sheet_selftest.gs` in one file and `../apps_script_v40_solar.gs` in a second file. Delete the default empty function.
3. Project Settings: time zone Asia/Karachi. Add no script properties; the test keys are generated.
4. The script creates its own spreadsheets. It refuses to run if the project has web app handlers, is attached to a spreadsheet, or has any other script property.

## Automated (real Sheets)
Run `runSolarSheetSelfTest`. Every line must be PASS and the last line `ALL CHECKS PASSED`. INFO lines report how Sheets stored dates.

## Manual concurrency
Run `selftestHoldLock`. Within 60 seconds run `selftestWhileLocked` from a second tab. Expect PASS (write and read both busy).

## Manual interruption
Run `selftestInterrupt` and wait about 6 minutes. "Exceeded maximum execution time" is expected. Then run `selftestAfterInterrupt`. Expect PASS: the row reads `unconfirmed`, the hold is present, and a re-save recovers it.

## Not covered; needs a test copy of the live project with its own test deployment
1. `doPost` order: secret check, then the two solar lines, then the script lock.
2. `?type=solar` returns six fields only; a POST with a wrong secret returns no rows.
3. Two saves sent over HTTP at the same moment: no duplicate row.

Afterwards delete the test spreadsheets and the project.
