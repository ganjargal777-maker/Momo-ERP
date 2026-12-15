import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
import {createComparisonAnalysisHandler} from '../supabase/functions/report-comparison-analysis/handler.mjs';
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0'),window={};
for(const file of ['report-model.js','product-order-report.js','report-statistics-model.js','report-weekly-comparison.js','report-insights-core.js'])runInNewContext(readFileSync(new URL('../dist/'+file,import.meta.url),'utf8'),{window,Date,Intl});
const M=window.MomoReportModel,A=window.MomoReportStatisticsModel,W=window.MomoReportWeeklyComparison,core=window.MomoReportInsightsCore,models={M,A,W};
const plain=v=>JSON.parse(JSON.stringify(v)),pair=plain(A.periodPair('daily',{current:'2026-12-15',previous:'2026-12-14'}));
const hash=v=>createHash('sha256').update(core.fingerprintInput(v)).digest('hex');
function fixture(options={}){
 const calls=[],providerCalls=[],clients=[],metrics=options.metrics??[{key:'revenue',label:'Борлуулалт',unit:'₮',actual:120,available:true},{key:'expenses',label:'Зардал',unit:'₮',actual:60,available:true}],old=options.old??[{key:'revenue',label:'Борлуулалт',unit:'₮',actual:100,available:true},{key:'expenses',label:'Зардал',unit:'₮',actual:80,available:true}],department={id:id(3),template_key:'marketing'},filters=options.filters??{},data=previous=>({department,manual:{rows:[]},current:{metrics:previous?old:metrics},warnings:[]}),automatic=W.compareAutomatic(data(false),data(true),pair),snapshot={type:'marketing',kind:'daily',comparison:pair,filters,automatic,summary:A.comparePeriods([],[],pair)};
 let contextReads=0;const client={auth:{getUser:async()=>({data:{user:{id:id(2),is_anonymous:options.anonymous??false}},error:null})},from(){throw Error('Never use profile or business table bypass');},rpc:async(name,args)=>{calls.push({name,args});if(name==='report_context'){contextReads++;return{data:{departments:options.denied||options.revokeAfter&&contextReads>1?[]:[department]},error:null};}assert.equal(name,'report_data_summary');assert.equal(args.payload.department_id,id(3));assert.deepEqual(args.payload.filters,filters);return options.rpcDenied?{error:{code:'42501'}}:{data:data(args.payload.from===pair.previous.from),error:null};}};
 const createClient=(url,key,config)=>{clients.push({url,key,config});assert.equal(key,'synthetic-public-key');return client;};
 const fetchImpl=async(url,init)=>{assert.equal(url,'https://api.openai.com/v1/responses');providerCalls.push({url,init});const p=JSON.parse(init.body);assert.equal(p.store,false);assert.equal(p.max_output_tokens,1600);assert.equal(p.text.format.strict,true);assert.equal(p.input.includes('SYNTHETIC-PRIVATE-TOKEN'),false);assert.equal(p.input.includes('10000000-'),false);assert.equal(Object.hasOwn(JSON.parse(p.input),'filterLabels'),false);assert.equal(JSON.parse(p.input).metrics.some(m=>Object.hasOwn(m,'label')||Object.hasOwn(m,'reason')),false);assert.ok(p.instructions.includes('итгэлгүй өгөгдөл'));return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(options.providerResult??{summary:'Синтетик тайлан.',findings:['Орлого өссөн.'],recommendations:['Бүртгэлээ тулгах.'],limitations:['Шалтгаан батлагдаагүй.']})}]}]});};
 const env={SUPABASE_URL:'http://127.0.0.1:54321',SUPABASE_ANON_KEY:'synthetic-public-key',OPENAI_API_KEY:'SYNTHETIC-PRIVATE-TOKEN',REPORT_AI_MODEL:'synthetic-model',REPORT_ALLOWED_ORIGINS:'http://localhost:4173',...options.env};
 const handler=createComparisonAnalysisHandler({createClient,models,core,fetchImpl,env,providerReleaseApproved:options.env?.REPORT_AI_ALLOW_PAID==='true',timeoutMs:1000});
 const body={department_id:id(3),kind:'daily',comparison:pair,filters,visible_fingerprint:hash(snapshot)};
 const submit=(overrides={},request={})=>handler(new Request('http://localhost/functions/v1/report-comparison-analysis',{method:'POST',headers:{Origin:request.origin??'http://localhost:4173','Content-Type':'application/json',Authorization:request.authorization??'Bearer synthetic.jwt'},body:JSON.stringify({...body,...overrides})}));
 return{calls,providerCalls,clients,submit,snapshot};
}
test('shared insights explain actual changes and inverse costs without invented data, targets or causal claims',()=>{
 const f=fixture(),result=core.analyze(f.snapshot),before=JSON.stringify(f.snapshot);assert.equal(result.mode,'evidence');assert.ok(result.findings.some(s=>s.includes('60')&&s.includes('Буурах нь эерэг')));assert.ok(result.limitations.some(s=>s.includes('шалтгааныг тогтоосон')));assert.equal(core.evidence(f.snapshot).metrics.find(m=>m.key==='expenses').impact,'positive');assert.equal(JSON.stringify(f.snapshot),before);
 const unknown=fixture({metrics:[{key:'revenue',label:'Орлого',unit:'₮',actual:null,available:false}],old:[]});assert.equal(core.evidence(unknown.snapshot).metrics[0].delta,null);assert.equal(core.analyze(unknown.snapshot).findings.length,0);assert.ok(core.analyze(unknown.snapshot).summary.includes('хүрэлцэхгүй'));
 const zero=fixture({old:[{key:'revenue',unit:'₮',actual:0}]});assert.equal(core.evidence(zero.snapshot).metrics[0].percent,null);assert.equal(core.evidence(zero.snapshot).metrics[0].delta,120);
});
test('authenticated comparison defaults to free evidence and never calls a provider despite existing key',async()=>{
 const f=fixture(),r=await f.submit(),value=await r.json();assert.equal(r.status,200);assert.equal(value.analysis.mode,'evidence');assert.equal(value.provider,'disabled');assert.equal(f.providerCalls.length,0);assert.equal(f.clients.length,1);assert.equal(f.calls.filter(c=>c.name==='report_data_summary').length,2);assert.equal(JSON.stringify(value).includes('SYNTHETIC-PRIVATE-TOKEN'),false);assert.equal(r.headers.get('cache-control'),'no-store');
});
test('scope, stale visible values, invalid dates and unsupported filters fail before provider access',async()=>{
 for(const options of [{denied:true},{rpcDenied:true},{anonymous:true}]){const f=fixture(options),r=await f.submit();assert.ok([401,403].includes(r.status));assert.equal(f.providerCalls.length,0);}
 const f=fixture();assert.equal((await f.submit({visible_fingerprint:'a'.repeat(64)})).status,409);assert.equal((await f.submit({comparison:{...pair,current:{from:'2026-02-30',to:'2026-02-30'}}})).status,400);assert.equal((await f.submit({filters:{user_metadata:'unsafe'}})).status,400);assert.equal((await f.submit({}, {origin:'https://untrusted.example'})).status,403);assert.equal(f.providerCalls.length,0);
});
test('explicit paid gate uses strict bounded provider output and rechecks fresh scope; tests use synthetic provider only',async()=>{
 const f=fixture({env:{REPORT_AI_ALLOW_PAID:'true'},filters:{employee_id:id(9)}}),r=await f.submit(),value=await r.json();assert.equal(r.status,200);assert.equal(value.analysis.mode,'ai');assert.equal(f.providerCalls.length,1);assert.equal(f.calls.filter(c=>c.name==='report_context').length,2);assert.equal((await f.submit()).status,429);
 const revoked=fixture({env:{REPORT_AI_ALLOW_PAID:'true'},revokeAfter:true});assert.equal((await revoked.submit()).status,403);const invalid=fixture({env:{REPORT_AI_ALLOW_PAID:'true'},providerResult:{summary:'Bad',findings:[],recommendations:[],limitations:[],extra:'forbidden'}});assert.equal((await invalid.submit()).status,502);
});
