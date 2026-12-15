-- Code-only rollback keeps all legitimate invitations, derived roles, team memberships and audits.
do $$declare r record;begin
 if(select count(*) from momo_employee_private.invitation_scope_baselines)<>4 then raise exception 'Exact invitation predecessors required';end if;
 for r in select * from momo_employee_private.invitation_scope_baselines loop
  if exists(select 1 from pg_proc p where p.oid=r.signature::regprocedure and(p.proacl::text is distinct from r.acl or p.proowner::regrole::text<>r.owner_name)) then
   raise exception 'Invitation privileges changed; review before rollback';end if;
  execute r.definition;
 end loop;
end $$;
revoke all on function momo_employee_private.employee_invitation_grants(uuid,uuid,text),momo_employee_private.invitation_role_allowed(uuid,uuid,text),
 momo_employee_private.materialize_invitation_employee(uuid,uuid,text),momo_employee_private.invitation_base_settings_context() from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
