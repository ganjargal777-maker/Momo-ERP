/* Boost monitoring uses the current ERP session. Meta writes are unavailable. */
(function (global) {
  'use strict';
  const h = value => String(value ?? '').replace(/[&<>"']/gu, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const q = selector => document.querySelector(selector);
  const numeric = value => value.trim() === '' ? null : Number(value);
  let active;
  function init() {
    if (active || !q('#boost-root')) return;
    const auth = global.nexerpAuth, summary = q('#boost-dashboard-summary');
    if (auth?.can?.('social_inbox.read') !== true) { summary.hidden = true; return; }
    const service = new global.MomoBoostService(auth), model = global.MomoBoostModel;
    const actorId = auth.profile.id, organizationId = auth.profile.organizationId ?? auth.profile.organization_id;
    const root = q('#boost-root');
    let pages = [], rows = [], archives = new Set(), account = '', currency = '', period = null;
    let tab = 'all', request = 0, pending = false, complete = true, cursor = null, selectedPage = '', loadError = '';
    let catalog = {state:'loading', products:[], complete:false}, catalogRequest = 0;
    const productMatches = new Map();
    const pagePreferenceKey = `momo-boost-page-v1:${organizationId}:${actorId}`;
    let currentDialog = null, dialogAd = null, dialogReturn = null;
    root.innerHTML = `<div class="boost-toolbar panel"><label>Facebook Page<select id="boost-page" aria-label="Facebook Page"><option value="">Уншиж байна…</option></select></label><div class="boost-account"><small>Зарын данс</small><strong id="boost-account">—</strong></div><div class="boost-account"><small>Тайлангийн хугацаа</small><strong id="boost-period">—</strong></div><button class="btn secondary" id="boost-refresh" type="button">Шинэчлэх</button></div>
      <p class="boost-notice">Meta зарын бодит төлөвийг зөвхөн уншина. ERP архив болон туршилтын бүртгэл нь Meta зар, төсөвт нөлөөлөхгүй.</p>
      <div id="boost-status" role="status" aria-live="polite"></div><div class="boost-metrics" id="boost-metrics"></div>
      <section class="panel boost-list"><div class="boost-tabs" role="group" aria-label="Зарын шүүлт"><button type="button" data-boost-tab="all" class="active">Самбарт</button><button type="button" data-boost-tab="products">Бүүстлэгдсэн бүтээгдэхүүн</button><button type="button" data-boost-tab="new-products">Шинэ бүтээгдэхүүн</button><button type="button" data-boost-tab="poor">Үр дүн муутай</button><button type="button" data-boost-tab="archived">Архив</button><button type="button" data-boost-tab="simulations">Туршилтын бүртгэл</button></div>
      <div class="boost-filters"><label class="boost-search">Зар, бүтээгдэхүүн, пост хайх<input id="boost-search" type="search" placeholder="Зарын нэр, бүтээгдэхүүний код, пост…"></label><label class="boost-policy-filter">Доод зарцуулалт <span class="boost-currency"></span><input id="boost-min-spend" type="number" min="0.01" step="any" placeholder="Босго оруулах"></label><label class="boost-policy-filter">Ярианы дээд өртөг <span class="boost-currency"></span><input id="boost-max-cost" type="number" min="0.01" step="any" placeholder="Босго оруулах"></label></div>
      <p class="boost-hint" id="boost-catalog-status" role="status"></p>
      <p class="boost-hint" id="boost-threshold-note">Үр дүн муутай зарыг шүүхийн тулд доод зарцуулалт, ярианы дээд өртгийг тохируулна уу.</p><div id="boost-table"></div><button type="button" class="btn secondary" id="boost-more" hidden>Дараагийн зарууд</button></section>`;
    const dialog = document.createElement('dialog'); dialog.id = 'boost-dialog'; dialog.className = 'boost-dialog'; document.body.appendChild(dialog);
    function current() { return global.nexerpAuth === auth && auth.profile?.id === actorId && (auth.profile?.organizationId ?? auth.profile?.organization_id) === organizationId && auth.can?.('social_inbox.read') === true; }
    const money = value => value === null || value === undefined ? 'Өгөгдөл дутуу' : `${new Intl.NumberFormat('mn-MN', {maximumFractionDigits:2}).format(value)} ${currency}`;
    const policy = () => ({minSpend:numeric(q('#boost-min-spend').value), maxCost:numeric(q('#boost-max-cost').value)});
    const assessment = ad => model.assess(ad, policy());
    const stateLabel = {poor:'Үр дүн муутай',healthy:'Босго дотор',missing:'Өгөгдөл дутуу',error:'API алдаа',insufficient:'Үнэлэх мэдээлэл дутуу'};
    function status(message, error = false) { q('#boost-status').textContent = message; q('#boost-status').className = error ? 'boost-status error' : 'boost-status'; }
    function safeUrl(value) { try { const u = new URL(value); return u.protocol === 'https:' && ['facebook.com','www.facebook.com','m.facebook.com'].includes(u.hostname) && !u.username && !u.password && ![...u.searchParams.keys()].some(key => /token|secret|credential|authorization/iu.test(key)) ? u.href : null; } catch { return null; } }
    function productMatch(ad) {
      if (auth.can?.('products.read') !== true || catalog.state !== 'ready' || !catalog.complete || typeof model.matchProduct !== 'function') return {state:'unmatched', product:null, basis:null};
      if (!productMatches.has(ad.id)) productMatches.set(ad.id, model.matchProduct(ad, catalog.products));
      return productMatches.get(ad.id);
    }
    function productCell(ad) {
      const match = productMatch(ad);
      return match.state === 'matched' ? `<strong>${h(match.product.name)}</strong><small>${h(match.product.sku || 'Кодгүй')} · ${match.basis === 'sku' ? 'Бүтээгдэхүүний кодоор таарсан' : 'Нэрээр яг таарсан'}</small>${productFacts(match.product)}` : `<strong>${h(ad.name)}</strong><small>Зарын гарчиг · ERP бүтээгдэхүүний холбоос ${match.state === 'ambiguous' ? 'тодорхойгүй' : 'батлагдаагүй'}</small>`;
    }
    function productFacts(product){
      const p=product&&catalog.products.find(row=>row.id===product.id);if(!p)return '';
      const price=typeof p.price==='number'&&Number.isFinite(p.price)?new Intl.NumberFormat('mn-MN',{maximumFractionDigits:2}).format(p.price)+' ₮':'Тодорхойгүй';
      const stock=auth.can?.('inventory.read')===true&&p.stockKnown===true&&typeof p.stock==='number'?new Intl.NumberFormat('mn-MN').format(p.stock)+' ш':'Тодорхойгүй';
      const date=new Date(p.verifiedAt),verified=Number.isFinite(date.getTime())?new Intl.DateTimeFormat('mn-MN',{timeZone:'Asia/Ulaanbaatar',dateStyle:'short',timeStyle:'short'}).format(date):'Тодорхойгүй';
      return `${p.imageUrl?`<img src="${h(p.imageUrl)}" alt="${h(p.name)}" loading="lazy" referrerpolicy="no-referrer" style="max-width:140px;height:80px;object-fit:contain">`:''}${p.category?`<small>Ангилал: ${h(p.category)}</small>`:''}${p.barcode?`<small>Баркод: ${h(p.barcode)}</small>`:''}<small>ERP үнэ: ${h(price)} · Боломжтой үлдэгдэл: ${h(stock)}</small><small>ERP-ээс шалгасан: ${h(verified)}</small>`;
    }
    function postCell(ad) {
      const url = safeUrl(ad.originalPost?.url), text = ad.originalPost?.text?.trim();
      return `${url ? `<a href="${h(url)}" target="_blank" rel="noopener noreferrer">Эх постыг харах ↗</a>` : '<span class="boost-tag missing">Постын холбоос дутуу</span>'}${ad.originalPost?.id ? `<small>Пост ${h(ad.originalPost.id)}</small>` : ''}${text ? `<small class="boost-post-excerpt">${h(text.slice(0, 160))}${text.length > 160 ? '…' : ''}</small>` : '<small>Эх постын текст дутуу</small>'}`;
    }
    function catalogNote() {
      if (catalog.state === 'loading') return 'ERP бүтээгдэхүүний бүртгэлийг уншиж байна. Зарын хяналтыг ашиглаж болно.';
      if (catalog.state === 'forbidden') return 'ERP бүтээгдэхүүний бүртгэл харах эрхгүй. Зарын гарчиг, эх постыг харуулж байна.';
      if (catalog.state !== 'ready') return 'ERP бүтээгдэхүүний бүртгэлийг одоогоор уншиж чадсангүй. Зарын гарчиг, эх постыг харуулж байна.';
      if (!catalog.complete) return 'ERP бүтээгдэхүүний бүртгэл хэсэгчлэн уншигдсан. Зартай холбоосыг батлагдсан гэж үзэхгүй.';
      return catalog.products.length ? 'ERP бүтээгдэхүүний код эсвэл яг тохирсон нэрээр зартай холбоно. Тодорхойгүй холбоосыг тусад нь тэмдэглэв.' : 'ERP бүтээгдэхүүний бүртгэл алга. Зарын гарчиг, эх постыг харуулж байна; бүтээгдэхүүний холбоос болон шинэ төлөвийг таамаглахгүй.';
    }
    const localTag = ad => `<span class="boost-tag erp">ERP · ${archives.has(ad.id) ? 'Архивласан' : 'Самбарт'}</span>`;
    const metaTag = ad => `<span class="boost-tag meta">Meta · ${h(ad.metaStatus || 'Төлөв дутуу')}</span>`;
    function cells(ad, actions = true) {
      const assessed = assessment(ad), metricError = ad.metricsState === 'error';
      return `<td><strong>${h(ad.name)}</strong><small>${h(ad.id)}</small></td><td>${productCell(ad)}</td><td>${postCell(ad)}</td><td><strong>${h(ad.pageName)}</strong><small>Page ${h(ad.externalPageId)}</small></td><td>${metaTag(ad)}</td><td>${localTag(ad)}</td><td>${metricError ? 'API алдаа' : h(money(ad.spend))}</td><td>${metricError ? 'API алдаа' : ad.conversations === null ? 'Өгөгдөл дутуу' : h(ad.conversations)}</td><td>${metricError ? 'API алдаа' : ad.costPerConversation === null ? (ad.conversations === 0 ? 'Яриа 0 · тооцохгүй' : 'Өгөгдөл дутуу') : h(money(ad.costPerConversation))}</td><td><span class="boost-tag ${h(assessed.state)}">${h(stateLabel[assessed.state] || assessed.state)}</span>${assessed.reasons.map(reason => `<small>${h(reason)}</small>`).join('')}</td>${actions ? `<td class="boost-actions">${archives.has(ad.id) ? `<button type="button" class="btn secondary" data-boost-restore="${h(ad.id)}">Архиваас сэргээх</button>` : `<button type="button" class="btn secondary" data-boost-improve="${h(ad.id)}">Сайжруулах</button><button type="button" class="text-btn" data-boost-stop="${h(ad.id)}">Зогсоохыг турших</button><button type="button" class="text-btn" data-boost-archive="${h(ad.id)}">Самбарт архивлах</button>`}</td>` : ''}`;
    }
    const table = (ads, actions = true) => `<div class="table-wrap"><table class="boost-ads-table"><thead><tr><th>Зар</th><th>ERP бүтээгдэхүүн</th><th>Эх пост</th><th>Facebook Page</th><th>Meta зарын бодит төлөв</th><th>ERP самбар</th><th>Зарцуулалт</th><th>Мессежийн яриа</th><th>Нэг ярианы өртөг</th><th>Үнэлгээ / шалтгаан</th>${actions ? '<th>Үйлдэл</th>' : ''}</tr></thead><tbody>${ads.map(ad => `<tr data-boost-row="${h(ad.id)}">${cells(ad, actions)}</tr>`).join('')}</tbody></table></div>`;
    function render() {
      if (!current()) { root.replaceChildren(); summary.hidden = true; closeDialog(); return; }
      if (auth.can?.('products.read') !== true) catalog = {state:'forbidden', products:[], complete:false};
      productMatches.clear();
      const visible = rows.filter(ad => !archives.has(ad.id)), poor = visible.filter(ad => assessment(ad).poor);
      const spendComplete = rows.length > 0 && rows.every(ad => ad.metricsState !== 'error' && ad.spend !== null) && complete;
      const observed = Boolean(account) && !loadError, thresholds = policy(), thresholdsReady = thresholds.minSpend > 0 && thresholds.maxCost > 0;
      q('#boost-metrics').innerHTML = `<article><small>Самбарт байгаа зар</small><strong>${observed ? visible.length : '—'}</strong></article><article><small>Үр дүн муутай</small><strong>${observed && thresholdsReady ? poor.length : '—'}</strong><small>${thresholdsReady ? 'Дутуу өгөгдөлтэй зарыг үнэлээгүй' : 'Шүүлтийн босго тохируулна уу'}</small></article><article><small>Нийт зарцуулалт · энэ Page</small><strong>${spendComplete ? h(money(rows.reduce((sum, ad) => sum + ad.spend, 0))) : '—'}</strong><small>${spendComplete ? 'Архивтай нийлсэн дүн' : 'Бүрэн өгөгдөл шаардлагатай'}</small></article><article><small>Архивласан</small><strong>${observed ? archives.size : '—'}</strong></article>`;
      q('#boost-account').textContent = account || '—';
      q('#boost-period').textContent = period ? `${period.since} – ${period.until}` : '—';
      root.querySelectorAll('.boost-currency').forEach(node => { node.textContent = currency ? `(${currency})` : ''; });
      root.querySelectorAll('[data-boost-tab]').forEach(button => { const selected = button.dataset.boostTab === tab; button.classList.toggle('active', selected); button.setAttribute('aria-pressed', String(selected)); });
      q('#boost-more').hidden = !cursor; q('#boost-more').disabled = pending;
      q('#boost-refresh').disabled = pending; q('#boost-page').disabled = pending;
      q('#boost-threshold-note').hidden = ['simulations','products','new-products'].includes(tab);
      q('.boost-filters').hidden = tab === 'simulations';
      root.querySelectorAll('.boost-policy-filter').forEach(label => { label.hidden = ['products','new-products'].includes(tab); });
      q('#boost-catalog-status').textContent = catalogNote();
      q('#boost-catalog-status').hidden = tab === 'simulations';
      if (tab === 'simulations') renderSimulations();
      else if (tab === 'products') renderBoostedProducts();
      else if (tab === 'new-products') renderNewProducts();
      else {
        const search = q('#boost-search').value.trim().toLocaleLowerCase('mn');
        const filtered = rows.filter(ad => (tab === 'archived' ? archives.has(ad.id) : !archives.has(ad.id)) && (tab !== 'poor' || assessment(ad).poor) && searchMatchesAd(ad, search));
        q('#boost-table').innerHTML = filtered.length ? table(filtered) : `<div class="boost-empty">${h(loadError || (pending ? 'Зарын мэдээллийг уншиж байна…' : tab === 'poor' ? 'Тохируулсан босгоор үр дүн муутай зар олдсонгүй. Өгөгдөл дутуу болон API алдаатай зарыг муу гэж тооцохгүй.' : tab === 'archived' ? 'Энэ Page, зарын дансанд архивласан зар алга.' : 'Энэ Page-д харагдах зар алга.'))}</div>`;
      }
      summary.hidden = false;
      q('#boost-dashboard-content').innerHTML = `<p class="boost-hint">${h(pages.find(p => p.id === selectedPage)?.name || 'Page сонгоно уу')} · ${h(account || 'Зарын данс хүлээгдэж байна')} · ${h(period ? `${period.since} – ${period.until}` : '')}</p>${visible.length ? table(visible.slice(0, 5), false) : `<p class="boost-empty">${h(loadError || (pending ? 'Бүүстийн мэдээллийг уншиж байна…' : 'Харагдах зар алга.'))}</p>`}`;
    }
    function searchMatchesAd(ad, search) {
      if (!search) return true;
      const product = productMatch(ad).product;
      return `${ad.name} ${ad.id} ${ad.pageName} ${ad.originalPost?.id || ''} ${ad.originalPost?.text || ''} ${product?.name || ''} ${product?.sku || ''}`.toLocaleLowerCase('mn').includes(search);
    }
    function renderBoostedProducts() {
      if (loadError || !account) { q('#boost-table').innerHTML = `<p class="boost-empty">${h(loadError || (pending ? 'Meta зарын мэдээллийг уншиж байна…' : 'Page сонгож зарын мэдээллийг уншина уу.'))}</p>`; return; }
      const search = q('#boost-search').value.trim().toLocaleLowerCase('mn'), groups = new Map();
      for (const ad of rows) {
        if (!searchMatchesAd(ad, search)) continue;
        const match = productMatch(ad), key = match.product ? `product:${match.product.id}` : `post:${ad.originalPost?.id || ad.id}`;
        if (!groups.has(key)) groups.set(key, {match, ads:[]});
        groups.get(key).ads.push(ad);
      }
      const intro = '<p class="boost-hint">Энэ Page-ийн Meta-д зар бүртгэлтэй бүтээгдэхүүн, постууд. Зогссон болон ERP-д архивласан зарууд мөн багтана; эдгээр нь бодитоор асаалттай гэсэн үг биш.</p>';
      q('#boost-table').innerHTML = intro + (groups.size ? `<div class="boost-product-list">${[...groups.values()].map(group => {
        const first = group.ads[0], product = group.match.product;
        const spendError = group.ads.some(ad => ad.metricsState === 'error');
        const spendKnown = complete && group.ads.every(ad => ad.metricsState !== 'error' && ad.spend !== null);
        return `<article class="boost-product-card"><div class="boost-product-head"><div><span class="boost-tag meta">Meta зар бүртгэлтэй</span><h3>${h(product?.name || first.name)}</h3><small>${product ? `${h(product.sku || 'Кодгүй')} · ERP бүтээгдэхүүн` : 'Зарын гарчиг · ERP бүтээгдэхүүний холбоос батлагдаагүй'}</small><small>${h(first.pageName)} · Page ${h(first.externalPageId)}</small></div><div class="boost-product-spend"><small>${complete ? '' : 'Уншсан '}${group.ads.length} зар · Зарцуулалт</small><strong>${spendError ? 'API алдаа' : spendKnown ? h(money(group.ads.reduce((sum, ad) => sum + ad.spend, 0))) : 'Өгөгдөл дутуу'}</strong></div></div>${productFacts(product)}<div class="boost-product-ads">${group.ads.map(ad => `<div class="boost-product-ad"><div><strong>${h(ad.name)}</strong><small>Зар ${h(ad.id)} · Зарцуулалт: ${ad.metricsState === 'error' ? 'API алдаа' : h(money(ad.spend))}</small>${postCell(ad)}</div><div class="boost-product-states">${metaTag(ad)}${localTag(ad)}</div></div>`).join('')}</div></article>`;
      }).join('')}</div>` : '<p class="boost-empty">Уншсан Meta заруудаас хайлтад тохирох бүтээгдэхүүн, пост олдсонгүй.</p>');
    }
    function renderNewProducts() {
      const intro = '<p class="boost-hint">Байгууллагын ERP-д сүүлийн 30 хоногт бүртгэсэн бүтээгдэхүүн. Meta зартай холбоосыг сонгосон Page-ийн уншсан заруудаар шалгана; шинээр бүртгэсэн бүтээгдэхүүн мөн зартай байж болно.</p>';
      if (catalog.state !== 'ready') { q('#boost-table').innerHTML = `${intro}<p class="boost-empty">${h(catalogNote())}</p>`; return; }
      const search = q('#boost-search').value.trim().toLocaleLowerCase('mn'), now = Date.now();
      const products = catalog.products.filter(product => model.isNewProduct?.(product, now) === true && (!search || `${product.name} ${product.sku || ''}`.toLocaleLowerCase('mn').includes(search))).sort((a, b) => Date.parse(b.createdAt || b.created_at) - Date.parse(a.createdAt || a.created_at));
      q('#boost-table').innerHTML = intro + (products.length ? `<div class="boost-product-list">${products.map(product => {
        const matched = rows.filter(ad => productMatch(ad).product?.id === product.id);
        const created = new Intl.DateTimeFormat('mn-MN', {timeZone:'Asia/Ulaanbaatar', dateStyle:'medium'}).format(new Date(product.createdAt || product.created_at));
        const connection = matched.length ? `Сонгосон Page-д ${matched.length} Meta зар бүртгэлтэй` : loadError || !account ? 'Meta зарын мэдээлэл батлагдаагүй' : 'Сонгосон Page-ийн Meta зартай холбоос батлагдаагүй';
        return `<article class="boost-product-card"><span class="boost-tag new-product">Шинэ ERP бүртгэл</span><h3>${h(product.name)}</h3><small>${h(product.sku || 'Кодгүй')} · ERP-д бүртгэсэн: ${h(created)}</small><p>${h(connection)}</p>${productFacts(product)}${matched.map(ad => `<div class="boost-product-ad"><div><strong>${h(ad.name)}</strong><small>Зар ${h(ad.id)} · Зарцуулалт: ${ad.metricsState === 'error' ? 'API алдаа' : h(money(ad.spend))}</small>${postCell(ad)}</div><div class="boost-product-states">${metaTag(ad)}${localTag(ad)}</div></div>`).join('')}</article>`;
      }).join('')}</div>` : `<p class="boost-empty">${catalog.products.length ? 'Сүүлийн 30 хоногт ERP-д бүртгэсэн, хайлтад тохирох шинэ бүтээгдэхүүн олдсонгүй.' : 'ERP-д шинэ бүтээгдэхүүний бүртгэл алга. Зарын нэрээс шинэ бүтээгдэхүүн гэж таамаглахгүй.'}</p>`);
    }
    async function refreshProducts() {
      const token = ++catalogRequest;
      catalog = {state:'loading', products:[], complete:false};
      try {
        const result = await service.products();
        if (token !== catalogRequest || !current()) return;
        catalog = result;
      } catch {
        if (token !== catalogRequest || !current()) return;
        catalog = {state:'unavailable', products:[], complete:false};
      }
      render();
    }
    function renderSimulations() {
      let records;
      try { records = account ? service.listSimulations(selectedPage, account) : []; }
      catch { q('#boost-table').innerHTML = '<p class="boost-empty">Локал туршилтын бүртгэлийг уншиж чадсангүй.</p>'; return; }
      q('#boost-table').innerHTML = records.length ? `<div class="boost-test-list">${records.map(record => `<article class="boost-test-record"><div><span class="boost-tag">ЛОКАЛ СИМУЛЯЦИ</span><h3>${record.kind === 'stop' ? 'Зогсоох туршилт' : 'Сайжруулах туршилт'}</h3><p>${h(record.adId)} · ${h(pages.find(p => p.id === selectedPage)?.name)} · ${h(account)}</p>${record.draft ? `<p>${h(record.draft.offer)}</p><small>${h(money(record.draft.budget))} / өдөр · ${h(record.draft.durationDays)} хоног · Нийт ${h(money(record.draft.budget * record.draft.durationDays))}</small>` : ''}<small>${h(new Date(record.createdAt).toLocaleString('mn-MN', {timeZone:'Asia/Ulaanbaatar'}))} · Meta төлөв өөрчлөгдөөгүй</small></div><button type="button" class="btn secondary" data-boost-delete="${h(record.id)}">Устгах</button></article>`).join('')}</div>` : '<p class="boost-empty">Энэ браузер, ERP хэрэглэгч, Page, зарын дансанд туршилтын бүртгэл алга.</p>';
    }
    async function refresh(append = false) {
      const token = ++request, pageId = selectedPage;
      closeDialog(); pending = true; loadError = '';
      if (!append) refreshProducts();
      if (!append) { rows = []; archives = new Set(); account = ''; currency = ''; period = null; cursor = null; }
      status('Meta мэдээллийг уншиж байна…'); render();
      if (!pageId) { pending = false; status('Эрхтэй, идэвхтэй Facebook Page олдсонгүй.'); render(); return; }
      try {
        const data = await service.list(pageId, append ? {adAccountId:account, cursor} : {});
        if (token !== request || !current()) return;
        const archivedIds = await service.listArchives(pageId, data.adAccountId);
        if (token !== request || !current()) return;
        // A duplicate or conflicting id is a malformed provider response, not another ad.
        if (append && (data.currency !== currency || data.adAccountId !== account || data.period.since !== period?.since || data.period.until !== period?.until)) throw new Error('Зарын данс, валют эсвэл тайлангийн хугацаа өөрчлөгдсөн. Шинэчилнэ үү.');
        const combined = append ? [...rows, ...data.ads] : data.ads;
        if (new Set(combined.map(ad => ad.id)).size !== combined.length) throw new Error('Зарын давхардсан мэдээлэл ирлээ. Шинэчилнэ үү.');
        rows = combined; account = data.adAccountId; currency = data.currency; period = data.period;
        archives = new Set(archivedIds); complete = data.complete; cursor = data.nextCursor;
        status(`${complete ? 'Мэдээлэл шинэчлэгдлээ.' : 'Хэсэгчилсэн мэдээлэл · дараагийн заруудыг ачаална уу.'} Өгөгдөл дутуу, 0 болон API алдааг тусад нь харуулав.`);
      } catch (error) { if (token !== request || !current()) return; loadError = error.message || 'Бүүстийн мэдээллийг уншиж чадсангүй.'; status(loadError, true); }
      finally { if (token === request) { pending = false; render(); } }
    }
    function closeDialog() {
      if (dialog.open) dialog.close(); dialog.replaceChildren(); currentDialog = null; dialogAd = null;
      dialogReturn?.focus(); dialogReturn = null;
    }
    function openDialog(kind, ad, source) {
      if (!current() || pending) return;
      currentDialog = kind; dialogAd = ad; dialogReturn = source;
      const deletion = kind === 'delete', stop = kind === 'stop';
      const url = safeUrl(ad?.originalPost?.url);
      dialog.innerHTML = `<form id="boost-dialog-form"><div class="boost-dialog-head"><div><span class="boost-tag">${deletion ? 'ТУРШИЛТЫН БҮРТГЭЛ' : 'ЛОКАЛ СИМУЛЯЦИ'}</span><h2 id="boost-dialog-title">${deletion ? 'Туршилтыг устгах' : stop ? 'Зогсоох туршилт' : 'Сайжруулах'}</h2></div><button type="button" class="icon-btn" data-boost-cancel aria-label="Хаах">×</button></div>
        ${deletion ? '<p>Зөвхөн энэ браузерт хадгалсан туршилтын бүртгэлийг устгана.</p>' : `<div class="boost-original"><small>ЭХ ПОСТ · ${h(ad.pageName)}</small><h3>${h(ad.name)}</h3><p>${h(ad.originalPost?.text || 'Эх постын текст ирээгүй байна.')}</p>${url ? `<a href="${h(url)}" target="_blank" rel="noopener noreferrer">Facebook дээр эх постыг харах ↗</a>` : '<small>Эх постын холбоос дутуу</small>'}<p>Meta төлөв: <strong>${h(ad.metaStatus)}</strong></p></div>`}
        ${!deletion && !stop ? `<div class="boost-draft-fields"><label>Санал<textarea name="offer" required maxlength="4000" rows="4">${h(ad.originalPost?.text || ad.name)}</textarea></label><div class="boost-draft-budget"><label>Өдрийн төсөв (${h(currency)})<input type="number" name="budget" min="0.01" max="100000000" step="any" required value="${ad.budgetBasis === 'daily' && ad.budget !== null ? h(ad.budget) : ''}"></label><label>Хугацаа (хоног)<input type="number" name="durationDays" min="1" max="90" step="1" required value="${h(ad.durationDays || 7)}"></label></div><p class="boost-hint">${ad.budget === null ? 'Эх төсөв дутуу.' : `Эх төсөв: ${h(money(ad.budget))}${ad.budgetBasis === 'daily' ? ' / өдөр' : ad.budgetBasis === 'lifetime' ? ' / нийт хугацаа' : ' (төрөл дутуу)'}.`} ${ad.durationDays ? '' : 'Эх хугацаа дутуу; 7 хоног нь туршилтын санал. '}Төсөв болон хугацаа нь зөвхөн туршилтад ашиглагдана.</p></div>` : ''}
        <p class="boost-notice">${deletion ? 'Meta зар болон ERP архивт нөлөөлөхгүй.' : 'Бодит зар нийтлэхгүй, төлбөр үүсгэхгүй, Meta төлөв өөрчлөхгүй.'}</p><p id="boost-dialog-error" role="alert" hidden></p><div class="modal-actions"><button type="button" class="btn secondary" data-boost-cancel>Болих</button><button type="submit" class="btn primary">${deletion ? 'Устгах' : stop ? 'Зогсоохыг турших' : 'Шинэчлээд бүүстлэх · туршилт'}</button></div></form>`;
      dialog.setAttribute('aria-labelledby', 'boost-dialog-title'); dialog.showModal();
      dialog.querySelectorAll('[data-boost-cancel]').forEach(button => { button.onclick = closeDialog; });
      q('#boost-dialog-form').onsubmit = event => {
        event.preventDefault(); if (!current()) { closeDialog(); render(); return; }
        try {
          if (currentDialog === 'delete') service.deleteSimulation(selectedPage, account, dialogAd.id);
          else {
            const draft = currentDialog === 'improve' ? model.validateDraft({offer:dialog.querySelector('[name=offer]').value, budget:Number(dialog.querySelector('[name=budget]').value), durationDays:Number(dialog.querySelector('[name=durationDays]').value)}) : undefined;
            service.simulate(dialogAd, currentDialog, draft);
          }
          closeDialog(); status(deletion ? 'Локал туршилтын бүртгэлийг устгалаа.' : 'Локал симуляци хадгалагдлаа. Meta зар өөрчлөгдөөгүй.'); render();
        } catch (error) { q('#boost-dialog-error').hidden = false; q('#boost-dialog-error').textContent = error.message || 'Туршилтыг хадгалж чадсангүй.'; }
      };
      dialog.querySelector(deletion || stop ? '[data-boost-cancel]' : '[name=offer]').focus();
    }
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) { const bounds = dialog.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog(); } });
    root.addEventListener('click', async event => {
      const button = event.target.closest('button'); if (!button || !current()) return;
      if (button.dataset.boostTab) { tab = button.dataset.boostTab; render(); return; }
      if (button.id === 'boost-refresh') return refresh();
      if (button.id === 'boost-more') return refresh(true);
      const action = ['archive','restore','improve','stop','delete'].find(name => button.hasAttribute(`data-boost-${name}`));
      if (!action || pending) return;
      const id = button.getAttribute(`data-boost-${action}`);
      if (action === 'delete') { const record = service.listSimulations(selectedPage, account).find(item => item.id === id); if (record) openDialog('delete', record, button); return; }
      const ad = rows.find(item => item.id === id); if (!ad) return;
      if (action === 'improve' || action === 'stop') { openDialog(action, ad, button); return; }
      pending = true; const token = request; button.disabled = true; render();
      try {
        await service.setArchived(ad, action === 'archive');
        if (token !== request || !current()) return;
        action === 'archive' ? archives.add(id) : archives.delete(id);
        status(action === 'archive' ? 'Самбарт архивлалаа. Meta зарын төлөв өөрчлөгдөөгүй.' : 'Архиваас сэргээсэн. Meta зарын төлөв өөрчлөгдөөгүй.');
      } catch (error) { if (token === request && current()) status(error.message || 'Архивын сонголтыг хадгалж чадсангүй.', true); }
      finally { if (token === request) { pending = false; render(); } }
    });
    q('#boost-page').onchange = () => {
      selectedPage = q('#boost-page').value;
      try { if (current()) global.localStorage?.setItem(pagePreferenceKey, selectedPage); } catch { /* Page choice is optional; remote reads still work. */ }
      q('#boost-min-spend').value = ''; q('#boost-max-cost').value = ''; refresh();
    };
    ['#boost-search','#boost-min-spend','#boost-max-cost'].forEach(selector => { q(selector).oninput = render; });
    active = {refresh};
    global.addEventListener('focus',()=>{if(!auth.can?.('inventory.read'))for(const p of catalog.products){p.stock=null;p.stockKnown=false;}render();});
    service.pages().then(data => {
      if (!current()) return;
      pages = data; q('#boost-page').innerHTML = data.length ? data.map(page => `<option value="${h(page.id)}">${h(page.name)}</option>`).join('') : '<option value="">Эрхтэй Page алга</option>';
      let preferredPage;
      try { preferredPage = global.localStorage?.getItem(pagePreferenceKey); } catch { /* Use the verified list when storage is unavailable. */ }
      selectedPage = data.find(page => page.id === preferredPage)?.id || data.find(page => page.external_page_id === '111230446983932')?.id || data[0]?.id || '';
      q('#boost-page').value = selectedPage; refresh();
    }).catch(error => { status(error.message || 'Facebook Page-ийг уншиж чадсангүй.', true); q('#boost-page').innerHTML = '<option value="">Page уншигдсангүй</option>'; loadError = 'Facebook Page уншихад алдаа гарлаа.'; render(); });
  }
  global.MomoBoosts = {init, refresh:() => active?.refresh()};
  global.addEventListener('momo:core-ready', init);
})(window);
