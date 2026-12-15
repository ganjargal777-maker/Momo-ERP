-- Read-only verification AFTER the root applies all eleven reviewed migrations.
-- Metadata/configuration aggregates only. No customer/content/credential values.
with expected(name)as(values
 ('sis_read_only_integration'),('core_product_detail'),('erp_order_workflow_preparation'),('messenger_sales_intake'),
 ('erp_profit_advertising_attribution'),('regional_sales_workspace'),('delivery_workflow'),('sales_dashboard_verified_metrics'),
 ('regional_finance_payment_hold'),('marketing_navigation_scope'),('marketing_department_read_scope')),
signatures(sig)as(values
 ('public.sis_connection_status()'),('public.core_product_detail(uuid)'),('public.core_order_workflow_detail(uuid)'),
 ('public.core_order_workflow_save(jsonb)'),('public.core_messenger_sales_overview()'),('public.core_sales_profit(jsonb)'),
 ('public.core_sales_workspace(jsonb)'),('public.core_delivery_workflow_action(jsonb)'),('public.core_sales_dashboard(jsonb)'),
 ('public.core_regional_reverify_order_payment(jsonb)'),('public.core_marketing_navigation()')),
read_roles as(select id,organization_id from public.roles where preset_key='marketing_read'and is_active),
codes as(select r.id,array_agg(p.permission_code order by p.permission_code)codes from read_roles r join public.role_permissions p on p.role_id=r.id group by r.id)
select jsonb_build_object(
 'new_migration_names_present',(select count(*)from expected e where exists(select 1 from supabase_migrations.schema_migrations m where m.name=e.name)),
 'missing_migration_names',(select coalesce(jsonb_agg(e.name),'[]')from expected e where not exists(select 1 from supabase_migrations.schema_migrations m where m.name=e.name)),
 'native_marketing_preserved',to_regclass('momo_marketing_private.content')is not null and to_regclass('momo_marketing_private.installed_assignments')is not null,
 'missing_public_functions',(select coalesce(jsonb_agg(sig),'[]')from signatures where to_regprocedure(sig)is null),
 'anonymous_execute_exposure',(select count(*)from signatures where to_regprocedure(sig)is not null and has_function_privilege('anon',to_regprocedure(sig),'EXECUTE')),
 'marketing_read_role_count',(select count(*)from read_roles),
 'unexpected_marketing_role_codes',(select count(*)from codes where codes is distinct from array['ai_assistant.use','pages.read','social_inbox.read']::text[]),
 'active_marketing_read_assignees',(select count(*)from public.user_roles u join read_roles r on r.id=u.role_id join public.profiles p on p.id=u.user_id and p.organization_id=r.organization_id where p.status='active'and p.department='Маркетинг'),
 'unexpected_marketing_read_assignees',(select count(*)from public.user_roles u join read_roles r on r.id=u.role_id join public.profiles p on p.id=u.user_id where p.organization_id<>r.organization_id or p.status<>'active'or p.department is distinct from'Маркетинг'),
 'rollout_report_edit_grants',(select count(*)from momo_core_private.marketing_read_grants g join public.report_assignments a on a.user_id=g.user_id and a.department_id=g.report_department where g.report_added and a.can_edit),
 'sis_automatic_enabled',(select count(*)from momo_sis_private.settings where auto_enabled),
 'verified_at',statement_timestamp())result;
