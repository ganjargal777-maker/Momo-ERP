import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const window={};runInNewContext(readFileSync(new URL('../dist/navigation-policy.js',import.meta.url),'utf8'),{window});

test('marketing requires its explicit read permission in each release mode',()=>{
  for(const mode of ['full','ai-social']){
    const reader=window.MomoNavigationPolicy.create({mode,can:code=>code==='marketing.read'});
    assert.equal(reader.allowed('marketing'),true);assert.equal(reader.comingSoon('marketing'),false);assert.equal(reader.initial('marketing'),'marketing');assert.equal(reader.initial(),'marketing');
    for(const code of ['marketing.manage','social_inbox.read','products.read','dashboard.view','periodic_reports.view']){
      const denied=window.MomoNavigationPolicy.create({mode,can:permission=>permission===code,localMock:true,employee:true});
      assert.equal(denied.allowed('marketing'),false);
    }
  }
});

test('marketing assets are loaded before authentication and included in curated public output',async()=>{
  const html=readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
  const {PUBLIC_FILES}=await import('../scripts/build-deployment.mjs');
  for(const file of ['marketing-model.js','marketing-service.js','marketing-ui.js','marketing.css']){assert.equal(PUBLIC_FILES.includes(file),true);assert.ok(html.includes('"'+file+'"'));}
  assert.ok(html.includes('data-view="marketing"'));assert.ok(html.includes('id="view-marketing"'));assert.ok(html.includes('id="marketing-root"'));
  assert.ok(html.indexOf('src="marketing-ui.js"')<html.indexOf('src="auth.js"'));
});
