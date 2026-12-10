import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildRuntimeConfig, parseLocalEnvironment, resolveRuntimeConfig } from '../scripts/build-runtime-config.mjs';

const REF = 'abcdefghijklmnopqrst';
const URL = `https://${REF}.supabase.co`;
const KEY = 'sb_publishable_public_fixture_only_123456789';
const legacy = (claims = {}) => [
  Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
  Buffer.from(JSON.stringify({ role: 'anon', ref: REF, ...claims })).toString('base64url'),
  'fixture_not_a_signature',
].join('.');
const settings = extra => ({ VITE_SUPABASE_URL: URL, VITE_SUPABASE_PUBLISHABLE_KEY: KEY, ...extra });

test('runtime configuration accepts public publishable/anon keys and canonical HTTPS origins', () => {
  assert.deepEqual(resolveRuntimeConfig(settings()), { url: URL, publishableKey: KEY, uiMode: 'ai-social' });
  assert.equal(resolveRuntimeConfig(settings({ VITE_SUPABASE_URL: URL + '/', VITE_SUPABASE_PUBLISHABLE_KEY: legacy() })).url, URL);
  assert.equal(resolveRuntimeConfig(settings({ VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_PUBLISHABLE_KEY: legacy() })).url, 'http://127.0.0.1:54321');
});

test('Vercel public aliases work and runtime values override local configuration', () => {
  const alternate = { NEXT_PUBLIC_SUPABASE_URL: URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: legacy() };
  assert.equal(resolveRuntimeConfig(alternate).publishableKey, legacy());
  assert.deepEqual(resolveRuntimeConfig(settings(), { VITE_SUPABASE_URL: 'https://other.example.invalid', VITE_SUPABASE_PUBLISHABLE_KEY: 'stale-local-value' }), { url: URL, publishableKey: KEY, uiMode: 'ai-social' });
  assert.throws(() => resolveRuntimeConfig(settings({ NEXT_PUBLIC_SUPABASE_URL: 'https://stale.example.invalid' })), /Conflicting/);
  assert.throws(() => resolveRuntimeConfig(settings({ NEXT_PUBLIC_SUPABASE_ANON_KEY: legacy() })), /Conflicting/);
});

test('two-module release is default and full-mode rollback is explicit', () => {
  assert.equal(resolveRuntimeConfig(settings()).uiMode, 'ai-social');
  assert.equal(resolveRuntimeConfig(settings({ MOMO_UI_MODE: 'full' })).uiMode, 'full');
  assert.throws(() => resolveRuntimeConfig(settings({ MOMO_UI_MODE: 'unsafe' })), /MOMO_UI_MODE/);
});

for (const target of ['production', 'preview']) {
  test(`Vercel ${target} retains Chat, AI and authorized reports without exposing server send controls`, () => {
    for (const ref of ['lxjkkqypiwnnrjmnpick', 'mmvmvweitrhlgqtjadaz']) {
      const config = resolveRuntimeConfig(settings({
        VITE_SUPABASE_URL: `https://${ref}.supabase.co`, VERCEL: '1', VERCEL_ENV: target,
        MOMO_PHASE9_SEND_ENABLED: 'true', AUTO_REPLY: 'true',
        SUPABASE_SERVICE_ROLE_KEY: 'fixture_server_only', META_PAGE_ACCESS_TOKEN: 'fixture_meta_only',
      }));
      assert.deepEqual(config, {
        url: `https://${ref}.supabase.co`, publishableKey: KEY, uiMode: 'ai-social', phase9Messaging: true,
      });
      const sandbox = { window: {} };
      runInNewContext(readFileSync(new globalThis.URL('../dist/navigation-policy.js', import.meta.url), 'utf8'), sandbox);
      const policy = sandbox.window.MomoNavigationPolicy.create({ mode: config.uiMode, can: () => true });
      assert.equal(policy.initial('dashboard'), 'ai-inbox');
      assert.equal(policy.allowed('ai-assistant'), true);
      assert.equal(policy.allowed('ai-inbox'), true);
      assert.equal(policy.allowed('reports'), true);
      assert.equal(policy.comingSoon('reports'), false);
      assert.equal(policy.initial('reports'), 'reports');
      assert.equal(policy.allowed('settings'), true);
      assert.equal(policy.comingSoon('settings'), false);
      assert.equal(policy.initial('settings'), 'settings');
      const employeePolicy = sandbox.window.MomoNavigationPolicy.create({ mode: config.uiMode, can: code => ['users.read', 'reports.view', 'reports.edit'].includes(code) });
      assert.equal(employeePolicy.allowed('settings'), false);
      const staff=sandbox.window.MomoNavigationPolicy.create({mode:config.uiMode,employee:true,can:()=>false});
      assert.equal(staff.allowed('employee-social'),true);assert.equal(staff.allowed('settings'),false);
      for (const view of ['dashboard', 'leads', 'orders', 'delivery', 'products', 'warehouse', 'finance', 'customers']) {
        assert.equal(policy.comingSoon(view), true, `${target}: ${view} remains suspended`);
        assert.equal(policy.allowed(view), false);
      }
    }
  });
}

test('explicit full ERP override retains approved Phase9 review and environment precedence', () => {
  const production = settings({ VITE_SUPABASE_URL: 'https://lxjkkqypiwnnrjmnpick.supabase.co', VERCEL: '1' });
  for (const target of ['production', 'preview']) {
    const full = resolveRuntimeConfig({ ...production, VERCEL_ENV: target, MOMO_UI_MODE: 'full' }, { MOMO_UI_MODE: 'ai-social' });
    assert.equal(full.uiMode, 'full');
    assert.equal(full.phase9Messaging, true);
    assert.deepEqual(Object.keys(full).sort(), ['phase9Messaging', 'publishableKey', 'uiMode', 'url']);
    const disabled = resolveRuntimeConfig({ ...production, VERCEL_ENV: target, MOMO_UI_MODE: 'full', MOMO_PHASE9_MESSAGING_ENABLED: 'false' });
    assert.equal(disabled.uiMode, 'full');
    assert.equal(Object.hasOwn(disabled, 'phase9Messaging'), false);
  }
  assert.equal(resolveRuntimeConfig(production, { MOMO_UI_MODE: 'full' }).uiMode, 'full');
  assert.equal(resolveRuntimeConfig(settings({ VERCEL: '1' })).uiMode, 'ai-social');
});

test('runtime configuration rejects missing, malformed, redirected or insecure URL configuration', () => {
  assert.throws(() => resolveRuntimeConfig({}), /required/);
  for (const value of ['http://erp.example.invalid', URL + '/rest/v1', URL + '?key=unsafe', URL + '#fragment',
    'https://user:password@example.invalid', ' ' + URL, 'javascript:alert(1)', 'not-a-url']) {
    assert.throws(() => resolveRuntimeConfig(settings({ VITE_SUPABASE_URL: value })), /HTTPS origin/);
  }
});

test('server-side secrets and foreign-project legacy keys cannot be emitted to the browser', () => {
  for (const value of ['sb_secret_fixture_do_not_expose', legacy({ role: 'service_role' }), legacy({ role: 'authenticated' }),
    legacy({ ref: 'differentprojectrefxx' }), 'placeholder', KEY + '\n']) {
    assert.throws(() => resolveRuntimeConfig(settings({ VITE_SUPABASE_PUBLISHABLE_KEY: value })), /key|secrets|project/);
  }
});

test('explicit expected project binding prevents deploying a valid public key to the wrong project', () => {
  assert.equal(resolveRuntimeConfig(settings({ MOMO_EXPECTED_SUPABASE_PROJECT_REF: REF })).url, URL);
  assert.throws(() => resolveRuntimeConfig(settings({ MOMO_EXPECTED_SUPABASE_PROJECT_REF: 'differentprojectrefxx' })), /expected project/);
  assert.throws(() => resolveRuntimeConfig(settings({ MOMO_EXPECTED_SUPABASE_PROJECT_REF: 'not a ref' })), /expected project/);
});

test('dotenv parser strips paired quotes and ignores comments without reading server configuration', () => {
  assert.deepEqual(parseLocalEnvironment('# comment\nVITE_SUPABASE_URL="https://sample.example.invalid"\nVITE_SUPABASE_ANON_KEY=\'public\'\nINVALID LINE'),
    { VITE_SUPABASE_URL: 'https://sample.example.invalid', VITE_SUPABASE_ANON_KEY: 'public' });
});

test('build emits only validated public fields from an isolated synthetic local file', t => {
  const directory = mkdtempSync(join(tmpdir(), 'momo-runtime-config-'));
  t.after(() => {
    assert.equal(dirname(directory), resolve(tmpdir())); assert.ok(basename(directory).startsWith('momo-runtime-config-'));
    rmSync(directory, { recursive: true, force: true });
  });
  mkdirSync(join(directory, 'dist'));
  writeFileSync(join(directory, '.env.local'), `NEXT_PUBLIC_SUPABASE_URL=${URL}\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${legacy()}\nSUPABASE_SERVICE_ROLE_KEY=fixture_private_do_not_expose`);
  const config = buildRuntimeConfig({ rootDirectory: directory, env: {} });
  const output = readFileSync(join(directory, 'dist/runtime-config.js'), 'utf8');
  assert.ok(!output.includes('fixture_private_do_not_expose'));
  const sandbox = { window: {} }; runInNewContext(output, sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.window.__NEXERP_CONFIG__)), config);
});

test('source Auth redirect allowlist admits the exact frontend recovery URL while global signup stays disabled', () => {
  const config = readFileSync(new globalThis.URL('../supabase/config.toml', import.meta.url), 'utf8');
  const auth = config.match(/^\[auth\]\s*([\s\S]*?)(?=^\[|$(?![\s\S]))/mu)?.[1];
  assert.ok(auth, 'source auth configuration exists');
  const siteUrl = auth.match(/^site_url\s*=\s*"([^"]+)"/mu)?.[1];
  const redirectArray = auth.match(/^additional_redirect_urls\s*=\s*(\[[\s\S]*?\])/mu)?.[1];
  const allowed = JSON.parse(redirectArray);
  for (const origin of [siteUrl, 'http://localhost:4173']) {
    const target = new globalThis.URL('/', origin); target.searchParams.set('reset', '1');
    assert.ok(allowed.includes(target.href), 'auth.js recovery target must be explicitly allowlisted');
  }
  assert.match(auth, /^enable_signup\s*=\s*false\s*$/mu);
  for (const value of allowed) {
    const target = new globalThis.URL(value);
    assert.ok(!value.includes('*') && !target.username && !target.password);
    assert.ok(target.origin === siteUrl || target.origin === 'http://localhost:4173');
  }
});


test('Phase9 review adapter is bound to approved projects and supports full ERP without enabling send',()=>{
  for(const ref of ['mmvmvweitrhlgqtjadaz','lxjkkqypiwnnrjmnpick']){
    const config=resolveRuntimeConfig(settings({VITE_SUPABASE_URL:'https://'+ref+'.supabase.co'}));
    assert.equal(config.phase9Messaging,true);assert.equal(config.uiMode,'ai-social');
    assert.equal(Object.hasOwn(config,'send'),false);
    const rollback=resolveRuntimeConfig(settings({VITE_SUPABASE_URL:'https://'+ref+'.supabase.co',MOMO_UI_MODE:'full'}));
    assert.equal(Object.hasOwn(rollback,'phase9Messaging'),false);
    const combined=resolveRuntimeConfig(settings({VITE_SUPABASE_URL:'https://'+ref+'.supabase.co',MOMO_UI_MODE:'full',MOMO_PHASE9_MESSAGING_ENABLED:'true'}));
    assert.equal(combined.uiMode,'full');assert.equal(combined.phase9Messaging,true);assert.equal(Object.hasOwn(combined,'send'),false);
    const legacy=resolveRuntimeConfig(settings({VITE_SUPABASE_URL:'https://'+ref+'.supabase.co',MOMO_PHASE9_MESSAGING_ENABLED:'false'}));
    assert.equal(Object.hasOwn(legacy,'phase9Messaging'),false);
  }
  assert.throws(()=>resolveRuntimeConfig(settings({MOMO_PHASE9_MESSAGING_ENABLED:'true'})),/approved Supabase/);
  assert.throws(()=>resolveRuntimeConfig(settings({MOMO_PHASE9_MESSAGING_ENABLED:'yes'})),/true or false/);
});
