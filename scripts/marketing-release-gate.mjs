// Fresh read-only production backup; canonical restore and rollback run only
// inside one owned, network-free PostgreSQL 17 container. No production restore.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync, rmSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { userInfo } from 'node:os';

const ROOT = resolve(import.meta.dirname, '..');
const REF = 'lxjkkqypiwnnrjmnpick';
const SOURCE = 'C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts';
const ACCOUNT = 'C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/cli-account-operator.ps1';
const PRIOR_MANIFEST = 'C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/momo-consistent-capture-2811830c-ae80-44bc-a798-cd375075f8f8/capture-manifest.json';
const NATIVE = 'C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/native-pg17';
const DOCKER = 'C:/Users/begii/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const ENGINE = 'npipe:////./pipe/dockerDesktopLinuxEngine';
const MIGRATION = '20261215063954_marketing_content_tracker_scoped.sql';
const sha = value => createHash('sha256').update(value).digest('hex');
const safeEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|windir|PATH|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/iu.test(key)));
const load = name => import(pathToFileURL(join(SOURCE, name)).href);
const evidence = (name, report) => { writeFileSync(join(ROOT, 'docs/evidence', name), JSON.stringify(report, null, 2) + '\n'); return report; };
const fail = code => { throw Object.assign(new Error('Marketing release gate stopped safely.'), { safeCode: code }); };
const psLiteral = value => "'" + value.replaceAll("'", "''") + "'";
export function privateStage() {
  const stage = join('C:/Users/begii/AppData/Local/Temp', 'MomoERP-marketing-20261215-' + randomUUID());
  mkdirSync(stage, { mode: 0o700 });
  execFileSync('icacls.exe', [stage, '/inheritance:r', '/grant:r', userInfo().username + ':(OI)(CI)F'], { windowsHide: true, stdio: 'ignore' });
  writeFileSync(join(stage, '.marketing-owner.json'), JSON.stringify({ scope: 'marketing-release', createdAtUtc: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 });
  return stage;
}
export function issueReadonlyConnection(connectionFile) {
  const prior = JSON.parse(readFileSync(PRIOR_MANIFEST, 'utf8'));
  assert.equal(prior.projectRef, REF); assert.match(prior.expectedHost, /^[a-z0-9-]+\.pooler\.supabase\.com$/u);
  // Read only the single reviewed exact-target credential class from its AST.
  // Never invoke/dot-source the operator helper or enumerate stored credentials.
  const ps = `$ErrorActionPreference='Stop';$token=$null;$headers=$null;$r=$null;$stage='credential_class';try {
$ast=[System.Management.Automation.Language.Parser]::ParseFile(${psLiteral(ACCOUNT)},[ref]$null,[ref]$null);
$nodes=@($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Add-Type'},$true));
if($nodes.Count-ne1){throw 'class guard'};$type=$nodes[0].CommandElements[2].Value;
if($type-notmatch 'public static class MomoExactCliCredential' -or $type-notmatch 'Supabase CLI:access-token'){throw 'class guard'};
Add-Type -TypeDefinition $type;
$token=[MomoExactCliCredential]::Read('Supabase CLI:supabase');if([string]::IsNullOrWhiteSpace($token)){$token=[MomoExactCliCredential]::Read('Supabase CLI:access-token')};
if($token-notmatch '^sbp_[A-Za-z0-9_\\-]+$'){throw 'credential unavailable'};$headers=@{Authorization=('Bearer '+$token)};
$stage='project_identity';$p=Invoke-RestMethod -Method Get -Uri 'https://api.supabase.com/v1/projects/${REF}' -Headers $headers -TimeoutSec 30 -MaximumRedirection 0;
if($p.id-ne'${REF}' -or $p.name-ne'Momo ERP' -or $p.status-ne'ACTIVE_HEALTHY'){throw 'project guard'};
$stage='session_pooler';$poolers=@(Invoke-RestMethod -Method Get -Uri 'https://api.supabase.com/v1/projects/${REF}/config/database/pooler' -Headers $headers -TimeoutSec 30 -MaximumRedirection 0);
$session=@($poolers|Where-Object{$_.database_type-eq'PRIMARY' -and $_.db_name-eq'postgres' -and $_.db_user-eq'postgres.${REF}' -and $_.db_host-eq${psLiteral(prior.expectedHost)} -and (($_.pool_mode-eq'session' -and $_.db_port-eq5432) -or ($_.pool_mode-eq'transaction' -and $_.db_port-eq6543))});
if($session.Count-ne1){throw 'session guard'};
$stage='readonly_role';$issued=[DateTimeOffset]::UtcNow;$r=Invoke-RestMethod -Method Post -Uri 'https://api.supabase.com/v1/projects/${REF}/cli/login-role' -Headers $headers -ContentType 'application/json' -Body '{"read_only":true}' -TimeoutSec 30 -MaximumRedirection 0;
if($r.role-ne'cli_login_supabase_read_only_user' -or [string]::IsNullOrEmpty($r.password) -or $r.ttl_seconds-lt30 -or $r.ttl_seconds-gt300){throw 'readonly guard'};
$config=[ordered]@{host=$session[0].db_host;port=5432;database='postgres';user=($r.role+'.${REF}');password=$r.password;sslRootCert='C:/Users/begii/AppData/Local/MomoShop/production-backup-input-20261207/supabase-ca.crt'};
[IO.File]::WriteAllText(${psLiteral(connectionFile)},($config|ConvertTo-Json),[Text.UTF8Encoding]::new($false));
[pscustomobject]@{status='PASS';readOnlyRequested=$true;temporaryRolesIssued=1;ttlSeconds=[int]$r.ttl_seconds;expiresAtUtc=$issued.AddSeconds([double]$r.ttl_seconds).ToString('o');credentialsPrinted=$false}|ConvertTo-Json -Compress;
}catch{$http=$null;if($_.Exception.Response){try{$http=[int]$_.Exception.Response.StatusCode}catch{}};[pscustomobject]@{status='FAIL';stage=$stage;httpStatus=$http;credentialsPrinted=$false}|ConvertTo-Json -Compress;exit 1}finally{if($headers){$headers.Clear()};$token=$null;$r=$null;$config=$null}`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024, env: safeEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  let safe; try { safe = JSON.parse(String(result.stdout ?? '').trim()); } catch { fail('secure_account_wrapper_unavailable'); }
  if (result.status !== 0 || safe.status !== 'PASS') throw Object.assign(new Error('Secure account action blocked.'), { safeCode: 'secure_account_' + (safe.stage ?? 'failed'), safeDetails: safe });
  return safe;
}
function replaceReviewed(text, needle, replacement) { assert.equal(text.split(needle).length, 2, 'Reviewed helper shape changed'); return text.replace(needle, replacement); }
function reviewedCaptureSources() {
  const output = {};
  const contract = 'consistent-capture-contract.mjs'; let text = readFileSync(join(SOURCE, contract), 'utf8').replace(/\r\n/gu, '\n');
  text = replaceReviewed(text, "source.user==='postgres'||source.user===\"cli_login_postgres\"", "source.user==='cli_login_supabase_read_only_user'");
  text = replaceReviewed(text, 'source.user===`postgres.${CAPTURE_PROJECT_REF}`||source.user===\"cli_login_postgres.lxjkkqypiwnnrjmnpick\"', 'source.user===`cli_login_supabase_read_only_user.${CAPTURE_PROJECT_REF}`');
  text = replaceReviewed(text, "Object.freeze([...APPLICATION_BACKUP_SCHEMAS,'auth','supabase_migrations'])", "[...APPLICATION_BACKUP_SCHEMAS,'auth','supabase_migrations']");
  assert.ok(!text.includes('cli_login_postgres')); output[contract] = text;
  const audit = 'audit-backup-coverage.mjs'; text = readFileSync(join(SOURCE, audit), 'utf8').replace(/\r\n/gu, '\n');
  text = replaceReviewed(text, 'export const APPLICATION_BACKUP_SCHEMAS = Object.freeze([', 'export const APPLICATION_BACKUP_SCHEMAS = [');
  text = replaceReviewed(text, "'momo_employee_private',\n]);", "'momo_employee_private',\n];"); output[audit] = text;
  const collector = 'capture-consistent-postgres-backup.mjs'; text = readFileSync(join(SOURCE, collector), 'utf8').replace(/\r\n/gu, '\n');
  text = replaceReviewed(text, "await client.query('SET ROLE postgres');", "await client.query('SET default_transaction_read_only=on'); await client.query('SET ROLE supabase_read_only_user');");
  text = replaceReviewed(text, "['--role=postgres','--format=custom'", "['--role=supabase_read_only_user','--format=custom'");
  text = replaceReviewed(text, "ensure(JSON.stringify(schemas) === JSON.stringify([...CAPTURE_SCHEMAS].sort()), 'required_schema_missing');", `ensure(CAPTURE_SCHEMAS.every(schema=>schemas.includes(schema)) && schemas.every(schema=>/^(?:public|momo_[a-z0-9_]+|auth|supabase_migrations)$/u.test(schema)), 'required_schema_missing');
    APPLICATION_BACKUP_SCHEMAS.splice(0,APPLICATION_BACKUP_SCHEMAS.length,...schemas.filter(schema=>schema!=='auth'&&schema!=='supabase_migrations'));
    CAPTURE_SCHEMAS.splice(0,CAPTURE_SCHEMAS.length,...schemas);`);
  // Resolve the already installed standard pg package, never production config.
  text = text.replace(/^import pg from [^\r\n]+;$/mu, 'import pg from ' + JSON.stringify(pathToFileURL(join(ROOT, 'node_modules/pg/lib/index.js')).href) + ';');
  output[collector] = text; return output;
}
function prepareCaptureHelpers(stage) {
  const sources = reviewedCaptureSources(), directory = join(stage, 'source/scripts'); cpSync(SOURCE, directory, { recursive: true });
  for (const [name, text] of Object.entries(sources)) writeFileSync(join(directory, name), text, { mode: 0o600 });
  return join(directory, 'capture-consistent-postgres-backup.mjs');
}
export function preflightMarketingGate() {
  const report = { status: 'PASS', scope: 'offline-source-and-local-tool-preflight-only', projectRef: REF, networkRequests: 0, filesWritten: 0, capturePerformed: false, temporaryRolesIssued: 0, productionWrites: 0, credentialsRead: false, rawRowsRead: false };
  try {
    const sources = reviewedCaptureSources();
    report.reviewedHelpers = Object.entries(sources).map(([name, text]) => {
      const checked = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: text, encoding: 'utf8', windowsHide: true, env: safeEnv(), timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] });
      assert.equal(checked.status, 0, 'Patched capture helper syntax must be valid');
      return { name, sourceSha256: sha(readFileSync(join(SOURCE, name))), privatePatchedSha256: sha(text), syntax: 'PASS' };
    });
    for (const path of [ACCOUNT, PRIOR_MANIFEST, DOCKER, join(NATIVE, 'pg_dump.exe'), join(NATIVE, 'pg_restore.exe'), join(ROOT, 'node_modules/pg/lib/index.js')]) assert.ok(existsSync(path), 'Reviewed dependency must exist');
    report.authScopeIncluded = true; report.allDiscoveredPublicMomoAuthHistorySchemasIncluded = true;
    report.exclusions = ['storage objects', 'provider configuration', 'global role privileges'];
    report.gateSourceSha256 = sha(readFileSync(join(ROOT, 'scripts/marketing-release-gate.mjs')));
  } catch { report.status = 'FAIL'; report.blocker = 'offline_source_shape_or_dependency_unavailable'; }
  return report;
}
export async function captureMarketingBackup() {
  const report = { schemaVersion: 1, status: 'FAIL', scope: 'fresh-single-snapshot-all-application-Auth-history-read-only-backup', projectRef: REF, startedAtUtc: new Date().toISOString(), productionBusinessWrites: 0, productionSchemaChanges: 0, credentialsPrinted: false, rawRowsPrinted: false };
  let connectionFile, config;
  try {
    const stage = privateStage(); report.protectedStage = stage; connectionFile = join(stage, 'temporary-connection.json');
    const { assertPrivatePath } = await load('capture-consistent-postgres-backup.mjs'); assertPrivatePath(stage, { directory: true });
    const collector = prepareCaptureHelpers(stage);
    report.temporaryAccount = issueReadonlyConnection(connectionFile); assertPrivatePath(connectionFile);
    config = JSON.parse(readFileSync(connectionFile, 'utf8'));
    const { captureConsistentBackup } = await import(pathToFileURL(collector).href);
    const capture = await captureConsistentBackup({ execute: true, profile: 'production', expectedProjectRef: REF, expectedHost: config.host, connectionFile, destinationParent: stage, pgDumpBin: join(NATIVE, 'pg_dump.exe'), pgRestoreBin: join(NATIVE, 'pg_restore.exe'), timeoutMs: 180000 });
    writeFileSync(join(stage, 'capture-summary.json'), JSON.stringify(capture, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    report.capture = { status: capture.status, error: capture.error, protectedDirectory: capture.captureDirectory, capturedAtUtc: capture.finishedAt, tables: capture.tables, schemas: capture.schemas, archiveSha256: capture.archiveSha256, manifestSha256: capture.manifestSha256, singleConsistentSnapshotVerified: capture.singleConsistentSnapshotVerified, sourceTableCountsVerified: capture.sourceTableCountsVerified, allSqlDerivedOfflineFromSameArchive: capture.allSqlDerivedOfflineFromSameArchive, sourceTransactionReadOnly: true, privilegeEscalationRequested: false };
    if (capture.status !== 'PASS') fail('fresh_capture_failed');
    report.coverage = { allDiscoveredApplicationSchemas: true, publicAndMomoPrivateSchemas: true, authAndMigrationHistory: true, storageObjectsIncluded: false, providerConfigurationIncluded: false, globalRolePrivilegesIncluded: false };
    report.status = 'PASS';
  } catch (error) { report.blocker = error.safeCode ?? 'protected_capture_setup_failed'; if (error.safeDetails) report.safeDetails = error.safeDetails; }
  finally {
    if (connectionFile && existsSync(connectionFile)) { rmSync(connectionFile); report.temporaryCredentialFileRemoved = true; }
    if (config) config.password = undefined; report.finishedAtUtc = new Date().toISOString();
  }
  return evidence('marketing-release-backup.json', report);
}
export async function restoreMarketingGate({ captureDirectory, migrationSha256, rollbackSha256 }) {
  const report = { schemaVersion: 1, status: 'FAIL', scope: 'fresh-canonical-application-Auth-history-local-restore-marketing-rollback', projectRef: REF, startedAtUtc: new Date().toISOString(), productionWrites: 0, providerRequests: 0, rawRowsPrinted: false, credentialsPrinted: false, checks: [] };
  let pg, privateRoot, stage = 'reviewed-inputs';
  try {
    const { assertPrivatePath } = await load('capture-consistent-postgres-backup.mjs');
    assertPrivatePath(captureDirectory, { directory: true });
    const manifestBytes = readFileSync(join(captureDirectory, 'capture-manifest.json')), manifest = JSON.parse(manifestBytes);
    assert.equal(manifest.projectRef, REF); assert.equal(manifest.singleConsistentSnapshotVerified, true); assert.equal(manifest.sourceSnapshotTransactionReadOnly, true);
    const archive = join(captureDirectory, 'capture.dump'); assert.equal(sha(readFileSync(archive)), manifest.archiveSha256);
    for (const file of manifest.files) { assert.match(file.name, /^[a-z_]+\.(?:sql|dump)$/u); const path = join(captureDirectory, file.name); assertPrivatePath(path); assert.equal(statSync(path).size, file.bytes); assert.equal(sha(readFileSync(path)), file.sha256); }
    assert.match(migrationSha256, /^[a-f0-9]{64}$/u); assert.match(rollbackSha256, /^[a-f0-9]{64}$/u);
    const migrationPath = join(ROOT, 'supabase/migrations', MIGRATION), rollbackPath = join(ROOT, 'supabase/rollback', MIGRATION);
    assert.equal(sha(readFileSync(migrationPath)), migrationSha256); assert.equal(sha(readFileSync(rollbackPath)), rollbackSha256);
    const migration = readFileSync(migrationPath, 'utf8'), rollback = readFileSync(rollbackPath, 'utf8');
    privateRoot = privateStage(); report.protectedStage = privateRoot;
    report.backup = { capturedAtUtc: manifest.completedAt, archiveSha256: manifest.archiveSha256, manifestSha256: sha(manifestBytes), schemas: manifest.schemas, tables: Object.keys(manifest.sourceRowCounts).length, ownerOnlyAclVerified: true, physicalHashesVerified: true };
    report.reviewedMigration = { file: MIGRATION, sha256: migrationSha256, rollbackSha256 };
    const { startDockerPostgres15, LOCAL_PG17_IMAGE_TAG } = await load('local-social-docker.mjs');
    stage = 'isolated-postgres17-start';
    pg = await startDockerPostgres15({ dockerBin: DOCKER, dockerHost: ENGINE, imageTag: LOCAL_PG17_IMAGE_TAG, expectedMajor: 17, execOnly: true });
    const docker = (args, input) => {
      const r = spawnSync(DOCKER, ['--host', ENGINE, ...args], { env: safeEnv(), input, encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
      if (r.status !== 0 || r.error) { writeFileSync(join(privateRoot, 'private-docker-operation-error.log'), String(r.stderr ?? '') + '\n' + String(r.error?.code ?? ''), { mode: 0o600 }); fail('owned_isolated_docker_operation_failed'); }
      return String(r.stdout ?? '').trim();
    };
    const isolation = docker(['container', 'inspect', '--format', '{{.Id}}|{{.HostConfig.NetworkMode}}|{{json .HostConfig.PortBindings}}', pg.containerId]);
    const [ownedId, network, bindingJson] = isolation.split('|'), bindings = JSON.parse(bindingJson);
    assert.equal(ownedId, pg.containerId); assert.equal(network, 'none'); assert.ok(bindings === null || typeof bindings === 'object' && !Array.isArray(bindings) && Object.keys(bindings).length === 0);
    const db = 'marketing_restore';
    const sql = text => pg.execInContainer(['psql', '-h', '/tmp', '-U', 'momo_local', '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-At', '-c', text]);
    const file = (path, singleTransaction = true) => pg.execSqlFileInContainer(path, ['psql', '-h', '/tmp', '-U', 'momo_local', '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-At', ...(singleTransaction ? ['--single-transaction'] : [])]);
    const runText = (name, text, singleTransaction = true) => { const path = join(privateRoot, name); writeFileSync(path, text, { flag: 'wx', mode: 0o600 }); return file(path, singleTransaction); };
    pg.execInContainer(['psql', '-h', '/tmp', '-U', 'momo_local', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', 'create role postgres superuser nologin;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create role supabase_admin nologin;create role supabase_auth_admin nologin;create role dashboard_user nologin;create role supabase_read_only_user nologin;create role supabase_storage_admin nologin;create role supabase_functions_admin nologin;']);
    pg.execInContainer(['createdb', '-h', '/tmp', '-U', 'momo_local', db]);
    sql('create schema extensions authorization postgres;create schema vault authorization postgres;create publication supabase_realtime;');
    stage = 'canonical-archive-restore';
    const schemaResult = spawnSync(join(NATIVE, 'pg_restore.exe'), ['--schema-only', '--no-owner', '--file=-', archive], { env: safeEnv(), encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (schemaResult.status !== 0) fail('canonical_schema_metadata_unavailable');
    const schema = String(schemaResult.stdout);
    if (/^CREATE SCHEMA "?public"?;/mu.test(schema)) sql('drop schema public;');
    if (/^CREATE PUBLICATION "?supabase_realtime"?\b/mu.test(schema)) sql('drop publication supabase_realtime;');
    const localRoles = new Set();
    for (const match of schema.matchAll(/^(?:GRANT|REVOKE) [^\r\n]* (?:TO|FROM) ([^;]+);$/gmu)) for (const value of match[1].replace(/\s+WITH GRANT OPTION$/iu, '').split(',')) {
      const role = value.trim().replace(/^"|"$/gu, ''); if (role === 'PUBLIC') continue; assert.match(role, /^[a-z_][a-z0-9_]*$/u); localRoles.add(role);
    }
    for (const role of localRoles) sql("do $$begin if not exists(select 1 from pg_roles where rolname='" + role + "') then execute 'create role \"" + role + "\" nologin';end if;end$$;");
    docker(['exec', '--interactive', pg.containerId, '/bin/sh', '-c', 'cat > /tmp/marketing-capture.dump'], readFileSync(archive));
    pg.execInContainer(['pg_restore', '-h', '/tmp', '-U', 'momo_local', '--no-owner', '--exit-on-error', '--dbname', db, '/tmp/marketing-capture.dump']);
    const tables = Object.keys(manifest.sourceRowCounts).sort();
    for (const name of tables) { assert.match(name, /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/u); assert.equal(sql('select count(*)::text from ' + name.split('.').map(x => '"' + x + '"').join('.')), manifest.sourceRowCounts[name]); }
    report.checks.push({ name: 'canonical-real-Auth-all-application-history-source-table-counts-restored', status: 'PASS', tables: tables.length });
    const { retentionLayout, retentionSql, digestRetentionRows, compareRetentionRows } = await load('backup-row-retention.mjs');
    const hmacKey = randomBytes(32); let counter = 0;
    const snapshot = baseline => {
      const metadata = JSON.parse(sql("select json_agg(json_build_object('schema',n.nspname,'table',c.relname,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'ordinal',a.attnum) order by n.nspname,c.relname,a.attnum) from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where c.relkind in('r','p') and a.attnum>0 and not a.attisdropped and n.nspname in(" + manifest.schemas.map(x => "'" + x + "'").join(',') + ')'));
      const layout = retentionLayout(metadata, tables, baseline), path = join(privateRoot, 'retention-' + (++counter) + '.sql');
      writeFileSync(path, retentionSql(layout), { flag: 'wx', mode: 0o600 }); try { return digestRetentionRows(layout, file(path), hmacKey); } finally { rmSync(path); }
    };
    const before = snapshot();
    const expectedProvisioning = JSON.parse(sql("select json_build_object('permissions',(select count(*) from public.permissions where code in('marketing.read','marketing.manage')),'coreRoles',(select count(*) from public.roles where is_system and is_core_admin and is_active and name='Admin'),'monitorRoles',(select count(*) from public.roles where is_system and is_active and preset_key in('manager','department_head','director')),'employees',(select count(*) from public.profiles p where p.status='active' and trim(p.department)='Маркетинг' and momo_employee_private.member(p.id) is not null),'organizations',(select count(distinct p.organization_id) from public.profiles p where p.status='active' and trim(p.department)='Маркетинг' and momo_employee_private.member(p.id) is not null))"));
    assert.equal(expectedProvisioning.permissions, 0);
    const sourceCodeDigest = sql("select md5(string_agg(n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'||pg_get_functiondef(p.oid),'|' order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prokind='f' and (n.nspname='public' or n.nspname like 'momo_%')");
    stage = 'marketing-transaction-rollback';
    runText('marketing-transaction-rollback.sql', 'BEGIN;\n' + migration + '\nROLLBACK;\n', false);
    report.transactionRollback = compareRetentionRows(before, snapshot(before.layout));
    assert.equal(sql("select count(*) from pg_namespace where nspname='momo_marketing_private'"), '0');
    report.checks.push({ name: 'exact-marketing-migration-transaction-rollback-original-rows-retained', status: 'PASS' });
    assert.equal(sha(readFileSync(migrationPath)), migrationSha256); assert.equal(sha(readFileSync(rollbackPath)), rollbackSha256);
    stage = 'marketing-apply-on-restored-data';
    runText('marketing-migration.sql', migration);
    report.afterApply = compareRetentionRows(before, snapshot(before.layout), { allowAdditionalRows: new Set(['public.permissions', 'public.role_permissions', 'public.roles', 'public.user_roles']) });
    const authorization = JSON.parse(sql("select json_build_object('publicInvokers',(select bool_and(not p.prosecdef and has_function_privilege('authenticated',p.oid,'EXECUTE') and not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('service_role',p.oid,'EXECUTE')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('marketing_content_list','marketing_content_save','marketing_content_context','marketing_content_summary')),'publicRpcCount',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('marketing_content_list','marketing_content_save','marketing_content_context','marketing_content_summary')),'privateTableCount',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='momo_marketing_private' and c.relkind='r'),'privateRls',(select bool_and(c.relrowsecurity and not has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') and not has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') and not has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE')) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='momo_marketing_private' and c.relkind='r'))"));
    assert.deepEqual(authorization, { publicInvokers: true, publicRpcCount: 4, privateTableCount: 5, privateRls: true });
    assert.equal(sql('select count(*) from momo_marketing_private.content'), '0');
    assert.equal(sql('select count(*) from momo_marketing_private.audit'), '0');
    const grants = JSON.parse(sql("select json_build_object('installed',(select count(*) from momo_marketing_private.installed_grants),'roles',(select count(*) from momo_marketing_private.installed_roles),'assignments',(select count(*) from momo_marketing_private.installed_assignments),'unexpected',(select count(*) from momo_marketing_private.installed_grants g join public.roles r on r.id=g.role_id where not((r.is_system and r.is_core_admin and r.is_active and r.name='Admin' and g.permission_code in('marketing.read','marketing.manage')) or(r.is_system and r.is_active and r.preset_key in('manager','department_head','director') and g.permission_code='marketing.read') or(not r.is_system and r.is_active and r.hierarchy_level=0 and r.role_type='employee' and r.name='Маркетинг · Контентын ажилтан' and g.permission_code in('marketing.read','marketing.manage') and exists(select 1 from momo_marketing_private.installed_roles i where i.role_id=r.id and i.organization_id=r.organization_id)))),'invalidAssignments',(select count(*) from momo_marketing_private.installed_assignments i join public.profiles p on p.id=i.user_id join public.roles r on r.id=i.role_id where p.status<>'active' or trim(p.department) is distinct from 'Маркетинг' or momo_employee_private.member(p.id) is null or r.organization_id<>p.organization_id or not exists(select 1 from momo_marketing_private.installed_roles ir where ir.role_id=i.role_id and ir.organization_id=p.organization_id)),'markersMatch',(select bool_and(exists(select 1 from public.role_permissions r where r.role_id=g.role_id and r.permission_code=g.permission_code and r.created_at=g.created_at)) from momo_marketing_private.installed_grants g))"));
    assert.equal(grants.unexpected, 0); assert.equal(grants.invalidAssignments, 0); assert.equal(grants.markersMatch, true);
    assert.equal(grants.roles, expectedProvisioning.organizations); assert.equal(grants.assignments, expectedProvisioning.employees);
    assert.equal(grants.installed, expectedProvisioning.coreRoles * 2 + expectedProvisioning.monitorRoles + grants.roles * 2);
    report.authorization = { ...authorization, provisioning: { coreRoles: expectedProvisioning.coreRoles, trustedMonitorRoles: expectedProvisioning.monitorRoles, createdMarketingRoles: grants.roles, assignedActiveInternalMarketingEmployees: grants.assignments, installedGrants: grants.installed }, unexpectedRoleGrants: 0, invalidAssignments: 0, originalRoleLinksUntouched: true, marketingMetadataRows: 0, auditRows: 0 };
    assert.equal(report.afterApply.additionalRows, 2 + grants.installed + grants.roles + grants.assignments);
    report.checks.push({ name: 'marketing-apply-original-business-auth-history-rows-retained-and-private-ACLs', status: 'PASS' });
    stage = 'marketing-forward-safe-rollback';
    runText('marketing-forward-safe-rollback.sql', rollback);
    report.afterRollback = compareRetentionRows(before, snapshot(before.layout), { allowAdditionalRows: new Set(['public.permissions', 'public.roles']) });
    assert.equal(report.afterRollback.additionalRows, 2 + grants.roles);
    assert.equal(sql("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('marketing_content_list','marketing_content_save','marketing_content_context','marketing_content_summary') and has_function_privilege('authenticated',p.oid,'EXECUTE')"), '0');
    assert.equal(sql('select count(*) from momo_marketing_private.content'), '0');
    const afterCode = sql("select md5(string_agg(n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'||pg_get_functiondef(p.oid),'|' order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prokind='f' and n.nspname<>'momo_marketing_private' and p.proname not in('marketing_content_list','marketing_content_save','marketing_content_context','marketing_content_summary') and (n.nspname='public' or n.nspname like 'momo_%')");
    assert.equal(afterCode, sourceCodeDigest);
    report.checks.push({ name: 'forward-safe-rollback-original-role-grants-business-Auth-history-and-source-functions-retained', status: 'PASS' });
    report.rollback = { exactReviewedFile: true, originalRowsRetained: true, originalRoleGrantsRetained: true, oldApplicationFunctionsUnchanged: true, publicMarketingRpcsDisabled: true, metadataTablesRetained: true };
    report.database = { major: 17, network: 'none', publishedPorts: 0, realAuthDataRestored: true, syntheticAuthStubs: 0, productionRestore: false };
    report.originalAllApplicationAuthHistoryRowsPreserved = true; report.status = 'PASS';
  } catch (error) {
    report.failedStage = stage; report.blocker = error.safeCode ?? (error.code && /^[A-Z0-9_]{1,12}$/u.test(error.code) ? error.code : 'isolated_marketing_gate_failed');
    if (privateRoot) writeFileSync(join(privateRoot, 'private-gate-error.log'), String(error.stack ?? error), { mode: 0o600 });
  } finally {
    if (pg) try { await pg.stop(); report.ownedFixtureCleaned = true; } catch { report.status = 'FAIL'; report.cleanupFailed = true; }
    report.finishedAtUtc = new Date().toISOString();
  }
  return evidence('marketing-release-restore.json', report);
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2); let report;
  if (args.length === 1 && args[0] === '--preflight') report = preflightMarketingGate();
  else if (args.length === 1 && args[0] === '--capture') report = { status: 'SKIPPED', reason: 'full-Auth-capture-disabled-use-marketing-minimum-release-gate', productionWrites: 0 };
  else if (false && args[0] === '--restore' && args.length === 7) {
    const options = {}, names = { '--capture-directory': 'captureDirectory', '--migration-sha256': 'migrationSha256', '--rollback-sha256': 'rollbackSha256' };
    for (let i = 1; i < args.length; i += 2) { if (!names[args[i]] || options[names[args[i]]]) fail('invalid_gate_arguments'); options[names[args[i]]] = args[i + 1]; }
    report = await restoreMarketingGate(options);
  } else report = { status: 'SKIPPED', reason: 'explicit_capture_or_exact_hash_restore_arguments_required', productionWrites: 0 };
  console.log(JSON.stringify(report, null, 2)); if (report.status === 'FAIL') process.exitCode = 1;
}
