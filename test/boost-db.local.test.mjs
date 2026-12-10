// Fresh disposable PostgreSQL15 only. No .env, hosted URL or production data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { startDockerPostgres15 } from '../scripts/local-social-docker.mjs';

const root = resolve(import.meta.dirname, '..');
const dockerBin = process.env.MOMO_LOCAL_DOCKER_BIN;
const id = () => randomUUID();

test('boost archives: real isolated PostgreSQL15 owner/org/Page/account isolation, revocation and rollback',
  { skip: !dockerBin ? 'MOMO_LOCAL_DOCKER_BIN required for isolated synthetic DB' : false, timeout: 180000 }, async t => {
    let cluster, admin;
    const org = id(), foreignOrg = id(), userA = id(), userB = id(), foreignUser = id(), noRights = id();
    const pageA = id(), pageB = id(), foreignPage = id(), role = id(), foreignRole = id();
    const connect = async () => { const client = new pg.Client({ host: '127.0.0.1', port: cluster.port, user: cluster.user, password: cluster.password, database: 'postgres', ssl: false, connectionTimeoutMillis: 5000, statement_timeout: 15000 }); await client.connect(); return client; };
    const actor = async (user, sql, values = [], roleName = 'authenticated') => {
      const client = await connect();
      try { await client.query('begin'); await client.query("select set_config('request.jwt.claim.sub',$1,true)", [user ?? '']);
        await client.query('set local role ' + roleName); const result = await client.query(sql, values); await client.query('commit'); return result;
      } catch (error) { await client.query('rollback'); throw error; } finally { await client.end(); }
    };
    const denied = fn => assert.rejects(fn, error => error.code === '42501');
    const archive = (user = userA, account = 'act_123', page = pageA, ad = '777', owner = user, organization = org) =>
      actor(user, 'insert into public.boost_dashboard_archives(organization_id,user_id,page_id,ad_account_id,ad_id) values($1,$2,$3,$4,$5)', [organization, owner, page, account, ad]);
    const rows = user => actor(user, 'select * from public.boost_dashboard_archives order by ad_account_id,page_id,ad_id');
    try {
      cluster = await startDockerPostgres15({ dockerBin, dockerHost: process.env.MOMO_LOCAL_DOCKER_HOST });
      admin = await connect();
      assert.equal(Math.floor(Number((await admin.query('show server_version_num')).rows[0].server_version_num) / 10000), 15);
      await admin.query('create publication supabase_realtime');
      await admin.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
      for (const filename of ['202609170001_core_schema.sql', '202609170002_auth_rbac_rls.sql', '202611260001_momo_ai_social_phase2.sql', '202611260002_multi_page_team_management.sql', '202611260003_social_operations.sql', '202611260004_social_real_data.sql', '20261126111223_social_contract_alignment.sql']) {
        await admin.query(await readFile(join(root, 'supabase/migrations', filename), 'utf8'));
      }
      const filename = (await readdir(join(root, 'supabase/migrations'))).find(name => name.endsWith('_boost_dashboard_archives.sql'));
      assert.ok(filename);
      const sql = await readFile(join(root, 'supabase/migrations', filename), 'utf8');
      await t.test('migration is transactionally reversible without changing existing grants', async () => {
        const before = (await admin.query('select role_id,permission_code from public.role_permissions order by role_id,permission_code')).rows;
        await admin.query('begin');
        try { await admin.query(sql); assert.equal((await admin.query("select to_regclass('public.boost_dashboard_archives')::text name")).rows[0].name, 'boost_dashboard_archives'); }
        finally { await admin.query('rollback'); }
        assert.equal((await admin.query("select to_regclass('public.boost_dashboard_archives')::text name")).rows[0].name, null);
        assert.deepEqual((await admin.query('select role_id,permission_code from public.role_permissions order by role_id,permission_code')).rows, before);
      });
      await admin.query(sql);
      await admin.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)', [org, 'SYNTHETIC boost org', id(), foreignOrg, 'SYNTHETIC other org', id()]);
      for (const [user, organization] of [[userA, org], [userB, org], [foreignUser, foreignOrg], [noRights, org]]) await admin.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())', [user, 'synthetic-' + user + '@example.invalid', JSON.stringify({ organization_id: organization })]);
      await admin.query('insert into public.roles(id,organization_id,name) values($1,$2,$3),($4,$5,$6)', [role, org, 'Synthetic social admin', foreignRole, foreignOrg, 'Synthetic foreign']);
      for (const target of [role, foreignRole]) for (const permission of ['social_inbox.read', 'social_teams.manage']) await admin.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)', [target, permission]);
      for (const [user, target] of [[userA, role], [userB, role], [foreignUser, foreignRole]]) await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)', [user, target]);
      for (const [page, organization, external] of [[pageA, org, '123456'], [pageB, org, '234567'], [foreignPage, foreignOrg, '345678']]) await admin.query('insert into public.facebook_pages(id,organization_id,name,external_page_id) values($1,$2,$3,$4)', [page, organization, 'SYNTHETIC Page ' + external, external]);

      await t.test('personal archives persist across reads and separate account, Page and actor for same ad id', async () => {
        await archive(); await archive(userA, 'act_456'); await archive(userA, 'act_123', pageB); await archive(userB);
        assert.equal((await rows(userA)).rowCount, 3); assert.equal((await rows(userA)).rowCount, 3, 'New database connection observes persistence');
        assert.equal((await rows(userB)).rowCount, 1, 'Social admin still cannot see another employee archive');
        assert.equal((await rows(foreignUser)).rowCount, 0);
        await assert.rejects(() => archive(), error => error.code === '23505');
      });
      await t.test('restore removes only this actor/Page/account preference and preserves Meta Page state', async () => {
        const before = (await admin.query('select id,is_active,connection_status,external_page_id from public.facebook_pages order by id')).rows;
        const restored = await actor(userA, 'delete from public.boost_dashboard_archives where organization_id=$1 and user_id=$2 and page_id=$3 and ad_account_id=$4 and ad_id=$5 returning *', [org, userA, pageA, 'act_123', '777']);
        assert.equal(restored.rowCount, 1); assert.equal((await rows(userA)).rowCount, 2); assert.equal((await rows(userB)).rowCount, 1);
        assert.deepEqual((await admin.query('select id,is_active,connection_status,external_page_id from public.facebook_pages order by id')).rows, before);
        assert.equal((await actor(userB, 'delete from public.boost_dashboard_archives where user_id=$1', [userA])).rowCount, 0);
      });
      await t.test('RLS blocks forged ownership, foreign org/Page and callers without current permission', async () => {
        await denied(() => archive(userA, 'act_123', pageA, '778', userB));
        await denied(() => archive(userA, 'act_123', pageA, '778', userA, foreignOrg));
        await denied(() => archive(userA, 'act_123', foreignPage, '778'));
        await denied(() => archive(noRights));
        await denied(() => actor(null, 'select * from public.boost_dashboard_archives', [], 'anon'));
        await denied(() => actor(userA, 'update public.boost_dashboard_archives set user_id=$1', [userB]));
      });
      await t.test('invalid account/ad identifiers fail validation', async () => {
        await assert.rejects(() => archive(userA, 'act_0', pageA, '778'), error => error.code === '23514');
        await assert.rejects(() => archive(userA, 'act_123', pageA, 'ad-arbitrary'), error => error.code === '23514');
      });
      await t.test('Page explicit read revocation, inactive Page and disabled profile revoke existing rows immediately', async () => {
        await admin.query('insert into public.social_page_user_access(page_id,user_id,can_read) values($1,$2,false)', [pageB, userA]);
        assert.equal((await rows(userA)).rowCount, 1); await denied(() => archive(userA, 'act_123', pageB, '779'));
        await admin.query('update public.social_page_user_access set can_read=true where page_id=$1 and user_id=$2', [pageB, userA]);
        assert.equal((await rows(userA)).rowCount, 2);
        await admin.query('update public.facebook_pages set is_active=false where id=$1', [pageB]);
        assert.equal((await rows(userA)).rowCount, 1);
        await admin.query('update public.facebook_pages set is_active=true where id=$1', [pageB]);
        await admin.query("update public.profiles set status='disabled' where id=$1", [userA]);
        assert.equal((await rows(userA)).rowCount, 0); await denied(() => archive(userA, 'act_123', pageA, '779'));
        await admin.query("update public.profiles set status='active' where id=$1", [userA]);
        assert.equal((await rows(userA)).rowCount, 2);
      });
      await t.test('table is RLS-enabled with only read/insert/delete grants and no privileged bypass function', async () => {
        assert.equal((await admin.query("select relrowsecurity from pg_class where oid='public.boost_dashboard_archives'::regclass")).rows[0].relrowsecurity, true);
        const privileges = (await admin.query("select privilege_type from information_schema.role_table_grants where table_schema='public' and table_name='boost_dashboard_archives' and grantee='authenticated' order by privilege_type")).rows.map(row => row.privilege_type);
        assert.deepEqual(privileges, ['DELETE', 'INSERT', 'SELECT']);
        assert.equal((await admin.query("select count(*)::int n from pg_proc where proname like 'boost_%' and prosecdef")).rows[0].n, 0);
      });
    } finally { if (admin) await admin.end(); if (cluster) await cluster.stop(); }
  });
