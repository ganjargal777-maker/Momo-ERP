-- The core Admin is above the business Director hierarchy. Keep all existing
-- assignment/session/tenant/self/core-Admin guards; change only the legacy
-- last-Director continuity condition in the private assignment predecessor.
-- Installation does not change any account, role grant or role assignment.
create table momo_employee_private.admin_director_assignment_baseline(
 signature text primary key,definition text not null
);
alter table momo_employee_private.admin_director_assignment_baseline enable row level security;
revoke all on momo_employee_private.admin_director_assignment_baseline from public,anon,authenticated,service_role;
insert into momo_employee_private.admin_director_assignment_baseline(signature,definition)
 values('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)',
 pg_get_functiondef('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)'::regprocedure));

do $admin_override$
declare original_definition text;needle text;patched_definition text;begin
 select definition into original_definition from momo_employee_private.admin_director_assignment_baseline
 where signature='momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)';
 needle:='if exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target_user and r.role_type=''director'')';
 if original_definition is null or
  (length(original_definition)-length(replace(original_definition,needle,'')))<>length(needle) then
  raise exception 'Exact last-Director assignment guard requires review';
 end if;
 patched_definition:=replace(original_definition,needle,
  'if not (momo_employee_private.management_level(auth.uid())=4 and momo_employee_private.is_global_role_admin(auth.uid())) and '||substring(needle from 4));
 execute patched_definition;
end $admin_override$;
