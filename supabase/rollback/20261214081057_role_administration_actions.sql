-- Forward-safe feature rollback. Run inside a transaction after verifying the
-- exact target and a current protected backup. Keep columns, disabled-role
-- enforcement, core/owner constraints, role links, audit and migration history.
-- Do not restore old raw permission functions: that would reactivate disabled
-- roles. Existing explicitly merged/deleted roles are not reconstructed.
revoke all on function public.settings_role_action(jsonb),momo_employee_private.settings_role_action(jsonb) from public,anon,authenticated,service_role;
do $restore$ declare original_definition text;begin
 select definition into original_definition from momo_employee_private.role_action_baselines
 where signature='momo_employee_private.settings_save_role(jsonb)';
 if original_definition is null then raise exception 'Exact protected role saver baseline is required';end if;
 execute original_definition;
end $restore$;

create or replace function momo_employee_private.role_info(target uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',r.id,'name',r.name,'description',r.description,'is_system',r.is_system,
 'preset',coalesce(r.preset_key,r.role_type),'locked',r.is_system or r.name='Meta App Reviewer',
 'assigned_to_actor',exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role_id=r.id),
 'is_active',r.is_active,'is_core_admin',r.is_core_admin,'updated_at',r.updated_at,
 'employee_count',(select count(*) from public.user_roles ur join public.profiles p on p.id=ur.user_id and p.organization_id=r.organization_id where ur.role_id=r.id),
 'can_edit',not r.is_system and r.name<>'Meta App Reviewer' and not exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role_id=r.id),'can_copy',false,
 'can_delete',false,
 'can_set_active',false,
 'can_merge',false,
 'protection_reason',case when r.name='Meta App Reviewer' then 'External reviewer role is protected' when r.is_core_admin then 'Core Admin management access is protected' else null end,
 'permission_codes',coalesce((select jsonb_agg(rp.permission_code order by rp.permission_code) from public.role_permissions rp where rp.role_id=r.id),'[]'::jsonb),
 'scopes',coalesce((select jsonb_object_agg(rp.permission_code,coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end)) from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=r.id),'{}'::jsonb))
 from public.roles r where r.id=target and r.organization_id=public.current_organization_id()
$$;

