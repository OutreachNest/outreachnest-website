# Installing the Solar patch (needs separate approval)

## Status (26 Dec 2026)
- **The Solar Phase 1B patch is NOT installed, and the Worker in this branch is NOT deployed.**
- **Live Apps Script: Version 40** ("v40 - Brent Sheet read-back and newest-first", 26 Dec 8:49 PM PKT). Editor `Code.gs`: 63,816 characters, SHA-256 `a7f214296e0bf94060e904a0d296420d6140b2b22d9cdbd153d88a328f54cb05`. Version 39 instructions are obsolete.
- Read-only checks on v40, 26 Dec: one `doPost` (line 395; `body` parsed on lines 401-402; secret check follows at line 404); each of the six required helpers exists once; the only name clashes with the patch are `readAllSolarRows_` and `handleSolarPost_`.
- `SOLAR_SIGNING_SECRET`: **absent**. No `SOLAR_REC_` or `SOLAR_HOLD_` properties.
- The repository `Code.gs` is **not** the live file (it also holds the Solar Market block, which is not installed). Never paste it.
- The web app URL in `wrangler.toml` is the v40 deployment. Two older deployments are also still active (Version 2 and Version 1, 28 Nov). Their code and access settings have not been inspected.
- The real-Sheets self-test, lock and interruption checks passed on 24 Dec; the patch and self-test files are unchanged since. Interruption was tested at one point only: after the row write and registry registration, before hold removal.
- **Not tested:** the patch inside the live project, the deployed web app with the patch, and the Worker-to-Apps-Script Solar path end to end.

## Approvals needed before starting
Each needs the owner's explicit approval: (a) editing and deploying the live Apps Script, including the sheet change made by `setupSolarColumnsV40`; (b) creating the Script Property `SOLAR_SIGNING_SECRET`; (c) merging the PR, which deploys the Worker. Approval of one is not approval of another.

## The only change to `doPost`
In v40, add two lines after line 402 (before the line 404 comment "Authenticate"), that is, directly after the request is parsed into `body`, after the `catch (pe)` line and before "Authenticate":

```diff
   var body;
   try { body = JSON.parse(e.postData.contents); }
   catch (pe) { return jsonOut_({ ok: false, error: 'Invalid JSON: ' + pe.message }); }
+  if (body && body.action === 'solar-read-v2') { return handleSolarRead_(body); }
+  if (body && /^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }
```

Change nothing else in `doPost` or `doGet`. The old solar route lower down becomes unreachable. Fuel, Brent, LPG and unknown actions continue to the same code as before. Each handler checks `FUEL_API_SECRET` and takes the script lock itself, so no lock is nested.

## Inspecting the live `doPost` (owner, read-only, before any change)
Done on v40 on 26 Dec (see Status). **Repeat it immediately before installing.**
1. Sign in as the account that owns the Apps Script project "OutreachNest Fuel Rates". Open the project; do not type, run or deploy anything.
2. Confirm it is the correct project: under Deploy > Manage deployments, the deployment ID must match the one in `APPS_SCRIPT_URL` (`wrangler.toml`). Record the deployment ID and version number.
3. Search all files for `function doPost`. There must be exactly one.
4. Check (no secret values):
   - The request is parsed into a variable named `body`.
   - Nothing before or at that line handles `solar-` actions or returns early for them.
   - The secret check reads `FUEL_API_SECRET`.
   - Under Project Settings > Script properties, no name starts with `SOLAR_` (names only).
   - There is exactly one each of `getSolarSheet_`, `jsonOut_`, `todayStr_`, `validSolarCategory_`, `validSolarName_`, `validSolarPrice_`. The patch calls all six.
   - Apart from `readAllSolarRows_` and `handleSolarPost_`, no live function or `var` shares a name with one in the patch.
   - In the "Solar Prices" tab, no two rows have the same category and name. The patch refuses to update or delete such rows.

**Stop and do not edit** if the active version is not 40, if `Code.gs` does not match the length and SHA-256 under Status, or if any check above gives a different answer. Share the `doPost` code, with secrets removed, for review. 

## Rollback plan (record before installing)
Do not start until all of these are saved outside this public repository:
- the deployment ID and the current version number (40);
- a copy of **every** file in the Apps Script project, including `appsscript.json`;
- a **fresh** private copy of the spreadsheet, made just before installing and opened to confirm its three tabs and 9 Solar rows (the 26 Dec 20:20 copy is an older fallback);
- the current `main` commit and the active Worker version;
- the row count of "Solar Prices", and the current replies of the web app URL (fuel history: entry count and latest date) and of the same URL with `?type=solar`.

The rollback steps are at the end of this file.

## Steps
Stop all Solar editing until step 9 is done.
1. Self-test: passed on 24 Dec. If `apps_script_v40_solar.gs` or the self-test files have changed since, run it again (`selftest/README.md`, narrow `spreadsheets.currentonly` scope) and do not continue unless every check passes. The patch that was tested has SHA-256 `a9d7365a494ee4eda05031b7c4e2b423b1cd3632ace1f56f73a6cfb2cf0f631d`.
2. Repeat the inspection and save the rollback items above.
3. With approval, add the script property `SOLAR_SIGNING_SECRET`: a new random value of 32+ characters, different from `FUEL_API_SECRET`. Enter it directly in Script Properties. Never put a secret value in chat, logs, screenshots, the PR or a commit.
4. Replace `readAllSolarRows_` and `handleSolarPost_` with the whole of `apps_script_v40_solar.gs`, then add the two `doPost` lines. Do not paste the repository `Code.gs`. Time-driven triggers and editor runs use the saved editor code at once, not the deployed version, so save only the complete change.
5. Run `setupSolarColumnsV40` once. It adds the F-O headers (and columns if needed) to "Solar Prices". Confirm existing rows are unchanged.
6. Check the route before deploying. Add this as a temporary script file, run `zzCheckSolarRoute` once, then delete the file. It calls `doPost` in the editor, only reads, and logs no secret or price:

```javascript
function zzCheckSolarRoute() {
  var secret = PropertiesService.getScriptProperties().getProperty('FUEL_API_SECRET');
  var out = doPost({ postData: { contents: JSON.stringify({ action: 'solar-read-v2', secret: secret }) } });
  var r = JSON.parse(out.getContent()), states = {};
  (r.items || []).forEach(function (i) { var s = i.status || 'legacy'; states[s] = (states[s] || 0) + 1; });
  Logger.log(JSON.stringify({ ok: r.ok, solarSchema: r.solarSchema, count: r.count, states: states, error: r.error }));
}
```

   Expected before any evidence is entered: `ok` true, `solarSchema` 2, `count` equal to the recorded row count, every row `legacy`. Anything else: stop and roll back.
7. Deploy a **new version of the existing deployment** (the URL does not change). Record the new version number and the deployment ID.
8. Check the deployed web app with the current Worker, before merging: fuel history and `?type=solar` match what was recorded (each Solar item has `sheetRow`, `category`, `name`, `price`, `unit`, `updatedAt`), the public site is unchanged, and Executions shows no errors, including later trigger runs. These checks do not exercise Fuel, Brent or LPG writes; do not create test rows for them.
9. With separate approval, merge (deploys the Worker) and confirm the workflow run succeeded. PR #5 conflicts with `main` on its own: first fast-forward its branch to the reviewed integration commit (`git push origin <commit>:feature/solar-phase1b-verified-records`), then merge. Then:
   - `/api/solar` in a private window returns no unverified rows, so it is empty until evidence is entered; the public board then shows only the external rates link.
   - As a `solar_admin` verifier, save one clearly marked `ZZ-TEST` record with evidence. It is **public while it exists**. The save must succeed and `/api/solar` must list it, which exercises both the write and read paths.
   - Change its price by hand in the Sheet. Within about a minute it must leave `/api/solar`.
   - Cleanup delete it from the editor. Confirm the row count and the original rows match the record.
   - If any of these fails, stop Solar editing and roll back.

## Hand edits are not locked out
`LockService` only makes script executions wait for each other. It does not block a person, or another tool, editing the spreadsheet, and Apps Script offers no transaction or compare-and-write. The script looks at a row immediately before writing, restoring or deleting it; an edit landing between that look and the change is not detected. The only safeguard for that instant is the operating rule: do not edit the "Solar Prices" tab while the editor is in use. Limiting who can edit the spreadsheet helps; sheet protection cannot exclude the owner.

## A delete that does not happen
The registry entry is cleared before the row is deleted. If the delete then does not happen and the entry cannot be put back, the reply is `record_not_registered`: the row is still there and is not public. Save the record again.

## Registry keys from earlier revisions
Revision 9 changed how the `SOLAR_REC_` / `SOLAR_HOLD_` key is built. No revision was installed in production, so no migration is expected. The 23 Dec inspection found no property name starting with `SOLAR_`; confirm that again before installing.
If a project did run revision 8 or earlier: names without `|` or `\`, already in normal Unicode form and without invisible characters, keep the same key. For any other name the old entries are ignored, so the row is not public (`superseded`) until saved again; `solarPruneRegistry` removes the old entries.

## Recovery required
A save can answer `restore_failed: recovery required`. The script could not prove that the row at that position is still the one it wrote (rows were moved or edited during the save), so it changed nothing there. The record is held and is not public.
1. Stop Solar editing and open the Sheet. Find the record by category and name, and compare version history for the rows around it.
2. Correct the cells by hand. Then save the record again from the editor, or delete it from the editor. Either releases the hold.

This check and the following write are two separate calls: a hand edit made in the instant between them cannot be excluded. Do not edit the tab while the editor is in use.

## Order, and why
The script goes first, the Worker second. Merging the PR **is** the production Worker deploy (`deploy.yml` runs `wrangler deploy` on every push to `main`). The new script is designed to work with the current Worker: legacy rows behave as before, but it refuses to update or delete duplicated records. The new Worker with the old script cannot save or delete anything and publishes nothing as verified. These combinations were tested only against a fake Sheet.

## Rollback: Worker only (script stays)
1. Stop Solar editing.
2. Revert the merge commit through a pull request to `main`; merging it deploys the previous Worker. Confirm the workflow run succeeded.
3. Open the public board once (refreshes the stored copy). Keep the new script: it blocks the old Worker from changing or deleting verified rows.
The old Worker shows all rows again, including unverified and held ones (today's behaviour).

## Rollback: Apps Script (before the merge, or after the Worker rollback)
1. Stop Solar editing.
2. Deploy > Manage deployments > edit the existing deployment > select the version recorded before installation. The URL does not change.
3. Restore the editor files from the saved copy and save. Changing the deployment version alone leaves the patch in the editor code, which triggers still run.
4. Repeat the step 8 checks.
5. Roll the Worker back first if it was merged: the new Worker with the old script shows no verified records.
6. Leave columns F-O and `SOLAR_SIGNING_SECRET` in place; do not edit evidence rows with the old script. Before installing the patch again, delete all `SOLAR_REC_*` and `SOLAR_HOLD_*` properties and save each record again.

## Replay protection and its limits
The registry `SOLAR_REC_<category|name>` holds the signature of the current saved version. An older, or deleted-through-the-editor, version put back in the Sheet shows as `superseded` and is not public. No migration is needed because production has no signed rows yet; there is deliberately no bulk "register existing rows" function.

Not covered:
- A row edited or deleted **by hand** and then put back exactly as last saved is verified again. To withdraw a record, delete it through the editor.
- Anyone who can edit the script project can read the secret and rewrite the registry.

## Registry capacity and cleanup
Apps Script limits (developers.google.com/apps-script/guides/services/quotas): 500 KB per property store, 9 KB per value, 50,000 property reads/writes a day (consumer) or 500,000 (Workspace).
- One record is one property of about 10 + identity + 44 characters: roughly 3,000 records with the longest names, about 6,000 with typical ones. Editor deletes remove the entry; only rows removed by hand leave one behind.
- Run `solarRegistryReport` from the editor to see the size, and `solarPruneRegistry` to remove entries whose record has no row. Pruning cannot make a row verified; a row put back afterwards must be saved again.
- When properties cannot be written: a save stops before touching the Sheet (`hold_unavailable`) or is reported as `record_not_registered` and stays non-public; a delete stops with `record_not_removed`.
- When properties cannot be read: the evidence read fails and the board shows the last verified copy (up to 24 h), labelled with its time. The legacy six-field route does not use properties.
- When they are cleared: rows show `superseded` until re-saved.
- If `SOLAR_SIGNING_SECRET` is missing or changed, nothing is verified and the public board is empty. This is deliberate.
