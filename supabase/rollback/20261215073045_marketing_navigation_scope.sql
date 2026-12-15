-- Hide the optional hub by denying proof. All grants, modules and data stay intact.
revoke all on function public.core_marketing_navigation(),momo_core_private.marketing_navigation()from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
