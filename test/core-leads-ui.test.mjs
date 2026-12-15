// Synthetic browser only. No production credentials or external requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = new URL('../', import.meta.url);
const [html, app, ui, service, navigation, styles] = await Promise.all(['index.html','app.js','core-ui.js','core-service.js','navigation-policy.js','styles.css'].map(name => readFile(new URL('dist/' + name, root), 'utf8')));
let chromium; try { ({ chromium } = await import(process.env.MOMO_UI_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.MOMO_UI_PLAYWRIGHT_MODULE).href : 'playwright-core')); } catch {}
let executable = process.env.MOMO_UI_CHROMIUM_PATH;
if (!executable) for (const path of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']) { try { await access(path); executable = path; break; } catch {} }

test('lead UI searches beyond snapshot, pages and filters on server, preserves action stamps and discards stale responses', { skip: !chromium || !executable ? 'Local Chromium required' : false, timeout: 60000 }, async () => {
  const browser = await chromium.launch({ executablePath: executable, headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage(), errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, ''));
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: service });
    await page.addScriptTag({ content: navigation });
    await page.evaluate(() => {
      document.body.classList.remove('auth-pending'); document.body.classList.add('auth-ready');
      const org = '11111111-1111-4111-8111-111111111111', actor = '22222222-2222-4222-8222-222222222222', pageId = '33333333-3333-4333-8333-333333333333';
      const rows = Array.from({ length: 625 }, (_, i) => ({ id: '44444444-4444-4444-8444-' + String(i).padStart(12, '0'), customer_name: i === 520 ? 'SYNTHETIC beyond500 <img src=x>' : 'SYNTHETIC ' + i, phone_normalized: String(99000000 + i), comment: i === 520 ? 'verified older source' : '', status: i === 520 ? 'follow_up' : 'new', facebook_page_id: i === 520 ? pageId : null, product_id: null, assigned_operator_id: null, call_attempts: 0, created_at: '2026-12-15T01:00:00Z', updated_at: '2026-12-15T01:00:00.123456Z' }));
      const fixture = window.__leadFixture = { rows, queries: [], updates: [], allowed: true };
      window.nexerpAuth = { client: {}, profile: { id: actor, organizationId: org }, can: code => code === 'leads.read' ? fixture.allowed : ['leads.update','calls.create','pages.read'].includes(code) };
      window.MomoCoreService = class {
        constructor(auth) { this.auth = auth; this.client = auth.client; this.organizationId = org; }
        can(code) { return this.auth.can(code); }
        async loadSnapshot() { return { status: 'ready', products: [], productStock: {}, categories: [], orders: [], leads: rows.slice(0,500), pages: [{ id: pageId, name: 'SYNTHETIC Page', is_active: true }], warehouses: [], deliveries: [], finance: [], orderOptions: { warehouses: [] }, summary: null, errors: {}, totals: { leads: rows.length, orders: 0, products: 0 }, limited: { leads: true, orders: false }, loadedAt: '2026-12-15T01:00:00Z' }; }
        async loadLeadPage(query) {
          fixture.queries.push(structuredClone(query));
          let filtered = rows.filter(row => (!query.status || row.status === query.status) && (!query.facebookPageId || row.facebook_page_id === query.facebookPageId) && (!query.search || (row.customer_name + row.phone_normalized + row.comment).toLowerCase().includes(query.search.toLowerCase())) && (!query.phoneNumbers || query.phoneNumbers.includes(row.phone_normalized)));
          if (query.search === 'slow') { await new Promise(resolve => setTimeout(resolve, 450)); filtered = [{ ...rows[0], customer_name: 'STALE SLOW' }]; }
          return { rows: structuredClone(filtered.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)), total: filtered.length };
        }
        async loadCatalogPage() { return { rows: [], total: 0, productStock: {} }; }
        async updateLead(row, status) { fixture.updates.push({ row: structuredClone(row), status }); rows.find(item => item.id === row.id).status = status; return { id: row.id }; }
      };
    });
    await page.addScriptTag({ content: ui });
    await page.addScriptTag({ content: app });
    await page.waitForFunction(() => window.momoCoreUi?.leadPage?.total === 625);
    await page.evaluate(() => showView('leads'));
    assert.equal(await page.locator('#lead-total').textContent(), '625');
    assert.equal(await page.locator('#lead-new').textContent(), '—');
    assert.match(await page.locator('#lead-metrics-note').textContent(), /бүрэн уншигдаагүй/u);
    assert.equal(await page.locator('#leads-table tr').count(), 25);
    await page.locator('#lead-next').click();
    await page.waitForFunction(() => window.momoCoreUi.leadPage?.page === 2);
    assert.match(await page.locator('#leads-table tr').first().textContent(), /26/u);
    await page.locator('#lead-search').fill('beyond500');
    await page.waitForFunction(() => window.momoCoreUi.leadPage?.total === 1 && window.momoCoreUi.leadPage?.search === 'beyond500');
    assert.match(await page.locator('#leads-table').textContent(), /SYNTHETIC beyond500 <img src=x>/u);
    assert.equal(await page.locator('#leads-table img').count(), 0);
    await page.locator('#lead-page-filter').selectOption('33333333-3333-4333-8333-333333333333');
    await page.locator('#lead-status-filter').selectOption({ label: 'Дахин холбогдох' });
    await page.waitForFunction(() => window.momoCoreUi.leadPage?.status === 'follow_up' && window.momoCoreUi.leadPage?.facebookPageId === '33333333-3333-4333-8333-333333333333');
    await page.locator('[data-core-lead-status]').click();
    // A list refresh while the modal is open must retain the selected row's CAS stamp.
    await page.evaluate(() => { document.querySelector('#lead-search').value = 'absent'; document.querySelector('#lead-search').dispatchEvent(new Event('input')); });
    await page.waitForFunction(() => window.momoCoreUi.leadPage?.total === 0);
    await page.locator('#lead-status-form [name=status]').selectOption({ label: 'Эргээд залгах' });
    await page.locator('#lead-status-form [type=submit]').click();
    await page.waitForFunction(() => window.__leadFixture.updates.length === 1);
    const update = await page.evaluate(() => window.__leadFixture.updates[0]);
    assert.equal(update.row.id, '44444444-4444-4444-8444-000000000520');
    assert.equal(update.row.updated_at, '2026-12-15T01:00:00.123456Z');
    assert.equal(update.status, 'call_back');
    await page.locator('#lead-page-filter').selectOption('');
    await page.locator('#lead-status-filter').selectOption('');
    await page.locator('#lead-search').fill('slow');
    await page.waitForFunction(() => window.__leadFixture.queries.some(query => query.search === 'slow'));
    await page.locator('#lead-search').fill('beyond500');
    await page.waitForFunction(() => window.momoCoreUi.leadPage?.search === 'beyond500');
    await page.waitForTimeout(500);
    assert.doesNotMatch(await page.locator('#leads-table').textContent(), /STALE SLOW/u);
    await page.evaluate(() => { window.__leadFixture.allowed = false; document.querySelector('#lead-search').value = ''; document.querySelector('#lead-search').dispatchEvent(new Event('input')); });
    await page.waitForFunction(() => document.querySelector('#leads-table').textContent.includes('эрх'));
    assert.equal(await page.locator('[data-core-lead-status]').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
