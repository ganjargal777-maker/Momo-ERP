-- Stop new feature APIs; preserve orders, revisions, readiness and prepared snapshots.
revoke all on function public.core_order_workflow_options(),public.core_order_workflow_detail(uuid),public.core_order_workflow_save(jsonb),public.core_order_workflow_action(jsonb),public.core_lead_sis_ready(jsonb),public.sis_preparation_dashboard(jsonb),public.sis_prepare_batch(jsonb) from public,anon,authenticated,service_role;
revoke all on all functions in schema momo_order_workflow_private from public,anon,authenticated,service_role;
do $$declare r record;begin for r in select definition from momo_order_workflow_private.baselines order by signature loop execute r.definition;end loop;end $$;
revoke usage on schema momo_order_workflow_private from public,anon,authenticated,service_role;
