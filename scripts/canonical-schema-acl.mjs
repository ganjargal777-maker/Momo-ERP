// Canonical namespace privileges, extracted OFFLINE from the same immutable
// capture archive. No database, credential, guessed grant or ownership change.
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {assertPrivatePath} from './capture-consistent-postgres-backup.mjs';
import {CAPTURE_PROJECT_REF,CAPTURE_SCHEMAS} from './consistent-capture-contract.mjs';

const ROOT=resolve(import.meta.dirname,'..');
const HASH=/^[a-f0-9]{64}$/u, NAME=/^[a-z_][a-z0-9_]*$/u;
const MAX_ARCHIVE=512*1024*1024, MAX_SQL=1024*1024;
const ROLES=new Set(['postgres','anon','authenticated','service_role','supabase_admin',
  'supabase_auth_admin','dashboard_user','pg_database_owner','momo_local']);
const schemaSet=new Set(CAPTURE_SCHEMAS);
const fail=code=>{throw new Error('Canonical schema ACL stopped safely: '+code);};
const need=(value,code)=>{if(!value)fail(code);};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sameScope=values=>Array.isArray(values)&&values.length===CAPTURE_SCHEMAS.length&&
  new Set(values).size===values.length&&values.every(value=>schemaSet.has(value));

function privateOutsideGit(path,{directory=false}={}) {
  need(typeof path==='string'&&isAbsolute(path),'absolute_private_path_required');
  const normalized=resolve(path),rel=relative(ROOT,normalized);
  need(rel&&(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)),'private_path_inside_repository');
  assertPrivatePath(normalized,{directory});
  let current=directory?normalized:dirname(normalized);
  for(;;) {
    need(!lstatSync(current).isSymbolicLink()&&!existsSync(join(current,'.git')),'private_path_inside_git_or_link');
    const parent=dirname(current);if(parent===current)break;current=parent;
  }
  return normalized;
}

function role(value,{allowPublic=false}={}) {
  const quoted=value.startsWith('"'),name=quoted?value.slice(1,-1):value;
  if(allowPublic&&!quoted&&name.toUpperCase()==='PUBLIC')return 'PUBLIC';
  need(NAME.test(name)&&ROLES.has(name),'unknown_namespace_role');
  return name;
}

export function selectCanonicalSchemaAclToc(toc) {
  need(typeof toc==='string'&&toc.length<=4*MAX_SQL,'invalid_archive_toc');
  const ids=new Set(),schemas=new Set(),aclSchemas=new Set(),selected=[];
  for(const line of toc.split(/\r?\n/u)) {
    if(!line||line.startsWith(';'))continue;
    const id=/^([1-9][0-9]*);/u.exec(line);
    need(id&&!ids.has(id[1]),'invalid_or_duplicate_toc_id');ids.add(id[1]);
    const object=/^[1-9][0-9]*;\s+\d+\s+\d+\s+SCHEMA\s+-\s+("?)([a-z_][a-z0-9_]*)\1\s+("[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*)\s*$/u.exec(line);
    if(object) {
      need(schemaSet.has(object[2])&&!schemas.has(object[2]),'unexpected_or_duplicate_archive_schema');
      role(object[3]);schemas.add(object[2]);continue;
    }
    if(/\sSCHEMA\s+-\s/u.test(line))fail('unsupported_archive_schema_entry');
    if(!/\sACL\s+-\s+SCHEMA\s/u.test(line))continue;
    const acl=/^[1-9][0-9]*;\s+\d+\s+\d+\s+ACL\s+-\s+SCHEMA\s+("?)([a-z_][a-z0-9_]*)\1\s+("[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*)\s*$/u.exec(line);
    need(acl&&schemaSet.has(acl[2])&&!aclSchemas.has(acl[2]),'unexpected_or_duplicate_namespace_acl');
    role(acl[3]);aclSchemas.add(acl[2]);selected.push(line);
  }
  need(sameScope([...schemas]),'canonical_archive_schema_scope_mismatch');
  need(selected.length>0,'canonical_namespace_acl_unavailable');
  return {list:selected.join('\n')+'\n',schemas:[...aclSchemas],entries:selected.length};
}

const PROLOGUE=[
  /^SET (?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout|transaction_timeout) = 0;$/u,
  /^SET client_encoding = 'UTF8';$/u,
  /^SET standard_conforming_strings = on;$/u,
  /^SELECT pg_catalog\.set_config\('search_path', '', false\);$/u,
  /^SET check_function_bodies = false;$/u,
  /^SET xmloption = content;$/u,
  /^SET client_min_messages = warning;$/u,
  /^SET row_security = off;$/u,
];
const IDENT='(?:"[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*)';
const GRANTEES='(?:"[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*|PUBLIC)(?:\\s*,\\s*(?:"[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*|PUBLIC))*';
const PRIV='(?:ALL(?: PRIVILEGES)?|(?:USAGE|CREATE)(?:\\s*,\\s*(?:USAGE|CREATE))?)';
const GRANT=new RegExp('^GRANT ('+PRIV+') ON SCHEMA ('+IDENT+') TO ('+GRANTEES+')( WITH GRANT OPTION)?(?: GRANTED BY ('+IDENT+'))?;$','u');
const REVOKE=new RegExp('^REVOKE (GRANT OPTION FOR )?('+PRIV+') ON SCHEMA ('+IDENT+') FROM ('+GRANTEES+')(?: (?:CASCADE|RESTRICT))?;$','u');

export function parseCanonicalSchemaAclSql(sql,expectedSchemas=CAPTURE_SCHEMAS) {
  need(typeof sql==='string'&&sql.length<=MAX_SQL,'invalid_namespace_acl_sql');
  need(Array.isArray(expectedSchemas)&&new Set(expectedSchemas).size===expectedSchemas.length&&
    expectedSchemas.every(name=>schemaSet.has(name)),'invalid_expected_acl_scope');
  const expected=new Set(expectedSchemas),statements=[];let restriction;
  for(const original of sql.split(/\r?\n/u)) {
    const line=original.trim();
    if(!line||line.startsWith('--'))continue;
    const restricted=/^\\(un)?restrict ([A-Za-z0-9_]+)$/u.exec(line);
    if(restricted) {
      if(!restricted[1]){need(restriction===undefined,'duplicate_restriction');restriction=restricted[2];}
      else {need(restriction===restricted[2],'restriction_mismatch');restriction=null;}
      continue;
    }
    if(PROLOGUE.some(pattern=>pattern.test(line)))continue;
    const grant=GRANT.exec(line),revoke=REVOKE.exec(line);
    need(grant||revoke,'non_namespace_acl_statement');
    const rawSchema=grant?grant[2]:revoke[3],schema=rawSchema.replaceAll('"','');
    need(NAME.test(schema)&&expected.has(schema),'namespace_acl_scope_mismatch');
    const grantees=(grant?grant[3]:revoke[4]).split(',').map(value=>role(value.trim(),{allowPublic:true}));
    need(new Set(grantees).size===grantees.length,'duplicate_namespace_grantee');
    if(grant?.[5])role(grant[5]);
    statements.push({schema,sql:line});
  }
  need(restriction===undefined||restriction===null,'incomplete_restriction');
  return statements;
}

function offlineEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(?:SystemRoot|windir|PATH|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH)$/iu.test(key)));
}

export function extractCapturedSchemaAcls({backupDirectory,tempDirectory,pgRestoreBin}={}, {runner=spawnSync}={}) {
  const directory=privateOutsideGit(backupDirectory,{directory:true});
  const temporary=privateOutsideGit(tempDirectory,{directory:true});
  const relativeTemp=relative(directory,temporary);
  need(relativeTemp&&(relativeTemp==='..'||relativeTemp.startsWith('..'+sep)||isAbsolute(relativeTemp)),'temporary_directory_inside_capture');
  const archive=privateOutsideGit(join(directory,'capture.dump')),manifestFile=privateOutsideGit(join(directory,'capture-manifest.json'));
  need(statSync(archive).size>0&&statSync(archive).size<=MAX_ARCHIVE&&statSync(manifestFile).size<=MAX_SQL,'invalid_canonical_file_size');
  let manifest;try{manifest=JSON.parse(readFileSync(manifestFile,'utf8'));}catch{fail('invalid_capture_manifest');}
  const production=['production','production-cli-temporary'].includes(manifest.profile)&&manifest.projectRef===CAPTURE_PROJECT_REF;
  const synthetic=manifest.profile==='local-synthetic'&&manifest.projectRef==='local-synthetic-pg17';
  need(manifest.schemaVersion===1&&(production||synthetic)&&sameScope(manifest.schemas)&&
    manifest.canonicalArchive==='capture.dump'&&manifest.originalPgDumpInvocations===1&&
    manifest.singleConsistentSnapshotVerified===true&&manifest.sourceSnapshotTransactionReadOnly===true&&
    manifest.allSqlDerivedOfflineFromSameArchive===true&&HASH.test(manifest.archiveSha256),'capture_manifest_binding_mismatch');
  const archiveEntries=Array.isArray(manifest.files)?manifest.files.filter(file=>file.name==='capture.dump'):[];
  need(archiveEntries.length===1&&archiveEntries[0].sha256===manifest.archiveSha256&&
    archiveEntries[0].bytes===statSync(archive).size,'canonical_archive_metadata_mismatch');
  const archiveHash=hash(readFileSync(archive));
  need(archiveHash===manifest.archiveSha256,'canonical_archive_hash_mismatch');
  need(typeof pgRestoreBin==='string'&&isAbsolute(pgRestoreBin)&&existsSync(pgRestoreBin)&&
    lstatSync(pgRestoreBin).isFile()&&!lstatSync(pgRestoreBin).isSymbolicLink()&&
    basename(pgRestoreBin).toLowerCase()==='pg_restore'+(process.platform==='win32'?'.exe':''),'explicit_native_pg_restore_required');
  need(typeof runner==='function','invalid_offline_runner');
  const env=offlineEnvironment(),run=args=>{
    let result;try{result=runner(pgRestoreBin,args,{env,encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:4*MAX_SQL});}
    catch{fail('offline_pg_restore_failed');}
    need(!result?.error&&result?.status===0,'offline_pg_restore_failed');
    return String(result.stdout??'');
  };
  try {
    const version=/^pg_restore \(PostgreSQL\) (17\.\d+(?:\.\d+)?)(?:[^\r\n]*)\s*$/u.exec(run(['--version']));
    need(version,'native_postgresql17_required');
    const selection=selectCanonicalSchemaAclToc(run(['--list',archive]));
    const id=randomUUID(),listPath=join(temporary,'canonical-schema-acl-'+id+'.list'),sqlPath=join(temporary,'canonical-schema-acl-'+id+'.sql');
    writeFileSync(listPath,selection.list,{mode:0o600,flag:'wx'});assertPrivatePath(listPath);
    writeFileSync(sqlPath,'',{mode:0o600,flag:'wx'});assertPrivatePath(sqlPath);
    run(['--schema-only','--no-owner','--use-list='+listPath,'--file='+sqlPath,archive]);
    assertPrivatePath(sqlPath);need(statSync(sqlPath).size>0&&statSync(sqlPath).size<=MAX_SQL,'namespace_acl_projection_unavailable');
    const statements=parseCanonicalSchemaAclSql(readFileSync(sqlPath,'utf8'),selection.schemas);
    need(selection.schemas.every(schema=>statements.some(item=>item.schema===schema)),'canonical_acl_entry_has_no_statement');
    return {statements,metadata:{status:'PASS',scope:'canonical_namespace_acl_privileges_only',
      schemas:[...selection.schemas],tocAclEntries:selection.entries,statements:statements.length,
      archiveSha256:archiveHash,manifestSha256:hash(readFileSync(manifestFile)),pgRestoreVersion:version[1],
      offline:true,credentialsPassed:false,databaseConnections:0,canonicalArchiveUnchanged:true,
      namespaceOwnershipRestored:false,rawRowsOrCredentialsPrinted:false}};
  } finally {need(hash(readFileSync(archive))===archiveHash,'canonical_archive_changed_during_extraction');}
}

export function schemaAclSqlFor(extraction,schemas) {
  need(extraction&&Array.isArray(extraction.statements)&&Array.isArray(schemas)&&
    new Set(schemas).size===schemas.length&&schemas.every(schema=>schemaSet.has(schema)),'invalid_acl_projection_scope');
  const requested=new Set(schemas),sql=[];
  for(const item of extraction.statements) {
    const parsed=parseCanonicalSchemaAclSql(item.sql,[item.schema]);
    need(parsed.length===1&&parsed[0].schema===item.schema,'invalid_acl_projection_statement');
    if(requested.has(item.schema))sql.push(parsed[0].sql);
  }
  return sql.length?sql.join('\n')+'\n':'-- No canonical namespace ACL statements for this restored schema subset.\n';
}
