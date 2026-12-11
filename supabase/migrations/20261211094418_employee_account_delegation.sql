-- Delegated employee administration. No existing account receives a new role.
-- Role removal and account deletion retain business/history rows and revoke sessions.
alter table public.roles drop constraint roles_role_type_check;
alter table public.roles add constraint roles_role_type_check check(role_type in('custom','employee','finance','department_head','manager','operator','director','developer','admin'));
create table momo_employee_private.deleted_accounts(
 user_id uuid primary key references public.profiles(id) on delete restrict,
 organization_id uuid not null references public.organizations(id) on delete restrict,
 deleted_by uuid not null references public.profiles(id) on delete restrict,
 deleted_at timestamptz not null default now()
);
alter table momo_employee_private.deleted_accounts enable row level security;
revoke all on momo_employee_private.deleted_accounts from public,anon,authenticated,service_role;
-- The tombstone remains authoritative even after an erroneous external import
-- reactivates a profile or creates another Auth session. Central entry points
-- and asynchronous AI actor checks use these existing helpers.
do $terminal_guards$ declare definition text;needle text;begin
 definition:=pg_get_functiondef('momo_employee_private.require_live_session()'::regprocedure);
 needle:=' claims:=auth.jwt();';
 if position(needle in definition)=0 then raise exception 'Live-session helper requires review';end if;
 definition:=replace(definition,needle,' if exists(select 1 from momo_employee_private.deleted_accounts where user_id=auth.uid()) then raise exception ''Account permanently removed'' using errcode=''42501'';end if;'||chr(10)||needle);
 execute definition;
 definition:=pg_get_functiondef('momo_employee_private.member(uuid)'::regprocedure);
 needle:='where p.id=target and p.status=''active'' and p.organization_id is not null';
 if position(needle in definition)=0 then raise exception 'Employee member helper requires review';end if;
 definition:=replace(definition,needle,needle||' and not exists(select 1 from momo_employee_private.deleted_accounts d where d.user_id=p.id)');
 execute definition;
end $terminal_guards$;

insert into public.permissions(code,module,description) values
 ('users.delegate_employee','users','Өөрийн албаны энгийн ажилтан нэмэх, эрх оноох'),
 ('users.delegate_management','users','Менежер, албаны ахлах, ажилтан нэмэх, эрх оноох') on conflict do nothing;
insert into public.role_permissions(role_id,permission_code)
 select id,case when preset_key='director' then 'users.delegate_management' else 'users.delegate_employee' end
 from public.roles where preset_key in('director','manager','department_head') on conflict do nothing;
insert into public.role_permission_scopes(role_id,permission_code,scope)
 select rp.role_id,rp.permission_code,'organization' from public.role_permissions rp
 where rp.permission_code in('users.delegate_employee','users.delegate_management') on conflict do nothing;
do $$declare org uuid;rid uuid;label text;n integer;code text;begin
 for org in select id from public.organizations loop
  if exists(select 1 from public.roles where organization_id=org and preset_key='admin') then continue;end if;
  label:='Админ';n:=0;while exists(select 1 from public.roles where organization_id=org and lower(name)=lower(label)) loop n:=n+1;label:='Админ · загвар '||n;end loop;
  insert into public.roles(organization_id,name,description,is_system,preset_key,role_type) values(org,label,'Ажилтан, эрх удирдах админ; эзэмшигчийн эрхийг шилжүүлэхгүй.',true,'admin','admin') returning id into rid;
  foreach code in array momo_employee_private.base_codes()||array['users.read','users.manage','settings.manage'] loop
   insert into public.role_permissions(role_id,permission_code) values(rid,code) on conflict do nothing;
   insert into public.role_permission_scopes(role_id,permission_code,scope) values(rid,code,case when left(code,7)='social.' then 'own' else 'organization' end) on conflict do nothing;
  end loop;
 end loop;
end $$;
-- Canonical Admin must be deliberately assigned. Legacy technical Admin and a
-- custom role merely classified admin do not silently become administrators.
create function momo_employee_private.management_tier(target uuid) returns integer language plpgsql security definer set search_path='' as $$
declare org uuid;begin
 select organization_id into org from public.profiles where id=target and status='active';
 if org is null or exists(select 1 from momo_employee_private.deleted_accounts where user_id=target) or exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.name='Meta App Reviewer') then return 0;end if;
 if momo_reports_private.is_owner(target) then return 4;end if;
 if exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=org where ur.user_id=target and r.preset_key='admin' and r.is_system and r.role_type='admin') then return 3;end if;
 if momo_reports_private.raw_actor_permission(target,'users.delegate_management') then return 2;end if;
 if momo_reports_private.raw_actor_permission(target,'users.delegate_employee') then return 1;end if;
 return 0;
end $$;
create function momo_employee_private.management_actor() returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb;begin a:=momo_employee_private.actor();return a||jsonb_build_object('management_tier',momo_employee_private.management_tier(auth.uid()));end $$;
create or replace function momo_reports_private.actor_permission(actor uuid,code text) returns boolean language sql stable security definer set search_path='' as $$
 select momo_reports_private.raw_actor_permission($1,$2) and
 not exists(select 1 from momo_employee_private.deleted_accounts where user_id=$1) and
 (case when $2='reports.manage' then momo_reports_private.is_owner($1)
 when $2 in('users.manage','settings.manage') then momo_employee_private.management_tier($1)>=3 else true end)
$$;
create function momo_employee_private.can_delegate_role(actor uuid,role_id uuid,department_value text default null) returns boolean language plpgsql security definer set search_path='' as $$
declare tier integer:=momo_employee_private.management_tier(actor);p public.profiles;r public.roles;begin
 select * into p from public.profiles where id=actor and status='active';select * into r from public.roles where id=role_id and organization_id=p.organization_id;
 if tier=0 or r.id is null or r.name='Meta App Reviewer' then return false;end if;
 if tier>=3 then return true;end if;
 if tier=2 then return r.preset_key in('employee','manager','department_head');end if;
 return r.preset_key='employee' and nullif(trim(p.department),'') is not null and trim(p.department)=trim(department_value);
end $$;
create function momo_employee_private.can_manage_employee(actor uuid,target uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare tier integer:=momo_employee_private.management_tier(actor);p public.profiles;t public.profiles;begin
 select * into p from public.profiles where id=actor and status='active';select * into t from public.profiles where id=target and organization_id=p.organization_id;
 if tier=0 or t.id is null or target=actor or exists(select 1 from momo_reports_private.settings_owners where user_id=target) or exists(select 1 from momo_employee_private.deleted_accounts where user_id=target)
 or exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.name='Meta App Reviewer') then return false;end if;
 if tier>=3 then return true;end if;
 if exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and (r.organization_id<>p.organization_id or coalesce(r.preset_key,'custom')<>all(case when tier=2 then array['employee','manager','department_head'] else array['employee'] end))) then return false;end if;
 return tier=2 or(nullif(trim(p.department),'') is not null and trim(p.department)=trim(t.department));
end $$;
create function momo_employee_private.assert_not_last_director(target uuid,org uuid) returns void language plpgsql security definer set search_path='' as $$
begin if exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.preset_key='director' and r.is_system and r.role_type='director') and not exists(
 select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.organization_id=org join public.profiles p on p.id=ur.user_id and p.organization_id=org and p.status='active'
 where ur.user_id<>target and r.preset_key='director' and r.is_system and r.role_type='director' and not exists(select 1 from momo_employee_private.deleted_accounts where user_id=p.id)) then raise exception 'Cannot remove last active director' using errcode='42501';end if;end $$;
create function momo_employee_private.is_last_director(target uuid,org uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.preset_key='director' and r.is_system) and not exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id join public.profiles p on p.id=ur.user_id and p.organization_id=org and p.status='active' where ur.user_id<>target and r.organization_id=org and r.preset_key='director' and r.is_system)
$$;
create function public.settings_access_context() returns jsonb language plpgsql security invoker set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();tier integer:=(a->>'management_tier')::integer;begin
 return jsonb_build_object('actor_id',auth.uid(),'organization_id',a->>'organization_id','can_manage',tier>0,'can_invite',tier>0,'can_manage_roles',tier>=3,'can_grant_admin',tier>=3,'can_revoke_access',tier>=3,'can_delete_accounts',tier>=3,'is_admin',tier>=3,'is_owner',tier=4);end $$;
create or replace function momo_employee_private.settings_context() returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();tier integer:=(a->>'management_tier')::integer;org uuid:=(a->>'organization_id')::uuid;role_rows jsonb;permissions jsonb;employees jsonb;begin
 if tier=0 then raise exception 'Employee management denied' using errcode='42501';end if;
 select coalesce(jsonb_agg(momo_employee_private.role_info(r.id)||jsonb_build_object('can_delete',tier>=3 and not r.is_system and r.name<>'Meta App Reviewer' and not exists(select 1 from public.user_roles ur where ur.role_id=r.id)) order by r.name),'[]'::jsonb) into role_rows from public.roles r where r.organization_id=org and r.name<>'Meta App Reviewer' and (tier>=3 or momo_employee_private.can_delegate_role(auth.uid(),r.id,a->>'department'));
 if tier>=3 then select coalesce(jsonb_agg(jsonb_build_object('code',p.code,'module',p.module,'description',p.description,'owner_only',p.code='reports.manage','scope_options',case when left(p.code,7)='social.' then jsonb_build_array('own','department','organization') else jsonb_build_array('organization') end) order by p.module,p.code),'[]'::jsonb) into permissions from public.permissions p;else permissions:='[]'::jsonb;end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'email',p.email,'first_name',p.first_name,'last_name',p.last_name,'phone',p.phone,'department',p.department,'position',p.position,'employment_start_date',p.employment_start_date,'status',p.status,
 'role_id',(select ur.role_id from public.user_roles ur where ur.user_id=p.id order by ur.created_at,ur.role_id limit 1),
 'role_name',(select r.name from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=p.id order by ur.created_at,ur.role_id limit 1),
 'role_ids',coalesce((select jsonb_agg(ur.role_id order by ur.role_id) from public.user_roles ur where ur.user_id=p.id),'[]'::jsonb),
 'management',jsonb_build_object('can_edit',momo_employee_private.can_manage_employee(auth.uid(),p.id),'can_assign_role',momo_employee_private.can_manage_employee(auth.uid(),p.id),'can_revoke_access',tier>=3 and momo_employee_private.can_manage_employee(auth.uid(),p.id) and not momo_employee_private.is_last_director(p.id,org),'can_delete_account',tier>=3 and momo_employee_private.can_manage_employee(auth.uid(),p.id) and not momo_employee_private.is_last_director(p.id,org),
 'allowed_role_ids',(select coalesce(jsonb_agg(r.id order by r.id),'[]'::jsonb) from public.roles r where r.organization_id=org and momo_employee_private.can_delegate_role(auth.uid(),r.id,p.department) and (not momo_employee_private.is_last_director(p.id,org) or (r.preset_key='director' and r.is_system))))) order by p.first_name,p.id),'[]'::jsonb) into employees
 from public.profiles p where p.organization_id=org and not exists(select 1 from momo_employee_private.deleted_accounts where user_id=p.id) and (p.id=auth.uid() or momo_employee_private.can_manage_employee(auth.uid(),p.id));
 return jsonb_build_object('is_owner',momo_reports_private.is_owner(auth.uid()),'is_admin',tier>=3,'can_manage',true,'can_invite',true,'can_manage_roles',tier>=3,'can_grant_admin',tier>=3,'can_revoke_access',tier>=3,'can_delete_accounts',tier>=3,'owner_only_codes',jsonb_build_array('reports.manage'),
 'roles',role_rows,'permissions',permissions,'presets',(select coalesce(jsonb_agg(r),'[]'::jsonb) from jsonb_array_elements(role_rows) r where r->>'preset'<>'custom' and(r->>'is_system')::boolean),
 'allowed_role_ids',(select coalesce(jsonb_agg(r.id order by r.id),'[]'::jsonb) from public.roles r where r.organization_id=org and momo_employee_private.can_delegate_role(auth.uid(),r.id,a->>'department')),'employees',employees);
end $$;
-- Reuse the validated custom-role editor; replace only its authority gate.
do $$declare definition text;begin
 definition:=pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure);
 if position('not momo_reports_private.is_owner(auth.uid())' in definition)=0 then raise exception 'Role editor requires source review';end if;
 definition:=replace(definition,'not momo_reports_private.is_owner(auth.uid())','momo_employee_private.management_tier(auth.uid())<3');
 execute definition;
end $$;
create or replace function momo_employee_private.settings_assign_role(target_user uuid,target_role uuid) returns void language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;p public.profiles;r public.roles;begin
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 select * into p from public.profiles where id=target_user and organization_id=org for update;
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.can_manage_employee(auth.uid(),target_user) or not momo_employee_private.can_delegate_role(auth.uid(),target_role,p.department) then raise exception 'Role assignment denied' using errcode='42501';end if;
 select * into r from public.roles where id=target_role and organization_id=org;
 if r.preset_key is distinct from 'director' or not r.is_system then perform momo_employee_private.assert_not_last_director(target_user,org);end if;
 delete from public.user_roles where user_id=target_user;
 insert into public.user_roles(user_id,role_id,assigned_by) values(target_user,target_role,auth.uid());
 delete from auth.sessions where user_id=target_user;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'role_assigned','employee_access',target_user,jsonb_build_object('role_id',target_role));
end $$;
create or replace function momo_employee_private.settings_update_employee(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;target uuid;old public.profiles;field text;begin
 if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>12000 then raise exception 'Invalid employee payload' using errcode='22023';end if;
 for field in select jsonb_object_keys(payload) loop
  if field not in('id','first_name','last_name','phone','department','position','employment_start_date','status','role_id') or(field<>'employment_start_date' and jsonb_typeof(payload->field) is distinct from 'string') or length(payload->>field)>500 then raise exception 'Invalid employee field' using errcode='22023';end if;
 end loop;
 target:=(payload->>'id')::uuid;perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 select * into old from public.profiles where id=target and organization_id=org for update;
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.can_manage_employee(auth.uid(),target) then raise exception 'Employee update denied' using errcode='42501';end if;
 if (a->>'management_tier')::integer=1 and payload?'department' and trim(payload->>'department') is distinct from trim(old.department) then raise exception 'Cannot change department scope' using errcode='42501';end if;
 if payload?'status' and (a->>'management_tier')::integer<3 then raise exception 'Account status requires admin' using errcode='42501';end if;
 if payload?'status' and payload->>'status' not in('active','invited','disabled') then raise exception 'Invalid status' using errcode='22023';end if;
 if payload?'employment_start_date' and payload->>'employment_start_date' is not null and(jsonb_typeof(payload->'employment_start_date')<>'string' or payload->>'employment_start_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or(payload->>'employment_start_date')::date::text<>payload->>'employment_start_date') then raise exception 'Invalid employment date' using errcode='22023';end if;
 if payload?'status' and payload->>'status'<>'active' then perform momo_employee_private.assert_not_last_director(target,org);end if;
 if payload?'role_id' then perform momo_employee_private.settings_assign_role(target,(payload->>'role_id')::uuid);end if;
 if payload?'status' and payload->>'status'='active' and not exists(select 1 from public.user_roles where user_id=target) then raise exception 'Assign a role before restoring access' using errcode='42501';end if;
 update public.profiles set first_name=case when payload?'first_name' then trim(payload->>'first_name') else first_name end,last_name=case when payload?'last_name' then trim(payload->>'last_name') else last_name end,
 phone=case when payload?'phone' then trim(payload->>'phone') else phone end,department=case when payload?'department' then trim(payload->>'department') else department end,position=case when payload?'position' then trim(payload->>'position') else position end,
 employment_start_date=case when payload?'employment_start_date' then(payload->>'employment_start_date')::date else employment_start_date end,status=case when payload?'status' then(payload->>'status')::public.profile_status else status end,updated_at=now() where id=target;
 if payload?'status' and payload->>'status'<>'active' then delete from auth.sessions where user_id=target;end if;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'employee_updated','employee_access',target,jsonb_build_object('status_changed',payload?'status'));
 return(select jsonb_build_object('id',p.id,'first_name',p.first_name,'last_name',p.last_name,'phone',p.phone,'department',p.department,'position',p.position,'employment_start_date',p.employment_start_date,'status',p.status,'role_id',(select ur.role_id from public.user_roles ur where ur.user_id=target order by ur.created_at limit 1)) from public.profiles p where p.id=target);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid employee field format' using errcode='22023';end $$;
create function momo_employee_private.remove_access(target uuid,terminal boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;begin
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 if (a->>'organization_id')::uuid<>org or (a->>'management_tier')::integer<3 or target=auth.uid() or exists(select 1 from momo_reports_private.settings_owners where user_id=target) then raise exception 'Account removal denied' using errcode='42501';end if;
 if exists(select 1 from momo_employee_private.deleted_accounts where user_id=target and organization_id=org) then return jsonb_build_object('id',target,'deleted',true,'replayed',true);end if;
 if not terminal and exists(select 1 from public.profiles p where p.id=target and p.organization_id=org and p.status='disabled') and not exists(select 1 from public.user_roles where user_id=target) then return jsonb_build_object('id',target,'deleted',false,'access_revoked',true,'replayed',true);end if;
 if not momo_employee_private.can_manage_employee(auth.uid(),target) then raise exception 'Employee unavailable' using errcode='42501';end if;
 perform 1 from public.profiles where id=target and organization_id=org for update;perform momo_employee_private.assert_not_last_director(target,org);
 update public.profiles set status='disabled',updated_at=now() where id=target;
 delete from public.user_roles where user_id=target;delete from auth.sessions where user_id=target;
 if terminal then insert into momo_employee_private.deleted_accounts(user_id,organization_id,deleted_by) values(target,org,auth.uid());end if;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),case when terminal then 'account_deleted' else 'access_revoked' end,'employee_access',target,jsonb_build_object('business_history_preserved',true));
 return jsonb_build_object('id',target,'deleted',terminal,'access_revoked',true,'business_history_preserved',true,'replayed',false);
end $$;
create function public.settings_revoke_employee_access(target_user uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.remove_access(target_user,false)$$;
create function public.settings_delete_employee(target_user uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.remove_access(target_user,true)$$;
create function public.settings_delete_role(target_role uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();org uuid:=(a->>'organization_id')::uuid;r public.roles;begin
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.management_actor();
 if (a->>'organization_id')::uuid<>org or(a->>'management_tier')::integer<3 then raise exception 'Role deletion denied' using errcode='42501';end if;
 select * into r from public.roles where id=target_role and organization_id=org for update;
 if not found or r.is_system or r.name='Meta App Reviewer' or exists(select 1 from public.user_roles where role_id=target_role) then raise exception 'Role is locked, assigned or unavailable' using errcode='42501';end if;
 delete from public.roles where id=target_role;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(org,auth.uid(),'role_deleted','settings_role',target_role,'{}');return jsonb_build_object('id',target_role,'deleted',true);
end $$;
create function public.authorize_employee_invitation(target_role_id uuid,target_department text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();begin
 if not momo_employee_private.can_delegate_role(auth.uid(),target_role_id,target_department) then raise exception 'Invitation role or department denied' using errcode='42501';end if;
 return jsonb_build_object('authorized',true,'actor_id',auth.uid(),'organization_id',a->>'organization_id','session_id',auth.jwt()->>'session_id');end $$;
-- New invitation endpoint proves the signed live session in SQL before email,
-- then supplies that same session for the service-only post-email recheck.
create function public.provision_delegated_invited_user(invited_user_id uuid,actor_user_id uuid,target_organization_id uuid,target_role_id uuid,profile_first_name text,profile_last_name text,profile_email text,profile_phone text,profile_department text,profile_position text,profile_start_date date,profile_is_active boolean,actor_session_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(target_organization_id::text,110));
 if not exists(select 1 from public.profiles p join auth.sessions s on s.user_id=p.id join auth.users u on u.id=p.id where p.id=actor_user_id and p.organization_id=target_organization_id and p.status='active' and s.id=actor_session_id and(s.not_after is null or s.not_after>clock_timestamp()) and u.deleted_at is null and(u.banned_until is null or u.banned_until<=clock_timestamp()))
 or not momo_employee_private.can_delegate_role(actor_user_id,target_role_id,profile_department) then raise exception 'Invitation authority revoked' using errcode='42501';end if;
 if invited_user_id=actor_user_id or not exists(select 1 from auth.users where id=invited_user_id and lower(email)=lower(profile_email)) or exists(select 1 from momo_employee_private.deleted_accounts where user_id=invited_user_id)
 or exists(select 1 from public.profiles p where p.id=invited_user_id and(p.organization_id is not null and p.organization_id<>target_organization_id or p.email<>lower(profile_email) or p.status='active')) then raise exception 'Invited account unavailable' using errcode='42501';end if;
 if exists(select 1 from public.user_roles where user_id=invited_user_id) then raise exception 'Existing access cannot be replaced by invitation' using errcode='42501';end if;
 insert into public.profiles(id,organization_id,email,first_name,last_name,phone,department,position,employment_start_date,status) values(invited_user_id,target_organization_id,lower(profile_email),profile_first_name,profile_last_name,profile_phone,profile_department,profile_position,profile_start_date,case when profile_is_active then 'active'::public.profile_status else 'disabled'::public.profile_status end)
 on conflict(id) do update set organization_id=excluded.organization_id,first_name=excluded.first_name,last_name=excluded.last_name,phone=excluded.phone,department=excluded.department,position=excluded.position,employment_start_date=excluded.employment_start_date,status=excluded.status,updated_at=now();
 insert into public.user_roles(user_id,role_id,assigned_by) values(invited_user_id,target_role_id,actor_user_id);
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details) values(target_organization_id,actor_user_id,'employee_invited','employee_access',invited_user_id,jsonb_build_object('role_id',target_role_id));
end $$;
-- Close the legacy raw-permission invite bypass. It remains service-only but
-- cannot provision without the new post-email live-session argument.
create or replace function public.provision_invited_user(invited_user_id uuid,actor_user_id uuid,target_organization_id uuid,target_role_id uuid,profile_first_name text,profile_last_name text,profile_email text,profile_phone text,profile_department text,profile_position text,profile_start_date date,profile_is_active boolean)
returns void language plpgsql security definer set search_path='' as $$begin raise exception 'Use session-bound delegated invitation' using errcode='42501';end $$;
revoke all on function momo_employee_private.management_tier(uuid),momo_employee_private.management_actor(),momo_employee_private.can_delegate_role(uuid,uuid,text),momo_employee_private.can_manage_employee(uuid,uuid),momo_employee_private.assert_not_last_director(uuid,uuid),momo_employee_private.remove_access(uuid,boolean),momo_employee_private.is_last_director(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.management_actor(),momo_employee_private.remove_access(uuid,boolean) to authenticated;
revoke all on function public.settings_access_context(),public.settings_delete_role(uuid),public.settings_revoke_employee_access(uuid),public.settings_delete_employee(uuid),public.authorize_employee_invitation(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.settings_access_context(),public.settings_delete_role(uuid),public.settings_revoke_employee_access(uuid),public.settings_delete_employee(uuid),public.authorize_employee_invitation(uuid,text) to authenticated;
revoke all on function public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid) to service_role;
