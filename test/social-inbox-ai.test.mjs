import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script=readFileSync(new URL('../dist/social-service.js',import.meta.url),'utf8');
const PAGE='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222';
const plain=value=>JSON.parse(JSON.stringify(value));
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};
function fixture({draft=null,phase9=false}={}) {
  const window={__NEXERP_CONFIG__:{phase9Messaging:phase9}};
  runInNewContext(script,{window,crypto:{randomUUID:()=> 'synthetic-operation'}});
  const context={id:'synthetic-conversation',pageId:'12345',channel:'messenger',version:1,basisId:'customer-message-2',status:'review',paused:false,replyAllowed:true,
    messages:[{id:'customer-message-1',seq:1,direction:'in',text:'Өмнөх зохиомол асуулт'},{id:'bot-message-1',seq:2,direction:'out',text:'Өмнөх зохиомол хариу'},
      {id:'customer-message-2',seq:3,direction:'in',text:'Туршилтын аяга ямар үнэтэй вэ?'}],replies:draft?[draft]:[]};
  const calls=[],previews=[];
  let beforeEdit=null,beforeSuggest=null;
  const session=new window.MomoSocialInboxSession({invoke:async body=>{
    calls.push(plain(body));
    let data;
    if(body.action==='detail')data=context;
    else if(body.action==='suggest'){
      beforeSuggest?.();
      data=context.replies.at(-1);
      if(!data){data={id:'synthetic-reply',conversationId:context.id,basisId:context.basisId,text:'Дүрмийн зохиомол санал',state:'draft',source:'rules-v1',model:null,version:1};context.replies.push(data);}
    }else if(body.action==='edit'){
      beforeEdit?.();
      data=context.replies.find(reply=>reply.id===body.reply.id);
      if(!data||data.version!==body.reply.version||data.basisId!==context.basisId)throw Object.assign(new Error('Synthetic version/basis conflict'),{code:'version_conflict'});
      Object.assign(data,{text:body.reply.text,state:'draft',version:data.version+1});
    }else throw new Error('AI action must not approve, send, or bypass the draft API: '+body.action);
    return{ok:true,data:plain(data),meta:{pageId:PAGE}};
  }});
  session.selectPage(PAGE);
  const preview=async(pageId,input)=>{previews.push(plain({pageId,...input}));return{text:'Туршилтын аяга 12000₮.',source:'render-gateway',model:'synthetic-model',needsReview:true};};
  return{session,context,calls,previews,preview,editRace:callback=>beforeEdit=callback,suggestRace:callback=>beforeSuggest=callback};
}
const existing=()=>({id:'synthetic-reply',conversationId:'synthetic-conversation',basisId:'customer-message-2',text:'Ажилтны хадгалсан ноорог',state:'draft',source:'rules-v1',model:null,version:3});

test('AI draft uses only latest incoming message and existing authenticated draft/edit operations; never approves or sends',async()=>{
  const f=fixture({phase9:true});
  const result=await f.session.createAiDraft(plain(f.context),{preview:f.preview});
  assert.deepEqual(f.previews,[{pageId:PAGE,channel:'messenger',message:'Туршилтын аяга ямар үнэтэй вэ?'}]);
  assert.deepEqual(f.calls.map(call=>call.action),['detail','detail','suggest','detail','edit']);
  assert.deepEqual(f.calls.find(call=>call.action==='suggest'),{action:'suggest',id:f.context.id,basisId:'customer-message-2',pageId:PAGE,resource:'messenger'});
  assert.deepEqual(f.calls.at(-1).reply,{id:'synthetic-reply',version:1,text:'Туршилтын аяга 12000₮.'});
  assert.equal(result.data.state,'draft');assert.equal(result.data.version,2);assert.equal(result.preview.needsReview,true);
  assert.ok(f.calls.every(call=>call.pageId===PAGE&&call.resource==='messenger'));
});

test('an existing observed draft is edited by its original version without creating a second draft',async()=>{
  const f=fixture({draft:existing()});
  const result=await f.session.createAiDraft(plain(f.context),{preview:f.preview});
  assert.deepEqual(f.calls.map(call=>call.action),['detail','detail','edit']);
  assert.equal(f.calls.at(-1).reply.version,3);assert.equal(result.data.version,4);
});

test('late out-of-order webhook never replaces the exact basis text; missing basis and paused context fail before preview',async()=>{
  const f=fixture();
  f.context.messages[2].createdAt=3000;
  f.context.messages.push({id:'late-old-webhook',seq:99,direction:'in',createdAt:1000,text:'Хожуу ирсэн хуучин асуулт'});
  await f.session.createAiDraft(plain(f.context),{preview:f.preview});
  assert.equal(f.previews[0].message,'Туршилтын аяга ямар үнэтэй вэ?');
  assert.notEqual(f.previews[0].message,f.context.messages.at(-1).text);
  const missing=fixture();missing.context.messages=missing.context.messages.filter(message=>message.id!==missing.context.basisId);
  await assert.rejects(missing.session.createAiDraft(plain(missing.context),{preview:missing.preview}),{code:'ai_message_required'});
  assert.equal(missing.previews.length,0);assert.equal(missing.calls.length,0);
  const paused=fixture();paused.context.paused=true;
  await assert.rejects(paused.session.createAiDraft(plain(paused.context),{preview:paused.preview}),{code:'ai_draft_conflict'});
  assert.equal(paused.previews.length,0);assert.equal(paused.calls.length,0);
});

test('new customer message or a concurrent human edit during generation prevents AI persistence',async()=>{
  for(const change of [context=>{context.version++;context.basisId='new-customer-message';},context=>{context.replies[0].version++;context.replies[0].text='Шинэ хүний засвар';}]){
    const f=fixture({draft:existing()}),view=plain(f.context);
    await assert.rejects(f.session.createAiDraft(view,{preview:async()=>{change(f.context);return{text:'AI old text'};}}),{code:'ai_draft_conflict'});
    assert.deepEqual(f.calls.map(call=>call.action),['detail','detail']);
    assert.ok(!f.context.replies.some(reply=>reply.text==='AI old text'));
  }
});

test('stale visible context is rejected before a paid preview and approved replies are never overwritten',async()=>{
  const stale=fixture(),view=plain(stale.context);stale.context.version++;
  await assert.rejects(stale.session.createAiDraft(view,{preview:stale.preview}),{code:'ai_draft_conflict'});assert.equal(stale.previews.length,0);
  const approved=fixture({draft:{...existing(),state:'approved'}});
  await assert.rejects(approved.session.createAiDraft(plain(approved.context),{preview:approved.preview}),{code:'ai_draft_conflict'});
  assert.equal(approved.calls.length,0);assert.equal(approved.previews.length,0);
});

test('Page or editor/authorization changes while preview waits suppress its result without a draft mutation',async()=>{
  for(const changedPage of [true,false]){
    const f=fixture(),wait=deferred();let current=true;
    const pending=f.session.createAiDraft(plain(f.context),{preview:()=>wait.promise,isCurrent:()=>current});
    await new Promise(resolve=>setImmediate(resolve));
    if(changedPage)f.session.selectPage(OTHER);else current=false;
    wait.resolve({text:'Old-page AI text'});
    await assert.rejects(pending,{code:'selection_changed'});
    assert.deepEqual(f.calls.map(call=>call.action),['detail']);assert.equal(f.context.replies.length,0);
  }
});

test('a newly returned draft is rechecked and cannot replace a concurrently edited or generated reply',async()=>{
  for(const replacement of [{...existing(),version:2},{...existing(),version:1,source:'render-gateway',model:'synthetic-model'}]){
    const f=fixture();f.suggestRace(()=>f.context.replies.push(replacement));
    await assert.rejects(f.session.createAiDraft(plain(f.context),{preview:f.preview}),{code:'ai_draft_conflict'});
    assert.ok(!f.calls.some(call=>call.action==='edit'));assert.equal(replacement.text,'Ажилтны хадгалсан ноорог');
  }
});

test('atomic edit CAS handles the final race without retrying with an unseen newer draft version',async()=>{
  const f=fixture({draft:existing()});f.editRace(()=>{f.context.replies[0].version++;f.context.replies[0].text='Хүний сүүлийн засвар';});
  await assert.rejects(f.session.createAiDraft(plain(f.context),{preview:f.preview}),{code:'version_conflict'});
  assert.equal(f.calls.filter(call=>call.action==='edit').length,1);assert.equal(f.context.replies[0].text,'Хүний сүүлийн засвар');
});

test('comment preview uses the public comment text and malformed generated output never reaches storage',async()=>{
  const f=fixture();f.context.channel='comment';f.context.text='Зохиомол нийтийн асуулт';f.session.selectPage(PAGE,'comment');
  await assert.rejects(f.session.createAiDraft(plain(f.context),{preview:async(pageId,input)=>{
    assert.equal(pageId,PAGE);assert.deepEqual(plain(input),{channel:'comment',message:'Зохиомол нийтийн асуулт'});return{text:'x'.repeat(2001)};
  }}),{code:'invalid_ai_draft'});
  assert.deepEqual(f.calls.map(call=>call.action),['detail']);
});
