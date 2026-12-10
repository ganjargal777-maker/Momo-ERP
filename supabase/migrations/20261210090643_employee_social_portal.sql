-- Internal employee Social portal. Additive: existing ERP roles, business rows,
-- Messenger access and Auth assignments are not changed. Payroll publication
-- delivers a private payslip inside this portal; it sends no email/SMS/payment.
create schema momo_employee_private;
revoke all on schema momo_employee_private from public,anon,authenticated,service_role;
grant usage on schema momo_employee_private to authenticated;

create table momo_employee_private.memberships(
  user_id uuid primary key references public.profiles(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  role_code text not null check(role_code in('employee','finance','department_head','manager','director','developer')),
  department_name text not null default '' check(length(department_name)<=120 and department_name=trim(department_name)),
  assigned_by uuid not null references public.profiles(id) on delete restrict,
  updated_at timestamptz not null default now(),
  check(role_code not in('department_head','manager') or department_name<>'')
);
create index employee_members_org_idx on momo_employee_private.memberships(organization_id,user_id);
create table momo_employee_private.records(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  kind text not null check(kind in('post','task','event','leave','schedule','payroll')),
  subject_id uuid references public.profiles(id) on delete restrict,
  data jsonb not null check(jsonb_typeof(data)='object' and octet_length(data::text)<=30000),
  version integer not null default 1 check(version>0),
  created_by uuid not null references public.profiles(id) on delete restrict,
  updated_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check((kind in('post','event') and subject_id is null) or (kind not in('post','event') and subject_id is not null))
);
create index employee_records_org_kind_idx on momo_employee_private.records(organization_id,kind,updated_at desc,id);
create index employee_records_subject_idx on momo_employee_private.records(subject_id,kind,updated_at desc);
create unique index employee_payroll_period_idx on momo_employee_private.records(subject_id,(data->>'period')) where kind='payroll';
create unique index employee_schedule_day_idx on momo_employee_private.records(subject_id,(data->>'work_date')) where kind='schedule';
create table momo_employee_private.audit(
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  actor_id uuid not null references public.profiles(id) on delete restrict,
  action text not null,kind text not null,record_id uuid,details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table momo_employee_private.memberships enable row level security;
alter table momo_employee_private.records enable row level security;
alter table momo_employee_private.audit enable row level security;
revoke all on all tables in schema momo_employee_private from public,anon,authenticated,service_role;
revoke all on all sequences in schema momo_employee_private from public,anon,authenticated,service_role;

-- The guarded private routines are the sole data boundary. No Data API role has
-- direct SELECT/DML, including developers. No authorization uses user_metadata.
create function momo_employee_private.member(target uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',p.id,'organization_id',p.organization_id,
    'name',coalesce(nullif(trim(concat_ws(' ',p.last_name,p.first_name)),''),'Ажилтан'),
    'position',coalesce(p.position,''),'department',coalesce(m.department_name,trim(p.department),''),
    'role',coalesce(m.role_code,case when exists(
      select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id
      join public.role_permissions rp on rp.role_id=r.id
      where ur.user_id=p.id and r.organization_id=p.organization_id and r.is_system
        and r.name='Admin' and rp.permission_code='users.manage') then 'developer' else 'employee' end))
  from public.profiles p left join momo_employee_private.memberships m
    on m.user_id=p.id and m.organization_id=p.organization_id
  where p.id=$1 and p.status='active' and p.organization_id is not null
    -- An existing external App Review login is not an employee. Preserve its
    -- Messenger review grant, while excluding it from internal Social even if
    -- another role or a Social membership is accidentally added later.
    and not exists(select 1 from public.user_roles external_ur
      join public.roles external_role on external_role.id=external_ur.role_id
      where external_ur.user_id=p.id and external_role.organization_id=p.organization_id
        and external_role.name='Meta App Reviewer')
$$;
create function momo_employee_private.actor()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  a:=momo_employee_private.member(auth.uid());
  if a is null then raise exception 'Active employee required' using errcode='42501';end if;
  return a;
end $$;
create function momo_employee_private.capabilities(role_code text)
returns jsonb language sql immutable set search_path='' as $$
  select to_jsonb(array['social.posts.write','social.events.write','social.leave.request']::text[] ||
    case $1 when 'finance' then array['social.payroll.prepare','social.payroll.publish']
    when 'department_head' then array['social.tasks.assign','social.attendance.manage','social.leave.approve']
    when 'manager' then array['social.tasks.assign','social.tasks.assign_heads','social.attendance.manage','social.leave.approve']
    when 'director' then array['social.tasks.assign','social.tasks.assign_heads','social.attendance.manage','social.leave.approve','social.payroll.prepare','social.payroll.publish','social.roles.manage','social.technical.manage']
    when 'developer' then array['social.roles.manage','social.technical.manage']
    else array[]::text[] end)
$$;
create function momo_employee_private.same_department(a jsonb,b jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(a->>'department','')<>'' and a->>'department'=b->>'department'
$$;
create function momo_employee_private.can_manage_subject(a jsonb,b jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(a->>'organization_id'=b->>'organization_id' and
    (a->>'role'='director' or (momo_employee_private.same_department(a,b) and
      ((a->>'role'='department_head' and b->>'role' in('employee','finance','developer')) or
       (a->>'role'='manager' and b->>'role' in('employee','finance','developer','department_head'))))),false)
$$;
create function momo_employee_private.can_assign(a jsonb,b jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(a->>'organization_id'=b->>'organization_id' and
    (a->>'id'=b->>'id' or momo_employee_private.can_manage_subject(a,b) or
     (a->>'role'='manager' and b->>'role'='department_head')),false)
$$;
create function momo_employee_private.visible(a jsonb,r momo_employee_private.records)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare b jsonb;
begin
  if (a->>'organization_id')::uuid<>r.organization_id then return false;end if;
  if r.kind in('post','event') then return true;end if;
  if r.kind='payroll' then return a->>'role' in('finance','director') or
    ((a->>'id')::uuid=r.subject_id and r.data->>'status'='published');end if;
  if (a->>'id')::uuid=r.subject_id then return true;end if;
  if r.kind='task' and (a->>'id')::uuid=r.created_by then return true;end if;
  b:=momo_employee_private.member(r.subject_id);
  if r.kind='task' then return momo_employee_private.can_assign(a,b);end if;
  return momo_employee_private.can_manage_subject(a,b);
end $$;
create function momo_employee_private.export_record(r momo_employee_private.records)
returns jsonb language sql immutable set search_path='' as $$
  select r.data || jsonb_build_object('id',r.id,'version',r.version,'created_by',r.created_by,
    'created_at',r.created_at,'updated_at',r.updated_at)
$$;
create function momo_employee_private.context()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();members jsonb;
begin
  select coalesce(jsonb_agg(m-'organization_id' order by m->>'name',m->>'id'),'[]'::jsonb) into members
  from (select momo_employee_private.member(p.id) m from public.profiles p
    where p.organization_id=(a->>'organization_id')::uuid and p.status='active' order by p.id limit 1000) q
  where m is not null;
  return jsonb_build_object('actor',a-'organization_id','capabilities',momo_employee_private.capabilities(a->>'role'),
    'roles',jsonb_build_array(jsonb_build_object('code','employee','label','Ажилтан'),
      jsonb_build_object('code','finance','label','Санхүүгийн ажилтан'),jsonb_build_object('code','department_head','label','Албаны ахлах'),
      jsonb_build_object('code','manager','label','Менежер'),jsonb_build_object('code','director','label','Захирал'),
      jsonb_build_object('code','developer','label','Хөгжүүлэгч')),'members',members);
end $$;
create function momo_employee_private.list(record_kind text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();result jsonb;
begin
  if record_kind not in('post','task','event','leave','schedule','payroll') or record_kind is null then
    raise exception 'Invalid record kind' using errcode='22023';end if;
  select coalesce(jsonb_agg(momo_employee_private.export_record(q) order by q.updated_at desc,q.id),'[]'::jsonb) into result
  from (select r.* from momo_employee_private.records r where r.organization_id=(a->>'organization_id')::uuid
    and r.kind=record_kind and momo_employee_private.visible(a,r) order by r.updated_at desc,r.id limit 200) q;
  return result;
end $$;

create function momo_employee_private.save(record_kind text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();b jsonb;old momo_employee_private.records;fresh momo_employee_private.records;
  body jsonb;allowed text[];target uuid;record_id uuid;actor_id uuid:=(a->>'id')::uuid;org uuid:=(a->>'organization_id')::uuid;
  creating boolean;field text;role_code text:=a->>'role';base numeric;adds numeric;deducts numeric;start_stamp timestamptz;end_stamp timestamptz;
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
    a:=momo_employee_private.actor();role_code:=a->>'role';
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
    if not creating and old.created_by<>actor_id and role_code<>'director' then raise exception 'Only author may edit' using errcode='42501';end if;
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
        if not momo_employee_private.can_assign(a,b) then raise exception 'Task assignment forbidden' using errcode='42501';end if;
      elsif old.created_by=actor_id then
        if not momo_employee_private.can_assign(a,b) or not momo_employee_private.can_assign(a,momo_employee_private.member(old.subject_id)) then raise exception 'Task assignment forbidden' using errcode='42501';end if;
      elsif role_code='director' then null;
      elsif old.subject_id=actor_id and target=actor_id and (body-'status')=(old.data-'status') then null;
      else raise exception 'Only assigned employee may update task status' using errcode='42501';end if;
    elsif record_kind='leave' then
      body:=jsonb_build_object('status','pending')||body;
      if jsonb_typeof(body->'status') is distinct from 'string' or body->>'status' not in('pending','approved','rejected','cancelled') then raise exception 'Invalid leave status' using errcode='22023';end if;
      if jsonb_typeof(body->'starts_on') is distinct from 'string' or jsonb_typeof(body->'ends_on') is distinct from 'string' or
        body->>'starts_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or body->>'ends_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or
        (body->>'starts_on')::date>(body->>'ends_on')::date or (body->>'ends_on')::date-(body->>'starts_on')::date>366 or
        (body->>'starts_on')::date::text<>body->>'starts_on' or (body->>'ends_on')::date::text<>body->>'ends_on' then raise exception 'Invalid leave dates' using errcode='22023';end if;
      if length(trim(body->>'reason'))=0 then raise exception 'Leave reason required' using errcode='22023';end if;
      if creating then
        if target<>actor_id or body->>'status'<>'pending' then raise exception 'Employees request own leave' using errcode='42501';end if;
      elsif old.subject_id=actor_id and target=actor_id and old.data->>'status'='pending' and body->>'status' in('pending','cancelled') then null;
      elsif target=old.subject_id and target<>actor_id and old.data->>'status'='pending' and body->>'status' in('approved','rejected')
        and (body-'status')=(old.data-'status') and momo_employee_private.can_manage_subject(a,b) then
        body:=body||jsonb_build_object('decided_by',actor_id,'decided_at',now());
      else raise exception 'Leave approval forbidden' using errcode='42501';end if;
    elsif record_kind='schedule' then
      if role_code not in('department_head','manager','director') or (target<>actor_id and not momo_employee_private.can_manage_subject(a,b)) or
        (not creating and old.subject_id<>target) then raise exception 'Schedule management forbidden' using errcode='42501';end if;
      if jsonb_typeof(body->'work_date') is distinct from 'string' or body->>'work_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (body->>'work_date')::date::text<>body->>'work_date' then raise exception 'Invalid work date' using errcode='22023';end if;
      if jsonb_typeof(body->'starts_at') is distinct from 'string' or jsonb_typeof(body->'ends_at') is distinct from 'string' then raise exception 'Schedule times required' using errcode='22023';end if;
      start_stamp:=(body->>'starts_at')::timestamptz;end_stamp:=(body->>'ends_at')::timestamptz;
      if not isfinite(start_stamp) or not isfinite(end_stamp) or end_stamp<=start_stamp or end_stamp-start_stamp>interval '24 hours' or
        (start_stamp at time zone 'Asia/Ulaanbaatar')::date<>(body->>'work_date')::date then raise exception 'Invalid schedule time range' using errcode='22023';end if;
      body:=body||jsonb_build_object('starts_at',start_stamp,'ends_at',end_stamp);
    elsif record_kind='payroll' then
      if role_code not in('finance','director') then raise exception 'Payroll preparation forbidden' using errcode='42501';end if;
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

create function momo_employee_private.assign_role(target_user_id uuid,role_code text,department_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();b jsonb;org uuid:=(a->>'organization_id')::uuid;previous text;dept text:=trim(coalesce(department_name,''));
begin
  if a->>'role' not in('developer','director') then raise exception 'Role management forbidden' using errcode='42501';end if;
  if role_code not in('employee','finance','department_head','manager','director','developer') or role_code is null or length(dept)>120 or
    (role_code in('department_head','manager') and dept='') then raise exception 'Invalid role or department' using errcode='22023';end if;
  if target_user_id=auth.uid() then raise exception 'Self role changes forbidden' using errcode='42501';end if;
  -- Lock before reading either authority or target membership. Concurrent role
  -- changes must decide against the current post-lock membership, not a stale
  -- pre-lock target role or a permission held before a queued change completed.
  perform pg_advisory_xact_lock(hashtextextended(org::text,110));
  a:=momo_employee_private.actor();
  if a->>'role' not in('developer','director') or (a->>'organization_id')::uuid<>org then
    raise exception 'Role management forbidden' using errcode='42501';end if;
  b:=momo_employee_private.member(target_user_id);
  if b is null or (b->>'organization_id')::uuid<>org then raise exception 'Active organization employee required' using errcode='22023';end if;
  -- Preserve the last explicitly assigned active director.
  previous:=b->>'role';
  if previous='director' and role_code<>'director' and not exists(select 1 from momo_employee_private.memberships m
      join public.profiles p on p.id=m.user_id and p.status='active' and p.organization_id=m.organization_id
      where m.organization_id=org and m.role_code='director' and m.user_id<>target_user_id) then
    raise exception 'Cannot remove the last director' using errcode='42501';end if;
  insert into momo_employee_private.memberships(user_id,organization_id,role_code,department_name,assigned_by)
    values(target_user_id,org,role_code,dept,auth.uid()) on conflict(user_id) do update set organization_id=excluded.organization_id,
      role_code=excluded.role_code,department_name=excluded.department_name,assigned_by=excluded.assigned_by,updated_at=now();
  insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
    values(org,auth.uid(),'role_assigned','membership',target_user_id,jsonb_build_object('previous_role',previous,'role',role_code));
  return momo_employee_private.context();
end $$;

revoke all on all functions in schema momo_employee_private from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.context(),momo_employee_private.list(text),momo_employee_private.save(text,jsonb),momo_employee_private.assign_role(uuid,text,text) to authenticated;
create function public.employee_social_context() returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.context()$$;
create function public.employee_social_list(kind text) returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.list(kind)$$;
create function public.employee_social_save(kind text,payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.save(kind,payload)$$;
create function public.employee_social_assign_role(target_user_id uuid,role_code text,department_name text) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.assign_role(target_user_id,role_code,department_name)$$;
revoke all on function public.employee_social_context(),public.employee_social_list(text),public.employee_social_save(text,jsonb),public.employee_social_assign_role(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.employee_social_context(),public.employee_social_list(text),public.employee_social_save(text,jsonb),public.employee_social_assign_role(uuid,text,text) to authenticated;
