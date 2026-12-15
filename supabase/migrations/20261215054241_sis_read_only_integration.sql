-- SIS manual read mode. Additive and disabled for network writes by design.
-- No credentials, stock changes, core catalogue changes, orders or cash writes.
create schema momo_sis_private;
revoke all on schema momo_sis_private from public,anon,authenticated,service_role;
create table momo_sis_private.settings(
 organization_id uuid primary key references public.organizations(id) on delete restrict,
 auto_enabled boolean not null default false check(not auto_enabled),
 order_time time not null default '21:10',timezone text not null default 'Asia/Ulaanbaatar' check(timezone='Asia/Ulaanbaatar'),
 read_interval_minutes integer not null default 60 check(read_interval_minutes=60),
 provider_configured boolean not null default false check(not provider_configured),
 outbound_verified boolean not null default false check(not outbound_verified),
 updated_by uuid references public.profiles(id) on delete restrict,updated_at timestamptz not null default clock_timestamp()
);
create table momo_sis_private.runs(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 kind text not null check(kind in('catalog_import','read_request','settings')),
 status text not null check(status in('succeeded','blocked','failed')),
 source_file_name text,source_sha256 text check(source_sha256 ~ '^[a-f0-9]{64}$'),payload_sha256 text check(payload_sha256 ~ '^[a-f0-9]{64}$'),
 captured_at timestamptz,counts jsonb not null default '{}',error_code text,
 actor_id uuid not null references public.profiles(id) on delete restrict,created_at timestamptz not null default clock_timestamp(),
 unique(organization_id,id)
);
create unique index sis_runs_file_once on momo_sis_private.runs(organization_id,source_sha256) where kind='catalog_import';
create table momo_sis_private.import_rejections(
 organization_id uuid not null references public.organizations(id) on delete restrict,run_id uuid not null,source_row integer not null check(source_row>=2),
 error_code text not null,message text not null,primary key(run_id,source_row),
 foreign key(organization_id,run_id) references momo_sis_private.runs(organization_id,id)
);
create table momo_sis_private.catalog(
 organization_id uuid not null references public.organizations(id) on delete restrict,code text not null,
 source jsonb not null check(jsonb_typeof(source)='object'),field_captured_at jsonb not null default '{}',
 captured_at timestamptz not null,run_id uuid not null,
 match_state text not null check(match_state in('exact_sku','exact_barcode','unmatched','identity_conflict')),
 erp_product_id uuid references public.products(id) on delete restrict,
 updated_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,code),foreign key(organization_id,run_id) references momo_sis_private.runs(organization_id,id)
);
create unique index sis_catalog_barcode_unique on momo_sis_private.catalog(organization_id,(source->>'barcode')) where nullif(source->>'barcode','') is not null;
create index sis_catalog_list_order on momo_sis_private.catalog(organization_id,code);
create table momo_sis_private.order_identity(
 organization_id uuid not null references public.organizations(id) on delete restrict,
 erp_order_id uuid not null references public.orders(id) on delete restrict,sis_order_id text not null,
 verified_at timestamptz not null,verified_by uuid not null references public.profiles(id) on delete restrict,
 primary key(organization_id,erp_order_id),unique(organization_id,sis_order_id)
);
create table momo_sis_private.delivery_snapshots(
 organization_id uuid not null references public.organizations(id) on delete restrict,sis_order_id text not null,
 source_status text not null,canonical_status text check(canonical_status in('confirmed','preparing','in_transit','delivered','deferred','cancelled','returned')),
 mapping_verified boolean not null default false,source_updated_at timestamptz,captured_at timestamptz not null,
 source jsonb not null default '{}',primary key(organization_id,sis_order_id),
 check(not mapping_verified or canonical_status is not null)
);
create table momo_sis_private.outbox(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 kind text not null check(kind in('lead','order')),erp_id uuid not null,idempotency_key text not null,
 payload jsonb not null,payload_sha256 text not null check(payload_sha256 ~ '^[a-f0-9]{64}$'),
 state text not null default 'blocked' check(state in('pending','sending','succeeded','retryable','needs_reconciliation','blocked')),
 sis_id text,attempts integer not null default 0 check(attempts>=0),cutoff_at timestamptz not null,
 next_attempt_at timestamptz,claimed_at timestamptz,completed_at timestamptz,last_error_code text,
 reconciliation_sha256 text check(reconciliation_sha256 ~ '^[a-f0-9]{64}$'),
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(organization_id,kind,erp_id),unique(organization_id,idempotency_key),unique(organization_id,kind,sis_id),
 check(state<>'succeeded' or nullif(sis_id,'') is not null),
 check(state<>'needs_reconciliation' or next_attempt_at is null)
);
do $$declare name text;begin
 foreach name in array array['settings','runs','import_rejections','catalog','order_identity','delivery_snapshots','outbox'] loop
  execute format('alter table momo_sis_private.%I enable row level security',name);
  execute format('revoke all on momo_sis_private.%I from public,anon,authenticated,service_role',name);
 end loop;
end $$;
create function momo_sis_private.guard_outbox() returns trigger language plpgsql set search_path='' as $$begin
 if (new.organization_id,new.kind,new.erp_id,new.idempotency_key,new.payload,new.payload_sha256,new.cutoff_at)
  is distinct from (old.organization_id,old.kind,old.erp_id,old.idempotency_key,old.payload,old.payload_sha256,old.cutoff_at) then
  raise exception 'SIS outbound request identity and payload are immutable' using errcode='23514';end if;
 if old.state='needs_reconciliation' and new.state not in('needs_reconciliation','blocked') and new.reconciliation_sha256 is null then
  raise exception 'SIS unknown outcome requires reconciliation before retry' using errcode='23514';end if;
 if old.state='succeeded' and (new.state<>'succeeded' or new.sis_id is distinct from old.sis_id) then raise exception 'SIS sent identity is immutable' using errcode='23514';end if;
 return new;
end $$;
create trigger sis_outbox_immutable before update on momo_sis_private.outbox for each row execute function momo_sis_private.guard_outbox();

-- Every entry point derives tenant from a live stored session and a protected
-- core Admin role. Caller-supplied tenant, secret and permission fields fail.
create function momo_sis_private.admin_org() returns uuid language plpgsql stable security definer set search_path='' as $$
declare actor jsonb:=momo_employee_private.management_actor();begin
 perform momo_employee_private.require_settings_capability('settings.system_manage');
 if (actor->>'management_level')::integer<>4 or not momo_employee_private.is_global_role_admin(auth.uid()) then
  raise exception 'Core Admin required for SIS integration' using errcode='42501';end if;
 if not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id
  where ur.user_id=auth.uid() and r.organization_id=(actor->>'organization_id')::uuid and r.is_active and r.is_core_admin and r.hierarchy_level=4) then
  raise exception 'Active core Admin role required for SIS integration' using errcode='42501';end if;
 return (actor->>'organization_id')::uuid;
end $$;
create function momo_sis_private.check_object(value jsonb,allowed text[]) returns void language plpgsql immutable set search_path='' as $$begin
 if jsonb_typeof(value) is distinct from 'object' or exists(select 1 from jsonb_object_keys(value) key where not key=any(allowed)) then
  raise exception 'Invalid SIS payload fields' using errcode='22023';end if;
end $$;
create function momo_sis_private.status() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();cfg momo_sis_private.settings;history jsonb;counts jsonb;last_at timestamptz;begin
 select * into cfg from momo_sis_private.settings where organization_id=org;
 select max(created_at) filter(where status='succeeded' and kind='catalog_import') into last_at from momo_sis_private.runs where organization_id=org;
 select jsonb_build_object('catalog_imported',coalesce(sum((r.counts->>'imported')::integer) filter(where r.kind='catalog_import'),0),
  'products_updated',0,'products_matched',coalesce((select count(*) from momo_sis_private.catalog where organization_id=org and match_state in('exact_sku','exact_barcode')),0),
  'products_staged',coalesce((select count(*) from momo_sis_private.catalog where organization_id=org and match_state in('unmatched','identity_conflict')),0),
  'orders_sent',coalesce((select count(*) from momo_sis_private.outbox where organization_id=org and kind='order' and state='succeeded'),0),
  'leads_sent',coalesce((select count(*) from momo_sis_private.outbox where organization_id=org and kind='lead' and state='succeeded'),0))
 into counts from momo_sis_private.runs r where r.organization_id=org;
 select coalesce(jsonb_agg(value order by created_at desc),'[]') into history from(
  select jsonb_build_object('id',r.id,'kind',r.kind,'status',r.status,'created_at',r.created_at,'captured_at',r.captured_at,'counts',r.counts,'error_code',r.error_code) value,r.created_at
  from momo_sis_private.runs r where r.organization_id=org order by r.created_at desc limit 30) h;
 return jsonb_build_object('version',1,'mode','manual_import','connection_status','manual_import_ready',
  'settings',jsonb_build_object('auto_enabled',false,'order_time',coalesce(to_char(cfg.order_time,'HH24:MI'),'21:10'),'timezone','Asia/Ulaanbaatar',
   'read_interval_minutes',60,'provider_configured',false,'outbound_verified',false),
  'last_success_at',last_at,'next_read_at',null,'next_orders_at',null,'counts',counts,
  'catalog_total',(select count(*) from momo_sis_private.catalog where organization_id=org),'history',history,
  'errors',coalesce((select jsonb_agg(value) from(
   select jsonb_build_object('code',e.error_code,'source_row',e.source_row,'message',e.message,'run_id',e.run_id) value
   from momo_sis_private.import_rejections e join momo_sis_private.runs r on r.id=e.run_id and r.organization_id=e.organization_id
   where e.organization_id=org order by r.created_at desc,e.source_row limit 100) e),'[]')||
   coalesce((select jsonb_agg(jsonb_build_object('code','identity_conflict','product_code',code,'message','SIS and ERP product identity conflict')) from(select code from momo_sis_private.catalog where organization_id=org and match_state='identity_conflict' order by code limit 50) e),'[]'),
  'blockers',jsonb_build_array('official_api_contract_required','delivery_status_mapping_required','controlled_outbound_verification_required','server_schedule_not_enabled'),
  'core_catalog_updates_enabled',false,'core_inventory_updates_enabled',false);
end $$;
create function momo_sis_private.save_settings(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();time_value text;begin
 perform momo_sis_private.check_object(payload,array['order_time','auto_enabled','read_interval_minutes']);
 if payload?'auto_enabled' and (jsonb_typeof(payload->'auto_enabled') is distinct from 'boolean' or (payload->>'auto_enabled')::boolean) then
  raise exception 'Official API and controlled outbound verification required before enabling automation' using errcode='22023';end if;
 if payload?'read_interval_minutes' and payload->'read_interval_minutes'<>'60'::jsonb then raise exception 'Only hourly reads are prepared' using errcode='22023';end if;
 time_value:=payload->>'order_time';
 if payload?'order_time' and (jsonb_typeof(payload->'order_time') is distinct from 'string' or time_value !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') then raise exception 'Invalid SIS order time' using errcode='22023';end if;
 insert into momo_sis_private.settings(organization_id,order_time,updated_by) values(org,coalesce(time_value::time,'21:10'),auth.uid())
 on conflict(organization_id) do update set order_time=coalesce(time_value::time,momo_sis_private.settings.order_time),updated_by=auth.uid(),updated_at=clock_timestamp();
 insert into momo_sis_private.runs(organization_id,kind,status,actor_id) values(org,'settings','succeeded',auth.uid());
 return momo_sis_private.status();
end $$;
create function momo_sis_private.request_sync(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();request_id uuid;begin
 perform momo_sis_private.check_object(payload,array['kind','scope']);
 if coalesce(payload->>'kind','read')<>'read' or coalesce(payload->>'scope','all') not in('catalog','deliveries','all') then raise exception 'Only SIS reads can be requested' using errcode='22023';end if;
 insert into momo_sis_private.runs(organization_id,kind,status,error_code,actor_id) values(org,'read_request','blocked','official_api_contract_required',auth.uid()) returning id into request_id;
 return jsonb_build_object('status','blocked','reason','official_api_contract_required','request_id',request_id);
end $$;

create function momo_sis_private.import_catalog(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();item jsonb;field text;value text;file_hash text;body_hash text;captured timestamptz;
 previous momo_sis_private.runs;run_id uuid:=gen_random_uuid();matched integer:=0;staged integer:=0;conflicts integer:=0;row_count integer;rejected jsonb;rejected_count integer;source_total integer;error_message text;
 product_id uuid;sku_id uuid;sku_barcode text;barcode_sku text;barcode_id uuid;match_value text;barcode_count integer;existing momo_sis_private.catalog;result jsonb;field_times jsonb;
begin
 perform momo_sis_private.check_object(payload,array['source_file_name','source_sha256','rows','captured_at','rejected_rows','source_total']);
 if octet_length(payload::text)>4194304 or jsonb_typeof(payload->'rows') is distinct from 'array' or jsonb_array_length(payload->'rows')>5000 then raise exception 'SIS import supports up to 5000 rows, max 4 MiB' using errcode='22023';end if;
 rejected:=coalesce(payload->'rejected_rows','[]');
 if jsonb_typeof(rejected) is distinct from 'array' or jsonb_array_length(rejected)>5000 then raise exception 'Invalid SIS rejected row receipts' using errcode='22023';end if;
 rejected_count:=jsonb_array_length(rejected);row_count:=jsonb_array_length(payload->'rows');
 if row_count+rejected_count not between 1 and 5000 then raise exception 'SIS source requires 1-5000 total rows' using errcode='22023';end if;
 if payload?'source_total' and (jsonb_typeof(payload->'source_total') is distinct from 'number' or (payload->>'source_total') !~ '^[0-9]{1,4}$') then raise exception 'Invalid SIS source total' using errcode='22023';end if;
 source_total:=coalesce((payload->>'source_total')::integer,row_count+rejected_count);
 if source_total<>row_count+rejected_count then raise exception 'SIS accepted and rejected counts must equal source total' using errcode='22023';end if;
 for item in select row from jsonb_array_elements(rejected) row loop
  perform momo_sis_private.check_object(item,array['row','code','message']);
  if jsonb_typeof(item->'row') is distinct from 'number' or (item->>'row') !~ '^[0-9]{1,6}$' or (item->>'row')::integer<2 then raise exception 'Invalid SIS rejected source row' using errcode='22023';end if;
  if jsonb_typeof(item->'code') is distinct from 'string' or item->>'code' not in('row_shape','invalid_sku','invalid_name','invalid_category','invalid_section','invalid_product_number','invalid_stock','invalid_price','invalid_cost','invalid_discountPrice','duplicate_sku','duplicate_barcode') then raise exception 'Unknown SIS import rejection code' using errcode='22023';end if;
  if item?'message' and (jsonb_typeof(item->'message') is distinct from 'string' or length(item->>'message')>300) then raise exception 'Invalid SIS rejection message' using errcode='22023';end if;
 end loop;
 if (select count(distinct row->>'row') from jsonb_array_elements(rejected) row)<>rejected_count then raise exception 'Duplicate SIS rejected source row' using errcode='23505';end if;
 if jsonb_typeof(payload->'source_file_name') is distinct from 'string' or length(trim(payload->>'source_file_name')) not between 1 and 240 or (payload->>'source_file_name') ~ '[[:cntrl:]]' then raise exception 'Invalid SIS source file name' using errcode='22023';end if;
 file_hash:=payload->>'source_sha256';if jsonb_typeof(payload->'source_sha256') is distinct from 'string' or file_hash !~ '^[a-f0-9]{64}$' then raise exception 'SIS source SHA256 required' using errcode='22023';end if;
 if jsonb_typeof(payload->'captured_at') is distinct from 'string' or (payload->>'captured_at') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then raise exception 'SIS captured_at requires timezone' using errcode='22023';end if;
 captured:=(payload->>'captured_at')::timestamptz;
 if not isfinite(captured) or captured>clock_timestamp()+interval '5 minutes' then raise exception 'Invalid SIS capture timestamp' using errcode='22023';end if;
 body_hash:=encode(sha256(convert_to(jsonb_build_object('rows',payload->'rows','rejected_rows',rejected,'source_total',source_total)::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended('momo-sis-import:'||org::text,0));
 select * into previous from momo_sis_private.runs where organization_id=org and kind='catalog_import' and source_sha256=file_hash;
 if found then
  if previous.payload_sha256<>body_hash then raise exception 'Source hash already imported with a different normalized payload' using errcode='23505';end if;
  return previous.counts||jsonb_build_object('run_id',previous.id,'replayed',true);
 end if;
 if (select count(distinct trim(row->>'code')) from jsonb_array_elements(payload->'rows') row)<>row_count then raise exception 'Duplicate or missing SIS product code' using errcode='23505';end if;
 if exists(select 1 from jsonb_array_elements(payload->'rows') row where nullif(row->>'barcode','') is not null group by row->>'barcode' having count(*)>1) then raise exception 'Duplicate SIS barcode' using errcode='23505';end if;
 -- Validate the complete batch before applying even private projections.
 for item in select row from jsonb_array_elements(payload->'rows') row loop
  perform momo_sis_private.check_object(item,array['code','name','barcode','category','department','sale_price','discount_price','cost_price','total_stock','image_url','active','warehouse_stocks','product_number','source_created_at']);
  foreach field in array array['code','name'] loop
   value:=item->>field;if jsonb_typeof(item->field) is distinct from 'string' or length(value) not between 1 and (case when field='code' then 200 else 500 end) or value<>trim(value) or value ~ '[[:cntrl:]]' then raise exception 'Invalid SIS required text field' using errcode='22023';end if;
  end loop;
  foreach field in array array['barcode','category','department','product_number','source_created_at'] loop
   if item?field and item->field<>'null'::jsonb and (jsonb_typeof(item->field) is distinct from 'string' or length(item->>field)>500 or (item->>field)<>trim(item->>field) or (item->>field) ~ '[[:cntrl:]]') then raise exception 'Invalid SIS metadata field' using errcode='22023';end if;
  end loop;
  foreach field in array array['sale_price','discount_price','cost_price','total_stock'] loop
   if item?field and item->field<>'null'::jsonb then
    if jsonb_typeof(item->field) is distinct from 'number' then raise exception 'Invalid SIS numeric field' using errcode='22023';end if;
    if (item->>field)::numeric<0 or (item->>field)::numeric>999999999999.99 or round((item->>field)::numeric,case when field='total_stock' then 3 else 2 end)<>(item->>field)::numeric then raise exception 'SIS numeric field outside supported range' using errcode='22023';end if;
   end if;
  end loop;
  if item?'active' and item->'active'<>'null'::jsonb and jsonb_typeof(item->'active') is distinct from 'boolean' then raise exception 'Invalid SIS active flag' using errcode='22023';end if;
  if item?'image_url' and item->'image_url'<>'null'::jsonb and (jsonb_typeof(item->'image_url') is distinct from 'string' or length(item->>'image_url')>2000 or (item->>'image_url') !~ '^https://[A-Za-z0-9][A-Za-z0-9.:-]*([/?#][^[:space:]\\]*)?$' or split_part(item->>'image_url','/',3) ~ '@') then raise exception 'Invalid SIS HTTPS image URL' using errcode='22023';end if;
  if item?'warehouse_stocks' and item->'warehouse_stocks'<>'null'::jsonb then
   if jsonb_typeof(item->'warehouse_stocks') is distinct from 'array' or jsonb_array_length(item->'warehouse_stocks')>200 then raise exception 'Invalid SIS warehouse stock collection' using errcode='22023';end if;
   if exists(select 1 from jsonb_array_elements(item->'warehouse_stocks') w where jsonb_typeof(w) is distinct from 'object' or nullif(w->>'code','') is null or jsonb_typeof(w->'stock') is distinct from 'number' or (w->>'stock')::numeric<0) then raise exception 'Invalid SIS warehouse stock row' using errcode='22023';end if;
  end if;
 end loop;
 insert into momo_sis_private.runs(id,organization_id,kind,status,source_file_name,source_sha256,payload_sha256,captured_at,actor_id)
 values(run_id,org,'catalog_import','succeeded',payload->>'source_file_name',file_hash,body_hash,captured,auth.uid());
 for item in select row from jsonb_array_elements(rejected) row loop
  error_message:=case item->>'code' when 'duplicate_sku' then 'Duplicate product code requires identity review' when 'duplicate_barcode' then 'Duplicate barcode requires identity review' when 'invalid_stock' then 'Invalid stock quantity' when 'invalid_price' then 'Invalid product price' when 'invalid_cost' then 'Invalid product cost' when 'invalid_discountPrice' then 'Invalid discount price' when 'invalid_sku' then 'Missing or invalid product code' when 'invalid_name' then 'Missing or invalid product name' when 'invalid_category' then 'Invalid product category' when 'invalid_section' then 'Invalid product department' when 'invalid_product_number' then 'Invalid source product number' else 'Invalid source row requires review' end;
  insert into momo_sis_private.import_rejections(organization_id,run_id,source_row,error_code,message) values(org,run_id,(item->>'row')::integer,item->>'code',error_message);
 end loop;
 for item in select row from jsonb_array_elements(payload->'rows') row loop
  select * into existing from momo_sis_private.catalog where organization_id=org and code=item->>'code';
  if found and existing.captured_at>captured then raise exception 'Older SIS capture cannot replace newer snapshot' using errcode='40001';end if;
  select coalesce(jsonb_object_agg(key,to_jsonb(captured)),'{}') into field_times from jsonb_object_keys(jsonb_strip_nulls(item)) key;
  -- An omitted or null export column is unavailable, never an instruction to clear it.
  item:=coalesce(existing.source,'{}')||jsonb_strip_nulls(item);
  select id,nullif(to_jsonb(p)->>'barcode','') into sku_id,sku_barcode from public.products p where organization_id=org and sku=item->>'code';
  select count(*),min(id::text)::uuid into barcode_count,barcode_id from public.products where organization_id=org and nullif(item->>'barcode','') is not null and nullif(to_jsonb(products)->>'barcode','')=item->>'barcode';
  select sku into barcode_sku from public.products where id=barcode_id and organization_id=org;
  product_id:=null;match_value:='unmatched';
  if barcode_count>1 or (sku_id is not null and barcode_id is not null and sku_id<>barcode_id)
   or (sku_id is not null and sku_barcode is not null and nullif(item->>'barcode','') is not null and sku_barcode<>item->>'barcode')
   or (sku_id is null and barcode_id is not null and nullif(barcode_sku,'') is not null and barcode_sku<>item->>'code') then match_value:='identity_conflict';
  elsif sku_id is not null then product_id:=sku_id;match_value:='exact_sku';
  elsif barcode_count=1 then product_id:=barcode_id;match_value:='exact_barcode';end if;
  if product_id is not null and exists(select 1 from momo_sis_private.catalog where organization_id=org and erp_product_id=product_id and code<>item->>'code') then product_id:=null;match_value:='identity_conflict';end if;
  if match_value='identity_conflict' then conflicts:=conflicts+1;end if;
  if match_value in('exact_sku','exact_barcode') then matched:=matched+1;else staged:=staged+1;end if;
  insert into momo_sis_private.catalog(organization_id,code,source,field_captured_at,captured_at,run_id,match_state,erp_product_id)
   values(org,item->>'code',item,coalesce(existing.field_captured_at,'{}')||field_times,captured,run_id,match_value,product_id)
   on conflict(organization_id,code) do update set source=excluded.source,field_captured_at=excluded.field_captured_at,captured_at=excluded.captured_at,run_id=excluded.run_id,match_state=excluded.match_state,erp_product_id=excluded.erp_product_id,updated_at=clock_timestamp();
 end loop;
 result:=jsonb_build_object('imported',row_count,'matched',matched,'updated',0,'staged',staged,'errors',rejected_count+conflicts,'source_total',source_total);
 update momo_sis_private.runs set counts=result where id=run_id;
 return result||jsonb_build_object('run_id',run_id,'replayed',false);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid SIS input format' using errcode='22023';
end $$;
create function momo_sis_private.catalog_list(payload jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_sis_private.admin_org();page_limit integer;page_offset integer;term text;rows_value jsonb;total_count bigint;begin
 perform momo_sis_private.check_object(payload,array['limit','offset','search']);
 if (payload?'limit' and (jsonb_typeof(payload->'limit') is distinct from 'number' or (payload->>'limit') !~ '^[0-9]{1,3}$')) or
  (payload?'offset' and (jsonb_typeof(payload->'offset') is distinct from 'number' or (payload->>'offset') !~ '^[0-9]{1,6}$')) or
  (payload?'search' and jsonb_typeof(payload->'search') is distinct from 'string') then raise exception 'Invalid SIS catalogue page' using errcode='22023';end if;
 page_limit:=coalesce((payload->>'limit')::integer,50);page_offset:=coalesce((payload->>'offset')::integer,0);term:=coalesce(payload->>'search','');
 if page_limit not between 1 and 100 or page_offset not between 0 and 100000 or length(term)>200 then raise exception 'Invalid SIS catalogue bounds' using errcode='22023';end if;
 select count(*) into total_count from momo_sis_private.catalog c where c.organization_id=org and (term='' or position(lower(term) in lower(c.code||' '||coalesce(c.source->>'name','')||' '||coalesce(c.source->>'barcode','')))>0);
 select coalesce(jsonb_agg(value order by code),'[]') into rows_value from(
  select c.code,c.source||jsonb_build_object('captured_at',c.captured_at,'field_captured_at',c.field_captured_at,'match_state',c.match_state,'erp_product_id',c.erp_product_id,'erp_name',p.name,'erp_sale_price',p.sale_price) value
  from momo_sis_private.catalog c left join public.products p on p.id=c.erp_product_id and p.organization_id=c.organization_id
  where c.organization_id=org and (term='' or position(lower(term) in lower(c.code||' '||coalesce(c.source->>'name','')||' '||coalesce(c.source->>'barcode','')))>0)
  order by c.code limit page_limit offset page_offset) s;
 return jsonb_build_object('rows',rows_value,'total',total_count,'limit',page_limit,'offset',page_offset,'source','sis','core_updates_enabled',false);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'Invalid SIS catalogue page' using errcode='22023';end $$;

create function public.sis_connection_status() returns jsonb language sql stable security invoker set search_path='' as $$select momo_sis_private.status()$$;
create function public.sis_save_settings(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_sis_private.save_settings(payload)$$;
create function public.sis_import_catalog(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_sis_private.import_catalog(payload)$$;
create function public.sis_request_sync(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_sis_private.request_sync(payload)$$;
create function public.sis_catalog_list(payload jsonb default '{}') returns jsonb language sql stable security invoker set search_path='' as $$select momo_sis_private.catalog_list(payload)$$;
revoke all on all functions in schema momo_sis_private from public,anon,authenticated,service_role;
revoke all on function public.sis_connection_status(),public.sis_save_settings(jsonb),public.sis_import_catalog(jsonb),public.sis_request_sync(jsonb),public.sis_catalog_list(jsonb) from public,anon,authenticated,service_role;
grant usage on schema momo_sis_private to authenticated;
grant execute on function momo_sis_private.status(),momo_sis_private.save_settings(jsonb),momo_sis_private.import_catalog(jsonb),momo_sis_private.request_sync(jsonb),momo_sis_private.catalog_list(jsonb),
 public.sis_connection_status(),public.sis_save_settings(jsonb),public.sis_import_catalog(jsonb),public.sis_request_sync(jsonb),public.sis_catalog_list(jsonb) to authenticated;
