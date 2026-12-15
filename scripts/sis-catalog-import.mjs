// Manual SIS XLSX -> private approved payload -> authenticated Admin RPC.
// Default prepare mode does no network I/O. No source data enters Git/public build.
import {createHash} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,chmodSync,realpathSync} from 'node:fs';
import {resolve,dirname,basename,relative,isAbsolute,sep,join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url),model=require('./sis-catalog-model.cjs');
export const SIS_MODEL_SHA256='fef2b9aa57ff9b8a5ad47f861a5e0d21d24a10427887358abaf557a46fa18e5e';
export const SIS_PROJECT='lxjkkqypiwnnrjmnpick';
export const SIS_ORGANIZATION='6c8017d2-664b-4290-b8e5-c08067e23714';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{code});};
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(value);
export function buildSisImport(rows,{fileName,fileSha256,capturedAt}={}){
 if(!/^[a-f0-9]{64}$/u.test(fileSha256??'')||!Number.isFinite(Date.parse(capturedAt))||typeof fileName!=='string'||!fileName||fileName.length>255)fail('invalid_source_metadata');
 const parsed=model.parseCatalogRows(rows);
 if(parsed.errors.some(error=>error.row===1)||!parsed.rows.length)fail('invalid_sis_headers_or_no_approved_rows');
 const grouped=new Map();for(const error of parsed.errors){if(!grouped.has(error.row))grouped.set(error.row,new Set());grouped.get(error.row).add(error.code);}
 const sourceCreatedIndex=parsed.headers.indexOf('Үүсэгсэн огноо');
 const payload={file_sha256:fileSha256,file_name:fileName,captured_at:capturedAt,total_rows:parsed.counts.total,
  rows:parsed.rows.map(row=>({row:row.rowNumber,code:row.sku,name:row.name,category:row.category,department:row.section,
   sale_price:row.price,discount_price:row.discountPrice,cost_price:row.cost,total_stock:row.stock,product_number:row.productNumber,
   source_created_at:sourceCreatedIndex>=0&&rows[row.rowNumber-1]?.[sourceCreatedIndex]!=null?String(rows[row.rowNumber-1][sourceCreatedIndex]).slice(0,100):null})),
  rejections:[...grouped].map(([row,codes])=>({row,codes:[...codes].sort()})).sort((a,b)=>a.row-b.row)};
 if(payload.rows.length+payload.rejections.length!==payload.total_rows)fail('rejection_row_count_mismatch');
 return {payload,summary:{counts:parsed.counts,errorsByCode:parsed.errors.reduce((counts,error)=>(counts[error.code]=(counts[error.code]??0)+1,counts),{}),
  headers:parsed.headers,stockSemantics:'external_unreconciled',warehouseStockWrites:0,productNumberIsBarcode:false,descriptionImported:false}};
}
export function readSisWorkbook(sourcePath,pythonExecutable){
 const path=realpathSync(sourcePath),bytes=readFileSync(path);if(!/\.xlsx$/iu.test(path)||bytes.length>16*1024*1024)fail('invalid_source_workbook');
 const python=[
  'import sys,json,datetime,zipfile,openpyxl',
  "sys.stdout.reconfigure(encoding='utf-8')",
  'p=sys.argv[1]',
  'with zipfile.ZipFile(p) as z:',
  " if sum(i.file_size for i in z.infolist())>100*1024*1024 or any(n.startswith('xl/externalLinks/') for n in z.namelist()): raise ValueError('unsupported_workbook_structure')",
  'w=openpyxl.load_workbook(p,data_only=False,read_only=True)',
  's=w.active',
  "if s.max_row>5001 or s.max_column>30: raise ValueError('workbook_dimension_limit')",
  "if any(c.data_type=='f' for row in s.iter_rows() for c in row): raise ValueError('formula_snapshot_unverified')",
  'rows=[list(row) for row in s.iter_rows(values_only=True)]',
  "used=max((i+1 for row in rows for i,v in enumerate(row) if v is not None and (not isinstance(v,str) or v.strip())),default=0)",
  'rows=[row[:used] for row in rows]',
  'def default(v):',
  ' if isinstance(v,(datetime.date,datetime.datetime,datetime.time)): return v.isoformat()',
  ' raise TypeError(type(v).__name__)',
  "print(json.dumps({'sheet':s.title,'physicalRows':s.max_row,'physicalColumns':s.max_column,'usedColumns':used,'rows':rows},ensure_ascii=False,default=default))",
  'w.close()'].join('\n');
 const result=spawnSync(pythonExecutable,['-c',python,path],{encoding:'utf8',windowsHide:true,maxBuffer:24*1024*1024});
 if(result.status!==0)fail('typed_workbook_read_failed');
 let workbook;try{workbook=JSON.parse(result.stdout);}catch{fail('typed_workbook_read_failed');}
 return {workbook,bytes,path};
}
function protectDirectory(directory){
 if(process.platform==='win32'){
  const who=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true}),sid=who.match(/S-1-5-[0-9-]+/u)?.[0];
  if(!sid)fail('private_artifact_owner_unknown');
  try{execFileSync('icacls.exe',[directory,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F'],{stdio:'pipe',windowsHide:true});}catch{fail('private_artifact_acl_failed');}
 }else chmodSync(directory,0o700);
}
export function prepareSisImport({sourcePath,artifactsDirectory,pythonExecutable,capturedAt=new Date().toISOString()}={}){
 const repository=resolve(import.meta.dirname,'..'),destination=resolve(artifactsDirectory??'');
 const child=relative(repository,destination);if(!artifactsDirectory||!isAbsolute(artifactsDirectory)||(!isAbsolute(child)&&child!== '..'&&!child.startsWith('..'+sep)))fail('private_artifacts_must_be_outside_repository');
 const parser=readFileSync(new URL('./sis-catalog-model.cjs',import.meta.url));if(sha(parser)!==SIS_MODEL_SHA256)fail('canonical_sis_parser_changed');
 const source=readSisWorkbook(sourcePath,pythonExecutable),fileSha256=sha(source.bytes),built=buildSisImport(source.workbook.rows,{fileName:basename(source.path),fileSha256,capturedAt});
 mkdirSync(destination,{recursive:true});const directory=mkdtempSync(join(destination,'sis-'+fileSha256.slice(0,12)+'-'));protectDirectory(directory);
 const payloadBytes=Buffer.from(JSON.stringify(built.payload));
 writeFileSync(join(directory,'approved-payload.private.json'),payloadBytes,{flag:'wx',mode:0o600});
 writeFileSync(join(directory,'quarantine.private.json'),JSON.stringify({sourceSha256:fileSha256,rejections:built.payload.rejections},null,2)+'\n',{flag:'wx',mode:0o600});
 const manifest={schemaVersion:1,mode:'PREPARED_NOT_IMPORTED',sourcePath:source.path,sourceSha256:fileSha256,sourceBytes:source.bytes.length,
  parserSourceCommit:'093873a',parserSha256:SIS_MODEL_SHA256,sheet:source.workbook.sheet,physicalRows:source.workbook.physicalRows,
  physicalColumns:source.workbook.physicalColumns,usedColumns:source.workbook.usedColumns,capturedAt,capturedAtMeaning:'file observed; not SIS stock updated-at',
  payloadSha256:sha(payloadBytes),...built.summary,productionWrites:0,sisApiRequests:0};
 writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
 return {directory,manifest};
}
function validateApproval(approval,payload){
 if(approval?.allowProductionImport!==true||approval.projectId!==SIS_PROJECT||approval.organizationId!==SIS_ORGANIZATION||approval.sourceSha256!==payload.file_sha256||
  approval.backupVerified!==true||approval.rollbackVerified!==true||!['backupEvidenceSha256','rollbackEvidenceSha256'].every(key=>/^[a-f0-9]{64}$/u.test(approval[key]??'')))fail('verified_import_approval_required');
}
export async function executePreparedSisImport({directory,approval,accessToken,publishableKey,fetchFn=fetch}={}){
 const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8')),bytes=readFileSync(join(directory,'approved-payload.private.json'));
 if(sha(bytes)!==manifest.payloadSha256)fail('prepared_payload_hash_changed');
 const payload=JSON.parse(bytes);if(payload.file_sha256!==manifest.sourceSha256)fail('prepared_source_hash_changed');validateApproval(approval,payload);
 if(typeof accessToken!=='string'||!accessToken.trim()||typeof publishableKey!=='string'||!publishableKey.trim())fail('approved_authenticated_transport_required');
 const call=async(name,body)=>{
  let response;try{response=await fetchFn('https://'+SIS_PROJECT+'.supabase.co/rest/v1/rpc/'+name,{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
   headers:{Authorization:'Bearer '+accessToken,apikey:publishableKey,'Content-Type':'application/json'},body:JSON.stringify(body)});}catch{fail('import_transport_outcome_unknown_reuse_same_payload');}
  if(!response.ok){await response.body?.cancel();fail('import_rpc_rejected_check_permissions_and_same_payload');}
  let text=await response.text();if(text.length>65536)fail('import_response_invalid');
  try{return JSON.parse(text);}catch{fail('import_response_invalid');}
 };
 const context=await call('core_sis_import_context',{});
 if(context?.organization_id!==SIS_ORGANIZATION||context.can_import!==true||!uuid(context.actor_id))fail('authenticated_import_scope_mismatch');
 const result=await call('core_import_sis_catalog',{payload});
 if(!uuid(result?.run_id)||typeof result.replayed!=='boolean'||!result.counts||result.counts.total!==manifest.counts.total||result.counts.accepted!==manifest.counts.accepted||result.counts.rejected!==manifest.counts.rejected||result.counts.warehouse_stock_writes!==0)fail('import_response_invalid');
 const report={schemaVersion:1,sourceSha256:payload.file_sha256,projectId:SIS_PROJECT,organizationId:SIS_ORGANIZATION,runId:result.run_id,
  counts:result.counts,replayed:result.replayed,sisApiRequests:0,completedAt:new Date().toISOString()};
 writeFileSync(join(directory,'import-result.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});return report;
}
function args(values){const result={};for(let i=0;i<values.length;i++){
 const key=values[i];if(key==='--execute'){if(result.execute)fail('duplicate_option');result.execute=true;continue;}
 const names={'--source':'sourcePath','--artifacts-directory':'artifactsDirectory','--python':'pythonExecutable','--prepared-directory':'directory','--approval':'approvalPath'};
 if(!names[key]||result[names[key]]!==undefined||!values[i+1])fail('invalid_cli_options');result[names[key]]=values[++i];}return result;}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{const options=args(process.argv.slice(2));let result;
  if(options.execute)result=await executePreparedSisImport({directory:options.directory,approval:JSON.parse(readFileSync(options.approvalPath,'utf8')),
   accessToken:process.env.MOMO_SIS_IMPORT_ACCESS_TOKEN,publishableKey:process.env.MOMO_SIS_IMPORT_PUBLISHABLE_KEY});
  else result=prepareSisImport(options);
  console.log(JSON.stringify(result,null,2));
 }catch(error){console.error(error.code||'sis_import_failed_without_printing_source_data');process.exitCode=1;}
}
