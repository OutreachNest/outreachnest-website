# Real Google Sheets validation (non-production)

Run `solar_sheet_selftest.gs` as described in its header. Never add it to the production project.

Not covered by the script; check by hand in a copy of the live project (test spreadsheet, test secrets, its own test deployment):

1. `doPost` order: secret check, then `solar-read-v2`, then the script lock, then the other solar routes inside the lock.
2. Two saves of the same record sent at the same moment: one waits or gets "Server busy"; no duplicate row.
3. Stop an execution during a save (editor > Executions): the row must not read as verified.
4. `?type=solar&solar=2` on the test web app URL returns six fields only; a POST with a wrong secret returns no rows.
