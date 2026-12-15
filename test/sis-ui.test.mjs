// Synthetic local XLSX + mocked transport; server RBAC is tested separately.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { readFile, access, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const scripts = ['report-export-xlsx.min.js', 'report-excel-import.js', 'sis-model.js', 'sis-ui.js', 'settings-permissions.js'];
let executable = process.env.MOMO_UI_CHROMIUM_PATH;
for (const candidate of executable ? [] : ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']) {
  try { await access(candidate); executable = candidate; break; } catch {}
}

test('SIS Admin reads real XLSX bytes, quarantines bad rows, retries one immutable import, browses and clears revoked sessions',
  { skip: !executable ? 'Installed Chromium required' : false, timeout: 60000 }, async () => {
    let server, browser;
    const external = [], pageErrors = [];
    try {
      const sourceHtml = (await readFile(join(root, 'dist/index.html'), 'utf8'))
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, '').replace(/<link\b[^>]*>/gu, '');
      server = http.createServer(async (request, response) => {
        try {
          const name = (request.url ?? '/').slice(1);
          if (!name) {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(sourceHtml.replace('</head>', '<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/sis.css">' + scripts.map(name => '<script src="/' + name + '" defer></script>').join('') + '</head>'));
          } else if ([...scripts, 'styles.css', 'sis.css'].includes(name)) {
            response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript; charset=utf-8');
            response.end(await readFile(join(root, 'dist', name)));
          } else { response.statusCode = 404; response.end(); }
        } catch { response.statusCode = 500; response.end(); }
      });
      server.listen(0, '127.0.0.1'); await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      browser = await chromium.launch({ executablePath: executable, headless: true, args: ['--disable-gpu'] });
      const context = await browser.newContext({ viewport: { width: 1350, height: 1000 } });
      await context.route('**/*', route => {
        if (route.request().url().startsWith(origin + '/')) return route.continue();
        external.push(route.request().url()); return route.abort();
      });
      const page = await context.newPage(); page.setDefaultTimeout(8000); page.on('pageerror', error => pageErrors.push(error.message));
      await page.goto(origin);
      await page.evaluate(() => {
        document.querySelector('#auth-gate').hidden = true;
        document.body.className = 'auth-ready';
        document.querySelector('.app-shell').removeAttribute('aria-hidden');
        for (const view of document.querySelectorAll('.view')) view.classList.remove('active');
        document.querySelector('#view-settings').classList.add('active');
        const f = window.sisFixture = { calls: [], stored: [], failImportOnce: true, receipts: new Map(), sourceTotal: 0, rejected: [], deny: false };
        f.status = () => ({ version: 1, connection_status: 'manual_import_ready', mode: 'manual_import',
          settings: { order_time: f.orderTime ?? '21:10', auto_enabled: false, provider_configured: false, outbound_verified: false, timezone: 'Asia/Ulaanbaatar', read_interval_minutes: 60 },
          counts: { catalog_imported: f.stored.length, products_updated: 0, products_matched: f.stored.length, products_staged: 0, orders_sent: 0, leads_sent: 0 },
          catalog_total: f.stored.length, last_success_at: f.stored.length ? '2026-12-15T04:00:00Z' : null, next_read_at: null, next_orders_at: null,
          errors: f.rejected.map(row => ({ created_at: '2026-12-15T04:00:00Z', kind: 'catalog', message: row.message, source_row: row.row, code: row.code })),
          history: f.stored.length ? [{ created_at: '2026-12-15T04:00:00Z', kind: 'manual_import', status: 'succeeded', imported: f.stored.length }] : [] });
        const auth = window.nexerpAuth = { employeeAccess: true, settingsAccess: true, settingsOwner: true,
          profile: { id: '11111111-1111-4111-8111-111111111111', organizationId: '22222222-2222-4222-8222-222222222222' },
          can: permission => !f.deny && permission === 'settings.system_manage', client: { async rpc(name, args) {
            f.calls.push({ name, args: structuredClone(args) });
            if (name === 'sis_connection_status') {
              if (f.deferStatus) return new Promise(resolve => { f.resolveStatus = () => resolve({ data: f.status() }); });
              return { data: f.status() };
            }
            if (name === 'sis_catalog_list') {
              const payload = args.payload, matches = f.stored.filter(row => !payload.search || (row.code + row.name).includes(payload.search));
              return { data: { rows: matches.slice(payload.offset, payload.offset + payload.limit), total: matches.length, limit: payload.limit, offset: payload.offset } };
            }
            if (name === 'sis_import_catalog') {
              const payload = args.payload;
              const replayed = f.receipts.has(payload.source_sha256);
              if (!replayed) {
                f.receipts.set(payload.source_sha256, JSON.stringify(payload)); f.sourceTotal = payload.source_total; f.rejected = payload.rejected_rows;
                f.stored = payload.rows.map(row => ({ ...row, captured_at: payload.captured_at, erp_product_id: '33333333-3333-4333-8333-333333333333', match_state: 'matched' }));
              } else if (f.receipts.get(payload.source_sha256) !== JSON.stringify(payload)) throw Error('Mutated retry');
              if (f.failImportOnce) { f.failImportOnce = false; throw Error('Synthetic lost response'); }
              return { data: { run_id: '44444444-4444-4444-8444-444444444444', imported: payload.rows.length, matched: payload.rows.length, staged: 0, updated: 0, errors: payload.rejected_rows.length, replayed } };
            }
            if (name === 'sis_save_settings') { f.orderTime = args.payload.order_time; return { data: { saved: true } }; }
            return { error: { code: 'unexpected' } };
          } } };
        f.management = { can_view_settings: true, can_view_users: false, can_manage_roles: false, can_manage_system: true,
          can_invite: false, can_assign_roles: false, management_level: 4, is_owner: true, permissions: [], roles: [], scope: {}, system_profile: { name: 'SYNTHETIC' } };
        MomoSettingsPermissions.configure({ getAuth: () => window.nexerpAuth });
        MomoSettingsPermissions.rememberContext(f.management, auth);
        document.querySelector('[data-settings-tab=sis]').onclick = () => {
          for (const tab of document.querySelectorAll('[data-settings-tab]')) tab.classList.toggle('active', tab.dataset.settingsTab === 'sis');
          for (const pane of document.querySelectorAll('.settings-pane')) pane.classList.toggle('active', pane.id === 'settings-sis');
          MomoSettingsPermissions.showSettingsTab('sis');
        };
      });
      await page.locator('[data-settings-tab=sis]').click();
      await page.waitForFunction(() => document.querySelector('#sis-connection-badge')?.textContent === 'Excel унших горим бэлэн');
      assert.equal(await page.locator('#sis-auto-enabled').isEnabled(), false);
      assert.equal(await page.locator('#sis-sync').isEnabled(), false);
      assert.match(await page.locator('#sis-timings').innerText(), /Автомат унших горим идэвхгүй/u);
      assert.match(await page.locator('#sis-timings').innerText(), /Автомат дамжуулалт идэвхгүй/u);
      const bytes = Buffer.from(await page.evaluate(async () => {
        const workbook = new ExcelJS.Workbook(), sheet = workbook.addWorksheet('Барааны хямдрал');
        sheet.addRow(['#', 'Барааны нэр', 'Дотоод код', 'Ангилал', 'Тасаг', 'Үлд', 'Үнэ', 'Хямдрал үнэ', 'Бүтээгдэхүүний дугаар', 'Үүсэгсэн огноо', 'өртөг үнэ']);
        sheet.addRow([1, '<img src=x onerror=alert(1)> SYNTHETIC', '000007', 'SYNTHETIC', '', 0, 100, null, '000007', '', 0]);
        sheet.addRow([2, 'SYNTHETIC accepted', 'SKU-2', 'SYNTHETIC', '', 10, 150, null, 'NUMBER-2', '', null]);
        sheet.addRow([3, 'SYNTHETIC duplicate', 'DUP', 'SYNTHETIC', '', 3, 150]);
        sheet.addRow([4, 'SYNTHETIC duplicate', 'DUP', 'SYNTHETIC', '', 3, 150]);
        sheet.addRow([5, 'SYNTHETIC invalid stock', 'BAD', 'SYNTHETIC', '', -1, -1]);
        return Array.from(new Uint8Array(await workbook.xlsx.writeBuffer()));
      }));
      await page.locator('#sis-catalog-file').setInputFiles({ name: 'synthetic-sis-catalog.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: bytes });
      await page.waitForFunction(() => document.querySelector('#sis-preview-status')?.textContent.startsWith('5 мөр'));
      assert.match(await page.locator('#sis-preview-status').innerText(), /5 мөр · 2 зөв мөр · 4 алдаа/u);
      assert.match(await page.locator('#sis-preview-status').innerText(), /өөрчлөлт: 0/u);
      assert.match(await page.locator('#sis-import-apply').innerText(), /2 зөв мөрийг хадгалах · 3 мөр тусгаарлах/u);
      assert.equal(await page.locator('#sis-import-apply').isEnabled(), true);
      assert.equal(await page.locator('#sis-import-preview img').count(), 0);
      assert.match(await page.locator('#sis-import-preview').innerText(), /000007/u);
      await page.locator('#sis-import-apply').click();
      assert.match(await page.locator('#sis-notice').innerText(), /Ижил файлаар дахин шалгахад өмнөх импорт давхардахгүй/u);
      await page.locator('#sis-import-apply').click();
      await page.waitForFunction(() => document.querySelector('#sis-notice')?.textContent.includes('Өмнөх импортыг баталгаажууллаа'));
      const imported = await page.evaluate(() => ({ calls: sisFixture.calls.filter(call => call.name === 'sis_import_catalog'), rows: sisFixture.stored, sourceTotal: sisFixture.sourceTotal, rejected: sisFixture.rejected }));
      assert.equal(imported.calls.length, 2); assert.deepEqual(imported.calls[0].args.payload, imported.calls[1].args.payload);
      assert.equal(imported.sourceTotal, 5); assert.equal(imported.rejected.length, 3); assert.equal(imported.rows.length, 2);
      assert.equal(imported.rows[0].code, '000007'); assert.equal(imported.rows[0].total_stock, 0); assert.equal(imported.rows[0].cost_price, 0);
      assert.equal(Object.hasOwn(imported.rows[1], 'cost_price'), false); assert.equal(Object.hasOwn(imported.rows[0], 'barcode'), false);
      assert.equal(await page.locator('#sis-catalog-list img').count(), 0);
      assert.match(await page.locator('#sis-errors').innerText(), /3 алдаатай бүртгэл/u);
      assert.match(await page.locator('#sis-errors').innerText(), /duplicate_sku/u);
      const errorDownload = page.waitForEvent('download'); await page.locator('#sis-errors-download').click();
      assert.equal((await errorDownload).suggestedFilename(), 'SIS-алдаатай-мөр.csv');
      await mkdir(join(root, 'docs/evidence'), { recursive: true });
      await page.evaluate(() => {
        document.querySelector('#view-settings .page-heading h1').textContent = 'SIS холболт · SYNTHETIC LOCAL PREVIEW';
        for (const pane of document.querySelectorAll('.settings-pane:not(#settings-sis)')) pane.hidden = true;
        document.querySelector('#view-settings').scrollIntoView();
      });
      await page.screenshot({ path: join(root, 'docs/evidence/sis-local-preview.png'), fullPage: true });
      await page.locator('#sis-catalog-search').fill('SKU-2'); await page.locator('#sis-catalog-search-button').click();
      await page.waitForFunction(() => document.querySelector('#sis-catalog-range')?.textContent.includes('1–1 / 1'));
      assert.match(await page.locator('#sis-catalog-list').innerText(), /SYNTHETIC accepted/u);
      await page.locator('#sis-order-time').fill('20:45'); await page.locator('#sis-save-settings').click();
      await page.waitForFunction(() => document.querySelector('#sis-order-time')?.value === '20:45');
      assert.deepEqual(await page.evaluate(() => sisFixture.calls.find(call => call.name === 'sis_save_settings').args.payload), { order_time: '20:45', auto_enabled: false });
      // A late privileged response cannot repopulate a revoked or changed tenant.
      await page.evaluate(() => { sisFixture.deferStatus = true; });
      await page.locator('#sis-refresh').click();
      await page.waitForFunction(() => typeof sisFixture.resolveStatus === 'function');
      await page.evaluate(() => {
        sisFixture.deny = true; MomoSISUI.setAccess(window.nexerpAuth, false);
        sisFixture.resolveStatus();
      });
      assert.equal(await page.locator('#settings-sis-content').innerText(), '');
      await page.evaluate(() => MomoSISUI.open());
      assert.equal(await page.locator('#settings-sis-content').innerText(), '');
      assert.deepEqual(external, []); assert.deepEqual(pageErrors, []);
    } finally {
      await browser?.close(); if (server) await new Promise(resolve => server.close(resolve));
    }
  });
