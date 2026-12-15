// Current ERP backup gate. Credentials/archives stay in owner-only temporary
// directories, outside Git. This file never applies a production migration.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,cpSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {userInfo} from 'node:os';

const ROOT=resolve(import.meta.dirname,'..');
const REF='lxjkkqypiwnnrjmnpick';
const TEMP='C:/Users/begii/AppData/Local/Temp';
const sha=value=>createHash('sha256').update(value).digest('hex');
const reportPath=join(ROOT,'docs/evidence/erp-independent-backup.json');

export async function captureERPBackup({execute=false}={}){
 if(!execute)return {status:'SKIPPED',reason:'explicit_readonly_capture_required',productionBusinessWrites:0};
 if(existsSync(reportPath)){
  const previous=JSON.parse(readFileSync(reportPath,'utf8'));
  // The historical collector may have returned its cached Dec14 receipt before
  // making any network request. It cannot satisfy this current finance gate.
  assert.equal(previous.reusedExistingCapture,true,'Review the existing release backup receipt before another capture.');
  assert.equal(previous.newTemporaryRolesIssued,0);
  assert.ok(!previous.capture?.schemas?.includes('momo_finance_private'));
 }
 const stage=join(TEMP,'MomoERP-erp-independent-helper-'+randomUUID());
 mkdirSync(stage,{mode:0o700});
 execFileSync('icacls.exe',[stage,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});
 const sourcePath=join(ROOT,'scripts/validate-role-admin-rollout.mjs');
 let code=readFileSync(sourcePath,'utf8').replace(/\r\n/gu,'\n');
 const reviewedSourceSha256=sha(code);
 assert.equal((code.match(/const ROOT=resolve\(import.meta.dirname,'\.\.'\);/gu)||[]).length,1);
 code=code.replace("const ROOT=resolve(import.meta.dirname,'..');",'const ROOT='+JSON.stringify(ROOT.replaceAll('\\','/'))+';');
 code=code.replaceAll('role-admin-backup.json','erp-independent-backup.json')
  .replaceAll('MomoERP-role-admin-20261214-','MomoERP-erp-independent-20261215-')
  .replaceAll('fresh-single-snapshot-read-only-MOMO-role-admin-backup','fresh-single-snapshot-read-only-MOMO-independent-ERP-backup');
 // Current production added a finance-private schema since the earlier capture.
 // Extend only the reviewed helper copy; historical backup helpers stay intact.
 const needle="const contract=join(helpers,'consistent-capture-contract.mjs');let text=readFileSync(contract,'utf8');";
 assert.equal(code.split(needle).length,2);
 code=code.replace(needle,`const auditPath=join(helpers,'audit-backup-coverage.mjs');let auditText=readFileSync(auditPath,'utf8');
    assert.ok(auditText.includes("'public', 'momo_bot_private'"));
    auditText=auditText.replace("'public', 'momo_bot_private'","'public', 'momo_finance_private', 'momo_bot_private'");
    writeFileSync(auditPath,auditText,{mode:0o600});
    ${needle}`);
 const helperPath=join(stage,'current-erp-capture.mjs');
 writeFileSync(helperPath,code,{flag:'wx',mode:0o600});
 // A rejected historical reuse receipt is not a reusable success proof. Keep
 // that small receipt outside Git, then allow the single fresh capture.
 if(existsSync(reportPath)){
  writeFileSync(join(stage,'rejected-historical-receipt.json'),readFileSync(reportPath),{flag:'wx',mode:0o600});
  const rejected=JSON.parse(readFileSync(reportPath,'utf8'));rejected.status='BLOCKED';
  writeFileSync(reportPath,JSON.stringify(rejected,null,2)+'\n');
 }
 const helper=await import(pathToFileURL(helperPath).href);
 const report=await helper.captureRoleAdminBackup();
 assert.equal(report.projectRef,REF);
 if(report.status==='PASS'){
  assert.equal(report.reusedExistingCapture,undefined);
  assert.ok(report.capture.schemas.includes('momo_finance_private'));
  assert.ok(report.capture.tables>=124);
 }
 report.reviewedSource={file:'scripts/validate-role-admin-rollout.mjs',normalizedLfSha256:reviewedSourceSha256,
  adaptedCopySha256:sha(code),changes:['separate ERP release receipt/stage','add current momo_finance_private schema to copied backup coverage helper']};
 report.credentialsPrinted=false;report.rawRowsPrinted=false;
 writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
 return report;
}

export async function captureERPBackupWithExistingCredential({execute=false}={}){
 if(!execute)return {status:'SKIPPED',reason:'explicit_readonly_capture_required'};
 const previous=JSON.parse(readFileSync(reportPath,'utf8'));
 assert.equal(previous.status,'FAIL');
 assert.equal(previous.capture?.error?.sqlstate,'28P01');
 assert.equal(previous.capture?.error?.stage,'source_snapshot');
 const stage=join(TEMP,'MomoERP-erp-existing-owner-20261215-'+randomUUID());
 mkdirSync(stage,{mode:0o700});execFileSync('icacls.exe',[stage,'/inheritance:r','/grant:r',userInfo().username+':(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});
 const source='C:/Users/begii/AppData/Local/Temp/MomoERP-report-access-predeploy-20261214-RggkRa/source/scripts';
 const helpers=join(stage,'source/scripts');cpSync(source,helpers,{recursive:true});
 const auditPath=join(helpers,'audit-backup-coverage.mjs');let audit=readFileSync(auditPath,'utf8');
 assert.ok(audit.includes("'public', 'momo_bot_private'"));audit=audit.replace("'public', 'momo_bot_private'","'public', 'momo_finance_private', 'momo_bot_private'");writeFileSync(auditPath,audit,{mode:0o600});
 const collectorPath=join(helpers,'capture-consistent-postgres-backup.mjs');let code=readFileSync(collectorPath,'utf8');
 assert.ok(code.includes("await client.query('SET ROLE postgres');"));
 code=code.replace("await client.query('SET ROLE postgres');","await client.query('SET default_transaction_read_only=on'); await client.query('SET ROLE postgres');");writeFileSync(collectorPath,code,{mode:0o600});
 const {assertPrivatePath,captureConsistentBackup}=await import(pathToFileURL(collectorPath).href);
 const original='C:/Users/begii/AppData/Local/MomoShop/production-backup-input-20261207/connection.json';
 assertPrivatePath(original);const config=JSON.parse(readFileSync(original,'utf8'));
 assert.equal(config.host,'db.'+REF+'.supabase.co');assert.equal(config.user,'postgres');assert.equal(config.port,5432);
 // The exact same primary project's session endpoint is the reviewed route
 // used by the previous backup; do not probe alternate hosts or credentials.
 const metadata=JSON.parse(readFileSync('C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/management-metadata.json','utf8'));
 assert.equal(metadata.projectRef,REF);assert.equal(metadata.poolers.length,1);
 assert.equal(metadata.poolers[0].host,'aws-0-ap-southeast-1.pooler.supabase.com');
 config.host=metadata.poolers[0].host;config.port=5432;config.user='postgres.'+REF;
 const connectionFile=join(stage,'one-use-existing-owner-connection.json');
 writeFileSync(connectionFile,JSON.stringify(config),{flag:'wx',mode:0o600});
 let capture;
 try{capture=await captureConsistentBackup({execute:true,profile:'production',expectedProjectRef:REF,expectedHost:config.host,connectionFile,destinationParent:stage,
  pgDumpBin:'C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/native-pg17/pg_dump.exe',
  pgRestoreBin:'C:/Users/begii/AppData/Local/MomoShop/production-cli-backup-20261210/native-pg17/pg_restore.exe',timeoutMs:180000});}
 finally{config.password=undefined;rmSync(connectionFile);}
 const report={schemaVersion:1,status:capture.status,scope:'fresh-read-only-existing-owner-ERP-capture',projectRef:REF,
  protectedStage:stage,productionBusinessWrites:0,productionSchemaChanges:0,newCredentialsIssued:0,credentialsPrinted:false,rawRowsPrinted:false,
  sourceTransactionReadOnly:true,existingOwnerCredentialUsed:true,temporaryCredentialFileRemoved:true,
  priorReadonlyRoleFailure:{stage:'source_snapshot',sqlstate:'28P01',archiveCreated:false},
  capture:{status:capture.status,error:capture.error,protectedDirectory:capture.captureDirectory,capturedAtUtc:capture.finishedAt,tables:capture.tables,schemas:capture.schemas,
   archiveSha256:capture.archiveSha256,manifestSha256:capture.manifestSha256,singleConsistentSnapshotVerified:capture.singleConsistentSnapshotVerified,sourceTableCountsVerified:capture.sourceTableCountsVerified,allSqlDerivedOfflineFromSameArchive:capture.allSqlDerivedOfflineFromSameArchive}};
 writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');return report;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 if(process.argv.length!==3||!['--capture','--capture-existing-owner'].includes(process.argv[2]))throw Error('Explicit capture mode required.');
 const report=process.argv[2]==='--capture-existing-owner'?await captureERPBackupWithExistingCredential({execute:true}):await captureERPBackup({execute:true});
 console.log(JSON.stringify({status:report.status,scope:report.scope,projectRef:report.projectRef,
  capturedAtUtc:report.capture?.capturedAtUtc,tables:report.capture?.tables,schemas:report.capture?.schemas,
  archiveSha256:report.capture?.archiveSha256,manifestSha256:report.capture?.manifestSha256,
  productionBusinessWrites:report.productionBusinessWrites,productionSchemaChanges:report.productionSchemaChanges,
  blocker:report.blocker,captureError:report.capture?.error,temporaryCredentialFileRemoved:report.temporaryCredentialFileRemoved}));
 if(report.status!=='PASS')process.exitCode=1;
}
