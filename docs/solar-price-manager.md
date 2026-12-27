# Solar Price Manager

The editor (✏️ on the Solar board) has four tabs. Sign-in uses the existing Solar Verifier accounts.

| Tab | Who | What it does |
|---|---|---|
| Add New | editor, admin | New evidence-backed record. Refuses a category + name that already exists. |
| Edit Existing | editor, admin | Searchable table. Loads a record into the form and saves the same row. |
| Delete Records | admin | Confirmation shows name, model and price. Refuses an outdated row. Reads the Sheet again. |
| Automatic Updates | status: any verifier; controls: admin | Enable, Disable, Run Now, history, pending and failed records. |

## Concurrent writes
- **Lock:** one solar write at a time, a lease in the existing `SvLimiter` Durable Object (120 s). A second writer gets `write_in_progress`. No new binding or migration.
- **Revision token:** signed-in reads give each row `rev`, a hash of every editable field. Edit requires it and Delete checks it. Any change since loading, including a hand edit in the Sheet, gives `stale_record`.
- After a timeout the lease is kept until it expires, because the script may still be writing. The same request can retry at once; other writes wait up to 2 minutes.

## Add New (`/api/solar-update`)
Add-only, with or without `createOnly`. An existing row is never changed through it: the answer is `record_exists` (or `already_applied`, with nothing written, when the row already holds exactly the same data). Two rows with one name give `duplicate_record`. The Sheet is read first, so a failed read refuses the save.

**Compatibility cost:** a page opened before the deploy can still add new items, but saving over an existing item is refused. Reload and use Edit Existing.

## Edit rules (enforced by the Worker)
- The item name is the record ID and cannot be changed.
- Any change to price or evidence needs the "re-checked" tick. Legacy rows always need it.
- The verification date is never filled in or moved automatically, cannot move back, and keeps the 14-day limit.
- Audit records (KV `solar_audit:*`, 400 days) hold the verifier, outcome and the values before the edit.

## Category move (admin only)
With Apps Script patch revision 13 the script moves the row in one write. The table below is the two-step fallback used with an older script.

Order: save in the new category → read the Sheet and confirm the new row → confirm the old row is unchanged → delete the old row → read again.

| What fails | Rows left | Reply |
|---|---|---|
| Saving the new row is refused | old | error |
| New row cannot be confirmed | old (and possibly new) | `category_move_incomplete`, `new_row_unconfirmed` |
| Old row changed meanwhile | both | `old_row_changed` |
| Delete refused | both | `old_row_not_removed` |
| Delete reply lost or unreadable | new (old possibly) | `old_row_unconfirmed` |

No path removes the old row before the new one has been read back. "Both" is a visible duplicate: **both rows can show on the public board** until it is resolved. Saving again finishes the move without creating a third row; if the old row was changed by hand, check the Sheet and delete the wrong one.

## Delete
**Reload the page before using Delete after this change is deployed.** A page opened earlier sends no revision; every such delete is refused and shows: "Kuch delete nahi hua. Page purana hai: page reload karein, phir Delete dobara dabayen."

- Every delete must carry `expectRev`, the revision of the row as it was listed. Missing: HTTP 428 (`code: revision_required`). Malformed: `bad_revision`. Row changed: `stale_record`.
- This also applies to retries and to a request that still holds its write lock.
- Two rows with one name: `duplicate_record`. Remove the extra row in the Sheet.
- No row with that name: `already_applied`, nothing sent to the script.
- The Worker also sends `expectRev` to the script (Edit too, and `createOnly` for Add New). With patch revision 13 (`docs/apps-script-install.md`, C) the script checks it again under its own lock, looks at the cells once more before deleting, and reads back. The reply and audit record say `scriptRevChecked`. Revision 11 (live on 27 Dec 2026) ignores the field.
- Script says deleted but the row is still there: error, not success.
- Sheet cannot be read afterwards: the editor shows a warning and the audit record has `readback: unavailable`.

## Automatic collection
- Off by default. Runs only when an admin enables it AND `SOLAR_MARKET_FEEDS` lists a feed with written permission.
- Collected prices are Pending. They go to the separate "Solar Market" tab and never enter the verified records. Publishing one means checking the evidence and saving it with Add New.
- `SOLAR_MARKET_PUBLIC` is unset. Only the exact value `yes`, set by the owner in Cloudflare, shows the collected range publicly (labelled with its source, not as verified). Nothing in the code can set it. Leave it unset.
- Records whose name starts with `ZZ-TEST` are not public. `SOLAR_SHOW_TEST_RECORDS=yes` exists for older tests only; do not set it in production.

### Feed format (JSON over HTTPS)
`{"published":"YYYY-MM-DD","items":[{"category":"panel|inverter|battery","model":"…","spec":"…","unit":"PKR/W|PKR/unit","price":0,"city":"optional","available":true}]}`

`SOLAR_MARKET_FEEDS`: `[{"name":"…","url":"https://…","permission":"who allowed it, and when"}]`

The feed `url` is never stored or shown (it may carry a key): only its origin, or the optional `"link"` page without its query.

## Remaining risks
- The lock covers the website editor only. A hand edit in the Sheet made in the seconds between the Worker's check and the script's write is overwritten. Closing this needs a revision check inside the Apps Script.
- **Live script (revision 11):** a LEGACY row changed by hand between the Worker's check and the delete is deleted. A verified row is refused by its signature check.
- **With revision 13:** a category move is one write to the same row (no duplicate or missing row). `LockService` stops other scripts, not a person typing. A hand edit made after the script's last look and before `deleteRow` is not seen (milliseconds; a test records this limit).
- The revision is a hash of the row's values: a row changed and changed back, or removed and re-added with identical values, has the same revision.
- With a script older than revision 13, a category move that stops half-way can leave both rows visible until Save is pressed again or one is deleted.
- A request the script executes more than 2 minutes late could land after a newer edit.
- The Durable Object lock is tested with an in-memory stand-in and local workerd (Miniflare 4, compatibility date 2026-08-06, not the configured 2026-11-01), not on Cloudflare.
- Live Apps Script Version 41 was compared by its documented hash and `main`'s patch file; the PR Worker was not run against the live deployment.

## Still needed for automatic updates
| Item | Status |
|---|---|
| Written permission from a price publisher or distributor | Missing |
| JSON feed URL (and key, if any) | Missing; other formats need a new adapter |
| `SOLAR_MARKET_FEEDS` Cloudflare secret | Not set |
| Solar Market routes in the live Apps Script | Not installed: `docs/apps-script-install.md` |
| Brand/Model edit condition | Not installed: same document |
| Revision checks and one-write move (revision 13; not for automatic updates) | See the same document, C |

## Production steps
1. Review and merge the PR; the Worker deploys from `main`. Ask every open editor tab to reload before using Delete or saving over an item.
2. With a verifier sign-in: add, edit and delete one `ZZ-TEST` record in the editor (it will not show publicly). Try one edit from two browsers.
3. Optional: the Apps Script changes.

## Rollback
1. Cloudflare → Workers → Deployments → previous version, then revert the merge commit on `main` so the next push does not redeploy it.
2. Apps Script (only if changed): previous deployment version.
3. KV `solar_auto_enabled` is ignored by the old Worker.

After rollback the old Worker shows `ZZ-TEST` records again if any exist, and serves the Solar Market range again if that tab has data.

## Test report (27 Dec 2026)
All results are **simulated**: real Worker code and repository Apps Script in a sandbox, fake Sheet, KV, Durable Object storage, feeds and accounts, headless Chromium. **No production test was run.**

Run: `sh tests_price_ext/run_all.sh` (with `set -e` relaxed so every suite runs).

| Run | Result |
|---|---|
| This branch | New: price manager 41/41, safety 120/120, manager browser 14/14. Existing: 3 failures |
| `main` baseline | The same 3 failures (brent-reliability 1, solar admin security 2: byte-identity against old commits) |
| New failures | None |

### Why existing tests were changed
To check that nothing is hidden, the unchanged `main` tests were also run against the new code. Besides the 3 baseline failures, these fail, each because of an intended change:

| Unchanged test | Cause | Change made |
|---|---|---|
| end-to-end, recovery and compatibility | Their records are named `ZZ-TEST`, now hidden from the public | One line: `SOLAR_SHOW_TEST_RECORDS: 'yes'` in the test env. Fixtures and assertions are as on `main` |
| solar market (collect and publish checks) | Collector and public range are now off by default | Test env enables both explicitly. The defaults are tested in `safety` |
| brent-ui fetch list | The page has one new request, `/api/solar-auto/status` | That one URL is excluded from the comparison |

An earlier commit on this branch renamed the fixtures instead; that was reverted.

**Changed for the add-only rule (assertions changed, not only fixtures):**

| Test | Change |
|---|---|
| admin security, end-to-end, recovery | Steps that changed an existing row through `solar-update` now use `solar-edit` with the row revision, and add assertions that `solar-update` refuses |
| admin security R2 | A new key with the same data now answers `already_applied` instead of `updated` |
| admin security R5 | Audit records are at least the number of script writes (a repeat that writes nothing is still audited) |
| admin security mock | Answers the authenticated read and stores evidence fields; the read is switched off for the old KV comparison (G1) |
| end-to-end refusal codes | `record_exists` and `duplicate_record` from the Worker replace the script's `evidence_required`, `identity_conflict`, `duplicate_record` |
| recovery R3-3 (read route forgotten) | Was: write works but nothing is published as verified. Now: write is refused |

**Changed for the delete-revision rule:**

| Test | Change |
|---|---|
| admin security, end-to-end, recovery (new Worker only), price manager | Delete calls now send the row revision. The old Worker still gets none |
| admin security payload check | Looks up the delete call by action, because a read now comes first |
| admin security and editor browser mocks | Rows in the authenticated read carry `solarSchema`, as the real script's rows do |
| editor browser | Lists are loaded with revisions; added a check that a row without one is never sent |
| admin security payload check | The script delete call now also carries `expectRev`; an Add New call carries `createOnly` |
| safety move and lost-update controls | Run against main's script (the two-step fallback); new cases cover the revision 13 one-write move and checks |
| end-to-end, recovery, price manager, safety stubs | `Utilities.computeDigest` added to the fake Apps Script |
| safety | The "delete without a revision" retry cases now carry a revision; added missing, wrong, stale, old-page, lock re-entry, replay, concurrency and duplicate-row cases |

The `safety` suite includes a control: with the lock removed, two simultaneous edits both report success and one value is lost.
