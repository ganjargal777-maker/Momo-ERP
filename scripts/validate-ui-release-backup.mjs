// Read-only production FRONTEND snapshot and isolated restore validation.
// Does not back up PostgreSQL/Auth, read private exports, or mutate a remote.
// Run explicitly: --execute --expected-baseline <full SHA>
// Optional: --previous-origin <immutable URL> --previous-deployment-id <ID>
// Use --expected-ui-mode full only for an explicitly reviewed full/Phase9 baseline.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const ORIGIN = 'https://erp.momoshop.mn';
const REF = 'lxjkkqypiwnnrjmnpick';
const PUBLIC_FILES = Object.freeze(['index.html', 'about.html', 'styles.css', 'app.js', 'auth.js', 'navigation-policy.js',
  'core-service.js', 'core-ui.js', 'social-service.js', 'social.js', 'favicon.svg', 'runtime-config.js']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function assert(condition, message) { if (!condition) throw new Error(message); }
function git(...args) { return execFileSync('git', args, { cwd: ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }); }
function inside(root, file) {
  const target = resolve(root, file), child = relative(root, target);
  assert(child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep), 'Local snapshot path escaped its owned directory.');
  return target;
}

function validateExpectedUiMode(expectedUiMode) {
  assert(['ai-social', 'full'].includes(expectedUiMode), 'Expected UI mode must be ai-social or full.');
  return expectedUiMode;
}

export function validateBackupOptions({expectedBaseline, previousDeploymentOrigin, previousDeploymentId, expectedUiMode = 'ai-social'} = {}) {
  assert(typeof expectedBaseline === 'string' && /^[a-f0-9]{40}$/u.test(expectedBaseline), 'An explicit full expected baseline SHA is required.');
  validateExpectedUiMode(expectedUiMode);
  assert(Boolean(previousDeploymentOrigin) === Boolean(previousDeploymentId), 'Previous deployment origin and ID must be provided together.');
  if (previousDeploymentOrigin) {
    let url;
    try { url = new URL(previousDeploymentOrigin); } catch { throw new Error('Previous deployment must be a canonical immutable momoshop Vercel origin.'); }
    assert(url.protocol === 'https:' && /^momo-[a-z0-9]{9}-momoshop1\.vercel\.app$/u.test(url.hostname) &&
      !url.username && !url.password && !url.port && url.pathname === '/' && !url.search && !url.hash &&
      previousDeploymentOrigin === url.origin, 'Previous deployment must be a canonical immutable momoshop Vercel origin.');
    assert(typeof previousDeploymentId === 'string' && /^[A-Za-z0-9]{20,64}$/u.test(previousDeploymentId), 'Previous deployment ID is invalid.');
  }
  return {expectedBaseline, previousDeploymentOrigin:previousDeploymentOrigin || null, previousDeploymentId:previousDeploymentId || null, expectedUiMode};
}

export function validateRuntime(bytes, {expectedUiMode = 'ai-social'} = {}) {
  validateExpectedUiMode(expectedUiMode);
  const assignment = /^window\.__NEXERP_CONFIG__\s*=\s*(\{[\s\S]*\});?\s*$/u.exec(bytes.toString('utf8').trim());
  assert(assignment, 'Production runtime config is not the expected public JSON assignment.');
  const config = JSON.parse(assignment[1]);
  assert(config && !Array.isArray(config) && JSON.stringify(Object.keys(config).sort()) ===
    JSON.stringify(['phase9Messaging', 'publishableKey', 'uiMode', 'url']), 'Runtime contains unexpected or missing public fields.');
  assert(config.url === `https://${REF}.supabase.co`, 'Production runtime project binding does not match the reviewed target.');
  assert(typeof config.publishableKey === 'string' && /^sb_publishable_[A-Za-z0-9_-]{8,512}$/u.test(config.publishableKey), 'Runtime must contain only the expected public publishable key.');
  assert(config.uiMode === expectedUiMode && typeof config.phase9Messaging === 'boolean', 'Runtime must match the explicitly expected UI review mode.');
  assert(expectedUiMode !== 'full' || config.phase9Messaging === true, 'Full UI backup requires Phase9 review with sending disabled.');
  return {projectRef:REF, uiMode:config.uiMode, phase9Messaging:config.phase9Messaging};
}

export async function validateUiReleaseBackup({execute = false, expectedBaseline, previousDeploymentOrigin, previousDeploymentId, expectedUiMode = 'ai-social'} = {}) {
  if (execute !== true) return {status:'SKIPPED', reason:'explicit_execution_required', networkRequests:0, filesWritten:0, productionWrites:0};
  const options = validateBackupOptions({expectedBaseline, previousDeploymentOrigin, previousDeploymentId, expectedUiMode});
  const startedAt = new Date().toISOString(), runId = randomUUID();
  const snapshotParent = resolve(ROOT, '..', 'production-ui-backup-20261202');
  assert(dirname(snapshotParent) === resolve(ROOT, '..'), 'Snapshot parent must stay outside the source repository.');
  const snapshot = inside(snapshotParent, runId), reportFile = join(ROOT, 'docs/evidence/20261202-ui-backup.json');
  const report = {schemaVersion:2, scope:'frontend-only', databaseBackup:false, authBackup:false,
    productionWrites:0, authMutations:0, startedAt, baselineCommit:options.expectedBaseline, expectedUiMode:options.expectedUiMode,
    productionOrigin:ORIGIN, previousDeploymentOrigin:options.previousDeploymentOrigin,
    previousDeploymentId:options.previousDeploymentId, projectRef:REF, checks:[], networkRequests:0, status:'FAIL'};
  let restore;
  const check = (name, details = {}) => report.checks.push({name, status:'PASS', ...details});
  const download = async (origin, file, {allowProtected = false} = {}) => {
    const target = new URL(file === 'index.html' ? '/' : '/' + file, origin);
    report.networkRequests++;
    const response = await fetch(target, {redirect:'manual', signal:AbortSignal.timeout(30000), headers:{'Cache-Control':'no-cache'}});
    if (allowProtected && [302, 401, 403].includes(response.status)) return null;
    assert(response.status === 200, `Public frontend HTTP check failed: ${file} (${response.status}).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert(bytes.length > 0 && bytes.length < 4 * 1024 * 1024, `Public frontend file size is invalid: ${file}.`);
    return bytes;
  };
  try {
    const baseline = options.expectedBaseline;
    assert(git('rev-parse', '--verify', baseline + '^{commit}').toString('utf8').trim() === baseline, 'Reviewed baseline commit is unavailable.');
    const buildSource = git('show', baseline + ':scripts/build-deployment.mjs').toString('utf8');
    const declaration = /PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(buildSource);
    assert(declaration, 'Reviewed baseline frontend allowlist is unavailable.');
    const baselineFiles = [...declaration[1].matchAll(/'([^']+)'/gu)].map(match => match[1]);
    assert(JSON.stringify(baselineFiles) === JSON.stringify(PUBLIC_FILES), 'Reviewed baseline frontend allowlist changed.');
    const assets = git('ls-tree', '-r', '--name-only', baseline, '--', 'dist/assets').toString('utf8').trim().split(/\r?\n/u).filter(Boolean).map(file => file.slice(5));
    assert(assets.length > 0 && assets.every(file => /^assets\/[A-Za-z0-9_.\/-]+$/u.test(file) && !file.split('/').includes('..')), 'Reviewed asset paths are invalid.');
    const files = [...PUBLIC_FILES, ...assets];
    assert(new Set(files).size === files.length && files.length < 100, 'Reviewed public file set is invalid.');
    check('baseline_public_allowlist', {files:files.length, excludedLegacyCatalogs:true});
    mkdirSync(snapshotParent, {recursive:true}); assert(!existsSync(snapshot), 'Snapshot directory already exists.'); mkdirSync(snapshot);
    writeFileSync(join(snapshot, '.momo-ui-backup-owner.json'), JSON.stringify({runId, baselineCommit:baseline, scope:'frontend-only'}, null, 2), {flag:'wx'});
    const entries = [];
    for (const file of files) {
      // No credentials, customer exports, forms, or database requests are used.
      const production = await download(ORIGIN, file);
      if (file === 'runtime-config.js') report.runtime = validateRuntime(production, options);
      else assert(sha256(production) === sha256(git('show', baseline + ':dist/' + file)), `Production changed from the reviewed baseline: ${file}.`);
      const destination = inside(snapshot, file); mkdirSync(dirname(destination), {recursive:true});
      writeFileSync(destination, production, {flag:'wx'}); entries.push({file, bytes:production.length, sha256:sha256(production)});
    }
    check('production_static_snapshot_matches_baseline', {files:entries.length, runtimeProjectBinding:REF});
    const manifest = {schema:2, scope:'frontend-only', runId, baselineCommit:baseline, expectedUiMode:options.expectedUiMode, origin:ORIGIN,
      previousDeployment:{id:options.previousDeploymentId, origin:options.previousDeploymentOrigin}, files:entries};
    writeFileSync(join(snapshot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag:'wx'});
    restore = mkdtempSync(join(tmpdir(), 'momo-ui-restore-'));
    writeFileSync(join(restore, '.momo-ui-restore-owner'), runId, {flag:'wx'});
    for (const entry of entries) {
      const original = inside(snapshot, entry.file), destination = inside(restore, entry.file);
      assert(sha256(readFileSync(original)) === entry.sha256, `Backup integrity failed: ${entry.file}.`);
      mkdirSync(dirname(destination), {recursive:true}); cpSync(original, destination, {errorOnExist:true, force:false});
      const restored = readFileSync(destination);
      assert(restored.length === entry.bytes && sha256(restored) === entry.sha256, `Isolated restore integrity failed: ${entry.file}.`);
    }
    check('isolated_frontend_restore_matches_manifest', {files:entries.length});
    validateRuntime(readFileSync(join(restore, 'runtime-config.js')), options); check('restored_runtime_stays_bound_to_reviewed_project');
    report.snapshotDirectory = snapshot; report.manifestSha256 = sha256(readFileSync(join(snapshot, 'manifest.json')));
    report.frontendBackupRestore = 'PASS';
    if (!options.previousDeploymentOrigin) {
      report.checks.push({name:'immutable_previous_deployment_matches_snapshot', status:'BLOCKED', reason:'Fresh immutable deployment origin/ID were not provided. Retained public snapshot and isolated restore are verified independently.'});
      report.status = 'BLOCKED';
    } else {
      let protectedDeployment = false;
      for (const entry of entries) {
        const previous = await download(options.previousDeploymentOrigin, entry.file, {allowProtected:true});
        if (previous === null) {protectedDeployment = true; break;}
        assert(sha256(previous) === entry.sha256, `Immutable rollback deployment does not match production: ${entry.file}.`);
      }
      if (protectedDeployment) {
        report.checks.push({name:'immutable_previous_deployment_matches_snapshot', status:'BLOCKED', reason:'Immutable deployment is access-protected. Verify it through normal authorized Vercel access; no protection was bypassed.'});
        report.status = 'BLOCKED';
      } else {check('immutable_previous_deployment_matches_snapshot', {files:entries.length}); report.status = 'PASS';}
    }
  } catch (error) {
    report.checks.push({name:'frontend_backup_validation', status:'FAIL', error:error.message});
  } finally {
    if (restore && existsSync(restore)) {
      const target = resolve(restore);
      assert(dirname(target) === resolve(tmpdir()) && basename(target).startsWith('momo-ui-restore-') &&
        readFileSync(join(target, '.momo-ui-restore-owner'), 'utf8') === runId, 'Refusing cleanup of an unowned restore directory.');
      rmSync(target, {recursive:true, force:false}); check('owned_isolated_restore_cleanup');
    }
    report.finishedAt = new Date().toISOString(); mkdirSync(dirname(reportFile), {recursive:true});
    writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

export function parseArguments(args) {
  const options = {execute:false, expectedBaseline:process.env.MOMO_UI_BACKUP_EXPECTED_BASELINE,
    previousDeploymentOrigin:process.env.MOMO_UI_BACKUP_PREVIOUS_ORIGIN, previousDeploymentId:process.env.MOMO_UI_BACKUP_PREVIOUS_DEPLOYMENT_ID,
    expectedUiMode:'ai-social'};
  const names = {'--expected-baseline':'expectedBaseline', '--previous-origin':'previousDeploymentOrigin', '--previous-deployment-id':'previousDeploymentId', '--expected-ui-mode':'expectedUiMode'};
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].split(/=(.*)/su, 2);
    assert(!seen.has(flag), 'Duplicate backup option.'); seen.add(flag);
    if (flag === '--execute') {assert(inline === undefined, 'Execute does not accept a value.'); options.execute = true; continue;}
    assert(names[flag], 'Unknown backup option.'); const value = inline ?? args[++i];
    assert(typeof value === 'string' && value && !value.startsWith('--'), 'Backup option value is missing.'); options[names[flag]] = value;
  }
  return options;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const report = await validateUiReleaseBackup(parseArguments(process.argv.slice(2))); console.log(JSON.stringify(report, null, 2));
    if (!['PASS','SKIPPED'].includes(report.status)) process.exitCode = 1;
  } catch (error) {console.error(error.message); process.exitCode = 1;}
}
