-- New catalog bridge schema only; preexisting momo_sis_private staging/API
-- belongs to a separate release and is never modified by this migration.
-- Manual SIS workbook import only. No SIS API, inventory balance, movement,
-- order, payment or ledger mutation. Actual external stock remains private and
-- explicitly unreconciled; it never creates an available warehouse quantity.
create schema if not exists momo_sis_catalog_private;
revoke all on schema momo_sis_catalog_private from public,anon,service_role;
grant usage on schema momo_sis_catalog_private to authenticated;
create table if not exists momo_sis_catalog_private.control(singleton boolean primary key default true check(singleton),enabled boolean not null default true);
insert into momo_sis_catalog_private.control values(true,true) on conflict(singleton) do update set enabled=true;
create table if not exists momo_sis_catalog_private.runs(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 source_file_name text not null,source_sha256 text not null,payload_sha256 text not null,captured_at timestamptz not null,
 counts jsonb not null,actor_id uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 unique(organization_id,source_sha256),unique(organization_id,id),
 check(source_sha256 ~ '^[a-f0-9]{64}$' and payload_sha256 ~ '^[a-f0-9]{64}$')
);
create table if not exists momo_sis_catalog_private.import_rejections(
 organization_id uuid not null,run_id uuid not null,source_row integer not null check(source_row>=2),
 error_codes jsonb not null check(jsonb_typeof(error_codes)='array'),primary key(run_id,source_row),
 foreign key(organization_id,run_id) references momo_sis_catalog_private.runs(organization_id,id) on delete restrict
);
create table if not exists momo_sis_catalog_private.catalog(
 organization_id uuid not null references public.organizations(id) on delete restrict,code text not null,
 product_number text,source_row integer not null check(source_row>=2),source jsonb not null check(jsonb_typeof(source)='object'),
 captured_at timestamptz not null,source_sha256 text not null,run_id uuid not null,
 match_state text not null check(match_state in('exact_sku','exact_product_number','new','identity_conflict')),
 erp_product_id uuid references public.products(id) on delete restrict,primary key(organization_id,code),
 foreign key(organization_id,run_id) references momo_sis_catalog_private.runs(organization_id,id) on delete restrict
);
create index if not exists sis_catalog_product_number on momo_sis_catalog_private.catalog(organization_id,product_number) where product_number is not null;
alter table momo_sis_catalog_private.control enable row level security;
alter table momo_sis_catalog_private.runs enable row level security;
alter table momo_sis_catalog_private.import_rejections enable row level security;
alter table momo_sis_catalog_private.catalog enable row level security;
revoke all on momo_sis_catalog_private.control,momo_sis_catalog_private.runs,momo_sis_catalog_private.import_rejections,momo_sis_catalog_private.catalog from public,anon,authenticated,service_role;

alter table public.products add column if not exists description text;
alter table public.products add column if not exists sis_product_number text;
alter table public.products add column if not exists sis_source_sha256 text check(sis_source_sha256 is null or sis_source_sha256 ~ '^[a-f0-9]{64}$');
alter table public.products add column if not exists sis_source_row integer check(sis_source_row is null or sis_source_row>=2);
alter table public.products add column if not exists sis_captured_at timestamptz;
alter table public.products add column if not exists sis_stock_semantics text check(sis_stock_semantics is null or sis_stock_semantics='external_unreconciled');
create unique index if not exists products_org_sis_product_number on public.products(organization_id,sis_product_number) where sis_product_number is not null;

create or replace function momo_sis_catalog_private.import_admin() returns uuid language plpgsql stable security definer set search_path='' as $$
declare actor jsonb:=momo_employee_private.actor();org uuid:=(actor->>'organization_id')::uuid;
begin
 if not exists(select 1 from momo_sis_catalog_private.control where singleton and enabled)
 or not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id
   where ur.user_id=auth.uid() and r.organization_id=org and r.is_active and r.is_core_admin and r.hierarchy_level=4)
 or not public.has_permission('products.create') or not public.has_permission('products.update') then
  raise exception 'Core Admin catalog import denied' using errcode='42501';end if;
 return org;
end $$;

create or replace function momo_sis_catalog_private.import_products(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_sis_catalog_private.import_admin();file_hash text:=payload->>'file_sha256';body_hash text;previous momo_sis_catalog_private.runs;
 run uuid:=gen_random_uuid();captured timestamptz:=(payload->>'captured_at')::timestamptz;item jsonb;rejection jsonb;
 code text;number_value text;product_id uuid;number_id uuid;existing_number text;category uuid;category_name text;
 created integer:=0;updated integer:=0;conflicts integer:=0;was_created boolean;state text;result_counts jsonb;
begin
 perform momo_core_private.check_payload(payload,array['file_sha256','file_name','captured_at','total_rows','rows','rejections']);
 if file_hash is null or file_hash !~ '^[a-f0-9]{64}$' or length(coalesce(payload->>'file_name','')) not between 1 and 255
 or captured is null or captured>clock_timestamp()+interval '5 minutes'
 or jsonb_typeof(payload->'rows') is distinct from 'array' or jsonb_array_length(payload->'rows') not between 1 and 5000
 or jsonb_typeof(payload->'rejections') is distinct from 'array' or jsonb_array_length(payload->'rejections')>5000
 or (payload->>'total_rows')::integer is distinct from jsonb_array_length(payload->'rows')+jsonb_array_length(payload->'rejections') then
  raise exception 'Invalid SIS import envelope' using errcode='22023';end if;
 body_hash:=encode(sha256(convert_to(jsonb_build_object('rows',payload->'rows','rejections',payload->'rejections','total_rows',payload->'total_rows')::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(org::text||':sis.catalog.import',0));
 select * into previous from momo_sis_catalog_private.runs where organization_id=org and source_sha256=file_hash;
 if found then
  if previous.payload_sha256<>body_hash then raise exception 'SIS source file conflicts with normalized payload' using errcode='23505';end if;
  return jsonb_build_object('run_id',previous.id,'counts',previous.counts,'replayed',true);
 end if;
 if (select count(*)<>count(distinct value->>'code') from jsonb_array_elements(payload->'rows'))
 or (select count(*)<>count(distinct value->>'row') from jsonb_array_elements((payload->'rows')||(payload->'rejections')))
 or exists(select 1 from jsonb_array_elements(payload->'rows') where nullif(value->>'product_number','') is not null group by value->>'product_number' having count(*)>1) then
  raise exception 'SIS import identities are ambiguous' using errcode='23505';end if;
 -- Validate all approved rows again on the server; source errors stay quarantined.
 for item in select value from jsonb_array_elements(payload->'rows') loop
  perform momo_core_private.check_payload(item,array['row','code','name','category','department','sale_price','discount_price','cost_price','total_stock','product_number','source_created_at']);
  code:=item->>'code';number_value:=nullif(item->>'product_number','');
  if jsonb_typeof(item->'code') is distinct from 'string' or length(code) not between 1 and 128 or code<>trim(code) or code ~ '[[:cntrl:]]'
   or (item->>'row')::integer<2 or length(coalesce(item->>'name','')) not between 1 and 300
   or jsonb_typeof(item->'sale_price') is distinct from 'number' or (item->>'sale_price') !~ '^[0-9]+(\.[0-9]{1,2})?$'
   or (item->>'sale_price')::numeric>=1000000000000 then raise exception 'Invalid normalized SIS product' using errcode='22023';end if;
  if number_value is not null and(jsonb_typeof(item->'product_number') is distinct from 'string' or length(number_value)>128 or number_value<>trim(number_value) or number_value ~ '[[:cntrl:]]') then raise exception 'Invalid SIS source identity' using errcode='22023';end if;
  if length(coalesce(item->>'category',''))>500 or length(coalesce(item->>'department',''))>500 or length(coalesce(item->>'source_created_at',''))>100 then raise exception 'Invalid SIS source text' using errcode='22023';end if;
  if item->>'discount_price' is not null and((item->>'discount_price') !~ '^[0-9]+(\.[0-9]{1,2})?$' or (item->>'discount_price')::numeric>=1000000000000)
   or item->>'cost_price' is not null and((item->>'cost_price') !~ '^[0-9]+(\.[0-9]{1,2})?$' or (item->>'cost_price')::numeric>=1000000000000)
   or item->>'total_stock' is not null and((item->>'total_stock') !~ '^[0-9]+$' or (item->>'total_stock')::numeric>=1000000000000) then
   raise exception 'Invalid SIS numeric source value' using errcode='22023';end if;
 end loop;
 insert into momo_sis_catalog_private.runs(id,organization_id,source_file_name,source_sha256,payload_sha256,captured_at,counts,actor_id)
 values(run,org,payload->>'file_name',file_hash,body_hash,captured,'{}',auth.uid());
 for rejection in select value from jsonb_array_elements(payload->'rejections') loop
  perform momo_core_private.check_payload(rejection,array['row','codes']);
  if (rejection->>'row')::integer<2 or jsonb_typeof(rejection->'codes') is distinct from 'array' or jsonb_array_length(rejection->'codes') not between 1 and 20 then raise exception 'Invalid SIS rejection evidence' using errcode='22023';end if;
  insert into momo_sis_catalog_private.import_rejections values(org,run,(rejection->>'row')::integer,rejection->'codes');
 end loop;
 for item in select value from jsonb_array_elements(payload->'rows') order by value->>'code' loop
  code:=item->>'code';number_value:=nullif(item->>'product_number','');product_id:=null;number_id:=null;existing_number:=null;was_created:=false;state:='exact_sku';category:=null;
  select id,sis_product_number into product_id,existing_number from public.products where organization_id=org and sku=code for update;
  if number_value is not null then select id into number_id from public.products where organization_id=org and sis_product_number=number_value for update;end if;
  if (product_id is not null and number_id is not null and product_id<>number_id)
   or(product_id is not null and existing_number is not null and number_value is not null and existing_number<>number_value)
   or(product_id is null and number_id is not null) then
   state:='identity_conflict';conflicts:=conflicts+1;
  else
   category_name:=nullif(trim(item->>'category'),'');
   if category_name is not null then
    insert into public.categories(organization_id,name) values(org,category_name) on conflict(organization_id,name) do nothing;
    select id into category from public.categories where organization_id=org and name=category_name;
   end if;
   if product_id is null then
    insert into public.products(organization_id,sku,name,category_id,department,sale_price,discount_price,cost_price,created_by,updated_by,
      sis_product_number,sis_source_sha256,sis_source_row,sis_captured_at,sis_stock_semantics)
    values(org,code,item->>'name',category,item->>'department',(item->>'sale_price')::numeric,coalesce((item->>'discount_price')::numeric,0),coalesce((item->>'cost_price')::numeric,0),auth.uid(),auth.uid(),
      number_value,file_hash,(item->>'row')::integer,captured,'external_unreconciled') on conflict(organization_id,sku) do nothing returning id into product_id;
    if found then was_created:=true;state:='new';created:=created+1;
    else
     select id,sis_product_number into product_id,existing_number from public.products where organization_id=org and sku=code for update;
     if existing_number is not null and number_value is not null and existing_number<>number_value then raise exception 'Concurrent SIS identity conflict' using errcode='23505';end if;
    end if;
   end if;
   if not was_created then
    update public.products set name=item->>'name',category_id=coalesce(category,category_id),department=coalesce(item->>'department',department),
     sale_price=(item->>'sale_price')::numeric,discount_price=coalesce((item->>'discount_price')::numeric,discount_price),cost_price=coalesce((item->>'cost_price')::numeric,cost_price),
     sis_product_number=coalesce(number_value,sis_product_number),sis_source_sha256=file_hash,sis_source_row=(item->>'row')::integer,sis_captured_at=captured,
     sis_stock_semantics='external_unreconciled',updated_by=auth.uid(),updated_at=clock_timestamp() where id=product_id;
    updated:=updated+1;
   end if;
  end if;
  insert into momo_sis_catalog_private.catalog(organization_id,code,product_number,source_row,source,captured_at,source_sha256,run_id,match_state,erp_product_id)
  values(org,code,number_value,(item->>'row')::integer,item,captured,file_hash,run,state,case when state='identity_conflict' then null else product_id end)
  on conflict on constraint catalog_pkey do update set product_number=excluded.product_number,source_row=excluded.source_row,source=excluded.source,captured_at=excluded.captured_at,
   source_sha256=excluded.source_sha256,run_id=excluded.run_id,match_state=excluded.match_state,erp_product_id=excluded.erp_product_id;
 end loop;
 result_counts:=jsonb_build_object('total',(payload->>'total_rows')::integer,'accepted',jsonb_array_length(payload->'rows'),'rejected',jsonb_array_length(payload->'rejections'),
   'created',created,'updated',updated,'identity_conflicts',conflicts,'warehouse_stock_writes',0);
 update momo_sis_catalog_private.runs set counts=result_counts where id=run;
 perform momo_core_private.audit('sis.catalog.products_import','sis_import',run::text,result_counts);
 return jsonb_build_object('run_id',run,'counts',result_counts,'replayed',false);
end $$;

create or replace function momo_sis_catalog_private.product_sources(product_ids uuid[]) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor jsonb:=momo_employee_private.actor();org uuid:=(actor->>'organization_id')::uuid;stock_allowed boolean:=public.has_permission('inventory.read') or public.has_permission('inventory.manage');
begin
 if not public.has_permission('products.read') or array_length(product_ids,1)>100 then raise exception 'Product source read denied' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('product_id',c.erp_product_id,'code',c.code,'product_number',c.product_number,'source_sha256',c.source_sha256,
  'source_row',c.source_row,'captured_at',c.captured_at,'stock_semantics','external_unreconciled','warehouse_available',null,
  'exported_stock',case when stock_allowed then (c.source->>'total_stock')::numeric else null end))
  from momo_sis_catalog_private.catalog c where c.organization_id=org and c.erp_product_id=any(product_ids)),'[]'::jsonb);
end $$;
create or replace function public.core_sis_import_context() returns jsonb language plpgsql stable security definer set search_path='' as $$declare org uuid:=momo_sis_catalog_private.import_admin();begin return jsonb_build_object('organization_id',org,'actor_id',auth.uid(),'can_import',true);end $$;
revoke all on function public.core_sis_import_context() from public,anon,authenticated,service_role;
grant execute on function public.core_sis_import_context() to authenticated;
create or replace function public.core_import_sis_catalog(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_sis_catalog_private.import_products(payload)$$;
create or replace function public.core_sis_product_sources(product_ids uuid[]) returns jsonb language sql stable security invoker set search_path='' as $$select momo_sis_catalog_private.product_sources(product_ids)$$;
revoke all on function momo_sis_catalog_private.import_admin(),momo_sis_catalog_private.import_products(jsonb),momo_sis_catalog_private.product_sources(uuid[]) from public,anon,authenticated,service_role;
grant execute on function momo_sis_catalog_private.import_products(jsonb),momo_sis_catalog_private.product_sources(uuid[]) to authenticated;
revoke all on function public.core_import_sis_catalog(jsonb),public.core_sis_product_sources(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.core_import_sis_catalog(jsonb),public.core_sis_product_sources(uuid[]) to authenticated;
notify pgrst,'reload schema';
