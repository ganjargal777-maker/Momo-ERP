-- Future trusted Manager/Head appointments receive bounded invitation defaults.
-- Installation does not backfill or alter any existing config, role, grant or employee.
-- Exact production predecessors reviewed and backed up before this follow-up.
-- A different wrapper/body must be reviewed rather than silently overwritten.
do $$declare r record;begin
 for r in select * from(values
  ('public.assign_user_role(uuid,uuid)','e5d76abd6be1431dde4a9d1c1b9670c3'),
  ('momo_employee_private.settings_update_employee(jsonb)','698a4f37a034214c389c904f54939f8b'),
  ('public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)','8c1363d6dfb3430ca09bbccb8cb3650a')
 ) expected(signature,definition_md5) loop
  if md5(pg_get_functiondef(r.signature::regprocedure))<>r.definition_md5 then
   raise exception 'Exact appointment predecessor requires review: %',r.signature;
  end if;
 end loop;
end $$;
create table momo_employee_private.appointment_invitation_baselines(signature text primary key,definition text not null,acl text,owner_name text not null);
alter table momo_employee_private.appointment_invitation_baselines enable row level security;
revoke all on momo_employee_private.appointment_invitation_baselines from public,anon,authenticated,service_role;
insert into momo_employee_private.appointment_invitation_baselines
select s,pg_get_functiondef(p.oid),p.proacl::text,p.proowner::regrole::text
from unnest(array['public.assign_user_role(uuid,uuid)','momo_employee_private.settings_update_employee(jsonb)',
 'public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)']) s join pg_proc p on p.oid=s::regprocedure;

create function momo_employee_private.seed_appointment_invitation_defaults(actor uuid,target uuid,target_role uuid)
returns void language plpgsql security definer set search_path='' as $$
declare p public.profiles;subject public.profiles;r public.roles;held jsonb;parent_codes text[];codes text[];inserted integer;begin
 select * into p from public.profiles where id=actor and status='active';
 select * into subject from public.profiles where id=target and organization_id=p.organization_id and status='active';
 if p.id is null or subject.id is null or actor=target then return;end if;
 perform pg_advisory_xact_lock(hashtextextended(p.organization_id::text,110));
 select * into r from public.roles where id=target_role and organization_id=p.organization_id and is_active and is_system and not is_core_admin
 and((preset_key='manager' and role_type='manager' and hierarchy_level=2) or(preset_key='department_head' and role_type='department_head' and hierarchy_level=1));
 if r.id is null or momo_employee_private.management_level(target)<>r.hierarchy_level
 or momo_employee_private.management_level(actor)<=r.hierarchy_level then return;end if;
 -- Callers are the guarded assignment/provision paths. Bind their actual new link,
 -- not a legacy assigned_by value or a client-provided management label.
 if not exists(select 1 from public.user_roles where user_id=target and role_id=r.id and assigned_by=actor and created_at=transaction_timestamp()) then return;end if;
 if exists(select 1 from momo_employee_private.delegation_configs where principal_id=target) then return;end if;
 if nullif(trim(subject.department),'') is null then return;end if;
 if not momo_employee_private.can_manage_employee(actor,target)
 or not momo_employee_private.can_delegate_role(actor,r.id,subject.department) then
  raise exception 'Appointment invitation defaults exceed supervisor authority' using errcode='42501';end if;
 held:=momo_employee_private.permission_scopes(target);parent_codes:=momo_employee_private.grantable_codes(actor);
 select coalesce(array_agg(rp.permission_code order by rp.permission_code),'{}') into codes from public.role_permissions rp
 where rp.role_id=r.id and held?rp.permission_code and rp.permission_code=any(parent_codes)
 and rp.permission_code not in('users.manage','settings.manage','reports.manage','settings.system_manage','social.technical.manage');
 if cardinality(codes)=0 then return;end if;
 insert into momo_employee_private.delegation_configs(organization_id,principal_id,configured_by,allowed_codes,departments,employee_ids)
 values(p.organization_id,target,actor,codes,array[trim(subject.department)],'{}') on conflict(principal_id) do nothing;
 get diagnostics inserted=row_count;
 if inserted=1 then
  insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
  values(p.organization_id,actor,'invitation_defaults_seeded','employee_access',target,
   jsonb_build_object('role_id',r.id,'role_label',r.name,'preset',r.preset_key,'configured_by',actor,
    'allowed_codes',to_jsonb(codes),'departments',jsonb_build_array(trim(subject.department)),'employee_ids','[]'::jsonb,'automatic',true));
 end if;
end $$;
revoke all on function momo_employee_private.seed_appointment_invitation_defaults(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- The original private assignment keeps every live JWT, hierarchy, self, scope,
-- ceiling and last-Admin guard. The definer entry is needed only for the private
-- post-appointment hook; no new role/grant authoring privilege is exposed.
create or replace function public.assign_user_role(target_user_id uuid,target_role_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform momo_employee_private.settings_assign_role(target_user_id,target_role_id);
 perform momo_employee_private.seed_appointment_invitation_defaults(auth.uid(),target_user_id,target_role_id);
end $$;

-- Profile editing may assign the role before updating department. Seed only
-- after the existing guarded routine has completed both, using the final row.
do $$declare d text;needle text;begin
 select replace(definition,E'\r\n',E'\n') into d from momo_employee_private.appointment_invitation_baselines where signature='momo_employee_private.settings_update_employee(jsonb)';
 needle:='target uuid;begin';if position(needle in d)=0 then raise exception 'Appointment employee declaration predecessor requires review';end if;
 d:=replace(d,needle,'target uuid;result jsonb;begin');
 needle:='return momo_employee_private.role_admin_base_settings_update_employee(payload);';
 if position(needle in d)=0 then raise exception 'Appointment employee result predecessor requires review';end if;
 d:=replace(d,needle,'result:=momo_employee_private.role_admin_base_settings_update_employee(payload);'||chr(10)||
 ' if payload?''role_id'' then perform momo_employee_private.seed_appointment_invitation_defaults(auth.uid(),target,(payload->>''role_id'')::uuid);end if;'||chr(10)||' return result;');
 execute d;
end $$;
-- The service-only invitation path has already rechecked actor_session_id and
-- current organization/role authority before this concrete profile+role insert.
do $$declare d text;needle text;begin
 select replace(definition,E'\r\n',E'\n') into d from momo_employee_private.appointment_invitation_baselines where signature like 'public.provision_delegated_invited_user(%';
 needle:='insert into public.user_roles(user_id,role_id,assigned_by) values(invited_user_id,effective_role,actor_user_id);';
 if position(needle in d)=0 then raise exception 'Appointment provision predecessor requires review';end if;
 d:=replace(d,needle,needle||chr(10)||' perform momo_employee_private.seed_appointment_invitation_defaults(actor_user_id,invited_user_id,effective_role);');
 execute d;
end $$;
-- CREATE OR REPLACE preserves owner/ACL; verify the untouched privilege contract.
do $$declare r record;begin
 for r in select * from momo_employee_private.appointment_invitation_baselines loop
  if exists(select 1 from pg_proc p where p.oid=r.signature::regprocedure and(p.proacl::text is distinct from r.acl or p.proowner::regrole::text<>r.owner_name)) then
   raise exception 'Appointment predecessor privileges changed';end if;
 end loop;
end $$;
notify pgrst,'reload schema';
