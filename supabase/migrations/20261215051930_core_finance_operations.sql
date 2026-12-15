-- Append-only finance extensions; never replace existing cash or order records.
create schema momo_finance_private;
revoke all on schema momo_finance_private from public,anon,service_role;
grant usage on schema momo_finance_private to authenticated;
create table momo_finance_private.baselines(signature text primary key,definition text not null);
alter table momo_finance_private.baselines enable row level security;
revoke all on momo_finance_private.baselines from public,anon,authenticated,service_role;
insert into momo_finance_private.baselines select s,pg_get_functiondef(s::regprocedure) from unnest(array['public.core_record_finance(jsonb)','public.core_dashboard_summary()'])s;
alter table public.finance_entries add column category text not null default 'other' check(category in('other','operating','procurement','order_collection'));
alter table public.finance_entries add column branch_id uuid references public.branches(id) on delete restrict;
alter table public.finance_entries add column sales_channel text check(sales_channel is null or sales_channel in('facebook','instagram','website','store','phone','other'));
alter table public.finance_entries add column procurement_id uuid references public.core_procurements(id) on delete restrict;
alter table public.finance_entries add column payment_id uuid;
alter table public.finance_entries add column payment_hash text;
alter table public.finance_entries add column reversal_of uuid references public.finance_entries(id) on delete restrict;
create unique index core_finance_payment_unique on public.finance_entries(organization_id,payment_id) where payment_id is not null;
create unique index core_finance_reversal_unique on public.finance_entries(reversal_of) where reversal_of is not null;

create function momo_finance_private.actor(writing boolean default false) returns uuid language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();begin
 if not public.has_permission('finance.view') or writing and not(public.has_permission('finance.manage') or public.has_permission('finance.create')) then raise exception 'Finance access required' using errcode='42501';end if;
 return (a->>'organization_id')::uuid;
end $$;
create function momo_finance_private.order_paid(org uuid,target uuid) returns numeric language sql stable security definer set search_path='' as $$
 select coalesce(sum(case when f.entry_type='income' and(f.category='order_collection' or f.payment_id is null) then f.amount when f.entry_type='expense' and f.category='order_collection' then -f.amount else 0 end),0) from public.finance_entries f where f.organization_id=org and f.order_id=target and not f.is_demo
$$;
create function momo_finance_private.procurement_paid(org uuid,target uuid) returns numeric language sql stable security definer set search_path='' as $$
 select coalesce(sum(case when entry_type='expense' then amount else -amount end),0) from public.finance_entries where organization_id=org and procurement_id=target and category='procurement' and not is_demo
$$;
create function momo_finance_private.immutable() returns trigger language plpgsql set search_path='' as $$begin raise exception 'Cash entries are append-only; use a reversal' using errcode='42501';end $$;
create trigger core_finance_append_only before update or delete on public.finance_entries for each row execute function momo_finance_private.immutable();

create function momo_finance_private.refs() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.branch_id is not null and not exists(select 1 from public.branches where id=new.branch_id and organization_id=new.organization_id) then raise exception 'Cash branch belongs to another organization' using errcode='23514';end if;
 if new.procurement_id is not null and not exists(select 1 from public.core_procurements where id=new.procurement_id and organization_id=new.organization_id) then raise exception 'Cash procurement belongs to another organization' using errcode='23514';end if;
 if new.reversal_of is not null and not exists(select 1 from public.finance_entries f where f.id=new.reversal_of and f.organization_id=new.organization_id and f.reversal_of is null and f.entry_type<>new.entry_type and f.amount=new.amount and f.order_id is not distinct from new.order_id and f.procurement_id is not distinct from new.procurement_id) then raise exception 'Invalid cash reversal reference' using errcode='23514';end if;
 return new;
end $$;
create trigger core_finance_tenant_refs before insert on public.finance_entries for each row execute function momo_finance_private.refs();

create function momo_finance_private.record(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_finance_private.actor(true);r public.finance_entries;existing public.finance_entries;
 payment uuid;fingerprint text;amount_value numeric;kind text;category_value text;target_order uuid;target_proc uuid;branch uuid;channel text;ord public.orders;proc public.core_procurements;previous jsonb;
begin
 perform momo_core_private.check_payload(payload,array['request_id','payment_id','entry_type','amount','description','order_id','procurement_id','occurred_at','category','branch_id','sales_channel']);
 previous:=momo_core_private.receipt('finance.record',payload,org);perform momo_finance_private.actor(true);if previous is not null then return previous;end if;
 payment:=coalesce(nullif(payload->>'payment_id',''),payload->>'request_id')::uuid;
 if payment is null then raise exception 'Stable payment ID required' using errcode='22023';end if;
 fingerprint:=encode(sha256(convert_to((payload-'request_id'-'payment_id')::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(org,'finance-payment',payment)::text,33));perform momo_finance_private.actor(true);
 select * into existing from public.finance_entries where organization_id=org and payment_id=payment;
 if found then
  if existing.payment_hash is distinct from fingerprint then raise exception 'Payment ID has different details' using errcode='23505';end if;
  perform momo_core_private.save_receipt('finance.record',payload,org,to_jsonb(existing));return to_jsonb(existing);
 end if;
 if jsonb_typeof(payload->'amount') not in('number','string') then raise exception 'Amount required' using errcode='22023';end if;
 amount_value:=(payload->>'amount')::numeric;kind:=payload->>'entry_type';category_value:=coalesce(payload->>'category','other');
 if amount_value is null or amount_value<=0 or amount_value>=1000000000000 or amount_value<>round(amount_value,2) or kind is null or kind not in('income','expense') or category_value not in('other','operating','procurement','order_collection') then raise exception 'Invalid cash amount or category' using errcode='22023';end if;
 target_order:=nullif(payload->>'order_id','')::uuid;target_proc:=nullif(payload->>'procurement_id','')::uuid;branch:=nullif(payload->>'branch_id','')::uuid;channel:=nullif(payload->>'sales_channel','');
 if target_order is not null and target_proc is not null then raise exception 'Choose one source document' using errcode='22023';end if;
 if target_proc is not null then
  select * into proc from public.core_procurements where id=target_proc and organization_id=org for update;
  if not found or proc.status='cancelled' then raise exception 'Active procurement required' using errcode='23514';end if;
  if kind<>'expense' or proc.total_amount is null or amount_value>greatest(proc.total_amount-momo_finance_private.procurement_paid(org,target_proc),0) then raise exception 'Procurement overpayment or unknown total' using errcode='23514';end if;
  category_value:='procurement';branch:=proc.branch_id;
 elsif category_value='procurement' then raise exception 'Procurement document required' using errcode='22023';
 end if;
 if target_order is not null then
  select * into ord from public.orders where id=target_order and organization_id=org for update;
  if not found or ord.is_demo then raise exception 'Production order required' using errcode='23514';end if;
  if kind='income' then
   if ord.status='cancelled' or amount_value>greatest(ord.collect_amount-momo_finance_private.order_paid(org,target_order),0) then raise exception 'Order overpayment or cancellation' using errcode='23514';end if;
   category_value:='order_collection';
  elsif category_value='order_collection' then raise exception 'Use the original payment reversal for refunds' using errcode='22023';end if;
  branch:=coalesce(branch,ord.branch_id);channel:=coalesce(channel,ord.sales_channel);
 elsif category_value='order_collection' then raise exception 'Order required' using errcode='22023';
 end if;
 perform momo_core_private.assert_ref('branches',branch,org);
 if channel is not null and channel not in('facebook','instagram','website','store','phone','other') then raise exception 'Invalid channel' using errcode='22023';end if;
 if payload?'occurred_at' and (not isfinite((payload->>'occurred_at')::timestamptz) or (payload->>'occurred_at')::timestamptz>clock_timestamp()+interval '5 minutes') then raise exception 'Future cash time denied' using errcode='22023';end if;
 insert into public.finance_entries(organization_id,entry_type,amount,description,order_id,occurred_at,created_by,category,branch_id,sales_channel,procurement_id,payment_id,payment_hash)
 values(org,kind,amount_value,momo_core_private.required_text(payload->>'description',1000),target_order,coalesce((payload->>'occurred_at')::timestamptz,clock_timestamp()),auth.uid(),category_value,branch,channel,target_proc,payment,fingerprint) returning * into r;
 perform momo_core_private.audit('core.finance.record','finance_entry',r.id::text,jsonb_build_object('type',kind,'amount',amount_value,'category',category_value,'payment_id',payment));
 perform momo_core_private.save_receipt('finance.record',payload,org,to_jsonb(r));return to_jsonb(r);
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow then raise exception 'Invalid finance field' using errcode='22023';
end $$;
create or replace function public.core_record_finance(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_finance_private.record(payload)$$;
-- Existing public ACL remains; private entry points validate live session and finance eligibility.
create function momo_finance_private.reverse(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_finance_private.actor(true);original public.finance_entries;r public.finance_entries;previous jsonb;payment uuid;fingerprint text;
begin
 perform momo_core_private.check_payload(payload,array['request_id','payment_id','entry_id','reason']);
 previous:=momo_core_private.receipt('finance.reverse',payload,org);perform momo_finance_private.actor(true);if previous is not null then return previous;end if;
 payment:=coalesce(nullif(payload->>'payment_id',''),payload->>'request_id')::uuid;
 fingerprint:=encode(sha256(convert_to((payload-'request_id'-'payment_id')::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(org,'finance-payment',payment)::text,33));perform momo_finance_private.actor(true);
 select * into r from public.finance_entries where organization_id=org and payment_id=payment;
 if found then if r.payment_hash is distinct from fingerprint then raise exception 'Payment ID conflict' using errcode='23505';end if;perform momo_core_private.save_receipt('finance.reverse',payload,org,to_jsonb(r));return to_jsonb(r);end if;
 select * into original from public.finance_entries where id=(payload->>'entry_id')::uuid and organization_id=org for update;
 if not found or original.is_demo or original.reversal_of is not null then raise exception 'Original cash entry required' using errcode='23514';end if;
 if exists(select 1 from public.finance_entries where reversal_of=original.id) then raise exception 'Cash entry already reversed' using errcode='23505';end if;
 if original.order_id is not null then perform 1 from public.orders where id=original.order_id and organization_id=org for update;end if;
 if original.procurement_id is not null then perform 1 from public.core_procurements where id=original.procurement_id and organization_id=org for update;end if;
 insert into public.finance_entries(organization_id,entry_type,amount,description,order_id,occurred_at,created_by,category,branch_id,sales_channel,procurement_id,payment_id,payment_hash,reversal_of)
 values(org,case original.entry_type when 'income' then 'expense' else 'income' end,original.amount,momo_core_private.required_text(payload->>'reason',1000),original.order_id,clock_timestamp(),auth.uid(),
 case when original.order_id is not null and original.entry_type='income' then 'order_collection' else original.category end,original.branch_id,original.sales_channel,original.procurement_id,payment,fingerprint,original.id) returning * into r;
 perform momo_core_private.audit('core.finance.reverse','finance_entry',r.id::text,jsonb_build_object('original_id',original.id,'amount',r.amount));
 perform momo_core_private.save_receipt('finance.reverse',payload,org,to_jsonb(r));return to_jsonb(r);
end $$;

create function momo_finance_private.summary(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_finance_private.actor();first_day date;last_day date;branch uuid;first_at timestamptz;last_at timestamptz;cash jsonb;sales jsonb;receivables jsonb;payables jsonb;entries jsonb;branches jsonb;channels jsonb;docs jsonb;order_options jsonb;sales_branches jsonb;sales_channels jsonb;
begin
 perform momo_core_private.check_payload(payload,array['from','to','branch_id']);
 first_day:=coalesce(nullif(payload->>'from','')::date,date_trunc('month',clock_timestamp() at time zone 'Asia/Ulaanbaatar')::date);
 last_day:=coalesce(nullif(payload->>'to','')::date,(clock_timestamp() at time zone 'Asia/Ulaanbaatar')::date);branch:=nullif(payload->>'branch_id','')::uuid;
 if not isfinite(first_day) or not isfinite(last_day) or first_day>last_day or last_day-first_day>366 then raise exception 'Finance range up to 366 days required' using errcode='22023';end if;
 perform momo_core_private.assert_ref('branches',branch,org);first_at:=first_day::timestamp at time zone 'Asia/Ulaanbaatar';last_at:=(last_day+1)::timestamp at time zone 'Asia/Ulaanbaatar';
 select jsonb_build_object('income',coalesce(sum(amount)filter(where entry_type='income'),0),'expense',coalesce(sum(amount)filter(where entry_type='expense'),0),
 'netCashflow',coalesce(sum(case entry_type when 'income' then amount else -amount end),0),
 'operatingExpense',coalesce(sum(case entry_type when 'expense' then amount else -amount end)filter(where category='operating'),0),
 'procurementCashOutflow',coalesce(sum(case entry_type when 'expense' then amount else -amount end)filter(where category='procurement'),0),
 'unclassifiedExpense',coalesce(sum(amount)filter(where entry_type='expense' and category='other'),0)) into cash
 from public.finance_entries where organization_id=org and not is_demo and occurred_at>=first_at and occurred_at<last_at and(branch is null or branch_id=branch);
 with lines as(select o.id,o.product_total,count(i.id)line_count,count(c.unit_cost)known_count,coalesce(sum(i.quantity*c.unit_cost),0)cost from public.orders o left join public.order_items i on i.order_id=o.id and i.organization_id=org left join momo_core_private.order_line_costs c on c.order_item_id=i.id and c.organization_id=org
 where o.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at and(branch is null or o.branch_id=branch) group by o.id,o.product_total)
 select jsonb_build_object('deliveredRevenue',coalesce(sum(product_total),0),'deliveredOrders',count(*),'knownCogs',coalesce(sum(cost),0),'unknownCostOrders',count(*)filter(where line_count=0 or line_count<>known_count),
 'cogs',case when count(*)filter(where line_count=0 or line_count<>known_count)=0 then coalesce(sum(cost),0) end,
 'grossProfit',case when count(*)filter(where line_count=0 or line_count<>known_count)=0 then coalesce(sum(product_total-cost),0) end) into sales from lines;
 select jsonb_build_object('receivable',coalesce(sum(greatest(o.collect_amount-momo_finance_private.order_paid(org,o.id),0))filter(where o.status='delivered'),0),
 'pendingOrderReceivable',coalesce(sum(greatest(o.collect_amount-momo_finance_private.order_paid(org,o.id),0))filter(where o.status in('new','preparing','in_transit')),0),
 'customerRefundsDue',coalesce(sum(greatest(momo_finance_private.order_paid(org,o.id),0))filter(where o.status='cancelled'),0)) into receivables from public.orders o where o.organization_id=org and not o.is_demo and(branch is null or o.branch_id=branch);
 select jsonb_build_object('payable',coalesce(sum(greatest(p.total_amount-momo_finance_private.procurement_paid(org,p.id),0))filter(where p.status<>'cancelled' and p.total_amount is not null),0),
 'unknownTotalDocuments',count(*)filter(where p.status<>'cancelled' and p.total_amount is null),
 'supplierRefundsDue',coalesce(sum(greatest(momo_finance_private.procurement_paid(org,p.id),0))filter(where p.status='cancelled'),0)) into payables from public.core_procurements p where p.organization_id=org and(branch is null or p.branch_id=branch);
 select coalesce(jsonb_agg(x),'[]') into entries from(select f.id,f.entry_type,f.amount,f.description,f.category,f.occurred_at,f.order_id,f.procurement_id,f.branch_id,f.sales_channel,f.reversal_of,
 not exists(select 1 from public.finance_entries z where z.reversal_of=f.id) and f.reversal_of is null as can_reverse
 from public.finance_entries f where f.organization_id=org and not f.is_demo and f.occurred_at>=first_at and f.occurred_at<last_at and(branch is null or f.branch_id=branch) order by occurred_at desc,id desc limit 100)x;
 select coalesce(jsonb_agg(x),'[]') into branches from(select b.id,b.name,coalesce(sum(case f.entry_type when 'income' then f.amount else -f.amount end),0)net_cashflow from public.branches b left join public.finance_entries f on f.branch_id=b.id and f.organization_id=org and not f.is_demo and f.occurred_at>=first_at and f.occurred_at<last_at where b.organization_id=org group by b.id,b.name union all select null::uuid,'Салбаргүй'::text,coalesce(sum(case entry_type when 'income' then amount else -amount end),0) from public.finance_entries where organization_id=org and not is_demo and branch_id is null and occurred_at>=first_at and occurred_at<last_at having count(*)>0 order by name)x;
 select coalesce(jsonb_agg(x),'[]') into channels from(select coalesce(sales_channel,'unclassified')sales_channel,sum(case entry_type when 'income' then amount else -amount end)net_cashflow from public.finance_entries where organization_id=org and not is_demo and occurred_at>=first_at and occurred_at<last_at and(branch is null or branch_id=branch) group by sales_channel)x;
 select coalesce(jsonb_agg(x),'[]') into docs from(select p.id,p.supplier_name,p.status,p.total_amount,p.branch_id,momo_finance_private.procurement_paid(org,p.id)paid,p.total_amount-momo_finance_private.procurement_paid(org,p.id)remaining from public.core_procurements p where p.organization_id=org and p.status<>'cancelled' and(branch is null or p.branch_id=branch) order by p.created_at desc limit 100)x;
 select coalesce(jsonb_agg(x),'[]') into order_options from(select o.id,o.order_number::text,o.status,o.collect_amount,momo_finance_private.order_paid(org,o.id)paid,greatest(o.collect_amount-momo_finance_private.order_paid(org,o.id),0)remaining from public.orders o where o.organization_id=org and not o.is_demo and o.status<>'cancelled' and(branch is null or o.branch_id=branch) order by o.created_at desc limit 100)x;
 with costs as(select o.id,o.branch_id,o.sales_channel,o.product_total,count(i.id)line_count,count(c.unit_cost)known_count,coalesce(sum(i.quantity*c.unit_cost),0)cost from public.orders o left join public.order_items i on i.order_id=o.id and i.organization_id=org left join momo_core_private.order_line_costs c on c.order_item_id=i.id and c.organization_id=org where o.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at and(branch is null or o.branch_id=branch) group by o.id,o.branch_id,o.sales_channel,o.product_total), grouped as(select branch_id,sales_channel,product_total,cost,(line_count=0 or line_count<>known_count)missing from costs)
 select coalesce(jsonb_agg(x),'[]') into sales_branches from(select g.branch_id,b.name,count(*)orders,sum(g.product_total)revenue,count(*)filter(where missing)unknown_cost_orders,case when count(*)filter(where missing)=0 then sum(g.cost) end cogs,case when count(*)filter(where missing)=0 then sum(g.product_total-g.cost) end gross_profit from grouped g left join public.branches b on b.id=g.branch_id and b.organization_id=org group by g.branch_id,b.name order by b.name nulls last)x;
 with costs as(select o.id,o.branch_id,o.sales_channel,o.product_total,count(i.id)line_count,count(c.unit_cost)known_count,coalesce(sum(i.quantity*c.unit_cost),0)cost from public.orders o left join public.order_items i on i.order_id=o.id and i.organization_id=org left join momo_core_private.order_line_costs c on c.order_item_id=i.id and c.organization_id=org where o.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at and(branch is null or o.branch_id=branch) group by o.id,o.branch_id,o.sales_channel,o.product_total), grouped as(select branch_id,sales_channel,product_total,cost,(line_count=0 or line_count<>known_count)missing from costs)
 select coalesce(jsonb_agg(x),'[]') into sales_channels from(select sales_channel,count(*)orders,sum(product_total)revenue,count(*)filter(where missing)unknown_cost_orders,case when count(*)filter(where missing)=0 then sum(cost) end cogs,case when count(*)filter(where missing)=0 then sum(product_total-cost) end gross_profit from grouped group by sales_channel)x;
 return jsonb_build_object('source','supabase','currency','MNT','from',first_day,'to',last_day,'cash',cash,'sales',sales,'sales_branches',sales_branches,'sales_channels',sales_channels,'receivables',receivables,'payables',payables,'entries',entries,'branches',branches,'channels',channels,'procurements',docs,'orders',order_options);
end $$;
create function public.core_reverse_finance(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_finance_private.reverse(payload)$$;
create function public.core_finance_summary(payload jsonb default '{}'::jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_finance_private.summary(payload)$$;

do $$declare d text;begin select definition into d from momo_finance_private.baselines where signature='public.core_dashboard_summary()';execute replace(d,'FUNCTION public.core_dashboard_summary(','FUNCTION momo_finance_private.base_dashboard_summary(');end $$;
create or replace function public.core_dashboard_summary() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r jsonb:=momo_finance_private.base_dashboard_summary();f jsonb;begin
 if public.has_permission('finance.view') then f:=momo_finance_private.summary('{}');r:=r||jsonb_build_object('finance',(f->'cash')||(f->'receivables')||jsonb_build_object('month',f->>'from'));end if;return r;
end $$;
revoke all on function momo_finance_private.actor(boolean),momo_finance_private.order_paid(uuid,uuid),momo_finance_private.procurement_paid(uuid,uuid),momo_finance_private.immutable(),momo_finance_private.refs(),momo_finance_private.record(jsonb),momo_finance_private.summary(jsonb),momo_finance_private.base_dashboard_summary(),momo_finance_private.reverse(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_finance_private.record(jsonb),momo_finance_private.reverse(jsonb),momo_finance_private.summary(jsonb) to authenticated;
revoke all on function public.core_reverse_finance(jsonb),public.core_finance_summary(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.core_reverse_finance(jsonb),public.core_finance_summary(jsonb) to authenticated;
notify pgrst,'reload schema';
