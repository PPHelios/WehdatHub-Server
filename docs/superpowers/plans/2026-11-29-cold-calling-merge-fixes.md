# Cold calling owners — fixes before merge (implementation brief)

- **Branch:** `feat/cold-calling-owners`
- **Worktree:** `D:\code\WehdatHub\.worktrees\cold-calling-owners-server`
- **Reviewed:** 2026-11-29

The branch has 5 commits (migration 157). It is 3 commits behind `main`; there is no migration clash, since `main` ends at 156. It also carries uncommitted edits in 6 files, which are **kept** — they are mostly good fixes.

`npm run test:fast` with those edits applied: **3634 passed, 1 failed** (`tests/contract-guard.test.js`).

## Fixes

1. **Finish or drop `ccRowId`** (uncommitted, `services/unitOwners.js` `syncFromListing(db, broker, listing, { ccRowId })`). Nothing passes it.
   - `/app/units/new?ccRow=<id>` prefills the form but loses the row id on save. Add a hidden `cc_row` field in `web/views/unitForm.js` when `ccRow` is present.
   - Pass it through the create path (`web/routes/unitForm.js` → `lib/listingStore.js createListing` → `syncFromListing`), and do the same in the API create path if the app has the same prefill.
   - Before using the id, check that the row is in the same agency and that the actor `canWorkColdCallRow`.
   - Add a web test: create a unit from a cold-call row with no owner match, and expect the row to become `unit_collected` with `collected_listing_id` set.
2. **Contract guard.** After fix 1, regenerate `API_CONTRACTS.json` (use the repo's contract update script; see the header of `tests/contract-guard.test.js`).
3. **VIP owner leak** (`services/coldCalls.js`).
   - On the `vip_protected` path, `convertRowToOwner` stores `converted_owner_id` = the VIP owner, and `sanitizeRowForViewer` returns `converted_owner_id` to every viewer.
   - Return `converted_owner_id: null` to non-agency-owners when that owner `is_private` (`ownerMap` / one lookup already has `is_private`).
   - Add a test: a broker converts a row matching a VIP owner, and the row view has no owner id.
4. **Commit** the kept uncommitted edits plus fixes 1–3 in logical commits.
5. **Merge `main`** into the branch, then run `npm run test:ci`, which must be fully green. Run `npm run test:main-paths` too, because `web/` changed.
6. **Push and open the PR** as ready (not draft). Merge only when the full CI run is green on the last commit. Fix failures; don't re-run them until they pass. Do not hand-edit `db/schema.sql`. Run `npm run schema:reference` if the merge touches migrations.

## Already checked (no change needed)

- The migration number, RLS (no new tables), and the manifest entry.
- The `FOR UPDATE` + `version` locks on convert and notes.
- The notes scrubber strips phones (including Arabic digits) and names.
- The unit form textarea is escaped (`html` tag).
- The uncommitted edits are good: terminal statuses block reassignment, colleague-match keeps `need_unit`/`unit_collected`, phones merge into an existing owner, the prefill hides the VIP owner id, and live events fire after commit (`lib/db.js _afterCommit`).
