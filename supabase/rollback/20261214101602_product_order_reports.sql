-- Forward-safe metadata/code rollback; no report, assignment or audit is deleted.
update public.report_departments set active=false where template_key='purchasing' and active;
do $$declare r record;constraint_definition text;begin
 for r in select definition from momo_reports_private.product_order_baselines where signature like 'momo_reports_private.%' order by signature loop execute r.definition;end loop;
 select definition into strict constraint_definition from momo_reports_private.product_order_baselines where signature='constraint:report_departments_active_canonical';
 alter table public.report_departments drop constraint report_departments_active_canonical;
 execute 'alter table public.report_departments add constraint report_departments_active_canonical '||constraint_definition;
end $$;
drop function momo_reports_private.product_order_erp(uuid,date,date);
drop function momo_reports_private.product_order_period(uuid,date,date);
drop function momo_reports_private.validate_product_order(jsonb);
drop table momo_reports_private.product_order_baselines;
