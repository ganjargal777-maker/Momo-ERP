-- Disable new operations and restore order writer, retaining every movement,
-- procurement, receipt, cost snapshot and order metadata created in real use.
do $$declare d text;begin
 select definition into d from momo_core_private.inventory_extension_baselines where signature='public.core_create_order(jsonb)';
 if d is null then raise exception 'Exact order baseline required';end if;execute d;
end $$;
revoke all on function public.core_inventory_transfer(jsonb),public.core_inventory_stocktake(jsonb),public.core_save_procurement(jsonb),public.core_procurement_action(jsonb),public.core_inventory_state(uuid),
 momo_core_private.inventory_transfer(jsonb),momo_core_private.inventory_stocktake(jsonb),momo_core_private.save_procurement(jsonb),momo_core_private.procurement_action(jsonb),momo_core_private.inventory_state(uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

revoke all on function momo_core_private.order_assignment_options(),public.core_order_assignment_options() from public,anon,authenticated,service_role;
