import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { validateSocialBackupManifest, REQUIRED_BASE_SCHEMAS, EMPLOYEE_TABLES, ATTENDANCE_TABLES, EMPLOYEE_ARCHIVE_TABLES, AUTHORIZATION_TABLES, OWNER_TABLE, parseArguments } from '../scripts/validate-social-backup-manifest.mjs';
const sha = value => createHash('sha256').update(value).digest('hex');

test('Social backup gate is inert and rejects missing explicit hashes/phase', () => {
  assert.equal(validateSocialBackupManifest().status, 'SKIPPED');
  assert.equal(validateSocialBackupManifest({ execute: true }).status, 'FAIL');
  assert.throws(() => parseArguments(['--execute', '--execute']));
  assert.throws(() => parseArguments(['--unexpected']));
  assert.equal(parseArguments(['--require-attendance']).requireAttendance, true);
  assert.throws(() => parseArguments(['--require-attendance', '--require-attendance']));
  assert.equal(parseArguments(['--require-employee-archive']).requireEmployeeArchive, true);
  assert.throws(() => parseArguments(['--require-employee-archive', '--require-employee-archive']));
});

test('predeploy absence is explicit; postdeploy requires private payroll/member/audit coverage and exact hashes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'momo-social-manifest-synthetic-'));
  if (process.platform === 'win32') execFileSync('icacls.exe', [directory, '/inheritance:r', '/grant:r', userInfo().username + ':(OI)(CI)F'], { windowsHide: true, stdio: 'ignore' });
  const manifest = { schemaVersion: 1, profile: 'production', projectRef: 'lxjkkqypiwnnrjmnpick',
    singleConsistentSnapshotVerified: true, sourceSnapshotTransactionReadOnly: true, originalPgDumpInvocations: 1,
    allSqlDerivedOfflineFromSameArchive: true, archiveSchemaTocVerified: true, schemas: [...REQUIRED_BASE_SCHEMAS],
    audit: { status: 'PASS', authMigrationHistoryDataIncluded: true, migrationHistoryDataIncluded: true,
      applicationSchemas: REQUIRED_BASE_SCHEMAS.filter(schema => !['auth', 'supabase_migrations'].includes(schema)) },
    sourceRowCounts: Object.fromEntries(['auth.users', 'auth.identities', 'auth.sessions', 'auth.refresh_tokens', 'auth.schema_migrations', 'supabase_migrations.schema_migrations'].map(name => [name, '0'])), files: [] };
  for (const table of AUTHORIZATION_TABLES.filter(table => table !== 'public.role_permission_scopes')) manifest.sourceRowCounts[table] = '0';
  manifest.sourceRowCounts[OWNER_TABLE] = '0';
  for (const name of ['capture.dump', 'schema.sql', 'public_data.sql', 'auth_schema.sql', 'auth_data.sql', 'history_schema.sql', 'history_data.sql']) {
    const bytes = Buffer.from('SYNTHETIC manifest fixture: ' + name); writeFileSync(join(directory, name), bytes, { mode: 0o600 });
    manifest.files.push({ name, bytes: bytes.length, sha256: sha(bytes) });
  }
  manifest.archiveSha256 = manifest.files[0].sha256;
  const options = phase => { const bytes = Buffer.from(JSON.stringify(manifest)); writeFileSync(join(directory, 'capture-manifest.json'), bytes, { mode: 0o600 }); return { execute: true, phase, backupDirectory: directory, expectedArchiveSha256: manifest.archiveSha256, expectedManifestSha256: sha(bytes) }; };
  try {
    const pre = validateSocialBackupManifest(options('predeploy')); assert.equal(pre.status, 'PASS'); assert.equal(pre.restoreVerified, false); assert.equal(pre.productionRolloutReady, false);
    delete manifest.sourceRowCounts[OWNER_TABLE];
    assert.equal(validateSocialBackupManifest(options('predeploy')).status, 'FAIL', 'Current predeploy owner table must be captured.');
    manifest.sourceRowCounts[OWNER_TABLE] = '0';
    assert.equal(validateSocialBackupManifest(options('postdeploy')).status, 'FAIL');
    manifest.schemas.push('momo_employee_private'); manifest.audit.applicationSchemas.push('momo_employee_private');
    assert.equal(validateSocialBackupManifest(options('postdeploy')).status, 'FAIL');
    for (const table of EMPLOYEE_TABLES) manifest.sourceRowCounts['momo_employee_private.' + table] = '0';
    assert.equal(validateSocialBackupManifest(options('postdeploy')).status, 'FAIL', 'Postdeploy scope table must be captured too.');
    manifest.sourceRowCounts['public.role_permission_scopes'] = '0';
    const oldSocial = validateSocialBackupManifest(options('postdeploy'));
    assert.equal(oldSocial.status, 'PASS'); assert.equal(oldSocial.attendanceRequired, false);
    assert.deepEqual(oldSocial.attendanceTablesCovered, []);
    const attendanceOptions = () => ({ ...options('postdeploy'), requireAttendance: true });
    assert.equal(validateSocialBackupManifest(attendanceOptions()).error, 'attendance_session_and_request_backup_required');
    manifest.sourceRowCounts['momo_employee_private.' + ATTENDANCE_TABLES[0]] = '0';
    assert.equal(validateSocialBackupManifest(options('postdeploy')).error, 'attendance_session_and_request_backup_required', 'Partial attendance coverage fails even without the flag.');
    manifest.sourceRowCounts['momo_employee_private.' + ATTENDANCE_TABLES[1]] = '0';
    const newAttendance = validateSocialBackupManifest(attendanceOptions());
    assert.equal(newAttendance.status, 'PASS'); assert.equal(newAttendance.attendanceRequired, true);
    assert.deepEqual(newAttendance.attendanceTablesCovered, [...ATTENDANCE_TABLES]);
    assert.equal(newAttendance.restoreVerified, false); assert.equal(newAttendance.productionRolloutReady, false);
    assert.equal(validateSocialBackupManifest({ ...options('postdeploy'), requireAttendance: 'true' }).error, 'invalid_attendance_backup_requirement');
    assert.deepEqual(newAttendance.employeeArchiveTablesCovered, []);
    const archiveOptions = () => ({...attendanceOptions(), requireEmployeeArchive:true});
    assert.equal(validateSocialBackupManifest(archiveOptions()).error, 'employee_archive_ledger_and_requests_backup_required');
    manifest.sourceRowCounts['momo_employee_private.' + EMPLOYEE_ARCHIVE_TABLES[0]]='0';
    assert.equal(validateSocialBackupManifest(options('postdeploy')).error, 'employee_archive_ledger_and_requests_backup_required', 'A partial ledger/receipt capture fails even without an explicit flag.');
    manifest.sourceRowCounts['momo_employee_private.' + EMPLOYEE_ARCHIVE_TABLES[1]]='0';
    const archived=validateSocialBackupManifest(archiveOptions());assert.equal(archived.status,'PASS');assert.equal(archived.employeeArchiveRequired,true);assert.deepEqual(archived.employeeArchiveTablesCovered,[...EMPLOYEE_ARCHIVE_TABLES]);assert.equal(archived.restoreVerified,false);
    assert.equal(validateSocialBackupManifest({...options('postdeploy'),requireEmployeeArchive:'true'}).error,'invalid_employee_archive_backup_requirement');
    const valid = options('postdeploy');
    writeFileSync(join(directory, 'public_data.sql'), 'SYNTHETIC tamper', { mode: 0o600 });
    assert.equal(validateSocialBackupManifest(valid).status, 'FAIL');
    assert.equal(readFileSync(join(directory, 'capture.dump')).toString().startsWith('SYNTHETIC'), true);
    const malformed = Buffer.from('{ SYNTHETIC_PRIVATE_MARKER');
    writeFileSync(join(directory, 'capture-manifest.json'), malformed, { mode: 0o600 });
    const redacted = validateSocialBackupManifest({ ...valid, expectedManifestSha256: sha(malformed) });
    assert.equal(redacted.error, 'backup_manifest_validation_failed');
    assert.equal(JSON.stringify(redacted).includes('SYNTHETIC_PRIVATE_MARKER'), false);
  } finally {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir())); assert.match(directory, /momo-social-manifest-synthetic-/u);
    rmSync(directory, { recursive: true, force: false });
  }
});
