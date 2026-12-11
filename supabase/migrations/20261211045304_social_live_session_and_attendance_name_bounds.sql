-- Reuse the clock's existing live Auth contract for every guarded Social and
-- Settings entry point. This helper does not call actor(), avoiding recursion.
-- No profile, role, grant, assignment, payroll or attendance row is rewritten.
create function momo_employee_private.require_live_session() returns boolean
language plpgsql stable security definer set search_path='' as $$
declare claims jsonb;sid uuid;begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='42501';end if;
 claims:=auth.jwt();
 if jsonb_typeof(claims->'session_id') is distinct from 'string' or
  (claims->>'session_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or
  jsonb_typeof(claims->'exp') is distinct from 'number' then raise exception 'Live employee session required' using errcode='42501';end if;
 sid:=(claims->>'session_id')::uuid;
 if (claims->>'exp')::numeric<=extract(epoch from clock_timestamp()) or not exists(
  select 1 from auth.sessions s join auth.users u on u.id=s.user_id
  where s.id=sid and s.user_id=auth.uid() and (s.not_after is null or s.not_after>clock_timestamp())
   and u.deleted_at is null and (u.banned_until is null or u.banned_until<=clock_timestamp())) then
  raise exception 'Live employee session required' using errcode='42501';end if;
 return true;
end $$;
revoke all on function momo_employee_private.require_live_session() from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.require_live_session() to authenticated;

-- Auth bootstrap and Settings also use direct table reads. A restrictive gate
-- is ANDed with the existing policies; it neither broadens row visibility nor
-- changes existing grants. The helper reads Auth only, avoiding RLS recursion.
do $policies$ declare target text;begin
 foreach target in array array['organizations','profiles','permissions','roles','role_permissions','user_roles','role_permission_scopes'] loop
  if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=target and c.relrowsecurity) then
   raise exception 'Auth bootstrap table must already have RLS enabled';end if;
  execute format('create policy employee_live_session_required on public.%I as restrictive for all to authenticated using ((select momo_employee_private.require_live_session())) with check ((select momo_employee_private.require_live_session()))',target);
 end loop;
end $policies$;

create or replace function momo_employee_private.actor() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a jsonb;s jsonb;begin
 perform momo_employee_private.require_live_session();
 a:=momo_employee_private.member(auth.uid());if a is null then raise exception 'Active internal employee required' using errcode='42501';end if;
 s:=momo_employee_private.permission_scopes(auth.uid());
 return a||jsonb_build_object('scopes',s,'capabilities',(select coalesce(jsonb_agg(k order by k),'[]'::jsonb) from jsonb_object_keys(s) k));
end $$;
create or replace function momo_employee_private.attendance_actor() returns jsonb
language sql stable security definer set search_path='' as $$select momo_employee_private.actor()$$;

-- Settings already accepts500 characters per name component. The captured
-- full name can therefore contain1001 characters including its separator.
-- Widen the existing check without truncation or mutation of historical rows.
alter table momo_employee_private.attendance_sessions drop constraint attendance_sessions_subject_name_check;
alter table momo_employee_private.attendance_sessions add constraint attendance_sessions_subject_name_check
 check(length(subject_name) between 1 and 1001);
