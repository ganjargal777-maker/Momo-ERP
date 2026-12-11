import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve, dirname, sep } from 'node:path';
import pg from 'pg';
import { CAPTURE_PROJECT_REF, CAPTURE_SCHEMAS, CaptureFailure, validateCaptureTarget,
  assertPrivatePath, captureConsistentBackup, captureErrorSummary } from '../scripts/capture-consistent-postgres-backup.mjs';
import { startDockerPostgres15, LOCAL_PG17_IMAGE_TAG } from '../scripts/local-social-docker.mjs';
import { prepareCombinedAuthBridge, prepareCombinedApplicationSql, revalidateForeignKeysSql } from '../scripts/combined-backup-restore.mjs';
import { prepareLocalDataRestoreSql } from '../scripts/backup-restore-compatibility.mjs';
import { validateCaptureSchemas } from '../scripts/consistent-capture-contract.mjs';
import { extractCapturedSchemaAcls, schemaAclSqlFor } from '../scripts/canonical-schema-acl.mjs';

const fixturePassword = 'SYNTHETIC-password-fixture-never-log';
const privateTestsEnabled=process.env.MOMO_CAPTURE_PRIVATE_FS_TESTS==='true'||Boolean(process.env.MOMO_LOCAL_DOCKER_BIN);
const prodHost = `db.${CAPTURE_PROJECT_REF}.supabase.co`;
const source = (changes = {}) => ({host:prodHost,port:5432,database:'postgres',user:'postgres',password:fixturePassword,
  sslRootCert:resolve(tmpdir(),'SYNTHETIC-capture-ca.crt'),...changes});
const target = (changes = {}) => ({profile:'production',expectedProjectRef:CAPTURE_PROJECT_REF,expectedHost:prodHost,...changes});
function rejectsSafely(action, code) {
  assert.throws(action,error=>error instanceof CaptureFailure && error.code===code && !error.message.includes(fixturePassword));
}
function privateFixture() {
  const directory=mkdtempSync(join(tmpdir(),'momo-consistent-capture-test-'));
  if(process.platform==='win32')execFileSync('icacls.exe',[directory,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{stdio:'ignore',windowsHide:true});
  else chmodSync(directory,0o700);
  assertPrivatePath(directory,{directory:true});
  writeFileSync(join(directory,'.owned-synthetic-test'),'consistent-capture-test',{mode:0o600});
  return directory;
}
test('capture failure classifies approved SQLSTATE without leaking server or credential details',()=>{
  const error=Object.assign(new Error(fixturePassword),{code:'28P01',detail:fixturePassword,where:fixturePassword});
  assert.deepEqual(captureErrorSummary('source_snapshot',error),{stage:'source_snapshot',code:'capture_failed',sqlstate:'28P01'});
  for(const code of [fixturePassword,'ENOTFOUND','EPIPE','ZZZZZ',null]) {
    const result=captureErrorSummary('source_snapshot',Object.assign(new Error(fixturePassword),{code}));
    assert.equal(result.sqlstate,undefined);assert.ok(!JSON.stringify(result).includes(fixturePassword));
  }
  assert.deepEqual(captureErrorSummary('preflight',new CaptureFailure('verified_tls_certificate_required')),
    {stage:'preflight',code:'verified_tls_certificate_required'});
});
function cleanupFixture(directory) {
  const checked=resolve(directory), parent=resolve(tmpdir());
  assert.equal(dirname(checked),parent);
  assert.ok(checked.startsWith(parent+sep+'momo-consistent-capture-test-'));
  assert.equal(readFileSync(join(checked,'.owned-synthetic-test'),'utf8'),'consistent-capture-test');
  rmSync(checked,{recursive:true});
}

test('fixed nine-schema scope includes reviewed employee and reports namespaces but rejects unknown namespaces',()=>{
  assert.deepEqual([...CAPTURE_SCHEMAS].sort(),['public','momo_bot_private','momo_core_private','momo_employee_private',
    'momo_messaging','momo_reports_private','momo_social_private','auth','supabase_migrations'].sort());
  assert.ok(CAPTURE_SCHEMAS.includes('momo_reports_private'));
  assert.doesNotThrow(()=>validateCaptureSchemas([...CAPTURE_SCHEMAS].reverse()));
  for(const schema of ['momo_reports_private','momo_employee_private'])
    rejectsSafely(()=>validateCaptureSchemas(CAPTURE_SCHEMAS.filter(name=>name!==schema)),'required_schema_missing');
  rejectsSafely(()=>validateCaptureSchemas([...CAPTURE_SCHEMAS,'momo_future_private']),'unapproved_application_schema');
  rejectsSafely(()=>validateCaptureSchemas([...CAPTURE_SCHEMAS,'public']),'required_schema_missing');
});

test('capture is inert without explicit boolean execution and reads no configuration',async()=>{
  let calls=0;
  for(const execute of [undefined,false,'true',1]) {
    const result=await captureConsistentBackup({execute,connectionFile:'DO-NOT-READ',destinationParent:'DO-NOT-CREATE'},
      {runTool(){calls++;throw Error(fixturePassword);},createClient(){calls++;throw Error(fixturePassword);}});
    assert.equal(result.status,'SKIPPED');assert.equal(result.networkRequests,0);assert.equal(result.filesWritten,0);
  }
  assert.equal(calls,0);
  const cli=spawnSync(process.execPath,['scripts/capture-consistent-postgres-backup.mjs'],{encoding:'utf8'});
  assert.equal(cli.status,0);assert.equal(JSON.parse(cli.stdout).status,'SKIPPED');assert.equal(cli.stderr,'');
});

test('production binding admits only explicit direct or session pooler with verified TLS',()=>{
  assert.equal(validateCaptureTarget(target(),source()).profile,'production');
  const pooler='aws-1-ap-southeast-1.pooler.supabase.com';
  assert.equal(validateCaptureTarget(target({expectedHost:pooler}),source({host:pooler,user:`postgres.${CAPTURE_PROJECT_REF}`})).host,pooler);
  rejectsSafely(()=>validateCaptureTarget(target({expectedProjectRef:'another-project'}),source()),'project_binding_mismatch');
  rejectsSafely(()=>validateCaptureTarget(target({expectedHost:'other-host'}),source()),'host_binding_mismatch');
  for(const changes of [{host:'unapproved.example',user:'postgres'}, {user:'service_role'}, {port:6543}]) {
    rejectsSafely(()=>validateCaptureTarget(target({expectedHost:changes.host??prodHost}),source(changes)),'production_endpoint_not_approved');
  }
  rejectsSafely(()=>validateCaptureTarget(target(),source({sslRootCert:undefined})),'verified_tls_certificate_required');
  rejectsSafely(()=>validateCaptureTarget(target(),source({password:''})),'database_password_required');
  rejectsSafely(()=>validateCaptureTarget(target(),source({connectionString:'DO-NOT-ACCEPT'})),'unexpected_connection_field');
});

test('temporary CLI login is limited to the exact read-only role, project and fresh private issuance proof',()=>{
  const now=Date.now();
  const proof={schemaVersion:1,projectRef:CAPTURE_PROJECT_REF,requestedReadOnly:true,role:'cli_login_supabase_read_only_user',password:fixturePassword,
    ttlSeconds:300,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+300000).toISOString(),
    issuer:'https://api.supabase.com/v1/projects/'+CAPTURE_PROJECT_REF+'/cli/login-role',source:'documented existing Supabase CLI account credential'};
  const options={...target(),profile:'production-cli-temporary',cliRoleProof:proof};
  const config=source({user:proof.role});
  const result=validateCaptureTarget(options,config);
  assert.equal(result.dumpRole,'supabase_read_only_user');assert.equal(result.profile,'production-cli-temporary');
  assert.ok(!JSON.stringify(result).includes(fixturePassword));
  for(const changes of [{projectRef:'other-project'},{requestedReadOnly:false},{role:'cli_login_postgres'},
    {password:'SYNTHETIC-different-password'},{ttlSeconds:301},{expiresAt:new Date(now-1000).toISOString()},
    {issuedAt:new Date(now+10000).toISOString(),expiresAt:new Date(now+310000).toISOString()},
    {issuer:'https://unapproved.example/cli/login-role'}]) {
    assert.throws(()=>validateCaptureTarget({...options,cliRoleProof:{...proof,...changes}},config),
      error=>error instanceof CaptureFailure&&!error.message.includes(fixturePassword));
  }
  assert.throws(()=>validateCaptureTarget({...options,cliRoleProof:undefined},config),CaptureFailure);
  assert.throws(()=>validateCaptureTarget(options,{...config,user:'postgres'}),CaptureFailure);
  assert.throws(()=>validateCaptureTarget({...target(),cliRoleProof:proof},source()),CaptureFailure);
});

test('synthetic profile cannot target production, change roles or claim production binding',()=>{
  const local={profile:'local-synthetic',expectedProjectRef:'local-synthetic-pg17',expectedHost:'127.0.0.1'};
  const config={host:'127.0.0.1',port:12345,database:'postgres',user:'momo_local',password:fixturePassword};
  assert.equal(validateCaptureTarget(local,config).profile,'local-synthetic');
  for(const change of [{expectedProjectRef:CAPTURE_PROJECT_REF},{expectedHost:prodHost}]) {
    rejectsSafely(()=>validateCaptureTarget({...local,...change},config),change.expectedHost?'host_binding_mismatch':'synthetic_loopback_binding_required');
  }
  rejectsSafely(()=>validateCaptureTarget(local,{...config,user:'postgres'}),'synthetic_loopback_binding_required');
  rejectsSafely(()=>validateCaptureTarget({...local,expectedHost:prodHost},{...config,host:prodHost}),'synthetic_loopback_binding_required');
});

test('unsafe paths fail before database/tool calls',async()=>{
  let calls=0;
  const dependencies={runTool(){calls++;throw Error(fixturePassword);},createClient(){calls++;throw Error(fixturePassword);}};
  const relative=await captureConsistentBackup({execute:true,connectionFile:'relative',destinationParent:'relative'},dependencies);
  assert.equal(relative.status,'FAIL');assert.equal(relative.error.code,'absolute_private_path_required');
  assert.equal(calls,0);
  const insideGit=await captureConsistentBackup({execute:true,connectionFile:resolve('package.json'),destinationParent:resolve('.')},dependencies);
  assert.equal(insideGit.error.code,'private_path_inside_repository');assert.equal(calls,0);
});

test('protected filesystem preflight rejects missing tools and never opens a database',
  {skip:!privateTestsEnabled},async()=>{
  let calls=0;
  const dependencies={runTool(){calls++;throw Error(fixturePassword);},createClient(){calls++;throw Error(fixturePassword);}};
  const directory=privateFixture();
  try {
    const file=join(directory,'connection.json');writeFileSync(file,JSON.stringify(source()),{mode:0o600});
    const result=await captureConsistentBackup({...target(),execute:true,connectionFile:file,destinationParent:directory},dependencies);
    assert.equal(result.status,'FAIL');assert.equal(result.error.code,'explicit_pg17_binary_required');
    assert.equal(calls,0);assert.doesNotMatch(JSON.stringify(result),new RegExp(fixturePassword));
    writeFileSync(file,JSON.stringify(fixturePassword));
    const primitive=await captureConsistentBackup({...target(),execute:true,connectionFile:file,destinationParent:directory},dependencies);
    assert.equal(primitive.error.code,'invalid_configuration');assert.equal(calls,0);
    assert.ok(!JSON.stringify(primitive).includes(fixturePassword));
  }finally{cleanupFixture(directory);}
});

test('explicit preflight validates local metadata and versions without database credentials in child env',
  {skip:!privateTestsEnabled},async()=>{
  const directory=privateFixture();
  try {
    const file=join(directory,'connection.json'),ca=join(directory,'fixture-ca.crt');
    writeFileSync(ca,'SYNTHETIC certificate placeholder; preflight does not establish TLS',{mode:0o600});
    writeFileSync(file,JSON.stringify(source({sslRootCert:ca})),{mode:0o600});
    const bins={};for(const name of ['pg_dump','pg_restore']) {
      bins[name]=join(directory,name+(process.platform==='win32'?'.exe':''));writeFileSync(bins[name],'SYNTHETIC',{mode:0o600});
    }
    let calls=0;
    const result=await captureConsistentBackup({...target(),preflight:true,connectionFile:file,destinationParent:directory,
      pgDumpBin:bins.pg_dump,pgRestoreBin:bins.pg_restore},
    {runTool({tool,args,env}){calls++;assert.deepEqual(args,['--version']);
      assert.ok(Object.keys(env).every(key=>!key.startsWith('PG')));return `${tool} (PostgreSQL) 17.6`;},
    createClient(){throw Error('Preflight must never create a database client');}});
    assert.equal(result.status,'PASS');assert.equal(result.scope,'local_capture_preflight_only');assert.equal(result.capturePerformed,false);
    assert.equal(result.networkRequests,0);assert.equal(result.filesWritten,0);assert.equal(calls,2);
    assert.ok(!JSON.stringify(result).includes(fixturePassword));assert.equal(result.captureDirectory,undefined);
    const conflicting=await captureConsistentBackup({execute:true,preflight:true});
    assert.equal(conflicting.error.code,'conflicting_execution_mode');
  }finally{cleanupFixture(directory);}
});

test('private CLI capture verifies TLS and read-only session role before any table reads',
  {skip:!privateTestsEnabled},async()=>{
  const directory=privateFixture();
  try {
    const now=Date.now(),role='cli_login_supabase_read_only_user';
    const proof={schemaVersion:1,projectRef:CAPTURE_PROJECT_REF,requestedReadOnly:true,role,password:fixturePassword,ttlSeconds:300,
      issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+300000).toISOString(),
      issuer:'https://api.supabase.com/v1/projects/'+CAPTURE_PROJECT_REF+'/cli/login-role',source:'documented existing Supabase CLI account credential'};
    const file=join(directory,'connection.json'),proofFile=join(directory,'proof.json'),ca=join(directory,'fixture-ca.crt');
    writeFileSync(ca,'SYNTHETIC CA; injected client opens no network',{mode:0o600});
    writeFileSync(file,JSON.stringify(source({user:role,sslRootCert:ca})),{mode:0o600});
    writeFileSync(proofFile,JSON.stringify(proof),{mode:0o600});
    const bins={};for(const name of ['pg_dump','pg_restore']){bins[name]=join(directory,name+(process.platform==='win32'?'.exe':''));writeFileSync(bins[name],'SYNTHETIC',{mode:0o600});}
    const queries=[];let ended=false;
    const result=await captureConsistentBackup({...target(),profile:'production-cli-temporary',execute:true,
      connectionFile:file,cliRoleProofFile:proofFile,destinationParent:directory,pgDumpBin:bins.pg_dump,pgRestoreBin:bins.pg_restore},
    {runTool({tool,args}){assert.deepEqual(args,['--version']);return `${tool} (PostgreSQL) 17.6`;},createClient(config){
      assert.equal(config.user,role);assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(config.ssl.servername,prodHost);
      assert.equal(config.options,'-c default_transaction_read_only=on -c row_security=off');
      return {async connect(){},async query(sql){queries.push(sql);
        if(sql.startsWith('SELECT current_database'))return {rows:[{database:'postgres',version:170006,recovery:false,snapshot:'00000001-00000002-1',capture_user:'supabase_read_only_user',capture_session:role,read_only:'on'}]};
        if(sql.startsWith('SELECT nspname'))return {rows:[...CAPTURE_SCHEMAS].sort().map(nspname=>({nspname}))};
        return {rows:[]};},async end(){ended=true;}};
    }});
    assert.equal(result.status,'FAIL');assert.equal(result.error.code,'unsupported_table_layout');
    assert.equal(queries[0],'SET ROLE "supabase_read_only_user"');
    assert.equal(queries[1],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.ok(!queries.some(sql=>sql.startsWith('SELECT count(*)')));assert.ok(queries.includes('ROLLBACK'));assert.equal(ended,true);
    assert.ok(!JSON.stringify(result).includes(fixturePassword));
  }finally{cleanupFixture(directory);}
});

test('CLI rejects unknown/duplicate flags without echoing user input or secrets',()=>{
  for(const args of [['--unknown',fixturePassword],['--execute','--execute']]) {
    const result=spawnSync(process.execPath,['scripts/capture-consistent-postgres-backup.mjs',...args],{encoding:'utf8'});
    assert.equal(result.status,1);assert.equal(result.stdout,'');assert.doesNotMatch(result.stderr,new RegExp(fixturePassword));
    assert.equal(JSON.parse(result.stderr).credentialsPrinted,false);
  }
});

test('one real PostgreSQL17 snapshot captures application and Auth before concurrent writes, then restores offline archive',
  {skip:!process.env.MOMO_LOCAL_DOCKER_BIN,timeout:180000},async()=>{
    const dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
    const directory=privateFixture();
    let cluster, db;
    try {
      cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});
      const config={host:'127.0.0.1',port:cluster.port,database:'postgres',user:'momo_local',password:cluster.password};
      db=new pg.Client({...config,connectionTimeoutMillis:5000});await db.connect();
      for(const schema of CAPTURE_SCHEMAS)await db.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      const application=CAPTURE_SCHEMAS.filter(schema=>!['auth','supabase_migrations'].includes(schema));
      for(const schema of application) {
        await db.query(`CREATE TABLE "${schema}"."capture_fixture" ("id" integer PRIMARY KEY,"value" text NOT NULL)`);
        await db.query(`INSERT INTO "${schema}"."capture_fixture" VALUES (1,'SYNTHETIC-before-snapshot')`);
      }
      await db.query('CREATE TABLE momo_employee_private.capture_empty(id integer PRIMARY KEY)');
      await db.query('ALTER TABLE momo_reports_private.capture_fixture ADD FOREIGN KEY (id) REFERENCES public.capture_fixture(id)');
      await db.query('ALTER TABLE momo_employee_private.capture_fixture ADD FOREIGN KEY (id) REFERENCES public.capture_fixture(id)');
      for(const name of ['users','identities','sessions','refresh_tokens','schema_migrations']) {
        await db.query(`CREATE TABLE "auth"."${name}" ("id" integer PRIMARY KEY,"value" text NOT NULL)`);
        if(name!=='sessions')await db.query(`INSERT INTO "auth"."${name}" VALUES (1,'SYNTHETIC-auth-before-snapshot')`);
      }
      await db.query('CREATE ROLE postgres SUPERUSER NOLOGIN');
      await db.query('CREATE ROLE authenticated NOLOGIN');
      await db.query('GRANT USAGE ON SCHEMA auth TO authenticated');
      await db.query("ALTER TABLE auth.users ADD COLUMN raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb");
      await db.query('CREATE TABLE public.profiles(id integer PRIMARY KEY REFERENCES auth.users(id), organization_id text NOT NULL)');
      await db.query("INSERT INTO public.profiles VALUES(1,'SYNTHETIC')");
      await db.query(`CREATE FUNCTION public.handle_new_auth_user() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
        BEGIN
          INSERT INTO public.profiles(id,organization_id) VALUES(new.id,coalesce(new.raw_app_meta_data->>'organization_id','SYNTHETIC'));
          RETURN NEW;
        END; $fn$`);
      await db.query('CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user()');
      await db.query('CREATE TABLE "supabase_migrations"."schema_migrations" ("id" integer PRIMARY KEY,"value" text NOT NULL)');
      await db.query("INSERT INTO supabase_migrations.schema_migrations VALUES (1,'SYNTHETIC-migration-history')");
      await db.query("CREATE FUNCTION momo_social_private.capture_canary() RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true'");
      await db.query('CREATE FUNCTION momo_reports_private.capture_canary() RETURNS integer LANGUAGE sql STABLE RETURN (SELECT count(*)::integer FROM momo_reports_private.capture_fixture)');
      await db.query('CREATE FUNCTION public.capture_report_canary() RETURNS integer LANGUAGE sql STABLE RETURN momo_reports_private.capture_canary()');
      await db.query('CREATE FUNCTION momo_employee_private.capture_canary() RETURNS integer LANGUAGE sql STABLE RETURN (SELECT count(*)::integer FROM momo_employee_private.capture_fixture)');
      await db.query('CREATE FUNCTION public.capture_employee_canary() RETURNS integer LANGUAGE sql STABLE RETURN momo_employee_private.capture_canary()');
      const file=join(directory,'connection.json');writeFileSync(file,JSON.stringify(config),{mode:0o600});
      const dockerEnv={...process.env};
      for(const key of ['DOCKER_CONTEXT','DOCKER_HOST','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete dockerEnv[key];
      cluster.execInContainer(['pg_isready','-h','/tmp','-U','momo_local','-d','postgres']);
      const owner=spawnSync(dockerBin,['--host','npipe:////./pipe/dockerDesktopLinuxEngine','container','inspect','--format',
        '{{index .Config.Labels "momo.local-validation.run-id"}}',cluster.containerId],{encoding:'utf8',env:dockerEnv,windowsHide:true,timeout:30000});
      assert.equal(owner.status,0);const ownerId=owner.stdout.trim();assert.match(ownerId,/^[a-f0-9-]{36}$/);
      let snapshotObserved=false;
      const result=await captureConsistentBackup({execute:true,profile:'local-synthetic',expectedProjectRef:'local-synthetic-pg17',expectedHost:'127.0.0.1',
        connectionFile:file,destinationParent:directory,dockerBin,dockerSyntheticSource:{containerId:cluster.containerId,ownerId}},
      {onSnapshot:async({sourceCounts})=>{
        snapshotObserved=true;assert.equal(sourceCounts['auth.users'],'1');assert.equal(sourceCounts['auth.sessions'],'0');
        assert.equal(sourceCounts['momo_employee_private.capture_fixture'],'1');assert.equal(sourceCounts['momo_employee_private.capture_empty'],'0');
        await db.query('BEGIN');
        await db.query("UPDATE public.capture_fixture SET value='SYNTHETIC-after-snapshot'");
        await db.query("UPDATE auth.users SET value='SYNTHETIC-auth-after-snapshot'");
        await db.query("UPDATE momo_employee_private.capture_fixture SET value='SYNTHETIC-employee-after-snapshot'");
        await db.query("INSERT INTO auth.users VALUES (2,'SYNTHETIC-added-after-snapshot')");
        await db.query('DELETE FROM momo_bot_private.capture_fixture');await db.query('COMMIT');
      }});
      assert.equal(result.status,'PASS',JSON.stringify(result.error));assert.equal(snapshotObserved,true);
      assert.deepEqual(result.toolInvocations,{pgDump:1,sqlExtractions:6});assert.equal(result.singleConsistentSnapshotVerified,true);
      assert.equal(result.toolBackend.kind,'cached_docker_pg17');assert.equal(result.toolBackend.imageId,cluster.imageId);
      assert.equal(result.ownedToolContainerRemoved,true);
      assert.equal(result.fullDatabaseBackup,false);assert.equal(result.restoreVerified,false);
      const manifest=JSON.parse(readFileSync(join(result.captureDirectory,'capture-manifest.json'),'utf8'));
      assert.equal(manifest.originalPgDumpInvocations,1);assert.equal(manifest.audit.projectBindingVerified,false);
      assert.equal(manifest.archiveSchemaTocVerified,true);
      assert.equal(manifest.sourceRowCounts['auth.users'],'1');assert.equal(manifest.sourceRowCounts['auth.sessions'],'0');
      assert.equal(manifest.sourceRowCounts['momo_bot_private.capture_fixture'],'1');assert.equal(manifest.files.length,7);
      assert.equal(manifest.sourceRowCounts['momo_employee_private.capture_fixture'],'1');
      assert.equal(manifest.sourceRowCounts['momo_employee_private.capture_empty'],'0');
      assert.equal(manifest.schemas.length,9);assert.equal(result.tables,application.length+8);
      assert.ok(!JSON.stringify({result,manifest}).includes(cluster.password));
      assert.ok(!JSON.stringify({result,manifest}).includes('SYNTHETIC-auth-before-snapshot'));
      for(const name of ['schema.sql','public_data.sql','auth_schema.sql','auth_data.sql','history_schema.sql','history_data.sql','capture.dump','capture-result.json']) {
        assert.ok(existsSync(join(result.captureDirectory,name)));assertPrivatePath(join(result.captureDirectory,name));
      }
      cluster.execInContainer(['createdb','-h','/tmp','-U','momo_local','capture_restore']);
      // --clean is confined to the freshly created owned test database, which
      // otherwise contains initdb's public schema before archive restoration.
      cluster.execInContainer(['pg_isready','-h','/tmp','-U','momo_local','-d','capture_restore']);
      const restoredArchive=spawnSync(dockerBin,['--host','npipe:////./pipe/dockerDesktopLinuxEngine','exec','--interactive',
        '--env','PGPASSWORD',cluster.containerId,'pg_restore','-h','/tmp','-U','momo_local','--clean','--if-exists','--no-owner','--exit-on-error','-d','capture_restore'],
      {env:{...dockerEnv,PGPASSWORD:cluster.password},input:readFileSync(join(result.captureDirectory,'capture.dump')),
        windowsHide:true,timeout:30000,maxBuffer:1024*1024});
      assert.ok(!restoredArchive.error&&restoredArchive.status===0,'Owned local canonical restore');
      const restored=new pg.Client({...config,database:'capture_restore'});await restored.connect();
      try {
        const app=await restored.query('SELECT value FROM public.capture_fixture');
        const auth=await restored.query('SELECT value FROM auth.users');
        assert.deepEqual(app.rows,[{value:'SYNTHETIC-before-snapshot'}]);
        assert.deepEqual(auth.rows,[{value:'SYNTHETIC-auth-before-snapshot'}]);
        assert.equal((await restored.query('SELECT count(*)::int n FROM momo_bot_private.capture_fixture')).rows[0].n,1);
        assert.equal((await restored.query('SELECT count(*)::int n FROM auth.sessions')).rows[0].n,0);
        assert.equal((await restored.query('SELECT momo_social_private.capture_canary() ok')).rows[0].ok,true);
        assert.equal((await restored.query('SELECT public.capture_report_canary() n')).rows[0].n,1);
        assert.deepEqual((await restored.query('SELECT value FROM momo_employee_private.capture_fixture')).rows,[{value:'SYNTHETIC-before-snapshot'}]);
        assert.equal((await restored.query('SELECT count(*)::int n FROM momo_employee_private.capture_empty')).rows[0].n,0);
        assert.equal((await restored.query('SELECT public.capture_employee_canary() n')).rows[0].n,1);
      }finally{await restored.end();}
      cluster.execInContainer(['createdb','-h','/tmp','-U','momo_local','capture_projection_restore']);
      const applicationSql=readFileSync(join(result.captureDirectory,'schema.sql'),'utf8');
      const authSql=readFileSync(join(result.captureDirectory,'auth_schema.sql'),'utf8');
      assert.match(applicationSql,/CREATE FUNCTION "public"\."handle_new_auth_user"\(\) RETURNS "trigger"/u);
      const bridge=join(directory,'projection-real-auth-bridge.sql');
      writeFileSync(bridge,prepareCombinedAuthBridge(applicationSql,authSql),{mode:0o600});
      cluster.execSqlFileInContainer(bridge,['psql','-h','/tmp','-U','momo_local','-d','capture_projection_restore','-v','ON_ERROR_STOP=1']);
      for(const name of ['auth_schema.sql','history_schema.sql','schema.sql','auth_data.sql','history_data.sql','public_data.sql']) {
        let sql=readFileSync(join(result.captureDirectory,name),'utf8');
        if(name==='schema.sql')sql=prepareCombinedApplicationSql(sql,authSql);
        if(name.endsWith('_data.sql'))sql=prepareLocalDataRestoreSql(sql);
        const derived=join(directory,'projection-'+name);writeFileSync(derived,sql,{mode:0o600});
        cluster.execSqlFileInContainer(derived,['psql','-h','/tmp','-U','momo_local','-d','capture_projection_restore','-v','ON_ERROR_STOP=1']);
      }
      const projected=new pg.Client({...config,database:'capture_projection_restore'});await projected.connect();
      try {
        assert.equal((await projected.query("SELECT has_schema_privilege('authenticated','auth','USAGE') ok")).rows[0].ok,false,'Schema-filtered SQL omits the canonical namespace ACL');
        if(process.env.MOMO_CAPTURE_PG_RESTORE_BIN){
          const acls=extractCapturedSchemaAcls({backupDirectory:result.captureDirectory,tempDirectory:directory,
            pgRestoreBin:process.env.MOMO_CAPTURE_PG_RESTORE_BIN});
          const aclFile=join(directory,'canonical-auth-acl.sql');
          writeFileSync(aclFile,schemaAclSqlFor(acls,['auth']),{mode:0o600,flag:'wx'});
          cluster.execSqlFileInContainer(aclFile,['psql','-h','/tmp','-U','momo_local','-d','capture_projection_restore','-v','ON_ERROR_STOP=1']);
          assert.equal((await projected.query("SELECT has_schema_privilege('authenticated','auth','USAGE') ok")).rows[0].ok,true,'Exact canonical namespace ACL restores real role access');
          assert.equal(acls.metadata.offline,true);
        }
        await projected.query(revalidateForeignKeysSql);
        assert.equal((await projected.query('SELECT count(*)::int n FROM auth.users')).rows[0].n,1);
        assert.equal((await projected.query('SELECT count(*)::int n FROM public.profiles')).rows[0].n,1,'Bulk restore did not fire duplicate profile trigger');
        assert.equal((await projected.query('SHOW session_replication_role')).rows[0].session_replication_role,'origin');
        await projected.query('BEGIN');
        await projected.query("INSERT INTO auth.users(id,value,raw_app_meta_data) VALUES(3,'SYNTHETIC-origin-probe','{\"organization_id\":\"SYNTHETIC-trusted\"}')");
        assert.equal((await projected.query('SELECT organization_id FROM public.profiles WHERE id=3')).rows[0].organization_id,'SYNTHETIC-trusted');
        await projected.query('ROLLBACK');
        await projected.query("BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.profiles VALUES(99,'SYNTHETIC-invalid-FK'); SET LOCAL session_replication_role=origin");
        await assert.rejects(()=>projected.query(revalidateForeignKeysSql),{code:'23503'});
        await projected.query('ROLLBACK');
        assert.equal((await projected.query('SELECT count(*)::int n FROM public.profiles')).rows[0].n,1,'Failed FK revalidation rolled back synthetic writes');
        await projected.query("BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO momo_reports_private.capture_fixture VALUES(99,'SYNTHETIC-invalid-reports-FK'); SET LOCAL session_replication_role=origin");
        await assert.rejects(()=>projected.query(revalidateForeignKeysSql),{code:'23503'});
        await projected.query('ROLLBACK');
        assert.equal((await projected.query('SELECT count(*)::int n FROM momo_reports_private.capture_fixture')).rows[0].n,1,'New private-schema FK violation was detected and rolled back');
        await projected.query("BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO momo_employee_private.capture_fixture VALUES(99,'SYNTHETIC-invalid-employee-FK'); SET LOCAL session_replication_role=origin");
        await assert.rejects(()=>projected.query(revalidateForeignKeysSql),{code:'23503'});
        await projected.query('ROLLBACK');
        assert.equal((await projected.query('SELECT count(*)::int n FROM momo_employee_private.capture_fixture')).rows[0].n,1,'Employee FK violation was detected and rolled back');
        assert.equal((await projected.query('SELECT count(*)::int n FROM momo_bot_private.capture_fixture')).rows[0].n,1);
        assert.equal((await projected.query('SELECT momo_social_private.capture_canary() ok')).rows[0].ok,true);
        assert.equal((await projected.query('SELECT public.capture_report_canary() n')).rows[0].n,1);
        assert.deepEqual((await projected.query('SELECT value FROM momo_employee_private.capture_fixture')).rows,[{value:'SYNTHETIC-before-snapshot'}]);
        assert.equal((await projected.query('SELECT count(*)::int n FROM momo_employee_private.capture_empty')).rows[0].n,0);
        assert.equal((await projected.query('SELECT public.capture_employee_canary() n')).rows[0].n,1);
      }finally{await projected.end();}
      assert.equal((await db.query('SELECT count(*)::int n FROM auth.users')).rows[0].n,2,'Concurrent source mutation really committed');
    }finally{
      if(db)await db.end();if(cluster)await cluster.stop();cleanupFixture(directory);
    }
  });
