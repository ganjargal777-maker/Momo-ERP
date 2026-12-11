# MomoERP production database rollback runbook

This runbook is a release gate. Do not run it against production without an
explicit deployment approval and a fresh logical or platform backup.

## Before deployment

1. Confirm the linked project ref is `lxjkkqypiwnnrjmnpick`.
2. Record `supabase migration list --remote` and the application commit SHA.
3. Create one canonical custom-format `pg_dump` archive from one read-only
   consistent source snapshot. Include `public`, `momo_bot_private`,
   `momo_core_private`, `momo_messaging`, `momo_social_private`,
   `momo_reports_private`, `momo_employee_private`, `auth` and
   `supabase_migrations`. Derive application, Auth and migration-history SQL
   projections offline from that same archive; independent dump invocations do
   not establish a common snapshot.
4. Store the archive and projections outside Git with owner-only filesystem
   access. Record archive/manifest/file SHA-256 hashes, source table counts,
   archive table inventory and actual restore input hashes. Do not print raw
   Auth, employee, payroll or business rows in evidence.
5. Validate current captures with the postdeploy manifest gate below, then
   restore all application schemas, real Auth and history together in one
   isolated database. Verify every captured table, original-row retention,
   foreign keys, Owner identity, grants, RLS, local Auth/session probes and
   archive recovery. Separate Auth stubs or a no-op profile trigger do not prove
   the combined application/Auth restore.
6. Restore an already-deployed capture as-is; do not replay the Social bundle.
   For a future release, explicitly review the pending SQL list and local-file
   to remote-history mapping before applying it to the restored copy. Run the
   relevant rollback, RLS, authentication and browser tests locally. Never send
   real invitations or write synthetic records to production for acceptance.

## Current Social backup integrity gate

Use `postdeploy` for current production captures, including empty employee
tables. The three employee-private tables, public role/grant/assignment/scope
tables and configured Owner row must be included. Compare the complete source
inventory with the archive and restore; minimum required tables alone do not
prove that every current table was captured.

After the attendance-clock migration, also require `attendance_sessions` and
`attendance_requests`, even when both are empty. Use `--require-attendance`;
partial coverage of these two tables always fails. A historical pre-attendance
capture may be checked without that flag, but cannot serve as evidence that
actual clock records or idempotency receipts are backed up.

```powershell
node scripts/validate-social-backup-manifest.mjs --execute --phase postdeploy --require-attendance --backup-directory '<absolute private capture directory>' --expected-archive-sha256 '<recorded archive SHA-256>' --expected-manifest-sha256 '<recorded manifest SHA-256>'
```

A manifest PASS verifies integrity and coverage only: `restoreVerified` and
`productionRolloutReady` remain false until the separate combined restore and
acceptance evidence is reviewed. Keep that evidence hash-linked to the same
archive and source snapshot.

For the attendance rollout, review the single pending attendance migration
against its fresh pre-attendance capture, then check all original captured rows
and only the explicitly reviewed permission/grant/scope additions. The restored
database must contain both new tables and pass real local Auth, concurrent
clock/retry, revocation and historical-scope tests. Restore the already-applied
Social bundle as-is; do not replay it. A frontend rollback keeps the new clock
records, operation receipts and audit rows in the current database.

`npm run validate:production-backup` is the historical public-only migration
checker. It rejects current private-schema/unified-role captures before Docker
starts. Any legacy PASS is explicitly limited, with
`fullApplicationRestoreVerified`, `combinedAuthApplicationRestoreVerified`,
`singleConsistentSnapshotVerified` and `productionRolloutReady` all false; it
must not be used as the current production backup gate.

## Rollback decision

Prefer a forward fix when the migration is additive and data remains valid.
Stop application writes before any destructive rollback. If a restore is
required, use the pre-deployment platform backup or the verified logical dump;
do not manually delete production rows or edit Supabase migration history.

The Social/unified-role release has no safe generic down migration: dropping
its objects or restoring the pre-deployment database can discard new Social
records and payslips. Keep the new database, migrations, Owner policy and data
when rolling back the frontend.

For the attendance-clock release, the preferred frontend rollback baseline is
the previous Social frontend at `0f6910e2a959aff4fdfa54c758937637fb2d9a0c`
(28 public assets). It already uses the Owner-guarded `settings_update_employee`
RPC. Its existing Social portal, schedules, leave, payroll and Owner controls
remain available; the new actual-clock interface is absent. Keep attendance
sessions, request receipts, audit data and the new database in place.

The original immutable CF frontend is incompatible with the new database: its
status button directly updates the deliberately protected `profiles.status`.
The separately tested historical CF22 compatibility artifact corrects that one
App status writer while retaining its other 21 public files. Use a reviewed,
hash-pinned compatible artifact, not an arbitrary older immutable deployment.
The public runtime remains byte-identical for both tested baselines.

1. Verify the chosen compatibility artifact manifest and exact public asset
   inventory (28 assets for the preferred previous Social baseline).
2. Use its bounded Git rollback script to prepare an isolated frontend commit;
   retain all current backend migrations and database data.
3. Push the reviewed frontend commit through the existing Git deployment
   integration. Do not promote the incompatible original CF deployment or restore the
   database to work around its denied status writer.
4. Verify deployment success, public asset/runtime hashes, Auth login, Owner
   Settings/status controls, report access and non-owner denial.
5. Retain the failed release, new database and logs for investigation.

The [19-check attendance browser evidence](evidence/employee-attendance-browser.json),
under `rollbackCompatibility`, verifies the preferred previous Social frontend
on the same new attendance backend. Owner status changes work, the existing
portal/leave/schedules remain available, non-Owner access is denied, and all
eight Social/payroll records, three attendance sessions, four operation receipts
and the configured Owner row remain unchanged. This is isolated synthetic
acceptance, not a production rollback. The release completion report records
the final artifact location, manifest hash and expected production commit pin.

The historical [16-check local browser evidence](evidence/social-browser.json), under
`rollbackCompatibility`, includes the previous CF UI running against the same
new isolated backend: synthetic staff were disabled and re-enabled through the
guarded RPC, all eight Social records/payslip fingerprints and the Owner row
were unchanged, and a non-owner with raw grants was denied. This is local
acceptance, not proof that a production rollback was executed. The
[current Owner-baseline backup evidence](evidence/social-current-owner-backup-validation.json)
records restoration and exact migration/rollback checks before release; that
pre-deployment backup does not contain data written after release.

The older CF22 artifact is stored outside Git at
`C:\Users\begii\AppData\Local\Temp\MomoERP-social-rollback-compat-92b6a6f3e9044aadadc0556ebb1325dc`.
Its `rollback-compat-manifest.json` SHA-256 is
`13cb5e265c80af3dcc1e3c9d5c4d23d688370d2a4a36150e4b9db5241b2af8c6`.
Follow its `ROLLBACK-RUNBOOK.txt` and
`git-integration\restore-compatible-frontend.ps1`; the script defaults to a
read-only plan, `-Execute` prepares a local commit, and `-Execute -Push` uses the
existing Git integration without Vercel CLI. This historical copy is pinned to source release
`51e361b043512587546e3f6680eacc9d2a7c5ac4` and fails if `main` has changed. Review
and reprepare the pin for any later tip, including documentation-only commits;
never bypass that check or overwrite concurrent work.

## Social and Settings corrective release

The corrective release uses the previous attendance frontend at
`11c1b40ed3b5b1e8fd8a7ba5a5dcb54c9d2b0243` as its preferred frontend rollback
baseline (28 public assets, including the actual clock interface). Keep the new
live-session guard and the widened attendance name constraint in the database.
The old frontend uses the same guarded RPC contracts and valid Auth sessions.
The release report pins its exact manifest, current release commit and isolated
browser proof. Restore only reviewed frontend files in a new commit; preserve
all current migrations, role assignments, attendance, payroll and audit data.

Every Social/employee Settings entry point now checks the stored Auth session,
token expiry, user deletion and ban state. A retained token from a deleted
session is denied. Tests must create real synthetic session rows and matching
claims in an isolated environment; do not relax the guard for fixture support.
Contact edits preserve existing roles and invitation status unless the Owner
explicitly changes those controls. Reverting the frontend can reintroduce the
old contact-edit behavior, so prefer a forward fix when possible.

## Employee removal and restore

Employee removal is reversible. The Owner reviews the named employee before
archiving; the profile becomes disabled and existing Auth sessions are revoked.
Auth users, role assignments, payroll, attendance and previous audit rows remain.
Trash restore reopens the exact archived cycle and restores its prior status,
including `invited` or `disabled`. It does not recreate revoked Auth sessions.
Repeated transition and no-op request IDs stay bound to their original cycle.

Every later capture must include both private `employee_archives` and
`employee_archive_requests`, even when empty. Run the manifest integrity check
with `--require-attendance --require-employee-archive`; partial coverage fails
even without the archive flag. The historical 102-table prearchive snapshot
does not contain these tables and cannot claim archive coverage. A separate
actual full app/Auth restore, retention, rollback and real-session probe is
still required after the integrity-only manifest check.

Prefer the exact previous 28-asset frontend at
`160f9d2e81e89678201a3ee3662462a1804a93af` for this release's frontend rollback.
Retain the current database, archive ledgers, request receipts, guards and all
business history. The old frontend lists archived profiles as disabled and
cannot reactivate them through its status button; it has no Trash interface.
The [archive browser evidence](evidence/employee-archive-browser.json) verifies
that legacy status attempts are denied and archive/receipt fingerprints remain
unchanged. Prefer a forward fix to retain the new Trash controls. Do not remove
ledger rows, disable triggers or roll back the database to revive an employee.

## Restore validation notes

Auth and public data must be restored with foreign-key triggers disabled only
inside the isolated restore environment. Restore the hosted Auth schema before
Auth data. Defer the `on_auth_user_created` trigger until the public trigger
function exists. For an existing-project restore, one-time bootstrap/verification
migrations are represented by the restored public data and must not be replayed
as new-project seed operations.
