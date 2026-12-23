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
   - Is there one `getSolarSheet_`, `jsonOut_`, `todayStr_`, `validSolarCategory_`, `validSolarName_`, `validSolarPrice_` each? The patch calls all six.
   - Does any live function other than `readAllSolarRows_` and `handleSolarPost_` share a name with a function or `var` in the patch?
5. Any unexpected answer: stop and share the `doPost` code (with secrets removed) for review.

## Steps
Stop all Solar editing until step 7 is done.
1. Run the self-test (`selftest/README.md`) in a new, empty project. Do not continue unless every check passes.
2. Note the live deployment version, keep a copy of the code and of the spreadsheet.
3. Add script property `SOLAR_SIGNING_SECRET` (new random value, 32+ characters).
4. Replace `readAllSolarRows_` and `handleSolarPost_` with the whole of `apps_script_v40_solar.gs`. Check no other live function has a name used in the patch. Do not paste the repository `Code.gs`.
5. Add the two lines above, then run `setupSolarColumnsV40` once; confirm existing rows are unchanged.
6. Deploy a new version of the **existing** deployment.
7. Merge the PR (deploys the Worker). Test with a `ZZ-TEST` row: save, change its price by hand, confirm it leaves the public board, cleanup delete.

## Recovery required
A save can answer `restore_failed: recovery required`. The script could not prove that the row at that position is still the one it wrote (rows were moved or edited during the save), so it changed nothing there. The record is held and is not public.
1. Stop Solar editing and open the Sheet. Find the record by category and name, and compare version history for the rows around it.
2. Correct the cells by hand. Then save the record again from the editor, or delete it from the editor. Either releases the hold.

This check and the following write are two separate calls: a hand edit made in the instant between them cannot be excluded. Do not edit the tab while the editor is in use.

## Rollback
1. Stop Solar editing.
2. Revert the merge on `main` and confirm the deploy. Keep the new script: it protects verified rows from the old Worker.
3. Only if the script is at fault, point the deployment back to the previous version. The old script does not maintain `SOLAR_REC_*`; before installing the patch again, delete all `SOLAR_REC_*` properties and re-save each record.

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
