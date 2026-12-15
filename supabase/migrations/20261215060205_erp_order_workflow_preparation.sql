-- ERP-only order workflow. No network, SIS dispatch, schedules or cash entries.
create schema momo_order_workflow_private;
revoke all on schema momo_order_workflow_private from public,anon,authenticated,service_role;
alter table public.orders add column delivery_fee numeric(14,2) not null default 0 check(delivery_fee>=0);
alter table public.orders add column department text;
alter table public.orders add column confirmed_at timestamptz;
alter table public.orders add column confirmed_by uuid references public.profiles(id) on delete restrict;
alter table public.orders add column sis_ready_at timestamptz;
alter table public.orders add column sis_ready_by uuid references public.profiles(id) on delete restrict;
alter table public.leads add column sales_channel text check(sales_channel in('facebook','instagram','website','store','phone','other'));
alter table public.leads add column department text;
alter table public.leads add column sis_ready_at timestamptz;
alter table public.leads add column sis_ready_by uuid references public.profiles(id) on delete restrict;
create table momo_order_workflow_private.revisions(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 order_id uuid not null references public.orders(id),before_order jsonb not null,before_lines jsonb not null,
 changed_by uuid not null references public.profiles(id),changed_at timestamptz not null default clock_timestamp()
);
create table momo_order_workflow_private.baselines(signature text primary key,definition text not null);
insert into momo_order_workflow_private.baselines select 'momo_core_private.protect_order_line_cost()',pg_get_functiondef('momo_core_private.protect_order_line_cost()'::regprocedure);
alter table momo_order_workflow_private.revisions enable row level security;
alter table momo_order_workflow_private.baselines enable row level security;
revoke all on all tables in schema momo_order_workflow_private from public,anon,authenticated,service_role;
create function momo_order_workflow_private.actor(permission text) returns uuid language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 if not public.has_permission(permission) then raise exception 'Order workflow permission denied' using errcode='42501';end if;return org;
end $$;
create function momo_order_workflow_private.assignment_allowed(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p where p.id=target and p.organization_id=public.current_organization_id() and p.status='active' and
 (target=auth.uid() or momo_employee_private.is_global_role_admin(auth.uid()) or
  (momo_employee_private.management_level(auth.uid()) in(1,2) and momo_employee_private.management_level(target)<momo_employee_private.management_level(auth.uid()) and momo_employee_private.scope_employee_allowed(auth.uid(),target) and momo_employee_private.department_allowed(auth.uid(),p.department))))
$$;
create function momo_order_workflow_private.record_allowed(assignee uuid,creator uuid,department text) returns boolean language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_variable
declare a jsonb:=momo_employee_private.actor();target uuid:=coalesce(assignee,creator);target_department text;begin
 if momo_employee_private.is_global_role_admin(auth.uid()) or auth.uid()=assignee or auth.uid()=creator then return true;end if;
 select coalesce(nullif(trim(department),''),nullif(trim(p.department),'')) into target_department from public.profiles p where p.id=target and p.organization_id=(a->>'organization_id')::uuid;
 return coalesce(momo_employee_private.management_level(auth.uid()) in(1,2) and momo_employee_private.management_level(target)<momo_employee_private.management_level(auth.uid()) and momo_employee_private.scope_employee_allowed(auth.uid(),target) and momo_employee_private.department_allowed(auth.uid(),target_department),false);
end $$;
create function momo_order_workflow_private.order_visible(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.orders o where o.id=target and o.organization_id=public.current_organization_id() and momo_order_workflow_private.record_allowed(o.assignee_id,o.created_by,o.department))
$$;
create function momo_order_workflow_private.lead_visible(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.leads l where l.id=target and l.organization_id=public.current_organization_id() and momo_order_workflow_private.record_allowed(l.assigned_operator_id,l.created_by,l.department))
$$;
create function momo_order_workflow_private.assert_order(target uuid) returns void language plpgsql stable security definer set search_path='' as $$begin
 if not momo_order_workflow_private.order_visible(target) then raise exception 'Order outside assigned team' using errcode='42501';end if;
end $$;
create function momo_order_workflow_private.assert_lead(target uuid) returns void language plpgsql stable security definer set search_path='' as $$begin
 if target is not null and not momo_order_workflow_private.lead_visible(target) then raise exception 'Lead outside assigned team' using errcode='42501';end if;
end $$;
-- Revisions are allowed only inside the protected edit routine, before dispatch.
-- Every original line/cost is archived before it is replaced. Final orders stay immutable.
create or replace function momo_core_private.protect_order_line_cost() returns trigger language plpgsql set search_path='' as $$
declare source_order uuid;begin
 select order_id into source_order from public.order_items where id=old.order_item_id;
 if current_setting('momo.order_workflow.edit_order',true) is distinct from source_order::text
  or not exists(select 1 from public.orders o where o.id=source_order and o.organization_id=momo_order_workflow_private.actor('orders.update') and o.status in('new','preparing') and not o.is_demo)
  or exists(select 1 from public.deliveries d where d.order_id=source_order and d.status not in('pending','assigned')) then
  raise exception 'Dispatched order cost snapshot is immutable' using errcode='42501';end if;
 return old;
end $$;
create function momo_order_workflow_private.options() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 if not(public.has_permission('orders.read') or public.has_permission('orders.create') or public.has_permission('orders.update') or public.has_permission('leads.update')) then raise exception 'Order options denied' using errcode='42501';end if;
 return jsonb_build_object('members',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',trim(concat_ws(' ',last_name,first_name)),'department',department) order by first_name,id) from public.profiles where organization_id=org and status='active' and momo_order_workflow_private.assignment_allowed(id)),'[]'),
  'warehouses',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'branch_id',w.branch_id,'branch_name',b.name) order by w.name,w.id) from public.warehouses w left join public.branches b on b.id=w.branch_id where w.organization_id=org and w.is_active),'[]'),
  'pages',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id) from public.facebook_pages where organization_id=org and is_active and external_page_id is distinct from '574979225690328'),'[]'),
  'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'sku',sku,'name',name,'sale_price',case when discount_price>0 and discount_price<sale_price then discount_price else sale_price end) order by name,id) from(select * from public.products where organization_id=org and is_active order by name,id limit 2000)p),'[]'),
  'sales_channels',jsonb_build_array('facebook','instagram','website','store','phone','other'));
end $$;
create function momo_order_workflow_private.detail(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_order_workflow_private.actor('orders.read');o public.orders;begin
 select * into o from public.orders where id=target and organization_id=org and not is_demo and momo_order_workflow_private.record_allowed(assignee_id,created_by,department);
 if not found then raise exception 'Order unavailable' using errcode='P0002';end if;
 return to_jsonb(o)||jsonb_build_object('order_total',o.product_total+o.delivery_fee,
 'items',coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object('name',p.name,'sku',p.sku) order by i.id) from public.order_items i join public.products p on p.id=i.product_id and p.organization_id=org where i.order_id=o.id and i.organization_id=org),'[]'),
 'delivery',(select to_jsonb(d) from public.deliveries d where d.order_id=o.id and d.organization_id=org),
 'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at,h.id) from public.order_status_history h where h.order_id=o.id and h.organization_id=org),'[]'),
 'sis_prepared',exists(select 1 from momo_sis_private.outbox q where q.organization_id=org and q.kind='order' and q.erp_id=o.id));
end $$;
create function momo_order_workflow_private.save(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare target uuid:=nullif(payload->>'id','')::uuid;org uuid:=momo_order_workflow_private.actor(case when target is null then 'orders.create' else 'orders.update' end);
 previous jsonb;o public.orders;w public.warehouses;p public.products;member public.profiles;item jsonb;line record;cost_id uuid;qty integer;price numeric;unit_cost numeric;original_line jsonb;total numeric:=0;fee numeric:=coalesce((payload->>'delivery_fee')::numeric,0);collect numeric;old_items jsonb;base jsonb;
begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','customer_name','phone','delivery_address','facebook_page_id','lead_id','warehouse_id','assignee_id','sales_channel','delivery_fee','collect_amount','note','items']);
 previous:=momo_core_private.receipt('workflow.order.save',payload,org);if previous is not null then return previous;end if;
 if fee<0 or fee>999999999999.99 or fee<>round(fee,2) then raise exception 'Invalid delivery fee' using errcode='22023';end if;
 if payload->>'sales_channel' is null or payload->>'sales_channel' not in('facebook','instagram','website','store','phone','other') then raise exception 'Sales channel required' using errcode='22023';end if;
 select * into member from public.profiles where id=coalesce(nullif(payload->>'assignee_id','')::uuid,auth.uid()) and organization_id=org and status='active';
 if not found then raise exception 'Active assigned employee required' using errcode='22023';end if;
 if not momo_order_workflow_private.assignment_allowed(member.id) then raise exception 'Assignee outside managed team' using errcode='42501';end if;
 perform momo_core_private.assert_ref('facebook_pages',nullif(payload->>'facebook_page_id','')::uuid,org);
 if exists(select 1 from public.facebook_pages where id=nullif(payload->>'facebook_page_id','')::uuid and external_page_id='574979225690328') and (target is null or not exists(select 1 from public.orders where id=target and organization_id=org and facebook_page_id=nullif(payload->>'facebook_page_id','')::uuid)) then raise exception 'Paused MOMY Page cannot receive new workflow records' using errcode='23514';end if;
 select * into w from public.warehouses where id=(payload->>'warehouse_id')::uuid and organization_id=org and is_active;
 if not found then raise exception 'Active warehouse required' using errcode='22023';end if;
 if jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_array_length(payload->'items') not between 1 and 100 or (select count(*)<>count(distinct value->>'product_id') from jsonb_array_elements(payload->'items')) then raise exception 'Unique order items required' using errcode='22023';end if;
 for item in select value from jsonb_array_elements(payload->'items') loop
  perform momo_core_private.check_payload(item,array['product_id','quantity']);qty:=(item->>'quantity')::integer;
  if jsonb_typeof(item->'quantity') is distinct from 'number' or qty is null or qty not between 1 and 100000 or (item->>'quantity')::numeric<>qty then raise exception 'Invalid order quantity' using errcode='22023';end if;
 end loop;
 if target is null then
  base:=payload-'id'-'expected_updated_at'-'delivery_fee'-'collect_amount';
  base:=base||jsonb_build_object('assignee_id',member.id,'branch_id',w.branch_id);
  previous:=public.core_create_order(base);target:=(previous->>'id')::uuid;
  select * into o from public.orders where id=target and organization_id=org for update;
 else
  select * into o from public.orders where id=target and organization_id=org and not is_demo and momo_order_workflow_private.record_allowed(assignee_id,created_by,department) for update;
  if not found then raise exception 'Order unavailable' using errcode='P0002';end if;
  if o.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Order changed; reload before editing' using errcode='40001';end if;
  if o.status not in('new','preparing') or not o.inventory_reserved or o.reservation_released or exists(select 1 from public.deliveries where order_id=o.id and status not in('pending','assigned')) then raise exception 'Dispatched or final order cannot change items' using errcode='23514';end if;
  if exists(select 1 from momo_sis_private.outbox where organization_id=org and kind='order' and erp_id=o.id) then raise exception 'Prepared SIS snapshot cannot be edited' using errcode='23514';end if;
  select coalesce(jsonb_agg(to_jsonb(i)||jsonb_build_object('unit_cost',c.unit_cost) order by i.id),'[]') into old_items from public.order_items i left join momo_core_private.order_line_costs c on c.order_item_id=i.id where i.order_id=o.id and i.organization_id=org;
  insert into momo_order_workflow_private.revisions(organization_id,order_id,before_order,before_lines,changed_by) values(org,o.id,to_jsonb(o),old_items,auth.uid());
  -- Lock all source/target stock rows in one deterministic order.
  for line in select distinct warehouse_id,product_id from(select o.warehouse_id warehouse_id,i.product_id from public.order_items i where i.order_id=o.id union all select w.id,(value->>'product_id')::uuid from jsonb_array_elements(payload->'items')) x order by warehouse_id,product_id loop
   perform momo_core_private.assert_ref('products',line.product_id,org);
   insert into public.inventory_balances(organization_id,warehouse_id,product_id,quantity) values(org,line.warehouse_id,line.product_id,0) on conflict do nothing;
   perform 1 from public.inventory_balances where organization_id=org and warehouse_id=line.warehouse_id and product_id=line.product_id for update;
  end loop;
  for line in select product_id,quantity from public.order_items where order_id=o.id order by product_id loop
   update public.inventory_balances set quantity=quantity+line.quantity,updated_at=clock_timestamp() where organization_id=org and warehouse_id=o.warehouse_id and product_id=line.product_id;
   insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,created_by) values(org,o.warehouse_id,line.product_id,'return',line.quantity,'order_revision',o.id,auth.uid());
  end loop;
  perform set_config('momo.order_workflow.edit_order',o.id::text,true);
  delete from momo_core_private.order_line_costs where order_item_id in(select id from public.order_items where order_id=o.id and organization_id=org);
  delete from public.order_items where order_id=o.id and organization_id=org;
  for item in select value from jsonb_array_elements(payload->'items') order by value->>'product_id' loop
   qty:=(item->>'quantity')::integer;select * into p from public.products where id=(item->>'product_id')::uuid and organization_id=org and is_active for share;
   if not found then raise exception 'Active product required' using errcode='23514';end if;
   if (select quantity from public.inventory_balances where organization_id=org and warehouse_id=w.id and product_id=p.id)<qty then raise exception 'Insufficient available stock' using errcode='23514';end if;
   select value into original_line from jsonb_array_elements(old_items) where value->>'product_id'=p.id::text;
   price:=case when original_line is not null then (original_line->>'unit_price')::numeric else case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end end;
   unit_cost:=case when original_line is not null then (original_line->>'unit_cost')::numeric else nullif(p.cost_price,0) end;total:=total+price*qty;
   insert into public.order_items(organization_id,order_id,product_id,quantity,unit_price) values(org,o.id,p.id,qty,price) returning id into cost_id;
   insert into momo_core_private.order_line_costs(order_item_id,organization_id,unit_cost) values(cost_id,org,unit_cost);
   update public.inventory_balances set quantity=quantity-qty,updated_at=clock_timestamp() where organization_id=org and warehouse_id=w.id and product_id=p.id;
   insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,created_by) values(org,w.id,p.id,'sale',-qty,'order_revision',o.id,auth.uid());
  end loop;
  perform set_config('momo.order_workflow.edit_order','',true);
  o.product_total:=total;
 end if;
 collect:=coalesce((payload->>'collect_amount')::numeric,o.product_total+fee);
 if collect<0 or collect>o.product_total+fee or collect<>round(collect,2) then raise exception 'Collect amount must not exceed order total' using errcode='22023';end if;
 update public.orders set customer_name=momo_core_private.required_text(payload->>'customer_name',200),phone=momo_core_private.phone(payload->>'phone'),phone_normalized=momo_core_private.phone(payload->>'phone'),delivery_address=momo_core_private.required_text(payload->>'delivery_address',2000),
 facebook_page_id=nullif(payload->>'facebook_page_id','')::uuid,warehouse_id=w.id,branch_id=w.branch_id,assignee_id=member.id,department=nullif(trim(member.department),''),sales_channel=payload->>'sales_channel',
 product_total=o.product_total,delivery_fee=fee,collect_amount=collect,note=left(payload->>'note',2000),confirmed_at=null,confirmed_by=null,sis_ready_at=null,sis_ready_by=null,updated_by=auth.uid() where id=target returning * into o;
 perform momo_core_private.audit('workflow.order.save','order',o.id::text,jsonb_build_object('product_total',o.product_total,'delivery_fee',fee,'order_total',o.product_total+fee));
 previous:=to_jsonb(o)||jsonb_build_object('order_total',o.product_total+fee);perform momo_core_private.save_receipt('workflow.order.save',payload,org,previous);return previous;
end $$;
create function momo_order_workflow_private.action(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare action_value text:=payload->>'action';org uuid:=momo_order_workflow_private.actor(case when action_value='cancel' then 'orders.cancel' else 'orders.update' end);o public.orders;previous jsonb;line record;old_status public.order_status;begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','action','note']);
 if action_value not in('confirm','ready','unready','cancel') then raise exception 'Invalid order action' using errcode='22023';end if;
 previous:=momo_core_private.receipt('workflow.order.action',payload,org);if previous is not null then return previous;end if;
 select * into o from public.orders where id=(payload->>'id')::uuid and organization_id=org and not is_demo and momo_order_workflow_private.record_allowed(assignee_id,created_by,department) for update;
 if not found then raise exception 'Order unavailable' using errcode='P0002';end if;
 if o.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Order changed; reload' using errcode='40001';end if;
 old_status:=o.status;
 if action_value='cancel' then
  if o.status in('delivered','in_transit') or exists(select 1 from public.deliveries where order_id=o.id and status in('delivered','in_transit','returned')) then raise exception 'Dispatched order needs delivery reconciliation' using errcode='23514';end if;
  if o.inventory_reserved and not o.reservation_released then
   for line in select product_id,quantity from public.order_items where order_id=o.id and organization_id=org order by product_id loop
    update public.inventory_balances set quantity=quantity+line.quantity,updated_at=clock_timestamp() where organization_id=org and warehouse_id=o.warehouse_id and product_id=line.product_id;
    insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,created_by) values(org,o.warehouse_id,line.product_id,'return',line.quantity,'order',o.id,auth.uid());
   end loop;
  end if;
  update public.orders set status='cancelled',reservation_released=true,sis_ready_at=null,sis_ready_by=null,updated_by=auth.uid() where id=o.id returning * into o;
  if old_status<>'cancelled' then insert into public.order_status_history(organization_id,order_id,from_status,to_status,changed_by,note) values(org,o.id,old_status,'cancelled',auth.uid(),left(payload->>'note',2000));end if;
  update momo_sis_private.outbox set state='blocked',next_attempt_at=null,last_error_code='source_cancelled' where organization_id=org and kind='order' and erp_id=o.id and state in('pending','blocked','retryable');
 else
  if o.status not in('new','preparing') then raise exception 'Only open orders can be confirmed or prepared' using errcode='23514';end if;
  if action_value in('confirm','ready') then
   if o.assignee_id is null or nullif(trim(o.department),'') is null or o.sales_channel is null or (o.sales_channel='facebook' and o.facebook_page_id is null) or not exists(select 1 from public.profiles where id=o.assignee_id and organization_id=org and status='active') then raise exception 'Employee department Page and sales channel must be complete' using errcode='23514';end if;
  end if;
  if action_value='ready' and o.confirmed_at is null then raise exception 'Confirm order before marking SIS ready' using errcode='23514';end if;
  if action_value='ready' and exists(select 1 from public.facebook_pages where id=o.facebook_page_id and external_page_id='574979225690328') then raise exception 'Paused MOMY Page cannot be prepared' using errcode='23514';end if;
  if action_value='unready' and exists(select 1 from momo_sis_private.outbox where organization_id=org and kind='order' and erp_id=o.id) then raise exception 'Prepared SIS snapshot is retained; cancel source instead' using errcode='23514';end if;
  update public.orders set confirmed_at=case when action_value='confirm' then coalesce(confirmed_at,clock_timestamp()) else confirmed_at end,confirmed_by=case when action_value='confirm' then coalesce(confirmed_by,auth.uid()) else confirmed_by end,
   sis_ready_at=case when action_value='ready' then coalesce(sis_ready_at,clock_timestamp()) when action_value='unready' then null else sis_ready_at end,sis_ready_by=case when action_value='ready' then auth.uid() when action_value='unready' then null else sis_ready_by end,updated_by=auth.uid() where id=o.id returning * into o;
 end if;
 perform momo_core_private.audit('workflow.order.'||action_value,'order',o.id::text,jsonb_build_object('confirmed_at',o.confirmed_at,'sis_ready_at',o.sis_ready_at));previous:=to_jsonb(o)||jsonb_build_object('order_total',o.product_total+o.delivery_fee);perform momo_core_private.save_receipt('workflow.order.action',payload,org,previous);return previous;
end $$;
create function momo_order_workflow_private.lead_ready(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_order_workflow_private.actor('leads.update');l public.leads;p public.profiles;previous jsonb;ready boolean:=coalesce((payload->>'ready')::boolean,false);begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','ready','assignee_id','sales_channel']);previous:=momo_core_private.receipt('workflow.lead.ready',payload,org);if previous is not null then return previous;end if;
 if jsonb_typeof(payload->'ready') is distinct from 'boolean' then raise exception 'Explicit lead readiness required' using errcode='22023';end if;
 select * into l from public.leads where id=(payload->>'id')::uuid and organization_id=org and not is_demo and momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department) for update;
 if not found then raise exception 'Lead unavailable' using errcode='P0002';end if;
 if l.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Lead changed; reload' using errcode='40001';end if;
 if l.converted_order_id is not null or l.status in('converted','cancelled','dropped') then raise exception 'Only active unconverted lead can be prepared' using errcode='23514';end if;
 if exists(select 1 from momo_sis_private.outbox where organization_id=org and kind='lead' and erp_id=l.id) then raise exception 'Prepared lead snapshot is immutable' using errcode='23514';end if;
 select * into p from public.profiles where id=coalesce(nullif(payload->>'assignee_id','')::uuid,l.assigned_operator_id) and organization_id=org and status='active';
 if p.id is not null and not momo_order_workflow_private.assignment_allowed(p.id) then raise exception 'Lead assignee outside managed team' using errcode='42501';end if;
 if ready and (p.id is null or nullif(trim(p.department),'') is null or nullif(trim(l.customer_name),'') is null or l.phone_normalized !~ '^[0-9]{8}$' or l.product_id is null or payload->>'sales_channel' is null or payload->>'sales_channel' not in('facebook','instagram','website','store','phone','other') or (payload->>'sales_channel'='facebook' and l.facebook_page_id is null)) then raise exception 'Lead contact assignment department product and channel required' using errcode='23514';end if;
 if ready and (not exists(select 1 from public.products where id=l.product_id and organization_id=org and is_active) or exists(select 1 from public.facebook_pages where id=l.facebook_page_id and external_page_id='574979225690328')) then raise exception 'Active unpaused source product and Page required' using errcode='23514';end if;
 update public.leads set assigned_operator_id=coalesce(p.id,assigned_operator_id),department=coalesce(nullif(trim(p.department),''),department),sales_channel=coalesce(payload->>'sales_channel',sales_channel),sis_ready_at=case when ready then coalesce(sis_ready_at,clock_timestamp()) else null end,sis_ready_by=case when ready then auth.uid() else null end,updated_by=auth.uid() where id=l.id returning * into l;
 previous:=to_jsonb(l);perform momo_core_private.save_receipt('workflow.lead.ready',payload,org,previous);return previous;
end $$;
create function momo_order_workflow_private.cutoff(at_time timestamptz,org uuid) returns timestamptz language sql stable set search_path='' as $$
 select case when at_time>=today then today else today-interval '1 day' end from(select ((at_time at time zone 'Asia/Ulaanbaatar')::date+coalesce((select order_time from momo_sis_private.settings where organization_id=org),'21:10'::time)) at time zone 'Asia/Ulaanbaatar' today)x
$$;
create function momo_order_workflow_private.dashboard(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();cutoff timestamptz:=momo_order_workflow_private.cutoff(clock_timestamp(),org);begin
 perform momo_core_private.check_payload(payload,array[]::text[]);
 return jsonb_build_object('automatic_enabled',false,'dispatch_enabled',false,'timezone','Asia/Ulaanbaatar','cutoff_at',cutoff,'next_cutoff_at',cutoff+interval '1 day',
  'orders',coalesce((select jsonb_agg(v order by ready_at,id) from(select o.id,o.sis_ready_at ready_at,jsonb_build_object('id',o.id,'order_number',o.order_number,'customer_name',o.customer_name,'phone',o.phone_normalized,'employee_id',o.assignee_id,'department',o.department,'facebook_page_id',o.facebook_page_id,'sales_channel',o.sales_channel,'product_total',o.product_total,'delivery_fee',o.delivery_fee,'order_total',o.product_total+o.delivery_fee,'confirmed_at',o.confirmed_at,'ready_at',o.sis_ready_at,'eligible',o.created_at<=cutoff and o.sis_ready_at<=cutoff,'queued',exists(select 1 from momo_sis_private.outbox q where q.organization_id=org and q.kind='order' and q.erp_id=o.id))v from public.orders o where o.organization_id=org and not o.is_demo and o.sis_ready_at is not null and o.status<>'cancelled' order by o.sis_ready_at,o.id limit 200)x),'[]'),
  'leads',coalesce((select jsonb_agg(v order by ready_at,id) from(select l.id,l.sis_ready_at ready_at,jsonb_build_object('id',l.id,'customer_name',l.customer_name,'phone',l.phone_normalized,'department',l.department,'sales_channel',l.sales_channel,'ready_at',l.sis_ready_at,'eligible',l.created_at<=cutoff and l.sis_ready_at<=cutoff,'queued',exists(select 1 from momo_sis_private.outbox q where q.organization_id=org and q.kind='lead' and q.erp_id=l.id))v from public.leads l where l.organization_id=org and not l.is_demo and l.sis_ready_at is not null and l.converted_order_id is null and l.status not in('cancelled','dropped','converted') order by l.sis_ready_at,l.id limit 200)x),'[]'),
  'queue',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'erp_id',erp_id,'state',state,'cutoff_at',cutoff_at,'created_at',created_at,'error_code',last_error_code) order by created_at desc,id) from(select * from momo_sis_private.outbox where organization_id=org order by created_at desc,id limit 100)q),'[]'),
  'counts',jsonb_build_object('orders_ready',(select count(*) from public.orders where organization_id=org and not is_demo and sis_ready_at is not null and status<>'cancelled'),'leads_ready',(select count(*) from public.leads where organization_id=org and not is_demo and sis_ready_at is not null and converted_order_id is null and status not in('cancelled','dropped','converted')),'prepared',(select count(*) from momo_sis_private.outbox where organization_id=org),'sent',(select count(*) from momo_sis_private.outbox where organization_id=org and state='succeeded')));
end $$;
create function momo_order_workflow_private.prepare(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();cutoff timestamptz:=momo_order_workflow_private.cutoff(clock_timestamp(),org);o public.orders;l public.leads;body jsonb;key text;prepared integer:=0;previous jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','expected_cutoff_at']);previous:=momo_core_private.receipt('workflow.sis.prepare',payload,org);if previous is not null then return previous;end if;
 if cutoff is distinct from(payload->>'expected_cutoff_at')::timestamptz then raise exception 'Batch cutoff changed; reload dashboard' using errcode='40001';end if;
 perform pg_advisory_xact_lock(hashtextextended('momo-sis-prepare:'||org::text,0));
 for o in select * from public.orders where organization_id=org and not is_demo and status<>'cancelled' and confirmed_at is not null and sis_ready_at<=cutoff and created_at<=cutoff order by id for update loop
  if exists(select 1 from momo_sis_private.outbox where organization_id=org and kind='order' and erp_id=o.id) then continue;end if;
  if not exists(select 1 from public.profiles where id=o.assignee_id and organization_id=org and status='active') then continue;end if;
  key:='momo-sis-v1-'||encode(sha256(convert_to(org::text||':order:'||o.id::text,'UTF8')),'hex');
  body:=jsonb_build_object('external_id',key,'erp_id',o.id,'order_number',o.order_number,'kind','order','customer_name',o.customer_name,'phone',o.phone_normalized,'address',o.delivery_address,'employee_id',o.assignee_id,'employee_name',(select trim(concat_ws(' ',last_name,first_name)) from public.profiles where id=o.assignee_id),'department',o.department,'facebook_page_id',o.facebook_page_id,'sales_channel',o.sales_channel,'notes',o.note,'product_total',o.product_total,'delivery_fee',o.delivery_fee,'total',o.product_total+o.delivery_fee,'currency','MNT','created_at',o.created_at,'confirmed_at',o.confirmed_at,'ready_at',o.sis_ready_at,
   'items',(select jsonb_agg(jsonb_build_object('product_id',i.product_id,'code',p.sku,'name',p.name,'quantity',i.quantity,'unit_price',i.unit_price) order by i.id) from public.order_items i join public.products p on p.id=i.product_id and p.organization_id=org where i.order_id=o.id and i.organization_id=org));
  insert into momo_sis_private.outbox(organization_id,kind,erp_id,idempotency_key,payload,payload_sha256,state,cutoff_at,last_error_code) values(org,'order',o.id,key,body,encode(sha256(convert_to(body::text,'UTF8')),'hex'),'blocked',cutoff,'api_not_connected');prepared:=prepared+1;
 end loop;
 for l in select * from public.leads where organization_id=org and not is_demo and converted_order_id is null and status not in('cancelled','dropped','converted') and sis_ready_at<=cutoff and created_at<=cutoff order by id for update loop
  if exists(select 1 from momo_sis_private.outbox where organization_id=org and kind='lead' and erp_id=l.id) or not exists(select 1 from public.profiles where id=l.assigned_operator_id and organization_id=org and status='active') then continue;end if;
  key:='momo-sis-v1-'||encode(sha256(convert_to(org::text||':lead:'||l.id::text,'UTF8')),'hex');
  body:=jsonb_build_object('external_id',key,'erp_id',l.id,'kind','lead','customer_name',l.customer_name,'phone',l.phone_normalized,'employee_id',l.assigned_operator_id,'department',l.department,'facebook_page_id',l.facebook_page_id,'sales_channel',l.sales_channel,'product_id',l.product_id,'product_code',(select sku from public.products where id=l.product_id and organization_id=org),'notes',l.comment,'created_at',l.created_at,'ready_at',l.sis_ready_at);
  insert into momo_sis_private.outbox(organization_id,kind,erp_id,idempotency_key,payload,payload_sha256,state,cutoff_at,last_error_code) values(org,'lead',l.id,key,body,encode(sha256(convert_to(body::text,'UTF8')),'hex'),'blocked',cutoff,'api_not_connected');prepared:=prepared+1;
 end loop;
 previous:=jsonb_build_object('prepared',prepared,'cutoff_at',cutoff,'dispatch_enabled',false);perform momo_core_private.save_receipt('workflow.sis.prepare',payload,org,previous);return previous;
end $$;
create function public.core_order_workflow_options() returns jsonb language sql stable security invoker set search_path='' as $$select momo_order_workflow_private.options()$$;
create function public.core_order_workflow_detail(target_order uuid) returns jsonb language sql stable security invoker set search_path='' as $$select momo_order_workflow_private.detail(target_order)$$;
create function public.core_order_workflow_save(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_order_workflow_private.save(payload)$$;
create function public.core_order_workflow_action(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_order_workflow_private.action(payload)$$;
create function public.core_lead_sis_ready(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_order_workflow_private.lead_ready(payload)$$;
create function public.sis_preparation_dashboard(payload jsonb default '{}') returns jsonb language sql stable security invoker set search_path='' as $$select momo_order_workflow_private.dashboard(payload)$$;
create function public.sis_prepare_batch(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_order_workflow_private.prepare(payload)$$;
-- Preserve compatibility APIs and direct read policies while applying the same
-- employee/team boundary. Existing role grants themselves remain unchanged.
do $$declare signature text;d text;guard text;table_value text;policy_value text;predicate text;r record;begin
 for signature,guard in select * from(values
  ('public.core_create_order(jsonb)','perform momo_employee_private.actor(); if nullif(payload->>''assignee_id'','''') is not null and not momo_order_workflow_private.assignment_allowed((payload->>''assignee_id'')::uuid) then raise exception ''Assignee outside managed team'' using errcode=''42501'';end if; perform momo_order_workflow_private.assert_lead(nullif(payload->>''lead_id'','''')::uuid);'),
  ('public.core_update_order(uuid,jsonb)','perform momo_order_workflow_private.assert_order(target_order);'),
  ('public.core_update_delivery(uuid,jsonb)','perform momo_order_workflow_private.assert_order(target_order);'),
  ('public.core_update_lead(uuid,jsonb)','perform momo_order_workflow_private.assert_lead(target_lead);'),
  ('momo_core_private.order_assignment_options()',''))x(s,g) loop
  d:=pg_get_functiondef(signature::regprocedure);insert into momo_order_workflow_private.baselines values(signature,d);
  if guard<>'' then
   if d !~ E'\n[Bb][Ee][Gg][Ii][Nn]' then raise exception 'Workflow predecessor body requires review: %',signature;end if;
   d:=regexp_replace(d,E'\n[Bb][Ee][Gg][Ii][Nn]',E'\nbegin\n '||guard);
  else
   if position('p.organization_id=org and p.status=''active''' in d)=0 then raise exception 'Order options predecessor requires review';end if;
   d:=replace(d,'p.organization_id=org and p.status=''active''','p.organization_id=org and p.status=''active'' and momo_order_workflow_private.assignment_allowed(p.id)');
  end if;execute d;
 end loop;
 for table_value,predicate in select * from(values
  ('orders','momo_order_workflow_private.record_allowed(assignee_id,created_by,department)'),
  ('leads','momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department)'),
  ('order_items','momo_order_workflow_private.order_visible(order_id)'),
  ('order_status_history','momo_order_workflow_private.order_visible(order_id)'),
  ('deliveries','(courier_id=auth.uid() or momo_order_workflow_private.order_visible(order_id))'),
  ('call_logs','momo_order_workflow_private.lead_visible(lead_id)'))x(t,p) loop
  policy_value:=table_value||'_select';select * into r from pg_policies where schemaname='public' and tablename=table_value and policyname=policy_value;
  if r.policyname is null then raise exception 'Workflow read policy predecessor missing';end if;
  insert into momo_order_workflow_private.baselines values('policy:'||table_value||':'||policy_value,format('alter policy %I on public.%I using (%s)',policy_value,table_value,r.qual));
  execute format('alter policy %I on public.%I using ((%s) and (%s))',policy_value,table_value,r.qual,predicate);
 end loop;
end $$;
revoke all on all functions in schema momo_order_workflow_private from public,anon,authenticated,service_role;
revoke all on function public.core_order_workflow_options(),public.core_order_workflow_detail(uuid),public.core_order_workflow_save(jsonb),public.core_order_workflow_action(jsonb),public.core_lead_sis_ready(jsonb),public.sis_preparation_dashboard(jsonb),public.sis_prepare_batch(jsonb) from public,anon,authenticated,service_role;
grant usage on schema momo_order_workflow_private to authenticated;
grant execute on function momo_order_workflow_private.options(),momo_order_workflow_private.detail(uuid),momo_order_workflow_private.save(jsonb),momo_order_workflow_private.action(jsonb),momo_order_workflow_private.lead_ready(jsonb),momo_order_workflow_private.dashboard(jsonb),momo_order_workflow_private.prepare(jsonb),
 public.core_order_workflow_options(),public.core_order_workflow_detail(uuid),public.core_order_workflow_save(jsonb),public.core_order_workflow_action(jsonb),public.core_lead_sis_ready(jsonb),public.sis_preparation_dashboard(jsonb),public.sis_prepare_batch(jsonb) to authenticated;
grant execute on function momo_order_workflow_private.record_allowed(uuid,uuid,text),momo_order_workflow_private.order_visible(uuid),momo_order_workflow_private.lead_visible(uuid) to authenticated;
notify pgrst,'reload schema';
