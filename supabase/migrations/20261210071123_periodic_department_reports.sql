-- Additive report module. Only qualifying system Admin roles receive new rights;
-- no business rows, flags or credentials change. Production application requires
-- separately verified rollout gates.
create schema if not exists momo_reports_private;
revoke all on schema momo_reports_private from public, anon, authenticated, service_role;
grant usage on schema momo_reports_private to authenticated, service_role;

insert into public.permissions(code,module,description) values
  ('reports.edit','reports','Хуваарилсан хэлтсийн тайлан бөглөх, засах'),
  ('reports.manage','reports','Тайлангийн хэлтэс, ажилтны хуваарилалт удирдах')
on conflict(code) do nothing;
-- Preserve locked system Admin administration; no Manager/Operator/custom grant.
insert into public.role_permissions(role_id,permission_code)
select r.id,p.code from public.roles r cross join public.permissions p
where r.is_system and r.name='Admin' and p.code in('reports.edit','reports.manage')
  and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='users.manage')
  and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='reports.view')
on conflict do nothing;

create table public.report_departments(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  name text not null check(length(trim(name)) between 1 and 120),
  template_key text not null check(template_key in('management','marketing','online_sales','retail','finance','purchasing')),
  active boolean not null default true,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique(organization_id,name), unique(organization_id,id)
);
create table public.report_assignments(
  organization_id uuid not null references public.organizations(id) on delete restrict,
  department_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete restrict,
  can_edit boolean not null default false,
  assigned_by uuid not null references public.profiles(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key(department_id,user_id),
  foreign key(organization_id,department_id) references public.report_departments(organization_id,id) on delete restrict
);
create index report_assignments_actor_idx on public.report_assignments(user_id,organization_id,department_id);
create table public.periodic_reports(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  department_id uuid not null,
  period_type text not null check(period_type in('weekly','monthly','quarterly')),
  period_start date not null,
  period_end date not null check(period_end>=period_start),
  title text not null check(length(trim(title)) between 1 and 200),
  data jsonb not null default '{"metrics":[],"actions":[]}'::jsonb,
  version integer not null default 1 check(version>0),
  archived_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete restrict,
  updated_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ai_analysis jsonb,
  ai_version integer,
  foreign key(organization_id,department_id) references public.report_departments(organization_id,id) on delete restrict,
  unique(department_id,period_type,period_start)
);
create index periodic_reports_org_period_idx on public.periodic_reports(organization_id,period_type,period_start desc,id);
create index periodic_reports_dept_period_idx on public.periodic_reports(department_id,period_start desc);
create table momo_reports_private.ai_claims(
  report_id uuid primary key references public.periodic_reports(id) on delete restrict,
  version integer not null,actor_id uuid not null,token uuid not null,claimed_at timestamptz not null
);
alter table momo_reports_private.ai_claims enable row level security;
revoke all on momo_reports_private.ai_claims from public,anon,authenticated,service_role;

create function momo_reports_private.actor_permission(actor uuid,code text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles p
    join public.user_roles ur on ur.user_id=p.id
    join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id
    join public.role_permissions rp on rp.role_id=r.id
    where p.id=$1 and p.status='active' and rp.permission_code=$2)
$$;
create function momo_reports_private.actor_department(actor uuid,department uuid,editing boolean)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles p join public.report_departments d on d.organization_id=p.organization_id
    where p.id=$1 and p.status='active' and d.id=$2 and (not $3 or d.active)
    and (momo_reports_private.actor_permission($1,'reports.manage') or
      (momo_reports_private.actor_permission($1,'reports.view') and
       exists(select 1 from public.report_assignments a where a.department_id=d.id and a.user_id=p.id
        and a.organization_id=p.organization_id and (not $3 or a.can_edit)) and
       (not $3 or momo_reports_private.actor_permission($1,'reports.edit')))))
$$;
create function momo_reports_private.can_department(department uuid,editing boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
  select momo_reports_private.actor_department(auth.uid(),department,editing)
$$;
create function momo_reports_private.period_bounds(kind text)
returns table(starts date,ends date) language plpgsql stable set search_path='' as $$
declare today date:=(now() at time zone 'Asia/Ulaanbaatar')::date;
begin
  if kind='weekly' then starts:=date_trunc('week',today::timestamp)::date; ends:=starts+6;
  elsif kind='monthly' then starts:=date_trunc('month',today::timestamp)::date;ends:=(starts+interval '1 month - 1 day')::date;
  elsif kind='quarterly' then starts:=date_trunc('quarter',today::timestamp)::date;ends:=(starts+interval '3 months - 1 day')::date;
  else raise exception 'Unknown report period' using errcode='22023'; end if;
  return next;
end $$;
create function momo_reports_private.validate_data(value jsonb)
returns void language plpgsql immutable set search_path='' as $$
declare item jsonb;field text;number_value numeric;
begin
  if value is null or jsonb_typeof(value)<>'object' or octet_length(value::text)>200000
    or jsonb_typeof(value->'metrics') is distinct from 'array'
    or jsonb_typeof(value->'actions') is distinct from 'array'
    or jsonb_array_length(value->'metrics')>150 or jsonb_array_length(value->'actions')>100 then
    raise exception 'Invalid report data' using errcode='22023'; end if;
  for field in select unnest(array['summary','completed','issues','next_plan']) loop
    if value ? field and (jsonb_typeof(value->field) not in('string','null') or length(value->>field)>12000) then
      raise exception 'Invalid report text' using errcode='22023'; end if;
  end loop;
  for item in select jsonb_array_elements(value->'metrics') loop
    if jsonb_typeof(item)<>'object' or jsonb_typeof(item->'key') is distinct from 'string'
      or jsonb_typeof(item->'label') is distinct from 'string'
      or jsonb_typeof(item->'unit') is distinct from 'string'
      or (item ? 'scope' and jsonb_typeof(item->'scope') is distinct from 'string')
      or length(coalesce(item->>'key','')) not between 1 and 100
      or length(coalesce(item->>'label','')) not between 1 and 160
      or length(coalesce(item->>'scope',''))>120 or length(coalesce(item->>'unit','')) not between 1 and 20
      or (item ? 'aggregation' and item->>'aggregation' not in('sum','snapshot','ratio')) then
      raise exception 'Invalid report metric' using errcode='22023'; end if;
    for field in select unnest(array['actual','previous','target']) loop
      if item ? field and item->field<>'null'::jsonb then
        if jsonb_typeof(item->field)<>'number' then raise exception 'Metric requires number or null' using errcode='22023'; end if;
        number_value:=(item->>field)::numeric;
        if number_value<=-1000000000000 or number_value>=1000000000000 then raise exception 'Metric outside range' using errcode='22023'; end if;
      end if;
    end loop;
  end loop;
  for item in select jsonb_array_elements(value->'actions') loop
    if jsonb_typeof(item)<>'object' or jsonb_typeof(item->'title') is distinct from 'string'
      or (item ? 'owner' and jsonb_typeof(item->'owner') is distinct from 'string')
      or (item ? 'note' and jsonb_typeof(item->'note') is distinct from 'string')
      or length(coalesce(item->>'title','')) not between 1 and 500
      or length(coalesce(item->>'owner',''))>200 or length(coalesce(item->>'note',''))>2000
      or (item ? 'status' and item->>'status' not in('planned','in_progress','done','blocked')) then
      raise exception 'Invalid report action' using errcode='22023'; end if;
    if coalesce(item->>'due_date','')<>'' then
      if item->>'due_date' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Invalid action date' using errcode='22023'; end if;
      perform (item->>'due_date')::date;
    end if;
  end loop;
  if value ? 'exchange_rate' and value->'exchange_rate'<>'null'::jsonb then
    if jsonb_typeof(value->'exchange_rate')<>'number' or (value->>'exchange_rate')::numeric<=0 or
      (value->>'exchange_rate')::numeric>1000000 then raise exception 'Invalid exchange rate' using errcode='22023'; end if;
  end if;
end $$;

alter table public.report_departments enable row level security;
alter table public.report_assignments enable row level security;
alter table public.periodic_reports enable row level security;
revoke all on public.report_departments,public.report_assignments,public.periodic_reports from public,anon,authenticated;
grant select on public.report_departments,public.report_assignments,public.periodic_reports to authenticated;
-- Server uses only guarded service RPCs, not table DML.
revoke all on public.report_departments,public.report_assignments,public.periodic_reports from service_role;
grant select on public.report_departments,public.report_assignments,public.periodic_reports to service_role;
create policy report_departments_read on public.report_departments for select to authenticated
  using(momo_reports_private.can_department(id,false));
create policy report_assignments_read on public.report_assignments for select to authenticated
  using(organization_id=public.current_organization_id() and
    (public.has_permission('reports.manage') or (user_id=auth.uid() and public.has_permission('reports.view'))));
create policy periodic_reports_read on public.periodic_reports for select to authenticated
  using(organization_id=public.current_organization_id() and momo_reports_private.can_department(department_id,false));

create function momo_reports_private.context()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();manager boolean:=public.has_permission('reports.manage');
begin
  if org is null or not(manager or public.has_permission('reports.view')) then raise exception 'Report access denied' using errcode='42501'; end if;
  return jsonb_build_object(
    'departments',coalesce((select jsonb_agg(to_jsonb(d) order by d.name) from public.report_departments d where d.organization_id=org and momo_reports_private.can_department(d.id,false)),'[]'::jsonb),
    'assignments',coalesce((select jsonb_agg(to_jsonb(a)) from public.report_assignments a where a.organization_id=org and (manager or a.user_id=auth.uid())),'[]'::jsonb),
    'employees',case when manager then coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'first_name',p.first_name,'last_name',p.last_name,'email',p.email,'department',p.department,'status',p.status) order by p.first_name,p.id) from public.profiles p where p.organization_id=org and p.status='active'),'[]'::jsonb) else '[]'::jsonb end
  );
end $$;
create function momo_reports_private.create_department(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();result public.report_departments;
begin
  if org is null or not public.has_permission('reports.manage') then raise exception 'Report management denied' using errcode='42501'; end if;
  if jsonb_typeof(payload)<>'object' or length(trim(coalesce(payload->>'name',''))) not between 1 and 120 then raise exception 'Invalid department' using errcode='22023'; end if;
  insert into public.report_departments(organization_id,name,template_key,created_by)
    values(org,trim(payload->>'name'),payload->>'template_key',auth.uid()) returning * into result;
  return to_jsonb(result);
end $$;
create function momo_reports_private.set_assignment(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();department uuid:=(payload->>'department_id')::uuid;employee uuid:=(payload->>'user_id')::uuid;result public.report_assignments;
begin
  if org is null or not public.has_permission('reports.manage') then raise exception 'Report management denied' using errcode='42501'; end if;
  if not exists(select 1 from public.report_departments where id=department and organization_id=org and active) or
     not exists(select 1 from public.profiles where id=employee and organization_id=org and status='active') then raise exception 'Invalid department or employee' using errcode='22023'; end if;
  if coalesce((payload->>'remove')::boolean,false) then
    delete from public.report_assignments where department_id=department and user_id=employee and organization_id=org;
    return jsonb_build_object('removed',true,'department_id',department,'user_id',employee);
  end if;
  if jsonb_typeof(payload->'can_edit') is distinct from 'boolean' then raise exception 'can_edit required' using errcode='22023'; end if;
  insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by)
    values(org,department,employee,(payload->>'can_edit')::boolean,auth.uid())
    on conflict(department_id,user_id) do update set can_edit=excluded.can_edit,assigned_by=excluded.assigned_by,updated_at=now()
    returning * into result;
  return to_jsonb(result);
end $$;
create function momo_reports_private.save(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();department uuid:=(payload->>'department_id')::uuid;
  requested_id uuid:=nullif(payload->>'id','')::uuid;kind text:=payload->>'period_type';
  starts date:=(payload->>'period_start')::date;ends date:=(payload->>'period_end')::date;
  bounds record;result public.periodic_reports;expected integer:=(payload->>'expected_version')::integer;
begin
  if org is null or not momo_reports_private.can_department(department,true) then raise exception 'Report editing denied' using errcode='42501'; end if;
  select * into bounds from momo_reports_private.period_bounds(kind);
  if coalesce(payload->>'period_start','') !~ '^\d{4}-\d{2}-\d{2}$' or
     coalesce(payload->>'period_end','') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'ISO calendar dates required' using errcode='22023'; end if;
  if starts is distinct from bounds.starts or ends is distinct from bounds.ends then raise exception 'Only current calendar period is editable' using errcode='22023'; end if;
  if length(trim(coalesce(payload->>'title',''))) not between 1 and 200 then raise exception 'Report title required' using errcode='22023'; end if;
  perform momo_reports_private.validate_data(payload->'data');
  if requested_id is null then
    insert into public.periodic_reports(organization_id,department_id,period_type,period_start,period_end,title,data,created_by,updated_by)
      values(org,department,kind,starts,ends,trim(payload->>'title'),payload->'data',auth.uid(),auth.uid()) returning * into result;
  else
    select * into result from public.periodic_reports where id=requested_id and organization_id=org and department_id=department for update;
    if not found then raise exception 'Report not found' using errcode='P0002'; end if;
    if result.archived_at is not null or result.period_end<(now() at time zone 'Asia/Ulaanbaatar')::date then raise exception 'Archived report is read-only' using errcode='42501'; end if;
    if result.period_type<>kind or result.period_start<>starts or result.period_end<>ends then raise exception 'Report period cannot change' using errcode='22023'; end if;
    if expected is null or result.version<>expected then raise exception 'Report changed; reload before saving' using errcode='40001'; end if;
    update public.periodic_reports set title=trim(payload->>'title'),data=payload->'data',version=version+1,updated_by=auth.uid(),updated_at=now()
      where id=requested_id returning * into result;
  end if;
  return to_jsonb(result);
end $$;
create function momo_reports_private.rollover(kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();bounds record;dept record;created integer:=0;archived integer:=0;affected integer;
begin
  if org is null or not(public.has_permission('reports.view') or public.has_permission('reports.manage')) then raise exception 'Report access denied' using errcode='42501'; end if;
  select * into bounds from momo_reports_private.period_bounds(kind);
  -- Archiving only changes metadata, never prior input, analysis or identity.
  update public.periodic_reports r set archived_at=now()
    where r.organization_id=org and r.archived_at is null and r.period_end<(now() at time zone 'Asia/Ulaanbaatar')::date
      and momo_reports_private.can_department(r.department_id,false);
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

create function public.report_context() returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.context() $$;
create function public.report_create_department(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.create_department(payload) $$;
create function public.report_set_assignment(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.set_assignment(payload) $$;
create function public.report_save(payload jsonb) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.save(payload) $$;
create function public.report_rollover(period_kind text) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.rollover(period_kind) $$;

-- The caller JWT is validated in Edge; actor access is independently rechecked
-- here immediately before any service-only AI claim/store operation.
create function momo_reports_private.ai_report(target uuid,expected integer,actor uuid)
returns public.periodic_reports language plpgsql security definer set search_path='' as $$
declare result public.periodic_reports;
begin
  select * into result from public.periodic_reports where id=target for update;
  if not found or not momo_reports_private.actor_department(actor,result.department_id,true) then raise exception 'Report editing denied' using errcode='42501'; end if;
  if result.archived_at is not null or result.period_end<(now() at time zone 'Asia/Ulaanbaatar')::date then raise exception 'Archived report is read-only' using errcode='42501'; end if;
  if expected is null or result.version<>expected then raise exception 'Report changed' using errcode='40001'; end if;
  return result;
end $$;
create function momo_reports_private.claim_ai(target uuid,expected integer,actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.periodic_reports; claim momo_reports_private.ai_claims; next_token uuid:=gen_random_uuid();
begin
  result:=momo_reports_private.ai_report(target,expected,actor);
  if result.ai_version=result.version and result.ai_analysis is not null then
    return jsonb_build_object('claimed',false,'cached',true,'report',to_jsonb(result));end if;
  select * into claim from momo_reports_private.ai_claims where report_id=target;
  if found and claim.version=result.version and claim.claimed_at>now()-interval '90 seconds' then
    return jsonb_build_object('claimed',false,'cached',false);end if;
  insert into momo_reports_private.ai_claims(report_id,version,actor_id,token,claimed_at)
    values(target,result.version,actor,next_token,now()) on conflict(report_id)
    do update set version=excluded.version,actor_id=excluded.actor_id,token=excluded.token,claimed_at=excluded.claimed_at;
  return jsonb_build_object('claimed',true,'claim_token',next_token,'report',to_jsonb(result));
end $$;
create function momo_reports_private.release_ai(target uuid,expected integer,actor uuid,claim_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.periodic_reports;
begin
  result:=momo_reports_private.ai_report(target,expected,actor);
  delete from momo_reports_private.ai_claims c where c.report_id=target and c.version=expected and c.actor_id=actor and c.token=claim_token;
  return jsonb_build_object('released',found);
end $$;
create function momo_reports_private.store_ai(target uuid,expected integer,actor uuid,analysis jsonb,claim_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.periodic_reports;
begin
  result:=momo_reports_private.ai_report(target,expected,actor);
  if not exists(select 1 from momo_reports_private.ai_claims c where c.report_id=target and c.version=expected and c.actor_id=actor and c.token=claim_token) then raise exception 'AI claim changed' using errcode='40001';end if;
  if analysis is null or jsonb_typeof(analysis)<>'object' or octet_length(analysis::text)>60000 then raise exception 'Invalid AI result' using errcode='22023';end if;
  update public.periodic_reports set ai_analysis=analysis,ai_version=version where id=target returning * into result;
  delete from momo_reports_private.ai_claims where report_id=target;
  return to_jsonb(result);
end $$;
create function public.report_claim_ai(report_id uuid,expected_version integer,actor_id uuid) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.claim_ai(report_id,expected_version,actor_id) $$;
create function public.report_release_ai(report_id uuid,expected_version integer,actor_id uuid,claim_token uuid) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.release_ai(report_id,expected_version,actor_id,claim_token) $$;
create function public.report_store_ai(report_id uuid,expected_version integer,actor_id uuid,analysis jsonb,claim_token uuid) returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.store_ai(report_id,expected_version,actor_id,analysis,claim_token) $$;

revoke all on all functions in schema momo_reports_private from public,anon,authenticated,service_role;
grant execute on function momo_reports_private.can_department(uuid,boolean),momo_reports_private.context(),momo_reports_private.create_department(jsonb),momo_reports_private.set_assignment(jsonb),momo_reports_private.save(jsonb),momo_reports_private.rollover(text) to authenticated;
grant execute on function momo_reports_private.claim_ai(uuid,integer,uuid),momo_reports_private.release_ai(uuid,integer,uuid,uuid),momo_reports_private.store_ai(uuid,integer,uuid,jsonb,uuid) to service_role;
revoke all on function public.report_context(),public.report_create_department(jsonb),public.report_set_assignment(jsonb),public.report_save(jsonb),public.report_rollover(text) from public,anon,authenticated,service_role;
grant execute on function public.report_context(),public.report_create_department(jsonb),public.report_set_assignment(jsonb),public.report_save(jsonb),public.report_rollover(text) to authenticated;
revoke all on function public.report_claim_ai(uuid,integer,uuid),public.report_release_ai(uuid,integer,uuid,uuid),public.report_store_ai(uuid,integer,uuid,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.report_claim_ai(uuid,integer,uuid),public.report_release_ai(uuid,integer,uuid,uuid),public.report_store_ai(uuid,integer,uuid,jsonb,uuid) to service_role;
