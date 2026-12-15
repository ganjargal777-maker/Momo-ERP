-- Native marketing metadata only. Never seed or reconcile the ERP catalogue,
-- inventory, prices, orders or Meta state from the handoff archive.
create schema momo_marketing_private;
revoke all on schema momo_marketing_private from public,anon,authenticated,service_role;

insert into public.permissions(code,module,description) values
 ('marketing.read','marketing','Маркетингийн контентын бүртгэл харах'),
 ('marketing.manage','marketing','Маркетингийн контентын бүртгэл засах')
on conflict(code) do nothing;

create table momo_marketing_private.content (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 assignee_id uuid not null references public.profiles(id) on delete restrict,
 -- Internal content key for standalone work; catalog-backed keys are checked
 -- against the authoritative products table by the guarded save function.
 product_id uuid not null,
 manual_name text not null default '' check(length(manual_name)<=500),
 manual_sku text not null default '' check(length(manual_sku)<=100),
 create_request_id uuid,
 change_type text not null default '' check(change_type in('','video','voice','repost','new')),
 work_status text not null default 'planned' check(work_status in('planned','in_progress','review','done')),
 product_status text not null default 'active' check(product_status in('active','seasonal','archived')),
 description text not null default '' check(length(description)<=12000),
 page_names text[] not null default '{}'::text[] check(cardinality(page_names)<=20 and array_position(page_names,null) is null),
 voice_date date,video_date date,boost_date date,repost_date date,due_date date,
 boost_status text not null default 'none' check(boost_status in('none','active','paused')),
 version integer not null default 1 check(version>=1),
 created_by uuid references public.profiles(id) on delete set null,
 updated_by uuid references public.profiles(id) on delete set null,
 completed_by uuid references public.profiles(id) on delete set null,
 completed_at timestamptz,
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 unique(organization_id,assignee_id,product_id),
 unique(organization_id,assignee_id,create_request_id)
);
alter table momo_marketing_private.content enable row level security;
revoke all on momo_marketing_private.content from public,anon,authenticated,service_role;
create table momo_marketing_private.audit (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id) on delete restrict,
 content_id uuid not null references momo_marketing_private.content(id) on delete restrict,
 assignee_id uuid not null references public.profiles(id) on delete restrict,
 actor_id uuid references public.profiles(id) on delete set null,
 action text not null check(action in('created','updated','completed')),version integer not null,
 work_status text not null,created_at timestamptz not null default clock_timestamp()
);
create index marketing_audit_scope_date on momo_marketing_private.audit(organization_id,assignee_id,created_at);
alter table momo_marketing_private.audit enable row level security;
revoke all on momo_marketing_private.audit from public,anon,authenticated,service_role;

-- Retain an exact inventory of only the automatically installed grants.
-- No existing employee/custom/reviewer role is broadened.
create table momo_marketing_private.installed_grants (
 role_id uuid not null references public.roles(id) on delete cascade,
 permission_code text not null references public.permissions(code) on delete restrict,
 created_at timestamptz not null,
 primary key(role_id,permission_code)
);
alter table momo_marketing_private.installed_grants enable row level security;
revoke all on momo_marketing_private.installed_grants from public,anon,authenticated,service_role;
with added as (
 insert into public.role_permissions(role_id,permission_code)
 select r.id,p.code from public.roles r cross join public.permissions p
 where r.is_system and r.is_core_admin and r.is_active and r.name='Admin'
 and p.code in('marketing.read','marketing.manage')
 on conflict do nothing returning role_id,permission_code,created_at
) insert into momo_marketing_private.installed_grants select * from added;
create table momo_marketing_private.installed_roles(role_id uuid primary key references public.roles(id) on delete restrict,organization_id uuid not null references public.organizations(id) on delete restrict);
create table momo_marketing_private.installed_assignments(user_id uuid not null references public.profiles(id) on delete restrict,role_id uuid not null references public.roles(id) on delete restrict,created_at timestamptz not null,primary key(user_id,role_id));
alter table momo_marketing_private.installed_roles enable row level security;
alter table momo_marketing_private.installed_assignments enable row level security;
revoke all on momo_marketing_private.installed_roles,momo_marketing_private.installed_assignments from public,anon,authenticated,service_role;
-- Monitor rights do not permit changing subordinates' content. Trusted preset
-- identity and the existing hierarchy determine the actual visible scope.
with added as (
 insert into public.role_permissions(role_id,permission_code)
 select r.id,'marketing.read' from public.roles r where r.is_system and r.is_active and r.preset_key in('manager','department_head','director')
 on conflict do nothing returning role_id,permission_code,created_at
) insert into momo_marketing_private.installed_grants select * from added;
-- Make the currently established Marketing department usable without granting
-- unrelated staff or rewriting their existing roles/assignments.
do $$declare tenant uuid;role_value uuid;begin
 for tenant in select distinct p.organization_id from public.profiles p
 where p.status='active' and trim(p.department)='Маркетинг' and momo_employee_private.member(p.id) is not null loop
  if exists(select 1 from public.roles where organization_id=tenant and name='Маркетинг · Контентын ажилтан') then raise exception 'Existing marketing role name requires review';end if;
  insert into public.roles(organization_id,name,description,is_system,role_type,hierarchy_level)
  values(tenant,'Маркетинг · Контентын ажилтан','Өөрийн маркетингийн контент бүртгэх; хяналтын хүрээг одоогийн шатлал тогтооно.',false,'employee',0) returning id into role_value;
  insert into momo_marketing_private.installed_roles values(role_value,tenant);
  with added as(insert into public.role_permissions(role_id,permission_code) values(role_value,'marketing.read'),(role_value,'marketing.manage') returning role_id,permission_code,created_at)
  insert into momo_marketing_private.installed_grants select * from added;
  -- Generic RBAC permits only organization scope for non-social codes. The
  -- dedicated marketing boundary below clamps Employees to their own records.
  with added as(insert into public.user_roles(user_id,role_id)
   select p.id,role_value from public.profiles p where p.organization_id=tenant and p.status='active' and trim(p.department)='Маркетинг' and momo_employee_private.member(p.id) is not null
   on conflict do nothing returning user_id,role_id,created_at)
  insert into momo_marketing_private.installed_assignments select * from added;
 end loop;
end $$;

create function momo_marketing_private.actor(manage boolean default false) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;
begin
 if org is null or org is distinct from public.current_organization_id()
 or not public.has_permission('marketing.read')
 or (manage and not public.has_permission('marketing.manage')) then
  raise exception 'Marketing permission required' using errcode='42501';
 end if;
 return org;
end $$;

-- Scope follows the existing live hierarchy. An explicit employee list can
-- narrow a Manager as well as a Head; every upstream delegation stays effective.
create function momo_marketing_private.explicit_target_allowed(actor_id uuid,target_id uuid,visited uuid[] default '{}') returns boolean
language plpgsql stable security definer set search_path='' as $$
declare c momo_employee_private.delegation_configs;begin
 if actor_id=any(visited) or cardinality(visited)>10 then return false;end if;
 if momo_employee_private.is_global_role_admin(actor_id) then return true;end if;
 select * into c from momo_employee_private.delegation_configs where principal_id=actor_id;
 if c.principal_id is null then return true;end if;
 if cardinality(c.employee_ids)>0 and not target_id=any(c.employee_ids) then return false;end if;
 return momo_marketing_private.explicit_target_allowed(c.configured_by,target_id,visited||actor_id);
end $$;
create function momo_marketing_private.target_visible(target_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p where p.id=target_id and p.organization_id=public.current_organization_id()
 and not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id where ur.user_id=p.id and r.name='Meta App Reviewer')
 and (p.id=auth.uid() or momo_employee_private.is_global_role_admin(auth.uid()) or
  momo_employee_private.can_manage_employee(auth.uid(),p.id) and momo_marketing_private.explicit_target_allowed(auth.uid(),p.id))
 and(p.id=auth.uid() or momo_reports_private.actor_permission(p.id,'marketing.read') or exists(select 1 from momo_marketing_private.content m where m.organization_id=p.organization_id and m.assignee_id=p.id)))
$$;
create function momo_marketing_private.can_edit_all() returns boolean
language sql stable security definer set search_path='' as $$
 select momo_employee_private.management_level(auth.uid())=4 and momo_employee_private.is_global_role_admin(auth.uid())
$$;
create function momo_marketing_private.scope_label() returns text
language sql stable security definer set search_path='' as $$
 select case when momo_employee_private.is_global_role_admin(auth.uid()) then 'organization'
 when exists(select 1 from public.profiles p where p.id<>auth.uid() and p.organization_id=public.current_organization_id() and momo_marketing_private.target_visible(p.id)) then 'team' else 'own' end
$$;
create function momo_marketing_private.content_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_marketing_private.actor();a jsonb:=momo_employee_private.actor();people jsonb;begin
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',momo_employee_private.subject_descriptor(p.id)->>'name','department',coalesce(trim(p.department),'')) order by p.first_name,p.id),'[]'::jsonb) into people
 from public.profiles p where p.organization_id=org and momo_marketing_private.target_visible(p.id);
 return jsonb_build_object('actor',jsonb_build_object('id',auth.uid(),'organization_id',org,'name',a->>'name','department',a->>'department'),
 'scope',momo_marketing_private.scope_label(),'can_manage',public.has_permission('marketing.manage'),'can_edit_all',momo_marketing_private.can_edit_all(),
 'members',people,'default_assignee_id',auth.uid(),'standalone_content',true);
end $$;

create function momo_marketing_private.content_list(after_id uuid default null,page_size integer default 200,assignee_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_marketing_private.actor();stock_allowed boolean:=public.has_permission('inventory.read');result jsonb;subject uuid:=coalesce(assignee_id,auth.uid());
begin
 if page_size is null or page_size not between 1 and 200 then raise exception 'Page size must be 1-200' using errcode='22023';end if;
 if not momo_marketing_private.target_visible(subject) then raise exception 'Employee outside marketing scope' using errcode='42501';end if;
 -- One extra row determines the continuation; reading never creates metadata.
 with sources as materialized (
  select p.id,p.sku,p.name,coalesce(c.name,'Ангилалгүй') category,p.sale_price,case when p.is_active then 'active' else 'archived' end default_status,
   case when stock_allowed then(select sum(b.quantity) from public.inventory_balances b where b.organization_id=org and b.product_id=p.id) else null end stock
  from public.products p left join public.categories c on c.id=p.category_id and c.organization_id=org where p.organization_id=org
  union all
  select m.product_id,m.manual_sku,m.manual_name,'Контент',null::numeric,'active',null::bigint
  from momo_marketing_private.content m where m.organization_id=org and m.assignee_id=subject and m.manual_name<>''
 ), candidates as materialized (
  select p.id from sources p where(after_id is null or p.id>after_id) order by p.id limit page_size+1
 ), selected as (
  select id from candidates order by id limit page_size
 ), rows as (
  select p.id product_id,jsonb_build_object(
   'product_id',p.id,'sku',p.sku,'name',p.name,'category',p.category,'sale_price',p.sale_price,
   'assignee_id',subject,'assignee_name',momo_employee_private.subject_descriptor(subject)->>'name','department',momo_employee_private.subject_descriptor(subject)->>'department',
   'can_edit',public.has_permission('marketing.manage') and(subject=auth.uid() or momo_marketing_private.can_edit_all()),
   'stock',p.stock,
   'id',m.id,'change_type',coalesce(m.change_type,''),'work_status',coalesce(m.work_status,'planned'),
   'product_status',coalesce(m.product_status,p.default_status),'description',coalesce(m.description,''),
   'page_names',coalesce(to_jsonb(m.page_names),'[]'::jsonb),'voice_date',m.voice_date,'video_date',m.video_date,
   'boost_date',m.boost_date,'repost_date',m.repost_date,'due_date',m.due_date,'boost_status',coalesce(m.boost_status,'none'),
   'version',coalesce(m.version,0),'updated_at',m.updated_at,'completed_by',m.completed_by,'completed_at',m.completed_at
  ) value
  from selected s join sources p on p.id=s.id
  left join momo_marketing_private.content m on m.product_id=p.id and m.organization_id=org and m.assignee_id=subject
 ) select jsonb_build_object('items',coalesce((select jsonb_agg(value order by product_id) from rows),'[]'::jsonb),
   'next_cursor',case when (select count(*) from candidates)>page_size then (select id from selected order by id desc limit 1) else null end) into result;
 return result;
end $$;

create function momo_marketing_private.content_save(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_marketing_private.actor(true);product uuid;subject uuid;r momo_marketing_private.content;expected integer;pages text[];key text;date_value date;old_status text;event_action text;
 keys constant text[]:=array['product_id','assignee_id','version','change_type','work_status','product_status','description','page_names','voice_date','video_date','boost_date','repost_date','due_date','boost_status'];
begin
 perform momo_core_private.check_payload(payload,keys);
 if octet_length(payload::text)>100000 or not(payload?&keys) then raise exception 'Complete marketing fields required' using errcode='22023';end if;
 if jsonb_typeof(payload->'product_id') is distinct from 'string' or jsonb_typeof(payload->'version') is distinct from 'number'
 or payload->>'version' !~ '^(0|[1-9][0-9]{0,9})$' or (payload->>'version')::numeric>2147483646 then raise exception 'Invalid product or version' using errcode='22023';end if;
 product:=(payload->>'product_id')::uuid;expected:=(payload->>'version')::integer;
 if jsonb_typeof(payload->'assignee_id') is distinct from 'string' then raise exception 'Content owner required' using errcode='22023';end if;
 subject:=(payload->>'assignee_id')::uuid;
 if not momo_marketing_private.target_visible(subject) or (subject<>auth.uid() and not momo_marketing_private.can_edit_all()) then raise exception 'Only own marketing content can be edited' using errcode='42501';end if;
 foreach key in array array['change_type','work_status','product_status','description','boost_status'] loop
  if jsonb_typeof(payload->key) is distinct from 'string' then raise exception 'Marketing text required' using errcode='22023';end if;
 end loop;
 if payload->>'change_type' not in('','video','voice','repost','new')
 or payload->>'work_status' not in('planned','in_progress','review','done')
 or payload->>'product_status' not in('active','seasonal','archived')
 or payload->>'boost_status' not in('none','active','paused')
 or length(payload->>'description')>12000 then raise exception 'Invalid marketing state' using errcode='22023';end if;
 if jsonb_typeof(payload->'page_names') is distinct from 'array' then raise exception 'Page names must be an array' using errcode='22023';end if;
 if jsonb_array_length(payload->'page_names')>20 then raise exception 'Too many page names' using errcode='22023';end if;
 if exists(select 1 from jsonb_array_elements(payload->'page_names') v where jsonb_typeof(v)<>'string' or length(v#>>'{}') not between 1 and 100 or v#>>'{}'<>trim(v#>>'{}') or v#>>'{}' ~ '[[:cntrl:]]') then
  raise exception 'Invalid page name' using errcode='22023';end if;
 if (select count(distinct v#>>'{}') from jsonb_array_elements(payload->'page_names') v)<>jsonb_array_length(payload->'page_names') then
  raise exception 'Duplicate page names' using errcode='22023';end if;
 select coalesce(array_agg(v#>>'{}' order by ordinal),'{}'::text[]) into pages from jsonb_array_elements(payload->'page_names') with ordinality t(v,ordinal);
 foreach key in array array['voice_date','video_date','boost_date','repost_date','due_date'] loop
  if payload->key<>'null'::jsonb then
   if jsonb_typeof(payload->key) is distinct from 'string' or payload->>key !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'ISO date required' using errcode='22023';end if;
   date_value:=(payload->>key)::date;
  end if;
 end loop;
 -- Never create a standalone record through a forged product ID in save.
 -- Only create() allocates an owned standalone content key.
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('marketing.content',org,subject,product)::text,0));
 select * into r from momo_marketing_private.content where organization_id=org and product_id=product and assignee_id=subject for update;
 if coalesce(r.manual_name,'')='' then
  perform 1 from public.products p where p.id=product and p.organization_id=org for key share;
  if not found then raise exception 'Product unavailable' using errcode='P0002';end if;
 end if;
 if (r.id is not null and r.version<>expected) or (r.id is null and expected<>0) then raise exception 'Marketing record changed' using errcode='40001';end if;
 old_status:=r.work_status;event_action:=case when payload->>'work_status'='done' and old_status is distinct from 'done' then 'completed' when r.id is null then 'created' else 'updated' end;
 if org is distinct from momo_marketing_private.actor(true) then raise exception 'Marketing authority changed' using errcode='42501';end if;
 if r.id is null then
  insert into momo_marketing_private.content(organization_id,assignee_id,product_id,change_type,work_status,product_status,description,page_names,voice_date,video_date,boost_date,repost_date,due_date,boost_status,created_by,updated_by,completed_by,completed_at)
  values(org,subject,product,payload->>'change_type',payload->>'work_status',payload->>'product_status',payload->>'description',pages,
   (payload->>'voice_date')::date,(payload->>'video_date')::date,(payload->>'boost_date')::date,(payload->>'repost_date')::date,(payload->>'due_date')::date,payload->>'boost_status',auth.uid(),auth.uid(),
   case when payload->>'work_status'='done' then auth.uid() else null end,case when payload->>'work_status'='done' then clock_timestamp() else null end) returning * into r;
 else
  update momo_marketing_private.content set change_type=payload->>'change_type',work_status=payload->>'work_status',product_status=payload->>'product_status',description=payload->>'description',page_names=pages,
   voice_date=(payload->>'voice_date')::date,video_date=(payload->>'video_date')::date,boost_date=(payload->>'boost_date')::date,repost_date=(payload->>'repost_date')::date,due_date=(payload->>'due_date')::date,
   boost_status=payload->>'boost_status',version=version+1,updated_at=clock_timestamp(),updated_by=auth.uid()
   ,completed_by=case when payload->>'work_status'<>'done' then null when old_status='done' then completed_by else auth.uid() end,
   completed_at=case when payload->>'work_status'<>'done' then null when old_status='done' then completed_at else clock_timestamp() end
  where id=r.id returning * into r;
 end if;
 insert into momo_marketing_private.audit(organization_id,content_id,assignee_id,actor_id,action,version,work_status) values(org,r.id,subject,auth.uid(),event_action,r.version,r.work_status);
 return (to_jsonb(r)-array['organization_id','created_by','updated_by','created_at','manual_name','manual_sku','create_request_id'])||jsonb_build_object('can_edit',true);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then raise exception 'Invalid marketing field format' using errcode='22023';
end $$;

create function momo_marketing_private.content_create(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare org uuid:=momo_marketing_private.actor(true);title_value text;sku_value text;request_value uuid;r momo_marketing_private.content;
begin
 perform momo_core_private.check_payload(payload,array['title','sku','request_id']);
 if octet_length(payload::text)>100000 or not(payload?&array['title','sku','request_id']) or jsonb_typeof(payload->'title') is distinct from 'string'
 or jsonb_typeof(payload->'sku') is distinct from 'string' or jsonb_typeof(payload->'request_id') is distinct from 'string' then raise exception 'Content title, SKU and request ID required' using errcode='22023';end if;
 title_value:=trim(payload->>'title');sku_value:=trim(payload->>'sku');request_value:=(payload->>'request_id')::uuid;
 if length(title_value) not between 1 and 500 or length(sku_value)>100 or title_value~'[[:cntrl:]]' or sku_value~'[[:cntrl:]]' then raise exception 'Invalid standalone content fields' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array('marketing.create',org,auth.uid(),request_value)::text,0));
 select * into r from momo_marketing_private.content where organization_id=org and assignee_id=auth.uid() and create_request_id=request_value for update;
 if r.id is not null then
  if r.manual_name<>title_value or r.manual_sku<>sku_value then raise exception 'Create request was reused with different fields' using errcode='22023';end if;
 else
  insert into momo_marketing_private.content(organization_id,assignee_id,product_id,manual_name,manual_sku,create_request_id,created_by,updated_by)
  values(org,auth.uid(),gen_random_uuid(),title_value,sku_value,request_value,auth.uid(),auth.uid()) returning * into r;
  insert into momo_marketing_private.audit(organization_id,content_id,assignee_id,actor_id,action,version,work_status) values(org,r.id,auth.uid(),auth.uid(),'created',r.version,r.work_status);
 end if;
 return(to_jsonb(r)-array['organization_id','created_by','updated_by','created_at','manual_name','manual_sku','create_request_id'])||jsonb_build_object(
  'name',r.manual_name,'sku',r.manual_sku,'category','Контент','sale_price',null,'stock',null,'can_edit',true,
  'assignee_name',momo_employee_private.subject_descriptor(auth.uid())->>'name','department',momo_employee_private.subject_descriptor(auth.uid())->>'department');
exception when invalid_text_representation then raise exception 'Invalid standalone content field format' using errcode='22023';
end $$;

-- Current state counts are separate from period activity. Completion history is
-- server-attributed and counts distinct content rows, including reopened work.
create function momo_marketing_private.content_summary(from_date date,to_date date,assignee_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare org uuid:=momo_marketing_private.actor();result jsonb;begin
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>3660 then raise exception 'Invalid marketing period' using errcode='22023';end if;
 if assignee_id is not null and not momo_marketing_private.target_visible(assignee_id) then raise exception 'Employee outside marketing scope' using errcode='42501';end if;
 with people as materialized (
  select p.id,momo_employee_private.subject_descriptor(p.id)->>'name' name,coalesce(trim(p.department),'') department
  from public.profiles p where p.organization_id=org and(assignee_id is null or p.id=assignee_id) and momo_marketing_private.target_visible(p.id)
 ), event_counts as (
  select a.assignee_id,count(distinct a.content_id) updated_in_period,count(distinct a.content_id) filter(where a.action='completed') completed_in_period
  from momo_marketing_private.audit a join people p on p.id=a.assignee_id where a.organization_id=org and (a.created_at at time zone 'Asia/Ulaanbaatar')::date between from_date and to_date group by a.assignee_id
 ), counts as (
  select p.id,p.name,p.department,count(m.id) records,
   count(m.id) filter(where m.work_status='planned') planned,count(m.id) filter(where m.work_status='in_progress') in_progress,
   count(m.id) filter(where m.work_status='review') review,count(m.id) filter(where m.work_status='done') done,
   count(m.id) filter(where m.work_status<>'done' and(m.change_type<>'' or m.due_date is not null)) pending,
   count(m.id) filter(where m.work_status<>'done' and m.due_date<(clock_timestamp() at time zone 'Asia/Ulaanbaatar')::date) overdue,
   count(m.id) filter(where m.video_date between from_date and to_date) video,count(m.id) filter(where m.voice_date between from_date and to_date) voice,
   count(m.id) filter(where m.boost_date between from_date and to_date) boost,count(m.id) filter(where m.repost_date between from_date and to_date) repost,
   coalesce(e.updated_in_period,0) updated_in_period,coalesce(e.completed_in_period,0) completed_in_period
  from people p left join momo_marketing_private.content m on m.organization_id=org and m.assignee_id=p.id left join event_counts e on e.assignee_id=p.id
  group by p.id,p.name,p.department,e.updated_in_period,e.completed_in_period
 ), rows as (
  select id,name,department,to_jsonb(c)-array['id','name','department'] totals from counts c
 ), total_values as (
  select coalesce(sum(records),0) records,coalesce(sum(planned),0) planned,coalesce(sum(in_progress),0) in_progress,coalesce(sum(review),0) review,coalesce(sum(done),0) done,
   coalesce(sum(pending),0) pending,coalesce(sum(overdue),0) overdue,coalesce(sum(video),0) video,coalesce(sum(voice),0) voice,coalesce(sum(boost),0) boost,coalesce(sum(repost),0) repost,
   coalesce(sum(updated_in_period),0) updated_in_period,coalesce(sum(completed_in_period),0) completed_in_period from counts
 ) select jsonb_build_object('from_date',from_date,'to_date',to_date,'scope',momo_marketing_private.scope_label(),
 'totals',(select to_jsonb(t) from total_values t),'members',coalesce((select jsonb_agg(to_jsonb(r) order by name,id) from rows r),'[]'::jsonb)) into result;
 return result;
end $$;

create function public.marketing_content_context() returns jsonb
language sql stable security invoker set search_path='' as $$select momo_marketing_private.content_context()$$;
create function public.marketing_content_summary(from_date date,to_date date,assignee_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$select momo_marketing_private.content_summary($1,$2,$3)$$;
create function public.marketing_content_list(after_id uuid default null,page_size integer default 200,assignee_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$select momo_marketing_private.content_list($1,$2,$3)$$;
create function public.marketing_content_save(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select momo_marketing_private.content_save($1)$$;
create function public.marketing_content_create(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select momo_marketing_private.content_create($1)$$;

revoke all on all functions in schema momo_marketing_private from public,anon,authenticated,service_role;
revoke all on function public.marketing_content_list(uuid,integer,uuid),public.marketing_content_save(jsonb),public.marketing_content_create(jsonb),public.marketing_content_context(),public.marketing_content_summary(date,date,uuid) from public,anon,authenticated,service_role;
grant usage on schema momo_marketing_private to authenticated;
grant execute on function momo_marketing_private.content_list(uuid,integer,uuid),momo_marketing_private.content_save(jsonb),momo_marketing_private.content_create(jsonb),momo_marketing_private.content_context(),momo_marketing_private.content_summary(date,date,uuid),public.marketing_content_list(uuid,integer,uuid),public.marketing_content_save(jsonb),public.marketing_content_create(jsonb),public.marketing_content_context(),public.marketing_content_summary(date,date,uuid) to authenticated;
comment on table momo_marketing_private.content is 'Tenant-scoped content work metadata; linked ERP product, price and inventory remain authoritative. No deletion API.';
notify pgrst,'reload schema';
