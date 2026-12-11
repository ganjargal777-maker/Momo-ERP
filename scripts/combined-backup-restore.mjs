// Existing protected artifacts -> one NEW owned local PostgreSQL database.
// No production connection, user credentials, HTTP, worker or Auth service.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareRetentionRows } from './backup-row-retention.mjs';
import { APPLICATION_BACKUP_SCHEMAS } from './audit-backup-coverage.mjs';

export const restoredForeignKeySchemas=Object.freeze([...APPLICATION_BACKUP_SCHEMAS,'auth']);
const foreignKeySchemaList=restoredForeignKeySchemas.map(name=>{
  assert.match(name,/^[a-z_][a-z0-9_]*$/u,'Invalid restored FK schema');
  return "'"+name+"'";
}).join(',');
export const countRestoredForeignKeysSql="select count(*) from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace where k.contype='f' and n.nspname in ("+foreignKeySchemaList+")";

function combinedProfileDependency(applicationSql, authSql) {
  assert.equal(typeof applicationSql,'string'); assert.equal(typeof authSql,'string');
  const headers = [...applicationSql.matchAll(/CREATE(?: OR REPLACE)? FUNCTION "public"\."handle_new_auth_user"\(\) RETURNS "trigger"(?=\s)/gu)];
  assert.equal(headers.length,1,'Expected one real profile trigger function');
  const start = headers[0].index;
  const tail = applicationSql.slice(start), delimiter = /\bAS (\$[a-zA-Z0-9_]*\$)/u.exec(tail);
  assert.ok(delimiter && /LANGUAGE "plpgsql" SECURITY DEFINER/u.test(tail.slice(0,delimiter.index)),'Unexpected profile trigger header');
  const bodyStart = delimiter.index + delimiter[0].length, end = tail.indexOf(delimiter[1],bodyStart);
  assert.ok(end > bodyStart && tail[end+delimiter[1].length] === ';','Incomplete real profile trigger function');
  const definition = tail.slice(0,end+delimiter[1].length+1);
  assert.match(definition,/insert into public\.profiles/iu,'Real profile insert is required');
  assert.match(definition,/new\.raw_app_meta_data/iu,'Trusted organization metadata is required');
  const trigger = /^CREATE(?: OR REPLACE)? TRIGGER "on_auth_user_created" AFTER INSERT ON "auth"\."users" FOR EACH ROW EXECUTE FUNCTION "public"\."handle_new_auth_user"\(\);\r?$/gmu;
  assert.equal([...authSql.matchAll(trigger)].length,1,'Expected exact restored Auth trigger dependency');
  assert.equal([...applicationSql.matchAll(/CREATE(?: OR REPLACE)? FUNCTION "public"\."handle_new_auth_user"\(/gu)].length,1,'Unexpected profile function overload or duplicate');
  assert.equal([...authSql.matchAll(/CREATE(?: OR REPLACE)? TRIGGER "on_auth_user_created"(?=\s)/gu)].length,1,'Unexpected Auth trigger dependency');
  return {start,definition};
}

export function prepareCombinedAuthBridge(applicationSql, authSql) {
  const {definition}=combinedProfileDependency(applicationSql,authSql);
  // Exact real source, with body validation deferred until its tables exist.
  // No dummy auth tables, auth.uid() implementation or no-op trigger function.
  return 'SET check_function_bodies = false;\n' + definition + '\nALTER FUNCTION "public"."handle_new_auth_user"() OWNER TO "postgres";\n';
}

export function prepareCombinedApplicationSql(applicationSql,authSql) {
  const {start,definition}=combinedProfileDependency(applicationSql,authSql);
  // Only a NEW local restore copy can replace the dependency installed before
  // the Auth schema. Keep every function body/ACL and canonical artifact intact.
  return applicationSql.slice(0,start)+definition.replace(/^CREATE FUNCTION /u,'CREATE OR REPLACE FUNCTION ')+applicationSql.slice(start+definition.length);
}

export const COMBINED_PROBE_CHECKS = Object.freeze([
  'real_auth_profile_trigger_enabled_and_origin_mode', 'confirmed_and_invited_profiles_from_real_trigger',
  'organization_uses_trusted_app_metadata', 'profile_and_session_foreign_keys_deny_missing_user',
  'actual_session_live_user_binding_expiry_and_missing_cases', 'enforced_revocation_denies_existing_auth_session',
  'restored_auth_claim_functions', 'authenticated_profile_RLS_own_only', 'authenticated_auth_session_read_denied',
  'actual_user_RPC_live_session_reaches_permission_gate', 'deleted_session_denied_with_stale_claims',
  'deleted_auth_user_cascades_only_synthetic_profile_and_session',
]);

export function combinedSyntheticProbeSql() {
  return `BEGIN;
DO $probe$
declare org uuid:=gen_random_uuid(); invited uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
 sid uuid:=gen_random_uuid(); missing uuid:=gen_random_uuid(); page uuid:=gen_random_uuid(); ns uuid:=gen_random_uuid();
 failed boolean; message text; visible integer;
begin
 if current_setting('session_replication_role')<>'origin' or not exists(
   select 1 from pg_trigger t join pg_proc p on p.oid=t.tgfoid join pg_namespace n on n.oid=p.pronamespace
   where t.tgrelid='auth.users'::regclass and t.tgname='on_auth_user_created' and t.tgenabled='O'
     and n.nspname='public' and p.proname='handle_new_auth_user') then raise exception 'combined_probe_trigger_state'; end if;
 insert into public.organizations(id,name,slug) values(org,'ISOLATED SYNTHETIC COMBINED RESTORE','combined-probe-'||org::text);
 insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data)
   values(invited,'invite-'||invited::text||'@example.invalid',jsonb_build_object('organization_id',org),jsonb_build_object('first_name','Synthetic','last_name','Invited','organization_id',missing));
 insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
   values(actor,'active-'||actor::text||'@example.invalid',clock_timestamp(),jsonb_build_object('organization_id',org),jsonb_build_object('first_name','Synthetic','last_name','Active','organization_id',missing));
 if not exists(select 1 from public.profiles where id=invited and organization_id=org and first_name='Synthetic' and status='invited')
   or not exists(select 1 from public.profiles where id=actor and organization_id=org and first_name='Synthetic' and status='active') then raise exception 'combined_probe_profile_trigger'; end if;
 failed:=false;
 begin insert into public.profiles(id,organization_id,email) values(missing,org,'missing@example.invalid');
 exception when foreign_key_violation then failed:=true; end;
 if not failed then raise exception 'combined_probe_profile_FK'; end if;
 failed:=false;
 begin insert into auth.sessions(id,user_id) values(gen_random_uuid(),missing);
 exception when foreign_key_violation then failed:=true; end;
 if not failed then raise exception 'combined_probe_session_FK'; end if;
 insert into auth.sessions(id,user_id,not_after) values(sid,actor,clock_timestamp()+interval '1 hour');
 if not momo_messaging.phase9_session_live(actor,sid) or momo_messaging.phase9_session_live(invited,sid)
   or momo_messaging.phase9_session_live(null,sid) or momo_messaging.phase9_session_live(actor,null)
   or momo_messaging.phase9_session_live(actor,missing) then raise exception 'combined_probe_session_binding'; end if;
 update auth.sessions set not_after=statement_timestamp()-interval '1 second' where id=sid;
 if momo_messaging.phase9_session_live(actor,sid) then raise exception 'combined_probe_session_expiry'; end if;
 update auth.sessions set not_after=null where id=sid;
 if not momo_messaging.phase9_session_live(actor,sid) then raise exception 'combined_probe_session_unbounded'; end if;
 insert into public.facebook_pages(id,organization_id,name,external_page_id) values(page,org,'SYNTHETIC COMBINED PAGE','123456789001');
 insert into momo_messaging.namespaces(id,organization_id,erp_page_id,page_id,retry_base_ms,max_attempts,restore_only)
   values(ns,org,page,'123456789001',50,1,true);
 insert into momo_messaging.phase9_revocations(namespace_id,session_id,actor_id,enforced) values(ns,sid,actor,true);
 if momo_messaging.phase9_session_live(actor,sid) then raise exception 'combined_probe_enforced_revocation'; end if;
 update momo_messaging.phase9_revocations set enforced=false where namespace_id=ns and session_id=sid;
 if not momo_messaging.phase9_session_live(actor,sid) then raise exception 'combined_probe_unenforced_revocation'; end if;
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','session_id',sid,'exp',extract(epoch from clock_timestamp())+3600)::text,true);
 SET LOCAL ROLE authenticated;
 if auth.uid() is distinct from actor or auth.jwt()->>'session_id' is distinct from sid::text then raise exception 'combined_probe_restored_claims'; end if;
 select count(*) into visible from public.profiles;
 if visible<>1 or not exists(select 1 from public.profiles where id=actor) then raise exception 'combined_probe_profile_RLS'; end if;
 failed:=false;
 begin perform count(*) from auth.sessions; exception when insufficient_privilege then failed:=true; end;
 if not failed then raise exception 'combined_probe_private_session_access'; end if;
 failed:=false;
 begin perform public.phase9_user_messaging(page,'conversations','{}'::jsonb);
 exception when sqlstate 'P0001' then get stacked diagnostics message=MESSAGE_TEXT; failed:=message='PHASE9:permission_denied'; end;
 if not failed then raise exception 'combined_probe_live_session_RPC'; end if;
 RESET ROLE;
 delete from auth.sessions where id=sid;
 if momo_messaging.phase9_session_live(actor,sid) then raise exception 'combined_probe_deleted_session'; end if;
 SET LOCAL ROLE authenticated;
 failed:=false;
 begin perform public.phase9_user_messaging(page,'conversations','{}'::jsonb);
 exception when sqlstate 'P0001' then get stacked diagnostics message=MESSAGE_TEXT; failed:=message='PHASE9:session_revoked'; end;
 if not failed then raise exception 'combined_probe_revoked_RPC'; end if;
 RESET ROLE;
 insert into auth.sessions(id,user_id) values(sid,actor);
 delete from auth.users where id=actor;
 if exists(select 1 from public.profiles where id=actor) or exists(select 1 from auth.sessions where id=sid)
   then raise exception 'combined_probe_auth_cascade'; end if;
end
$probe$;
SELECT 'COMBINED_SYNTHETIC_PROBES_PASS';
ROLLBACK;
`;
}

export const revalidateForeignKeysSql = `DO $fk$
declare c record;
begin
 for c in select n.nspname schema_name,t.relname table_name,k.conname,pg_get_constraintdef(k.oid) definition,k.convalidated,t.relkind
   from pg_constraint k join pg_class t on t.oid=k.conrelid join pg_namespace n on n.oid=t.relnamespace
   where k.contype='f' and n.nspname in (${foreignKeySchemaList}) order by n.nspname,t.relname,k.conname loop
   if c.relkind<>'r' or not c.convalidated then raise exception 'combined_FK_shape_requires_review'; end if;
   execute format('alter table %I.%I drop constraint %I',c.schema_name,c.table_name,c.conname);
   execute format('alter table %I.%I add constraint %I %s not valid',c.schema_name,c.table_name,c.conname,c.definition);
   execute format('alter table %I.%I validate constraint %I',c.schema_name,c.table_name,c.conname);
 end loop;
end $fk$;`;

export function validateCombinedBackupRestore({ pg, temp, psql, psqlFile, rowSnapshot, sanitized,
  restoreSchemaAcls,
  applicationSql, authSql, applicationBefore, authBefore, applicationTables, authTables,
  rollbackSql, migrations, expectedMigrationRows, migrationPolicy, allowedAdditions } = {}) {
  const db='combined_restore', recovered='combined_rollback_fixture';
  const bridge=join(temp,'combined-real-auth-bridge.sql'), fk=join(temp,'combined-revalidate-foreign-keys.sql'), probe=join(temp,'combined-synthetic-probes.sql');
  const applicationSchema=join(temp,'combined-application-schema.sql');
  writeFileSync(bridge,prepareCombinedAuthBridge(applicationSql,authSql),{mode:0o600,flag:'wx'});
  writeFileSync(applicationSchema,prepareCombinedApplicationSql(applicationSql,authSql).replace(/^SET transaction_timeout = 0;\r?\n/gmu,''),{mode:0o600,flag:'wx'});
  writeFileSync(fk,revalidateForeignKeysSql,{mode:0o600,flag:'wx'});
  writeFileSync(probe,combinedSyntheticProbeSql(),{mode:0o600,flag:'wx'});
  pg.execInContainer(['createdb','-h','/tmp','-U','momo_local',db]);
  psql(db,'create schema extensions authorization postgres; create schema vault authorization postgres; create publication supabase_realtime;');
  psqlFile(db,bridge); psqlFile(db,sanitized['auth_schema.sql']); psqlFile(db,applicationSchema);
  psqlFile(db,sanitized['auth_data.sql']); psqlFile(db,sanitized['public_data.sql']);
  psqlFile(db,sanitized['history_schema.sql']); psqlFile(db,sanitized['history_data.sql']);
  if(restoreSchemaAcls)restoreSchemaAcls(db,[...APPLICATION_BACKUP_SCHEMAS,'auth','supabase_migrations']);
  // Dump COPY uses replica mode; an already validated flag alone does not scan
  // copied rows. Rebuild/validate constraints only in this owned local fixture.
  psqlFile(db,fk,'-q');
  const fkCount=Number(psql(db,countRestoredForeignKeysSql));
  assert.ok(fkCount>0,'Combined FK validation had empty scope');
  const functionDigest = database => psql(database,"select encode(sha256(convert_to(pg_get_functiondef('public.handle_new_auth_user()'::regprocedure),'UTF8')),'hex')");
  const authFunctionDigest = database => psql(database,"select encode(sha256(convert_to(pg_get_functiondef('auth.uid()'::regprocedure),'UTF8')),'hex')");
  assert.equal(functionDigest(db),functionDigest('postgres'),'Combined profile trigger source differs');
  assert.equal(authFunctionDigest(db),authFunctionDigest('auth_restore'),'Combined auth.uid source differs');
  const appSnap = database => rowSnapshot(database,applicationTables,{baselineLayout:applicationBefore.layout});
  const authSnap = database => rowSnapshot(database,authTables,{baselineLayout:authBefore.layout});
  const initialApp=compareRetentionRows(applicationBefore,appSnap(db)), initialAuth=compareRetentionRows(authBefore,authSnap(db));
  assert.equal(psqlFile(db,probe,'-q','-At'),'COMBINED_SYNTHETIC_PROBES_PASS','Combined synthetic trigger/session probes failed');
  const probeApp=compareRetentionRows(applicationBefore,appSnap(db)), probeAuth=compareRetentionRows(authBefore,authSnap(db));
  psqlFile(db,rollbackSql);
  const transactionApp=compareRetentionRows(applicationBefore,appSnap(db)), transactionAuth=compareRetentionRows(authBefore,authSnap(db));
  pg.execInContainer(['pg_dump','-h','/tmp','-U','momo_local','-Fc','-f','/tmp/combined-pre-migration.dump',db]);
  for(const migration of migrations){
    psqlFile(db,migration.path,'--single-transaction');
    const name=migration.name.slice(migration.name.indexOf('_')+1,-4).replaceAll("'","''");
    psql(db,"insert into supabase_migrations.schema_migrations(version,name) values ('"+migration.version+"','"+name+"') on conflict(version) do nothing");
  }
  const migrationApp=compareRetentionRows(expectedMigrationRows,rowSnapshot(db,applicationTables,{baselineLayout:applicationBefore.layout,phase:'after',policies:migrationPolicy}),{allowAdditionalRows:allowedAdditions});
  const migrationAuth=compareRetentionRows(authBefore,authSnap(db));
  pg.execInContainer(['createdb','-h','/tmp','-U','momo_local',recovered]);
  pg.execInContainer(['pg_restore','-h','/tmp','-U','momo_local','--exit-on-error','--dbname',recovered,'/tmp/combined-pre-migration.dump']);
  psqlFile(recovered,fk,'-q');
  assert.equal(functionDigest(recovered),functionDigest('postgres'),'Recovered real trigger function differs');
  assert.equal(authFunctionDigest(recovered),authFunctionDigest('auth_restore'),'Recovered real Auth claim function differs');
  assert.equal(psqlFile(recovered,probe,'-q','-At'),'COMBINED_SYNTHETIC_PROBES_PASS','Recovered synthetic probes failed');
  const archiveApp=compareRetentionRows(applicationBefore,appSnap(recovered)), archiveAuth=compareRetentionRows(authBefore,authSnap(recovered));
  return { status:'PASS_FOR_EXECUTED_LOCAL_SCOPE',singleDatabaseRealAuthApplicationRestoreVerified:true,
    realProfileTriggerVerified:true,restoredSessionLookupAndRPCGuardsVerified:true,syntheticAuthStubs:0,noopProfileTriggerUsed:false,
    checkedForeignKeys:fkCount,syntheticProbes:{checks:COMBINED_PROBE_CHECKS,pass:COMBINED_PROBE_CHECKS.length,runs:2,allSyntheticWritesRolledBack:true},
    initialRestore:{application:initialApp,auth:initialAuth},probeRollback:{application:probeApp,auth:probeAuth},
    migrationTransactionRollback:{application:transactionApp,auth:transactionAuth},
    appliedReviewedMigrations:{count:migrations.length,application:migrationApp,auth:migrationAuth},
    combinedArchiveRecovery:{application:archiveApp,auth:archiveAuth},
    singleConsistentOriginalSnapshotVerified:false,currentProductionStateVerified:false,hostedAuthServiceOrJWTSignatureVerified:false,
    providerRequests:0,productionWrites:0,rawRowsOrCredentialsPrinted:false,productionGo:'NOT_ASSERTED' };
}
