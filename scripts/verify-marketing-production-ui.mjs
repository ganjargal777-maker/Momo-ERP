// Public static verification only. No Auth session, business data, provider or
// production mutations. Backup mode seals public assets before writing to disk.
import http from 'node:http';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { loadGitBaseline, validatePublicRuntime } from './agent-release-preflight.mjs';

const ROOT=resolve(import.meta.dirname,'..'),ORIGIN='https://erp.momoshop.mn';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const expect=(condition,code)=>{if(!condition)throw Object.assign(new Error(code),{safeCode:code});};
const git=(root,...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});

export function verifyMarketingPolicy(source){
  const window={};runInNewContext(source,{window},{timeout:1000});
  const create=window.MomoNavigationPolicy?.create;expect(typeof create==='function','navigation_policy_missing');
  for(const mode of ['full','ai-social']){
    const read=create({mode,can:code=>code==='marketing.read'});
    expect(read.allowed('marketing')&&!read.comingSoon('marketing')&&read.initial()==='marketing'&&read.initial('marketing')==='marketing','marketing_read_route_unavailable');
    for(const code of ['marketing.manage','social_inbox.read','products.read','periodic_reports.view','dashboard.view'])expect(!create({mode,employee:true,localMock:true,can:permission=>permission===code}).allowed('marketing'),'marketing_missing_read_permission_bypass');
  }
  const released=create({mode:'ai-social',can:()=>true});
  expect(['dashboard','leads','orders','delivery','products','warehouse','finance','reports','boost','settings','marketing'].every(view=>released.allowed(view)&&!released.comingSoon(view)&&released.initial(view)===view),'current_operational_navigation_regressed');
  expect(released.comingSoon('customers')&&!released.allowed('customers'),'customer_release_state_changed');
  expect(released.initial()==='ai-inbox','inbox_default_changed');
  const denied=create({mode:'ai-social',can:()=>false});expect(denied.initial()===null&&!denied.allowed('marketing'),'unheld_permission_granted');
  return {marketingReadRoute:true,missingReadDenied:true,currentDashboardLeadsPreserved:true,inboxDefaultPreserved:true};
}

export async function verifyMarketingService(modelSource,serviceSource){
  const window={};runInNewContext(modelSource,{window,Intl,Date},{timeout:1000});runInNewContext(serviceSource,{window,Intl,Date},{timeout:1000});
  const actor='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',product='33333333-3333-4333-8333-333333333333';
  let calls=0;const client={rpc:async()=>{calls++;throw Error('Unexpected synthetic transport');}};
  const rights=new Set(['marketing.read']),auth={client,profile:{id:actor,organizationId:'44444444-4444-4444-8444-444444444444'},can:code=>rights.has(code)};
  window.nexerpAuth=auth;const service=new window.MomoMarketingService(auth);
  const denied=async action=>{let code;try{await action();}catch(error){code=error.code;}expect(code==='42501','read_only_marketing_write_not_denied');};
  expect(service.canRead()&&!service.canManage(),'marketing_read_only_capability_invalid');
  await denied(()=>service.save(window.MomoMarketingModel.defaults(product,actor)));
  rights.add('marketing.manage');service.contextValue={can_manage:true,can_edit_all:false};
  expect(service.canManage(actor)&&!service.canManage(other),'supervisor_mutates_other_employee');
  await denied(()=>service.save(window.MomoMarketingModel.defaults(product,other)));
  rights.clear();await denied(()=>service.list());
  rights.add('marketing.read');window.nexerpAuth={...auth};await denied(()=>service.list());
  expect(calls===0,'permission_denial_reached_transport');
  return {readOnlyWriteDenied:true,otherEmployeeWriteDenied:true,changedIdentityDenied:true,localTransportCalls:0};
}

async function responseBytes(response){
  expect(response.status===200,'public_asset_http_not_200');
  const declared=Number(response.headers.get('content-length')||0);expect(declared<=4*1024*1024,'public_asset_too_large');
  const reader=response.body?.getReader();expect(reader,'public_asset_body_missing');const chunks=[];let size=0;
  try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.length;if(size>4*1024*1024){await reader.cancel();expect(false,'public_asset_too_large');}chunks.push(Buffer.from(value.value));}}finally{reader.releaseLock();}
  expect(size>0,'public_asset_empty');return Buffer.concat(chunks);
}

function protect(bytes,unprotect=false){
  expect(process.platform==='win32','windows_current_user_encryption_required');
  const operation=unprotect?'Unprotect':'Protect';
  const script="Add-Type -AssemblyName System.Security; $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $outputBytes=[Security.Cryptography.ProtectedData]::"+operation+"($inputBytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($outputBytes))";
  const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input:bytes.toString('base64'),encoding:'utf8',windowsHide:true,maxBuffer:48*1024*1024,stdio:['pipe','pipe','pipe']});
  return Buffer.from(output.trim(),'base64');
}

function secureDirectory(directory){
  expect(!existsSync(directory),'backup_directory_already_exists');mkdirSync(directory,{recursive:true});
  execFileSync('icacls.exe',[directory,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});
  const script="$data=ConvertFrom-Json ([Console]::In.ReadToEnd());$a=[IO.Directory]::GetAccessControl($data.path);$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if(-not $a.AreAccessRulesProtected){throw 'ACL inheritance enabled'};foreach($r in $a.Access){if($r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){throw 'Unexpected principal'}};[Console]::Out.Write('owner-only')";
  const verified=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({path:directory}),encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']});expect(verified==='owner-only','backup_acl_not_owner_only');
}

async function restoredHttp(files){
  const table=new Map(files.map(entry=>['/'+entry.file,entry]));table.set('/',table.get('/index.html'));
  const server=http.createServer((request,response)=>{const entry=table.get(request.url);if(request.method!=='GET'||!entry){response.writeHead(404);response.end();return;}response.writeHead(200,{'Content-Type':'application/octet-stream'});response.end(Buffer.from(entry.body,'base64'));});
  server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  try{for(const entry of files){const response=await fetch(origin+(entry.file==='index.html'?'/':'/'+entry.file),{signal:AbortSignal.timeout(5000)});expect(digest(await responseBytes(response))===entry.sha256,'restored_public_http_hash_mismatch');}expect((await fetch(origin+'/products.json')).status===404&&(await fetch(origin+'/.env')).status===404,'restored_private_path_exposed');return{status:'PASS',restoredPublicFiles:files.length,bind:'127.0.0.1',plaintextFilesWritten:0};}finally{await new Promise(done=>server.close(done));}
}

export async function runMarketingProductionUi({execute=false,expectedCommit,mode='verify',rootDirectory=ROOT,reportPath,backupDirectory,fetchFn=fetch}={}){
  if(!execute)return{status:'SKIPPED',reason:'explicit_execution_required',networkRequests:0,productionWrites:0};
  expect(/^[a-f0-9]{40}$/u.test(expectedCommit??''),'exact_reviewed_commit_required');expect(['verify','backup'].includes(mode),'unknown_mode');
  const root=resolve(rootDirectory),targetReport=reportPath??join(root,'docs/evidence/marketing-production-'+(mode==='backup'?'ui-backup':'ui')+'.json');
  const report={schemaVersion:1,status:'FAIL',scope:mode==='backup'?'PUBLIC_FRONTEND_ENCRYPTED_BACKUP_AND_RESTORE':'READ_ONLY_PUBLIC_PRODUCTION_STATIC',origin:ORIGIN,expectedCommit,startedAt:new Date().toISOString(),networkRequests:0,productionWrites:0,databaseRequests:0,authRequests:0,providerRequests:0,files:[],checks:[],limitations:['Static files and local synthetic permission checks only; no employee login or authenticated production acceptance.','Exact static correspondence does not identify documentation-only deployment commits or replace Vercel deployment metadata.']};
  const check=(name,details={})=>report.checks.push({name,status:'PASS',...details});
  try{
    const baseline=loadGitBaseline(root,expectedCommit),bodies=new Map();
    check('reviewed_commit_dynamic_public_allowlist',{publicFiles:baseline.length});
    for(const entry of baseline){report.networkRequests++;const response=await fetchFn(ORIGIN+(entry.file==='index.html'?'/':'/'+entry.file),{method:'GET',redirect:'error',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(20000)});const bytes=await responseBytes(response);if(entry.file==='runtime-config.js')report.runtime=validatePublicRuntime(bytes);else expect(digest(bytes)===entry.sha256,'public_blob_mismatch_'+entry.file.replace(/[^a-z0-9]/giu,'_'));bodies.set(entry.file,bytes);report.files.push({file:entry.file,bytes:bytes.length,sha256:digest(bytes),verification:entry.file==='runtime-config.js'?'validated_public_runtime':'exact_reviewed_git_blob'});}
    check('every_public_asset_matches_reviewed_commit',{publicFiles:baseline.length,gitBlobs:baseline.length-1});
    if(mode==='backup'){
      const runId=randomUUID(),directory=resolve(backupDirectory??join(root,'..','artifacts','marketing-release','frontend-backup',runId));secureDirectory(directory);
      const envelope={schemaVersion:1,runId,baselineCommit:expectedCommit,origin:ORIGIN,createdAt:new Date().toISOString(),runtime:report.runtime,files:report.files.map(entry=>({...entry,body:bodies.get(entry.file).toString('base64')}))};
      const plaintext=Buffer.from(JSON.stringify(envelope)),cipher=protect(plaintext),cipherPath=join(directory,'frontend-snapshot.dpapi');writeFileSync(cipherPath,cipher,{flag:'wx'});
      const restored=JSON.parse(protect(readFileSync(cipherPath),true).toString('utf8'));expect(restored.baselineCommit===expectedCommit&&restored.runId===runId&&restored.files.length===baseline.length,'encrypted_snapshot_identity_mismatch');
      for(const entry of restored.files){const known=report.files.find(file=>file.file===entry.file);expect(known&&entry.sha256===known.sha256&&digest(Buffer.from(entry.body,'base64'))===known.sha256,'encrypted_snapshot_restore_hash_mismatch');}
      validatePublicRuntime(Buffer.from(restored.files.find(entry=>entry.file==='runtime-config.js').body,'base64'));
      report.restore=await restoredHttp(restored.files);report.snapshot={directory,cipherFile:cipherPath,cipherSha256:digest(cipher),plaintextSha256:digest(plaintext),encryption:'Windows DPAPI CurrentUser',acl:'owner-only',plaintextFilesWritten:0};check('owner_only_encrypted_snapshot_and_isolated_restore',report.restore);
    }else{
      for(const name of ['marketing-model.js','marketing-service.js','marketing-ui.js','marketing-report.js','marketing.css'])expect(bodies.has(name),'marketing_public_asset_missing');
      const html=bodies.get('index.html').toString('utf8');for(const marker of ['data-view="marketing"','id="view-marketing"','id="marketing-root"'])expect(html.includes(marker),'marketing_menu_markup_missing');
      for(const script of ['marketing-model.js','marketing-service.js','marketing-ui.js','marketing-report.js'])expect(html.indexOf('src="'+script+'"')>=0&&html.indexOf('src="'+script+'"')<html.indexOf('src="auth.js"'),'marketing_asset_auth_load_order_invalid');
      expect(bodies.has('order-request-recovery.js')&&bodies.has('report-insights-core.js')&&bodies.has('report-insights.js'),'latest_main_assets_not_preserved');
      check('marketing_assets_and_latest_main_modules_present');check('downloaded_policy_permission_paths',verifyMarketingPolicy(bodies.get('navigation-policy.js').toString('utf8')));check('downloaded_service_read_only_and_ownership_guards',await verifyMarketingService(bodies.get('marketing-model.js').toString('utf8'),bodies.get('marketing-service.js').toString('utf8')));
      expect(bodies.get('marketing-ui.js').toString('utf8').includes('marketing-performance-assignee')&&bodies.get('marketing-report.js').toString('utf8').includes('marketing_content'),'marketing_scope_or_report_link_missing');
      report.networkRequests++;const response=await fetchFn(ORIGIN+'/products.json',{method:'GET',redirect:'manual',signal:AbortSignal.timeout(20000)});await response.body?.cancel();expect(response.status===404,'legacy_catalog_published');check('legacy_catalog_not_published',{statusCode:response.status,bodyCaptured:false});
    }
    report.status='PASS';
  }catch(error){report.safeError=error.safeCode||'public_read_or_local_validation_failed';report.checks.push({name:'production_static_verification',status:'FAIL',code:report.safeError});}
  report.finishedAt=new Date().toISOString();mkdirSync(dirname(targetReport),{recursive:true});writeFileSync(targetReport,JSON.stringify(report,null,2)+'\n');return report;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2),value=name=>args.find(arg=>arg.startsWith(name+'='))?.slice(name.length+1);
  const result=await runMarketingProductionUi({execute:args.includes('--execute'),expectedCommit:value('--expected-commit'),mode:value('--mode')??'verify',reportPath:value('--report-path'),backupDirectory:value('--backup-directory')});console.log(JSON.stringify(result,null,2));if(result.status==='FAIL')process.exitCode=1;
}
