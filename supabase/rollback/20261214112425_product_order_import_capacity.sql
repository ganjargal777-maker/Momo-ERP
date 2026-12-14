-- Code-only rollback. Imported draft/report rows and all business data remain intact.
do $$declare r record;begin
 for r in select definition from momo_reports_private.product_import_baselines order by signature loop execute r.definition;end loop;
end $$;
drop table momo_reports_private.product_import_baselines;
