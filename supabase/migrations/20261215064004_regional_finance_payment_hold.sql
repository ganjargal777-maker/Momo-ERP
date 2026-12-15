-- Existing cash stays append-only. Link verified receipts to canonical orders,
-- count their reversals once, and hold unpaid regional dispatch at the tables.
insert into momo_regional_private.baselines(signature,definition)
 select s,pg_get_functiondef(s::regprocedure) from unnest(array[
 'momo_finance_private.order_paid(uuid,uuid)','momo_finance_private.summary(jsonb)',
 'momo_finance_private.record(jsonb)','momo_order_workflow_private.detail(uuid)'])s;
alter table public.orders add column regional_payment_hold_at timestamptz;
alter table public.orders add column regional_payment_hold_reason text;
create table momo_regional_private.order_payment_recoveries(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 order_id uuid not null references public.orders(id),finance_entry_id uuid not null unique references public.finance_entries(id),
 amount numeric(14,2) not null check(amount>0),payment_reference text not null,verification_note text not null,
 verified_by uuid not null references public.profiles(id),verified_at timestamptz not null default clock_timestamp()
);
alter table momo_regional_private.order_payment_recoveries enable row level security;
revoke all on momo_regional_private.order_payment_recoveries from public,anon,authenticated,service_role;
create or replace function momo_finance_private.order_paid(org uuid,target uuid) returns numeric language sql stable security definer set search_path='' as $$
 select coalesce(sum(case f.entry_type when 'income' then f.amount else -f.amount end),0)
 from public.finance_entries f where f.organization_id=org and not f.is_demo and(
 (f.order_id=target and(f.entry_type='income' and(f.category='order_collection' or f.payment_id is null) or f.entry_type='expense' and f.category='order_collection'))
 or exists(select 1 from public.finance_entries original where original.id=f.reversal_of and original.organization_id=org and original.order_id=target and not original.is_demo and original.entry_type='income' and(original.category='order_collection' or original.payment_id is null))
 or exists(select 1 from momo_regional_private.payment_allocations a where a.organization_id=org and a.order_id=target and(f.id=a.finance_entry_id or f.reversal_of=a.finance_entry_id))
 or exists(select 1 from momo_regional_private.order_payment_recoveries a where a.organization_id=org and a.order_id=target and(f.id=a.finance_entry_id or f.reversal_of=a.finance_entry_id)))
$$;
-- Validate known predecessor text before adapting the established finance APIs.
do $$declare d text;begin
 select definition into d from momo_regional_private.baselines where signature='momo_finance_private.summary(jsonb)';
 if position('o.collect_amount-momo_finance_private.order_paid(org,o.id)' in d)=0 or position('o.status=''cancelled''' in d)=0 then raise exception 'Finance summary predecessor requires review';end if;
 d:=replace(d,'o.collect_amount-momo_finance_private.order_paid(org,o.id)','(o.prepaid_amount+o.collect_amount)-momo_finance_private.order_paid(org,o.id)');
 d:=replace(d,'o.status in(''new'',''preparing'',''in_transit'')','o.status::text in(''new'',''preparing'',''in_transit'',''postponed'')');
 d:=replace(d,'o.status=''cancelled''','o.status::text in(''cancelled'',''returned'')');
 d:=replace(d,'o.status<>''cancelled''','o.status::text not in(''cancelled'',''returned'')');
 d:=replace(d,'o.status,o.collect_amount,','o.status,o.collect_amount,o.prepaid_amount,(o.prepaid_amount+o.collect_amount)obligation,o.regional_payment_hold_at,');execute d;
 select definition into d from momo_regional_private.baselines where signature='momo_finance_private.record(jsonb)';
 if position('ord.collect_amount-momo_finance_private.order_paid(org,target_order)' in d)=0 then raise exception 'Finance record predecessor requires review';end if;
 d:=replace(d,'ord.collect_amount-momo_finance_private.order_paid(org,target_order)','(ord.prepaid_amount+ord.collect_amount)-momo_finance_private.order_paid(org,target_order)');
 d:=replace(d,'ord.status=''cancelled''','ord.status::text in(''cancelled'',''returned'')');execute d;
end $$;
create function momo_regional_private.order_payment_valid(org uuid,target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select o.regional_payment_entry_id is null or(
 momo_finance_private.order_paid(org,o.id)>=o.prepaid_amount+o.collect_amount and(
 exists(select 1 from momo_regional_private.payment_allocations a where a.organization_id=org and a.order_id=o.id and a.finance_entry_id=o.regional_payment_entry_id and momo_regional_private.allocation_valid(a))
 or exists(select 1 from momo_regional_private.order_payment_recoveries a join public.finance_entries f on f.id=a.finance_entry_id and f.organization_id=a.organization_id
 where a.organization_id=org and a.order_id=o.id and a.amount=o.prepaid_amount+o.collect_amount and f.entry_type='income' and not f.is_demo and f.reversal_of is null and f.procurement_id is null and(f.order_id is null or f.order_id=o.id) and f.amount=a.amount and not exists(select 1 from public.finance_entries z where z.reversal_of=f.id))))
 from public.orders o where o.organization_id=org and o.id=target and not o.is_demo
$$;
create function momo_regional_private.guard_payment_reuse() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='payment_allocations' then
  if exists(select 1 from momo_regional_private.order_payment_recoveries where finance_entry_id=new.finance_entry_id) then raise exception 'Receipt already allocated to an order' using errcode='23505';end if;
 else
  if exists(select 1 from momo_regional_private.payment_allocations where finance_entry_id=new.finance_entry_id) then raise exception 'Receipt already allocated to a request' using errcode='23505';end if;
 end if;return new;
end $$;
create trigger regional_original_receipt_unique before insert or update of finance_entry_id on momo_regional_private.payment_allocations for each row execute function momo_regional_private.guard_payment_reuse();
create trigger regional_recovery_receipt_unique before insert on momo_regional_private.order_payment_recoveries for each row execute function momo_regional_private.guard_payment_reuse();
create function momo_regional_private.guard_paid_dispatch() returns trigger language plpgsql security definer set search_path='' as $$
declare o public.orders;begin
 if tg_table_name='orders' then
  if new.status is not distinct from old.status or new.status::text not in('preparing','in_transit','delivered') or new.regional_payment_entry_id is null then return new;end if;o:=new;
 else
  if new.status not in('in_transit','delivered') or(tg_op='UPDATE' and new.status is not distinct from old.status) then return new;end if;
  select * into o from public.orders where id=new.order_id and organization_id=new.organization_id for update;
  if o.regional_payment_entry_id is null then return new;end if;
 end if;
 if not coalesce(momo_regional_private.order_payment_valid(o.organization_id,o.id),false) then raise exception 'Regional payment is reversed or unverified; designated employee must verify replacement real income' using errcode='23514';end if;
 return new;
end $$;
create trigger regional_paid_order_dispatch before update of status on public.orders for each row execute function momo_regional_private.guard_paid_dispatch();
create trigger regional_paid_delivery_dispatch before insert or update of status on public.deliveries for each row execute function momo_regional_private.guard_paid_dispatch();
-- Cash reversal is always permitted. Lock only its related order, retain actual
-- delivery history, and expose a hold for the next preparation/dispatch action.
create function momo_regional_private.receipt_reversed() returns trigger language plpgsql security definer set search_path='' as $$
declare oid uuid;o public.orders;begin
 if new.reversal_of is null then return new;end if;
 select a.order_id into oid from momo_regional_private.payment_allocations a where a.organization_id=new.organization_id and a.finance_entry_id=new.reversal_of and a.order_id is not null;
 if oid is null then select a.order_id into oid from momo_regional_private.order_payment_recoveries a where a.organization_id=new.organization_id and a.finance_entry_id=new.reversal_of;end if;
 if oid is null then return new;end if;
 select * into o from public.orders where id=oid and organization_id=new.organization_id for update;
 update public.orders set regional_payment_hold_at=clock_timestamp(),regional_payment_hold_reason='verified_income_reversed',sis_ready_at=null,sis_ready_by=null,updated_by=new.created_by where id=oid;
 perform momo_core_private.audit('sales.order.payment_hold','order',oid::text,jsonb_build_object('original_entry_id',new.reversal_of,'reversal_entry_id',new.id,'actual_order_status',o.status));return new;
end $$;
create trigger regional_cash_reversal_hold after insert on public.finance_entries for each row execute function momo_regional_private.receipt_reversed();
update public.orders o set regional_payment_hold_at=clock_timestamp(),regional_payment_hold_reason='verified_income_unavailable',sis_ready_at=null,sis_ready_by=null where o.regional_payment_entry_id is not null and not momo_regional_private.order_payment_valid(o.organization_id,o.id);

create function momo_regional_private.order_payment_candidates(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_regional_private.actor('regional.payments.verify');o public.orders;begin
 perform momo_core_private.check_payload(payload,array['id','expected_updated_at']);
 select * into o from public.orders where id=(payload->>'id')::uuid and organization_id=org and not is_demo and regional_payment_entry_id is not null and momo_order_workflow_private.record_allowed(assignee_id,created_by,department);
 if not found then raise exception 'Regional order unavailable' using errcode='P0002';end if;
 if o.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Regional order changed' using errcode='40001';end if;
 return jsonb_build_object('amount',o.prepaid_amount+o.collect_amount,'paid',momo_finance_private.order_paid(org,o.id),'payment_valid',momo_regional_private.order_payment_valid(org,o.id),'entries',coalesce((select jsonb_agg(to_jsonb(x)) from(
 select f.id,f.amount,f.description,f.occurred_at from public.finance_entries f where f.organization_id=org and f.entry_type='income' and not f.is_demo and f.reversal_of is null and f.procurement_id is null and(f.order_id is null or f.order_id=o.id) and f.amount=o.prepaid_amount+o.collect_amount
 and not exists(select 1 from public.finance_entries z where z.reversal_of=f.id) and not exists(select 1 from momo_regional_private.payment_allocations a where a.finance_entry_id=f.id) and not exists(select 1 from momo_regional_private.order_payment_recoveries a where a.finance_entry_id=f.id) order by f.occurred_at desc,f.id limit 50)x),'[]'));
end $$;
create function momo_regional_private.reverify_order_payment(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_regional_private.actor('regional.payments.verify');o public.orders;f public.finance_entries;previous jsonb;amount_due numeric;begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','finance_entry_id','payment_reference','verification_note','bank_evidence_checked']);
 previous:=momo_core_private.receipt('sales.order.payment_reverify',payload,org);if previous is not null then return previous;end if;
 select * into o from public.orders where id=(payload->>'id')::uuid and organization_id=org and not is_demo and regional_payment_entry_id is not null and momo_order_workflow_private.record_allowed(assignee_id,created_by,department) for update;
 if not found then raise exception 'Regional order unavailable' using errcode='P0002';end if;
 if o.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz then raise exception 'Regional order changed' using errcode='40001';end if;
 if o.status::text in('cancelled','returned','delivered') or momo_regional_private.order_payment_valid(org,o.id) or payload->'bank_evidence_checked' is distinct from'true'::jsonb then raise exception 'Active held order and real bank evidence required' using errcode='23514';end if;
 amount_due:=o.prepaid_amount+o.collect_amount;
 select * into f from public.finance_entries where id=(payload->>'finance_entry_id')::uuid and organization_id=org for update;
 if not found or f.entry_type<>'income' or f.is_demo or f.reversal_of is not null or f.procurement_id is not null or(f.order_id is not null and f.order_id<>o.id) or f.amount is distinct from amount_due or exists(select 1 from public.finance_entries z where z.reversal_of=f.id) or exists(select 1 from momo_regional_private.payment_allocations a where a.finance_entry_id=f.id) or exists(select 1 from momo_regional_private.order_payment_recoveries a where a.finance_entry_id=f.id) then raise exception 'Unused exact real replacement income required' using errcode='23514';end if;
 if(momo_finance_private.order_paid(org,o.id)-(case when f.order_id=o.id and(f.category='order_collection' or f.payment_id is null) then f.amount else 0 end))<>0 then raise exception 'Reconcile existing order receipts before replacing a full prepaid receipt' using errcode='23514';end if;
 insert into momo_regional_private.order_payment_recoveries(organization_id,order_id,finance_entry_id,amount,payment_reference,verification_note,verified_by) values(org,o.id,f.id,f.amount,momo_core_private.required_text(payload->>'payment_reference',200),momo_core_private.required_text(payload->>'verification_note',1000),auth.uid());
 update public.orders set regional_payment_hold_at=null,regional_payment_hold_reason=null,updated_by=auth.uid() where id=o.id returning * into o;
 perform momo_core_private.audit('sales.order.payment_reverified','order',o.id::text,jsonb_build_object('finance_entry_id',f.id,'amount',f.amount,'initial_payment_entry_id',o.regional_payment_entry_id));
 previous:=jsonb_build_object('id',o.id,'updated_at',o.updated_at,'finance_entry_id',f.id,'amount',f.amount,'payment_valid',true);perform momo_core_private.save_receipt('sales.order.payment_reverify',payload,org,previous);return previous;
end $$;
do $$declare d text;begin select definition into d from momo_regional_private.baselines where signature='momo_order_workflow_private.detail(uuid)';execute replace(d,'FUNCTION momo_order_workflow_private.detail(','FUNCTION momo_regional_private.base_order_detail(');end $$;
revoke all on function momo_regional_private.base_order_detail(uuid) from public,anon,authenticated,service_role;
create or replace function momo_order_workflow_private.detail(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb:=momo_regional_private.base_order_detail(target);org uuid:=(result->>'organization_id')::uuid;begin
 return result||jsonb_build_object('regional_payment_valid',momo_regional_private.order_payment_valid(org,target),'paid_amount',momo_finance_private.order_paid(org,target),'payment_obligation',coalesce((result->>'prepaid_amount')::numeric,0)+(result->>'collect_amount')::numeric);
end $$;
create function public.core_regional_order_payment_candidates(payload jsonb) returns jsonb language sql stable security invoker set search_path='' as $$select momo_regional_private.order_payment_candidates(payload)$$;
create function public.core_regional_reverify_order_payment(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_regional_private.reverify_order_payment(payload)$$;
revoke all on function momo_regional_private.order_payment_valid(uuid,uuid),momo_regional_private.guard_payment_reuse(),momo_regional_private.guard_paid_dispatch(),momo_regional_private.receipt_reversed(),momo_regional_private.order_payment_candidates(jsonb),momo_regional_private.reverify_order_payment(jsonb),public.core_regional_order_payment_candidates(jsonb),public.core_regional_reverify_order_payment(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_regional_private.order_payment_candidates(jsonb),momo_regional_private.reverify_order_payment(jsonb),public.core_regional_order_payment_candidates(jsonb),public.core_regional_reverify_order_payment(jsonb) to authenticated;
notify pgrst,'reload schema';
