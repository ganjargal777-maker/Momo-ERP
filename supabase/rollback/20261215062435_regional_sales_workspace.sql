-- Disable workspace writes and reads while retaining all existing leads/orders,
-- payment allocations and evidence. Keep the fail-closed regional payment gate.
revoke all on function public.core_sales_workspace(jsonb),public.core_sales_workspace_options(),public.core_regional_payment_candidates(jsonb),public.core_sales_update_lead(jsonb),public.core_regional_verify_payment(jsonb),public.core_regional_release_payment(jsonb),public.core_regional_convert(jsonb) from public,anon,authenticated,service_role;
revoke all on all functions in schema momo_regional_private from public,anon,authenticated,service_role;
revoke all on all tables in schema momo_regional_private from public,anon,authenticated,service_role;
