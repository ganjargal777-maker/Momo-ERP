-- Periodic report delegation follows the existing trusted employee hierarchy.
-- Installation changes no business rows, report assignments or role grants.
create table momo_reports_private.delegation_baselines(signature text primary key,definition text not null);
alter table momo_reports_private.delegation_baselines enable row level security;
revoke all on momo_reports_private.delegation_baselines from public,anon,authenticated,service_role;
insert into momo_reports_private.delegation_baselines(signature,definition)
select signature,pg_get_functiondef(signature::regprocedure) from unnest(array[
 'momo_reports_private.access_capabilities()','momo_reports_private.context()',
 'momo_reports_private.set_department_access(jsonb)']) signature;

create function momo_reports_private.delegation_ceilings(actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb:='{}';org uuid;codes text[];kind text;level_value text;global_admin boolean;owner_admin boolean;
begin
 select organization_id into org from public.profiles where id=actor and status='active';
 codes:=momo_employee_private.grantable_codes(actor);
 global_admin:=momo_employee_private.is_global_role_admin(actor);
 owner_admin:=momo_reports_private.actor_permission(actor,'reports.manage');
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  level_value:='none';
  if org is not null and (owner_admin or momo_employee_private.management_level(actor)>0) then
   if owner_admin then level_value:='edit';
   elsif global_admin then
    if 'reports.edit'=any(codes) then level_value:='edit';elsif 'reports.view'=any(codes) then level_value:='view';end if;
   else
    select case when a.can_edit and 'reports.edit'=any(codes) then 'edit' when 'reports.view'=any(codes) then 'view' else 'none' end into level_value
    from public.report_assignments a join public.report_departments d on d.id=a.department_id and d.organization_id=a.organization_id
    where a.organization_id=org and a.user_id=actor and d.active and d.template_key=kind;
   end if;
  end if;
  result:=result||jsonb_build_object(kind,coalesce(level_value,'none'));
 end loop;
 return result;
end $$;

create function momo_reports_private.delegation_target_allowed(actor uuid,target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select momo_employee_private.can_manage_employee(actor,target)
 and (momo_reports_private.actor_permission(actor,'reports.manage') or momo_employee_private.management_level(actor)>momo_employee_private.management_level(target))
$$;

create function momo_reports_private.target_delegation_ceilings(actor uuid,target uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb:=momo_reports_private.delegation_ceilings(actor);kind text;ceiling text;actual text;org uuid;
begin
 select organization_id into org from public.profiles where id=actor and status='active';
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  ceiling:=result->>kind;
  if not momo_reports_private.delegation_target_allowed(actor,target) then ceiling:='none';
  elsif ceiling<>'none' then
   select case when a.can_edit then 'edit' else 'view' end into actual
   from public.report_assignments a join public.report_departments d on d.id=a.department_id and d.organization_id=a.organization_id
   where a.organization_id=org and a.user_id=target and d.active and d.template_key=kind;
   if actual='edit' and ceiling='view' then ceiling:='none';end if;
  end if;
  result:=result||jsonb_build_object(kind,ceiling);
 end loop;
 return result;
end $$;

create or replace function momo_reports_private.access_capabilities()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid;manager boolean;viewer boolean;editor boolean;delegator boolean;
begin
 perform momo_employee_private.require_live_session();
 select organization_id into org from public.profiles where id=actor and status='active';
 if org is null then raise exception 'Active report employee required' using errcode='42501';end if;
 manager:=momo_reports_private.actor_permission(actor,'reports.manage');
 select coalesce(bool_or(true),false),coalesce(bool_or(a.can_edit),false) into viewer,editor
 from public.report_assignments a join public.report_departments d on d.id=a.department_id and d.organization_id=a.organization_id
 where a.organization_id=org and a.user_id=actor and d.active and d.template_key in('management','marketing','online_sales','retail','finance');
 select exists(select 1 from jsonb_each_text(momo_reports_private.delegation_ceilings(actor)) c where c.value<>'none') into delegator;
 return jsonb_build_object('can_view',manager or viewer or delegator,'can_edit',manager or editor,'can_manage',manager,'can_delegate',delegator);
end $$;

create or replace function momo_reports_private.context()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid:=public.current_organization_id();capabilities jsonb:=momo_reports_private.access_capabilities();ceilings jsonb:=momo_reports_private.delegation_ceilings(actor);people jsonb;assignments jsonb;
begin
 if org is null or not (capabilities->>'can_view')::boolean then raise exception 'Report access denied' using errcode='42501';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'first_name',p.first_name,'last_name',p.last_name,'email',p.email,'department',p.department,'status',p.status,
  'report_access_ceiling',momo_reports_private.target_delegation_ceilings(actor,p.id)) order by p.first_name,p.id),'[]') into people
 from public.profiles p where p.organization_id=org and p.status='active' and (capabilities->>'can_delegate')::boolean
 and momo_reports_private.delegation_target_allowed(actor,p.id)
 and exists(select 1 from jsonb_each_text(momo_reports_private.target_delegation_ceilings(actor,p.id)) c where c.value<>'none');
 select coalesce(jsonb_agg(to_jsonb(a)),'[]') into assignments
 from public.report_assignments a join public.report_departments d on d.id=a.department_id and d.organization_id=a.organization_id
 where a.organization_id=org and (a.user_id=actor or (exists(select 1 from jsonb_array_elements(people) p where p->>'id'=a.user_id::text)
 and momo_reports_private.target_delegation_ceilings(actor,a.user_id)->>d.template_key<>'none'));
 return jsonb_build_object('departments',coalesce((select jsonb_agg(to_jsonb(d) order by d.name) from public.report_departments d where d.organization_id=org
  and (momo_reports_private.can_department(d.id,false) or d.active and ceilings->>d.template_key<>'none')),'[]'),
  'assignments',assignments,'employees',people,'capabilities',capabilities,
  'delegation',jsonb_build_object('level',momo_employee_private.management_level(actor),'global',momo_employee_private.is_global_role_admin(actor),'ceilings',ceilings));
end $$;

create or replace function momo_reports_private.set_department_access(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid:=public.current_organization_id();employee uuid;access jsonb;expected jsonb;current_access jsonb:='{}';departments jsonb:='{}';ceilings jsonb;kind text;department uuid;level_value text;ceiling text;
begin
 perform momo_employee_private.require_live_session();
 if org is null then raise exception 'Report management denied' using errcode='42501';end if;
 if jsonb_typeof(payload) is distinct from 'object' or exists(select 1 from jsonb_object_keys(payload) k where k not in('user_id','access','expected'))
 or jsonb_typeof(payload->'user_id') is distinct from 'string' or payload->>'user_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Invalid access payload' using errcode='22023';end if;
 employee:=(payload->>'user_id')::uuid;access:=payload->'access';expected:=payload->'expected';
 if jsonb_typeof(access) is distinct from 'object' or jsonb_typeof(expected) is distinct from 'object' then raise exception 'Full access and expected levels required' using errcode='22023';end if;
 if exists(select 1 from jsonb_object_keys(access) k where k not in('management','marketing','online_sales','retail','finance'))
 or exists(select 1 from jsonb_object_keys(expected) k where k not in('management','marketing','online_sales','retail','finance')) then raise exception 'Unsupported access scope' using errcode='22023';end if;
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  if jsonb_typeof(access->kind) is distinct from 'string' or access->>kind not in('none','view','edit')
  or jsonb_typeof(expected->kind) is distinct from 'string' or expected->>kind not in('none','view','edit') then raise exception 'Full valid access levels required' using errcode='22023';end if;
 end loop;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));
 perform 1 from public.profiles p where p.id=actor and p.organization_id=org and p.status='active' for share;
 if not found then raise exception 'Report management revoked' using errcode='42501';end if;
 perform 1 from public.profiles p where p.id=employee and p.organization_id=org and p.status='active' for update;
 if not found or not momo_reports_private.delegation_target_allowed(actor,employee) then raise exception 'Employee outside report delegation scope' using errcode='42501';end if;
 -- Legacy Owner assignment RPCs also touch these rows. Hold granted authority
 -- through commit so a concurrent revocation cannot race this delegation.
 perform 1 from public.report_assignments a where a.organization_id=org and a.user_id=actor for share;
 ceilings:=momo_reports_private.target_delegation_ceilings(actor,employee);
 if not exists(select 1 from jsonb_each_text(ceilings) c where c.value<>'none') then raise exception 'No delegated report rights' using errcode='42501';end if;
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  ceiling:=ceilings->>kind;
  if ceiling='none' then
   if access->>kind<>'none' or expected->>kind<>'none' then raise exception 'Report outside delegation ceiling' using errcode='42501';end if;
   current_access:=current_access||jsonb_build_object(kind,'none');continue;
  end if;
  if ceiling='view' and access->>kind='edit' then raise exception 'Cannot grant report edit beyond your ceiling' using errcode='42501';end if;
  select d.id into department from public.report_departments d where d.organization_id=org and d.template_key=kind and d.active;
  if department is null then raise exception 'Canonical report type unavailable' using errcode='P0002';end if;
  departments:=departments||jsonb_build_object(kind,department);
  select case when a.can_edit then 'edit' else 'view' end into level_value from public.report_assignments a where a.organization_id=org and a.department_id=department and a.user_id=employee;
  current_access:=current_access||jsonb_build_object(kind,coalesce(level_value,'none'));
  if current_access->>kind<>expected->>kind then raise exception 'Report access changed; reload employee access' using errcode='40001';end if;
 end loop;
 perform momo_employee_private.require_live_session();
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  if ceilings->>kind='none' or access->>kind=current_access->>kind then continue;end if;
  department:=(departments->>kind)::uuid;level_value:=access->>kind;
  if level_value='none' then delete from public.report_assignments where organization_id=org and department_id=department and user_id=employee;
  else insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by) values(org,department,employee,level_value='edit',actor)
   on conflict(department_id,user_id) do update set can_edit=excluded.can_edit,assigned_by=excluded.assigned_by,updated_at=clock_timestamp();end if;
 end loop;
 if access<>current_access then insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
  values(org,actor,'report_access_saved','report_access',employee,jsonb_build_object('previous',current_access,'access',access));end if;
 return jsonb_build_object('user_id',employee,'access',access);
end $$;

revoke all on function momo_reports_private.delegation_ceilings(uuid),momo_reports_private.delegation_target_allowed(uuid,uuid),momo_reports_private.target_delegation_ceilings(uuid,uuid) from public,anon,authenticated,service_role;
-- Existing guarded RPC signatures and ACLs remain unchanged.
