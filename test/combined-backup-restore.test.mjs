import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCombinedAuthBridge,prepareCombinedApplicationSql,combinedSyntheticProbeSql,COMBINED_PROBE_CHECKS,
  restoredForeignKeySchemas,countRestoredForeignKeysSql,revalidateForeignKeysSql } from '../scripts/combined-backup-restore.mjs';
const fn=`CREATE OR REPLACE FUNCTION "public"."handle_new_auth_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into public.profiles(id,organization_id) values(new.id,(new.raw_app_meta_data->>'organization_id')::uuid);
  return new;
end $$;`;
const auth='CREATE OR REPLACE TRIGGER "on_auth_user_created" AFTER INSERT ON "auth"."users" FOR EACH ROW EXECUTE FUNCTION "public"."handle_new_auth_user"();';
test('FK revalidation and evidence count include reviewed reports and employee schemas in identical complete scope',()=>{
  const scope=sql=>{
    const clause=/n\.nspname in \(([^)]+)\)/u.exec(sql);
    assert.ok(clause,'FK query must constrain explicit restored namespaces');
    return [...clause[1].matchAll(/'([a-z_][a-z0-9_]*)'/gu)].map(match=>match[1]);
  };
  const validated=scope(revalidateForeignKeysSql),counted=scope(countRestoredForeignKeysSql);
  assert.ok(validated.includes('momo_reports_private'),'Reports FK rows must actually be scanned');
  assert.ok(validated.includes('momo_employee_private'),'Employee FK rows must actually be scanned');
  assert.ok(validated.includes('auth'),'Real Auth relationships remain in the scan');
  assert.deepEqual(counted,validated,'FK evidence count and validated scope must agree');
  assert.deepEqual(validated,[...restoredForeignKeySchemas]);
  assert.equal(new Set(validated).size,validated.length);
});
test('combined bridge is the exact real source rather than a no-op placeholder',()=>{
  const bridge=prepareCombinedAuthBridge(fn,auth);
  assert.ok(bridge.includes(fn)); assert.match(bridge,/OWNER TO "postgres"/);
  assert.doesNotMatch(bridge,/create table auth\.users|create.*auth\.uid/i);
});
test('missing/duplicate/incomplete trigger dependencies fail closed',()=>{
  assert.throws(()=>prepareCombinedAuthBridge('',auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn+fn,auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn,auth+auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn,auth.replace('on_auth_user_created','other')));
  assert.throws(()=>prepareCombinedAuthBridge(fn.slice(0,-3),auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn.replace('new.raw_app_meta_data','new.raw_user_meta_data'),auth));
});
test('native pg_restore CREATE dependencies restore using only a derived replaceable function copy',()=>{
  const nativeFunction=fn.replace('CREATE OR REPLACE FUNCTION','CREATE FUNCTION');
  const nativeTrigger=auth.replace('CREATE OR REPLACE TRIGGER','CREATE TRIGGER');
  const source='-- canonical application projection\n'+nativeFunction+'\n-- unchanged suffix\nCREATE FUNCTION "public"."unrelated"() RETURNS integer LANGUAGE sql AS $$SELECT 1$$;';
  const bridge=prepareCombinedAuthBridge(source,nativeTrigger);
  assert.ok(bridge.includes(nativeFunction));
  const derived=prepareCombinedApplicationSql(source,nativeTrigger);
  assert.equal(derived,source.replace(nativeFunction,()=>fn));
  assert.ok(source.includes(nativeFunction));
  assert.ok(derived.includes('CREATE FUNCTION "public"."unrelated"'));
  assert.equal(prepareCombinedApplicationSql(fn,auth),fn);
  assert.ok(prepareCombinedAuthBridge(nativeFunction,auth).includes(nativeFunction));
});
test('mixed native and CLI duplicate or mismatched dependencies fail closed',()=>{
  const nativeFunction=fn.replace('CREATE OR REPLACE FUNCTION','CREATE FUNCTION');
  const nativeTrigger=auth.replace('CREATE OR REPLACE TRIGGER','CREATE TRIGGER');
  for(const source of [nativeFunction+'\n'+fn,nativeFunction+fn,
    nativeFunction+'\n'+fn.replace('() RETURNS','(argument uuid) RETURNS')]) {
    assert.throws(()=>prepareCombinedApplicationSql(source,nativeTrigger));
  }
  for(const source of [nativeTrigger+'\n'+auth,nativeTrigger+'\n'+auth.replace('AFTER INSERT','BEFORE INSERT'),
    nativeTrigger.replace('"public"."handle_new_auth_user"','"public"."other_function"')]) {
    assert.throws(()=>prepareCombinedAuthBridge(nativeFunction,source));
  }
});
test('probe transaction uses reserved synthetic identity and no credential or provider data',()=>{
  const sql=combinedSyntheticProbeSql();
  assert.match(sql,/^BEGIN;/); assert.match(sql,/ROLLBACK;\s*$/);
  assert.match(sql,/@example\.invalid/); assert.match(sql,/gen_random_uuid\(\)/);
  assert.doesNotMatch(sql,/encrypted_password|refresh_token_hmac_key|https?:\/\/|390502957490832/);
  assert.equal(COMBINED_PROBE_CHECKS.length,12);
});
