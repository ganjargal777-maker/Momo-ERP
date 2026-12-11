import { isAbsolute } from 'node:path';
import { APPLICATION_BACKUP_SCHEMAS } from './audit-backup-coverage.mjs';

export const CAPTURE_PROJECT_REF='lxjkkqypiwnnrjmnpick';
export const CAPTURE_SCHEMAS=Object.freeze([...APPLICATION_BACKUP_SCHEMAS,'auth','supabase_migrations']);
export const CLI_TEMPORARY_CAPTURE_PROFILE='production-cli-temporary';
export const CLI_TEMPORARY_LOGIN_ROLE='cli_login_supabase_read_only_user';
export const CLI_TEMPORARY_DUMP_ROLE='supabase_read_only_user';
const CLI_ROLE_ISSUER=`https://api.supabase.com/v1/projects/${CAPTURE_PROJECT_REF}/cli/login-role`;
const CLI_ROLE_SOURCE='documented existing Supabase CLI account credential';
const CLI_PROOF_FIELDS=Object.freeze(['schemaVersion','projectRef','requestedReadOnly','role','password',
  'ttlSeconds','issuedAt','expiresAt','issuer','source']);
const CLI_MINIMUM_REMAINING_MS=30000;
export class CaptureFailure extends Error {
  constructor(code){super('Consistent backup capture stopped safely.');this.code=code;}
}
export function requireCapture(value,code){if(!value)throw new CaptureFailure(code);}

export function validateCaptureSchemas(schemas){
  requireCapture(Array.isArray(schemas)&&schemas.every(schema=>typeof schema==='string'), 'invalid_schema_inventory');
  requireCapture(schemas.every(schema=>CAPTURE_SCHEMAS.includes(schema)), 'unapproved_application_schema');
  requireCapture(JSON.stringify([...schemas].sort())===JSON.stringify([...CAPTURE_SCHEMAS].sort()), 'required_schema_missing');
}

function validateCliRoleProof(proof,source){
  const ensure=requireCapture;
  ensure(proof&&typeof proof==='object'&&!Array.isArray(proof)&&
    Object.keys(proof).length===CLI_PROOF_FIELDS.length&&CLI_PROOF_FIELDS.every(key=>Object.hasOwn(proof,key)),
    'cli_role_proof_required');
  ensure(proof.schemaVersion===1&&proof.projectRef===CAPTURE_PROJECT_REF&&proof.issuer===CLI_ROLE_ISSUER&&
    proof.source===CLI_ROLE_SOURCE&&proof.requestedReadOnly===true&&proof.role===CLI_TEMPORARY_LOGIN_ROLE,
    'cli_role_proof_binding_mismatch');
  // The protected Management API response and connection input must identify the
  // same issued credential. Never hash, print or copy this comparison into reports.
  ensure(typeof proof.password==='string'&&proof.password===source.password,'cli_role_credential_mismatch');
  ensure(Number.isInteger(proof.ttlSeconds)&&proof.ttlSeconds>=1&&proof.ttlSeconds<=300,
    'cli_role_lifetime_invalid');
  ensure(typeof proof.issuedAt==='string'&&typeof proof.expiresAt==='string','cli_role_lifetime_invalid');
  const issued=Date.parse(proof.issuedAt),expires=Date.parse(proof.expiresAt),now=Date.now();
  ensure(Number.isFinite(issued)&&Number.isFinite(expires)&&new Date(issued).toISOString()===proof.issuedAt&&
    new Date(expires).toISOString()===proof.expiresAt&&expires-issued===proof.ttlSeconds*1000&&issued<=now+5000,
    'cli_role_lifetime_invalid');
  ensure(expires-now>=CLI_MINIMUM_REMAINING_MS,'cli_role_expired_or_insufficient_lifetime');
}

export function validateCaptureTarget(options,source){
  const ensure=requireCapture;
  ensure(options&&source&&typeof source==='object'&&!Array.isArray(source),'invalid_configuration');
  const profile=options.profile??'production';
  ensure(['production',CLI_TEMPORARY_CAPTURE_PROFILE,'local-synthetic'].includes(profile),'invalid_profile');
  ensure(typeof options.expectedHost==='string'&&source.host===options.expectedHost,'host_binding_mismatch');
  ensure(Object.keys(source).every(key=>['host','port','database','user','password','sslRootCert'].includes(key)),'unexpected_connection_field');
  ensure(source.database==='postgres'&&Number.isInteger(source.port)&&source.port>0&&source.port<=65535,'invalid_database_or_port');
  ensure(typeof source.password==='string'&&source.password.length>0&&source.password.length<=4096&&!/[\u0000\r\n]/u.test(source.password),'database_password_required');
  let dumpRole;
  if(profile==='production'||profile===CLI_TEMPORARY_CAPTURE_PROFILE){
    ensure(options.expectedProjectRef===CAPTURE_PROJECT_REF,'project_binding_mismatch');
    const login=profile===CLI_TEMPORARY_CAPTURE_PROFILE?CLI_TEMPORARY_LOGIN_ROLE:'postgres';
    const direct=source.host===`db.${CAPTURE_PROJECT_REF}.supabase.co`&&source.user===login;
    const sessionPooler=/^[a-z0-9-]+\.pooler\.supabase\.com$/u.test(source.host)&&source.user===`${login}.${CAPTURE_PROJECT_REF}`;
    ensure((direct||sessionPooler)&&source.port===5432,'production_endpoint_not_approved');
    ensure(typeof source.sslRootCert==='string'&&isAbsolute(source.sslRootCert),'verified_tls_certificate_required');
    if(profile===CLI_TEMPORARY_CAPTURE_PROFILE){validateCliRoleProof(options.cliRoleProof,source);dumpRole=CLI_TEMPORARY_DUMP_ROLE;}
    else ensure(!options.cliRoleProof,'cli_role_proof_requires_temporary_profile');
  }else{
    ensure(!options.cliRoleProof,'cli_role_proof_requires_temporary_profile');
    ensure(options.expectedProjectRef==='local-synthetic-pg17'&&source.host==='127.0.0.1'&&source.user==='momo_local'&&source.sslRootCert===undefined,
      'synthetic_loopback_binding_required');
  }
  return {profile,expectedProjectRef:options.expectedProjectRef,host:source.host,port:source.port,database:'postgres',
    ...(dumpRole?{dumpRole}:{})};
}
