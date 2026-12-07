import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const serviceScript=readFileSync(new URL('../dist/social-service.js',import.meta.url),'utf8');
const uiScript=readFileSync(new URL('../dist/social.js',import.meta.url),'utf8');
const PAGE_A='11111111-1111-4111-8111-111111111111',PAGE_B='22222222-2222-4222-8222-222222222222';

// Minimal deterministic DOM implementing the browser interactions this test
// drives. No network, database, external package, browser account or secret.
class Element {
  constructor(document,tag='div',attributes={}){this.document=document;this.tagName=tag;this.attributes=attributes;this.id=attributes.id||'';this.dataset={};for(const[key,value]of Object.entries(attributes))if(key.startsWith('data-'))this.dataset[key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=value;this.children=[];this.value=attributes.value??'';this.disabled=Object.hasOwn(attributes,'disabled');this.hidden=Object.hasOwn(attributes,'hidden');this.textContent='';this.classList={toggle(){}};}
  set innerHTML(value){
    for(const child of this.children)this.document.remove(child);this.children=[];this.html=value;
    const stack=[this],voidTags=new Set(['input','img','br','hr','meta','link','area','base','embed','source','track','wbr']);
    for(const match of value.matchAll(/<\/?([a-z][a-z0-9-]*)([^>]*)>/gi)){
      const tag=match[1].toLowerCase();
      if(match[0][1]==='/'){for(let i=stack.length-1;i>0;i--)if(stack[i].tagName===tag){stack.length=i;break;}continue;}
      const attributes={};for(const attribute of match[2].matchAll(/([a-z][a-z0-9-]*)(?:="([^"]*)")?/gi))attributes[attribute[1]]=attribute[2]??'';
      const child=new Element(this.document,tag,attributes);stack.at(-1).children.push(child);this.document.register(child);
      if(!voidTags.has(tag)&&!match[0].endsWith('/>'))stack.push(child);
    }
  }
  get innerHTML(){return this.html||'';}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
  querySelectorAll(selector){return this.document.match(this.children.flatMap(child=>[child,...child.descendants()]),selector);}
  descendants(){return this.children.flatMap(child=>[child,...child.descendants()]);}
  appendChild(child){this.children.push(child);this.document.register(child);return child;}
  setAttribute(key,value){this.attributes[key]=value;}
  addEventListener(type,handler){this['on'+type]=handler;}
}
class Document {
  constructor(){this.all=new Set();this.ids=new Map();this.ai=new Element(this,'div',{id:'view-ai-assistant'});this.social=new Element(this,'div',{id:'view-ai-inbox'});this.register(this.ai);this.register(this.social);}
  register(element){this.all.add(element);if(element.id)this.ids.set(element.id,element);}
  remove(element){for(const child of element.children)this.remove(child);this.all.delete(element);if(element.id&&this.ids.get(element.id)===element)this.ids.delete(element.id);}
  match(elements,selector){const selectors=selector.split(',');return elements.filter(element=>selectors.some(part=>{part=part.trim();if(part.startsWith('#'))return element.id===part.slice(1);if(part.startsWith('.'))return(element.attributes.class||'').split(' ').includes(part.slice(1));if(part.startsWith('['))return Object.hasOwn(element.attributes,part.slice(1,-1));return element.tagName===part;}));}
  querySelector(selector){if(selector.startsWith('#'))return this.ids.get(selector.slice(1))||null;return this.match([...this.all],selector)[0]||null;}
  querySelectorAll(selector){return this.match([...this.all],selector);}
  createElement(tag){return new Element(this,tag);}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const inboxDeferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
async function app({feature=true,online=false,assignment=false,permissions=null,configure=()=>{},localMock=false,uiMode,phase9Messaging=false,hostname,workspaceLoad,aiHooks={},socialHook=null}={}){
  const document=new Document(),workspaceLoads=[],aiCalls=[],calls=[],errors=[],records=new Map(),events={},contexts=new Map(),intervals=new Map(),presenceCalls=[],routingCalls=[];let sequence=0,timerSequence=0;
  const workspace={pages:[{id:PAGE_A,name:'Fake A',external_page_id:'12345',is_active:true,access:[]},{id:PAGE_B,name:'Fake B',external_page_id:'67890',is_active:true,access:[]}],teams:[],profiles:[],agents:online?[{id:'u1',status:'online',name:'Fake user',load:0}]:[],conversations:assignment?[{id:'erp-assignment',page_id:PAGE_A,external_conversation_id:'same-context',version:1,...(typeof assignment==='object'?assignment:{})}]:[],saved:[],knowledge:[],flags:{social_inbox_ui:feature,momo_ai_ui:true}};
  configure(workspace);
  class Service {
    async loadWorkspace(){workspaceLoads.push({operation:'loadWorkspace'});return(workspaceLoad?await workspaceLoad():undefined)??workspace;}
    async createThread(title){aiCalls.push({operation:'thread',title});return aiHooks.createThread?aiHooks.createThread(title):{id:'ai-thread-1',title};}
    async appendMessage(threadId,role,content,sources=[]){aiCalls.push({operation:'message',threadId,role,content});return aiHooks.appendMessage?aiHooks.appendMessage(threadId,role,content,sources):{id:'ai-message-'+aiCalls.length,thread_id:threadId,role,content,sources};}
    async searchCatalog(query){aiCalls.push({operation:'catalog',query});return aiHooks.searchCatalog?aiHooks.searchCatalog(query):[];}
    async saveReply(input){aiCalls.push({operation:'save',...input});return aiHooks.saveReply?aiHooks.saveReply(input):{id:'saved-ai-1',...input};}
    async updatePresence(status){presenceCalls.push(status);return{status};}
    async smartAssign(pageId,id){routingCalls.push({operation:'smart',pageId,id});const row={id:'new-assignment',page_id:pageId,external_conversation_id:id,team_id:'primary',assignee_id:'auto-agent',version:1};workspace.conversations.push(row);return row;}
    async updateConversation(row,action,teamId,userId){routingCalls.push({operation:'update',id:row.id,action,teamId,userId});if(['assign','transfer'].includes(action)){row.team_id=teamId;row.assignee_id=userId;}row.version++;return row;}
    async invokeSocial(body){
      calls.push(structuredClone(body));
      if(socialHook){const response=await socialHook(body,{workspace,contexts});if(response!==undefined)return structuredClone(response);}
      const key=body.pageId+':'+body.resource;
      if(!contexts.has(key))contexts.set(key,{id:'same-context',pageId:body.pageId===PAGE_A?'12345':'67890',channel:body.resource,participant:{id:'fake-customer'},author:{name:'Fake author'},text:'Fake comment',status:'review',paused:false,replyAllowed:true,version:1,basisId:'basis-1',messages:[{id:'m-1',seq:1,direction:'in',text:body.pageId===PAGE_A?'Page A fixture':'Page B fixture'}],replies:[]});
      const context=contexts.get(key);let data;
      if(body.action==='capabilities')data={mode:'mock',sending:false,commentSending:false,llmConfigured:false};
      else if(body.action==='list')data={items:[context],nextCursor:null};
      else if(body.action==='detail')data=structuredClone(context);
      else if(body.action==='suggest'){data={id:'reply-1',conversationId:context.id,basisId:context.basisId,text:'Fake draft',state:'draft',version:1,source:'mock-rules-v1',mock:true};context.replies.push(data);}
      else if(body.action==='edit'){data=context.replies.at(-1);assert.equal(body.reply.version,data.version);data.text=body.reply.text;data.state='draft';data.version++;}
      else if(body.action==='approve'){data=context.replies.at(-1);assert.equal(body.reply.version,data.version);data.state='approved';data.version++;}
      else if(body.action==='send'){data=context.replies.at(-1);assert.equal(body.reply.version,data.version);data.state='queued';data.version++;data={replyId:data.id,version:data.version,state:'queued'};}
      else if(body.action==='reply'){data=context.replies.at(-1);data.state='sent';data.remoteId='mock-remote';data.version++;}
      else throw new Error('Unexpected fixture action '+body.action);
      return{ok:true,data:structuredClone(data),meta:{mode:'mock',pageId:body.pageId,externalPageId:context.pageId}};
    }
  }
  const window={__NEXERP_CONFIG__:{uiMode,phase9Messaging},sessionStorage:{getItem:key=>records.get(key)||null,setItem:(key,value)=>records.set(key,value)},addEventListener:(name,handler)=>{events[name]=handler;},showToast:message=>errors.push(message),nexerpAuth:{profile:{id:'u1',organizationId:'org1'},can:permission=>permissions===null||permissions.includes(permission)}};
  const sandbox={window,document,location:{hostname:hostname||(localMock?'localhost':'erp.example.invalid'),search:localMock?'?socialMock=1':''},URLSearchParams,crypto:{randomUUID:()=> '00000000-0000-4000-8000-'+String(++sequence).padStart(12,'0')},setTimeout,setInterval:(callback,ms)=>{const id=++timerSequence;intervals.set(id,{callback,ms});return id;},clearInterval:id=>intervals.delete(id),structuredClone,alert:message=>errors.push(message),prompt:()=>null,confirm:()=>false};
  runInNewContext(serviceScript,sandbox);
  const Session=window.MomoSocialInboxSession;
  window.MomoSocialInboxSession=class extends Session {pollReply(id,options){return super.pollReply(id,{...options,delayMs:0});}};
  window.MomoSocialService=Service;
  runInNewContext(uiScript,sandbox);await flush();
  return{document,workspaceLoads,aiCalls,calls,errors,events,contexts,records,workspace,intervals,presenceCalls,routingCalls,auth:window.nexerpAuth,replaceAuth:value=>{window.nexerpAuth=value;}};
}

const filterAssignment=(externalId,assigneeId,teamId='team-a')=>({id:'assignment-'+externalId,page_id:PAGE_A,external_conversation_id:externalId,team_id:teamId,assignee_id:assigneeId,version:1});

test('Phase9 order-intent panel explicitly reads persisted selected-thread facts and cannot create or send orders',async()=>{
  const fixture=await app({phase9Messaging:true,hostname:'localhost',configure:workspace=>workspace.pages.forEach(page=>{page.connection_status='connected';}),socialHook:body=>body.action==='order_intents'?{ok:true,data:{items:[{id:'intent-1',conversationId:body.id,state:'unverified',version:1,erpOrderId:null,details:{product:'<script>unsafe</script>',quantity:2,phone:'00000000'}}]},meta:{pageId:body.pageId}}:undefined});
  const {document,calls}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  assert.equal(calls.some(call=>call.action==='order_intents'),false);
  assert.match(document.querySelector('#thread').querySelector('.order-intent-panel').innerHTML,/ERP захиалга үүсгэх болон холбох ажиллагаа энэ хувилбарт идэвхгүй/);
  await document.querySelector('#order-intent-refresh').onclick();
  assert.equal(calls.at(-1).action,'order_intents');assert.equal(calls.at(-1).id,'same-context');assert.equal(calls.at(-1).pageId,PAGE_A);
  const html=document.querySelector('#order-intent-details').innerHTML;
  assert.match(html,/&lt;script&gt;unsafe&lt;\/script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/Тоо: 2/);assert.match(html,/Хаяг: Тодорхойгүй/);
  assert.equal(document.querySelector('#send').disabled,true);
  assert.equal(calls.some(call=>['send','link_order','create_order'].includes(call.action)),false);
  await document.querySelector('#fr').onchange({target:{value:'comment'}});
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  assert.equal(document.querySelector('#order-intent-refresh'),null);
});

test('Delayed order-intent response cannot leak across selected Pages; read failure stays explicit',async()=>{
  const delayed=inboxDeferred();let fail=false;
  const fixture=await app({phase9Messaging:true,hostname:'localhost',configure:workspace=>workspace.pages.forEach(page=>{page.connection_status='connected';}),socialHook:async body=>{
    if(body.action!=='order_intents')return;
    if(fail)throw new Error('permission_denied');
    return delayed.promise;
  }});
  const {document}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  const pending=document.querySelector('#order-intent-refresh').onclick();
  await document.querySelector('#fp').onchange({target:{value:PAGE_B}});
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  delayed.resolve({ok:true,data:{items:[{conversationId:'same-context',details:{phone:'PRIVATE_OLD_PAGE'}}]},meta:{pageId:PAGE_A}});await pending;
  assert.doesNotMatch(document.querySelector('#order-intent-details').innerHTML,/PRIVATE_OLD_PAGE/);
  fail=true;await document.querySelector('#order-intent-refresh').onclick();
  assert.equal(document.querySelector('#order-intent-details').textContent,'Хадгалсан мэдээллийг уншиж чадсангүй.');
  assert.equal(document.querySelector('#order-intent-refresh').disabled,false);
});

test('Revoked employee or replaced actor cannot render an in-flight order intent or request it again',async()=>{
  for(const revoke of['actor','permission']){
    const delayed=inboxDeferred(),grants=['social_inbox.read'];
    const fixture=await app({phase9Messaging:true,hostname:'localhost',permissions:grants,socialHook:body=>body.action==='order_intents'?delayed.promise:undefined});
    const {document,calls}=fixture;
    await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
    await document.querySelectorAll('[data-context-id]')[0].onclick();
    const refresh=document.querySelector('#order-intent-refresh'),pending=refresh.onclick();
    if(revoke==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'new-actor'}});else grants.length=0;
    delayed.resolve({ok:true,data:{items:[{conversationId:'same-context',details:{phone:'PRIVATE_PREVIOUS_ACTOR'}}]},meta:{pageId:PAGE_A}});await pending;
    assert.doesNotMatch(document.querySelector('#thread').innerHTML,/PRIVATE_PREVIOUS_ACTOR/);
    assert.match(document.querySelector('#thread').innerHTML,/унших эрх.*өөрчлөгдсөн/);
    assert.equal(Boolean(document.querySelector('#order-intent-details')),false);assert.equal(refresh.disabled,true);
    const count=calls.length;await refresh.onclick();assert.equal(calls.length,count);
  }
});

test('existing local-only MockService supports unverified order review without authenticated transport, real orders or send',async()=>{
  const fixture=await app({localMock:true,phase9Messaging:true,uiMode:'ai-social'}),{document}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  await document.querySelector('#order-intent-refresh').onclick();
  const details=document.querySelector('#order-intent-details').innerHTML;
  assert.match(details,/SYNTHETIC/);assert.match(details,/00000000/);assert.match(details,/Ажилтан шалгах шаардлагатай/);
  assert.doesNotMatch(details,/ERP захиалгын ID/);
  await document.querySelector('#suggest').onclick();
  const area=document.querySelector('#thread').querySelector('textarea');area.value='SYNTHETIC — ажилтны засварласан хариулт';area.oninput();
  await document.querySelector('#approve').onclick();assert.match(document.querySelector('#rstate').textContent,/approved/);
  assert.equal(document.querySelector('#send').disabled,true);await document.querySelector('#send').onclick();
  assert.doesNotMatch(document.querySelector('#rstate').textContent,/sent|queued/);
  assert.equal(document.querySelector('#create-order'),null);assert.equal(document.querySelector('#link-order'),null);
  assert.equal(fixture.calls.length,0,'Local fixture never invokes the authenticated service');
});

test('socialMock query on the production hostname cannot select local mock data or order intents',async()=>{
  const fixture=await app({localMock:true,hostname:'erp.momoshop.mn',phase9Messaging:true,uiMode:'ai-social'});
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  assert.equal(fixture.calls.length,1);assert.equal(fixture.calls[0].action,'capabilities');
  assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,0);
  assert.equal(fixture.document.querySelector('#order-intent-refresh'),null);
  assert.doesNotMatch(fixture.document.querySelector('#social-pane').innerHTML,/SYNTHETIC — гутал/);
});
const filterItem=(id,text='Synthetic inbox row',status='review')=>({id,pageId:'12345',channel:'messenger',participant:{id},text,status,paused:false,replyAllowed:true,version:1,basisId:'basis-'+id,messages:[],replies:[]});
const filterEnvelope=(items,nextCursor=null)=>({ok:true,data:{items,nextCursor},meta:{mode:'live',pageId:PAGE_A,externalPageId:'12345'}});
function configureInboxFilters(workspace,assignments=[]){
  Object.assign(workspace.pages[0],{primary:'team-a',teamIds:['team-a']});
  Object.assign(workspace.pages[1],{primary:'team-b',teamIds:['team-b']});
  workspace.teams=[
    {id:'team-a',name:'Page A team',is_active:true,members:['u1','u2']},
    {id:'team-b',name:'Page B team',is_active:true,members:['u3']}
  ];
  workspace.agents=[
    {id:'u1',status:'online',name:'Assigned employee',load:0},
    {id:'u2',status:'online',name:'Other employee',load:0},
    {id:'u3',status:'online',name:'Foreign employee',load:0}
  ];
  workspace.profiles=workspace.agents.map(agent=>({id:agent.id,first_name:agent.name,status:'active'}));
  workspace.conversations=assignments;
}

test('UI never calls social Edge until an explicit ERP Page is selected, then scopes list/detail and clears old thread',async()=>{
  const fixture=await app();const {document,calls}=fixture;
  assert.equal(calls.length,0);assert.equal(document.querySelector('#fp').value,'');
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  assert.deepEqual(calls.map(call=>call.action),['capabilities','list']);
  assert.ok(calls.every(call=>call.pageId===PAGE_A&&call.resource==='messenger'));
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  assert.match(document.querySelector('#thread').querySelector('.thread-messages').innerHTML,/Page A fixture/);
  await document.querySelector('#fp').onchange({target:{value:PAGE_B}});
  assert.doesNotMatch(document.querySelector('#thread').innerHTML,/Page A fixture/);
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  assert.match(document.querySelector('#thread').querySelector('.thread-messages').innerHTML,/Page B fixture/);
  assert.equal(calls.at(-1).pageId,PAGE_B);
  await document.querySelector('#fr').onchange({target:{value:'comment'}});
  assert.equal(calls.at(-1).resource,'comment');assert.equal(calls.at(-1).pageId,PAGE_B);
  assert.deepEqual(calls.map(call=>[call.pageId,call.resource,call.action]),[
    [PAGE_A,'messenger','capabilities'],[PAGE_A,'messenger','list'],[PAGE_A,'messenger','detail'],
    [PAGE_B,'messenger','capabilities'],[PAGE_B,'messenger','list'],[PAGE_B,'messenger','detail'],
    [PAGE_B,'comment','capabilities'],[PAGE_B,'comment','list']
  ]);
  assert.equal(fixture.errors.length,0);
});

test('Page selection scopes team and employee filter options to the linked Page only',async()=>{
  const fixture=await app({configure:configureInboxFilters});
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  assert.deepEqual(fixture.document.querySelector('#ft').children.map(option=>option.attributes.value),['','team-a']);
  assert.deepEqual(fixture.document.querySelector('#fa').children.map(option=>option.attributes.value),['','u1','u2']);
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_B}});
  assert.deepEqual(fixture.document.querySelector('#ft').children.map(option=>option.attributes.value),['','team-b']);
  assert.deepEqual(fixture.document.querySelector('#fa').children.map(option=>option.attributes.value),['','u3']);
  assert.ok(fixture.calls.every(call=>call.pageId===PAGE_A||call.pageId===PAGE_B));
  assert.equal(fixture.errors.length,0);
});

test('status filter restarts server pagination without a cursor and ignores the stale append response',async()=>{
  const staleAppend=inboxDeferred();let listCall=0;
  const fixture=await app({socialHook:body=>{
    if(body.action!=='list')return undefined;
    listCall++;
    if(listCall===1)return filterEnvelope([filterItem('old','Old first page','ready')],'old-server-cursor');
    if(listCall===2)return staleAppend.promise;
    if(listCall===3)return filterEnvelope([filterItem('review','Fresh review result','review')]);
    throw new Error('Unexpected status list request '+listCall);
  }});
  const {document,calls}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  const append=Promise.resolve(document.querySelector('#inbox-more').onclick());await flush();
  const status=document.querySelector('#fs');status.value='review';
  const statusChange=Promise.resolve(status.onchange({target:status}));await statusChange;
  staleAppend.resolve(filterEnvelope([filterItem('stale','Stale append result','ready')],'stale-cursor'));await append;
  const lists=calls.filter(call=>call.action==='list');
  assert.equal(lists.length,3,'Status selection must issue a fresh server request');
  assert.deepEqual(lists[1].filters,{limit:25,cursor:'old-server-cursor'});
  assert.deepEqual(lists[2].filters,{limit:25,status:'review'});
  assert.equal(Object.hasOwn(lists[2].filters,'cursor'),false);
  assert.match(document.querySelector('#items').innerHTML,/Fresh review result/);
  assert.doesNotMatch(document.querySelector('#items').innerHTML,/Old first page|Stale append result/);
  assert.equal(document.querySelector('#inbox-more').hidden,true);
  assert.equal(fixture.errors.length,0);
});

test('employee filter exhaustively paginates bot results and filters by Page-scoped ERP assignments',async()=>{
  const assignments=[filterAssignment('u1-a','u1'),filterAssignment('u2-a','u2'),filterAssignment('u1-b','u1')];let filteredPage=0;
  const fixture=await app({configure:workspace=>configureInboxFilters(workspace,assignments),socialHook:body=>{
    if(body.action!=='list')return undefined;
    if(body.filters.limit===25)return filterEnvelope([filterItem('initial')]);
    filteredPage++;
    if(filteredPage===1)return filterEnvelope([filterItem('u1-a','Assigned first'),filterItem('u2-a','Other employee row')],'cursor-1');
    if(filteredPage===2)return filterEnvelope([filterItem('u1-b','Assigned second')]);
    throw new Error('Unexpected exhaustive list page '+filteredPage);
  }});
  const {document,calls}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  const employee=document.querySelector('#fa');employee.value='u1';await Promise.resolve(employee.onchange({target:employee}));
  const filteredCalls=calls.filter(call=>call.action==='list'&&call.filters.limit===100);
  assert.deepEqual(filteredCalls.map(call=>call.filters),[{limit:100},{limit:100,cursor:'cursor-1'}]);
  assert.ok(filteredCalls.every(call=>call.pageId===PAGE_A&&!Object.hasOwn(call.filters,'assignedTo')));
  assert.match(document.querySelector('#items').innerHTML,/Assigned first/);
  assert.match(document.querySelector('#items').innerHTML,/Assigned second/);
  assert.doesNotMatch(document.querySelector('#items').innerHTML,/Other employee row/);
  assert.match(document.querySelector('#inbox-status').textContent,/3 ачаалсан · 2 шүүгдсэн/);
  assert.equal(fixture.errors.length,0);
});

test('new employee filter ignores an older exhaustive response and never forwards assignedTo',async()=>{
  const stale=inboxDeferred(),assignments=[filterAssignment('u1-stale','u1'),filterAssignment('u2-current','u2')];let filteredCall=0;
  const fixture=await app({configure:workspace=>configureInboxFilters(workspace,assignments),socialHook:body=>{
    if(body.action!=='list')return undefined;
    if(body.filters.limit===25)return filterEnvelope([filterItem('initial')]);
    filteredCall++;
    if(filteredCall===1)return stale.promise;
    if(filteredCall===2)return filterEnvelope([filterItem('u2-current','Current employee result')]);
    throw new Error('Unexpected stale employee list call '+filteredCall);
  }});
  const {document,calls}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  const employee=document.querySelector('#fa');employee.value='u1';
  const firstSelection=Promise.resolve(employee.onchange({target:employee}));await flush();
  employee.value='u2';const secondSelection=Promise.resolve(employee.onchange({target:employee}));await secondSelection;
  stale.resolve(filterEnvelope([filterItem('u1-stale','Stale employee result')]));await firstSelection;
  assert.equal(calls.filter(call=>call.action==='list'&&call.filters.limit===100).length,2);
  assert.match(document.querySelector('#items').innerHTML,/Current employee result/);
  assert.doesNotMatch(document.querySelector('#items').innerHTML,/Stale employee result/);
  assert.ok(calls.filter(call=>call.action==='list').every(call=>!Object.hasOwn(call.filters,'assignedTo')));
  assert.equal(fixture.errors.length,0);
});

test('employee exhaustive pagination stops at 20 pages and exposes the remaining cursor',async()=>{
  const assignments=Array.from({length:20},(_,index)=>filterAssignment('cap-'+(index+1),'u1'));let filteredPage=0;
  const fixture=await app({configure:workspace=>configureInboxFilters(workspace,assignments),socialHook:body=>{
    if(body.action!=='list')return undefined;
    if(body.filters.limit===25)return filterEnvelope([filterItem('initial')]);
    filteredPage++;
    return filterEnvelope([filterItem('cap-'+filteredPage,'Cap row '+filteredPage)],'cap-cursor-'+filteredPage);
  }});
  const {document,calls}=fixture;
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  const employee=document.querySelector('#fa');employee.value='u1';await Promise.resolve(employee.onchange({target:employee}));
  const filteredCalls=calls.filter(call=>call.action==='list'&&call.filters.limit===100);
  assert.equal(filteredCalls.length,20);assert.equal(filteredPage,20);
  assert.deepEqual(filteredCalls[0].filters,{limit:100});
  assert.deepEqual(filteredCalls.at(-1).filters,{limit:100,cursor:'cap-cursor-19'});
  assert.ok(filteredCalls.every(call=>!Object.hasOwn(call.filters,'assignedTo')));
  assert.equal(document.querySelector('#inbox-more').hidden,false);
  assert.match(document.querySelector('#inbox-status').textContent,/20 ачаалсан · 20 шүүгдсэн · үргэлжлүүлэн ачаалах боломжтой/);
  assert.equal(fixture.errors.length,0);
});

test('UI human edit invalidates approval, sends stable operation once, and polls server-held mock state',async()=>{
  const {document,calls,errors}=await app();
  await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await document.querySelectorAll('[data-context-id]')[0].onclick();
  await document.querySelector('#suggest').onclick();
  await document.querySelector('#approve').onclick();
  assert.equal(document.querySelector('#send').disabled,false);
  const textarea=document.querySelector('#thread').querySelector('textarea');textarea.value='Human reviewed text';textarea.oninput();
  assert.equal(document.querySelector('#send').disabled,true);
  await document.querySelector('#approve').onclick();
  const edit=calls.find(call=>call.action==='edit');assert.equal(edit.reply.text,'Human reviewed text');assert.equal(edit.pageId,PAGE_A);assert.equal(edit.resource,'messenger');
  const send=document.querySelector('#send');const first=send.onclick(),second=send.onclick();await Promise.all([first,second]);
  assert.equal(calls.filter(call=>call.action==='send').length,1);assert.equal(calls.filter(call=>call.action==='reply').length,1);
  assert.ok(calls.find(call=>call.action==='send').idempotencyKey);
  assert.match(document.querySelector('#rstate').textContent,/Mock.*sent/);
  assert.doesNotMatch(document.querySelector('#rstate').textContent,/Meta баталгаажуулсан/);
  assert.equal(errors.length,0);
});

test('feature-off UI does not fetch inbox and leaves grounded assistant shell intact',async()=>{
  const {document,calls}=await app({feature:false});
  assert.equal(calls.length,0);assert.match(document.querySelector('#social-pane').innerHTML,/Чат шүүх хэсгийг идэвхжүүлээгүй/);
  assert.ok(document.querySelector('#ai-form'));assert.match(document.querySelector('#ai-mode').textContent,/Grounded ERP/);
});

test('online presence heartbeats every minute and cleans up across pagehide/pageshow',async()=>{
  const fixture=await app({online:true});
  assert.deepEqual(fixture.presenceCalls,['online']);
  assert.equal(fixture.intervals.size,1);
  const timer=[...fixture.intervals.values()][0];assert.equal(timer.ms,60000);
  await timer.callback();await flush();assert.deepEqual(fixture.presenceCalls,['online','online']);
  fixture.events.pagehide();assert.equal(fixture.intervals.size,0);
  fixture.events.pageshow();await flush();assert.equal(fixture.intervals.size,1);assert.equal(fixture.presenceCalls.at(-1),'online');
  fixture.events.pagehide();assert.equal(fixture.errors.length,0);
});

test('read-only staff cannot claim a five-minute lock even when an assignment exists',async()=>{
  const reader=await app({assignment:true,permissions:['social_inbox.read']});
  await reader.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await reader.document.querySelectorAll('[data-context-id]')[0].onclick();
  assert.equal(reader.document.querySelector('#claim').disabled,true);
  assert.equal(reader.document.querySelector('#assign').disabled,true);
  const assigner=await app({assignment:true,permissions:['social_inbox.read','social_inbox.assign']});
  await assigner.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await assigner.document.querySelectorAll('[data-context-id]')[0].onclick();
  assert.equal(assigner.document.querySelector('#claim').disabled,false);
  const noRead=await app({assignment:true,permissions:['social_inbox.assign']});
  await noRead.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  assert.equal(noRead.document.querySelectorAll('[data-context-id]').length,0);
  assert.equal(Boolean(noRead.document.querySelector('#claim')),false);assert.equal(noRead.calls.length,0);
});

function routingWorkspace(workspace){
  Object.assign(workspace.pages[0],{primary:'primary',backup:'backup-a',teamIds:['primary','backup-a','backup-b']});
  workspace.teams=[
    {id:'unrelated',name:'Other Page team',is_active:true,members:['target','other-page-agent']},
    {id:'primary',name:'Primary',is_active:true,members:[]},
    {id:'backup-a',name:'Inactive backup',is_active:false,members:['inactive-team-agent']},
    {id:'backup-b',name:'Second backup',is_active:true,members:['target','offline-agent','denied-agent']}
  ];
  workspace.profiles=['target','other-page-agent','inactive-team-agent','offline-agent','denied-agent'].map(id=>({id,status:'active'}));
  workspace.agents=workspace.profiles.map(profile=>({id:profile.id,name:profile.id,status:profile.id==='offline-agent'?'offline':'online',load:0}));
  workspace.pages[0].access.push({user_id:'denied-agent',can_read:true,can_reply:false,can_assign:false});
}
async function openFirst(fixture){await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});await fixture.document.querySelectorAll('[data-context-id]')[0].onclick();}

test('manual assign never creates a hidden smart assignment; explicit Smart button performs only that operation',async()=>{
  const fixture=await app({permissions:['social_inbox.read','social_inbox.assign'],configure:routingWorkspace});await openFirst(fixture);
  assert.equal(fixture.document.querySelector('#assign').disabled,true);
  await fixture.document.querySelector('#assign').onclick();
  assert.equal(fixture.routingCalls.length,0);
  assert.match(fixture.errors.at(-1),/Smart/);
  assert.equal(fixture.document.querySelector('#smart-assign').disabled,false);
  await fixture.document.querySelector('#smart-assign').onclick();
  assert.deepEqual(fixture.routingCalls,[{operation:'smart',pageId:PAGE_A,id:'same-context'}]);
});

test('assign-only user can assign an existing unassigned row using exact selected Page backup team',async()=>{
  const fixture=await app({assignment:{assignee_id:null,team_id:null},permissions:['social_inbox.read','social_inbox.assign'],configure:routingWorkspace});await openFirst(fixture);
  const selector=fixture.document.querySelector('#agent');
  assert.match(fixture.document.querySelector('#thread').innerHTML,/backup-b:target/);
  assert.doesNotMatch(fixture.document.querySelector('#thread').innerHTML,/unrelated|other-page-agent|inactive-team-agent|offline-agent|denied-agent/);
  selector.value='backup-b:target';selector.onchange();
  assert.equal(fixture.document.querySelector('#assign').disabled,false);
  await fixture.document.querySelector('#assign').onclick();
  assert.deepEqual(fixture.routingCalls,[{operation:'update',id:'erp-assignment',action:'assign',teamId:'backup-b',userId:'target'}]);
  assert.equal(fixture.errors.length,0);
});

test('reassignment needs separate permission and never falls back to assign or a hidden smart operation',async()=>{
  const restricted=await app({assignment:{assignee_id:'current-agent',team_id:'primary'},permissions:['social_inbox.read','social_inbox.assign'],configure:routingWorkspace});await openFirst(restricted);
  restricted.document.querySelector('#agent').value='backup-b:target';restricted.document.querySelector('#agent').onchange();
  assert.equal(restricted.document.querySelector('#assign').disabled,true);
  await restricted.document.querySelector('#assign').onclick();
  assert.equal(restricted.routingCalls.length,0);assert.match(restricted.errors.at(-1),/шилжүүлэх.*эрх/);
  const allowed=await app({assignment:{assignee_id:'current-agent',team_id:'primary'},permissions:['social_inbox.read','social_inbox.assign','social_inbox.reassign'],configure:routingWorkspace});await openFirst(allowed);
  allowed.document.querySelector('#agent').value='backup-b:target';allowed.document.querySelector('#agent').onchange();
  assert.equal(allowed.document.querySelector('#assign').disabled,false);
  await allowed.document.querySelector('#assign').onclick();
  assert.deepEqual(allowed.routingCalls,[{operation:'update',id:'erp-assignment',action:'transfer',teamId:'backup-b',userId:'target'}]);
});

test('explicit caller Page assign deny blocks routing despite global assign permission',async()=>{
  const fixture=await app({assignment:true,permissions:['social_inbox.read','social_inbox.assign','social_inbox.reassign'],configure:workspace=>{routingWorkspace(workspace);workspace.pages[0].access.push({user_id:'u1',can_read:true,can_reply:true,can_assign:false});}});await openFirst(fixture);
  fixture.document.querySelector('#agent').value='backup-b:target';fixture.document.querySelector('#agent').onchange();
  assert.equal(fixture.document.querySelector('#assign').disabled,true);assert.equal(fixture.document.querySelector('#smart-assign').disabled,true);
  await fixture.document.querySelector('#assign').onclick();assert.equal(fixture.routingCalls.length,0);
});

test('explicit local mock Smart assignment never borrows a different Page team when no team is mapped',async()=>{
  const fixture=await app({localMock:true});
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  await fixture.document.querySelectorAll('[data-context-id]')[0].onclick();
  await fixture.document.querySelector('#smart-assign').onclick();
  assert.match(fixture.document.querySelector('#customer').innerHTML,/Зохиомол баг/);
  assert.match(fixture.document.querySelector('#customer').innerHTML,/Тест ажилтан/);
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_B}});
  await fixture.document.querySelectorAll('[data-context-id]')[0].onclick();
  await fixture.document.querySelector('#smart-assign').onclick();
  const sidebar=fixture.document.querySelector('#customer').innerHTML;
  assert.match(sidebar,/ERP баг: -/);assert.match(sidebar,/ERP ажилтан: -/);
  assert.doesNotMatch(sidebar,/Зохиомол баг|Тест ажилтан/);
  assert.equal(fixture.document.querySelector('#smart-assign').disabled,true);
  assert.equal(fixture.errors.length,0);
  assert.equal(fixture.calls.length,0,'Local mock must not call the authenticated Edge adapter');
});


test('review releases support human approval but deny send in two-module and combined full modes',async()=>{
  for(const settings of [{uiMode:'ai-social'},{uiMode:'full',phase9Messaging:true}]){
    const {document,calls,errors}=await app({...settings,hostname:'localhost'});
    await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
    await document.querySelectorAll('[data-context-id]')[0].onclick();
    await document.querySelector('#suggest').onclick();
    const area=document.querySelector('#thread').querySelector('textarea');area.value='Засварласан synthetic хариулт';area.oninput();
    await document.querySelector('#approve').onclick();
    assert.equal(document.querySelector('#send').disabled,true);
    await document.querySelector('#send').onclick();
    assert.equal(calls.filter(x=>x.action==='send'||x.action==='reply').length,0);
    assert.ok(calls.some(x=>x.action==='edit'&&x.reply.text==='Засварласан synthetic хариулт'));
    assert.ok(calls.some(x=>x.action==='approve'));
    assert.ok(errors.some(x=>/илгээлт идэвхгүй/.test(x)));
  }
});

test('AI composer refuses absent permission and disabled feature before any synthetic data write',async()=>{
  for(const settings of [{permissions:['social_inbox.read']},{configure:w=>{w.flags.momo_ai_ui=false;}}]){
    const {document,aiCalls,calls,errors}=await app(settings);
    await document.querySelector('#ai-form').onsubmit({preventDefault(){},currentTarget:{elements:{query:{value:'synthetic'}},reset(){throw new Error('must not enter form workflow');}}});
    assert.ok(errors.some(x=>/эрх эсвэл тохиргоо идэвхгүй/.test(x)));assert.equal(calls.length,0);assert.equal(aiCalls.length,0);
    const controls=document.querySelector('#ai-form').querySelectorAll('input,button');
    assert.equal(controls.length,2);assert.ok(controls.every(control=>control.disabled));
  }
});


test('production review UI never displays server mock fixtures or calls disconnected Pages',async()=>{
  for(const settings of [{uiMode:'ai-social'},{uiMode:'full',phase9Messaging:true}])for(const disconnected of [false,true]){
    const {document,calls}=await app({...settings,configure:w=>{if(disconnected)w.pages[0].connection_status='disconnected';}});
    await document.querySelector('#fp').onchange({target:{value:PAGE_A}});
    assert.equal(document.querySelectorAll('[data-context-id]').length,0);
    assert.equal(calls.filter(c=>c.action==='list').length,0);
    assert.equal(calls.length,disconnected?0:1);
    assert.match(document.querySelector('#inbox-status').textContent,/бодит|Бодит/);
  }
});


const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const aiSubmit=(fixture,text)=>fixture.document.querySelector('#ai-form').onsubmit({preventDefault(){},currentTarget:{elements:{query:{value:text}},reset(){}}});
const aiInputs=fixture=>{const controls=fixture.document.querySelector('#ai-form').querySelectorAll('input,button');assert.equal(controls.length,2,'Composer assertions must cover the real nested input and button');return controls;};
const aiSaveControls=fixture=>['save-ai-title','save-ai'].map(id=>{const control=fixture.document.querySelector('#'+id);assert.ok(control,'Visible saved-reply control must exist: '+id);return control;});

test('AI composer stays disabled while workspace authorization is pending and after load failure',async()=>{
  const waiting=deferred();const fixture=await app({workspaceLoad:()=>waiting.promise});
  assert.ok(aiInputs(fixture).every(input=>input.disabled));
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  await aiSubmit(fixture,'before authorization');assert.equal(fixture.aiCalls.length,0);
  waiting.reject(new Error('Synthetic workspace unavailable'));await flush();
  assert.ok(aiInputs(fixture).every(input=>input.disabled));assert.equal(fixture.document.querySelector('#save-ai').disabled,true);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  await aiSubmit(fixture,'after failure');assert.equal(fixture.aiCalls.length,0);
  assert.match(fixture.document.querySelector('#ai-mode').textContent,/ачаалсангүй/);
});

test('AI serializes concurrent submissions into one thread and one transcript pair',async()=>{
  const created=deferred();const fixture=await app({aiHooks:{createThread:()=>created.promise}});
  const first=aiSubmit(fixture,'First synthetic query');await flush();
  const second=aiSubmit(fixture,'Concurrent synthetic query');await flush();
  assert.ok(aiInputs(fixture).every(input=>input.disabled));
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='thread').length,1);
  created.resolve({id:'created-thread'});await Promise.all([first,second]);
  assert.deepEqual(fixture.aiCalls.filter(call=>call.operation==='message').map(call=>[call.threadId,call.role]),[['created-thread','user'],['created-thread','assistant']]);
  assert.ok(aiInputs(fixture).every(input=>!input.disabled));assert.equal(fixture.document.querySelector('#save-ai').disabled,false);
  assert.ok(aiSaveControls(fixture).every(control=>!control.disabled));
});

test('a new AI request invalidates the old save target and failed request recovers only authorized input',async()=>{
  let pending=null;const fixture=await app({aiHooks:{searchCatalog:()=>pending?pending.promise:[]}});
  await aiSubmit(fixture,'Successful synthetic query');assert.equal(fixture.document.querySelector('#save-ai').disabled,false);
  pending=deferred();const failed=aiSubmit(fixture,'New synthetic query');await flush();
  assert.equal(fixture.document.querySelector('#save-ai').disabled,true);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  pending.reject(new Error('Synthetic catalog unavailable'));await failed;
  assert.ok(aiInputs(fixture).every(input=>!input.disabled));assert.equal(fixture.document.querySelector('#save-ai').disabled,true);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  await fixture.document.querySelector('#save-ai').onclick();assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,0);
  pending=null;await aiSubmit(fixture,'Retry after explicit user action');assert.equal(fixture.aiCalls.filter(call=>call.operation==='thread').length,1);assert.equal(fixture.document.querySelector('#save-ai').disabled,false);
});

test('revoked AI grant during a pending failure cannot re-enable composer or save the previous response',async()=>{
  const grants=['ai_assistant.use','social_inbox.read'];const pending=deferred();const fixture=await app({permissions:grants,aiHooks:{searchCatalog:()=>pending.promise}});
  const request=aiSubmit(fixture,'Synthetic query');await flush();grants.splice(grants.indexOf('ai_assistant.use'),1);
  pending.reject(new Error('Synthetic request failed'));await request;
  assert.ok(aiInputs(fixture).every(input=>input.disabled));assert.equal(fixture.document.querySelector('#save-ai').disabled,true);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='message'&&call.role==='assistant').length,0);
});


test('confirmed workspace flags enable composer after a delayed real authorization result',async()=>{
  const waiting=deferred(),fixture=await app({workspaceLoad:()=>waiting.promise});assert.ok(aiInputs(fixture).every(input=>input.disabled));
  waiting.resolve();await flush();assert.ok(aiInputs(fixture).every(input=>!input.disabled));
  await aiSubmit(fixture,'Authorized synthetic query');assert.equal(fixture.aiCalls.filter(call=>call.operation==='message').length,2);
});

test('a late catalog response from a replaced actor cannot render or persist an assistant answer',async()=>{
  const pending=deferred(),fixture=await app({aiHooks:{searchCatalog:()=>pending.promise}});
  const request=aiSubmit(fixture,'Previous actor synthetic query');await flush();
  fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'new-actor'}});
  pending.resolve([{id:'synthetic-product',sku:'SYNTHETIC-1',name:'Previous actor private fixture',sale_price:10,verifiedQuantity:3}]);await request;
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='message'&&call.role==='assistant').length,0);
  assert.ok(aiInputs(fixture).every(input=>input.disabled));assert.equal(fixture.document.querySelector('#save-ai').disabled,true);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  assert.equal(fixture.document.querySelector('#ai-log').children.some(element=>element.textContent.includes('Previous actor private fixture')),false);
});

test('visible saved-reply title validates without a prompt and persists the trimmed title after a verified answer',async()=>{
  let fixture;
  fixture=await app({aiHooks:{saveReply:async input=>{const row={id:'saved-answer',...input};fixture.workspace.saved.push(row);return row;}}});
  const title=fixture.document.querySelector('#save-ai-title');
  assert.equal(title.value,'Бэлэн хариулт');assert.equal(title.attributes.maxlength,'120');
  assert.match(fixture.document.ai.innerHTML,/<label for="save-ai-title">Хадгалсан хариултын нэр<\/label>/);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  await fixture.document.querySelector('#save-ai').onclick();assert.equal(fixture.aiCalls.length,0);
  await aiSubmit(fixture,'Synthetic product lookup');
  const save=fixture.document.querySelector('#save-ai');assert.ok(aiSaveControls(fixture).every(control=>!control.disabled));
  title.value=' \t ';await save.onclick();
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,0);
  assert.match(fixture.errors.at(-1),/нэрийг оруулна уу/);
  title.value='a'.repeat(121);await save.onclick();
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,0);
  assert.match(fixture.errors.at(-1),/120/);
  title.value='  Баталгаатай барааны хариу  ';await save.onclick();
  const saved=fixture.aiCalls.filter(call=>call.operation==='save');
  assert.equal(saved.length,1);assert.equal(saved[0].title,'Баталгаатай барааны хариу');assert.equal(saved[0].shared,false);
  assert.equal(saved[0].content,fixture.aiCalls.find(call=>call.operation==='message'&&call.role==='assistant').content);
  assert.match(fixture.document.querySelector('#saved-replies').innerHTML,/Баталгаатай барааны хариу/);
});

test('pending saved-reply persistence locks title and composer and prevents duplicate saves',async()=>{
  const pending=deferred(),fixture=await app({aiHooks:{saveReply:()=>pending.promise}});
  await aiSubmit(fixture,'Synthetic lookup');
  const first=fixture.document.querySelector('#save-ai').onclick();await flush();
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));assert.ok(aiInputs(fixture).every(control=>control.disabled));
  await fixture.document.querySelector('#save-ai').onclick();await aiSubmit(fixture,'Blocked concurrent query');
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,1);
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='catalog').length,1);
  pending.reject(new Error('Synthetic saved-reply storage unavailable'));await first;
  assert.match(fixture.errors.at(-1),/storage unavailable/);
  assert.ok(aiSaveControls(fixture).every(control=>!control.disabled));assert.ok(aiInputs(fixture).every(control=>!control.disabled));
});

test('revoking saved-reply permission blocks persistence while retaining separate AI read access',async()=>{
  const grants=['ai_assistant.use','ai_suggestions.create','social_inbox.read'],fixture=await app({permissions:grants});
  await aiSubmit(fixture,'Authorized synthetic lookup');assert.ok(aiSaveControls(fixture).every(control=>!control.disabled));
  grants.splice(grants.indexOf('ai_suggestions.create'),1);
  await fixture.document.querySelector('#save-ai').onclick();
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,0);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));assert.ok(aiInputs(fixture).every(control=>!control.disabled));
  grants.splice(grants.indexOf('ai_assistant.use'),1);await fixture.document.querySelector('#save-ai').onclick();
  assert.ok(aiInputs(fixture).every(control=>control.disabled));
});

test('an actor replaced before saving cannot persist the previous actor answer or re-enable save controls',async()=>{
  const fixture=await app();await aiSubmit(fixture,'Previous actor lookup');
  fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'new-actor'}});
  await fixture.document.querySelector('#save-ai').onclick();
  assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,0);
  assert.ok(aiSaveControls(fixture).every(control=>control.disabled));assert.ok(aiInputs(fixture).every(control=>control.disabled));
});

test('pending save completion cannot fetch or render old saved replies after actor replacement or grant revocation',async()=>{
  for(const revoke of ['actor','ai_assistant.use','ai_suggestions.create']){
    const pending=deferred(),grants=['ai_assistant.use','ai_suggestions.create','social_inbox.read'];
    const fixture=await app({permissions:grants,aiHooks:{saveReply:()=>pending.promise}});
    await aiSubmit(fixture,'Authorized lookup');
    const save=fixture.document.querySelector('#save-ai').onclick();await flush();
    assert.equal(fixture.workspaceLoads.length,1);
    if(revoke==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'replacement-actor'}});
    else grants.splice(grants.indexOf(revoke),1);
    fixture.workspace.saved.push({id:'old-private',title:'Previous actor private saved reply',content:'Never render this delayed record'});
    pending.resolve({id:'completed-save'});await save;
    assert.equal(fixture.workspaceLoads.length,1,'No old-actor workspace fetch may start after save completion');
    assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/Previous actor private|delayed record/);
    assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  }
});

test('workspace reload already in flight cannot publish old saved replies after actor replacement or grant revocation',async()=>{
  for(const revoke of ['actor','ai_suggestions.create']){
    const pending=deferred(),grants=['ai_assistant.use','ai_suggestions.create','social_inbox.read'];let loads=0;
    const fixture=await app({permissions:grants,workspaceLoad:()=>++loads===1?undefined:pending.promise});
    await aiSubmit(fixture,'Authorized lookup');
    const save=fixture.document.querySelector('#save-ai').onclick();await flush();
    assert.equal(fixture.workspaceLoads.length,2);
    if(revoke==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'replacement-actor'}});
    else grants.splice(grants.indexOf(revoke),1);
    pending.resolve({...fixture.workspace,saved:[{id:'old-private',title:'Old actor private saved reply',content:'Late workspace data'}]});await save;
    assert.equal(fixture.workspaceLoads.length,2);
    assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/Old actor private|Late workspace/);
    assert.ok(aiSaveControls(fixture).every(control=>control.disabled));
  }
});


test('in-flight Inbox list cannot publish rows after actor, read grant or Page connection changes',async()=>{
  for(const revoke of ['actor','read','connection']){
    const waiting=inboxDeferred(),grants=['social_inbox.read'];const fixture=await app({permissions:grants,socialHook:body=>body.action==='list'?waiting.promise:undefined});
    const selected=fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});await flush();
    if(revoke==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'replacement-user'}});
    else if(revoke==='read')grants.length=0;
    else fixture.workspace.pages[0].connection_status='disconnected';
    waiting.resolve(filterEnvelope([filterItem('private-stale-list','PRIVATE_PREVIOUS_ACTOR_INBOX')]));await selected;
    assert.doesNotMatch(fixture.document.querySelector('#items').innerHTML,/PRIVATE_PREVIOUS_ACTOR_INBOX/);
    assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,0);
  }
});

test('in-flight conversation details cannot render private messages after actor replacement or read revocation',async()=>{
  for(const revoke of ['actor','read']){
    const waiting=inboxDeferred(),grants=['social_inbox.read'];const fixture=await app({permissions:grants,socialHook:body=>body.action==='detail'?waiting.promise:undefined});
    await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
    const opened=fixture.document.querySelectorAll('[data-context-id]')[0].onclick();await flush();
    if(revoke==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'replacement-user'}});else grants.length=0;
    const context=fixture.contexts.get(PAGE_A+':messenger');waiting.resolve({ok:true,data:{...context,messages:[{id:'private',seq:1,text:'PRIVATE_LATE_CONVERSATION'}]},meta:{pageId:PAGE_A}});await opened;
    assert.doesNotMatch(fixture.document.querySelector('#thread').innerHTML,/PRIVATE_LATE_CONVERSATION/);
    assert.equal(Boolean(fixture.document.querySelector('#suggest')),false);
  }
});

test('revoking draft permission during edit prevents the following approval request and re-disables editing',async()=>{
  const waiting=inboxDeferred(),grants=['social_inbox.read','social_inbox.reply_draft'];
  const fixture=await app({permissions:grants,socialHook:body=>body.action==='edit'?waiting.promise:undefined});await openFirst(fixture);
  await fixture.document.querySelector('#suggest').onclick();const area=fixture.document.querySelector('#thread').querySelector('textarea');area.value='Reviewed synthetic edit';area.oninput();
  const reviewed=fixture.document.querySelector('#approve').onclick();await flush();grants.splice(grants.indexOf('social_inbox.reply_draft'),1);
  waiting.resolve({ok:true,data:{id:'reply-1',conversationId:'same-context',state:'draft',version:2,text:'PRIVATE_LATE_EDIT'},meta:{pageId:PAGE_A}});await reviewed;
  assert.equal(fixture.calls.filter(call=>call.action==='approve').length,0);
  assert.doesNotMatch(area.value,/PRIVATE_LATE_EDIT/);assert.equal(area.disabled,true);
  const count=fixture.calls.length;await fixture.document.querySelector('#suggest').onclick();assert.equal(fixture.calls.length,count);
});

test('detached old-Page draft and order-review handlers cannot issue a request against the newly selected Page',async()=>{
  const fixture=await app({phase9Messaging:true,hostname:'localhost'});await openFirst(fixture);
  const suggest=fixture.document.querySelector('#suggest'),review=fixture.document.querySelector('#order-intent-refresh');
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_B}});
  const count=fixture.calls.length;await suggest.onclick();await review.onclick();assert.equal(fixture.calls.length,count);
});

test('explicit selected-Page read denial blocks Inbox transport despite the global read permission',async()=>{
  const fixture=await app({permissions:['social_inbox.read'],configure:workspace=>workspace.pages[0].access.push({user_id:'u1',can_read:false,can_reply:false,can_assign:false})});
  await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
  assert.equal(fixture.calls.length,0);assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,0);
});


test('an assignment grant revoked after thread rendering cannot use the cached routing controls',async()=>{
  const grants=['social_inbox.read','social_inbox.assign','social_inbox.reassign'];
  const fixture=await app({assignment:{assignee_id:null,team_id:null},permissions:grants,configure:routingWorkspace});await openFirst(fixture);
  const agent=fixture.document.querySelector('#agent');agent.value='backup-b:target';agent.onchange();
  const assign=fixture.document.querySelector('#assign');assert.equal(assign.disabled,false);
  grants.splice(grants.indexOf('social_inbox.assign'),1);await assign.onclick();
  assert.equal(fixture.routingCalls.length,0);assert.equal(assign.disabled,true);
});

test('a Page reply override changed while suggestion is pending cannot publish its returned draft',async()=>{
  const waiting=inboxDeferred(),fixture=await app({socialHook:body=>body.action==='suggest'?waiting.promise:undefined});await openFirst(fixture);
  const pending=fixture.document.querySelector('#suggest').onclick();await flush();
  fixture.workspace.pages[0].access.push({user_id:'u1',can_read:true,can_reply:false,can_assign:true});
  waiting.resolve({ok:true,data:{id:'private-draft',conversationId:'same-context',version:1,state:'draft',text:'PRIVATE_REVOKED_PAGE_REPLY'},meta:{pageId:PAGE_A}});await pending;
  const area=fixture.document.querySelector('#thread').querySelector('textarea');assert.doesNotMatch(area.value,/PRIVATE_REVOKED_PAGE_REPLY/);assert.equal(area.disabled,true);
  const count=fixture.calls.length;await fixture.document.querySelector('#approve').onclick();assert.equal(fixture.calls.length,count);
});


test('detached Inbox list rows cannot open an old context after Page, resource or filter replacement',async()=>{
  for(const change of ['page','resource','status']){
    const fixture=await app();await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_A}});
    const row=fixture.document.querySelectorAll('[data-context-id]')[0];
    if(change==='page')await fixture.document.querySelector('#fp').onchange({target:{value:PAGE_B}});
    else if(change==='resource')await fixture.document.querySelector('#fr').onchange({target:{value:'comment'}});
    else await fixture.document.querySelector('#fs').onchange({target:{value:'review'}});
    const count=fixture.calls.length;await row.onclick();assert.equal(fixture.calls.length,count,'Detached '+change+' row must not request detail in the current selection');
  }
});

test('older same-actor workspace refresh cannot replace the latest Page authorization metadata',async()=>{
  const old=inboxDeferred(),latest=inboxDeferred();let reads=0;
  const fixture=await app({workspaceLoad:()=>{reads++;return reads===1?undefined:reads===2?old.promise:latest.promise;}});
  const refresh=fixture.document.querySelector('#inbox-refresh'),first=refresh.onclick();await flush();const second=refresh.onclick();await flush();
  const freshState=structuredClone(fixture.workspace),staleState=structuredClone(fixture.workspace);
  freshState.pages[0].name='LATEST_VALID_WORKSPACE';staleState.pages[0].name='STALE_AUTHORIZATION_WORKSPACE';
  latest.resolve(freshState);await second;old.resolve(staleState);await first;
  assert.equal(fixture.workspaceLoads.length,3);assert.match(fixture.document.querySelector('#social-pane').innerHTML,/LATEST_VALID_WORKSPACE/);assert.doesNotMatch(fixture.document.querySelector('#social-pane').innerHTML,/STALE_AUTHORIZATION_WORKSPACE/);
});


test('Page reply denial visibly disables both approval and generic-mode send despite retained global grants',async()=>{
  const fixture=await app();await openFirst(fixture);await fixture.document.querySelector('#suggest').onclick();
  const area=fixture.document.querySelector('#thread').querySelector('textarea'),approve=fixture.document.querySelector('#approve'),send=fixture.document.querySelector('#send');
  assert.equal(approve.disabled,false);
  const access={user_id:'u1',can_read:true,can_reply:false,can_assign:true};fixture.workspace.pages[0].access.push(access);area.oninput();
  assert.equal(approve.disabled,true);assert.equal(area.disabled,true);
  access.can_reply=true;area.oninput();await approve.onclick();assert.equal(send.disabled,false,'Fixture must exercise the generic legacy mode rather than the release-wide send kill switch');
  access.can_reply=false;area.oninput();assert.equal(send.disabled,true);
  const count=fixture.calls.length;await send.onclick();assert.equal(fixture.calls.length,count);
});

test('saved replies remain private when the initial AI permission or feature flag is denied',async()=>{
  for(const denied of ['permission','flag']){
    const fixture=await app({permissions:denied==='permission'?['social_inbox.read']:null,configure:workspace=>{
      workspace.saved.push({id:'private-saved',title:'PRIVATE_AI_SAVED_REPLY',content:'Private organization answer'});
      if(denied==='flag')workspace.flags.momo_ai_ui=false;
    }});
    assert.ok(aiInputs(fixture).every(control=>control.disabled));
    assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/PRIVATE_AI_SAVED_REPLY|Private organization answer/);
    assert.equal(fixture.aiCalls.length,0);
  }
});

test('revoked AI access clears previously rendered transcript and saved replies before refusing another save',async()=>{
  for(const revoked of ['actor','permission','flag']){
    const grants=['social_inbox.read','ai_assistant.use','ai_suggestions.create'];
    const fixture=await app({permissions:grants,configure:workspace=>workspace.saved.push({id:'private-saved',title:'PRIVATE_AI_SAVED_REPLY',content:'Private organization answer'})});
    await aiSubmit(fixture,'PRIVATE_PREVIOUS_AI_QUERY');
    assert.equal(fixture.document.querySelector('#ai-log').children.length,2);
    assert.match(fixture.document.querySelector('#saved-replies').innerHTML,/PRIVATE_AI_SAVED_REPLY/);
    if(revoked==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'replacement-actor'}});
    else if(revoked==='permission')grants.splice(grants.indexOf('ai_assistant.use'),1);
    else fixture.workspace.flags.momo_ai_ui=false;
    await fixture.document.querySelector('#save-ai').onclick();
    assert.equal(fixture.document.querySelector('#ai-log').children.length,0,'Previous AI transcript must be removed after '+revoked+' revocation');
    assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/PRIVATE_AI_SAVED_REPLY|Private organization answer/);
    assert.ok(aiInputs(fixture).every(control=>control.disabled));
    assert.equal(fixture.aiCalls.filter(call=>call.operation==='save').length,0);
  }
});

test('failed workspace refresh clears stale Inbox authorization and permits only an explicit successful retry',async()=>{
  let reads=0;
  const fixture=await app({workspaceLoad:()=>{if(++reads===2)throw new Error('Synthetic workspace refresh unavailable');},configure:workspace=>workspace.saved.push({id:'private-saved',title:'PRIVATE_AI_SAVED_REPLY',content:'Private organization answer'})});
  await openFirst(fixture);
  const row=fixture.document.querySelectorAll('[data-context-id]')[0],suggest=fixture.document.querySelector('#suggest'),pageSelector=fixture.document.querySelector('#fp');
  assert.match(fixture.document.querySelector('#thread').querySelector('.thread-messages').innerHTML,/Page A fixture/);
  await assert.doesNotReject(fixture.document.querySelector('#inbox-refresh').onclick());
  assert.equal(Boolean(fixture.document.querySelector('#thread').querySelector('.thread-messages')),false);
  assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,0);
  assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/PRIVATE_AI_SAVED_REPLY/);
  assert.ok(aiInputs(fixture).every(control=>control.disabled));
  const count=fixture.calls.length;
  await row.onclick();await suggest.onclick();await pageSelector.onchange({target:{value:PAGE_B}});
  assert.equal(fixture.calls.length,count,'Old Page metadata must not authorize requests after refresh failure');
  await fixture.document.querySelector('#inbox-refresh').onclick();
  assert.ok(aiInputs(fixture).every(control=>!control.disabled));
  assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,1);
  assert.equal(fixture.calls.at(-1).pageId,PAGE_B);
});

test('actor replacement before workspace refresh clears previous private UI without fetching another workspace',async()=>{
  const fixture=await app({configure:workspace=>workspace.saved.push({id:'private-saved',title:'PRIVATE_AI_SAVED_REPLY',content:'Private organization answer'})});
  await openFirst(fixture);await aiSubmit(fixture,'PRIVATE_PREVIOUS_AI_QUERY');
  const count=fixture.calls.length;
  fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,organizationId:'replacement-organization'}});
  await fixture.document.querySelector('#inbox-refresh').onclick();
  assert.equal(fixture.workspaceLoads.length,1);assert.equal(fixture.calls.length,count);
  assert.equal(Boolean(fixture.document.querySelector('#thread').querySelector('.thread-messages')),false);
  assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,0);
  assert.equal(fixture.document.querySelector('#ai-log').children.length,0);
  assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/PRIVATE_AI_SAVED_REPLY/);
});

test('workspace refresh respects a newly disabled Social Inbox feature instead of rebuilding the Inbox',async()=>{
  const fixture=await app();await openFirst(fixture);const count=fixture.calls.length;
  fixture.workspace.flags.social_inbox_ui=false;
  await fixture.document.querySelector('#inbox-refresh').onclick();
  assert.match(fixture.document.querySelector('#social-pane').innerHTML,/Чат шүүх хэсгийг идэвхжүүлээгүй/);
  assert.equal(Boolean(fixture.document.querySelector('#fp')),false);
  assert.equal(fixture.calls.length,count);assert.ok(aiInputs(fixture).every(control=>!control.disabled));
});

test('workspace refresh settling after actor or organization replacement removes both previous private views',async()=>{
  for(const outcome of ['success','failure'])for(const changed of ['actor','organization']){
    const pending=deferred();let reads=0;
    const fixture=await app({workspaceLoad:()=>++reads===1?undefined:pending.promise,configure:workspace=>workspace.saved.push({id:'private-saved',title:'PRIVATE_AI_SAVED_REPLY',content:'Private organization answer'})});
    await openFirst(fixture);await aiSubmit(fixture,'PRIVATE_PREVIOUS_AI_QUERY');
    const row=fixture.document.querySelectorAll('[data-context-id]')[0],count=fixture.calls.length;
    const refresh=fixture.document.querySelector('#inbox-refresh').onclick();await flush();
    assert.equal(fixture.document.querySelector('#ai-log').children.length,2);
    assert.ok(fixture.document.querySelector('#thread').querySelector('.thread-messages'));
    if(changed==='actor')fixture.replaceAuth({...fixture.auth,profile:{...fixture.auth.profile,id:'replacement-actor'}});
    else fixture.auth.profile.organizationId='replacement-organization';
    if(outcome==='success')pending.resolve(fixture.workspace);else pending.reject(new Error('Synthetic old-actor refresh failure'));
    await refresh;
    assert.equal(Boolean(fixture.document.querySelector('#thread').querySelector('.thread-messages')),false,changed+' '+outcome+' must clear old Inbox');
    assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,0);
    assert.equal(fixture.document.querySelector('#ai-log').children.length,0,changed+' '+outcome+' must clear old AI transcript');
    assert.doesNotMatch(fixture.document.querySelector('#saved-replies').innerHTML,/PRIVATE_AI_SAVED_REPLY/);
    assert.ok(aiInputs(fixture).every(control=>control.disabled));
    await row.onclick();assert.equal(fixture.calls.length,count);assert.equal(fixture.workspaceLoads.length,2);
  }
});

test('older same-actor workspace completion or failure cannot clear a newer valid Inbox and AI view',async()=>{
  for(const outcome of ['success','failure']){
    const old=deferred(),latest=deferred();let reads=0;
    const fixture=await app({workspaceLoad:()=>++reads===1?undefined:reads===2?old.promise:latest.promise});
    await openFirst(fixture);await aiSubmit(fixture,'Initial synthetic query');
    const refresh=fixture.document.querySelector('#inbox-refresh'),first=refresh.onclick();await flush();const second=refresh.onclick();await flush();
    latest.resolve(fixture.workspace);await second;
    await fixture.document.querySelectorAll('[data-context-id]')[0].onclick();await aiSubmit(fixture,'Latest authorized synthetic query');
    const thread=fixture.document.querySelector('#thread').querySelector('.thread-messages'),transcript=fixture.document.querySelector('#ai-log').children.map(message=>message.textContent),count=fixture.calls.length;
    assert.ok(thread);assert.equal(transcript.length,4);
    if(outcome==='success')old.resolve(fixture.workspace);else old.reject(new Error('Synthetic stale refresh failure'));
    await first;
    assert.equal(fixture.document.querySelector('#thread').querySelector('.thread-messages'),thread);
    assert.deepEqual(fixture.document.querySelector('#ai-log').children.map(message=>message.textContent),transcript);
    assert.equal(fixture.document.querySelectorAll('[data-context-id]').length,1);
    assert.ok(aiInputs(fixture).every(control=>!control.disabled));
    assert.equal(fixture.calls.length,count);assert.equal(fixture.errors.length,0);
  }
});
