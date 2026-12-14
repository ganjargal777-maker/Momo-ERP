-- Explicit role administration. No existing assignment or permission grant is
-- changed by installation. Disabled roles retain their assignments and grants.
-- Preserve the exact installed predecessor for a forward-safe code rollback.
-- This contains reviewed SQL definitions only, never account/business records.
create table momo_employee_private.role_action_baselines(signature text primary key,definition text not null);
alter table momo_employee_private.role_action_baselines enable row level security;
revoke all on momo_employee_private.role_action_baselines from public,anon,authenticated,service_role;
insert into momo_employee_private.role_action_baselines(signature,definition)
 values('momo_employee_private.settings_save_role(jsonb)',pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure));
alter table public.roles add column is_active boolean not null default true;
alter table public.roles add column is_core_admin boolean not null default false;
-- Preserve original role timestamps while initializing identity metadata only.
do $marker$ declare mode_value "char";begin
 select t.tgenabled into mode_value from pg_trigger t where t.tgrelid='public.roles'::regclass and t.tgname='set_roles_updated_at' and not t.tgisinternal;
 if mode_value is not null and mode_value<>'D' then alter table public.roles disable trigger set_roles_updated_at;end if;
 update public.roles set is_core_admin=true where is_system and name='Admin';
 if mode_value='O' then alter table public.roles enable trigger set_roles_updated_at;
 elsif mode_value='A' then alter table public.roles enable always trigger set_roles_updated_at;
 elsif mode_value='R' then alter table public.roles enable replica trigger set_roles_updated_at;end if;
end $marker$;

create or replace function momo_reports_private.raw_actor_permission(actor uuid,code text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id
 join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id and r.is_active
 join public.role_permissions rp on rp.role_id=r.id
 where p.id=$1 and p.status='active' and rp.permission_code=$2
 and (left($2,8)<>'finance.' or r.role_type in('finance','director') or (r.is_core_admin and momo_reports_private.is_owner($1))))
$$;
create or replace function momo_employee_private.permission_scopes(target uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 with employee as(select p.id,p.organization_id from public.profiles p where p.id=target and p.status='active'),
 assigned as(select r.id,r.is_active from employee p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id),
 effective as(select id from assigned where is_active union all
 select r.id from employee p join public.roles r on r.organization_id=p.organization_id and r.preset_key='employee' and r.is_active where not exists(select 1 from assigned)),
 grants as(select rp.permission_code,max(case coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end) when 'organization' then 2 when 'department' then 1 else 0 end) scope_rank
 from effective e join public.role_permissions rp on rp.role_id=e.id left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code
 where (rp.permission_code not in('users.manage','settings.manage','reports.manage') or momo_reports_private.actor_permission(target,rp.permission_code))
 and (left(rp.permission_code,8)<>'finance.' or momo_reports_private.raw_actor_permission(target,rp.permission_code)) group by rp.permission_code)
 select coalesce(jsonb_object_agg(permission_code,case scope_rank when 2 then 'organization' when 1 then 'department' else 'own' end),'{}'::jsonb) from grants
$$;
create or replace function momo_social_private.user_has_permission(subject_user uuid,subject_org uuid,required_permission text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id
 join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id and r.is_active
 join public.role_permissions rp on rp.role_id=r.id and rp.permission_code=required_permission
 where p.id=subject_user and p.organization_id=subject_org and p.status='active')
$$;

-- Identity, not the editable display name, protects the original Admin.
-- A configured owner and at least one active core Admin must keep management.
create function momo_employee_private.assert_role_administration_state(org uuid) returns void
language plpgsql security definer set search_path='' as $$
declare owner_id uuid;begin
 select user_id into owner_id from momo_reports_private.settings_owners where organization_id=org;
 if owner_id is null then return;end if;
 if not momo_reports_private.is_owner(owner_id) or not momo_reports_private.raw_actor_permission(owner_id,'users.manage')
 or not momo_reports_private.raw_actor_permission(owner_id,'settings.manage') then
  raise exception 'Cannot remove owner management access' using errcode='42501';end if;
 if not exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id
  join public.roles r on r.id=ur.role_id and r.organization_id=org and r.is_core_admin and r.is_active
  where p.organization_id=org and p.status='active'
   and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='users.manage')
   and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='settings.manage')) then
  raise exception 'Cannot remove last active core Admin' using errcode='42501';end if;
end $$;
create function momo_employee_private.guard_role_administration_state() returns trigger
language plpgsql security definer set search_path='' as $$
declare row_value jsonb;org uuid;begin
 row_value:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 if tg_table_name in('profiles','roles') then org:=(row_value->>'organization_id')::uuid;
 elsif tg_table_name='user_roles' then select organization_id into org from public.profiles where id=(row_value->>'user_id')::uuid;
 else select organization_id into org from public.roles where id=(row_value->>'role_id')::uuid;end if;
 if org is not null then
  perform pg_advisory_xact_lock(hashtextextended(org::text,110));
  perform momo_employee_private.assert_role_administration_state(org);
 end if;return null;
end $$;
create constraint trigger employee_role_core_state after insert or update or delete on public.roles deferrable initially deferred for each row execute function momo_employee_private.guard_role_administration_state();
create constraint trigger employee_role_grant_core_state after insert or update or delete on public.role_permissions deferrable initially deferred for each row execute function momo_employee_private.guard_role_administration_state();
create constraint trigger employee_role_link_core_state after insert or update or delete on public.user_roles deferrable initially deferred for each row execute function momo_employee_private.guard_role_administration_state();
create constraint trigger employee_profile_core_state after update or delete on public.profiles deferrable initially deferred for each row execute function momo_employee_private.guard_role_administration_state();

-- Archived employees keep their archive and status. Only an exact guarded
-- source-to-target transfer may change their role links.
create table momo_employee_private.role_transfer_context(
 transaction_id bigint primary key,organization_id uuid not null,source_id uuid not null,
 target_id uuid not null,actor_id uuid not null
);
alter table momo_employee_private.role_transfer_context enable row level security;
revoke all on momo_employee_private.role_transfer_context from public,anon,authenticated,service_role;
create or replace function momo_employee_private.guard_archived_role_link() returns trigger
language plpgsql security definer set search_path='' as $$
declare row_value public.user_roles;begin
 row_value:=case when tg_op='DELETE' then old else new end;
 if exists(select 1 from momo_employee_private.employee_archives r where r.user_id=row_value.user_id and r.restored_at is null)
 and not exists(select 1 from momo_employee_private.role_transfer_context c
  join public.profiles p on p.id=row_value.user_id and p.organization_id=c.organization_id
  where c.transaction_id=txid_current() and c.actor_id=auth.uid()
   and ((tg_op='DELETE' and row_value.role_id=c.source_id) or (tg_op='INSERT' and row_value.role_id=c.target_id))) then
  raise exception 'Restore archived employee before changing roles' using errcode='42501';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;

create or replace function momo_employee_private.role_info(target uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',r.id,'name',r.name,'description',r.description,'is_system',r.is_system,
 'preset',coalesce(r.preset_key,r.role_type),'locked',r.name='Meta App Reviewer',
 'assigned_to_actor',exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role_id=r.id),
 'is_active',r.is_active,'is_core_admin',r.is_core_admin,'updated_at',r.updated_at,
 'employee_count',(select count(*) from public.user_roles ur join public.profiles p on p.id=ur.user_id and p.organization_id=r.organization_id where ur.role_id=r.id),
 'can_edit',r.name<>'Meta App Reviewer','can_copy',r.name<>'Meta App Reviewer',
 'can_delete',not r.is_core_admin and r.name<>'Meta App Reviewer',
 'can_set_active',not r.is_core_admin and r.name<>'Meta App Reviewer',
 'can_merge',not r.is_core_admin and r.name<>'Meta App Reviewer',
 'protection_reason',case when r.name='Meta App Reviewer' then 'External reviewer role is protected' when r.is_core_admin then 'Core Admin management access is protected' else null end,
 'permission_codes',coalesce((select jsonb_agg(rp.permission_code order by rp.permission_code) from public.role_permissions rp where rp.role_id=r.id),'[]'::jsonb),
 'scopes',coalesce((select jsonb_object_agg(rp.permission_code,coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end)) from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=r.id),'{}'::jsonb))
 from public.roles r where r.id=target and r.organization_id=public.current_organization_id()
$$;

-- Patch guarded predecessors with asserted anchors, retaining the current
-- owner, live-session, archive, tenant, director and legacy-wrapper contracts.
do $patch$ declare definition text;needle text;begin
 definition:=pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure);
 definition:=replace(definition,'''scopes'',''preset'',''role_type''','''scopes'',''preset'',''role_type'',''expected_updated_at''');
 needle:='if not found or old.is_system or old.name=''Meta App Reviewer'' then';
 if position(needle in definition)=0 then raise exception 'Role saver predecessor requires review';end if;
 definition:=replace(definition,needle,'if not found or old.name=''Meta App Reviewer'' then');
 needle:='if exists(select 1 from public.user_roles ur where ur.user_id=auth.uid() and ur.role_id=target) then raise exception ''Cannot edit own assigned role'' using errcode=''42501'';end if;';
 if position(needle in definition)=0 then raise exception 'Own-role predecessor requires review';end if;
 definition:=replace(definition,needle,'if payload ? ''expected_updated_at'' and (payload->>''expected_updated_at'')::timestamptz is distinct from old.updated_at then raise exception ''Role changed; reload and retry'' using errcode=''40001'';end if;
  if old.is_core_admin and not (array[''users.manage'',''settings.manage'']::text[] <@ codes) then raise exception ''Core Admin management permissions are required'' using errcode=''42501'';end if;');
 needle:='return momo_employee_private.role_info(target);';
 if position(needle in definition)=0 then raise exception 'Role saver return requires review';end if;
 definition:=replace(definition,needle,'perform momo_employee_private.assert_role_administration_state(org);'||chr(10)||needle);
 execute definition;
 definition:=pg_get_functiondef('momo_employee_private.settings_assign_role(uuid,uuid)'::regprocedure);
 needle:='where r.id=target_role and r.organization_id=org and r.name<>''Meta App Reviewer''';
 if position(needle in definition)=0 then raise exception 'Role assignment predecessor requires review';end if;
 execute replace(definition,needle,needle||' and r.is_active');
 definition:=pg_get_functiondef('public.provision_default_roles(uuid)'::regprocedure);
 needle:='returning id into admin_role;';
 if position(needle in definition)=0 then raise exception 'Default role predecessor requires review';end if;
 execute replace(definition,needle,needle||chr(10)||'  update public.roles set is_core_admin=true where id=admin_role;');
 definition:=pg_get_functiondef('public.provision_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean)'::regprocedure);
 needle:='and r.organization_id = target_organization_id';
 if position(needle in definition)=0 then raise exception 'Invitation actor predecessor requires review';end if;
 definition:=replace(definition,needle,needle||' and r.is_active');
 needle:='where id = target_role_id and organization_id = target_organization_id';
 if position(needle in definition)=0 then raise exception 'Invitation target predecessor requires review';end if;
 execute replace(definition,needle,needle||' and is_active');
 definition:=pg_get_functiondef('public.bot_staff_access_decision(uuid,text,uuid,uuid,text,text,uuid,uuid)'::regprocedure);
 needle:='and r.organization_id = expected_organization';
 if position(needle in definition)=0 then raise exception 'Bot role reader predecessor requires review';end if;
 execute replace(definition,needle,needle||' and r.is_active');
 definition:=pg_get_functiondef('momo_employee_private.member(uuid)'::regprocedure);
 needle:='r.name=''Admin'' and r.is_system';
 if position(needle in definition)=0 then raise exception 'Employee role identity predecessor requires review';end if;
 definition:=replace(definition,needle,'r.is_core_admin');
 needle:='r.role_type=''department_head''';
 if position(needle in definition)=0 then raise exception 'Department head predecessor requires review';end if;
 execute replace(definition,needle,needle||' and r.is_active');
end $patch$;

create function momo_employee_private.settings_role_action(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a jsonb;org uuid;source public.roles;destination public.roles;source_id uuid;target_id uuid;
 action_value text;field text;count_value integer;name_value text;active_value boolean;result jsonb;
begin
 a:=momo_employee_private.archive_owner_actor();org:=(a->>'organization_id')::uuid;
 if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>12000 then raise exception 'Invalid role action' using errcode='22023';end if;
 for field in select jsonb_object_keys(payload) loop
  if field not in('action','source_id','target_id','confirmed','active','name','description','expected_updated_at') then raise exception 'Unsupported role action field' using errcode='22023';end if;
 end loop;
 action_value:=payload->>'action';source_id:=(payload->>'source_id')::uuid;target_id:=nullif(payload->>'target_id','')::uuid;
 if source_id is null or action_value is null or action_value not in('copy','delete','set_active','merge') then raise exception 'Invalid role action fields' using errcode='22023';end if;
 if action_value<>'copy' and payload->'confirmed' is distinct from 'true'::jsonb then raise exception 'Explicit confirmation required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));
 a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org then raise exception 'Role management revoked' using errcode='42501';end if;
 select * into source from public.roles where id=source_id and organization_id=org for update;
 if not found or source.name='Meta App Reviewer' then raise exception 'Role unavailable' using errcode='42501';end if;
 if payload ? 'expected_updated_at' and (payload->>'expected_updated_at')::timestamptz is distinct from source.updated_at then raise exception 'Role changed; reload and retry' using errcode='40001';end if;
 if action_value='copy' then
  name_value:=coalesce(payload->>'name',left(source.name,88)||' · хуулбар');
  result:=momo_employee_private.settings_save_role(jsonb_build_object('name',name_value,'description',coalesce(payload->>'description',source.description),
   'permission_codes',(momo_employee_private.role_info(source_id)->'permission_codes'),'scopes',(momo_employee_private.role_info(source_id)->'scopes'),'role_type',source.role_type));
  return result;
 end if;
 if source.is_core_admin then raise exception 'Core Admin cannot be deleted, disabled or merged' using errcode='42501';end if;
 if target_id=source_id then raise exception 'Replacement must be a different role' using errcode='22023';end if;
 if target_id is not null then
  select * into destination from public.roles where id=target_id and organization_id=org and is_active and name<>'Meta App Reviewer' for update;
  if not found then raise exception 'Replacement role unavailable' using errcode='42501';end if;
 end if;
 if action_value='merge' and target_id is null then raise exception 'Merge target is required' using errcode='22023';end if;
 select count(*)::integer into count_value from public.user_roles where role_id=source_id;
 if action_value='delete' and count_value>0 and target_id is null then raise exception 'Assigned employees require a replacement role' using errcode='22023';end if;
 if action_value='set_active' then
  if jsonb_typeof(payload->'active') is distinct from 'boolean' then raise exception 'Active flag must be boolean' using errcode='22023';end if;
  active_value:=(payload->>'active')::boolean;
  if active_value and target_id is not null then raise exception 'Enabling cannot transfer assignments' using errcode='22023';end if;
 end if;
 if target_id is not null then
  insert into momo_employee_private.role_transfer_context values(txid_current(),org,source_id,target_id,auth.uid());
  insert into public.user_roles(user_id,role_id,assigned_by)
   select user_id,target_id,auth.uid() from public.user_roles where role_id=source_id on conflict do nothing;
  delete from public.user_roles where role_id=source_id;
  delete from momo_employee_private.role_transfer_context where transaction_id=txid_current();
 end if;
 if action_value='set_active' then
  update public.roles set is_active=active_value,updated_at=clock_timestamp() where id=source_id;
  result:=momo_employee_private.role_info(source_id);
 else delete from public.roles where id=source_id;result:=jsonb_build_object('id',source_id,'deleted',true,'target_id',target_id);end if;
 if source.role_type='director' and exists(select 1 from public.profiles p where p.organization_id=org and p.status='active')
 and count_value>0 and not exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id
 join public.roles r on r.id=ur.role_id and r.organization_id=org and r.is_active and r.role_type='director'
 where p.organization_id=org and p.status='active') then raise exception 'Cannot remove last active director' using errcode='42501';end if;
 perform momo_employee_private.assert_role_administration_state(org);
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
 values(org,auth.uid(),'role_'||action_value,'settings_role',source_id,jsonb_build_object('target_id',target_id,'employee_count',count_value,'active',active_value));
 return result||jsonb_build_object('employee_count',count_value,'target_id',target_id);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
 raise exception 'Invalid role action field format' using errcode='22023';
end $$;
create function public.settings_role_action(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.settings_role_action(payload)$$;
revoke all on function momo_employee_private.assert_role_administration_state(uuid),momo_employee_private.guard_role_administration_state(),momo_employee_private.settings_role_action(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.settings_role_action(jsonb) to authenticated;
revoke all on function public.settings_role_action(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.settings_role_action(jsonb) to authenticated;

-- Real operation-specific grants. Existing manage grants retain their explicit
-- full-module meaning; installation never assigns the new codes to a role.
insert into public.permissions(code,module,description) values
 ('pages.create','facebook_pages','Facebook Page нэмэх'),('pages.update','facebook_pages','Facebook Page засах'),('pages.delete','facebook_pages','Facebook Page устгах'),
 ('products.create','products','Бараа, ангилал нэмэх'),('products.update','products','Бараа, ангилал засах'),('products.delete','products','Бараа, ангилал устгах'),
 ('inventory.create','inventory','Агуулах нэмэх'),('inventory.update','inventory','Агуулах, үлдэгдэл шинэчлэх'),('inventory.delete','inventory','Агуулах устгах'),
 ('deliveries.update','deliveries','Хүргэлтийн мэдээлэл шинэчлэх'),('finance.create','finance','Орлого, зарлага бүртгэх'),
 ('leads.delete','leads','Дугаар устгах'),('calls.update','calls','Залгалт засах'),('calls.delete','calls','Залгалт устгах'),('orders.delete','orders','Захиалга устгах')
on conflict(code) do nothing;

-- Preserve tenant predicates and all restrictive policies. Core workflow tables
-- retain their existing raw-DML revocations (including order/cash history).
do $$declare table_value text;module_value text;action_value text;predicate text;begin
 for table_value,module_value in select * from(values
  ('facebook_pages','pages'),('categories','products'),('products','products'),
  ('warehouses','inventory'),('inventory_balances','inventory'),('inventory_movements','inventory'),('deliveries','deliveries')) t(n,m) loop
  foreach action_value in array array['create','update','delete'] loop
   predicate:=format('organization_id=public.current_organization_id() and (public.has_permission(%L) or public.has_permission(%L))',module_value||'.manage',module_value||'.'||action_value);
   if action_value='create' then execute format('alter policy %I on public.%I with check (%s)',table_value||'_insert',table_value,predicate);
   elsif action_value='update' then execute format('alter policy %I on public.%I using (%s) with check (%s)',table_value||'_update',table_value,predicate,predicate);
   else execute format('alter policy %I on public.%I using (%s)',table_value||'_delete',table_value,predicate);end if;
  end loop;
 end loop;
 for table_value,module_value in select * from(values('lead_batches','leads'),('leads','leads'),('call_logs','calls'),('orders','orders'),('order_items','orders'),('order_status_history','orders')) t(n,m) loop
  execute format('alter policy %I on public.%I using (organization_id=public.current_organization_id() and public.has_permission(%L))',table_value||'_delete',table_value,module_value||'.delete');
 end loop;
 alter policy call_logs_update on public.call_logs using(organization_id=public.current_organization_id() and public.has_permission('calls.update')) with check(organization_id=public.current_organization_id() and public.has_permission('calls.update'));
end $$;
create function momo_core_private.require_action_permission(module_value text,action_value text) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();begin
 if auth.uid() is null or org is null or not(public.has_permission(module_value||'.manage') or public.has_permission(module_value||'.'||action_value)) then
  raise exception 'Operation permission denied' using errcode='42501';end if;return org;
end $$;
revoke all on function momo_core_private.require_action_permission(text,text) from public,anon,authenticated,service_role;
do $patch$ declare definition text;signature text;needle text;replacement text;begin
 for signature,needle,replacement in select * from(values
  ('public.core_save_product(jsonb)','momo_core_private.require_permission(''products.manage'')','momo_core_private.require_action_permission(''products'',case when nullif(payload->>''id'','''') is null then ''create'' else ''update'' end)'),
  ('public.core_save_warehouse(jsonb)','momo_core_private.require_permission(''inventory.manage'')','momo_core_private.require_action_permission(''inventory'',case when nullif(payload->>''id'','''') is null then ''create'' else ''update'' end)'),
  ('public.core_adjust_inventory(jsonb)','momo_core_private.require_permission(''inventory.manage'')','momo_core_private.require_action_permission(''inventory'',''update'')'),
  ('public.core_update_delivery(uuid,jsonb)','momo_core_private.require_permission(''deliveries.manage'')','momo_core_private.require_action_permission(''deliveries'',''update'')'),
  ('public.core_update_order(uuid,jsonb)','momo_core_private.require_permission(''deliveries.manage'')','momo_core_private.require_action_permission(''deliveries'',''update'')'),
  ('public.core_record_finance(jsonb)','momo_core_private.require_permission(''finance.manage'')','momo_core_private.require_action_permission(''finance'',''create'')')
 ) t(s,n,r) loop
  definition:=pg_get_functiondef(signature::regprocedure);
  if position(needle in definition)=0 then raise exception 'Core operation predecessor requires review: %',signature;end if;
  execute replace(definition,needle,replacement);
 end loop;
end $patch$;

-- Installation must fail closed if the current core/owner authority is invalid.
do $$declare org uuid;begin for org in select organization_id from momo_reports_private.settings_owners loop perform momo_employee_private.assert_role_administration_state(org);end loop;end $$;

