-- Preserve all orders, history, enums and return/postponement evidence. The old
-- guarded APIs stay guarded while the new entry point is disabled.
revoke all on function public.core_delivery_workflow_action(jsonb),momo_delivery_workflow_private.action(jsonb) from authenticated,service_role;
notify pgrst,'reload schema';
