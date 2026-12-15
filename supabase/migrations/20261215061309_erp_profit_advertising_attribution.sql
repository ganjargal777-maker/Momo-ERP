-- Manual verified advertising attribution over the one append-only cash ledger.
-- No Meta/SIS request, schedule, second ledger, or change to recorded cash.
create table momo_finance_private.advertising_attributions(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 finance_entry_id uuid not null unique references public.finance_entries(id) on delete restrict,
 source_ref text not null,payload_sha256 text not null,page_id uuid references public.facebook_pages(id) on delete restrict,
 product_id uuid references public.products(id) on delete restrict,employee_id uuid references public.profiles(id) on delete restrict,
 department text,ad_account_id text,ad_id text,period_start date not null,period_end date not null,
 verified_by uuid not null references public.profiles(id) on delete restrict,verified_at timestamptz not null default clock_timestamp(),
 unique(organization_id,source_ref),check(period_end>=period_start and period_end-period_start<=366)
);
alter table momo_finance_private.advertising_attributions enable row level security;
revoke all on momo_finance_private.advertising_attributions from public,anon,authenticated,service_role;
create trigger advertising_attribution_immutable before update or delete on momo_finance_private.advertising_attributions for each row execute function momo_finance_private.immutable();

create function momo_finance_private.record_advertising(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_finance_private.actor(true);previous jsonb;source text;fingerprint text;entry uuid;row_value public.finance_entries;
 page uuid;product uuid;employee uuid;starts date;ends date;department_value text;result jsonb;old momo_finance_private.advertising_attributions;
begin
 perform momo_core_private.check_payload(payload,array['request_id','finance_entry_id','amount','description','occurred_at','branch_id','source_ref','page_id','product_id','employee_id','department','ad_account_id','ad_id','period_start','period_end','verified']);
 if payload->'verified' is distinct from 'true'::jsonb then raise exception 'Verify the source expense first' using errcode='22023';end if;
 previous:=momo_core_private.receipt('finance.advertising',payload,org);perform momo_finance_private.actor(true);if previous is not null then return previous;end if;
 source:=momo_core_private.required_text(payload->>'source_ref',200);if source<>payload->>'source_ref' or source ~ '[[:cntrl:]]' then raise exception 'Invalid expense source reference' using errcode='22023';end if;
 page:=nullif(payload->>'page_id','')::uuid;product:=nullif(payload->>'product_id','')::uuid;employee:=coalesce(nullif(payload->>'employee_id','')::uuid,auth.uid());
 perform momo_core_private.assert_ref('facebook_pages',page,org);perform momo_core_private.assert_ref('products',product,org);perform momo_core_private.assert_ref('profiles',employee,org);
 department_value:=nullif(trim(payload->>'department'),'');if length(department_value)>200 or department_value ~ '[[:cntrl:]]' then raise exception 'Invalid department' using errcode='22023';end if;
 starts:=(payload->>'period_start')::date;ends:=(payload->>'period_end')::date;
 if starts is null or ends is null or not isfinite(starts) or not isfinite(ends) or ends<starts or ends-starts>366 then raise exception 'Advertising period required' using errcode='22023';end if;
 if nullif(payload->>'ad_account_id','') is not null and payload->>'ad_account_id' !~ '^act_[1-9][0-9]{0,31}$' or nullif(payload->>'ad_id','') is not null and payload->>'ad_id' !~ '^[1-9][0-9]{0,31}$' then raise exception 'Invalid ad identifier' using errcode='22023';end if;
 fingerprint:=encode(sha256(convert_to((payload-'request_id')::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(org,'ad-source',source)::text,63));
 select * into old from momo_finance_private.advertising_attributions where organization_id=org and source_ref=source;
 if found then if old.payload_sha256<>fingerprint then raise exception 'Expense source reference already used with different details' using errcode='23505';end if;return jsonb_build_object('id',old.id,'finance_entry_id',old.finance_entry_id,'replayed',true);end if;
 entry:=nullif(payload->>'finance_entry_id','')::uuid;
 if entry is null then
  result:=momo_finance_private.record(jsonb_strip_nulls(jsonb_build_object('request_id',payload->>'request_id','payment_id',payload->>'request_id','entry_type','expense','category','operating','amount',payload->'amount','description',payload->>'description','occurred_at',payload->>'occurred_at','branch_id',payload->>'branch_id')));entry:=(result->>'id')::uuid;
 elsif payload?'amount' or payload?'description' or payload?'occurred_at' then raise exception 'Existing expense cannot be rewritten' using errcode='22023';end if;
 select * into row_value from public.finance_entries f where f.id=entry and f.organization_id=org for update;
 if not found or row_value.entry_type<>'expense' or row_value.category not in('other','operating') or row_value.is_demo or row_value.reversal_of is not null or row_value.order_id is not null or row_value.procurement_id is not null or exists(select 1 from public.finance_entries where reversal_of=entry) then raise exception 'An unreversed operating expense is required' using errcode='23514';end if;
 if nullif(payload->>'branch_id','') is not null and row_value.branch_id is distinct from (payload->>'branch_id')::uuid then raise exception 'Expense branch does not match' using errcode='23514';end if;
 insert into momo_finance_private.advertising_attributions(organization_id,finance_entry_id,source_ref,payload_sha256,page_id,product_id,employee_id,department,ad_account_id,ad_id,period_start,period_end,verified_by)
 values(org,entry,source,fingerprint,page,product,employee,department_value,nullif(payload->>'ad_account_id',''),nullif(payload->>'ad_id',''),starts,ends,auth.uid()) returning jsonb_build_object('id',id,'finance_entry_id',finance_entry_id,'replayed',false) into result;
 perform momo_core_private.audit('core.finance.advertising','finance_entry',entry::text,jsonb_build_object('classification_id',result->>'id','source','manual_verified','currency','MNT'));
 perform momo_core_private.save_receipt('finance.advertising',payload,org,result);return result;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid advertising attribution format' using errcode='22023';end $$;

create function momo_finance_private.profit_orders(org uuid,first_at timestamptz,last_at timestamptz)
returns table(order_id uuid,page_id uuid,employee_id uuid,department text,branch_id uuid,goods numeric,delivery numeric,cost numeric,unknown_cost boolean)
language sql stable security definer set search_path='' as $$
 select o.id,o.facebook_page_id,coalesce(nullif(to_jsonb(o)->>'assignee_id','')::uuid,o.created_by),
 coalesce(nullif(to_jsonb(o)->>'department_snapshot',''),nullif(to_jsonb(o)->>'department','')),o.branch_id,o.product_total,
 nullif(to_jsonb(o)->>'delivery_fee','')::numeric,
 case when lines.n>0 and lines.n=lines.known then lines.total_cost end,lines.n=0 or lines.n<>lines.known
 from public.orders o cross join lateral(select count(i.id)n,count(c.unit_cost)known,sum(i.quantity*c.unit_cost)total_cost
 from public.order_items i left join momo_core_private.order_line_costs c on c.order_item_id=i.id and c.organization_id=org
 where i.order_id=o.id and i.organization_id=org)lines
 where o.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at
$$;
create function momo_finance_private.profit_expenses(org uuid,first_at timestamptz,last_at timestamptz)
returns table(entry_id uuid,page_id uuid,product_id uuid,employee_id uuid,department text,branch_id uuid,amount numeric,is_ad boolean,unclassified boolean)
language sql stable security definer set search_path='' as $$
 select f.id,a.page_id,a.product_id,a.employee_id,a.department,b.branch_id,
 case when f.reversal_of is null then f.amount else -f.amount end,a.id is not null,b.category='other'
 from public.finance_entries f join public.finance_entries b on b.id=coalesce(f.reversal_of,f.id) and b.organization_id=org
 left join momo_finance_private.advertising_attributions a on a.finance_entry_id=b.id and a.organization_id=org
 where f.organization_id=org and not f.is_demo and not b.is_demo and b.entry_type='expense' and (f.id=b.id or f.entry_type='income')
 and b.category in('other','operating') and b.order_id is null and b.procurement_id is null and f.occurred_at>=first_at and f.occurred_at<last_at
$$;

create function momo_finance_private.sales_profit(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_finance_private.actor();starts date;ends date;first_at timestamptz;last_at timestamptz;page uuid;employee uuid;branch uuid;dept text;
 totals jsonb;page_rows jsonb;employee_rows jsonb;product_rows jsonb;options jsonb;expenses numeric;ads numeric;unknown_expenses numeric;unattributed numeric;ad_count bigint;
begin
 perform momo_core_private.check_payload(payload,array['from','to','page_id','employee_id','department','branch_id']);
 starts:=coalesce(nullif(payload->>'from','')::date,date_trunc('month',clock_timestamp() at time zone 'Asia/Ulaanbaatar')::date);ends:=coalesce(nullif(payload->>'to','')::date,(clock_timestamp() at time zone 'Asia/Ulaanbaatar')::date);
 if not isfinite(starts) or not isfinite(ends) or ends<starts or ends-starts>366 then raise exception 'Profit range up to 366 days required' using errcode='22023';end if;
 first_at:=starts::timestamp at time zone 'Asia/Ulaanbaatar';last_at:=(ends+1)::timestamp at time zone 'Asia/Ulaanbaatar';
 page:=nullif(payload->>'page_id','')::uuid;employee:=nullif(payload->>'employee_id','')::uuid;branch:=nullif(payload->>'branch_id','')::uuid;dept:=nullif(trim(payload->>'department'),'');
 perform momo_core_private.assert_ref('facebook_pages',page,org);perform momo_core_private.assert_ref('profiles',employee,org);perform momo_core_private.assert_ref('branches',branch,org);if length(dept)>200 then raise exception 'Invalid department filter' using errcode='22023';end if;
 select coalesce(sum(e.amount)filter(where e.is_ad),0),coalesce(sum(e.amount)filter(where not e.is_ad),0),coalesce(sum(e.amount)filter(where not e.is_ad and e.unclassified),0),count(*)filter(where e.is_ad)
 into ads,expenses,unknown_expenses,ad_count from momo_finance_private.profit_expenses(org,first_at,last_at)e
 where(page is null or e.page_id=page)and(employee is null or e.employee_id=employee)and(branch is null or e.branch_id=branch)and(dept is null or e.department=dept);
 select coalesce(sum(e.amount),0) into unattributed from momo_finance_private.profit_expenses(org,first_at,last_at)e
 where(branch is null or e.branch_id=branch or e.branch_id is null)and(page is null or e.page_id=page or e.page_id is null)and(employee is null or e.employee_id=employee or e.employee_id is null)and(dept is null or e.department=dept or e.department is null)
 and((page is not null and e.page_id is null)or(employee is not null and e.employee_id is null)or(dept is not null and e.department is null)or(branch is not null and e.branch_id is null));
 select jsonb_build_object('deliveredOrders',count(*),'goodsRevenue',coalesce(sum(o.goods),0),'deliveryRevenue',case when count(*)filter(where delivery is null)=0 then coalesce(sum(delivery),0) end,
 'unknownDeliveryOrders',count(*)filter(where delivery is null),'unknownCostOrders',count(*)filter(where o.unknown_cost),
 'cogs',case when count(*)filter(where o.unknown_cost)=0 then coalesce(sum(o.cost),0) end,
 'grossGoodsProfit',case when count(*)filter(where o.unknown_cost)=0 then coalesce(sum(o.goods-o.cost),0) end,
 'recordedAdSpend',ads,'recordedOperatingExpense',expenses,'unclassifiedOperatingExpense',unknown_expenses,'unattributedExpense',unattributed,
 'recordedNetProfit',case when count(*)filter(where o.unknown_cost or delivery is null)=0 and unattributed=0 then coalesce(sum(o.goods+delivery-o.cost),0)-ads-expenses end)
 into totals from momo_finance_private.profit_orders(org,first_at,last_at)o
 where(page is null or o.page_id=page)and(employee is null or o.employee_id=employee)and(branch is null or o.branch_id=branch)and(dept is null or o.department=dept);
 with orders as(select * from momo_finance_private.profit_orders(org,first_at,last_at)o where(page is null or o.page_id=page)and(employee is null or o.employee_id=employee)and(branch is null or o.branch_id=branch)and(dept is null or o.department=dept)),
 cash as(select * from momo_finance_private.profit_expenses(org,first_at,last_at)e where e.is_ad and(page is null or e.page_id=page)and(employee is null or e.employee_id=employee)and(branch is null or e.branch_id=branch)and(dept is null or e.department=dept)),
 groups as(select page_id,count(*)orders,sum(goods)goods_revenue,case when count(*)filter(where unknown_cost)=0 then sum(cost) end cogs from orders group by page_id),
 spend as(select page_id,sum(amount)ad_spend from cash group by page_id)
 ,dimensions as(select page_id from groups union select page_id from spend)
 select coalesce(jsonb_agg(jsonb_build_object('page_id',d.page_id,'page_name',p.name,'orders',coalesce(g.orders,0),'goods_revenue',coalesce(g.goods_revenue,0),'cogs',g.cogs,'recorded_ad_spend',coalesce(s.ad_spend,0))),'[]') into page_rows
 from dimensions d left join groups g on g.page_id is not distinct from d.page_id left join spend s on s.page_id is not distinct from d.page_id left join public.facebook_pages p on p.id=d.page_id and p.organization_id=org;
 with orders as(select * from momo_finance_private.profit_orders(org,first_at,last_at)o where(page is null or o.page_id=page)and(employee is null or o.employee_id=employee)and(branch is null or o.branch_id=branch)and(dept is null or o.department=dept)),
 cash as(select * from momo_finance_private.profit_expenses(org,first_at,last_at)e where e.is_ad and(page is null or e.page_id=page)and(employee is null or e.employee_id=employee)and(branch is null or e.branch_id=branch)and(dept is null or e.department=dept)),
 groups as(select employee_id,count(*)orders,sum(goods)goods_revenue,case when count(*)filter(where unknown_cost)=0 then sum(cost) end cogs from orders group by employee_id),spend as(select employee_id,sum(amount)ad_spend from cash group by employee_id)
 ,dimensions as(select employee_id from groups union select employee_id from spend)
 select coalesce(jsonb_agg(jsonb_build_object('employee_id',d.employee_id,'employee_name',concat_ws(' ',p.last_name,p.first_name),'orders',coalesce(g.orders,0),'goods_revenue',coalesce(g.goods_revenue,0),'cogs',g.cogs,'recorded_ad_spend',coalesce(s.ad_spend,0))),'[]') into employee_rows
 from dimensions d left join groups g on g.employee_id is not distinct from d.employee_id left join spend s on s.employee_id is not distinct from d.employee_id left join public.profiles p on p.id=d.employee_id and p.organization_id=org;
 with orders as(select * from momo_finance_private.profit_orders(org,first_at,last_at)o where(page is null or o.page_id=page)and(employee is null or o.employee_id=employee)and(branch is null or o.branch_id=branch)and(dept is null or o.department=dept)),
 groups as(select i.product_id,sum(i.quantity)units,sum(i.line_total)goods_revenue,case when count(i.id)=count(c.unit_cost) then sum(i.quantity*c.unit_cost) end cogs from orders o join public.order_items i on i.order_id=o.order_id and i.organization_id=org left join momo_core_private.order_line_costs c on c.order_item_id=i.id and c.organization_id=org group by i.product_id),
 spend as(select e.product_id,sum(e.amount)ad_spend from momo_finance_private.profit_expenses(org,first_at,last_at)e where e.is_ad and e.product_id is not null and(page is null or e.page_id=page)and(employee is null or e.employee_id=employee)and(branch is null or e.branch_id=branch)and(dept is null or e.department=dept) group by e.product_id)
 select coalesce(jsonb_agg(jsonb_build_object('product_id',coalesce(g.product_id,s.product_id),'product_name',p.name,'sku',p.sku,'units',coalesce(g.units,0),'goods_revenue',coalesce(g.goods_revenue,0),'cogs',g.cogs,'recorded_ad_spend',coalesce(s.ad_spend,0),'goods_after_attributed_ads',g.goods_revenue-g.cogs-coalesce(s.ad_spend,0))),'[]') into product_rows
 from groups g full join spend s on s.product_id=g.product_id left join public.products p on p.id=coalesce(g.product_id,s.product_id) and p.organization_id=org;
 select jsonb_build_object('pages',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]') from public.facebook_pages where organization_id=org),
 'employees',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',concat_ws(' ',last_name,first_name),'department',department) order by first_name),'[]') from public.profiles where organization_id=org and status='active'),
 'products',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'sku',sku) order by name),'[]') from(select id,name,sku from public.products where organization_id=org order by name limit 1000)p),
 'branches',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]') from public.branches where organization_id=org),
 'expenses',(select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'description',f.description,'amount',f.amount,'occurred_at',f.occurred_at) order by f.occurred_at desc),'[]') from(select * from public.finance_entries f where organization_id=org and not is_demo and entry_type='expense' and reversal_of is null and category in('operating','other') and order_id is null and procurement_id is null and not exists(select 1 from momo_finance_private.advertising_attributions a where a.finance_entry_id=f.id) and not exists(select 1 from public.finance_entries r where r.reversal_of=f.id) order by occurred_at desc limit 100)f)) into options;
 return jsonb_build_object('version',1,'source','erp_delivered_orders_and_recorded_expenses','currency','MNT','from',starts,'to',ends,'totals',totals,'by_page',page_rows,'by_employee',employee_rows,'by_product',product_rows,'options',options,
 'advertising',jsonb_build_object('source','manual_verified_finance_entries','recorded_entries',ad_count,'actual_meta_spend',null,'meta_coverage_verified',false),
 'note','Бүртгэсэн зарлага дээрх ашиг; банкны мөнгөн урсгал эсвэл Meta-ийн нийт зарцуулалт биш. Өртөг дутуу, хүргэлтийн төлбөр тодорхойгүй эсвэл шүүлтэд оноогоогүй зарлагатай үед цэвэр ашиг тооцоогүй. Зарлага нь санхүүгийн бүртгэлийн огноогоор, зарын хугацаа нь эх баримтын тайлбар.');
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid profit filter' using errcode='22023';end $$;

create function public.core_record_advertising_expense(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_finance_private.record_advertising(payload)$$;
create function public.core_sales_profit(payload jsonb default '{}') returns jsonb language sql stable security invoker set search_path='' as $$select momo_finance_private.sales_profit(payload)$$;
revoke all on function momo_finance_private.record_advertising(jsonb),momo_finance_private.profit_orders(uuid,timestamptz,timestamptz),momo_finance_private.profit_expenses(uuid,timestamptz,timestamptz),momo_finance_private.sales_profit(jsonb),public.core_record_advertising_expense(jsonb),public.core_sales_profit(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_finance_private.record_advertising(jsonb),momo_finance_private.sales_profit(jsonb),public.core_record_advertising_expense(jsonb),public.core_sales_profit(jsonb) to authenticated;
-- Department reports read the same verified ledger basis when finance access permits.
create table momo_finance_private.profit_report_baseline(signature text primary key,definition text not null);
alter table momo_finance_private.profit_report_baseline enable row level security;
revoke all on momo_finance_private.profit_report_baseline from public,anon,authenticated,service_role;
insert into momo_finance_private.profit_report_baseline select 'momo_reports_private.erp_period_summary(uuid,text,date,date)',pg_get_functiondef('momo_reports_private.erp_period_summary(uuid,text,date,date)'::regprocedure);
do $$declare d text;begin select definition into d from momo_finance_private.profit_report_baseline;execute replace(d,'FUNCTION momo_reports_private.erp_period_summary(','FUNCTION momo_reports_private.profit_base_erp_period_summary(');end $$;
revoke all on function momo_reports_private.profit_base_erp_period_summary(uuid,text,date,date) from public,anon,authenticated,service_role;
create or replace function momo_reports_private.erp_period_summary(org uuid,kind text,starts date,ends date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb:=momo_reports_private.profit_base_erp_period_summary(org,kind,starts,ends);p jsonb;t jsonb;metrics jsonb;
begin
 if kind not in('management','finance','marketing') or not public.has_permission('finance.view') or ends-starts>366 then return result;end if;
 if org is distinct from momo_finance_private.actor() then raise exception 'Report organization changed' using errcode='42501';end if;
 p:=momo_finance_private.sales_profit(jsonb_build_object('from',starts,'to',ends));t:=p->'totals';
 select jsonb_agg(jsonb_build_object('key',key,'label',label,'unit','₮','actual',t->field,'available',jsonb_typeof(t->field)='number','source','erp_recorded_profit') order by ordinal)
 into metrics from(values(1,'goods_revenue','Байгууллагын хүргэгдсэн барааны орлого','goodsRevenue'),(2,'delivery_revenue','Байгууллагын хүргэлтийн төлбөрийн орлого','deliveryRevenue'),(3,'cogs','Борлуулсан барааны баталгаатай өртөг','cogs'),(4,'gross_goods_profit','Барааны нийт ашиг · зарлагаас өмнө','grossGoodsProfit'),(5,'recorded_ad_spend','ERP-д бүртгэсэн зарын зарлага · нийт Meta зардал биш','recordedAdSpend'),(6,'recorded_operating_expense','ERP-д бүртгэсэн бусад үйл ажиллагааны зарлага','recordedOperatingExpense'),(7,'recorded_net_profit','Бүртгэсэн зарлага дээрх цэвэр ашиг','recordedNetProfit'))v(ordinal,key,label,field);
 return result||jsonb_build_object('metrics',coalesce(result->'metrics','[]')||metrics,'profit',jsonb_build_object('totals',t,'advertising',p->'advertising','note',p->'note'));
end $$;
notify pgrst,'reload schema';
