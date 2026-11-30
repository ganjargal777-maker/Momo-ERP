// Restores the read-only production logical backup into an isolated, disposable
// PostgreSQL 15 container. Production credentials and Auth rows are never loaded.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_PG17_IMAGE_TAG, startDockerPostgres15 } from './local-social-docker.mjs';

const root = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'));
const backupDir = resolve(process.env.MOMO_PRODUCTION_BACKUP_DIR || '');
const dockerBin = process.env.MOMO_LOCAL_DOCKER_BIN;
const requiredFiles = ['schema.sql', 'public_data.sql', 'history_schema.sql', 'history_data.sql'];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

if (!process.env.MOMO_PRODUCTION_BACKUP_DIR || !isAbsolute(backupDir) || !existsSync(backupDir) || !statSync(backupDir).isDirectory()) {
  throw new Error('MOMO_PRODUCTION_BACKUP_DIR must identify the protected logical backup directory');
}
const rel = relative(root, backupDir);
if (rel === '' || (!rel.startsWith('..' + sep) && rel !== '..')) throw new Error('Production backup must remain outside the Git worktree');
if (!dockerBin || !isAbsolute(dockerBin) || !existsSync(dockerBin)) throw new Error('MOMO_LOCAL_DOCKER_BIN must identify the local Docker executable');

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
const historyVersions = parseMigrationVersions(readFileSync(files['history_data.sql'], 'utf8'));
const preservedBusinessTables = [...parsed.counts.keys()].filter(table => !['permissions', 'role_permissions'].includes(table));
const temp = mkdtempSync(join(tmpdir(), 'momo-production-restore-'));
const sanitized = {};
try {
  for (const name of requiredFiles) {
    const target = join(temp, name);
    const content = readFileSync(files[name], 'utf8').replace(/^SET transaction_timeout = 0;\r?\n/gmu, '');
    writeFileSync(target, content, { encoding: 'utf8', mode: 0o600 });
    sanitized[name] = target;
  }

  const migrations = readdirSync(join(root, 'supabase', 'migrations'))
    .filter(name => /^\d{12,14}_.+\.sql$/u.test(name) && !historyVersions.has(name.slice(0, name.indexOf('_')))).sort();
  assert.ok(migrations.length > 0, 'expected at least one reviewed pending migration');
  const rollbackSql = join(temp, 'pending-rollback.sql');
  writeFileSync(rollbackSql, 'BEGIN;\n' + migrations.map(name => readFileSync(join(root, 'supabase', 'migrations', name), 'utf8')).join('\n\n') + '\nROLLBACK;\n', { encoding: 'utf8', mode: 0o600 });

  const pg = await startDockerPostgres15({ dockerBin, imageTag: LOCAL_PG17_IMAGE_TAG, expectedMajor: 17 });
  const psql = (database, sql) => pg.execInContainer(['psql', '-h', '/tmp', '-U', 'momo_local', '-d', database, '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql.replace(/\s+/gu, ' ').trim()]);
  const psqlFile = (database, file, ...extra) => pg.execSqlFileInContainer(file, ['psql', '-h', '/tmp', '-U', 'momo_local', '-d', database, '-v', 'ON_ERROR_STOP=1', ...extra]);
  const count = (database, table) => Number(psql(database, 'select count(*) from public."' + table + '"'));
  const catalogSnapshot = database => JSON.parse(psql(database, `
    select json_build_object(
      'tables',(select coalesce(json_agg(x order by x), '[]') from (select c.relname||':'||c.relrowsecurity::text x from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p')) q),
      'columns',(select coalesce(json_agg(x order by x), '[]') from (select table_name||'.'||column_name||':'||data_type||':'||is_nullable x from information_schema.columns where table_schema='public') q),
      'functions',(select coalesce(json_agg(x order by x), '[]') from (select p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||md5(pg_get_functiondef(p.oid)) x from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public') q),
      'policies',(select coalesce(json_agg(x order by x), '[]') from (select tablename||':'||policyname||':'||cmd x from pg_policies where schemaname='public') q)
    )`));

  try {
    psql('postgres', `
      create role postgres superuser nologin;
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema extensions authorization postgres;
      create schema vault authorization postgres;
      create schema auth authorization postgres;
      create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb not null default '{}'::jsonb,raw_user_meta_data jsonb not null default '{}'::jsonb,email_confirmed_at timestamptz);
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
    assert.equal(Number(psql('postgres', 'select count(*) from supabase_migrations.schema_migrations')), historyVersions.size, 'production migration history restore mismatch');
    assert.equal(Number(psql('postgres', 'select count(*) from public.profiles p left join auth.users u on u.id=p.id where u.id is null')), 0, 'profile/Auth identity integrity mismatch');
    const baseline = catalogSnapshot('postgres');

    pg.execInContainer(['pg_dump', '-h', '/tmp', '-U', 'momo_local', '-Fc', '-f', '/tmp/pre-migration.dump', 'postgres']);
    psqlFile('postgres', rollbackSql);
    assert.deepEqual(catalogSnapshot('postgres'), baseline, 'pending migration transaction did not roll back cleanly');
    for (const [table, expected] of parsed.counts) assert.equal(count('postgres', table), expected, 'rollback changed restored data in ' + table);

    for (let i = 0; i < migrations.length; i++) {
      psqlFile('postgres', join(root, 'supabase', 'migrations', migrations[i]), '--single-transaction');
      const version = migrations[i].slice(0, migrations[i].indexOf('_'));
      const name = migrations[i].slice(migrations[i].indexOf('_') + 1, -4).replaceAll("'", "''");
      psql('postgres', "insert into supabase_migrations.schema_migrations(version,name) values ('" + version + "','" + name + "') on conflict(version) do nothing");
    }
    assert.equal(Number(psql('postgres', 'select count(*) from supabase_migrations.schema_migrations')), historyVersions.size + migrations.length, 'pending migration history mismatch');
    for (const table of ['feature_flags', 'ai_threads', 'ai_messages', 'social_teams', 'social_team_members', 'social_page_teams', 'social_page_user_access', 'social_agent_presence', 'social_conversation_assignments', 'social_knowledge_entries', 'social_saved_replies', 'finance_entries']) {
      assert.equal(psql('postgres', "select to_regclass('public." + table + "') is not null"), 't', 'missing migrated table ' + table);
    }
    assert.equal(Number(psql('postgres', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'EXECUTE')`)), 0, 'anonymous role can execute a SECURITY DEFINER function');
    assert.equal(Number(psql('postgres', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('handle_new_auth_user','protect_profile_security_fields','rls_auto_enable') and has_function_privilege('authenticated',p.oid,'EXECUTE')`)), 0, 'trigger/event helpers remain directly executable');
    for (const table of preservedBusinessTables) assert.equal(count('postgres', table), parsed.counts.get(table), 'migration changed restored production rows in ' + table);
    assert.ok(count('postgres', 'permissions') >= parsed.counts.get('permissions'), 'permission migration removed existing permission rows');
    assert.ok(count('postgres', 'role_permissions') >= parsed.counts.get('role_permissions'), 'permission migration removed existing role grants');

    pg.execInContainer(['createdb', '-h', '/tmp', '-U', 'momo_local', 'rollback_fixture']);
    pg.execInContainer(['pg_restore', '-h', '/tmp', '-U', 'momo_local', '--exit-on-error', '--dbname', 'rollback_fixture', '/tmp/pre-migration.dump']);
    assert.deepEqual(catalogSnapshot('rollback_fixture'), baseline, 'pre-migration rollback backup catalog mismatch');
    assert.equal(Number(psql('rollback_fixture', 'select count(*) from supabase_migrations.schema_migrations')), historyVersions.size, 'rollback backup migration history mismatch');
    for (const [table, expected] of parsed.counts) assert.equal(count('rollback_fixture', table), expected, 'rollback backup row mismatch for ' + table);

    const evidence = {
      status: 'PASS', database: 'isolated-local-postgresql17.6.1.166', productionWrites: 0,
      authRowsCopied: 0, syntheticAuthStubs: parsed.profileIds.length,
      restoredPublicTables: parsed.counts.size, restoredMigrationCount: historyVersions.size,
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
