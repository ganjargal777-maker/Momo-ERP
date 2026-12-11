// Metadata/count inspection only. This module never executes dump SQL, connects
// to a database, or returns a COPY row, credential or user identifier.
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const APPLICATION_BACKUP_SCHEMAS = Object.freeze([
  'public', 'momo_bot_private', 'momo_core_private', 'momo_employee_private', 'momo_messaging', 'momo_reports_private', 'momo_social_private',
]);
const IDENTIFIER = '[a-zA-Z_][a-zA-Z0-9_]*';
const QUALIFIED = `"?(${IDENTIFIER})"?\\."?(${IDENTIFIER})"?`;
const copyHeader = new RegExp(`^COPY ${QUALIFIED} \\(.+\\) FROM stdin;$`, 'u');
const tableHeader = new RegExp(`^CREATE TABLE(?: IF NOT EXISTS)? ${QUALIFIED} \\($`, 'u');
const schemaHeader = new RegExp(`^CREATE SCHEMA(?: IF NOT EXISTS)? "?(${IDENTIFIER})"?;$`, 'u');
const functionHeader = new RegExp(`^CREATE(?: OR REPLACE)? FUNCTION ${QUALIFIED}\\(`, 'u');

export function copyRowCounts(sql) {
  if (typeof sql !== 'string') throw new Error('Dump text is required');
  const counts = new Map();
  let active = null;
  for (const line of sql.split(/\r?\n/u)) {
    if (active !== null) {
      if (line === '\\.') active = null;
      else counts.set(active, counts.get(active) + 1);
      continue;
    }
    if (!line.startsWith('COPY ')) continue;
    const match = copyHeader.exec(line);
    if (!match) throw new Error('Unsupported COPY header');
    const name = match[1] + '.' + match[2];
    if (counts.has(name)) throw new Error('Duplicate COPY table: ' + name);
    counts.set(name, 0); active = name;
  }
  if (active !== null) throw new Error('Unterminated COPY section');
  return counts;
}

export function inspectApplicationBackup({ schemaSql, dataSql } = {}) {
  if (typeof schemaSql !== 'string') throw new Error('Schema dump text is required');
  const scopes = new Set(APPLICATION_BACKUP_SCHEMAS), schemas = new Set(), tables = new Set();
  const functionCounts = Object.fromEntries(APPLICATION_BACKUP_SCHEMAS.map(name => [name, 0]));
  for (const line of schemaSql.split(/\r?\n/u)) {
    let match = schemaHeader.exec(line);
    if (match) schemas.add(match[1]);
    match = tableHeader.exec(line);
    if (match && scopes.has(match[1])) {
      const name = match[1] + '.' + match[2];
      if (tables.has(name)) throw new Error('Duplicate declared table: ' + name);
      tables.add(name);
    }
    match = functionHeader.exec(line);
    if (match && scopes.has(match[1])) functionCounts[match[1]]++;
  }
  for (const name of scopes) if (!schemas.has(name)) throw new Error('Missing application schema: ' + name);
  const counts = copyRowCounts(dataSql);
  for (const name of tables) if (!counts.has(name)) throw new Error('Missing application table data: ' + name);
  for (const name of counts.keys()) {
    if (scopes.has(name.split('.')[0]) && !tables.has(name)) throw new Error('Undeclared application data table: ' + name);
  }
  if (!tables.size) throw new Error('No application tables declared');
  const rowsBySchema = Object.fromEntries(APPLICATION_BACKUP_SCHEMAS.map(schema => [schema,
    [...tables].filter(name => name.startsWith(schema + '.')).reduce((sum, name) => sum + counts.get(name), 0)]));
  const tablesBySchema = Object.fromEntries(APPLICATION_BACKUP_SCHEMAS.map(schema => [schema,
    [...tables].filter(name => name.startsWith(schema + '.')).length]));
  return { schemas: [...scopes], counts: new Map([...counts].filter(([name]) => tables.has(name))),
    rowsBySchema, tablesBySchema, functionCounts };
}

export function auditBackupDirectory(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw new Error('Absolute protected backup directory is required');
  const application = inspectApplicationBackup({
    schemaSql: readFileSync(join(directory, 'schema.sql'), 'utf8'),
    dataSql: readFileSync(join(directory, 'public_data.sql'), 'utf8'),
  });
  const authCounts = copyRowCounts(readFileSync(join(directory, 'auth_data.sql'), 'utf8'));
  const historyCounts = copyRowCounts(readFileSync(join(directory, 'history_data.sql'), 'utf8'));
  return { status: 'PASS', scope: 'dump_content_coverage_only', restoreVerified: false,
    singleConsistentSnapshotVerified: false, projectBindingVerified: false,
    applicationSchemas: application.schemas, tablesBySchema: application.tablesBySchema,
    rowsBySchema: application.rowsBySchema, functionCounts: application.functionCounts,
    authDataTables: [...authCounts.keys()].filter(name => name.startsWith('auth.')).length,
    authMigrationHistoryDataIncluded: authCounts.has('auth.schema_migrations'),
    migrationHistoryDataIncluded: historyCounts.has('supabase_migrations.schema_migrations'),
    storageObjectsIncluded: false, providerConfigurationIncluded: false, productionWrites: 0 };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length === 2) console.log(JSON.stringify({status:'SKIPPED',reason:'explicit_directory_required',productionWrites:0}));
  else {
    try {
      if (process.argv.length !== 4 || process.argv[2] !== '--directory') throw new Error('Expected --directory ABSOLUTE_PATH');
      console.log(JSON.stringify(auditBackupDirectory(process.argv[3]), null, 2));
    } catch { console.error('Backup coverage audit failed; inspect protected inputs privately.'); process.exitCode = 1; }
  }
}
