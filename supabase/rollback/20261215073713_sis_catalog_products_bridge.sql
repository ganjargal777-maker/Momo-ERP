-- Forward-safe rollback: retain all imported products, source snapshots, rejected
-- row evidence, run identities and business history. Never delete catalog rows.
begin;
update momo_sis_catalog_private.control set enabled=false where singleton;
revoke all on function public.core_import_sis_catalog(jsonb),public.core_sis_product_sources(uuid[]) from public,anon,authenticated,service_role;
revoke all on function momo_sis_catalog_private.import_products(jsonb),momo_sis_catalog_private.product_sources(uuid[]) from public,anon,authenticated,service_role;
revoke all on function public.core_sis_import_context() from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
