// Reuse the verified physical backup and focused import proof. No new restore,
// network, provider calls, production writes or business-data export.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const ROOT=resolve(import.meta.dirname,'..'),REF='lxjkkqypiwnnrjmnpick';
const MIGRATION='20261214112425_product_order_import_capacity.sql',PRIOR='20261214101602_product_order_reports.sql';
const PRIOR_SHA='a4c42c977cfb77722a00e10d010b3c032b1a922397dbc37218f7fee402e0dd48';
const PRIOR_ROLLBACK_SHA='01f7bb870b75855802997700dbd685997ab5d7b5a8b8daeee2b9ce24bc6d1996';
const SOURCE='C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts/capture-consistent-postgres-backup.mjs';
const FLAGS=['exactPredecessorDefinitionsAndAclsRestored','newAssignmentsPreserved','savedReportsPreserved','auditPreserved','reapplyPreservesRows'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const json=relative=>JSON.parse(readFileSync(join(ROOT,relative),'utf8'));
function passed(proof){assert.equal(proof.status,'PASS');assert.ok(proof.checks?.length&&proof.checks.every(c=>c.status==='PASS'));}
function rollback(proof){for(const field of FLAGS)assert.equal(proof.rollback?.[field],true);for(const value of Object.values(proof.rollback??{}))if(typeof value==='boolean')assert.equal(value,true);}
function reviewed(relative,expected){const bytes=readFileSync(join(ROOT,relative)),raw=hash(bytes),lf=hash(bytes.toString('utf8').replace(/\r\n/gu,'\n'));assert.ok(raw===expected||lf===expected,'Reviewed predecessor changed beyond checkout line endings');return {file:relative,reviewedSha256:expected,checkoutSha256:raw,normalizedLfSha256:lf,normalizedLineEndingsOnly:raw!==expected};}
export async function validateReportOperationsRelease({execute=false,migrationSha256,rollbackSha256}={}){
 if(!execute)return {status:'SKIPPED',reason:'explicit_execution_and_reviewed_hashes_required',productionWrites:0};
 const report={schemaVersion:1,status:'FAIL',projectRef:REF,scope:'reused-physical-backup-and-one-focused-report-import-workflow',checkedAtUtc:new Date().toISOString(),productionWrites:0,providerRequests:0,newBackupCapture:false,fullAuthRestoreRepeated:false,fullSuiteRepeated:false,rawRowsPrinted:false,credentialsPrinted:false,checks:[]};let stage='reviewed-new-inputs';
 try{
  assert.match(migrationSha256,/^[a-f0-9]{64}$/u);assert.match(rollbackSha256,/^[a-f0-9]{64}$/u);
  assert.equal(hash(readFileSync(join(ROOT,'supabase/migrations',MIGRATION))),migrationSha256);assert.equal(hash(readFileSync(join(ROOT,'supabase/rollback',MIGRATION))),rollbackSha256);
  report.reviewedMigration={file:MIGRATION,sha256:migrationSha256,rollbackSha256};
  stage='deployed-product-order-baseline';const prior=json('docs/evidence/product-order-release-gate.json'),priorDb=json('docs/evidence/product-order-report-db.json');passed(prior);passed(priorDb);rollback(priorDb);
  assert.equal(prior.projectRef,REF);assert.equal(prior.reviewedMigration.sha256,PRIOR_SHA);assert.equal(prior.reviewedMigration.rollbackSha256,PRIOR_ROLLBACK_SHA);assert.equal(priorDb.migrationSha256,PRIOR_SHA);assert.equal(priorDb.rollbackSha256,PRIOR_ROLLBACK_SHA);assert.equal(priorDb.productionWrites,0);assert.equal(priorDb.ownedFixtureCleaned,true);
  report.priorProductOrder={evidence:'product-order-release-gate.json',databaseEvidence:'product-order-report-db.json',migration:reviewed('supabase/migrations/'+PRIOR,PRIOR_SHA),rollback:reviewed('supabase/rollback/'+PRIOR,PRIOR_ROLLBACK_SHA),baselineChecks:prior.checks,focusedRollbackPreviouslyVerified:true};
  report.checks.push({name:'reviewed-deployed-product-order-source-and-prior-rollback-proof',status:'PASS'});
  stage='physical-backup-owner-ACL';const backup=json('docs/evidence/role-admin-backup.json'),restore=json('docs/evidence/role-admin-restore-gate.json'),retention=json('docs/evidence/role-admin-data-retention.json');for(const proof of[backup,restore,retention]){assert.equal(proof.status,'PASS');assert.equal(proof.projectRef,REF);}
  const {assertPrivatePath}=await import(pathToFileURL(SOURCE).href),directory=backup.capture.protectedDirectory;assertPrivatePath(directory,{directory:true});const manifestPath=join(directory,'capture-manifest.json');assertPrivatePath(manifestPath);const bytes=readFileSync(manifestPath),manifest=JSON.parse(bytes);
  assert.equal(hash(bytes),backup.capture.manifestSha256);assert.equal(manifest.projectRef,REF);assert.equal(manifest.singleConsistentSnapshotVerified,true);assert.equal(manifest.sourceSnapshotTransactionReadOnly,true);
  const archivePath=join(directory,'capture.dump');assertPrivatePath(archivePath);assert.equal(hash(readFileSync(archivePath)),backup.capture.archiveSha256);
  for(const file of manifest.files){const path=join(directory,file.name);assertPrivatePath(path);assert.equal(statSync(path).size,file.bytes);assert.equal(hash(readFileSync(path)),file.sha256);}
  for(const proof of[prior,restore,retention])assert.equal(proof.backup.archiveSha256,manifest.archiveSha256);assert.equal(retention.originalRowsRetained,1071);assert.equal(restore.exactOriginalSaveFunctionRestored,true);assert.equal(restore.ownedFixtureCleaned,true);
  report.backup={evidence:'role-admin-backup.json',captureAtUtc:manifest.completedAt,archiveSha256:manifest.archiveSha256,manifestSha256:hash(bytes),tables:Object.keys(manifest.sourceRowCounts).length,schemas:manifest.schemas.length,filesVerified:manifest.files.length,ownerOnlyAclVerified:true,physicalHashesVerified:true};
  report.existingProof={schemaGate:'role-admin-restore-gate.json',realDataProof:'role-admin-data-retention.json',canonicalTables:retention.backup.tables,originalRowsPreviouslyRetained:retention.originalRowsRetained};
  report.checks.push({name:'reused-104-table-consistent-backup-physical-hashes-owner-ACL-and-prior-restore-proof',status:'PASS'});
  stage='focused-import-archive-and-rollback-proof';const db=json('docs/evidence/product-order-import-db.json');passed(db);rollback(db);assert.equal(db.migrationSha256,migrationSha256);assert.equal(db.rollbackSha256,rollbackSha256);assert.equal(db.productionWrites,0);assert.equal(db.providerRequests,0);assert.equal(db.globalErpBusinessWrites,0);assert.equal(db.ownedFixtureCleaned,true);assert.equal(db.importRows.inventory,2000);assert.equal(db.importRows.purchases,931);assert.equal(db.importRows.sales,931);assert.equal(db.limits.reportDataBytes,2097152);
  report.focusedDatabaseProof={evidence:'product-order-import-db.json',checks:db.checks,rollback:db.rollback,importRows:db.importRows,limits:db.limits,globalErpBusinessWrites:0,productionWrites:0,ownedFixtureCleaned:true};report.checks.push({name:'focused-2000-row-import-RLS-byte-cap-weekly-archive-source-and-code-rollback',status:'PASS'});
  report.limitations=['The backup is point-in-time; later user edits are preserved and never replaced from this snapshot.','The new migration changes code/validator metadata only; production migration, fingerprints, ACLs and deployed assets are verified separately.','No fresh backup, complete Auth restore, broad test suite, provider request or production acceptance mutation was repeated.'];report.status='PASS';
 }catch(error){report.failedStage=stage;report.blocker=error.code==='ENOENT'?'required-proof-or-protected-file-unavailable':'release-proof-mismatch';}
 report.finishedAtUtc=new Date().toISOString();writeFileSync(join(ROOT,'docs/evidence/report-operations-release-gate.json'),JSON.stringify(report,null,2)+'\n');return report;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const options={};for(const arg of process.argv.slice(2)){if(arg==='--execute')options.execute=true;else if(arg.startsWith('--migration-sha256='))options.migrationSha256=arg.slice(19);else if(arg.startsWith('--rollback-sha256='))options.rollbackSha256=arg.slice(18);else throw Error('Unsupported release-gate argument');}const report=await validateReportOperationsRelease(options);console.log(JSON.stringify(report,null,2));if(report.status==='FAIL')process.exitCode=1;}
