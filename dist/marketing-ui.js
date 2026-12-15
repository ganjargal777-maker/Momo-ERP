/* Content tracking shares the ERP session; catalogue and Meta data are never written here. */
(function (global) {
  'use strict';
  const h = value => String(value ?? '').replace(/[&<>"']/gu, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const work = {planned:'Төлөвлөсөн',in_progress:'Хийж байгаа',review:'Хянуулах',done:'Дууссан'};
  const changes = {'':'Даалгаваргүй',new:'Шинэ контент',video:'Бичлэг шинэчлэх',voice:'Хоолой өөрчлөх',repost:'Дахин нийтлэх'};
  const products = {active:'Идэвхтэй',seasonal:'Улирлын бараа',archived:'Архивласан'};
  const boosts = {none:'Бүүстгүй',active:'Бүүсттэй',paused:'Зогсоосон'};
  const options = (values, selected) => Object.entries(values).map(([key,label]) => `<option value="${h(key)}"${key === selected ? ' selected' : ''}>${h(label)}</option>`).join('');
  const money = value => value == null ? '—' : new Intl.NumberFormat('mn-MN').format(value) + '₮';
  let active;
  function init() {
    const auth = global.nexerpAuth, root = document.querySelector('#marketing-root');
    if (!root || !auth?.can?.('marketing.read') || active?.auth === auth) return;
    const model = global.MomoMarketingModel, service = new global.MomoMarketingService(auth);
    const actor = auth.profile.id, org = auth.profile.organizationId;
    const s = {auth,rows:[],loaded:false,loading:false,busy:false,revision:0,summaryRevision:0,context:null,assigneeId:actor,dialog:null};
    active = s;
    const current = () => active === s && global.nexerpAuth === auth && auth.profile?.id === actor && auth.profile?.organizationId === org && auth.can?.('marketing.read') === true;
    const q = selector => root.querySelector(selector);
    root.innerHTML = `<div class="page-heading marketing-heading"><div><p class="eyebrow">MOMO ERP · МАРКЕТИНГ</p><h1>Контентын бүртгэл</h1><p>Контентын ажил, нийтлэх хугацаа, гүйцэтгэлийг нэг дор.</p></div><div class="heading-actions"><button class="btn primary" id="marketing-create" type="button" hidden>Контент бүртгэх</button><button class="btn secondary" id="marketing-export" type="button" disabled>CSV татах</button><button class="btn secondary" id="marketing-refresh" type="button">Шинэчлэх</button></div></div>
      <div class="marketing-links"><span>Контентын ажлын самбар</span><a href="#boost" data-marketing-link="boost" hidden>Бүүстийн хяналт →</a><a href="#reports" data-marketing-link="reports" hidden>Нэгдсэн тайлан →</a></div>
      <p id="marketing-status" role="status" aria-live="polite"></p><p class="marketing-scope" id="marketing-scope"></p>
      <section class="panel marketing-summary"><div class="marketing-summary-head"><div><p class="eyebrow">КОНТЕНТЫН ГҮЙЦЭТГЭЛ</p><h2>Хийсэн ажлаа өдөр бүр хяная</h2><p id="marketing-range-label"></p></div><div class="marketing-period-controls"><label>Хугацаа<select id="marketing-period"><option value="day">Өдөр</option><option value="week" selected>7 хоног</option><option value="month">Сар</option><option value="range">Хугацаагаар</option></select></label><label id="marketing-date-label">Огноо<input id="marketing-date" type="date" value="${h(model.today())}" required></label><label id="marketing-from-label" hidden>Эхлэх<input id="marketing-from" type="date" value="${h(model.today())}"></label><label id="marketing-to-label" hidden>Дуусах<input id="marketing-to" type="date" value="${h(model.today())}"></label></div></div><div class="marketing-metrics" id="marketing-metrics"></div></section>
      <section class="panel marketing-performance"><div class="marketing-performance-heading"><div><h2>Ажилтан бүрийн гүйцэтгэл</h2><p>Одоогийн ажлын төлөв болон сонгосон хугацаанд хийсэн ажлууд.</p></div><label>Нэгтгэл харах<select id="marketing-performance-assignee"><option value="">Өөрийн гүйцэтгэл</option></select></label></div><p id="marketing-performance-status" role="status" aria-live="polite"></p><div class="table-wrap"><table id="marketing-performance-table"><thead><tr><th>Ажилтан</th><th>Бүртгэл</th><th>Одоо дууссан</th><th>Одоо хийж буй</th><th>Хянуулах</th><th>Хугацаанд дуусгасан</th><th>Бичлэг</th><th>Хоолой</th><th>Бүүст</th><th>Дахин нийтэлсэн</th></tr></thead><tbody></tbody></table></div></section>
      <section class="panel marketing-workspace"><div class="marketing-workspace-heading"><div><h2>Контентын ажлууд</h2><p>Сонгосон ажилтны ерөнхий болон бараатай холбоотой контент.</p></div><label class="marketing-assignee-label">Ажилтны бүртгэл<select id="marketing-assignee" disabled><option value="${h(actor)}">Өөрийн бүртгэл</option></select></label><span id="marketing-count"></span></div><div class="marketing-tools"><label class="marketing-search">Хайх<input id="marketing-search" type="search" placeholder="Барааны нэр, код, Page…"></label><label>Ангилал<select id="marketing-category"><option value="">Бүх ангилал</option></select></label><label>Ажлын төлөв<select id="marketing-status-filter"><option value="">Бүх төлөв</option>${options(work,'')}</select></label><label>Бүртгэлийн төлөв<select id="marketing-product-status"><option value="active">Идэвхтэй</option><option value="seasonal">Улирлын бараа</option><option value="archived">Архивласан</option><option value="">Бүгд</option></select></label></div><div class="table-wrap marketing-table-wrap"><table id="marketing-table"><thead><tr><th>Контент / бараа</th><th>Ажилтан</th><th>Үлдэгдэл / үнэ</th><th>Контентын ажил</th><th>Төлөв / хугацаа</th><th>Page</th><th>Бичлэг / хоолой</th><th>Бүүст</th><th>Дахин нийтэлсэн</th><th></th></tr></thead><tbody></tbody></table></div></section>`;
    root.querySelectorAll('[data-marketing-link]').forEach(link => {
      link.hidden = auth.can(link.dataset.marketingLink === 'boost' ? 'social_inbox.read' : 'periodic_reports.view') !== true;
      link.onclick = event => { event.preventDefault(); document.querySelector(`.nav-item[data-view="${link.dataset.marketingLink}"]`)?.click(); };
    });
    const status = (message, error = false) => { q('#marketing-status').textContent = message; q('#marketing-status').classList.toggle('marketing-error', error); };
    function selectedRange() { return model.range(q('#marketing-period').value,q('#marketing-date').value,q('#marketing-from').value,q('#marketing-to').value); }
    async function summary() {
      const mode = q('#marketing-period').value;
      q('#marketing-date-label').hidden = mode === 'range';
      q('#marketing-from-label').hidden = q('#marketing-to-label').hidden = mode !== 'range';
      let range;
      try { range = selectedRange(); } catch (error) { status(error.message,true); return; }
      q('#marketing-range-label').textContent = `${range.from} — ${range.to}`;
      if (!s.context || !current()) return;
      const revision=++s.summaryRevision;
      q('#marketing-performance-status').textContent='Гүйцэтгэлийг нэгтгэж байна…';
      q('#marketing-performance-table tbody').innerHTML='';q('#marketing-metrics').innerHTML='';
      try {
        const report=await service.summary({from_date:range.from,to_date:range.to,assignee_id:q('#marketing-performance-assignee').value||null});
        if(!current()||revision!==s.summaryRevision)return;
        const value=report.totals;
        q('#marketing-metrics').innerHTML = [['video','Бичлэг шинэчилсэн','↻'],['voice','Хоолой өөрчилсөн','◉'],['boost','Бүүст бүртгэсэн','↑'],['repost','Дахин нийтэлсэн','↗']].map(([key,label,icon]) => `<article><span class="marketing-metric-icon ${key}">${icon}</span><div><strong>${h(value[key])}</strong><span>${label}</span></div></article>`).join('') + `<article class="marketing-pending"><div><strong>${h(value.pending)}</strong><span>Одоо дуусаагүй ажил</span></div><small>${h(value.overdue)} хугацаа хэтэрсэн</small></article>`;
        q('#marketing-performance-table tbody').innerHTML=report.members.map(member=>`<tr><td><button class="marketing-member-link" type="button" data-marketing-person="${h(member.id)}">${h(member.name)}</button><small>${h(member.department||'')}</small></td>${['records','done','in_progress','review','completed_in_period','video','voice','boost','repost'].map(key=>`<td>${h(member.totals[key])}</td>`).join('')}</tr>`).join('')||'<tr><td colspan="10">Энэ хүрээнд контентын бүртгэл алга.</td></tr>';
        q('#marketing-performance-status').textContent=`${h(value.records)} бүртгэл · Сонгосон хугацаанд ${h(value.completed_in_period)} ажил дуусгасан. Одоогийн төлөвүүд нь бүх бүртгэлийн өнөөгийн төлөв.`;
      }catch(error){if(current()&&revision===s.summaryRevision){q('#marketing-performance-status').textContent=error.message;q('#marketing-performance-table tbody').innerHTML='<tr><td colspan="10">Гүйцэтгэлийг уншиж чадсангүй.</td></tr>';}}
    }
    function filtered() {
      const search = q('#marketing-search').value.trim().toLocaleLowerCase(), category = q('#marketing-category').value, state = q('#marketing-status-filter').value, product = q('#marketing-product-status').value;
      return s.rows.filter(row => (!category || row.category === category) && (!state || row.work_status === state) && (!product || row.product_status === product) && (!search || [row.name,row.sku,row.description,...row.page_names].join(' ').toLocaleLowerCase().includes(search)));
    }
    let tableLimit = 100;
    function renderTable(reset = true) {
      if (!current()) return;
      if (reset) tableLimit = 100;
      const rows = filtered(), today = model.today();
      q('#marketing-count').textContent = `${rows.length.toLocaleString('mn-MN')} / ${s.rows.length.toLocaleString('mn-MN')} бүртгэл`;
      q('#marketing-table tbody').innerHTML = rows.slice(0,tableLimit).map(row => {
        const overdue = row.work_status !== 'done' && row.due_date && row.due_date < today, age = model.age(row,today);
        return `<tr><td><strong>${h(row.name)}</strong><small><code>${h(row.sku)}</code> · ${h(row.category || 'Ангилалгүй')}</small>${row.product_status !== 'active' ? `<span class="marketing-badge">${h(products[row.product_status])}</span>` : ''}</td><td><strong>${h(row.assignee_name)}</strong><small>${h(row.department||'')}</small>${row.completed_at ? `<small>Дуусгасан · ${h(new Intl.DateTimeFormat('mn-MN',{timeZone:'Asia/Ulaanbaatar',dateStyle:'short',timeStyle:'short'}).format(new Date(row.completed_at)))}</small>` : ''}</td><td><strong>${row.stock == null ? '—' : h(row.stock)+' ш'}</strong><small>${h(money(row.sale_price))}</small></td><td><strong>${h(changes[row.change_type])}</strong><small class="marketing-excerpt">${h(row.description || 'Постны текст оруулаагүй')}</small></td><td><span class="marketing-badge ${h(row.work_status)}">${h(work[row.work_status])}</span><small class="${overdue ? 'marketing-overdue' : ''}">${h(row.due_date || 'Хугацаа сонгоогүй')}${overdue ? ' · Хэтэрсэн' : ''}</small></td><td><div class="marketing-page-tags">${row.page_names.map(name => `<span>${h(name)}</span>`).join('') || '<small>Сонгоогүй</small>'}</div></td><td><small>Бичлэг · ${h(row.video_date || '—')}</small><small>Хоолой · ${h(row.voice_date || '—')}</small></td><td><span class="marketing-badge ${h(row.boost_status)}">${h(boosts[row.boost_status])}</span><small>${h(row.boost_date || '—')}</small></td><td><strong>${h(row.repost_date || '—')}</strong><small>${age === null ? 'Нийтэлсэн огноогүй' : `${age} хоног өнгөрсөн`}</small></td><td><button type="button" class="btn secondary marketing-edit" data-marketing-edit="${h(row.product_id)}">${row.can_edit === true && service.canManage(row.assignee_id) ? 'Засах' : 'Харах'}</button></td></tr>`;
      }).join('') || `<tr><td colspan="10" class="marketing-empty">${s.loading ? 'Барааны бүртгэлийг уншиж байна…' : !s.loaded ? 'Бүртгэл ачаалагдаагүй. Шинэчлэх товчийг дарна уу.' : 'Энэ сонголтод бүртгэл алга. Контент бүртгэх товчоор ажлаа нэмнэ үү.'}</td></tr>`;
      q('#marketing-more')?.remove();
      if (rows.length > tableLimit) q('.marketing-workspace').insertAdjacentHTML('beforeend','<button type="button" class="btn secondary marketing-more" id="marketing-more">Дараагийн 100 бараа</button>');
    }
    async function refresh() {
      if (!current() || s.loading || s.busy) return;
      const revision = ++s.revision; s.loading = true;
      q('#marketing-refresh').disabled = true;q('#marketing-assignee').disabled=true; status('ERP бараа болон контентын бүртгэлийг уншиж байна…'); renderTable();
      try {
        const context = await service.context();
        if (!current() || revision !== s.revision) return;
        s.context=context; q('#marketing-create').hidden=!service.canManage(actor);
        if(!context.members.some(member=>member.id===s.assigneeId))s.assigneeId=context.default_assignee_id;
        q('#marketing-assignee').innerHTML=context.members.map(member=>`<option value="${h(member.id)}"${member.id===s.assigneeId?' selected':''}>${h(member.name)}${member.id===actor?' · Өөрийн бүртгэл':''}</option>`).join('');
        const summarySelection=q('#marketing-performance-assignee').value;
        const scopeLabel={own:'Өөрийн гүйцэтгэл',team:'Хариуцсан ажилтнуудын нийлбэр',organization:'Байгууллагын нийт гүйцэтгэл'}[context.scope];
        q('#marketing-performance-assignee').innerHTML=`<option value="">${h(scopeLabel)}</option>`+context.members.map(member=>`<option value="${h(member.id)}">${h(member.name)}</option>`).join('');
        q('#marketing-performance-assignee').value=context.members.some(member=>member.id===summarySelection)?summarySelection:'';
        q('#marketing-scope').textContent=scopeLabel+' · '+context.actor.name;
        summary();
        const rows = await service.list({assignee_id:s.assigneeId});
        if (!current() || revision !== s.revision) return;
        s.rows = rows; s.loaded = true;
        const old = q('#marketing-category').value, categories = [...new Set(rows.map(row => row.category).filter(Boolean))].sort((a,b) => a.localeCompare(b,'mn'));
        q('#marketing-category').innerHTML = '<option value="">Бүх ангилал</option>' + categories.map(name => `<option value="${h(name)}">${h(name)}</option>`).join('');
        q('#marketing-category').value = categories.includes(old) ? old : '';
        q('#marketing-export').disabled = false;
        const selected=context.members.find(member=>member.id===s.assigneeId);
        status(`${selected?.name||''} · ${rows.length.toLocaleString('mn-MN')} контентын бүртгэл шинэчлэгдлээ.`);
      } catch (error) { if (current() && revision === s.revision) status(error.message,true); }
      finally { if (current() && revision === s.revision) { s.loading = false; q('#marketing-refresh').disabled = false;q('#marketing-assignee').disabled=!s.context||s.context.members.length<2; renderTable(); } }
    }
    function closeDialog() {
      if (!s.dialog || s.busy) return;
      const {element,opener} = s.dialog;
      if (typeof element.close === 'function' && element.open) element.close();
      element.remove(); s.dialog = null; opener?.focus();
    }
    function openCreate(opener) {
      if(!current() || !service.canManage(actor) || s.dialog || s.loading)return;
      const element=document.createElement('dialog'),requestId=crypto.randomUUID();element.id='marketing-create-dialog';element.className='marketing-dialog';element.setAttribute('aria-labelledby','marketing-create-title');
      element.innerHTML='<div class="marketing-dialog-heading"><div><p class="eyebrow">МАРКЕТИНГ</p><h2 id="marketing-create-title">Контент бүртгэх</h2><p>Өөрийн контентын ажлын гарчгийг оруулна уу.</p></div><button type="button" class="icon-btn" data-marketing-close aria-label="Хаах">×</button></div><form id="marketing-create-form"><div class="marketing-form-grid"><label class="marketing-wide">Контентын гарчиг<input name="title" required maxlength="500" placeholder="Жишээ: Шинэ жилийн сурталчилгааны бичлэг"></label><label class="marketing-wide">Код / тэмдэглэгээ<input name="sku" maxlength="100" placeholder="Сонголтоор"></label></div><p id="marketing-create-error" class="marketing-dialog-error" role="alert" hidden></p><div class="marketing-dialog-actions"><button type="button" class="btn secondary" data-marketing-close>Болих</button><button type="submit" class="btn primary">Бүртгэх</button></div></form>';
      document.body.append(element);s.dialog={element,opener};element.querySelectorAll('[data-marketing-close]').forEach(button=>button.onclick=closeDialog);element.addEventListener('cancel',event=>{event.preventDefault();closeDialog();});element.showModal();element.querySelector('[name="title"]').focus();
      element.querySelector('form').onsubmit=async event=>{
        event.preventDefault();if(s.busy||!current())return;const form=event.currentTarget,error=element.querySelector('#marketing-create-error');s.busy=true;form.querySelector('[type="submit"]').disabled=true;error.hidden=true;
        try{const saved=await service.create({title:form.elements.title.value,sku:form.elements.sku.value,request_id:requestId});if(!current())return;s.busy=false;closeDialog();s.assigneeId=actor;for(const key of ['#marketing-search','#marketing-category','#marketing-status-filter'])q(key).value='';q('#marketing-product-status').value='active';await refresh();const row=s.rows.find(item=>item.product_id===saved.product_id);if(row)openDialog(row,opener);status('Контент бүртгэгдлээ. Ажлын төлөв, текст болон огноогоо оруулна уу.');}
        catch(failure){if(current()){error.textContent=failure.message;error.hidden=false;}}
        finally{s.busy=false;if(element.isConnected)form.querySelector('[type="submit"]').disabled=false;}
      };
    }
    function openDialog(row,opener) {
      if (!current() || s.dialog) return;
      const writable = row.can_edit === true && service.canManage(row.assignee_id), element = document.createElement('dialog');
      element.id = 'marketing-dialog'; element.className = 'marketing-dialog'; element.setAttribute('aria-labelledby','marketing-dialog-title');
      const dateField = (field,label) => `<label>${label}<input name="${field}" type="date" value="${h(row[field] || '')}"></label>`;
      element.innerHTML = `<div class="marketing-dialog-heading"><div><p class="eyebrow">КОНТЕНТЫН БҮРТГЭЛ</p><h2 id="marketing-dialog-title">${h(row.name)}</h2><p>${h(row.sku)} · ${h(row.category || 'Ангилалгүй')}</p></div><button class="icon-btn" type="button" data-marketing-close aria-label="Хаах">×</button></div><form id="marketing-form"><fieldset${writable ? '' : ' disabled'}><div class="marketing-form-grid"><label>Контентын ажил<select name="change_type">${options(changes,row.change_type)}</select></label><label>Ажлын төлөв<select name="work_status">${options(work,row.work_status)}</select></label>${dateField('due_date','Дуусгах хугацаа')}<label>Бүртгэлийн төлөв<select name="product_status">${options(products,row.product_status)}</select></label><label class="marketing-wide">Нийтлэх Page-үүд<input name="page_names" maxlength="2019" value="${h(row.page_names.join(', '))}" placeholder="Page-ийн нэрсийг таслалаар тусгаарлана"><small>Жишээ: MOMO Shop, MOMO Home</small></label>${dateField('video_date','Бичлэг шинэчилсэн өдөр')}${dateField('voice_date','Хоолой өөрчилсөн өдөр')}<label>Бүүстийн төлөв<select name="boost_status">${options(boosts,row.boost_status)}</select></label>${dateField('boost_date','Бүүст бүртгэсэн өдөр')}${dateField('repost_date','Дахин нийтэлсэн өдөр')}<label class="marketing-wide">Постны текст / тайлбар<textarea name="description" rows="6" maxlength="12000" placeholder="Нийтлэлийн текст, хийх өөрчлөлт…">${h(row.description)}</textarea></label></div></fieldset><p class="marketing-dialog-error" id="marketing-form-error" role="alert" hidden></p><div class="marketing-dialog-actions"><button type="button" class="btn secondary" data-marketing-close>Хаах</button>${writable ? '<button type="submit" class="btn primary">Хадгалах</button>' : '<span class="marketing-readonly">Зөвхөн харах эрхтэй</span>'}</div></form>`;
      document.body.append(element); s.dialog = {element,opener};
      element.querySelectorAll('[data-marketing-close]').forEach(button => button.onclick = closeDialog);
      element.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
      element.addEventListener('click', event => { if (event.target === element) { const rect = element.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(); } });
      element.showModal();
      element.querySelector(writable ? '[name="change_type"]' : '[data-marketing-close]').focus();
      element.querySelector('form').onsubmit = async event => {
        event.preventDefault(); if (!current() || !writable || s.busy) return;
        const form = event.currentTarget, errorBox = element.querySelector('#marketing-form-error'), payload = {product_id:row.product_id,assignee_id:row.assignee_id,version:row.version};
        for (const [key,value] of new FormData(form)) payload[key] = key === 'page_names' ? [...new Set(String(value).split(',').map(v => v.trim()).filter(Boolean))] : key.endsWith('_date') ? value || null : value;
        errorBox.hidden = true;
        try {
          model.validate(payload); s.busy = true; form.querySelector('button[type="submit"]').disabled = true;
          const saved = await service.save(payload);
          if (!current()) { element.remove(); s.dialog = null; return; }
          s.rows = s.rows.map(item => item.product_id === row.product_id ? {...item,...saved} : item);
          s.busy = false; closeDialog(); renderTable(); summary(); status('Контентын бүртгэл хадгалагдлаа.');
        } catch (error) { if (current()) { errorBox.textContent = error.message; errorBox.hidden = false; } }
        finally { s.busy = false; if (element.isConnected) form.querySelector('button[type="submit"]').disabled = false; }
      };
    }
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-marketing-edit]');
      if (button) { const row = s.rows.find(item => item.product_id === button.dataset.marketingEdit); if (row) openDialog(row,button); }
      const member=event.target.closest('[data-marketing-person]');
      if(member&&!s.loading&&!s.busy&&s.context?.members.some(person=>person.id===member.dataset.marketingPerson)){s.assigneeId=member.dataset.marketingPerson;s.rows=[];s.loaded=false;q('#marketing-export').disabled=true;refresh();}
      if (event.target.closest('#marketing-more')) { tableLimit += 100; renderTable(false); }
    });
    ['#marketing-search','#marketing-category','#marketing-status-filter','#marketing-product-status'].forEach(selector => q(selector).addEventListener(selector.includes('search') ? 'input' : 'change',() => renderTable()));
    ['#marketing-period','#marketing-date','#marketing-from','#marketing-to'].forEach(selector => q(selector).onchange = summary);
    q('#marketing-refresh').onclick = refresh; q('#marketing-create').onclick=event=>openCreate(event.currentTarget);
    q('#marketing-assignee').onchange=()=>{if(!s.loading&&!s.busy){s.assigneeId=q('#marketing-assignee').value;s.rows=[];s.loaded=false;q('#marketing-export').disabled=true;refresh();}};
    q('#marketing-performance-assignee').onchange=summary;
    q('#marketing-export').onclick = () => {
      if (!current() || !s.loaded) return;
      const fields = ['sku','name','category','assignee_name','department','change_type','work_status','due_date','page_names','video_date','voice_date','boost_status','boost_date','repost_date','description'];
      const csv = '\ufeff' + [fields,...filtered().map(row => fields.map(key => Array.isArray(row[key]) ? row[key].join(', ') : row[key]))].map(row => row.map(model.csvCell).join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})), link = document.createElement('a');
      link.href = url; link.download = 'momo-marketing-' + model.today() + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
    };
    summary(); renderTable();
    const maybeLoad = () => { if (!s.loaded && !s.loading && (location.hash === '#marketing' || document.querySelector('#view-marketing')?.classList.contains('active'))) refresh(); };
    document.querySelectorAll('[data-view="marketing"],[data-view-link="marketing"]').forEach(button => button.addEventListener('click',() => queueMicrotask(maybeLoad)));
    global.addEventListener('hashchange',maybeLoad);
    maybeLoad();
    global.MomoMarketing = {refresh};
  }
  global.addEventListener('momo:core-ready',init);
})(window);
