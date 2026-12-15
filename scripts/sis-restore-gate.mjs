import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync,statSync,rmSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {userInfo,tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

const FILES=['20261215073713_sis_catalog_products_bridge.sql'];
const REF='lxjkkqypiwnnrjmnpick',ENGINE='npipe:////./pipe/dockerDesktopLinuxEngine',LABEL='momo.local-validation.run-id';
const HASH=/^[a-f0-9]{64}$/u,IDENT=/^[a-z_][a-z0-9_]*$/u;
const sha=value=>createHash('sha256').update(value).digest('hex');
const safeEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(SystemRoot|windir|PATH|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/iu.test(key)));
const fail=code=>{throw Object.assign(new Error('Commerce restore gate stopped safely.'),{safeCode:code});};
function argumentsFor(argv){
 const options={};
 for(let i=0;i<argv.length;i+=2){const flag=argv[i],value=argv[i+1];if(!['--migration-sha256','--rollback-sha256','--source-scripts','--docker-bin','--native-pg17'].includes(flag)||!value||value.startsWith('--')||Object.hasOwn(options,flag))fail('invalid_arguments');options[flag]=value;}
 return options;
}
export async function runCommerceRestoreGate(options={}){
 const root=resolve(import.meta.dirname,'..'),evidencePath=join(root,'docs/evidence/commerce-sis-restore-gate.json');
 const source=resolve(options['--source-scripts']||'C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts');
 const dockerBin=options['--docker-bin']||'C:/Users/begii/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
 const native=options['--native-pg17']||'C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/native-pg17';
 const report={schemaVersion:1,status:'FAIL',scope:'full-current-Auth-application-archive-SIS-bridge-and-retained-rollback',projectRef:REF,startedAtUtc:new Date().toISOString(),productionWrites:0,productionConnections:0,externalProviderRequests:0,rawRowsPrinted:false,credentialsPrinted:false,checks:[]};
 let pg,privateRoot,stage='validate_reviewed_inputs';
 const check=(name,extra={})=>report.checks.push({name,status:'PASS',...extra});
 const logStage=name=>{stage=name;console.log(JSON.stringify({stage:name,rawRowsPrinted:false}));};
 try{
  const migrationPins=String(options['--migration-sha256']||'').split(','),rollbackPins=String(options['--rollback-sha256']||'').split(',');
  assert.equal(migrationPins.length,FILES.length);assert.equal(rollbackPins.length,FILES.length);assert.ok([...migrationPins,...rollbackPins].every(value=>HASH.test(value)));
  const {assertPrivatePath}=await import(pathToFileURL(join(source,'capture-consistent-postgres-backup.mjs')).href);
  const backup=JSON.parse(readFileSync(join(root,'docs/evidence/commerce-backup-final.json'),'utf8'));
  assert.equal(backup.status,'PASS');assert.equal(backup.projectRef,REF);
  const capture=backup.capture.protectedDirectory;assertPrivatePath(capture,{directory:true});
  const manifestPath=join(capture,'capture-manifest.json'),manifestBytes=readFileSync(manifestPath),manifest=JSON.parse(manifestBytes),archive=join(capture,'capture.dump');
  assertPrivatePath(manifestPath);assertPrivatePath(archive);assert.equal(sha(manifestBytes),backup.capture.manifestSha256);assert.equal(sha(readFileSync(archive)),backup.capture.archiveSha256);assert.equal(manifest.archiveSha256,backup.capture.archiveSha256);
  assert.equal(manifest.projectRef,REF);assert.equal(manifest.singleConsistentSnapshotVerified,true);assert.equal(manifest.sourceSnapshotTransactionReadOnly,true);
  assert.ok(manifest.schemas.includes('auth')&&manifest.schemas.includes('supabase_migrations'));const sourceTables=Object.keys(manifest.sourceRowCounts).length;assert.ok(Number.isSafeInteger(sourceTables)&&sourceTables>0);assert.equal(sourceTables,backup.capture.tables);assert.deepEqual([...manifest.schemas].sort(),[...backup.capture.schemas].sort());
  for(const item of manifest.files){const path=join(capture,item.name);assertPrivatePath(path);assert.equal(statSync(path).size,item.bytes);assert.equal(sha(readFileSync(path)),item.sha256);}
  check('current_full_archive_hash_manifest_owner_acl',{sourceTables,schemas:manifest.schemas.length,realAuthIncluded:true});
  privateRoot=join(tmpdir(),'MomoERP-commerce-restore-'+randomUUID());mkdirSync(privateRoot,{mode:0o700});execFileSync('icacls.exe',[privateRoot,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});assertPrivatePath(privateRoot,{directory:true});
  writeFileSync(join(privateRoot,'.commerce-restore-owner.json'),JSON.stringify({scope:'commerce-isolated-restore',createdAtUtc:new Date().toISOString()}),{flag:'wx',mode:0o600});
  report.protectedDiagnosticsDirectory=privateRoot;
  const reviewed=FILES.map((name,index)=>{
   const migration=readFileSync(join(root,'supabase/migrations',name)),rollback=readFileSync(join(root,'supabase/rollback',name));
   assert.equal(sha(migration),migrationPins[index]);assert.equal(sha(rollback),rollbackPins[index]);
   const forwardPath=join(privateRoot,'forward-'+name),rollbackPath=join(privateRoot,'rollback-'+name);
   writeFileSync(forwardPath,migration,{flag:'wx',mode:0o600});writeFileSync(rollbackPath,rollback,{flag:'wx',mode:0o600});assertPrivatePath(forwardPath);assertPrivatePath(rollbackPath);
   return{name,forwardPath,rollbackPath,sha256:migrationPins[index],rollbackSha256:rollbackPins[index]};
  });
  report.migrations=reviewed.map(({name,sha256,rollbackSha256})=>({file:name,sha256,rollbackSha256}));
  report.backup={archiveSha256:manifest.archiveSha256,manifestSha256:sha(manifestBytes),capturedAtUtc:manifest.completedAt,sourceTables,schemas:manifest.schemas.length,singleSnapshot:true,ownerOnlyAclVerified:true};
  const {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}=await import(pathToFileURL(join(source,'local-social-docker.mjs')).href);
  const {retentionLayout,retentionSql,digestRetentionRows,compareRetentionRows}=await import(pathToFileURL(join(source,'backup-row-retention.mjs')).href);
  logStage('start_owned_network_none_pg17');
  const runner=(bin,args,opts)=>spawnSync(bin,args,{...opts,maxBuffer:32*1024*1024,env:{...safeEnv(),...(opts?.env?.MOMO_LOCAL_DB_PASSWORD?{MOMO_LOCAL_DB_PASSWORD:opts.env.MOMO_LOCAL_DB_PASSWORD}:{})}});
  pg=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17,execOnly:true,runner});
  assert.equal(pg.networkIsolationVerified,true);
  function docker(args,input){
   const result=spawnSync(dockerBin,['--host',ENGINE,...args],{env:safeEnv(),input,encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:32*1024*1024,stdio:['pipe','pipe','pipe']});
   if(result.error||result.status!==0){writeFileSync(join(privateRoot,'private-docker-error.log'),String(result.stderr||'')+'\n'+String(result.error?.code||''),{mode:0o600});fail('owned_local_docker_operation_failed');}
   return String(result.stdout||'').trim();
  }
  const isolation=docker(['container','inspect','--format','{{.Id}}|{{index .Config.Labels "'+LABEL+'"}}|{{.HostConfig.NetworkMode}}|{{json .HostConfig.PortBindings}}',pg.containerId]);
  const parts=isolation.split('|');assert.equal(parts[0],pg.containerId);assert.ok(parts[1]);assert.equal(parts[2],'none');assert.ok(parts[3]==='null'||parts[3]==='{}');
  report.isolation={postgresMajor:17,imageId:pg.imageId,network:'none',publishedPorts:0,hostVolumes:0,sqlTransport:'owned-container-Unix-socket'};
  check('owner_only_local_database_no_network_no_published_ports');
  const db='commerce_restore',sql=query=>pg.execInContainer(['psql','-h','/tmp','-U','momo_local','-d',db,'-v','ON_ERROR_STOP=1','-q','-At','-c',query]);
  const file=(path,single=true)=>pg.execSqlFileInContainer(path,['psql','-h','/tmp','-U','momo_local','-d',db,'-v','ON_ERROR_STOP=1','-q','-At',...(single?['--single-transaction']:[])]);
  pg.execInContainer(['psql','-h','/tmp','-U','momo_local','-d','postgres','-v','ON_ERROR_STOP=1','-q','-c',"create role postgres superuser nologin;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create role supabase_admin nologin;create role supabase_auth_admin nologin;create role dashboard_user nologin;create role supabase_read_only_user nologin;create role supabase_storage_admin nologin;create role supabase_functions_admin nologin;"]);
  pg.execInContainer(['createdb','-h','/tmp','-U','momo_local',db]);sql('create schema extensions authorization postgres;create schema vault authorization postgres;create publication supabase_realtime;');
  logStage('restore_canonical_full_archive');
  const schema=spawnSync(join(native,'pg_restore.exe'),['--schema-only','--no-owner','--file=-',archive],{env:safeEnv(),encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
  if(schema.status!==0)fail('archive_schema_metadata_unavailable');
  if(/^CREATE SCHEMA "?public"?;/mu.test(schema.stdout))sql('drop schema public;');
  if(/^CREATE PUBLICATION "?supabase_realtime"?\b/mu.test(schema.stdout))sql('drop publication supabase_realtime;');
  const roles=new Set();
  for(const match of schema.stdout.matchAll(/^(?:GRANT|REVOKE) [^\r\n]* (?:TO|FROM) ([^;]+);$/gmu))for(const token of match[1].replace(/\s+WITH GRANT OPTION$/iu,'').split(',')){const role=token.trim().replace(/^"|"$/gu,'');if(role==='PUBLIC')continue;assert.match(role,IDENT);roles.add(role);}
  for(const role of roles)sql("do $$begin if not exists(select 1 from pg_roles where rolname='"+role+"') then execute 'create role \""+role+"\" nologin';end if;end$$;");
  docker(['exec','--interactive',pg.containerId,'/bin/sh','-c','umask 077; cat > /tmp/commerce-capture.dump'],readFileSync(archive));
  pg.execInContainer(['pg_restore','-h','/tmp','-U','momo_local','--no-owner','--exit-on-error','--dbname',db,'/tmp/commerce-capture.dump']);
  const tables=Object.keys(manifest.sourceRowCounts).sort();for(const name of tables)assert.match(name,/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/u);
  const quote=name=>{assert.match(name,IDENT);return '"'+name+'"';};
  const countPath=join(privateRoot,'source-table-counts.sql');
  writeFileSync(countPath,'select jsonb_object_agg(name,n) from ('+tables.map(name=>"select '"+name+"' name,count(*)::text n from "+name.split('.').map(quote).join('.')).join(' union all ')+') q;', {flag:'wx',mode:0o600});
  const counts=JSON.parse(file(countPath));rmSync(countPath);
  for(const name of tables)assert.equal(String(counts[name]),String(manifest.sourceRowCounts[name]));
  check('full_archive_all_table_source_counts_match_actual_Auth_application_history',{tables:sourceTables});
  const key=randomBytes(32);let serial=0;
  function snapshot(baselineLayout){
   const metadata=JSON.parse(sql("select json_agg(json_build_object('schema',n.nspname,'table',c.relname,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'ordinal',a.attnum) order by n.nspname,c.relname,a.attnum) from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where c.relkind in('r','p') and a.attnum>0 and not a.attisdropped and n.nspname in("+manifest.schemas.map(name=>{assert.match(name,IDENT);return "'"+name+"'";}).join(',')+")"));
   const layout=retentionLayout(metadata,tables,baselineLayout),path=join(privateRoot,'retention-'+(++serial)+'.sql');
   writeFileSync(path,retentionSql(layout),{flag:'wx',mode:0o600});
   try{return digestRetentionRows(layout,file(path),key);}finally{rmSync(path);}
  }
  logStage('baseline_all_original_row_hmac');
  const before=snapshot(),allow=new Set(['public.permissions','public.role_permissions']);
  const originalPermissionDefinition=sql("select md5(pg_get_functiondef('public.has_permission(text)'::regprocedure))");
  const legacySisDefinition=()=>sql("select md5(coalesce(string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''),E'\\n' order by p.oid),'')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='momo_sis_private'");
  const originalLegacySisDefinition=legacySisDefinition();
  report.originalRows=Object.values(before.rowCounts).reduce((sum,value)=>sum+value,0);
 
  const signatures=['public.core_import_sis_catalog(jsonb)','public.core_sis_product_sources(uuid[])','public.core_sis_import_context()'];
  const existingPublicApiCount=Number(sql("select count(*) from unnest(array["+signatures.map(value=>"'"+value+"'").join(',')+"])s(sig) where to_regprocedure(sig) is not null"));
  assert.equal(existingPublicApiCount,0);
  check('new_commerce_public_apis_do_not_overwrite_existing_production_routines');
  logStage('apply_reviewed_SIS_bridge');
  for(const item of reviewed){assert.equal(sha(readFileSync(item.forwardPath)),item.sha256);file(item.forwardPath,false);}
  const applied=snapshot(before.layout);report.afterApply=compareRetentionRows(before,applied,{allowAdditionalRows:allow});
  assert.equal(sql("select md5(pg_get_functiondef('public.has_permission(text)'::regprocedure))"),originalPermissionDefinition);
  assert.equal(legacySisDefinition(),originalLegacySisDefinition);
  check('existing_legacy_SIS_routines_and_grants_unchanged');
  check('SIS_forward_migration_original_rows_and_baseline_column_types_retained',{tables:sourceTables});
  const privilege=()=>JSON.parse(sql("select jsonb_agg(jsonb_build_object('api',sig,'authenticated',has_function_privilege('authenticated',sig,'EXECUTE'),'anon',has_function_privilege('anon',sig,'EXECUTE'),'service',has_function_privilege('service_role',sig,'EXECUTE'))) from unnest(array["+signatures.map(value=>"'"+value+"'").join(',')+"])s(sig)"));
  const grants=privilege();assert.ok(grants.every(row=>row.authenticated&&!row.anon&&!row.service));
  check('new_public_apis_auth_only_no_anon_service_role_execution',{apis:signatures.length});
  logStage('SIS_requires_current_admin_session');
  const denial=join(privateRoot,'unauthenticated-SIS-denial.sql');
  writeFileSync(denial,"BEGIN;SET LOCAL ROLE authenticated;DO $$BEGIN PERFORM public.core_sis_import_context();RAISE EXCEPTION 'Missing session accepted' USING ERRCODE='23514';EXCEPTION WHEN insufficient_privilege THEN NULL;END$$;ROLLBACK;",{flag:'wx',mode:0o600});file(denial,false);
  check('SIS_missing_session_denied');
  logStage('forward_safe_rollback_SIS_bridge');
  for(const item of reviewed.toReversed()){assert.equal(sha(readFileSync(item.rollbackPath)),item.rollbackSha256);file(item.rollbackPath,false);}
  report.afterRollback=compareRetentionRows(before,snapshot(before.layout),{allowAdditionalRows:allow});
  assert.equal(sql("select md5(pg_get_functiondef('public.has_permission(text)'::regprocedure))"),originalPermissionDefinition);
  assert.equal(legacySisDefinition(),originalLegacySisDefinition);
  const revoked=privilege();assert.ok(revoked.every(row=>!row.authenticated&&!row.anon&&!row.service));
  assert.equal(sql('select enabled from momo_sis_catalog_private.control where singleton'),'f');
  check('SIS_rollback_revoke_new_apis_disable_controls_retain_every_original_row',{tables:sourceTables});
  report.status='PASS';report.reviewedSourceStable=true;
  for(const item of reviewed){assert.equal(sha(readFileSync(join(root,'supabase/migrations',item.name))),item.sha256);assert.equal(sha(readFileSync(join(root,'supabase/rollback',item.name))),item.rollbackSha256);}
 }catch(error){
  report.status='FAIL';report.blocker=error?.safeCode||'local_restore_or_rehearsal_failed';report.failedStage=stage;
  if(privateRoot)writeFileSync(join(privateRoot,'private-gate-error.log'),String(error?.stack||error?.message||'local failure'),{mode:0o600});
 }finally{
  if(pg){try{await pg.stop();report.ownedContainerRemoved=true;}catch{report.status='FAIL';report.cleanupBlocked=true;}}
  report.finishedAtUtc=new Date().toISOString();mkdirSync(dirname(evidencePath),{recursive:true});writeFileSync(evidencePath,JSON.stringify(report,null,2)+'\n');
 }
 console.log(JSON.stringify(report,null,2));return report;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){try{const result=await runCommerceRestoreGate(argumentsFor(process.argv.slice(2)));if(result.status!=='PASS')process.exitCode=1;}catch{console.log(JSON.stringify({status:'FAIL',blocker:'invalid_gate_arguments',rawRowsPrinted:false,productionWrites:0}));process.exitCode=1;}}



