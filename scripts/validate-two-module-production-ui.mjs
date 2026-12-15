// Read-only static production acceptance. Inert unless --execute and the exact
// full reviewed release commit are supplied. No database, Auth session or Meta access.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = resolve(import.meta.dirname, '..');
const ORIGIN = 'https://erp.momoshop.mn';
const REF = 'lxjkkqypiwnnrjmnpick';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
function expect(condition, code) { if (!condition) throw Object.assign(new Error(code), { safeCode: code }); }
export function checkReleasedNavigation(source, mode = 'ai-social') {
  const policyWindow = {};
  runInNewContext(source, { window: policyWindow }, { timeout: 1000 });
  const create = policyWindow.MomoNavigationPolicy?.create;
  expect(typeof create === 'function', 'navigation_policy_missing');
  const policy = create({ mode, can: () => true });
  expect(policy.initial() === 'ai-inbox' && policy.allowed('ai-inbox') && policy.allowed('ai-assistant'), 'inbox_default_invalid');
  const released = ['orders', 'delivery', 'products', 'warehouse', 'finance', 'reports', 'settings', 'boost'];
  expect(released.every(view => policy.allowed(view) && !policy.comingSoon(view) && policy.initial(view) === view), 'authorized_operational_navigation_not_released');
  const suspended = ['dashboard', 'leads', 'customers'];
  expect(suspended.every(view => policy.comingSoon(view) && !policy.allowed(view)), 'unreleased_navigation_not_suspended');
  const employee = create({ mode, can: code => code === 'periodic_reports.view' });
  expect(employee.allowed('reports') && employee.initial('reports') === 'reports', 'employee_report_route_denied');
  expect(released.filter(view => view !== 'reports').every(view => !employee.allowed(view) && employee.initial(view) === 'reports'), 'employee_unheld_route_not_denied');
  const permissions = {orders:'orders.read',delivery:'deliveries.read',products:'products.read',warehouse:'inventory.read',finance:'finance.view'};
  for (const [view,permission] of Object.entries(permissions)) {
    const scoped = create({mode, can: code => code === permission});
    expect(scoped.allowed(view) && scoped.initial(view) === view, 'held_operational_permission_denied_' + view);
    expect(Object.keys(permissions).filter(other => other !== view).every(other => !scoped.allowed(other)), 'operational_permission_cross_grant_' + view);
  }
  expect(!create({mode, can: code => ['reports.view','reports.edit','reports.manage'].includes(code)}).allowed('reports'), 'raw_legacy_grants_open_periodic_reports');
  const denied = create({mode, can: () => false});
  expect(denied.initial() === null && [...released,...suspended,'ai-inbox','ai-assistant','ai-agent'].every(view => !denied.allowed(view)), 'navigation_grants_missing_permission');
  return {releasedViews:released.length,suspendedViews:suspended.length,employeeUnheldRoutesDenied:true,inboxRemainsDefault:true};
}
export function reviewedPublicFiles(source) {
  const declaration = /PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(source);
  expect(declaration, 'reviewed_public_allowlist_missing');
  const publicFiles = [...declaration[1].matchAll(/'([^']+)'/gu)].map(match => match[1]);
  expect(publicFiles.length >= 20 && publicFiles.length <= 100 && new Set(publicFiles).size === publicFiles.length && publicFiles.every(file => /^[a-z][a-z0-9.-]{0,100}\.(?:html|css|js|svg)$/u.test(file) && !file.includes('..')), 'reviewed_public_allowlist_unsafe');
  expect(['index.html','about.html','navigation-policy.js','runtime-config.js','report-export.js','report-statistics.js'].every(file => publicFiles.includes(file)), 'reviewed_public_allowlist_incomplete');
  return publicFiles;
}
function parseRuntime(source) {
  const match = /^window\.__NEXERP_CONFIG__\s*=\s*(\{[\s\S]*\});?\s*$/u.exec(source.trim());
  expect(match, 'runtime_not_public_json');
  const value = JSON.parse(match[1]);
  expect(JSON.stringify(Object.keys(value).sort()) === JSON.stringify(['phase9Messaging', 'publishableKey', 'uiMode', 'url']), 'runtime_unexpected_fields');
  expect(value.url === `https://${REF}.supabase.co` && value.uiMode === 'ai-social' && value.phase9Messaging === true, 'runtime_binding_or_mode_mismatch');
  let publicKey = typeof value.publishableKey === 'string' && /^sb_publishable_[A-Za-z0-9_-]{8,512}$/u.test(value.publishableKey);
  if (!publicKey && typeof value.publishableKey === 'string') {
    try {
      const parts = value.publishableKey.split('.');
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      publicKey = parts.length === 3 && parts.every(part => /^[A-Za-z0-9_-]+$/u.test(part)) && claims.role === 'anon' && claims.ref === REF;
    } catch { /* No private key or malformed token is accepted. */ }
  }
  expect(publicKey, 'runtime_privileged_or_invalid_key');
  return value;
}

export async function runProductionUiChecks({ execute = false, expectedCommit,
  reportPath = join(ROOT, 'docs/evidence/two-module-production-http.json') } = {}) {
  if (!execute) return { status: 'SKIPPED', reason: 'explicit_execution_required', networkRequests: 0, productionWrites: 0 };
  expect(typeof expectedCommit === 'string' && /^[a-f0-9]{40}$/u.test(expectedCommit), 'explicit_full_reviewed_commit_required');
  const APPROVED_MERGE = expectedCommit;
  const report = { schemaVersion: 1, scope: 'READ_ONLY_PRODUCTION_STATIC_FRONTEND', origin: ORIGIN,
    expectedCommit, reviewedTreeCommit: expectedCommit, startedAt: new Date().toISOString(), status: 'FAIL',
    checks: [], files: [], networkRequests: 0, productionWrites: 0, databaseRequests: 0, authSessionWrites: 0, realMetaSends: 0,
    notes: ['Static frontend acceptance only; no production login, business data, SQL, migration or flag mutation.',
      'Policy and no-send checks execute only the downloaded, Git-hash-verified code in an isolated local VM.',
      'Browser E2E and server-side JWT/RLS acceptance are separate evidence, not claimed by this script.'] };
  const check = (name, details = {}) => report.checks.push({ name, status: 'PASS', ...details });
  let publicFiles = [];
  async function read(file) {
    expect(publicFiles.includes(file) || file === 'assets/momo-shop-logo.png', 'route_not_allowlisted');
    report.networkRequests++;
    const response = await fetch(ORIGIN + (file === 'index.html' ? '/' : '/' + file), {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { 'Cache-Control': 'no-cache' }
    });
    expect(response.status === 200, 'http_not_200_' + file.replace(/[^a-z0-9]/giu, '_'));
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.length > 0 && bytes.length <= 4 * 1024 * 1024, 'static_file_size_invalid');
    return bytes;
  }
  try {
    const mergeTree = git('rev-parse', APPROVED_MERGE + '^{tree}').toString('utf8').trim();
    expect(git('rev-parse', '--verify', APPROVED_MERGE + '^{commit}').toString('utf8').trim() === expectedCommit, 'reviewed_source_commit_unavailable');
    check('explicit_reviewed_source_available', { commit: expectedCommit, tree: mergeTree });
    publicFiles = reviewedPublicFiles(git('show', APPROVED_MERGE + ':scripts/build-deployment.mjs').toString('utf8'));
    const assets = git('ls-tree', '-r', '--name-only', APPROVED_MERGE, '--', 'dist/assets').toString('utf8').trim().split(/\r?\n/u).filter(Boolean);
    expect(JSON.stringify(assets) === JSON.stringify(['dist/assets/momo-shop-logo.png']), 'unexpected_public_assets');
    const bodies = new Map();
    for (const file of [...publicFiles, 'assets/momo-shop-logo.png']) {
      const bytes = await read(file); bodies.set(file, bytes);
      const digest = sha256(bytes);
      if (file !== 'runtime-config.js') expect(digest === sha256(git('show', APPROVED_MERGE + ':dist/' + file)), 'static_hash_mismatch_' + file.replace(/[^a-z0-9]/giu, '_'));
      report.files.push({ file, status: 'PASS', bytes: bytes.length, sha256: digest,
        verification: file === 'runtime-config.js' ? 'validated_public_runtime' : 'exact_git_blob' });
    }
    check('all_curated_static_files_match_merged_release', { files: report.files.length, comparedGitBlobs: report.files.length - 1 });
    const config = parseRuntime(bodies.get('runtime-config.js').toString('utf8'));
    check('runtime_public_fields_project_and_review_adapter', { projectRef: REF, uiMode: config.uiMode, phase9Messaging: config.phase9Messaging, secretValuesReported: false });

    const html = bodies.get('index.html').toString('utf8'), about = bodies.get('about.html').toString('utf8'), app = bodies.get('app.js').toString('utf8');
    for (const marker of ['МНИ гэрэлт нар ХХК', '7120593', 'MOMO SHOP', 'Албан ёсны бүртгэлийн хаяг', 'Дэлгүүрийн хаяг']) {
      expect(html.includes(marker) && about.includes(marker), 'public_legal_identity_missing');
    }
    expect(!/runtime-config|supabase|service[_-]?role|access[_-]?token/iu.test(about), 'public_legal_page_exposes_private_runtime');
    check('public_legal_identity_and_address_evidence', { publicAboutPath: '/about.html', runtimeLoadedByAbout: false });
    const legacyViews = ['dashboard', 'leads', 'orders', 'delivery', 'products', 'warehouse', 'finance', 'reports', 'customers', 'settings'];
    expect(legacyViews.every(view => html.includes('data-view="' + view + '"')), 'legacy_menu_code_missing');
    expect(html.includes('id="auth-profile"') && html.includes('id="login-form"') && html.includes('id="reset-password-form"'), 'auth_controls_missing');
    expect(app.includes('Чат шүүх') && app.includes('AI туслах') && app.includes('Тун удахгүй ашиглалтад орно'), 'requested_menu_labels_missing');
    check('permission_bound_released_navigation_and_auth_controls', checkReleasedNavigation(bodies.get('navigation-policy.js').toString('utf8'), config.uiMode));

    let transportCalls = 0;
    const serviceWindow = { __NEXERP_CONFIG__: config };
    runInNewContext(bodies.get('social-service.js').toString('utf8'), { window: serviceWindow, URL, setTimeout }, { timeout: 1000 });
    const client = { supabaseUrl: config.url, functions: { invoke: async () => { transportCalls++; throw new Error('No transport is permitted.'); } } };
    const service = new serviceWindow.MomoSocialService({ client, profile: { id: 'synthetic-local-actor', organizationId: '10000000-0000-4000-8000-000000000001' } });
    for (const resource of ['messenger', 'comment']) {
      let denied = false;
      try { await service.invokeSocial({ action: 'send', pageId: '11111111-1111-4111-8111-111111111111', resource, reply: { id: 'synthetic-approved', version: 1 } }); }
      catch (error) { denied = error.code === 'send_disabled'; }
      expect(denied, 'review_send_not_denied');
    }
    expect(transportCalls === 0, 'review_send_reached_transport');
    check('downloaded_review_service_denies_messenger_comment_send', { localTransportCalls: transportCalls, actualSends: 0 });

    report.networkRequests++;
    const blockedCatalog = await fetch(ORIGIN + '/products.json', { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const catalogStatus = blockedCatalog.status;
    await blockedCatalog.body?.cancel(); // Do not capture any legacy export body.
    expect(catalogStatus === 404, 'legacy_catalog_is_public');
    check('legacy_catalog_export_not_published', { statusCode: catalogStatus, responseBodyCaptured: false });
    report.status = 'PASS';
  } catch (error) {
    report.checks.push({ name: 'production_ui_acceptance', status: 'FAIL', code: error.safeCode || 'request_or_local_validation_failed' });
  }
  report.finishedAt = new Date().toISOString();
  mkdirSync(dirname(reportPath), { recursive: true }); writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const report = await runProductionUiChecks({ execute: args.includes('--execute'), expectedCommit: args.find(arg => arg.startsWith('--expected-commit='))?.slice('--expected-commit='.length) });
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'FAIL') process.exitCode = 1;
}
