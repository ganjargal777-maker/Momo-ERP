-- Retain all product/image/barcode/category data and receipts; restore legacy API.
do $$declare definition text;begin
 if (select count(*) from momo_core_private.catalog_extension_baselines)<>1 then raise exception 'Exact catalogue predecessor required';end if;
 select b.definition into definition from momo_core_private.catalog_extension_baselines b where signature='public.core_save_product(jsonb)';
 if definition is null then raise exception 'Catalogue predecessor unavailable';end if;execute definition;
end $$;
revoke all on function momo_core_private.catalog_save_product(jsonb),momo_core_private.catalog_context(),momo_core_private.catalog_save_category(jsonb),momo_core_private.catalog_import(jsonb),public.core_catalog_context(),public.core_save_category(jsonb),public.core_catalog_import(jsonb) from public,anon,authenticated,service_role;
drop function public.core_catalog_context();drop function public.core_save_category(jsonb);drop function public.core_catalog_import(jsonb);
-- Keep new columns/private code safely retained; removing them could lose live data.
notify pgrst,'reload schema';