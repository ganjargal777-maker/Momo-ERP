// Fetch only already-public ERP assets; overlay Boost without deploying dirty ERP work.
// This command never authenticates, calls Meta, builds the repository, or deploys.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { resolve, join, dirname, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const ORIGIN = 'https://erp.momoshop.mn';
const PROJECT = 'https://lxjkkqypiwnnrjmnpick.supabase.co';
const root = resolve(import.meta.dirname, '..');
const RELEASE_ROOT = 'C:/Users/begii/.codex/releases';
const overlays = ['boost-model.js', 'boost-service.js', 'boost-ui.js', 'boost.css'];
const required = ['index.html', 'styles.css', 'favicon.svg', 'runtime-config.js', 'navigation-policy.js', 'core-service.js', 'core-ui.js', 'auth.js', 'app.js', 'social-service.js', 'social.js'];
const sha = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const safeRelative = path => {
  if (typeof path !== 'string' || !path || path.includes('..') || path.includes('\\') || path.startsWith('/') || !/^[a-zA-Z0-9/_ .-]+$/u.test(path) || /(?:^|\/)(?:products|private|\.env|api)(?:[/.]|$)/iu.test(path)) throw new Error('Unapproved public asset path.');
  return path;
};
function publicReference(value, parent = '/') {
  let url; try { url = new URL(value, ORIGIN + parent); } catch { return null; }
  if (url.origin !== ORIGIN || url.search || url.hash || url.username || url.password) return null;
  const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).slice(1);
  if (!/\.(?:html|css|js|svg|png|jpe?g|webp|gif|ico|woff2?)$/iu.test(path)) return null;
  return safeRelative(path);
}
function refs(text, path) {
  if (path.endsWith('.html')) return [...text.matchAll(/(?:src|href)=["']([^"']+)["']/gu)].map(match => publicReference(match[1], '/' + path)).filter(Boolean);
  if (path.endsWith('.css')) return [...text.matchAll(/url\(\s*["']?([^\)"']+)["']?\s*\)/gu)].map(match => publicReference(match[1].trim(), '/' + path)).filter(Boolean);
  return [];
}
function replaceOnce(text, marker, replacement) {
  if (text.split(marker).length !== 2) throw new Error('Live ERP patch anchor changed; review required.');
  return text.replace(marker, replacement);
}
function sourceElement(source, id) {
  const matched = source.match(new RegExp('<section\\b[^>]*\\bid="' + id + '"[^>]*>[\\s\\S]*?<\\/section>', 'u'));
  if (!matched) throw new Error('Authored Boost markup missing.');
  return matched[0];
}
function patchIndex(live, authored) {
  for (const name of overlays) if (live.includes(name)) throw new Error('Live ERP already contains Boost; do not double-overlay.');
  const nav = authored.match(/<button[^>]*data-view="boost"[^>]*>[\s\S]*?<\/button>/u)?.[0];
  if (!nav) throw new Error('Authored Boost navigation missing.');
  let output = replaceOnce(live, '<link rel="stylesheet" href="styles.css">', '<link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="boost.css">');
  output = replaceOnce(output, '<script src="auth.js" defer></script>', overlays.filter(name => name.endsWith('.js')).map(name => `<script src="${name}" defer></script>`).join('') + '<script src="auth.js" defer></script>');
  const reportsButton = output.match(/<button[^>]*data-view="reports"[^>]*>[\s\S]*?<\/button>/u)?.[0];
  if (!reportsButton) throw new Error('Live ERP reports navigation anchor missing.');
  output = replaceOnce(output, reportsButton, reportsButton + nav);
  const leadsAnchor = '<section class="view" id="view-leads">';
  const leadsAt = output.indexOf(leadsAnchor), dashboardEnd = output.lastIndexOf('</section>', leadsAt);
  if (leadsAt < 0 || dashboardEnd < 0 || output.slice(dashboardEnd + 10, leadsAt).trim().length !== 0) throw new Error('Live ERP dashboard boundary changed.');
  output = output.slice(0, dashboardEnd) + sourceElement(authored, 'boost-dashboard-summary') + output.slice(dashboardEnd);
  output = replaceOnce(output, leadsAnchor, sourceElement(authored, 'view-boost') + leadsAnchor);
  assert.equal((output.match(/id="view-boost"/gu) ?? []).length, 1);
  assert.equal((output.match(/id="boost-dashboard-summary"/gu) ?? []).length, 1);
  // Removing exactly our additions must recover every original HTML byte.
  let recovered = output.replace('<link rel="stylesheet" href="boost.css">', '');
  for (const name of overlays.filter(name => name.endsWith('.js'))) recovered = recovered.replace(`<script src="${name}" defer></script>`, '');
  recovered = recovered.replace(nav, '').replace(sourceElement(authored, 'boost-dashboard-summary'), '').replace(sourceElement(authored, 'view-boost'), '');
  assert.equal(recovered, live, 'Non-Boost HTML changed.');
  return output;
}
function patchNavigation(live) {
  if (/\bboost\s*:/u.test(live)) throw new Error('Live navigation already contains Boost.');
  let output = live; const changes = [];
  const change = (marker, replacement) => { output = replaceOnce(output, marker, replacement); changes.push({ marker, replacement }); };
  const customer = output.match(/\bcustomers:\[/u)?.[0];
  const activeSet = output.match(/new Set\(\[[^\]\r\n]*\]\)/u)?.[0];
  if (!customer || !activeSet) throw new Error('Live navigation structure changed; review required.');
  change(customer, "boost:['social_inbox.read']," + customer);
  change(activeSet, activeSet.slice(0, -2) + ",'boost'])");
  // Preserve any existing mock grants; only the newly added Boost requires ERP rights.
  if (output.includes('(localMock&&active.has(view))')) change('(localMock&&active.has(view))', "(localMock&&view!=='boost'&&active.has(view))");
  change('Object.keys(permissions).find(allowed)', "Object.keys(permissions).filter(view=>view!=='boost').find(allowed)");
  const initial = output.match(/const initial=requested=>mode==='ai-social'\r?\n\s*\? ([^\r\n]+)/u);
  if (!initial) throw new Error('Live navigation initial-route expression changed; review required.');
  change(initial[0], initial[0].slice(0, -initial[1].length) + "(requested==='boost'&&allowed('boost')?'boost':" + initial[1] + ')');
  const before = {}, after = {};
  runInNewContext(live, { window: before }); runInNewContext(output, { window: after });
  const permissionsObject = live.match(/const permissions\s*=\s*Object\.freeze\((\{[^\r\n]+\})\);/u)?.[1];
  if (!permissionsObject) throw new Error('Live permission map changed; review required.');
  const permissions = runInNewContext('(' + permissionsObject + ')');
  const views = Object.keys(permissions), permissionCodes = [...new Set(Object.values(permissions).flat())];
  // Compare every old view and initial route under denied/all/individual grants.
  for (const mode of ['full', 'ai-social']) for (const localMock of [false, true]) for (const grant of [null, '*', ...permissionCodes]) {
    const options = { mode, localMock, can: code => grant === '*' || code === grant };
    const baseline = before.MomoNavigationPolicy.create(options), patched = after.MomoNavigationPolicy.create(options);
    for (const view of views) { assert.equal(patched.allowed(view), baseline.allowed(view), view + ' access changed'); assert.equal(patched.comingSoon(view), baseline.comingSoon(view), view + ' release state changed'); }
    for (const requested of [undefined, '', 'unknown-view', ...views]) assert.equal(patched.initial(requested), baseline.initial(requested), 'Existing initial route changed');
  }
  const allowed = after.MomoNavigationPolicy.create({ mode: 'ai-social', can: code => code === 'social_inbox.read' });
  assert.equal(allowed.allowed('boost'), true); assert.equal(allowed.initial('boost'), 'boost');
  assert.equal(after.MomoNavigationPolicy.create({ mode: 'ai-social', localMock: true }).allowed('boost'), false);
  let recovered = output;
  for (const entry of changes.reverse()) recovered = replaceOnce(recovered, entry.replacement, entry.marker);
  assert.equal(recovered, live, 'Non-Boost navigation changed.');
  return output;
}
async function save(directory, path, bytes) {
  safeRelative(path); const target = resolve(directory, path);
  if (!target.startsWith(resolve(directory) + sep)) throw new Error('Asset path escaped release directory.');
  await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes);
}
async function tree(directory) {
  const files = [];
  async function walk(current) { for (const entry of await readdir(current, { withFileTypes: true })) { const path = join(current, entry.name); if (entry.isDirectory()) await walk(path); else files.push(relative(directory, path).split(sep).join('/')); } }
  await walk(directory); return files.sort();
}
export async function verifyBoostRelease(directory, { verifyLiveBaseline = false } = {}) {
  const manifest = JSON.parse(await readFile(join(directory, 'release-manifest.json'), 'utf8'));
  for (const row of manifest.files) {
    assert.equal(sha(await readFile(join(directory, 'public', row.path))), row.releaseSha256, row.path + ' release mismatch');
    if (row.baselineSha256) {
      assert.equal(sha(await readFile(join(directory, 'rollback/public', row.path))), row.baselineSha256, row.path + ' rollback mismatch');
      assert.equal(sha(await readFile(join(directory, 'rollback/.vercel/output/static', row.path))), row.baselineSha256, row.path + ' rollback prebuilt mismatch');
      if (verifyLiveBaseline) {
        const response = await fetch(ORIGIN + '/' + safeRelative(row.path), { method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) });
        if (response.status !== 200) throw new Error('Live baseline unavailable: ' + row.path);
        assert.equal(sha(Buffer.from(await response.arrayBuffer())), row.baselineSha256, row.path + ' live baseline changed; prepare a new release');
      }
    }
    if (row.change === 'preserved') assert.equal(row.releaseSha256, row.baselineSha256, row.path + ' changed outside Boost');
    assert.equal(sha(await readFile(join(directory, '.vercel/output/static', row.path))), row.releaseSha256, row.path + ' prebuilt mismatch');
  }
  assert.deepEqual(await tree(join(directory, 'public')), manifest.files.map(row => row.path).sort());
  assert.deepEqual(await tree(join(directory, '.vercel/output/static')), manifest.files.map(row => row.path).sort());
  const baselineFiles = manifest.files.filter(row => row.baselineSha256).map(row => row.path).sort();
  assert.deepEqual(await tree(join(directory, 'rollback/public')), baselineFiles);
  assert.deepEqual(await tree(join(directory, 'rollback/.vercel/output/static')), baselineFiles);
  const runtime = {}; runInNewContext(await readFile(join(directory, 'public/runtime-config.js'), 'utf8'), { window: runtime });
  assert.equal(runtime.__NEXERP_CONFIG__.url, PROJECT); assert.equal(runtime.__NEXERP_CONFIG__.uiMode, manifest.uiMode);
  const baselineNav = await readFile(join(directory, 'rollback/public/navigation-policy.js'), 'utf8');
  const baselineHtml = await readFile(join(directory, 'rollback/public/index.html'), 'utf8');
  const releaseHtml = await readFile(join(directory, 'public/index.html'), 'utf8');
  assert.equal(await readFile(join(directory, 'public/navigation-policy.js'), 'utf8'), patchNavigation(baselineNav));
  assert.equal(releaseHtml, patchIndex(baselineHtml, releaseHtml));
  return { status: 'PASS', files: manifest.files.length, preserved: manifest.files.filter(row => row.change === 'preserved').length, patched: manifest.files.filter(row => row.change === 'boost-patch').map(row => row.path), added: overlays,
    existingNavigationAndMarkupPreserved: true,
    ...(verifyLiveBaseline ? { liveBaselineUnchanged: true } : {}) };
}
export async function prepareBoostRelease() {
  const releaseId = 'boost-' + new Date().toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z') + '-' + randomUUID().slice(0, 8);
  const directory = join(RELEASE_ROOT, releaseId);
  await mkdir(RELEASE_ROOT, { recursive: true });
  await mkdir(directory, { recursive: false });
  const files = new Map(), headers = [], queue = [...required];
  while (queue.length) {
    const path = safeRelative(queue.shift()); if (files.has(path)) continue;
    if (files.size >= 100) throw new Error('Unexpected public asset count.');
    const response = await fetch(ORIGIN + '/' + path, { method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) });
    if (response.status !== 200) throw new Error('Public ERP asset failed: ' + path + ' (' + response.status + ')');
    const bytes = Buffer.from(await response.arrayBuffer()); if (bytes.length > 5 * 1024 * 1024) throw new Error('Unexpected public asset size.');
    files.set(path, bytes);
    headers.push({ path, cacheControl: response.headers.get('cache-control'), contentType: response.headers.get('content-type'), etag: response.headers.get('etag'), security: Object.fromEntries(['x-content-type-options', 'referrer-policy', 'x-frame-options'].map(key => [key, response.headers.get(key)])) });
    queue.push(...refs(bytes.toString('utf8'), path));
    if (path === 'auth.js') for (const match of bytes.toString('utf8').matchAll(/\.src\s*=\s*["']([^"']+)["']/gu)) { const dependency = publicReference(match[1]); if (dependency) queue.push(dependency); }
  }
  if (!files.get('app.js').toString('utf8').includes('momo:core-ready')) throw new Error('Live ERP bootstrap event missing.');
  const runtime = {}; runInNewContext(files.get('runtime-config.js').toString('utf8'), { window: runtime });
  const config = runtime.__NEXERP_CONFIG__;
  if (config?.url !== PROJECT || !['ai-social', 'full'].includes(config.uiMode) || typeof config.publishableKey !== 'string' || !config.publishableKey.startsWith('sb_publishable_')) throw new Error('Live ERP runtime differs from reviewed production binding.');
  for (const [path, bytes] of files) await save(join(directory, 'rollback/public'), path, bytes);
  const patched = new Map(files);
  patched.set('index.html', Buffer.from(patchIndex(files.get('index.html').toString('utf8'), await readFile(join(root, 'dist/index.html'), 'utf8'))));
  patched.set('navigation-policy.js', Buffer.from(patchNavigation(files.get('navigation-policy.js').toString('utf8'))));
  for (const path of overlays) patched.set(path, await readFile(join(root, 'dist', path)));
  for (const [path, bytes] of patched) { await save(join(directory, 'public'), path, bytes); await save(join(directory, '.vercel/output/static'), path, bytes); }
  for (const [path, bytes] of files) await save(join(directory, 'rollback/.vercel/output/static'), path, bytes);
  const currentVercel = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
  const vercel = { $schema: 'https://openapi.vercel.sh/vercel.json', framework: null, buildCommand: '', installCommand: '', outputDirectory: 'public', headers: currentVercel.headers };
  const output = { version: 3, routes: [
    { src: '^/runtime-config\\.js$', headers: { 'Cache-Control': 'no-store, max-age=0' }, continue: true },
    { src: '^/auth\\.js$', headers: { 'Cache-Control': 'no-cache, max-age=0, must-revalidate' }, continue: true },
    { src: '^/.*$', headers: { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' }, continue: true },
    { handle: 'filesystem' },
  ] };
  for (const prefix of ['', 'rollback']) { await writeFile(join(directory, prefix, 'vercel.json'), json(vercel)); await writeFile(join(directory, prefix, '.vercel/output/config.json'), json(output)); }
  const manifest = { releaseId, directory, preparedAtUtc: new Date().toISOString(), productionOrigin: ORIGIN, source: 'Exact current public ERP baseline plus Boost-only overlay',
    deploymentPerformed: false, productionWrites: 0, liveMetaRequests: 0, uiMode: config.uiMode, supabaseOrigin: config.url, publicKeySha256: sha(config.publishableKey),
    preservedBehavior: ['Every already-deployed app, auth, core, social, report and styles byte', 'Current live UI mode: ' + config.uiMode, 'Existing navigation access, released modules and initial routes verified under individual/all/denied grants', 'Existing public about page and logo', 'Exact production runtime configuration bytes including current review flags'],
    excludedLocalChanges: ['All unrelated authored app/auth/core/social/report modifications; their current LIVE versions are retained', 'Products catalog and private/server files'],
    files: [...patched].map(([path, bytes]) => ({ path, bytes: bytes.length, baselineSha256: files.has(path) ? sha(files.get(path)) : null, releaseSha256: sha(bytes), change: overlays.includes(path) ? 'boost-overlay' : ['index.html', 'navigation-policy.js'].includes(path) ? 'boost-patch' : 'preserved' })).sort((a, b) => a.path.localeCompare(b.path)),
    baselineResponseHeaders: headers, rollback: { directory: join(directory, 'rollback'), prepared: true, deploymentVerified: false },
    localValidation: { status: 'PENDING' }, browserAcceptance: { status: 'PENDING', productionVerified: false },
    docs: { buildOutput: 'https://vercel.com/docs/build-output-api/configuration' },
  };
  await writeFile(join(directory, 'release-manifest.json'), json(manifest));
  manifest.localValidation = await verifyBoostRelease(directory);
  await writeFile(join(directory, 'release-manifest.json'), json(manifest));
  await writeFile(join(root, 'docs/evidence/boost-release-manifest.json'), json(manifest));
  return { directory, publicDirectory: join(directory, 'public'), rollbackDirectory: join(directory, 'rollback'), ...manifest.localValidation };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { console.log(json(['--verify', '--verify-live'].includes(process.argv[2]) ? await verifyBoostRelease(resolve(process.argv[3]), { verifyLiveBaseline: process.argv[2] === '--verify-live' }) : await prepareBoostRelease())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
