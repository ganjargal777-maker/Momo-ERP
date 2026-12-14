// Read-only integrity/coverage gate. This is NOT a database restore validator.
// The legacy repository restore script does not cover all private schemas.
// Future postdeploy captures must include momo_employee_private payroll data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REQUIRED_BASE_SCHEMAS = Object.freeze(['public', 'momo_bot_private', 'momo_core_private',
  'momo_messaging', 'momo_social_private', 'momo_reports_private', 'auth', 'supabase_migrations']);
export const EMPLOYEE_TABLES = Object.freeze(['memberships', 'records', 'audit']);
export const ATTENDANCE_TABLES = Object.freeze(['attendance_sessions', 'attendance_requests']);
export const EMPLOYEE_ARCHIVE_TABLES = Object.freeze(['employee_archives', 'employee_archive_requests']);
export const AUTHORIZATION_TABLES = Object.freeze(['public.roles', 'public.role_permissions',
  'public.user_roles', 'public.role_permission_scopes']);
export const OWNER_TABLE = 'momo_reports_private.settings_owners';
const FILES = Object.freeze(['capture.dump', 'schema.sql', 'public_data.sql', 'auth_schema.sql',
  'auth_data.sql', 'history_schema.sql', 'history_data.sql']);
const sha = value => createHash('sha256').update(value).digest('hex');
const HASH = /^[a-f0-9]{64}$/u;

function privatePath(directory, files) {
  assert(typeof directory === 'string' && isAbsolute(directory), 'absolute_private_backup_directory_required');
  const root = resolve(directory);
  let current = root;
  for (;;) {
    assert(existsSync(current) && !lstatSync(current).isSymbolicLink(), 'private_backup_path_unavailable_or_linked');
    assert(!existsSync(join(current, '.git')), 'raw_backup_must_stay_outside_git');
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
  assert(lstatSync(root).isDirectory(), 'private_backup_directory_required');
  const paths = [root, ...files.map(file => join(root, file))];
  for (const [index, path] of paths.entries()) {
    assert(existsSync(path) && !lstatSync(path).isSymbolicLink(), 'private_backup_file_unavailable_or_linked');
    const stat = lstatSync(path); assert(index === 0 ? stat.isDirectory() : stat.isFile(), 'private_backup_file_type_invalid');
    if (process.platform !== 'win32') assert((stat.mode & 0o077) === 0 && (typeof process.getuid !== 'function' || stat.uid === process.getuid()), 'owner_only_backup_permissions_required');
  }
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;" +
      "$paths=ConvertFrom-Json $env:MOMO_SOCIAL_BACKUP_ACL_PATHS;foreach($path in $paths){$a=Get-Acl -LiteralPath $path;" +
      "$owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;" +
      "$other=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -ne $sid });" +
      "if($owner -ne $sid -or $other.Count -ne 0){exit 19}}";
    const env = { ...process.env, MOMO_SOCIAL_BACKUP_ACL_PATHS: JSON.stringify(paths) };
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
    try { execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, windowsHide: true, stdio: 'ignore', timeout: 15000 }); }
    catch { throw new Error('owner_only_backup_permissions_required'); }
  }
  return root;
}

export function validateSocialBackupManifest(options = {}) {
  if (options.execute !== true) return { status: 'SKIPPED', reason: 'explicit_execution_required', productionWrites: 0, networkRequests: 0 };
  const report = { status: 'FAIL', scope: 'backup-manifest-integrity-and-schema-coverage-only', phase: options.phase,
    attendanceRequired: options.requireAttendance === true, employeeArchiveRequired: options.requireEmployeeArchive === true,
    productionWrites: 0, networkRequests: 0, rawRowsPrinted: false, credentialsRead: false,
    restoreVerified: false, productionRolloutReady: false };
  try {
    assert(['predeploy', 'postdeploy'].includes(options.phase), 'explicit_predeploy_or_postdeploy_phase_required');
    assert(options.requireAttendance === undefined || typeof options.requireAttendance === 'boolean', 'invalid_attendance_backup_requirement');
    assert(options.requireEmployeeArchive === undefined || typeof options.requireEmployeeArchive === 'boolean', 'invalid_employee_archive_backup_requirement');
    assert(HASH.test(options.expectedArchiveSha256 ?? '') && HASH.test(options.expectedManifestSha256 ?? ''), 'externally_recorded_archive_and_manifest_hashes_required');
    const directory = privatePath(options.backupDirectory, ['capture-manifest.json', ...FILES]);
    const manifestBytes = readFileSync(join(directory, 'capture-manifest.json'));
    assert.equal(sha(manifestBytes), options.expectedManifestSha256, 'capture_manifest_hash_mismatch');
    const manifest = JSON.parse(manifestBytes);
    assert(manifest.schemaVersion === 1 && manifest.profile === 'production' && manifest.projectRef === 'lxjkkqypiwnnrjmnpick', 'reviewed_production_capture_binding_required');
    assert(manifest.singleConsistentSnapshotVerified === true && manifest.sourceSnapshotTransactionReadOnly === true &&
      manifest.originalPgDumpInvocations === 1 && manifest.allSqlDerivedOfflineFromSameArchive === true && manifest.archiveSchemaTocVerified === true,
    'single_consistent_read_only_snapshot_manifest_required');
    assert(manifest.audit?.status === 'PASS' && manifest.audit.authMigrationHistoryDataIncluded === true &&
      manifest.audit.migrationHistoryDataIncluded === true, 'auth_and_migration_history_coverage_required');
    assert(Array.isArray(manifest.schemas) && new Set(manifest.schemas).size === manifest.schemas.length &&
      manifest.schemas.every(schema => typeof schema === 'string' && /^[a-z_][a-z0-9_]*$/u.test(schema)), 'invalid_capture_schema_inventory');
    const requiredSchemas = [...REQUIRED_BASE_SCHEMAS, ...(options.phase === 'postdeploy' || options.requireAttendance === true || options.requireEmployeeArchive === true ? ['momo_employee_private'] : [])];
    assert(requiredSchemas.every(schema => manifest.schemas.includes(schema)), 'required_application_auth_or_employee_schema_missing');
    assert(Array.isArray(manifest.audit.applicationSchemas) && requiredSchemas.filter(schema => !['auth', 'supabase_migrations'].includes(schema)).every(schema => manifest.audit.applicationSchemas.includes(schema)), 'application_projection_schema_coverage_missing');
    assert(manifest.sourceRowCounts && typeof manifest.sourceRowCounts === 'object' && !Array.isArray(manifest.sourceRowCounts) &&
      Object.values(manifest.sourceRowCounts).every(value => /^(?:0|[1-9][0-9]*)$/u.test(String(value))), 'source_table_count_inventory_required');
    for (const table of ['auth.users', 'auth.identities', 'auth.sessions', 'auth.refresh_tokens', 'auth.schema_migrations', 'supabase_migrations.schema_migrations'])
      assert(Object.hasOwn(manifest.sourceRowCounts, table), 'required_auth_or_history_table_missing');
    for (const table of AUTHORIZATION_TABLES.filter(name => options.phase === 'postdeploy' || name !== 'public.role_permission_scopes'))
      assert(Object.hasOwn(manifest.sourceRowCounts, table), 'unified_authorization_table_backup_required');
    assert(Object.hasOwn(manifest.sourceRowCounts, OWNER_TABLE), 'current_settings_owner_table_backup_required');
    const employeeSchemaPresent = manifest.schemas.includes('momo_employee_private');
    if (employeeSchemaPresent) {
      assert(manifest.audit.applicationSchemas.includes('momo_employee_private'), 'employee_schema_missing_from_application_projection');
      assert(EMPLOYEE_TABLES.every(table => Object.hasOwn(manifest.sourceRowCounts, 'momo_employee_private.' + table)), 'employee_membership_records_audit_backup_required');
    }
    const attendanceTablesCovered = ATTENDANCE_TABLES.filter(table => Object.hasOwn(manifest.sourceRowCounts, 'momo_employee_private.' + table));
    report.attendanceTablesCovered = attendanceTablesCovered;
    if (options.requireAttendance === true || attendanceTablesCovered.length > 0)
      assert(attendanceTablesCovered.length === ATTENDANCE_TABLES.length, 'attendance_session_and_request_backup_required');
    const employeeArchiveTablesCovered = EMPLOYEE_ARCHIVE_TABLES.filter(table => Object.hasOwn(manifest.sourceRowCounts, 'momo_employee_private.' + table));
    report.employeeArchiveTablesCovered = employeeArchiveTablesCovered;
    if (options.requireEmployeeArchive === true || employeeArchiveTablesCovered.length > 0)
      assert(employeeArchiveTablesCovered.length === EMPLOYEE_ARCHIVE_TABLES.length, 'employee_archive_ledger_and_requests_backup_required');
    assert(Array.isArray(manifest.files) && manifest.files.length === FILES.length &&
      new Set(manifest.files.map(file => file.name)).size === FILES.length && manifest.files.every(file => FILES.includes(file.name)), 'fixed_capture_file_inventory_required');
    for (const file of manifest.files) {
      assert(HASH.test(file.sha256 ?? '') && Number.isSafeInteger(file.bytes) && file.bytes > 0, 'invalid_capture_file_metadata');
      const bytes = readFileSync(join(directory, file.name));
      assert.equal(bytes.length, file.bytes, 'capture_file_size_mismatch');
      assert.equal(sha(bytes), file.sha256, 'capture_file_hash_mismatch');
    }
    assert.equal(manifest.archiveSha256, options.expectedArchiveSha256, 'externally_recorded_archive_hash_mismatch');
    assert.equal(manifest.files.find(file => file.name === 'capture.dump').sha256, options.expectedArchiveSha256, 'canonical_archive_linkage_mismatch');
    Object.assign(report, { status: 'PASS', backupDirectory: directory, filesVerified: FILES.length,
      schemaCount: manifest.schemas.length, singleConsistentSnapshotVerified: true, employeeSchemaPresent,
      employeeTablesCovered: employeeSchemaPresent ? [...EMPLOYEE_TABLES] : [],
      attendanceTablesCovered, employeeArchiveTablesCovered,
      authorizationTablesCovered: AUTHORIZATION_TABLES.filter(table => Object.hasOwn(manifest.sourceRowCounts, table)),
      settingsOwnerTableCovered: OWNER_TABLE,
      archiveSha256: options.expectedArchiveSha256, manifestSha256: options.expectedManifestSha256,
      nextGate: 'Use a private-schema-aware isolated full restore, real Auth/RBAC acceptance, row retention and migration rollback validator. The legacy generic repository restore script alone is insufficient.' });
  } catch (error) {
    const code = String(error.message).split('\n')[0];
    // JSON/parser/filesystem exceptions can contain source excerpts or paths.
    // Return only our fixed validation codes, never an arbitrary error message.
    report.error = /^[a-z_]{1,120}$/u.test(code) ? code : 'backup_manifest_validation_failed';
  }
  return report;
}

export function parseArguments(args) {
  const options = {}, seen = new Set();
  const names = { '--backup-directory': 'backupDirectory', '--phase': 'phase', '--expected-archive-sha256': 'expectedArchiveSha256', '--expected-manifest-sha256': 'expectedManifestSha256' };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]; assert(!seen.has(flag), 'duplicate_backup_validation_option'); seen.add(flag);
    if (flag === '--execute') { options.execute = true; continue; }
    if (flag === '--require-attendance') { options.requireAttendance = true; continue; }
    if (flag === '--require-employee-archive') { options.requireEmployeeArchive = true; continue; }
    assert(Object.hasOwn(names, flag), 'unknown_backup_validation_option');
    const value = args[++index]; assert(typeof value === 'string' && value && !value.startsWith('--'), 'missing_backup_validation_option_value'); options[names[flag]] = value;
  }
  return options;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { const result = validateSocialBackupManifest(parseArguments(process.argv.slice(2))); console.log(JSON.stringify(result, null, 2)); if (!['PASS', 'SKIPPED'].includes(result.status)) process.exitCode = 1; }
  catch { console.error(JSON.stringify({ status: 'FAIL', error: 'invalid_backup_validation_arguments', productionWrites: 0, rawRowsPrinted: false })); process.exitCode = 1; }
}
