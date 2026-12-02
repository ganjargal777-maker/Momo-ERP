import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {startSocialMockServer} from '../scripts/serve-social-mock.mjs';
import {PUBLIC_FILES} from '../scripts/build-deployment.mjs';

test('visual fixture binds only an ephemeral loopback port and serves the authored UI under explicit synthetic CSP',async t=>{
  const fixture=await startSocialMockServer();t.after(()=>fixture.close());
  assert.equal(fixture.server.address().address,'127.0.0.1');assert.ok(fixture.server.address().port>0);
  const page=await fetch(fixture.url),html=await page.text();
  assert.equal(page.status,200);assert.match(html,/SYNTHETIC MOCK/);assert.match(html,/fixed@example.invalid/);
  assert.match(html,/id="view-ai-inbox"/);assert.match(html,/id="view-ai-assistant"/);
  assert.doesNotMatch(html,/supabase-js|cdn\.|https:\/\//);
  assert.match(page.headers.get('content-security-policy'),/connect-src 'none'/);
  assert.match(page.headers.get('content-security-policy'),/form-action 'none'/);
  assert.equal(page.headers.get('cache-control'),'no-store');assert.equal(page.headers.get('access-control-allow-origin'),null);
  for(const file of['social.js','social-service.js','styles.css']){
    const result=await fetch(fixture.origin+'/'+file);assert.equal(result.status,200);
    assert.equal(await result.text(),await readFile(new URL('../dist/'+file,import.meta.url),'utf8'));
  }
  const bootstrap=await(await fetch(fixture.origin+'/fixture-bootstrap.js')).text();
  assert.match(bootstrap,/phase9Messaging:true/);assert.match(bootstrap,/uiMode:'ai-social'/);
  assert.doesNotMatch(bootstrap,/client:|createClient|social_inbox\.reply_send|social_inbox\.order_create|orders\.create/);
});

test('fixture rejects nonmock entry, every write method, foreign Host, config and nonallowlisted files',async t=>{
  const fixture=await startSocialMockServer();t.after(()=>fixture.close());
  for(const path of['/','/?socialMock=0','/?socialMock=1&extra=1'])assert.equal((await fetch(fixture.origin+path)).status,400);
  for(const path of['/.env','/runtime-config.js','/products.json','/auth.js','/api/orders','/scripts/serve-social-mock.mjs','/social.js?x=1','/social%2ejs']){
    assert.equal((await fetch(fixture.origin+path)).status,404,path);
  }
  for(const method of['POST','PUT','DELETE','PATCH','OPTIONS'])assert.equal((await fetch(fixture.url,{method})).status,405);
  const foreignHost=await new Promise((accept,reject)=>{
    const request=http.get(fixture.url,{headers:{host:'foreign.example.invalid'}},response=>{response.resume();response.once('end',()=>accept(response.statusCode));});request.once('error',reject);
  });assert.equal(foreignHost,403);
  assert.equal((await fetch(fixture.origin+'/social.js',{method:'HEAD'})).status,200);
});

test('loopback fixture files are absent from production deployment inventory',()=>{
  assert.ok(PUBLIC_FILES.includes('social.js'));assert.ok(PUBLIC_FILES.includes('social-service.js'));
  for(const file of['fixture-bootstrap.js','fixture.css','serve-social-mock.mjs','social-mock-server.test.mjs'])assert.equal(PUBLIC_FILES.includes(file),false);
});
