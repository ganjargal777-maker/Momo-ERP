// Read-only production frontend snapshot and isolated restore validation.
// This deliberately does NOT back up PostgreSQL, Auth, credentials or data.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const BASELINE = '9893185b8cc9563d34b24af220dad4933cc2069c';
const ORIGIN = 'https://erp.momoshop.mn';
const PREVIOUS = 'https://momo-15urd9pjl-momoshop1.vercel.app';
const PREVIOUS_ID = 'JujZefmHFdnVdhcPkpsoRD2vebiQ';
const REF = 'lxjkkqypiwnnrjmnpick';
const PUBLIC_FILES = ['index.html', 'styles.css', 'app.js', 'auth.js', 'core-service.js',
  'core-ui.js', 'social-service.js', 'social.js', 'favicon.svg', 'runtime-config.js'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function assert(condition, message) { if (!condition) throw new Error(message); }
function git(...args) { return execFileSync('git', args, { cwd: ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }); }
function inside(root, file) {
  const target = resolve(root, file), child = relative(root, target);
  assert(child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep), 'Local snapshot path escaped its owned directory.');
  return target;
}
async function download(origin, file, { allowProtected = false } = {}) {
  const target = new URL(file === 'index.html' ? '/' : '/' + file, origin);
  const response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { 'Cache-Control': 'no-cache' } });
  if (allowProtected && [302, 401, 403].includes(response.status)) return null;
  assert(response.status === 200, `Public frontend HTTP check failed: ${file} (${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert(bytes.length > 0 && bytes.length < 4 * 1024 * 1024, `Public frontend file size is invalid: ${file}.`);
  return bytes;
}
function validateRuntime(bytes) {
  const assignment = /^window\.__NEXERP_CONFIG__\s*=\s*(\{[\s\S]*\});?\s*$/u.exec(bytes.toString('utf8').trim());
  assert(assignment, 'Production runtime config is not the expected public JSON assignment.');
  const config = JSON.parse(assignment[1]);
  assert(JSON.stringify(Object.keys(config).sort()) === JSON.stringify(['publishableKey', 'url']), 'Production runtime config changed from the reviewed baseline fields.');
  assert(config.url === `https://${REF}.supabase.co`, 'Production runtime project binding does not match the reviewed target.');
  assert(typeof config.publishableKey === 'string' && /^sb_publishable_[A-Za-z0-9_-]{8,512}$/u.test(config.publishableKey), 'Runtime must contain only the expected public publishable key.');
}

export async function validateUiReleaseBackup() {
  const startedAt = new Date().toISOString(), runId = randomUUID();
  const snapshotParent = resolve(ROOT, '..', 'production-ui-backup');
  assert(dirname(snapshotParent) === resolve(ROOT, '..'), 'Snapshot parent must stay outside the source repository.');
  const snapshot = inside(snapshotParent, runId), reportFile = join(ROOT, 'docs/evidence/two-module-ui-backup.json');
  const report = { scope: 'frontend-only', databaseBackup: false, authBackup: false, startedAt,
    baselineCommit: BASELINE, productionOrigin: ORIGIN, previousDeploymentOrigin: PREVIOUS,
    previousDeploymentId: PREVIOUS_ID, projectRef: REF, checks: [], status: 'FAIL' };
  let restore;
  const check = (name, details = {}) => report.checks.push({ name, status: 'PASS', ...details });
  try {
    assert(git('rev-parse', '--verify', BASELINE + '^{commit}').toString('utf8').trim() === BASELINE, 'Reviewed baseline commit is unavailable.');
    const buildSource = git('show', BASELINE + ':scripts/build-deployment.mjs').toString('utf8');
    const declaration = /PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(buildSource);
    assert(declaration, 'Reviewed baseline frontend allowlist is unavailable.');
    const baselineFiles = [...declaration[1].matchAll(/'([^']+)'/gu)].map(match => match[1]);
    assert(JSON.stringify(baselineFiles) === JSON.stringify(PUBLIC_FILES), 'Reviewed baseline frontend allowlist changed.');
    const assets = git('ls-tree', '-r', '--name-only', BASELINE, '--', 'dist/assets').toString('utf8').trim().split(/\r?\n/u).filter(Boolean).map(file => file.slice(5));
    assert(assets.length > 0 && assets.every(file => /^assets\/[A-Za-z0-9_.\/-]+$/u.test(file) && !file.split('/').includes('..')), 'Reviewed asset paths are invalid.');
    const files = [...PUBLIC_FILES, ...assets];
    assert(new Set(files).size === files.length && files.length < 100, 'Reviewed public file set is invalid.');
    check('baseline_public_allowlist', { files: files.length, excludedLegacyCatalogs: true });

    mkdirSync(snapshot, { recursive: true });
    writeFileSync(join(snapshot, '.momo-ui-backup-owner.json'), JSON.stringify({ runId, baselineCommit: BASELINE, scope: 'frontend-only' }, null, 2));
    const entries = [];
    for (const file of files) {
      // Fetch only the reviewed static allowlist, without credentials or forms.
      const production = await download(ORIGIN, file);
      if (file === 'runtime-config.js') validateRuntime(production);
      else assert(sha256(production) === sha256(git('show', BASELINE + ':dist/' + file)), `Production changed from the reviewed baseline: ${file}.`);
      const destination = inside(snapshot, file); mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, production, { flag: 'wx' });
      entries.push({ file, bytes: production.length, sha256: sha256(production) });
    }
    check('production_static_snapshot_matches_baseline', { files: entries.length, runtimeProjectBinding: REF });
    const manifest = { schema: 1, scope: 'frontend-only', runId, baselineCommit: BASELINE, origin: ORIGIN,
      previousDeployment: { id: PREVIOUS_ID, origin: PREVIOUS }, files: entries };
    writeFileSync(join(snapshot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });

    restore = mkdtempSync(join(tmpdir(), 'momo-ui-restore-'));
    writeFileSync(join(restore, '.momo-ui-restore-owner'), runId, { flag: 'wx' });
    for (const entry of manifest.files) {
      const original = inside(snapshot, entry.file), destination = inside(restore, entry.file);
      assert(sha256(readFileSync(original)) === entry.sha256, `Backup integrity failed: ${entry.file}.`);
      mkdirSync(dirname(destination), { recursive: true }); cpSync(original, destination, { errorOnExist: true, force: false });
      const restored = readFileSync(destination);
      assert(restored.length === entry.bytes && sha256(restored) === entry.sha256, `Isolated restore integrity failed: ${entry.file}.`);
    }
    check('isolated_frontend_restore_matches_manifest', { files: entries.length });
    validateRuntime(readFileSync(join(restore, 'runtime-config.js')));
    check('restored_runtime_stays_bound_to_reviewed_project');
    report.snapshotDirectory = snapshot; report.manifestSha256 = sha256(readFileSync(join(snapshot, 'manifest.json')));
    report.frontendBackupRestore = 'PASS';
    let protectedDeployment = false;
    for (const entry of entries) {
      const previous = await download(PREVIOUS, entry.file, { allowProtected: true });
      if (previous === null) { protectedDeployment = true; break; }
      assert(sha256(previous) === entry.sha256, `Immutable rollback deployment does not match production: ${entry.file}.`);
    }
    if (protectedDeployment) {
      report.checks.push({ name: 'immutable_previous_deployment_matches_snapshot', status: 'BLOCKED',
        reason: 'The immutable deployment is access-protected. Validate through an authorized Vercel session; this script does not bypass deployment protection.' });
      report.status = 'BLOCKED';
    } else {
      check('immutable_previous_deployment_matches_snapshot', { files: entries.length });
      report.status = 'PASS';
    }
  } catch (error) {
    report.checks.push({ name: 'frontend_backup_validation', status: 'FAIL', error: error.message });
  } finally {
    if (restore && existsSync(restore)) {
      // Before recursive cleanup, verify the absolute target and unique owner.
      const target = resolve(restore);
      assert(dirname(target) === resolve(tmpdir()) && basename(target).startsWith('momo-ui-restore-') &&
        readFileSync(join(target, '.momo-ui-restore-owner'), 'utf8') === runId, 'Refusing cleanup of an unowned restore directory.');
      rmSync(target, { recursive: true, force: false });
      check('owned_isolated_restore_cleanup');
    }
    report.finishedAt = new Date().toISOString();
    mkdirSync(dirname(reportFile), { recursive: true }); writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const report = await validateUiReleaseBackup();
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'PASS') process.exitCode = 1;
}
