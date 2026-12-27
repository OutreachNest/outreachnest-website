# Apps Script installation (prepared, NOT installed)

Three changes. None is needed to merge the PR. C includes B.

## What the live script supports today
Read on 27 Dec 2026 (read-only): project "OutreachNest Fuel Rates", editor source 94,438 characters, SHA-256 `b76ad19995eadd9c…`, the same as recorded after the Version 41 install. The deployment version number was not re-read.

| Worker feature | Live support |
|---|---|
| Edit price / evidence (`solar-upsert-v2`) | Yes |
| Category move (`solar-upsert-v2` + `solar-delete-v2`) | Yes |
| Delete read-back (`solar-read-v2`) | Yes |
| Edit Brand or Model of an existing row | **No**: `identity_conflict`, nothing written |
| `solar-market-read`, `solar-market-upsert` | **No**: the functions and routes are absent. The request reaches the fuel branch and fails on the missing date before any sheet is opened (simulated) |

## Exact schemas (`Code.gs`, block `SOLAR_MARKET`)
Both are POST JSON to the `/exec` URL. `secret` is `FUEL_API_SECRET`, checked by `doPost` before routing. HTTP status is always 200.

**Read**
```
request   {"secret":"…","action":"solar-market-read"}
reply     {"ok":true,"action":"solar-market-read","rows":[{category,model,spec,unit,price,city,available,source,url,published,fetchedAt}]}
```
`price` is a number; every other field is a string. Creates the "Solar Market" tab if it is missing.

**Upsert** (append only, never overwrites)
```
request   {"secret":"…","action":"solar-market-upsert","rows":[ …1 to 100 rows with the fields above… ]}
reply     {"ok":true,"action":"solar-market-upsert","results":[{"status":"inserted|unchanged|conflict|invalid"}]}
error     {"ok":false,"error":"…"}
```
Identity of a row: category, model, spec, unit, city, source, published. The Worker does not rely on `results`; it reads the tab again and fails the run if any row is missing or has another price.

Limits: the read returns the whole tab, which grows by up to the number of feed items per new publication date. Review its size after some months.

## A. Solar Market routes (only when a permitted feed exists)
1. Record the active deployment version and save a copy of every script file.
2. In `doPost`, find `if (body.action === 'brent-read')` (live line 340). Add below it, **after** the secret check and inside the lock:
   ```
   if (body.action === 'solar-market-upsert') { return handleSolarMarketUpsert_(body); }
   if (body.action === 'solar-market-read')   { return handleSolarMarketRead_(); }
   ```
   Do not place these above the secret check: the two handlers do not check it themselves.
3. Paste the whole `// ==== SOLAR_MARKET BEGIN` … `END ====` block from the repository `Code.gs` at the end of the main file. Do not replace the file: the live file differs from the repository file.
4. Deploy > Manage deployments > edit the existing deployment > New version.
5. Check: fuel history, `?type=solar`, and Executions show no errors. A request with a wrong secret for `solar-market-read` returns `Unauthorized.`
6. Rollback: select the recorded version in Manage deployments, then restore the saved files.

## B. Brand/Model edit (one condition)
In `handleSolarWrite_`, change
```
if ((old.brand || old.model) && solarKey_(…
```
to
```
if (body.identityChange !== true && (old.brand || old.model) && solarKey_(…
```
Deploy and roll back as in A. Only the Worker's Edit action sends `identityChange`, after its own checks.

## C. Revision check on delete (solar patch revision 12)
Until this is installed, a LEGACY row changed by hand between the Worker's check and the script's delete is still deleted.
(A verified row is already protected by its signature: the live script answers `modified_row`.)

1. Record the active deployment version and save a copy of every script file.
2. From `phase1b/apps_script_v40_solar.gs`, replace `handleSolarWrite_` and `solarDeleteRow_` in the live file, and add `solarRev_`. Change nothing else.
3. Deploy > Manage deployments > edit the existing deployment > New version.
4. Check with one `ZZ-TEST` record: delete it in the editor. The audit record (`solar_audit:*`) must show `scriptRevChecked: true`.
5. Rollback: as in A.

Safe in either order with the Worker: a script without C ignores `expectRev`; a script with C accepts a call without it (production-main Worker).
