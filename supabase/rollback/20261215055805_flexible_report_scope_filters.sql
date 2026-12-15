-- Exact code rollback; subsequent reports, user grants and assignments survive.
do $$ declare r record;begin
 for r in select * from momo_reports_private.flexible_scope_baselines order by signature loop execute r.definition;end loop;
end $$;
grant execute on function momo_reports_private.data_summary(jsonb) to authenticated;
drop function public.report_filter_options(jsonb);
drop function momo_reports_private.scoped_data_summary(jsonb);
drop function momo_reports_private.report_filter_options(jsonb);
drop function momo_reports_private.scoped_report_rows(uuid,uuid,text,date,date);
drop function momo_reports_private.scoped_erp_period_summary(uuid,text,date,date,jsonb);
drop function momo_reports_private.match_report_scope(uuid,uuid,uuid,jsonb);
drop function momo_reports_private.filter_employee_allowed(uuid,uuid);
drop table momo_reports_private.flexible_scope_baselines;
notify pgrst,'reload schema';
