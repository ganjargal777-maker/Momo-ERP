// Contract tests for the browser adapter with a mocked authenticated SDK.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {resolveRuntimeConfig} from '../scripts/build-runtime-config.mjs';
const script=readFileSync(new URL('../dist/social-service.js',import.meta.url),'utf8');
const sandbox='https://mmvmvweitrhlgqtjadaz.supabase.co';
const page=randomUUID(),cid=randomUUID(),rid=randomUUID();
function fixture({enabled=true,url=sandbox,respond}={}){
  const calls=[],window={__NEXERP_CONFIG__:{phase9Messaging:enabled}};
  runInNewContext(script,{window,URL,crypto:{randomUUID},setTimeout,clearTimeout});
  const client={supabaseUrl:url,functions:{invoke:async(name,options)=>{calls.push({name,...structuredClone(options)});return respond?respond(name,options):{data:{ok:true,binding:{erpPageId:page,pageId:'123456789001'},data:{items:[],reply:{id:rid,version:2,state:'draft'},conversation:{id:cid}}},error:null};}}};
  return {service:new window.MomoSocialService({client,profile:{organizationId:randomUUID(),id:randomUUID()}}),calls};
}
test('Phase9 frontend feature is false by default and cannot target production',()=>{
  const env={VITE_SUPABASE_URL:sandbox,VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic_public_12345'};
  assert.equal(resolveRuntimeConfig(env).phase9Messaging,undefined);
  assert.equal(resolveRuntimeConfig({...env,MOMO_PHASE9_MESSAGING_ENABLED:'true'}).phase9Messaging,true);
  assert.throws(()=>resolveRuntimeConfig({...env,VITE_SUPABASE_URL:'https://lxjkkqypiwnnrjmnpick.supabase.co',MOMO_PHASE9_MESSAGING_ENABLED:'true'}),/isolated/);
  assert.throws(()=>resolveRuntimeConfig({...env,MOMO_PHASE9_MESSAGING_ENABLED:'yes'}),/true or false/);
});
test('Legacy adapter stays selected until explicit Phase9 flag',async()=>{
  const f=fixture({enabled:false});await f.service.invokeSocial({pageId:page,action:'list'});assert.equal(f.calls[0].name,'social-integration');
});
test('Page-scoped list/history use the authenticated SDK without subject or private credential',async()=>{
  const f=fixture();await f.service.invokeSocial({pageId:page,resource:'messenger',action:'list',filters:{limit:10,channel:'comment'}});
  const request=f.calls[0];assert.equal(request.name,'social-integration-phase9');assert.equal(request.body.pageId,page);assert.equal(request.body.operation,'list');
  assert.equal(request.body.args.channel,'messenger');assert.equal(request.headers,undefined);assert.equal(request.body.subjectId,undefined);
  await f.service.invokeSocial({pageId:page,resource:'comment',action:'history',id:cid,filters:{conversationId:'forbidden-override',limit:10}});
  assert.equal(f.calls[1].body.args.conversationId,cid);
});
test('Review flow preserves CAS and reuses operation ID only for identical retries',async()=>{
  const f=fixture(),base={pageId:page,resource:'messenger'};
  const input={...base,action:'edit',reply:{id:rid,version:1,text:'SYNTHETIC corrected draft'}};
  await f.service.invokeSocial(input);await f.service.invokeSocial(input);
  assert.equal(f.calls[0].body.args.operationId,f.calls[1].body.args.operationId);assert.equal(f.calls[0].body.args.expectedVersion,1);
  await f.service.invokeSocial({...input,reply:{...input.reply,version:2}});assert.notEqual(f.calls[0].body.args.operationId,f.calls[2].body.args.operationId);
  await f.service.invokeSocial({...base,action:'approve',reply:{id:rid,version:2}});assert.equal(f.calls[3].body.operation,'approve');
  await assert.rejects(f.service.invokeSocial({...base,action:'send',reply:{id:rid,version:2}}),{code:'send_disabled'});assert.equal(f.calls.length,4);
});
test('Wrong project, mismatched Page response and structured revoked-session failure fail closed',async()=>{
  const wrong=fixture({url:'https://lxjkkqypiwnnrjmnpick.supabase.co'});await assert.rejects(wrong.service.invokeSocial({pageId:page,resource:'messenger',action:'list'}));assert.equal(wrong.calls.length,0);
  const mismatch=fixture({respond:()=>({data:{ok:true,binding:{erpPageId:randomUUID()},data:{}},error:null})});await assert.rejects(mismatch.service.invokeSocial({pageId:page,resource:'messenger',action:'list'}));
  const revoked=fixture({respond:()=>({data:{ok:false,error:{code:'session_revoked',outcomeUnknown:false}},error:{context:new Response('{}',{status:403})}})});
  await assert.rejects(revoked.service.invokeSocial({pageId:page,resource:'messenger',action:'list'}));
});
test('A new incoming basis gets a new suggestion operation while an identical retry keeps its operation ID',async()=>{
  const f=fixture(),basis=randomUUID(),input={pageId:page,resource:'messenger',action:'suggest',id:cid,basisId:basis};
  await f.service.invokeSocial(input);await f.service.invokeSocial(input);await f.service.invokeSocial({...input,basisId:randomUUID()});
  assert.equal(f.calls[0].body.args.basisId,basis);assert.equal(f.calls[0].body.args.operationId,f.calls[1].body.args.operationId);assert.notEqual(f.calls[0].body.args.operationId,f.calls[2].body.args.operationId);
});
