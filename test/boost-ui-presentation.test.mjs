import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const model=readFileSync(new URL('../dist/boost-model.js',import.meta.url),'utf8');
const ui=readFileSync(new URL('../dist/boost-ui.js',import.meta.url),'utf8');
async function fixture({catalog={state:'ready',products:[],complete:true},catalogError=false}={}){
  const nodes=new Map(),calls=[];
  const node=key=>{if(!nodes.has(key))nodes.set(key,{innerHTML:'',textContent:'',value:'',hidden:false,open:false,listeners:{},dataset:{},focus(){},setAttribute(){},querySelectorAll(){return[];},querySelector:selector=>node(selector),addEventListener(type,fn){this.listeners[type]=fn;},showModal(){this.open=true;},close(){this.open=false;},replaceChildren(){this.innerHTML='';},getBoundingClientRect(){return{left:0,right:100,top:0,bottom:100};}});return nodes.get(key);};
  const auth={profile:{id:'10000000-0000-4000-8000-000000000001',organizationId:'10000000-0000-4000-8000-000000000002'},can:()=>true};
  const ad={id:'120000000000000001',name:'Synthetic product',pageName:'Synthetic Page',pageId:'10000000-0000-4000-8000-000000000003',externalPageId:'111230446983932',adAccountId:'act_123',metaStatus:'ACTIVE',spend:0,conversations:0,costPerConversation:null,metricsState:'ok',originalPost:{id:'111230446983932_123',text:'Synthetic original post',url:'https://www.facebook.com/111230446983932_123'},budget:null,durationDays:null};
  class Service{async products(){if(catalogError)throw Error('optional source');return catalog;}async pages(){return[{id:ad.pageId,name:ad.pageName,external_page_id:ad.externalPageId}];}async list(){return{ads:[ad],adAccountId:ad.adAccountId,currency:'USD',period:{since:'2026-12-01',until:'2026-12-07'},complete:true,nextCursor:null};}async listArchives(){return[];}async setArchived(value,archived){calls.push({kind:'erp-preference',archived,id:value.id});}listSimulations(){return[];}simulate(){calls.push({kind:'local-simulation'});}}
  const window={nexerpAuth:auth,MomoBoostService:Service,addEventListener(){},localStorage:{getItem(){return null;},setItem(){}}};
  const document={querySelector:node,createElement:()=>node('dialog'),body:{appendChild(){}}};
  vm.runInNewContext(model,{window,URL});vm.runInNewContext(ui,{window,document,Intl,Date,Set,Map,URL,console});window.MomoBoosts.init();
  await new Promise(resolve=>setImmediate(resolve));
  const click=async(dataset,attrs={})=>{const button={dataset,disabled:false,focus(){},hasAttribute:name=>Object.hasOwn(attrs,name),getAttribute:name=>attrs[name]};await node('#boost-root').listeners.click({target:{closest:()=>button}});};
  return{node,calls,ad,click};
}
test('optional catalog failure keeps actual Meta state, zero spend and original post visible',async()=>{
  const f=await fixture({catalogError:true});const html=f.node('#boost-table').innerHTML;
  assert.match(html,/Meta · ACTIVE/);assert.match(html,/ERP · Самбарт/);assert.match(html,/0 USD/);assert.match(html,/Эх постыг харах/);assert.match(html,/ERP бүтээгдэхүүний холбоос батлагдаагүй/);
  assert.match(f.node('#boost-status').textContent,/Мэдээлэл шинэчлэгдлээ/);assert.match(f.node('#boost-catalog-status').textContent,/уншиж чадсангүй/);assert.equal(f.calls.length,0);
});
test('ad-backed products and empty new catalog remain distinct and do not invent new products',async()=>{
  const f=await fixture();await f.click({boostTab:'products'});assert.match(f.node('#boost-table').innerHTML,/Meta зар бүртгэлтэй/);assert.match(f.node('#boost-table').innerHTML,/Meta · ACTIVE/);
  await f.click({boostTab:'new-products'});assert.match(f.node('#boost-table').innerHTML,/ERP-д шинэ бүтээгдэхүүний бүртгэл алга/);assert.doesNotMatch(f.node('#boost-table').innerHTML,/<h3>Synthetic product/);assert.equal(f.calls.length,0);
});
test('ERP archive presentation never changes Meta ACTIVE and stop remains a cancellable local trial',async()=>{
  const f=await fixture();await f.click({}, {'data-boost-archive':f.ad.id});await f.click({boostTab:'archived'});
  assert.match(f.node('#boost-table').innerHTML,/Meta · ACTIVE/);assert.match(f.node('#boost-table').innerHTML,/ERP · Архивласан/);assert.deepEqual(f.calls,[{kind:'erp-preference',archived:true,id:f.ad.id}]);
  await f.click({}, {'data-boost-stop':f.ad.id});assert.equal(f.node('dialog').open,true);assert.match(f.node('dialog').innerHTML,/Зогсоохыг турших/);assert.match(f.node('dialog').innerHTML,/Meta төлөв өөрчлөхгүй/);
  assert.equal(f.calls.length,1);
});
