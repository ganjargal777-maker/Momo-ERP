import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {dirname,join,resolve,sep} from 'node:path';
import {CAPTURE_PROJECT_REF,CAPTURE_SCHEMAS} from '../scripts/consistent-capture-contract.mjs';
import {assertPrivatePath} from '../scripts/capture-consistent-postgres-backup.mjs';
import {selectCanonicalSchemaAclToc,parseCanonicalSchemaAclSql,extractCapturedSchemaAcls,schemaAclSqlFor} from '../scripts/canonical-schema-acl.mjs';

const objects=CAPTURE_SCHEMAS.map((schema,index)=>(index+1)+'; 2615 '+(index+100)+' SCHEMA - "'+schema+'" postgres').join('\n')+'\n';
const toc='; Native synthetic archive metadata\n'+objects+
  '90; 0 0 ACL - SCHEMA "auth" postgres\n91; 0 0 ACL - SCHEMA public pg_database_owner\n92; 0 0 ACL public TABLE orders postgres\n';
const sql="-- PostgreSQL database dump\n\\restrict SYNTHETIC_key\nSET statement_timeout = 0;\nSET transaction_timeout = 0;\nSELECT pg_catalog.set_config('search_path', '', false);\n"+
  'REVOKE ALL ON SCHEMA "public" FROM PUBLIC;\nGRANT USAGE ON SCHEMA "auth" TO "authenticated";\nGRANT ALL ON SCHEMA "auth" TO "supabase_auth_admin";\nGRANT USAGE ON SCHEMA public TO anon, service_role WITH GRANT OPTION;\n\\unrestrict SYNTHETIC_key\n';
const privateTestsEnabled=process.platform!=='win32'||process.env.MOMO_CAPTURE_PRIVATE_FS_TESTS==='true';
const digest=value=>createHash('sha256').update(value).digest('hex');

test('TOC selection includes exact quoted/unquoted namespace ACL entries and excludes table ACLs',()=>{
  const selected=selectCanonicalSchemaAclToc(toc);
  assert.equal(selected.entries,2);
  assert.deepEqual(selected.schemas,['auth','public']);
  assert.ok(selected.list.includes('ACL - SCHEMA "auth"'));
  assert.ok(!selected.list.includes('TABLE orders'));
  assert.ok(!selected.list.includes('SCHEMA - "auth"'));
});
test('TOC duplicate IDs, missing schemas, unknown roles/scopes and malformed quoting fail closed',()=>{
  for(const value of [toc+'90; 0 0 ACL - SCHEMA "momo_messaging" postgres\n',
    toc.replace('1; 2615 100 SCHEMA - "public" postgres\n',''),
    toc.replace('SCHEMA "auth" postgres','SCHEMA unknown_private postgres'),
    toc.replace('SCHEMA "auth" postgres','SCHEMA "auth" unexpected_login'),
    toc.replace('SCHEMA "auth" postgres','SCHEMA "auth postgres'),
    toc+'93; 0 0 ACL - SCHEMA auth postgres\n']) {
    assert.throws(()=>selectCanonicalSchemaAclToc(value),/Canonical schema ACL stopped safely/);
  }
  assert.throws(()=>selectCanonicalSchemaAclToc(objects),/acl_unavailable/);
});
test('strict SQL parser preserves only canonical GRANT and REVOKE statements',()=>{
  const statements=parseCanonicalSchemaAclSql(sql,['auth','public']);
  assert.equal(statements.length,4);
  assert.deepEqual(statements.map(item=>item.schema),['public','auth','auth','public']);
  assert.ok(statements.every(item=>/^(?:GRANT|REVOKE) /u.test(item.sql)));
  assert.deepEqual(parseCanonicalSchemaAclSql('GRANT CREATE ON SCHEMA "public" TO "postgres" GRANTED BY "postgres";'),
    [{schema:'public',sql:'GRANT CREATE ON SCHEMA "public" TO "postgres" GRANTED BY "postgres";'}]);
  assert.equal(parseCanonicalSchemaAclSql('REVOKE GRANT OPTION FOR USAGE ON SCHEMA auth FROM authenticated RESTRICT;').length,1);
});
test('unbalanced SQL identifiers, DDL, data, unknown roles and foreign schemas are rejected without echo',()=>{
  const secret='SYNTHETIC-secret-never-in-error';
  for(const line of ['GRANT USAGE ON SCHEMA "auth TO authenticated;',
    'GRANT USAGE ON SCHEMA auth" TO authenticated;',
    'GRANT USAGE ON SCHEMA auth TO "authenticated;',
    'GRANT USAGE ON SCHEMA auth TO other_employee;',
    'GRANT USAGE ON SCHEMA other_private TO authenticated;',
    'GRANT USAGE ON ALL TABLES IN SCHEMA auth TO authenticated;',
    'ALTER SCHEMA auth OWNER TO postgres;',
    'CREATE FUNCTION public.x() RETURNS text AS $$'+secret+'$$ LANGUAGE sql;',
    'SELECT '+secret+';','GRANT USAGE ON SCHEMA auth TO authenticated; SELECT 1;']) {
    assert.throws(()=>parseCanonicalSchemaAclSql(line),error=>
      /Canonical schema ACL stopped safely/u.test(error.message)&&!error.message.includes(secret));
  }
});
test('restriction directives must pair and unsupported prologue changes fail closed',()=>{
  for(const value of ['\\unrestrict unknown\n','\\restrict one\n\\unrestrict two\n',
    '\\restrict incomplete\n','SET session_replication_role = replica;\n','\\connect other\n']) {
    assert.throws(()=>parseCanonicalSchemaAclSql(value));
  }
});
test('per-database namespace projection cannot grant privileges to absent namespaces',()=>{
  const extraction={statements:parseCanonicalSchemaAclSql(sql)};
  const authOnly=schemaAclSqlFor(extraction,['auth']);
  assert.ok(authOnly.includes('ON SCHEMA "auth"'));
  assert.ok(!authOnly.includes('ON SCHEMA public'));
  assert.ok(!authOnly.includes('ON SCHEMA "public"'));
  assert.equal(schemaAclSqlFor(extraction,['momo_reports_private']).trim(),'-- No canonical namespace ACL statements for this restored schema subset.');
  assert.throws(()=>schemaAclSqlFor(extraction,['unknown_private']));
  assert.throws(()=>schemaAclSqlFor({statements:[{schema:'auth',sql:'SELECT 1;'}]},['auth']));
});

function fixture() {
  const path=mkdtempSync(join(tmpdir(),'momo-canonical-acl-test-'));
  if(process.platform==='win32')execFileSync('icacls.exe',[path,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{stdio:'ignore',windowsHide:true});
  else chmodSync(path,0o700);
  assertPrivatePath(path,{directory:true});
  writeFileSync(join(path,'.owned-synthetic-test'),'canonical-acl-test',{mode:0o600});
  const backup=join(path,'backup'),temporary=join(path,'temporary');
  mkdirSync(backup,{mode:0o700});mkdirSync(temporary,{mode:0o700});
  const archive=Buffer.from('SYNTHETIC canonical archive bytes');
  writeFileSync(join(backup,'capture.dump'),archive,{mode:0o600});
  writeFileSync(join(backup,'schema.sql'),'SYNTHETIC projection stays unchanged',{mode:0o600});
  const manifest={schemaVersion:1,profile:'local-synthetic',projectRef:'local-synthetic-pg17',
    canonicalArchive:'capture.dump',originalPgDumpInvocations:1,singleConsistentSnapshotVerified:true,
    sourceSnapshotTransactionReadOnly:true,allSqlDerivedOfflineFromSameArchive:true,
    schemas:CAPTURE_SCHEMAS,archiveSha256:digest(archive),files:[{name:'capture.dump',bytes:archive.length,sha256:digest(archive)}]};
  const manifestFile=join(backup,'capture-manifest.json');
  writeFileSync(manifestFile,JSON.stringify(manifest),{mode:0o600});
  const binary=join(path,'pg_restore'+(process.platform==='win32'?'.exe':''));
  writeFileSync(binary,'SYNTHETIC injected binary fixture',{mode:0o600});
  return {path,backup,temporary,archive,manifest,manifestFile,binary};
}
function cleanup(value) {
  const path=resolve(value.path),parent=resolve(tmpdir());
  assert.equal(dirname(path),parent);assert.ok(path.startsWith(parent+sep+'momo-canonical-acl-test-'));
  assert.equal(readFileSync(join(path,'.owned-synthetic-test'),'utf8'),'canonical-acl-test');
  rmSync(path,{recursive:true});
}
function runnerFor(value,calls,{sqlOutput=sql,onExtract}={}) {
  return (bin,args,options)=>{
    calls.push({bin,args,options});
    if(args[0]==='--version')return {status:0,stdout:'pg_restore (PostgreSQL) 17.12\n'};
    if(args[0]==='--list')return {status:0,stdout:toc};
    const list=readFileSync(args.find(arg=>arg.startsWith('--use-list=')).slice(11),'utf8');
    assert.equal(list,selectCanonicalSchemaAclToc(toc).list);
    writeFileSync(args.find(arg=>arg.startsWith('--file=')).slice(7),sqlOutput);
    onExtract?.();
    return {status:0,stdout:''};
  };
}
test('offline extraction binds the immutable archive/manifest, excludes PG credentials and leaves projections unchanged',
  {skip:!privateTestsEnabled},()=>{
  const value=fixture(),calls=[];
  try {
    const result=extractCapturedSchemaAcls({backupDirectory:value.backup,tempDirectory:value.temporary,pgRestoreBin:value.binary},
      {runner:runnerFor(value,calls)});
    assert.equal(result.metadata.offline,true);assert.equal(result.metadata.namespaceOwnershipRestored,false);
    assert.equal(result.metadata.archiveSha256,digest(value.archive));assert.equal(result.statements.length,4);
    assert.equal(calls.length,3);
    for(const call of calls) {
      assert.ok(!Object.keys(call.options.env).some(key=>key.toUpperCase().startsWith('PG')));
      assert.ok(!call.args.some(arg=>arg==='-d'||arg.startsWith('--dbname')||arg.includes('://')));
    }
    assert.deepEqual(readFileSync(join(value.backup,'capture.dump')),value.archive);
    assert.equal(readFileSync(join(value.backup,'schema.sql'),'utf8'),'SYNTHETIC projection stays unchanged');
  }finally{cleanup(value);}
});
test('wrong target/hash and archive mutation never produce canonical ACL PASS',
  {skip:!privateTestsEnabled},()=>{
  const value=fixture(),calls=[];
  try {
    writeFileSync(value.manifestFile,JSON.stringify({...value.manifest,projectRef:'wrong-project'}));
    assert.throws(()=>extractCapturedSchemaAcls({backupDirectory:value.backup,tempDirectory:value.temporary,pgRestoreBin:value.binary},
      {runner:runnerFor(value,calls)}),/binding_mismatch/);
    assert.equal(calls.length,0);
    writeFileSync(value.manifestFile,JSON.stringify({...value.manifest,archiveSha256:'f'.repeat(64),
      files:[{name:'capture.dump',bytes:value.archive.length,sha256:'f'.repeat(64)}]}));
    assert.throws(()=>extractCapturedSchemaAcls({backupDirectory:value.backup,tempDirectory:value.temporary,pgRestoreBin:value.binary},
      {runner:runnerFor(value,calls)}),/hash_mismatch/);
    assert.equal(calls.length,0);
    writeFileSync(value.manifestFile,JSON.stringify({...value.manifest,profile:'production-cli-temporary',projectRef:CAPTURE_PROJECT_REF}));
    assert.throws(()=>extractCapturedSchemaAcls({backupDirectory:value.backup,tempDirectory:value.temporary,pgRestoreBin:value.binary},
      {runner:runnerFor(value,calls,{onExtract:()=>writeFileSync(join(value.backup,'capture.dump'),'SYNTHETIC changed')})}),
      /archive_changed_during_extraction/);
  }finally{cleanup(value);}
});
