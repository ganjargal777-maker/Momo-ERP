-- Code rollback only. Never roll back accounts, assignments, staff edits or audit.
-- Remove only untouched compatibility grants inserted by this migration. A role
-- edited in real use keeps its subsequent grants. Catalog rows remain if used.
do $$declare b record;begin
 if (select count(*) from momo_employee_private.granular_settings_baselines)<>13 then raise exception 'Exact Settings baseline unavailable';end if;
 for b in select * from momo_employee_private.granular_settings_baselines order by signature loop execute b.definition;end loop;
 delete from public.role_permissions rp using momo_employee_private.granular_settings_seeded_grants s,public.roles r
 where rp.role_id=s.role_id and rp.permission_code=s.permission_code and rp.created_at=s.created_at
 and r.id=s.role_id and r.updated_at=s.role_updated_at;
 delete from public.permissions p using momo_employee_private.granular_settings_catalog c
 where p.code=c.code and not exists(select 1 from public.role_permissions rp where rp.permission_code=p.code);
end $$;
drop function public.settings_update_system_profile(jsonb);
drop function momo_employee_private.settings_update_system_profile(jsonb);
drop function momo_employee_private.require_settings_capability(text);
drop function momo_employee_private.settings_capability(uuid,text);
drop function momo_employee_private.granular_base_grantable_codes(uuid,uuid[]);
drop function momo_employee_private.granular_base_role_info(uuid);
drop function momo_employee_private.granular_base_settings_context();
-- The private baseline remains protected for audit and exact-source recovery.

notify pgrst,'reload schema';
