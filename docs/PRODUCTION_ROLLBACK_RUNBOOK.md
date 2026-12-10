# MomoERP production database rollback runbook

This runbook is a release gate. Do not run it against production without an
explicit deployment approval and a fresh logical or platform backup.

## Before deployment

1. Confirm the linked project ref is `lxjkkqypiwnnrjmnpick`.
2. Record `supabase migration list --remote` and the application commit SHA.
3. Create separate schema and data dumps with `supabase db dump --remote`.
4. Store the dumps outside Git, restrict filesystem access to the operator, and
   record SHA-256 hashes.
5. Restore the dumps into an isolated Supabase/PostgreSQL environment and check
   Auth user, profile, organization, role, and orphan counts.
6. Apply every pending migration to the restored copy and run database, RLS,
   authentication, invitation, and browser acceptance tests.

## Rollback decision

Prefer a forward fix when the migration is additive and data remains valid.
Stop application writes before any destructive rollback. If a restore is
required, use the pre-deployment platform backup or the verified logical dump;
do not manually delete production rows or edit Supabase migration history.

The Social/unified-role release has no safe generic down migration: dropping
its objects or restoring the pre-deployment database can discard new Social
records and payslips. Keep the new database, migrations, Owner policy and data
when rolling back the frontend.

The original immutable CF frontend is incompatible with the new database. Its
employee status button directly updates `profiles.status`, which the new
authorization model deliberately revokes. The supported frontend rollback is
the tested CF22 compatibility artifact: its other 21 public files are unchanged,
and its sole App change sends status updates through the Owner-guarded
`settings_update_employee` RPC. The public runtime remains byte-identical.

1. Verify the compatibility artifact manifest and its 22 public asset hashes.
2. Use its bounded Git rollback script to prepare an isolated frontend commit;
   retain all current backend migrations and database data.
3. Push the reviewed frontend commit through the existing Git deployment
   integration. Do not promote the original CF deployment or restore the
   database to work around its denied status writer.
4. Verify deployment success, public asset/runtime hashes, Auth login, Owner
   Settings/status controls, report access and non-owner denial.
5. Retain the failed release, new database and logs for investigation.

The [16-check local browser evidence](evidence/social-browser.json), under
`rollbackCompatibility`, includes the previous CF UI running against the same
new isolated backend: synthetic staff were disabled and re-enabled through the
guarded RPC, all eight Social records/payslip fingerprints and the Owner row
were unchanged, and a non-owner with raw grants was denied. This is local
acceptance, not proof that a production rollback was executed. The
[current Owner-baseline backup evidence](evidence/social-current-owner-backup-validation.json)
records restoration and exact migration/rollback checks before release; that
pre-deployment backup does not contain data written after release.

The prepared artifact is stored outside Git at
`C:\Users\begii\AppData\Local\Temp\MomoERP-social-rollback-compat-92b6a6f3e9044aadadc0556ebb1325dc`.
Its `rollback-compat-manifest.json` SHA-256 is
`13cb5e265c80af3dcc1e3c9d5c4d23d688370d2a4a36150e4b9db5241b2af8c6`.
Follow its `ROLLBACK-RUNBOOK.txt` and
`git-integration\restore-compatible-frontend.ps1`; the script defaults to a
read-only plan, `-Execute` prepares a local commit, and `-Execute -Push` uses the
existing Git integration without Vercel CLI. It is pinned to source release
`51e361b043512587546e3f6680eacc9d2a7c5ac4` and fails if `main` has changed. Review
and reprepare the pin for any later tip, including documentation-only commits;
never bypass that check or overwrite concurrent work.

## Restore validation notes

Auth and public data must be restored with foreign-key triggers disabled only
inside the isolated restore environment. Restore the hosted Auth schema before
Auth data. Defer the `on_auth_user_created` trigger until the public trigger
function exists. For an existing-project restore, one-time bootstrap/verification
migrations are represented by the restored public data and must not be replayed
as new-project seed operations.
