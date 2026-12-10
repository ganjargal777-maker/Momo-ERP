// This guard keeps the historical public-only restore from being mistaken for
// a complete application/Auth restore. It never interprets or reports data rows.
const PRIVATE_SCHEMAS = new Set(['momo_bot_private', 'momo_core_private', 'momo_messaging',
  'momo_social_private', 'momo_reports_private', 'momo_employee_private']);
const identifier = '(?:"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))';
const schemaStatement = new RegExp('^\\s*(?:CREATE|ALTER)\\s+SCHEMA(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+' + identifier + '(?=\\s|;|$)', 'iu');
const relationStatement = new RegExp('^\\s*(?:CREATE\\s+(?:UNLOGGED\\s+)?TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|ALTER\\s+TABLE(?:\\s+ONLY)?|COPY)\\s+' + identifier + '\\s*\\.\\s*' + identifier + '(?=\\s|\\(|;|$)', 'iu');

const limitedScope = Object.freeze({
  scope: 'legacy-public-restore-with-optional-separate-auth',
  fullApplicationRestoreVerified: false,
  combinedAuthApplicationRestoreVerified: false,
  singleConsistentSnapshotVerified: false,
  productionRolloutReady: false,
});

function reject(code) {
  throw new Error(code + ': use the current manifest integrity gate AND a private-schema-aware combined Auth/application restore; the manifest gate alone does not verify restore');
}

function unsupported(schema, relation) {
  return PRIVATE_SCHEMAS.has(schema) || (schema === 'public' && relation === 'role_permission_scopes');
}

function identifierValue(match, offset) {
  // PostgreSQL folds unquoted identifiers, but quoted names are case-sensitive.
  return match[offset] ?? match[offset + 1]?.toLowerCase();
}

function inspectSql(sql) {
  if (typeof sql !== 'string') reject('INVALID_LEGACY_BACKUP_SCOPE_INPUT');
  let copyData = false;
  for (const line of sql.split(/\r?\n/u)) {
    // COPY payload can contain SQL-looking text. It must not be interpreted as
    // schema evidence or exposed in errors.
    if (copyData) { if (line === '\\.') copyData = false; continue; }
    const schema = schemaStatement.exec(line);
    if (schema && unsupported(identifierValue(schema, 1))) reject('PRIVATE_SCHEMA_AWARE_RESTORE_REQUIRED');
    const relation = relationStatement.exec(line);
    if (relation && unsupported(identifierValue(relation, 1), identifierValue(relation, 3)))
      reject('PRIVATE_SCHEMA_AWARE_RESTORE_REQUIRED');
    if (/^\s*COPY\s+/iu.test(line) && /\bFROM\s+stdin;\s*$/iu.test(line)) copyData = true;
  }
}

export function assertLegacyPublicBackupScope({ schemaSql, applicationDataSql, manifestText } = {}) {
  inspectSql(schemaSql);
  inspectSql(applicationDataSql);
  if (manifestText !== undefined) {
    let manifest;
    try { manifest = JSON.parse(manifestText); } catch { reject('INVALID_CAPTURE_MANIFEST'); }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      !Array.isArray(manifest.schemas) || !manifest.schemas.every(schema => typeof schema === 'string') ||
      !manifest.sourceRowCounts || typeof manifest.sourceRowCounts !== 'object' || Array.isArray(manifest.sourceRowCounts))
      reject('INVALID_CAPTURE_MANIFEST');
    if (manifest.schemas.some(schema => unsupported(schema)) || Object.keys(manifest.sourceRowCounts).some(name => {
      const parts = name.split('.');
      return parts.length === 2 && unsupported(parts[0], parts[1]);
    })) reject('PRIVATE_SCHEMA_AWARE_RESTORE_REQUIRED');
  }
  return { ...limitedScope };
}
