-- Regional workspace extends the existing leads/orders and allocates existing
-- cash income. No second cash ledger, payment transaction, Meta or SIS send.
create schema momo_regional_private;
revoke all on schema momo_regional_private from public,anon,authenticated,service_role;
alter table public.leads add column regional_reviewed_quote jsonb;
alter table public.leads add column regional_reviewed_at timestamptz;
alter table public.leads add column regional_reviewed_by uuid references public.profiles(id);
alter table public.leads add column regional_payment_verified_at timestamptz;
alter table public.leads add column regional_payment_verified_by uuid references public.profiles(id);
alter table public.orders add column regional_payment_entry_id uuid references public.finance_entries(id) on delete restrict;
alter table public.orders add column prepaid_amount numeric(14,2) not null default 0 check(prepaid_amount>=0);
create unique index regional_order_payment_once on public.orders(regional_payment_entry_id) where regional_payment_entry_id is not null;
create table momo_regional_private.payment_allocations(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 lead_id uuid not null references public.leads(id),finance_entry_id uuid not null unique references public.finance_entries(id),
 quote jsonb not null,quote_sha256 text not null,amount numeric(14,2) not null check(amount>0),
 payment_reference text not null,verification_note text not null,verified_by uuid not null references public.profiles(id),
 verified_at timestamptz not null default clock_timestamp(),active boolean not null default true,
 order_id uuid unique references public.orders(id),released_at timestamptz,released_by uuid references public.profiles(id),release_reason text
);
create unique index regional_lead_active_payment on momo_regional_private.payment_allocations(lead_id) where active;
create table momo_regional_private.baselines(signature text primary key,definition text not null);
alter table momo_regional_private.payment_allocations enable row level security;
alter table momo_regional_private.baselines enable row level security;
revoke all on all tables in schema momo_regional_private from public,anon,authenticated,service_role;
insert into public.permissions(code,module,description) values
 ('regional.read','regional','Орон нутгийн захиалгын хүсэлт харах'),
 ('regional.manage','regional','Орон нутгийн хүсэлт удирдах, баталгаатай төлбөртэйг захиалга болгох'),
 ('regional.payments.verify','regional','Санхүүгийн бодит орлогоор орон нутгийн төлбөр баталгаажуулах') on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_code)
 select r.id,p.code from public.roles r cross join public.permissions p where r.is_core_admin and r.is_active and r.hierarchy_level=4 and p.code in('regional.read','regional.manage','regional.payments.verify') on conflict do nothing;
insert into public.role_permissions(role_id,permission_code)
 select r.id,'regional.read' from public.roles r where r.is_active and r.hierarchy_level=3 on conflict do nothing;

create function momo_regional_private.actor(permission text) returns uuid language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();begin
 if not public.has_permission(permission) then raise exception 'Sales workspace permission denied' using errcode='42501';end if;return(a->>'organization_id')::uuid;
end $$;
create function momo_regional_private.lead_status(l public.leads) returns text language sql immutable set search_path='' as $$
 select case when l.converted_order_id is not null then 'converted' when l.status in('cancelled','dropped') then 'cancelled' when l.calling then 'calling' when l.status in('no_answer','unreachable') then 'no_answer' when l.status in('call_back','follow_up') then 'call_back' else 'new' end
$$;
create function momo_regional_private.business_key(l public.leads) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('lead_id',l.id,'customer_name',l.customer_name,'phone',l.phone_normalized,'product_id',l.product_id,
 'quantity',l.order_intent->'quantity','address',l.order_intent->>'address','page_id',l.facebook_page_id,'assignee_id',l.assigned_operator_id,'sales_channel',l.sales_channel)
$$;
create function momo_regional_private.current_quote(l public.leads) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q jsonb:=l.regional_reviewed_quote;p public.products;qty integer;price numeric;begin
 if q is null or q->'business_key' is distinct from momo_regional_private.business_key(l) then raise exception 'Lead details require employee review' using errcode='23514';end if;
 select * into p from public.products where id=l.product_id and organization_id=l.organization_id and is_active;
 if not found or nullif(l.order_intent->>'address','') is null or l.assigned_operator_id is null or l.phone_normalized !~ '^[0-9]{8}$' then raise exception 'Complete product contact address assignment required' using errcode='23514';end if;
 qty:=(l.order_intent->>'quantity')::integer;price:=case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end;
 if qty not between 1 and 100000 or (q->>'unit_price')::numeric is distinct from price or (q->>'quantity')::integer is distinct from qty or (q->>'product_total')::numeric is distinct from price*qty or (q->>'total')::numeric is distinct from price*qty+(q->>'delivery_fee')::numeric then raise exception 'Product price changed; review payment amount again' using errcode='23514';end if;
 if not exists(select 1 from public.warehouses where id=(q->>'warehouse_id')::uuid and organization_id=l.organization_id and is_active) or not exists(select 1 from public.profiles where id=l.assigned_operator_id and organization_id=l.organization_id and status='active') then raise exception 'Responsible employee or warehouse unavailable' using errcode='23514';end if;
 return q;
end $$;
create function momo_regional_private.allocation_valid(a momo_regional_private.payment_allocations) returns boolean language sql stable security definer set search_path='' as $$
 select a.active and exists(select 1 from public.finance_entries f where f.id=a.finance_entry_id and f.organization_id=a.organization_id and f.entry_type='income' and not f.is_demo and f.reversal_of is null and f.order_id is null and f.procurement_id is null and f.amount=a.amount and not exists(select 1 from public.finance_entries z where z.reversal_of=f.id))
$$;
create function momo_regional_private.capture_source() returns trigger language plpgsql security definer set search_path='' as $$
declare p public.products;begin
 if new.product_id is not null and not(new.source_snapshot?'product_at_capture') then
  select * into p from public.products where id=new.product_id and organization_id=new.organization_id;
  if found then new.source_snapshot:=new.source_snapshot||jsonb_build_object('product_at_capture',jsonb_build_object('id',p.id,'sku',p.sku,'name',p.name,'image_url',p.image_url,'sale_price',case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end,'captured_at',clock_timestamp()));end if;
 end if;return new;
end $$;
create trigger regional_lead_source before insert or update of product_id on public.leads for each row execute function momo_regional_private.capture_source();
create function momo_regional_private.regional_address(address text) returns boolean language sql immutable set search_path='' as $$
 with normalized as(select translate(coalesce(address,''),'АБВГДЕЁЖЗИЙКЛМНОӨПРСТУҮФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмноөпрстуүфхцчшщъыьэюя') value)
 select value ~ '(аймаг|сум|дархан|эрдэнэт|архангай|баян[- ]?өлгий|баянхонгор|булган|говь[- ]?алтай|говьсүмбэр|дархан[- ]?уул|дорноговь|дорнод|дундговь|завхан|орхон|өвөрхангай|өмнөговь|сүхбаатар|сэлэнгэ|төв|увс|ховд|хөвсгөл|хэнтий)' and value !~ '(^|[[:space:],])(уб|улаанбаатар|бзд|бгд|сбд|худ|схд|чд|нд|бнд|бхд)([[:space:],.-]|$)' from normalized
$$;
-- Regional requests stay out of SIS preparation. Their verified canonical
-- orders can be prepared without freezing a second copy of the same sale.
create function momo_regional_private.guard_lead_readiness() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='converted' and new.converted_order_id is null and(tg_op='INSERT' or old.status<>'converted') then raise exception 'Converted status requires the actual canonical order' using errcode='23514';end if;
 if new.regional_required then
  if new.sis_ready_at is not null and(tg_op='INSERT' or old.sis_ready_at is null) then raise exception 'Prepare the verified regional order instead of the regional request' using errcode='23514';end if;
  new.sis_ready_at:=null;new.sis_ready_by:=null;
 end if;return new;
end $$;
create trigger regional_lead_readiness before insert or update on public.leads for each row execute function momo_regional_private.guard_lead_readiness();
update public.leads set sis_ready_at=null,sis_ready_by=null where regional_required and sis_ready_at is not null;
create function momo_regional_private.guard_order() returns trigger language plpgsql security definer set search_path='' as $$
declare l public.leads;a momo_regional_private.payment_allocations;q jsonb;org uuid;begin
 if new.lead_id is not null then select * into l from public.leads where id=new.lead_id and organization_id=new.organization_id for update;end if;
 if not coalesce(l.regional_required,false) and not momo_regional_private.regional_address(new.delivery_address) then return new;end if;
 if l.id is null or not l.regional_required then raise exception 'Regional purchase requires an existing regional lead first' using errcode='23514';end if;
 org:=momo_regional_private.actor('regional.manage');
 if org<>new.organization_id or not momo_order_workflow_private.record_allowed(l.assigned_operator_id,l.created_by,l.department) then raise exception 'Regional lead outside assigned team' using errcode='42501';end if;
 if l.converted_order_id is not null or l.regional_status<>'payment_verified' then raise exception 'Human verified real payment required before regional order creation' using errcode='23514';end if;
 select * into a from momo_regional_private.payment_allocations where lead_id=l.id and organization_id=org and active for update;
 if not found then raise exception 'Verified ledger payment allocation required' using errcode='23514';end if;
 perform 1 from public.finance_entries where id=a.finance_entry_id for update;
 q:=momo_regional_private.current_quote(l);
 if not momo_regional_private.allocation_valid(a) or a.quote is distinct from q or new.product_total is distinct from(q->>'product_total')::numeric or new.phone_normalized is distinct from l.phone_normalized or new.delivery_address is distinct from l.order_intent->>'address' then raise exception 'Regional payment or order details changed' using errcode='23514';end if;
 new.delivery_fee:=(q->>'delivery_fee')::numeric;new.collect_amount:=0;new.prepaid_amount:=a.amount;new.regional_payment_entry_id:=a.finance_entry_id;
 new.assignee_id:=l.assigned_operator_id;new.department:=l.department;new.sales_channel:=coalesce(l.sales_channel,'phone');
 new.facebook_page_id:=l.facebook_page_id;new.origin:=l.origin;new.sales_cycle_id:=l.sales_cycle_id;new.source_conversation_id:=l.source_conversation_id;new.source_post_id:=l.source_post_id;new.source_snapshot:=l.source_snapshot;
 new.confirmed_at:=clock_timestamp();new.confirmed_by:=auth.uid();return new;
end $$;
create trigger regional_order_payment_gate before insert on public.orders for each row execute function momo_regional_private.guard_order();
create function momo_regional_private.order_link() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.regional_payment_entry_id is not null then
  update momo_regional_private.payment_allocations set order_id=new.id where lead_id=new.lead_id and finance_entry_id=new.regional_payment_entry_id and active and order_id is null;
  if not found then raise exception 'Regional payment is already linked' using errcode='23505';end if;
  update public.leads set status='converted',calling=false,regional_status='converted',converted_order_id=new.id,updated_by=auth.uid() where id=new.lead_id and organization_id=new.organization_id;
 end if;return new;
end $$;
create trigger regional_order_link after insert on public.orders for each row execute function momo_regional_private.order_link();
create function momo_regional_private.guard_paid_lines() returns trigger language plpgsql security definer set search_path='' as $$
declare oid uuid;o public.orders;a momo_regional_private.payment_allocations;begin
 if tg_table_name='orders' then oid:=coalesce(new.id,old.id);else oid:=coalesce(new.order_id,old.order_id);end if;
 select * into o from public.orders where id=oid;if o.regional_payment_entry_id is null then return null;end if;
 select * into a from momo_regional_private.payment_allocations where order_id=o.id and finance_entry_id=o.regional_payment_entry_id;
 if a.id is null or o.collect_amount<>0 or o.product_total+o.delivery_fee<>a.amount or (select count(*) from public.order_items where order_id=o.id)<>1 or not exists(select 1 from public.order_items i where i.order_id=o.id and i.product_id=(a.quote->>'product_id')::uuid and i.quantity=(a.quote->>'quantity')::integer and i.unit_price=(a.quote->>'unit_price')::numeric) then raise exception 'Prepaid regional order must retain verified goods and amount' using errcode='23514';end if;
 return null;
end $$;
create constraint trigger regional_paid_order_consistent after insert or update on public.orders deferrable initially deferred for each row execute function momo_regional_private.guard_paid_lines();
create constraint trigger regional_paid_items_consistent after insert or update or delete on public.order_items deferrable initially deferred for each row execute function momo_regional_private.guard_paid_lines();

create function momo_regional_private.workspace(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare regional boolean:=coalesce(payload->>'mode','leads')='regional';org uuid;term text:=coalesce(payload->>'search','');state text:=coalesce(payload->>'status','');page integer:=coalesce((payload->>'page')::integer,1);size integer:=coalesce((payload->>'page_size')::integer,25);rows_value jsonb;total integer;begin
 org:=momo_regional_private.actor(case when regional then 'regional.read' else 'leads.read' end);perform momo_core_private.check_payload(payload,array['mode','search','status','page','page_size']);
 if page<1 or size not between 1 and 100 or length(term)>200 or coalesce(payload->>'mode','leads') not in('leads','regional') or (state<>'' and case when regional then state not in('new','incomplete','payment_pending','payment_review','payment_verified','converted','cancelled') else state not in('new','calling','no_answer','call_back','converted','cancelled') end) then raise exception 'Invalid sales workspace filter' using errcode='22023';end if;
 with visible as(select l.* from public.leads l where l.organization_id=org and not l.is_demo and(not regional or l.regional_required) and momo_order_workflow_private.record_allowed(l.assigned_operator_id,l.created_by,l.department)
 and(state='' or case when regional then l.regional_status else momo_regional_private.lead_status(l) end=state)
 and(term='' or position(lower(term) in lower(concat_ws(' ',l.customer_name,l.phone_normalized,l.comment)))>0))
 select count(*) into total from visible;
 select coalesce(jsonb_agg(v order by created_at desc,id),'[]') into rows_value from(
  select l.id,l.created_at,to_jsonb(l)||jsonb_build_object('ui_status',momo_regional_private.lead_status(l),'page_name',f.name,'external_page_id',f.external_page_id,'employee_name',trim(concat_ws(' ',e.last_name,e.first_name)),
   'product',case when p.id is null then null else jsonb_build_object('id',p.id,'name',p.name,'sku',p.sku,'image_url',p.image_url,'sale_price',case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end) end,
   'payment_valid',coalesce((select momo_regional_private.allocation_valid(a) from momo_regional_private.payment_allocations a where a.lead_id=l.id and a.active),false))v
  from public.leads l left join public.facebook_pages f on f.id=l.facebook_page_id and f.organization_id=org left join public.profiles e on e.id=l.assigned_operator_id and e.organization_id=org left join public.products p on p.id=l.product_id and p.organization_id=org
  where l.organization_id=org and not l.is_demo and(not regional or l.regional_required) and momo_order_workflow_private.record_allowed(l.assigned_operator_id,l.created_by,l.department)
   and(state='' or case when regional then l.regional_status else momo_regional_private.lead_status(l) end=state)
   and(term='' or position(lower(term) in lower(concat_ws(' ',l.customer_name,l.phone_normalized,l.comment)))>0)
  order by l.created_at desc,l.id limit size offset(page-1)*size)x;
 return jsonb_build_object('rows',rows_value,'total',total,'page',page,'page_size',size,'mode',case when regional then 'regional' else 'leads' end,'can_manage',public.has_permission(case when regional then 'regional.manage' else 'leads.update' end),'can_verify',public.has_permission('regional.payments.verify'));
end $$;
create function momo_regional_private.update_lead(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;l public.leads;previous jsonb;p public.products;employee public.profiles;w public.warehouses;intent jsonb;qty integer;fee numeric;price numeric;state text:=payload->>'status';rs text:=payload->>'regional_status';target_status public.lead_status;quote jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','status','note','assignee_id','product_id','quantity','address','locality','sales_channel','regional_required','regional_status','warehouse_id','delivery_fee']);
 previous:=momo_core_private.receipt('sales.lead.update',payload,org);if previous is not null then return previous;end if;
 select * into l from public.leads where id=(payload->>'id')::uuid and organization_id=org and not is_demo and momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department) for update;
 if not found then raise exception 'Lead unavailable' using errcode='P0002';end if;
 if not public.has_permission(case when l.regional_required or coalesce((payload->>'regional_required')::boolean,false) then 'regional.manage' else 'leads.update' end) then raise exception 'Lead management permission denied' using errcode='42501';end if;
 if l.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Lead changed; reload' using errcode='40001';end if;
 if l.converted_order_id is not null then raise exception 'Converted lead is retained; edit its order instead' using errcode='23514';end if;
 if exists(select 1 from momo_regional_private.payment_allocations where lead_id=l.id and active) then raise exception 'Verified payment must be released before changing the request' using errcode='23514';end if;
 if state is not null and state not in('new','calling','no_answer','call_back','cancelled') then raise exception 'Conversion requires an actual order' using errcode='22023';end if;
 if rs is not null and rs not in('new','incomplete','payment_pending','payment_review','cancelled') then raise exception 'Payment verification and conversion use separate actions' using errcode='22023';end if;
 select * into employee from public.profiles where id=coalesce(nullif(payload->>'assignee_id','')::uuid,l.assigned_operator_id) and organization_id=org and status='active';
 if employee.id is null or not momo_order_workflow_private.assignment_allowed(employee.id) then raise exception 'Active employee within assigned team required' using errcode='42501';end if;
 intent:=l.order_intent;
 if payload?'product_id' then l.product_id:=nullif(payload->>'product_id','')::uuid;end if;
 perform momo_core_private.assert_ref('products',l.product_id,org);if l.product_id is not null then select * into p from public.products where id=l.product_id and organization_id=org and is_active;if not found then raise exception 'Active product required' using errcode='23514';end if;end if;
 if payload?'quantity' then if jsonb_typeof(payload->'quantity') is distinct from 'number' or (payload->>'quantity') !~ '^[0-9]+$' or(payload->>'quantity')::integer not between 1 and 100000 then raise exception 'Valid product quantity required' using errcode='22023';end if;intent:=intent||jsonb_build_object('quantity',(payload->>'quantity')::integer);end if;
 if payload?'address' then intent:=intent||jsonb_build_object('address',left(trim(payload->>'address'),2000));end if;
 if payload?'locality' then if payload->>'locality' not in('urban','regional','unknown') then raise exception 'Explicit locality required' using errcode='22023';end if;intent:=intent||jsonb_build_object('locality',payload->>'locality');end if;
 intent:=intent||jsonb_build_object('productId',l.product_id,'phone',l.phone_normalized);
 if payload?'sales_channel' and payload->>'sales_channel' not in('facebook','instagram','website','store','phone','other') then raise exception 'Sales channel required' using errcode='22023';end if;
 l.sales_channel:=coalesce(payload->>'sales_channel',l.sales_channel,'phone');l.assigned_operator_id:=employee.id;l.department:=nullif(trim(employee.department),'');l.order_intent:=intent;
 l.regional_required:=l.regional_required or coalesce((payload->>'regional_required')::boolean,false) or coalesce(intent->>'locality'='regional',false) or momo_regional_private.regional_address(intent->>'address');
 if l.regional_required and not public.has_permission('regional.manage') then raise exception 'Regional management required' using errcode='42501';end if;
 quote:=null;
 if l.regional_required then
  if payload?'delivery_fee' then fee:=(payload->>'delivery_fee')::numeric;else fee:=(l.regional_reviewed_quote->>'delivery_fee')::numeric;end if;
  if fee is not null and(fee<0 or fee>=1e12 or fee<>round(fee,2)) then raise exception 'Explicit delivery fee required' using errcode='22023';end if;
  select * into w from public.warehouses where id=coalesce(nullif(payload->>'warehouse_id','')::uuid,(l.regional_reviewed_quote->>'warehouse_id')::uuid) and organization_id=org and is_active;
  qty:=case when coalesce(intent->>'quantity','') ~ '^[0-9]{1,6}$' then(intent->>'quantity')::integer else null end;
  if p.id is null or qty is null or nullif(intent->>'address','') is null or fee is null or w.id is null then l.regional_status:='incomplete';
  else
   price:=case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end;
   quote:=jsonb_build_object('business_key',momo_regional_private.business_key(l),'product_id',p.id,'sku',p.sku,'name',p.name,'image_url',p.image_url,'quantity',qty,'unit_price',price,'product_total',price*qty,'delivery_fee',fee,'total',price*qty+fee,'warehouse_id',w.id,'branch_id',w.branch_id);
   l.regional_status:=coalesce(rs,case when l.regional_status in('payment_pending','payment_review') then l.regional_status else 'payment_pending' end);
  end if;
 end if;
 if state='cancelled' or rs='cancelled' then l.regional_status:=case when l.regional_required then 'cancelled' else l.regional_status end;end if;
 target_status:=case when rs='cancelled' then 'cancelled' else case coalesce(state,momo_regional_private.lead_status(l)) when 'calling' then 'new' when 'no_answer' then 'no_answer' when 'call_back' then 'call_back' when 'cancelled' then 'cancelled' else 'new' end end;
 update public.leads set product_id=l.product_id,assigned_operator_id=l.assigned_operator_id,department=l.department,sales_channel=l.sales_channel,order_intent=intent,regional_required=l.regional_required,regional_status=l.regional_status,regional_reviewed_quote=quote,
 regional_reviewed_at=case when quote is not null then clock_timestamp() else null end,regional_reviewed_by=case when quote is not null then auth.uid() else null end,
 status=target_status,calling=coalesce(state='calling',calling),calling_started_at=case when state='calling' then clock_timestamp() when state is not null then null else calling_started_at end,
 comment=case when payload?'note' then left(payload->>'note',2000) else comment end,sis_ready_at=null,sis_ready_by=null,updated_by=auth.uid() where id=l.id returning * into l;
 perform momo_core_private.audit('sales.lead.update','lead',l.id::text,jsonb_build_object('status',l.status,'regional_status',l.regional_status,'assignee_id',l.assigned_operator_id,'note',l.comment));previous:=to_jsonb(l);perform momo_core_private.save_receipt('sales.lead.update',payload,org,previous);return previous;
end $$;
create function momo_regional_private.verify(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_regional_private.actor('regional.payments.verify');l public.leads;f public.finance_entries;a momo_regional_private.payment_allocations;q jsonb;previous jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','finance_entry_id','payment_reference','verification_note','bank_evidence_checked']);
 previous:=momo_core_private.receipt('sales.payment.verify',payload,org);if previous is not null then return previous;end if;
 select * into l from public.leads where id=(payload->>'id')::uuid and organization_id=org and regional_required and not is_demo and momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department) for update;
 if not found then raise exception 'Regional lead unavailable' using errcode='P0002';end if;
 if l.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Regional request changed' using errcode='40001';end if;
 if l.converted_order_id is not null or l.regional_status in('cancelled','converted') or payload->'bank_evidence_checked' is distinct from 'true'::jsonb then raise exception 'Real bank/ledger evidence must be checked by an authorized employee' using errcode='23514';end if;
 q:=momo_regional_private.current_quote(l);
 select * into f from public.finance_entries where id=(payload->>'finance_entry_id')::uuid and organization_id=org for update;
 if not found or f.entry_type<>'income' or f.is_demo or f.reversal_of is not null or f.order_id is not null or f.procurement_id is not null or f.amount is distinct from(q->>'total')::numeric or exists(select 1 from public.finance_entries where reversal_of=f.id) or exists(select 1 from momo_regional_private.payment_allocations where finance_entry_id=f.id) then raise exception 'Unused real income matching the exact order total is required' using errcode='23514';end if;
 if exists(select 1 from momo_regional_private.payment_allocations where lead_id=l.id and active) then raise exception 'Lead already has a verified payment' using errcode='23505';end if;
 insert into momo_regional_private.payment_allocations(organization_id,lead_id,finance_entry_id,quote,quote_sha256,amount,payment_reference,verification_note,verified_by)
 values(org,l.id,f.id,q,encode(sha256(convert_to(q::text,'UTF8')),'hex'),f.amount,momo_core_private.required_text(payload->>'payment_reference',200),momo_core_private.required_text(payload->>'verification_note',1000),auth.uid()) returning * into a;
 update public.leads set regional_status='payment_verified',regional_payment_verified_at=a.verified_at,regional_payment_verified_by=auth.uid(),updated_by=auth.uid() where id=l.id returning * into l;
 perform momo_core_private.audit('sales.payment.verified','lead',l.id::text,jsonb_build_object('finance_entry_id',f.id,'amount',f.amount,'allocation_id',a.id));previous:=jsonb_build_object('id',l.id,'updated_at',l.updated_at,'regional_status',l.regional_status,'finance_entry_id',f.id,'amount',f.amount);perform momo_core_private.save_receipt('sales.payment.verify',payload,org,previous);return previous;
end $$;
create function momo_regional_private.release_payment(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_regional_private.actor('regional.payments.verify');l public.leads;previous jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','reason']);previous:=momo_core_private.receipt('sales.payment.release',payload,org);if previous is not null then return previous;end if;
 select * into l from public.leads where id=(payload->>'id')::uuid and organization_id=org and regional_required and momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department) for update;
 if not found then raise exception 'Regional lead unavailable' using errcode='P0002';end if;
 if l.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Regional request changed' using errcode='40001';end if;
 if l.converted_order_id is not null then raise exception 'Consumed payment remains linked to its order' using errcode='23514';end if;
 update momo_regional_private.payment_allocations set active=false,released_at=clock_timestamp(),released_by=auth.uid(),release_reason=momo_core_private.required_text(payload->>'reason',1000) where lead_id=l.id and active and order_id is null;
 update public.leads set regional_status='payment_review',regional_payment_verified_at=null,regional_payment_verified_by=null,updated_by=auth.uid() where id=l.id returning * into l;
 previous:=jsonb_build_object('id',l.id,'updated_at',l.updated_at,'regional_status',l.regional_status,'cash_mutated',false);perform momo_core_private.audit('sales.payment.released','lead',l.id::text,previous);perform momo_core_private.save_receipt('sales.payment.release',payload,org,previous);return previous;
end $$;
create function momo_regional_private.convert(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_regional_private.actor('regional.manage');l public.leads;q jsonb;previous jsonb;result jsonb;begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at']);previous:=momo_core_private.receipt('sales.regional.convert',payload,org);if previous is not null then return previous;end if;
 select * into l from public.leads where id=(payload->>'id')::uuid and organization_id=org and regional_required and not is_demo and momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department) for update;
 if not found then raise exception 'Regional lead unavailable' using errcode='P0002';end if;
 if l.converted_order_id is not null then return jsonb_build_object('order_id',l.converted_order_id,'replayed',true);end if;
 if l.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Regional request changed' using errcode='40001';end if;
 q:=momo_regional_private.current_quote(l);
 result:=public.core_create_order(jsonb_build_object('request_id',(payload->>'request_id')::uuid,'lead_id',l.id,'customer_name',l.customer_name,'phone',l.phone_normalized,'delivery_address',l.order_intent->>'address','facebook_page_id',l.facebook_page_id,'warehouse_id',(q->>'warehouse_id')::uuid,'branch_id',(q->>'branch_id')::uuid,'assignee_id',l.assigned_operator_id,'sales_channel',coalesce(l.sales_channel,'phone'),'collect_amount',0,'note',l.comment,'items',jsonb_build_array(jsonb_build_object('product_id',l.product_id,'quantity',(q->>'quantity')::integer))));
 previous:=jsonb_build_object('order_id',result->'id','lead_id',l.id,'prepaid_amount',result->'prepaid_amount','delivery_fee',result->'delivery_fee','collect_amount',0,'replayed',false);perform momo_core_private.save_receipt('sales.regional.convert',payload,org,previous);return previous;
end $$;
create function momo_regional_private.options() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 if not(public.has_permission('leads.read') or public.has_permission('regional.read')) then raise exception 'Sales options denied' using errcode='42501';end if;
 return jsonb_build_object('members',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',trim(concat_ws(' ',p.last_name,p.first_name)),'department',p.department) order by p.first_name,p.id) from public.profiles p where p.organization_id=org and p.status='active' and momo_order_workflow_private.assignment_allowed(p.id)),'[]'),
 'products',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'sku',p.sku,'image_url',p.image_url,'sale_price',case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end) order by p.name,p.id) from(select * from public.products where organization_id=org and is_active order by name,id limit 2000)p),'[]'),
 'warehouses',coalesce((select jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'branch_id',w.branch_id) order by w.name,w.id) from public.warehouses w where w.organization_id=org and w.is_active),'[]'),
 'pages',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'delivery_fee_regional',s.delivery_fee_regional) order by p.name,p.id) from public.facebook_pages p left join momo_sales_private.page_policies s on s.page_id=p.id where p.organization_id=org and p.is_active and p.external_page_id is distinct from '574979225690328'),'[]'));
end $$;
create function momo_regional_private.payment_candidates(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_regional_private.actor('regional.payments.verify');l public.leads;q jsonb;begin
 perform momo_core_private.check_payload(payload,array['id','expected_updated_at']);
 select * into l from public.leads where id=(payload->>'id')::uuid and organization_id=org and regional_required and not is_demo and momo_order_workflow_private.record_allowed(assigned_operator_id,created_by,department);
 if not found then raise exception 'Regional lead unavailable' using errcode='P0002';end if;
 if l.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Regional request changed' using errcode='40001';end if;
 q:=momo_regional_private.current_quote(l);
 return jsonb_build_object('amount',q->'total','entries',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'amount',f.amount,'occurred_at',f.occurred_at,'description',f.description) order by f.occurred_at desc,f.id) from(select * from public.finance_entries f where f.organization_id=org and f.entry_type='income' and not f.is_demo and f.order_id is null and f.procurement_id is null and f.reversal_of is null and f.amount=(q->>'total')::numeric and not exists(select 1 from public.finance_entries z where z.reversal_of=f.id) and not exists(select 1 from momo_regional_private.payment_allocations a where a.finance_entry_id=f.id) order by f.occurred_at desc,f.id limit 50)f),'[]'));
end $$;
create function public.core_sales_workspace(payload jsonb) returns jsonb language sql stable security invoker set search_path='' as $$select momo_regional_private.workspace(payload)$$;
create function public.core_sales_workspace_options() returns jsonb language sql stable security invoker set search_path='' as $$select momo_regional_private.options()$$;
create function public.core_regional_payment_candidates(payload jsonb) returns jsonb language sql stable security invoker set search_path='' as $$select momo_regional_private.payment_candidates(payload)$$;
create function public.core_sales_update_lead(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_regional_private.update_lead(payload)$$;
create function public.core_regional_verify_payment(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_regional_private.verify(payload)$$;
create function public.core_regional_release_payment(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_regional_private.release_payment(payload)$$;
create function public.core_regional_convert(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_regional_private.convert(payload)$$;
revoke all on all functions in schema momo_regional_private from public,anon,authenticated,service_role;
revoke all on function public.core_sales_workspace(jsonb),public.core_sales_workspace_options(),public.core_regional_payment_candidates(jsonb),public.core_sales_update_lead(jsonb),public.core_regional_verify_payment(jsonb),public.core_regional_release_payment(jsonb),public.core_regional_convert(jsonb) from public,anon,authenticated,service_role;
grant usage on schema momo_regional_private to authenticated;
grant execute on function momo_regional_private.workspace(jsonb),momo_regional_private.options(),momo_regional_private.payment_candidates(jsonb),momo_regional_private.update_lead(jsonb),momo_regional_private.verify(jsonb),momo_regional_private.release_payment(jsonb),momo_regional_private.convert(jsonb),public.core_sales_workspace(jsonb),public.core_sales_workspace_options(),public.core_regional_payment_candidates(jsonb),public.core_sales_update_lead(jsonb),public.core_regional_verify_payment(jsonb),public.core_regional_release_payment(jsonb),public.core_regional_convert(jsonb) to authenticated;
notify pgrst,'reload schema';
