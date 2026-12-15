-- Code-only rollback preserves every cash entry, document, audit and payment key.
do $$declare r record;begin
 if(select count(*) from momo_finance_private.baselines)<>2 then raise exception 'Exact finance predecessors required';end if;
 for r in select definition from momo_finance_private.baselines loop execute r.definition;end loop;
end $$;
revoke all on function public.core_reverse_finance(jsonb),public.core_finance_summary(jsonb),
momo_finance_private.record(jsonb),momo_finance_private.reverse(jsonb),momo_finance_private.summary(jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
