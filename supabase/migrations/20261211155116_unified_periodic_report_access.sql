-- Periodic report assignments are authoritative only for periodic reports.
-- No rows, shared roles, permission grants, raw actor_permission or legacy
-- public.has_permission/organization analytics authorization are changed.
create or replace function momo_reports_private.actor_department(actor uuid,department uuid,editing boolean)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join public.report_departments d on d.organization_id=p.organization_id
  where p.id=$1 and p.status='active' and d.id=$2 and (not $3 or d.active)
   and (momo_reports_private.actor_permission($1,'reports.manage') or exists(
    select 1 from public.report_assignments a where a.organization_id=p.organization_id
     and a.department_id=d.id and a.user_id=p.id and (not $3 or a.can_edit))))
$$;
create or replace function momo_reports_private.can_department(department uuid,editing boolean default false)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 perform momo_employee_private.require_live_session();
 return momo_reports_private.actor_department(auth.uid(),department,editing);
end $$;
create function momo_reports_private.access_capabilities()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid;manager boolean;viewer boolean;editor boolean;
begin
 perform momo_employee_private.require_live_session();
 select p.organization_id into org from public.profiles p where p.id=actor and p.status='active';
 if org is null then raise exception 'Active report employee required' using errcode='42501';end if;
 manager:=momo_reports_private.actor_permission(actor,'reports.manage');
 select coalesce(bool_or(true),false),coalesce(bool_or(a.can_edit),false) into viewer,editor
  from public.report_assignments a join public.report_departments d on d.id=a.department_id and d.organization_id=a.organization_id
  where a.organization_id=org and a.user_id=actor and d.active and d.template_key in('management','marketing');
 return jsonb_build_object('can_view',manager or viewer,'can_edit',manager or editor,'can_manage',manager);
end $$;
create function public.report_access_capabilities()
returns jsonb language sql stable security invoker set search_path='' as $$ select momo_reports_private.access_capabilities() $$;

-- A role-less employee can read their own access row, without acquiring any
-- organization-level report/finance/export role permission.
drop policy report_assignments_read on public.report_assignments;
create policy report_assignments_read on public.report_assignments for select to authenticated using(
 (select momo_employee_private.require_live_session()) and organization_id=public.current_organization_id()
 and (public.has_permission('reports.manage') or user_id=auth.uid()));

create or replace function momo_reports_private.context()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();capabilities jsonb:=momo_reports_private.access_capabilities();manager boolean:=(capabilities->>'can_manage')::boolean;
begin
 if org is null or not (capabilities->>'can_view')::boolean then raise exception 'Report access denied' using errcode='42501';end if;
 return jsonb_build_object(
  'departments',coalesce((select jsonb_agg(to_jsonb(d) order by d.name) from public.report_departments d where d.organization_id=org and momo_reports_private.can_department(d.id,false)),'[]'::jsonb),
  'assignments',coalesce((select jsonb_agg(to_jsonb(a)) from public.report_assignments a where a.organization_id=org and (manager or a.user_id=auth.uid())),'[]'::jsonb),
  'employees',case when manager then coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'first_name',p.first_name,'last_name',p.last_name,'email',p.email,'department',p.department,'status',p.status) order by p.first_name,p.id) from public.profiles p where p.organization_id=org and p.status='active'),'[]'::jsonb) else '[]'::jsonb end,
  'capabilities',capabilities);
end $$;
create or replace function momo_reports_private.rollover(kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();capabilities jsonb:=momo_reports_private.access_capabilities();bounds record;dept record;created integer:=0;archived integer:=0;affected integer;
begin
 if org is null or not (capabilities->>'can_view')::boolean then raise exception 'Report access denied' using errcode='42501';end if;
 select * into bounds from momo_reports_private.period_bounds(kind);
 update public.periodic_reports r set archived_at=now()
  where r.organization_id=org and r.archived_at is null and r.period_end<(now() at time zone 'Asia/Ulaanbaatar')::date
   and momo_reports_private.can_department(r.department_id,true);
 get diagnostics archived=row_count;
 for dept in select * from public.report_departments d where d.organization_id=org and momo_reports_private.can_department(d.id,true) loop
  insert into public.periodic_reports(organization_id,department_id,period_type,period_start,period_end,title,data,created_by,updated_by)
   values(org,dept.id,kind,bounds.starts,bounds.ends,dept.name||' · '||bounds.starts::text,
    '{"metrics":[],"actions":[],"summary":"","completed":"","issues":"","next_plan":"","exchange_rate":null}'::jsonb,auth.uid(),auth.uid())
   on conflict(department_id,period_type,period_start) do nothing;
  get diagnostics affected=row_count;created:=created+affected;
 end loop;
 return jsonb_build_object('archived',archived,'created',created,'period_start',bounds.starts,'period_end',bounds.ends);
end $$;

-- Both the compatibility single-assignment RPC and unified matrix writer lock
-- the target profile, so their updates cannot interleave around an expectation.
create or replace function momo_reports_private.set_assignment(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();department uuid:=(payload->>'department_id')::uuid;employee uuid:=(payload->>'user_id')::uuid;result public.report_assignments;
begin
 perform momo_employee_private.require_live_session();
 if org is null or not public.has_permission('reports.manage') then raise exception 'Report management denied' using errcode='42501';end if;
 perform 1 from public.profiles p where p.id=employee and p.organization_id=org and p.status='active' for update;
 if not found or not exists(select 1 from public.report_departments d where d.id=department and d.organization_id=org and d.active) then
  raise exception 'Invalid department or employee' using errcode='22023';end if;
 if not public.has_permission('reports.manage') then raise exception 'Report management revoked' using errcode='42501';end if;
 if coalesce((payload->>'remove')::boolean,false) then
  delete from public.report_assignments where department_id=department and user_id=employee and organization_id=org;
  return jsonb_build_object('removed',true,'department_id',department,'user_id',employee);
 end if;
 if jsonb_typeof(payload->'can_edit') is distinct from 'boolean' then raise exception 'can_edit required' using errcode='22023';end if;
 insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by)
  values(org,department,employee,(payload->>'can_edit')::boolean,auth.uid())
  on conflict(department_id,user_id) do update set can_edit=excluded.can_edit,assigned_by=excluded.assigned_by,updated_at=now()
  returning * into result;
 return to_jsonb(result);
end $$;
create function momo_reports_private.set_access(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid:=public.current_organization_id();employee uuid;kind text;departments jsonb:='{}'::jsonb;
 current_access jsonb:='{}'::jsonb;department uuid;level text;expected jsonb;
begin
 perform momo_employee_private.require_live_session();
 if org is null or not momo_reports_private.actor_permission(actor,'reports.manage') then raise exception 'Report management denied' using errcode='42501';end if;
 if jsonb_typeof(payload) is distinct from 'object' or
  exists(select 1 from jsonb_object_keys(payload) k where k not in('user_id','management','marketing','expected')) or
  jsonb_typeof(payload->'user_id') is distinct from 'string' or
  (payload->>'user_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Invalid report access payload' using errcode='22023';end if;
 employee:=(payload->>'user_id')::uuid;
 if employee=actor then raise exception 'Owner report access cannot be edited' using errcode='42501';end if;
 expected:=payload->'expected';
 if jsonb_typeof(expected) is distinct from 'object' or
  exists(select 1 from jsonb_object_keys(expected) k where k not in('management','marketing')) then raise exception 'Expected access required' using errcode='22023';end if;
 foreach kind in array array['management','marketing'] loop
  if jsonb_typeof(payload->kind) is distinct from 'string' or payload->>kind not in('none','view','edit') or
   jsonb_typeof(expected->kind) is distinct from 'string' or expected->>kind not in('none','view','edit') then
   raise exception 'Invalid report access level' using errcode='22023';end if;
 end loop;
 perform 1 from public.profiles p where p.id=actor and p.organization_id=org and p.status='active' for share;
 if not found then raise exception 'Report management revoked' using errcode='42501';end if;
 perform 1 from public.profiles p where p.id=employee and p.organization_id=org and p.status='active' for update;
 if not found then raise exception 'Active employee not found' using errcode='P0002';end if;
 foreach kind in array array['management','marketing'] loop
  select d.id into department from public.report_departments d where d.organization_id=org and d.template_key=kind and d.active;
  if department is null then raise exception 'Canonical report type is unavailable' using errcode='P0002';end if;
  departments:=departments||jsonb_build_object(kind,department);
  select case when a.can_edit then 'edit' else 'view' end into level from public.report_assignments a
   where a.organization_id=org and a.department_id=department and a.user_id=employee;
  current_access:=current_access||jsonb_build_object(kind,coalesce(level,'none'));
 end loop;
 if current_access<>expected then raise exception 'Report access changed; reload employee access' using errcode='40001';end if;
 perform momo_employee_private.require_live_session();
 if not momo_reports_private.actor_permission(actor,'reports.manage') then raise exception 'Report management revoked' using errcode='42501';end if;
 foreach kind in array array['management','marketing'] loop
  department:=(departments->>kind)::uuid;level:=payload->>kind;
  if level='none' then
   delete from public.report_assignments where organization_id=org and department_id=department and user_id=employee;
  elsif level<>current_access->>kind then
   insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by)
    values(org,department,employee,level='edit',actor)
    on conflict(department_id,user_id) do update set can_edit=excluded.can_edit,assigned_by=excluded.assigned_by,updated_at=now();
  end if;
 end loop;
 return jsonb_build_object('user_id',employee,'access',jsonb_build_object('management',payload->>'management','marketing',payload->>'marketing'));
end $$;
create function public.report_set_access(payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.set_access(payload) $$;

revoke all on function momo_reports_private.access_capabilities(),momo_reports_private.set_access(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_reports_private.access_capabilities(),momo_reports_private.set_access(jsonb) to authenticated;
revoke all on function public.report_access_capabilities(),public.report_set_access(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.report_access_capabilities(),public.report_set_access(jsonb) to authenticated;
-- CREATE OR REPLACE retains existing guarded function ACLs.
