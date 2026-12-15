-- Operational extensions reuse the original balances, movements and idempotency ledger.
-- Installation adds metadata only; no old product/order/financial row is updated.
create table momo_core_private.inventory_extension_baselines(signature text primary key,definition text not null,acl text);
alter table momo_core_private.inventory_extension_baselines enable row level security;
revoke all on momo_core_private.inventory_extension_baselines from public,anon,authenticated,service_role;
insert into momo_core_private.inventory_extension_baselines
select 'public.core_create_order(jsonb)',pg_get_functiondef('public.core_create_order(jsonb)'::regprocedure),proacl::text
from pg_proc where oid='public.core_create_order(jsonb)'::regprocedure;
alter table public.orders add column sales_channel text check(sales_channel in('facebook','instagram','website','store','phone','other'));
alter table public.orders add column assignee_id uuid references public.profiles(id) on delete set null;
create trigger core_refs_order_assignee before insert or update on public.orders for each row execute function momo_core_private.guard_tenant_references('assignee_id:profiles');
create table momo_core_private.order_line_costs(
 order_item_id uuid primary key references public.order_items(id) on delete restrict,
 organization_id uuid not null references public.organizations(id) on delete restrict,
 unit_cost numeric(14,2) check(unit_cost>=0),created_at timestamptz not null default clock_timestamp()
);
alter table momo_core_private.order_line_costs enable row level security;
create trigger core_refs_order_line_cost before insert on momo_core_private.order_line_costs for each row execute function momo_core_private.guard_tenant_references('order_item_id:order_items');
revoke all on momo_core_private.order_line_costs from public,anon,authenticated,service_role;
create function momo_core_private.protect_order_line_cost() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Order line cost snapshot is immutable' using errcode='42501';end $$;
create trigger immutable_order_line_cost before update or delete on momo_core_private.order_line_costs for each row execute function momo_core_private.protect_order_line_cost();

create table public.core_procurements(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 warehouse_id uuid not null references public.warehouses(id) on delete restrict,branch_id uuid references public.branches(id) on delete restrict,
 supplier_name text not null check(length(supplier_name) between 1 and 200),
 total_amount numeric(14,2) check(total_amount>=0),currency text not null default 'MNT' check(currency='MNT'),
 status text not null default 'ordered' check(status in('ordered','partially_received','received','cancelled')),
 expected_on date,version integer not null default 1 check(version>0),
 created_by uuid not null references public.profiles(id) on delete restrict,updated_by uuid not null references public.profiles(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp()
);
create table public.core_procurement_items(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 procurement_id uuid not null references public.core_procurements(id) on delete restrict,product_id uuid not null references public.products(id) on delete restrict,
 quantity integer not null check(quantity between 1 and 1000000),received_quantity integer not null default 0 check(received_quantity>=0 and received_quantity<=quantity),
 unit_cost numeric(14,2) check(unit_cost>=0),unique(procurement_id,product_id)
);
alter table public.core_procurements enable row level security;
alter table public.core_procurement_items enable row level security;
revoke all on public.core_procurements,public.core_procurement_items from public,anon,authenticated,service_role;
-- RLS stays restrictive even if a future client read grant is introduced. The
-- current API uses masked RPC output: inventory readers cannot read cost fields.
create policy procurement_org_read on public.core_procurements for select to authenticated using(organization_id=public.current_organization_id() and public.has_permission('inventory.read'));
create policy procurement_item_org_read on public.core_procurement_items for select to authenticated using(organization_id=public.current_organization_id() and public.has_permission('inventory.read'));
create trigger core_refs_procurements before insert or update on public.core_procurements for each row execute function momo_core_private.guard_tenant_references('warehouse_id:warehouses','branch_id:branches','created_by:profiles','updated_by:profiles');
create trigger core_refs_procurement_items before insert or update on public.core_procurement_items for each row execute function momo_core_private.guard_tenant_references('product_id:products','procurement_id:core_procurements');

create function momo_core_private.inventory_actor(action_value text) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();begin
 if action_value not in('read','create','update') or not(public.has_permission('inventory.'||action_value) or public.has_permission('inventory.manage')) then
 raise exception 'Inventory operation denied' using errcode='42501';end if;
 return(a->>'organization_id')::uuid;
end $$;
create function momo_core_private.inventory_transfer(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare org uuid:=momo_core_private.inventory_actor('update');previous jsonb;source_id uuid;destination_id uuid;product_id uuid;qty integer;balance_value integer;result jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','source_warehouse_id','destination_warehouse_id','product_id','quantity','note']);
 previous:=momo_core_private.receipt('inventory.transfer',payload,org);if previous is not null then return previous;end if;
 source_id:=(payload->>'source_warehouse_id')::uuid;destination_id:=(payload->>'destination_warehouse_id')::uuid;product_id:=(payload->>'product_id')::uuid;qty:=(payload->>'quantity')::integer;
 if source_id is null or destination_id is null or product_id is null or source_id=destination_id or qty is null or qty not between 1 and 1000000 then raise exception 'Invalid stock transfer' using errcode='22023';end if;
 perform momo_core_private.assert_ref('warehouses',source_id,org);perform momo_core_private.assert_ref('warehouses',destination_id,org);perform momo_core_private.assert_ref('products',product_id,org);
 if(select count(*) from public.warehouses where id=any(array[source_id,destination_id]) and is_active)<>2 then raise exception 'Warehouse inactive' using errcode='22023';end if;
 insert into public.inventory_balances(organization_id,warehouse_id,product_id,quantity) select org,w,product_id,0 from unnest(array[source_id,destination_id])w order by w on conflict do nothing;
 perform 1 from public.inventory_balances b where b.organization_id=org and b.product_id=product_id and b.warehouse_id=any(array[source_id,destination_id]) order by b.warehouse_id for update;
 if momo_core_private.inventory_actor('update')<>org then raise exception 'Inventory access changed' using errcode='42501';end if;
 select b.quantity into balance_value from public.inventory_balances b where b.warehouse_id=source_id and b.product_id=product_id and b.organization_id=org;
 if balance_value<qty then raise exception 'Insufficient available stock' using errcode='23514';end if;
 update public.inventory_balances b set quantity=b.quantity+case when b.warehouse_id=source_id then -qty else qty end,updated_at=clock_timestamp() where b.organization_id=org and b.product_id=product_id and b.warehouse_id=any(array[source_id,destination_id]);
 insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,note,created_by)
 values(org,source_id,product_id,'transfer',-qty,'transfer',(payload->>'request_id')::uuid,left(payload->>'note',1000),auth.uid()),(org,destination_id,product_id,'transfer',qty,'transfer',(payload->>'request_id')::uuid,left(payload->>'note',1000),auth.uid());
 result:=jsonb_build_object('transferred',qty,'source_warehouse_id',source_id,'destination_warehouse_id',destination_id,'product_id',product_id);
 perform momo_core_private.audit('core.inventory.transfer','inventory',product_id::text,result);perform momo_core_private.save_receipt('inventory.transfer',payload,org,result);return result;
end $$;
create function momo_core_private.inventory_stocktake(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_core_private.inventory_actor('update');previous jsonb;w uuid;p uuid;counted integer;reserved integer;delta integer;b public.inventory_balances;result jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','warehouse_id','product_id','counted_quantity','expected_updated_at','note']);
 previous:=momo_core_private.receipt('inventory.stocktake',payload,org);if previous is not null then return previous;end if;
 w:=(payload->>'warehouse_id')::uuid;p:=(payload->>'product_id')::uuid;counted:=(payload->>'counted_quantity')::integer;
 if w is null or p is null or counted is null or counted not between 0 and 1000000 or nullif(payload->>'expected_updated_at','') is null then raise exception 'Invalid stocktake' using errcode='22023';end if;
 perform momo_core_private.assert_ref('warehouses',w,org);perform momo_core_private.assert_ref('products',p,org);
 select * into b from public.inventory_balances where organization_id=org and warehouse_id=w and product_id=p for update;
 if not found or b.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Stock changed; recount from fresh state' using errcode='40001';end if;
 if momo_core_private.inventory_actor('update')<>org then raise exception 'Inventory access changed' using errcode='42501';end if;
 select coalesce(sum(i.quantity),0)::integer into reserved from public.orders o join public.order_items i on i.order_id=o.id and i.organization_id=o.organization_id where o.organization_id=org and o.warehouse_id=w and i.product_id=p and o.inventory_reserved and not o.reservation_released and o.status in('new','preparing') and not o.is_demo;
 if counted<reserved then raise exception 'Count is below reserved stock; reconcile orders first' using errcode='23514';end if;
 delta:=counted-reserved-b.quantity;
 if delta<>0 then update public.inventory_balances set quantity=counted-reserved,updated_at=clock_timestamp() where warehouse_id=w and product_id=p;
 insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,note,created_by) values(org,w,p,'adjustment',delta,'stocktake',(payload->>'request_id')::uuid,left(payload->>'note',1000),auth.uid());end if;
 result:=jsonb_build_object('warehouse_id',w,'product_id',p,'counted_quantity',counted,'reserved_quantity',reserved,'available_quantity',counted-reserved,'delta',delta);
 perform momo_core_private.audit('core.inventory.stocktake','inventory',p::text,result);perform momo_core_private.save_receipt('inventory.stocktake',payload,org,result);return result;
end $$;
create function momo_core_private.save_procurement(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_core_private.inventory_actor('create');previous jsonb;w public.warehouses;r public.core_procurements;item jsonb;qty integer;cost numeric;total numeric:=0;unknown boolean:=false;begin
 perform momo_core_private.check_payload(payload,array['request_id','warehouse_id','branch_id','supplier_name','expected_on','items']);
 previous:=momo_core_private.receipt('procurement.create',payload,org);if previous is not null then return previous;end if;
 select * into w from public.warehouses where id=(payload->>'warehouse_id')::uuid and organization_id=org and is_active;
 if not found or jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_array_length(payload->'items') not between 1 and 100 then raise exception 'Warehouse and procurement items required' using errcode='22023';end if;
 perform momo_core_private.assert_ref('branches',nullif(payload->>'branch_id','')::uuid,org);
 if payload->>'expected_on' is not null and (jsonb_typeof(payload->'expected_on') is distinct from 'string' or payload->>'expected_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (payload->>'expected_on')::date::text<>payload->>'expected_on') then raise exception 'Invalid expected date' using errcode='22023';end if;
 if(select count(*)<>count(distinct value->>'product_id') from jsonb_array_elements(payload->'items')) then raise exception 'Duplicate procurement lines' using errcode='22023';end if;
 for item in select value from jsonb_array_elements(payload->'items') loop
  perform momo_core_private.check_payload(item,array['product_id','quantity','unit_cost']);perform momo_core_private.assert_ref('products',(item->>'product_id')::uuid,org);qty:=(item->>'quantity')::integer;cost:=(item->>'unit_cost')::numeric;
  if qty is null or qty not between 1 and 1000000 or cost<0 or cost>999999999999.99 or cost<>round(cost,2) then raise exception 'Invalid procurement quantities/cost' using errcode='22023';end if;
  if cost is not null and not public.has_permission('finance.view') then raise exception 'Procurement cost authority required' using errcode='42501';end if;
  if cost is null then unknown:=true;else total:=total+qty*cost;end if;
 end loop;
 insert into public.core_procurements(organization_id,warehouse_id,branch_id,supplier_name,total_amount,expected_on,created_by,updated_by)
 values(org,w.id,coalesce(nullif(payload->>'branch_id','')::uuid,w.branch_id),momo_core_private.required_text(payload->>'supplier_name',200),case when unknown then null else total end,nullif(payload->>'expected_on','')::date,auth.uid(),auth.uid()) returning * into r;
 insert into public.core_procurement_items(organization_id,procurement_id,product_id,quantity,unit_cost) select org,r.id,(value->>'product_id')::uuid,(value->>'quantity')::integer,(value->>'unit_cost')::numeric from jsonb_array_elements(payload->'items');
 perform momo_core_private.audit('core.procurement.create','procurement',r.id::text,jsonb_build_object('supplier_name',r.supplier_name));
 previous:=jsonb_build_object('id',r.id,'status',r.status,'version',r.version);perform momo_core_private.save_receipt('procurement.create',payload,org,previous);return previous;
end $$;
create function momo_core_private.procurement_action(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_core_private.inventory_actor('update');previous jsonb;r public.core_procurements;item jsonb;line public.core_procurement_items;qty integer;action_value text:=payload->>'action';result jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','procurement_id','version','action','items']);
 previous:=momo_core_private.receipt('procurement.action',payload,org);if previous is not null then return previous;end if;
 select * into r from public.core_procurements where id=(payload->>'procurement_id')::uuid and organization_id=org for update;
 if not found then raise exception 'Procurement unavailable' using errcode='P0002';end if;
 if momo_core_private.inventory_actor('update')<>org then raise exception 'Inventory authority changed' using errcode='42501';end if;
 if r.version is distinct from(payload->>'version')::integer then raise exception 'Procurement changed' using errcode='40001';end if;
 if r.status in('received','cancelled') then raise exception 'Procurement is final' using errcode='23514';end if;
 if action_value='cancel' then
  if exists(select 1 from public.core_procurement_items where procurement_id=r.id and received_quantity>0) then raise exception 'Received procurement cannot be cancelled' using errcode='23514';end if;
  update public.core_procurements set status='cancelled',version=version+1,updated_at=clock_timestamp(),updated_by=auth.uid() where id=r.id returning * into r;
 elsif action_value='receive' then
  if jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_array_length(payload->'items') not between 1 and 100 or(select count(*)<>count(distinct value->>'product_id') from jsonb_array_elements(payload->'items')) then raise exception 'Unique received items required' using errcode='22023';end if;
  for item in select value from jsonb_array_elements(payload->'items') order by value->>'product_id' loop
   perform momo_core_private.check_payload(item,array['product_id','quantity']);qty:=(item->>'quantity')::integer;
   select * into line from public.core_procurement_items where procurement_id=r.id and organization_id=org and product_id=(item->>'product_id')::uuid for update;
   if not found or qty is null or qty<1 or qty>line.quantity-line.received_quantity then raise exception 'Received quantity exceeds remaining procurement' using errcode='23514';end if;
   insert into public.inventory_balances(organization_id,warehouse_id,product_id,quantity) values(org,r.warehouse_id,line.product_id,0) on conflict do nothing;
   update public.inventory_balances set quantity=quantity+qty,updated_at=clock_timestamp() where warehouse_id=r.warehouse_id and product_id=line.product_id and organization_id=org;
   update public.core_procurement_items set received_quantity=received_quantity+qty where id=line.id;
   insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,created_by) values(org,r.warehouse_id,line.product_id,'income',qty,'procurement',r.id,auth.uid());
  end loop;
  update public.core_procurements set status=case when exists(select 1 from public.core_procurement_items where procurement_id=r.id and received_quantity<quantity) then 'partially_received' else 'received' end,version=version+1,updated_at=clock_timestamp(),updated_by=auth.uid() where id=r.id returning * into r;
 else raise exception 'Invalid procurement action' using errcode='22023';end if;
 result:=jsonb_build_object('id',r.id,'status',r.status,'version',r.version);perform momo_core_private.audit('core.procurement.'||action_value,'procurement',r.id::text,result);perform momo_core_private.save_receipt('procurement.action',payload,org,result);return result;
end $$;
create function momo_core_private.inventory_state(warehouse_id uuid default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_variable
declare org uuid:=momo_core_private.inventory_actor('read');cost_allowed boolean:=public.has_permission('finance.view');result jsonb;begin
 perform momo_core_private.assert_ref('warehouses',warehouse_id,org);
 with reserved as(select o.warehouse_id,i.product_id,sum(i.quantity)::integer quantity from public.orders o join public.order_items i on i.order_id=o.id and i.organization_id=o.organization_id where o.organization_id=org and o.inventory_reserved and not o.reservation_released and o.status in('new','preparing') and not o.is_demo group by o.warehouse_id,i.product_id),
 rows as(select b.*,p.name,p.sku,w.name warehouse_name,coalesce(r.quantity,0) reserved_quantity,b.quantity+coalesce(r.quantity,0) physical_quantity from public.inventory_balances b join public.products p on p.id=b.product_id and p.organization_id=org join public.warehouses w on w.id=b.warehouse_id and w.organization_id=org left join reserved r on r.product_id=b.product_id and r.warehouse_id=b.warehouse_id where b.organization_id=org and(warehouse_id is null or b.warehouse_id=warehouse_id))
 select jsonb_build_object('balances',coalesce((select jsonb_agg(to_jsonb(q) order by q.warehouse_name,q.name,q.product_id) from(select * from rows order by warehouse_name,name,product_id limit 500)q),'[]'::jsonb),'balance_count',(select count(*) from rows),'balance_limited',(select count(*)>500 from rows)) into result;
 return result||jsonb_build_object('procurements',coalesce((select jsonb_agg(q.obj order by q.created_at desc,q.id) from(select p.id,p.created_at,jsonb_build_object('id',p.id,'warehouse_id',p.warehouse_id,'warehouse_name',w.name,'branch_id',p.branch_id,'supplier_name',p.supplier_name,'status',p.status,'version',p.version,'expected_on',p.expected_on,'created_at',p.created_at,'total_amount',case when cost_allowed then p.total_amount else null end,'currency',p.currency,'items',(select coalesce(jsonb_agg(jsonb_build_object('product_id',i.product_id,'product_name',x.name,'quantity',i.quantity,'received_quantity',i.received_quantity,'unit_cost',case when cost_allowed then i.unit_cost else null end) order by x.name,i.id),'[]'::jsonb) from public.core_procurement_items i join public.products x on x.id=i.product_id and x.organization_id=org where i.procurement_id=p.id and i.organization_id=org))obj from public.core_procurements p join public.warehouses w on w.id=p.warehouse_id where p.organization_id=org and(warehouse_id is null or p.warehouse_id=warehouse_id) order by p.created_at desc,p.id limit 100)q),'[]'::jsonb),'cost_visible',cost_allowed);
end $$;

-- Extend the original atomic order routine; never trust client prices/cost.
do $$declare d text;needle text;begin
 select replace(definition,E'\r\n',E'\n') into d from momo_core_private.inventory_extension_baselines where signature='public.core_create_order(jsonb)';
 needle:='phone text; lead public.leads;';if position(needle in d)=0 then raise exception 'Order declaration predecessor requires review';end if;d:=replace(d,needle,'phone text; lead public.leads; line_id uuid;');
 needle:='''collect_amount'',''note'']';if position(needle in d)=0 then raise exception 'Order fields predecessor requires review';end if;d:=replace(d,needle,'''collect_amount'',''note'',''assignee_id'',''sales_channel'']');
 needle:='  perform momo_core_private.check_payload(payload,array[';if position(needle in d)=0 then raise exception 'Order live actor predecessor requires review';end if;d:=replace(d,needle,'  perform momo_employee_private.actor();'||chr(10)||needle);
 needle:='phone:=momo_core_private.phone(payload->>''phone'');';d:=replace(d,needle,'perform momo_core_private.assert_ref(''profiles'',nullif(payload->>''assignee_id'','''')::uuid,tenant);'||chr(10)||'if nullif(payload->>''assignee_id'','''') is not null and not exists(select 1 from public.profiles where id=(payload->>''assignee_id'')::uuid and organization_id=tenant and status=''active'') then raise exception ''Active assignee required'' using errcode=''22023'';end if;'||chr(10)||'if payload->>''sales_channel'' is not null and payload->>''sales_channel'' not in(''facebook'',''instagram'',''website'',''store'',''phone'',''other'') then raise exception ''Invalid sales channel'' using errcode=''22023'';end if;'||chr(10)||needle);
 needle:='collect_amount,note,created_by,updated_by)';if position(needle in d)=0 then raise exception 'Order insert predecessor requires review';end if;d:=replace(d,needle,'collect_amount,note,created_by,updated_by,assignee_id,sales_channel)');
 needle:='left(payload->>''note'',2000),auth.uid(),auth.uid()) returning * into row;';if position(needle in d)=0 then raise exception 'Order values predecessor requires review';end if;d:=replace(d,needle,'left(payload->>''note'',2000),auth.uid(),auth.uid(),nullif(payload->>''assignee_id'','''')::uuid,payload->>''sales_channel'') returning * into row;');
 needle:='insert into public.order_items(organization_id,order_id,product_id,quantity,unit_price) values(tenant,order_id,product.id,quantity,price);';if position(needle in d)=0 then raise exception 'Order line predecessor requires review';end if;
 d:=replace(d,needle,'insert into public.order_items(organization_id,order_id,product_id,quantity,unit_price) values(tenant,order_id,product.id,quantity,price) returning id into line_id;'||chr(10)||'insert into momo_core_private.order_line_costs(order_item_id,organization_id,unit_cost) values(line_id,tenant,nullif(product.cost_price,0));');
 execute d;
end $$;
create function public.core_inventory_transfer(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.inventory_transfer($1)$$;
create function public.core_inventory_stocktake(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.inventory_stocktake($1)$$;
create function public.core_save_procurement(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.save_procurement($1)$$;
create function public.core_procurement_action(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.procurement_action($1)$$;
create function public.core_inventory_state(warehouse_id uuid default null) returns jsonb language sql stable security invoker set search_path='' as $$select momo_core_private.inventory_state($1)$$;
revoke all on function momo_core_private.inventory_actor(text),momo_core_private.protect_order_line_cost() from public,anon,authenticated,service_role;
revoke all on function momo_core_private.inventory_transfer(jsonb),momo_core_private.inventory_stocktake(jsonb),momo_core_private.save_procurement(jsonb),momo_core_private.procurement_action(jsonb),momo_core_private.inventory_state(uuid),
 public.core_inventory_transfer(jsonb),public.core_inventory_stocktake(jsonb),public.core_save_procurement(jsonb),public.core_procurement_action(jsonb),public.core_inventory_state(uuid) from public,anon,authenticated,service_role;
grant execute on function momo_core_private.inventory_transfer(jsonb),momo_core_private.inventory_stocktake(jsonb),momo_core_private.save_procurement(jsonb),momo_core_private.procurement_action(jsonb),momo_core_private.inventory_state(uuid),
 public.core_inventory_transfer(jsonb),public.core_inventory_stocktake(jsonb),public.core_save_procurement(jsonb),public.core_procurement_action(jsonb),public.core_inventory_state(uuid) to authenticated;
notify pgrst,'reload schema';

grant usage on schema momo_core_private to authenticated;

create function momo_core_private.order_assignment_options() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 if not(public.has_permission('orders.create') or public.has_permission('orders.update')) then raise exception 'Order assignment options denied' using errcode='42501';end if;
 return jsonb_build_object('supported',true,'members',coalesce((select jsonb_agg(m order by m.name,m.id) from(select p.id,coalesce(nullif(trim(concat_ws(' ',p.last_name,p.first_name)),''),'Ажилтан') name from public.profiles p where p.organization_id=org and p.status='active' and not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=p.id and r.name='Meta App Reviewer') order by p.first_name,p.id limit 500)m),'[]'::jsonb),'sales_channels',jsonb_build_array('facebook','instagram','website','store','phone','other'));
end $$;
create function public.core_order_assignment_options() returns jsonb language sql stable security invoker set search_path='' as $$select momo_core_private.order_assignment_options()$$;
revoke all on function momo_core_private.order_assignment_options(),public.core_order_assignment_options() from public,anon,authenticated,service_role;
grant execute on function momo_core_private.order_assignment_options(),public.core_order_assignment_options() to authenticated;
notify pgrst,'reload schema';

