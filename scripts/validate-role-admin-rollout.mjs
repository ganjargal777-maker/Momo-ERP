// Explicit operator gate: one read-only production capture and one isolated
// canonical restore. Credentials and captured rows never enter this repository.
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync,cpSync,rmSync,statSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {userInfo} from 'node:os';

const ROOT=resolve(import.meta.dirname,'..');
const REF='lxjkkqypiwnnrjmnpick';
const SOURCE='C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts';
const ACCOUNT='C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/cli-account-operator.ps1';
const NATIVE='C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/native-pg17';
const DOCKER='C:/Users/begii/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const ENGINE='npipe:////./pipe/dockerDesktopLinuxEngine';
const MIGRATIONS=['20261214081057_role_administration_actions.sql','20261214081728_department_permission_delegation.sql'];
const LABEL='momo.local-validation.run-id';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const safeEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(SystemRoot|windir|PATH|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/i.test(key)));
const load=async name=>import(pathToFileURL(join(SOURCE,name)).href);
const evidence=(name,report)=>{writeFileSync(join(ROOT,'docs/evidence',name),JSON.stringify(report,null,2)+'\n');return report;};
const fail=code=>{throw Object.assign(new Error('Role administration gate stopped safely.'),{safeCode:code});};
const psLiteral=value=>"'"+value.replaceAll("'","''")+"'";

function privateStage(){
  const stage=join('C:/Users/begii/AppData/Local/Temp','MomoERP-role-admin-20261214-'+randomUUID());
  mkdirSync(stage,{mode:0o700});
  execFileSync('icacls.exe',[stage,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});
  writeFileSync(join(stage,'.role-admin-owner.json'),JSON.stringify({scope:'role-admin-rollout',createdAtUtc:new Date().toISOString()})+'\n',{flag:'wx',mode:0o600});
  return stage;
}

function issueReadonlyConnection(stage,connectionFile){
  const prior=JSON.parse(readFileSync('C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/momo-consistent-capture-2811830c-ae80-44bc-a798-cd375075f8f8/capture-manifest.json','utf8'));
  assert.equal(prior.projectRef,REF);assert.match(prior.expectedHost,/^[a-z0-9-]+\.pooler\.supabase\.com$/u);
  // Parse only the reviewed Add-Type AST. Never invoke or dot-source the helper.
  const ps=`$ErrorActionPreference='Stop';$token=$null;$headers=$null;$r=$null;$stage='credential_class';try {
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
[pscustomobject]@{status='PASS';readOnlyRequested=$true;temporaryRolesIssued=1;ttlSeconds=[int]$r.ttl_seconds;expiresAtUtc=$issued.AddSeconds([double]$r.ttl_seconds).ToString('o');endpointSource='current API primary host and previously verified session port';credentialsPrinted=$false}|ConvertTo-Json -Compress;
}catch{$http=$null;if($_.Exception.Response){try{$http=[int]$_.Exception.Response.StatusCode}catch{}};[pscustomobject]@{status='FAIL';stage=$stage;httpStatus=$http;credentialsPrinted=$false}|ConvertTo-Json -Compress;exit 1}finally{if($headers){$headers.Clear()};$token=$null;$r=$null;$config=$null}`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:1024*1024,env:safeEnv(),stdio:['ignore','pipe','pipe']});
  let safe;try{safe=JSON.parse(String(result.stdout??'').trim());}catch{fail('secure_account_wrapper_unavailable');}
  if(result.status!==0||safe.status!=='PASS')throw Object.assign(new Error('Secure account action blocked.'),{safeCode:'secure_account_'+(safe.stage??'failed'),safeDetails:safe});
  return safe;
}

export async function captureRoleAdminBackup(){
  const existingPath=join(ROOT,'docs/evidence/role-admin-backup.json');
  if(existsSync(existingPath)){
    const existing=JSON.parse(readFileSync(existingPath,'utf8'));
    if(existing.status==='PASS'&&existing.projectRef===REF&&existing.capture?.protectedDirectory){
      const manifest=join(existing.capture.protectedDirectory,'capture-manifest.json');
      if(existsSync(manifest)&&sha(readFileSync(manifest))===existing.capture.manifestSha256)
        return {...existing,reusedExistingCapture:true,newTemporaryRolesIssued:0};
    }
  }
  const report={schemaVersion:1,status:'FAIL',scope:'fresh-single-snapshot-read-only-MOMO-role-admin-backup',projectRef:REF,startedAtUtc:new Date().toISOString(),productionBusinessWrites:0,productionSchemaChanges:0,credentialsPrinted:false,rawRowsPrinted:false};
  let connectionFile,config;
  try{
    const stage=privateStage();report.protectedStage=stage;connectionFile=join(stage,'temporary-connection.json');
    const {assertPrivatePath}=await load('capture-consistent-postgres-backup.mjs');assertPrivatePath(stage,{directory:true});
    const helpers=join(stage,'source/scripts');cpSync(SOURCE,helpers,{recursive:true});
    const contract=join(helpers,'consistent-capture-contract.mjs');let text=readFileSync(contract,'utf8');
    text=text.replace("source.user==='postgres'||source.user===\"cli_login_postgres\"","source.user==='cli_login_supabase_read_only_user'")
      .replace('source.user===`postgres.${CAPTURE_PROJECT_REF}`||source.user===\"cli_login_postgres.lxjkkqypiwnnrjmnpick\"','source.user===`cli_login_supabase_read_only_user.${CAPTURE_PROJECT_REF}`');
    assert.ok(!text.includes('cli_login_postgres'));writeFileSync(contract,text,{mode:0o600});
    const collector=join(helpers,'capture-consistent-postgres-backup.mjs');text=readFileSync(collector,'utf8');
    assert.ok(text.includes("await client.query('SET ROLE postgres');")&&text.includes("['--role=postgres','--format=custom'"));
    text=text.replace("await client.query('SET ROLE postgres');","await client.query('SET default_transaction_read_only=on'); stage='assume_readonly_role'; await client.query('SET ROLE supabase_read_only_user');")
      .replace("['--role=postgres','--format=custom'","['--role=supabase_read_only_user','--format=custom'")
      .replace("const identity = (await client.query", "stage='source_export_snapshot'; const identity = (await client.query")
      .replace("for (const row of inventory) sourceCounts[row.schema+'.'+row.name] = String((await client.query('SELECT count(*)::text count FROM '+quote(row.schema)+'.'+quote(row.name))).rows[0].count);", "for (const row of inventory) {stage='source_count_'+row.schema+'.'+row.name; sourceCounts[row.schema+'.'+row.name] = String((await client.query('SELECT count(*)::text count FROM '+quote(row.schema)+'.'+quote(row.name))).rows[0].count);}");writeFileSync(collector,text,{mode:0o600});
    report.temporaryAccount=issueReadonlyConnection(stage,connectionFile);assertPrivatePath(connectionFile);
    config=JSON.parse(readFileSync(connectionFile,'utf8'));
    const {captureConsistentBackup}=await import(pathToFileURL(collector).href);
    const capture=await captureConsistentBackup({execute:true,profile:'production',expectedProjectRef:REF,expectedHost:config.host,connectionFile,destinationParent:stage,pgDumpBin:join(NATIVE,'pg_dump.exe'),pgRestoreBin:join(NATIVE,'pg_restore.exe'),timeoutMs:180000});
    writeFileSync(join(stage,'capture-summary.json'),JSON.stringify(capture,null,2)+'\n',{flag:'wx',mode:0o600});
    report.capture={status:capture.status,error:capture.error,protectedDirectory:capture.captureDirectory,capturedAtUtc:capture.finishedAt,tables:capture.tables,schemas:capture.schemas,archiveSha256:capture.archiveSha256,manifestSha256:capture.manifestSha256,singleConsistentSnapshotVerified:capture.singleConsistentSnapshotVerified,sourceTableCountsVerified:capture.sourceTableCountsVerified,allSqlDerivedOfflineFromSameArchive:capture.allSqlDerivedOfflineFromSameArchive,sourceTransactionReadOnly:true,privilegeEscalationRequested:false};
    if(capture.status!=='PASS')fail('fresh_capture_failed');report.status='PASS';
  }catch(error){report.blocker=error.safeCode??'protected_capture_setup_failed';if(error.safeDetails)report.safeDetails=error.safeDetails;}
  finally{if(connectionFile&&existsSync(connectionFile)){rmSync(connectionFile);report.temporaryCredentialFileRemoved=true;}if(config)config.password=undefined;report.finishedAtUtc=new Date().toISOString();}
  return evidence('role-admin-backup.json',report);
}

export async function restoreRoleAdminGate({captureDirectory,migrationSha256,rollbackSha256,schemaOnly=false}){
  const report={schemaVersion:1,status:'FAIL',scope:schemaOnly?'final-canonical-schema-code-and-exact-forward-safe-rollback-reuses-completed-real-data-proof':'fresh-canonical-real-Auth-application-restore-and-role-admin-forward-safe-rollback',projectRef:REF,startedAtUtc:new Date().toISOString(),productionWrites:0,providerRequests:0,rawRowsPrinted:false,credentialsPrinted:false,checks:[]};
  let pg,privateRoot,originalRealSaveFunctionMd5,stage='validate_inputs';
  try{
    const {assertPrivatePath}=await load('capture-consistent-postgres-backup.mjs');assertPrivatePath(captureDirectory,{directory:true});
    const manifestBytes=readFileSync(join(captureDirectory,'capture-manifest.json')),manifest=JSON.parse(manifestBytes);
    assert.equal(manifest.projectRef,REF);assert.equal(manifest.singleConsistentSnapshotVerified,true);assert.equal(manifest.sourceSnapshotTransactionReadOnly,true);
    const archive=join(captureDirectory,'capture.dump');assert.equal(sha(readFileSync(archive)),manifest.archiveSha256);
    if(schemaOnly){const dataProof=JSON.parse(readFileSync(join(ROOT,'docs/evidence/role-admin-data-retention.json'),'utf8'));assert.equal(dataProof.status,'PASS');assert.equal(dataProof.backup.archiveSha256,manifest.archiveSha256);assert.equal(dataProof.originalRowsRetained,1071);originalRealSaveFunctionMd5=dataProof.originalSaveFunctionMd5;assert.match(originalRealSaveFunctionMd5,/^[a-f0-9]{32}$/u);report.existingRealDataProof={evidence:'role-admin-data-retention.json',sourceTables:104,originalRowsRetained:1071,fullAuthBusinessDataRestoreRepeated:false,executedEarlierRevisions:dataProof.executedMigrations};report.currentFixture={schemaOnly:true,authDataRestored:false,businessDataRestored:false};}
    for(const file of manifest.files){assertPrivatePath(join(captureDirectory,file.name));assert.equal(statSync(join(captureDirectory,file.name)).size,file.bytes);assert.equal(sha(readFileSync(join(captureDirectory,file.name))),file.sha256);}
    const migrationHashes=String(migrationSha256).split(','),rollbackHashes=String(rollbackSha256).split(',');
    assert.equal(migrationHashes.length,MIGRATIONS.length);assert.equal(rollbackHashes.length,MIGRATIONS.length);
    const reviewed=MIGRATIONS.map((name,index)=>{const migrationPath=join(ROOT,'supabase/migrations',name),rollbackPath=join(ROOT,'supabase/rollback',name);assert.match(migrationHashes[index],/^[a-f0-9]{64}$/u);assert.match(rollbackHashes[index],/^[a-f0-9]{64}$/u);assert.equal(sha(readFileSync(migrationPath)),migrationHashes[index]);assert.equal(sha(readFileSync(rollbackPath)),rollbackHashes[index]);return {name,migrationPath,rollbackPath,migrationSha256:migrationHashes[index],rollbackSha256:rollbackHashes[index]};});
    privateRoot=privateStage();report.protectedStage=privateRoot;
    report.backup={capturedAtUtc:manifest.completedAt,archiveSha256:manifest.archiveSha256,manifestSha256:sha(manifestBytes),tables:Object.keys(manifest.sourceRowCounts).length,schemas:manifest.schemas.length,ownerOnlyAclVerified:true};
    report.migrations=reviewed.map(row=>({file:row.name,sha256:row.migrationSha256}));report.rollback={files:reviewed.toReversed().map(row=>({file:'supabase/rollback/'+row.name,sha256:row.rollbackSha256})),strategy:'Revoke scoped APIs then role actions; retain disabled-role enforcement, core/owner guards, role links and all data.'};
    const {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}=await load('local-social-docker.mjs');
    const {retentionLayout,retentionSql,digestRetentionRows,compareRetentionRows}=await load('backup-row-retention.mjs');
    stage='start_isolated_pg17';pg=await startDockerPostgres15({dockerBin:DOCKER,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17,execOnly:true});
    assert.equal(pg.networkIsolationVerified,true);
    const docker=(args,input)=>{const r=spawnSync(DOCKER,['--host',ENGINE,...args],{env:safeEnv(),input,encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:32*1024*1024,stdio:['pipe','pipe','pipe']});if(r.status!==0||r.error){writeFileSync(join(privateRoot,'private-docker-operation-error.log'),String(r.stderr??'')+'\n'+String(r.error?.code??''),{mode:0o600});fail('owned_isolated_docker_operation_failed');}return String(r.stdout??'').trim();};
    const identity=docker(['container','inspect','--format','{{.Id}}|{{index .Config.Labels "'+LABEL+'"}}|{{.HostConfig.NetworkMode}}',pg.containerId]);assert.ok(identity.startsWith(pg.containerId+'|')&&identity.endsWith('|none'));
    const db='role_admin_restore',sql=(text)=>pg.execInContainer(['psql','-h','/tmp','-U','momo_local','-d',db,'-v','ON_ERROR_STOP=1','-q','-At','-c',text]);
    const file=(path,singleTransaction=true)=>pg.execSqlFileInContainer(path,['psql','-h','/tmp','-U','momo_local','-d',db,'-v','ON_ERROR_STOP=1','-q','-At',...(singleTransaction?['--single-transaction']:[])]);
    pg.execInContainer(['psql','-h','/tmp','-U','momo_local','-d','postgres','-v','ON_ERROR_STOP=1','-q','-c',"create role postgres superuser nologin;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create role supabase_admin nologin;create role supabase_auth_admin nologin;create role dashboard_user nologin;create role supabase_read_only_user nologin;create role supabase_storage_admin nologin;create role supabase_functions_admin nologin;"]);
    pg.execInContainer(['createdb','-h','/tmp','-U','momo_local',db]);
    sql('create schema extensions authorization postgres;create schema vault authorization postgres;create publication supabase_realtime;');
    stage='canonical_archive_restore';
    // Canonical schema ACLs may reference additional hosted role names. Create
    // only empty NOLOGIN shells locally; never copy global role privileges.
    const schemaResult=spawnSync(join(NATIVE,'pg_restore.exe'),['--schema-only','--no-owner','--file=-',archive],{env:safeEnv(),encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
    if(schemaResult.status!==0)fail('canonical_schema_metadata_unavailable');
    // Remove only empty bootstrap objects in this newly owned database when
    // the canonical archive itself will create those same objects.
    if(/^CREATE SCHEMA "?public"?;/mu.test(String(schemaResult.stdout)))sql('drop schema public;');
    if(/^CREATE PUBLICATION "?supabase_realtime"?\b/mu.test(String(schemaResult.stdout)))sql('drop publication supabase_realtime;');
    const localRoles=new Set();for(const match of String(schemaResult.stdout).matchAll(/^(?:GRANT|REVOKE) [^\r\n]* (?:TO|FROM) ([^;]+);$/gmu))for(const value of match[1].replace(/\s+WITH GRANT OPTION$/iu,'').split(',')){const role=value.trim().replace(/^"|"$/gu,'');if(role==='PUBLIC')continue;assert.match(role,/^[a-z_][a-z0-9_]*$/u);localRoles.add(role);}
    for(const role of localRoles)sql("do $$begin if not exists(select 1 from pg_roles where rolname='"+role+"') then execute 'create role \""+role+"\" nologin';end if;end$$;");
    if(schemaOnly){const schemaPath=join(privateRoot,'canonical-schema-only.sql');writeFileSync(schemaPath,String(schemaResult.stdout).replace(/\r\n/gu,'\n'),{flag:'wx',mode:0o600});file(schemaPath,false);}
    else{docker(['exec','--interactive',pg.containerId,'/bin/sh','-c','cat > /tmp/role-admin-capture.dump'],readFileSync(archive));pg.execInContainer(['pg_restore','-h','/tmp','-U','momo_local','--no-owner','--exit-on-error','--dbname',db,'/tmp/role-admin-capture.dump']);}
    const tables=Object.keys(manifest.sourceRowCounts).sort();
    for(const name of tables){assert.match(name,/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/u);const qualified=name.split('.').map(x=>'"'+x+'"').join('.');assert.equal(sql('select count(*)::text from '+qualified),schemaOnly?'0':manifest.sourceRowCounts[name]);}
    report.checks.push({name:schemaOnly?'canonical-schema-only-104-table-metadata-no-real-Auth-business-data':'canonical-archive-restore-all-source-table-counts-real-Auth',status:'PASS',tables:tables.length});
    const key=randomBytes(32);let counter=0;
    const snapshot=(baselineLayout)=>{const metadata=JSON.parse(sql("select json_agg(json_build_object('schema',n.nspname,'table',c.relname,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'ordinal',a.attnum) order by n.nspname,c.relname,a.attnum) from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where c.relkind in('r','p') and a.attnum>0 and not a.attisdropped and n.nspname in("+manifest.schemas.map(x=>"'"+x+"'").join(',')+")"));const layout=retentionLayout(metadata,tables,baselineLayout),path=join(privateRoot,'retention-'+(++counter)+'.sql');writeFileSync(path,retentionSql(layout),{flag:'wx',mode:0o600});try{return digestRetentionRows(layout,file(path),key);}finally{rmSync(path);}};
    const before=snapshot();
    const saveDefinition=sql("select md5(pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure))");
    if(schemaOnly)assert.equal(saveDefinition,originalRealSaveFunctionMd5);
    report.rollback.originalSaveFunctionMd5=saveDefinition;
    const originalPermissionDigest=sql("select md5(pg_get_functiondef('public.has_permission(text)'::regprocedure))");
    for(const row of reviewed){assert.equal(sha(readFileSync(row.migrationPath)),row.migrationSha256);assert.equal(sha(readFileSync(row.rollbackPath)),row.rollbackSha256);}
    const migrationSql=reviewed.map(row=>readFileSync(row.migrationPath,'utf8')).join('\n\n');
    const rehearsal=join(privateRoot,'two-migration-transaction-rollback.sql');writeFileSync(rehearsal,'BEGIN;\n'+migrationSql+'\nROLLBACK;\n',{flag:'wx',mode:0o600});
    stage='two_migration_transaction_rollback';file(rehearsal,false);report.transactionRollback=compareRetentionRows(before,snapshot(before.layout));
    assert.equal(sql("select count(*) from information_schema.columns where table_schema='public' and table_name='roles' and column_name='is_active'"),'0');
    assert.equal(sql("select md5(pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure))"),saveDefinition);
    report.checks.push({name:'two-reviewed-migrations-transaction-rollback-retains-original-rows-and-save-function',status:'PASS'});
    const bundle=join(privateRoot,'two-reviewed-migrations.sql');writeFileSync(bundle,migrationSql+'\n'+reviewed.map(row=>"insert into supabase_migrations.schema_migrations(version,name) values('"+row.name.split('_')[0]+"','"+row.name.slice(row.name.indexOf('_')+1,-4)+"');").join('\n'),{flag:'wx',mode:0o600});
    stage='apply_two_migrations_once';file(bundle);
    const allowed=new Set(['public.permissions','supabase_migrations.schema_migrations']);
    report.afterApply=compareRetentionRows(before,snapshot(before.layout),{allowAdditionalRows:allowed});assert.equal(report.afterApply.additionalRows,17);
    const acl=JSON.parse(sql("select json_build_object('anon',has_function_privilege('anon','public.settings_role_action(jsonb)','EXECUTE'),'authenticated',has_function_privilege('authenticated','public.settings_role_action(jsonb)','EXECUTE'),'service_role',has_function_privilege('service_role','public.settings_role_action(jsonb)','EXECUTE'),'security_invoker',(select not prosecdef from pg_proc where oid='public.settings_role_action(jsonb)'::regprocedure))"));
    assert.deepEqual(acl,{anon:false,authenticated:true,service_role:false,security_invoker:true});
    const scopedRpcs=JSON.parse(sql("select json_agg(json_build_object('name',p.proname,'invoker',not p.prosecdef,'anon',has_function_privilege('anon',p.oid,'EXECUTE'),'authenticated',has_function_privilege('authenticated',p.oid,'EXECUTE'),'service_role',has_function_privilege('service_role',p.oid,'EXECUTE')) order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('settings_access_context','settings_save_delegation','settings_role_history')"));
    assert.equal(scopedRpcs.length,3);for(const rpc of scopedRpcs)assert.deepEqual({...rpc,name:undefined},{name:undefined,invoker:true,anon:false,authenticated:true,service_role:false});
    const policyTables=JSON.parse(sql("select json_agg(json_build_object('name',c.relname,'rls',c.relrowsecurity,'anon',has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE'),'authenticated',has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'),'service_role',has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE')) order by c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='momo_employee_private' and c.relname in('delegation_configs','role_admin_baselines','role_action_baselines')"));
    assert.equal(policyTables.length,3);for(const table of policyTables)assert.deepEqual({...table,name:undefined},{name:undefined,rls:true,anon:false,authenticated:false,service_role:false});
    assert.equal(sql('select count(*) from momo_employee_private.delegation_configs'),'0');assert.equal(sql('select count(*) from momo_employee_private.role_admin_baselines'),'7');assert.equal(sql('select count(*) from momo_employee_private.role_action_baselines'),'1');
    report.scopedAuthorization={publicRpcs:scopedRpcs,privatePolicyTables:policyTables,preconfiguredDelegationRows:0,default:'fail-closed-until-authorized-configuration'};
    assert.equal(sql("select count(*) from public.roles where is_core_admin is distinct from (is_system and name='Admin') or not is_active"),'0');
    assert.equal(sql("select md5(pg_get_functiondef('public.has_permission(text)'::regprocedure))"),originalPermissionDigest);
    const activeReaderDefinition=sql("select md5(pg_get_functiondef('momo_reports_private.raw_actor_permission(uuid,text)'::regprocedure))");
    assert.equal(sql("select position('r.is_active' in pg_get_functiondef('momo_reports_private.raw_actor_permission(uuid,text)'::regprocedure))>0"),'t');
    report.checks.push({name:schemaOnly?'two-final-migrations-schema-fixture-only-15-catalogue-and-two-local-ledger-additions':'two-migrations-original-role-assignment-business-Auth-rows-retained-only-15-catalogue-and-two-ledger-additions',status:'PASS'},{name:'authenticated-only-invoker-RPC-and-core-initialization',status:'PASS'});
    const rollbackBundle=join(privateRoot,'forward-safe-two-migration-rollback.sql');writeFileSync(rollbackBundle,reviewed.toReversed().map(row=>readFileSync(row.rollbackPath,'utf8')).join('\n\n'),{flag:'wx',mode:0o600});
    stage='forward_safe_code_rollback_once';file(rollbackBundle);
    report.afterRollback=compareRetentionRows(before,snapshot(before.layout),{allowAdditionalRows:allowed});assert.equal(report.afterRollback.additionalRows,17);
    assert.equal(sql("select has_function_privilege('authenticated','public.settings_role_action(jsonb)','EXECUTE')"),'f');
    assert.equal(sql("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('settings_access_context','settings_save_delegation','settings_role_history') and has_function_privilege('authenticated',p.oid,'EXECUTE')"),'0');
    assert.equal(sql('select count(*) from momo_employee_private.delegation_configs'),'0');assert.equal(sql('select count(*) from momo_employee_private.role_admin_baselines'),'7');
    report.rollback.restoredSaveFunctionMd5=sql("select md5(pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure))");assert.equal(report.rollback.restoredSaveFunctionMd5,saveDefinition);
    assert.equal(sql("select md5(pg_get_functiondef('momo_reports_private.raw_actor_permission(uuid,text)'::regprocedure))"),activeReaderDefinition);report.rollback.activeRoleFinanceEnforcementRetained=true;
    assert.equal(sql("select count(*) from information_schema.columns where table_schema='public' and table_name='roles' and column_name in('is_active','is_core_admin')"),'2');
    report.checks.push({name:schemaOnly?'single-forward-safe-code-rollback-exact-source-and-ACLs':'single-forward-safe-code-rollback-original-rows-retained-actions-revoked',status:'PASS'});
    report.database={major:17,network:'none',publishedPorts:0,authTableSchemas:tables.filter(x=>x.startsWith('auth.')).length,realAuthDataRestored:!schemaOnly,syntheticAuthStubs:0,noopProfileTriggerUsed:false};
    report.exactOriginalSaveFunctionRestored=true;report.fullSuiteRepeated=false;report.status='PASS';
    if(!schemaOnly){report.originalAllApplicationAuthHistoryRowsPreserved=true;report.rolesAssignmentsAndBusinessRowsPreserved=true;}
  }catch(error){report.failedStage=stage;report.blocker=error.safeCode??(error.code&&/^[A-Z0-9_]{1,12}$/u.test(error.code)?error.code:'isolated_role_admin_gate_failed');if(privateRoot)writeFileSync(join(privateRoot,'private-gate-error.log'),String(error.stack??error),{mode:0o600});}
  finally{if(pg)try{await pg.stop();report.ownedFixtureCleaned=true;}catch{report.status='FAIL';report.cleanupFailed=true;}report.finishedAtUtc=new Date().toISOString();}
  return evidence('role-admin-restore-gate.json',report);
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2);let report;
  if(args.length===1&&args[0]==='--capture')report=await captureRoleAdminBackup();
  else if(['--restore','--schema-code'].includes(args[0])&&args.length===7){const options={schemaOnly:args[0]==='--schema-code'};for(let i=1;i<args.length;i+=2){const names={'--capture-directory':'captureDirectory','--migration-sha256':'migrationSha256','--rollback-sha256':'rollbackSha256'};if(!names[args[i]]||options[names[args[i]]])fail('invalid_gate_arguments');options[names[args[i]]]=args[i+1];}report=await restoreRoleAdminGate(options);}
  else report={status:'SKIPPED',reason:'explicit_capture_or_reviewed_restore_arguments_required',productionWrites:0};
  console.log(JSON.stringify(report,null,2));if(report.status==='FAIL')process.exitCode=1;
}
