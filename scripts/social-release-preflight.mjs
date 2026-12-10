// Read-only production public-frontend snapshot for the Social release.
// Database/Auth backups and migration/RBAC acceptance are separate release gates.
// No environment files, credentials, business rows or production writes are used.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { pathToFileURL } from 'node:url';
import { validateRuntime } from './validate-ui-release-backup.mjs';

const ROOT = resolve(import.meta.dirname, '..');
export const REVIEWED_BASELINE = 'cf79e1b74562d8297db2bd0350631e4bc4ab7835';
const ORIGIN = 'https://erp.momoshop.mn';
const RUNTIME_SHA256 = 'c2b011a966232e3a944a42c58726e3dd45e8f2a8b8eee3660e222b74c8460f41';
const FILES = Object.freeze(['index.html', 'about.html', 'styles.css', 'app.js', 'auth.js', 'navigation-policy.js',
  'core-service.js', 'core-ui.js', 'settings-ui.js', 'social-service.js', 'social.js', 'report-model.js', 'report-service.js',
  'report-ui.js', 'reports.css', 'boost-model.js', 'boost-service.js', 'boost-ui.js', 'boost.css',
  'favicon.svg', 'runtime-config.js', 'assets/momo-shop-logo.png']);
const sha = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
const json = value => JSON.stringify(value, null, 2) + '\n';

function inside(root, file) {
  const target = resolve(root, file), child = relative(root, target);
  assert(child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep), 'Snapshot path escaped its owned directory.');
  return target;
}

function protectDirectory(directory) {
  if (process.platform !== 'win32') return;
  execFileSync('icacls.exe', [directory, '/inheritance:r', '/grant:r', userInfo().username + ':(OI)(CI)F'],
    { windowsHide: true, stdio: 'ignore', timeout: 10000 });
  const script = "$ErrorActionPreference='Stop';$a=Get-Acl -LiteralPath $env:MOMO_SOCIAL_UI_ACL_TARGET;" +
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;" +
    "$owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;" +
    "$other=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -ne $sid });" +
    "if($owner -ne $sid -or $other.Count -ne 0){exit 19}";
  const env = { ...process.env, MOMO_SOCIAL_UI_ACL_TARGET: directory };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env, windowsHide: true, stdio: 'ignore', timeout: 10000 });
}

export function validateOptions(options = {}) {
  assert.equal(options.expectedBaseline, REVIEWED_BASELINE, 'Expected baseline must be the reviewed complete production commit SHA.');
  if (options.releaseBuild !== undefined) assert(isAbsolute(options.releaseBuild), 'Release build must be an absolute path.');
  return options;
}

export async function socialReleasePreflight(options = {}) {
  if (options.execute !== true) return { status: 'SKIPPED', reason: 'explicit_execution_required', networkRequests: 0, filesWritten: 0, productionWrites: 0 };
  validateOptions(options);
  const report = { schemaVersion: 1, checkedAtUtc: new Date().toISOString(), status: 'FAIL',
    scope: 'read-only-current-production-public-frontend-baseline-and-isolated-restore',
    baselineCommit: REVIEWED_BASELINE, productionOrigin: ORIGIN, networkRequests: 0,
    rollbackDeployment: { githubDeploymentId: 8436658774, vercelDeploymentId: 'BSjUjAh1jazdq8uoyHLNsbpUoEKQ',
      commit: REVIEWED_BASELINE, immutableOrigin: 'https://momo-e7mpua38x-momoshop1.vercel.app',
      recordedStatus: 'success', identitySource: 'GitHub Production deployment and Vercel commit status',
      unauthenticatedImmutableHttp: 302, protectionBypassed: false, productionRollbackExecuted: false },
    productionWrites: 0, authMutations: 0, databaseBackup: false, credentialsRead: false,
    productionRolloutReady: false,
    futureDatabaseBackup: { requiredPrivateSchema: 'momo_employee_private', requiredTables: ['memberships', 'records', 'audit'],
      requiredOwnerTable: 'momo_reports_private.settings_owners',
      requiredPublicTables: ['roles', 'role_permissions', 'user_roles', 'role_permission_scopes'],
      containsPrivatePayroll: true, manifestCoverageGate: 'scripts/validate-social-backup-manifest.mjs --phase postdeploy',
      restoreRequirement: 'A private-schema-aware full application/Auth restore, row retention, RBAC and rollback validation is required; the legacy generic restore script alone is insufficient.' },
    checks: [], files: [] };
  try {
    assert.equal(git('rev-parse', '--verify', REVIEWED_BASELINE + '^{commit}').toString('utf8').trim(), REVIEWED_BASELINE);
    const allowlistSource = git('show', REVIEWED_BASELINE + ':scripts/build-deployment.mjs').toString('utf8');
    const list = /PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(allowlistSource);
    assert(list, 'Reviewed baseline public allowlist is unavailable.');
    const allowed = [...list[1].matchAll(/'([^']+)'/gu)].map(match => match[1]);
    assert.deepEqual(allowed, FILES.filter(file => !file.startsWith('assets/')), 'Reviewed public allowlist drifted.');
    assert.equal(git('ls-tree', '-r', '--name-only', REVIEWED_BASELINE, '--', 'dist/assets').toString('utf8').trim(), 'dist/assets/momo-shop-logo.png');
    const root = mkdtempSync(join(tmpdir(), 'MomoERP-social-ui-baseline-'));
    assert.equal(dirname(root), resolve(tmpdir()));
    assert(basename(root).startsWith('MomoERP-social-ui-baseline-'));
    protectDirectory(root);
    const snapshot = join(root, 'public'), restored = join(root, 'restored');
    mkdirSync(snapshot, { mode: 0o700 }); mkdirSync(restored, { mode: 0o700 });
    writeFileSync(join(root, '.social-ui-backup-owner.json'), json({ runId: randomUUID(), scope: report.scope }), { flag: 'wx', mode: 0o600 });
    for (const file of FILES) {
      report.networkRequests++;
      const response = await fetch(ORIGIN + '/' + file, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) });
      assert.equal(response.status, 200, 'Production public asset unavailable: ' + file);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert(bytes.length > 0 && bytes.length < 5 * 1024 * 1024, 'Invalid public asset size: ' + file);
      const actual = sha(bytes), expected = file === 'runtime-config.js' ? RUNTIME_SHA256 : sha(git('show', REVIEWED_BASELINE + ':dist/' + file));
      assert.equal(actual, expected, 'Production baseline drift: ' + file);
      if (file === 'runtime-config.js') report.runtime = validateRuntime(bytes, { expectedUiMode: 'ai-social' });
      const target = inside(snapshot, file); mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
      report.files.push({ file, bytes: bytes.length, sha256: actual });
    }
    report.checks.push({ name: 'allCurrentProductionAssetsMatchReviewedBaseline', status: 'PASS', files: FILES.length });
    const manifest = { schemaVersion: 1, baselineCommit: REVIEWED_BASELINE, origin: ORIGIN, files: report.files };
    writeFileSync(join(root, 'manifest.json'), json(manifest), { flag: 'wx', mode: 0o600 });
    for (const entry of report.files) {
      const original = inside(snapshot, entry.file), target = inside(restored, entry.file);
      assert.equal(sha(readFileSync(original)), entry.sha256, 'Backup integrity mismatch: ' + entry.file);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); copyFileSync(original, target);
      assert.equal(sha(readFileSync(target)), entry.sha256, 'Restored bytes mismatch: ' + entry.file);
    }
    validateRuntime(readFileSync(join(restored, 'runtime-config.js')), { expectedUiMode: 'ai-social' });
    report.checks.push({ name: 'ownerOnlyPublicSnapshotAndIsolatedRestore', status: 'PASS', files: FILES.length });
    report.snapshotDirectory = snapshot; report.restoreDirectory = restored;
    report.manifestPath = join(root, 'manifest.json'); report.manifestSha256 = sha(readFileSync(report.manifestPath));
    report.runtimeSha256 = RUNTIME_SHA256;
    if (options.releaseBuild) {
      assert.equal(sha(readFileSync(join(options.releaseBuild, 'runtime-config.js'))), RUNTIME_SHA256, 'Release runtime changed from current production.');
      report.checks.push({ name: 'releaseBuildPreservesExactCurrentRuntime', status: 'PASS' });
    } else report.checks.push({ name: 'releaseBuildPreservesExactCurrentRuntime', status: 'SKIPPED', reason: 'Provide --release-build after the curated production build.' });
    report.status = 'PASS';
    report.remainingGates = ['Social migration full backup restore/RLS/role acceptance and rollback',
      'Curated Social browser acceptance and runtime verification', 'Current immutable deployment identity and rollback availability',
      'Final baseline drift check immediately before the authorized rollout'];
  } catch (error) {
    report.error = String(error.message).slice(0, 500);
  }
  report.finishedAtUtc = new Date().toISOString();
  const evidence = join(ROOT, 'docs/evidence/social-release-baseline.json');
  mkdirSync(dirname(evidence), { recursive: true }); writeFileSync(evidence, json(report));
  return report;
}

export function parseArguments(args) {
  const options = {}, seen = new Set();
  const names = { '--expected-baseline': 'expectedBaseline', '--release-build': 'releaseBuild' };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]; assert(!seen.has(flag), 'Duplicate preflight option.'); seen.add(flag);
    if (flag === '--execute') { options.execute = true; continue; }
    assert(Object.hasOwn(names, flag), 'Unknown preflight option.');
    const value = args[++index]; assert(typeof value === 'string' && value && !value.startsWith('--'), 'Missing preflight option value.');
    options[names[flag]] = value;
  }
  return options;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await socialReleasePreflight(parseArguments(process.argv.slice(2)));
    console.log(json(result)); if (!['PASS', 'SKIPPED'].includes(result.status)) process.exitCode = 1;
  } catch (error) { console.error(String(error.message).slice(0, 500)); process.exitCode = 1; }
}
