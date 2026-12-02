// Records a real 1920x1080 browser rehearsal against the isolated local
// GoTrue/PostgREST/PG15 fixture. It never contacts Meta or a remote Supabase.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const sleep = milliseconds => new Promise(resolveSleep => setTimeout(resolveSleep, milliseconds));
const requiredArgs = ['--docker-bin', '--chromium', '--ffmpeg'];

function parseArgs(argv) {
  const values = {}, names = { '--docker-bin': 'dockerBin', '--chromium': 'chromiumPath', '--ffmpeg': 'ffmpegPath' };
  for (let index = 0; index < argv.length; index += 2) {
    if (!requiredArgs.includes(argv[index]) || !argv[index + 1]) throw new Error('Invalid arguments.');
    values[names[argv[index]]] = resolve(argv[index + 1]);
  }
  if (Object.keys(values).length !== requiredArgs.length) throw new Error('Missing required arguments.');
  return values;
}

async function waitForFixture(child, timeoutMs = 240000) {
  let buffer = '';
  return await new Promise((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error('Local rehearsal fixture timed out.')), timeoutMs);
    const finish = (callback, value) => { clearTimeout(timer); callback(value); };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/u); buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('{')) continue;
        try {
          const event = JSON.parse(line);
          if (event.ready === true) return finish(resolveReady, event);
          if (event.ready === false) return finish(rejectReady, new Error('Local rehearsal fixture failed: ' + event.stage));
        } catch { /* Non-protocol output is ignored and never persisted. */ }
      }
    });
    child.once('exit', code => finish(rejectReady, new Error('Local rehearsal fixture exited early: ' + code)));
    child.once('error', error => finish(rejectReady, error));
  });
}

async function stopFixture(child, marker) {
  if (marker) await writeFile(marker, 'stop\n', { mode: 0o600 }).catch(() => {});
  if (child.exitCode === null) {
    const exited = new Promise(resolveExit => child.once('exit', resolveExit));
    const graceful = await Promise.race([exited.then(() => true), sleep(30000).then(() => false)]);
    if (!graceful && child.exitCode === null) { child.kill(); await Promise.race([exited, sleep(5000)]); }
  }
  child.stdout.destroy(); child.stderr.destroy(); child.unref();
}

async function addRecordingOverlay(page) {
  await page.evaluate(() => {
    const banner = document.createElement('div');
    banner.id = 'meta-review-rehearsal-banner';
    banner.textContent = 'PRE-REVIEW REHEARSAL · SYNTHETIC DATA · NO META SEND';
    Object.assign(banner.style, {
      position: 'fixed', top: '12px', right: '18px', zIndex: '2147483647',
      background: '#8f123f', color: '#fff', padding: '10px 16px', borderRadius: '999px',
      boxShadow: '0 8px 24px rgba(0,0,0,.28)', font: '700 14px/1.2 system-ui',
      letterSpacing: '.04em', pointerEvents: 'none',
    });
    const caption = document.createElement('div');
    caption.id = 'meta-review-rehearsal-caption';
    Object.assign(caption.style, {
      position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)',
      zIndex: '2147483647', width: 'min(1100px, 80vw)', background: 'rgba(13, 23, 35, .94)',
      color: '#fff', padding: '16px 24px', borderRadius: '14px', textAlign: 'center',
      boxShadow: '0 12px 32px rgba(0,0,0,.32)', font: '600 22px/1.35 system-ui',
      pointerEvents: 'none',
    });
    document.body.append(banner, caption);
  });
}

async function caption(page, text, milliseconds = 2200) {
  await page.evaluate(value => { document.querySelector('#meta-review-rehearsal-caption').textContent = value; }, text);
  await sleep(milliseconds);
}

async function focus(page, selector) {
  const locator = page.locator(selector).first();
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate(element => {
    document.querySelectorAll('[data-meta-review-focus]').forEach(item => {
      item.style.removeProperty('outline'); item.style.removeProperty('outline-offset');
      item.removeAttribute('data-meta-review-focus');
    });
    element.dataset.metaReviewFocus = 'true';
    element.style.outline = '4px solid #e83e75';
    element.style.outlineOffset = '4px';
  });
  await sleep(700);
  return locator;
}

async function record({ dockerBin, chromiumPath, ffmpegPath }) {
  for (const path of [dockerBin, chromiumPath, ffmpegPath]) await access(path);
  const outputDirectory = join(root, 'artifacts', 'meta-review');
  const rawDirectory = join(outputDirectory, 'raw');
  await mkdir(rawDirectory, { recursive: true });
  const environment = { ...process.env, MOMO_LOCAL_DOCKER_BIN: dockerBin };
  delete environment.DATABASE_URL; delete environment.SUPABASE_URL;
  delete environment.SUPABASE_SERVICE_ROLE_KEY; delete environment.SERVICE_ROLE_KEY;
  const fixture = spawn(process.execPath, [join(root, 'scripts', 'start-two-module-cua.mjs')], {
    cwd: root, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let ready, state, browser, context, page, video, rawVideo, stage = 'start local fixture';
  const stamp = new Date().toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z');
  const mp4Path = join(outputDirectory, `momo-meta-app-review-rehearsal-${stamp}.mp4`);
  const reportPath = join(outputDirectory, `momo-meta-app-review-rehearsal-${stamp}.json`);
  try {
    ready = await waitForFixture(fixture);
    stage = 'read private local fixture state';
    state = JSON.parse(await readFile(ready.privateStatePath, 'utf8'));
    assert.equal(state.scope, 'local-synthetic-only');
    assert.equal(new URL(state.uiOrigin).hostname, '127.0.0.1');
    assert.equal(new URL(state.publicConfig.url).hostname, '127.0.0.1');
    stage = 'launch local Chromium recorder';
    browser = await chromium.launch({ executablePath: chromiumPath, headless: true });
    context = await browser.newContext({
      viewport: { width: 1920, height: 1080 }, screen: { width: 1920, height: 1080 },
      recordVideo: { dir: rawDirectory, size: { width: 1920, height: 1080 } },
    });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if ([new URL(state.uiOrigin).origin, new URL(state.publicConfig.url).origin].includes(url.origin)) return route.continue();
      if (url.origin === 'https://unpkg.com' && url.pathname.includes('lucide')) {
        return route.fulfill({ contentType: 'application/javascript', body: 'window.lucide={createIcons(){}};' });
      }
      return route.abort();
    });
    page = await context.newPage(); video = page.video();
    page.setDefaultTimeout(15000);
    stage = 'record opening title';
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#101823;color:#fff;font-family:system-ui;display:grid;place-items:center;height:100vh"><main style="width:1100px;text-align:center"><div style="display:inline-block;background:#e83e75;border-radius:28px;padding:18px 28px;font-weight:800;letter-spacing:.08em">MOMO ERP · META APP REVIEW</div><h1 style="font-size:64px;margin:42px 0 20px">1080p pre-review rehearsal</h1><p style="font-size:30px;color:#d8e0ea">Synthetic data only · No production Meta API · No message is sent</p><p style="font-size:22px;color:#9fb0c2;margin-top:54px">Final live send evidence will be recorded only after Business Verification approval.</p></main></body></html>`);
    await sleep(3500);
    stage = 'open isolated ERP login';
    await page.goto(state.uiOrigin + '/?socialMock=1', { waitUntil: 'domcontentloaded' });
    await page.locator('#login-form [name=email]').fill(state.actors[0].email);
    await page.locator('#login-form [name=password]').fill(state.actors[0].password);
    await addRecordingOverlay(page);
    await caption(page, '1. Тусгаарласан synthetic reviewer хэрэглэгчээр нэвтэрнэ.');
    stage = 'authenticate synthetic reviewer';
    await (await focus(page, '#login-form [type=submit]')).click();
    await page.waitForFunction(() => document.body.classList.contains('auth-ready'), null, { timeout: 30000 });
    stage = 'wait for authorized AI and Inbox shell';
    await page.locator('#social-pane').waitFor({ state: 'attached', timeout: 30000 });
    await caption(page, '2. Нэвтрэлт, profile, role/permission нь local Supabase-аас бодитоор ачааллаа.');

    stage = 'demonstrate grounded AI guard';
    await (await focus(page, '.nav-item[data-view="ai-assistant"]')).click();
    await page.locator('#ai-form input[name=query]').waitFor({ state: 'visible' });
    await caption(page, '3. MOMO AI нь баталгаатай эх сурвалжгүй үед үнэ, үлдэгдэл зохиохгүй.');
    await page.locator('#ai-form input[name=query]').fill('Баталгаажаагүй барааны үнэ, үлдэгдэл');
    await (await focus(page, '#ai-form button')).click();
    await page.locator('#ai-log .assistant').last().waitFor({ state: 'visible' });
    await caption(page, 'Баталгаатай catalog үр дүн байхгүй тул AI зохиомол үнэ/үлдэгдэл гаргасангүй.', 3000);

    stage = 'demonstrate inbox filters';
    await (await focus(page, '.nav-item[data-view="ai-inbox"]')).click();
    await page.locator('#fp').waitFor({ state: 'visible' });
    await caption(page, '4. “Чат шүүх” нь Page, баг, ажилтан, төлөвийн шүүлтүүртэй.');
    const pageId = await page.locator('#fp option').nth(1).getAttribute('value');
    assert.ok(pageId); await page.locator('#fp').selectOption(pageId);
    await page.locator('[data-context-id]').first().waitFor({ state: 'visible' });
    await page.locator('[data-context-id]').first().click();
    await page.locator('#smart-assign').waitFor({ state: 'visible' });
    if (await page.locator('#smart-assign').isEnabled()) await page.locator('#smart-assign').click();
    await page.locator('#ft').selectOption({ index: 1 });
    await page.locator('[data-context-id]').first().waitFor({ state: 'visible' });
    await page.locator('#fa').selectOption({ index: 1 });
    await page.locator('#fs').selectOption('review');
    await page.locator('[data-context-id]').first().waitFor({ state: 'visible' });
    await caption(page, 'Page → баг → ажилтан → “Шалгах” төлөвийн шүүлтүүр synthetic харилцааг зөв оллоо.', 3000);
    await page.locator('[data-context-id]').first().click();

    stage = 'demonstrate draft edit approve';
    await (await focus(page, '#suggest')).click();
    await page.locator('#thread textarea').waitFor({ state: 'visible' });
    await caption(page, '5. AI draft үүсэв. Ажилтан илгээхээс өмнө заавал засаж, батална.');
    const textarea = page.locator('#thread textarea');
    await textarea.fill('Сайн байна уу. Таны асуултыг шалгалаа. Баталгаатай мэдээллийг ажилтан нягталж хариулна.');
    await caption(page, '6. Ажилтан AI draft-ийг засварлав.');
    await (await focus(page, '#approve')).click();
    await caption(page, '7. Хариултыг баталсан ч pre-review горимд Meta send зориуд хаалттай.', 3200);
    assert.equal(await page.locator('#send').isDisabled(), true, 'Meta send must remain disabled in rehearsal mode');
    await focus(page, '#send');
    await caption(page, 'AUTO_REPLY=false · ERP_SEND_ENABLED=false · Бодит хэрэглэгчид мессеж илгээгээгүй.', 4000);
  } catch (error) {
    const browserState = page && !page.isClosed() ? await page.evaluate(() => ({
      bodyClass: document.body.className,
      authError: document.querySelector('#auth-error')?.hidden ? '' : document.querySelector('#auth-error')?.textContent,
      coreStatus: window.momoCoreUi?.snapshot?.status ?? null,
      visibleView: document.querySelector('.view.active')?.id ?? null,
    })).catch(() => null) : null;
    throw new Error(`${stage}: ${error.message}${browserState ? ' · ' + JSON.stringify(browserState) : ''}`);
  } finally {
    if (context) {
      await context.close().catch(() => {});
      if (video) rawVideo = await video.path().catch(() => null);
    }
    await browser?.close().catch(() => {});
    await stopFixture(fixture, state?.stopPath);
  }
  assert.ok(rawVideo, 'Playwright video was not created.');
  const stableRaw = join(rawDirectory, basename(mp4Path, '.mp4') + '.webm');
  if (resolve(rawVideo) !== resolve(stableRaw)) await copyFile(rawVideo, stableRaw);
  const conversion = spawnSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-i', stableRaw,
    '-an', '-vf', 'scale=1920:1080', '-c:v', 'h264_mf', '-b:v', '8M', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', mp4Path], { windowsHide: true, encoding: 'utf8' });
  if (conversion.status !== 0) throw new Error('MP4 conversion failed without exposing tool output.');
  const probe = spawnSync(ffmpegPath, ['-hide_banner', '-i', mp4Path], { windowsHide: true, encoding: 'utf8' });
  const metadata = String(probe.stderr ?? '') + String(probe.stdout ?? '');
  assert.match(metadata, /Video:\s+h264/iu); assert.match(metadata, /1920x1080/iu);
  const bytes = await readFile(mp4Path);
  const report = {
    schemaVersion: 1, status: 'PASS', recordedAtUtc: new Date().toISOString(),
    scope: 'local-synthetic-pre-review-rehearsal', width: 1920, height: 1080,
    codec: 'h264', file: basename(mp4Path), bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    externalMetaRequests: 0, productionWrites: 0, messagesSent: 0,
    sendControlsEnabled: false, submissionReady: false,
    blocker: 'Final live send evidence requires approved Meta Business Verification and explicit submission approval.',
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  await rm(stableRaw, { force: true });
  return { report, mp4Path, reportPath };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await record(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ status: 'FAIL', message: error.message })); process.exitCode = 1;
  }
}

export { record };
