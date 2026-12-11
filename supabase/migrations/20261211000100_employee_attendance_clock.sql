-- Actual attendance is separate from planned schedules and payroll. Only the
-- employee can start/stop their own interval, using server time. No correction,
-- location, wage, break, overtime or automatic closing policy is introduced.
insert into public.permissions(code,module,description) values
 ('social.attendance.clock','employee_attendance','Өөрийн ирсэн, гарсан цаг бүртгэх'),
 ('social.attendance.actual.read','employee_attendance','Бодит ирцийн бүртгэл харах');
alter table public.role_permission_scopes add constraint attendance_clock_scope_own
 check(permission_code<>'social.attendance.clock' or scope='own');

create or replace function momo_employee_private.base_codes() returns text[] language sql immutable set search_path='' as $$
 select array['social.posts.read','social.posts.write','social.tasks.read','social.tasks.create','social.tasks.update',
 'social.directory.read','social.events.read','social.events.write','social.leave.read','social.leave.request','social.attendance.read','social.payroll.read',
 'social.attendance.clock','social.attendance.actual.read']::text[]
$$;
-- Fail closed if the reviewed predecessor changed. Preserve Owner checks and
-- all existing preset/custom role behavior, adding only the new action rules.
do $patch$ declare definition text;needle text;begin
 definition:=pg_get_functiondef('momo_employee_private.seed_presets(uuid)'::regprocedure);
 needle:='scope_value:=case when left(code,7)<>''social.'' or preset=''director'' then ''organization''';
 if position(needle in definition)=0 then raise exception 'Attendance preset predecessor requires review';end if;
 definition:=replace(definition,needle,'scope_value:=case when code=''social.attendance.clock'' then ''own'' when left(code,7)<>''social.'' or preset=''director'' then ''organization''');
 needle:='''social.attendance.read'',''social.attendance.manage''';
 if position(needle in definition)=0 then raise exception 'Attendance preset scopes require review';end if;
 definition:=replace(definition,needle,'''social.attendance.read'',''social.attendance.actual.read'',''social.attendance.manage''');execute definition;
 definition:=pg_get_functiondef('momo_employee_private.settings_context()'::regprocedure);
 needle:='case when left(p.code,7)=''social.'' then jsonb_build_array(''own'',''department'',''organization'')';
 if position(needle in definition)=0 then raise exception 'Attendance Settings predecessor requires review';end if;
 definition:=replace(definition,needle,'case when p.code=''social.attendance.clock'' then jsonb_build_array(''own'') when left(p.code,7)=''social.'' then jsonb_build_array(''own'',''department'',''organization'')');execute definition;
 definition:=pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure);
 needle:='(left(code,7)<>''social.'' and scopes->>code<>''organization'')';
 if position(needle in definition)=0 then raise exception 'Attendance role scope predecessor requires review';end if;
 definition:=replace(definition,needle,'(left(code,7)<>''social.'' and scopes->>code<>''organization'') or (code=''social.attendance.clock'' and scopes->>code<>''own'')');execute definition;
end $patch$;
-- Existing custom roles are not modified. Legacy system Manager gets only own
-- attendance; supervisory scopes come from the explicit system preset IDs.
insert into public.role_permissions(role_id,permission_code)
 select r.id,c.code from public.roles r cross join (values('social.attendance.clock'),('social.attendance.actual.read')) c(code)
 where r.is_system and r.name<>'Meta App Reviewer';
insert into public.role_permission_scopes(role_id,permission_code,scope)
 select r.id,c.code,case when c.code='social.attendance.clock' then 'own'
  when r.preset_key='director' then 'organization' when r.preset_key in('department_head','manager') then 'department' else 'own' end
 from public.roles r cross join (values('social.attendance.clock'),('social.attendance.actual.read')) c(code)
 where r.is_system and r.name<>'Meta App Reviewer';

create table momo_employee_private.attendance_sessions(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 user_id uuid not null references public.profiles(id) on delete restrict,
 subject_name text not null check(length(subject_name) between 1 and 400),
 subject_department text not null check(length(subject_department)<=1000),
 started_at timestamptz not null check(isfinite(started_at)),
 ended_at timestamptz check(ended_at is null or (isfinite(ended_at) and ended_at>=started_at)),
 version integer not null default 1,
 check((ended_at is null and version=1) or (ended_at is not null and version=2))
);
create unique index attendance_one_open_employee_idx on momo_employee_private.attendance_sessions(organization_id,user_id) where ended_at is null;
create index attendance_org_started_idx on momo_employee_private.attendance_sessions(organization_id,started_at desc,id desc);
create index attendance_user_started_idx on momo_employee_private.attendance_sessions(user_id,started_at desc,id desc);
create table momo_employee_private.attendance_requests(
 organization_id uuid not null references public.organizations(id) on delete restrict,
 user_id uuid not null references public.profiles(id) on delete restrict,
 request_id uuid not null,
 action text not null check(action in('clock_in','clock_out')),
 requested_session_id uuid,
 session_id uuid not null references momo_employee_private.attendance_sessions(id) on delete restrict,
 outcome text not null check(outcome in('started','already_open','stopped','already_closed')),
 created_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,user_id,request_id),
 check((action='clock_in' and requested_session_id is null and outcome in('started','already_open'))
  or (action='clock_out' and requested_session_id is not null and requested_session_id=session_id and outcome in('stopped','already_closed')))
);
alter table momo_employee_private.attendance_sessions enable row level security;
alter table momo_employee_private.attendance_requests enable row level security;
revoke all on momo_employee_private.attendance_sessions,momo_employee_private.attendance_requests from public,anon,authenticated,service_role;

-- New attendance RPCs require a live Auth session as well as the existing
-- active internal employee/tenant guard. Never trust editable user metadata.
create function momo_employee_private.attendance_actor() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb;claims jsonb;sid uuid;begin
 a:=momo_employee_private.actor();claims:=auth.jwt();
 if jsonb_typeof(claims->'session_id') is distinct from 'string' or
  (claims->>'session_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or
  jsonb_typeof(claims->'exp') is distinct from 'number' then raise exception 'Live employee session required' using errcode='42501';end if;
 sid:=(claims->>'session_id')::uuid;
 if (claims->>'exp')::numeric<=extract(epoch from clock_timestamp()) or not exists(
   select 1 from auth.sessions s join auth.users u on u.id=s.user_id
   where s.id=sid and s.user_id=auth.uid() and (s.not_after is null or s.not_after>clock_timestamp())
    and u.deleted_at is null and (u.banned_until is null or u.banned_until<=clock_timestamp())) then
  raise exception 'Live employee session required' using errcode='42501';end if;
 return a;
end $$;
create function momo_employee_private.attendance_lock_actor() returns jsonb language plpgsql security definer set search_path='' as $$
declare sid uuid;begin
 -- Caller already owns the shared organization and employee locks. This order
 -- also avoids taking child row locks before a concurrent Auth user deletion.
 perform 1 from auth.users where id=auth.uid() for share;
 perform 1 from public.profiles where id=auth.uid() for share;
 sid:=(auth.jwt()->>'session_id')::uuid;
 perform 1 from auth.sessions where id=sid and user_id=auth.uid() for share;
 return momo_employee_private.attendance_actor();
end $$;
create function momo_employee_private.attendance_export(r momo_employee_private.attendance_sessions,server_now timestamptz)
 returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',r.id,'user_id',r.user_id,'subject_name',r.subject_name,'subject_department',r.subject_department,
  'started_at',r.started_at,'ended_at',r.ended_at,'status',case when r.ended_at is null then 'open' else 'closed' end,'version',r.version,
  'elapsed_seconds',greatest(0,floor(extract(epoch from(coalesce(r.ended_at,server_now)-r.started_at))))::bigint)
$$;
create function momo_employee_private.attendance_state() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.attendance_actor();r momo_employee_private.attendance_sessions;stamp timestamptz:=clock_timestamp();begin
 if not momo_employee_private.has(a,'social.attendance.clock') and not momo_employee_private.has(a,'social.attendance.actual.read') then raise exception 'Attendance access denied' using errcode='42501';end if;
 select * into r from momo_employee_private.attendance_sessions where organization_id=(a->>'organization_id')::uuid and user_id=auth.uid() and ended_at is null;
 return jsonb_build_object('server_now',stamp,'current_session',case when r.id is null then null else momo_employee_private.attendance_export(r,stamp) end);
end $$;
create function momo_employee_private.attendance_clock(action_value text,request_value uuid,session_value uuid)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.attendance_actor();org uuid:=(a->>'organization_id')::uuid;
 r momo_employee_private.attendance_sessions;receipt momo_employee_private.attendance_requests;stamp timestamptz;outcome_value text;begin
 if request_value is null or action_value is null or action_value not in('clock_in','clock_out') or (action_value='clock_out' and session_value is null) or
  (action_value='clock_in' and session_value is not null) then raise exception 'Invalid attendance request' using errcode='22023';end if;
 perform pg_advisory_xact_lock_shared(hashtextextended(org::text,110));
 perform pg_advisory_xact_lock(hashtextextended(org::text||':'||auth.uid()::text,111));
 a:=momo_employee_private.attendance_lock_actor();
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.has(a,'social.attendance.clock') then raise exception 'Attendance clock permission denied' using errcode='42501';end if;
 select * into receipt from momo_employee_private.attendance_requests where organization_id=org and user_id=auth.uid() and request_id=request_value;
 if found then
  if receipt.action<>action_value or receipt.requested_session_id is distinct from session_value then raise exception 'Attendance request key reused' using errcode='22023';end if;
  select * into r from momo_employee_private.attendance_sessions where id=receipt.session_id and organization_id=org and user_id=auth.uid();
  stamp:=clock_timestamp();
  return jsonb_build_object('session',momo_employee_private.attendance_export(r,stamp),'server_now',stamp,'replayed',true,'outcome',receipt.outcome);
 end if;
 if action_value='clock_in' then
  select * into r from momo_employee_private.attendance_sessions where organization_id=org and user_id=auth.uid() and ended_at is null for update;
 else
  select * into r from momo_employee_private.attendance_sessions where id=session_value and organization_id=org and user_id=auth.uid() for update;
  if not found then raise exception 'Own attendance session required' using errcode='42501';end if;
 end if;
 a:=momo_employee_private.attendance_lock_actor();
 if (a->>'organization_id')::uuid<>org or not momo_employee_private.has(a,'social.attendance.clock') then raise exception 'Attendance clock permission revoked' using errcode='42501';end if;
 stamp:=clock_timestamp();
 if action_value='clock_in' then
  if r.id is null then
   insert into momo_employee_private.attendance_sessions(organization_id,user_id,subject_name,subject_department,started_at)
    values(org,auth.uid(),a->>'name',a->>'department',stamp) returning * into r;outcome_value:='started';
  else outcome_value:='already_open';end if;
 elsif r.ended_at is null then
  if stamp<r.started_at then raise exception 'Server clock precedes attendance start; retry later' using errcode='40001';end if;
  update momo_employee_private.attendance_sessions set ended_at=stamp,version=2 where id=r.id returning * into r;outcome_value:='stopped';
 else outcome_value:='already_closed';end if;
 insert into momo_employee_private.attendance_requests(organization_id,user_id,request_id,action,requested_session_id,session_id,outcome)
  values(org,auth.uid(),request_value,action_value,session_value,r.id,outcome_value);
 if outcome_value in('started','stopped') then
  insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
   values(org,auth.uid(),action_value,'attendance',r.id,jsonb_build_object('request_id',request_value));
 end if;
 return jsonb_build_object('session',momo_employee_private.attendance_export(r,stamp),'server_now',stamp,'replayed',false,'outcome',outcome_value);
end $$;

create function momo_employee_private.attendance_list(from_date date,to_date date,cursor_value jsonb,page_size integer)
 returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.attendance_actor();stamp timestamptz:=clock_timestamp();start_bound timestamptz;end_bound timestamptz;
 cursor_stamp timestamptz;cursor_id uuid;rows_json jsonb;has_more boolean;last_cursor jsonb;begin
 if not momo_employee_private.has(a,'social.attendance.actual.read') then raise exception 'Actual attendance read permission denied' using errcode='42501';end if;
 if from_date is null or to_date is null or not isfinite(from_date) or not isfinite(to_date) or to_date<from_date or to_date-from_date>30 or
  page_size is null or page_size not between 1 and 200 then raise exception 'Attendance date range or page size invalid' using errcode='22023';end if;
 if cursor_value is not null then
  if jsonb_typeof(cursor_value)<>'object' or (select count(*) from jsonb_object_keys(cursor_value))<>2 or jsonb_typeof(cursor_value->'started_at') is distinct from 'string' or
   jsonb_typeof(cursor_value->'id') is distinct from 'string' or (cursor_value->>'started_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?([+]00:00|Z)$' then raise exception 'Invalid attendance cursor' using errcode='22023';end if;
  cursor_stamp:=(cursor_value->>'started_at')::timestamptz;cursor_id:=(cursor_value->>'id')::uuid;
  if not isfinite(cursor_stamp) then raise exception 'Invalid attendance cursor' using errcode='22023';end if;
 end if;
 start_bound:=from_date::timestamp at time zone 'Asia/Ulaanbaatar';end_bound:=(to_date+1)::timestamp at time zone 'Asia/Ulaanbaatar';
 with scoped as(
  select r.* from momo_employee_private.attendance_sessions r where r.organization_id=(a->>'organization_id')::uuid and r.started_at>=start_bound and r.started_at<end_bound
   and (cursor_value is null or (r.started_at,r.id)<(cursor_stamp,cursor_id))
   and momo_employee_private.in_scope(a,jsonb_build_object('id',r.user_id,'organization_id',r.organization_id,'department',r.subject_department),'social.attendance.actual.read')
  order by r.started_at desc,r.id desc limit page_size+1
 ),page as(select * from scoped order by started_at desc,id desc limit page_size)
 select coalesce((select jsonb_agg(momo_employee_private.attendance_export(p::momo_employee_private.attendance_sessions,stamp) order by p.started_at desc,p.id desc) from page p),'[]'::jsonb),
  (select count(*)>page_size from scoped),
  (select jsonb_build_object('started_at',to_char(p.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'id',p.id) from page p order by p.started_at,p.id limit 1)
 into rows_json,has_more,last_cursor;
 return jsonb_build_object('items',rows_json,'next_cursor',case when has_more then last_cursor else null end,'server_now',stamp);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid attendance field format' using errcode='22023';
end $$;

create function public.employee_attendance_state() returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.attendance_state()$$;
create function public.employee_attendance_clock_in(request_id uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.attendance_clock('clock_in',request_id,null)$$;
create function public.employee_attendance_clock_out(session_id uuid,request_id uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.attendance_clock('clock_out',request_id,session_id)$$;
create function public.employee_attendance_list(from_date date,to_date date,cursor jsonb default null,page_size integer default 25) returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.attendance_list(from_date,to_date,cursor,page_size)$$;
revoke all on function momo_employee_private.attendance_actor(),momo_employee_private.attendance_lock_actor(),momo_employee_private.attendance_export(momo_employee_private.attendance_sessions,timestamptz),momo_employee_private.attendance_state(),momo_employee_private.attendance_clock(text,uuid,uuid),momo_employee_private.attendance_list(date,date,jsonb,integer) from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.attendance_state(),momo_employee_private.attendance_clock(text,uuid,uuid),momo_employee_private.attendance_list(date,date,jsonb,integer) to authenticated;
revoke all on function public.employee_attendance_state(),public.employee_attendance_clock_in(uuid),public.employee_attendance_clock_out(uuid,uuid),public.employee_attendance_list(date,date,jsonb,integer) from public,anon,authenticated,service_role;
grant execute on function public.employee_attendance_state(),public.employee_attendance_clock_in(uuid),public.employee_attendance_clock_out(uuid,uuid),public.employee_attendance_list(date,date,jsonb,integer) to authenticated;
