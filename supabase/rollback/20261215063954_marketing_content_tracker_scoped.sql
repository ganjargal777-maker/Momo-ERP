-- Disable the feature without deleting metadata, audit attribution, permissions,
-- user-created role grants, catalogue or inventory. Existing rows are retained
-- for a reviewed forward fix. Do not drop the schema/table as a production rollback.
revoke all on all functions in schema momo_marketing_private from public,anon,authenticated,service_role;
revoke all on function public.marketing_content_list(uuid,integer,uuid),public.marketing_content_save(jsonb),public.marketing_content_create(jsonb),public.marketing_content_context(),public.marketing_content_summary(date,date,uuid) from public,anon,authenticated,service_role;
revoke usage on schema momo_marketing_private from authenticated;
-- Remove only grants installed by this migration, keeping later custom grants.
delete from public.user_roles r using momo_marketing_private.installed_assignments a
where r.user_id=a.user_id and r.role_id=a.role_id and r.created_at=a.created_at;
delete from public.role_permissions r using momo_marketing_private.installed_grants g
where r.role_id=g.role_id and r.permission_code=g.permission_code and r.created_at=g.created_at;
-- Keep the new role rows too: later legitimate grants/assignments may refer to
-- them. Removing this feature never removes role history or content/audit rows.
notify pgrst,'reload schema';
