-- Extend the existing canonical Messenger store and ERP records. No Meta send.
create schema momo_sales_private;
revoke all on schema momo_sales_private from public,anon,authenticated,service_role;
create table momo_sales_private.page_policies(
 organization_id uuid not null references public.organizations(id),page_id uuid primary key references public.facebook_pages(id),
 enabled boolean not null default false,auto_order_enabled boolean not null default false,
 warehouse_id uuid references public.warehouses(id),assignee_id uuid references public.profiles(id),
 delivery_fee_urban numeric(14,2) check(delivery_fee_urban>=0),delivery_fee_regional numeric(14,2) check(delivery_fee_regional>=0),
 updated_by uuid references public.profiles(id),updated_at timestamptz not null default clock_timestamp()
);
create table momo_sales_private.cycles(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 namespace_id uuid not null,conversation_id uuid not null,first_message_id uuid not null,last_basis_id uuid,last_seq bigint not null default 0,
 active boolean not null default true,state text not null default 'collecting' check(state in('collecting','regional','converted','review')),
 details jsonb not null default '{}',quote jsonb,quote_at timestamptz,quote_reply_id uuid,
 lead_id uuid references public.leads(id),lead_updated_at timestamptz,order_id uuid references public.orders(id),
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(namespace_id,conversation_id,first_message_id)
);
create unique index sales_current_cycle on momo_sales_private.cycles(namespace_id,conversation_id) where active;
create table momo_sales_private.receipts(
 namespace_id uuid not null,operation_id text not null,payload_sha256 text not null,response jsonb not null,
 created_at timestamptz not null default clock_timestamp(),primary key(namespace_id,operation_id)
);
-- A different worker operation cannot create a second draft for one basis.
create table momo_sales_private.basis_receipts(
 namespace_id uuid not null,conversation_id uuid not null,basis_id uuid not null,response jsonb not null,
 created_at timestamptz not null default clock_timestamp(),primary key(namespace_id,conversation_id,basis_id)
);
alter table public.leads add column origin text not null default 'legacy' check(origin in('legacy','manual','messenger_ai'));
alter table public.leads alter column origin set default 'manual';
alter table public.leads add column sales_cycle_id uuid unique references momo_sales_private.cycles(id);
alter table public.leads add column source_conversation_id uuid;
alter table public.leads add column source_post_id text;
alter table public.leads add column source_snapshot jsonb not null default '{}';
alter table public.leads add column order_intent jsonb not null default '{}';
alter table public.leads add column regional_required boolean not null default false;
alter table public.leads add column regional_status text not null default 'new' check(regional_status in('new','incomplete','payment_pending','payment_review','payment_verified','converted','cancelled'));
alter table public.leads add column calling boolean not null default false;
alter table public.leads add column calling_started_at timestamptz;
alter table public.orders add column origin text not null default 'legacy' check(origin in('legacy','manual','messenger_ai'));
alter table public.orders alter column origin set default 'manual';
alter table public.orders add column sales_cycle_id uuid unique references momo_sales_private.cycles(id);
alter table public.orders add column source_conversation_id uuid;
alter table public.orders add column source_post_id text;
alter table public.orders add column source_snapshot jsonb not null default '{}';
do $$declare n text;begin foreach n in array array['page_policies','cycles','receipts','basis_receipts'] loop
 execute format('alter table momo_sales_private.%I enable row level security',n);
 execute format('revoke all on momo_sales_private.%I from public,anon,authenticated,service_role',n);
end loop;end $$;

create function momo_sales_private.bound(ns uuid,org uuid,erp_page uuid,meta_page text,actor uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$begin
 if meta_page='574979225690328' or to_regclass('momo_messaging.phase9_registry') is null then return false;end if;
 return exists(select 1 from momo_messaging.phase9_registry g join momo_messaging.namespaces n on n.id=g.namespace_id
  join public.facebook_pages p on p.id=g.erp_page_id and p.organization_id=g.organization_id
  join public.profiles a on a.id=g.runtime_actor and a.organization_id=g.organization_id and a.status='active'
  where g.namespace_id=ns and g.organization_id=org and g.erp_page_id=erp_page and g.page_id=meta_page and g.runtime_actor=actor
   and (n.organization_id,n.erp_page_id,n.page_id)=(org,erp_page,meta_page)
   and g.active and not n.restore_only and p.is_active and p.external_page_id=meta_page and p.connection_status='connected')
  and momo_social_private.user_has_permission(actor,org,'leads.create')
  and momo_social_private.user_has_permission(actor,org,'social_inbox.reply_draft');
end $$;
create function momo_sales_private.fail(code text) returns void language plpgsql set search_path='' as $$
begin raise exception using errcode='P0001',message='PHASE9:'||code;end $$;
-- Mongolian case folding must also work on a C-locale PostgreSQL cluster.
create function momo_sales_private.fold(value text) returns text language sql immutable set search_path='' as $$
 select lower(translate(value,'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯӨҮ','абвгдеёжзийклмнопрстуфхцчшщъыьэюяөү'))
$$;

create function momo_sales_private.quote_matches(q jsonb,p public.products,qty integer,fee numeric,phone_value text,address_value text,locality text) returns boolean
language plpgsql stable set search_path='' as $$
declare price numeric:=case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end;
begin
 if jsonb_typeof(q) is distinct from 'object' or p.id is null or qty is null or fee is null or phone_value is null or address_value is null or locality<>'urban' then return false;end if;
 return coalesce(q->>'productId'=p.id::text and jsonb_typeof(q->'quantity')='number' and (q->>'quantity')::numeric=qty
  and jsonb_typeof(q->'unitPrice')='number' and (q->>'unitPrice')::numeric=price
  and jsonb_typeof(q->'deliveryFee')='number' and (q->>'deliveryFee')::numeric=fee
  and jsonb_typeof(q->'total')='number' and (q->>'total')::numeric=price*qty+fee
  and q->>'phone'=phone_value and q->>'address'=address_value and q->>'locality'='urban'
  and (q->>'productUpdatedAt')::timestamptz=p.updated_at and q->>'fingerprint' ~ '^[a-f0-9]{64}$',false);
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then return false;
end $$;
create function momo_sales_private.configure(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;pid uuid:=(payload->>'page_id')::uuid;pol momo_sales_private.page_policies;field text;begin
 perform momo_employee_private.require_settings_capability('settings.system_manage');
 perform momo_core_private.check_payload(payload,array['page_id','enabled','auto_order_enabled','warehouse_id','assignee_id','delivery_fee_urban','delivery_fee_regional']);
 if not exists(select 1 from public.facebook_pages where id=pid and organization_id=org and is_active and external_page_id is distinct from '574979225690328') then raise exception 'Active non-paused Page required' using errcode='42501';end if;
 foreach field in array array['enabled','auto_order_enabled'] loop if payload?field and jsonb_typeof(payload->field) is distinct from 'boolean' then raise exception 'Boolean setting required' using errcode='22023';end if;end loop;
 foreach field in array array['delivery_fee_urban','delivery_fee_regional'] loop if payload?field and payload->field<>'null'::jsonb and
  (jsonb_typeof(payload->field) is distinct from 'number' or (payload->>field)::numeric<0 or (payload->>field)::numeric>=1e12 or round((payload->>field)::numeric,2)<>(payload->>field)::numeric) then raise exception 'Verified MNT delivery fee required' using errcode='22023';end if;end loop;
 if not exists(select 1 from public.warehouses where id=(payload->>'warehouse_id')::uuid and organization_id=org and is_active) or
  not exists(select 1 from public.profiles where id=(payload->>'assignee_id')::uuid and organization_id=org and status='active') then raise exception 'Active tenant warehouse and responsible employee required' using errcode='22023';end if;
 if coalesce((payload->>'enabled')::boolean,false) and not exists(select 1 from public.facebook_pages where id=pid and connection_status='connected' and external_page_id is not null) then raise exception 'Page connection must be verified first' using errcode='23514';end if;
 insert into momo_sales_private.page_policies(organization_id,page_id,enabled,auto_order_enabled,warehouse_id,assignee_id,delivery_fee_urban,delivery_fee_regional,updated_by)
 values(org,pid,coalesce((payload->>'enabled')::boolean,false),coalesce((payload->>'auto_order_enabled')::boolean,false),(payload->>'warehouse_id')::uuid,(payload->>'assignee_id')::uuid,(payload->>'delivery_fee_urban')::numeric,(payload->>'delivery_fee_regional')::numeric,auth.uid())
 on conflict(page_id) do update set enabled=excluded.enabled,auto_order_enabled=excluded.auto_order_enabled,warehouse_id=excluded.warehouse_id,assignee_id=excluded.assignee_id,delivery_fee_urban=excluded.delivery_fee_urban,delivery_fee_regional=excluded.delivery_fee_regional,updated_by=auth.uid(),updated_at=clock_timestamp() returning * into pol;
 return to_jsonb(pol)||jsonb_build_object('auto_reply_enabled',false,'sis_sync_enabled',false);
end $$;

create function momo_sales_private.execute(ns uuid,org uuid,erp_page uuid,meta_page text,actor uuid,op text,args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare pol momo_sales_private.page_policies;conv record;ctx record;cy momo_sales_private.cycles;prev momo_sales_private.receipts;
 msg record;cid uuid;basis uuid;requested_basis uuid;proposal jsonb;d jsonb;q jsonb;p public.products;w public.warehouses;person public.profiles;l public.leads;o public.orders;
 route text;fingerprint text;request_operation text;phone_value text;address_value text;qty integer;unit_price numeric;fee numeric;total numeric;available integer;
 seq_value bigint;cycle_first_seq bigint;message_rows jsonb;catalog_rows jsonb;result jsonb;reply_id uuid;line_id uuid;quote_presented boolean:=false;first_message uuid;
 regional boolean:=false;urban boolean:=false;stored_quote_matches boolean:=false;new_quote_valid boolean:=false;reply_text text;phone_pattern text;message_count integer;text_size bigint;
begin
 if op not in('sales_pending','sales_context','sales_apply') then perform momo_sales_private.fail('invalid_operation');end if;
 if not momo_sales_private.bound(ns,org,erp_page,meta_page,actor) then perform momo_sales_private.fail('binding_mismatch');end if;
 select * into pol from momo_sales_private.page_policies where page_id=erp_page and organization_id=org for share;
 if not coalesce(pol.enabled,false) then
  if op='sales_apply' then perform momo_sales_private.fail('feature_disabled');end if;
  return case when op='sales_pending' then jsonb_build_object('items','[]'::jsonb) else jsonb_build_object('version',1,'enabled',false,'pageId',meta_page,'reason','intake_disabled') end;
 end if;
 if op='sales_pending' then
  perform momo_messaging.phase9_exact(args,array['limit']);
  return jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object('conversationId',id)) from(
   select c.id from momo_messaging.conversations c join momo_messaging.phase9_contexts x on(x.namespace_id,x.conversation_id)=(c.namespace_id,c.id)
   left join momo_sales_private.cycles k on k.namespace_id=c.namespace_id and k.conversation_id=c.id and k.active
   where c.namespace_id=ns and x.channel='messenger' and not x.deleted and not x.paused and x.reply_allowed
    and x.status<>'done' and x.last_event_at>clock_timestamp()-interval '24 hours' and c.basis_id is distinct from k.last_basis_id
   order by c.updated_at,c.id limit momo_messaging.int_arg(args,'limit',1,20,20)) r),'[]'::jsonb));
 end if;
 perform momo_messaging.phase9_exact(args,case when op='sales_context' then array['conversationId'] else array['operationId','conversationId','expectedVersion','basisMessageId','proposal'] end);
 cid:=momo_messaging.uuid_arg(args,'conversationId');
 perform pg_advisory_xact_lock(hashtextextended('messenger-sales:'||ns::text||':'||cid::text,0));
 -- Match canonical ingress lock order; never manufacture employee Auth claims.
 select * into ctx from momo_messaging.phase9_contexts where namespace_id=ns and conversation_id=cid for update;
 if not found then perform momo_sales_private.fail('not_found');end if;
 select * into conv from momo_messaging.conversations where namespace_id=ns and id=cid for update;
 if not found then perform momo_sales_private.fail('not_found');end if;
 if op='sales_apply' then
  request_operation:=momo_messaging.text_arg(args,'operationId',128);
  if request_operation !~ '^[A-Za-z0-9_-]{8,128}$' then perform momo_sales_private.fail('invalid_argument');end if;
  fingerprint:=encode(sha256(convert_to(args::text,'UTF8')),'hex');
  select * into prev from momo_sales_private.receipts r where r.namespace_id=ns and r.operation_id=request_operation;
  if found then
   if prev.payload_sha256<>fingerprint then perform momo_sales_private.fail('idempotency_conflict');end if;
   return prev.response||jsonb_build_object('replayed',true);
  end if;
  requested_basis:=momo_messaging.uuid_arg(args,'basisMessageId');
  select b.response into result from momo_sales_private.basis_receipts b where b.namespace_id=ns and b.conversation_id=cid and b.basis_id=requested_basis;
  if found then
   result:=result||jsonb_build_object('replayed',true);
   insert into momo_sales_private.receipts(namespace_id,operation_id,payload_sha256,response) values(ns,request_operation,fingerprint,result);
   return result;
  end if;
  if conv.version is distinct from momo_messaging.int_arg(args,'expectedVersion',1,2147483647) or conv.basis_id is distinct from requested_basis then perform momo_sales_private.fail('version_conflict');end if;
 end if;
 if ctx.channel<>'messenger' or ctx.deleted or ctx.paused or not ctx.reply_allowed or ctx.status='done' then
  if op='sales_apply' then perform momo_sales_private.fail('feature_disabled');end if;
  return jsonb_build_object('version',1,'enabled',false,'pageId',meta_page,'reason','conversation_not_processable');
 end if;
 basis:=conv.basis_id;select * into msg from momo_messaging.messages where namespace_id=ns and conversation_id=cid and id=basis;
 if msg.id is null or msg.event_at<clock_timestamp()-interval '24 hours' then
  if op='sales_apply' then perform momo_sales_private.fail('feature_disabled');end if;
  return jsonb_build_object('version',1,'enabled',false,'pageId',meta_page,'reason','reply_window_expired');
 end if;
 select * into cy from momo_sales_private.cycles where namespace_id=ns and conversation_id=cid and active for update;
 select count(*),coalesce(sum(length(m.text)),0),coalesce(max(i.seq),0),
  coalesce(jsonb_agg(jsonb_build_object('id',m.id,'text',m.text,'timestamp',floor(extract(epoch from m.event_at)*1000)) order by m.event_at,i.seq),'[]')
 into message_count,text_size,seq_value,message_rows
 from momo_messaging.messages m join momo_messaging.phase9_message_index i on(i.namespace_id,i.message_id)=(m.namespace_id,m.id)
 where m.namespace_id=ns and m.conversation_id=cid and i.direction='in' and i.seq>coalesce(cy.last_seq,0);
 if message_count=0 or message_count>30 or text_size>8000 or message_rows->-1->>'id' is distinct from basis::text then
  if op='sales_apply' then perform momo_sales_private.fail('version_conflict');end if;
  return jsonb_build_object('version',1,'enabled',false,'pageId',meta_page,'reason','history_requires_employee');
 end if;
 if op='sales_context' then
  if (select count(*) from public.products where organization_id=org and is_active)>5000 then catalog_rows:='[]';else
   select coalesce(jsonb_agg(jsonb_build_object('id',prod.id,'name',prod.name,'sku',prod.sku,'imageUrl',prod.image_url,'salePrice',prod.sale_price,'discountPrice',prod.discount_price,'stock',b.quantity,'stockKnown',b.quantity is not null,'updatedAt',prod.updated_at,'verifiedAt',statement_timestamp(),'available',true) order by prod.id),'[]') into catalog_rows
   from public.products prod left join public.inventory_balances b on b.product_id=prod.id and b.warehouse_id=pol.warehouse_id and b.organization_id=org where prod.organization_id=org and prod.is_active;
  end if;
  return jsonb_build_object('version',1,'enabled',true,'pageId',meta_page,'erpPageId',erp_page,'organizationId',org,'conversationId',cid,
   'expectedVersion',conv.version,'basisMessageId',basis,'context',jsonb_build_object('cycleId',cy.id,'orderId',coalesce(cy.order_id,(select converted_order_id from public.leads where id=cy.lead_id)),'details',coalesce(cy.details,'{}'),'quote',cy.quote),
   'message',jsonb_build_object('id',basis,'text',msg.text,'timestamp',floor(extract(epoch from msg.event_at)*1000)),
   'messages',message_rows,'catalog',catalog_rows,'policy',jsonb_build_object('deliveryFeeUrban',pol.delivery_fee_urban,'deliveryFeeRegional',pol.delivery_fee_regional,'autoReplyEnabled',false));
 end if;
 proposal:=args->'proposal';
 if jsonb_typeof(proposal) is distinct from 'object' or octet_length(proposal::text)>32768 then perform momo_sales_private.fail('invalid_argument');end if;
 route:=proposal->>'route';if route is null or route not in('collecting','lead','regional','order','handoff','existing_purchase') then perform momo_sales_private.fail('invalid_argument');end if;
 if cy.order_id is not null or exists(select 1 from public.leads where id=cy.lead_id and converted_order_id is not null) then
  if coalesce((proposal->>'newPurchase')::boolean,false) then
   select m.id into first_message from momo_messaging.messages m join momo_messaging.phase9_message_index i on(i.namespace_id,i.message_id)=(m.namespace_id,m.id)
   where m.namespace_id=ns and m.conversation_id=cid and i.direction='in' and i.seq>cy.last_seq
    and momo_sales_private.fold(m.text) ~ '(шинэ|өөр|дахин|дахиад)[[:space:]]+(захиалга|худалдан авалт|захиал|авъя|авья)' order by i.seq limit 1;
  end if;
  if first_message is not null then update momo_sales_private.cycles set active=false where id=cy.id;cy:=null;
  else route:='existing_purchase';end if;
 end if;
 if cy.id is null then
  if first_message is null then
   select m.id into first_message from momo_messaging.messages m join momo_messaging.phase9_message_index i on(i.namespace_id,i.message_id)=(m.namespace_id,m.id)
    where m.namespace_id=ns and m.conversation_id=cid and i.direction='in' order by i.seq limit 1;
  end if;
  insert into momo_sales_private.cycles(organization_id,namespace_id,conversation_id,first_message_id) values(org,ns,cid,first_message) returning * into cy;
 end if;
 if route<>'existing_purchase' then
  d:=coalesce(proposal->'details','{}');q:=nullif(proposal->'quote','null'::jsonb);
  if jsonb_typeof(d) is distinct from 'object' then perform momo_sales_private.fail('invalid_argument');end if;
  phone_value:=nullif(d->>'phone','');address_value:=nullif(trim(d->>'address'),'');
  select seq into cycle_first_seq from momo_messaging.phase9_message_index where namespace_id=ns and message_id=cy.first_message_id and direction='in';
  if cycle_first_seq is null then perform momo_sales_private.fail('version_conflict');end if;
  if phone_value is not null then
   if phone_value !~ '^[5-9][0-9]{7}$' then perform momo_sales_private.fail('invalid_argument');end if;
   select string_agg(substr(phone_value,n,1),'[[:space:]-]*' order by n) into phone_pattern from generate_series(1,8)n;
   if not exists(select 1 from momo_messaging.messages m join momo_messaging.phase9_message_index i on(i.namespace_id,i.message_id)=(m.namespace_id,m.id)
    where m.namespace_id=ns and m.conversation_id=cid and i.direction='in' and i.seq between cycle_first_seq and seq_value and
    (m.text ~ ('^[[:space:]]*(\+?976[[:space:]-]*)?'||phone_pattern||'[[:space:].!]*$') or
     momo_sales_private.fold(m.text) ~ ('(утас(ны дугаар)?|телефон|холбоо барих)[[:space:]:=-]*(\+?976[[:space:]-]*)?'||phone_pattern||'([^0-9]|$)') or
     m.text ~ ('\+976[[:space:]-]*'||phone_pattern||'([^0-9]|$)'))) then perform momo_sales_private.fail('version_conflict');end if;
  end if;
  if address_value is not null and (length(address_value)>600 or address_value ~ '[[:cntrl:]]' or not exists(
   select 1 from momo_messaging.messages m join momo_messaging.phase9_message_index i on(i.namespace_id,i.message_id)=(m.namespace_id,m.id)
    where m.namespace_id=ns and m.conversation_id=cid and i.direction='in' and i.seq between cycle_first_seq and seq_value
     and position(regexp_replace(address_value,'[[:space:]]+',' ','g') in regexp_replace(m.text,'[[:space:]]+',' ','g'))>0)) then perform momo_sales_private.fail('version_conflict');end if;
  qty:=nullif(d->>'quantity','')::integer;
  if qty is not null and (qty not between 1 and 999 or jsonb_typeof(d->'quantity')<>'number' or (d->>'quantity')::numeric<>qty) then perform momo_sales_private.fail('invalid_argument');end if;
  if nullif(d->>'productId','') is not null then
   select * into p from public.products where id=(d->>'productId')::uuid and organization_id=org and is_active for share;
   if not found then perform momo_sales_private.fail('version_conflict');end if;
  end if;
  regional:=coalesce(d->>'locality'='regional',false);
  urban:=coalesce(momo_sales_private.fold(address_value) ~ '(^|[[:space:],])(уб|улаанбаатар|бзд|бгд|сбд|худ|схд|чд|нд|бнд|бхд)([[:space:],.-]|$)',false);
  if momo_sales_private.fold(address_value) ~ '(аймаг|сум|дархан|эрдэнэт|архангай|баян-өлгий|баянхонгор|булган|говь-алтай|говьсүмбэр|дорноговь|дорнод|дундговь|завхан|орхон|өвөрхангай|өмнөговь|сэлэнгэ|төв аймаг|увс|ховд|хөвсгөл|хэнтий)'
   and not urban then regional:=true;end if;
  if regional then route:='regional';
  elsif coalesce((proposal->>'requiresEmployee')::boolean,false) or nullif(proposal->>'reason','') is not null then route:=case when phone_value is not null then 'lead' else 'handoff' end;end if;
  select * into person from public.profiles where id=pol.assignee_id and organization_id=org and status='active' for share;
  if person.id is null then perform momo_sales_private.fail('feature_disabled');end if;
  if cy.lead_id is not null then
   select * into l from public.leads where id=cy.lead_id and organization_id=org for update;
   if l.updated_at is distinct from cy.lead_updated_at then route:='handoff';end if;
  end if;
  if phone_value is not null and route<>'handoff' then
   if l.id is null then
    insert into public.leads(organization_id,facebook_page_id,product_id,customer_name,phone,phone_normalized,assigned_operator_id,comment,created_by,updated_by,origin,sales_cycle_id,source_conversation_id,source_post_id,source_snapshot,order_intent,regional_required,regional_status,sales_channel,department)
    values(org,erp_page,p.id,coalesce(nullif(ctx.author_name,''),'Messenger хэрэглэгч'),phone_value,phone_value,person.id,'Messenger-ээс автоматаар бүртгэсэн',actor,actor,'messenger_ai',cy.id,cid,ctx.post_id,jsonb_build_object('page_id',erp_page,'external_page_id',meta_page,'external_customer_id',ctx.sender_id,'conversation_id',cid,'first_message_id',cy.first_message_id),d,regional,case when regional then case when p.id is null or qty is null or address_value is null then 'incomplete' else 'payment_pending' end else 'new' end,'facebook',person.department) returning * into l;
   else
    update public.leads set product_id=p.id,phone=phone_value,phone_normalized=phone_value,order_intent=d,regional_required=regional,
     regional_status=case when regional_required and regional_status='payment_verified' then regional_status when regional then case when p.id is null or qty is null or address_value is null then 'incomplete' else 'payment_pending' end else regional_status end,updated_by=actor where id=l.id returning * into l;
   end if;
   update momo_sales_private.cycles set lead_id=l.id,lead_updated_at=l.updated_at where id=cy.id;
  end if;
  select * into w from public.warehouses where id=pol.warehouse_id and organization_id=org and is_active for share;
  if p.id is not null and w.id is not null then select quantity into available from public.inventory_balances where organization_id=org and warehouse_id=w.id and product_id=p.id for update;end if;
  fee:=pol.delivery_fee_urban;unit_price:=case when p.discount_price>0 and p.discount_price<p.sale_price then p.discount_price else p.sale_price end;total:=unit_price*qty+fee;
  stored_quote_matches:=urban and not regional and available is not null and available>=qty and momo_sales_private.quote_matches(cy.quote,p,qty,fee,phone_value,address_value,d->>'locality');
  if stored_quote_matches and cy.quote_reply_id is not null and cy.quote_at<=clock_timestamp() and cy.quote_at>clock_timestamp()-interval '15 minutes' then
   select exists(select 1 from momo_messaging.outbox ob
    join momo_messaging.replies r on(r.namespace_id,r.id,r.version)=(ob.namespace_id,ob.reply_id,ob.version)
    join momo_messaging.revisions v on(v.namespace_id,v.reply_id,v.version)=(ob.namespace_id,ob.reply_id,ob.version)
    join momo_messaging.phase9_history h on h.namespace_id=ob.namespace_id and h.job_id=ob.id
    where ob.namespace_id=ns and ob.conversation_id=cid and ob.reply_id=cy.quote_reply_id and ob.version=1 and ob.delivery_mode='live' and ob.state='sent'
     and h.conversation_id=cid and h.delivery='sent' and h.remote_id is not null and h.text=v.text and h.created_at>=cy.quote_at and h.created_at<=msg.event_at)
   into quote_presented;
  end if;
  if route='order' then
   if not pol.auto_order_enabled or not quote_presented or l.id is null or not stored_quote_matches or w.id is null or available is null or available<qty
    or momo_sales_private.fold(msg.text) !~ '^(тийм([[:space:]]+ээ)?([,![:space:]]+)?(авъя|авья|захиалъя|баталгаажуулъя)?|баталгаажуулъя|баталгаажуулж байна|захиалъя|захиалья|авъя|авья)[[:space:]]*[.!]?$'
    or not momo_social_private.user_has_permission(actor,org,'orders.create') then route:='lead';
   else
    insert into public.orders(organization_id,lead_id,facebook_page_id,branch_id,warehouse_id,customer_name,phone,phone_normalized,delivery_address,product_total,delivery_fee,collect_amount,inventory_reserved,created_by,updated_by,assignee_id,department,sales_channel,confirmed_at,confirmed_by,origin,sales_cycle_id,source_conversation_id,source_post_id,source_snapshot)
    values(org,l.id,erp_page,w.branch_id,w.id,l.customer_name,phone_value,phone_value,address_value,unit_price*qty,fee,total,true,actor,actor,person.id,person.department,'facebook',clock_timestamp(),actor,'messenger_ai',cy.id,cid,ctx.post_id,l.source_snapshot) returning * into o;
    insert into public.order_items(organization_id,order_id,product_id,quantity,unit_price) values(org,o.id,p.id,qty,unit_price) returning id into line_id;
    insert into momo_core_private.order_line_costs(order_item_id,organization_id,unit_cost) values(line_id,org,nullif(p.cost_price,0));
    update public.inventory_balances set quantity=quantity-qty,updated_at=clock_timestamp() where organization_id=org and warehouse_id=w.id and product_id=p.id;
    insert into public.inventory_movements(organization_id,warehouse_id,product_id,movement_type,quantity_delta,reference_type,reference_id,created_by) values(org,w.id,p.id,'sale',-qty,'order',o.id,actor);
    insert into public.deliveries(organization_id,order_id) values(org,o.id);
    insert into public.order_status_history(organization_id,order_id,to_status,changed_by,note) values(org,o.id,'new',actor,'Messenger buyer confirmed the delivered quote');
    update public.leads set status='converted',converted_order_id=o.id,updated_by=actor where id=l.id;
    update momo_messaging.phase9_order_intents set erp_order_id=o.id,state='linked',version=version+1 where namespace_id=ns and conversation_id=cid;
   end if;
  end if;
  reply_text:=case when o.id is null then nullif(trim(proposal->>'reply'),'') else null end;
  if reply_text is not null and (length(reply_text)>2000 or translate(reply_text,E'\n\r\t','') ~ '[[:cntrl:]]') then perform momo_sales_private.fail('invalid_argument');end if;
  new_quote_valid:=route in('lead','collecting') and proposal->>'reason' is null and proposal->'missing'='[]'::jsonb
   and reply_text is not null and available is not null and available>=qty and urban and not regional
   and momo_sales_private.quote_matches(q,p,qty,fee,phone_value,address_value,d->>'locality');
  if new_quote_valid then
   -- The delivered text must itself contain the authoritative commercial
   -- terms. A valid quote object alongside an unrelated reply is insufficient.
   reply_text:=format('%s × %s. Нэгж үнэ %s ₮, хүргэлт %s ₮, нийт %s ₮. Энэ мэдээллээр захиалахыг баталгаажуулна уу.',p.name,qty,unit_price,fee,total);
  end if;
  if reply_text is not null then
   insert into momo_messaging.replies(namespace_id,conversation_id,basis_id,created_by) values(ns,cid,basis,actor) returning id into reply_id;
   insert into momo_messaging.revisions(namespace_id,reply_id,version,text,created_by) values(ns,reply_id,1,reply_text,actor);
  end if;
  -- Complete live facts plus an actual newly created draft establish a quote.
  update momo_sales_private.cycles set details=d,
   quote=case when new_quote_valid then jsonb_set(q,'{issuedAt}',to_jsonb(floor(extract(epoch from clock_timestamp())*1000)::bigint)) when stored_quote_matches then quote else null end,
   quote_at=case when new_quote_valid then clock_timestamp() when stored_quote_matches then quote_at else null end,
   quote_reply_id=case when new_quote_valid then reply_id when stored_quote_matches then quote_reply_id else null end,
   state=case when o.id is not null then 'converted' when route='regional' then 'regional' when route='handoff' then 'review' else 'collecting' end,
   order_id=coalesce(o.id,order_id),updated_at=clock_timestamp() where id=cy.id;
 end if;
 update momo_sales_private.cycles set last_basis_id=basis,last_seq=seq_value,updated_at=clock_timestamp() where id=cy.id;
 result:=jsonb_build_object('version',1,'applied',true,'route',route,'leadId',coalesce(l.id,cy.lead_id),'orderId',coalesce(o.id,cy.order_id),'replyId',reply_id,'replayed',false,'metaSends',0,'autoReplyEnabled',false);
 insert into momo_sales_private.receipts(namespace_id,operation_id,payload_sha256,response) values(ns,request_operation,fingerprint,result);
 insert into momo_sales_private.basis_receipts(namespace_id,conversation_id,basis_id,response) values(ns,cid,basis,result);
 insert into public.audit_logs(organization_id,actor_id,action,entity_type,entity_id,after_data)
  values(org,actor,'messenger.sales.apply','messenger_sales_cycle',cy.id::text,jsonb_build_object('source','messenger_ai','route',route,'basis_id',basis,'lead_id',coalesce(l.id,cy.lead_id),'order_id',coalesce(o.id,cy.order_id),'meta_sends',0));
 return result;
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then perform momo_sales_private.fail('invalid_argument');return null;
end $$;
create function public.phase9_sales(p_namespace uuid,p_organization uuid,p_erp_page uuid,p_page text,p_actor uuid,p_operation text,p_args jsonb)
returns jsonb language sql security invoker set search_path='' as $$select momo_sales_private.execute($1,$2,$3,$4,$5,$6,$7)$$;
create function public.core_messenger_sales_settings(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_sales_private.configure($1)$$;
create function momo_sales_private.overview() returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;pages jsonb;bound_pages uuid[]:='{}';draft_count bigint;
begin
 perform momo_employee_private.require_settings_capability('settings.system_manage');
 if to_regclass('momo_messaging.phase9_registry') is not null then
  select coalesce(array_agg(g.erp_page_id),'{}') into bound_pages from momo_messaging.phase9_registry g
   where g.organization_id=org and momo_sales_private.bound(g.namespace_id,org,g.erp_page_id,g.page_id,g.runtime_actor);
 end if;
 if to_regclass('momo_messaging.replies') is not null then
  select count(*) into draft_count from momo_sales_private.basis_receipts b
   join momo_messaging.replies r on r.namespace_id=b.namespace_id and r.id=nullif(b.response->>'replyId','')::uuid and r.state='draft'
   where exists(select 1 from momo_sales_private.cycles c where c.organization_id=org and (c.namespace_id,c.conversation_id)=(b.namespace_id,b.conversation_id))
    and not exists(select 1 from momo_messaging.outbox ob where (ob.namespace_id,ob.reply_id)=(r.namespace_id,r.id));
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'external_page_id',p.external_page_id,'connection_status',p.connection_status,
  'enabled',coalesce(k.enabled,false),'auto_order_enabled',coalesce(k.auto_order_enabled,false),'warehouse_id',k.warehouse_id,'assignee_id',k.assignee_id,
  'delivery_fee_urban',k.delivery_fee_urban,'delivery_fee_regional',k.delivery_fee_regional,'registry_bound',p.id=any(bound_pages)) order by p.name,p.id),'[]') into pages
  from public.facebook_pages p left join momo_sales_private.page_policies k on k.page_id=p.id and k.organization_id=org
  where p.organization_id=org and p.is_active and p.external_page_id is distinct from '574979225690328';
 return jsonb_build_object('pages',pages,
  'warehouses',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'branch_id',branch_id) order by name,id) from public.warehouses where organization_id=org and is_active),'[]'),
  'members',coalesce((select jsonb_agg(jsonb_build_object('id',id,'full_name',trim(concat_ws(' ',last_name,first_name)),'department',department) order by first_name,id) from public.profiles where organization_id=org and status='active'),'[]'),
  'counts',jsonb_build_object('cycles',(select count(*) from momo_sales_private.cycles where organization_id=org),
   'leads',(select count(*) from public.leads where organization_id=org and origin='messenger_ai'),
   'orders',(select count(*) from public.orders where organization_id=org and origin='messenger_ai'),
   'drafts',draft_count),
  'meta_auto_reply_enabled',false,'sis_sync_enabled',false);
end $$;
create function public.core_messenger_sales_overview() returns jsonb language sql security invoker set search_path='' as $$select momo_sales_private.overview()$$;
revoke all on all functions in schema momo_sales_private from public,anon,authenticated,service_role;
revoke all on function public.phase9_sales(uuid,uuid,uuid,text,uuid,text,jsonb),public.core_messenger_sales_settings(jsonb),public.core_messenger_sales_overview() from public,anon,authenticated,service_role;
grant usage on schema momo_sales_private to authenticated,service_role;
grant execute on function momo_sales_private.execute(uuid,uuid,uuid,text,uuid,text,jsonb),public.phase9_sales(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;
grant execute on function momo_sales_private.configure(jsonb),public.core_messenger_sales_settings(jsonb),momo_sales_private.overview(),public.core_messenger_sales_overview() to authenticated;
notify pgrst,'reload schema';
