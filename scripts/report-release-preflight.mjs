// Read-only public snapshot, isolated restore, and curated report build.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { resolve, join, dirname, basename, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { buildDeployment, PUBLIC_FILES } from './build-deployment.mjs';

const root=resolve(import.meta.dirname,'..');
const source=resolve(process.env.MOMO_RELEASE_BASELINE_REPOSITORY||root);
const baseline='1e42efd9df46be538bf8d66ec29cd9224724146b';
const origin='https://erp.momoshop.mn';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const git=(...args)=>execFileSync('git',args,{cwd:source,windowsHide:true,maxBuffer:8*1024*1024});
const report={checkedAtUtc:new Date().toISOString(),status:'FAIL',productionWrites:0,baseline,
  previousDeployment:{id:'FvDigW8cfeSZTPw82LHkyuHSvGmh',url:'https://momo-benhs6lku-momoshop1.vercel.app',dashboardReadyVerified:true},checks:[]};
const runId=randomUUID();
const snapshot=resolve(root,'..','production-ui-backup','report-predeploy-'+runId);
let restore;
try{
  const sourceBuild=git('show',baseline+':scripts/build-deployment.mjs').toString('utf8');
  const declaration=/PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(sourceBuild);assert.ok(declaration);
  const files=[...declaration[1].matchAll(/'([^']+)'/gu)].map(m=>m[1]);
  const assets=git('ls-tree','-r','--name-only',baseline,'--','dist/assets').toString('utf8').trim().split(/\r?\n/u).filter(Boolean).map(x=>x.slice(5));
  files.push(...assets);assert.ok(files.length<100);mkdirSync(snapshot,{recursive:true});
  writeFileSync(join(snapshot,'owner.json'),JSON.stringify({runId,scope:'public-frontend-only',baseline}));
  let runtime;const entries=[];
  for(const file of files){
    assert.match(file,/^[a-zA-Z0-9_.\/-]+$/u);assert.ok(!file.split('/').includes('..'));
    const response=await fetch(origin+(file==='index.html'?'/':'/'+file),{redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Cache-Control':'no-cache'}});
    assert.equal(response.status,200,file);const bytes=Buffer.from(await response.arrayBuffer());assert.ok(bytes.length>0&&bytes.length<4*1024*1024);
    if(file==='runtime-config.js'){
      const match=/^\s*window\.__NEXERP_CONFIG__\s*=\s*(\{[\s\S]*\});?\s*$/u.exec(bytes.toString('utf8'));assert.ok(match);runtime=JSON.parse(match[1]);
      assert.equal(runtime.url,'https://lxjkkqypiwnnrjmnpick.supabase.co');assert.match(runtime.publishableKey,/^sb_publishable_[A-Za-z0-9_-]{8,512}$/u);
      assert.ok(Object.keys(runtime).every(key=>['url','publishableKey','uiMode','phase9Messaging'].includes(key)));
    }else assert.equal(sha(bytes),sha(git('show',baseline+':dist/'+file)),'Live baseline drift '+file);
    const target=join(snapshot,file);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes,{flag:'wx'});entries.push({file,bytes:bytes.length,sha256:sha(bytes)});
  }
  report.checks.push({name:'current_production_static_matches_reviewed_source',status:'PASS',files:entries.length});
  writeFileSync(join(snapshot,'manifest.json'),JSON.stringify({runId,baseline,files:entries},null,2)+'\n');
  restore=mkdtempSync(join(tmpdir(),'momo-report-ui-restore-'));writeFileSync(join(restore,'owner.txt'),runId);
  for(const entry of entries){const target=join(restore,entry.file);mkdirSync(dirname(target),{recursive:true});copyFileSync(join(snapshot,entry.file),target);assert.equal(sha(readFileSync(target)),entry.sha256);}
  report.checks.push({name:'isolated_frontend_restore',status:'PASS',files:entries.length});
  const result=buildDeployment({rootDirectory:root,env:{VITE_SUPABASE_URL:runtime.url,VITE_SUPABASE_PUBLISHABLE_KEY:runtime.publishableKey,
    MOMO_UI_MODE:runtime.uiMode??'full',MOMO_PHASE9_MESSAGING_ENABLED:String(runtime.phase9Messaging===true)}});
  assert.equal(result.legacyCatalogPublished,false);assert.equal(PUBLIC_FILES.length,16);
  for(const file of ['report-model.js','report-service.js','report-ui.js','reports.css'])assert.ok(existsSync(join(root,'build',file)));
  for(const file of ['styles.css','auth.js','core-service.js','core-ui.js','social-service.js','social.js','about.html'])assert.equal(sha(readFileSync(join(root,'build',file))),sha(git('show',baseline+':dist/'+file)),'Unrelated source changed '+file);
  for(const file of ['index.html','navigation-policy.js'])assert.doesNotMatch(readFileSync(join(root,'build',file),'utf8'),/boost-(?:model|service|ui)|data-view="boost"/u);
  report.checks.push({name:'report_only_build_preserves_deployed_core_social_and_legal_files',status:'PASS',publicFiles:PUBLIC_FILES.length,boostExcluded:true});
  report.runtime={projectRef:'lxjkkqypiwnnrjmnpick',uiMode:runtime.uiMode,phase9Messaging:runtime.phase9Messaging===true,secretValuesReported:false};
  report.snapshotDirectory=snapshot;report.status='PASS';
}catch(error){report.error=String(error.message).slice(0,500);}
finally{
  if(restore){assert.equal(dirname(restore),resolve(tmpdir()));assert.ok(basename(restore).startsWith('momo-report-ui-restore-'));assert.equal(readFileSync(join(restore,'owner.txt'),'utf8'),runId);rmSync(restore,{recursive:true,force:false});}
  mkdirSync(join(root,'docs/evidence'),{recursive:true});writeFileSync(join(root,'docs/evidence/report-release-preflight.json'),JSON.stringify(report,null,2)+'\n');
}
console.log(JSON.stringify(report,null,2));if(report.status!=='PASS')process.exitCode=1;
