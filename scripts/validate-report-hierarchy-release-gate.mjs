// Reuse the already verified same-day backup and the one focused DB/RBAC run.
// No network, new backup, full Auth restore, provider calls or production writes.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const ROOT=resolve(import.meta.dirname,'..'),REF='lxjkkqypiwnnrjmnpick';
const MIGRATION='20261214091958_report_hierarchy_delegation.sql';
const SOURCE='C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts/capture-consistent-postgres-backup.mjs';
const REVIEWED_HIERARCHY_SOURCE='C:/Users/begii/.codex/worktrees/roles-admin-20261214/Momo-ERP/supabase/migrations';
const digest=value=>createHash('sha256').update(value).digest('hex');
const json=relative=>JSON.parse(readFileSync(join(ROOT,relative),'utf8'));

export async function validateReportHierarchyRelease({execute=false,migrationSha256,rollbackSha256}={}){
  if(!execute)return {status:'SKIPPED',reason:'explicit_execution_and_reviewed_hashes_required',productionWrites:0};
  const report={schemaVersion:1,status:'FAIL',scope:'reuse-verified-backup-and-one-focused-hierarchy-DB-run',projectRef:REF,checkedAtUtc:new Date().toISOString(),productionWrites:0,providerRequests:0,newBackupCapture:false,fullAuthRestoreRepeated:false,fullSuiteRepeated:false,rawRowsPrinted:false,credentialsPrinted:false,checks:[]};
  let stage='reviewed-inputs';
  try{
    assert.match(migrationSha256,/^[a-f0-9]{64}$/u);assert.match(rollbackSha256,/^[a-f0-9]{64}$/u);
    assert.equal(digest(readFileSync(join(ROOT,'supabase/migrations',MIGRATION))),migrationSha256);
    assert.equal(digest(readFileSync(join(ROOT,'supabase/rollback',MIGRATION))),rollbackSha256);
    report.reviewedMigration={file:MIGRATION,sha256:migrationSha256,rollbackSha256};
    const backup=json('docs/evidence/role-admin-backup.json'),prior=json('docs/evidence/role-admin-restore-gate.json'),real=json('docs/evidence/role-admin-data-retention.json');
    assert.equal(backup.status,'PASS');assert.equal(prior.status,'PASS');assert.equal(real.status,'PASS');
    assert.equal(backup.projectRef,REF);assert.equal(prior.projectRef,REF);assert.equal(real.projectRef,REF);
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
    report.checks.push({name:'same-day-consistent-backup-physical-hashes-and-owner-ACL',status:'PASS'});
    stage='current-hierarchy-baseline';
    const hierarchySources=[];
    for(const migration of prior.migrations){
      const current=readFileSync(join(ROOT,'supabase/migrations',migration.file)),currentHash=digest(current);
      let normalizedLineEndingsOnly=false;
      if(currentHash!==migration.sha256){
        // Git's Windows checkout normalizes mixed line endings. Require the
        // original reviewed bytes and exact LF-normalized equality, not a new
        // unreviewed source hash or a silently accepted content change.
        const reviewed=readFileSync(join(REVIEWED_HIERARCHY_SOURCE,migration.file));
        assert.equal(digest(reviewed),migration.sha256);
        assert.equal(current.toString('utf8').replace(/\r\n/gu,'\n'),reviewed.toString('utf8').replace(/\r\n/gu,'\n'));
        normalizedLineEndingsOnly=true;
      }
      hierarchySources.push({...migration,checkoutSha256:currentHash,normalizedLfSha256:digest(current.toString('utf8').replace(/\r\n/gu,'\n')),normalizedLineEndingsOnly});
    }
    assert.equal(prior.exactOriginalSaveFunctionRestored,true);assert.equal(prior.ownedFixtureCleaned,true);
    report.existingProof={schemaGate:'role-admin-restore-gate.json',realDataProof:'role-admin-data-retention.json',realDataOriginalRowsRetained:real.originalRowsRetained,canonicalTables:real.backup.tables,hierarchyMigrations:hierarchySources,currentReviewedHierarchySchemaPreviouslyVerified:true};
    report.checks.push({name:'current-hierarchy-migration-hashes-match-verified-canonical-baseline',status:'PASS'});
    stage='focused-report-hierarchy-DB-proof';
    const db=json('docs/evidence/report-hierarchy-db.json');
    assert.equal(db.status,'PASS');
    // The DB runner records exact reviewed bytes; a later edit invalidates this gate.
    assert.equal(db.migration?.sha256??db.migrationSha256,migrationSha256);assert.equal(db.rollback?.sha256??db.rollbackSha256,rollbackSha256);
    assert.ok(Array.isArray(db.checks)&&db.checks.length>0&&db.checks.every(check=>check.status==='PASS'));
    assert.equal(db.productionWrites,0);assert.equal(db.ownedFixtureCleaned,true);
    for(const field of ['exactPredecessorDefinitionsAndAclsRestored','newAssignmentsPreserved','savedReportsPreserved','auditPreserved','reapplyPreservesRows'])assert.equal(db.rollback?.[field],true);
    report.focusedDatabaseProof={evidence:'report-hierarchy-db.json',checks:db.checks,rollback:db.rollback,originalReports:db.originalReports,originalAssignments:db.originalAssignments,originalRoleGrantRows:db.originalRoleGrantRows,currentReviewedMigrationMatched:true,productionWrites:0,ownedFixtureCleaned:true};
    report.checks.push({name:'one-focused-current-baseline-RBAC-CAS-and-forward-safe-rollback-run',status:'PASS'});
    report.limitations=['The reused backup is a point-in-time capture; normal later user report changes are preserved by the no-business-write installation and are not restored from the old snapshot.','New report authorization and rollback behavior were exercised only in an isolated synthetic database. Production ACL, fingerprints and public deployment are verified separately.','Full Auth restore, full test suite and new backup capture were intentionally not repeated.'];
    report.status='PASS';
  }catch(error){report.failedStage=stage;report.blocker=error.code==='ENOENT'?'required-proof-or-protected-file-unavailable':'release-proof-mismatch';}
  report.finishedAtUtc=new Date().toISOString();
  writeFileSync(join(ROOT,'docs/evidence/report-hierarchy-release-gate.json'),JSON.stringify(report,null,2)+'\n');
  return report;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const options={};for(const arg of process.argv.slice(2)){if(arg==='--execute')options.execute=true;else if(arg.startsWith('--migration-sha256='))options.migrationSha256=arg.slice(19);else if(arg.startsWith('--rollback-sha256='))options.rollbackSha256=arg.slice(18);else throw Error('Unsupported release-gate argument');}
  const report=await validateReportHierarchyRelease(options);console.log(JSON.stringify(report,null,2));if(report.status==='FAIL')process.exitCode=1;
}
