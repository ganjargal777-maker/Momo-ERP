import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createDockerCaptureTools} from '../scripts/consistent-capture-docker.mjs';
import {CAPTURE_PROJECT_REF,CAPTURE_SCHEMAS,CaptureFailure,CLI_TEMPORARY_CAPTURE_PROFILE,
  CLI_TEMPORARY_LOGIN_ROLE,CLI_TEMPORARY_DUMP_ROLE,validateCaptureTarget} from '../scripts/consistent-capture-contract.mjs';

const password='SYNTHETIC-DOCKER-secret-not-an-argument';
const source={host:`db.${CAPTURE_PROJECT_REF}.supabase.co`,port:5432,database:'postgres',user:'postgres',password,
  sslRootCert:resolve(tmpdir(),'SYNTHETIC-CA.crt')};
const options={enabled:true,profile:'production',expectedProjectRef:CAPTURE_PROJECT_REF,expectedHost:source.host,source,dockerBin:process.execPath,
  caCertificate:Buffer.from('SYNTHETIC-public-ca')};
const archive=resolve(tmpdir(),'capture.dump');
const dumpArgs=['--format=custom','--quote-all-identifiers','--strict-names','--no-password','--lock-wait-timeout=5000',
  '--snapshot=00000001-00000002-1',...CAPTURE_SCHEMAS.map(name=>'--schema='+name),'--file='+archive];
const env={PGHOST:source.host,PGPORT:'5432',PGDATABASE:'postgres',PGUSER:'postgres',PGPASSWORD:password,PGCONNECT_TIMEOUT:'15',
  PGAPPNAME:'momo-consistent-backup',PGOPTIONS:'-c default_transaction_read_only=on -c row_security=off',PGSSLMODE:'verify-full',PGSSLROOTCERT:source.sslRootCert};
function mockedEngine(){
  const calls=[],id='a'.repeat(64),image='sha256:'+'b'.repeat(64);let owner,created=false,removed=false,ownerOverride;
  const ok=stdout=>({status:0,stdout:Buffer.isBuffer(stdout)?stdout:Buffer.from(stdout??'')});
  return {calls,id,image,getOwner:()=>owner,setOwner:value=>{ownerOverride=value;},runner(bin,args,configuration){
    calls.push({args:[...args],configuration});const command=args.slice(2);
    if(command[0]==='image')return ok(image);
    if(command[0]==='run'){
      created=true;owner=command[command.indexOf('--label')+1].split('=')[1];return ok(id);
    }
    if(command[0]==='container'&&command[1]==='inspect'){
      if(!created||removed)return {status:1,stderr:Buffer.from('not found')};
      return ok(id+'|'+image+'|'+(ownerOverride??owner));
    }
    if(command[0]==='container'&&command[1]==='rm'){removed=true;return ok(id);}
    if(command[0]==='container'&&command[1]==='ls')return ok('');
    if(command[0]==='exec'){
      const tool=command[command.indexOf(id)+1],rest=command.slice(command.indexOf(id)+2);
      if(rest[0]==='--version')return ok(tool+' (PostgreSQL) 17.6');
      if(tool==='/bin/cat')return ok(Buffer.from('SYNTHETIC-archive-or-SQL'));
      return ok('');
    }
    throw Error('Unexpected mocked Docker metadata operation');
  }};
}
function fails(code){return error=>error instanceof CaptureFailure&&error.code===code&&!error.message.includes(password);}
function temporaryOptions(){
  const issued=Date.now();
  return {...options,profile:CLI_TEMPORARY_CAPTURE_PROFILE,source:{...source,user:CLI_TEMPORARY_LOGIN_ROLE},
    cliRoleProof:{schemaVersion:1,projectRef:CAPTURE_PROJECT_REF,requestedReadOnly:true,role:CLI_TEMPORARY_LOGIN_ROLE,password,
      ttlSeconds:300,issuedAt:new Date(issued).toISOString(),expiresAt:new Date(issued+300000).toISOString(),
      issuer:`https://api.supabase.com/v1/projects/${CAPTURE_PROJECT_REF}/cli/login-role`,
      source:'documented existing Supabase CLI account credential'}};
}

test('temporary CLI capture accepts only the exact read-only API proof and keeps legacy profiles separate',()=>{
  const temporary=temporaryOptions(),target=validateCaptureTarget(temporary,temporary.source);
  assert.equal(target.dumpRole,CLI_TEMPORARY_DUMP_ROLE);
  assert.ok(!JSON.stringify(target).includes(password));
  assert.equal(validateCaptureTarget(options,source).dumpRole,undefined);
  const pooler={...temporary.source,host:'aws-0-example.pooler.supabase.com',user:CLI_TEMPORARY_LOGIN_ROLE+'.'+CAPTURE_PROJECT_REF};
  assert.equal(validateCaptureTarget({...temporary,expectedHost:pooler.host},pooler).dumpRole,CLI_TEMPORARY_DUMP_ROLE);
  for(const role of ['postgres','cli_login_postgres','cli_login_other','supabase_read_only_user'])
    assert.throws(()=>validateCaptureTarget(temporary,{...temporary.source,user:role}),fails('production_endpoint_not_approved'));
  assert.throws(()=>validateCaptureTarget({...temporary,profile:'production'},temporary.source),fails('production_endpoint_not_approved'));
  assert.throws(()=>validateCaptureTarget({...options,cliRoleProof:temporary.cliRoleProof},source),fails('cli_role_proof_requires_temporary_profile'));
  for(const change of [undefined,{...temporary.cliRoleProof,extra:true}])
    assert.throws(()=>validateCaptureTarget({...temporary,cliRoleProof:change},temporary.source),fails('cli_role_proof_required'));
  for(const change of [{schemaVersion:2},{requestedReadOnly:false},{projectRef:'another-project'},{role:'cli_login_postgres'},
    {issuer:'https://untrusted.example/cli/login-role'},{source:'unverified credential'}])
    assert.throws(()=>validateCaptureTarget({...temporary,cliRoleProof:{...temporary.cliRoleProof,...change}},temporary.source),fails('cli_role_proof_binding_mismatch'));
  assert.throws(()=>validateCaptureTarget({...temporary,cliRoleProof:{...temporary.cliRoleProof,password:'another-synthetic-secret'}},temporary.source),
    fails('cli_role_credential_mismatch'));
});

test('temporary CLI proof rejects expired, extended, future-issued and malformed lifetimes',()=>{
  const temporary=temporaryOptions(),now=Date.now();
  for(const change of [{ttlSeconds:301},{ttlSeconds:0},{ttlSeconds:1.5},{expiresAt:new Date(now+600000).toISOString()},
    {issuedAt:'not-a-date'},{issuedAt:0},
    {issuedAt:new Date(now+10000).toISOString(),expiresAt:new Date(now+310000).toISOString()}])
    assert.throws(()=>validateCaptureTarget({...temporary,cliRoleProof:{...temporary.cliRoleProof,...change}},temporary.source),fails('cli_role_lifetime_invalid'));
  for(const remaining of [-1000,10000]){
    const proof={...temporary.cliRoleProof,issuedAt:new Date(now+remaining-300000).toISOString(),expiresAt:new Date(now+remaining).toISOString()};
    assert.throws(()=>validateCaptureTarget({...temporary,cliRoleProof:proof},temporary.source),fails('cli_role_expired_or_insufficient_lifetime'));
  }
});

test('Docker backend requires explicit opt-in, exact target and local engine before any commands',async()=>{
  let calls=0;const runner=()=>{calls++;throw Error(password);};
  await assert.rejects(()=>createDockerCaptureTools({}, {runner}),fails('explicit_docker_opt_in_required'));
  await assert.rejects(()=>createDockerCaptureTools({...options,expectedProjectRef:'another'}, {runner}),fails('project_binding_mismatch'));
  await assert.rejects(()=>createDockerCaptureTools({...options,dockerHost:'tcp://remote.example:2375'}, {runner}),fails('local_docker_engine_required'));
  assert.equal(calls,0);
});

test('Docker preflight uses cached immutable image, no network, mounts, ports or credential metadata',async()=>{
  const engine=mockedEngine(),tools=await createDockerCaptureTools({...options,preflight:true},{runner:engine.runner});
  try{
    assert.match(tools.runTool({tool:'pg_dump',args:['--version'],env:{}}),/^pg_dump \(PostgreSQL\) 17/);
    assert.throws(()=>tools.runTool({tool:'pg_dump',args:dumpArgs,env}),fails('preflight_capture_forbidden'));
    const run=engine.calls.find(call=>call.args[2]==='run');
    assert.ok(run.args.includes('--pull=never'));assert.ok(run.args.includes('--read-only'));assert.ok(run.args.includes('no-new-privileges=true'));
    assert.equal(run.args[run.args.indexOf('--network')+1],'none');assert.ok(run.args.includes(engine.image));
    assert.ok(!run.args.some(value=>['--publish','--volume','--mount','--env'].includes(value)));
    assert.ok(engine.calls.every(call=>!Object.keys(call.configuration.env).some(key=>key.startsWith('PG'))));
    assert.ok(engine.calls.every(call=>!call.args.join(' ').includes(password)));
  }finally{await tools.stop();await tools.stop();}
  assert.equal(engine.calls.filter(call=>call.args[2]==='container'&&call.args[3]==='rm').length,1);
});

test('Docker capture preserves TLS and secret environment; restore cannot receive credentials or connect',async()=>{
  const engine=mockedEngine(),tools=await createDockerCaptureTools(options,{runner:engine.runner});
  try{
    const bytes=tools.runTool({tool:'pg_dump',args:dumpArgs,env});assert.ok(Buffer.isBuffer(bytes));
    const dump=engine.calls.find(call=>call.args.includes('pg_dump'));
    assert.ok(dump.configuration.env.PGPASSWORD===password,'Secret supplied only through child environment');
    assert.equal(dump.configuration.env.PGSSLMODE,'verify-full');assert.equal(dump.configuration.env.PGSSLROOTCERT,'/tmp/momo-capture-ca.crt');
    assert.equal(dump.configuration.env.PGHOST,source.host);assert.ok(!dump.args.join(' ').includes(password));
    const certificate=engine.calls.find(call=>call.args.includes('umask 077; cat > /tmp/momo-capture-ca.crt'));
    assert.ok(certificate.configuration.input.equals(options.caCertificate));
    assert.ok(!Object.keys(certificate.configuration.env).some(key=>key.startsWith('PG')));
    const restore=['--data-only','--no-owner','--schema=auth','--file='+resolve(tmpdir(),'auth_data.sql'),archive];
    assert.throws(()=>tools.runTool({tool:'pg_restore',args:restore,env:{PGHOST:'unapproved'}}),fails('offline_restore_credentials_forbidden'));
    assert.throws(()=>tools.runTool({tool:'pg_restore',args:[...restore.slice(0,-1),'--dbname=postgres',archive],env:{}}),fails('offline_restore_only'));
    assert.throws(()=>tools.runTool({tool:'pg_dump',args:dumpArgs,env}),fails('unsupported_pg_dump_arguments'));
    assert.ok(Buffer.isBuffer(tools.runTool({tool:'pg_restore',args:restore,env:{}})));
    assert.deepEqual(tools.counts(),{pgDump:1,sqlExtractions:1});
    assert.ok(engine.calls.every(call=>!call.args.join(' ').includes(password)));
    assert.ok(!JSON.stringify(tools.metadata).includes(password));
  }finally{await tools.stop();}
});

test('changed container ownership denies execution and cleanup without deleting another container',async()=>{
  const engine=mockedEngine(),tools=await createDockerCaptureTools({...options,preflight:true},{runner:engine.runner});
  engine.setOwner('00000000-0000-0000-0000-000000000000');
  assert.throws(()=>tools.runTool({tool:'pg_restore',args:['--version'],env:{}}),fails('owned_capture_container_required'));
  await assert.rejects(()=>tools.stop(),fails('capture_cleanup_ownership_mismatch'));
  assert.equal(engine.calls.filter(call=>call.args[2]==='container'&&call.args[3]==='rm').length,0);
  engine.setOwner(engine.getOwner());await tools.stop();
});

test('production Docker backend cannot select a synthetic source network',async()=>{
  const engine=mockedEngine();
  await assert.rejects(()=>createDockerCaptureTools({...options,syntheticSource:{containerId:'c'.repeat(64),ownerId:'00000000-0000-0000-0000-000000000000'}},
    {runner:engine.runner}),fails('synthetic_network_forbidden_for_production'));
  assert.equal(engine.calls.filter(call=>call.args[2]==='run').length,0);
});

test('temporary CLI Docker dump enforces exact role, TLS and one archive without credential-bearing arguments',async()=>{
  const temporary=temporaryOptions(),engine=mockedEngine(),tools=await createDockerCaptureTools(temporary,{runner:engine.runner});
  const roleArgs=[...dumpArgs,'--role='+CLI_TEMPORARY_DUMP_ROLE],temporaryEnv={...env,PGUSER:CLI_TEMPORARY_LOGIN_ROLE};
  try{
    assert.equal(tools.metadata.network,'bridge');
    assert.throws(()=>tools.runTool({tool:'pg_dump',args:dumpArgs,env:temporaryEnv}),fails('unsupported_pg_dump_arguments'));
    assert.throws(()=>tools.runTool({tool:'pg_dump',args:[...dumpArgs,'--role=postgres'],env:temporaryEnv}),fails('unsupported_pg_dump_arguments'));
    assert.throws(()=>tools.runTool({tool:'pg_dump',args:roleArgs,env:{...temporaryEnv,PGSSLMODE:'disable'}}),fails('docker_source_environment_mismatch'));
    assert.ok(Buffer.isBuffer(tools.runTool({tool:'pg_dump',args:roleArgs,env:temporaryEnv})));
    const dump=engine.calls.find(call=>call.args.includes('pg_dump'));
    assert.ok(dump.args.includes('--role='+CLI_TEMPORARY_DUMP_ROLE));
    assert.equal(dump.configuration.env.PGSSLMODE,'verify-full');
    assert.equal(dump.configuration.env.PGUSER,CLI_TEMPORARY_LOGIN_ROLE);
    assert.equal(dump.configuration.env.PGSSLROOTCERT,'/tmp/momo-capture-ca.crt');
    assert.ok(engine.calls.every(call=>!call.args.join(' ').includes(password)));
    assert.ok(!JSON.stringify(tools.metadata).includes(password));
    // Offline extraction is intentionally independent of a credential's later expiry.
    temporary.cliRoleProof.issuedAt=new Date(Date.now()-301000).toISOString();
    temporary.cliRoleProof.expiresAt=new Date(Date.parse(temporary.cliRoleProof.issuedAt)+300000).toISOString();
    assert.ok(Buffer.isBuffer(tools.runTool({tool:'pg_restore',args:['--data-only','--no-owner','--schema=auth',
      '--file='+resolve(tmpdir(),'auth_data.sql'),archive],env:{}})));
    assert.deepEqual(tools.counts(),{pgDump:1,sqlExtractions:1});
  }finally{await tools.stop();}
});

test('temporary CLI proof is checked again before the live dump and forbids synthetic networks',async()=>{
  const temporary=temporaryOptions(),engine=mockedEngine(),tools=await createDockerCaptureTools(temporary,{runner:engine.runner});
  try{
    temporary.cliRoleProof.issuedAt=new Date(Date.now()-301000).toISOString();
    temporary.cliRoleProof.expiresAt=new Date(Date.parse(temporary.cliRoleProof.issuedAt)+300000).toISOString();
    assert.throws(()=>tools.runTool({tool:'pg_dump',args:[...dumpArgs,'--role='+CLI_TEMPORARY_DUMP_ROLE],
      env:{...env,PGUSER:CLI_TEMPORARY_LOGIN_ROLE}}),fails('cli_role_expired_or_insufficient_lifetime'));
    assert.equal(engine.calls.filter(call=>call.args.includes('pg_dump')).length,0);
  }finally{await tools.stop();}
  const networkOptions=temporaryOptions(),networkEngine=mockedEngine();
  await assert.rejects(()=>createDockerCaptureTools({...networkOptions,
    syntheticSource:{containerId:'c'.repeat(64),ownerId:'00000000-0000-0000-0000-000000000000'}},
    {runner:networkEngine.runner}),fails('synthetic_network_forbidden_for_production'));
  assert.equal(networkEngine.calls.filter(call=>call.args[2]==='run').length,0);
});
