import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { APPLICATION_BACKUP_SCHEMAS, copyRowCounts, inspectApplicationBackup } from '../scripts/audit-backup-coverage.mjs';

const schema = APPLICATION_BACKUP_SCHEMAS.map(name => `CREATE SCHEMA IF NOT EXISTS "${name}";`).join('\n') + `
CREATE TABLE IF NOT EXISTS "public"."orders" (
CREATE TABLE IF NOT EXISTS "momo_core_private"."operation_receipts" (
CREATE TABLE IF NOT EXISTS "momo_employee_private"."memberships" (
CREATE TABLE IF NOT EXISTS "momo_employee_private"."records" (
CREATE TABLE IF NOT EXISTS "momo_employee_private"."audit" (
CREATE TABLE IF NOT EXISTS "momo_messaging"."phase9_receipts" (
CREATE OR REPLACE FUNCTION "momo_employee_private"."portal_canary"() RETURNS boolean
CREATE OR REPLACE FUNCTION "momo_social_private"."authorize"() RETURNS boolean
`;
const data = `COPY "public"."orders" ("id") FROM stdin;
SYNTHETIC-ORDER
\\.
COPY "momo_core_private"."operation_receipts" ("id") FROM stdin;
SYNTHETIC-RECEIPT
\\.
COPY "momo_employee_private"."memberships" ("id") FROM stdin;
SYNTHETIC-EMPLOYEE-MEMBERSHIP
\\.
COPY "momo_employee_private"."records" ("id") FROM stdin;
\\.
COPY "momo_employee_private"."audit" ("id") FROM stdin;
\\.
COPY "momo_messaging"."phase9_receipts" ("id") FROM stdin;
\\.
`;

test('coverage includes private receipt/queue schemas even when data filename says public', () => {
  const result = inspectApplicationBackup({ schemaSql: schema, dataSql: data });
  assert.deepEqual(result.tablesBySchema, {public:1,momo_bot_private:0,momo_core_private:1,momo_employee_private:3,momo_messaging:1,momo_reports_private:0,momo_social_private:0});
  assert.equal(result.counts.get('momo_core_private.operation_receipts'), 1);
  assert.equal(result.counts.get('momo_messaging.phase9_receipts'), 0);
  assert.equal(result.functionCounts.momo_social_private, 1);
  assert.ok(!JSON.stringify({...result,counts:[...result.counts]}).includes('SYNTHETIC-RECEIPT'));
});
test('employee coverage retains populated and empty tables and rejects an omitted employee section',()=>{
  const result=inspectApplicationBackup({schemaSql:schema,dataSql:data});
  assert.equal(result.rowsBySchema.momo_employee_private,1);
  assert.equal(result.counts.get('momo_employee_private.memberships'),1);
  assert.equal(result.counts.get('momo_employee_private.records'),0);
  assert.equal(result.counts.get('momo_employee_private.audit'),0);
  assert.equal(result.functionCounts.momo_employee_private,1);
  assert.ok(!JSON.stringify({...result,counts:[...result.counts]}).includes('SYNTHETIC-EMPLOYEE-MEMBERSHIP'));
  assert.throws(()=>inspectApplicationBackup({schemaSql:schema.replace('CREATE SCHEMA IF NOT EXISTS "momo_employee_private";',''),dataSql:data}),/Missing application schema/);
  assert.throws(()=>inspectApplicationBackup({schemaSql:schema,dataSql:data.replace('COPY "momo_employee_private"."records" ("id") FROM stdin;\n\\.\n','')}),/Missing application table data/);
  assert.throws(()=>inspectApplicationBackup({schemaSql:schema,dataSql:data+'COPY "momo_employee_private"."unexpected" ("id") FROM stdin;\n\\.\n'}),/Undeclared application data table/);
});
test('missing private schema and omitted zero-row table data fail closed', () => {
  assert.throws(() => inspectApplicationBackup({schemaSql:schema.replace('CREATE SCHEMA IF NOT EXISTS "momo_messaging";',''),dataSql:data}), /Missing application schema/);
  assert.throws(() => inspectApplicationBackup({schemaSql:schema,dataSql:data.replace('COPY "momo_messaging"."phase9_receipts" ("id") FROM stdin;\n\\.\n','')}), /Missing application table data/);
});
test('COPY metadata must be complete and unambiguous; values never appear in errors', () => {
  assert.throws(() => copyRowCounts(data + data), /Duplicate COPY table/);
  assert.throws(() => copyRowCounts('COPY "public"."x" ("id") FROM stdin;\nSECRET_ROW'), error => /Unterminated COPY/.test(error.message) && !error.message.includes('SECRET_ROW'));
  assert.throws(() => copyRowCounts('COPY unqualified FROM stdin;'), /Unsupported COPY/);
  assert.throws(() => inspectApplicationBackup({schemaSql:schema,dataSql:data+'COPY "public"."unexpected" ("id") FROM stdin;\n\\.\n'}), /Undeclared application data table/);
});
test('empty string is a valid one-column COPY row and escaped terminators stay data', () => {
  const counts = copyRowCounts('COPY "public"."x" ("v") FROM stdin;\n\n\\\\.\n\\.\n');
  assert.equal(counts.get('public.x'), 2);
});
test('inert CLI requires an explicit absolute protected directory', () => {
  const result = spawnSync(process.execPath,['scripts/audit-backup-coverage.mjs'],{encoding:'utf8'});
  assert.equal(result.status,0); assert.equal(JSON.parse(result.stdout).status,'SKIPPED');
  const bad = spawnSync(process.execPath,['scripts/audit-backup-coverage.mjs','--directory','relative'],{encoding:'utf8'});
  assert.equal(bad.status,1); assert.ok(!bad.stdout); assert.doesNotMatch(bad.stderr,/ENOENT|Error:|relative/);
});
