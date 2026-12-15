-- Exact code-only rollback retains legitimate appointments, defaults and their audit history.
do $$declare r record;begin
 if(select count(*) from momo_employee_private.appointment_invitation_baselines)<>3 then raise exception 'Exact appointment predecessors required';end if;
 for r in select * from momo_employee_private.appointment_invitation_baselines loop
  if exists(select 1 from pg_proc p where p.oid=r.signature::regprocedure and(p.proacl::text is distinct from r.acl or p.proowner::regrole::text<>r.owner_name)) then
   raise exception 'Appointment privileges changed; review before rollback';end if;
  execute r.definition;
 end loop;
end $$;
revoke all on function momo_employee_private.seed_appointment_invitation_defaults(uuid,uuid,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
