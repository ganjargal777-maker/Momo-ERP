// Restores the protected application logical backup into an isolated, disposable
// PostgreSQL 17 container. Optional Auth rows stay in a separate local database;
// production connection credentials are never loaded or used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_PG17_IMAGE_TAG, startDockerPostgres15 } from './local-social-docker.mjs';
import { APPLICATION_BACKUP_SCHEMAS, inspectApplicationBackup, copyRowCounts } from './audit-backup-coverage.mjs';

const root = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'));
const backupDir = resolve(process.env.MOMO_PRODUCTION_BACKUP_DIR || '');
const dockerBin = process.env.MOMO_LOCAL_DOCKER_BIN;
const extraMigrationDirValue = process.env.MOMO_EXTRA_MIGRATION_DIR;
const pendingMigrationNamesValue = process.env.MOMO_PENDING_MIGRATIONS;
const validateAuthBackup = process.env.MOMO_VALIDATE_AUTH_BACKUP === 'true';
const requiredFiles = ['schema.sql', 'public_data.sql', 'history_schema.sql', 'history_data.sql',
  ...(validateAuthBackup ? ['auth_schema.sql', 'auth_data.sql'] : [])];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

if (!process.env.MOMO_PRODUCTION_BACKUP_DIR || !isAbsolute(backupDir) || !existsSync(backupDir) || !statSync(backupDir).isDirectory()) {
  throw new Error('MOMO_PRODUCTION_BACKUP_DIR must identify the protected logical backup directory');
}
const rel = relative(root, backupDir);
if (rel === '' || (!rel.startsWith('..' + sep) && rel !== '..')) throw new Error('Production backup must remain outside the Git worktree');
if (!dockerBin || !isAbsolute(dockerBin) || !existsSync(dockerBin)) throw new Error('MOMO_LOCAL_DOCKER_BIN must identify the local Docker executable');
const migrationDirs = [join(root, 'supabase', 'migrations')];
if (extraMigrationDirValue) {
  const extraMigrationDir = resolve(extraMigrationDirValue);
  if (!isAbsolute(extraMigrationDirValue) || !existsSync(extraMigrationDir) || !statSync(extraMigrationDir).isDirectory()) {
    throw new Error('MOMO_EXTRA_MIGRATION_DIR must identify an absolute migration directory');
  }
  migrationDirs.push(extraMigrationDir);
}

const files = Object.fromEntries(requiredFiles.map(name => {
  const path = join(backupDir, name);
  if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size < 1) throw new Error('Required backup file is unavailable: ' + name);
  return [name, path];
}));
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');

function parseCopySections(sql, wantedSchema = 'public') {
  const counts = new Map();
  const profileIds = [];
  let table = null;
  for (const line of sql.split(/\r?\n/u)) {
    const start = /^COPY "([a-zA-Z0-9_]+)"\."([a-zA-Z0-9_]+)" .* FROM stdin;$/u.exec(line);
    if (start) { table = start[1] === wantedSchema ? start[2] : null; if (table) counts.set(table, 0); continue; }
    if (line === '\\.') { table = null; continue; }
    if (!table || line === '') continue;
    counts.set(table, counts.get(table) + 1);
    if (table === 'profiles') {
      const id = line.split('\t', 1)[0];
      if (!uuidPattern.test(id)) throw new Error('Profile backup contains an invalid identity');
      profileIds.push(id.toLowerCase());
    }
  }
  if (!counts.size) throw new Error('No public COPY sections were found in the backup');
  return { counts, profileIds: [...new Set(profileIds)] };
}

function parseMigrationVersions(sql) {
  const versions = new Set();
  let versionIndex = -1;
  for (const line of sql.split(/\r?\n/u)) {
    const start = /^COPY "supabase_migrations"\."schema_migrations" \((.+)\) FROM stdin;$/u.exec(line);
    if (start) {
      const columns = [...start[1].matchAll(/"([^"]+)"/gu)].map(match => match[1]);
      versionIndex = columns.indexOf('version');
      if (versionIndex < 0) throw new Error('Migration history COPY has no version column');
      continue;
    }
    if (versionIndex < 0) continue;
    if (line === '\\.') { versionIndex = -1; continue; }
    const version = line.split('\t')[versionIndex];
    if (!/^\d{12,14}$/u.test(version ?? '')) throw new Error('Migration history contains an invalid version');
    versions.add(version);
  }
  if (!versions.size) throw new Error('No migration history rows were found in the backup');
  return versions;
}

const publicData = readFileSync(files['public_data.sql'], 'utf8');
const parsed = parseCopySections(publicData);
// The filename is historical: the dump must also include the private receipt,
// namespace, queue and audit tables, including explicit zero-row COPY sections.
const applicationBackup = inspectApplicationBackup({schemaSql:readFileSync(files['schema.sql'],'utf8'),dataSql:publicData});
const parsedAuth = validateAuthBackup ? parseCopySections(readFileSync(files['auth_data.sql'], 'utf8'), 'auth') : null;
const authMigrationHistoryDataIncluded = validateAuthBackup
  ? copyRowCounts(readFileSync(files['auth_data.sql'], 'utf8')).has('auth.schema_migrations') : false;
const historyVersions = parseMigrationVersions(readFileSync(files['history_data.sql'], 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'momo-production-restore-'));
const sanitized = {};
try {
  for (const name of requiredFiles) {
    const target = join(temp, name);
    const content = readFileSync(files[name], 'utf8').replace(/^SET transaction_timeout = 0;\r?\n/gmu, '');
    writeFileSync(target, content, { encoding: 'utf8', mode: 0o600 });
    sanitized[name] = target;
  }

  const candidates = migrationDirs.flatMap(directory => readdirSync(directory)
    .filter(name => /^\d{12,14}_.+\.sql$/u.test(name))
    .map(name => ({ name, path: join(directory, name), version: name.slice(0, name.indexOf('_')) })));
  assert.equal(new Set(candidates.map(item => item.version)).size, candidates.length, 'migration version collision across reviewed sources');
  const requestedNames = pendingMigrationNamesValue
    ? pendingMigrationNamesValue.split(',').map(name => name.trim()).filter(Boolean)
    : null;
  if (requestedNames) {
    assert.equal(new Set(requestedNames).size, requestedNames.length, 'explicit pending migration list contains duplicates');
    for (const name of requestedNames) assert.match(name, /^\d{12,14}_[a-zA-Z0-9_\-]+\.sql$/u, 'invalid explicit migration name');
  }
  const migrations = (requestedNames
    ? requestedNames.map(name => {
        const matches = candidates.filter(item => item.name === name);
        assert.equal(matches.length, 1, 'explicit pending migration must resolve exactly once: ' + name);
        return matches[0];
      })
    : candidates.filter(item => !historyVersions.has(item.version)))
    .sort((left, right) => left.name.localeCompare(right.name));
  assert.ok(migrations.length > 0, 'expected at least one reviewed pending migration');
  const socialBootstrapPending = migrations.some(item => item.name === '202612010002_bootstrap_khoroolol_social.sql');
  const additiveBootstrapTables = new Set(socialBootstrapPending ? [
    'facebook_pages', 'social_teams', 'social_team_members', 'social_page_teams', 'social_page_user_access',
  ] : []);
  const preservedBusinessTables = [...parsed.counts.keys()].filter(table =>
    !['permissions', 'role_permissions'].includes(table) && !additiveBootstrapTables.has(table));
  const rollbackSql = join(temp, 'pending-rollback.sql');
  writeFileSync(rollbackSql, 'BEGIN;\n' + migrations.map(item => readFileSync(item.path, 'utf8')).join('\n\n') + '\nROLLBACK;\n', { encoding: 'utf8', mode: 0o600 });

  const pg = await startDockerPostgres15({ dockerBin, imageTag: LOCAL_PG17_IMAGE_TAG, expectedMajor: 17 });
  const psql = (database, sql) => pg.execInContainer(['psql', '-h', '/tmp', '-U', 'momo_local', '-d', database, '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql.replace(/\s+/gu, ' ').trim()]);
  const psqlFile = (database, file, ...extra) => pg.execSqlFileInContainer(file, ['psql', '-h', '/tmp', '-U', 'momo_local', '-d', database, '-v', 'ON_ERROR_STOP=1', ...extra]);
  const countSchema = (database, schema, table) => Number(psql(database,
    'select count(*) from "' + schema + '"."' + table + '"'));
  const count = (database, table) => countSchema(database, 'public', table);
  const applicationScope = APPLICATION_BACKUP_SCHEMAS.map(name => "'" + name + "'").join(',');
  const assertApplicationRows = database => {
    for (const [qualified, expected] of applicationBackup.counts) {
      const [schema, table] = qualified.split('.');
      assert.equal(countSchema(database,schema,table),expected,'restored application row count mismatch for '+qualified);
    }
  };
  const catalogSnapshot = database => JSON.parse(psql(database, `
    select json_build_object(
      'tables',(select coalesce(json_agg(x order by x), '[]') from (select n.nspname||'.'||c.relname||':'||c.relrowsecurity::text||':'||coalesce(c.relacl::text,'') x from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in (${applicationScope}) and c.relkind in ('r','p')) q),
      'columns',(select coalesce(json_agg(x order by x), '[]') from (select table_schema||'.'||table_name||'.'||column_name||':'||data_type||':'||is_nullable x from information_schema.columns where table_schema in (${applicationScope})) q),
      'functions',(select coalesce(json_agg(x order by x), '[]') from (select n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'') x from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in (${applicationScope})) q),
      'policies',(select coalesce(json_agg(x order by x), '[]') from (select schemaname||'.'||tablename||':'||policyname||':'||cmd x from pg_policies where schemaname in (${applicationScope})) q)
    )`));

  try {
    psql('postgres', `
      create role postgres superuser nologin;
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create role supabase_admin nologin;
      create role supabase_auth_admin nologin;
      create role dashboard_user nologin;
      create schema extensions authorization postgres;
      create schema vault authorization postgres;
      create schema auth authorization postgres;
      create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb not null default '{}'::jsonb,raw_user_meta_data jsonb not null default '{}'::jsonb,email_confirmed_at timestamptz);
      create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);
      create or replace function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create publication supabase_realtime;
    `);
    psqlFile('postgres', sanitized['schema.sql']);
    if (parsed.profileIds.length) {
      psql('postgres', 'insert into auth.users(id) values ' + parsed.profileIds.map(id => "('" + id + "'::uuid)").join(',') + ' on conflict do nothing');
    }
    psqlFile('postgres', sanitized['public_data.sql']);
    psqlFile('postgres', sanitized['history_schema.sql']);
    psqlFile('postgres', sanitized['history_data.sql']);

    for (const [table, expected] of parsed.counts) assert.equal(count('postgres', table), expected, 'restored row count mismatch for ' + table);
    assertApplicationRows('postgres');
    for (const schema of APPLICATION_BACKUP_SCHEMAS) {
      assert.equal(Number(psql('postgres', `select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='${schema}' and c.relkind in ('r','p')`)),applicationBackup.tablesBySchema[schema],'restored application table coverage mismatch for '+schema);
      assert.equal(Number(psql('postgres', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${schema}'`)),applicationBackup.functionCounts[schema],'restored application function coverage mismatch for '+schema);
    }
    assert.equal(Number(psql('postgres', 'select count(*) from supabase_migrations.schema_migrations')), historyVersions.size, 'production migration history restore mismatch');
    assert.equal(Number(psql('postgres', 'select count(*) from public.profiles p left join auth.users u on u.id=p.id where u.id is null')), 0, 'profile/Auth identity integrity mismatch');

    let restoredAuthRows = 0;
    let restoredAuthTables = 0;
    if (validateAuthBackup) {
      pg.execInContainer(['createdb', '-h', '/tmp', '-U', 'momo_local', 'auth_restore']);
      // The hosted Auth schema owns an AFTER INSERT trigger whose real target is
      // restored and validated in the separate public-schema database above.
      // A no-op trigger target lets the Auth dump be restored in isolation
      // without creating duplicate profile rows or requiring cross-database DDL.
      psql('auth_restore', `create or replace function public.handle_new_auth_user()
        returns trigger language plpgsql as $$ begin return new; end $$`);
      psqlFile('auth_restore', sanitized['auth_schema.sql']);
      psqlFile('auth_restore', sanitized['auth_data.sql']);
      for (const [table, expected] of parsedAuth.counts) {
        assert.equal(countSchema('auth_restore', 'auth', table), expected, 'restored Auth row count mismatch for ' + table);
        restoredAuthRows += expected;
        restoredAuthTables += 1;
      }
      const restoredUserIds = new Set(psql('auth_restore', 'select id from auth.users order by id')
        .split(/\r?\n/u).map(value => value.trim().toLowerCase()).filter(Boolean));
      assert.equal(restoredUserIds.size, countSchema('auth_restore', 'auth', 'users'), 'restored Auth user identity mismatch');
      for (const profileId of parsed.profileIds) {
        assert.ok(restoredUserIds.has(profileId), 'restored profile has no matching Auth user');
      }
    }
    const baseline = catalogSnapshot('postgres');

    pg.execInContainer(['pg_dump', '-h', '/tmp', '-U', 'momo_local', '-Fc', '-f', '/tmp/pre-migration.dump', 'postgres']);
    psqlFile('postgres', rollbackSql);
    assert.deepEqual(catalogSnapshot('postgres'), baseline, 'pending migration transaction did not roll back cleanly');
    for (const [table, expected] of parsed.counts) assert.equal(count('postgres', table), expected, 'rollback changed restored data in ' + table);
    assertApplicationRows('postgres');

    for (let i = 0; i < migrations.length; i++) {
      psqlFile('postgres', migrations[i].path, '--single-transaction');
      const version = migrations[i].version;
      const name = migrations[i].name.slice(migrations[i].name.indexOf('_') + 1, -4).replaceAll("'", "''");
      psql('postgres', "insert into supabase_migrations.schema_migrations(version,name) values ('" + version + "','" + name + "') on conflict(version) do nothing");
    }
    assert.equal(Number(psql('postgres', 'select count(*) from supabase_migrations.schema_migrations')), historyVersions.size + migrations.length, 'pending migration history mismatch');
    for (const table of ['feature_flags', 'ai_threads', 'ai_messages', 'social_teams', 'social_team_members', 'social_page_teams', 'social_page_user_access', 'social_agent_presence', 'social_conversation_assignments', 'social_knowledge_entries', 'social_saved_replies', 'finance_entries']) {
      assert.equal(psql('postgres', "select to_regclass('public." + table + "') is not null"), 't', 'missing migrated table ' + table);
    }
    assert.equal(Number(psql('postgres', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'EXECUTE')`)), 0, 'anonymous role can execute a SECURITY DEFINER function');
    assert.equal(Number(psql('postgres', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('handle_new_auth_user','protect_profile_security_fields','rls_auto_enable') and has_function_privilege('authenticated',p.oid,'EXECUTE')`)), 0, 'trigger/event helpers remain directly executable');
    for (const table of preservedBusinessTables) assert.equal(count('postgres', table), parsed.counts.get(table), 'migration changed restored production rows in ' + table);
    for (const [qualified, expected] of applicationBackup.counts) if (!qualified.startsWith('public.')) {
      const [schema, table] = qualified.split('.');
      assert.equal(countSchema('postgres',schema,table),expected,'migration changed private application rows in '+qualified);
    }
    assert.ok(count('postgres', 'permissions') >= parsed.counts.get('permissions'), 'permission migration removed existing permission rows');
    assert.ok(count('postgres', 'role_permissions') >= parsed.counts.get('role_permissions'), 'permission migration removed existing role grants');
    if (socialBootstrapPending) {
      for (const table of additiveBootstrapTables) {
        const before = parsed.counts.get(table);
        const after = count('postgres', table);
        assert.ok(after === before || after === before + 1,
          'social bootstrap must be idempotent and add at most one row to ' + table);
      }
      assert.equal(Number(psql('postgres', `select count(*) from public.facebook_pages where external_page_id='390502957490832' and name='MOMO SHOP Хороолол' and connection_status='disconnected' and is_active`)), 1, 'Khoroolol Page bootstrap mismatch');
      assert.equal(Number(psql('postgres', `select count(*) from public.social_page_teams pt join public.social_teams t on t.id=pt.team_id join public.facebook_pages p on p.id=pt.page_id where p.external_page_id='390502957490832' and t.name='Хороолол сошиал баг' and pt.assignment_type='primary'`)), 1, 'Khoroolol primary team bootstrap mismatch');
      assert.equal(Number(psql('postgres', `select count(*) from public.social_team_members tm join public.social_teams t on t.id=tm.team_id join public.profiles p on p.id=tm.user_id where t.name='Хороолол сошиал баг' and t.organization_id=p.organization_id and tm.is_active`)), 1, 'Khoroolol team member bootstrap mismatch');
      assert.equal(Number(psql('postgres', `select count(*) from public.social_page_user_access a join public.facebook_pages p on p.id=a.page_id join public.profiles pr on pr.id=a.user_id where p.external_page_id='390502957490832' and p.organization_id=pr.organization_id and a.can_read and a.can_reply and a.can_assign`)), 1, 'Khoroolol Page access bootstrap mismatch');
    }

    pg.execInContainer(['createdb', '-h', '/tmp', '-U', 'momo_local', 'rollback_fixture']);
    pg.execInContainer(['pg_restore', '-h', '/tmp', '-U', 'momo_local', '--exit-on-error', '--dbname', 'rollback_fixture', '/tmp/pre-migration.dump']);
    assert.deepEqual(catalogSnapshot('rollback_fixture'), baseline, 'pre-migration rollback backup catalog mismatch');
    assert.equal(Number(psql('rollback_fixture', 'select count(*) from supabase_migrations.schema_migrations')), historyVersions.size, 'rollback backup migration history mismatch');
    for (const [table, expected] of parsed.counts) assert.equal(count('rollback_fixture', table), expected, 'rollback backup row mismatch for ' + table);
    assertApplicationRows('rollback_fixture');

    const evidence = {
      status: 'PASS', database: 'isolated-local-postgresql17.6.1.166', productionWrites: 0,
      authRowsCopied: restoredAuthRows, authTablesRestored: restoredAuthTables,
      syntheticAuthStubs: parsed.profileIds.length,
      restoredPublicTables: parsed.counts.size, restoredMigrationCount: historyVersions.size,
      restoredApplicationTables: applicationBackup.counts.size,
      applicationTablesBySchema: applicationBackup.tablesBySchema,
      applicationRowsBySchema: applicationBackup.rowsBySchema,
      applicationFunctionsBySchema: applicationBackup.functionCounts,
      privateSchemaRowsAndRollbackVerified: true,
      backupScope: 'application_schemas_plus_separate_auth_and_migration_history',
      authMigrationHistoryDataIncluded,
      singleConsistentSnapshotVerified: false, storageObjectsRestored: false,
      pendingMigrationsRollbackRehearsed: migrations.length, pendingMigrationsApplied: migrations.length,
      preservedBusinessTables: preservedBusinessTables.length,
      rollbackDatabaseRestored: true,
      backupHashes: Object.fromEntries(requiredFiles.map(name => [name, sha256(files[name])])),
    };
    console.log(JSON.stringify(evidence, null, 2));
  } finally { await pg.stop(); }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
