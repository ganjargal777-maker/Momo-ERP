-- Product catalogue metadata and reviewed atomic import. No stock/finance writes.
alter table public.products add column image_url text,add column barcode text;
alter table public.products add constraint products_catalog_image_safe check(image_url is null or (length(image_url)<=2000 and image_url ~ '^https://[A-Za-z0-9][A-Za-z0-9.:-]*([/?#][^[:space:]\\]*)?$' and split_part(image_url,'/',3) !~ '@')),
 add constraint products_catalog_barcode_safe check(barcode is null or (length(barcode) between 1 and 100 and barcode=trim(barcode) and barcode !~ '[[:cntrl:]]'));
create table momo_core_private.catalog_extension_baselines(signature text primary key,definition text not null,acl text);
alter table momo_core_private.catalog_extension_baselines enable row level security;
revoke all on momo_core_private.catalog_extension_baselines from public,anon,authenticated,service_role;
insert into momo_core_private.catalog_extension_baselines values('public.core_save_product(jsonb)',pg_get_functiondef('public.core_save_product(jsonb)'::regprocedure),(select proacl::text from pg_proc where oid='public.core_save_product(jsonb)'::regprocedure));
do $$declare definition text;begin
 select b.definition into definition from momo_core_private.catalog_extension_baselines b;
 execute replace(definition,'FUNCTION public.core_save_product(','FUNCTION momo_core_private.catalog_base_save_product(');
end $$;
create function momo_core_private.catalog_save_product(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();tenant uuid;previous jsonb;result jsonb;image_value text;barcode_value text;begin
 tenant:=momo_core_private.require_action_permission('products',case when nullif(payload->>'id','') is null then 'create' else 'update' end);
 if tenant is distinct from (a->>'organization_id')::uuid then raise exception 'Catalogue organization changed' using errcode='42501';end if;
 perform momo_core_private.check_payload(payload,array['id','sku','name','category_id','sale_price','discount_price','cost_price','is_active','expected_updated_at','image_url','barcode','request_id']);
 if payload?'image_url' and payload->'image_url'<>'null'::jsonb and jsonb_typeof(payload->'image_url')<>'string' then raise exception 'Image URL must be text' using errcode='22023';end if;
 if payload?'barcode' and payload->'barcode'<>'null'::jsonb and jsonb_typeof(payload->'barcode')<>'string' then raise exception 'Barcode must be text' using errcode='22023';end if;
 image_value:=nullif(trim(payload->>'image_url'),'');barcode_value:=nullif(trim(payload->>'barcode'),'');
 if image_value is not null and (length(image_value)>2000 or image_value !~ '^https://[A-Za-z0-9][A-Za-z0-9.:-]*([/?#][^[:space:]\\]*)?$' or split_part(image_value,'/',3) ~ '@') then raise exception 'Only credential-free HTTPS image URLs are allowed' using errcode='22023';end if;
 if barcode_value is not null and (length(barcode_value)>100 or barcode_value ~ '[[:cntrl:]]') then raise exception 'Invalid barcode' using errcode='22023';end if;
 if nullif(payload->>'request_id','') is not null then previous:=momo_core_private.receipt('catalog.product.save',payload,tenant);if previous is not null then return previous;end if;end if;
 result:=momo_core_private.catalog_base_save_product(payload-'image_url'-'barcode'-'request_id');
 if payload?'image_url' or payload?'barcode' then
  update public.products set image_url=case when payload?'image_url' then image_value else image_url end,barcode=case when payload?'barcode' then barcode_value else barcode end,updated_by=auth.uid()
  where id=(result->>'id')::uuid and organization_id=tenant returning to_jsonb(products.*) into result;
 end if;
 if nullif(payload->>'request_id','') is not null then perform momo_core_private.save_receipt('catalog.product.save',payload,tenant,result);end if;
 return result;
exception when invalid_text_representation then raise exception 'Invalid catalogue field format' using errcode='22023';end $$;
create or replace function public.core_save_product(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.catalog_save_product(payload)$$;
create function momo_core_private.catalog_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();tenant uuid:=momo_core_private.require_permission('products.read');begin
 if tenant is distinct from (a->>'organization_id')::uuid then raise exception 'Catalogue organization changed' using errcode='42501';end if;
 return jsonb_build_object('version',1,'image_url',true,'barcode',true,'import',true,'categories',true,'max_import_rows',1000);
end $$;
create function public.core_catalog_context() returns jsonb language sql stable security invoker set search_path='' as $$select momo_core_private.catalog_context()$$;
create function momo_core_private.catalog_save_category(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();tenant uuid;previous jsonb;result jsonb;target uuid:=nullif(payload->>'id','')::uuid;name_value text;begin
 tenant:=momo_core_private.require_action_permission('products',case when target is null then 'create' else 'update' end);
 if tenant is distinct from (a->>'organization_id')::uuid then raise exception 'Catalogue organization changed' using errcode='42501';end if;
 perform momo_core_private.check_payload(payload,array['id','name','expected_updated_at','request_id']);name_value:=momo_core_private.required_text(payload->>'name',200);
 previous:=momo_core_private.receipt('catalog.category.save',payload,tenant);if previous is not null then return previous;end if;
 if target is null then insert into public.categories(organization_id,name) values(tenant,name_value) returning to_jsonb(categories.*) into result;
 else update public.categories set name=name_value where id=target and organization_id=tenant and updated_at=(payload->>'expected_updated_at')::timestamptz returning to_jsonb(categories.*) into result;
  if not found then raise exception 'Category changed or unavailable' using errcode='40001';end if;
 end if;
 perform momo_core_private.audit('core.category.save','category',result->>'id');perform momo_core_private.save_receipt('catalog.category.save',payload,tenant,result);return result;
exception when invalid_text_representation then raise exception 'Invalid category field format' using errcode='22023';end $$;
create function public.core_save_category(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.catalog_save_category(payload)$$;
create function momo_core_private.catalog_import(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();tenant uuid:=momo_core_private.require_permission('products.read');previous jsonb;item jsonb;result jsonb;created_count integer:=0;updated_count integer:=0;begin
 if tenant is distinct from (a->>'organization_id')::uuid then raise exception 'Catalogue organization changed' using errcode='42501';end if;
 perform momo_core_private.check_payload(payload,array['request_id','rows']);
 if octet_length(payload::text)>2097152 or jsonb_typeof(payload->'rows') is distinct from 'array' or jsonb_array_length(payload->'rows') not between 1 and 1000 then raise exception 'Import requires 1-1000 reviewed rows, max 2 MiB' using errcode='22023';end if;
 if exists(select 1 from jsonb_array_elements(payload->'rows') row where jsonb_typeof(row)<>'object' or row?'request_id') then raise exception 'Invalid import row' using errcode='22023';end if;
 if (select count(distinct trim(row->>'sku')) from jsonb_array_elements(payload->'rows') row)<>jsonb_array_length(payload->'rows') then raise exception 'Duplicate or missing SKU in import' using errcode='23505';end if;
 -- Check every action before receipt replay, including permission revocation.
 for item in select row from jsonb_array_elements(payload->'rows') row loop
  perform momo_core_private.require_action_permission('products',case when nullif(item->>'id','') is null then 'create' else 'update' end);
  if nullif(item->>'id','') is not null then perform momo_core_private.assert_ref('products',(item->>'id')::uuid,tenant);end if;
 end loop;
 previous:=momo_core_private.receipt('catalog.import',payload,tenant);if previous is not null then return previous;end if;
 for item in select row from jsonb_array_elements(payload->'rows') row loop
  result:=momo_core_private.catalog_save_product(item);
  if nullif(item->>'id','') is null then created_count:=created_count+1;else updated_count:=updated_count+1;end if;
 end loop;
 result:=jsonb_build_object('request_id',payload->>'request_id','created',created_count,'updated',updated_count,'total',created_count+updated_count);
 perform momo_core_private.audit('core.catalog.import','product',payload->>'request_id',result);perform momo_core_private.save_receipt('catalog.import',payload,tenant,result);return result;
exception when invalid_text_representation then raise exception 'Invalid import field format' using errcode='22023';end $$;
create function public.core_catalog_import(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_core_private.catalog_import(payload)$$;
revoke all on function momo_core_private.catalog_base_save_product(jsonb),momo_core_private.catalog_save_product(jsonb),momo_core_private.catalog_context(),momo_core_private.catalog_save_category(jsonb),momo_core_private.catalog_import(jsonb),
 public.core_catalog_context(),public.core_save_category(jsonb),public.core_catalog_import(jsonb) from public,anon,authenticated,service_role;
-- Schema usage permits only the explicitly granted guarded extension RPCs.
grant usage on schema momo_core_private to authenticated;
grant execute on function momo_core_private.catalog_save_product(jsonb),momo_core_private.catalog_context(),momo_core_private.catalog_save_category(jsonb),momo_core_private.catalog_import(jsonb),
 public.core_catalog_context(),public.core_save_category(jsonb),public.core_catalog_import(jsonb) to authenticated;
notify pgrst,'reload schema';