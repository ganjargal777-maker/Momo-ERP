// Local browser only. Real authorized workbook is read, never printed or sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const enabled=Boolean(process.env.MOMO_SIS_SOURCE_PATH&&process.env.MOMO_SIS_PREPARED_PAYLOAD);
test('authorized SIS snapshot browser preview matches independently prepared rows and imports through current employee RPC only',{skip:!enabled,timeout:60000},async t=>{
 const {chromium}=await import('playwright-core'),root=resolve(import.meta.dirname,'..'),files={};
 for(const name of ['report-export-xlsx.min.js','sis-catalog-model.js','sis-import-ui.js'])files['/'+name]=await readFile(resolve(root,'dist',name));
 const org='6c8017d2-664b-4290-b8e5-c08067e23714',actor='11111111-1111-4111-8111-111111111111';
 const fixture='<!doctype html><html><meta charset="utf-8"><div id="product-grid"></div><script>'+String.raw`
 window.sisFixture={calls:[],refreshes:0,payload:null};window.nexerpAuth={profile:{id:'`+actor+`',organizationId:'`+org+String.raw`'},client:{supabaseUrl:'https://lxjkkqypiwnnrjmnpick.supabase.co',async rpc(name,args){sisFixture.calls.push(name);if(name==='core_sis_import_context')return{data:{can_import:true,organization_id:'`+org+`',actor_id:'`+actor+String.raw`'}};if(name==='core_import_sis_catalog'){sisFixture.payload=args.payload;return{data:{run_id:'22222222-2222-4222-8222-222222222222',replayed:false,counts:{total:2378,accepted:2313,rejected:65,created:2313,updated:0,identity_conflicts:0,warehouse_stock_writes:0}}};}throw Error('Unexpected RPC');}}};window.momoCoreUi={async refresh(){sisFixture.refreshes++;}};</script><script src="/report-export-xlsx.min.js"></script><script src="/sis-catalog-model.js"></script><script src="/sis-import-ui.js"></script>`;
 const server=http.createServer((req,res)=>{const p=new URL(req.url,'http://localhost').pathname;if(p==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end(fixture);}else if(files[p]){res.setHeader('Content-Type','text/javascript');res.end(files[p]);}else{res.writeHead(404);res.end();}});server.listen(0,'127.0.0.1');await once(server,'listening');
 const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});t.after(async()=>{await browser.close();await new Promise(r=>server.close(r));});
 const page=await browser.newPage();const origin='http://127.0.0.1:'+server.address().port;await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());await page.goto(origin);await page.locator('#sis-import-tools').waitFor();
 await page.locator('input[type=file]').setInputFiles({name:'wrong.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('synthetic wrong workbook')});await page.getByRole('button',{name:'Файлыг шалгах',exact:true}).click();await page.getByRole('status').filter({hasText:'таарахгүй'}).waitFor();assert.equal(await page.getByRole('button',{name:'2,313 барааг ERP-тэй холбох',exact:true}).isDisabled(),true);
 await page.locator('input[type=file]').setInputFiles(process.env.MOMO_SIS_SOURCE_PATH);await page.getByRole('button',{name:'Файлыг шалгах',exact:true}).click();await page.getByRole('status').filter({hasText:'Шалгалт амжилттай'}).waitFor();
 // A stale actor or changed client must not dispatch the prepared private rows.
 await page.evaluate(()=>{sisFixture.originalClient=nexerpAuth.client;sisFixture.originalActor=nexerpAuth.profile.id;nexerpAuth.profile.id='33333333-3333-4333-8333-333333333333';});
 await page.getByRole('button',{name:'2,313 барааг ERP-тэй холбох',exact:true}).click();
 assert.equal(await page.evaluate(()=>sisFixture.calls.includes('core_import_sis_catalog')),false);
 await page.evaluate(()=>{nexerpAuth.profile.id=sisFixture.originalActor;nexerpAuth.client={supabaseUrl:'https://foreign.supabase.co',rpc(){sisFixture.foreignCalls=(sisFixture.foreignCalls||0)+1;throw Error('Must not dispatch');}};});
 await page.getByRole('button',{name:'2,313 барааг ERP-тэй холбох',exact:true}).click();assert.equal(await page.evaluate(()=>sisFixture.foreignCalls||0),0);
 await page.evaluate(()=>{nexerpAuth.client=sisFixture.originalClient;});
 await page.getByRole('button',{name:'2,313 барааг ERP-тэй холбох',exact:true}).click();await page.getByRole('status').filter({hasText:'Амжилттай:'}).waitFor();
 const observed=await page.evaluate(async()=>({calls:sisFixture.calls,refreshes:sisFixture.refreshes,sha:[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({rows:sisFixture.payload.rows,rejections:sisFixture.payload.rejections}))))].map(v=>v.toString(16).padStart(2,'0')).join('')}));
 const expected=JSON.parse(await readFile(process.env.MOMO_SIS_PREPARED_PAYLOAD,'utf8'));const actualPayload=await page.evaluate(()=>sisFixture.payload); const differences={};for(let i=0;i<expected.rows.length;i++)for(const key of Object.keys(expected.rows[i]))if(JSON.stringify(expected.rows[i][key])!==JSON.stringify(actualPayload.rows[i]?.[key]))differences[key]=(differences[key]||0)+1; console.log({mismatchedFieldCountsOnly:differences});assert.equal(observed.sha,createHash('sha256').update(JSON.stringify({rows:expected.rows,rejections:expected.rejections})).digest('hex'),'Browser typed rows must equal independently prepared canonical payload; no row content printed');assert.equal(observed.refreshes,1);assert.deepEqual(observed.calls,['core_sis_import_context','core_sis_import_context','core_import_sis_catalog']);
 // Malformed acknowledgement cannot be presented as successful or refresh data.
 await page.evaluate(()=>{const client=nexerpAuth.client;sisFixture.originalRpc=client.rpc;client.rpc=async(name,args)=>name==='core_import_sis_catalog'?{data:{run_id:'invalid',replayed:false,counts:{total:2378,accepted:2313,rejected:65,created:2313,updated:0,identity_conflicts:0,warehouse_stock_writes:0}}}:sisFixture.originalRpc(name,args);});
 await page.getByRole('button',{name:'2,313 барааг ERP-тэй холбох',exact:true}).click();await page.getByRole('status').filter({hasText:'ажилтан шалгах'}).waitFor();assert.equal(await page.evaluate(()=>sisFixture.refreshes),1);
 // Later core refreshes replace the grid; concurrent mount responses cannot
 // resurrect the old detached grid or remove the newest visible panel.
 const remount=await page.evaluate(async()=>{
  const client=nexerpAuth.client;client.rpc=sisFixture.originalRpc;const original=client.rpc,pending=[];
  client.rpc=(name,args)=>name==='core_sis_import_context'?new Promise(resolve=>pending.push(resolve)):original(name,args);
  const replace=()=>{const grid=document.createElement('div');grid.id='product-grid';document.querySelector('#product-grid').replaceWith(grid);return grid;};
  replace();const first=MomoSisImportUI.mount();const grid=replace(),second=MomoSisImportUI.mount();
  const context={data:{can_import:true,organization_id:nexerpAuth.profile.organizationId,actor_id:nexerpAuth.profile.id}};
  pending[1](context);await second;pending[0](context);await first;client.rpc=original;
  return {panels:document.querySelectorAll('#sis-import-tools').length,current:grid.previousElementSibling?.id==='sis-import-tools'&&grid.previousElementSibling.isConnected};
 });assert.deepEqual(remount,{panels:1,current:true});
});
