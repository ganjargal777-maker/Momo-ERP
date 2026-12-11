// Synthetic headless UI checks; backend authorization is covered separately by real RPC acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const ui=await readFile(new URL('../dist/employee-social-ui.js',import.meta.url),'utf8');
const css=await readFile(new URL('../dist/employee-social.css',import.meta.url),'utf8');
const styles=await readFile(new URL('../dist/styles.css',import.meta.url),'utf8');
let executable=process.env.MOMO_UI_CHROMIUM_PATH;
if(!executable)for(const path of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']){try{await access(path);executable=path;break;}catch{}}
test('attendance UI: server time, request replay, isolation, scoped history and revocation',{skip:!executable,timeout:120000},async t=>{
  const browser=await chromium.launch({executablePath:executable,headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1050}}),page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await context.route('**/*',route=>route.request().url()==='http://127.0.0.1:19871/'?route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="mn"><body><main style="padding:20px"><section id="view-employee-social"></section></main></body></html>'}):route.abort());
  const mount=async(options={})=>{
    await page.goto('http://127.0.0.1:19871/');await page.addStyleTag({content:styles+css});
    await page.evaluate(options=>{
      const caps=['social.posts.read','social.leave.read','social.leave.request','social.attendance.read','social.attendance.clock','social.attendance.actual.read'];
      if(options.readOnly)caps.splice(caps.indexOf('social.attendance.clock'),1);
      if(options.clockOnly)caps.splice(caps.indexOf('social.attendance.actual.read'),1);
      const result={actor:{id:'self',name:'SYNTHETIC Me',department:'A',role:'custom'},capabilities:caps,scopes:Object.fromEntries(caps.map(code=>[code,code==='social.attendance.actual.read'?options.scope||'own':'own'])),members:[],roles:[]};
      const session={id:'session-1',user_id:'self',subject_name:'SYNTHETIC Me',subject_department:'A',started_at:'2026-12-10T15:59:00.123456+00:00',ended_at:null,status:'open',version:1,elapsed_seconds:120};
      const f=window.__attendance={options,result,session:options.open?session:null,history:options.open?[session]:[],calls:[],receipts:{},server:'2026-12-10T16:01:00.123456+00:00'};
      window.nexerpAuth={employeeAccess:true,client:{},profile:{id:'self',organizationId:'org'}};
      window.MomoEmployeeSocialService=class{
        constructor(auth){if(auth!==window.nexerpAuth)throw new Error('Exact auth required');}
        async context(){return structuredClone(result);}
        async list(){return [];}
        async save(){return {};}
        async attendanceState(){f.calls.push({op:'state'});if(options.missing)throw Object.assign(new Error('missing'),{code:'PGRST202'});if(options.delayed)await new Promise(resolve=>f.release=resolve);return {server_now:f.server,current_session:structuredClone(f.session)};}
        async attendanceHistory(args){f.calls.push({op:'history',args:structuredClone(args)});return {server_now:f.server,items:structuredClone(args.cursor?[{...session,id:'session-2',subject_name:'SYNTHETIC archived <img src=x onerror="window.__xss=1">',ended_at:f.server,status:'closed'}]:f.history),next_cursor:options.cursor&&!args.cursor?{started_at:'2026-12-10T15:59:00.123456+00:00',id:'session-1'}:null};}
        async clockIn(args){f.calls.push({op:'in',args});if(f.receipts[args.request_id])return {...f.receipts[args.request_id],replayed:true};f.session={...session};f.history=[f.session];const value={server_now:f.server,session:structuredClone(f.session),outcome:'started',replayed:false};f.receipts[args.request_id]=value;if(options.uncertain&&!f.dropped){f.dropped=true;throw new Error('Synthetic response lost');}if(options.delayAction)await new Promise(resolve=>f.releaseAction=resolve);return value;}
        async clockOut(args){f.calls.push({op:'out',args});f.history=[{...f.session,ended_at:f.server,status:'closed',version:2}];f.session=null;return {server_now:f.server,session:f.history[0],outcome:'stopped',replayed:false};}
      };
      if(options.skew)Date.now=()=>1;
    },options);
    await page.addScriptTag({content:ui});await page.evaluate(()=>window.MomoEmployeeSocialUI.init());await page.locator('[data-es-tab="attendance"]').click();
    if(!options.delayed)await settled();
  };
  const settled=async()=>{await page.waitForFunction(()=>!document.querySelector('.es-loading')&&document.querySelector('[data-es-actual-attendance]')?.getAttribute('aria-busy')==='false');};
  const action=()=>page.locator('[data-es-clock-action]');
  try{
    await t.test('clock in/out guards duplicate clicks and preserves leave drafts',async()=>{
      await mount({delayAction:true});await page.locator('[data-es-form="leave"] [name=reason]').fill('SYNTHETIC unsaved draft');
      await action().click();await page.evaluate(()=>document.querySelector('[data-es-clock-action]').click());assert.equal(await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='in').length),1);await page.evaluate(()=>window.__attendance.releaseAction());await settled();
      assert.match(await action().textContent(),/Явснаа/);assert.equal(await page.locator('[data-es-form="leave"] [name=reason]').inputValue(),'SYNTHETIC unsaved draft');await action().click();await settled();assert.match(await action().textContent(),/Ирснээ/);const calls=await page.evaluate(()=>window.__attendance.calls);assert.equal(calls.find(c=>c.op==='out').args.session_id,'session-1');assert.match(calls.find(c=>c.op==='in').args.request_id,/^[0-9a-f-]{36}$/u);
    });
    await t.test('uncertain response retry reuses request key and never turns into checkout',async()=>{
      await mount({uncertain:true});await action().click();await settled();assert.match(await action().textContent(),/дахин шалгах/);await action().click();await settled();const calls=await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='in'));assert.equal(calls.length,2);assert.equal(calls[0].args.request_id,calls[1].args.request_id);assert.equal(await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='out').length),0);assert.match(await action().textContent(),/Явснаа/);
    });
    await t.test('server anchor crosses Ulaanbaatar midnight independent of workstation clock',async()=>{
      await mount({open:true,skew:true});assert.equal(await page.locator('[data-es-clock-range] [name=to_date]').inputValue(),'2026-12-11');assert.match(await page.locator('[data-es-clock-elapsed]').textContent(),/^00:02:0/u);assert.match(await page.locator('[data-es-clock-server]').textContent(),/2026/u);await page.waitForTimeout(1100);assert.notEqual(await page.locator('[data-es-clock-elapsed]').textContent(),'00:02:00');
    });
    await t.test('missing new RPC disables only clock and leaves leave form usable',async()=>{
      await mount({missing:true});assert.equal(await action().isDisabled(),true);assert.match(await page.locator('.es-clock [role=alert]').textContent(),/хараахан нэвтрээгүй/u);assert.equal(await page.locator('[data-es-form="leave"] fieldset').isDisabled(),false);assert.equal(await page.locator('.es-live .error').count(),0);
    });
    await t.test('read-only scoped history and opaque cursor keep microseconds',async()=>{
      await mount({open:true,readOnly:true,scope:'department',cursor:true});assert.equal(await action().count(),0);assert.match(await page.locator('.es-clock-history h3').textContent(),/Хэлтсийн/u);await page.locator('[data-es-clock-more]').click();await settled();const call=await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='history').at(-1));assert.equal(call.args.cursor.started_at,'2026-12-10T15:59:00.123456+00:00');assert.equal(await page.locator('.es-clock-row').count(),2);assert.equal(await page.locator('.es-clock-row img').count(),0);assert.equal(await page.evaluate(()=>window.__xss),undefined);
      const before=await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='history').length);await page.locator('[data-es-clock-range] [name=from_date]').fill('2026-10-01');await page.locator('[data-es-clock-range] button').click();assert.match(await page.locator('.es-clock-history [role=alert]').textContent(),/31/u);assert.equal(await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='history').length),before);
    });
    await t.test('clock-only grant has no historical record panel',async()=>{await mount({clockOnly:true});assert.equal(await action().count(),1);assert.equal(await page.locator('.es-clock-history').count(),0);assert.equal(await page.evaluate(()=>window.__attendance.calls.filter(c=>c.op==='history').length),0);});
    await t.test('revocation clears data and late state cannot restore signed-out DOM',async()=>{
      await mount({open:true});await page.evaluate(()=>{const f=window.__attendance;f.result.capabilities=f.result.capabilities.filter(c=>!c.startsWith('social.attendance.actual')&&c!=='social.attendance.clock');});await page.locator('[data-es-refresh]').click();await page.waitForFunction(()=>!document.querySelector('.es-loading'));assert.equal(await page.locator('[data-es-actual-attendance]').count(),0);
      await mount({delayed:true});await page.waitForFunction(()=>typeof window.__attendance.release==='function');await page.evaluate(()=>{window.MomoEmployeeSocialUI.dispose();delete window.nexerpAuth;window.__attendance.release();});await page.waitForTimeout(25);assert.equal(await page.locator('#view-employee-social').textContent(),'');
    });
    await t.test('mobile controls fit and remain keyboard reachable',async()=>{await mount({open:true});await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));const box=await action().boundingBox();assert.ok(box.height>=44);await action().focus();assert.equal(await action().evaluate(node=>node===document.activeElement),true);});
    assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();}
});
