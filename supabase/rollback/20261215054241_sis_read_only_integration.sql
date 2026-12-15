-- Forward-safe feature rollback: stop API access and retain imported evidence,
-- mappings, settings, source hashes and durable outbound records for recovery.
update momo_sis_private.settings set auto_enabled=false,updated_at=clock_timestamp();
revoke all on function public.sis_connection_status(),public.sis_save_settings(jsonb),public.sis_import_catalog(jsonb),public.sis_request_sync(jsonb),public.sis_catalog_list(jsonb) from public,anon,authenticated,service_role;
revoke all on all functions in schema momo_sis_private from public,anon,authenticated,service_role;
revoke all on all tables in schema momo_sis_private from public,anon,authenticated,service_role;
revoke usage on schema momo_sis_private from public,anon,authenticated,service_role;
