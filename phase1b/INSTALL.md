# Installing the Solar patch (needs separate approval)

The **live** `doPost` source was not available when this was written. Only the repository `Code.gs` was read. The steps below do not depend on the live lock or secret-check order; they need only a variable named `body` holding the parsed request.

## The only change to `doPost`
Add two lines directly after the request is parsed into `body`. In repository `Code.gs` that place is:

```diff
   var body;
   try { body = JSON.parse(e.postData.contents); }
   catch (pe) { return jsonOut_({ ok: false, error: 'Invalid JSON: ' + pe.message }); }
+  if (body && body.action === 'solar-read-v2') { return handleSolarRead_(body); }
+  if (body && /^solar-(upsert|delete)(-v2)?$/.test(body.action)) { return handleSolarPost_(body); }
```

Change nothing else. The old solar route lower down becomes unreachable. Fuel, Brent, LPG and unknown actions run exactly as before. Each handler checks `FUEL_API_SECRET` and takes the script lock itself, so no lock is nested.

**Stop and ask** if the live code has no `body` variable there, does anything else for solar actions before that point, or keeps the API secret in a property other than `FUEL_API_SECRET` (compare names only).

## Inspecting the live `doPost` (owner, read-only, before any change)
1. Sign in as the account that owns the Apps Script project "OutreachNest Fuel Rates". Open the project; do not type, run or deploy anything.
2. Note the version shown under Deploy > Manage deployments.
3. Search all files for `function doPost`. There must be exactly one.
4. Record answers to these (no secret values):
   - Which line parses the request, and is the variable named `body`?
   - Does anything before or at that line already handle `solar-` actions or return early?
   - Which Script Property name does the secret check read? It must be `FUEL_API_SECRET`.
   - Under Project Settings > Script properties, do any names start with `SOLAR_`? (names only)
   - Is there one `getSolarSheet_`, `jsonOut_`, `todayStr_`, `validSolarCategory_`, `validSolarName_`, `validSolarPrice_` each? The patch calls all six.
   - Does any live function other than `readAllSolarRows_` and `handleSolarPost_` share a name with a function or `var` in the patch?
5. Any unexpected answer: stop and share the `doPost` code (with secrets removed) for review.

## Steps
Stop all Solar editing until step 7 is done.
1. Run the self-test (`selftest/README.md`) in a script bound to a new blank test spreadsheet (narrow `spreadsheets.currentonly` scope). Do not continue unless every check passes.
2. Note the live deployment version, keep a copy of the code and of the spreadsheet.
3. Add script property `SOLAR_SIGNING_SECRET` (new random value, 32+ characters).
4. Replace `readAllSolarRows_` and `handleSolarPost_` with the whole of `apps_script_v40_solar.gs`. Check no other live function has a name used in the patch. Do not paste the repository `Code.gs`.
5. Add the two lines above, then run `setupSolarColumnsV40` once; confirm existing rows are unchanged.
6. Deploy a new version of the **existing** deployment.
   Before merging, check with the current Worker: `?type=solar` returns the six fields, the public page is unchanged, and the Script's execution log shows no errors.
7. Merge the PR (deploys the Worker). Test with a `ZZ-TEST` row: save, change its price by hand, confirm it leaves the public board, cleanup delete.

## Hand edits are not locked out
`LockService` only makes script executions wait for each other. It does not block a person, or another tool, editing the spreadsheet, and Apps Script offers no transaction or compare-and-write. The script looks at a row immediately before writing, restoring or deleting it; an edit landing between that look and the change is not detected. The only safeguard for that instant is the operating rule: do not edit the "Solar Prices" tab while the editor is in use. Limiting who can edit the spreadsheet helps; sheet protection cannot exclude the owner.

## A delete that does not happen
The registry entry is cleared before the row is deleted. If the delete then does not happen and the entry cannot be put back, the reply is `record_not_registered`: the row is still there and is not public. Save the record again.

## Registry keys from earlier revisions
Revision 9 changed how the `SOLAR_REC_` / `SOLAR_HOLD_` key is built. No revision was installed in production, so no migration is expected. Confirm this in the inspection below: there must be no property name starting with `SOLAR_`.
If a project did run revision 8 or earlier: names without `|` or `\`, already in normal Unicode form and without invisible characters, keep the same key. For any other name the old entries are ignored, so the row is not public (`superseded`) until saved again; `solarPruneRegistry` removes the old entries.

## Recovery required
A save can answer `restore_failed: recovery required`. The script could not prove that the row at that position is still the one it wrote (rows were moved or edited during the save), so it changed nothing there. The record is held and is not public.
1. Stop Solar editing and open the Sheet. Find the record by category and name, and compare version history for the rows around it.
2. Correct the cells by hand. Then save the record again from the editor, or delete it from the editor. Either releases the hold.

This check and the following write are two separate calls: a hand edit made in the instant between them cannot be excluded. Do not edit the tab while the editor is in use.

## Order, and why
The script goes first, the Worker second. Merging the PR **is** the production Worker deploy (`deploy.yml` runs `wrangler deploy` on every push to `main`). The new script works with the current Worker; the new Worker with the old script rejects verified saves and publishes nothing as verified.

## Rollback: Worker only (script stays)
1. Stop Solar editing.
2. Revert the merge commit through a pull request to `main`; merging it deploys the previous Worker. Confirm the workflow run succeeded.
3. Open the public board once (refreshes the stored copy). Keep the new script: it blocks the old Worker from changing or deleting verified rows.
The old Worker shows all rows again, including unverified and held ones (today's behaviour).

## Rollback: Apps Script only (or after the Worker rollback)
1. Stop Solar editing.
2. Deploy > Manage deployments > edit the existing deployment > select the version noted before installation. The URL does not change.
3. Roll the Worker back first if possible: the new Worker with the old script shows no verified records.
4. Leave columns F-O in place; do not edit evidence rows with the old script. Before installing the patch again, delete all `SOLAR_REC_*` and `SOLAR_HOLD_*` properties and save each record again.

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
