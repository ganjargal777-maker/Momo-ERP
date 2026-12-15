/* One authorized SIS snapshot. No SIS API or warehouse stock mutation. */
(function(global){
 'use strict';
 const SOURCE='d3879c246c486f493ed8cc3d01ce88de8f0fad452a26794b387ec86d8bdf08d8';
 const ORG='6c8017d2-664b-4290-b8e5-c08067e23714',URL='https://lxjkkqypiwnnrjmnpick.supabase.co';
 let mounted=null,mountGeneration=0;
 const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
 const naiveIso=date=>{const iso=date.toISOString();return iso.endsWith('.000Z')?iso.slice(0,-5):iso.slice(0,-1)+'000';};
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
 function payloadFromRows(rows,name,capturedAt){
  const parsed=global.MomoSISModel.parseCatalogRows(rows),grouped=new Map();
  if(parsed.errors.some(e=>e.row===1)||parsed.counts.total!==2378||parsed.counts.accepted!==2313||parsed.counts.rejected!==65)throw Error('SIS файлын шалгалтын дүн 2,313 зөв / 65 тусгаарласан мөртэй таарахгүй байна.');
  for(const e of parsed.errors){if(!grouped.has(e.row))grouped.set(e.row,new Set());grouped.get(e.row).add(e.code);}
  const createdIndex=parsed.headers.indexOf('Үүсэгсэн огноо');
  return {file_sha256:SOURCE,file_name:name,captured_at:capturedAt,total_rows:parsed.counts.total,
   rows:parsed.rows.map(r=>({row:r.rowNumber,code:r.sku,name:r.name,category:r.category,department:r.section,sale_price:r.price,discount_price:r.discountPrice,cost_price:r.cost,total_stock:r.stock,product_number:r.productNumber,source_created_at:createdIndex>=0&&rows[r.rowNumber-1]?.[createdIndex]!=null?String(rows[r.rowNumber-1][createdIndex]).slice(0,100):null})),
   rejections:[...grouped].map(([row,codes])=>({row,codes:[...codes].sort()})).sort((a,b)=>a.row-b.row)};
 }
 async function mount(){
  const auth=global.nexerpAuth,core=global.momoCoreUi,grid=document.querySelector('#product-grid');
  if(!auth?.client||!core||!grid||!global.MomoSISModel)return;
  const client=auth.client,actorId=auth.profile?.id;
  if(mounted?.auth===auth&&mounted.client===client&&mounted.actorId===actorId&&mounted.grid===grid&&mounted.root.isConnected)return;
  const epoch=++mountGeneration;
  const sameScope=()=>global.nexerpAuth===auth&&auth.client===client&&auth.profile?.id===actorId&&(auth.profile?.organizationId??auth.profile?.organization_id)===ORG&&client.supabaseUrl?.replace(/\/$/u,'')===URL;
  const org=auth.profile?.organizationId??auth.profile?.organization_id;
  if(org!==ORG||auth.client.supabaseUrl?.replace(/\/$/u,'')!==URL)return;
  let context;try{context=await client.rpc('core_sis_import_context');}catch{return;}
  if(epoch!==mountGeneration||grid!==document.querySelector('#product-grid')||core!==global.momoCoreUi||!sameScope()||context.error||context.data?.can_import!==true||context.data.actor_id!==actorId||context.data.organization_id!==ORG)return;
  if(mounted)mounted.root.remove();
  const root=el('section'),title=el('h3','SIS бүтээгдэхүүн холбох'),note=el('p','Өмнө татсан 2,378 мөртэй файлын 2,313 зөв мөрийг холбоно. Алдаатай 65 мөрийг тусгаарлана. Агуулахын үлдэгдэл үүсгэхгүй.'),file=el('input'),preview=el('button','Файлыг шалгах'),submit=el('button','2,313 барааг ERP-тэй холбох'),status=el('p');
  root.id='sis-import-tools';root.className='panel';root.style.cssText='padding:18px;margin:14px 0;display:flex;gap:12px;flex-wrap:wrap;align-items:center';title.style.width=note.style.width=status.style.width='100%';note.style.fontSize='12px';
  file.type='file';file.accept='.xlsx';file.setAttribute('aria-label','SIS-ийн 2,378 мөртэй Excel файл');preview.type=submit.type='button';preview.className='btn secondary';submit.className='btn primary';submit.disabled=true;status.setAttribute('role','status');
  root.append(title,note,file,preview,submit,status);grid.before(root);mounted={root,auth,client,actorId,grid};
  let prepared=null,busy=false,generation=0;
  const current=()=>mounted?.root===root&&root.isConnected&&grid===document.querySelector('#product-grid')&&sameScope();
  const controls=()=>{const stale=!current();file.disabled=preview.disabled=busy||stale;submit.disabled=busy||stale||!prepared;};
  const message=text=>{if(current())status.textContent=text;};
  file.addEventListener('change',()=>{generation++;prepared=null;controls();message('Файлыг шалгаад холбоно уу.');});
  preview.addEventListener('click',async()=>{
   if(!current()||busy)return;const source=file.files?.[0];prepared=null;if(!source){message('SIS-ийн Excel файлаа сонгоно уу.');return;}
   const epoch=++generation;busy=true;controls();message('Файлыг шалгаж байна…');
   try{
    if(source.size>16*1024*1024||!source.name.toLowerCase().endsWith('.xlsx'))throw Error('16 MB-аас бага XLSX файл сонгоно уу.');
    const bytes=await source.arrayBuffer(),hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
    if(hash!==SOURCE)throw Error('Өмнө шалгасан SIS Excel файлтай таарахгүй байна. baraa (2).xlsx файлыг сонгоно уу.');
    if(!global.ExcelJS?.Workbook)throw Error('Excel сан бэлэн биш байна. Хуудсаа шинэчилнэ үү.');
    const book=new global.ExcelJS.Workbook();await book.xlsx.load(bytes);const sheet=book.worksheets[0];
    if(!sheet||sheet.rowCount>5001||sheet.columnCount>30)throw Error('Файлын хэмжээ, багана тохирохгүй байна.');
    let rows=[];for(let n=1;n<=sheet.rowCount;n++){const row=[];for(let c=1;c<=sheet.columnCount;c++){let value=sheet.getCell(n,c).value;if(value instanceof Date)value=naiveIso(value);else if(value!==null&&typeof value==='object')throw Error('Томьёо эсвэл дэмжигдээгүй нүдтэй байна.');row.push(value??null);}rows.push(row);}
    const used=rows.reduce((max,row)=>Math.max(max,row.reduce((last,v,i)=>v!==null&&String(v).trim()?i+1:last,0)),0);rows=rows.map(row=>row.slice(0,used));
    const next=payloadFromRows(rows,source.name,new Date().toISOString());if(!current()||epoch!==generation)return;prepared=next;
    message('Шалгалт амжилттай: 2,313 зөв мөр; 65 мөр тусгаарлагдана. Давхар SKU-г дахин үүсгэхгүй.');
   }catch(error){message(error.message||'Excel файлыг уншиж чадсангүй.');}finally{busy=false;controls();}
  });
  submit.addEventListener('click',async()=>{
   if(!current()||busy||!prepared)return;busy=true;controls();message('Барааны мэдээллийг холбож байна…');
   try{
    const fresh=await client.rpc('core_sis_import_context');if(!current())return;
    if(fresh.error||fresh.data?.can_import!==true||fresh.data.actor_id!==context.data.actor_id||fresh.data.organization_id!==ORG)throw Error('Импортлох эрх өөрчлөгдсөн байна. Дахин нэвтэрнэ үү.');
    const result=await client.rpc('core_import_sis_catalog',{payload:prepared});if(!current())return;
    if(result.error)throw Error('Холболтын үр дүнг баталгаажуулж чадсангүй. Ижил файлаар дахин шалгаж холбоно уу; давхар бараа үүсэхгүй.');
    const c=result.data?.counts;
    if(!uuid(result.data?.run_id)||typeof result.data?.replayed!=='boolean'||!c||c.total!==2378||c.accepted!==2313||c.rejected!==65||c.warehouse_stock_writes!==0||!['created','updated','identity_conflicts'].every(key=>Number.isSafeInteger(c[key])&&c[key]>=0&&c[key]<=2313)||c.created+c.updated+c.identity_conflicts!==2313)throw Error('Импортын дүнг ажилтан шалгах шаардлагатай.');
    message((c.identity_conflicts?'Зөрчилтэй мөрүүдийг ажилтан шалгана: ':'Амжилттай: ')+c.accepted+' зөв мөр боловсруулж, '+c.rejected+' алдаатай мөрийг тусгаарлалаа. Шинэ '+c.created+', шинэчилсэн '+c.updated+', зөрчил '+c.identity_conflicts+'.'+(result.data.replayed?' Өмнөх холболтыг таньж давхар үүсгэсэнгүй.':''));
    global.dispatchEvent(new CustomEvent('momo:sis-imported'));await core.refresh();
   }catch(error){message(error.message||'Импорт амжилтгүй. Ижил файлаар дахин шалгана уу.');}finally{busy=false;controls();}
  });
 }
 global.addEventListener('momo:core-ui-ready',mount);global.addEventListener('momo:core-data-ready',mount);
 global.addEventListener('pagehide',()=>{mountGeneration++;mounted?.root.remove();mounted=null;});
 global.MomoSisImportUI={mount,payloadFromRows};if(global.momoCoreUi)mount();
})(window);
