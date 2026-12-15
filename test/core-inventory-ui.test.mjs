// Synthetic-only browser; all external requests aborted.
import test from'node:test';import assert from'node:assert/strict';import{readFile,access}from'node:fs/promises';import{pathToFileURL}from'node:url';
const root=new URL('../',import.meta.url),ui=await readFile(new URL('dist/core-inventory-ui.js',root),'utf8'),styles=await readFile(new URL('dist/styles.css',root),'utf8');
let chromium;try{({chromium}=await import(process.env.MOMO_UI_PLAYWRIGHT_MODULE?pathToFileURL(process.env.MOMO_UI_PLAYWRIGHT_MODULE).href:'playwright-core'));}catch{}
let executable=process.env.MOMO_UI_CHROMIUM_PATH;if(!executable)for(const p of['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']){try{await access(p);executable=p;break;}catch{}}
test('inventory plugin provides real-operation forms with stable retries and safe order options',{skip:!chromium||!executable?'Local Chromium required':false,timeout:60000},async()=>{
 const browser=await chromium.launch({executablePath:executable,headless:true});try{const context=await browser.newContext({viewport:{width:1440,height:1000}});await context.route('**/*',route=>route.abort());const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setContent('<!doctype html><html lang="mn"><head><meta charset="UTF-8"></head><body><main style="padding:20px"><section id="view-warehouse"></section><form id="order-form"><div class="form-grid"></div></form></main></body></html>');await page.addStyleTag({content:styles});
 await page.evaluate(()=>{
  let uuidCounter=1;Object.defineProperty(window.crypto,'randomUUID',{configurable:true,value:()=> '99999999-9999-4999-8999-'+String(uuidCounter++).padStart(12,'0')});
  const a='11111111-1111-4111-8111-111111111111',w='22222222-2222-4222-8222-222222222222',x='33333333-3333-4333-8333-333333333333',p='44444444-4444-4444-8444-444444444444',proc='55555555-5555-4555-8555-555555555555';
  const snapshot={warehouses:[{id:w,name:'SYNTHETIC A',is_active:true},{id:x,name:'SYNTHETIC B',is_active:true}],products:[{id:p,name:'SYNTHETIC <img src=x>',sku:'SYNTHETIC'}]};
  const data={balances:[{warehouse_id:w,product_id:p,name:'SYNTHETIC <img src=x>',sku:'SYNTHETIC',warehouse_name:'SYNTHETIC A',quantity:8,reserved_quantity:2,physical_quantity:10,updated_at:'2026-12-15T01:02:03.123456+00:00'}],balance_count:1,balance_limited:false,cost_visible:true,procurements:[{id:proc,warehouse_id:w,warehouse_name:'SYNTHETIC A',supplier_name:'SYNTHETIC Vendor',status:'ordered',version:1,expected_on:'2026-12-20',total_amount:600,currency:'MNT',items:[{product_id:p,product_name:'SYNTHETIC goods',quantity:6,received_quantity:0,unit_cost:100}]}]};
  const f=window.__inventoryFixture={calls:[],data,snapshot,failFirst:true};window.nexerpAuth={profile:{id:a,organizationId:'66666666-6666-4666-8666-666666666666'},client:{},can:c=>['inventory.read','inventory.update','inventory.create','orders.create','finance.view'].includes(c)};
  window.momoCoreUi={snapshot,async refresh(){window.dispatchEvent(new CustomEvent('momo:core-data-ready',{detail:snapshot}));}};
  window.MomoCoreInventoryService=class{
   async state(){return structuredClone(data);}
   async orderOptions(){return{supported:true,members:[{id:a,name:'SYNTHETIC <script>owner</script>'}],sales_channels:['store','facebook']};}
   async transfer(payload){f.calls.push({op:'transfer',payload:structuredClone(payload)});if(f.failFirst){f.failFirst=false;throw new Error('SYNTHETIC timeout');}return{transferred:Number(payload.quantity)};}
   async stocktake(payload){f.calls.push({op:'stocktake',payload:structuredClone(payload)});return{};}
   async createProcurement(payload){f.calls.push({op:'create',payload:structuredClone(payload)});return{};}
   async procurementAction(payload){f.calls.push({op:payload.action,payload:structuredClone(payload)});return{};}
  };
 });
 await page.addScriptTag({content:ui});await page.evaluate(()=>window.dispatchEvent(new Event('momo:core-ui-ready')));await page.locator('[data-ci-transfer]').waitFor();await page.waitForFunction(()=>!document.querySelector('[data-ci-transfer]').disabled);assert.equal(await page.locator('#core-inventory-operations img,#core-inventory-operations script').count(),0);
 await page.locator('[data-ci-transfer]').click();await page.locator('[name=source_warehouse_id]').selectOption('22222222-2222-4222-8222-222222222222');await page.locator('[name=destination_warehouse_id]').selectOption('33333333-3333-4333-8333-333333333333');await page.locator('[name=product_id]').selectOption('44444444-4444-4444-8444-444444444444');await page.locator('[name=quantity]').fill('2');await page.locator('[data-ci-form] [type=submit]').click();await page.locator('[data-ci-error]').waitFor({state:'visible'});await page.locator('[data-ci-form] [type=submit]').click();await page.waitForFunction(()=>!document.querySelector('#core-inventory-operations-modal').classList.contains('open'));
 const calls=await page.evaluate(()=>window.__inventoryFixture.calls);assert.equal(calls[0].payload.request_id,calls[1].payload.request_id);
 await page.locator('[data-ci-count]').click();assert.equal(await page.locator('[name=counted_quantity]').inputValue(),'10');await page.locator('[name=counted_quantity]').fill('11');await page.locator('[data-ci-form] [type=submit]').click();await page.waitForFunction(()=>window.__inventoryFixture.calls.some(c=>c.op==='stocktake'));assert.equal((await page.evaluate(()=>window.__inventoryFixture.calls.find(c=>c.op==='stocktake'))).payload.expected_updated_at,'2026-12-15T01:02:03.123456+00:00');
 await page.evaluate(()=>window.MomoCoreInventory.fillOrderForm(document.querySelector('#order-form')));await page.locator('[data-ci-order-options]').waitFor();await page.locator('[name=sales_channel]').selectOption('store');await page.locator('[name=assignee_id]').selectOption('11111111-1111-4111-8111-111111111111');assert.deepEqual(await page.evaluate(()=>window.MomoCoreInventory.orderFormValues(document.querySelector('#order-form'))),{assignee_id:'11111111-1111-4111-8111-111111111111',sales_channel:'store'});assert.equal(await page.locator('#order-form script').count(),0);
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

