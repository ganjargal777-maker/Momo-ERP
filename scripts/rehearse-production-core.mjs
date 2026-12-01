// Actual PG17, synthetic-only CORE release rehearsal. Never connects to a
// Supabase host, loads credentials, downloads an image, or runs a deployment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

export const CORE_BASELINE=Object.freeze([
  '202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql',
  '202609180003_user_invitation_provisioning.sql','202609180004_create_custom_role.sql',
  '202609180005_harden_user_role_visibility.sql','202609250001_role_management.sql',
]);
export const CORE_RELEASE=Object.freeze([
  '20261126133809_core_production_readiness.sql',
  '20261126142430_invitation_tenant_and_cleanup_guards.sql',
  '20261126150430_core_product_stock.sql',
  '20261126155806_dashboard_stock_by_product.sql',
  '20261126210330_core_delivery_export.sql',
  '20261127045507_harden_security_definer_execute.sql',
  '20261127051607_harden_public_auth_helper_execution.sql',
]);
const IMAGE='public.ecr.aws/supabase/postgres:17.6.1.166';
export async function rehearseProductionCore({dockerBin,reportPath}={}){
  assert.ok(path.isAbsolute(dockerBin??'')&&/^docker(?:\.exe)?$/iu.test(path.basename(dockerBin)));
  assert.ok(path.isAbsolute(reportPath??''));
  const root=path.resolve(import.meta.dirname,'..'),runId=randomUUID(),label='momo.core-go.local';
  const name='momo-core-go-'+runId,checks=[],report={schemaVersion:1,scope:'LOCAL_SYNTHETIC_CORE_ONLY_PG17',syntheticOnly:true,productionChanges:0,productionDataCopied:0,fullProductionAuthRestoreVerified:false,checks,migrations:[]};
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:SystemRoot|windir|PATH|TEMP|TMP|PATHEXT)$/iu.test(k)));
  const host=process.platform==='win32'?'npipe:////./pipe/dockerDesktopLinuxEngine':'unix:///var/run/docker.sock';
  const run=(args,{input,optional=false}={})=>{
    const r=spawnSync(dockerBin,['--host',host,...args],{input,env,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:16*1024*1024});
    if(!optional&&(r.error||r.status!==0)){
      const diagnostic=(r.stderr??'').match(/^ERROR:.*$/mu)?.[0]??'';
      throw Error('Owned local PG17 stage failed: '+args.slice(0,2).join(' ')+(diagnostic?' '+diagnostic.slice(0,250):''));
    }
    return r;
  };
  let id;
  const sql=(query,db='postgres',optional=false)=>run(['exec','-i',id,'psql','-X','-q','-t','-A','-h','/tmp','-U','postgres','-d',db,'-v','ON_ERROR_STOP=1'],{input:query,optional});
  const value=(q,db)=>sql(q,db).stdout.trim();
  const check=async(name,fn)=>{try{await fn();checks.push({name,status:'PASS'});console.log('PASS '+name);}catch(error){checks.push({name,status:'FAIL'});throw error;}};
  const source=file=>fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8');
  const catalog=db=>value(`select jsonb_build_object(
    'tables',(select jsonb_agg(x order by x) from(select n.nspname||'.'||c.relname||':'||c.relrowsecurity::text x from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in('public','momo_core_private') and c.relkind in('r','p'))q),
    'functions',(select jsonb_agg(x order by x) from(select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'') x from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in('public','momo_core_private'))q),
    'policies',(select jsonb_agg(x order by x) from(select schemaname||'.'||tablename||':'||policyname||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,'') x from pg_policies where schemaname='public')q));`,db);
  const fingerprint=db=>createHash('sha256').update(value("select coalesce(jsonb_agg(to_jsonb(u) order by id),'[]'::jsonb)::text from auth.users u;",db)).digest('hex');
  try{
    const imageId=run(['image','inspect','--format','{{.Id}}',IMAGE]).stdout.trim();assert.match(imageId,/^sha256:[a-f0-9]{64}$/u);
    const startup="set -eu\numask 077\ninitdb -D /tmp/core-data -U postgres --auth-local=trust --auth-host=reject --encoding=UTF8 --no-locale >/tmp/init.log 2>&1\nexec postgres -D /tmp/core-data -h '' -c unix_socket_directories=/tmp -c log_statement=none -c logging_collector=off";
    id=run(['run','--detach','--rm','--pull=never','--name',name,'--label',label+'='+runId,'--network','none','--user','postgres','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges=true','--tmpfs','/tmp:rw,nosuid,nodev,mode=1777,size=256m','--entrypoint','/bin/sh',imageId,'-c',startup]).stdout.trim();assert.match(id,/^[a-f0-9]{64}$/u);
    let ready=false;for(let n=0;n<60;n++){if(run(['exec',id,'pg_isready','-h','/tmp','-U','postgres'],{optional:true}).status===0){ready=true;break;}await new Promise(r=>setTimeout(r,250));}assert.ok(ready);
    assert.equal(value('show server_version_num;'),'170006');report.postgres={version:170006,image:IMAGE,imageId,network:'none',publishedPorts:[]};
    sql("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now()); create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$; grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon; create publication supabase_realtime;");
    await check('Reviewed six-file core baseline compiles without Phase2 Social tables or personal bootstrap seeds',()=>{
      for(const file of CORE_BASELINE)sql('begin;\n'+source(file)+'\ncommit;');
      assert.equal(value("select to_regclass('public.social_teams') is null;"),'t');
    });
    const org=randomUUID(),user=randomUUID();
    sql(`insert into public.organizations(id,name,slug)values('${org}','SYNTHETIC core GO','synthetic-${org}');insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at)values('${user}','synthetic-core-go@example.invalid','{"organization_id":"${org}"}',now());select public.provision_default_roles('${org}');insert into public.user_roles(user_id,role_id)select '${user}',id from public.roles where organization_id='${org}' and name='Admin';`);
    const before=catalog(),authBefore=fingerprint();
    run(['exec',id,'pg_dump','-h','/tmp','-U','postgres','--format=custom','--file=/tmp/core-before.dump','postgres']);
    await check('Seven pending core migrations roll back atomically without schema/grant/Auth drift',()=>{
      sql('begin;\n'+CORE_RELEASE.map(source).join('\n')+'\nrollback;');
      assert.equal(catalog(),before);assert.equal(fingerprint(),authBefore);
    });
    await check('Core-only release applies in order and leaves Social feature deployment separate',()=>{
      for(const file of CORE_RELEASE)sql('begin;\n'+source(file)+'\ncommit;');
      for(const file of [...CORE_BASELINE,...CORE_RELEASE])report.migrations.push({name:file,sha256:createHash('sha256').update(source(file)).digest('hex')});
      assert.equal(value("select to_regprocedure('public.core_create_order(jsonb)') is not null;"),'t');
      assert.equal(value("select to_regclass('public.social_teams') is null and to_regclass('public.feature_flags') is null;"),'t');
      assert.equal(fingerprint(),authBefore);
    });
    await check('Core permissions remain tenant-scoped; anonymous SECURITY DEFINER execution is denied',()=>{
      assert.equal(value("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'execute');"),'0');
      for(const table of ['user_roles','role_permissions']){
        const policies=value(`select coalesce(jsonb_agg(jsonb_build_object('qual',qual,'check',with_check)),'[]') from pg_policies where schemaname='public' and tablename='${table}' and cmd='ALL';`);
        assert.ok(policies.includes('current_organization_id'),table+' must have tenant-aware manage policies');
      }
      assert.notEqual(sql("set role anon;select public.has_permission('orders.create');",'postgres',true).status,0);
    });
    await check('Pre-release full synthetic database/Auth backup restores into a fresh rollback database',()=>{
      run(['exec',id,'createdb','-h','/tmp','-U','postgres','rollback_clone']);
      run(['exec',id,'pg_restore','-h','/tmp','-U','postgres','--exit-on-error','--dbname','rollback_clone','/tmp/core-before.dump']);
      assert.equal(catalog('rollback_clone'),before);assert.equal(fingerprint('rollback_clone'),authBefore);
      assert.equal(value('select count(*) from public.profiles;','rollback_clone'),'1');
    });
    report.status='PASS';
  }catch(error){report.status='FAIL';report.safeFailure=error.message.startsWith('Owned local')?error.message:'Local core assertion failed';console.error(report.safeFailure);}
  finally{
    report.cleanup={ownedContainerRemoved:false};
    if(id){const identity=run(['container','inspect','--format','{{.Id}}|{{index .Config.Labels "'+label+'"}}',id],{optional:true});
      if(identity.status===0&&identity.stdout.trim()===id+'|'+runId){run(['container','rm','--force','--volumes',id]);report.cleanup.ownedContainerRemoved=true;}}
    report.counts={pass:checks.filter(c=>c.status==='PASS').length,fail:checks.filter(c=>c.status==='FAIL').length};
    report.checkedAtUtc=new Date().toISOString();fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  }
  return report;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  try{const args=process.argv.slice(2);assert.equal(args.length,4);assert.equal(args[0],'--docker');assert.equal(args[2],'--report');const r=await rehearseProductionCore({dockerBin:args[1],reportPath:args[3]});console.log(JSON.stringify({status:r.status,counts:r.counts,cleanup:r.cleanup}));if(r.status!=='PASS'||!r.cleanup.ownedContainerRemoved)process.exitCode=1;}catch{console.error('Explicit local Docker and absolute report paths required.');process.exitCode=1;}
}
