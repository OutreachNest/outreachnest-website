# Solar Phase 1B: owner execution sheet

For Mariyam. Nothing here changes production. Merge stays blocked until parts A to E are done and recorded.

## A. Create the test project
1. Sign in to Mariyam's Google account. Go to script.google.com > **New project**. Do not open it from a spreadsheet.
2. Name it `ZZ Solar self-test`.
3. Delete the default code. Paste `apps_script_solar_patch.gs` (repository: `phase1b/apps_script_v40_solar.gs`) into that file.
4. Add a second script file and paste `solar_sheet_selftest.gs`.
5. Project Settings: time zone **Asia/Karachi**. Add **no** script properties. Do not deploy it.
6. Save. The first run asks for permission to use spreadsheets: check the project name, then allow.

## B and C. Run in this order, and expect

| # | Function | Expected |
|---|---|---|
| 1 | `runSolarSheetSelfTest` | 58 `PASS` lines, no `FAIL` line, last line starts `ALL CHECKS PASSED` |
| 2 | `selftestHoldLock` in tab 1, then within 60 s `selftestWhileLocked` in a second tab | Tab 2: `PASS write: Server busy … \| read: Server busy …` |
| 3 | `selftestInterrupt` | Ends with "Exceeded maximum execution time" after about 6 minutes (expected) |
| 4 | `selftestAfterInterrupt`, at least 9 minutes after starting step 3 | `PASS interrupted row: unconfirmed, hold present, registry matches row` |

Step 1 includes, on real Sheets: stored types and text; restore of values, formulas and number formats; moved-row recovery; identity collision and Unicode forms; and registry read and write failure. The last two failures are **injected by the test**, not real Google quota errors. Lock contention and interruption are only proven by steps 2 to 4.

## D. Record (no secrets, no property values)
- Date and time, and the commit of the two files.
- Step 1: the whole log, including `INFO` lines.
- Step 2: both log lines, and that they were two separate executions (Executions page).
- Step 3: the status and duration shown on the Executions page.
- Step 4: the last log line.
- Any error dialog, word for word.

## E. Inspect the live `doPost` (read only)
Follow "Inspecting the live doPost" in `INSTALL.md`. Type, run and deploy nothing. Record the answers, the current deployment version, and whether any property name starts with `SOLAR_`.

## F. Stop conditions
Stop and report; do not install or merge if:
- any line says `FAIL`, or step 1 does not end `ALL CHECKS PASSED`;
- step 3 finishes normally, or step 4 says the execution was not interrupted;
- the live project has no `body` variable in `doPost`, handles `solar-` actions earlier, uses another secret property name, is missing a helper listed in `INSTALL.md`, or already has a clashing function name (including `solarProps_`);
- any property name starting with `SOLAR_` already exists in the live project.

`TOO EARLY` is not a failure: wait and run again.

## G. Cleanup
1. In Drive, delete every spreadsheet named `ZZ Solar …`, then empty the trash.
2. Delete the `ZZ Solar self-test` Apps Script project.

## After all gates pass
Installation (`INSTALL.md`, "Steps") needs separate approval, and comes **before** merge. Merging PR #5 deploys the Worker to production.
