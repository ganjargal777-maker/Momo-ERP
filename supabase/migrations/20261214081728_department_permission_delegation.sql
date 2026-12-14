-- Explicit, server-enforced Director -> Manager -> Head -> Employee hierarchy.
-- Installation changes no existing permission grants, assignments or accounts.
alter table public.roles add column hierarchy_level integer not null default 0 check(hierarchy_level between 0 and 4);
alter table public.roles add column created_by uuid references public.profiles(id) on delete set null;
alter table public.roles add column scope_department text check(scope_department is null or (length(scope_department) between 1 and 120 and scope_department=trim(scope_department)));
do $marker$ declare mode_value "char";begin
 set constraints employee_role_core_state immediate;
 select t.tgenabled into mode_value from pg_trigger t where t.tgrelid='public.roles'::regclass and t.tgname='set_roles_updated_at' and not t.tgisinternal;
 if mode_value is not null and mode_value<>'D' then alter table public.roles disable trigger set_roles_updated_at;end if;
 update public.roles set hierarchy_level=case when is_core_admin then 4 when preset_key='director' and is_system then 3 when preset_key='manager' and is_system or is_system and name='Manager' then 2 when preset_key='department_head' and is_system then 1 else 0 end;
 if mode_value='O' then alter table public.roles enable trigger set_roles_updated_at;
 elsif mode_value='A' then alter table public.roles enable always trigger set_roles_updated_at;
 elsif mode_value='R' then alter table public.roles enable replica trigger set_roles_updated_at;end if;
 set constraints employee_role_core_state deferred;
end $marker$;

create table momo_employee_private.delegation_configs(
 organization_id uuid not null references public.organizations(id) on delete restrict,
 principal_id uuid primary key references public.profiles(id) on delete restrict,
 configured_by uuid not null references public.profiles(id) on delete restrict,
 allowed_codes text[] not null default '{}',departments text[] not null default '{}',
 employee_ids uuid[] not null default '{}',updated_at timestamptz not null default clock_timestamp()
);
create table momo_employee_private.role_admin_baselines(signature text primary key,definition text not null);
alter table momo_employee_private.delegation_configs enable row level security;
alter table momo_employee_private.role_admin_baselines enable row level security;
revoke all on momo_employee_private.delegation_configs,momo_employee_private.role_admin_baselines from public,anon,authenticated,service_role;
do $$declare signature text;begin
 foreach signature in array array[
 'momo_employee_private.role_info(uuid)','momo_employee_private.settings_context()',
 'momo_employee_private.settings_save_role(jsonb)','momo_employee_private.settings_role_action(jsonb)',
 'momo_employee_private.settings_assign_role(uuid,uuid)','momo_employee_private.settings_update_employee(jsonb)',
 'public.provision_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean)'] loop
  insert into momo_employee_private.role_admin_baselines values(signature,pg_get_functiondef(signature::regprocedure));
 end loop;
end $$;
create function momo_employee_private.management_level(target uuid) returns integer language sql stable security definer set search_path='' as $$
 select case when momo_reports_private.is_owner(target) then 4 else coalesce((select max(r.hierarchy_level) from public.profiles p join public.user_roles ur on ur.user_id=p.id
 join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id and r.is_active where p.id=target),0) end
$$;
create function momo_employee_private.is_global_role_admin(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select momo_reports_private.is_owner(target) or exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id
 join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id and r.is_active
 where p.id=target and p.status='active' and (r.hierarchy_level=3 or r.is_core_admin and r.hierarchy_level=4))
$$;
create function momo_employee_private.management_actor() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();begin
 return a||jsonb_build_object('management_level',momo_employee_private.management_level(auth.uid()),'is_global_admin',momo_employee_private.is_global_role_admin(auth.uid()));
end $$;
create function momo_employee_private.department_allowed(actor uuid,department_value text,visited uuid[] default '{}') returns boolean language plpgsql stable security definer set search_path='' as $$
declare p public.profiles;c momo_employee_private.delegation_configs;begin
 if actor=any(visited) or cardinality(visited)>10 then return false;end if;
 select * into p from public.profiles where id=actor and status='active';
 if p.id is null or nullif(trim(department_value),'') is null then return false;end if;
 if momo_employee_private.is_global_role_admin(actor) then return true;end if;
 select * into c from momo_employee_private.delegation_configs where principal_id=actor and organization_id=p.organization_id;
 if c.principal_id is null then return momo_employee_private.management_level(actor)=2 and nullif(trim(p.department),'') is not null and trim(p.department)=trim(department_value);end if;
 return momo_employee_private.management_level(c.configured_by)>momo_employee_private.management_level(actor)
 and trim(department_value)=any(c.departments) and momo_employee_private.department_allowed(c.configured_by,department_value,visited||actor);
end $$;
create function momo_employee_private.scope_employee_allowed(actor uuid,target uuid,visited uuid[] default '{}') returns boolean language plpgsql stable security definer set search_path='' as $$
declare p public.profiles;t public.profiles;c momo_employee_private.delegation_configs;level_value integer;begin
 if actor=any(visited) or cardinality(visited)>10 then return false;end if;
 select * into p from public.profiles where id=actor and status='active';select * into t from public.profiles where id=target and organization_id=p.organization_id;
 if p.id is null or t.id is null then return false;end if;
 if momo_employee_private.is_global_role_admin(actor) then return true;end if;
 level_value:=momo_employee_private.management_level(actor);
 if level_value not in(1,2) or not momo_employee_private.department_allowed(actor,t.department) then return false;end if;
 select * into c from momo_employee_private.delegation_configs where principal_id=actor;
 if level_value=1 and (c.principal_id is null or not(target=any(c.employee_ids))) then return false;end if;
 return c.principal_id is null or momo_employee_private.scope_employee_allowed(c.configured_by,target,visited||actor);
end $$;
create function momo_employee_private.grantable_codes(actor uuid,visited uuid[] default '{}') returns text[] language plpgsql stable security definer set search_path='' as $$
declare a jsonb;c momo_employee_private.delegation_configs;actual text[];upstream text[];begin
 if actor=any(visited) or cardinality(visited)>10 or not exists(select 1 from public.profiles where id=actor and status='active') then return '{}';end if;
 a:=momo_employee_private.permission_scopes(actor);
 select coalesce(array_agg(p.code order by p.code),'{}') into actual from public.permissions p
 where p.code not in('users.manage','settings.manage','reports.manage')
 and (a?p.code or (split_part(p.code,'.',1) in('pages','products','inventory','deliveries','finance') and a?(split_part(p.code,'.',1)||'.manage')));
 if momo_employee_private.is_global_role_admin(actor) then return actual;end if;
 select * into c from momo_employee_private.delegation_configs where principal_id=actor;
 if c.principal_id is null or momo_employee_private.management_level(c.configured_by)<=momo_employee_private.management_level(actor) then return '{}';end if;
 upstream:=momo_employee_private.grantable_codes(c.configured_by,visited||actor);
 return array(select code from unnest(actual) code where code=any(c.allowed_codes) and code=any(upstream) order by code);
end $$;
create function momo_employee_private.grant_scope_rank(actor uuid,code text,visited uuid[] default '{}') returns integer language plpgsql stable security definer set search_path='' as $$
declare scope_value text;c momo_employee_private.delegation_configs;rank_value integer;begin
 if actor=any(visited) or not(code=any(momo_employee_private.grantable_codes(actor))) then return -1;end if;
 scope_value:=momo_employee_private.permission_scopes(actor)->>code;
 rank_value:=case coalesce(scope_value,'organization') when 'organization' then 2 when 'department' then 1 else 0 end;
 if momo_employee_private.is_global_role_admin(actor) then return rank_value;end if;
 select * into c from momo_employee_private.delegation_configs where principal_id=actor;
 return least(rank_value,momo_employee_private.grant_scope_rank(c.configured_by,code,visited||actor));
end $$;
create function momo_employee_private.can_manage_employee(actor uuid,target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select actor<>target and exists(select 1 from public.profiles p join public.profiles t on t.organization_id=p.organization_id
 where p.id=actor and p.status='active' and t.id=target)
 and (momo_employee_private.management_level(actor)>momo_employee_private.management_level(target) or momo_employee_private.is_global_role_admin(actor) and momo_employee_private.management_level(actor)=momo_employee_private.management_level(target))
 and not exists(select 1 from momo_reports_private.settings_owners where user_id=target)
 and not exists(select 1 from momo_employee_private.employee_archives where user_id=target and restored_at is null)
 and not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.name='Meta App Reviewer')
 and momo_employee_private.scope_employee_allowed(actor,target)
$$;
create function momo_employee_private.can_manage_role(actor uuid,target uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare r public.roles;begin
 select * into r from public.roles where id=target and organization_id=(select organization_id from public.profiles where id=actor and status='active');
 if r.id is null or r.name='Meta App Reviewer' then return false;end if;
 if momo_employee_private.is_global_role_admin(actor) then return true;end if;
 return momo_employee_private.management_level(actor)>r.hierarchy_level and not r.is_system and not r.is_core_admin
 and r.scope_department is not null and momo_employee_private.department_allowed(actor,r.scope_department)
 and r.created_by is not null and (r.created_by=actor or momo_employee_private.can_manage_employee(actor,r.created_by))
 and not exists(select 1 from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=target and (case coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end) when 'organization' then 2 when 'department' then 1 else 0 end)>momo_employee_private.grant_scope_rank(actor,rp.permission_code)) and not exists(select 1 from public.user_roles where role_id=target and user_id=actor)
 and not exists(select 1 from public.role_permissions rp where rp.role_id=target and not(rp.permission_code=any(momo_employee_private.grantable_codes(actor))))
 and not exists(select 1 from public.user_roles ur where ur.role_id=target and not momo_employee_private.can_manage_employee(actor,ur.user_id));
end $$;
create function momo_employee_private.can_delegate_role(actor uuid,target_role uuid,department_value text default null) returns boolean language plpgsql stable security definer set search_path='' as $$
declare r public.roles;p public.profiles;begin
 select * into p from public.profiles where id=actor and status='active';select * into r from public.roles where id=target_role and organization_id=p.organization_id and is_active and name<>'Meta App Reviewer';
 if r.id is null or momo_employee_private.management_level(actor)=0 then return false;end if;
 if momo_employee_private.is_global_role_admin(actor) then return r.hierarchy_level<=momo_employee_private.management_level(actor) and (r.hierarchy_level<4 or r.is_core_admin);end if;
 return r.hierarchy_level<momo_employee_private.management_level(actor)
 and not r.is_core_admin and momo_employee_private.department_allowed(actor,department_value)
 and (r.scope_department is null or r.scope_department=trim(department_value)) and (r.scope_department is null or r.created_by=actor or momo_employee_private.can_manage_employee(actor,r.created_by) or exists(select 1 from momo_employee_private.delegation_configs c where c.principal_id=actor and c.configured_by=r.created_by) or exists(select 1 from public.profiles creator where creator.id=r.created_by and creator.organization_id=p.organization_id and momo_employee_private.is_global_role_admin(creator.id))) and not exists(select 1 from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=target_role and (case coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end) when 'organization' then 2 when 'department' then 1 else 0 end)>momo_employee_private.grant_scope_rank(actor,rp.permission_code))
 and not exists(select 1 from public.role_permissions rp where rp.role_id=r.id and not(rp.permission_code=any(momo_employee_private.grantable_codes(actor))));
end $$;

-- Preserve the reviewed validation/atomicity bodies behind private wrappers.
do $clone$ declare old_name text;definition text;needle text;begin
 foreach old_name in array array['settings_save_role','settings_role_action','settings_assign_role','settings_update_employee','role_info'] loop
  select b.definition into definition from momo_employee_private.role_admin_baselines b where b.signature like 'momo_employee_private.'||old_name||'(%';
  definition:=replace(definition,'FUNCTION momo_employee_private.'||old_name||'(','FUNCTION momo_employee_private.role_admin_base_'||old_name||'(');
  definition:=replace(definition,'not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,''settings.manage'') or not momo_employee_private.has(a,''users.manage'')','momo_employee_private.management_level(auth.uid())=0');
  if old_name='settings_role_action' then definition:=replace(definition,'momo_employee_private.archive_owner_actor()','momo_employee_private.management_actor()');end if;
  execute definition;
 end loop;
end $clone$;

create or replace function momo_employee_private.role_info(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r public.roles;result jsonb;allowed boolean;begin
 result:=momo_employee_private.role_admin_base_role_info(target);if result is null then return null;end if;
 select * into r from public.roles where id=target;allowed:=momo_employee_private.can_manage_role(auth.uid(),target);
 return result||jsonb_build_object('hierarchy_level',r.hierarchy_level,'created_by',r.created_by,'scope_department',r.scope_department,
 'can_edit',allowed,'can_copy',allowed,'can_delete',allowed and not r.is_core_admin,
 'can_set_active',allowed and not r.is_core_admin,'can_merge',allowed and not r.is_core_admin,
 'locked',not allowed,'protection_reason',case when not allowed then 'Role is outside your hierarchy, scope or delegation ceiling' else result->>'protection_reason' end);
end $$;
create or replace function momo_employee_private.settings_save_role(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;target uuid;level_value integer;department_value text;
 codes text[];old_codes text[];code text;scope_value text;old public.roles;result jsonb;was_global boolean;actor_level integer;begin
 if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid role payload' using errcode='22023';end if;
 target:=nullif(payload->>'id','')::uuid;perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 actor_level:=(a->>'management_level')::integer;was_global:=(a->>'is_global_admin')::boolean;
 if (a->>'organization_id')::uuid<>org or actor_level=0 then raise exception 'Role management denied' using errcode='42501';end if;
 if target is not null then
  select * into old from public.roles where id=target and organization_id=org for update;
  if not momo_employee_private.can_manage_role(auth.uid(),target) then raise exception 'Role is outside managed scope' using errcode='42501';end if;
 end if;
 level_value:=coalesce((payload->>'hierarchy_level')::integer,old.hierarchy_level,0);
 if level_value not between 0 and 4 or (not coalesce(old.is_core_admin,false) and level_value>=actor_level and not(was_global and level_value=3) and (target is null or level_value is distinct from old.hierarchy_level or not was_global)) then raise exception 'Role level must be below your own' using errcode='42501';end if;
 if old.is_core_admin and level_value<>4 then raise exception 'Core Admin hierarchy is protected' using errcode='42501';end if;
 if not was_global and level_value>=actor_level then raise exception 'Cannot grant own or higher hierarchy' using errcode='42501';end if;
 if level_value=3 and not was_global then raise exception 'Only global Admin or Director can create Director roles' using errcode='42501';end if;
 department_value:=coalesce(nullif(trim(payload->>'scope_department'),''),old.scope_department,case when not was_global then nullif(trim(a->>'department'),'') end);
 if not was_global and not momo_employee_private.department_allowed(auth.uid(),department_value) then raise exception 'Role department denied' using errcode='42501';end if;
 if target is not null and department_value is distinct from old.scope_department and exists(select 1 from public.user_roles where role_id=target) then raise exception 'Assigned role scope cannot be moved' using errcode='42501';end if;
 if jsonb_typeof(payload->'permission_codes') is distinct from 'array' then raise exception 'Invalid permission list' using errcode='22023';end if;
 select coalesce(array_agg(c),'{}') into codes from jsonb_array_elements_text(payload->'permission_codes') c;
 select coalesce(array_agg(permission_code),'{}') into old_codes from public.role_permissions where role_id=target;
 foreach code in array codes loop
  if code in('users.manage','settings.manage','reports.manage') then
   if not was_global or not(code=any(old_codes)) then raise exception 'Protected management grant cannot be delegated' using errcode='42501';end if;
  elsif not(code=any(momo_employee_private.grantable_codes(auth.uid()))) then raise exception 'Permission exceeds your delegation ceiling' using errcode='42501';
  else
   scope_value:=coalesce(payload->'scopes'->>code,case when left(code,7)='social.' then 'own' else 'organization' end);
   if (case scope_value when 'organization' then 2 when 'department' then 1 else 0 end)>momo_employee_private.grant_scope_rank(auth.uid(),code) then raise exception 'Permission scope exceeds your ceiling' using errcode='42501';end if;
  end if;
 end loop;
 result:=momo_employee_private.role_admin_base_settings_save_role(payload-'hierarchy_level'-'scope_department');
 target:=(result->>'id')::uuid;
 update public.roles set hierarchy_level=level_value,scope_department=department_value,created_by=coalesce(created_by,auth.uid()) where id=target;
 if was_global and not momo_employee_private.is_global_role_admin(auth.uid()) or momo_employee_private.management_level(auth.uid())<actor_level then raise exception 'Cannot remove own management authority' using errcode='42501';end if;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'role_scope_saved','settings_role',target,jsonb_build_object('role_label',result->>'name','role_name',result->>'name','department',department_value,'scope_department',department_value,'hierarchy_level',level_value,'actor_id',auth.uid(),'created_by',auth.uid(),'source_id',target));
 return momo_employee_private.role_info(target);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'Invalid role hierarchy format' using errcode='22023';
end $$;
create or replace function momo_employee_private.settings_role_action(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;source_id uuid;target_id uuid;r public.roles;result jsonb;before_level integer;was_global boolean;codes jsonb;begin
 source_id:=(payload->>'source_id')::uuid;target_id:=nullif(payload->>'target_id','')::uuid;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();before_level:=(a->>'management_level')::integer;was_global:=(a->>'is_global_admin')::boolean;
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.can_manage_role(auth.uid(),source_id) then raise exception 'Role action outside managed scope' using errcode='42501';end if;
 select * into r from public.roles where id=source_id;
 if target_id is not null and (not was_global and not momo_employee_private.can_manage_role(auth.uid(),target_id)
 or exists(select 1 from public.user_roles ur join public.profiles p on p.id=ur.user_id where ur.role_id=source_id and not momo_employee_private.can_delegate_role(auth.uid(),target_id,p.department))) then raise exception 'Replacement role exceeds scope or ceiling' using errcode='42501';end if;
 if payload->>'action'='copy' then
  select coalesce(jsonb_agg(c),'[]') into codes from jsonb_array_elements_text(momo_employee_private.role_info(source_id)->'permission_codes') c where c not in('users.manage','settings.manage','reports.manage');
  result:=momo_employee_private.settings_save_role(jsonb_build_object('name',coalesce(payload->>'name',left(r.name,88)||' · хуулбар'),'description',coalesce(payload->>'description',r.description),'permission_codes',codes,
   'scopes',(select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(momo_employee_private.role_info(source_id)->'scopes') where key not in('users.manage','settings.manage','reports.manage')),
   'hierarchy_level',case when r.is_core_admin then 0 else least(r.hierarchy_level,before_level-1) end,'scope_department',r.scope_department));
 else result:=momo_employee_private.role_admin_base_settings_role_action(payload);end if;
 if was_global and not momo_employee_private.is_global_role_admin(auth.uid()) or momo_employee_private.management_level(auth.uid())<before_level then raise exception 'Cannot remove own management authority' using errcode='42501';end if;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'role_scope_'||coalesce(payload->>'action','unknown'),'settings_role',source_id,jsonb_build_object('role_label',r.name,'role_name',r.name,'department',r.scope_department,'scope_department',r.scope_department,'source_id',source_id,'target_id',target_id,'actor_id',auth.uid(),'created_by',r.created_by));
 return result;
exception when invalid_text_representation then raise exception 'Invalid role action format' using errcode='22023';end $$;
create or replace function momo_employee_private.settings_assign_role(target_user uuid,target_role uuid) returns void language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;p public.profiles;begin
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 select * into p from public.profiles where id=target_user and organization_id=org for update;
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.can_manage_employee(auth.uid(),target_user)
 or not momo_employee_private.can_delegate_role(auth.uid(),target_role,p.department) then raise exception 'Employee role assignment outside managed scope' using errcode='42501';end if;
 perform momo_employee_private.role_admin_base_settings_assign_role(target_user,target_role);
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'role_assigned','employee_access',target_user,jsonb_build_object('role_id',target_role,'department',p.department));
end $$;
create or replace function momo_employee_private.settings_update_employee(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;target uuid;begin
 target:=(payload->>'id')::uuid;perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.can_manage_employee(auth.uid(),target) then raise exception 'Employee update outside managed scope' using errcode='42501';end if;
 if not(a->>'is_global_admin')::boolean and payload?'status' then raise exception 'Account status requires global administration' using errcode='42501';end if;
 if payload?'department' and not momo_employee_private.department_allowed(auth.uid(),payload->>'department') then raise exception 'Employee department outside scope' using errcode='42501';end if;
 if (a->>'management_level')::integer=1 and payload?'department' and trim(payload->>'department') is distinct from (select trim(department) from public.profiles where id=target) then raise exception 'Head cannot move employee department' using errcode='42501';end if;
 return momo_employee_private.role_admin_base_settings_update_employee(payload);
exception when invalid_text_representation then raise exception 'Invalid employee format' using errcode='22023';end $$;

create function momo_employee_private.settings_save_delegation(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;target uuid;p public.profiles;codes text[];departments_value text[];employees_value uuid[];field text;begin
 if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>100000 then raise exception 'Invalid delegation' using errcode='22023';end if;
 for field in select jsonb_object_keys(payload) loop if field not in('principal_id','allowed_codes','departments','employee_ids') then raise exception 'Unsupported delegation field' using errcode='22023';end if;end loop;
 if jsonb_typeof(payload->'allowed_codes') is distinct from 'array' or jsonb_typeof(payload->'departments') is distinct from 'array' or jsonb_typeof(payload->'employee_ids') is distinct from 'array' then raise exception 'Delegation arrays required' using errcode='22023';end if;
 target:=(payload->>'principal_id')::uuid;
 select coalesce(array_agg(distinct c),'{}') into codes from jsonb_array_elements_text(payload->'allowed_codes') c;
 select coalesce(array_agg(distinct trim(c)),'{}') into departments_value from jsonb_array_elements_text(payload->'departments') c;
 select coalesce(array_agg(distinct c::uuid),'{}') into employees_value from jsonb_array_elements_text(payload->'employee_ids') c;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 select * into p from public.profiles where id=target and organization_id=org for update;
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.can_manage_employee(auth.uid(),target)
 or momo_employee_private.management_level(target) not in(1,2) then raise exception 'Delegation principal must be a lower Manager or Head in your scope' using errcode='42501';end if;
 if not(codes<@momo_employee_private.grantable_codes(auth.uid())) or exists(select 1 from unnest(departments_value) d where length(d) not between 1 and 120 or not momo_employee_private.department_allowed(auth.uid(),d))
 or exists(select 1 from unnest(employees_value) e where not momo_employee_private.can_manage_employee(auth.uid(),e) or not exists(select 1 from public.profiles x where x.id=e and x.organization_id=org and trim(x.department)=any(departments_value))) then raise exception 'Delegation exceeds your permissions or managed scope' using errcode='42501';end if;
 insert into momo_employee_private.delegation_configs(organization_id,principal_id,configured_by,allowed_codes,departments,employee_ids) values(org,target,auth.uid(),codes,departments_value,employees_value)
 on conflict(principal_id) do update set configured_by=excluded.configured_by,allowed_codes=excluded.allowed_codes,departments=excluded.departments,employee_ids=excluded.employee_ids,updated_at=clock_timestamp();
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'delegation_saved','employee_access',target,jsonb_build_object('allowed_codes',to_jsonb(codes),'departments',to_jsonb(departments_value),'employee_ids',to_jsonb(employees_value)));
 return jsonb_build_object('principal_id',target,'allowed_codes',to_jsonb(codes),'departments',to_jsonb(departments_value),'employee_ids',to_jsonb(employees_value));
exception when invalid_text_representation then raise exception 'Invalid delegation format' using errcode='22023';end $$;
create function momo_employee_private.settings_access_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();level_value integer:=(a->>'management_level')::integer;begin
 return jsonb_build_object('actor_id',auth.uid(),'organization_id',a->>'organization_id','management_level',level_value,
 'can_manage',level_value>0,'can_invite',level_value>0 and ((a->>'is_global_admin')::boolean or cardinality(momo_employee_private.grantable_codes(auth.uid()))>0),
 'can_manage_roles',level_value>0,'is_owner',momo_reports_private.is_owner(auth.uid()),'is_global_admin',(a->>'is_global_admin')::boolean);
end $$;
create function momo_employee_private.management_departments(actor uuid) returns text[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(d order by d),'{}') from(
 select distinct trim(d) d from(
  select department d from public.profiles where organization_id=(select organization_id from public.profiles where id=actor)
  union all select unnest(c.departments) from momo_employee_private.delegation_configs c where c.principal_id=actor
 ) candidate where nullif(trim(d),'') is not null and momo_employee_private.department_allowed(actor,d)
 ) allowed
$$;
create or replace function momo_employee_private.settings_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;role_rows jsonb;permissions_value jsonb;employees_value jsonb;config_rows jsonb;departments_value jsonb;ids_value jsonb;begin
 if (a->>'management_level')::integer=0 then raise exception 'Settings access denied' using errcode='42501';end if;
 select coalesce(jsonb_agg(momo_employee_private.role_info(r.id) order by r.name),'[]') into role_rows from public.roles r where r.organization_id=org and r.name<>'Meta App Reviewer'
 and ((a->>'is_global_admin')::boolean or momo_employee_private.can_manage_role(auth.uid(),r.id) or momo_employee_private.can_delegate_role(auth.uid(),r.id,null) or exists(select 1 from unnest(momo_employee_private.management_departments(auth.uid())) d where momo_employee_private.can_delegate_role(auth.uid(),r.id,d)) or exists(select 1 from public.user_roles ur where ur.role_id=r.id and momo_employee_private.can_manage_employee(auth.uid(),ur.user_id)));
 select coalesce(jsonb_agg(jsonb_build_object('code',p.code,'module',p.module,'description',p.description,'owner_only',p.code in('users.manage','settings.manage','reports.manage'),
 'scope_options',case when left(p.code,7)<>'social.' then jsonb_build_array('organization') when (a->>'is_global_admin')::boolean then jsonb_build_array('own','department','organization') else (select coalesce(jsonb_agg(s.label order by s.rank),'[]') from(values('own',0),('department',1),('organization',2)) s(label,rank) where s.rank<=momo_employee_private.grant_scope_rank(auth.uid(),p.code)) end) order by p.module,p.code),'[]') into permissions_value from public.permissions p;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'email',p.email,'first_name',p.first_name,'last_name',p.last_name,'phone',p.phone,'department',p.department,'position',p.position,'employment_start_date',p.employment_start_date,'status',p.status,
 'role_id',(select role_id from public.user_roles where user_id=p.id order by created_at limit 1),
 'role_ids',(select coalesce(jsonb_agg(role_id),'[]') from public.user_roles where user_id=p.id),
 'role_name',(select r.name from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=p.id order by ur.created_at limit 1),
 'management',jsonb_build_object('can_edit',momo_employee_private.can_manage_employee(auth.uid(),p.id),'can_assign_role',momo_employee_private.can_manage_employee(auth.uid(),p.id),
 'allowed_role_ids',(select coalesce(jsonb_agg(r.id),'[]') from public.roles r where r.organization_id=org and momo_employee_private.can_delegate_role(auth.uid(),r.id,p.department)))) order by p.first_name,p.id),'[]') into employees_value
 from public.profiles p where p.organization_id=org and (p.id=auth.uid() or momo_employee_private.can_manage_employee(auth.uid(),p.id));
 select coalesce(jsonb_agg(jsonb_build_object('principal_id',p.id,'name',concat_ws(' ',p.last_name,p.first_name),'level',momo_employee_private.management_level(p.id),
 'allowed_codes',coalesce(to_jsonb(c.allowed_codes),'[]'),'departments',coalesce(to_jsonb(c.departments),'[]'),'employee_ids',coalesce(to_jsonb(c.employee_ids),'[]')) order by p.first_name,p.id),'[]') into config_rows
 from public.profiles p left join momo_employee_private.delegation_configs c on c.principal_id=p.id where p.organization_id=org and momo_employee_private.management_level(p.id) in(1,2) and momo_employee_private.can_manage_employee(auth.uid(),p.id);
 departments_value:=to_jsonb(momo_employee_private.management_departments(auth.uid()));
 select coalesce(jsonb_agg(p.id order by p.id),'[]') into ids_value from public.profiles p where p.organization_id=org and momo_employee_private.can_manage_employee(auth.uid(),p.id);
 return momo_employee_private.settings_access_context()||jsonb_build_object('roles',role_rows,'permissions',permissions_value,'owner_only_codes',jsonb_build_array('users.manage','settings.manage','reports.manage'),
 'presets',(select coalesce(jsonb_agg(r),'[]') from jsonb_array_elements(role_rows) r where(r->>'is_system')::boolean and r->>'preset'<>'custom'),
 'allowed_role_ids',(select coalesce(jsonb_agg(r.id order by r.id),'[]') from public.roles r where r.organization_id=org and (momo_employee_private.can_delegate_role(auth.uid(),r.id,null) or exists(select 1 from unnest(momo_employee_private.management_departments(auth.uid())) d where momo_employee_private.can_delegate_role(auth.uid(),r.id,d)))),'scope',jsonb_build_object('departments',departments_value,'employee_ids',ids_value),'effective_grantable_codes',to_jsonb(momo_employee_private.grantable_codes(auth.uid())),'delegation_configs',config_rows,'employees',employees_value);
end $$;
create function momo_employee_private.settings_role_history() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;begin
 if (a->>'management_level')::integer=0 then raise exception 'History access denied' using errcode='42501';end if;
 return(select coalesce(jsonb_agg(row_value order by row_value->>'created_at' desc),'[]') from(
 select jsonb_build_object('id',h.id,'actor_label',concat_ws(' ',p.last_name,p.first_name),'created_at',h.created_at,'action',h.action,'role_label',coalesce(h.details->>'role_label',r.name),'details',h.details) row_value
 from momo_employee_private.audit h join public.profiles p on p.id=h.actor_id left join public.roles r on r.id=h.record_id
 where h.organization_id=org and h.kind in('settings_role','employee_access') and ((a->>'is_global_admin')::boolean or h.actor_id=auth.uid()
 or h.kind='settings_role' and momo_employee_private.can_manage_role(auth.uid(),h.record_id)
 or h.kind='settings_role' and momo_employee_private.department_allowed(auth.uid(),coalesce(h.details->>'scope_department',r.scope_department)) and momo_employee_private.scope_employee_allowed(auth.uid(),h.actor_id) and momo_employee_private.management_level(auth.uid())>momo_employee_private.management_level(h.actor_id) or h.kind='employee_access' and momo_employee_private.can_manage_employee(auth.uid(),h.record_id))
 order by h.id desc limit 200) q);
end $$;
create function public.settings_access_context() returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.settings_access_context()$$;
create function public.settings_save_delegation(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.settings_save_delegation(payload)$$;
create function public.settings_role_history() returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.settings_role_history()$$;

create function public.authorize_employee_invitation(target_role_id uuid,target_department text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();begin
 if not momo_employee_private.can_delegate_role(auth.uid(),target_role_id,target_department) then raise exception 'Invitation role or department denied' using errcode='42501';end if;
 return jsonb_build_object('authorized',true,'actor_id',auth.uid(),'organization_id',a->>'organization_id','session_id',auth.jwt()->>'session_id');
end $$;
create function public.provision_delegated_invited_user(invited_user_id uuid,actor_user_id uuid,target_organization_id uuid,target_role_id uuid,profile_first_name text,profile_last_name text,profile_email text,profile_phone text,profile_department text,profile_position text,profile_start_date date,profile_is_active boolean,actor_session_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(target_organization_id::text,110));
 if not exists(select 1 from public.profiles p join auth.sessions s on s.user_id=p.id join auth.users u on u.id=p.id where p.id=actor_user_id and p.organization_id=target_organization_id and p.status='active' and s.id=actor_session_id and(s.not_after is null or s.not_after>clock_timestamp()) and u.deleted_at is null and(u.banned_until is null or u.banned_until<=clock_timestamp()))
 or not momo_employee_private.can_delegate_role(actor_user_id,target_role_id,profile_department) then raise exception 'Invitation authority revoked' using errcode='42501';end if;
 if invited_user_id=actor_user_id or not exists(select 1 from auth.users where id=invited_user_id and lower(email)=lower(profile_email))
 or exists(select 1 from momo_employee_private.employee_archives where user_id=invited_user_id and restored_at is null)
 or exists(select 1 from public.profiles p where p.id=invited_user_id and(p.organization_id is not null and p.organization_id<>target_organization_id or lower(p.email)<>lower(profile_email) or p.status='active'))
 or exists(select 1 from public.user_roles where user_id=invited_user_id) then raise exception 'Invited account unavailable' using errcode='42501';end if;
 if nullif(trim(profile_department),'') is null or length(profile_department)>120 or length(profile_first_name)>500 or length(profile_last_name)>500 then raise exception 'Invalid invited profile' using errcode='22023';end if;
 insert into public.profiles(id,organization_id,email,first_name,last_name,phone,department,position,employment_start_date,status)
 values(invited_user_id,target_organization_id,lower(profile_email),profile_first_name,profile_last_name,profile_phone,trim(profile_department),profile_position,profile_start_date,case when profile_is_active then 'active'::public.profile_status else 'disabled'::public.profile_status end)
 on conflict(id) do update set organization_id=excluded.organization_id,email=excluded.email,first_name=excluded.first_name,last_name=excluded.last_name,phone=excluded.phone,department=excluded.department,position=excluded.position,employment_start_date=excluded.employment_start_date,status=excluded.status,updated_at=now();
 insert into public.user_roles(user_id,role_id,assigned_by) values(invited_user_id,target_role_id,actor_user_id);
 -- A Head-created invitation attaches only this newly provisioned identity to
 -- its existing upstream-authorized team. Arbitrary IDs cannot enter here.
 if momo_employee_private.management_level(actor_user_id)=1 then
  update momo_employee_private.delegation_configs set employee_ids=array(select distinct e from unnest(employee_ids||invited_user_id) e),updated_at=clock_timestamp() where principal_id=actor_user_id and organization_id=target_organization_id;
 end if;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(target_organization_id,actor_user_id,'employee_invited','employee_access',invited_user_id,jsonb_build_object('role_id',target_role_id,'department',trim(profile_department)));
end $$;
create or replace function public.provision_invited_user(invited_user_id uuid,actor_user_id uuid,target_organization_id uuid,target_role_id uuid,profile_first_name text,profile_last_name text,profile_email text,profile_phone text,profile_department text,profile_position text,profile_start_date date,profile_is_active boolean)
returns void language plpgsql security definer set search_path='' as $$begin raise exception 'Use session-bound delegated invitation' using errcode='42501';end $$;

-- Future default Admin identity carries the same trusted hierarchy marker.
do $$declare definition text;needle text:='update public.roles set is_core_admin=true where id=admin_role;';begin
 definition:=pg_get_functiondef('public.provision_default_roles(uuid)'::regprocedure);
 if position(needle in definition)=0 then raise exception 'Default Admin identity predecessor requires review';end if;
 execute replace(definition,needle,'update public.roles set is_core_admin=true,hierarchy_level=4 where id=admin_role;');
end $$;
do $$declare p record;begin
 for p in select x.oid::regprocedure signature from pg_proc x join pg_namespace n on n.oid=x.pronamespace where n.nspname='momo_employee_private' and
 (x.proname in('management_level','is_global_role_admin','management_actor','department_allowed','scope_employee_allowed','grantable_codes','grant_scope_rank','management_departments','can_manage_employee','can_manage_role','can_delegate_role','settings_save_delegation','settings_access_context','settings_role_history') or x.proname like 'role_admin_base_%') loop
 execute format('revoke all on function %s from public,anon,authenticated,service_role',p.signature);end loop;
end $$;
grant execute on function momo_employee_private.settings_access_context(),momo_employee_private.settings_save_delegation(jsonb),momo_employee_private.settings_role_history() to authenticated;
revoke all on function public.settings_access_context(),public.settings_save_delegation(jsonb),public.settings_role_history(),public.authorize_employee_invitation(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.settings_access_context(),public.settings_save_delegation(jsonb),public.settings_role_history(),public.authorize_employee_invitation(uuid,text) to authenticated;
revoke all on function public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid) to service_role;

-- Explicitly trusted Director hierarchy also qualifies for business finance
-- grants; classification/name alone never creates hierarchy authority.
do $finance$ declare definition text;needle text:='or (r.is_core_admin and momo_reports_private.is_owner($1))';begin
 definition:=pg_get_functiondef('momo_reports_private.raw_actor_permission(uuid,text)'::regprocedure);
 if position(needle in definition)=0 then raise exception 'Finance reader predecessor requires review';end if;
 execute replace(definition,needle,'or r.hierarchy_level=3 or (r.is_core_admin and r.hierarchy_level=4) '||needle);
end $finance$;

