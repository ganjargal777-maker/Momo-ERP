-- Code-only rollback. Preserve every account, assignment, grant and audit row.
-- The exact installed predecessor is private metadata captured at migration.
do $restore_admin_override$
declare original_definition text;begin
 if (select count(*) from momo_employee_private.admin_director_assignment_baseline)<>1 then
  raise exception 'Exact assignment predecessor is required';
 end if;
 select definition into original_definition from momo_employee_private.admin_director_assignment_baseline
 where signature='momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)';
 if original_definition is null then raise exception 'Assignment predecessor unavailable';end if;
 execute original_definition;
end $restore_admin_override$;
