-- One order/delivery ledger. Returned goods and refunds require their own real
-- warehouse/finance evidence; a status change never invents either receipt.
alter type public.order_status add value if not exists 'postponed';
alter type public.order_status add value if not exists 'returned';
alter table public.deliveries drop constraint deliveries_status_check;
alter table public.deliveries add constraint deliveries_status_check check(status in('pending','assigned','in_transit','delivered','failed','returned','postponed'));
create schema momo_delivery_workflow_private;
revoke all on schema momo_delivery_workflow_private from public,anon,authenticated,service_role;
create table momo_delivery_workflow_private.baselines(signature text primary key,definition text not null);
alter table momo_delivery_workflow_private.baselines enable row level security;
revoke all on momo_delivery_workflow_private.baselines from public,anon,authenticated,service_role;
insert into momo_delivery_workflow_private.baselines select s,pg_get_functiondef(s::regprocedure) from unnest(array['public.core_update_order(uuid,jsonb)','public.core_update_delivery(uuid,jsonb)','momo_order_workflow_private.action(jsonb)'])s;
-- Old forms cannot reopen returned orders or claim a shipped cancellation has
-- physically returned to stock. Keep their existing scope/permission checks.
do $$declare d text;begin
 select definition into d from momo_delivery_workflow_private.baselines where signature='public.core_update_order(uuid,jsonb)';
 if position('old_status:=row.status;' in d)=0 then raise exception 'Order predecessor requires review';end if;
 d:=replace(d,'old_status:=row.status;','old_status:=row.status;
  if old_status::text in(''returned'',''postponed'') or target_status::text in(''returned'',''postponed'') or (target_status=''cancelled'' and (old_status=''in_transit'' or exists(select 1 from public.order_status_history where order_id=row.id and to_status::text in(''in_transit'',''delivered'',''returned'')))) then raise exception ''Use the delivery workflow to reconcile this order'' using errcode=''23514'';end if;');execute d;
 select definition into d from momo_delivery_workflow_private.baselines where signature='public.core_update_delivery(uuid,jsonb)';
 if position('select * into row from public.deliveries' in d)=0 then raise exception 'Delivery predecessor requires review';end if;
 d:=replace(d,'select * into row from public.deliveries','if order_row.status::text in(''postponed'',''returned'') or target_status in(''postponed'',''returned'') then raise exception ''Use the delivery workflow for postponement or return'' using errcode=''23514'';end if;
 select * into row from public.deliveries');execute d;
 select definition into d from momo_delivery_workflow_private.baselines where signature='momo_order_workflow_private.action(jsonb)';
 if position('if action_value=''cancel'' then' in d)=0 then raise exception 'Workflow action predecessor requires review';end if;
 d:=replace(d,'if action_value=''cancel'' then','if action_value=''cancel'' then
  if o.status::text=''returned'' or exists(select 1 from public.order_status_history where order_id=o.id and to_status::text in(''in_transit'',''delivered'',''returned'')) then raise exception ''Dispatched orders require return reconciliation'' using errcode=''23514'';end if;');execute d;
end $$;
-- Enforce transitions at the canonical table, including the pre-existing order
-- and delivery forms. A caller cannot bypass confirmation with a legacy RPC.
create function momo_delivery_workflow_private.guard_transition() returns trigger language plpgsql security definer set search_path='' as $$
declare prior text:=old.status::text;target text:=new.status::text;dispatched boolean;prepared boolean;begin
 if target=prior then return new;end if;
 select exists(select 1 from public.order_status_history where order_id=old.id and to_status::text in('in_transit','delivered','returned')),
  exists(select 1 from public.order_status_history where order_id=old.id and to_status::text in('preparing','in_transit')) into dispatched,prepared;
 if prior in('returned','cancelled') or prior='delivered' and target<>'returned' then raise exception 'Final order cannot be reopened' using errcode='23514';end if;
 if target='new' and (prior<>'postponed' or dispatched) or
  target='preparing' and (prior not in('new','postponed') or new.confirmed_at is null or dispatched) or
  target='in_transit' and (prior not in('preparing','postponed') or new.confirmed_at is null or prior='postponed' and not prepared) or
  target='delivered' and prior<>'in_transit' or
  target='postponed' and prior not in('new','preparing','in_transit') or
  target='returned' and not(prior in('in_transit','delivered') or prior='postponed' and dispatched) or
  target='cancelled' and (prior not in('new','preparing','postponed') or dispatched) then
  raise exception 'Confirm, prepare and reconcile the actual delivery sequence first' using errcode='23514';end if;
 return new;
end $$;
create trigger core_delivery_transition_guard before update of status on public.orders for each row execute function momo_delivery_workflow_private.guard_transition();
create function momo_delivery_workflow_private.action(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;o public.orders;d public.deliveries;
 previous jsonb;target text:=payload->>'status';note_value text:=trim(coalesce(payload->>'note',''));courier uuid:=nullif(payload->>'courier_id','')::uuid;old_status public.order_status;
begin
 perform momo_core_private.check_payload(payload,array['request_id','id','expected_updated_at','expected_delivery_updated_at','status','note','courier_id']);
 if target is null or target not in('confirmed','preparing','in_transit','delivered','postponed','returned') then raise exception 'Invalid workflow state' using errcode='22023';end if;
 if target in('confirmed','preparing') then perform momo_core_private.require_action_permission('orders','update');else perform momo_core_private.require_action_permission('deliveries','update');end if;
 previous:=momo_core_private.receipt('delivery.workflow',payload,org);if previous is not null then return previous;end if;
 select * into o from public.orders where id=(payload->>'id')::uuid and organization_id=org and not is_demo and momo_order_workflow_private.record_allowed(assignee_id,created_by,department) for update;
 if not found then raise exception 'Order unavailable' using errcode='P0002';end if;
 select * into d from public.deliveries where order_id=o.id and organization_id=org for update;
 if d.id is null then raise exception 'Delivery unavailable' using errcode='P0002';end if;
 if o.updated_at is distinct from(payload->>'expected_updated_at')::timestamptz or d.updated_at is distinct from(payload->>'expected_delivery_updated_at')::timestamptz then raise exception 'Order or delivery changed; reload' using errcode='40001';end if;
 if o.status::text in('cancelled','returned') then raise exception 'Final order cannot be reopened' using errcode='23514';end if;
 if length(note_value)>2000 or (target in('postponed','returned') and length(note_value)<3) then raise exception 'A real postponement or return reason is required' using errcode='22023';end if;
 if courier is not null and (not exists(select 1 from public.profiles where id=courier and organization_id=org and status='active') or not momo_order_workflow_private.assignment_allowed(courier)) then raise exception 'Active scoped courier required' using errcode='42501';end if;
 old_status:=o.status;
 if target='confirmed' then
  if o.status::text='postponed' then update public.orders set status='new',updated_by=auth.uid() where id=o.id returning * into o;end if;
  if o.status<>'new' then raise exception 'Only new orders can be confirmed' using errcode='23514';end if;
  perform momo_order_workflow_private.action(jsonb_build_object('request_id',payload->>'request_id','id',o.id,'expected_updated_at',o.updated_at,'action','confirm','note',note_value));
 elsif target='preparing' then
  if o.status::text not in('new','postponed') or o.confirmed_at is null then raise exception 'Confirm the new order first' using errcode='23514';end if;
 elsif target='in_transit' then
  if o.status::text not in('preparing','postponed') or o.confirmed_at is null then raise exception 'Prepare and confirm the order before dispatch' using errcode='23514';end if;
 elsif target='delivered' then
  if o.status<>'in_transit' then raise exception 'Delivery must be dispatched first' using errcode='23514';end if;
 elsif target='postponed' then
  if o.status::text not in('new','preparing','in_transit') then raise exception 'Only active orders can be postponed' using errcode='23514';end if;
 elsif target='returned' then
  if o.status::text not in('in_transit','postponed','delivered') then raise exception 'Only dispatched deliveries can be returned' using errcode='23514';end if;
  if o.status::text='postponed' and not exists(select 1 from public.order_status_history where order_id=o.id and to_status::text in('in_transit','delivered')) then raise exception 'An undispatched postponement cannot claim a physical return' using errcode='23514';end if;
 end if;
 if target<>'confirmed' then
  update public.orders set status=target::public.order_status,updated_by=auth.uid(),sis_ready_at=null,sis_ready_by=null,
   delivered_at=case when target='delivered' then coalesce(delivered_at,clock_timestamp()) else delivered_at end where id=o.id returning * into o;
  update public.deliveries set status=case when target='preparing' then case when courier is null then 'pending' else 'assigned' end else target end,
   courier_id=coalesce(courier,courier_id),assigned_at=case when courier is not null then coalesce(assigned_at,clock_timestamp()) else assigned_at end,
   delivered_at=case when target='delivered' then coalesce(delivered_at,clock_timestamp()) else delivered_at end,note=coalesce(nullif(note_value,''),note) where id=d.id;
  insert into public.order_status_history(organization_id,order_id,from_status,to_status,changed_by,note) values(org,o.id,old_status,o.status,auth.uid(),nullif(note_value,''));
 else
  -- Confirmation is a real audited state even though the legacy enum stays new.
  select * into o from public.orders where id=o.id;
  insert into public.order_status_history(organization_id,order_id,from_status,to_status,changed_by,note) values(org,o.id,old_status,o.status,auth.uid(),'Баталгаажсан'||case when note_value<>'' then ': '||note_value else '' end);
 end if;
 update momo_sis_private.outbox set state='blocked',next_attempt_at=null,last_error_code='delivery_state_changed' where organization_id=org and kind='order' and erp_id=o.id and state in('pending','blocked','retryable');
 perform momo_core_private.audit('delivery.workflow.'||target,'order',o.id::text,jsonb_build_object('from',old_status,'to',target,'restocked',false,'cash_entries_created',0));
 previous:=momo_order_workflow_private.detail(o.id);
 perform momo_core_private.save_receipt('delivery.workflow',payload,org,previous);return previous;
end $$;
create function public.core_delivery_workflow_action(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_delivery_workflow_private.action($1)$$;
revoke all on all functions in schema momo_delivery_workflow_private from public,anon,authenticated,service_role;
revoke all on function public.core_delivery_workflow_action(jsonb) from public,anon,authenticated,service_role;
grant usage on schema momo_delivery_workflow_private to authenticated;
grant execute on function momo_delivery_workflow_private.action(jsonb),public.core_delivery_workflow_action(jsonb) to authenticated;
notify pgrst,'reload schema';
