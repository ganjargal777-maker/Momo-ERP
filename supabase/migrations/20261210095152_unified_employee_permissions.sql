-- Unified employee authorization. Existing Settings roles and per-action grants
-- are the sole authorization source; legacy Social memberships are inert.
-- No existing user is assigned a role and no old business grant is removed.
alter table public.roles add column preset_key text;
alter table public.roles add column role_type text not null default 'custom'
  check(role_type in('custom','employee','finance','department_head','manager','operator','director','developer'));
create unique index roles_org_preset_idx on public.roles(organization_id,preset_key) where preset_key is not null;
create table public.role_permission_scopes(
  role_id uuid not null,
  permission_code text not null,
  scope text not null check(scope in('own','department','organization')),
  primary key(role_id,permission_code),
  foreign key(role_id,permission_code) references public.role_permissions(role_id,permission_code) on delete cascade,
  check(left(permission_code,7)='social.' or scope='organization')
);
alter table public.role_permission_scopes enable row level security;
revoke all on public.role_permission_scopes from public,anon,authenticated;
grant select on public.role_permission_scopes to authenticated;
create policy employee_role_scope_read on public.role_permission_scopes for select to authenticated using(
  exists(select 1 from public.roles r where r.id=role_id and r.organization_id=public.current_organization_id())
  and (public.has_permission('users.manage') or exists(select 1 from public.user_roles ur where ur.role_id=role_permission_scopes.role_id and ur.user_id=auth.uid()))
);
-- All role writes, including old RPC compatibility, pass the guarded routines.
revoke insert,update,delete on public.roles,public.role_permissions,public.user_roles from authenticated;
revoke update on public.profiles from authenticated;
grant update(first_name,last_name,phone) on public.profiles to authenticated;

insert into public.permissions(code,module,description) values
 ('social.posts.read','employee_social','Дотоод мэдээ харах'),('social.posts.write','employee_social','Дотоод мэдээ нийтлэх, засах'),
 ('social.tasks.read','employee_tasks','Даалгавар харах'),('social.tasks.create','employee_tasks','Өөрийн ажил үүсгэх'),
 ('social.tasks.update','employee_tasks','Даалгаврын явц шинэчлэх'),('social.tasks.assign','employee_tasks','Ажилтан дээр ажил оноох'),
 ('social.tasks.assign_heads','employee_tasks','Албаны ахлахад ажил оноох'),('social.directory.read','employee_directory','Ажилтны лавлах харах'),
 ('social.events.read','employee_calendar','Календарь харах'),('social.events.write','employee_calendar','Календарийн ажил үүсгэх, засах'),
 ('social.leave.read','employee_attendance','Чөлөөний хүсэлт харах'),('social.leave.request','employee_attendance','Өөрийн чөлөөний хүсэлт гаргах'),
 ('social.leave.approve','employee_attendance','Чөлөө зөвшөөрөх, татгалзах'),('social.attendance.read','employee_attendance','Ажлын цагийн хуваарь харах'),
 ('social.attendance.manage','employee_attendance','Ажлын цагийн хуваарь гаргах, хянах'),
 ('social.payroll.read','employee_payroll','Цалингийн задаргаа харах'),('social.payroll.prepare','employee_payroll','Цалин бодох, задаргаа бэлтгэх'),
 ('social.payroll.publish','employee_payroll','Цалингийн задаргааг ажилтны хувийн хэсэгт илгээх'),
 ('social.technical.manage','employee_system','Хөгжүүлэгчийн техникийн удирдлага')
on conflict(code) do nothing;

create function momo_employee_private.base_codes() returns text[] language sql immutable set search_path='' as $$
 select array['social.posts.read','social.posts.write','social.tasks.read','social.tasks.create','social.tasks.update',
 'social.directory.read','social.events.read','social.events.write','social.leave.read','social.leave.request','social.attendance.read','social.payroll.read']::text[]
$$;
create function momo_employee_private.seed_presets(org uuid) returns void language plpgsql security definer set search_path='' as $$
declare preset text;label text;candidate text;role_id uuid;codes text[];n integer;code text;scope_value text;
begin
 foreach preset in array array['employee','finance','department_head','manager','operator','director','developer'] loop
  if exists(select 1 from public.roles r where r.organization_id=org and r.preset_key=preset) then continue;end if;
  label:=case preset when 'employee' then 'Ажилтан' when 'finance' then 'Санхүүгийн ажилтан' when 'department_head' then 'Албаны ахлах'
   when 'manager' then 'Менежер' when 'operator' then 'Оператор' when 'director' then 'Захирал' else 'Хөгжүүлэгч' end;
  candidate:=label;n:=0;
  while exists(select 1 from public.roles r where r.organization_id=org and lower(r.name)=lower(candidate)) loop
   n:=n+1;if n>100 then raise exception 'Preset name collision requires review' using errcode='23505';end if;
   candidate:=label||' · загвар '||n::text;
  end loop;
  insert into public.roles(organization_id,name,description,is_system,preset_key,role_type)
   values(org,candidate,'MOMO ERP эрхийн загвар; хуулбарлан тохируулж болно.',true,preset,preset) returning id into role_id;
  codes:=momo_employee_private.base_codes();
  if preset='finance' then codes:=codes||array['finance.view','finance.manage','reports.view','social.payroll.prepare','social.payroll.publish'];
  elsif preset='department_head' then codes:=codes||array['reports.view','social.tasks.assign','social.leave.approve','social.attendance.manage'];
  elsif preset='manager' then codes:=codes||array['reports.view','social.tasks.assign','social.tasks.assign_heads','social.leave.approve','social.attendance.manage'];
  elsif preset='operator' then codes:=codes||array['dashboard.view','pages.read','products.read','leads.read','leads.create','leads.update','calls.create','orders.read','orders.create','orders.update'];
  elsif preset='developer' then codes:=codes||array['users.read','users.manage','settings.manage','social.technical.manage'];
  elsif preset='director' then select array_agg(p.code order by p.code) into codes from public.permissions p;end if;
  for code in select distinct c from unnest(codes) c join public.permissions p on p.code=c loop
   insert into public.role_permissions(role_id,permission_code) values(role_id,code);
   scope_value:=case when left(code,7)<>'social.' or preset='director' then 'organization'
    when code in('social.posts.read','social.directory.read','social.events.read','social.tasks.assign_heads','social.technical.manage') then 'organization'
    when preset='finance' and code like 'social.payroll.%' then 'organization'
    when preset in('department_head','manager') and code in('social.tasks.read','social.tasks.update','social.tasks.assign','social.leave.read','social.leave.approve','social.attendance.read','social.attendance.manage') then 'department'
    else 'own' end;
   insert into public.role_permission_scopes(role_id,permission_code,scope) values(role_id,code,scope_value);
  end loop;
 end loop;
end $$;
do $$declare org uuid;begin for org in select id from public.organizations loop perform momo_employee_private.seed_presets(org);end loop;end $$;

-- Harmless baseline access is additive only for preexisting internal roles.
-- Legacy English Manager users are not made department heads or payroll staff.
insert into public.role_permissions(role_id,permission_code)
select r.id,c from public.roles r cross join unnest(momo_employee_private.base_codes()) c
where r.preset_key is null and r.name<>'Meta App Reviewer' on conflict do nothing;
insert into public.role_permissions(role_id,permission_code)
select r.id,'social.technical.manage' from public.roles r where r.is_system and r.name='Admin'
 and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='users.manage') on conflict do nothing;
insert into public.role_permission_scopes(role_id,permission_code,scope)
select rp.role_id,rp.permission_code,case when rp.permission_code in('social.posts.read','social.directory.read','social.events.read','social.technical.manage') or left(rp.permission_code,7)<>'social.' then 'organization' else 'own' end
from public.role_permissions rp join public.roles r on r.id=rp.role_id
where r.preset_key is null and r.name<>'Meta App Reviewer' on conflict do nothing;

-- Future legacy bootstrap must not turn technical Admin into a payroll/director
-- role merely because the permission catalogue now contains Social actions.
do $$declare definition text;needle text:='select admin_role, code from public.permissions';begin
 definition:=pg_get_functiondef('public.provision_default_roles(uuid)'::regprocedure);
 if position(needle in definition)=0 then raise exception 'Legacy Admin bootstrap source requires review';end if;
 definition:=replace(definition,needle,needle||' where left(code,7)<>''social.'' or code=any(momo_employee_private.base_codes()) or code=''social.technical.manage''');
 execute definition;
end $$;

create function momo_employee_private.permission_scopes(target uuid) returns jsonb language sql stable security definer set search_path='' as $$
 with employee as(select p.id,p.organization_id from public.profiles p where p.id=target and p.status='active'),
 assigned as(select r.id from employee p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id),
 effective as(select id from assigned union all select r.id from employee p join public.roles r on r.organization_id=p.organization_id and r.preset_key='employee' where not exists(select 1 from assigned)),
 grants as(select rp.permission_code,max(case coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end) when 'organization' then 2 when 'department' then 1 else 0 end) scope_rank
 from effective e join public.role_permissions rp on rp.role_id=e.id left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.permission_code not in('users.manage','settings.manage','reports.manage') or momo_reports_private.actor_permission(target,rp.permission_code) group by rp.permission_code)
 select coalesce(jsonb_object_agg(permission_code,case scope_rank when 2 then 'organization' when 1 then 'department' else 'own' end),'{}'::jsonb) from grants
$$;
create or replace function momo_employee_private.member(target uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',p.id,'organization_id',p.organization_id,
  'name',coalesce(nullif(trim(concat_ws(' ',p.last_name,p.first_name)),''),'Ажилтан'),'position',coalesce(p.position,''),'department',coalesce(trim(p.department),''),
  'role',coalesce((select case when r.name='Admin' and r.is_system then 'developer' else coalesce(nullif(r.role_type,'custom'),'custom') end from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id where ur.user_id=p.id order by (r.preset_key is not null) desc,r.name limit 1),'employee'),
  'role_name',coalesce((select r.name from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id where ur.user_id=p.id order by r.name limit 1),'Ажилтан'),'role_names',coalesce((select jsonb_agg(r.name order by r.name) from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id where ur.user_id=p.id),'[]'::jsonb),
  'is_department_head',exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id where ur.user_id=p.id and r.role_type='department_head'))
 from public.profiles p where p.id=target and p.status='active' and p.organization_id is not null and not exists(
  select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id where ur.user_id=p.id and r.name='Meta App Reviewer')
$$;
create or replace function momo_employee_private.actor() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb;s jsonb;begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='42501';end if;
 a:=momo_employee_private.member(auth.uid());if a is null then raise exception 'Active internal employee required' using errcode='42501';end if;
 s:=momo_employee_private.permission_scopes(auth.uid());return a||jsonb_build_object('scopes',s,'capabilities',(select coalesce(jsonb_agg(k order by k),'[]'::jsonb) from jsonb_object_keys(s) k));
end $$;
create function momo_employee_private.has(a jsonb,code text) returns boolean language sql immutable set search_path='' as $$select coalesce((a->'scopes') ? code,false)$$;
create function momo_employee_private.in_scope(a jsonb,b jsonb,code text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(a->>'organization_id'=b->>'organization_id' and momo_employee_private.has(a,code) and
  (a->'scopes'->>code='organization' or a->>'id'=b->>'id' or (a->'scopes'->>code='department' and momo_employee_private.same_department(a,b))),false)
$$;
create or replace function momo_employee_private.can_assign(a jsonb,b jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce((a->>'id'=b->>'id' and momo_employee_private.in_scope(a,b,'social.tasks.create')) or
   (not coalesce((b->>'is_department_head')::boolean,false) and momo_employee_private.in_scope(a,b,'social.tasks.assign')) or
   (coalesce((b->>'is_department_head')::boolean,false) and momo_employee_private.in_scope(a,b,'social.tasks.assign_heads')),false)
$$;
create or replace function momo_employee_private.can_manage_subject(a jsonb,b jsonb) returns boolean language sql immutable set search_path='' as $$select false$$;
-- Historical subjects may be inactive. This descriptor never authorizes an
-- actor or a mutation target; it only preserves scoped archive visibility.
create function momo_employee_private.subject_descriptor(target uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',p.id,'organization_id',p.organization_id,'name',coalesce(nullif(trim(concat_ws(' ',p.last_name,p.first_name)),''),'Ажилтан'),'department',coalesce(trim(p.department),'')) from public.profiles p where p.id=target
$$;
create or replace function momo_employee_private.export_record(r momo_employee_private.records) returns jsonb language sql stable security definer set search_path='' as $$
 select r.data || jsonb_build_object('id',r.id,'version',r.version,'created_by',r.created_by,'created_at',r.created_at,'updated_at',r.updated_at,
  'subject_name',momo_employee_private.subject_descriptor(r.subject_id)->>'name','subject_department',momo_employee_private.subject_descriptor(r.subject_id)->>'department',
  'author_name',momo_employee_private.subject_descriptor(r.created_by)->>'name')
$$;
create or replace function momo_employee_private.visible(a jsonb,r momo_employee_private.records) returns boolean language plpgsql stable security definer set search_path='' as $$
declare b jsonb;begin
 if (a->>'organization_id')::uuid<>r.organization_id then return false;end if;
 b:=momo_employee_private.subject_descriptor(coalesce(r.subject_id,r.created_by));
 if r.kind='post' then return momo_employee_private.in_scope(a,b,'social.posts.read');
 elsif r.kind='event' then return momo_employee_private.in_scope(a,b,'social.events.read');
 elsif r.kind='task' then return momo_employee_private.in_scope(a,b,'social.tasks.read') or
  (r.created_by=(a->>'id')::uuid and momo_employee_private.has(a,'social.tasks.read'));
 elsif r.kind='leave' then return momo_employee_private.in_scope(a,b,'social.leave.read');
 elsif r.kind='schedule' then return momo_employee_private.in_scope(a,b,'social.attendance.read');
 elsif r.kind='payroll' then
  if not momo_employee_private.in_scope(a,b,'social.payroll.read') then return false;end if;
  return a->'scopes'->>'social.payroll.read'<>'own' or r.data->>'status'='published' or
   momo_employee_private.in_scope(a,b,'social.payroll.prepare') or momo_employee_private.in_scope(a,b,'social.payroll.publish');
 end if;return false;
end $$;

create function momo_employee_private.role_info(target uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',r.id,'name',r.name,'description',r.description,'is_system',r.is_system,
  'preset',coalesce(r.preset_key,r.role_type),'locked',r.is_system or r.name='Meta App Reviewer',
  'assigned_to_actor',exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role_id=r.id),
  'permission_codes',coalesce((select jsonb_agg(rp.permission_code order by rp.permission_code) from public.role_permissions rp where rp.role_id=r.id),'[]'::jsonb),
  'scopes',coalesce((select jsonb_object_agg(rp.permission_code,coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end)) from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=r.id),'{}'::jsonb))
 from public.roles r where r.id=target and r.organization_id=public.current_organization_id()
$$;
create function momo_employee_private.settings_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();roles jsonb;permissions jsonb;begin
 if not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') then raise exception 'Settings access denied' using errcode='42501';end if;
 select coalesce(jsonb_agg(momo_employee_private.role_info(r.id) order by r.name),'[]'::jsonb) into roles from public.roles r where r.organization_id=(a->>'organization_id')::uuid;
 select coalesce(jsonb_agg(jsonb_build_object('code',p.code,'module',p.module,'description',p.description,'owner_only',p.code in('users.manage','settings.manage','reports.manage'),'scope_options',case when left(p.code,7)='social.' then jsonb_build_array('own','department','organization') else jsonb_build_array('organization') end) order by p.module,p.code),'[]'::jsonb) into permissions from public.permissions p;
 return jsonb_build_object('is_owner',momo_reports_private.is_owner(auth.uid()),'owner_only_codes',jsonb_build_array('users.manage','settings.manage','reports.manage'),'roles',roles,'permissions',permissions,'presets',(select coalesce(jsonb_agg(r),'[]'::jsonb) from jsonb_array_elements(roles) r where r->>'preset'<>'custom' and (r->>'is_system')::boolean),'can_manage',momo_employee_private.has(a,'users.manage'));
end $$;
create function momo_employee_private.settings_save_role(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;target uuid;old public.roles;
 name_value text;description_value text;preset_value text;codes text[];code text;scope_value text;field text;scopes jsonb;
begin
 if not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'Role management denied' using errcode='42501';end if;
 if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>100000 then raise exception 'Invalid role payload' using errcode='22023';end if;
 for field in select jsonb_object_keys(payload) loop if field not in('id','name','description','permission_codes','scopes','preset','role_type') then raise exception 'Unsupported role field' using errcode='22023';end if;end loop;
 if jsonb_typeof(payload->'name') is distinct from 'string' or length(trim(payload->>'name')) not between 1 and 100 or
  (payload ? 'description' and (jsonb_typeof(payload->'description') is distinct from 'string' or length(payload->>'description')>2000)) or
  jsonb_typeof(payload->'permission_codes') is distinct from 'array' or jsonb_array_length(payload->'permission_codes')>1000 then raise exception 'Invalid role fields' using errcode='22023';end if;
 if exists(select 1 from jsonb_array_elements(payload->'permission_codes') c where jsonb_typeof(c)<>'string') then raise exception 'Invalid permission code' using errcode='22023';end if;
 select coalesce(array_agg(c order by c),array[]::text[]) into codes from(select distinct jsonb_array_elements_text(payload->'permission_codes') c) q;
 if exists(select 1 from unnest(codes) c where not exists(select 1 from public.permissions p where p.code=c)) then raise exception 'Unknown permission requested' using errcode='22023';end if;
 scopes:=coalesce(payload->'scopes','{}'::jsonb);
 if jsonb_typeof(scopes)<>'object' then raise exception 'Invalid role scopes' using errcode='22023';end if;
 for code in select jsonb_object_keys(scopes) loop
  if not(code=any(codes)) or jsonb_typeof(scopes->code) is distinct from 'string' or scopes->>code not in('own','department','organization') or
   (left(code,7)<>'social.' and scopes->>code<>'organization') then raise exception 'Unsupported permission scope' using errcode='22023';end if;
 end loop;
 target:=nullif(payload->>'id','')::uuid;name_value:=trim(payload->>'name');description_value:=coalesce(payload->>'description','');
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
 if (a->>'organization_id')::uuid<>org or not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'Role management revoked' using errcode='42501';end if;
 if target is not null then
  select * into old from public.roles r where r.id=target and r.organization_id=org for update;
  if not found or old.is_system or old.name='Meta App Reviewer' then raise exception 'Role is locked or unavailable' using errcode='42501';end if;
  if exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role_id=target) then raise exception 'Cannot edit own assigned role' using errcode='42501';end if;
 end if;
 preset_value:=coalesce(payload->>'preset',payload->>'role_type',old.role_type,'custom');
 if preset_value not in('custom','employee','finance','department_head','manager','operator','director','developer') then raise exception 'Invalid role classification' using errcode='22023';end if;
 if target is null then
  insert into public.roles(organization_id,name,description,is_system,role_type) values(org,name_value,description_value,false,preset_value) returning id into target;
 else update public.roles set name=name_value,description=description_value,role_type=preset_value,updated_at=now() where id=target;end if;
 delete from public.role_permissions where role_id=target;
 foreach code in array codes loop
  insert into public.role_permissions(role_id,permission_code) values(target,code);
  scope_value:=coalesce(scopes->>code,case when left(code,7)='social.' then 'own' else 'organization' end);
  insert into public.role_permission_scopes(role_id,permission_code,scope) values(target,code,scope_value);
 end loop;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'role_saved','settings_role',target,jsonb_build_object('permission_count',cardinality(codes)));
 return momo_employee_private.role_info(target);
exception when invalid_text_representation then raise exception 'Invalid role field format' using errcode='22023';
end $$;

create function momo_employee_private.settings_assign_role(target_user uuid,target_role uuid) returns void language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 if not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'User management denied' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
 if (a->>'organization_id')::uuid<>org or not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'User management revoked' using errcode='42501';end if;
 if target_user=auth.uid() then raise exception 'Cannot change own role' using errcode='42501';end if;
 if not exists(select 1 from public.profiles p where p.id=target_user and p.organization_id=org) or exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target_user and r.name='Meta App Reviewer') then raise exception 'Employee unavailable' using errcode='42501';end if;
 if not exists(select 1 from public.roles r where r.id=target_role and r.organization_id=org and r.name<>'Meta App Reviewer') then raise exception 'Role unavailable' using errcode='42501';end if;
 if exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target_user and r.role_type='director')
  and not exists(select 1 from public.roles r where r.id=target_role and r.role_type='director')
  and not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=org join public.profiles p on p.id=ur.user_id and p.organization_id=org and p.status='active' where ur.user_id<>target_user and r.role_type='director') then raise exception 'Cannot remove last director' using errcode='42501';end if;
 delete from public.user_roles where user_id=target_user;
 insert into public.user_roles(user_id,role_id,assigned_by) values(target_user,target_role,auth.uid());
end $$;

create function momo_employee_private.settings_update_employee(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;target uuid;old public.profiles;role_id uuid;field text;begin
 if not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'Employee management denied' using errcode='42501';end if;
 if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>12000 then raise exception 'Invalid employee payload' using errcode='22023';end if;
 for field in select jsonb_object_keys(payload) loop
  if field not in('id','first_name','last_name','phone','department','position','employment_start_date','status','role_id') then raise exception 'Unsupported employee field' using errcode='22023';end if;
  if field<>'employment_start_date' and jsonb_typeof(payload->field) is distinct from 'string' then raise exception 'Employee fields must be text' using errcode='22023';end if;
  if length(payload->>field)>500 then raise exception 'Employee field too long' using errcode='22023';end if;
 end loop;
 target:=(payload->>'id')::uuid;perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
 if (a->>'organization_id')::uuid<>org or not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'Employee management revoked' using errcode='42501';end if;
 select * into old from public.profiles p where p.id=target and p.organization_id=org for update;
 a:=momo_employee_private.actor();
 if (a->>'organization_id')::uuid<>org or not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then raise exception 'Employee management revoked' using errcode='42501';end if;
 if not found or exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.name='Meta App Reviewer') then raise exception 'Employee unavailable' using errcode='42501';end if;
 if payload ? 'status' and payload->>'status' not in('active','invited','disabled') then raise exception 'Invalid employee status' using errcode='22023';end if;
 if payload ? 'employment_start_date' and payload->>'employment_start_date' is not null and (jsonb_typeof(payload->'employment_start_date')<>'string' or payload->>'employment_start_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (payload->>'employment_start_date')::date::text<>payload->>'employment_start_date') then raise exception 'Invalid employment date' using errcode='22023';end if;
 if target=auth.uid() and ((payload ? 'department' and payload->>'department' is distinct from old.department) or (payload ? 'position' and payload->>'position' is distinct from old.position) or (payload ? 'status' and payload->>'status' is distinct from old.status::text) or (payload ? 'employment_start_date' and (payload->>'employment_start_date')::date is distinct from old.employment_start_date)) then raise exception 'Cannot change own authority fields' using errcode='42501';end if;
 if old.status='active' and payload ? 'status' and payload->>'status'<>'active'
  and exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.role_type='director')
  and not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=org join public.profiles p on p.id=ur.user_id and p.organization_id=org and p.status='active' where ur.user_id<>target and r.role_type='director') then raise exception 'Cannot disable last active director' using errcode='42501';end if;
 if payload ? 'role_id' then
  role_id:=(payload->>'role_id')::uuid;
  if target=auth.uid() then
   if not exists(select 1 from public.user_roles ur where ur.user_id=target and ur.role_id=role_id) or (select count(*) from public.user_roles ur where ur.user_id=target)<>1 then raise exception 'Cannot change own role' using errcode='42501';end if;
  else perform momo_employee_private.settings_assign_role(target,role_id);end if;
 end if;
 update public.profiles set first_name=case when payload ? 'first_name' then trim(payload->>'first_name') else first_name end,
  last_name=case when payload ? 'last_name' then trim(payload->>'last_name') else last_name end,phone=case when payload ? 'phone' then trim(payload->>'phone') else phone end,
  department=case when payload ? 'department' then trim(payload->>'department') else department end,position=case when payload ? 'position' then trim(payload->>'position') else position end,
  employment_start_date=case when payload ? 'employment_start_date' then (payload->>'employment_start_date')::date else employment_start_date end,
  status=case when payload ? 'status' then (payload->>'status')::public.profile_status else status end,updated_at=now() where id=target;
 return (select jsonb_build_object('id',p.id,'first_name',p.first_name,'last_name',p.last_name,'phone',p.phone,'department',p.department,'position',p.position,'employment_start_date',p.employment_start_date,'status',p.status,'role_id',(select ur.role_id from public.user_roles ur where ur.user_id=target order by ur.created_at limit 1)) from public.profiles p where p.id=target);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid employee field format' using errcode='22023';
end $$;

-- Source scope fields cannot be self-edited through the legacy profiles table.
create function momo_employee_private.guard_self_profile_scope() returns trigger language plpgsql security definer set search_path='' as $$
begin if auth.uid()=old.id and (new.department is distinct from old.department or new.position is distinct from old.position or new.status is distinct from old.status or new.organization_id is distinct from old.organization_id or new.employment_start_date is distinct from old.employment_start_date or new.email is distinct from old.email) then raise exception 'Cannot change own authority fields' using errcode='42501';end if;return new;end $$;
create trigger employee_guard_self_scope before update on public.profiles for each row execute function momo_employee_private.guard_self_profile_scope();

create function public.settings_role_context() returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.settings_context()$$;
create function public.settings_save_role(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.settings_save_role(payload)$$;
create function public.settings_update_employee(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.settings_update_employee(payload)$$;
create or replace function public.create_custom_role(role_name text,role_description text,permission_codes text[]) returns uuid language sql security invoker set search_path='' as $$
 select (momo_employee_private.settings_save_role(jsonb_build_object('name',role_name,'description',coalesce(role_description,''),'permission_codes',to_jsonb(permission_codes)))->>'id')::uuid
$$;
create or replace function public.update_custom_role(target_role_id uuid,role_name text,role_description text,permission_codes text[]) returns void language plpgsql security invoker set search_path='' as $$
begin perform momo_employee_private.settings_save_role(jsonb_build_object('id',target_role_id,'name',role_name,'description',coalesce(role_description,''),'permission_codes',to_jsonb(permission_codes),'scopes',coalesce((select jsonb_object_agg(key,value) from jsonb_each(momo_employee_private.role_info(target_role_id)->'scopes') where key=any(permission_codes)),'{}'::jsonb)));end $$;
create or replace function public.assign_user_role(target_user_id uuid,target_role_id uuid) returns void language sql security invoker set search_path='' as $$select momo_employee_private.settings_assign_role(target_user_id,target_role_id)$$;

revoke all on all functions in schema momo_employee_private from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.context(),momo_employee_private.list(text),momo_employee_private.save(text,jsonb),momo_employee_private.settings_context(),momo_employee_private.settings_save_role(jsonb),momo_employee_private.settings_update_employee(jsonb),momo_employee_private.settings_assign_role(uuid,uuid),momo_employee_private.role_info(uuid) to authenticated;
revoke all on function public.settings_role_context(),public.settings_save_role(jsonb),public.settings_update_employee(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.settings_role_context(),public.settings_save_role(jsonb),public.settings_update_employee(jsonb) to authenticated;
-- Deprecated silo assignment is unavailable even though its old wrapper remains.
revoke all on function public.employee_social_assign_role(uuid,text,text) from public,anon,authenticated,service_role;
create or replace function momo_employee_private.context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();members jsonb;all_members jsonb;targets jsonb;begin
 select coalesce(jsonb_agg(m order by m->>'name',m->>'id'),'[]'::jsonb) into all_members from(
 select momo_employee_private.member(p.id) m from public.profiles p where p.organization_id=(a->>'organization_id')::uuid and p.status='active' order by p.id limit 1000) q
 where m is not null;
 select coalesce(jsonb_agg(m-'organization_id'),'[]'::jsonb) into members from jsonb_array_elements(all_members) m
 where m->>'id'=a->>'id' or momo_employee_private.in_scope(a,m,'social.directory.read');
 targets:=jsonb_build_object(
  'tasks',(select coalesce(jsonb_agg(m-'organization_id'),'[]'::jsonb) from jsonb_array_elements(all_members) m where momo_employee_private.can_assign(a,m)),
  'payroll',(select coalesce(jsonb_agg(m-'organization_id'),'[]'::jsonb) from jsonb_array_elements(all_members) m where momo_employee_private.in_scope(a,m,'social.payroll.read') and (momo_employee_private.in_scope(a,m,'social.payroll.prepare') or momo_employee_private.in_scope(a,m,'social.payroll.publish'))),
  'attendance',(select coalesce(jsonb_agg(m-'organization_id'),'[]'::jsonb) from jsonb_array_elements(all_members) m where momo_employee_private.in_scope(a,m,'social.attendance.manage')),
  'leave',(select coalesce(jsonb_agg(m-'organization_id'),'[]'::jsonb) from jsonb_array_elements(all_members) m where m->>'id'<>a->>'id' and momo_employee_private.in_scope(a,m,'social.leave.approve')));
 return jsonb_build_object('actor',a-array['organization_id','capabilities','scopes'],'capabilities',a->'capabilities','scopes',a->'scopes','roles','[]'::jsonb,'members',members,'targets',targets,'is_owner',momo_reports_private.is_owner(auth.uid()));
end $$;
create or replace function momo_employee_private.assign_role(target_user_id uuid,role_code text,department_name text) returns jsonb language plpgsql set search_path='' as $$
begin raise exception 'Use Settings employee role assignment' using errcode='42501';end $$;

create or replace function momo_employee_private.save(record_kind text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();b jsonb;old momo_employee_private.records;fresh momo_employee_private.records;
  body jsonb;allowed text[];target uuid;record_id uuid;actor_id uuid:=(a->>'id')::uuid;org uuid:=(a->>'organization_id')::uuid;
  creating boolean;field text;base numeric;adds numeric;deducts numeric;start_stamp timestamptz;end_stamp timestamptz;
begin
  if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>30000 then
    raise exception 'Invalid record payload' using errcode='22023';end if;
  allowed:=case record_kind when 'post' then array['title','body'] when 'task' then array['title','description','assignee_id','due_date','status']
    when 'event' then array['title','description','starts_at','ends_at','location']
    when 'leave' then array['user_id','starts_on','ends_on','reason','status']
    when 'schedule' then array['user_id','work_date','starts_at','ends_at','note']
    when 'payroll' then array['user_id','period','base_amount','additions','deductions','status'] else null end;
  if allowed is null then raise exception 'Invalid record kind' using errcode='22023';end if;
  for field in select jsonb_object_keys(payload) loop
    if not(field=any(allowed||array['id','version'])) then raise exception 'Unsupported record field' using errcode='22023';end if;
  end loop;
  record_id:=nullif(payload->>'id','')::uuid;creating:=record_id is null;
  if not creating then
    select * into old from momo_employee_private.records r where r.id=record_id and r.organization_id=org and r.kind=record_kind for update;
    -- A queued update may acquire the row only after its Finance/Head authority
    -- was revoked. Re-read active membership after the lock, before checking
    -- visibility or using any role/department capability for this mutation.
    a:=momo_employee_private.actor();
    if (a->>'organization_id')::uuid<>org then raise exception 'Organization changed' using errcode='42501';end if;
    if not found or not momo_employee_private.visible(a,old) then raise exception 'Record unavailable' using errcode='42501';end if;
    if jsonb_typeof(payload->'version') is distinct from 'number' or (payload->>'version')::numeric<>old.version then
      raise exception 'Record changed; refresh before saving' using errcode='40001';end if;
  end if;
  body:=coalesce(old.data,'{}'::jsonb)||(payload-array['id','version']);
  if record_kind in('post','task','event') then
    if jsonb_typeof(body->'title') is distinct from 'string' or length(trim(body->>'title')) not between 1 and 200 then
      raise exception 'Title required (1-200 characters)' using errcode='22023';end if;
    body:=body||jsonb_build_object('title',trim(body->>'title'));
  end if;
  for field in select unnest(case record_kind when 'post' then array['body'] when 'task' then array['description']
    when 'event' then array['description','location'] when 'leave' then array['reason'] when 'schedule' then array['note'] else array[]::text[] end) loop
    if body ? field and (jsonb_typeof(body->field) is distinct from 'string' or length(body->>field)>12000) then
      raise exception 'Invalid text field' using errcode='22023';end if;
    body:=jsonb_build_object(field,'')||body;
  end loop;
  if record_kind in('post','event') then
    if not momo_employee_private.in_scope(a,case when creating then a else momo_employee_private.subject_descriptor(old.created_by) end,
      case when record_kind='post' then 'social.posts.write' else 'social.events.write' end) then raise exception 'Content write permission required' using errcode='42501';end if;
    if record_kind='post' and length(trim(body->>'body'))=0 then raise exception 'Post body required' using errcode='22023';end if;
    if record_kind='event' then
      if jsonb_typeof(body->'starts_at') is distinct from 'string' or jsonb_typeof(body->'ends_at') is distinct from 'string' then raise exception 'Event times required' using errcode='22023';end if;
      start_stamp:=(body->>'starts_at')::timestamptz;end_stamp:=(body->>'ends_at')::timestamptz;
      if not isfinite(start_stamp) or not isfinite(end_stamp) or end_stamp<=start_stamp or end_stamp-start_stamp>interval '366 days' then raise exception 'Invalid event time range' using errcode='22023';end if;
      body:=body||jsonb_build_object('starts_at',start_stamp,'ends_at',end_stamp);
    end if;
  else
    target:=nullif(body->>case when record_kind='task' then 'assignee_id' else 'user_id' end,'')::uuid;
    if target is null and record_kind in('task','leave') then target:=actor_id;end if;
    b:=momo_employee_private.member(target);
    if b is null or (b->>'organization_id')::uuid<>org then raise exception 'Active organization employee required' using errcode='22023';end if;
    body:=body||jsonb_build_object(case when record_kind='task' then 'assignee_id' else 'user_id' end,target);
    if record_kind='task' then
      body:=jsonb_build_object('status','planned','due_date',null)||body;
      if jsonb_typeof(body->'status') is distinct from 'string' or body->>'status' not in('planned','in_progress','review','done') then raise exception 'Invalid task status' using errcode='22023';end if;
      if body->>'due_date' is not null and (jsonb_typeof(body->'due_date') is distinct from 'string' or body->>'due_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (body->>'due_date')::date::text<>body->>'due_date') then raise exception 'Invalid task date' using errcode='22023';end if;
      if creating then
        if not momo_employee_private.has(a,'social.tasks.create') or not momo_employee_private.can_assign(a,b) then raise exception 'Task creation/assignment forbidden' using errcode='42501';end if;
      elsif old.subject_id=actor_id and old.created_by<>actor_id then
        if target<>actor_id or (body-'status')<>(old.data-'status') or not momo_employee_private.in_scope(a,b,'social.tasks.update') then raise exception 'Only assigned employee task status may change' using errcode='42501';end if;
      else
        if not momo_employee_private.in_scope(a,momo_employee_private.subject_descriptor(old.subject_id),'social.tasks.update') or
          (old.created_by<>actor_id and a->'scopes'->>'social.tasks.update'='own') or
          (target<>old.subject_id and not momo_employee_private.can_assign(a,b)) then raise exception 'Task update scope denied' using errcode='42501';end if;
      end if;
    elsif record_kind='leave' then
      body:=jsonb_build_object('status','pending')||body;
      if jsonb_typeof(body->'status') is distinct from 'string' or body->>'status' not in('pending','approved','rejected','cancelled') then raise exception 'Invalid leave status' using errcode='22023';end if;
      if jsonb_typeof(body->'starts_on') is distinct from 'string' or jsonb_typeof(body->'ends_on') is distinct from 'string' or
        body->>'starts_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or body->>'ends_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or
        (body->>'starts_on')::date>(body->>'ends_on')::date or (body->>'ends_on')::date-(body->>'starts_on')::date>366 or
        (body->>'starts_on')::date::text<>body->>'starts_on' or (body->>'ends_on')::date::text<>body->>'ends_on' then raise exception 'Invalid leave dates' using errcode='22023';end if;
      if length(trim(body->>'reason'))=0 then raise exception 'Leave reason required' using errcode='22023';end if;
      if creating then
        if target<>actor_id or body->>'status'<>'pending' or not momo_employee_private.has(a,'social.leave.request') then raise exception 'Employees request own leave with request permission' using errcode='42501';end if;
      elsif old.subject_id=actor_id and target=actor_id and old.data->>'status'='pending' and body->>'status' in('pending','cancelled') and momo_employee_private.has(a,'social.leave.request') then null;
      elsif target=old.subject_id and target<>actor_id and old.data->>'status'='pending' and body->>'status' in('approved','rejected')
        and (body-'status')=(old.data-'status') and momo_employee_private.in_scope(a,b,'social.leave.approve') then
        body:=body||jsonb_build_object('decided_by',actor_id,'decided_at',now());
      else raise exception 'Leave approval forbidden' using errcode='42501';end if;
    elsif record_kind='schedule' then
      if not momo_employee_private.in_scope(a,b,'social.attendance.manage') or
        (not creating and old.subject_id<>target) then raise exception 'Schedule management forbidden' using errcode='42501';end if;
      if jsonb_typeof(body->'work_date') is distinct from 'string' or body->>'work_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (body->>'work_date')::date::text<>body->>'work_date' then raise exception 'Invalid work date' using errcode='22023';end if;
      if jsonb_typeof(body->'starts_at') is distinct from 'string' or jsonb_typeof(body->'ends_at') is distinct from 'string' then raise exception 'Schedule times required' using errcode='22023';end if;
      start_stamp:=(body->>'starts_at')::timestamptz;end_stamp:=(body->>'ends_at')::timestamptz;
      if not isfinite(start_stamp) or not isfinite(end_stamp) or end_stamp<=start_stamp or end_stamp-start_stamp>interval '24 hours' or
        (start_stamp at time zone 'Asia/Ulaanbaatar')::date<>(body->>'work_date')::date then raise exception 'Invalid schedule time range' using errcode='22023';end if;
      body:=body||jsonb_build_object('starts_at',start_stamp,'ends_at',end_stamp);
    elsif record_kind='payroll' then
      if not momo_employee_private.in_scope(a,b,'social.payroll.read') then raise exception 'Payroll read scope required' using errcode='42501';end if;
      if (creating or (body-'status')<>(old.data-'status') or coalesce(body->>'status','draft')<>'published') and not momo_employee_private.in_scope(a,b,'social.payroll.prepare') then raise exception 'Payroll preparation forbidden' using errcode='42501';end if;
      if body->>'status'='published' and not momo_employee_private.in_scope(a,b,'social.payroll.publish') then raise exception 'Payroll publication forbidden' using errcode='42501';end if;
      if not creating and (old.data->>'status'='published' or old.subject_id<>target) then raise exception 'Published payslip is immutable' using errcode='42501';end if;
      body:=jsonb_build_object('status','draft','additions',0,'deductions',0)||body;
      if jsonb_typeof(body->'status') is distinct from 'string' or body->>'status' not in('draft','published') or jsonb_typeof(body->'period') is distinct from 'string' or body->>'period' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then raise exception 'Invalid payroll period/status' using errcode='22023';end if;
      foreach field in array array['base_amount','additions','deductions'] loop
        if jsonb_typeof(body->field) is distinct from 'number' or (body->>field)::numeric<0 or (body->>field)::numeric>1000000000000 or round((body->>field)::numeric,2)<>(body->>field)::numeric then raise exception 'Invalid payroll amount' using errcode='22023';end if;
      end loop;
      base:=(body->>'base_amount')::numeric;adds:=(body->>'additions')::numeric;deducts:=(body->>'deductions')::numeric;
      if base+adds-deducts<0 or base+adds-deducts>1000000000000 then raise exception 'Invalid net payroll amount' using errcode='22023';end if;
      body:=body||jsonb_build_object('net_amount',base+adds-deducts);
      if body->>'status'='published' then
        if creating then raise exception 'Prepare a draft before publication' using errcode='22023';end if;
        body:=body||jsonb_build_object('published_at',now(),'published_by',actor_id);
      end if;
    end if;
  end if;
  if creating then
    insert into momo_employee_private.records(organization_id,kind,subject_id,data,created_by,updated_by)
      values(org,record_kind,target,body,actor_id,actor_id) returning * into fresh;
  else
    update momo_employee_private.records set subject_id=target,data=body,version=version+1,updated_by=actor_id,updated_at=now()
      where id=record_id returning * into fresh;
  end if;
  insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
    values(org,actor_id,case when creating then 'created' else 'updated' end,record_kind,fresh.id,
      jsonb_build_object('version',fresh.version,'status',body->>'status'));
  return momo_employee_private.export_record(fresh);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
  raise exception 'Invalid field format' using errcode='22023';
end $$;


revoke all on all functions in schema momo_employee_private from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.context(),momo_employee_private.list(text),momo_employee_private.save(text,jsonb),momo_employee_private.settings_context(),momo_employee_private.settings_save_role(jsonb),momo_employee_private.settings_update_employee(jsonb),momo_employee_private.settings_assign_role(uuid,uuid),momo_employee_private.role_info(uuid) to authenticated;
revoke all on function public.create_custom_role(text,text,text[]),public.update_custom_role(uuid,text,text,text[]),public.assign_user_role(uuid,uuid) from public,anon;
grant execute on function public.create_custom_role(text,text,text[]),public.update_custom_role(uuid,text,text,text[]),public.assign_user_role(uuid,uuid) to authenticated;
