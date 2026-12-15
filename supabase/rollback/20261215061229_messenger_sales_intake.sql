-- Stop new processing without deleting any customer, lead, order or receipt.
update momo_sales_private.page_policies set enabled=false,auto_order_enabled=false,updated_at=clock_timestamp();
revoke all on function public.phase9_sales(uuid,uuid,uuid,text,uuid,text,jsonb),public.core_messenger_sales_settings(jsonb),public.core_messenger_sales_overview() from public,anon,authenticated,service_role;
revoke all on all functions in schema momo_sales_private from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
