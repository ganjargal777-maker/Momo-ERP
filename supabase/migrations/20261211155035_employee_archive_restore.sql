-- Reversible employee removal. Auth users, roles, payroll, attendance and old
-- audit/business records are retained. Only explicit archive revokes sessions.
create table momo_employee_private.employee_archives(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete restrict,
 user_id uuid not null references public.profiles(id) on delete restrict,
 archived_by uuid not null references public.profiles(id) on delete restrict,
 archived_at timestamptz not null default clock_timestamp() check(isfinite(archived_at)),
 previous_status public.profile_status not null,
 archive_request_id uuid not null,
 restored_by uuid references public.profiles(id) on delete restrict,
 restored_at timestamptz,
 restore_request_id uuid,
 version integer not null default 1,
 unique(organization_id,id,user_id),unique(organization_id,archive_request_id),
 check((version=1 and restored_by is null and restored_at is null and restore_request_id is null) or
  (version=2 and restored_by is not null and restored_at is not null and isfinite(restored_at) and restored_at>=archived_at and restore_request_id is not null))
);
create unique index employee_one_active_archive_idx on momo_employee_private.employee_archives(organization_id,user_id) where restored_at is null;
create index employee_archives_org_time_idx on momo_employee_private.employee_archives(organization_id,archived_at desc,id);
create table momo_employee_private.employee_archive_requests(
 organization_id uuid not null,request_id uuid not null,
 action text not null check(action in('archive','restore')),
 user_id uuid not null,archive_id uuid not null,
 outcome text not null,
 requested_by uuid not null references public.profiles(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp() check(isfinite(created_at)),
 primary key(organization_id,request_id),
 foreign key(organization_id,archive_id,user_id) references momo_employee_private.employee_archives(organization_id,id,user_id) on delete restrict,
 check((action='archive' and outcome in('archived','already_archived')) or (action='restore' and outcome in('restored','already_restored')))
);
create index employee_archive_requests_cycle_idx on momo_employee_private.employee_archive_requests(archive_id,created_at);
alter table momo_employee_private.employee_archives enable row level security;
alter table momo_employee_private.employee_archive_requests enable row level security;
revoke all on momo_employee_private.employee_archives,momo_employee_private.employee_archive_requests from public,anon,authenticated,service_role;

create function momo_employee_private.archive_owner_actor() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();begin
 if not momo_reports_private.is_owner(auth.uid()) or not momo_employee_private.has(a,'settings.manage') or not momo_employee_private.has(a,'users.manage') then
  raise exception 'Employee archive management denied' using errcode='42501';end if;return a;
end $$;
create function momo_employee_private.archive_target_protected(org uuid,target uuid,include_last_director boolean)
 returns boolean language sql stable security definer set search_path='' as $$
 select target=auth.uid() or exists(select 1 from momo_reports_private.settings_owners o where o.organization_id=org and o.user_id=target)
  or exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.organization_id=org and r.name='Meta App Reviewer')
  or (include_last_director and exists(select 1 from public.profiles p where p.id=target and p.organization_id=org and p.status='active'
    and exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=p.id and r.organization_id=org and r.role_type='director'))
   and not exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id
    where p.organization_id=org and r.organization_id=org and p.status='active' and p.id<>target and r.role_type='director'))
$$;
create function momo_employee_private.archive_export(r momo_employee_private.employee_archives) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',r.id,'user_id',r.user_id,'archived_at',r.archived_at,'previous_status',r.previous_status,'restored_at',r.restored_at,'version',r.version)
$$;
create function momo_employee_private.employee_archive_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.archive_owner_actor();org uuid:=(a->>'organization_id')::uuid;begin
 return jsonb_build_object('organization_id',org,
  'archives',(select coalesce(jsonb_agg(momo_employee_private.archive_export(r)-'restored_at' order by r.archived_at desc,r.id),'[]'::jsonb) from momo_employee_private.employee_archives r where r.organization_id=org and r.restored_at is null),
  'protected_user_ids',(select coalesce(jsonb_agg(p.id order by p.id),'[]'::jsonb) from public.profiles p where p.organization_id=org and momo_employee_private.archive_target_protected(org,p.id,true)));
end $$;

create function momo_employee_private.archive_employee(target uuid,request_value uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.archive_owner_actor();org uuid:=(a->>'organization_id')::uuid;
 old public.profiles;r momo_employee_private.employee_archives;receipt momo_employee_private.employee_archive_requests;outcome_value text;stamp timestamptz;begin
 if target is null or request_value is null then raise exception 'Employee and request IDs required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org then raise exception 'Organization changed' using errcode='42501';end if;
 select * into receipt from momo_employee_private.employee_archive_requests where organization_id=org and request_id=request_value;
 if found then
  if receipt.action<>'archive' or receipt.user_id<>target then raise exception 'Archive request key reused' using errcode='22023';end if;
  select * into r from momo_employee_private.employee_archives where id=receipt.archive_id and organization_id=org;
  return jsonb_build_object('archive',momo_employee_private.archive_export(r),'replayed',true,'outcome',receipt.outcome);
 end if;
 if not exists(select 1 from public.profiles p where p.id=target and p.organization_id=org) then raise exception 'Employee unavailable' using errcode='42501';end if;
 -- All writers take org110 first. Match the attendance Auth-user/profile order.
 perform 1 from auth.users where id=target for update;
 select * into old from public.profiles p where p.id=target and p.organization_id=org for update;
 a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org or old.id is null then raise exception 'Employee unavailable' using errcode='42501';end if;
 if momo_employee_private.archive_target_protected(org,target,true) then raise exception 'Protected employee cannot be archived' using errcode='42501';end if;
 select * into r from momo_employee_private.employee_archives where organization_id=org and user_id=target and restored_at is null for update;
 a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org or momo_employee_private.archive_target_protected(org,target,true) then raise exception 'Employee archive authority revoked' using errcode='42501';end if;
 if r.id is null then
  stamp:=clock_timestamp();
  -- Disable before creating the tombstone. Both steps remain one transaction;
  -- the all-update trigger below needs no session/GUC bypass.
  update public.profiles set status='disabled',updated_at=stamp where id=target;
  insert into momo_employee_private.employee_archives(organization_id,user_id,archived_by,archived_at,previous_status,archive_request_id)
   values(org,target,auth.uid(),stamp,old.status,request_value) returning * into r;
  delete from auth.sessions where user_id=target;
  outcome_value:='archived';
 else outcome_value:='already_archived';end if;
 insert into momo_employee_private.employee_archive_requests(organization_id,request_id,action,user_id,archive_id,outcome,requested_by)
  values(org,request_value,'archive',target,r.id,outcome_value,auth.uid());
 -- Session deletion/FK checks can also wait. Revoke any stale authorization
 -- after those waits by failing the entire atomic transaction.
 a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org then raise exception 'Employee archive authority revoked' using errcode='42501';end if;
 return jsonb_build_object('archive',momo_employee_private.archive_export(r),'replayed',false,'outcome',outcome_value);
end $$;
create function momo_employee_private.restore_employee(cycle uuid,request_value uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.archive_owner_actor();org uuid:=(a->>'organization_id')::uuid;
 old public.profiles;r momo_employee_private.employee_archives;receipt momo_employee_private.employee_archive_requests;outcome_value text;target uuid;stamp timestamptz;begin
 if cycle is null or request_value is null then raise exception 'Archive and request IDs required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org then raise exception 'Organization changed' using errcode='42501';end if;
 select * into receipt from momo_employee_private.employee_archive_requests where organization_id=org and request_id=request_value;
 if found then
  if receipt.action<>'restore' or receipt.archive_id<>cycle then raise exception 'Archive request key reused' using errcode='22023';end if;
  select * into r from momo_employee_private.employee_archives where id=receipt.archive_id and organization_id=org;
  return jsonb_build_object('archive',momo_employee_private.archive_export(r),'replayed',true,'outcome',receipt.outcome);
 end if;
 select user_id into target from momo_employee_private.employee_archives where id=cycle and organization_id=org;
 if target is null or not exists(select 1 from public.profiles p where p.id=target and p.organization_id=org) then raise exception 'Archive unavailable' using errcode='42501';end if;
 perform 1 from auth.users where id=target for update;
 select * into old from public.profiles p where p.id=target and p.organization_id=org for update;
 select * into r from momo_employee_private.employee_archives where id=cycle and organization_id=org for update;
 a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org or old.id is null or r.id is null then raise exception 'Archive unavailable' using errcode='42501';end if;
 if r.restored_at is null then
  if momo_employee_private.archive_target_protected(org,target,false) then raise exception 'Protected employee cannot be restored' using errcode='42501';end if;
  stamp:=clock_timestamp();if stamp<r.archived_at then raise exception 'Server clock precedes archive; retry later' using errcode='40001';end if;
  -- Close exactly this tombstone before changing the profile. A stale old
  -- cycle cannot close a newer archive or activate its disabled employee.
  update momo_employee_private.employee_archives set restored_by=auth.uid(),restored_at=stamp,restore_request_id=request_value,version=2 where id=r.id returning * into r;
  update public.profiles set status=r.previous_status,updated_at=stamp where id=target;
  outcome_value:='restored';
 else outcome_value:='already_restored';end if;
 insert into momo_employee_private.employee_archive_requests(organization_id,request_id,action,user_id,archive_id,outcome,requested_by)
  values(org,request_value,'restore',target,r.id,outcome_value,auth.uid());
 a:=momo_employee_private.archive_owner_actor();
 if (a->>'organization_id')::uuid<>org then raise exception 'Employee restore authority revoked' using errcode='42501';end if;
 return jsonb_build_object('archive',momo_employee_private.archive_export(r),'replayed',false,'outcome',outcome_value);
end $$;

create function momo_employee_private.guard_archived_profile() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from momo_employee_private.employee_archives r where r.user_id=old.id and r.restored_at is null) then
  raise exception 'Restore archived employee before editing' using errcode='42501';end if;return new;
end $$;
create trigger employee_guard_archived_profile before update on public.profiles for each row execute function momo_employee_private.guard_archived_profile();
create function momo_employee_private.guard_archived_role_link() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op<>'INSERT' then
  if exists(select 1 from momo_employee_private.employee_archives r where r.user_id=old.user_id and r.restored_at is null) then raise exception 'Restore archived employee before changing roles' using errcode='42501';end if;
 end if;
 if tg_op<>'DELETE' then
  if exists(select 1 from momo_employee_private.employee_archives r where r.user_id=new.user_id and r.restored_at is null) then raise exception 'Restore archived employee before changing roles' using errcode='42501';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger employee_guard_archived_role_link before insert or update or delete on public.user_roles for each row execute function momo_employee_private.guard_archived_role_link();
-- Keep legacy function ACLs/Owner/self/tenant checks intact; add an explicit
-- tombstone check on both current and old Settings mutation routes.
do $patch$ declare definition text;needle text;begin
 definition:=pg_get_functiondef('momo_employee_private.settings_assign_role(uuid,uuid)'::regprocedure);
 needle:='if target_user=auth.uid() then';if position(needle in definition)=0 then raise exception 'Role assignment predecessor requires review';end if;
 definition:=replace(definition,needle,'if exists(select 1 from momo_employee_private.employee_archives where organization_id=org and user_id=target_user and restored_at is null) then raise exception ''Restore archived employee before changing roles'' using errcode=''42501'';end if;'||chr(10)||needle);execute definition;
 definition:=pg_get_functiondef('momo_employee_private.settings_update_employee(jsonb)'::regprocedure);
 needle:='if not found or exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=target and r.name=''Meta App Reviewer'')';
 if position(needle in definition)=0 then raise exception 'Employee editor predecessor requires review';end if;
 definition:=replace(definition,needle,'if exists(select 1 from momo_employee_private.employee_archives where organization_id=org and user_id=target and restored_at is null) then raise exception ''Restore archived employee before editing'' using errcode=''42501'';end if;'||chr(10)||replace(needle,'if not found','if old.id is null'));execute definition;
end $patch$;

create function public.settings_employee_archive_context() returns jsonb language sql stable security invoker set search_path='' as $$select momo_employee_private.employee_archive_context()$$;
create function public.settings_archive_employee(employee_id uuid,request_id uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.archive_employee(employee_id,request_id)$$;
create function public.settings_restore_employee(archive_id uuid,request_id uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_employee_private.restore_employee(archive_id,request_id)$$;
revoke all on function momo_employee_private.archive_owner_actor(),momo_employee_private.archive_target_protected(uuid,uuid,boolean),momo_employee_private.archive_export(momo_employee_private.employee_archives),momo_employee_private.employee_archive_context(),momo_employee_private.archive_employee(uuid,uuid),momo_employee_private.restore_employee(uuid,uuid),momo_employee_private.guard_archived_profile(),momo_employee_private.guard_archived_role_link() from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.employee_archive_context(),momo_employee_private.archive_employee(uuid,uuid),momo_employee_private.restore_employee(uuid,uuid) to authenticated;
revoke all on function public.settings_employee_archive_context(),public.settings_archive_employee(uuid,uuid),public.settings_restore_employee(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.settings_employee_archive_context(),public.settings_archive_employee(uuid,uuid),public.settings_restore_employee(uuid,uuid) to authenticated;
