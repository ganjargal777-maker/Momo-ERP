// Explicit single-snapshot collector; importing/running without --execute is inert.
// One pg_dump creates the canonical archive. pg_restore only extracts OFFLINE SQL.
// This collector never restores a database, changes roles, resets a password, or
// loads .env. Credentials and raw Auth/business rows stay outside Git and logs.
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, statSync, mkdirSync, readFileSync, writeFileSync,
  openSync, fsyncSync, closeSync } from 'node:fs';
import { dirname, basename, isAbsolute, join, resolve, relative, sep } from 'node:path';
import { userInfo } from 'node:os';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { APPLICATION_BACKUP_SCHEMAS, auditBackupDirectory, copyRowCounts } from './audit-backup-coverage.mjs';
import {CAPTURE_PROJECT_REF,CAPTURE_SCHEMAS,CaptureFailure,requireCapture as ensure,validateCaptureTarget,validateCaptureSchemas} from './consistent-capture-contract.mjs';
import {createDockerCaptureTools} from './consistent-capture-docker.mjs';
export {CAPTURE_PROJECT_REF,CAPTURE_SCHEMAS,CaptureFailure,validateCaptureTarget};

const ROOT = resolve(import.meta.dirname, '..');
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/u;
const MAX_BYTES = 512 * 1024 * 1024;
const FILES = Object.freeze({schema:'schema.sql', application:'public_data.sql', authSchema:'auth_schema.sql',
  auth:'auth_data.sql', historySchema:'history_schema.sql', history:'history_data.sql'});
const quote = value => { ensure(typeof value === 'string' && IDENTIFIER.test(value), 'unsupported_identifier'); return '"' + value + '"'; };
const hash = value => createHash('sha256').update(value).digest('hex');
const safeCode = error => error instanceof CaptureFailure ? error.code : 'capture_failed';
const SAFE_SQLSTATES = new Set(['28P01','28000','42501','3D000','42P01','57014','53300','53400',
  '57P01','57P02','57P03','08000','08001','08003','08004','08006','08007','08P01','25006']);

// Keep enough classification to avoid a second authentication-only connection.
// Never copy PostgreSQL message/detail/context, network exceptions or arbitrary
// error codes: those fields can contain credentials, queries or private rows.
export function captureErrorSummary(stage, error) {
  const result = {stage, code:safeCode(error)};
  if (typeof error?.code === 'string' && SAFE_SQLSTATES.has(error.code)) result.sqlstate = error.code;
  return result;
}

function outsideGit(path) {
  ensure(typeof path === 'string' && isAbsolute(path), 'absolute_private_path_required');
  const normalized = resolve(path), rel = relative(ROOT, normalized);
  ensure(rel && (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)), 'private_path_inside_repository');
  let current = existsSync(normalized) && statSync(normalized).isDirectory() ? normalized : dirname(normalized);
  for (;;) {
    ensure(!lstatSync(current).isSymbolicLink(), 'private_path_link_forbidden');
    ensure(!existsSync(join(current, '.git')), 'private_path_inside_git');
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
  return normalized;
}

export function assertPrivatePath(path, {directory = false} = {}) {
  ensure(existsSync(path) && !lstatSync(path).isSymbolicLink(), 'private_path_unavailable');
  const info = statSync(path); ensure(directory ? info.isDirectory() : info.isFile(), 'invalid_private_path_type');
  if (process.platform === 'win32') {
    // LiteralPath is supplied through the environment, never shell interpolation.
    const script = "$ErrorActionPreference='Stop';$a=Get-Acl -LiteralPath $env:MOMO_CAPTURE_ACL_TARGET;" +
      "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;" +
      "$owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;" +
      "$other=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -ne $sid });" +
      "if($owner -ne $sid -or $other.Count -ne 0){exit 19}";
    // A parent PowerShell 7 module path can break Windows PowerShell's built-in
    // security module; let the child resolve its own standard modules.
    const aclEnv={...process.env,MOMO_CAPTURE_ACL_TARGET:path};
    for(const key of Object.keys(aclEnv))if(key.toLowerCase()==='psmodulepath')delete aclEnv[key];
    try { execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true, stdio:'ignore', timeout:10000, env:aclEnv}); }
    catch { throw new CaptureFailure('owner_only_acl_required'); }
  } else {
    ensure((info.mode & 0o077) === 0 && (typeof process.getuid !== 'function' || info.uid === process.getuid()), 'owner_only_acl_required');
  }
  return path;
}

function protectDirectory(path) {
  if (process.platform === 'win32') {
    try { execFileSync('icacls.exe', [path, '/inheritance:r', '/grant:r', userInfo().username + ':(OI)(CI)F'],
      {windowsHide:true, stdio:'ignore', timeout:10000}); }
    catch { throw new CaptureFailure('owner_only_acl_required'); }
  }
  assertPrivatePath(path, {directory:true});
}

function defaultRunTool({tool, bin, args, env, timeoutMs}) {
  const result = spawnSync(bin, args, {env, encoding:'utf8', windowsHide:true, timeout:timeoutMs, maxBuffer:8*1024*1024});
  // pg_dump/pg_restore stderr can contain row/role/credential details. Never attach it.
  ensure(!result.error && result.status === 0, tool === 'pg_dump' ? 'pg_dump_failed' : 'pg_restore_failed');
  return String(result.stdout ?? '');
}

function childEnvironment(source, profile) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:SystemRoot|windir|PATH|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/iu.test(key)));
  Object.assign(env, {PGHOST:source.host, PGPORT:String(source.port), PGDATABASE:source.database,
    PGUSER:source.user, PGPASSWORD:source.password, PGCONNECT_TIMEOUT:'15', PGAPPNAME:'momo-consistent-backup',
    PGOPTIONS:'-c default_transaction_read_only=on -c row_security=off',
    PGSSLMODE:profile === 'local-synthetic' ? 'disable' : 'verify-full'});
  if (source.sslRootCert) env.PGSSLROOTCERT = source.sslRootCert;
  return env;
}

export async function captureConsistentBackup(options = {}, dependencies = {}) {
  if (options.execute !== true && options.preflight !== true) return {status:'SKIPPED', reason:'explicit_execution_required', networkRequests:0, filesWritten:0, productionWrites:0};
  const {createClient=config=>new pg.Client(config),onSnapshot}=dependencies;
  let runTool=dependencies.runTool??defaultRunTool,dockerTools;
  let client, transaction = false, captureDirectory, source, cliRoleProof, stage = 'preflight';
  const runId = randomUUID(), report = {schemaVersion:1, scope:'consistent_required_schema_capture',
    restoreVerified:false, fullDatabaseBackup:false, storageObjectsIncluded:false, providerConfigurationIncluded:false,
    roleGlobalsIncluded:false, largeObjectsIncluded:false, productionWrites:0, rawRowsPrinted:false, credentialsPrinted:false,
    startedAt:new Date().toISOString(), checks:[], status:'FAIL'};
  const check = (name, details = {}) => report.checks.push({name, status:'PASS', ...details});
  try {
    ensure(!(options.execute === true && options.preflight === true), 'conflicting_execution_mode');
    ensure(typeof runTool === 'function' && typeof createClient === 'function', 'invalid_dependencies');
    const connectionFile = outsideGit(options.connectionFile), destinationParent = outsideGit(options.destinationParent);
    assertPrivatePath(connectionFile); assertPrivatePath(destinationParent, {directory:true});
    ensure(statSync(connectionFile).size<=64*1024,'connection_configuration_too_large');
    source = JSON.parse(readFileSync(connectionFile, 'utf8'));
    ensure(!Object.hasOwn(options,'cliRoleProof'),'inline_cli_proof_forbidden');
    const targetOptions={...options};
    if(options.profile==='production-cli-temporary') {
      const proofPath=outsideGit(options.cliRoleProofFile);assertPrivatePath(proofPath);
      ensure(statSync(proofPath).size<=64*1024,'cli_proof_configuration_too_large');
      cliRoleProof=JSON.parse(readFileSync(proofPath,'utf8'));targetOptions.cliRoleProof=cliRoleProof;
    } else ensure(!options.cliRoleProofFile,'unexpected_cli_role_proof');
    const target = validateCaptureTarget(targetOptions, source); Object.assign(report, target, {syntheticOnly:target.profile === 'local-synthetic'});
    ensure(!onSnapshot || target.profile === 'local-synthetic', 'synthetic_hook_forbidden');
    const timeoutMs = options.timeoutMs ?? 120000;
    ensure(Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 600000, 'invalid_timeout');
    if(!options.dockerBin)for (const [tool, bin] of [['pg_dump',options.pgDumpBin],['pg_restore',options.pgRestoreBin]]) {
      ensure(typeof bin === 'string' && isAbsolute(bin) && existsSync(bin) && statSync(bin).isFile() &&
        basename(bin).toLowerCase() === tool + (process.platform === 'win32' ? '.exe' : ''), 'explicit_pg17_binary_required');
    }
    if (target.profile !== 'local-synthetic') ensure(existsSync(source.sslRootCert) && statSync(source.sslRootCert).isFile() &&
      statSync(source.sslRootCert).size>0 && statSync(source.sslRootCert).size<=1024*1024, 'verified_tls_certificate_required');
    const env = childEnvironment(source, target.profile);
    if(options.dockerBin){
      ensure(!options.pgDumpBin&&!options.pgRestoreBin&&!dependencies.runTool,'conflicting_tool_backend');
      dockerTools=await createDockerCaptureTools({...targetOptions,enabled:true,source,syntheticSource:options.dockerSyntheticSource,
        caCertificate:source.sslRootCert?readFileSync(source.sslRootCert):undefined});
      runTool=dockerTools.runTool;report.toolBackend={...dockerTools.metadata};
    }else{
      ensure(!options.dockerSyntheticSource,'docker_source_without_backend');report.toolBackend={kind:'native_pg17'};
    }
    const tool = (name, args, {offline = false} = {}) => {
      const result=runTool({tool:name,bin:name==='pg_dump'?options.pgDumpBin:options.pgRestoreBin,
        args,env:offline?Object.fromEntries(Object.entries(env).filter(([key])=>!key.startsWith('PG'))):env,timeoutMs});
      if(Buffer.isBuffer(result)){
        const output=args.find(arg=>arg.startsWith('--file='))?.slice(7);
        ensure(dockerTools&&captureDirectory&&output&&dirname(output)===captureDirectory&&result.length>0&&result.length<=MAX_BYTES,'invalid_docker_artifact');
        writeFileSync(output,result,{flag:'wx',mode:0o600});return '';
      }
      return result;
    };
    for (const name of ['pg_dump','pg_restore']) {
      const version = /^pg_(?:dump|restore) \(PostgreSQL\) (17\.\d+(?:\.\d+)?)(?:[^\r\n]*)\s*$/u.exec(tool(name, ['--version'], {offline:true}));
      ensure(version, 'postgresql17_client_required'); (report.clientVersions ??= {})[name] = version[1];
    }
    check('exact_target_private_paths_and_pg17_tools');
    if(options.preflight === true) {
      Object.assign(report,{status:'PASS',scope:'local_capture_preflight_only',capturePerformed:false,networkRequests:0,filesWritten:0});
      return report;
    }
    client = createClient({host:source.host, port:source.port, database:source.database, user:source.user, password:source.password,
      ssl:target.profile !== 'local-synthetic' ? {ca:readFileSync(source.sslRootCert,'utf8'),rejectUnauthorized:true,servername:source.host} : false,
      application_name:'momo-consistent-backup', connectionTimeoutMillis:15000, query_timeout:30000,
      options:'-c default_transaction_read_only=on -c row_security=off'});
    stage = 'source_snapshot'; await client.connect();
    if(target.dumpRole)await client.query('SET ROLE '+quote(target.dumpRole));
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); transaction = true;
    await client.query('SET LOCAL row_security=off');
    await client.query("SET LOCAL idle_in_transaction_session_timeout='630000ms'");
    const identity = (await client.query("SELECT current_database() database,current_setting('server_version_num')::integer version,pg_is_in_recovery() recovery,pg_export_snapshot() snapshot,current_user capture_user,session_user capture_session,current_setting('transaction_read_only') read_only")).rows[0];
    ensure(identity?.database === 'postgres' && identity.version >= 170000 && identity.version < 180000 && identity.recovery === false &&
      /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{8}-[0-9]+$/u.test(identity.snapshot), 'source_identity_or_snapshot_mismatch');
    ensure(identity.read_only==='on'&&(!target.dumpRole||(identity.capture_user===target.dumpRole&&identity.capture_session===source.user.split('.')[0])),
      'source_readonly_role_mismatch');
    report.serverVersionNumber = identity.version;
    // Also discover every application namespace: a newly deployed private
    // schema must stop capture rather than silently produce a partial backup.
    const schemas = (await client.query("SELECT nspname FROM pg_namespace WHERE nspname=ANY($1::text[]) OR nspname ~ '^momo_' ORDER BY nspname",[CAPTURE_SCHEMAS])).rows.map(row=>row.nspname);
    validateCaptureSchemas(schemas);
    const inventory = (await client.query("SELECT n.nspname schema,c.relname name,c.relkind kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1::text[]) AND c.relkind IN ('r','p','f','m') ORDER BY n.nspname,c.relname",[CAPTURE_SCHEMAS])).rows;
    ensure(inventory.length > 0 && inventory.length <= 512 && inventory.every(row=>IDENTIFIER.test(row.schema) && IDENTIFIER.test(row.name) && row.kind === 'r'), 'unsupported_table_layout');
    const requiredAuth = ['users','identities','sessions','refresh_tokens','schema_migrations'];
    ensure(requiredAuth.every(name=>inventory.some(row=>row.schema==='auth' && row.name===name)) &&
      inventory.some(row=>row.schema==='supabase_migrations' && row.name==='schema_migrations'), 'required_auth_or_history_table_missing');
    const sourceCounts = {};
    for (const row of inventory) sourceCounts[row.schema+'.'+row.name] = String((await client.query('SELECT count(*)::text count FROM '+quote(row.schema)+'.'+quote(row.name))).rows[0].count);
    const snapshotSha256 = hash(identity.snapshot);
    check('source_read_only_shared_snapshot_inventory', {schemas:schemas.length, tables:inventory.length});
    captureDirectory = join(destinationParent,'momo-consistent-capture-'+runId); ensure(!existsSync(captureDirectory), 'capture_destination_exists');
    mkdirSync(captureDirectory,{mode:0o700}); protectDirectory(captureDirectory);
    writeFileSync(join(captureDirectory,'.capture-owner.json'),JSON.stringify({runId,scope:report.scope}),{flag:'wx',mode:0o600});
    report.captureDirectory = captureDirectory;
    const archive = join(captureDirectory,'capture.dump');
    if (onSnapshot) await onSnapshot({snapshotSha256, sourceCounts:{...sourceCounts}});
    stage = 'canonical_pg_dump';
    validateCaptureTarget(targetOptions,source); // Temporary login must still be valid before pg_dump authenticates.
    const args = ['--format=custom','--quote-all-identifiers','--strict-names','--no-password','--lock-wait-timeout=5000',
      '--snapshot='+identity.snapshot,...(target.dumpRole?['--role='+target.dumpRole]:[]),...CAPTURE_SCHEMAS.map(schema=>'--schema='+schema),'--file='+archive];
    tool('pg_dump',args); report.originalPgDumpInvocations = 1;
    ensure(existsSync(archive) && statSync(archive).size > 0 && statSync(archive).size <= MAX_BYTES, 'archive_size_invalid');
    // Windows FlushFileBuffers requires a writable handle; no bytes are changed.
    const fd = openSync(archive,'r+'); try {fsyncSync(fd);} finally {closeSync(fd);}
    const archiveHash = hash(readFileSync(archive));
    await client.query('ROLLBACK'); transaction = false; await client.end(); client = null;
    check('one_pg_dump_uses_exported_snapshot', {archiveSha256:archiveHash, snapshotSha256, schemas:CAPTURE_SCHEMAS.length});
    stage = 'offline_extraction';
    const archiveSchemas=new Set(tool('pg_restore',['--list',archive],{offline:true}).split(/\r?\n/u)
      .map(line=>/^\d+;\s+\d+\s+\d+\s+SCHEMA\s+-\s+"?([a-z_][a-z0-9_]*)"?\s+/u.exec(line)?.[1]).filter(Boolean));
    ensure(CAPTURE_SCHEMAS.every(schema=>archiveSchemas.has(schema)), 'canonical_schema_toc_missing');
    const normalizedSchemaDeclarations={};
    const groups = [['schema',APPLICATION_BACKUP_SCHEMAS,'--schema-only'],['application',APPLICATION_BACKUP_SCHEMAS,'--data-only'],
      ['authSchema',['auth'],'--schema-only'],['auth',['auth'],'--data-only'],['historySchema',['supabase_migrations'],'--schema-only'],['history',['supabase_migrations'],'--data-only']];
    for (const [name, selection, section] of groups) {
      const output = join(captureDirectory,FILES[name]);
      tool('pg_restore',[section,'--no-owner',...selection.map(schema=>'--schema='+schema),'--file='+output,archive],{offline:true});
      ensure(existsSync(output) && statSync(output).size > 0 && statSync(output).size <= MAX_BYTES, 'derived_sql_unavailable');
      if(section==='--schema-only') {
        // pg_restore --schema projections omit the schema objects themselves.
        // Reconstruct only verified archive SCHEMA declarations, never guessed
        // schema names; the canonical archive retains original ACL/owner DDL.
        const sql=readFileSync(output,'utf8');
        const missing=selection.filter(schema=>!new RegExp('^CREATE SCHEMA(?: IF NOT EXISTS)? "?'+schema+'"?;','mu').test(sql));
        if(missing.length)writeFileSync(output,'-- Portability declarations verified against canonical archive SCHEMA TOC.\n'+
          missing.map(schema=>'CREATE SCHEMA IF NOT EXISTS '+quote(schema)+';').join('\n')+'\n'+sql,{mode:0o600});
        normalizedSchemaDeclarations[FILES[name]]=missing;
      }
    }
    ensure(hash(readFileSync(archive)) === archiveHash, 'canonical_archive_changed');
    stage='coverage_audit';
    const audit = auditBackupDirectory(captureDirectory);
    ensure(audit.authMigrationHistoryDataIncluded && audit.migrationHistoryDataIncluded, 'migration_history_coverage_missing');
    const counts = new Map();
    for (const filename of [FILES.application,FILES.auth,FILES.history]) for (const [name,count] of copyRowCounts(readFileSync(join(captureDirectory,filename),'utf8'))) {
      ensure(!counts.has(name) && Number.isSafeInteger(count), 'duplicate_or_invalid_dump_table'); counts.set(name,count);
    }
    ensure(counts.size === inventory.length && [...counts].every(([name,count])=>Object.hasOwn(sourceCounts,name) && BigInt(sourceCounts[name])===BigInt(count)), 'source_dump_table_counts_mismatch');
    check('all_source_tables_and_empty_auth_private_tables_captured', {tables:counts.size, schemas:CAPTURE_SCHEMAS.length});
    stage='manifest';
    const files = ['capture.dump',...Object.values(FILES)].map(name=>({name,bytes:statSync(join(captureDirectory,name)).size,sha256:hash(readFileSync(join(captureDirectory,name)))}));
    const manifest = {schemaVersion:1,runId,scope:report.scope,profile:target.profile,projectRef:target.expectedProjectRef,
      expectedHost:target.host,startedAt:report.startedAt,completedAt:new Date().toISOString(),serverVersionNumber:identity.version,
      canonicalArchive:'capture.dump',archiveSha256:archiveHash,snapshotSha256,originalPgDumpInvocations:1,
      singleConsistentSnapshotVerified:true,sourceSnapshotTransactionReadOnly:true,allSqlDerivedOfflineFromSameArchive:true,
      archiveSchemaTocVerified:true,normalizedSchemaDeclarations,
      sourceRowCounts:sourceCounts,schemas:CAPTURE_SCHEMAS,files,audit:{...audit,singleConsistentSnapshotVerified:true,
        projectBindingVerified:target.profile!=='local-synthetic'},restoreVerified:false,fullDatabaseBackup:false,
      storageObjectsIncluded:false,providerConfigurationIncluded:false,roleGlobalsIncluded:false,largeObjectsIncluded:false};
    manifest.toolBackend={...report.toolBackend};
    writeFileSync(join(captureDirectory,'capture-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    for (const file of [...files.map(item=>item.name),'capture-manifest.json','.capture-owner.json']) assertPrivatePath(join(captureDirectory,file));
    report.status='PASS'; report.singleConsistentSnapshotVerified=true; report.allSqlDerivedOfflineFromSameArchive=true;
    report.sourceTableCountsVerified=true; report.schemas=[...CAPTURE_SCHEMAS]; report.tables=counts.size;
    report.archiveSha256=archiveHash; report.manifestSha256=hash(readFileSync(join(captureDirectory,'capture-manifest.json')));
    report.authDataCaptured=true; report.audit=audit;
  } catch (error) {report.error=captureErrorSummary(stage,error);}
  finally {
    if (client) {if(transaction)await client.query('ROLLBACK').catch(()=>{});await client.end().catch(()=>{});}
    if(dockerTools){
      report.toolInvocations=dockerTools.counts();
      try{await dockerTools.stop();report.ownedToolContainerRemoved=true;}
      catch{report.status='FAIL';report.error={stage:'docker_cleanup',code:'owned_tool_cleanup_failed'};}
    }
    if (source && typeof source==='object') source.password=undefined;
    if (cliRoleProof && typeof cliRoleProof==='object') cliRoleProof.password=undefined;
    report.finishedAt=new Date().toISOString();
    if(captureDirectory) {
      try {
        assertPrivatePath(captureDirectory,{directory:true});
        writeFileSync(join(captureDirectory,'capture-result.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
        assertPrivatePath(join(captureDirectory,'capture-result.json'));
      } catch { report.status='FAIL';report.error={stage:'private_result',code:'private_report_write_failed'}; }
    }
  }
  return report;
}

function parseArguments(args) {
  const options={execute:false}, names={'--profile':'profile','--expected-project-ref':'expectedProjectRef','--expected-host':'expectedHost',
    '--connection-file':'connectionFile','--destination-parent':'destinationParent','--pg-dump':'pgDumpBin','--pg-restore':'pgRestoreBin',
    '--docker-bin':'dockerBin','--docker-synthetic-container':'dockerSyntheticContainer','--docker-synthetic-owner':'dockerSyntheticOwner',
    '--cli-role-proof':'cliRoleProofFile'};
  const seen=new Set();
  for(let i=0;i<args.length;i++) {
    const flag=args[i]; ensure(!seen.has(flag),'duplicate_argument');seen.add(flag);
    if(flag==='--execute'){options.execute=true;continue;}
    if(flag==='--preflight'){options.preflight=true;continue;}
    ensure(Object.hasOwn(names,flag) && typeof args[i+1]==='string' && !args[i+1].startsWith('--'),'invalid_argument');options[names[flag]]=args[++i];
  }
  if(options.dockerSyntheticContainer||options.dockerSyntheticOwner){
    options.dockerSyntheticSource={containerId:options.dockerSyntheticContainer,ownerId:options.dockerSyntheticOwner};
    delete options.dockerSyntheticContainer;delete options.dockerSyntheticOwner;
  }
  return options;
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {const result=await captureConsistentBackup(parseArguments(process.argv.slice(2)));console.log(JSON.stringify(result,null,2));if(!['PASS','SKIPPED'].includes(result.status))process.exitCode=1;}
  catch(error){console.error(JSON.stringify({status:'FAIL',code:safeCode(error),credentialsPrinted:false,productionWrites:0}));process.exitCode=1;}
}
