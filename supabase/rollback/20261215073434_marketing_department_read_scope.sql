-- Remove only unchanged rollout-owned links; preserve pre-existing/stronger
-- explicit assignments, Page/team memberships and all audit/business records.
drop trigger if exists marketing_department_read_scope on public.profiles;
delete from public.report_assignments a using momo_core_private.marketing_read_grants g
where g.report_added and a.user_id=g.user_id and a.department_id=g.report_department and not a.can_edit and a.assigned_by=g.assigned_by and a.updated_at=g.report_stamp;
delete from public.user_roles a using momo_core_private.marketing_read_grants g
where g.role_added and a.user_id=g.user_id and a.role_id=g.role_id and a.created_at=g.role_stamp;
update public.roles r set is_active=false from momo_core_private.marketing_read_roles b
where b.created_here and b.role_id=r.id and not exists(select 1 from public.user_roles u where u.role_id=r.id);
revoke all on function momo_core_private.sync_marketing_reads(uuid),momo_core_private.marketing_profile_read_scope()from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
