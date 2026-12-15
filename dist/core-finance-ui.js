/* Financial extension plugs into the existing core surface, never a second ledger. */
(function(global){'use strict';
 const h=v=>String(v??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const money=v=>v==null?'Тодорхойгүй':new Intl.NumberFormat('mn-MN',{maximumFractionDigits:2}).format(Number(v))+' ₮';
 const channel={facebook:'Facebook',instagram:'Instagram',website:'Вэбсайт',store:'Шууд',phone:'Утас',other:'Бусад',unclassified:'Ангилаагүй'};
 const category={other:'Ангилаагүй',operating:'Үйл ажиллагаа',procurement:'Бараа татан авалт',order_collection:'Захиалгын төлбөр'};
 let service,view,summary,epoch=0,busy=false,filters={},legacyAdd,addCaptured=false;
 const current=()=>{if(!service)return false;try{service.ensure();return true;}catch{return false;}};
 const message=(text,error=false)=>{const el=view?.querySelector('[data-finance-status]');if(el){el.textContent=text;el.setAttribute('role',error?'alert':'status');}};
 const table=(heads,rows)=>'<div class="table-wrap"><table><thead><tr>'+heads.map(x=>'<th>'+h(x)+'</th>').join('')+'</tr></thead><tbody>'+(rows.length?rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="'+heads.length+'">Бүртгэл алга.</td></tr>')+'</tbody></table></div>';
 function card(title,value){return '<article><span>'+h(title)+'</span><strong>'+h(money(value))+'</strong></article>';}
 function bindAdd(extended){const add=document.querySelector('#core-add-finance');if(!add)return;if(!addCaptured){legacyAdd=add.onclick;addCaptured=true;}add.hidden=!service.canWrite();add.onclick=extended?()=>openForm():legacyAdd;}
 function render(){
  if(!current()||!summary)return;bindAdd(true);const s=summary;view.querySelector('[data-finance-details]').innerHTML=
   '<div class="finance-cards">'+card('Хүргэгдсэн барааны борлуулалт',s.sales.deliveredRevenue)+card('Борлуулсан барааны өртөг',s.sales.cogs)+card('Нийт ашиг (татвар, зардлын өмнөх)',s.sales.grossProfit)+card('Татан авалтад төлсөн мөнгө',s.cash.procurementCashOutflow)+card('Үйл ажиллагааны цэвэр зарлага',s.cash.operatingExpense)+card('Нийлүүлэгчийн өглөг',s.payables.payable)+card('Захиалгын авлага',s.receivables.receivable)+card('Харилцагчид буцаах төлбөр',s.receivables.customerRefundsDue)+card('Нийлүүлэгчээс авах буцаалт',s.payables.supplierRefundsDue)+'</div>'+
   '<p class="muted">Мөнгөн урсгал нь ашиг биш. Бараа татан авалтын төлбөрийг борлуулсан барааны өртгөөс дахин хасаагүй. Авлага, өглөг нь одоогийн нийт үлдэгдэл.</p>'+
   (s.sales.unknownCostOrders?'<p role="status">Өртөг нь баталгаажаагүй '+h(s.sales.unknownCostOrders)+' захиалга байна. Нийт өртөг, ашгийг зохиож харуулаагүй.</p>':'')+
   (s.payables.unknownTotalDocuments?'<p role="status">Нийт өртөггүй '+h(s.payables.unknownTotalDocuments)+' татан авалт өглөгийн дүнд ороогүй.</p>':'')+
   '<h3>Салбарын борлуулалт / нийт ашиг</h3>'+table(['Салбар','Борлуулалт','Өртөг','Нийт ашиг'],(s.sales_branches??[]).map(b=>[h(b.name??'Салбаргүй'),h(money(b.revenue)),h(money(b.cogs)),h(money(b.gross_profit))]))+'<h3>Сувгийн борлуулалт / нийт ашиг</h3>'+table(['Суваг','Борлуулалт','Өртөг','Нийт ашиг'],(s.sales_channels??[]).map(c=>[h(channel[c.sales_channel]??'Ангилаагүй'),h(money(c.revenue)),h(money(c.cogs)),h(money(c.gross_profit))]))+'<h3>Салбарын мөнгөн урсгал</h3>'+table(['Салбар','Цэвэр мөнгөн урсгал'],s.branches.map(b=>[h(b.name),h(money(b.net_cashflow))]))+
   '<h3>Борлуулалтын сувгийн мөнгөн урсгал</h3>'+table(['Суваг','Цэвэр мөнгөн урсгал'],s.channels.map(c=>[h(channel[c.sales_channel]??c.sales_channel),h(money(c.net_cashflow))]))+
   '<h3>Гүйлгээний удирдлага · хамгийн сүүлийн 100</h3>'+table(['Огноо','Төрөл','Дүн','Ангилал / тайлбар','Үйлдэл'],s.entries.map(e=>[h(new Date(e.occurred_at).toLocaleString('mn-MN',{timeZone:'Asia/Ulaanbaatar'})),e.entry_type==='income'?'Орлого':'Зарлага',h(money(e.amount)),h(category[e.category]??e.category)+'<br>'+h(e.description),e.can_reverse&&service.canWrite()?'<button type="button" class="text-btn" data-finance-reverse="'+h(e.id)+'">Буцаах</button>':e.reversal_of?'Буцаалт':'—']));
  view.querySelectorAll('[data-finance-reverse]').forEach(b=>{b.onclick=()=>openForm(b.dataset.financeReverse);});
 }
 async function refresh(){
  if(!view||!service)return;const generation=++epoch;message('Санхүүгийн бодит мэдээллийг уншиж байна…');
  try{const r=await service.summary(filters);if(generation!==epoch||!current())return;summary=r;render();message(r.from+' — '+r.to+' · Supabase');}
  catch(e){if(generation!==epoch)return;summary=null;bindAdd(false);view.querySelector('[data-finance-details]').innerHTML='';message(e.message,true);}
 }
 function openForm(reversal){
  if(!current()||!service.canWrite()||!summary||busy)return;
  const existing=document.querySelector('#core-finance-action');if(existing)return;
  const formService=service;const modal=document.createElement('div');modal.id='core-finance-action';modal.className='modal-backdrop open';
  modal.innerHTML='<div class="modal" role="dialog" aria-modal="true"><div class="modal-head"><h2>'+ (reversal?'Гүйлгээг буцаах':'Мөнгөн гүйлгээ')+'</h2><button type="button" data-close class="icon-btn" aria-label="Хаах">×</button></div><form><div class="form-grid">'+
   (reversal?'<p>Эх гүйлгээг устгахгүй. Ижил дүнтэй эсрэг гүйлгээ нэг удаа үүснэ.</p>':'<label>Орлого / зарлага<select name="entry_type"><option value="income">Орлого</option><option value="expense">Зарлага</option></select></label><label>Ангилал<select name="category">'+Object.entries(category).map(([k,v])=>'<option value="'+k+'">'+h(v)+'</option>').join('')+'</select></label><label>Дүн (₮)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Захиалга<select name="order_id"><option value="">Холбохгүй</option>'+summary.orders.map(o=>'<option value="'+h(o.id)+'">ORD-'+h(o.order_number)+' · үлдэгдэл '+h(money(o.remaining))+'</option>').join('')+'</select></label><label>Татан авалт<select name="procurement_id"><option value="">Холбохгүй</option>'+summary.procurements.filter(p=>p.total_amount!=null&&Number(p.remaining)>0).map(p=>'<option value="'+h(p.id)+'">'+h(p.supplier_name)+' · үлдэгдэл '+h(money(p.remaining))+'</option>').join('')+'</select></label><label>Салбар<select name="branch_id"><option value="">Сонгоогүй / баримтын салбар</option>'+summary.branches.filter(b=>b.id).map(b=>'<option value="'+h(b.id)+'">'+h(b.name)+'</option>').join('')+'</select></label><label>Суваг<select name="sales_channel"><option value="">Ангилаагүй</option>'+Object.entries(channel).filter(([k])=>k!=='unclassified').map(([k,v])=>'<option value="'+k+'">'+h(v)+'</option>').join('')+'</select></label>')+
   '<label>'+ (reversal?'Буцаах шалтгаан':'Тайлбар')+'<textarea name="description" maxlength="1000" required></textarea></label></div><p data-error role="alert"></p><div class="modal-actions"><button type="button" class="btn secondary" data-close>Болих</button><button type="submit" class="btn primary">'+(reversal?'Буцаалтыг батлах':'Хадгалах')+'</button></div></form></div>';
  document.body.appendChild(modal);const form=modal.querySelector('form'),requestId=crypto.randomUUID();let attempted=null;
  modal.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if(!busy)modal.remove();});
  form.onsubmit=async event=>{event.preventDefault();if(busy||!current()||service!==formService)return;const data=Object.fromEntries(new FormData(form));const p=reversal?{request_id:requestId,entry_id:reversal,reason:data.description}:{...data,request_id:requestId};
   const fingerprint=JSON.stringify(p);if(attempted!==null&&attempted!==fingerprint){modal.querySelector('[data-error]').textContent='Хүсэлт илгээгдсэн. Ижил мэдээллээр дахин оролдох эсвэл хадгалсан төлөвийг шалгана уу.';return;}
   attempted=fingerprint;busy=true;form.querySelector('[type=submit]').disabled=true;
   try{await(reversal?formService.reverse(p):formService.record(p));if(!current()||service!==formService)return;modal.remove();await global.momoCoreUi?.refresh();await refresh();}
   catch(e){if(['22023','23514','42501','P0002'].includes(e.code))attempted=null;modal.querySelector('[data-error]').textContent=e.message;}
   finally{busy=false;if(form.isConnected)form.querySelector('[type=submit]').disabled=false;}
  };
 }
 function setup(){
  const host=document.querySelector('#view-finance');if(!host||!global.MomoCoreFinanceService||!global.momoCoreUi)return;
  try{if(!current())service=new global.MomoCoreFinanceService(global.nexerpAuth);}catch{document.querySelector('#core-finance-root')?.remove();summary=null;return;}
  view=document.querySelector('#core-finance-root');if(!view){view=document.createElement('section');view.id='core-finance-root';view.className='panel';view.innerHTML='<div class="panel-head"><h3>Өртөг, авлага, өглөг</h3></div><form data-finance-filter class="form-grid"><label>Эхлэх өдөр<input name="from" type="date"></label><label>Дуусах өдөр<input name="to" type="date"></label><button type="submit" class="btn secondary">Харах</button></form><p data-finance-status role="status"></p><div data-finance-details></div>';host.appendChild(view);view.querySelector('form').onsubmit=e=>{e.preventDefault();filters=Object.fromEntries(new FormData(e.target));refresh();};}
  bindAdd(Boolean(summary));
  refresh();
 }
 global.addEventListener('momo:core-ui-ready',setup);
 global.addEventListener('momo:core-data-ready',setup);
 global.addEventListener('hashchange',()=>{if(location.hash==='#finance')setup();});
 global.addEventListener('momo:auth-changed',()=>{epoch++;summary=null;document.querySelector('#core-finance-root')?.remove();document.querySelector('#core-finance-action')?.remove();});
 if(global.momoCoreUi)setup();
})(window);
