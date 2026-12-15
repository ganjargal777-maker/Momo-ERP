-- Restore exact role-authority code only. Retain every role, grant and audit row.
do $restore_catalogue_authority$
declare baseline record;begin
 if (select count(*) from momo_employee_private.core_admin_catalogue_grant_baselines)<>2 then raise exception 'Exact Core Admin grant baseline required';end if;
 for baseline in select * from momo_employee_private.core_admin_catalogue_grant_baselines order by signature loop execute baseline.definition;end loop;
end $restore_catalogue_authority$;
-- Keep the private RLS-protected source snapshot for audit and recovery.