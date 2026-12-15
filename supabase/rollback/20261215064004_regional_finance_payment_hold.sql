-- Keep every receipt, reversal and allocation. Once regional orders exist,
-- retain allocation-aware accounting and dispatch holds through rollback.
do $$declare d text;begin
 if not exists(select 1 from public.orders where regional_payment_entry_id is not null) and not exists(select 1 from momo_regional_private.order_payment_recoveries) then
  for d in select definition from momo_regional_private.baselines where signature in('momo_finance_private.order_paid(uuid,uuid)','momo_finance_private.summary(jsonb)','momo_finance_private.record(jsonb)','momo_order_workflow_private.detail(uuid)') loop execute d;end loop;
 end if;
end $$;
revoke all on function public.core_regional_order_payment_candidates(jsonb),public.core_regional_reverify_order_payment(jsonb),momo_regional_private.order_payment_candidates(jsonb),momo_regional_private.reverify_order_payment(jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
