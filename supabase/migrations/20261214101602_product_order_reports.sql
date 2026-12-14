-- Fifth operational report; existing department/report/grant rows are preserved.
create table momo_reports_private.product_order_baselines(signature text primary key,definition text not null);
alter table momo_reports_private.product_order_baselines enable row level security;
revoke all on momo_reports_private.product_order_baselines from public,anon,authenticated,service_role;
insert into momo_reports_private.product_order_baselines
select signature,pg_get_functiondef(signature::regprocedure) from unnest(array[
 'momo_reports_private.ensure_department(uuid,uuid,text)','momo_reports_private.access_capabilities()',
 'momo_reports_private.delegation_ceilings(uuid)','momo_reports_private.target_delegation_ceilings(uuid,uuid)',
 'momo_reports_private.context()','momo_reports_private.set_department_access(jsonb)',
 'momo_reports_private.data_summary(jsonb)','momo_reports_private.source_report_rows(uuid,uuid,text,date,date)',
 'momo_reports_private.erp_period_summary(uuid,text,date,date)','momo_reports_private.validate_data(jsonb)',
 'momo_reports_private.save(jsonb)']) signature;
insert into momo_reports_private.product_order_baselines values('constraint:report_departments_active_canonical',
 (select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.report_departments'::regclass and conname='report_departments_active_canonical'));
alter table public.report_departments drop constraint report_departments_active_canonical;
alter table public.report_departments add constraint report_departments_active_canonical
 check(not active or template_key in('management','marketing','online_sales','retail','finance','purchasing'));

create function momo_reports_private.validate_product_order(value jsonb) returns void
language plpgsql immutable set search_path='' as $$
declare section text;field text;item jsonb;allowed text[];numeric_fields text[];n numeric;expected numeric;
begin
 if jsonb_typeof(value) is distinct from 'object' or octet_length(value::text)>700000
 or exists(select 1 from jsonb_object_keys(value) k where k not in('inventory','purchases','sales','overlap','warehouse','funding')) then
  raise exception 'Invalid product/order report' using errcode='22023';end if;
 foreach section in array array['inventory','purchases','sales','overlap','warehouse','funding'] loop
  if not value?section then continue;end if;
  if section in('inventory','purchases','sales','overlap') then
   if jsonb_typeof(value->section) is distinct from 'array' or jsonb_array_length(value->section)>100 then raise exception 'At most 100 product/order rows per section' using errcode='22023';end if;
  elsif jsonb_typeof(value->section) is distinct from 'object' then raise exception 'Invalid product/order section' using errcode='22023';end if;
  allowed:=case section
   when 'inventory' then array['name','image','code','category','warehouse_stock','weekly_sales','cover_days','status','stockout_risk','reorder_suggestion']
   when 'purchases' then array['name','image','link','buy_price','sell_price','quantity','transport','total_cost','planned_profit','status','eta']
   when 'sales' then array['name','code','category','quantity','revenue','previous_revenue','branch','region','channel']
   when 'overlap' then array['branch','share','note']
   when 'warehouse' then array['product_types','total_quantity','total_cost','previous_quantity','previous_cost']
   else array['opening_balance','allocated_funds','purchase_payments','cargo_transport','exchange_rate_cny_mnt','cny_amount','mnt_amount','current_balance','total_payables','next_week_budget'] end;
  numeric_fields:=case section
   when 'inventory' then array['warehouse_stock','weekly_sales','cover_days']
   when 'purchases' then array['buy_price','sell_price','quantity','transport','total_cost','planned_profit']
   when 'sales' then array['quantity','revenue','previous_revenue'] when 'overlap' then array['share'] else allowed end;
  for item in select element from jsonb_array_elements(case when section in('inventory','purchases','sales','overlap') then value->section else jsonb_build_array(value->section) end) element loop
   if jsonb_typeof(item) is distinct from 'object' or exists(select 1 from jsonb_object_keys(item) k where not(k=any(allowed))) then raise exception 'Unsupported product/order field' using errcode='22023';end if;
   if section in('inventory','purchases','sales','overlap') and (jsonb_typeof(item->(case when section='overlap' then 'branch' else 'name' end)) is distinct from 'string' or length(trim(coalesce(item->>(case when section='overlap' then 'branch' else 'name' end),''))) not between 1 and 500) then raise exception 'Product/order row name required' using errcode='22023';end if;
   for field in select jsonb_object_keys(item) loop
    if item->field='null'::jsonb then continue;end if;
    if field=any(numeric_fields) then
     if jsonb_typeof(item->field) is distinct from 'number' then raise exception 'Product/order number or null required' using errcode='22023';end if;
     n:=(item->>field)::numeric;
     if abs(n)>=1000000000000 or (n<0 and field not in('opening_balance','current_balance','cny_amount','mnt_amount','planned_profit')) then raise exception 'Product/order number outside range' using errcode='22023';end if;
     if field='exchange_rate_cny_mnt' and n<=0 then raise exception 'Positive CNY exchange rate required' using errcode='22023';end if;
     if field='share' and n>100 then raise exception 'Overlap share must be between 0 and 100' using errcode='22023';end if;
    else
     if jsonb_typeof(item->field) is distinct from 'string' or length(item->>field)>(case when field in('image','link','stockout_risk','reorder_suggestion','note') then 2000 else 500 end) then raise exception 'Invalid product/order text' using errcode='22023';end if;
     if field in('image','link') and item->>field<>'' and (item->>field !~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?#][^[:space:]]*)?$' or item->>field ~ '[<>"''\\]') then raise exception 'HTTPS image/link required' using errcode='22023';end if;
     if field='status' and (section='inventory' and item->>field not in('','urgent','watch','ordered','sufficient') or section='purchases' and item->>field not in('','selected','ordered','in_transit','received')) then raise exception 'Invalid stock/procurement status' using errcode='22023';end if;
     if field='region' and item->>field not in('ocloo','west','east','other','') then raise exception 'Invalid sales region' using errcode='22023';end if;
     if field='channel' and item->>field not in('shop','delivery','other','') then raise exception 'Invalid sales channel' using errcode='22023';end if;
     if field='eta' and item->>field<>'' then
      if item->>field !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'ISO expected arrival date required' using errcode='22023';end if;perform (item->>field)::date;
     end if;
    end if;
   end loop;
   if section='inventory' and (item->>'warehouse_stock') is not null and (item->>'weekly_sales')::numeric>0 and (item->>'cover_days') is not null then
    expected:=(item->>'warehouse_stock')::numeric/(item->>'weekly_sales')::numeric*7;
    if abs(expected-(item->>'cover_days')::numeric)>0.011 then raise exception 'Stock cover calculation differs from bases' using errcode='22023';end if;
   end if;
   if section='purchases' and (item->>'buy_price') is not null and (item->>'quantity') is not null and (item->>'transport') is not null then
    expected:=(item->>'buy_price')::numeric*(item->>'quantity')::numeric+(item->>'transport')::numeric;
    if (item->>'total_cost') is not null and abs(expected-(item->>'total_cost')::numeric)>0.011 then raise exception 'Purchase cost calculation differs from bases' using errcode='22023';end if;
    if (item->>'sell_price') is not null and (item->>'planned_profit') is not null and abs((item->>'sell_price')::numeric*(item->>'quantity')::numeric-expected-(item->>'planned_profit')::numeric)>0.011 then raise exception 'Planned profit differs from bases' using errcode='22023';end if;
   end if;
   if section='funding' then
    if (item->>'opening_balance') is not null and (item->>'allocated_funds') is not null and (item->>'purchase_payments') is not null and (item->>'cargo_transport') is not null and (item->>'current_balance') is not null then
     expected:=(item->>'opening_balance')::numeric+(item->>'allocated_funds')::numeric-(item->>'purchase_payments')::numeric-(item->>'cargo_transport')::numeric;
     if abs(expected-(item->>'current_balance')::numeric)>0.011 then raise exception 'Funding balance differs from bases' using errcode='22023';end if;
    end if;
    if (item->>'cny_amount') is not null and (item->>'exchange_rate_cny_mnt') is not null and (item->>'mnt_amount') is not null and abs((item->>'cny_amount')::numeric*(item->>'exchange_rate_cny_mnt')::numeric-(item->>'mnt_amount')::numeric)>0.011 then raise exception 'CNY conversion differs from bases' using errcode='22023';end if;
   end if;
  end loop;
 end loop;
exception when invalid_datetime_format or datetime_field_overflow then raise exception 'Invalid expected arrival date' using errcode='22023';
end $$;

-- Extend canonical scope lists without changing existing business predicates.
do $scope$ declare signature text;definition text;needle text;old_scopes text:='''management'',''marketing'',''online_sales'',''retail'',''finance''';new_scopes text:='''management'',''marketing'',''online_sales'',''retail'',''finance'',''purchasing''';begin
 foreach signature in array array['momo_reports_private.ensure_department(uuid,uuid,text)','momo_reports_private.access_capabilities()',
  'momo_reports_private.delegation_ceilings(uuid)','momo_reports_private.target_delegation_ceilings(uuid,uuid)',
  'momo_reports_private.set_department_access(jsonb)','momo_reports_private.data_summary(jsonb)'] loop
  definition:=pg_get_functiondef(signature::regprocedure);
  if position(old_scopes in definition)=0 then raise exception 'Report scope predecessor requires review: %',signature;end if;
  definition:=replace(definition,old_scopes,new_scopes);
  if signature='momo_reports_private.ensure_department(uuid,uuid,text)' then
   needle:='else ''Санхүүгийн тайлан'' end;';
   if position(needle in definition)=0 then raise exception 'Report naming predecessor requires review';end if;
   definition:=replace(definition,needle,'when ''purchasing'' then ''Бүтээгдэхүүн болон захиалга'' else ''Санхүүгийн тайлан'' end;');
  elsif signature='momo_reports_private.set_department_access(jsonb)' then
   needle:='ceiling text;';
   if position(needle in definition)=0 then raise exception 'Report writer declaration predecessor requires review';end if;
   definition:=replace(definition,needle,needle||'kinds text[]:=array['||old_scopes||'];');
   definition:=replace(definition,'foreach kind in array array['||new_scopes||'] loop','foreach kind in array kinds loop');
   needle:='then raise exception ''Full access and expected levels required'' using errcode=''22023'';end if;';
   if position(needle in definition)=0 then raise exception 'Report writer expected predecessor requires review';end if;
   definition:=replace(definition,needle,needle||chr(10)||' if (access?''purchasing'') is distinct from (expected?''purchasing'') then raise exception ''Purchasing desired and expected levels must be supplied together'' using errcode=''22023'';end if;'||chr(10)||' if access?''purchasing'' then kinds:=array_append(kinds,''purchasing'');end if;');
  elsif signature='momo_reports_private.data_summary(jsonb)' then
   needle:='''marketing'',''online_sales'',''retail'',''finance'') order by';
   if position(needle in definition)=0 then raise exception 'Management component predecessor requires review';end if;
   definition:=replace(definition,needle,'''marketing'',''online_sales'',''retail'',''finance'',''purchasing'') order by');
   definition:=replace(definition,'when ''retail'' then 3 else 4 end loop','when ''retail'' then 3 when ''finance'' then 4 else 5 end loop');
   needle:='momo_reports_private.source_report_rows(org,component.id,kind,starts,ends));';
   if position(needle in definition)=0 then raise exception 'Management summary predecessor requires review';end if;
   definition:=replace(definition,needle,'momo_reports_private.source_report_rows(org,component.id,kind,starts,ends)||case when component.template_key=''purchasing'' then jsonb_build_object(''product_order'',momo_reports_private.product_order_erp(org,starts,ends)) else ''{}''::jsonb end);');
   needle:='''warnings'',warnings);';
   if position(needle in definition)=0 then raise exception 'Report summary return predecessor requires review';end if;
   definition:=replace(definition,needle,'''warnings'',warnings)||case when department.template_key=''purchasing'' then jsonb_build_object(''product_order'',momo_reports_private.product_order_erp(org,starts,ends)) else ''{}''::jsonb end;');
  end if;
  execute definition;
 end loop;
end $scope$;

do $data$ declare definition text;needle text;begin
 definition:=pg_get_functiondef('momo_reports_private.validate_data(jsonb)'::regprocedure);
 needle:='octet_length(value::text)>200000';if position(needle in definition)=0 then raise exception 'Report size predecessor requires review';end if;
 definition:=replace(definition,needle,'octet_length(value::text)>800000');
 needle:='for field in select unnest(array[''summary'',''completed'',''issues'',''next_plan'']) loop';
 if position(needle in definition)=0 then raise exception 'Report validation predecessor requires review';end if;
 definition:=replace(definition,needle,'if value?''product_order'' then perform momo_reports_private.validate_product_order(value->''product_order'');end if;'||chr(10)||needle);execute definition;
 definition:=pg_get_functiondef('momo_reports_private.save(jsonb)'::regprocedure);
 needle:='perform momo_reports_private.validate_data(payload->''data'');';if position(needle in definition)=0 then raise exception 'Report save predecessor requires review';end if;
 definition:=replace(definition,needle,'if payload->''data''?''product_order'' and not exists(select 1 from public.report_departments d where d.id=department and d.organization_id=org and d.template_key=''purchasing'') then raise exception ''Product/order fields belong to purchasing report'' using errcode=''22023'';end if;'||chr(10)||needle);execute definition;
 definition:=pg_get_functiondef('momo_reports_private.source_report_rows(uuid,uuid,text,date,date)'::regprocedure);
 needle:='''next_plan'',coalesce(r.data->>''next_plan'',''''),''actions''';if position(needle in definition)=0 then raise exception 'Saved source predecessor requires review';end if;
 definition:=replace(definition,needle,'''next_plan'',coalesce(r.data->>''next_plan'',''''),''product_order'',r.data->''product_order'',''actions''');execute definition;
 definition:=pg_get_functiondef('momo_reports_private.erp_period_summary(uuid,text,date,date)'::regprocedure);
 needle:='if kind=''retail'' then';if position(needle in definition)=0 then raise exception 'ERP period predecessor requires review';end if;
 definition:=replace(definition,needle,'if kind=''purchasing'' then return momo_reports_private.product_order_period(org,starts,ends);end if;'||chr(10)||needle);execute definition;
end $data$;

do $$declare owner record;begin
 for owner in select s.* from momo_reports_private.settings_owners s join public.profiles p on p.id=s.user_id and p.organization_id=s.organization_id and p.status='active'
 where exists(select 1 from public.report_departments d where d.organization_id=s.organization_id) loop
  perform momo_reports_private.ensure_department(owner.organization_id,owner.user_id,'purchasing');
 end loop;
end $$;

create function momo_reports_private.product_order_period(org uuid,starts date,ends date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare first_at timestamptz:=starts::timestamp at time zone 'Asia/Ulaanbaatar';last_at timestamptz:=(ends+1)::timestamp at time zone 'Asia/Ulaanbaatar';units numeric;revenue numeric;daily jsonb;
begin
 select coalesce(sum(i.quantity),0),coalesce(sum(i.line_total),0) into units,revenue
 from public.order_items i join public.orders o on o.id=i.order_id and o.organization_id=i.organization_id
 where i.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at;
 with days as(select d::date sales_day from generate_series(starts::timestamp,ends::timestamp,interval '1 day') d),
 sales as(select (coalesce(o.delivered_at,o.updated_at) at time zone 'Asia/Ulaanbaatar')::date sales_day,sum(i.quantity) units,sum(i.line_total) revenue
 from public.order_items i join public.orders o on o.id=i.order_id and o.organization_id=i.organization_id
 where i.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at group by 1)
 select coalesce(jsonb_agg(jsonb_build_object('date',d.sales_day,'units',coalesce(s.units,0),'revenue',coalesce(s.revenue,0)) order by d.sales_day),'[]') into daily from days d left join sales s using(sales_day);
 return jsonb_build_object('from',starts,'to',ends,'metrics',jsonb_build_array(
  jsonb_build_object('key','units_sold','label','Хүргэгдсэн барааны тоо','unit','ш','actual',units,'available',true,'source','erp_order_items'),
  jsonb_build_object('key','sales_revenue','label','Хүргэгдсэн барааны борлуулалт','unit','₮','actual',revenue,'available',true,'source','erp_order_items')),'series',daily);
end $$;

create function momo_reports_private.product_order_erp(org uuid,starts date,ends date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare first_at timestamptz:=starts::timestamp at time zone 'Asia/Ulaanbaatar';last_at timestamptz:=(ends+1)::timestamp at time zone 'Asia/Ulaanbaatar';previous_at timestamptz:=(starts-(ends-starts+1))::timestamp at time zone 'Asia/Ulaanbaatar';week_end date:=least(ends,(now() at time zone 'Asia/Ulaanbaatar')::date);week_at timestamptz:=(week_end-6)::timestamp at time zone 'Asia/Ulaanbaatar';week_last_at timestamptz:=(week_end+1)::timestamp at time zone 'Asia/Ulaanbaatar';rows_value jsonb;stock_rows jsonb;sales_products jsonb;categories jsonb;branches jsonb;locations jsonb;totals jsonb;stock_available boolean;
begin
 if (select count(*) from public.products where organization_id=org and is_active)>5000 then raise exception 'Product report exceeds 5000 active products' using errcode='22023';end if;
 with balances as(select product_id,sum(quantity) quantity from public.inventory_balances where organization_id=org group by product_id),
 sales as(select i.product_id,coalesce(sum(i.quantity) filter(where coalesce(o.delivered_at,o.updated_at)>=first_at),0) units,
  coalesce(sum(i.line_total) filter(where coalesce(o.delivered_at,o.updated_at)>=first_at),0) revenue,
  coalesce(sum(i.quantity) filter(where coalesce(o.delivered_at,o.updated_at)<first_at),0) previous_units,
  coalesce(sum(i.line_total) filter(where coalesce(o.delivered_at,o.updated_at)<first_at),0) previous_revenue
 from public.order_items i join public.orders o on o.id=i.order_id and o.organization_id=i.organization_id where i.organization_id=org and not o.is_demo and o.status='delivered'
 and coalesce(o.delivered_at,o.updated_at)>=previous_at and coalesce(o.delivered_at,o.updated_at)<last_at group by i.product_id),
 weekly as(select i.product_id,sum(i.quantity) units from public.order_items i join public.orders o on o.id=i.order_id and o.organization_id=i.organization_id
 where i.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=week_at and coalesce(o.delivered_at,o.updated_at)<week_last_at group by i.product_id),
 source as(select p.id,p.name,p.sku,c.name category,b.quantity stock,coalesce(w.units,0) weekly,coalesce(s.units,0) units,coalesce(s.revenue,0) revenue,coalesce(s.previous_units,0) previous_units,coalesce(s.previous_revenue,0) previous_revenue,
 case when w.units>0 and b.quantity is not null then round(b.quantity::numeric/w.units*7,2) end cover
 from public.products p left join public.categories c on c.id=p.category_id and c.organization_id=p.organization_id
 left join balances b on b.product_id=p.id left join sales s on s.product_id=p.id left join weekly w on w.product_id=p.id where p.organization_id=org and p.is_active)
 select jsonb_build_object('stock',coalesce(jsonb_agg(jsonb_build_object('product_id',id,'name',name,'sku',sku,'category',category,'image_url',null,'current_stock',stock,'weekly_units',weekly,'period_units',units,'previous_units',previous_units,'cover_days',cover,
  'risk',case when stock is null then null when stock=0 or cover<7 then 'urgent' when cover<14 then 'watch' else 'sufficient' end,
  'reorder_suggestion',case when stock is not null then greatest(weekly-stock,0) end) order by case when stock=0 or cover<7 then 0 when cover<14 then 1 else 2 end,sku),'[]'),
 'sales_products',coalesce(jsonb_agg(jsonb_build_object('product_id',id,'name',name,'sku',sku,'category',category,'units',units,'revenue',revenue,'previous_units',previous_units,'previous_revenue',previous_revenue) order by units desc,sku),'[]')) into rows_value from source;
 stock_rows:=rows_value->'stock';sales_products:=rows_value->'sales_products';
 with sales as(select c.name category,sum(i.quantity) filter(where coalesce(o.delivered_at,o.updated_at)>=first_at) units,sum(i.line_total) filter(where coalesce(o.delivered_at,o.updated_at)>=first_at) revenue,
  sum(i.quantity) filter(where coalesce(o.delivered_at,o.updated_at)<first_at) previous_units,sum(i.line_total) filter(where coalesce(o.delivered_at,o.updated_at)<first_at) previous_revenue
 from public.order_items i join public.orders o on o.id=i.order_id and o.organization_id=i.organization_id join public.products p on p.id=i.product_id and p.organization_id=i.organization_id
 left join public.categories c on c.id=p.category_id and c.organization_id=p.organization_id where i.organization_id=org and not o.is_demo and o.status='delivered'
 and coalesce(o.delivered_at,o.updated_at)>=previous_at and coalesce(o.delivered_at,o.updated_at)<last_at group by c.id,c.name)
 select coalesce(jsonb_agg(jsonb_build_object('category',category,'units',coalesce(units,0),'revenue',coalesce(revenue,0),'previous_units',coalesce(previous_units,0),'previous_revenue',coalesce(previous_revenue,0),'share_pct',case when (select sum(revenue) from sales)>0 then round(coalesce(revenue,0)/(select sum(revenue) from sales)*100,2) end) order by revenue desc nulls last,category),'[]') into categories from sales;
 select coalesce(jsonb_agg(row_value order by row_value->>'branch',row_value->>'category'),'[]') into branches from(
  select jsonb_build_object('branch',b.name,'category',c.name,'units',sum(i.quantity),'revenue',sum(i.line_total)) row_value
  from public.order_items i join public.orders o on o.id=i.order_id and o.organization_id=i.organization_id join public.products p on p.id=i.product_id and p.organization_id=i.organization_id
  left join public.branches b on b.id=o.branch_id and b.organization_id=o.organization_id left join public.categories c on c.id=p.category_id and c.organization_id=p.organization_id
  where i.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at group by b.id,b.name,c.id,c.name) s;
 select exists(select 1 from public.inventory_balances where organization_id=org) into stock_available;
 select coalesce(jsonb_agg(row_value order by row_value->>'warehouse',row_value->>'category'),'[]') into locations from(
  select jsonb_build_object('warehouse',w.name,'category',c.name,'product_types',count(distinct p.id) filter(where b.quantity>0),'units',sum(b.quantity),'cost',sum(b.quantity*p.cost_price)) row_value
  from public.inventory_balances b join public.products p on p.id=b.product_id and p.organization_id=b.organization_id join public.warehouses w on w.id=b.warehouse_id and w.organization_id=b.organization_id
  left join public.categories c on c.id=p.category_id and c.organization_id=p.organization_id where b.organization_id=org group by w.id,w.name,c.id,c.name) s;
 select jsonb_build_object('product_types',case when stock_available then count(distinct p.id) filter(where b.quantity>0) end,'units',sum(b.quantity),'cost',sum(b.quantity*p.cost_price)) into totals
 from public.inventory_balances b join public.products p on p.id=b.product_id and p.organization_id=b.organization_id where b.organization_id=org;
 return jsonb_build_object('stock',stock_rows,'sales',jsonb_build_object('products',sales_products,'categories',categories,'branches',branches,'regions','[]'::jsonb,'delivery_share',null),
  'warehouse',jsonb_build_object('locations',locations,'totals',totals,'previous_week',null),
  'availability',jsonb_build_object('stock',stock_available,'images',false,'procurement',false,'funding',false,'historical_stock',false,'regions',false,'delivery_share',false),
  'snapshot_at',now(),'sales_from',starts,'sales_to',ends,'weekly_sales_from',week_end-6,'weekly_sales_to',week_end,
  'warnings',jsonb_build_array('Агуулахын үлдэгдэл нь одоогийн бүртгэлийн snapshot; сонгосон өмнөх огнооны үлдэгдэл гэж тооцоогүй.',
   'Борлуулалтыг хүргэгдсэн захиалгын барааны мөрөөс тооцов; агуулахын захиалга нөөцлөлтийг борлуулалт гэж тооцоогүй.',
   'Нөөцийн хоногийг сонгосон төгсөх огноо болон Улаанбаатарын өнөөдрийн аль өмнөхөөр хязгаарласан сүүлийн 7 хоногийн борлуулалтаас бодов. <7 хоног яаралтай, <14 анхаарах; санал нь 7 хоногийн нөөцийн дүрэм, батлагдсан худалдан авалт биш.',
   'Барааны дэлгэрэнгүй үлдэгдэл болон борлуулалтын жагсаалт идэвхтэй каталогоор хязгаарлагдана; нийт, ангилал болон салбарын дүнд хүргэгдсэн бүх барааны мөрийг хамруулна.',
   'Зураг, нийлүүлэгчийн худалдан авалт, CNY санхүүжилт, бүс болон дэлгүүр/хүргэлтийн хувь батлах эх сурвалж байхгүй тул гараар бүртгэнэ.',
   'Өмнөх долоо хоногийн агуулахын баталгаатай snapshot байхгүй; үлдэгдэл болон өртгийн өсөлт бууралтыг зохиогоогүй.'));
end $$;

revoke all on function momo_reports_private.validate_product_order(jsonb),momo_reports_private.product_order_period(uuid,date,date),momo_reports_private.product_order_erp(uuid,date,date) from public,anon,authenticated,service_role;
