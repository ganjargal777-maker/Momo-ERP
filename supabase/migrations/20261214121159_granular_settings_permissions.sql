-- Separate safe Settings navigation/staff operations from legacy owner-only system access.
-- Preserve every existing role/assignment and add compatibility action grants only
-- to the active hierarchy roles which already possessed these scoped operations.
create table momo_employee_private.granular_settings_baselines(signature text primary key,definition text not null,acl text);
create table momo_employee_private.granular_settings_seeded_grants(role_id uuid not null,permission_code text not null,created_at timestamptz not null,role_updated_at timestamptz not null,primary key(role_id,permission_code));
create table momo_employee_private.granular_settings_catalog(code text primary key);
alter table momo_employee_private.granular_settings_baselines enable row level security;
alter table momo_employee_private.granular_settings_seeded_grants enable row level security;
alter table momo_employee_private.granular_settings_catalog enable row level security;
revoke all on momo_employee_private.granular_settings_baselines,momo_employee_private.granular_settings_seeded_grants,momo_employee_private.granular_settings_catalog from public,anon,authenticated,service_role;
insert into momo_employee_private.granular_settings_baselines(signature,definition,acl)
select signature,pg_get_functiondef(signature::regprocedure),(select proacl::text from pg_proc where oid=signature::regprocedure)
from unnest(array[
 'momo_employee_private.grantable_codes(uuid,uuid[])',
 'momo_employee_private.can_manage_role(uuid,uuid)',
 'momo_employee_private.settings_access_context()',
 'momo_employee_private.settings_context()',
 'momo_employee_private.role_info(uuid)',
 'momo_employee_private.settings_save_role(jsonb)',
 'momo_employee_private.settings_role_action(jsonb)',
 'momo_employee_private.settings_assign_role(uuid,uuid)',
 'momo_employee_private.settings_update_employee(jsonb)',
 'momo_employee_private.settings_save_delegation(jsonb)',
 'momo_employee_private.settings_role_history()',
 'public.authorize_employee_invitation(uuid,text)',
 'public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)'
]) signature;
with inserted as(
 insert into public.permissions(code,module,description) values
 ('settings.read','settings_access','Тохиргоо цэс харах'),
 ('users.invite','settings_access','Ажилтан урих'),
 ('users.assign_role','settings_access','Ажилтны эрх өөрчлөх'),
 ('roles.create','settings_access','Шинэ эрх үүсгэх'),
 ('roles.update','settings_access','Эрх засах'),
 ('roles.delete','settings_access','Эрх устгах, идэвхгүй болгох'),
 ('settings.system_manage','settings_access','Системийн үндсэн тохиргоог удирдах')
 on conflict(code) do nothing returning code
) insert into momo_employee_private.granular_settings_catalog select code from inserted;
-- users.read is an existing permission: preserve its existing catalogue metadata.
with inserted as(
 insert into public.role_permissions(role_id,permission_code)
 select r.id,c from public.roles r cross join unnest(array['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete']) c
 where r.is_active and r.hierarchy_level between 1 and 4 and r.name<>'Meta App Reviewer'
 on conflict do nothing returning role_id,permission_code,created_at
) insert into momo_employee_private.granular_settings_seeded_grants
 select i.role_id,i.permission_code,i.created_at,r.updated_at from inserted i join public.roles r on r.id=i.role_id;
with inserted as(
 insert into public.role_permissions(role_id,permission_code)
 select r.id,'settings.system_manage' from public.roles r where r.is_active and r.is_core_admin and r.hierarchy_level=4
 on conflict do nothing returning role_id,permission_code,created_at
) insert into momo_employee_private.granular_settings_seeded_grants
 select i.role_id,i.permission_code,i.created_at,r.updated_at from inserted i join public.roles r on r.id=i.role_id;

create function momo_employee_private.settings_capability(target uuid,code text) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(exists(select 1 from public.profiles p where p.id=target and p.status='active')
 and code=any(array['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete','settings.system_manage'])
 and ((momo_employee_private.management_level(target)=4 and momo_employee_private.is_global_role_admin(target))
 or momo_employee_private.permission_scopes(target)?code),false)
$$;
create function momo_employee_private.require_settings_capability(code text) returns void
language plpgsql stable security definer set search_path='' as $$begin
 perform momo_employee_private.management_actor();
 if not momo_employee_private.settings_capability(auth.uid(),'settings.read') or not momo_employee_private.settings_capability(auth.uid(),code) then
  raise exception 'Settings operation not granted' using errcode='42501';end if;
end $$;
-- Keep recursive delegation ceilings intact. Core Admin can grant the new
-- safe operations without acquiring broad legacy settings.manage grants.
do $$declare definition text;begin
 select b.definition into definition from momo_employee_private.granular_settings_baselines b where signature='momo_employee_private.grantable_codes(uuid,uuid[])';
 execute replace(definition,'FUNCTION momo_employee_private.grantable_codes(','FUNCTION momo_employee_private.granular_base_grantable_codes(');
end $$;
create or replace function momo_employee_private.grantable_codes(actor uuid,visited uuid[] default '{}') returns text[]
language plpgsql stable security definer set search_path='' as $$
declare codes text[];begin
 codes:=momo_employee_private.granular_base_grantable_codes(actor,visited);
 if momo_employee_private.management_level(actor)=4 and momo_employee_private.is_global_role_admin(actor) then
  codes:=codes||array['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete','settings.system_manage'];
 else codes:=array(select c from unnest(codes) c where c<>'settings.system_manage');end if;
 return array(select distinct c from unnest(codes) c order by c);
end $$;
create or replace function momo_employee_private.settings_access_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();level_value integer:=(a->>'management_level')::integer;v boolean;u boolean;i boolean;s boolean;c boolean;e boolean;d boolean;system_value boolean;begin
 v:=momo_employee_private.settings_capability(auth.uid(),'settings.read');
 u:=v and momo_employee_private.settings_capability(auth.uid(),'users.read');
 i:=v and level_value>0 and momo_employee_private.settings_capability(auth.uid(),'users.invite');
 s:=v and level_value>0 and momo_employee_private.settings_capability(auth.uid(),'users.assign_role');
 c:=v and level_value>0 and momo_employee_private.settings_capability(auth.uid(),'roles.create');
 e:=v and level_value>0 and momo_employee_private.settings_capability(auth.uid(),'roles.update');
 d:=v and level_value>0 and momo_employee_private.settings_capability(auth.uid(),'roles.delete');
 system_value:=v and momo_employee_private.settings_capability(auth.uid(),'settings.system_manage');
 return jsonb_build_object('actor_id',auth.uid(),'organization_id',a->>'organization_id','management_level',level_value,
 'can_view_settings',v,'can_view_users',u,'can_invite',i,'can_assign_roles',s,
 'can_create_roles',c,'can_edit_roles',e,'can_delete_roles',d,'can_manage_system',system_value,
 'can_manage',i or s or c or e or d or system_value,'can_manage_roles',c or e or d,
 'is_owner',momo_reports_private.is_owner(auth.uid()),'is_global_admin',(a->>'is_global_admin')::boolean);
end $$;
-- A Director must not edit the core Admin role or a system-management grant
-- assigned by core Admin, even though both are global business managers.
do $$declare definition text;needle text;begin
 select b.definition into definition from momo_employee_private.granular_settings_baselines b where signature='momo_employee_private.can_manage_role(uuid,uuid)';
 needle:='if momo_employee_private.is_global_role_admin(actor) then return true;end if;';
 if position(needle in definition)=0 then raise exception 'Managed role predecessor requires review';end if;
 execute replace(definition,needle,'if momo_employee_private.is_global_role_admin(actor) then return r.hierarchy_level<=momo_employee_private.management_level(actor) and (not r.is_core_admin or momo_employee_private.management_level(actor)=4) and (momo_employee_private.management_level(actor)=4 or not exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code=''settings.system_manage''));end if;');
end $$;
-- Existing scope/hierarchy/anti-self-escalation checks remain authoritative.
-- Add explicit operation gates inside the same organization transaction lock.
do $guards$ declare entry record;definition text;needle text;begin
 for entry in select * from(values
 ('momo_employee_private.settings_save_role(jsonb)','a:=momo_employee_private.management_actor();',
 'perform momo_employee_private.require_settings_capability(case when nullif(payload->>''id'','''') is null then ''roles.create'' else ''roles.update'' end);'),
 ('momo_employee_private.settings_role_action(jsonb)','a:=momo_employee_private.management_actor();',
 'perform momo_employee_private.require_settings_capability(case when payload->>''action''=''copy'' then ''roles.create'' when payload->>''action''=''set_active'' then ''roles.update'' else ''roles.delete'' end);'),
 ('momo_employee_private.settings_assign_role(uuid,uuid)','a:=momo_employee_private.management_actor();',
 'perform momo_employee_private.require_settings_capability(''users.assign_role'');'),
 ('momo_employee_private.settings_update_employee(jsonb)','a:=momo_employee_private.management_actor();',
 'perform momo_employee_private.require_settings_capability(''users.assign_role'');'),
 ('momo_employee_private.settings_save_delegation(jsonb)','a:=momo_employee_private.management_actor();',
 'perform momo_employee_private.require_settings_capability(''users.assign_role'');'),
 ('public.authorize_employee_invitation(uuid,text)','if not momo_employee_private.can_delegate_role(auth.uid(),target_role_id,target_department)',
 'perform momo_employee_private.require_settings_capability(''users.invite'');'),
 ('public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)',
 'or not momo_employee_private.can_delegate_role(actor_user_id,target_role_id,profile_department)',
 'not momo_employee_private.settings_capability(actor_user_id,''settings.read'') or not momo_employee_private.settings_capability(actor_user_id,''users.invite'') or ')
 ) q(signature,needle,guard) loop
 select b.definition into definition from momo_employee_private.granular_settings_baselines b where b.signature=entry.signature;
 needle:=entry.needle;
 if (length(definition)-length(replace(definition,needle,'')))<>length(needle) then raise exception 'Settings operation predecessor requires review: %',entry.signature;end if;
 if entry.signature like 'public.provision_delegated_invited_user%' then
  definition:=replace(definition,needle,'or '||entry.guard||substring(needle from 4));
 elsif entry.signature like 'public.authorize_employee_invitation%' then definition:=replace(definition,needle,entry.guard||chr(10)||needle);
 else definition:=replace(definition,needle,needle||chr(10)||entry.guard);end if;
 if entry.signature='momo_employee_private.settings_save_role(jsonb)' then
  needle:='elsif not(code=any(momo_employee_private.grantable_codes(auth.uid()))) then';
  if position(needle in definition)=0 then raise exception 'Core Admin retained-code predecessor requires review';end if;
  definition:=replace(definition,needle,'elsif not(code=any(momo_employee_private.grantable_codes(auth.uid()))) and not (actor_level=4 and was_global and code=any(old_codes) and coalesce(payload->''scopes''->>code,case when left(code,7)=''social.'' then ''own'' else ''organization'' end)=coalesce((select s.scope from public.role_permission_scopes s where s.role_id=target and s.permission_code=code),case when left(code,7)=''social.'' then ''own'' else ''organization'' end)) then');
  needle:='if (case scope_value when ''organization'' then 2 when ''department'' then 1 else 0 end)>momo_employee_private.grant_scope_rank(auth.uid(),code) then';
  if position(needle in definition)=0 then raise exception 'Core Admin scope predecessor requires review';end if;
  definition:=replace(definition,needle,'if not (actor_level=4 and was_global) and (case scope_value when ''organization'' then 2 when ''department'' then 1 else 0 end)>momo_employee_private.grant_scope_rank(auth.uid(),code) then');
 end if;
 if entry.signature='momo_employee_private.settings_role_action(jsonb)' then
  needle:='select * into r from public.roles where id=source_id;';
  if position(needle in definition)=0 then raise exception 'Role transfer predecessor requires review';end if;
  definition:=replace(definition,needle,needle||chr(10)||'if target_id is not null and exists(select 1 from public.user_roles where role_id=source_id) then perform momo_employee_private.require_settings_capability(''users.assign_role'');end if;');
 end if;
 execute definition;
 end loop;
end $guards$;
-- A code-only role_info wrapper changes action availability, never scope.
do $$declare definition text;begin
 select b.definition into definition from momo_employee_private.granular_settings_baselines b where signature='momo_employee_private.role_info(uuid)';
 execute replace(definition,'FUNCTION momo_employee_private.role_info(','FUNCTION momo_employee_private.granular_base_role_info(');
end $$;
create or replace function momo_employee_private.role_info(target uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r jsonb:=momo_employee_private.granular_base_role_info(target);c jsonb:=momo_employee_private.settings_access_context();begin
 if r is null then return null;end if;
 return r||jsonb_build_object('can_edit',coalesce((r->>'can_edit')::boolean,false) and(c->>'can_edit_roles')::boolean,
 'can_copy',coalesce((r->>'can_copy')::boolean,false) and(c->>'can_create_roles')::boolean,
 'can_delete',coalesce((r->>'can_delete')::boolean,false) and(c->>'can_delete_roles')::boolean,
 'can_set_active',coalesce((r->>'can_set_active')::boolean,false) and(c->>'can_edit_roles')::boolean,
 'can_merge',coalesce((r->>'can_merge')::boolean,false) and(c->>'can_delete_roles')::boolean);
end $$;
-- Reuse the existing tenant/hierarchy-filtered catalog. Menu-only access has
-- no employees, delegation identities, role catalog or operational authority.
do $$declare definition text;needle text;begin
 select b.definition into definition from momo_employee_private.granular_settings_baselines b where signature='momo_employee_private.settings_context()';
 definition:=replace(definition,'FUNCTION momo_employee_private.settings_context(','FUNCTION momo_employee_private.granular_base_settings_context(');
 needle:='if (a->>''management_level'')::integer=0 then';
 if position(needle in definition)=0 then raise exception 'Settings context predecessor requires review';end if;
 definition:=replace(definition,needle,'if not momo_employee_private.settings_capability(auth.uid(),''settings.read'') then');
 execute definition;
end $$;
create or replace function momo_employee_private.settings_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r jsonb:=momo_employee_private.granular_base_settings_context();c jsonb:=momo_employee_private.settings_access_context();employees jsonb;begin
 if not(c->>'can_view_settings')::boolean then raise exception 'Settings access denied' using errcode='42501';end if;
 if not(c->>'can_view_users')::boolean then
  r:=r||jsonb_build_object('employees','[]'::jsonb,'delegation_configs','[]'::jsonb,'scope',jsonb_build_object('departments',case when (c->>'can_manage_roles')::boolean or(c->>'can_invite')::boolean or(c->>'can_assign_roles')::boolean then r->'scope'->'departments' else '[]'::jsonb end,'employee_ids','[]'::jsonb));
 else
  select coalesce(jsonb_agg(e||jsonb_build_object('management',coalesce(e->'management','{}'::jsonb)||jsonb_build_object(
   'can_edit',coalesce((e->'management'->>'can_edit')::boolean,false) and(c->>'can_assign_roles')::boolean,
   'can_assign_role',coalesce((e->'management'->>'can_assign_role')::boolean,false) and(c->>'can_assign_roles')::boolean,
   'allowed_role_ids',case when(c->>'can_assign_roles')::boolean then e->'management'->'allowed_role_ids' else '[]'::jsonb end))), '[]') into employees
  from jsonb_array_elements(r->'employees') e;
  r:=r||jsonb_build_object('employees',employees);
 end if;
 if not((c->>'can_manage_roles')::boolean or(c->>'can_assign_roles')::boolean or(c->>'can_invite')::boolean) then
  r:=r||jsonb_build_object('roles','[]'::jsonb,'presets','[]'::jsonb,'allowed_role_ids','[]'::jsonb,'effective_grantable_codes','[]'::jsonb,'delegation_configs','[]'::jsonb);
 end if;
 if (c->>'can_manage_system')::boolean then
  r:=r||jsonb_build_object('system_profile',(select jsonb_build_object('name',o.name) from public.organizations o where o.id=(c->>'organization_id')::uuid));
 end if;
 return r||c;
end $$;
do $$declare definition text;needle text;begin
 select b.definition into definition from momo_employee_private.granular_settings_baselines b where signature='momo_employee_private.settings_role_history()';
 needle:='if (a->>''management_level'')::integer=0 then';
 if position(needle in definition)=0 then raise exception 'Settings history predecessor requires review';end if;
 execute replace(definition,needle,'if not momo_employee_private.settings_capability(auth.uid(),''settings.read'') or not (momo_employee_private.settings_capability(auth.uid(),''users.assign_role'') or momo_employee_private.settings_capability(auth.uid(),''roles.create'') or momo_employee_private.settings_capability(auth.uid(),''roles.update'') or momo_employee_private.settings_capability(auth.uid(),''roles.delete'')) then');
end $$;
create function momo_employee_private.settings_update_system_profile(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;previous_name text;name_value text;begin
 if jsonb_typeof(payload) is distinct from 'object' or exists(select 1 from jsonb_object_keys(payload) key where key<>'name')
 or jsonb_typeof(payload->'name') is distinct from 'string' or length(trim(payload->>'name')) not between 1 and 200 then raise exception 'Only organization display name can be updated' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));
 perform momo_employee_private.require_settings_capability('settings.system_manage');
 a:=momo_employee_private.management_actor();if (a->>'organization_id')::uuid<>org then raise exception 'Organization changed' using errcode='42501';end if;
 select name into previous_name from public.organizations where id=org for update;
 if not found then raise exception 'Organization unavailable' using errcode='42501';end if;
 name_value:=trim(payload->>'name');
 update public.organizations set name=name_value,updated_at=clock_timestamp() where id=org;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
 values(org,auth.uid(),'system_profile_updated','system_profile',org,jsonb_build_object('previous_name',previous_name,'name',name_value));
 return jsonb_build_object('name',name_value);
end $$;
create function public.settings_update_system_profile(payload jsonb) returns jsonb
language sql security invoker set search_path='' as $$select momo_employee_private.settings_update_system_profile(payload)$$;
revoke all on function momo_employee_private.settings_capability(uuid,text),momo_employee_private.require_settings_capability(text),
 momo_employee_private.granular_base_grantable_codes(uuid,uuid[]),momo_employee_private.granular_base_role_info(uuid),momo_employee_private.granular_base_settings_context(),
 momo_employee_private.settings_update_system_profile(jsonb),public.settings_update_system_profile(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.settings_update_system_profile(jsonb),public.settings_update_system_profile(jsonb) to authenticated;

notify pgrst,'reload schema';
