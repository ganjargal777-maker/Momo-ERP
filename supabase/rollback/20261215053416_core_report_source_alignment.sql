-- Exact code rollback only. Preserve reports, accounts, receipts, inventory and money.
do $$declare r record;begin
 if(select count(*) from momo_reports_private.core_source_baselines)<>3 then raise exception 'Exact report source predecessors required';end if;
 for r in select definition from momo_reports_private.core_source_baselines loop execute r.definition;end loop;
end $$;
notify pgrst,'reload schema';
