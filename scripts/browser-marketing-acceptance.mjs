// Actual ERP shell and marketing assets with explicit synthetic RPC fixtures.
// This verifies browser behavior only; database/RLS acceptance is separate.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { readFile, writeFile, mkdir, access, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join, extname, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const ids = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
const selectedDate = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Ulaanbaatar',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const previousDate = new Date(Date.parse(selectedDate+'T12:00:00Z')-86400000).toISOString().slice(0,10);
const base = {change_type:'',work_status:'planned',product_status:'active',description:'',page_names:[],voice_date:null,video_date:null,boost_date:null,repost_date:null,due_date:null,boost_status:'none',id:null,version:0,updated_at:null};
const fixtures = [
  {...base,product_id:ids[0],sku:'SYN-MKT-001',name:'SYNTHETIC Контентын бүтээгдэхүүн',category:'SYNTHETIC Гэр ахуй',sale_price:19900,stock:12,id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',version:1,change_type:'video',work_status:'in_progress',description:'SYNTHETIC эх пост',page_names:['SYNTHETIC Page A'],video_date:selectedDate,due_date:previousDate,updated_at:'2026-12-15T00:00:00Z'},
  {...base,product_id:ids[1],sku:'SYN-MKT-002',name:'<img src=x onerror="window.marketingXss=true"> SYNTHETIC',category:'SYNTHETIC Гоо сайхан',sale_price:29900,stock:null,id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',version:1,work_status:'done',product_status:'seasonal',voice_date:selectedDate,repost_date:selectedDate,updated_at:'2026-12-15T00:00:00Z'},
  {...base,product_id:ids[2],sku:'SYN-MKT-003',name:'SYNTHETIC Шинэ бараа',category:'SYNTHETIC Гэр ахуй',sale_price:39900,stock:0,description:'=SYNTHETIC formula marker'}
];

function bootstrap() {
  return `(() => {
    const source=${JSON.stringify(fixtures).replaceAll('<','\\u003c')};
    const role=new URLSearchParams(location.search).get('role')||'employee';
    const emptyCatalog=new URLSearchParams(location.search).get('empty')==='1';
    const readOnly=role==='read',denied=role==='denied';
    const people={employee:{id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',name:'SYNTHETIC Ажилтан А',department:'Маркетинг'},other:{id:'ffffffff-ffff-4fff-8fff-ffffffffffff',name:'SYNTHETIC Ажилтан Б',department:'Онлайн'},head:{id:'99999999-9999-4999-8999-999999999999',name:'SYNTHETIC Ахлах',department:'Маркетинг'},manager:{id:'88888888-8888-4888-8888-888888888888',name:'SYNTHETIC Менежер',department:'Маркетинг'},director:{id:'77777777-7777-4777-8777-777777777777',name:'SYNTHETIC Захирал',department:'Удирдлага'}};
    const actor=people[role]||people.employee;
    const memberKeys=role==='director'?['director','manager','head','employee','other']:role==='manager'?['manager','head','employee']:role==='head'?['head','employee']:['employee'];
    const members=memberKeys.map(key=>people[key]),scope=role==='director'?'organization':['head','manager'].includes(role)?'team':'own';
    const granted=new Set(denied?[]:readOnly?['marketing.read']:['marketing.read','marketing.manage']);
    const rowsFor=person=>source.map((row,index)=>({...structuredClone(row),assignee_id:person.id,assignee_name:person.name,department:person.department,can_edit:person.id===actor.id&&!readOnly,completed_by:row.work_status==='done'?person.id:null,completed_at:row.work_status==='done'?'${selectedDate}T02:00:00Z':null,...(person.id===people.employee.id?{}:person.id===people.other.id&&index===0?{id:'abababab-abab-4bab-8bab-abababababab',version:1,work_status:'done',voice_date:null,repost_date:null,video_date:'${selectedDate}',completed_at:'${selectedDate}T03:00:00Z',completed_by:person.id}:{id:null,version:0,description:'',change_type:'',work_status:'planned',video_date:null,voice_date:null,repost_date:null,due_date:null,completed_by:null,completed_at:null})}));
    const byPerson=new Map(members.map(person=>[person.id,rowsFor(person)]));
    if(emptyCatalog)for(const person of members)byPerson.set(person.id,[]);
    const rows=byPerson.get(actor.id);
    window.__fixture={rows,people,requests:[],saves:[],creates:[],failNextSave:false,failNextCreate:false};
    const auth={profile:{id:actor.id,organizationId:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'},can:code=>granted.has(code)};
    auth.client={rpc:async(name,args)=>{
      window.__fixture.requests.push({name,args:structuredClone(args)});
      await new Promise(resolve=>setTimeout(resolve,20));
      if(!granted.has('marketing.read'))return {error:{code:'42501'},data:null};
      if(name==='marketing_content_context')return {error:null,data:{actor:{...actor,organization_id:auth.profile.organizationId},scope,can_manage:!readOnly,can_edit_all:false,members,default_assignee_id:actor.id}};
      if(name==='marketing_content_list'){
        const selected=args.assignee_id||actor.id;if(!byPerson.has(selected))return {error:{code:'42501'},data:null};
        const after=args.after_id,items=byPerson.get(selected).filter(row=>!after||row.product_id>after).slice(0,args.page_size);
        return {error:null,data:{items:structuredClone(items),next_cursor:null}};
      }
      if(name==='marketing_content_create'){
        if(!granted.has('marketing.manage'))return {error:{code:'42501'},data:null};
        window.__fixture.creates.push(structuredClone(args.payload));
        if(window.__fixture.failNextCreate){window.__fixture.failNextCreate=false;return {error:{code:'08006'},data:null};}
        const row={...${JSON.stringify(base)},product_id:'55555555-5555-4555-8555-555555555555',id:'66666666-6666-4666-8666-666666666666',version:1,name:args.payload.title,sku:args.payload.sku,category:'',sale_price:null,stock:null,assignee_id:actor.id,assignee_name:actor.name,department:actor.department,can_edit:true,completed_by:null,completed_at:null,updated_at:new Date().toISOString()};
        rows.push(row);return {error:null,data:structuredClone(row)};
      }
      if(name==='marketing_content_summary'){
        const selected=args.assignee_id;if(selected&&!byPerson.has(selected))return {error:{code:'42501'},data:null};
        const keys=['records','done','in_progress','review','planned','video','voice','boost','repost','pending','overdue','completed_in_period','updated_in_period'];
        const results=members.filter(person=>!selected||person.id===selected).map(person=>{const totals=Object.fromEntries(keys.map(key=>[key,0]));if(!emptyCatalog&&person.id===people.employee.id)Object.assign(totals,{records:2,done:1,in_progress:1,video:1,voice:1,repost:1,pending:1,overdue:1,completed_in_period:1,updated_in_period:2});if(!emptyCatalog&&person.id===people.other.id)Object.assign(totals,{records:1,done:1,video:1,completed_in_period:1,updated_in_period:1});if(emptyCatalog){const current=byPerson.get(person.id);totals.records=current.length;for(const item of current)totals[item.work_status]++;totals.pending=totals.records-totals.done;totals.completed_in_period=totals.done;totals.updated_in_period=current.length;}if(args.from_date>'${selectedDate}'||args.to_date<'${selectedDate}')for(const key of ['video','voice','boost','repost','completed_in_period','updated_in_period'])totals[key]=0;return{...person,totals};});
        const totals=Object.fromEntries(keys.map(key=>[key,results.reduce((sum,person)=>sum+person.totals[key],0)]));
        return {error:null,data:{from_date:args.from_date,to_date:args.to_date,scope,totals,members:results}};
      }
      if(name==='marketing_content_save'){
        if(!granted.has('marketing.manage'))return {error:{code:'42501'},data:null};
        if(args.payload.assignee_id!==actor.id)return {error:{code:'42501'},data:null};
        if(window.__fixture.failNextSave){window.__fixture.failNextSave=false;return {error:{code:'40001'},data:null};}
        const payload=args.payload,row=rows.find(item=>item.product_id===payload.product_id);
        if(!row||row.version!==payload.version)return {error:{code:'40001'},data:null};
        Object.assign(row,structuredClone(payload),{id:row.id||'cccccccc-cccc-4ccc-8ccc-cccccccccccc',version:row.version+1,updated_at:new Date().toISOString(),completed_by:payload.work_status==='done'?actor.id:null,completed_at:payload.work_status==='done'?new Date().toISOString():null});
        window.__fixture.saves.push(structuredClone(payload));
        return {error:null,data:structuredClone(row)};
      }
      throw Error('Unexpected synthetic RPC: '+name);
    }};
    window.nexerpAuth=auth;window.lucide={createIcons(){}};window.showToast=()=>{};
    addEventListener('DOMContentLoaded',()=>{
      document.body.className='auth-ready';document.querySelector('#auth-gate').hidden=true;
      document.querySelector('.app-shell').removeAttribute('aria-hidden');
      const policy=window.MomoNavigationPolicy.create({mode:'ai-social',can:auth.can});
      document.querySelectorAll('.view').forEach(view=>view.classList.toggle('active',view.id==='view-marketing'&&policy.allowed('marketing')));
      document.querySelectorAll('.nav-item[data-view]').forEach(button=>{button.hidden=!policy.allowed(button.dataset.view);button.classList.toggle('active',button.dataset.view==='marketing');});
      document.querySelector('#core-data-status')?.parentElement?.remove();
      dispatchEvent(new Event('momo:core-ready'));
    });
  })();`;
}

export async function runMarketingBrowserAcceptance({chromiumPath,onlyCreate=false}={}) {
  const evidence={checkedAtUtc:new Date().toISOString(),scope:'loopback-synthetic-RPC-browser-acceptance',shell:'actual ERP index HTML/CSS with unrelated scripts and external resources removed',rpcProvider:'explicit synthetic fixture',iconProvider:'offline no-op',databaseVerified:false,hostedProductionVerified:false,productionWrites:0,externalRequests:[],checks:[],status:'FAIL'};
  let server,browser,page,downloadDirectory,stage='start';
  const errors=[];
  const evidencePath=suffix=>join(root,'docs/evidence',(onlyCreate?'marketing-create':'marketing')+suffix);
  const check=async(name,fn)=>{stage=name;await fn();evidence.checks.push({name,status:'PASS'});console.log('PASS '+name);};
  try {
    await mkdir(join(root,'docs/evidence'),{recursive:true});
    let executable=chromiumPath??process.env.MOMO_CHROMIUM_PATH;
    if(!executable){
      const managed=chromium.executablePath(),suffix=managed.match(/ms-playwright[\\/](.+)$/u)?.[1];
      const candidates=[managed,suffix&&join(homedir(),'AppData','Local','ms-playwright',...suffix.split(/[\\/]/u)),'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
      for(const candidate of candidates){try{await access(candidate);executable=candidate;break;}catch{}}
      if(!executable)throw Error('Installed Chromium not found; set MOMO_CHROMIUM_PATH to an existing executable.');
    }
    await access(executable);
    const files=new Set(['styles.css','marketing-model.js','marketing-service.js','marketing-ui.js','marketing.css','navigation-policy.js','favicon.svg','assets/momo-shop-logo.png']);
    server=http.createServer(async(req,res)=>{
      try {
        const url=new URL(req.url,'http://127.0.0.1');
        if(url.pathname==='/fixture.js'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end(bootstrap());}
        if(url.pathname==='/'){
          const html=(await readFile(join(root,'dist/index.html'),'utf8'))
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu,'')
            .replace(/<link\b[^>]*>/giu,link=>/href="(?:styles\.css|marketing\.css|favicon\.svg)"/u.test(link)?link:'')
            .replace('</head>','<script src="navigation-policy.js" defer></script><script src="fixture.js" defer></script><script src="marketing-model.js" defer></script><script src="marketing-service.js" defer></script><script src="marketing-ui.js" defer></script></head>');
          res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(html);
        }
        const file=url.pathname.slice(1);if(!files.has(file))throw Error('Unknown fixture asset');
        res.writeHead(200,{'Content-Type':({'.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'})[extname(file)]+'; charset=utf-8','Cache-Control':'no-store'});
        res.end(await readFile(join(root,'dist',file)));
      }catch{res.writeHead(404);res.end();}
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    // A real workspace directory avoids Windows AppContainer virtual temp paths
    // which an externally launched Chromium process cannot use for downloads.
    downloadDirectory=await mkdtemp(join(root,'.marketing-download-'));
    browser=await chromium.launch({executablePath:executable,downloadsPath:downloadDirectory,headless:true,args:['--disable-gpu','--no-first-run']});
    const context=await browser.newContext({viewport:{width:1440,height:1050},acceptDownloads:true});
    await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin)return route.continue();evidence.externalRequests.push(url.origin+url.pathname);return route.abort();});
    page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message.slice(0,500)));
    if(onlyCreate){
      await check('empty catalog creates own standalone content then saves existing editor without ERP catalog mutation',async()=>{
        await page.goto(origin+'/?empty=1#marketing');
        await page.waitForFunction(()=>document.querySelector('#marketing-refresh')?.disabled===false&&document.querySelector('#marketing-count')?.textContent.includes('0 / 0'));
        assert.equal(await page.locator('[data-marketing-edit]').count(),0);assert.equal(await page.locator('#marketing-create').isVisible(),true);
        await page.locator('#marketing-create').click();await page.locator('#marketing-create-form [name=title]').fill('SYNTHETIC Хоосон каталогоос шинэ контент');await page.locator('#marketing-create-form [name=sku]').fill('SYN-CREATE-001');
        await page.evaluate(()=>window.__fixture.failNextCreate=true);await page.locator('#marketing-create-form button[type=submit]').click();
        await page.locator('#marketing-create-error').waitFor({state:'visible'});assert.equal(await page.locator('#marketing-create-form [name=title]').inputValue(),'SYNTHETIC Хоосон каталогоос шинэ контент');
        await page.locator('#marketing-create-form button[type=submit]').click();await page.locator('#marketing-dialog').waitFor({state:'visible'});
        await page.locator('#marketing-form [name=change_type]').selectOption('new');await page.locator('#marketing-form [name=work_status]').selectOption('done');await page.locator('#marketing-form [name=description]').fill('SYNTHETIC өөрийн шинэ контент');await page.locator('#marketing-form button[type=submit]').click();await page.locator('#marketing-dialog').waitFor({state:'hidden'});
        const result=await page.evaluate(()=>({rows:window.__fixture.rows,saves:window.__fixture.saves,creates:window.__fixture.creates,mutations:window.__fixture.requests.filter(request=>!['marketing_content_context','marketing_content_summary','marketing_content_list'].includes(request.name)).map(request=>request.name)}));
        assert.equal(result.rows.length,1);assert.equal(result.creates.length,2);assert.equal(result.creates[0].request_id,result.creates[1].request_id);assert.match(result.creates[0].request_id,/^[a-f0-9-]{36}$/u);assert.equal(result.saves[0].assignee_id,'dddddddd-dddd-4ddd-8ddd-dddddddddddd');assert.equal(result.saves[0].work_status,'done');assert.equal(result.rows[0].stock,null);assert.equal(result.rows[0].sale_price,null);assert.equal(result.mutations.every(name=>['marketing_content_create','marketing_content_save'].includes(name)),true);
        const readonly=await context.newPage();await readonly.goto(origin+'/?role=read&empty=1#marketing');await readonly.waitForFunction(()=>document.querySelector('#marketing-refresh')?.disabled===false&&document.querySelector('#marketing-count')?.textContent.includes('0 / 0'));assert.equal(await readonly.locator('#marketing-create').isVisible(),false);await readonly.close();
        await page.screenshot({path:evidencePath('-desktop.png'),fullPage:true});
      });
    }else{
    await page.goto(origin+'/#marketing');
    const staff='dddddddd-dddd-4ddd-8ddd-dddddddddddd',other='ffffffff-ffff-4fff-8fff-ffffffffffff';
    const waitReady=async target=>{await target.locator('[data-marketing-edit="'+ids[0]+'"]').waitFor();await target.waitForFunction(()=>document.querySelector('#marketing-performance-table tbody tr')?.textContent?.includes('SYNTHETIC'));};
    const visit=async role=>{const target=await context.newPage();target.setDefaultTimeout(10000);target.on('pageerror',error=>errors.push(error.message.slice(0,500)));await target.goto(origin+'/?role='+role+'#marketing');await waitReady(target);return target;};
    await check('employee sees own owner-scoped catalog and own performance only',async()=>{
      await waitReady(page);
      assert.equal(await page.locator('[data-view="marketing"]').isVisible(),true);
      assert.deepEqual(await page.locator('#marketing-assignee option').evaluateAll(options=>options.map(option=>option.value)),[staff]);
      assert.equal(await page.locator('#marketing-assignee').isDisabled(),true);
      assert.equal(await page.locator('#marketing-assignee').inputValue(),staff);
      assert.equal(await page.locator('#marketing-performance-table tbody tr').count(),1);
      assert.ok((await page.locator('#marketing-table tbody').innerText()).includes('SYNTHETIC Ажилтан А'));
      const list=await page.evaluate(()=>window.__fixture.requests.find(request=>request.name==='marketing_content_list'));
      assert.equal(list.args.assignee_id,staff);
      await page.locator('#marketing-period').selectOption('day');
      await page.waitForFunction(()=>document.querySelector('#marketing-metrics strong')?.textContent==='1');
      assert.deepEqual(await page.locator('#marketing-metrics article strong').allTextContents(),['1','1','0','1','1']);
    });
    await check('employee save carries immutable owner and server completion attribution',async()=>{
      await page.locator('[data-marketing-edit="'+ids[0]+'"]').click();
      assert.equal(await page.locator('#marketing-form [name=description]').isDisabled(),false);
      await page.locator('#marketing-form [name=description]').fill('SYNTHETIC Ажилтан А хийсэн ажил');
      await page.locator('#marketing-form [name=work_status]').selectOption('done');
      await page.locator('#marketing-form button[type=submit]').click();await page.locator('#marketing-dialog').waitFor({state:'hidden'});
      const saved=await page.evaluate(()=>window.__fixture.saves[0]);assert.equal(saved.assignee_id,staff);assert.equal(saved.product_id,ids[0]);
      for(const key of ['completed_by','completed_at','organization_id','stock','sale_price'])assert.equal(Object.hasOwn(saved,key),false);
      assert.ok((await page.locator('#marketing-table tbody').innerText()).includes('Дуусгасан'));
    });
    await check('head and manager monitor only listed subordinates without editing their work',async()=>{
      for(const role of ['head','manager']){
        const target=await visit(role);
        const memberIds=await target.locator('#marketing-assignee option').evaluateAll(options=>options.map(option=>option.value));
        assert.equal(memberIds.includes(staff),true);assert.equal(memberIds.includes(other),false);
        assert.equal(await target.locator('#marketing-performance-table tbody tr').count(),role==='head'?2:3);
        await target.locator('#marketing-assignee').selectOption(staff);
        await target.waitForFunction(id=>document.querySelector('#marketing-assignee')?.value===id&&!document.querySelector('#marketing-assignee')?.disabled,staff);
        await target.locator('[data-marketing-edit="'+ids[0]+'"]').click();
        assert.equal(await target.locator('#marketing-form button[type=submit]').count(),0);
        assert.equal(await target.locator('#marketing-form [name=description]').isDisabled(),true);
        assert.equal(await target.evaluate(()=>window.__fixture.saves.length),0);await target.close();
      }
    });
    await check('director sees organization total and can filter performance by employee',async()=>{
      const director=await visit('director');
      assert.equal(await director.locator('#marketing-assignee option').count(),5);
      assert.equal(await director.locator('#marketing-performance-table tbody tr').count(),5);
      assert.ok((await director.locator('#marketing-scope').innerText()).includes('Байгууллагын нийт'));
      assert.ok((await director.locator('#marketing-performance-status').innerText()).includes('3 бүртгэл'));
      assert.deepEqual(await director.locator('#marketing-metrics article strong').allTextContents(),['2','1','0','1','1']);
      await director.locator('#marketing-performance-assignee').selectOption(other);
      await director.waitForFunction(()=>document.querySelectorAll('#marketing-performance-table tbody tr').length===1);
      assert.ok((await director.locator('#marketing-performance-table tbody').innerText()).includes('SYNTHETIC Ажилтан Б'));
      await director.locator('#marketing-performance-assignee').selectOption('');
      await director.waitForFunction(()=>document.querySelectorAll('#marketing-performance-table tbody tr').length===5);
      await director.locator('[data-marketing-person="'+staff+'"]').click();
      await director.waitForFunction(id=>document.querySelector('#marketing-assignee')?.value===id&&!document.querySelector('#marketing-assignee')?.disabled,staff);
      await director.screenshot({path:evidencePath('-desktop.png'),fullPage:true});
      await director.close();
    });
    await check('employee CSV export carries attribution and mobile ownership controls fit viewport',async()=>{
      await page.locator('#marketing-product-status').selectOption('');
      const pending=page.waitForEvent('download');await page.locator('#marketing-export').click();const csv=await readFile(await(await pending).path(),'utf8');
      assert.ok(csv.split('\r\n')[0].includes('"assignee_name","department"'));assert.ok(csv.includes('SYNTHETIC Ажилтан А'));assert.equal(csv.includes('SYNTHETIC Ажилтан Б'),false);
      await page.setViewportSize({width:390,height:844});
      const size=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(size.page<=size.viewport+2,JSON.stringify(size));
      await page.locator('[data-marketing-edit="'+ids[0]+'"]').click();
      const bounds=await page.locator('#marketing-dialog').boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=392,JSON.stringify(bounds));
      await page.screenshot({path:evidencePath('-mobile.png'),fullPage:true});await page.keyboard.press('Escape');
    });
    await check('read-only and missing marketing grants preserve access boundaries',async()=>{
      const readonly=await visit('read');await readonly.locator('[data-marketing-edit="'+ids[0]+'"]').click();
      assert.equal(await readonly.locator('#marketing-form button[type=submit]').count(),0);assert.equal(await readonly.locator('#marketing-form [name=description]').isDisabled(),true);await readonly.close();
      const denied=await context.newPage();await denied.goto(origin+'/?role=denied#marketing');assert.equal(await denied.locator('[data-view="marketing"]').isVisible(),false);assert.equal(await denied.evaluate(()=>window.__fixture.requests.length),0);await denied.close();
    });
    }
    assert.deepEqual(errors,[]);assert.deepEqual(evidence.externalRequests,[]);evidence.status='PASS';
  }catch(error){evidence.failedStage=stage;evidence.error=String(error.message).slice(0,1500);console.error('FAIL '+stage+': '+evidence.error);try{await page?.screenshot({path:evidencePath('-failure.png'),fullPage:true});}catch{};}
  finally{evidence.pageErrors=errors;await browser?.close();if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}if(downloadDirectory){if(dirname(resolve(downloadDirectory))!==root||!downloadDirectory.startsWith(join(root,'.marketing-download-')))throw Error('Unexpected browser download directory');await rm(downloadDirectory,{recursive:true,force:true});}await writeFile(evidencePath('-browser.json'),JSON.stringify(evidence,null,2)+'\n');}
  if(evidence.status!=='PASS')throw Error('Marketing browser acceptance failed: '+evidence.failedStage);
  return evidence;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){runMarketingBrowserAcceptance({onlyCreate:process.argv.includes('--only-create')}).catch(error=>{console.error(error.message);process.exitCode=1;});}
