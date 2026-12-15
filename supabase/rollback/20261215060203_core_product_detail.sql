-- Disable only the new read surface. All products, balances and reservations remain.
revoke all on function public.core_product_detail(uuid),momo_core_private.product_detail(uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
