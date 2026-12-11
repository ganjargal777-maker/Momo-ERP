// Real Chromium -> real local GoTrue/PostgREST/Postgres. Synthetic data only.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join, dirname, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';
import { startBrowserStack } from '../test/helpers/local-browser-stack.mjs';
import { createInviteHandler } from '../supabase/functions/invite-user/handler.mjs';
import { createEmployeeAiChatHandler } from '../supabase/functions/employee-ai-chat/handler.mjs';
import { createReportAnalysisHandler } from '../supabase/functions/report-analysis/handler.mjs';

const root = resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(done => setTimeout(done, ms));
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

export async function runBrowserAcceptance({ dockerBin, chromiumPath, reportPath,
  existingLocalStack = null } = {}) {
  const evidenceDirectory = reportPath ? dirname(resolve(reportPath)) : join(root, 'docs/evidence');
  const checks = [], pageErrors = [], failedResponses = [], localSecrets = [], invitationTrace = [], localHandlerResponses = new Map();
  const safeMessage = value => localSecrets.reduce((text, secret) => secret ? text.replaceAll(secret, '[REDACTED]') : text, String(value)).replace(/https?:\/\/[^\s"'<>]+/gu, address => {
    try { const url = new URL(address); return url.origin + url.pathname; } catch { return '[URL]'; }
  }).slice(0, 500);
  let stack, browser, database, server, activePage, publicConfig = null, stage = 'start';
  const check = async (name, fn) => { stage = name; await fn(); checks.push({ name, status: 'PASS' }); };
  const report = { schemaVersion: 1, checkedAtUtc: new Date().toISOString(),
    scope: 'real-local-Chromium-GoTrue-PostgREST-PG15-Mailpit', checks,
    hostedProductionVerified: false, productionWrites: 0, externalEmails: 0,
    backendMocks: false, iconMockOnly: true, localInviteHandlerAdapter: true,
    hostedEdgeGatewayVerified: false };
  try {
    server = http.createServer(async (request, response) => {
      try {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        if (pathname === '/runtime-config.js') {
          response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
          response.end(`window.__NEXERP_CONFIG__=${JSON.stringify(publicConfig)};`); return;
        }
        if (pathname === '/products.json') { response.writeHead(404); response.end(); return; }
        const file = resolve(root, 'dist', '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
        if (!file.startsWith(join(root, 'dist') + sep)) throw new Error();
        const content = await readFile(file);
        response.writeHead(200, { 'Content-Type': (TYPES[extname(file)] ?? 'application/octet-stream') + '; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(content);
      } catch { response.writeHead(404); response.end(); }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const uiOrigin = `http://127.0.0.1:${server.address().port}`;
    if (existingLocalStack) {
      for (const key of ['apiUrl', 'dbUrl', 'mailUrl']) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(existingLocalStack[key]).hostname));
      assert.ok(existingLocalStack.projectId.startsWith('momo-browser-'));
      stack = { ...existingLocalStack, stop: async () => {}, publicSummary: { existingSyntheticStack: true } };
    } else stack = await startBrowserStack({ dockerBin, uiOrigin });
    localSecrets.push(stack.publicKey, stack.serviceKey);
    publicConfig = { url: stack.apiUrl, publishableKey: stack.publicKey };
    report.stack = stack.publicSummary;
    database = new pg.Client({ connectionString: stack.dbUrl }); await database.connect();
    await check('Dependency-ordered local migrations compile without production bootstrap data', async () => {
      const files = (await readdir(join(root, 'supabase/migrations'))).filter(name => name.endsWith('.sql') &&
        !['202609170003_bootstrap_momo_erp.sql', '202609180001_verify_admin_auth_rls.sql', '202609180002_set_admin_first_name.sql',
          '202612010002_bootstrap_khoroolol_social.sql'].includes(name)).sort();
      for (const file of files) {
        await database.query('BEGIN');
        try { await database.query(await readFile(join(root, 'supabase/migrations', file), 'utf8')); await database.query('COMMIT'); }
        catch (error) { await database.query('ROLLBACK'); throw Object.assign(new Error('Local migration failed: ' + file), { code: error.code }); }
      }
      await database.query("NOTIFY pgrst, 'reload schema'");
      report.appliedMigrationCount = files.length;
    });
    stage = 'Provision isolated synthetic Auth user and organization roles';
    const org = randomUUID(), userPassword = 'Synthetic!' + randomBytes(12).toString('hex');
    const nextPassword = 'SyntheticReset!' + randomBytes(12).toString('hex');
    localSecrets.push(userPassword, nextPassword);
    const email = 'browser-owner@example.invalid';
    await database.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3)', [org, 'SYNTHETIC browser organization', 'synthetic-browser-' + randomUUID()]);
    const admin = createClient(stack.apiUrl, stack.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const created = await admin.auth.admin.createUser({ email, password: userPassword, email_confirm: true,
      app_metadata: { organization_id: org }, user_metadata: { first_name: 'SYNTHETIC', last_name: 'E2E' } });
    assert.equal(created.error, null, 'Local Auth synthetic user created');
    const role = randomUUID(), user = created.data.user.id;
    // GoTrue can persist app_metadata after its initial auth.users INSERT. An
    // invitation uses the guarded provisioning RPC; this test uses its isolated
    // administrative SQL fixture to bind the just-created synthetic profile.
    await database.query("UPDATE public.profiles SET organization_id=$1,status='active' WHERE id=$2", [org, user]);
    await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$2,'Synthetic browser operator')", [role, org]);
    await database.query("INSERT INTO public.role_permissions(role_id,permission_code) SELECT $1,code FROM public.permissions WHERE code<>'social_inbox.read'", [role]);
    report.boostMetaAcceptance = 'SKIPPED: unrelated remote-backed Boost module excluded from synthetic core/Settings/AI fixture';
    await database.query('INSERT INTO public.user_roles(user_id,role_id) VALUES($1,$2)', [user, role]);
    // Migrations precede synthetic Auth provisioning, so the isolated trusted
    // SQL fixture explicitly configures its owner. No client owner-write path
    // or production identity is used to unlock Settings acceptance.
    await database.query('INSERT INTO momo_reports_private.settings_owners(organization_id,user_id) VALUES($1,$2)', [org, user]);
    for(const key of ['marketing','online_sales','retail','purchasing','finance']) await database.query('SELECT momo_reports_private.ensure_department($1,$2,$3)',[org,user,key]);
    const employeeRole = randomUUID();
    await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$2,'Synthetic limited employee')", [employeeRole, org]);
    await database.query("INSERT INTO public.role_permissions(role_id,permission_code) VALUES($1,'dashboard.view'),($1,'products.read')", [employeeRole]);
    // These canonical roles/users exist only in this newly created synthetic
    // organization. The migrations intentionally never grant an admin role.
    const delegatedRoles = { employee: randomUUID(), manager: randomUUID(), admin: randomUUID() };
    for (const [preset, id] of Object.entries(delegatedRoles)) {
      await database.query('INSERT INTO public.roles(id,organization_id,name,is_system,preset_key,role_type) VALUES($1,$2,$3,true,$4,$4)',
        [id, org, 'SYNTHETIC ' + preset, preset]);
      const codes = preset === 'admin' ? ['users.read', 'users.manage', 'settings.manage']
        : preset === 'manager' ? ['users.delegate_employee'] : [];
      for (const code of codes) await database.query('INSERT INTO public.role_permissions(role_id,permission_code) VALUES($1,$2)', [id, code]);
    }
    const delegatedUsers = {};
    for (const [name, preset, department] of [['manager','manager','Sales'], ['basic','employee','Sales'], ['other','employee','Other']]) {
      const password = 'DelegatedSynthetic!' + randomBytes(12).toString('hex'); localSecrets.push(password);
      const email = 'browser-delegated-' + name + '@example.invalid';
      const result = await admin.auth.admin.createUser({ email, password, email_confirm: true,
        app_metadata: { organization_id: org }, user_metadata: { first_name: 'SYNTHETIC ' + name } });
      assert.equal(result.error, null, 'Synthetic delegated user created');
      delegatedUsers[name] = { id: result.data.user.id, email, password };
      await database.query("UPDATE public.profiles SET organization_id=$1,status='active',department=$2,position='Synthetic test' WHERE id=$3", [org, department, result.data.user.id]);
      await database.query('INSERT INTO public.user_roles(user_id,role_id) VALUES($1,$2)', [result.data.user.id, delegatedRoles[preset]]);
    }
    await database.query("INSERT INTO public.feature_flags(organization_id,key,enabled) VALUES($1,'momo_ai_ui',true)", [org]);
    await database.query("INSERT INTO public.facebook_pages(organization_id,name,external_page_id) VALUES($1,'SYNTHETIC Page','12345')", [org]);
    await sleep(500);
    browser = await chromium.launch({ executablePath: chromiumPath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    const sdk = await readFile(join(root, 'node_modules/@supabase/supabase-js/dist/umd/supabase.js'));
    const invitationEnvironment = { SUPABASE_URL: stack.apiUrl, SUPABASE_ANON_KEY: stack.publicKey,
      SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey, ERP_INVITE_REDIRECT_URL: uiOrigin + '/?setup=1' };
    const inviteHandler = createInviteHandler({ createClient, env: name => invitationEnvironment[name],
      logger(event) { invitationTrace.push({ stage: event.stage }); } });
    const aiHandler = createEmployeeAiChatHandler({ createClient, env: name => ({
      SUPABASE_URL: stack.apiUrl, SUPABASE_PUBLISHABLE_KEY: stack.publicKey,
      EMPLOYEE_AI_ALLOWED_ORIGINS: uiOrigin, EMPLOYEE_AI_ENABLED: 'false',
    })[name], fetchImpl: (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      assert.equal(url.origin, stack.apiUrl, 'AI acceptance never calls an external provider');
      return fetch(input, init);
    } });
    const reportAnalysisHandler = createReportAnalysisHandler({ createClient, env: name => ({
      SUPABASE_URL: stack.apiUrl, SUPABASE_ANON_KEY: stack.publicKey, SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey,
      REPORT_ALLOWED_ORIGINS: uiOrigin,
    })[name], fetchImpl: (input, init) => {
      const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
      assert.equal(url.origin, stack.apiUrl, 'Report analysis acceptance never calls an external provider');
      return fetch(input, init);
    } });
    report.localReportAnalysisHandlerAdapter = true;
    report.aiProviderInvoked = false;
    await check('Actual invitation handler accepts only configured local preflight origin', async () => {
      const response = await inviteHandler(new Request(stack.apiUrl + '/functions/v1/invite-user', {
        method: 'OPTIONS', headers: { Origin: uiOrigin, 'Access-Control-Request-Method': 'POST' },
      }));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), uiOrigin);
      assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
      const denied = await inviteHandler(new Request(stack.apiUrl + '/functions/v1/invite-user', {
        method: 'OPTIONS', headers: { Origin: 'https://untrusted.example.invalid' },
      }));
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
    });
    const bindLocalRoutes = browserContext => browserContext.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === stack.apiUrl && ['/functions/v1/invite-user', '/functions/v1/employee-ai-chat', '/functions/v1/report-analysis'].includes(url.pathname)) {
        // Execute the actual Edge business handler, with real local SDK/DB/Auth.
        // This adapter does not simulate a deployed gateway's JWT validation.
        const request = route.request(), headers = await request.allHeaders();
        invitationTrace.push({ method: request.method(), state: 'started' });
        const handler = url.pathname.endsWith('/employee-ai-chat') ? aiHandler : url.pathname.endsWith('/report-analysis') ? reportAnalysisHandler : inviteHandler;
        const response = await handler(new Request(request.url(), { method: request.method(), headers,
          ...(request.postData() === null ? {} : { body: request.postData() }) }));
        invitationTrace.push({ method: request.method(), status: response.status });
        const responseText=await response.text();
        if(url.pathname==='/functions/v1/report-analysis'&&response.status===503){
          const body=JSON.parse(responseText);
          assert.equal(body.code,'analysis_unavailable','Only the deliberately missing provider configuration is expected');
          localHandlerResponses.set(request.url(),{status:response.status,code:body.code});
          report.disabledReportProviderVerified=true;
        }
        return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: responseText });
      }
      if ([uiOrigin, stack.apiUrl, stack.mailUrl].includes(url.origin)) return route.continue();
      if (url.origin === 'https://cdn.jsdelivr.net' && url.pathname.includes('@supabase/supabase-js@2.112.3')) return route.fulfill({ contentType: 'application/javascript', body: sdk });
      if (url.origin === 'https://unpkg.com' && url.pathname.includes('lucide@0.468.0')) return route.fulfill({ contentType: 'application/javascript', body: 'window.lucide={createIcons(){}};' });
      // Fonts/analytics/other network cannot escape this synthetic local test.
      return route.abort();
    });
    await bindLocalRoutes(context);
    const page = await context.newPage();
    activePage = page;
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => pageErrors.push(safeMessage(error.message)));
    page.on('response', response => {
      if(response.status()<400||new URL(response.url()).origin!==stack.apiUrl)return;
      const result={path:new URL(response.url()).pathname,status:response.status()};const verified=localHandlerResponses.get(response.url());if(verified?.status===result.status)result.code=verified.code;failedResponses.push(result);
      response.json().then(body=>{if(typeof body?.code==='string'&&/^(?:[0-9A-Z]{5}|PGRST[0-9]{3}|analysis_unavailable)$/u.test(body.code))result.code=body.code;}).catch(()=>{});
    });
    await page.goto(uiOrigin);
    await check('Wrong password is rejected and submit recovers', async () => {
      await page.locator('#login-form [name=email]').fill(email);
      await page.locator('#login-form [name=password]').fill('not-the-synthetic-password');
      await page.locator('#login-form [type=submit]').click();
      await page.locator('#auth-error').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#login-form [type=submit]').isEnabled(), true);
      assert.equal(await page.locator('.app-shell').getAttribute('aria-hidden'), 'true');
    });
    await check('Real Auth login and PostgREST profile/RBAC load show empty real dashboard', async () => {
      await page.locator('#login-form [name=password]').fill(userPassword);
      await page.locator('#login-form [type=submit]').click();
      await page.waitForFunction(() => document.body.classList.contains('auth-ready'));
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      assert.equal(await page.locator('#dashboard-orders').textContent(), '0');
      assert.equal(await page.locator('#dashboard-sales').textContent(), '0₮');
      assert.equal(await page.locator('body').textContent().then(text => text.includes('4,280,000')), false);
    });
    const acknowledgeIntro = async target => {
      await target.waitForFunction(() => document.querySelector('#view-help h1') && window.MomoOnboardingHelp);
      const acknowledgement = target.locator('#momo-onboarding-ack');
      if (await acknowledgement.isVisible()) await acknowledgement.click();
    };
    await check('First-login guide lists permitted workplace sections and acknowledgement opens the app', async () => {
      await page.locator('#momo-onboarding').waitFor({ state: 'visible' });
      assert.match(await page.locator('#momo-onboarding').textContent(), /Санал хүсэлт|Санал асуулга/);
      await acknowledgeIntro(page);
      await page.locator('#momo-onboarding').waitFor({ state: 'detached' });
    });
    const nav = async view => { await acknowledgeIntro(page); await page.locator('.nav-item[data-view="'+view+'"]').click(); };
    await check('Five real departmental report choices save actual input and executive view reads stored reports', async () => {
      await nav('reports');
      const reportRoot=page.locator('#periodic-report-root');
      await reportRoot.locator('[data-report-type="marketing"]').waitFor();
      assert.equal(await reportRoot.locator('[data-report-type]').count(),5);
      assert.equal(await page.evaluate(()=>window.nexerpAuth.reportingCapabilities.can_view_executive),true);
      await reportRoot.locator('[data-report-type="marketing"]').click();
      const summary=reportRoot.locator('[data-report-data="summary"]');await summary.waitFor();
      await summary.fill('SYNTHETIC actual department browser report');
      const saved=page.waitForResponse(r=>r.url()===stack.apiUrl+'/rest/v1/rpc/report_save'&&r.request().method()==='POST');
      await reportRoot.locator('#report-save').click();assert.equal((await saved).ok(),true);
      await page.waitForFunction(()=>document.querySelector('#periodic-report-root [data-report-executive]')?.disabled===false);
      const stored=await database.query("SELECT r.data->>'summary' summary FROM public.periodic_reports r JOIN public.report_departments d ON d.id=r.department_id WHERE r.organization_id=$1 AND d.template_key='marketing' AND r.period_type='weekly'",[org]);
      assert.equal(stored.rows[0].summary,'SYNTHETIC actual department browser report');
      await reportRoot.locator('[data-report-executive]').click();
      await reportRoot.locator('.report-executive h3').waitFor();
      assert.equal(await reportRoot.locator('.report-executive .management-grid article').count(),5);
      assert.match(await reportRoot.locator('.report-executive').textContent(),/SYNTHETIC actual department browser report/);
      assert.match(await reportRoot.locator('.report-executive').textContent(),/Санхүүгийн дүнг давхар нэмж нэгтгээгүй/);
      await page.screenshot({path:join(evidenceDirectory,'five-department-reports.png'),fullPage:true});
      await nav('dashboard');
    });
    const readMailLink = async type => {
      let link; const deadline = Date.now() + 10000;
      while (!link && Date.now() < deadline) {
        const inbox = await (await fetch(stack.mailUrl + '/api/v1/messages', { signal: AbortSignal.timeout(5000) })).json();
        for (const item of inbox.messages ?? []) {
          const mail = await (await fetch(stack.mailUrl + '/api/v1/message/' + encodeURIComponent(item.ID), { signal: AbortSignal.timeout(5000) })).json();
          for (const candidate of (mail.HTML ?? '').matchAll(/href="([^"]+)"/gu)) {
            if (candidate[1].includes('type=' + type)) link = candidate[1].replaceAll('&amp;', '&');
          }
        }
        if (!link) await sleep(100);
      }
      assert.ok(link, 'Expected synthetic local email link');
      assert.equal(new URL(link).origin, stack.apiUrl);
      localSecrets.push(link);
      return link;
    };
    await check('Invalid invitation date is rejected by actual local handler before email', async () => {
      const countMail = async () => (await (await fetch(stack.mailUrl + '/api/v1/messages')).json()).total;
      const before = await countMail();
      assert.ok(Number.isSafeInteger(before));
      const denied = await page.evaluate(async selectedRole => {
        try {
          await window.nexerpAuth.invokeAuthenticated('invite-user', { email: 'bad-date@example.invalid',
            firstName: 'SYNTHETIC', lastName: 'E2E', department: 'Test', position: 'Test', phone: '00000003', roleId: selectedRole, startDate: '2026-02-30' });
          return false;
        } catch { return true; }
      }, employeeRole);
      assert.equal(denied, true); assert.equal(await countMail(), before);
      assert.equal((await database.query("SELECT count(*)::int n FROM auth.users WHERE email='bad-date@example.invalid'")).rows[0].n, 0);
    });
    const employeeEmail = 'browser-invited@example.invalid';
    await check('Employee form sends a local invitation and provisions exact organization and role', async () => {
      await nav('settings'); await page.locator('#add-user').click();
      await page.locator('#user-modal').waitFor({ state: 'visible' });
      for (const [name, value] of Object.entries({ firstName: 'SYNTHETIC', lastName: 'Employee',
        email: employeeEmail, phone: '00000004', position: 'Local test', startDate: '2024-02-29' })) {
        await page.locator(`#user-form [name="${name}"]`).fill(value);
      }
      await page.locator('#user-form [name=role]').selectOption(employeeRole);
      assert.deepEqual(await page.locator('#user-form :invalid').evaluateAll(fields => fields.map(field => field.name)), [], 'Synthetic invitation form must be valid before submit');
      // The handler has a 15s deadline. Wait long enough to observe its actual
      // bounded response instead of masking it with a shorter browser timeout.
      const accepted = page.waitForResponse(response => response.url() === stack.apiUrl + '/functions/v1/invite-user' && response.request().method() === 'POST', { timeout: 20000 });
      await page.locator('#user-form [type=submit]').click();
      const response = await accepted; assert.equal(response.status(), 200);
      const result = await response.json(); assert.equal(result.ok, true);
      await page.locator('#user-modal').waitFor({ state: 'hidden' });
      await page.locator('#users-table').getByText(employeeEmail, { exact: true }).waitFor();
      const row = (await database.query('SELECT organization_id,status,employment_start_date::text start_date FROM public.profiles WHERE id=$1', [result.userId])).rows[0];
      assert.deepEqual(row, { organization_id: org, status: 'active', start_date: '2024-02-29' });
      const memberships = (await database.query('SELECT role_id FROM public.user_roles WHERE user_id=$1', [result.userId])).rows;
      assert.deepEqual(memberships, [{ role_id: employeeRole }]);
    });
    await check('Invited employee sets a password and receives only the permitted ERP capabilities', async () => {
      const employeeContext = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
      await bindLocalRoutes(employeeContext);
      const employeePage = await employeeContext.newPage(); activePage = employeePage;
      employeePage.setDefaultTimeout(10000);
      employeePage.on('pageerror', error => pageErrors.push(safeMessage(error.message)));
      const link = await readMailLink('invite');
      await employeePage.goto(link); await employeePage.locator('#setup-password-form').waitFor({ state: 'visible' });
      const password = 'InvitedSynthetic!' + randomBytes(12).toString('hex'); localSecrets.push(password);
      await employeePage.locator('#setup-password-form [name=password]').fill(password);
      await employeePage.locator('#setup-password-form [name=confirmPassword]').fill(password);
      await employeePage.locator('#setup-password-form [type=submit]').click();
      await employeePage.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      assert.equal(await employeePage.locator('.nav-item[data-view=settings]').isHidden(), true);
      assert.equal(await employeePage.evaluate(() => window.nexerpAuth.can('users.manage')), false);
      assert.equal(await employeePage.locator('[data-core-report="orders"]').isDisabled(), true);
      const exportDenied = await employeePage.evaluate(async () => {
        try { await window.momoCoreUi.service.loadOrderExport(); return false; }
        catch (error) { return error.code === '42501'; }
      });
      assert.equal(exportDenied, true);
      assert.equal(await employeePage.locator('[data-core-report="deliveries"]').isDisabled(), true);
      const deliveryExportDenied = await employeePage.evaluate(async () => {
        try { await window.momoCoreUi.service.loadDeliveryExport(); return false; }
        catch (error) { return error.code === '42501'; }
      });
      assert.equal(deliveryExportDenied, true);
      assert.equal(await employeePage.locator('[data-core-report="finance"]').isDisabled(), true);
      const financeExportDenied = await employeePage.evaluate(async () => {
        try { await window.momoCoreUi.service.loadFinanceExport(); return false; }
        catch (error) { return error.code === '42501'; }
      });
      assert.equal(financeExportDenied, true);
      assert.equal(await employeePage.locator('[data-core-report="inventory"]').isDisabled(), true);
      const inventoryExportDenied = await employeePage.evaluate(async () => {
        try { await window.momoCoreUi.service.loadInventoryExport(); return false; }
        catch (error) { return error.code === '42501'; }
      });
      assert.equal(inventoryExportDenied, true);
      assert.equal(await employeePage.evaluate(() => window.momoCoreUi.snapshot.summary.finance), null);
      const login = await createClient(stack.apiUrl, stack.publicKey, { auth: { persistSession: false, autoRefreshToken: false } }).auth.signInWithPassword({ email: employeeEmail, password });
      assert.equal(login.error, null);
      await employeeContext.close(); activePage = page;
    });
    const loginSyntheticPage = async fixture => {
      const browserContext = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
      await bindLocalRoutes(browserContext);
      const localPage = await browserContext.newPage(); activePage = localPage;
      localPage.setDefaultTimeout(10000);
      localPage.on('pageerror', error => pageErrors.push(safeMessage(error.message)));
      await localPage.goto(uiOrigin);
      await localPage.locator('#login-form [name=email]').fill(fixture.email);
      await localPage.locator('#login-form [name=password]').fill(fixture.password);
      await localPage.locator('#login-form [type=submit]').click();
      await localPage.waitForFunction(() => document.body.classList.contains('auth-ready'));
      await acknowledgeIntro(localPage);
      return { browserContext, localPage };
    };
    let privateThreadId;
    await check('Real manager session receives only scoped employee directory and cannot elevate roles', async () => {
      const { browserContext, localPage } = await loginSyntheticPage(delegatedUsers.manager);
      try {
        await localPage.locator('.nav-item[data-view=settings]').click();
        await localPage.locator('#users-table').getByText(delegatedUsers.basic.email, { exact: true }).waitFor();
        assert.equal(await localPage.evaluate(() => window.nexerpAuth.settingsAccess), true);
        assert.equal(await localPage.evaluate(() => window.nexerpAuth.can('users.manage')), false);
        assert.equal(await localPage.locator('#add-role').isHidden(), true);
        assert.equal(await localPage.locator('#add-user').isVisible(), true);
        assert.equal(await localPage.locator('#users-table').getByText(delegatedUsers.other.email, { exact: true }).count(), 0);
        const row = localPage.locator('#users-table tr[data-user-id="' + delegatedUsers.basic.id + '"]');
        assert.deepEqual(await row.locator('[data-assign-role] option:not([disabled])').evaluateAll(items => items.map(item => item.value)), [delegatedRoles.employee]);
        await row.locator('[data-sp-edit-user]').click();
        await localPage.locator('#user-modal').waitFor({ state: 'visible' });
        assert.equal(await localPage.locator('#user-form [name=active]').isDisabled(), true);
        await localPage.locator('#user-form [name=firstName]').fill('SYNTHETIC edited by manager');
        await localPage.locator('#user-form [name=lastName]').fill('E2E');
        await localPage.locator('#user-form [name=phone]').fill('00000005');
        assert.deepEqual(await localPage.locator('#user-form :invalid').evaluateAll(fields => fields.map(field => field.name)), []);
        await localPage.locator('#user-form [type=submit]').click();
        await localPage.locator('#user-modal').waitFor({ state: 'hidden' });
        assert.equal((await database.query('SELECT first_name FROM public.profiles WHERE id=$1', [delegatedUsers.basic.id])).rows[0].first_name, 'SYNTHETIC edited by manager');
        const denied = await localPage.evaluate(async ({ target, forbiddenRole, other }) => {
          const elevated = await window.nexerpAuth.client.rpc('assign_user_role', { target_user_id: target, target_role_id: forbiddenRole });
          const crossDepartment = await window.nexerpAuth.client.rpc('settings_update_employee', { payload: { id: other, first_name: 'DENIED' } });
          return [elevated.error?.code, crossDepartment.error?.code];
        }, { target: delegatedUsers.basic.id, forbiddenRole: delegatedRoles.admin, other: delegatedUsers.other.id });
        assert.deepEqual(denied, ['42501', '42501']);
        await localPage.locator('.nav-item[data-view="ai-assistant"]').click();
        await localPage.waitForFunction(() => !document.querySelector('#ai-refresh').disabled);
        assert.equal(await localPage.locator('#ai-form [name=query]').isDisabled(), true, 'No configured provider means no pretend AI send');
        privateThreadId = await localPage.evaluate(async () => {
          const service = new window.MomoSocialService(window.nexerpAuth);
          const thread = await service.createThread('SYNTHETIC private history');
          await service.appendMessage(thread.id, 'user', 'SYNTHETIC private note');
          return thread.id;
        });
        await localPage.locator('#ai-refresh').click();
        await localPage.locator('[data-ai-thread="' + privateThreadId + '"]').click();
        await localPage.locator('#ai-log').getByText('Өмнөх асуулт · SYNTHETIC private note', { exact: true }).waitFor();
        const fabricated = await localPage.evaluate(async threadId => {
          const auth = window.nexerpAuth;
          const result = await auth.client.from('ai_messages').insert({ organization_id: auth.profile.organizationId, thread_id: threadId, role: 'assistant', content: 'DENIED fabricated assistant', origin: 'personal-ai', created_by: auth.profile.id });
          return result.error?.code;
        }, privateThreadId);
        assert.equal(fabricated, '42501');
      } finally { await browserContext.close(); activePage = page; }
    });
    await check('Workplace real Auth UI sends anonymous feedback and masks sender for its recipient', async () => {
      const manager = await loginSyntheticPage(delegatedUsers.manager);
      const sender = await loginSyntheticPage(delegatedUsers.other);
      const title = 'SYNTHETIC anonymous browser feedback';
      try {
        await sender.localPage.locator('.nav-item[data-view="workplace-feedback"]').click();
        const form = sender.localPage.locator('[data-wp-form="feedback"]');
        await form.locator('button').waitFor({ state: 'visible' });
        await sender.localPage.waitForFunction(() => !document.querySelector('[data-wp-form="feedback"] button').disabled);
        await form.locator('[name=recipient_id]').selectOption(delegatedUsers.manager.id);
        await form.locator('[name=title]').fill(title);
        await form.locator('[name=body]').fill('SYNTHETIC anonymous staff message');
        await form.locator('[name=anonymous]').check();
        await form.locator('button').click();
        await sender.localPage.locator('#workplace-feedback-root .wp-card').filter({ hasText: title }).waitFor();
        const ownCard = sender.localPage.locator('#workplace-feedback-root .wp-card').filter({ hasText: title });
        assert.match(await ownCard.textContent(), /Илгээгч:\s*Нэргүй/);
        await manager.localPage.locator('.nav-item[data-view="workplace-feedback"]').click();
        await manager.localPage.locator('#workplace-feedback-root [data-wp-refresh]').click();
        const recipientCard = manager.localPage.locator('#workplace-feedback-root .wp-card').filter({ hasText: title });
        await recipientCard.waitFor(); assert.match(await recipientCard.textContent(), /Илгээгч:\s*Нэргүй/);
        const visible = await manager.localPage.evaluate(async () => (await window.nexerpAuth.client.rpc('employee_workplace_list', { resource: 'feedback' })).data.items);
        const row = visible.find(item => item.title === title); assert.equal(row.sender, null);
        await nav('workplace-feedback');
        await page.locator('#workplace-feedback-root [data-wp-refresh]').click();
        const adminCard = page.locator('#workplace-feedback-root .wp-card').filter({ hasText: title }); await adminCard.waitFor();
        assert.match(await adminCard.textContent(), /SYNTHETIC other/);
        assert.equal((await database.query('SELECT count(*)::int n FROM momo_workplace_private.feedback WHERE title=$1', [title])).rows[0].n, 1);
      } finally { await manager.browserContext.close(); await sender.browserContext.close(); activePage = page; }
    });
    await check('Employee poll reaches another logged-in employee automatically and records one real ballot', async () => {
      const creator = await loginSyntheticPage(delegatedUsers.manager);
      const voter = await loginSyntheticPage(delegatedUsers.other);
      const question = 'SYNTHETIC browser all-staff poll';
      try {
        await voter.localPage.locator('.nav-item[data-view="help"]').click();
        await voter.localPage.waitForFunction(() => window.MomoWorkplaceUi);
        await voter.localPage.evaluate(() => window.MomoWorkplaceUi.refresh());
        const previous = await voter.localPage.locator('#workplace-notification-badge').textContent();
        await creator.localPage.locator('.nav-item[data-view="workplace-polls"]').click();
        await creator.localPage.waitForFunction(() => !document.querySelector('[data-wp-form="polls"] button').disabled);
        const form = creator.localPage.locator('[data-wp-form="polls"]');
        await form.locator('[name=question]').fill(question);
        await form.locator('[name=options]').fill('SYNTHETIC option one\nSYNTHETIC option two');
        await form.locator('button').click();
        await creator.localPage.locator('#workplace-polls-root .wp-card').filter({ hasText: question }).waitFor();
        await voter.localPage.waitForFunction(before => Number(document.querySelector('#workplace-notification-badge').textContent) > Number(before || 0), previous, { timeout: 25000 });
        await voter.localPage.locator('.nav-item[data-view="workplace-polls"]').click();
        await voter.localPage.locator('#workplace-polls-root [data-wp-refresh]').click();
        const poll = voter.localPage.locator('#workplace-polls-root .wp-card').filter({ hasText: question }); await poll.waitFor();
        await poll.locator('[data-wp-choice="1"]').click();
        await poll.getByText('✓ Миний санал', { exact: false }).waitFor();
        assert.match(await poll.textContent(), /1 санал/);
        assert.equal(await poll.locator('[data-wp-vote]:enabled').count(), 0);
        assert.equal((await database.query('SELECT count(*)::int n FROM momo_workplace_private.votes v JOIN momo_workplace_private.polls p ON p.id=v.poll_id WHERE p.question=$1', [question])).rows[0].n, 1);
      } finally { await creator.browserContext.close(); await voter.browserContext.close(); activePage = page; }
    });
    await check('Real administrator grants admin, revokes active session and removes access without deleting history', async () => {
      await nav('settings');
      const target = delegatedUsers.basic.id;
      const row = () => page.locator('#users-table tr[data-user-id="' + target + '"]');
      const hidden = await page.evaluate(async threadId => {
        const result = await window.nexerpAuth.client.from('ai_threads').select('id').eq('id', threadId);
        return { error: result.error?.code ?? null, rows: result.data?.length };
      }, privateThreadId);
      assert.deepEqual(hidden, { error: null, rows: 0 }, 'Owner cannot read another employee personal AI thread');
      await row().locator('[data-assign-role]').selectOption(delegatedRoles.admin);
      const granted = page.waitForResponse(response => response.url() === stack.apiUrl + '/rest/v1/rpc/assign_user_role' && response.request().method() === 'POST');
      await page.locator('#sp-action-confirm [data-sp-confirm-yes]').click();
      assert.equal((await granted).ok(), true);
      await page.waitForFunction(({ target, role }) => document.querySelector('[data-assign-role="' + target + '"]')?.value === role,
        { target, role: delegatedRoles.admin });
      assert.equal((await database.query('SELECT role_id FROM public.user_roles WHERE user_id=$1', [target])).rows[0].role_id, delegatedRoles.admin);
      const { browserContext, localPage } = await loginSyntheticPage(delegatedUsers.basic);
      try {
        assert.equal(await localPage.evaluate(() => window.nexerpAuth.settingsAccess), true);
        assert.equal(await localPage.evaluate(() => window.nexerpAuth.settingsOwner), false);
        const record = randomUUID();
        await database.query("INSERT INTO momo_employee_private.records(id,organization_id,kind,data,created_by,updated_by) VALUES($1,$2,'post',$3,$4,$4)",
          [record, org, JSON.stringify({ title: 'SYNTHETIC retained history', body: 'Never delete business records' }), target]);
        activePage = page;
        await row().locator('[data-sp-revoke-user]').click();
        await page.locator('#sp-action-confirm [data-sp-confirm-yes]').click();
        await page.waitForFunction(target => document.querySelector('#users-table tr[data-user-id="' + target + '"] .user-status')?.classList.contains('inactive'), target);
        const revoked = await localPage.evaluate(async () => (await window.nexerpAuth.client.rpc('settings_access_context')).error?.code);
        assert.equal(revoked, '42501');
        assert.equal((await database.query('SELECT count(*)::int n FROM auth.sessions WHERE user_id=$1', [target])).rows[0].n, 0);
        await row().locator('[data-sp-delete-user]').click();
        await page.locator('#sp-action-confirm [data-sp-confirm-yes]').click();
        await row().waitFor({ state: 'detached' });
        assert.equal((await database.query('SELECT count(*)::int n FROM momo_employee_private.deleted_accounts WHERE user_id=$1', [target])).rows[0].n, 1);
        assert.equal((await database.query('SELECT count(*)::int n FROM momo_employee_private.records WHERE id=$1', [record])).rows[0].n, 1);
        assert.equal((await database.query('SELECT count(*)::int n FROM public.profiles WHERE id=$1', [target])).rows[0].n, 1);
        assert.equal((await database.query('SELECT count(*)::int n FROM public.user_roles WHERE user_id=$1', [target])).rows[0].n, 0);
      } finally { await browserContext.close(); activePage = page; }
    });
    await check('Warehouse and product forms persist to actual PostgreSQL', async () => {
      await nav('warehouse'); await page.locator('#core-add-warehouse').click();
      await page.locator('#core-action-form [name=name]').fill('SYNTHETIC warehouse');
      await page.locator('#core-action-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.warehouses.length === 1);
      await nav('products'); await page.locator('#add-product').click();
      await page.locator('#product-form [name=name]').fill('SYNTHETIC хайрцаг');
      await page.locator('#product-form [name=sku]').fill('SYNTH-E2E-001');
      await page.locator('#product-form [name=price]').fill('12000');
      await page.locator('#product-form [name=cost]').fill('5000');
      await page.locator('#product-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.products.length === 1);
      assert.equal((await database.query('SELECT count(*)::int n FROM public.products WHERE organization_id=$1', [org])).rows[0].n, 1);
    });
    await check('Inventory form changes durable stock, not a local counter', async () => {
      await nav('warehouse'); await page.locator('#core-adjust-inventory').click();
      await page.locator('#movementProductSearch').fill('SYNTH-E2E-001');
      await page.locator('#core-action-form [data-product-result]').click();
      await page.locator('#core-action-form [name=quantity_delta]').fill('10');
      await page.locator('#core-action-form [name=note]').fill('Synthetic stock receipt');
      await page.locator('#core-action-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.balances[0]?.quantity === 10);
      assert.equal(Number((await database.query('SELECT quantity FROM public.inventory_balances WHERE organization_id=$1', [org])).rows[0].quantity), 10);
    });
    await check('Order form atomically writes order/items/delivery and reserves stock', async () => {
      await nav('orders'); await page.locator('[data-open-order]:visible').first().click();
      await page.locator('#order-form [name=customer]').fill('SYNTHETIC customer');
      await page.locator('#order-form [name=phone]').fill('00000001');
      await page.locator('#order-form [name=address]').fill('Зохиомол хаяг, local test');
      await page.locator('#order-product-search').fill('SYNTH');
      await page.locator('#order-product-results [data-product-result]').first().click();
      const warehouse = await page.evaluate(() => window.momoCoreUi.snapshot.warehouses[0].id);
      await page.locator('#order-form [name=warehouse_id]').selectOption(warehouse);
      await page.locator('#order-form [name=quantity]').fill('2');
      await page.locator('#order-form [name=collectAmount]').fill('24000');
      await page.locator('#order-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.orders.length === 1);
      const result = (await database.query('SELECT (SELECT count(*) FROM public.orders)::int orders,(SELECT count(*) FROM public.order_items)::int items,(SELECT count(*) FROM public.deliveries)::int deliveries,(SELECT quantity FROM public.inventory_balances LIMIT 1) stock')).rows[0];
      assert.deepEqual(result, { orders: 1, items: 1, deliveries: 1, stock: 8 });
    });
    await check('Lead creation and call outcome forms persist actual customer numbers', async () => {
      await nav('leads'); await page.locator('#open-lead').click();
      const pageId = await page.evaluate(() => window.momoCoreUi.snapshot.pages[0].id);
      await page.locator('#lead-form [name=page]').selectOption(pageId);
      await page.locator('#lead-form [name=leadCustomer]').first().fill('SYNTHETIC lead');
      await page.locator('#lead-form [name=leadPhone]').first().fill('00000002');
      await page.locator('#lead-product-search').fill('SYNTH');
      await page.locator('#lead-product-results [data-product-result]').first().click();
      await page.locator('#lead-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.leads.length === 1);
      await page.locator('[data-core-call]').first().click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.leads[0]?.call_attempts === 1);
      assert.equal((await database.query('SELECT count(*)::int n FROM public.call_logs WHERE organization_id=$1', [org])).rows[0].n, 1);
    });
    await check('Reload preserves actual records and ignores legacy demo localStorage', async () => {
      await page.evaluate(() => {
        for (const key of ['orders', 'nexerp-orders', 'momo-orders']) localStorage.setItem(key, JSON.stringify([{ id: 'DEMO-POISON', amount: 999999999 }]));
      });
      await page.reload(); await page.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      assert.equal(await page.evaluate(() => window.momoCoreUi.snapshot.orders.length), 1);
      assert.equal(await page.locator('body').textContent().then(text => text.includes('DEMO-POISON')), false);
    });
    await check('Delivery and cashflow forms update server-calculated dashboard', async () => {
      await nav('delivery'); await page.locator('[data-core-delivery]').first().click();
      await page.locator('#core-action-form [name=status]').selectOption('in_transit');
      await page.locator('#core-action-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.deliveries[0]?.status === 'in_transit');
      await page.locator('[data-core-delivery]').first().click();
      await page.locator('#core-action-form [name=status]').selectOption('delivered');
      await page.locator('#core-action-form [type=submit]').click();
      await page.waitForFunction(() => window.momoCoreUi.snapshot.orders[0]?.status === 'delivered');
      await nav('finance'); await page.locator('#core-add-finance').click();
      await page.locator('#core-action-form [name=amount]').fill('24000');
      await page.locator('#core-action-form [name=description]').fill('Synthetic receipt');
      const order = await page.evaluate(() => window.momoCoreUi.snapshot.orders[0].id);
      await page.locator('#core-action-form [name=order_id]').selectOption(order);
      await page.locator('#core-action-form [type=submit]').click();
      await page.waitForFunction(() => Number(window.momoCoreUi.snapshot.summary.finance.income) === 24000);
      await nav('dashboard'); assert.equal((await page.locator('#dashboard-sales').textContent()).replace(/\D/gu, ''), '24000');
    });
    await check('Catalog stock includes balances outside the latest 500 inventory rows', async () => {
      // The original SKU's 8 units and a second SKU's 7 older units are both
      // outside the first inventory page. Only the second SKU has recent rows.
      const second = randomUUID();
      await database.query(`INSERT INTO public.products(id, organization_id, sku, name)
        VALUES ($1, $2, 'SYNTH-STOCK-LIMIT', 'SYNTHETIC stock limit')`, [second, org]);
      await database.query(`INSERT INTO public.inventory_balances(organization_id, warehouse_id, product_id, quantity)
        SELECT $1, id, $2, 7 FROM public.warehouses WHERE organization_id = $1`, [org, second]);
      await database.query(`WITH extra AS (
        INSERT INTO public.warehouses(organization_id, name)
        SELECT $1, 'SYNTHETIC stock location ' || n FROM generate_series(1, 500) AS n
        RETURNING id
      ) INSERT INTO public.inventory_balances(organization_id, warehouse_id, product_id, quantity)
        SELECT $1, id, $2, 1 FROM extra`, [org, second]);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      await nav('products');
      const sample = await page.evaluate(() => {
        const { limited, balances } = window.momoCoreUi.snapshot;
        return { limited: limited.balances, rows: balances.length, products: [...new Set(balances.map(row => row.product_id))] };
      });
      assert.deepEqual(sample, { limited: true, rows: 500, products: [second] });
      for (const [sku, expected] of [['SYNTH-E2E-001', '8 ш'], ['SYNTH-STOCK-LIMIT', '507 ш']]) {
        const card = page.locator('#product-grid .product-card').filter({ hasText: sku });
        assert.equal(await card.locator('.product-price span').innerText(), expected);
        const inventoryRow = page.locator('#inventory-list .inventory-item').filter({ hasText: sku });
        assert.equal(await inventoryRow.locator('b').textContent(), expected);
      }
    });
    await check('Dashboard and warehouse count active SKUs across all stock locations, including missing balances', async () => {
      await database.query(`INSERT INTO public.products(organization_id, sku, name, is_active)
        VALUES ($1, 'SYNTH-LOW', 'SYNTHETIC low', true),
               ($1, 'SYNTH-EMPTY', 'SYNTHETIC empty', true),
               ($1, 'SYNTH-ARCHIVED', 'SYNTHETIC archived', false)`, [org]);
      await database.query(`INSERT INTO public.inventory_balances(organization_id, warehouse_id, product_id, quantity)
        SELECT p.organization_id, w.id, p.id, 2
        FROM public.products p CROSS JOIN (
          SELECT id FROM public.warehouses WHERE organization_id = $1 ORDER BY id LIMIT 2
        ) w
        WHERE p.organization_id = $1 AND p.sku IN ('SYNTH-LOW', 'SYNTH-ARCHIVED')`, [org]);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      await nav('dashboard');
      // 8 and 507 units are healthy, 2 + 2 is low, and the empty SKU has zero.
      assert.equal(await page.locator('#dashboard-low-stock').innerText(), '1');
      await nav('warehouse');
      assert.equal(await page.locator('#product-count').innerText(), '4');
      assert.equal(await page.locator('#out-count').innerText(), '1');
    });
    await check('Catalog pages and searches all 506 equal-name active SKUs with stable order and stock', async () => {
      const name = 'SYNTHETIC paging fixture';
      const category = (await database.query('INSERT INTO public.categories(organization_id, name) VALUES ($1, $2) RETURNING id',
        [org, 'SYNTHETIC paging category'])).rows[0].id;
      await database.query(`INSERT INTO public.products(organization_id, sku, name, sale_price, discount_price)
        SELECT $1, 'SYNTH-PAGE-' || lpad(n::text, 4, '0'), $2, 9200, 8700 FROM generate_series(1, 506) AS n`, [org, name]);
      const renamed = 'MiXeD%_*,("Q\\Z")';
      await database.query('INSERT INTO public.products(organization_id, sku, name) VALUES ($1, $2, $3)',
        [org, 'SYNTH-PAGE-NEAR-MATCH', renamed.replace('%_*', 'ABC')]);
      const expected = (await database.query(`SELECT id, sku FROM public.products
        WHERE organization_id = $1 AND name = $2 ORDER BY name, id`, [org, name])).rows;
      const last = expected.at(-1);
      await database.query(`INSERT INTO public.inventory_balances(organization_id, warehouse_id, product_id, quantity)
        SELECT $1, id, $2, 3 FROM public.warehouses WHERE organization_id = $1 ORDER BY id LIMIT 2`, [org, last.id]);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      await nav('products');
      const search = page.locator('#product-search');
      const cards = page.locator('#product-grid .product-body > p');
      const next = page.locator('#product-next'), previous = page.locator('#product-prev');
      const assertPage = async rows => {
        await page.waitForFunction(firstSku =>
          document.querySelector('#product-grid .product-body > p')?.textContent === firstSku, rows[0].sku);
        assert.deepEqual(await cards.allTextContents(), rows.map(row => row.sku));
      };
      await search.fill(name);
      const size = 24;
      for (let offset = 0; offset < expected.length; offset += size) {
        if (offset > 0) await next.click();
        await assertPage(expected.slice(offset, offset + size));
        if (offset === 0) assert.equal(await previous.isDisabled(), true);
      }
      assert.equal(await next.isDisabled(), true);
      const lastCard = page.locator('#product-grid .product-card').filter({ hasText: last.sku });
      assert.equal(await lastCard.locator('.product-price span').innerText(), '6 ш');
      await previous.click();
      await assertPage(expected.slice(480, 504));
      await next.click();
      await lastCard.locator('[data-edit-product]').click();
      const form = page.locator('#product-form');
      assert.equal(await form.locator('[name=id]').inputValue(), last.id);
      assert.equal(Number(await form.locator('[name=price]').inputValue()), 9200);
      assert.equal(Number(await form.locator('[name=discountPrice]').inputValue()), 8700);
      assert.equal(Number(await form.locator('[name=stock]').inputValue()), 6);
      await form.locator('[name=category_id]').selectOption(category);
      await form.locator('[name=name]').fill(renamed);
      await form.locator('[type=submit]').click();
      await form.waitFor({ state: 'hidden' });
      const saved = await database.query('SELECT id, sku, name, category_id FROM public.products WHERE organization_id=$1 AND (sku=$2 OR name=$3)',
        [org, last.sku, renamed]);
      assert.deepEqual(saved.rows, [{ ...last, name: renamed, category_id: category }]);
      await search.fill(last.sku);
      await assertPage([last]);
      assert.equal(await previous.isDisabled(), true);
      assert.equal(await next.isDisabled(), true);
      await search.fill('SYNTH-PAGE-NEAR-MATCH');
      await assertPage([{ sku: 'SYNTH-PAGE-NEAR-MATCH' }]);
      await search.fill(renamed.toLowerCase());
      await assertPage([last]);
      await search.fill('');
      await page.waitForFunction(() => document.querySelectorAll('#product-grid .product-card').length === 24);
      await page.locator('#category-filter').selectOption(category);
      await assertPage([last]);
    });
    await check('Order and lead pickers find an older SKU and retain its discounted price through conversion', async () => {
      const sku = 'SYNTH-E2E-001', unitPrice = 9500;
      const product = (await database.query(`UPDATE public.products SET discount_price=$3
        WHERE organization_id=$1 AND sku=$2 RETURNING id, name`, [org, sku, unitPrice])).rows[0];
      const warehouse = (await database.query(`SELECT warehouse_id FROM public.inventory_balances
        WHERE organization_id=$1 AND product_id=$2`, [org, product.id])).rows[0].warehouse_id;
      const outsideSnapshot = await page.evaluate(id => {
        const { products, limited } = window.momoCoreUi.snapshot;
        return limited.products && products.length === 500 && !products.some(item => item.id === id);
      }, product.id);
      assert.equal(outsideSnapshot, true);

      async function pickProduct(kind) {
        await page.locator(`#${kind}-product-search`).fill(sku.toLowerCase());
        await page.locator(`#${kind}-product-results [data-product-result="${product.id}"]`).click();
        assert.equal(await page.locator(`#${kind}-form [name=productId]`).inputValue(), product.id);
      }
      const order = page.locator('#order-form');
      async function submitOrder(quantity, phone, leadId) {
        assert.equal(await order.locator('[name=productId]').inputValue(), product.id);
        assert.equal(Number(await order.locator('[name=amount]').inputValue()), unitPrice);
        await order.locator('[name=address]').fill('SYNTHETIC picker test address');
        await order.locator('[name=warehouse_id]').selectOption(warehouse);
        await order.locator('[name=quantity]').fill(String(quantity));
        const total = quantity * unitPrice;
        assert.equal(Number(await order.locator('[name=amount]').inputValue()), total);
        assert.equal(Number(await order.locator('[name=collectAmount]').inputValue()), total);
        await order.locator('[type=submit]').click();
        await order.waitFor({ state: 'hidden' });
        const saved = await database.query(`SELECT o.lead_id, i.product_id, i.quantity, i.unit_price::int,
          o.product_total::int, o.collect_amount::int FROM public.orders o
          JOIN public.order_items i ON i.order_id=o.id WHERE o.organization_id=$1 AND o.phone_normalized=$2`, [org, phone]);
        assert.deepEqual(saved.rows, [{ lead_id: leadId, product_id: product.id, quantity,
          unit_price: unitPrice, product_total: total, collect_amount: total }]);
      }

      await nav('orders');
      await page.locator('[data-open-order]:visible').first().click();
      await order.locator('[name=customer]').fill('SYNTHETIC direct picker order');
      await order.locator('[name=phone]').fill('00000003');
      await pickProduct('order');
      await submitOrder(2, '00000003', null);
      await page.waitForFunction(() => window.momoCoreUi.snapshot.orders.length === 2);
      await nav('leads');
      await page.locator('#open-lead').click();
      const lead = page.locator('#lead-form'), leadPhone = '00000004';
      const pageId = await page.evaluate(() => window.momoCoreUi.snapshot.pages[0].id);
      await lead.locator('[name=page]').selectOption(pageId);
      await lead.locator('[name=leadCustomer]').first().fill('SYNTHETIC converted picker order');
      await lead.locator('[name=leadPhone]').first().fill(leadPhone);
      await pickProduct('lead');
      await lead.locator('[type=submit]').click();
      await lead.waitFor({ state: 'hidden' });
      const savedLead = (await database.query(`SELECT id, product_id FROM public.leads
        WHERE organization_id=$1 AND phone_normalized=$2`, [org, leadPhone])).rows[0];
      assert.equal(savedLead.product_id, product.id);
      await page.locator(`[data-core-convert="${savedLead.id}"]`).click();
      await page.waitForFunction(name => document.querySelector('#order-product-search').value === name, product.name);
      await submitOrder(3, leadPhone, savedLead.id);
      await page.waitForFunction(() => window.momoCoreUi.snapshot.orders.length === 3);
    });
    await check('Inventory picker posts an older SKU to the selected warehouse and preserves stock elsewhere', async () => {
      const sku = 'SYNTH-E2E-001';
      const productId = (await database.query('SELECT id FROM public.products WHERE organization_id=$1 AND sku=$2', [org, sku])).rows[0].id;
      assert.equal(await page.evaluate(id => {
        const { products, limited } = window.momoCoreUi.snapshot;
        return limited.products && products.length === 500 && !products.some(product => product.id === id);
      }, productId), true);
      const balances = async () => (await database.query(`SELECT warehouse_id, quantity::int FROM public.inventory_balances
        WHERE organization_id=$1 AND product_id=$2 ORDER BY warehouse_id`, [org, productId])).rows;
      const before = await balances();
      await nav('warehouse');
      await page.locator('#core-adjust-inventory').click();
      const form = page.locator('#core-action-form');
      const warehouses = form.locator('[name=warehouse_id]');
      const defaultWarehouse = await warehouses.inputValue();
      const warehouseId = (await warehouses.locator('option').evaluateAll(options => options.map(option => option.value)))
        .find(id => id && id !== defaultWarehouse && !before.some(balance => balance.warehouse_id === id));
      assert.ok(warehouseId, 'A second synthetic warehouse should have no stock for this SKU');
      await warehouses.selectOption(warehouseId);
      const search = form.locator('#movementProductSearch');
      const result = form.locator(`[data-product-result="${productId}"]`);
      const selection = form.locator('[name=product_id]');
      await search.fill(sku.toLowerCase());
      await result.click();
      assert.equal(await selection.inputValue(), productId);
      const note = 'Synthetic receipt beyond the 500-product snapshot';
      await form.locator('[name=quantity_delta]').fill('4');
      await form.locator('[name=note]').fill(note);
      await search.fill('SYNTHETIC-MISSING-SKU');
      assert.equal(await selection.inputValue(), '');
      await form.evaluate(element => element.requestSubmit());
      assert.equal(await form.isVisible(), true);
      await search.fill(sku);
      await result.click();
      await form.locator('[type=submit]').click();
      await form.waitFor({ state: 'hidden' });
      const movements = await database.query(`SELECT product_id, warehouse_id, quantity_delta::int, movement_type
        FROM public.inventory_movements WHERE organization_id=$1 AND note=$2`, [org, note]);
      assert.deepEqual(movements.rows, [{ product_id: productId, warehouse_id: warehouseId, quantity_delta: 4, movement_type: 'income' }]);
      const after = await balances();
      assert.deepEqual(after.filter(row => row.warehouse_id === warehouseId), [{ warehouse_id: warehouseId, quantity: 4 }]);
      assert.deepEqual(after.filter(row => row.warehouse_id !== warehouseId), before);
    });
    const otherOrg = randomUUID();
    await check('Downloaded order CSV matches every permitted non-demo order across the 500-row boundary', async () => {
      await database.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3)',
        [otherOrg, 'SYNTHETIC export control', 'synthetic-export-' + otherOrg]);
      // All bulk fixtures share a timestamp, including both sides of page boundaries.
      await database.query(`INSERT INTO public.orders
        (organization_id,customer_name,phone,phone_normalized,delivery_address,created_at,is_demo)
        SELECT CASE WHEN i=1007 THEN $2::uuid ELSE $1::uuid END,
          CASE WHEN i=1 THEN '=SYNTHETIC "quoted", customer' ELSE 'SYNTHETIC export ' || i END,
          '00000009','00000009','SYNTHETIC address','2026-01-01T00:00:00Z',i=1006
        FROM generate_series(1,1007) i`, [org, otherOrg]);
      const expected = await database.query(`SELECT 'ORD-' || order_number AS label FROM public.orders
        WHERE organization_id=$1 AND NOT is_demo ORDER BY order_number DESC`, [org]);
      assert.ok(expected.rowCount > 1000);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.limited.orders === true);
      assert.equal(await page.evaluate(() => window.momoCoreUi.snapshot.orders.length), 500);
      await nav('reports');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('[data-core-report="orders"]').click(),
      ]);
      assert.match(download.suggestedFilename(), /^momo-orders-\d{4}-\d{2}-\d{2}\.csv$/u);
      const csv = await readFile(await download.path(), 'utf8');
      const [header, ...records] = csv.replace(/^\uFEFF/u, '').split('\r\n');
      assert.equal(header, '"order","customer","phone","status","total","collect","createdAt"');
      const labels = records.map(row => /^"(ORD-\d+)",/u.exec(row)?.[1]);
      assert.deepEqual(labels, expected.rows.map(row => row.label));
      assert.ok(records.some(row => row.includes(`,"'=SYNTHETIC ""quoted"", customer","00000009",`)));
      report.exportedOrderCount = labels.length;
    });
    const orderNeedle = 'SYNTHETIC order literal %_*,"\\)', orderAddress = 'SYNTHETIC distant order address';
    let oldOrder, recentBigintOrder;
    const findOrders = async (search, status = '') => {
      await page.locator('#status-filter').selectOption(status);
      await page.locator('#order-search').fill(search);
      await page.waitForFunction(({ search, status }) => {
        const result = window.momoCoreUi?.orderPage;
        return result?.search === search && result.status === status;
      }, { search, status });
      return page.evaluate(() => window.momoCoreUi.orderPage);
    };
    await check('Order pages cover every permitted non-demo row and preserve bigint order numbers', async () => {
      const product = (await database.query(`INSERT INTO public.products(organization_id,sku,name,sale_price)
        VALUES($1,'SYNTHETIC-ORDER-LOOKUP','SYNTHETIC order product needle',5) RETURNING id`, [org])).rows[0];
      oldOrder = (await database.query(`INSERT INTO public.orders
        (organization_id,order_number,customer_name,phone,phone_normalized,delivery_address,status,product_total,collect_amount,created_at)
        OVERRIDING SYSTEM VALUE VALUES($1,9007199254740993,$2,'00000008','00000008',$3,'preparing',5,5,'2020-01-01T00:00:00Z')
        RETURNING id,order_number::text`, [org, orderNeedle, orderAddress])).rows[0];
      recentBigintOrder = (await database.query(`INSERT INTO public.orders
        (organization_id,order_number,customer_name,phone,phone_normalized,delivery_address)
        OVERRIDING SYSTEM VALUE VALUES($1,9007199254740995,'SYNTHETIC recent bigint order','00000007','00000007','SYNTHETIC recent bigint address')
        RETURNING id,order_number::text`, [org])).rows[0];
      await database.query(`INSERT INTO public.order_items(organization_id,order_id,product_id,quantity,unit_price)
        VALUES($1,$2,$3,1,5)`, [org, oldOrder.id, product.id]);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready');
      assert.equal(await page.evaluate(id => window.momoCoreUi.snapshot.orders.some(row => row.id === id), oldOrder.id), false);
      assert.equal(await page.evaluate(id => window.momoCoreUi.snapshot.orders.find(row => row.id === id)?.order_number, recentBigintOrder.id), '9007199254740995');
      assert.equal(await page.locator('#recent-orders .order-id').first().textContent(), 'ORD-9007199254740995');
      await nav('orders');
      const expected = (await database.query(`SELECT o.id,o.order_number::text FROM public.orders o
        WHERE o.organization_id=$1 AND NOT o.is_demo ORDER BY o.order_number DESC,o.id DESC`, [org])).rows;
      const first = await findOrders('');
      assert.equal(first.total, expected.length);
      assert.equal(first.rows[0].order_number, '9007199254740995');
      assert.equal(await page.locator('#orders-table .order-id').first().textContent(), 'ORD-9007199254740995');
      const actual = [];
      for (let number = 1; number <= first.pages; number++) {
        await page.waitForFunction(number => window.momoCoreUi?.orderPage?.page === number, number);
        actual.push(...await page.evaluate(() => window.momoCoreUi.orderPage.rows.map(row => ({ id: row.id, order_number: row.order_number }))));
        if (number < first.pages) await page.locator('#order-next').click();
      }
      const mismatch = actual.findIndex((row, index) => row.id !== expected[index]?.id || row.order_number !== expected[index]?.order_number);
      report.orderPaginationComparison = { actualCount: actual.length, expectedCount: expected.length,
        ...(mismatch < 0 ? {} : { firstMismatch: { index: mismatch, actual: actual[mismatch], expected: expected[mismatch] ?? null } }) };
      assert.equal(actual.length, expected.length, 'Order pagination must return the exact authorized row count');
      assert.equal(mismatch, -1, 'Order pagination differs: ' + JSON.stringify(report.orderPaginationComparison.firstMismatch ?? null));
      assert.deepEqual(actual, expected);
      assert.equal(await page.locator('#order-next').isDisabled(), true);
      await page.locator('#order-prev').click();
      await page.waitForFunction(number => window.momoCoreUi?.orderPage?.page === number, first.pages - 1);
      report.paginatedOrderCount = actual.length;
      report.bigintOrderNumberPreserved = true;
    });
    await check('Order search finds pre-snapshot rows by literal customer, phone, address, product and exact number', async () => {
      for (const search of [orderNeedle, orderAddress, 'SYNTHETIC-ORDER-LOOKUP', 'SYNTHETIC order product needle', 'ORD-9007199254740993']) {
        const result = await findOrders(search);
        const diagnostic = JSON.stringify({ search, total: result.total, ids: result.rows.map(row => row.id) });
        assert.equal(result.total, 1, 'Unique order search: ' + diagnostic);
        assert.equal(result.rows[0].id, oldOrder.id, diagnostic);
      }
      // A numeric term intentionally matches either a phone or that exact order
      // number. Verify both branches rather than assuming phone searches are unique.
      const phoneResult = await findOrders('00000008');
      const phoneExpected = (await database.query(`SELECT o.id FROM public.orders o
        WHERE o.organization_id=$1 AND NOT o.is_demo AND (o.phone_normalized='00000008' OR o.order_number=8)
        ORDER BY o.order_number DESC,o.id DESC`, [org])).rows.map(row => row.id);
      assert.ok(phoneExpected.includes(oldOrder.id));
      assert.equal(phoneResult.total, phoneExpected.length, 'Numeric phone/order search count');
      assert.deepEqual(phoneResult.rows.map(row => row.id), phoneExpected, 'Numeric phone/order search IDs');
      const filtered = await findOrders(orderNeedle, 'new');
      assert.equal(filtered.total, 0);
      const found = await findOrders(orderNeedle, 'preparing');
      assert.equal(found.rows[0].id, oldOrder.id);
      await page.locator(`#orders-table [data-core-order="${oldOrder.id}"]`).click();
      const note = 'SYNTHETIC paged old-row edit';
      await page.locator('#core-action-form [name=note]').fill(note);
      await page.locator('#core-action-form [type=submit]').click();
      await page.locator('#core-action-modal').waitFor({ state: 'hidden' });
      const saved = await database.query('SELECT id,note,status,order_number::text FROM public.orders WHERE id=$1', [oldOrder.id]);
      assert.deepEqual(saved.rows, [{ id: oldOrder.id, note, status: 'preparing', order_number: '9007199254740993' }]);
    });
    await check('Late real order responses cannot replace newer search or changed actor/organization context', async () => {
      await findOrders('');
      const pattern = stack.apiUrl + '/rest/v1/orders?*';
      async function holdSearch(term, action) {
        let release, arrived;
        const held = new Promise(done => { release = done; });
        const started = new Promise(done => { arrived = done; });
        let captured = false;
        const matches = address => new URL(address).searchParams.get('or')?.includes(term);
        const handler = async route => {
          if (!captured && matches(route.request().url())) { captured = true; arrived(); await held; }
          await route.continue();
        };
        await page.route(pattern, handler);
        try {
          await page.locator('#order-search').fill(term);
          await Promise.race([started, sleep(10000).then(() => { throw new Error('Delayed order request did not arrive'); })]);
          await action(async () => {
            const response = page.waitForResponse(response => response.url().startsWith(stack.apiUrl + '/rest/v1/orders?') && matches(response.url()));
            release();
            await (await response).finished();
            await sleep(150);
          });
        } finally { release(); await page.unroute(pattern, handler); }
      }
      await holdSearch('SYNTHETIC export 999', async release => {
        const newer = await findOrders(orderAddress);
        assert.equal(newer.rows[0].id, oldOrder.id);
        await release();
        const current = await page.evaluate(() => window.momoCoreUi.orderPage);
        assert.equal(current.search, orderAddress); assert.equal(current.total, 1);
        assert.equal(current.rows[0].id, oldOrder.id);
      });
      for (const key of ['id', 'organizationId']) {
        await holdSearch('SYNTHETIC export 998', async release => {
          const original = await page.evaluate(key => {
            const profile = window.nexerpAuth.profile, original = profile[key];
            profile[key] = '00000000-0000-4000-8000-000000000099'; return original;
          }, key);
          try {
            await release();
            assert.equal(await page.evaluate(() => window.momoCoreUi.orderPage), null);
            assert.equal(await page.locator('#orders-table [data-core-order]').count(), 0);
          } finally { await page.evaluate(({ key, original }) => { window.nexerpAuth.profile[key] = original; }, { key, original }); }
        });
        await findOrders(orderAddress);
      }
      await findOrders('');
    });
    await check('Order-only reader gets full filtered counts and no misleading capped status totals', async () => {
      const orderReaderRole = randomUUID();
      await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$2,'SYNTHETIC order-only reader')", [orderReaderRole, org]);
      await database.query("INSERT INTO public.role_permissions(role_id,permission_code) VALUES($1,'orders.read')", [orderReaderRole]);
      await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2 AND role_id=$3', [orderReaderRole, delegatedUsers.other.id, delegatedRoles.employee]);
      const reader=await loginSyntheticPage(delegatedUsers.other);const readerPage=reader.localPage;activePage=readerPage;
      try {
        await readerPage.reload();
        await readerPage.waitForFunction(() => window.momoCoreUi?.snapshot?.status === 'ready' && window.momoCoreUi?.orderPage?.total > 1000);
        assert.equal(await readerPage.evaluate(() => window.momoCoreUi.snapshot.summary), null);
        assert.equal(await readerPage.evaluate(() => window.momoCoreUi.snapshot.limited.orders), true);
        assert.ok((await readerPage.locator('#result-count').textContent()).includes(String(report.paginatedOrderCount)));
        assert.deepEqual(await readerPage.locator('#view-orders [data-order-count]').allTextContents(), ['—', '—', '—', '—']);
        assert.equal(await readerPage.locator('#orders-table [data-core-order]').count(), 0);
        await database.query("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_code='orders.read'", [orderReaderRole]);
        const revoked = await readerPage.evaluate(async () => {
          const { data, error } = await window.nexerpAuth.client.from('orders').select('id');
          return { count: data?.length, code: error?.code ?? null };
        });
        assert.deepEqual(revoked, { count: 0, code: null });
      } finally {
        await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2 AND role_id=$3', [delegatedRoles.employee, delegatedUsers.other.id, orderReaderRole]);
        await reader.browserContext.close();activePage=page;
      }
    });
    await check('Delivery CSV includes every permitted non-demo delivery without order read access', async () => {
      // The preceding bulk order fixture includes a demo order and another organization's order.
      await database.query(`INSERT INTO public.deliveries(organization_id,order_id,status,courier_id,created_at)
        SELECT o.organization_id,o.id,
          CASE WHEN o.organization_id=$1 AND o.order_number%2=0 THEN 'assigned' ELSE 'pending' END,
          CASE WHEN o.organization_id=$1 AND o.order_number%2=0 THEN $2::uuid END,'2026-01-01T00:00:00Z'
        FROM public.orders o WHERE NOT EXISTS (SELECT 1 FROM public.deliveries d WHERE d.order_id=o.id)`, [org, user]);
      const expected = await database.query(`SELECT d.order_id,d.status,d.courier_id,d.delivered_at
        FROM public.deliveries d JOIN public.orders o ON d.order_id=o.id AND o.organization_id=d.organization_id
        WHERE d.organization_id=$1 AND NOT o.is_demo ORDER BY d.order_id DESC`, [org]);
      assert.ok(expected.rowCount > 1000);
      const controls = await database.query(`SELECT count(*) FILTER (WHERE o.is_demo AND o.organization_id=$1)::int AS demo,
        count(*) FILTER (WHERE o.organization_id<>$1)::int AS foreign_tenant
        FROM public.deliveries d JOIN public.orders o ON d.order_id=o.id`, [org]);
      assert.deepEqual(controls.rows, [{ demo: 1, foreign_tenant: 1 }]);

      await database.query("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_code='orders.read'", [role]);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.limited.deliveries === true);
      assert.equal(await page.evaluate(() => window.momoCoreUi.snapshot.deliveries.length), 500);
      await nav('reports');
      assert.equal(await page.locator('[data-core-report="orders"]').isDisabled(), true);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('[data-core-report="deliveries"]').click(),
      ]);
      assert.match(download.suggestedFilename(), /^momo-deliveries-\d{4}-\d{2}-\d{2}\.csv$/u);
      const csv = await readFile(await download.path(), 'utf8');
      const [header, ...records] = csv.replace(/^\uFEFF/u, '').split('\r\n');
      assert.equal(header, '"orderId","status","courierId","deliveredAt"');
      const fields = records.map(record => {
        const match = /^"([^"]+)","([^"]+)","([^"]*)","([^"]*)"$/u.exec(record);
        assert.ok(match, 'Each delivery record has four quoted fields');
        return [match[1], match[2], match[3], match[4] ? new Date(match[4]).toISOString() : ''];
      });
      const labels = { pending: 'Хүлээгдэж буй', assigned: 'Хуваарилсан', delivered: 'Хүргэгдсэн' };
      assert.deepEqual(fields, expected.rows.map(row => [row.order_id, labels[row.status], row.courier_id ?? '', row.delivered_at?.toISOString() ?? '']));
      report.exportedDeliveryCount = records.length;
    });
    await check('Delivery export view enforces tenant and revoked grants on direct authenticated reads', async () => {
      const countVisible = () => page.evaluate(async () => {
        const { count, error } = await window.nexerpAuth.client.from('core_delivery_export')
          .select('order_id', { head: true, count: 'exact' });
        if (error) throw new Error(error.code);
        return count;
      });
      assert.equal(await countVisible(), report.exportedDeliveryCount);
      await database.query("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_code='deliveries.read'", [role]);
      assert.equal(await countVisible(), 0);
    });
    await check('Cashflow CSV matches all permitted non-demo receipts and expenses in ledger order', async () => {
      const otherUser = await admin.auth.admin.createUser({ email: 'cashflow-control@example.invalid',
        email_confirm: true, app_metadata: { organization_id: otherOrg } });
      assert.equal(otherUser.error, null);
      const otherUserId = otherUser.data.user.id;
      await database.query('UPDATE public.profiles SET organization_id=$1 WHERE id=$2', [otherOrg, otherUserId]);
      // The microsecond timestamp is identical on both sides of the page boundary.
      await database.query(`INSERT INTO public.finance_entries
        (organization_id, created_by, entry_type, amount, description, occurred_at, is_demo)
        SELECT CASE WHEN i=1007 THEN $3::uuid ELSE $1::uuid END,
          CASE WHEN i=1007 THEN $4::uuid ELSE $2::uuid END,
          CASE WHEN i%2=0 THEN 'income' ELSE 'expense' END, i+0.25,
          CASE WHEN i=1 THEN '=SYNTHETIC "quoted", receipt' ELSE 'SYNTHETIC cashflow ' || i END,
          '2025-01-01T00:00:00.000123Z', i=1006 FROM generate_series(1,1007) i`, [org, user, otherOrg, otherUserId]);
      await database.query("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_code='finance.manage'", [role]);
      const expected = await database.query(`SELECT entry_type,amount,description,occurred_at FROM public.finance_entries
        WHERE organization_id=$1 AND NOT is_demo ORDER BY occurred_at DESC,id DESC`, [org]);
      assert.ok(expected.rowCount > 1000);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.limited.finance === true);
      assert.equal(await page.evaluate(() => window.momoCoreUi.snapshot.finance.length), 500);
      await nav('reports');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.locator('[data-core-report="finance"]').click(),
      ]);
      assert.match(download.suggestedFilename(), /^momo-finance-\d{4}-\d{2}-\d{2}\.csv$/u);
      const csv = await readFile(await download.path(), 'utf8');
      const [header, ...records] = csv.replace(/^\uFEFF/u, '').split('\r\n');
      assert.equal(header, '"type","amount","description","occurredAt"');
      assert.equal(records.length, expected.rowCount);
      for (const [index, record] of records.entries()) {
        const match = /^"(income|expense)","([\d.]+)","((?:[^"]|"")*)","([^"]+)"$/u.exec(record);
        assert.ok(match, 'Each cashflow record has four quoted fields');
        const row = expected.rows[index];
        const description = row.description.startsWith('=') ? "'" + row.description : row.description;
        assert.deepEqual([match[1], Number(match[2]), match[3].replaceAll('""', '"'), new Date(match[4]).toISOString()],
          [row.entry_type, Number(row.amount), description, row.occurred_at.toISOString()]);
      }
      report.exportedFinanceCount = records.length;
    });
    await check('Removing canonical finance role denies ledger reads despite cached UI capability and valid JWT', async () => {
      let financeRole = (await database.query("SELECT id FROM public.roles WHERE organization_id=$1 AND is_system AND preset_key='finance'", [org])).rows[0]?.id;
      if (!financeRole) {
        financeRole = randomUUID();
        await database.query("INSERT INTO public.roles(id,organization_id,name,is_system,preset_key,role_type) VALUES($1,$2,'SYNTHETIC finance staff',true,'finance','finance')", [financeRole, org]);
      }
      const target = delegatedUsers.other;
      await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2', [financeRole, target.id]);
      const finance = await loginSyntheticPage(target);
      try {
        const countLedger = () => finance.localPage.evaluate(async () => {
          const { error, count } = await window.nexerpAuth.client.from('finance_entries').select('id', { count: 'exact', head: true }).eq('is_demo', false);
          if (error) throw new Error(error.code); return count;
        });
        assert.equal(await finance.localPage.evaluate(() => window.nexerpAuth.reportingCapabilities.can_view_finance), true);
        assert.equal(await countLedger(), report.exportedFinanceCount);
        // Deliberately keep the synthetic session alive: authorization must
        // re-evaluate the role, even before normal session revocation occurs.
        await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2', [delegatedRoles.employee, target.id]);
        assert.equal(await countLedger(), 0);
      } finally {
        await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2', [delegatedRoles.employee, target.id]);
        await finance.browserContext.close(); activePage = page;
      }
    });
    await check('Inventory CSV matches tenant balances across warehouse and product page boundaries', async () => {
      // More than one page shares the first warehouse key. Other warehouses reuse the same product IDs.
      await database.query(`INSERT INTO public.inventory_balances(organization_id,warehouse_id,product_id,quantity)
        SELECT p.organization_id,w.id,p.id,row_number() OVER (ORDER BY p.id)::int - 1
        FROM public.products p CROSS JOIN (
          SELECT id FROM public.warehouses WHERE organization_id=$1 ORDER BY id DESC LIMIT 1
        ) w WHERE p.organization_id=$1 ON CONFLICT DO NOTHING`, [org]);
      await database.query(`WITH w AS (
          INSERT INTO public.warehouses(organization_id,name) VALUES($1,'SYNTHETIC export control') RETURNING id
        ), p AS (
          INSERT INTO public.products(organization_id,sku,name) VALUES($1,'SYNTH-FOREIGN','SYNTHETIC export control') RETURNING id
        ) INSERT INTO public.inventory_balances(organization_id,warehouse_id,product_id,quantity)
          SELECT $1,w.id,p.id,711 FROM w CROSS JOIN p`, [otherOrg]);
      const expected = await database.query(`SELECT warehouse_id,product_id,quantity FROM public.inventory_balances
        WHERE organization_id=$1 ORDER BY warehouse_id DESC,product_id DESC`, [org]);
      assert.ok(expected.rowCount > 1000);
      await page.reload();
      await page.waitForFunction(() => window.momoCoreUi?.snapshot?.limited.balances === true);
      assert.equal(await page.evaluate(() => window.momoCoreUi.snapshot.balances.length), 500);
      const downloadBalances = async selector => {
        const [download] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
        assert.match(download.suggestedFilename(), /^momo-inventory-\d{4}-\d{2}-\d{2}\.csv$/u);
        const csv = await readFile(await download.path(), 'utf8');
        const [header, ...records] = csv.replace(/^\uFEFF/u, '').split('\r\n');
        assert.equal(header, '"warehouseId","productId","quantity"');
        assert.deepEqual(records, expected.rows.map(row => '"' + row.warehouse_id + '","' + row.product_id + '","' + row.quantity + '"'));
      };
      await nav('reports');
      await downloadBalances('[data-core-report="inventory"]');
      const readerRole = randomUUID();
      await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$2,'Synthetic inventory reader')", [readerRole, org]);
      await database.query("INSERT INTO public.role_permissions(role_id,permission_code) VALUES($1,'inventory.read')", [readerRole]);
      await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2 AND role_id=$3', [readerRole, delegatedUsers.other.id, delegatedRoles.employee]);
      const reader=await loginSyntheticPage(delegatedUsers.other);
      const readerPage=reader.localPage;activePage=readerPage;
      try {
        await readerPage.reload();
        await readerPage.waitForFunction(() => window.momoCoreUi?.snapshot?.limited.balances === true);
        assert.equal(await readerPage.locator('.nav-item[data-view=reports]').isHidden(), true);
        await acknowledgeIntro(readerPage);await readerPage.locator('.nav-item[data-view=warehouse]').click();
        const [readerDownload]=await Promise.all([readerPage.waitForEvent('download'),readerPage.locator('#core-export-inventory').click()]);
        assert.match(readerDownload.suggestedFilename(),/^momo-inventory-/u);
        const readerCsv=await readFile(await readerDownload.path(),'utf8');assert.equal(readerCsv.replace(/^\uFEFF/u,'').split('\r\n').length,expected.rowCount+1);
        const visibleBalanceCount = () => readerPage.evaluate(async () => {
          const { count, error } = await window.nexerpAuth.client.from('inventory_balances')
            .select('product_id', { count: 'exact', head: true });
          if (error) throw new Error(error.code);
          return count;
        });
        assert.equal(await visibleBalanceCount(), expected.rowCount);
        await database.query("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_code='inventory.read'", [readerRole]);
        assert.equal(await visibleBalanceCount(), 0);
        report.exportedInventoryCount = expected.rowCount;
      } finally {
        await database.query('UPDATE public.user_roles SET role_id=$1 WHERE user_id=$2 AND role_id=$3', [delegatedRoles.employee, delegatedUsers.other.id, readerRole]);
        await reader.browserContext.close();activePage=page;
      }
    });
    await check('Permission revocation is enforced by PostgREST/RPC despite stale UI grants', async () => {
      await database.query("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_code='products.manage'", [role]);
      const denial = await page.evaluate(async () => {
        try { await window.momoCoreUi.service.saveProduct({ sku: 'REVOKED-E2E', name: 'Not written', sale_price: 1 }); return false; }
        catch (error) { return error.code === '42501'; }
      });
      assert.equal(denial, true);
      assert.equal((await database.query("SELECT count(*)::int n FROM public.products WHERE sku='REVOKED-E2E'")).rows[0].n, 0);
    });
    await check('Logout removes authorized shell and private client state', async () => {
      const navigation = page.waitForEvent('load');
      page.once('dialog', dialog => dialog.accept()); await page.locator('#auth-profile').click();
      await navigation;
      await page.locator('#login-form').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => window.nexerpAuth === undefined), true);
    });
    await check('Password recovery email stays in Mailpit and reset completes through real Auth', async () => {
      await page.locator('#login-form [name=email]').fill(email); await page.locator('#show-reset-password').click();
      await page.locator('#reset-password-form [type=submit]').click();
      await page.locator('#reset-success').waitFor({ state: 'visible' });
      const link = await readMailLink('recovery');
      await page.goto(link); await page.locator('#setup-password-form').waitFor({ state: 'visible' });
      await page.locator('#setup-password-form [name=password]').fill(nextPassword);
      await page.locator('#setup-password-form [name=confirmPassword]').fill(nextPassword);
      await page.locator('#setup-password-form [type=submit]').click();
      await page.waitForFunction(() => document.body.classList.contains('auth-ready'));
      const oldLogin = await createClient(stack.apiUrl, stack.publicKey, { auth: { persistSession: false } }).auth.signInWithPassword({ email, password: userPassword });
      assert.ok(oldLogin.error);
      const newLogin = await createClient(stack.apiUrl, stack.publicKey, { auth: { persistSession: false } }).auth.signInWithPassword({ email, password: nextPassword });
      assert.equal(newLogin.error, null);
    });
    await check('No unhandled browser error or backend mutation mock', async () => {
      assert.deepEqual(pageErrors, []);
      const unexpected = failedResponses.filter(item => !(
        (item.path === '/auth/v1/token' && item.status === 400) ||
        (item.path === '/functions/v1/invite-user' && item.status === 400) ||
        (item.path === '/functions/v1/report-analysis' && item.status === 503 && item.code === 'analysis_unavailable') ||
        (item.path === '/rest/v1/rpc/core_save_product' && item.status === 403)));
      assert.deepEqual(unexpected, []);
    });
    await mkdir(evidenceDirectory, { recursive: true });
    await page.screenshot({ path: join(evidenceDirectory, 'local-browser-dashboard.png'), fullPage: true });
    report.status = 'PASS'; report.counts = { pass: checks.length, fail: 0 };
  } catch (error) {
    report.status = 'FAIL'; report.failedStage = stage;
    report.failure = { code: error.code ?? error.name, message: safeMessage(error.message) };
    report.browserErrors = pageErrors;
    report.failedResponses = failedResponses;
    report.invitationTrace = invitationTrace;
    if (activePage && !activePage.isClosed()) {
      report.dom = await activePage.evaluate(() => ({
        bodyClass: document.body.className,
        loginError: document.querySelector('#auth-error')?.textContent,
        coreStatus: document.querySelector('#core-data-status')?.textContent,
        appAuthorized: !!window.nexerpAuth,
        coreSnapshotStatus: window.momoCoreUi?.snapshot?.status ?? null,
        coreErrors: window.momoCoreUi?.snapshot?.errors ?? null,
        invitationModalOpen: document.querySelector('#user-modal')?.classList.contains('open'),
        invitationSubmitDisabled: document.querySelector('#user-form [type=submit]')?.disabled,
        invalidInvitationFields: [...document.querySelectorAll('#user-form :invalid')].map(field => field.name),
      })).catch(() => null);
    }
    report.counts = { pass: checks.length, fail: 1 };
  } finally {
    const cleanupFailures = [];
    const clean = async (name, action) => { try { await action(); } catch { cleanupFailures.push(name); } };
    await clean('browser', async () => browser?.close());
    await clean('database', async () => database?.end());
    await clean('http-server', async () => {
      if (server?.listening) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
    });
    if (stack) await clean('owned-stack', async () => { await stack.stop(); report.ownedStackCleaned = !existingLocalStack; });
    report.cleanupFailures = cleanupFailures;
    if (cleanupFailures.length) { report.status = 'FAIL'; report.failedStage ??= 'cleanup'; }
  }
  if (reportPath) await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--docker-bin' || args[2] !== '--chromium') {
    console.error('Usage: node scripts/browser-erp-acceptance.mjs --docker-bin <local docker> --chromium <installed Chromium>'); process.exitCode = 2;
  } else {
    const result = await runBrowserAcceptance({ dockerBin: args[1], chromiumPath: args[3], reportPath: join(root, 'docs/evidence/browser-erp-acceptance.json') });
    console.log(JSON.stringify(result, null, 2)); if (result.status !== 'PASS') process.exitCode = 1;
  }
}
