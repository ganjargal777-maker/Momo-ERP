/* General personal employee chat. No ERP tools, Page data or browser secrets. */
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SYSTEM='Та MOMO ERP-ийн ажилтны хувийн AI туслах. Хэрэглэгчийн асуултад ойлгомжтой, хэрэгтэй хариул. Хэрэглэгч өөр хэл сонгоогүй бол монголоор харилц. Та ERP database, санхүү, барааны бодит үнэ/үлдэгдэл, бусдын чат, интернет хайлт эсвэл гадаад хэрэгсэлд хандах эрхгүй. Ийм мэдээлэлтэй мэт бүү хэл, бодит үйлдэл хийсэн гэж бүү тайлагна. Хувийн нууц түлхүүр, нууц үг, үйлчилгээний credential бүү нэх. Зөвхөн энэ ажилтны энд бичсэн чатны хүрээнд тусал. Мэдэхгүй зүйлээ тодорхой хэл.';
class Failure extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code;}}
const fail=(status,code,message)=>{throw new Failure(status,code,message);};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
async function boundedJson(source,limit,check){
 const declared=source.headers.get('content-length');if(declared!==null&&(!/^\d+$/u.test(declared)||Number(declared)>limit))fail(413,'body_too_large','Хүсэлт хэт их байна.');
 const reader=source.body?.getReader();if(!reader)fail(400,'invalid_request','JSON хүсэлт шаардлагатай.');const parts=[];let length=0;
 try{for(;;){check();const{done,value}=await reader.read();check();if(done)break;length+=value.byteLength;if(length>limit){await reader.cancel().catch(()=>{});fail(413,'body_too_large','Хүсэлт хэт их байна.');}parts.push(value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(length);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail(400,'invalid_request','JSON бүтэц буруу байна.');}
}
function origins(value){const allowed=new Set(['https://erp.momoshop.mn']);for(const x of String(value||'').split(',').map(x=>x.trim()).filter(Boolean)){const u=new URL(x);if(u.origin!==x||u.username||u.password||!(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))throw Error('origin config');allowed.add(x);}return allowed;}
function rpcFailure(error){if(error?.code==='42501')fail(403,'access_revoked','Эрх эсвэл нэвтрэх session хүчингүй байна.');if(error?.code==='22023')fail(400,'invalid_request','Хүсэлтийн мэдээлэл таарахгүй байна.');if(error?.code==='54000')fail(429,'usage_limit','AI хэрэглээний хязгаарт хүрлээ. Дараа оролдоно уу.');if(error?.code==='40001')fail(409,'request_in_progress','Хариуны төлөв тодорхойгүй эсвэл боловсруулж байна. Чатны түүхээ шинэчилнэ үү.');fail(503,'chat_storage_unavailable','Чат хадгалах үйлчилгээ бэлэн биш байна.');}
export function createEmployeeAiChatHandler({createClient,env=()=>undefined,fetchImpl=fetch,timeoutMs=25000,logger=()=>{}}={}){
 const get=name=>typeof env==='function'?env(name):env?.[name];
 return async request=>{
  const requestId=crypto.randomUUID(),origin=request.headers.get('origin')||'';let allowed;
  const json=(status,data)=>new Response(JSON.stringify({...data,requestId}),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',...(allowed?.has(origin)?{'Access-Control-Allow-Origin':origin}:{})}});
  try{allowed=origins(get('EMPLOYEE_AI_ALLOWED_ORIGINS'));}catch{return json(503,{ok:false,code:'chat_unavailable',error:'AI тохиргоо бэлэн биш байна.'});}
  if(!allowed.has(origin))return json(403,{ok:false,code:'origin_forbidden',error:'Origin зөвшөөрөгдөөгүй.'});
  if(request.method==='OPTIONS')return json(200,{ok:true});if(request.method!=='POST')return json(405,{ok:false,code:'method_not_allowed',error:'POST хүсэлт шаардлагатай.'});
  if(!/^application\/json(?:\s*;|$)/iu.test(request.headers.get('content-type')||''))return json(415,{ok:false,code:'json_required',error:'JSON хүсэлт шаардлагатай.'});
  const controller=new AbortController();let timedOut=false,timer,service,claim,providerStarted=false;
  const check=()=>{if(timedOut||controller.signal.aborted)fail(504,'chat_timeout','Хариу удаж байна. Чатны түүхээ шинэчилж шалгана уу.');};
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{timedOut=true;controller.abort();reject(new Failure(504,'chat_timeout','Хариу удаж байна. Чатны түүхээ шинэчилж шалгана уу.'));},timeoutMs);});
  try{return await Promise.race([timeout,(async()=>{
   const authorization=request.headers.get('authorization');if(!/^Bearer [A-Za-z0-9._~-]{1,4096}$/u.test(authorization||''))fail(401,'unauthorized','Дахин нэвтэрнэ үү.');
   const body=await boundedJson(request,32768,check);check();
   if(!object(body)||!['status','send'].includes(body.action)||Object.keys(body).some(k=>!['action','thread_id','request_id','prompt'].includes(k)))fail(400,'invalid_request','Хүсэлтийн бүтэц буруу байна.');
   if(body.action==='status'&&Object.keys(body).length!==1)fail(400,'invalid_request','Төлөвийн хүсэлт буруу байна.');
   if(body.action==='send'&&(!UUID.test(body.thread_id||'')||!UUID.test(body.request_id||'')||typeof body.prompt!=='string'||body.prompt.trim().length<1||body.prompt.length>4000))fail(400,'invalid_request','Асуулт 1–4000 тэмдэгт байна.');
   const url=get('SUPABASE_URL'),publicKey=get('SUPABASE_PUBLISHABLE_KEY')||get('SUPABASE_ANON_KEY');if(!url||!publicKey)fail(503,'chat_unavailable','AI серверийн тохиргоо бэлэн биш байна.');
   const options={global:{headers:{Authorization:authorization},fetch:(input,init)=>fetchImpl(input,{...init,signal:controller.signal})},auth:{persistSession:false,autoRefreshToken:false}};
   const caller=createClient(url,publicKey,options),identity=await caller.auth.getUser(authorization.slice(7));check();if(identity.error||!UUID.test(identity.data?.user?.id||'')||identity.data.user.is_anonymous===true)fail(401,'unauthorized','Дахин нэвтэрнэ үү.');
   const context=await caller.rpc('employee_ai_chat_context');check();if(context.error)rpcFailure(context.error);const a=context.data;
   if(!object(a)||a.actor_id!==identity.data.user.id||!UUID.test(a.organization_id||'')||!UUID.test(a.session_id||'')||a.general_chat!==true||a.enabled!==true||!Number.isFinite(Date.parse(a.expires_at))||Date.parse(a.expires_at)<=Date.now())fail(403,'access_denied','AI туслахын эрх эсвэл тохиргоо идэвхгүй байна.');
   const apiKey=get('OPENAI_API_KEY'),model=get('EMPLOYEE_AI_MODEL')||get('REPORT_AI_MODEL');const configured=get('EMPLOYEE_AI_ENABLED')==='true'&&typeof apiKey==='string'&&apiKey.trim().length>0&&typeof model==='string'&&/^[A-Za-z0-9._:-]{1,100}$/u.test(model);
   if(body.action==='status')return json(200,{ok:true,data:{enabled:true,generalChat:true,llmConfigured:configured,mode:configured?'personal-ai':'not-configured',historyScope:'own-user',erpDataAccess:false}});
   if(!configured)fail(503,'ai_not_configured','Чөлөөт AI чат серверт тохируулагдаагүй байна. Нууц түлхүүр болон загварыг админ серверт тохируулна.');
   const serviceKey=get('SUPABASE_SERVICE_ROLE_KEY')||get('SUPABASE_SECRET_KEY');if(!serviceKey)fail(503,'chat_storage_unavailable','AI хадгалалтын тохиргоо бэлэн биш байна.');
   service=createClient(url,serviceKey,{global:{fetch:options.global.fetch},auth:options.auth});
   const params={actor_id:a.actor_id,session_id:a.session_id,jwt_expires_at:a.expires_at,thread_id:body.thread_id,request_id:body.request_id,prompt:body.prompt.trim()};
   const started=await service.rpc('employee_ai_chat_claim',params);check();if(started.error)rpcFailure(started.error);if(started.data?.cached===true&&started.data.thread_id===body.thread_id&&started.data.message?.role==='assistant'&&started.data.message.thread_id===body.thread_id&&typeof started.data.message.content==='string'&&started.data.message.content.length<=6000)return json(200,{ok:true,data:{message:started.data.message,cached:true,mode:'personal-ai',erpDataAccess:false}});
   if(started.data?.cached!==false||started.data.thread_id!==body.thread_id||!Array.isArray(started.data.history))fail(503,'chat_storage_unavailable','Чат хадгалах хүсэлтийг баталгаажуулж чадсангүй.');
   claim={actor_id:a.actor_id,request_id:body.request_id};let size=0;const history=[];
   for(const m of [...started.data.history].reverse()){if(!object(m)||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>6000)fail(503,'chat_history_invalid','Чатны түүхийг уншиж чадсангүй.');if(history.length>=20||size+m.content.length>24000)break;size+=m.content.length;history.push({role:m.role,content:m.content});}history.reverse();
   if(history.at(-1)?.role!=='user'||history.at(-1)?.content!==params.prompt)fail(503,'chat_history_invalid','Асуулт чатны түүхтэй таарахгүй байна.');
   providerStarted=true;try{logger({stage:'provider_started'});}catch{}
   const response=await fetchImpl('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',signal:controller.signal,headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},body:JSON.stringify({model,store:false,max_output_tokens:1200,input:[{role:'system',content:SYSTEM},...history]})});check();
   if(response.status===429)fail(429,'provider_rate_limited','AI ачаалалтай байна. Дараа оролдоно уу.');if(!response.ok)fail(response.status===401||response.status===403?503:502,'provider_unavailable','AI үйлчилгээ одоогоор боломжгүй байна.');
   const value=await boundedJson(response,65536,check);check();if(value?.status!=='completed'||value.error||!Array.isArray(value.output))fail(502,'incomplete_answer','AI хариу бүрэн дуусаагүй байна.');
   const content=value.output.filter(x=>x?.type==='message').flatMap(x=>Array.isArray(x.content)?x.content:[]);if(content.some(x=>x?.type==='refusal'))fail(422,'answer_refused','AI энэ асуултад хариулж чадсангүй.');const answer=content.filter(x=>x?.type==='output_text'&&typeof x.text==='string').map(x=>x.text).join('').trim();if(!answer||answer.length>6000)fail(502,'invalid_answer','AI хариуны бүтэц буруу байна.');
   const stored=await service.rpc('employee_ai_chat_finish',{...claim,answer});check();if(stored.error)rpcFailure(stored.error);if(stored.data?.role!=='assistant'||stored.data.thread_id!==body.thread_id||typeof stored.data.content!=='string')fail(503,'chat_storage_unavailable','Хариу хадгалсан төлөвийг баталгаажуулж чадсангүй.');
   return json(200,{ok:true,data:{message:stored.data,cached:false,mode:'personal-ai',erpDataAccess:false}});
  })()]);}catch(error){if(claim&&service&&!timedOut){let releaseTimer;try{await Promise.race([service.rpc('employee_ai_chat_fail',{...claim,uncertain:providerStarted}),new Promise(resolve=>{releaseTimer=setTimeout(resolve,500);})]);}catch{}finally{clearTimeout(releaseTimer);}}
   if(error instanceof Failure)return json(error.status,{ok:false,code:error.code,error:error.message});try{logger({stage:'chat_failed'});}catch{}return json(503,{ok:false,code:'chat_unavailable',error:'AI холболт амжилтгүй. Чатны түүхээ шинэчилж шалгана уу.'});
  }finally{clearTimeout(timer);controller.abort();}
 };
}
