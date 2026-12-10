import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { assertLegacyPublicBackupScope } from '../scripts/legacy-backup-scope.mjs';

const legacy = {
  schemaSql: 'CREATE SCHEMA public;\nCREATE TABLE "public"."notes" (body text);',
  applicationDataSql: 'COPY "public"."notes" (body) FROM stdin;\nSYNTHETIC\n\\.\n',
};
const modernError = /PRIVATE_SCHEMA_AWARE_RESTORE_REQUIRED/u;

test('historical public-only validation cannot claim a complete backup or rollout gate', () => {
  const scope = assertLegacyPublicBackupScope(legacy);
  assert.equal(scope.scope, 'legacy-public-restore-with-optional-separate-auth');
  for (const key of ['fullApplicationRestoreVerified', 'combinedAuthApplicationRestoreVerified',
    'singleConsistentSnapshotVerified', 'productionRolloutReady']) assert.equal(scope[key], false);
});

test('modern DDL, data projections and even empty unified-era tables require the full restore', () => {
  for (const schemaSql of ['CREATE SCHEMA "momo_employee_private";',
    'CREATE SCHEMA MOMO_EMPLOYEE_PRIVATE;',
    'CREATE TABLE PUBLIC.ROLE_PERMISSION_SCOPES (role_id uuid);',
    'COPY MoMo_EmPlOyEe_PrIvAtE.records (id) FROM stdin;',
    'CREATE TABLE momo_reports_private.settings_owners (user_id uuid);',
    'ALTER TABLE ONLY "public"."role_permission_scopes" ADD CONSTRAINT synthetic CHECK (true);'])
    assert.throws(() => assertLegacyPublicBackupScope({ ...legacy, schemaSql }), modernError);
  assert.throws(() => assertLegacyPublicBackupScope({ ...legacy,
    applicationDataSql: 'COPY "momo_employee_private"."records" (id) FROM stdin;\n\\.\n' }), modernError);
  for (const manifest of [
    { schemas: ['public', 'momo_social_private'], sourceRowCounts: {} },
    { schemas: ['public'], sourceRowCounts: { 'public.role_permission_scopes': '0' } },
    { schemas: ['public'], sourceRowCounts: { 'momo_employee_private.audit': '0' } },
  ]) assert.throws(() => assertLegacyPublicBackupScope({ ...legacy, manifestText: JSON.stringify(manifest) }), modernError);
});

test('COPY payload is never treated as schema and malformed metadata is redacted', () => {
  assert.equal(assertLegacyPublicBackupScope({ ...legacy,
    schemaSql: 'CREATE SCHEMA "MOMO_EMPLOYEE_PRIVATE";' }).fullApplicationRestoreVerified, false);
  const payload = 'COPY "public"."notes" (body) FROM stdin;\nCREATE SCHEMA momo_employee_private;\nCOPY momo_employee_private.records (id) FROM stdin;\n\\.\n';
  assert.equal(assertLegacyPublicBackupScope({ ...legacy, applicationDataSql: payload }).productionRolloutReady, false);
  assert.throws(() => assertLegacyPublicBackupScope({ ...legacy,
    applicationDataSql: payload + 'CREATE TABLE public.role_permission_scopes (role_id uuid);' }), modernError);
  for (const text of ['SYNTHETIC_PRIVATE_PAYLOAD', 'null', '[]', '{}']) {
    assert.throws(() => assertLegacyPublicBackupScope({ ...legacy, manifestText: text }), error => {
      assert.match(error.message, /^INVALID_CAPTURE_MANIFEST:/u);
      assert.equal(error.message.includes('SYNTHETIC_PRIVATE_PAYLOAD'), false);
      return true;
    });
  }
});

test('legacy CLI rejects a current capture before Docker or migration parsing', () => {
  const directory = mkdtempSync(join(tmpdir(), 'momo-legacy-scope-test-'));
  try {
    const files = { 'schema.sql': 'CREATE SCHEMA "momo_employee_private";',
      'public_data.sql': 'SYNTHETIC_PRIVATE_PAYLOAD', 'history_schema.sql': 'SYNTHETIC', 'history_data.sql': 'SYNTHETIC' };
    for (const [name, contents] of Object.entries(files)) writeFileSync(join(directory, name), contents, { mode: 0o600 });
    const result = spawnSync(process.execPath, [resolve(import.meta.dirname, '../scripts/validate-production-backup-restore.mjs')], {
      cwd: resolve(import.meta.dirname, '..'), windowsHide: true, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, MOMO_PRODUCTION_BACKUP_DIR: directory, MOMO_LOCAL_DOCKER_BIN: process.execPath,
        MOMO_VALIDATE_AUTH_BACKUP: 'false', MOMO_EXTRA_MIGRATION_DIR: '', MOMO_PENDING_MIGRATIONS: '' },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, modernError);
    assert.equal((result.stdout + result.stderr).includes('SYNTHETIC_PRIVATE_PAYLOAD'), false);
    assert.equal(result.stdout.includes('"status": "PASS"'), false);
  } finally {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.match(basename(directory), /^momo-legacy-scope-test-/u);
    rmSync(directory, { recursive: true, force: true });
  }
});
