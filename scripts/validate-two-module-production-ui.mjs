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
const PUBLIC_FILES = ['index.html', 'about.html', 'styles.css', 'app.js', 'auth.js', 'navigation-policy.js',
  'core-service.js', 'core-ui.js', 'settings-ui.js', 'social-service.js', 'social.js', 'agent-service.js', 'agent-ui.js', 'agent.css', 'report-model.js', 'product-order-report.js', 'report-weekly-comparison.js', 'report-excel-import.js', 'report-meeting-export.js', 'report-service.js', 'report-ui.js', 'report-statistics-model.js', 'report-statistics.js', 'report-export.js', 'report-export-xlsx.min.js', 'report-export-pdf.min.js', 'report-export-pdf-fonts.js', 'report-export-pptx.min.js', 'reports.css', 'employee-social-model.js', 'employee-social-service.js', 'employee-social-ui.js', 'employee-social.css', 'settings-permissions.js', 'settings-permissions.css', 'boost-model.js', 'boost-service.js', 'boost-ui.js', 'boost.css', 'favicon.svg', 'runtime-config.js'];
const sha256 = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
function expect(condition, code) { if (!condition) throw Object.assign(new Error(code), { safeCode: code }); }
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
  async function read(file) {
    expect(PUBLIC_FILES.includes(file) || file === 'assets/momo-shop-logo.png', 'route_not_allowlisted');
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
    const declaration = /PUBLIC_FILES\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/u.exec(git('show', APPROVED_MERGE + ':scripts/build-deployment.mjs').toString('utf8'));
    expect(declaration, 'reviewed_public_allowlist_missing');
    expect(JSON.stringify([...declaration[1].matchAll(/'([^']+)'/gu)].map(match => match[1])) === JSON.stringify(PUBLIC_FILES), 'public_allowlist_changed');
    const assets = git('ls-tree', '-r', '--name-only', APPROVED_MERGE, '--', 'dist/assets').toString('utf8').trim().split(/\r?\n/u).filter(Boolean);
    expect(JSON.stringify(assets) === JSON.stringify(['dist/assets/momo-shop-logo.png']), 'unexpected_public_assets');
    const bodies = new Map();
    for (const file of [...PUBLIC_FILES, 'assets/momo-shop-logo.png']) {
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
    const policyWindow = {};
    runInNewContext(bodies.get('navigation-policy.js').toString('utf8'), { window: policyWindow }, { timeout: 1000 });
    const policy = policyWindow.MomoNavigationPolicy.create({ mode: config.uiMode, can: () => true });
    expect(policy.initial('orders') === 'ai-inbox' && policy.allowed('ai-inbox') && policy.allowed('ai-assistant'), 'two_module_default_invalid');
    const suspendedViews = legacyViews.filter(view => !['reports','settings'].includes(view));
    expect(suspendedViews.every(view => policy.comingSoon(view) && !policy.allowed(view)), 'legacy_navigation_not_suspended');
    expect(policy.allowed('reports') && policy.initial('reports') === 'reports' && !policy.comingSoon('reports'), 'report_navigation_not_released');
    expect(policy.allowed('settings') && policy.initial('settings') === 'settings' && !policy.comingSoon('settings'), 'owner_settings_not_released');
    const employeePolicy = policyWindow.MomoNavigationPolicy.create({ mode: config.uiMode, can: code => code === 'periodic_reports.view' });
    expect(employeePolicy.allowed('reports') && !employeePolicy.allowed('settings') && employeePolicy.initial('settings') === 'reports', 'employee_settings_route_not_denied');
    expect(!policyWindow.MomoNavigationPolicy.create({ mode: config.uiMode, can: code => ['reports.view','reports.edit','reports.manage'].includes(code) }).allowed('reports'), 'raw_legacy_grants_open_periodic_reports');
    expect(policyWindow.MomoNavigationPolicy.create({ mode: config.uiMode, can: () => false }).initial() === null, 'navigation_grants_missing_permission');
    check('released_report_owner_settings_routes_and_auth_controls', { suspendedViews: suspendedViews.length, employeeSettingsDenied: true });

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
