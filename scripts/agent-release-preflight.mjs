// Read-only frontend backup for the reviewed, no-schema Agent release.
// Never loads .env, exports customer data, contacts Auth, or mutates production.
import http from 'node:http';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

export const REVIEWED_BASELINE = '92f2b97ed2aa9d1aaf67b3cedd5b4a34b03ee30d';
export const PRODUCTION_ORIGIN = 'https://erp.momoshop.mn';
const PROJECT_REF = 'lxjkkqypiwnnrjmnpick';
const ROOT = resolve(import.meta.dirname, '..');
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const expect = (condition, code) => { if (!condition) throw Object.assign(new Error(code), { safeCode: code }); };

function safePath(root, file) {
  expect(typeof file === 'string' && /^[A-Za-z0-9_.\/-]+$/u.test(file) && !file.startsWith('/') &&
    !file.split('/').some(part => !part || part === '.' || part === '..') && !/(?:^|\/)(?:\.env[^/]*|data\.js|products\.json)$/u.test(file), 'unsafe_public_file');
  const path = resolve(root, file), child = relative(root, path);
  expect(child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep), 'path_escaped_snapshot');
  return path;
}

export function parsePublicFiles(buildSource) {
  const declaration = /PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(buildSource);
  expect(declaration, 'baseline_allowlist_missing');
  const files = [...declaration[1].matchAll(/'([^']+)'/gu)].map(match => match[1]);
  expect(files.length > 0 && files.length < 80 && new Set(files).size === files.length && files.includes('index.html') && files.includes('runtime-config.js'), 'baseline_allowlist_invalid');
  for (const file of files) safePath(ROOT, file);
  return files;
}

export function validatePublicRuntime(bytes) {
  expect(bytes.length > 0 && bytes.length <= 16384, 'runtime_size_invalid');
  const match = /^window\.__NEXERP_CONFIG__\s*=\s*(\{[\s\S]*\});?\s*$/u.exec(bytes.toString('utf8').trim());
  expect(match, 'runtime_not_public_json');
  let value;
  try { value = JSON.parse(match[1]); } catch { throw Object.assign(new Error('runtime_not_public_json'), { safeCode: 'runtime_not_public_json' }); }
  expect(value && !Array.isArray(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify(['phase9Messaging', 'publishableKey', 'uiMode', 'url']), 'runtime_fields_not_reviewed');
  expect(value.url === `https://${PROJECT_REF}.supabase.co` && value.uiMode === 'ai-social' && value.phase9Messaging === true, 'runtime_binding_or_review_mode_changed');
  let publicKey = typeof value.publishableKey === 'string' && /^sb_publishable_[A-Za-z0-9_-]{8,512}$/u.test(value.publishableKey);
  if (!publicKey && typeof value.publishableKey === 'string' && value.publishableKey.length < 2048) {
    try {
      const parts = value.publishableKey.split('.'), claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      publicKey = parts.length === 3 && parts.every(part => /^[A-Za-z0-9_-]+$/u.test(part)) && claims.role === 'anon' &&
        claims.iss === 'supabase' && (claims.ref === undefined || claims.ref === PROJECT_REF);
    } catch { publicKey = false; }
  }
  expect(publicKey, 'runtime_private_or_invalid_key');
  // Never return or log the intentionally-public key itself.
  return { projectRef: PROJECT_REF, uiMode: value.uiMode, phase9Messaging: value.phase9Messaging, fieldsReviewed: true };
}

export function loadGitBaseline(rootDirectory, expectedBaseline) {
  expect(typeof expectedBaseline === 'string' && /^[a-f0-9]{40}$/u.test(expectedBaseline), 'exact_baseline_required');
  const git = (...args) => {
    try { return execFileSync('git', args, { cwd: rootDirectory, windowsHide: true, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { throw Object.assign(new Error('baseline_git_read_failed'), { safeCode: 'baseline_git_read_failed' }); }
  };
  expect(git('rev-parse', '--verify', expectedBaseline + '^{commit}').toString('utf8').trim() === expectedBaseline, 'baseline_commit_unavailable');
  const files = parsePublicFiles(git('show', expectedBaseline + ':scripts/build-deployment.mjs').toString('utf8'));
  const assets = git('ls-tree', '-r', '--name-only', expectedBaseline, '--', 'dist/assets').toString('utf8').trim().split(/\r?\n/u).filter(Boolean).map(file => file.slice('dist/'.length));
  expect(assets.length > 0 && assets.every(file => file.startsWith('assets/')), 'baseline_assets_missing');
  const all = [...files, ...assets];
  expect(all.length < 100 && new Set(all).size === all.length, 'baseline_inventory_invalid');
  return all.map(file => {
    safePath(rootDirectory, file);
    const bytes = file === 'runtime-config.js' ? null : git('show', expectedBaseline + ':dist/' + file);
    expect(bytes === null || (bytes.length > 0 && bytes.length <= MAX_FILE_BYTES), 'baseline_file_size_invalid');
    return { file, sha256: bytes === null ? null : sha256(bytes) };
  });
}

async function boundedBytes(response) {
  expect(response.status === 200, 'public_asset_http_failed');
  const length = response.headers?.get?.('content-length');
  if (length && /^\d+$/u.test(length) && Number(length) > MAX_FILE_BYTES) {
    await response.body?.cancel?.(); expect(false, 'public_asset_too_large');
  }
  const reader = response.body?.getReader();
  expect(reader, 'public_asset_body_missing');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_FILE_BYTES) { await reader.cancel(); expect(false, 'public_asset_too_large'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  expect(size > 0, 'public_asset_empty');
  return Buffer.concat(chunks);
}

async function localRestoreSmoke(directory, entries) {
  const files = new Map(entries.map(entry => ['/' + entry.file, entry]));
  files.set('/', files.get('/index.html'));
  const server = http.createServer((req, res) => {
    const entry = files.get(req.url);
    if (req.method !== 'GET' || !entry) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(safePath(directory, entry.file)));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const entry of entries) {
      const response = await fetch(origin + (entry.file === 'index.html' ? '/' : '/' + entry.file), { redirect: 'error', signal: AbortSignal.timeout(5000) });
      expect(sha256(await boundedBytes(response)) === entry.sha256, 'restored_http_hash_mismatch');
    }
    expect((await fetch(origin + '/products.json')).status === 404 && (await fetch(origin + '/.env')).status === 404, 'restored_private_export_exposed');
    return { status: 'PASS', publicFilesVerified: entries.length, privatePathsDenied: true, bind: '127.0.0.1', productionExecution: false };
  } finally { await new Promise((done, reject) => server.close(error => error ? reject(error) : done())); }
}

export async function runAgentReleasePreflight({ execute = false, expectedBaseline, rootDirectory = ROOT, fetchFn = fetch, baselineLoader = loadGitBaseline } = {}) {
  if (execute !== true) return { status: 'SKIPPED', reason: 'explicit_execution_required', productionWrites: 0, networkRequests: 0, filesWritten: 0 };
  expect(expectedBaseline === REVIEWED_BASELINE, 'reviewed_baseline_pin_required');
  const root = resolve(rootDirectory), reportPath = join(root, 'docs', 'evidence', 'agent-release-baseline.json');
  const runId = randomUUID();
  const report = { schemaVersion: 1, scope: 'CURRENT_PRODUCTION_FRONTEND_ONLY_NO_SCHEMA_RELEASE', expectedBaseline,
    origin: PRODUCTION_ORIGIN, projectRef: PROJECT_REF, productionWrites: 0, databaseTouched: false, databaseBackup: false,
    authBackup: false, productionExecution: false, providerRequests: 0, paidRequests: 0, startedAt: new Date().toISOString(),
    runId, networkRequests: 0, filesWritten: 0, checks: [], status: 'FAIL' };
  const check = (name, details = {}) => report.checks.push({ name, status: 'PASS', ...details });
  let restoreDirectory;
  try {
    const baseline = baselineLoader(root, expectedBaseline);
    expect(Array.isArray(baseline) && baseline.length > 1 && baseline.length < 100 && new Set(baseline.map(entry => entry.file)).size === baseline.length &&
      baseline.some(entry => entry.file === 'index.html') && baseline.some(entry => entry.file === 'runtime-config.js'), 'baseline_inventory_invalid');
    for (const entry of baseline) { safePath(root, entry.file); expect(entry.file === 'runtime-config.js' || /^[a-f0-9]{64}$/u.test(entry.sha256), 'baseline_hash_invalid'); }
    check('fixed_git_baseline_inventory_read', { publicFiles: baseline.length, runtimeGenerated: true, legacyExportsExcluded: true });
    const captures = [];
    for (const entry of baseline) {
      const target = new URL(entry.file === 'index.html' ? '/' : '/' + entry.file, PRODUCTION_ORIGIN);
      let bytes;
      report.networkRequests++;
      try {
        const response = await fetchFn(target.href, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { 'Cache-Control': 'no-cache', Accept: '*/*' } });
        bytes = await boundedBytes(response);
      } catch (error) {
        if (error.safeCode) throw error;
        throw Object.assign(new Error('public_asset_fetch_failed'), { safeCode: 'public_asset_fetch_failed' });
      }
      if (entry.file === 'runtime-config.js') report.runtime = validatePublicRuntime(bytes);
      else expect(sha256(bytes) === entry.sha256, 'production_changed_from_reviewed_baseline');
      captures.push({ file: entry.file, bytes, sha256: sha256(bytes) });
    }
    check('fresh_public_files_match_baseline_and_reviewed_runtime', { publicFiles: captures.length });
    const snapshotParent = resolve(root, '..', 'artifacts', 'erp-agent-deploy', 'frontend-backup');
    const snapshot = join(snapshotParent, runId); mkdirSync(snapshot, { recursive: true });
    writeFileSync(join(snapshot, '.agent-backup-owner.json'), JSON.stringify({ runId, scope: 'frontend-only' }) + '\n', { flag: 'wx' });
    const entries = captures.map(({ file, bytes, sha256: hash }) => {
      const target = safePath(snapshot, file); mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' }); report.filesWritten++;
      return { file, bytes: bytes.length, sha256: hash };
    });
    const manifest = { schemaVersion: 1, scope: 'frontend-only', runId, baselineCommit: expectedBaseline, origin: PRODUCTION_ORIGIN,
      createdAt: new Date().toISOString(), runtime: report.runtime, files: entries, databaseBackup: false, authBackup: false };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(snapshot, 'manifest.json'), manifestBytes, { flag: 'wx' });
    const manifestHash = sha256(manifestBytes);
    writeFileSync(join(snapshot, 'manifest.sha256'), manifestHash + '  manifest.json\n', { flag: 'wx' });
    writeFileSync(join(snapshot, 'ROLLBACK.md'), `# Frontend rollback\n\nBaseline: ${expectedBaseline}\nManifest SHA256: ${manifestHash}\n\nThis capture contains only reviewed public assets, including the exact public runtime. Verify every file against manifest.json before use. Rebuild only the listed frontend files in an isolated checkout and deploy through the existing reviewed Vercel/Git integration. Do not publish the entire dist directory or legacy catalog exports. Do not change, drop, restore, or roll back the database, Auth, business rows, migrations, provider configuration or Meta tokens. This artifact contains no database/Auth backup. Verify current baseline and production drift before rollback.\n`, { flag: 'wx' });
    report.snapshotDirectory = snapshot; report.manifestSha256 = manifestHash; report.runtimeSha256 = entries.find(entry => entry.file === 'runtime-config.js').sha256;
    check('new_snapshot_manifest_written_without_overwrite', { publicFiles: entries.length, manifestSha256: manifestHash });
    restoreDirectory = mkdtempSync(join(tmpdir(), 'momo-agent-ui-restore-'));
    writeFileSync(join(restoreDirectory, '.agent-restore-owner'), runId, { flag: 'wx' });
    for (const entry of entries) {
      const bytes = readFileSync(safePath(snapshot, entry.file));
      expect(bytes.length === entry.bytes && sha256(bytes) === entry.sha256, 'captured_file_hash_mismatch');
      const target = safePath(restoreDirectory, entry.file); mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
      expect(sha256(readFileSync(target)) === entry.sha256, 'restored_file_hash_mismatch');
    }
    expect(sha256(readFileSync(join(snapshot, 'manifest.json'))) === manifestHash, 'manifest_changed_during_restore');
    validatePublicRuntime(readFileSync(join(restoreDirectory, 'runtime-config.js')));
    check('isolated_restore_exact_hashes_and_public_runtime_verified', { publicFiles: entries.length });
    report.localHttp = await localRestoreSmoke(restoreDirectory, entries);
    check('isolated_restored_public_files_http_smoke', { publicFiles: entries.length, privatePathsDenied: true });
    report.backupGate = 'PASS_FRONTEND_ONLY'; report.status = 'PASS';
    report.limitations = ['No database schema/config changes are covered or authorized by this frontend-only gate.',
      'This verifies an exact public frontend backup and local static restore, not production Auth/business acceptance or a production rollback.',
      'Release-specific RBAC and browser acceptance must pass separately; any backend/data rollout requires its own fresh backup/restore gate.'];
  } catch (error) {
    report.safeError = typeof error.safeCode === 'string' ? error.safeCode : 'local_frontend_preflight_failed';
    report.backupGate = 'BLOCKED';
  } finally {
    if (restoreDirectory && existsSync(restoreDirectory)) {
      expect(dirname(restoreDirectory) === resolve(tmpdir()) && basename(restoreDirectory).startsWith('momo-agent-ui-restore-') &&
        readFileSync(join(restoreDirectory, '.agent-restore-owner'), 'utf8') === runId, 'refusing_unowned_cleanup');
      rmSync(restoreDirectory, { recursive: true, force: false });
    }
    report.finishedAt = new Date().toISOString(); mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

export function parseAgentPreflightArguments(args) {
  const result = { execute: false }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]; expect(!seen.has(flag), 'duplicate_preflight_option'); seen.add(flag);
    if (flag === '--execute') result.execute = true;
    else if (flag === '--expected-baseline') { result.expectedBaseline = args[++i]; expect(typeof result.expectedBaseline === 'string' && /^[a-f0-9]{40}$/u.test(result.expectedBaseline), 'exact_baseline_required'); }
    else expect(false, 'unknown_preflight_option');
  }
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const report = await runAgentReleasePreflight(parseAgentPreflightArguments(process.argv.slice(2)));
    console.log(JSON.stringify(report, null, 2)); if (!['PASS', 'SKIPPED'].includes(report.status)) process.exitCode = 1;
  } catch (error) { console.error(error.safeCode || 'frontend_preflight_failed'); process.exitCode = 1; }
}
