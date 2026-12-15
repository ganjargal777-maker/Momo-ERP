// Reuse the verified same-day capture and focused product-order DB proof.
// No network, new backup, full Auth restore, provider calls or production writes.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT=resolve(import.meta.dirname,'..'),REF='lxjkkqypiwnnrjmnpick';
const MIGRATION='20261214101602_product_order_reports.sql';
const PRIOR_MIGRATION='20261214091958_report_hierarchy_delegation.sql';
const PRIOR_SHA='df2e0bfd6762832c175d7a64e04b6fd1e5a62adb0de6dea078d290a0c2e35457';
const PRIOR_ROLLBACK_SHA='cf5c90849eac1d010afae19c9c67ee44d2d3665107411248a54af6bc7aeadc73';
const SOURCE='C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts/capture-consistent-postgres-backup.mjs';
const REVIEWED_HIERARCHY_SOURCE='C:/Users/begii/.codex/worktrees/roles-admin-20261214/Momo-ERP/supabase/migrations';
const ROLLBACK_FLAGS=['exactPredecessorDefinitionsAndAclsRestored','newAssignmentsPreserved','savedReportsPreserved','auditPreserved','reapplyPreservesRows'];
const digest=value=>createHash('sha256').update(value).digest('hex');
const json=relative=>JSON.parse(readFileSync(join(ROOT,relative),'utf8'));
function requirePassedChecks(proof){assert.equal(proof.status,'PASS');assert.ok(Array.isArray(proof.checks)&&proof.checks.length>0&&proof.checks.every(check=>check.status==='PASS'));}
function requireRollback(proof){for(const field of ROLLBACK_FLAGS)assert.equal(proof.rollback?.[field],true);for(const value of Object.values(proof.rollback??{}))if(typeof value==='boolean')assert.equal(value,true);}
function reviewedPriorFile(relative,expected){
  const bytes=readFileSync(join(ROOT,relative)),raw=digest(bytes),lf=digest(bytes.toString('utf8').replace(/\r\n/gu,'\n'));
  assert.ok(raw===expected||lf===expected,'Prior reviewed source changed beyond checkout line endings');
  return {file:relative,reviewedSha256:expected,checkoutSha256:raw,normalizedLfSha256:lf,normalizedLineEndingsOnly:raw!==expected};
}
export async function validateProductOrderRelease({execute=false,migrationSha256,rollbackSha256}={}){
  if(!execute)return {status:'SKIPPED',reason:'explicit_execution_and_reviewed_hashes_required',productionWrites:0};
  const report={schemaVersion:1,status:'FAIL',scope:'reuse-verified-backup-and-one-focused-product-order-DB-run',projectRef:REF,checkedAtUtc:new Date().toISOString(),productionWrites:0,providerRequests:0,newBackupCapture:false,fullAuthRestoreRepeated:false,fullSuiteRepeated:false,rawRowsPrinted:false,credentialsPrinted:false,checks:[]};
  let stage='reviewed-inputs';
  try{
    assert.match(migrationSha256,/^[a-f0-9]{64}$/u);assert.match(rollbackSha256,/^[a-f0-9]{64}$/u);
    assert.equal(digest(readFileSync(join(ROOT,'supabase/migrations',MIGRATION))),migrationSha256);
    assert.equal(digest(readFileSync(join(ROOT,'supabase/rollback',MIGRATION))),rollbackSha256);
    report.reviewedMigration={file:MIGRATION,sha256:migrationSha256,rollbackSha256};
    const backup=json('docs/evidence/role-admin-backup.json'),prior=json('docs/evidence/role-admin-restore-gate.json'),real=json('docs/evidence/role-admin-data-retention.json');
    for(const proof of [backup,prior,real]){assert.equal(proof.status,'PASS');assert.equal(proof.projectRef,REF);}
    stage='physical-backup-and-owner-ACL';
    const {assertPrivatePath}=await import(pathToFileURL(SOURCE).href);
    const directory=backup.capture.protectedDirectory;assertPrivatePath(directory,{directory:true});
    const manifestPath=join(directory,'capture-manifest.json');assertPrivatePath(manifestPath);
    const manifestBytes=readFileSync(manifestPath),manifest=JSON.parse(manifestBytes);
    assert.equal(digest(manifestBytes),backup.capture.manifestSha256);assert.equal(manifest.projectRef,REF);
    assert.equal(manifest.singleConsistentSnapshotVerified,true);assert.equal(manifest.sourceSnapshotTransactionReadOnly,true);
    const archivePath=join(directory,'capture.dump');assertPrivatePath(archivePath);
    assert.equal(digest(readFileSync(archivePath)),backup.capture.archiveSha256);
    for(const file of manifest.files){const filePath=join(directory,file.name);assertPrivatePath(filePath);assert.equal(statSync(filePath).size,file.bytes);assert.equal(digest(readFileSync(filePath)),file.sha256);}
    for(const proof of [prior,real])assert.equal(proof.backup.archiveSha256,manifest.archiveSha256);
    assert.equal(real.originalRowsRetained,1071);
    report.backup={evidence:'role-admin-backup.json',captureAtUtc:manifest.completedAt,archiveSha256:manifest.archiveSha256,manifestSha256:digest(manifestBytes),tables:Object.keys(manifest.sourceRowCounts).length,schemas:manifest.schemas.length,filesVerified:manifest.files.length,ownerOnlyAclVerified:true,physicalHashesVerified:true,newTemporaryAccounts:0};
    report.checks.push({name:'reused-consistent-backup-physical-hashes-and-owner-ACL',status:'PASS'});
    stage='canonical-hierarchy-baseline';
    const hierarchySources=[];
    for(const migration of prior.migrations){
      const current=readFileSync(join(ROOT,'supabase/migrations',migration.file)),currentHash=digest(current);
      let normalizedLineEndingsOnly=false;
      if(currentHash!==migration.sha256){
        const reviewed=readFileSync(join(REVIEWED_HIERARCHY_SOURCE,migration.file));assert.equal(digest(reviewed),migration.sha256);
        assert.equal(current.toString('utf8').replace(/\r\n/gu,'\n'),reviewed.toString('utf8').replace(/\r\n/gu,'\n'));normalizedLineEndingsOnly=true;
      }
      hierarchySources.push({...migration,checkoutSha256:currentHash,normalizedLfSha256:digest(current.toString('utf8').replace(/\r\n/gu,'\n')),normalizedLineEndingsOnly});
    }
    assert.equal(prior.exactOriginalSaveFunctionRestored,true);assert.equal(prior.ownedFixtureCleaned,true);
    report.existingProof={schemaGate:'role-admin-restore-gate.json',realDataProof:'role-admin-data-retention.json',realDataOriginalRowsRetained:real.originalRowsRetained,canonicalTables:real.backup.tables,hierarchyMigrations:hierarchySources,currentReviewedHierarchySchemaPreviouslyVerified:true};
    report.checks.push({name:'canonical-role-hierarchy-reviewed-source-and-real-data-proof',status:'PASS'});
    stage='deployed-report-hierarchy-baseline';
    const hierarchyGate=json('docs/evidence/report-hierarchy-release-gate.json'),hierarchyDb=json('docs/evidence/report-hierarchy-db.json');
    requirePassedChecks(hierarchyGate);requirePassedChecks(hierarchyDb);requireRollback(hierarchyDb);
    assert.equal(hierarchyGate.projectRef,REF);assert.equal(hierarchyGate.reviewedMigration.sha256,PRIOR_SHA);assert.equal(hierarchyGate.reviewedMigration.rollbackSha256,PRIOR_ROLLBACK_SHA);
    assert.equal(hierarchyDb.migration?.sha256??hierarchyDb.migrationSha256,PRIOR_SHA);assert.equal(hierarchyDb.rollback?.sha256??hierarchyDb.rollbackSha256,PRIOR_ROLLBACK_SHA);
    assert.equal(hierarchyDb.productionWrites,0);assert.equal(hierarchyDb.ownedFixtureCleaned,true);
    assert.equal(hierarchyGate.backup.archiveSha256,manifest.archiveSha256);
    report.priorReportHierarchy={evidence:'report-hierarchy-release-gate.json',databaseEvidence:'report-hierarchy-db.json',migration:reviewedPriorFile('supabase/migrations/'+PRIOR_MIGRATION,PRIOR_SHA),rollback:reviewedPriorFile('supabase/rollback/'+PRIOR_MIGRATION,PRIOR_ROLLBACK_SHA),exactPredecessorAndRowsPreviouslyVerified:true};
    report.checks.push({name:'prior-deployed-report-hierarchy-source-and-rollback-proof',status:'PASS'});
    stage='focused-product-order-DB-proof';
    const db=json('docs/evidence/product-order-report-db.json');requirePassedChecks(db);requireRollback(db);
    assert.equal(db.migration?.sha256??db.migrationSha256,migrationSha256);assert.equal(db.rollback?.sha256??db.rollbackSha256,rollbackSha256);
    assert.equal(db.productionWrites,0);assert.equal(db.ownedFixtureCleaned,true);
    report.focusedDatabaseProof={evidence:'product-order-report-db.json',checks:db.checks,rollback:db.rollback,originalReports:db.originalReports,originalAssignments:db.originalAssignments,originalRoleGrantRows:db.originalRoleGrantRows,currentReviewedMigrationMatched:true,productionWrites:0,ownedFixtureCleaned:true};
    report.checks.push({name:'focused-product-order-authorization-data-validation-and-forward-safe-rollback',status:'PASS'});
    report.limitations=['The reused backup is point-in-time. Later business edits are preserved by additive installation and are never restored from this old snapshot.','The new migration and rollback are verified only by an isolated synthetic DB proof; live migration, ACL/fingerprints and deployment are checked separately.','A new backup, complete Auth restore and broad test suite were intentionally not repeated.'];
    report.status='PASS';
  }catch(error){report.failedStage=stage;report.blocker=error.code==='ENOENT'?'required-proof-or-protected-file-unavailable':'release-proof-mismatch';}
  report.finishedAtUtc=new Date().toISOString();
  writeFileSync(join(ROOT,'docs/evidence/product-order-release-gate.json'),JSON.stringify(report,null,2)+'\n');
  return report;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const options={};for(const arg of process.argv.slice(2)){if(arg==='--execute')options.execute=true;else if(arg.startsWith('--migration-sha256='))options.migrationSha256=arg.slice(19);else if(arg.startsWith('--rollback-sha256='))options.rollbackSha256=arg.slice(18);else throw Error('Unsupported release-gate argument');}
  const report=await validateProductOrderRelease(options);console.log(JSON.stringify(report,null,2));if(report.status==='FAIL')process.exitCode=1;
}
