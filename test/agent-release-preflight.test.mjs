import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { loadGitBaseline, parseAgentPreflightArguments, parsePublicFiles, PRODUCTION_ORIGIN, REVIEWED_BASELINE,
  runAgentReleasePreflight, validatePublicRuntime } from '../scripts/agent-release-preflight.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const runtime = extra => Buffer.from('window.__NEXERP_CONFIG__ = ' + JSON.stringify({
  url: 'https://lxjkkqypiwnnrjmnpick.supabase.co', publishableKey: 'sb_publishable_SYNTHETIC_FIXTURE_123456789',
  uiMode: 'ai-social', phase9Messaging: true, ...extra }) + ';\n');
function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'momo-agent-preflight-test-')), root = join(parent, 'clone'); mkdirSync(root);
  t.after(() => {
    assert.equal(dirname(parent), resolve(tmpdir())); assert.ok(basename(parent).startsWith('momo-agent-preflight-test-'));
    rmSync(parent, { recursive: true, force: true });
  });
  const contents = new Map([['index.html', Buffer.from('<!doctype html><title>Synthetic</title>')],
    ['app.js', Buffer.from('window.syntheticOnly=true;')], ['runtime-config.js', runtime()],
    ['assets/logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]]);
  const baseline = () => [...contents].map(([file, bytes]) => ({ file, sha256: file === 'runtime-config.js' ? null : hash(bytes) }));
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url, options }); const parsed = new URL(url);
    assert.equal(parsed.origin, PRODUCTION_ORIGIN); assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, undefined); assert.equal(parsed.search, '');
    const file = parsed.pathname === '/' ? 'index.html' : parsed.pathname.slice(1);
    return new Response(contents.get(file), { status: 200 });
  };
  return { parent, root, contents, baseline, calls, fetchFn,
    options: { execute: true, expectedBaseline: REVIEWED_BASELINE, rootDirectory: root, baselineLoader: baseline, fetchFn } };
}

test('frontend backup is inert until explicitly executed and requires the full reviewed baseline before network', async () => {
  let requests = 0;
  assert.deepEqual(await runAgentReleasePreflight({ fetchFn: async () => { requests++; } }), {
    status: 'SKIPPED', reason: 'explicit_execution_required', productionWrites: 0, networkRequests: 0, filesWritten: 0 });
  for (const expectedBaseline of ['main', 'HEAD', '92f2b97', 'a'.repeat(40), undefined]) {
    await assert.rejects(runAgentReleasePreflight({ execute: true, expectedBaseline, fetchFn: async () => { requests++; } }), /reviewed_baseline_pin_required/);
  }
  assert.equal(requests, 0);
});

test('baseline public allowlist parsing rejects duplicate, traversal, legacy catalog and missing runtime entries', () => {
  const source = files => 'export const PUBLIC_FILES = Object.freeze([' + files.map(file => "'" + file + "'").join(',') + ']);';
  assert.deepEqual(parsePublicFiles(source(['index.html', 'runtime-config.js', 'agent-ui.js'])), ['index.html', 'runtime-config.js', 'agent-ui.js']);
  for (const files of [['index.html'], ['index.html', 'runtime-config.js', 'index.html'],
    ['index.html', 'runtime-config.js', '../private'], ['index.html', 'runtime-config.js', 'products.json'],
    ['index.html', 'runtime-config.js', 'data.js'], ['index.html', 'runtime-config.js', '.env']]) assert.throws(() => parsePublicFiles(source(files)));
});

test('runtime validation allows only the exact public ERP binding and emits no public key', () => {
  const result = validatePublicRuntime(runtime());
  assert.deepEqual(result, { projectRef: 'lxjkkqypiwnnrjmnpick', uiMode: 'ai-social', phase9Messaging: true, fieldsReviewed: true });
  assert.ok(!JSON.stringify(result).includes('sb_publishable_'));
  for (const extra of [{ token: 'synthetic-secret' }, { url: 'https://other.supabase.co' }, { uiMode: 'full' },
    { phase9Messaging: false }, { publishableKey: 'sb_secret_SYNTHETIC_PRIVATE_123456789' }]) assert.throws(() => validatePublicRuntime(runtime(extra)));
  assert.throws(() => validatePublicRuntime(Buffer.concat([runtime(), Buffer.from('alert(1)')])));
  const serviceClaims = Buffer.from(JSON.stringify({ role: 'service_role', iss: 'supabase', ref: 'lxjkkqypiwnnrjmnpick' })).toString('base64url');
  assert.throws(() => validatePublicRuntime(runtime({ publishableKey: 'eyJhbGciOiJIUzI1NiJ9.' + serviceClaims + '.synthetic_signature' })));
});

test('reviewed Git inventory is independent of the edited working build allowlist and excludes legacy exports', () => {
  const inventory = loadGitBaseline(resolve(import.meta.dirname, '..'), REVIEWED_BASELINE);
  assert.equal(inventory.length, 28);
  assert.ok(inventory.some(entry => entry.file === 'runtime-config.js' && entry.sha256 === null));
  assert.ok(inventory.some(entry => entry.file.startsWith('assets/')));
  assert.ok(!inventory.some(entry => ['products.json', 'data.js', 'agent-ui.js'].includes(entry.file)));
});

test('fresh fixed-origin capture has immutable hashes, exact local HTTP restore and no database or Auth claim', async t => {
  const f = fixture(t), report = await runAgentReleasePreflight(f.options);
  assert.equal(report.status, 'PASS'); assert.equal(report.backupGate, 'PASS_FRONTEND_ONLY');
  assert.equal(report.productionWrites, 0); assert.equal(report.databaseTouched, false); assert.equal(report.databaseBackup, false); assert.equal(report.authBackup, false);
  assert.equal(f.calls.length, 4); assert.equal(report.localHttp.publicFilesVerified, 4); assert.equal(report.localHttp.privatePathsDenied, true);
  assert.equal(report.localHttp.productionExecution, false);
  assert.ok(relative(f.parent, report.snapshotDirectory).startsWith('artifacts'));
  const manifestBytes = readFileSync(join(report.snapshotDirectory, 'manifest.json'));
  assert.equal(hash(manifestBytes), report.manifestSha256);
  assert.ok(!manifestBytes.includes('sb_publishable_'));
  const manifest = JSON.parse(manifestBytes);
  for (const entry of manifest.files) assert.equal(hash(readFileSync(join(report.snapshotDirectory, entry.file))), entry.sha256);
  assert.deepEqual(readFileSync(join(report.snapshotDirectory, 'runtime-config.js')), runtime());
  assert.equal(existsSync(join(report.snapshotDirectory, 'products.json')), false);
  assert.ok(readFileSync(join(report.snapshotDirectory, 'ROLLBACK.md'), 'utf8').includes('Do not change, drop, restore, or roll back the database'));
});

test('public source drift fails before creating a rollback artifact or publishing a misleading PASS', async t => {
  const f = fixture(t), frozen = f.baseline(); f.contents.set('app.js', Buffer.from('changed concurrently'));
  const report = await runAgentReleasePreflight({ ...f.options, baselineLoader: () => frozen });
  assert.equal(report.status, 'FAIL'); assert.equal(report.backupGate, 'BLOCKED'); assert.equal(report.safeError, 'production_changed_from_reviewed_baseline');
  assert.equal(report.filesWritten, 0); assert.equal(report.snapshotDirectory, undefined); assert.equal(report.productionWrites, 0);
});

test('redirects, oversized public responses and transport errors expose only safe failure codes', async t => {
  const f = fixture(t);
  for (const fetchFn of [async () => new Response('', { status: 302, headers: { Location: 'https://other.invalid/' } }),
    async () => new Response('x', { status: 200, headers: { 'Content-Length': String(4 * 1024 * 1024 + 1) } }),
    async () => { throw new Error('synthetic-private-credential-must-never-leak'); }]) {
    const report = await runAgentReleasePreflight({ ...f.options, fetchFn });
    assert.equal(report.status, 'FAIL'); assert.equal(report.filesWritten, 0); assert.equal(report.productionWrites, 0);
    assert.ok(!JSON.stringify(report).includes('synthetic-private-credential'));
  }
});

test('unexpected private runtime fields block capture even when all other live hashes match', async t => {
  const f = fixture(t); f.contents.set('runtime-config.js', runtime({ OPENAI_API_KEY: 'synthetic-must-not-be-persisted' }));
  const report = await runAgentReleasePreflight(f.options);
  assert.equal(report.status, 'FAIL'); assert.equal(report.safeError, 'runtime_fields_not_reviewed');
  assert.equal(report.filesWritten, 0); assert.ok(!JSON.stringify(report).includes('synthetic-must-not-be-persisted'));
});

test('CLI cannot select arbitrary network targets, snapshots, or alternate baseline branches', () => {
  assert.deepEqual(parseAgentPreflightArguments(['--execute', '--expected-baseline', REVIEWED_BASELINE]), { execute: true, expectedBaseline: REVIEWED_BASELINE });
  for (const args of [['--origin', 'https://other.invalid'], ['--snapshot', 'elsewhere'], ['--expected-baseline', 'main'],
    ['--execute', '--execute'], ['--expected-baseline']]) assert.throws(() => parseAgentPreflightArguments(args));
});
