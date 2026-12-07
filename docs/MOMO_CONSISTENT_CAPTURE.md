# Consistent PostgreSQL capture helper

`scripts/capture-consistent-postgres-backup.mjs` prepares a protected, selected-schema logical backup with evidence that application, private messaging and Auth table data came from one original snapshot. It does **not** restore a database, deploy, migrate, reset a password, enable messaging or load `.env` files. No production capture was performed during development of this helper.

## Modes and exact target

Running the script with no arguments returns `SKIPPED` and performs no credential reads, database connections or writes. `--preflight` explicitly checks private configuration, local path permissions, target binding and PostgreSQL 17 executable versions; it never connects to PostgreSQL or captures data. `--execute` is the separate explicit capture action. These two flags cannot be combined.

The production profile is fixed to project `lxjkkqypiwnnrjmnpick`, database `postgres`, port `5432`, PostgreSQL 17 and verified TLS. Supply the exact independently verified expected hostname. Allowed endpoints are `db.lxjkkqypiwnnrjmnpick.supabase.co` with user `postgres`, or an explicit Supabase session pooler hostname with user `postgres.lxjkkqypiwnnrjmnpick`. Transaction pooling port `6543`, other projects and unverified TLS are rejected. DNS/TLS, a project-specific pooler username and operator-confirmed host binding are the connection proof; this does not independently query the Supabase Management API.

Create a connection JSON file **outside every Git checkout**, in a directory and file accessible only to the current Windows account (or POSIX owner `0700`/`0600`). Do not put real values in this document, Git, console history or chat. Only these fields are accepted:

```json
{
  "host": "db.lxjkkqypiwnnrjmnpick.supabase.co",
  "port": 5432,
  "database": "postgres",
  "user": "postgres",
  "password": "SET_PRIVATELY_OUTSIDE_GIT",
  "sslRootCert": "C:/PRIVATE_LOCATION/verified-supabase-root-ca.crt"
}
```

Use the CA download linked from [Supabase's official connection documentation](https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/database-token-access-for-trusted-partners): [Supabase CA certificate](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt). Alternatively use the exact project's **Database Settings → SSL Configuration → Download Certificate**, as documented in [SSL enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement). The CA file is not a substitute for verifying the project or the endpoint. The native backend accepts explicit absolute paths to installed `pg_dump.exe` and `pg_restore.exe`, both version 17; the optional cached Docker backend below removes this installation prerequisite. Secrets are passed through the child process environment rather than command arguments; stderr and raw database exceptions are never printed. Offline extraction receives no `PG*` connection variables. For session pooling, verified client-to-pooler TLS does not itself establish the pooler-to-database SSL enforcement state; check that state separately without silently changing a setting that can disconnect other clients.

Example **local-only preflight** (replace the private paths locally):

```powershell
node scripts/capture-consistent-postgres-backup.mjs --preflight --profile production --expected-project-ref lxjkkqypiwnnrjmnpick --expected-host db.lxjkkqypiwnnrjmnpick.supabase.co --connection-file C:/PRIVATE_LOCATION/connection.json --destination-parent C:/PRIVATE_LOCATION/backups --pg-dump 'C:/Program Files/PostgreSQL/17/bin/pg_dump.exe' --pg-restore 'C:/Program Files/PostgreSQL/17/bin/pg_restore.exe'
```

After confirming existing authorization covers the exact capture, exact target, owner-only storage and available capacity, replacing `--preflight` with `--execute` performs capture. Existing explicit production DB/Auth backup authorization does not need to be requested again; missing credentials or failed safety gates still prevent execution. No production execution is implied by a preflight `PASS`. In the restricted desktop filesystem sandbox, ACL virtualization may prevent proving owner-only permissions; the helper fails closed rather than loosening them. Normal Windows ACL access is required for those checks.

### Optional cached Docker tools

Supply `--docker-bin` with the absolute **local** Docker executable instead of `--pg-dump` and `--pg-restore`; combining the backends fails closed. Example local-only preflight:

```powershell
node scripts/capture-consistent-postgres-backup.mjs --preflight --profile production --expected-project-ref lxjkkqypiwnnrjmnpick --expected-host db.lxjkkqypiwnnrjmnpick.supabase.co --connection-file C:/PRIVATE_LOCATION/connection.json --destination-parent C:/PRIVATE_LOCATION/backups --docker-bin C:/Users/begii/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe
```

`consistent-capture-docker.mjs` uses only the existing cached `public.ecr.aws/supabase/postgres:17.6.1.166` image. It resolves its immutable local image ID and starts one fresh labeled **tool-only** container with `--pull=never`, read-only root, unprivileged user, dropped capabilities and temporary storage. It starts no PostgreSQL server, publishes no ports and mounts no host directories. Preflight selects network `none`; explicit production capture uses the bridge to reach only the source supplied by the strict target/TLS contract. Container ownership and image ID are checked before every execution and cleanup. No image is installed or pulled when the cache is absent; that is a blocker.

The source password enters `docker exec` through environment **names**, never argument values or container-creation configuration. The CA is streamed into a fixed private temporary path; verified TLS remains mandatory. Canonical archive and SQL bytes are read through bounded pipes and written by the existing collector into the same owner-only destination. The Docker backend allows only one snapshot-bound dump and offline restore projections, rejects DB-connecting restore arguments, and removes only its own verified tool container in `finally`. Capture audit and manifest semantics match the native backend.

The `local-synthetic` profile additionally requires an explicitly supplied synthetic source container ID and expected `momo.local-validation.run-id` UUID (API: `dockerSyntheticSource: {containerId, ownerId}`; CLI: `--docker-synthetic-container` and `--docker-synthetic-owner`). It verifies that source's cached image, ownership label and exact loopback published port, then shares only that source's network namespace to reach the same PG server on its internal loopback port. This mapping is forbidden for production. The real integration test exercises this same operator backend rather than a separate fake executable adapter.

## Consistency and artifact chain

1. A read-only repeatable-read source transaction exports a snapshot. It verifies PostgreSQL 17, primary status, the seven schemas below and required Auth/history tables, and counts every supported table in that same snapshot.
2. Exactly **one** custom-format `pg_dump --snapshot=... --quote-all-identifiers --strict-names` captures `public`, `momo_bot_private`, `momo_core_private`, `momo_messaging`, `momo_social_private`, `auth` and `supabase_migrations` into canonical `capture.dump`.
3. The source transaction rolls back without writes. Six SQL files are then derived **offline** from that same unchanged archive using `pg_restore --file`, with no destination database: `schema.sql`, `public_data.sql`, `auth_schema.sql`, `auth_data.sql`, `history_schema.sql`, `history_data.sql`. The legacy `public_data.sql` name contains all five application/private schemas. Schema-filtered projections omit schema objects themselves, so the helper checks all seven `SCHEMA` entries in the archive TOC and adds only missing `CREATE SCHEMA IF NOT EXISTS` declarations for portable restore. This normalization is recorded explicitly in `normalizedSchemaDeclarations`; original schema ownership/ACL definitions remain in the unchanged canonical archive.
4. Existing `audit-backup-coverage.mjs` checks application schema/table coverage and Auth/application migration history. Every COPY section, including zero-row tables, must match the same-snapshot source inventory and row count.
5. Protected manifest/result files record only schema/table counts, tool versions, target metadata and hashes. They contain no row values, credentials or raw snapshot ID. The manifest includes original dump count `1`, shared snapshot hash, canonical archive hash and derived-file hashes.

Artifacts are created in a fresh `momo-consistent-capture-<UUID>` directory under the private destination. Nothing is overwritten or auto-deleted; failed partial captures remain private and have `FAIL` evidence. The canonical archive retains ownership/ACL definitions; derived SQL removes owner commands for isolated restore portability. Ownership/role/RLS fidelity must still be tested separately. Both capture and preflight explicitly leave `restoreVerified: false` and `fullDatabaseBackup: false`.

The resulting directory can be supplied to the existing `validate-production-backup-restore.mjs` with Auth validation enabled, and to its combined application/Auth restore audit. The collector reuses coverage parsing; it does not replace full-row retention, RLS, migration status, application acceptance or rollback checks. Do not infer restore `PASS` from capture `PASS`.

## Scope limits and fail-closed cases

- This is a consistent backup of the **seven required schemas**, not a full cluster/PITR/physical backup. Other schemas, PostgreSQL large objects, global role/password definitions, object storage file bytes, Auth provider secrets/configuration, Edge Functions and hosting environment variables need separate protected backup and recovery plans.
- A fresh isolated target needs compatible Supabase extensions, required roles and dependencies; production must not be used as a restore target. Running arbitrary restored functions or triggers requires an isolated trust boundary.
- Unsupported partitioned/foreign/materialized table layouts, non-simple identifiers, missing required schemas, more than 512 tables, count mismatches, archive/individual SQL files over 512 MiB, wrong versions/targets or broad file permissions stop the run. No fallback to separate per-schema captures occurs.
- Per-query timeout is 30 seconds; capture tool timeout is 120 seconds by default (API callers may explicitly use up to 600 seconds). Long-running source snapshots and table locks have operational impact; schedule an authorized capture appropriately and monitor capacity. A failure may leave large partial files for private cleanup.
- Counts and hashes establish the artifact chain at capture time, not protection against later deliberate manifest tampering; preserve the private directory and record its manifest hash in trusted operational evidence.

## Synthetic local validation

```powershell
node --test test/consistent-backup-capture.test.mjs test/consistent-capture-docker.test.mjs
$env:MOMO_LOCAL_DOCKER_BIN = 'C:/Users/begii/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe'
node --test test/consistent-backup-capture.test.mjs test/consistent-capture-docker.test.mjs
```

The second command opts into the existing pinned, cached PostgreSQL 17 Docker harness. It creates a new loopback-only synthetic database, all seven schemas and an empty Auth table; commits application/Auth/private-table mutations after snapshot export; captures one real archive; verifies the old snapshot remained consistent; and restores that archive plus its SQL projections into separate new local databases. Cleanup checks ownership before removing its own container/network and synthetic temporary files. Private filesystem tests may also be enabled separately with `MOMO_CAPTURE_PRIVATE_FS_TESTS=true`; they require real, nonvirtualized owner-only ACLs. Default test execution clearly skips these opt-in checks.

PostgreSQL references: [pg_dump consistency and exported snapshots](https://www.postgresql.org/docs/17/app-pgdump.html), [pg_restore offline SQL extraction and restore behavior](https://www.postgresql.org/docs/17/app-pgrestore.html).
