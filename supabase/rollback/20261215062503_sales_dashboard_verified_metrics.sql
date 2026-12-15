-- Disable new read surface only; preserve every canonical ERP/Messenger record.
revoke all on function public.core_sales_dashboard(jsonb),momo_dashboard_private.summary(jsonb)from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
