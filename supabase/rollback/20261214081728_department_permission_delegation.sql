-- Forward-safe hierarchy feature rollback. Keep hierarchy/role/scope metadata,
-- delegation configurations, permission grants, audit and all account history.
-- Restore reviewed owner-only role routines from the protected installation
-- snapshots. Keep disabled-role and operation-specific runtime enforcement.
revoke all on function public.settings_access_context(),public.settings_save_delegation(jsonb),public.settings_role_history(),public.authorize_employee_invitation(uuid,text),public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid) from public,anon,authenticated,service_role;
revoke all on function momo_employee_private.settings_access_context(),momo_employee_private.settings_save_delegation(jsonb),momo_employee_private.settings_role_history() from public,anon,authenticated,service_role;
do $$declare row_value record;begin
 if (select count(*) from momo_employee_private.role_admin_baselines)<>7 then raise exception 'Exact protected role baseline is required';end if;
 for row_value in select * from momo_employee_private.role_admin_baselines order by signature loop execute row_value.definition;end loop;
end $$;

