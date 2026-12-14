-- Forward-safe code rollback only. Report/assignment/audit rows remain intact.
do $$declare r record;begin
 for r in select definition from momo_reports_private.delegation_baselines order by signature loop execute r.definition;end loop;
end $$;
drop function momo_reports_private.target_delegation_ceilings(uuid,uuid);
drop function momo_reports_private.delegation_target_allowed(uuid,uuid);
drop function momo_reports_private.delegation_ceilings(uuid);
drop table momo_reports_private.delegation_baselines;
