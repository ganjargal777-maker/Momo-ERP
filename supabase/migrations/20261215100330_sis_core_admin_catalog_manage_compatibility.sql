-- Preserve active Core Admin catalog.manage authority; no role grants.
create or replace function momo_sis_catalog_private.import_admin() returns uuid language plpgsql stable security definer set search_path='' as $$
declare actor jsonb:=momo_employee_private.actor();org uuid:=(actor->>'organization_id')::uuid;
begin
 if not exists(select 1 from momo_sis_catalog_private.control where singleton and enabled)
 or not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id
   where ur.user_id=auth.uid() and r.organization_id=org and r.is_active and r.is_core_admin and r.hierarchy_level=4)
 or not (public.has_permission('products.manage') or (public.has_permission('products.create') and public.has_permission('products.update'))) then
  raise exception 'Core Admin catalog import denied' using errcode='42501';end if;
 return org;
end $$;
notify pgrst,'reload schema';
