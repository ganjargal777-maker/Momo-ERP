import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
const code = readFileSync(new URL('../dist/agent-service.js', import.meta.url), 'utf8');
const org='11111111-1111-4111-8111-111111111111',page='22222222-2222-4222-8222-222222222222',user='33333333-3333-4333-8333-333333333333';
const plain=value=>JSON.parse(JSON.stringify(value));
function setup({canWrite=true,invoke,profileActive=true}={}) {
  const window={};runInNewContext(code,{window,crypto:webcrypto,URL,TextEncoder,Date});
  const requests=[],tableReads=[];
  const client={from(table){
    assert.ok(['profiles','facebook_pages'].includes(table),'knowledge must use authenticated Edge API');tableReads.push(table);
    const result={data:table==='profiles'?(profileActive?{id:user,organization_id:org,status:'active'}:null):[{id:page,name:'Синтетик Page',external_page_id:'12345'}]};
    const query={select(){return query},eq(){return query},order(){return Promise.resolve(result)},single(){return Promise.resolve(result)}};return query;
  }};
  const auth={client,profile:{organizationId:org,id:user},can:permission=>['ai_assistant.use','pages.read'].includes(permission)||canWrite,
    invokeAuthenticated:async(name,body)=>{requests.push({name,body:plain(body)});return invoke?invoke(body):{ok:true,settings:{version:0},sources:[],capabilities:{aiConfigured:false}}}};
  return {window,requests,tableReads,service:new window.MomoAgentService(auth),auth};
}
const settings={name:'Тест Agent',instructions:'Баталгаатай үнэ л хэл.',enabled:true,messengerEnabled:true,commentsEnabled:true};
const source={kind:'product',title:'Тест аяга',text:'Үнэ 12000₮.',url:'',enabled:true};
test('storage sends the original revision through authenticated Edge API without direct table DML',async()=>{
  const {service,requests,tableReads}=setup();
  await service.saveSettings(page,{...settings,expectedVersion:0});await service.saveSource(page,source);await service.archiveSource(page,user,3);
  assert.deepEqual(requests.map(r=>r.body.action),['saveSettings','load','saveSource','load','archiveSource','load']);
  assert.equal(requests[0].body.settings.expectedVersion,0);assert.equal(requests[4].body.expectedVersion,3);
  assert.ok(requests.every(r=>r.name==='agent-management'&&r.body.pageId===page));assert.deepEqual(tableReads,[]);
});
test('server conflict is visible without retrying with a newer unseen revision',async()=>{
  const {service,requests}=setup({invoke:async()=>{throw new Error('Мэдээлэл шинэчлэгдсэн.')}});
  await assert.rejects(service.saveSettings(page,{...settings,expectedVersion:2}),/шинэчлэгдсэн/u);
  assert.equal(requests.length,1);assert.equal(requests[0].body.settings.expectedVersion,2);
});
test('viewers and secret-bearing content never reach mutation or paid-provider endpoints',async()=>{
  const viewer=setup({canWrite:false});await viewer.service.load(page);
  await assert.rejects(viewer.service.saveSource(page,source),/эрх/u);await assert.rejects(viewer.service.preview(page,{message:'Үнэ?'}),/эрх/u);assert.equal(viewer.requests.length,1);
  const {service,requests}=setup();
  await assert.rejects(service.saveSource(page,{...source,text:'sk-proj-syntheticsecretabcdefghijklmnopqrstuvwxyz'}),/Нууц түлхүүр/u);
  await assert.rejects(service.saveSource(page,{...source,kind:'post',url:'https://outside.invalid/file'}),/HTTPS/u);assert.equal(requests.length,0);
});
test('Page list refuses a revoked live profile before reading Page metadata',async()=>{
  const {service,tableReads}=setup({profileActive:false});await assert.rejects(service.pages(),/Нэвтрэх хугацаа/u);assert.deepEqual(tableReads,['profiles']);
});
test('settings ID stays Page and tenant specific',async()=>{
  const {window}=setup();const first=await window.MomoAgentModel.settingsId(org,page);
  assert.equal(first,await window.MomoAgentModel.settingsId(org,page));assert.notEqual(first,await window.MomoAgentModel.settingsId(user,page));assert.notEqual(first,await window.MomoAgentModel.settingsId(org,user));
});
