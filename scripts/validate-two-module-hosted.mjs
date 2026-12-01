// Read-only acceptance against the existing synthetic Supabase sandbox only.
// Password sign-in creates ordinary Auth sessions; no data fixture, draft,
// approval, queue, migration, configuration, Meta or provider mutation is used.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';

const REF='mmvmvweitrhlgqtjadaz', ORIGIN='https://'+REF+'.supabase.co';
const SUFFIXES=['primary','backup','reader','foreign'];
const READ_ROUTES=new Set(['/auth/v1/token?grant_type=password','/auth/v1/user','/auth/v1/logout?scope=local',
  '/rest/v1/rpc/list_social_page_registry','/rest/v1/rpc/can_access_social_page',
  '/functions/v1/social-integration-phase9','/functions/v1/social-integration']);
const safeCode=value=>typeof value==='string'&&/^[a-z0-9_.-]{1,80}$/iu.test(value)?value:'unavailable';
function expect(condition,code){if(!condition)throw Object.assign(new Error('Hosted check failed'),{safeCode:code});}
const decode=value=>{try{return JSON.parse(Buffer.from(value.split('.')[1],'base64url').toString('utf8'));}catch{return{};}};

export async function runTwoModuleHosted({privateDirectory,reportPath,execute=false}={}){
  if(!execute)return{status:'SKIPPED',reason:'explicit_execution_required',networkRequests:0};
  expect(isAbsolute(privateDirectory??'')&&isAbsolute(reportPath??''),'absolute_paths_required');
  const state=JSON.parse(await readFile(join(privateDirectory,'phase9-private.json'),'utf8'));
  expect(state.projectRef===REF,'sandbox_binding_mismatch');
  const keys=JSON.parse(await readFile(join(privateDirectory,'sandbox-keys.json'),'utf8'));
  const anon=keys.find(key=>key.type==='legacy'&&key.name==='anon')?.api_key;
  const anonClaims=decode(anon??'');
  expect(anonClaims.ref===REF&&anonClaims.role==='anon','public_key_binding_mismatch');
  const actors=Object.fromEntries(state.actors.map(actor=>[actor.suffix,actor]));
  expect(SUFFIXES.every(s=>actors[s]?.email?.includes('@example.invalid')&&actors[s]?.id),'synthetic_actors_required');
  const pages=Object.fromEntries(['A','B','C'].map(s=>[s,state.principals.find(p=>p.id==='phase9-'+s&&!p.restoreOnly)]));
  expect(Object.entries(pages).every(([s,p])=>p?.pageId==='12345678900'+({A:1,B:2,C:3}[s])),'synthetic_pages_required');
  const report={schemaVersion:1,scope:'HOSTED_READ_ONLY_AUTH_RLS_PAGE_AND_EXISTING_INBOX',projectRef:REF,
    startedAt:new Date().toISOString(),checks:[],networkRequests:0,productionRequests:0,productionWrites:0,
    realMetaSends:0,fixtureMutations:0,credentialSource:'owner-only local synthetic sandbox files',
    authentication:'public anon key plus current individual employee JWT; service role not used',
    releaseSelectedAdapter:'phase9',selectedAdapterStatus:'NOT_RUN',
    notes:['Ordinary password sign-in/logout affects only the dedicated synthetic Auth sessions.',
      'Read endpoints may append their normal server-side security audit records.',
      'No suggest/edit/approve/send/enqueue/worker/configuration endpoint is invoked.',
      'This is HTTP integration evidence, independent of localhost browser mock UI evidence.',
      'The current frontend service executes in a VM with a thin SDK invoke transport over actual HTTPS/JWT; UI DOM is not claimed.',
      'The optional unconfigured generic-v1 adapter is outside the selected Phase9 release contract.'],blockers:[]};
  const tokens={};
  async function request(route,{actor,body,method=body===undefined?'GET':'POST',jwt,anonymous=false}={}){
    expect(READ_ROUTES.has(route)||/^\/rest\/v1\/(?:profiles|facebook_pages|feature_flags)\?/u.test(route),'route_not_allowed');
    if(route==='/functions/v1/social-integration-phase9')expect(['list','conversation','messages','settings','status'].includes(body?.operation),'mutation_forbidden');
    if(route==='/functions/v1/social-integration')expect(['capabilities','list','detail'].includes(body?.action),'mutation_forbidden');
    const headers={apikey:anon};if(body!==undefined)headers['Content-Type']='application/json';
    // The prior Phase7 hosted manifest confirms this exact sandbox UI Origin;
    // use it without changing hosted CORS/environment or assuming production.
    if(route==='/functions/v1/social-integration')headers.Origin='https://momo-erp-social-sandbox.onrender.com';
    if(!anonymous)headers.Authorization='Bearer '+(jwt??tokens[actor]??anon);
    report.networkRequests++;
    const response=await fetch(ORIGIN+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000),redirect:'error'});
    const text=await response.text();expect(text.length<1024*1024,'oversized_response');
    let data;try{data=JSON.parse(text);}catch{data=null;}
    return{status:response.status,data,code:safeCode(data?.error?.code??data?.code)};
  }
  async function check(name,fn,{optional=false}={}){
    try{const details=await fn();report.checks.push({name,status:'PASS',requiredForSelectedAdapter:!optional,...(details?{details}:{})});}
    catch(error){const reason=safeCode(error.safeCode??(error.name==='TimeoutError'?'transport_timeout':'transport_or_assertion_failed'));
      report.checks.push({name,status:optional?'BLOCKED':'FAIL',requiredForSelectedAdapter:!optional,reason});if(optional)report.blockers.push({name,reason,requiredForSelectedAdapter:false});}
  }
  function good(response){expect(response.status===200,'http_'+response.status+'_'+response.code);expect(response.data?.ok===true,'edge_envelope_invalid');return response.data.data;}
  const edge=(actor,page,operation,args={})=>request('/functions/v1/social-integration-phase9',{actor,body:{pageId:page.erpPageId,operation,args}});
  let primaryList,registry;
  try{
    for(const suffix of SUFFIXES)await check('Hosted individual JWT and active organization: '+suffix,async()=>{
      const actor=actors[suffix],login=await request('/auth/v1/token?grant_type=password',{anonymous:true,body:{email:actor.email,password:actor.password}});
      expect(login.status===200&&typeof login.data?.access_token==='string','synthetic_login_failed');tokens[suffix]=login.data.access_token;
      const claims=decode(tokens[suffix]);expect(claims.iss===ORIGIN+'/auth/v1'&&claims.role==='authenticated'&&claims.sub===actor.id,'employee_jwt_binding_mismatch');
      const user=await request('/auth/v1/user',{actor:suffix});expect(user.status===200&&user.data?.id===actor.id,'get_user_failed');
      const profile=await request('/rest/v1/profiles?select=id,organization_id,status&id=eq.'+actor.id,{actor:suffix});
      expect(profile.status===200&&profile.data?.length===1&&profile.data[0].organization_id===actor.organizationId&&profile.data[0].status==='active','active_profile_organization_mismatch');
      return{getUser:200,profile:200,individualJwt:true};
    });
    await check('Organization-scoped safe Page registry RPC',async()=>{
      for(const suffix of SUFFIXES){expect(tokens[suffix],'actor_login_unavailable');const r=await request('/rest/v1/rpc/list_social_page_registry',{actor:suffix,body:{}});
        expect(r.status===200&&Array.isArray(r.data),'registry_failed');expect(r.data.every(row=>row.organization_id===actors[suffix].organizationId&&!Object.hasOwn(row,'credential_reference')&&!Object.hasOwn(row,'settings')),'registry_scope_or_sensitive_columns');
        if(suffix==='primary'){registry=r.data;expect(registry.some(row=>row.id===pages.A.erpPageId),'primary_page_missing');}
      }return{actors:4,safeColumns:true};
    });
    await check('Current UI/read/draft feature flags stay organization-scoped with send disabled',async()=>{
      const r=await request('/rest/v1/feature_flags?select=organization_id,key,enabled&organization_id=eq.'+actors.primary.organizationId,{actor:'primary'});
      expect(r.status===200&&Array.isArray(r.data)&&r.data.length>=5,'flags_unavailable');expect(r.data.every(row=>row.organization_id===actors.primary.organizationId),'flag_organization_leak');
      const flags=Object.fromEntries(r.data.map(row=>[row.key,row.enabled]));
      for(const key of ['momo_ai_ui','social_inbox_ui','social_inbox_read','social_inbox_ai_draft'])expect(flags[key]===true,'required_ui_draft_flag_disabled');
      expect(flags.social_inbox_reply_send===false&&flags.social_inbox_order_create!==true,'send_or_order_flag_enabled');
      return{ui:true,inboxRead:true,draft:true,send:false,orderCreate:false,orderCreateFlagPresent:Object.hasOwn(flags,'social_inbox_order_create'),missingFlagsDefaultDeny:true};
    });
    await check('Anonymous table and Page-registry access is denied',async()=>{
      const table=await request('/rest/v1/profiles?select=id',{anonymous:true});expect([401,403].includes(table.status)||(table.status===200&&Array.isArray(table.data)&&table.data.length===0),'anonymous_profile_leak');
      const rpc=await request('/rest/v1/rpc/list_social_page_registry',{anonymous:true,body:{}});expect([401,403].includes(rpc.status)||(rpc.status===200&&Array.isArray(rpc.data)&&rpc.data.length===0),'anonymous_registry_leak');
      const edgeResult=await request('/functions/v1/social-integration-phase9',{anonymous:true,body:{pageId:pages.A.erpPageId,operation:'list',args:{}}});expect([401,403].includes(edgeResult.status),'anonymous_edge_allowed');
      return{tableStatus:table.status,registryStatus:rpc.status,edgeStatus:edgeResult.status};
    });
    await check('Cross-organization profile and Page data remain invisible',async()=>{
      const profiles=await request('/rest/v1/profiles?select=id&organization_id=eq.'+actors.foreign.organizationId,{actor:'primary'});
      expect(profiles.status===200&&profiles.data?.length===0,'foreign_profiles_visible');
      const page=await request('/rest/v1/facebook_pages?select=id&id=eq.'+pages.B.erpPageId,{actor:'primary'});
      expect(page.status===200&&page.data?.length===0,'foreign_page_visible');return{foreignProfileRows:0,foreignPageRows:0};
    });
    await check('Primary/backup team and explicit Page read-only rights',async()=>{
      for(const [actor,page,action,expected]of [['primary','A','read',true],['primary','C','read',true],['backup','A','read',true],['backup','C','read',false],['reader','A','read',true],['reader','A','reply',false],['foreign','B','read',true],['foreign','A','read',false]]){
        const r=await request('/rest/v1/rpc/can_access_social_page',{actor,body:{target_page:pages[page].erpPageId,required_action:action}});
        expect(r.status===200&&r.data===expected,'page_rights_'+actor+'_'+page+'_'+action);
      }return{decisions:8};
    });
    for(const [actor,page]of [['primary','A'],['primary','C'],['backup','A'],['reader','A'],['foreign','B']])await check('Actual hosted Inbox list preserves Page binding: '+actor+'/'+page,async()=>{
      const r=await edge(actor,pages[page],'list',{limit:5});const data=good(r);
      expect(r.data.binding?.erpPageId===pages[page].erpPageId&&r.data.binding?.organizationId===pages[page].organizationId&&r.data.binding?.pageId===pages[page].pageId,'edge_binding_mismatch');
      expect(Array.isArray(data.items)&&data.items.every(row=>row.pageId===pages[page].pageId),'inbox_page_leak');if(actor==='primary'&&page==='A')primaryList=data.items;
      return{httpStatus:200,itemCount:data.items.length};
    });
    await check('Hosted Edge rejects unauthorized other-team and other-organization Page reads',async()=>{
      const otherTeam=await edge('backup',pages.C,'list');expect(otherTeam.status===403,'other_team_allowed');
      const otherOrg=await edge('foreign',pages.A,'list');expect(otherOrg.status===403,'other_organization_allowed');return{otherTeam:403,otherOrganization:403};
    });
    if(primaryList?.length)await check('Actual hosted existing conversation detail and message history',async()=>{
      const id=primaryList[0].id;const detail=good(await edge('primary',pages.A,'conversation',{conversationId:id}));
      expect(detail.conversation?.id===id&&detail.conversation.pageId===pages.A.pageId,'conversation_binding_mismatch');
      const history=good(await edge('primary',pages.A,'messages',{conversationId:id,limit:5}));expect(Array.isArray(history.items),'history_not_array');
      return{detailStatus:200,historyStatus:200,messageCount:history.items.length};
    });else{report.checks.push({name:'Actual hosted existing conversation detail and message history',status:'BLOCKED',reason:'no_existing_synthetic_conversation'});report.blockers.push({name:'detail',reason:'no_existing_synthetic_conversation'});}
    await check('Hosted Page settings retain automatic Messenger/comment sending disabled',async()=>{
      const data=good(await edge('primary',pages.A,'settings'));expect(data.autoSendMessenger===false&&data.autoSendComments===false,'automatic_sending_enabled');return{autoSendMessenger:false,autoSendComments:false};
    });
    await check('Actual current frontend Phase9 adapter maps read actions over hosted employee JWT',async()=>{
      const source=await readFile(resolve(import.meta.dirname,'../dist/social-service.js'),'utf8');
      expect(source.includes('invokePhase9'),'current_frontend_phase9_adapter_missing');
      report.frontendServiceSha256=createHash('sha256').update(source).digest('hex');
      const invoked=[];
      const clientFor=actor=>({supabaseUrl:ORIGIN,functions:{async invoke(name,options){
        expect(name==='social-integration-phase9','frontend_selected_wrong_function');
        expect(['list','conversation','messages','settings','status'].includes(options.body?.operation),'frontend_mutation_forbidden');
        invoked.push({actor,operation:options.body.operation});
        const response=await request('/functions/v1/social-integration-phase9',{actor,body:options.body});
        return{data:response.data,error:response.status===200?null:{context:new Response(JSON.stringify(response.data),{status:response.status})}};
      }}});
      const window={__NEXERP_CONFIG__:{url:ORIGIN,uiMode:'ai-social',phase9Messaging:true}};
      runInNewContext(source,{window,URL,crypto:{randomUUID},setTimeout});
      const makeService=actor=>new window.MomoSocialService({profile:{id:actors[actor].id,organizationId:actors[actor].organizationId},client:clientFor(actor),can:()=>true});
      const service=makeService('primary'), common={pageId:pages.A.erpPageId,resource:'messenger'};
      const caps=await service.invokeSocial({...common,action:'capabilities'});
      expect(caps.ok===true&&caps.data.sending===false&&caps.data.commentSending===false&&caps.data.reviewOnly===true&&caps.data.sandbox===true,'frontend_capabilities_invalid');
      const list=await service.invokeSocial({...common,action:'list',filters:{limit:5}});
      expect(list.ok===true&&list.meta.pageId===pages.A.erpPageId&&Array.isArray(list.data.items)&&list.data.items.length>0,'frontend_list_invalid');
      const id=list.data.items[0].id;
      const detail=await service.invokeSocial({...common,action:'detail',id});
      expect(detail.data.id===id&&detail.data.pageId===pages.A.pageId,'frontend_detail_invalid');
      const history=await service.invokeSocial({...common,action:'history',id,filters:{limit:5}});
      expect(Array.isArray(history.data.items),'frontend_history_invalid');
      const settings=await service.invokeSocial({...common,action:'settings'});
      expect(settings.data.autoSendMessenger===false&&settings.data.autoSendComments===false,'frontend_send_configuration_invalid');
      const baselineRequests=report.networkRequests,baselineInvokes=invoked.length;
      let denied=false;
      try{await service.invokeSocial({...common,action:'send',reply:{id:'11111111-1111-4111-8111-111111111111',version:1}});}catch(error){denied=error.code==='send_disabled';}
      expect(denied&&report.networkRequests===baselineRequests&&invoked.length===baselineInvokes,'frontend_send_reached_network');
      const session=new window.MomoSocialInboxSession({invoke:body=>service.invokeSocial(body),storage:{getItem:()=>null,setItem(){}},randomUUID});
      session.selectPage(pages.A.erpPageId);denied=false;
      try{await session.sendReply({id:'11111111-1111-4111-8111-111111111111',version:1,state:'approved'});}catch(error){denied=error.code==='send_disabled';}
      expect(denied&&report.networkRequests===baselineRequests&&invoked.length===baselineInvokes,'frontend_session_send_reached_network');
      let crossPageDenied=false;
      try{await makeService('backup').invokeSocial({pageId:pages.C.erpPageId,resource:'messenger',action:'list'});}catch(error){crossPageDenied=error.status===403;}
      expect(crossPageDenied,'frontend_other_team_read_allowed');
      report.selectedAdapterStatus='PASS';
      return{adapter:'phase9',source:'current dist/social-service.js',actualHostedReadActions:['capabilities','list','detail','history','settings'],readHttpRequests:5,crossPageDenied:true,sendGuardNetworkRequests:0,sessionSendGuardNetworkRequests:0};
    });
    report.checks.push({name:'Phase9 capabilities endpoint',status:'SKIPPED',reason:'not_in_actual_contract_settings_checked_instead'});
    await check('Legacy UI social-integration read-only capabilities/list mapping',async()=>{
      expect(registry?.some(p=>p.id===pages.A.erpPageId),'registry_mapping_unavailable');
      const capability=await request('/functions/v1/social-integration',{actor:'primary',body:{action:'capabilities',pageId:pages.A.erpPageId,resource:'messenger'}});
      expect(capability.status===200&&capability.data?.ok===true,'legacy_capabilities_'+capability.status+'_'+capability.code);
      const caps=capability.data.data;expect(caps.sending===false&&caps.commentSending===false,'legacy_send_not_disabled');
      const list=await request('/functions/v1/social-integration',{actor:'primary',body:{action:'list',pageId:pages.A.erpPageId,resource:'messenger',filters:{limit:5}}});
      expect(list.status===200&&list.data?.ok===true&&Array.isArray(list.data.data?.items),'legacy_list_'+list.status+'_'+list.code);
      return{capabilities:200,list:200,mode:safeCode(capability.data.meta?.mode??caps.mode),sending:false,commentSending:false,itemCount:list.data.data.items.length};
    },{optional:true});
  }finally{
    for(const suffix of Object.keys(tokens))await check('Close only this synthetic acceptance Auth session: '+suffix,async()=>{
      const r=await request('/auth/v1/logout?scope=local',{actor:suffix,method:'POST'});expect(r.status===204,'synthetic_logout_failed');return{status:204};
    });
    report.finishedAt=new Date().toISOString();report.counts=Object.fromEntries(['PASS','FAIL','SKIPPED','BLOCKED'].map(s=>[s.toLowerCase(),report.checks.filter(c=>c.status===s).length]));
    if(report.checks.some(check=>check.requiredForSelectedAdapter!==false&&check.status==='FAIL'))report.selectedAdapterStatus='FAIL';
    report.status=report.counts.fail?'FAIL':report.counts.blocked?'PARTIAL':'PASS';
    await mkdir(dirname(reportPath),{recursive:true});await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
  }
  return{status:report.status,counts:report.counts,networkRequests:report.networkRequests,reportPath};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{const args=process.argv.slice(2),opts={execute:args.includes('--execute')};for(const [flag,key]of [['--private-directory','privateDirectory'],['--report','reportPath']]){const i=args.indexOf(flag);if(i>=0)opts[key]=args[i+1];}const result=await runTwoModuleHosted(opts);console.log(JSON.stringify(result));if(result.status==='FAIL')process.exitCode=1;}
  catch{console.error('Read-only hosted check configuration/transport failed; no credentials logged.');process.exitCode=1;}
}
