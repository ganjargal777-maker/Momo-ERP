import { isAbsolute } from 'node:path';
import { APPLICATION_BACKUP_SCHEMAS } from './audit-backup-coverage.mjs';

export const CAPTURE_PROJECT_REF='lxjkkqypiwnnrjmnpick';
export const CAPTURE_SCHEMAS=Object.freeze([...APPLICATION_BACKUP_SCHEMAS,'auth','supabase_migrations']);
export class CaptureFailure extends Error {
  constructor(code){super('Consistent backup capture stopped safely.');this.code=code;}
}
export function requireCapture(value,code){if(!value)throw new CaptureFailure(code);}

export function validateCaptureTarget(options,source){
  const ensure=requireCapture;
  ensure(options&&source&&typeof source==='object'&&!Array.isArray(source),'invalid_configuration');
  const profile=options.profile??'production';
  ensure(['production','local-synthetic'].includes(profile),'invalid_profile');
  ensure(typeof options.expectedHost==='string'&&source.host===options.expectedHost,'host_binding_mismatch');
  ensure(Object.keys(source).every(key=>['host','port','database','user','password','sslRootCert'].includes(key)),'unexpected_connection_field');
  ensure(source.database==='postgres'&&Number.isInteger(source.port)&&source.port>0&&source.port<=65535,'invalid_database_or_port');
  ensure(typeof source.password==='string'&&source.password.length>0&&source.password.length<=4096&&!/[\u0000\r\n]/u.test(source.password),'database_password_required');
  if(profile==='production'){
    ensure(options.expectedProjectRef===CAPTURE_PROJECT_REF,'project_binding_mismatch');
    const direct=source.host===`db.${CAPTURE_PROJECT_REF}.supabase.co`&&source.user==='postgres';
    const sessionPooler=/^[a-z0-9-]+\.pooler\.supabase\.com$/u.test(source.host)&&source.user===`postgres.${CAPTURE_PROJECT_REF}`;
    ensure((direct||sessionPooler)&&source.port===5432,'production_endpoint_not_approved');
    ensure(typeof source.sslRootCert==='string'&&isAbsolute(source.sslRootCert),'verified_tls_certificate_required');
  }else{
    ensure(options.expectedProjectRef==='local-synthetic-pg17'&&source.host==='127.0.0.1'&&source.user==='momo_local'&&source.sslRootCert===undefined,
      'synthetic_loopback_binding_required');
  }
  return {profile,expectedProjectRef:options.expectedProjectRef,host:source.host,port:source.port,database:'postgres'};
}
