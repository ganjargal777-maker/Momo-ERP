// One combined synthetic recovery rehearsal. Never reads hosted settings or credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { startDockerPostgres15, LOCAL_PG17_IMAGE_TAG } from '../scripts/local-social-docker.mjs';
import { installEmployeeAuthSessionFixture, createEmployeeAuthSession, setEmployeeAuthClaims } from './helpers/employee-auth-sessions.mjs';

const root = resolve(import.meta.dirname, '..');
const dockerBin = process.env.MOMO_LOCAL_DOCKER_BIN;
const extensions = [
  '20261215051819_core_inventory_operations.sql',
  '20261215051930_core_finance_operations.sql',
  '20261215051933_core_catalog_media_import.sql',
];
const predecessors = [
  'public.core_create_order(jsonb)', 'public.core_record_finance(jsonb)',
  'public.core_dashboard_summary()', 'public.core_save_product(jsonb)',
];
const hierarchy = '20261214081728_department_permission_delegation.sql';
const excludedSeeds = new Set([
  '202609170003_bootstrap_momo_erp.sql', '202609180001_verify_admin_auth_rls.sql',
  '202609180002_set_admin_first_name.sql', '202612010002_bootstrap_khoroolol_social.sql',
]);
const quote = name => '"' + name.replaceAll('"', '""') + '"';

async function rowSnapshot(client) {
  const tables = (await client.query(`select n.nspname schema,c.relname name
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind='r' and n.nspname=any($1::text[])
    order by n.nspname,c.relname`, [['public', 'auth', 'momo_core_private', 'momo_finance_private']])).rows;
  const rows = {};
  for (const table of tables) {
    rows[table.schema + '.' + table.name] = (await client.query(
      'select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),\'[]\'::jsonb) value from ' +
      quote(table.schema) + '.' + quote(table.name) + ' r')).rows[0].value;
  }
  return rows;
}

async function functionSnapshot(client, signatures = predecessors) {
  const result = [];
  for (const signature of signatures) {
    result.push((await client.query(`select $1::text signature,pg_get_functiondef(p.oid) definition,
      p.proowner::regrole::text owner,p.proacl::text raw_acl,p.prosecdef security_definer,p.proconfig config,
      (select jsonb_agg(jsonb_build_object('grantor',a.grantor::regrole::text,
        'grantee',case when a.grantee=0 then 'PUBLIC' else a.grantee::regrole::text end,
        'privilege',a.privilege_type,'grantable',a.is_grantable)
        order by a.grantor::regrole::text,a.grantee,a.privilege_type,a.is_grantable)
       from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a) acl
      from pg_proc p where p.oid=$1::regprocedure`, [signature])).rows[0]);
  }
  return result;
}

async function sequenceSnapshot(client) {
  return (await client.query(`select schemaname,sequencename,sequenceowner,start_value,min_value,max_value,
    increment_by,cycle,cache_size,last_value from pg_sequences
    where schemaname in('public','auth','momo_core_private','momo_finance_private')
    order by schemaname,sequencename`)).rows;
}

test('combined core modules survive a PG17 dump/restore and reverse rollback with exact legacy ACLs',
  { skip: !dockerBin ? 'MOMO_LOCAL_DOCKER_BIN required' : false, timeout: 180000 }, async t => {
    let cluster, source, restored;
    const tenant = randomUUID(), otherTenant = randomUUID();
    const owner = randomUUID(), outsider = randomUUID(), sessions = new Map();
    const connect = async (database = 'postgres') => {
      const client = new pg.Client({ host: '127.0.0.1', port: cluster.port, user: cluster.user,
        password: cluster.password, database, ssl: false, statement_timeout: 15000, connectionTimeoutMillis: 5000 });
      await client.connect();
      return client;
    };
    const actor = async (database, user, statement, args = [], role = 'authenticated') => {
      const client = await connect(database);
      try {
        await client.query('begin');
        await setEmployeeAuthClaims(client, user, sessions);
        await client.query('set local role ' + role);
        const result = await client.query(statement, args);
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally { await client.end(); }
    };
    const rpc = (database, user, name, args = [], role = 'authenticated') => actor(database, user,
      'select public.' + name + '(' + args.map((_, i) => '$' + (i + 1)).join(',') + ') value', args, role)
      .then(result => result.rows[0].value);
    const call = (name, payload) => rpc('postgres', owner, name, payload === undefined ? [] : [payload]);
    const apply = async (client, directory, file) => {
      await client.query('begin');
      try {
        await client.query((await readFile(join(root, 'supabase', directory, file), 'utf8')).replace(/\r\n/g, '\n'));
        await client.query('commit');
      } catch (error) { await client.query('rollback'); throw error; }
    };
    try {
      cluster = await startDockerPostgres15({ dockerBin, imageTag: LOCAL_PG17_IMAGE_TAG, expectedMajor: 17 });
      source = await connect();
      await source.query('create publication supabase_realtime');
      await source.query(`create role anon nologin;create role authenticated nologin;
        create role service_role nologin bypassrls;create role synthetic_core_auditor nologin;
        create schema auth;create table auth.users(id uuid primary key,email text,
          raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,
          email_confirmed_at timestamptz,created_at timestamptz default now());
        create function auth.uid() returns uuid language sql stable as $$
          select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
        grant usage on schema auth to authenticated,anon,service_role;
        grant execute on function auth.uid() to authenticated,anon,service_role;`);
      await installEmployeeAuthSessionFixture(source);
      const dir = join(root, 'supabase/migrations');
      const base = (await readdir(dir)).filter(file => file.endsWith('.sql') && file < extensions[0] && !excludedSeeds.has(file)).sort();
      for (const file of base.filter(file => file < hierarchy)) await apply(source, 'migrations', file);
      for (const id of [tenant, otherTenant]) await source.query(
        'insert into public.organizations(id,name,slug) values($1,$2,$3)',
        [id, 'SYNTHETIC combined recovery', randomUUID()]);
      for (const [id, organization] of [[owner, tenant], [outsider, otherTenant]]) {
        await source.query(`insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
          values($1,$2,now(),$3)`, [id, randomUUID() + '@example.invalid', { organization_id: organization }]);
        await createEmployeeAuthSession(source, id, sessions);
      }
      for (const id of [tenant, otherTenant]) {
        await source.query('select public.provision_default_roles($1)', [id]);
        await source.query('select momo_employee_private.seed_presets($1)', [id]);
      }
      for (const [id, organization] of [[owner, tenant], [outsider, otherTenant]]) {
        await source.query(`insert into public.user_roles(user_id,role_id)
          select $1,id from public.roles where organization_id=$2 and name='Admin'`, [id, organization]);
        await source.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2)', [organization, id]);
      }
      for (const file of base.filter(file => file >= hierarchy)) await apply(source, 'migrations', file);
      // A distinctive local grant proves restore/rollback preserve custom grants too.
      for (const signature of predecessors) await source.query('grant execute on function ' + signature + ' to synthetic_core_auditor');
      const oldFunctions = await functionSnapshot(source);
      const sourceHashes = {};
      for (const file of extensions) {
        sourceHashes[file] = createHash('sha256').update(await readFile(join(dir, file))).digest('hex');
        await apply(source, 'migrations', file);
      }

      const category = await call('core_save_category', { request_id: randomUUID(), name: 'SYNTHETIC Recovery goods' });
      const imported = { request_id: randomUUID(), rows: [{ sku: 'SYN-COMBINED', name: 'SYNTHETIC Recovery item',
        category_id: category.id, sale_price: 1000, cost_price: 700, discount_price: 0, is_active: true,
        image_url: 'https://example.invalid/synthetic.png', barcode: '000123' }] };
      const importedResult = await call('core_catalog_import', imported);
      const product = (await source.query('select * from public.products where organization_id=$1 and sku=$2', [tenant, 'SYN-COMBINED'])).rows[0];
      const branch = (await source.query('insert into public.branches(organization_id,name) values($1,$2) returning *',
        [tenant, 'SYNTHETIC Recovery branch'])).rows[0];
      const warehouse = await call('core_save_warehouse', { name: 'SYNTHETIC Recovery A', branch_id: branch.id, is_active: true });
      const secondWarehouse = await call('core_save_warehouse', { name: 'SYNTHETIC Recovery B', branch_id: branch.id, is_active: true });
      await call('core_adjust_inventory', { request_id: randomUUID(), warehouse_id: warehouse.id, product_id: product.id,
        quantity_delta: 12, movement_type: 'income', note: 'SYNTHETIC opening balance' });
      const transfer = { request_id: randomUUID(), source_warehouse_id: warehouse.id, destination_warehouse_id: secondWarehouse.id,
        product_id: product.id, quantity: 2, note: 'SYNTHETIC transfer' };
      const transferResult = await call('core_inventory_transfer', transfer);
      const orderPayload = { request_id: randomUUID(), warehouse_id: warehouse.id, branch_id: branch.id,
        customer_name: 'SYNTHETIC customer', phone: '99112233', delivery_address: 'SYNTHETIC local address',
        sales_channel: 'store', assignee_id: owner, items: [{ product_id: product.id, quantity: 2 }] };
      const order = await call('core_create_order', orderPayload);
      await rpc('postgres', owner, 'core_update_order', [order.id, { status: 'delivered', expected_updated_at: order.updated_at }]);
      const procurementPayload = { request_id: randomUUID(), warehouse_id: warehouse.id, branch_id: branch.id,
        supplier_name: 'SYNTHETIC supplier', items: [{ product_id: product.id, quantity: 5, unit_cost: 600 }] };
      const procurement = await call('core_save_procurement', procurementPayload);
      const receive = { request_id: randomUUID(), procurement_id: procurement.id, version: procurement.version,
        action: 'receive', items: [{ product_id: product.id, quantity: 3 }] };
      const receipt = await call('core_procurement_action', receive);
      const collection = { request_id: randomUUID(), payment_id: randomUUID(), entry_type: 'income',
        amount: 2000, description: 'SYNTHETIC order collection', order_id: order.id };
      const supplierPayment = { request_id: randomUUID(), payment_id: randomUUID(), entry_type: 'expense',
        amount: 1200, description: 'SYNTHETIC supplier payment', procurement_id: procurement.id };
      const collected = await call('core_record_finance', collection);
      const paid = await call('core_record_finance', supplierPayment);
      const summary = await call('core_finance_summary', {});
      assert.equal(summary.sales.deliveredRevenue, 2000);
      assert.equal(summary.sales.cogs, 1400);
      assert.equal(summary.sales.grossProfit, 600);
      assert.equal(summary.receivables.receivable, 0);
      assert.equal(summary.payables.payable, 1800);
      assert.equal(summary.cash.income, 2000);
      assert.equal(summary.cash.expense, 1200);
      const stock = await call('core_inventory_state', warehouse.id);
      assert.equal(stock.balances.find(row => row.product_id === product.id).quantity, 11);

      const before = await rowSnapshot(source);
      const installedFunctions = await functionSnapshot(source, [...predecessors,
        'public.core_catalog_import(jsonb)', 'public.core_inventory_state(uuid)', 'public.core_finance_summary(jsonb)']);
      const sequences = await sequenceSnapshot(source);
      const archive = '/tmp/momo-core-operations-integration.dump';
      cluster.execInContainer(['pg_dump', '-h', '/tmp', '-U', cluster.user, '--format=custom', '--file=' + archive, 'postgres']);
      const archiveEvidence = (await source.query(`select length(pg_read_binary_file($1)) archive_bytes,
        encode(sha256(pg_read_binary_file($1)),'hex') archive_sha256`, [archive])).rows[0];
      assert.ok(archiveEvidence.archive_bytes > 1000);
      assert.match(archiveEvidence.archive_sha256, /^[a-f0-9]{64}$/);
      const restoreDatabase = 'momo_core_recovery';
      cluster.execInContainer(['createdb', '-h', '/tmp', '-U', cluster.user, restoreDatabase]);
      cluster.execInContainer(['pg_restore', '-h', '/tmp', '-U', cluster.user, '--exit-on-error', '--dbname', restoreDatabase, archive]);
      restored = await connect(restoreDatabase);
      assert.deepEqual(await rowSnapshot(restored), before, 'all Auth and core business rows recover exactly');
      assert.deepEqual(await functionSnapshot(restored, installedFunctions.map(row => row.signature)), installedFunctions,
        'function definitions, owners, security settings and exact ACLs recover');
      assert.deepEqual(await sequenceSnapshot(restored), sequences, 'identity sequence positions recover');
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_finance_summary', [{}]), summary);
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_catalog_import', [imported]), importedResult);
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_inventory_transfer', [transfer]), transferResult);
      assert.equal((await rpc(restoreDatabase, owner, 'core_create_order', [orderPayload])).id, order.id);
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_save_procurement', [procurementPayload]), procurement);
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_procurement_action', [receive]), receipt);
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_record_finance', [collection]), collected);
      assert.deepEqual(await rpc(restoreDatabase, owner, 'core_record_finance', [supplierPayment]), paid);
      assert.deepEqual(await rowSnapshot(restored), before, 'cross-module replay after recovery creates no duplicate data or audit');
      assert.deepEqual(await sequenceSnapshot(restored), sequences, 'replay consumes no identity values');
      assert.equal((await rpc(restoreDatabase, outsider, 'core_finance_summary', [{}])).entries.length, 0);
      assert.equal((await rpc(restoreDatabase, outsider, 'core_inventory_state', [null])).balances.length, 0);
      await assert.rejects(() => actor(restoreDatabase, owner, 'select * from momo_core_private.order_line_costs'), error => error.code === '42501');
      await assert.rejects(() => rpc(restoreDatabase, null, 'core_finance_summary', [{}], 'anon'), error => error.code === '42501');

      for (const file of [...extensions].reverse()) await apply(restored, 'rollback', file);
      assert.deepEqual(await rowSnapshot(restored), before, 'reverse rollback retains every imported item, snapshot, document, payment, receipt and audit row');
      assert.deepEqual(await functionSnapshot(restored), oldFunctions, 'all four exact predecessor definitions and ACLs are restored');
      assert.deepEqual(await sequenceSnapshot(restored), sequences, 'rollback preserves sequence state');
      await assert.rejects(() => rpc(restoreDatabase, owner, 'core_inventory_state', [null]), error => error.code === '42501');
      await assert.rejects(() => rpc(restoreDatabase, owner, 'core_finance_summary', [{}]), error => error.code === '42501');
      assert.equal((await restored.query("select to_regprocedure('public.core_catalog_import(jsonb)') value")).rows[0].value, null);
      assert.deepEqual(await rowSnapshot(source), before, 'restore and rollback never mutate the source database');
      t.diagnostic(JSON.stringify({ scope: 'isolated-local-synthetic-only', postgres: cluster.version,
        migrations: sourceHashes, ...archiveEvidence,
        retained_tables: Object.keys(before).length,
        retained_business_rows: Object.fromEntries(['public.products', 'public.orders', 'public.order_items',
          'public.inventory_movements', 'public.core_procurements', 'public.core_procurement_items',
          'public.finance_entries', 'momo_core_private.order_line_costs', 'momo_core_private.operation_receipts',
          'public.audit_logs'].map(name => [name, before[name].length])),
        restored_exact_rows: true, replay_no_duplicates: true, reverse_rollback_exact_legacy_functions_and_acls: true }));
    } finally {
      if (restored) await restored.end();
      if (source) await source.end();
      if (cluster) await cluster.stop();
    }
  });
