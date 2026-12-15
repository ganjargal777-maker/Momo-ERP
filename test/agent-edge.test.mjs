import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentManagementHandler } from '../supabase/functions/agent-management/handler.mjs';

const ORG='11000000-0000-4000-8000-000000000001', ACTOR='11000000-0000-4000-8000-000000000002';
const PAGE='11000000-0000-4000-8000-000000000003', SOURCE='11000000-0000-4000-8000-000000000004';
const SETTINGS='11000000-0000-4000-8000-000000000005', OTHER='22000000-0000-4000-8000-000000000001';
const PRODUCT='11000000-0000-4000-8000-000000000006';
const JWT='synthetic.private.jwt', KEY='synthetic-openai-key-not-real', META='synthetic-meta-page-token';
const GATEWAY='https://synthetic-agent.onrender.com/internal/ai', GATEWAY_TOKEN='synthetic-shared-gateway-token-abcdefghijklmnopqrstuvwxyz';
const TOKEN_USAGE={inputTokens:100,outputTokens:10,cachedInputTokens:20,totalTokens:110,costUsdEstimate:0.000131,pricing:{inputUsdPerMillion:1,outputUsdPerMillion:5,cachedInputUsdPerMillion:0.05}};
const gatewayReply=()=>Response.json({ok:true,text:'Синтетик аяга 12000₮.',needsReview:false,source:'openai-responses',model:'synthetic-render-model',usage:TOKEN_USAGE});
function gatewayFetch(url,init) {
  assert.equal(init.headers.Authorization,`Bearer ${GATEWAY_TOKEN}`);assert.equal(init.headers['x-organization-id'],ORG);assert.equal(init.redirect,'error');
  if(String(url)===GATEWAY+'/status'){assert.equal(init.method,'GET');return Response.json({ok:true,configured:true,autoReply:false,model:'synthetic-render-model',pricing:TOKEN_USAGE.pricing});}
  assert.equal(String(url),GATEWAY+'/draft');assert.equal(init.method,'POST');return gatewayReply();
}
const settings={schema:'momo.agent.v1',revision:1,kind:'settings',name:'Синтетик туслах',instructions:'Зөвхөн баталгаатай мэдээлэл хэл.',enabled:true,messengerEnabled:true,commentsEnabled:true};
const source={schema:'momo.agent.v1',revision:1,kind:'product',title:'Синтетик аяга',text:'Үнэ 12000₮. Цагаан өнгөтэй.',url:'',enabled:true};
const managed=(id,marker,content)=>({id,organization_id:ORG,page_id:PAGE,title:content.title||content.name,answer:JSON.stringify(content),is_active:true,updated_at:'2026-12-14T05:00:00Z',source_reply_id:marker});
const complete=text=>Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({text,needsReview:false})}]}]});

function fixture(options={}) {
  const state={revoked:false,writes:[],rows:options.empty?[]:[managed(SETTINGS,'momo-agent:settings:v1',{...settings,...options.settings}),managed(SOURCE,'momo-agent:source:v1',{...source,...options.source})]};
  state.productsRead=options.productsRead!==false;state.inventoryRead=options.inventoryRead!==false;
  state.products=[{id:PRODUCT,organization_id:ORG,name:'Синтетик ERP аяга',sku:'SYN-CUP',sale_price:12000,discount_price:10000,is_active:true,updated_at:'2026-12-15T01:00:00Z'}];state.stock=options.stock??7;state.balances=options.balances??[];
  const calls=[],queries=[],clients=[],rpc=[];
  const env={SUPABASE_URL:'http://127.0.0.1:54321',SUPABASE_ANON_KEY:'synthetic-public-key',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service-role-never-used',
    OPENAI_API_KEY:KEY,AGENT_AI_MODEL:'synthetic-test-model',AGENT_META_PAGE_ID:'12345',AGENT_META_PAGE_TOKEN:META,AGENT_ALLOWED_ORIGINS:'http://localhost:4173',...options.env};
  let profiles=0;
  const createClient=(url,key,config)=>{
    clients.push({url,key,config});assert.equal(key,env.SUPABASE_ANON_KEY,'Only caller public client may be created.');
    assert.equal(config.global.headers.Authorization,`Bearer ${JWT}`);
    return {auth:{getUser:async token=>{assert.equal(token,JWT);if(options.authHang)return new Promise(()=>{});return {data:{user:options.badJwt?null:{id:ACTOR,is_anonymous:options.anonymous===true}},error:null};}},
      rpc:async(name,args)=>{rpc.push({name,args});if(options.rpcError)return {error:{message:KEY+META}};
        if(name==='has_permission') {assert.ok(['ai_assistant.use','ai_suggestions.create','products.read','inventory.read'].includes(args.required_permission));return {data:!state.revoked&&!(options.readOnly&&args.required_permission==='ai_suggestions.create')&&(args.required_permission!=='products.read'||state.productsRead)&&(args.required_permission!=='inventory.read'||state.inventoryRead)};}
        if(name==='core_product_stock')return {data:state.products.filter(row=>args.product_ids.includes(row.id)&&row.is_active).map(row=>({product_id:row.id,quantity:state.stock}))};
        assert.equal(name,'can_access_social_page');assert.ok(['read','reply'].includes(args.required_action));
        return {data:args.target_page===PAGE&&options.noPageAccess!==true&&!state.revoked};},
      from:table=>{
        const query={table,filters:[],bounds:[]};queries.push(query);let operation='select',payload;
        query.select=columns=>{query.columns=columns;return query;};query.eq=(name,value)=>{query.filters.push([name,value]);return query;};
        query.in=(name,value)=>{query.filters.push([name,value]);return query;};query.limit=value=>{query.limitValue=value;return query;};
        query.order=()=>query;query.or=value=>{query.search=value;return query;};
        query.gte=(name,value)=>{query.bounds.push([name,'gte',value]);return query;};query.lt=(name,value)=>{query.bounds.push([name,'lt',value]);return query;};
        query.insert=value=>{operation='insert';payload=structuredClone(value);return query;};query.update=value=>{operation='update';payload=structuredClone(value);return query;};
        const resolve=async()=>{
          if(table==='profiles') {profiles++;return {data:{organization_id:options.changedTenant&&profiles>1?OTHER:ORG,status:options.inactive||state.revoked?'disabled':'active'},error:options.sessionRevoked?{code:'42501',message:'private-session-not-live'}:null};}
          if(table==='facebook_pages') return {data:{id:PAGE,organization_id:options.foreignPage?OTHER:ORG,is_active:options.disabledPage!==true,external_page_id:'12345'},error:null};
          if(table==='inventory_balances')return options.balancesDenied?{error:{code:'42501'}}:{data:structuredClone(state.balances.filter(row=>query.filters.every(([name,value])=>Array.isArray(value)?value.includes(row[name]):row[name]===value)))};
          if(table==='products')return {data:structuredClone(state.products.filter(row=>query.filters.every(([name,value])=>Array.isArray(value)?value.includes(row[name]):row[name]===value)))};
          if(table==='social_knowledge_entries') {
            if(options.knowledgeDenied)return {error:{code:'42501',message:JWT}};
            const selected=state.rows.filter(row=>query.filters.every(([name,value])=>Array.isArray(value)?value.includes(row[name]):row[name]===value)&&query.bounds.every(([name,operator,value])=>operator==='gte'?row[name]>=value:row[name]<value)).slice(0,query.limitValue||Infinity);
            if(operation==='insert') {
              if(payload.source_reply_id==='momo-agent:usage:v1'&&options.usageWriteDenied)return {error:{code:'42501',message:'synthetic ledger unavailable'}};
              if(state.rows.some(row=>row.id===payload.id))return {error:{code:'23505'}};
              state.rows.push(payload);state.writes.push(operation);return {data:{id:payload.id}};
            }
            if(operation==='update') {
              if(!selected.length)return {data:null};
              Object.assign(selected[0],payload);state.writes.push(operation);return {data:{id:payload.id}};
            }
            return {data:structuredClone(selected)};
          }
          throw new Error('Unexpected table');
        };
        query.single=resolve;query.maybeSingle=resolve;query.then=(yes,no)=>resolve().then(yes,no);return query;
      }};
  };
  const fetchImpl=async(url,init)=>{
    calls.push({url:String(url),init});
    if(options.providerHang)return new Promise(()=>{});
    if(options.fetch) return options.fetch(url,init,state,calls);
    if(String(url).startsWith('https://graph.facebook.com/'))return Response.json({id:'12345_9001',from:{id:'12345'},message:'Синтетик пост\nҮнэ 12000₮.'});
    assert.equal(String(url),'https://api.openai.com/v1/responses');return complete('Синтетик аяга 12000₮.');
  };
  const handler=createAgentManagementHandler({createClient,env,fetchImpl,timeoutMs:options.timeoutMs??1000,providerTimeoutMs:options.providerTimeoutMs??500,now:()=>new Date('2026-12-15T04:00:00Z')});
  const submit=(body={action:'status',pageId:PAGE},override={})=>handler(new Request('http://localhost/functions/v1/agent-management',{
    method:override.method||'POST',headers:{Origin:override.origin||'http://localhost:4173',Authorization:override.authorization??`Bearer ${JWT}`,'Content-Type':override.contentType||'application/json'},
    ...((override.method||'POST')==='POST'?{body:override.raw??JSON.stringify(body)}:{}),
  }));
  const read=async response=>{const body=await response.json();assert.equal(body.requestId,response.headers.get('x-request-id'));
    for(const secret of [KEY,META,JWT,env.SUPABASE_SERVICE_ROLE_KEY,env.AGENT_AI_GATEWAY_TOKEN].filter(Boolean))assert.ok(!JSON.stringify(body).includes(secret),'No secret may enter an HTTP response.');
    return {status:response.status,body};};
  return {state,calls,clients,queries,rpc,env,submit,read};
}

test('Agent status uses caller JWT and live RLS gates without provider requests or privileged clients',async()=>{
  const f=fixture();const r=await f.read(await f.submit());assert.equal(r.status,200);
  assert.deepEqual(r.body.capabilities,{aiConfigured:true,facebookConfigured:true,model:'synthetic-test-model',suggestionOnly:true,gatewayConfigured:false,aiBackend:'direct'});
  assert.equal(f.clients.length,1);assert.equal(f.calls.length,0);
  assert.ok(f.queries.some(q=>q.table==='profiles'));assert.ok(f.rpc.some(q=>q.name==='can_access_social_page'&&q.args.required_action==='read'));
});

test('unconfigured AI/model and a token bound to another Page are reported honestly',async()=>{
  const f=fixture({env:{OPENAI_API_KEY:'',AGENT_AI_MODEL:'',AGENT_META_PAGE_ID:'67890'}});const r=await f.read(await f.submit());
  assert.equal(r.status,200);assert.deepEqual(r.body.capabilities,{aiConfigured:false,facebookConfigured:false,model:null,suggestionOnly:true,gatewayConfigured:false,aiBackend:'none'});assert.equal(f.calls.length,0);
  const draft=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(draft.status,200);assert.equal(draft.body.source,'verified-data-draft');assert.equal(draft.body.model,null);
  assert.equal(f.calls.length,0);
});

test('Origin, HTTP method, JWT and malformed body are rejected before external calls',async()=>{
  const f=fixture();
  assert.equal((await f.submit(undefined,{origin:'https://outside.invalid'})).status,403);
  assert.equal((await f.submit(undefined,{method:'GET'})).status,405);
  assert.equal((await f.submit(undefined,{authorization:''})).status,401);
  assert.equal((await f.submit(undefined,{raw:'{"bad":'})).status,400);
  assert.equal((await f.submit({action:'status',pageId:PAGE,organizationId:OTHER})).status,400);
  assert.equal((await f.submit(undefined,{contentType:'text/plain'})).status,415);assert.equal(f.calls.length,0);
});

test('anonymous, inactive, revoked-session, cross-tenant and Page-denied callers fail closed',async()=>{
  for(const options of [{anonymous:true},{badJwt:true},{inactive:true},{sessionRevoked:true},{foreignPage:true},{noPageAccess:true},{disabledPage:true},{rpcError:true}]) {
    const f=fixture(options);const r=await f.read(await f.submit());assert.ok([401,403].includes(r.status),JSON.stringify(options));assert.equal(f.calls.length,0);
  }
});

test('a viewer can read status but cannot import or request a paid preview',async()=>{
  const f=fixture({readOnly:true});assert.equal((await f.submit()).status,200);
  assert.equal((await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE})).status,403);
  assert.equal((await f.submit({action:'import',pageId:PAGE,kind:'post',reference:'9001'})).status,403);assert.equal(f.calls.length,0);
});

test('preview uses saved scoped knowledge, system/admin instruction separation and minimized customer text',async()=>{
  const f=fixture();const message='Аяга хэд вэ?\nУтас: 99112233\nХаяг: БЗД жишээ байр\nmail@example.invalid';
  const r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message,sourceId:SOURCE}));
  assert.equal(r.status,200);assert.equal(r.body.source,'openai-responses');assert.equal(r.body.text,'Синтетик аяга 12000₮.');
  assert.equal(f.calls.length,1);const call=f.calls[0],body=JSON.parse(call.init.body);
  assert.equal(call.url,'https://api.openai.com/v1/responses');assert.equal(call.init.redirect,'error');assert.equal(body.store,false);
  assert.equal(body.input[0].role,'system');assert.equal(body.input[1].role,'developer');assert.equal(body.input[2].role,'user');
  assert.ok(!JSON.stringify(body.input.slice(0,2)).includes(source.text));const input=JSON.parse(body.input[2].content);
  assert.equal(input.knowledge[0].text,source.text);for(const value of ['99112233','жишээ байр','mail@example.invalid',ACTOR,JWT])assert.ok(!JSON.stringify(input).includes(value));
  assert.ok(f.rpc.filter(call=>call.name==='has_permission'&&call.args.required_permission==='ai_suggestions.create').length>=3);
  assert.ok(f.queries.filter(q=>q.table==='social_knowledge_entries'&&q.columns!=='id').every(q=>q.filters.some(([name,value])=>name==='organization_id'&&value===ORG)&&q.filters.some(([name,value])=>name==='page_id'&&value===PAGE)));
});

test('generic price questions ask for a product without choosing unrelated knowledge or spending an API request',async()=>{
  const f=fixture();const r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'comment',message:'Үнэ хэд вэ?'}));
  assert.equal(r.status,200);assert.equal(r.body.source,'verified-data-draft');assert.equal(r.body.needsReview,true);assert.deepEqual(r.body.matchedSources,[]);assert.equal(f.calls.length,0);
});

test('disabled sources are excluded and disabled AI channels still allow a factual manual draft',async()=>{
  const f=fixture({source:{enabled:false}});assert.equal((await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE})).status,404);assert.equal(f.calls.length,0);
  const g=fixture({settings:{commentsEnabled:false}});const draft=await g.read(await g.submit({action:'preview',pageId:PAGE,channel:'comment',message:'Аяга хэд вэ?',sourceId:SOURCE}));assert.equal(draft.status,200);assert.equal(draft.body.source,'verified-data-draft');assert.equal(g.calls.length,0);
});

test('knowledge changes while the model is running reject stale facts',async()=>{
  const f=fixture({fetch:async(url,init,state)=>{state.rows[1].answer=JSON.stringify({...source,revision:2,text:'Үнэ 14000₮.'});return complete('Синтетик аяга 12000₮.');}});
  const r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(r.status,409);assert.equal(r.body.error.code,'knowledge_changed');assert.ok(!JSON.stringify(r.body).includes('12000'));
});

test('revocation or a tenant change during an outstanding preview suppresses its result',async()=>{
  const f=fixture({fetch:async(url,init,state)=>{state.revoked=true;return complete('Синтетик аяга 12000₮.');}});
  const r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(r.status,403);assert.ok(!JSON.stringify(r.body).includes('12000'));
  const g=fixture({changedTenant:true});assert.equal((await g.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE})).status,403);assert.equal(g.calls.length,0);
});

test('provider failures, secret echoes and public personal-contact output return generic errors',async()=>{
  for(const fetch of [async()=>{throw new Error(KEY+META+JWT);},async()=>new Response(KEY+META,{status:403}),async()=>complete(KEY),async()=>complete('Утас 99112233 руу залгаарай.')]) {
    const f=fixture({fetch});const r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'comment',message:'Аяга хэд вэ?',sourceId:SOURCE}));
    assert.equal(r.status,502);assert.equal(r.body.error.code,'ai_provider_error');
  }
});

test('own Page post imports use fixed Graph GET, verified owner and canonical token-free URL',async()=>{
  const f=fixture();const r=await f.read(await f.submit({action:'import',pageId:PAGE,kind:'post',reference:'https://www.facebook.com/12345/posts/9001'}));
  assert.equal(r.status,200);assert.equal(r.body.source.url,'https://www.facebook.com/12345_9001');assert.equal(r.body.source.text,'Синтетик пост\nҮнэ 12000₮.');
  assert.equal(f.calls.length,1);const call=f.calls[0],url=new URL(call.url);assert.equal(url.origin,'https://graph.facebook.com');assert.equal(url.pathname,'/v27.0/12345_9001');
  assert.equal(call.init.method,'GET');assert.equal(call.init.redirect,'error');assert.equal(call.init.headers.Authorization,`Bearer ${META}`);assert.ok(!call.url.includes(META));
});

test('foreign URLs, mismatched owners and video media are never followed or downloaded',async()=>{
  const f=fixture();assert.equal((await f.submit({action:'import',pageId:PAGE,kind:'post',reference:'https://outside.invalid/private'})).status,400);
  assert.equal((await f.submit({action:'import',pageId:PAGE,kind:'post',reference:'67890_9001'})).status,403);assert.equal(f.calls.length,0);
  const g=fixture({fetch:async()=>Response.json({id:'9001',from:{id:'67890'},description:'Өөр Page-ийн тайлбар',source:'https://video.invalid/private.mp4'})});
  assert.equal((await g.submit({action:'import',pageId:PAGE,kind:'video',reference:'9001'})).status,403);assert.equal(g.calls.length,1);
  const h=fixture({fetch:async()=>Response.json({id:'9001',from:{id:'12345'},description:'Синтетик бичлэгийн тайлбар'})});
  const r=await h.read(await h.submit({action:'import',pageId:PAGE,kind:'video',reference:'https://www.facebook.com/watch/?v=9001'}));
  assert.equal(r.status,200);assert.equal(r.body.source.kind,'video');assert.ok(!new URL(h.calls[0].url).searchParams.get('fields').includes('source'));assert.equal(h.calls.length,1);
});

test('oversized request and a stalled provider have bounded, sanitized outcomes',async()=>{
  const f=fixture();assert.equal((await f.submit(undefined,{raw:JSON.stringify({action:'status',pageId:PAGE,extra:'x'.repeat(65536)})})).status,413);assert.equal(f.calls.length,0);
  const g=fixture({providerHang:true,timeoutMs:40,providerTimeoutMs:20});const start=Date.now();
  const r=await g.read(await g.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(r.status,504);assert.ok(Date.now()-start<1000);
});

test('a rejected overlapping request cannot release another in-flight request lock',async()=>{
  let release;const held=new Promise(resolve=>{release=resolve;});
  const f=fixture({fetch:async()=>{await held;return complete('Синтетик аяга 12000₮.');}});
  const body={action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE};
  const first=f.submit(body);while(f.calls.length===0)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal((await f.submit(body)).status,429);assert.equal((await f.submit(body)).status,429);assert.equal(f.calls.length,1);
  release();assert.equal((await first).status,200);
});

test('authenticated storage saves settings and source, rejects stale versions and archives without deleting',async()=>{
  const f=fixture({empty:true});const call=async(action,input={})=>f.read(await f.submit({action,pageId:PAGE,...input}));
  assert.equal((await call('load')).body.settings.version,0);
  let r=await call('saveSettings',{settings:{expectedVersion:0,name:settings.name,instructions:settings.instructions,enabled:true,messengerEnabled:true,commentsEnabled:true}});
  assert.equal(r.status,200);assert.equal(f.state.rows.length,1);assert.equal(f.state.rows[0].approved_by,ACTOR);assert.equal(f.state.rows[0].organization_id,ORG);
  r=await call('saveSource',{source:{kind:'product',title:source.title,text:source.text,url:'',enabled:true}});assert.equal(r.status,200);
  let loaded=(await call('load')).body;assert.equal(loaded.settings.version,1);assert.equal(loaded.sources.length,1);const saved=loaded.sources[0];
  assert.equal((await call('saveSource',{source:{id:saved.id,expectedVersion:1,kind:'product',title:source.title,text:'Үнэ 14000₮.',url:'',enabled:false}})).status,200);
  assert.equal((await call('saveSource',{source:{id:saved.id,expectedVersion:1,kind:'product',title:source.title,text:'Хуучин үнэ',url:'',enabled:true}})).status,409);
  loaded=(await call('load')).body;assert.equal(loaded.sources[0].text,'Үнэ 14000₮.');assert.equal(loaded.sources[0].enabled,false);
  assert.equal((await call('archiveSource',{id:saved.id,expectedVersion:2})).status,200);
  assert.equal((await call('load')).body.sources.length,0);assert.equal(f.state.rows.length,2);
  assert.equal(f.state.rows.find(row=>row.id===saved.id).source_reply_id,'momo-agent:archived:v1');assert.equal(f.calls.length,0);
});

test('storage mutation rechecks the live profile and rejects viewers or revoked sessions before writing',async()=>{
  const input={action:'saveSettings',pageId:PAGE,settings:{expectedVersion:0,name:settings.name,instructions:settings.instructions,enabled:true,messengerEnabled:true,commentsEnabled:true}};
  for(const options of [{empty:true,readOnly:true},{empty:true,sessionRevoked:true}]) {
    const f=fixture(options);assert.equal((await f.submit(input)).status,403);assert.equal(f.state.writes.length,0);
  }
  const f=fixture({empty:true});f.state.revoked=true;assert.equal((await f.submit(input)).status,403);assert.equal(f.state.writes.length,0);
});

test('an inactive database source stays editable in load but explicit preview rejects it without a model call',async()=>{
  const f=fixture();f.state.rows.find(row=>row.id===SOURCE).is_active=false;
  const loaded=await f.read(await f.submit({action:'load',pageId:PAGE}));
  assert.equal(loaded.status,200);assert.equal(loaded.body.sources.length,1);assert.equal(loaded.body.sources[0].enabled,false);
  const preview=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(preview.status,404);assert.equal(preview.body.error.code,'source_not_found');assert.equal(f.calls.length,0);
});

test('ERP catalog and Page-linked drafts use live server price and stock with no AI key or sends',async()=>{
  const f=fixture({empty:true,env:{OPENAI_API_KEY:'',AGENT_AI_MODEL:''}});
  const call=async(action,input={})=>f.read(await f.submit({action,pageId:PAGE,...input}));
  const catalog=await call('catalog',{query:'аяга'});assert.equal(catalog.status,200);assert.equal(catalog.body.products[0].price,10000);assert.equal(catalog.body.products[0].stock,7);
  assert.ok(f.queries.filter(query=>query.table==='products').every(query=>!query.columns.includes('cost_price')));
  assert.equal((await call('linkProduct',{productId:PRODUCT,price:1})).status,400);
  assert.equal((await call('linkProduct',{productId:PRODUCT})).status,200);
  const loaded=await call('load'),linked=loaded.body.sources[0];assert.equal(loaded.body.settings.enabled,false);assert.equal(linked.erpProductId,PRODUCT);assert.ok(!linked.text.includes('10000'));
  let draft=await call('preview',{channel:'messenger',message:'Үнэ хэд вэ?',sourceId:linked.id});assert.equal(draft.body.source,'verified-data-draft');assert.equal(draft.body.model,null);assert.match(draft.body.text,/10.?000/u);assert.match(draft.body.text,/7 ширхэг/u);
  f.state.products[0].sale_price=18000;f.state.products[0].discount_price=0;f.state.stock=3;
  draft=await call('preview',{channel:'messenger',message:'Үнэ хэд вэ?',sourceId:linked.id});assert.match(draft.body.text,/18.?000/u);assert.match(draft.body.text,/3 ширхэг/u);assert.ok(!/10.?000/u.test(draft.body.text));assert.equal(f.calls.length,0);
});

test('ERP product context carries safe image/code/category and verification time without internal cost',async()=>{
 const f=fixture({empty:true,env:{OPENAI_API_KEY:''}});Object.assign(f.state.products[0],{barcode:'000123',image_url:'https://example.invalid/item.png',category_id:OTHER,category:{name:'Синтетик ангилал'},cost_price:987654321});
 const response=await f.read(await f.submit({action:'catalog',pageId:PAGE,query:'аяга'})),p=response.body.products[0];
 assert.equal(response.status,200);assert.equal(p.imageUrl,'https://example.invalid/item.png');assert.equal(p.barcode,'000123');assert.equal(p.category,'Синтетик ангилал');assert.ok(Number.isFinite(Date.parse(p.verifiedAt)));assert.equal(p.price,10000);assert.equal(p.stock,7);assert.equal(JSON.stringify(response.body).includes('987654321'),false);
 f.state.products[0].image_url='https://example.invalid/item.png?access_token=private';
 const guarded=await f.read(await f.submit({action:'catalog',pageId:PAGE}));assert.equal(guarded.body.products[0].imageUrl,null);
});

test('unavailable ERP facts remain unknown and Page delivery settings work in a standalone factual chat',async()=>{
  const f=fixture({source:{erpProductId:PRODUCT,text:'Хуучин үнэ 99999₮.'},settings:{enabled:false,deliveryConditions:'Зөвхөн Улаанбаатар хотод хүргэнэ.'},inventoryRead:false,env:{OPENAI_API_KEY:''}});
  let draft=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хүргэлттэй юу?',sourceId:SOURCE}));
  assert.match(draft.body.text,/Үлдэгдэл тодорхойгүй/u);assert.ok(!draft.body.text.includes('0 ширхэг'));assert.match(draft.body.text,/Улаанбаатар/u);assert.ok(!draft.body.text.includes('99999'));
  f.state.productsRead=false;
  draft=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.match(draft.body.text,/Үнэ тодорхойгүй/u);assert.ok(!draft.body.text.includes('10000'));assert.equal(draft.body.needsReview,true);assert.equal(f.calls.length,0);
  const catalog=await f.read(await f.submit({action:'catalog',pageId:PAGE,query:'аяга'}));assert.equal(catalog.body.catalogAvailable,false);assert.deepEqual(catalog.body.products,[]);
});

test('delivery conditions persist independently and a linked source can be disabled without accepting client prices',async()=>{
  const f=fixture({empty:true});const call=async(action,input={})=>f.read(await f.submit({action,pageId:PAGE,...input}));
  const saved=await call('saveSettings',{settings:{expectedVersion:0,name:settings.name,instructions:settings.instructions,deliveryConditions:'Хүргэлтийн төлбөрийг ажилтан хаягаар тодруулна.',enabled:false,messengerEnabled:true,commentsEnabled:true}});assert.equal(saved.status,200);
  assert.equal((await call('linkProduct',{productId:PRODUCT})).status,200);let loaded=(await call('load')).body;assert.match(loaded.settings.deliveryConditions,/ажилтан/u);
  const linked=loaded.sources[0];
  assert.equal((await call('saveSource',{source:{id:linked.id,expectedVersion:linked.version,kind:'product',title:'Клиент үнэ',text:'Үнэ 1₮',url:'',enabled:false,erpProductId:PRODUCT,price:1}})).status,400);
  assert.equal((await call('saveSource',{source:{id:linked.id,expectedVersion:linked.version,kind:'product',title:linked.title,text:linked.text,url:'',enabled:false,erpProductId:PRODUCT}})).status,200);
  loaded=(await call('load')).body;assert.equal(loaded.sources[0].enabled,false);assert.equal(loaded.sources[0].erpProductId,PRODUCT);
  assert.equal((await call('preview',{channel:'messenger',message:'Үнэ?',sourceId:linked.id})).status,404);assert.equal(f.calls.length,0);
});

test('Render gateway mode never calls OpenAI directly and records only actual scoped usage metadata',async()=>{
  const f=fixture({env:{AGENT_AI_GATEWAY_URL:GATEWAY,AGENT_AI_GATEWAY_TOKEN:GATEWAY_TOKEN},fetch:gatewayFetch});
  const status=await f.read(await f.submit());assert.equal(status.body.capabilities.aiBackend,'render');assert.equal(status.body.capabilities.gatewayConfigured,true);assert.equal(status.body.capabilities.aiConfigured,true);
  const reply=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'customer-marker аяга хэд вэ? Утас99112233',sourceId:SOURCE}));
  assert.equal(reply.status,200);assert.equal(reply.body.model,'synthetic-render-model');assert.equal(reply.body.usageRecorded,true);assert.deepEqual(reply.body.usage,TOKEN_USAGE);
  assert.equal(f.calls.length,2);assert.equal(f.calls.filter(call=>call.url===GATEWAY+'/status').length,1,'Readiness is cached across status and preview.');assert.ok(f.calls.every(call=>call.url.startsWith(GATEWAY+'/')));
  const sent=JSON.parse(f.calls.find(call=>call.url.endsWith('/draft')).init.body);assert.equal(sent.organizationId,ORG);assert.equal(sent.pageId,PAGE);assert.equal(sent.requestId,reply.body.requestId);
  for(const secret of [KEY,META,JWT,GATEWAY_TOKEN,'99112233'])assert.ok(!JSON.stringify(sent).includes(secret));
  assert.equal(sent.sources[0].text,source.text);
  const ledger=f.state.rows.filter(row=>row.source_reply_id==='momo-agent:usage:v1');assert.equal(ledger.length,1);assert.equal(ledger[0].id,reply.body.requestId);assert.equal(ledger[0].approved_by,ACTOR);
  const metadata=JSON.parse(ledger[0].answer);assert.equal(metadata.schema,'momo.agent.usage.v1');assert.equal(metadata.backend,'render');assert.equal(metadata.pageId,PAGE);
  for(const privateText of [source.text,settings.instructions,'customer-marker','Синтетик аяга 12000₮.'])assert.ok(!ledger[0].answer.includes(privateText));
  const usage=await f.read(await f.submit({action:'usage',pageId:PAGE,period:'day'}));assert.equal(usage.body.usage.calls,1);assert.equal(usage.body.usage.costUsdEstimate,0.000131);assert.equal(usage.body.usage.totalTokens,110);assert.equal(usage.body.usage.periodStart,'2026-12-14T16:00:00.000Z');
});

test('usage is read-scoped by Page and period and distinguishes unknown or bounded totals from zero billing',async()=>{
  const f=fixture({empty:true,readOnly:true});
  const make=(id,usage,overrides={})=>{const stamp='2026-12-15T03:00:00.000Z';return {id,organization_id:ORG,page_id:PAGE,source_reply_id:'momo-agent:usage:v1',created_at:stamp,answer:JSON.stringify({schema:'momo.agent.usage.v1',requestId:id,organizationId:ORG,pageId:PAGE,backend:'render',model:'synthetic-render-model',channel:'messenger',recordedAt:stamp,usage}),...overrides};};
  f.state.rows.push(make(crypto.randomUUID(),TOKEN_USAGE),make(crypto.randomUUID(),{}),make(crypto.randomUUID(),TOKEN_USAGE,{organization_id:OTHER}),make(crypto.randomUUID(),TOKEN_USAGE,{page_id:OTHER}),make(crypto.randomUUID(),TOKEN_USAGE,{created_at:'2026-11-30T15:59:59.000Z'}));
  let response=await f.read(await f.submit({action:'usage',pageId:PAGE,period:'month'}));const usage=response.body.usage;
  assert.equal(response.status,200);assert.equal(usage.periodStart,'2026-11-30T16:00:00.000Z');assert.equal(usage.calls,2);assert.equal(usage.uncostedCalls,1);assert.equal(usage.unknownTokenCalls,1);assert.equal(usage.costUsdEstimate,null);assert.equal(usage.knownCostUsdEstimate,0.000131);assert.equal(usage.inputTokens,null);assert.equal(usage.scope,'recorded-ai-calls');assert.equal(f.calls.length,0);
  assert.equal((await f.submit({action:'usage',pageId:OTHER,period:'day'})).status,403);
  f.state.rows=Array.from({length:1001},()=>make(crypto.randomUUID(),TOKEN_USAGE));
  response=await f.read(await f.submit({action:'usage',pageId:PAGE,period:'day'}));assert.equal(response.body.usage.calls,1000);assert.equal(response.body.usage.partial,true);assert.equal(response.body.usage.costUsdEstimate,null);
});

test('a ledger failure preserves the valid Render draft and explicitly warns that usage is not recorded',async()=>{
  const f=fixture({usageWriteDenied:true,env:{AGENT_AI_GATEWAY_URL:GATEWAY,AGENT_AI_GATEWAY_TOKEN:GATEWAY_TOKEN},fetch:gatewayFetch});
  const reply=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(reply.status,200);assert.equal(reply.body.source,'openai-responses');assert.equal(reply.body.usageRecorded,false);assert.match(reply.body.usageWarning,/хадгалж чадсангүй/u);assert.equal(reply.body.usage.costUsdEstimate,0.000131);assert.equal(f.state.rows.filter(row=>row.source_reply_id==='momo-agent:usage:v1').length,0);
});

test('missing or invalid Render configuration keeps factual drafts working without using a Supabase AI key',async()=>{
  const f=fixture({env:{AGENT_AI_GATEWAY_URL:GATEWAY,AGENT_AI_GATEWAY_TOKEN:GATEWAY_TOKEN},fetch:async()=>Response.json({ok:true,configured:false,autoReply:false,model:null})});
  const reply=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));
  assert.equal(reply.status,200);assert.equal(reply.body.source,'verified-data-draft');assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,GATEWAY+'/status');assert.equal(f.state.rows.filter(row=>row.source_reply_id==='momo-agent:usage:v1').length,0);
  const g=fixture({env:{AGENT_AI_GATEWAY_URL:'https://user:secret@synthetic-agent.onrender.com/internal/ai',AGENT_AI_GATEWAY_TOKEN:GATEWAY_TOKEN}});
  const unavailable=await g.read(await g.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE}));assert.equal(unavailable.body.source,'verified-data-draft');assert.equal(g.calls.length,0);
  const viewer=fixture({readOnly:true,env:{AGENT_AI_GATEWAY_URL:GATEWAY,AGENT_AI_GATEWAY_TOKEN:GATEWAY_TOKEN},fetch:gatewayFetch});assert.equal((await viewer.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Аяга хэд вэ?',sourceId:SOURCE})).status,403);assert.equal(viewer.calls.length,0);
});


test('SIS external stock stays unknown until a real caller-visible ERP balance exists, including verified zero',async()=>{
 const f=fixture({stock:0});f.state.products[0].sis_stock_semantics='external_unreconciled';
 let r=await f.read(await f.submit({action:'catalog',pageId:PAGE,query:'аяга'}));assert.equal(r.status,200);assert.equal(r.body.products[0].stock,null);assert.equal(r.body.products[0].stockKnown,false);
 f.state.balances=[{organization_id:OTHER,product_id:PRODUCT}];r=await f.read(await f.submit({action:'catalog',pageId:PAGE}));assert.equal(r.body.products[0].stockKnown,false);
 f.state.balances=[{organization_id:ORG,product_id:PRODUCT}];r=await f.read(await f.submit({action:'catalog',pageId:PAGE}));assert.equal(r.body.products[0].stock,0);assert.equal(r.body.products[0].stockKnown,true);
 const q=f.queries.filter(q=>q.table==='inventory_balances');assert.ok(q.every(q=>q.columns==='product_id,organization_id'&&!q.columns.includes('quantity')));
 const denied=fixture({balancesDenied:true,balances:[{organization_id:ORG,product_id:PRODUCT}]});denied.state.products[0].sis_stock_semantics='external_unreconciled';r=await denied.read(await denied.submit({action:'catalog',pageId:PAGE}));assert.equal(r.body.products[0].stockKnown,false);
});

test('fresh ERP description reaches linked draft with the unchanged Render fact keys; missing description stays unknown',async()=>{
 let sent;const f=fixture({env:{AGENT_AI_GATEWAY_URL:GATEWAY,AGENT_AI_GATEWAY_TOKEN:GATEWAY_TOKEN},fetch:async(url,init)=>{
  if(String(url).endsWith('/status'))return gatewayFetch(url,init);sent=JSON.parse(init.body);return gatewayFetch(url,init);
 }});
 f.state.rows[1]=managed(SOURCE,'momo-agent:source:v1',{...source,erpProductId:PRODUCT});f.state.products[0].description='SYNTHETIC current ERP material description';f.state.products[0].sis_stock_semantics='external_unreconciled';
 let r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Материал тайлбар?',sourceId:SOURCE}));assert.equal(r.status,200);assert.match(sent.sources[0].text,/current ERP material description/);assert.equal(sent.sources[0].erpFacts.stockKnown,false);
 assert.deepEqual(Object.keys(sent.sources[0].erpFacts).sort(),['id','name','sku','salePrice','discountPrice','price','stock','stockKnown','updatedAt','available','barcode','imageUrl','category','categoryId','verifiedAt'].sort());assert.ok(!JSON.stringify(sent).includes('cost_price'));
 f.state.products[0].description=null;r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Материал тайлбар?',sourceId:SOURCE}));assert.equal(r.status,200);assert.match(sent.sources[0].text,/тайлбар тодорхойгүй/);assert.doesNotMatch(sent.sources[0].text,/current ERP material description/);
});

test('ERP description change during draft rejects stale response even when timestamp stays unchanged',async()=>{
 const f=fixture({fetch:async(url,init,state)=>{state.products[0].description='SYNTHETIC changed description';return complete('old material');}});
 f.state.rows[1]=managed(SOURCE,'momo-agent:source:v1',{...source,erpProductId:PRODUCT});f.state.products[0].description='SYNTHETIC original description';
 const r=await f.read(await f.submit({action:'preview',pageId:PAGE,channel:'messenger',message:'Материал?',sourceId:SOURCE}));assert.equal(r.status,409);assert.equal(r.body.error.code,'erp_product_changed');
});
