-- Owner-only Settings and two canonical report types. Preserve existing report
-- inputs, identities and archives; never infer ownership from a client claim.
create table momo_reports_private.settings_owners(
  organization_id uuid primary key references public.organizations(id) on delete restrict,
  user_id uuid not null unique references public.profiles(id) on delete restrict,
  configured_at timestamptz not null default now()
);
alter table momo_reports_private.settings_owners enable row level security;
revoke all on momo_reports_private.settings_owners from public,anon,authenticated,service_role;

-- This raw lookup is internal only. Effective permission checks below layer the
-- configured owner requirement onto the three protected administrative grants.
create function momo_reports_private.raw_actor_permission(actor uuid,code text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles p
    join public.user_roles ur on ur.user_id=p.id
    join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id
    join public.role_permissions rp on rp.role_id=r.id
    where p.id=$1 and p.status='active' and rp.permission_code=$2)
$$;
create function momo_reports_private.is_owner(actor uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from momo_reports_private.settings_owners o
    join public.profiles p on p.id=o.user_id and p.organization_id=o.organization_id
    where p.id=$1 and p.status='active')
$$;

-- Abort rather than select an arbitrary owner. Empty organizations remain
-- unconfigured and fail closed until a trusted server provisions their owner.
do $$
declare org record; candidates uuid[];
begin
  for org in select id from public.organizations o where exists(
    select 1 from public.profiles p where p.organization_id=o.id and p.status='active') loop
    select array_agg(distinct p.id) into candidates from public.profiles p
      join public.user_roles ur on ur.user_id=p.id
      join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id
      where p.organization_id=org.id and p.status='active' and r.is_system and r.name='Admin'
        and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='users.manage')
        and exists(select 1 from public.role_permissions rp where rp.role_id=r.id and rp.permission_code='settings.manage');
    if coalesce(cardinality(candidates),0)<>1 then
      raise exception 'Settings owner bootstrap requires exactly one active system Admin per active organization' using errcode='22023';
    end if;
    insert into momo_reports_private.settings_owners(organization_id,user_id) values(org.id,candidates[1]);
  end loop;
end $$;

create or replace function momo_reports_private.actor_permission(actor uuid,code text)
returns boolean language sql stable security definer set search_path='' as $$
  select momo_reports_private.raw_actor_permission($1,$2)
    and ($2 not in('users.manage','settings.manage','reports.manage') or momo_reports_private.is_owner($1))
$$;
create or replace function public.has_permission(required_permission text)
returns boolean language sql stable security definer set search_path='' as $$
  select momo_reports_private.actor_permission(auth.uid(),$1)
$$;
create function momo_reports_private.current_owner()
returns boolean language sql stable security definer set search_path='' as $$
  select momo_reports_private.is_owner(auth.uid())
$$;
create function public.is_settings_owner()
returns boolean language sql stable security invoker set search_path='' as $$
  select momo_reports_private.current_owner()
$$;

-- Read-only and edit report grants for the existing senior/Manager role only.
-- Reviewer, Operator and custom roles receive no new permission grants.
insert into public.role_permissions(role_id,permission_code)
select r.id,p.code from public.roles r cross join public.permissions p
where r.is_system and r.name='Manager' and p.code in('reports.view','reports.edit')
on conflict do nothing;

-- Keep historical departments and all their reports; only the two supported
-- types can remain active. A duplicate canonical active type aborts the release.
update public.report_departments set active=false
where active and template_key not in('management','marketing');
alter table public.report_departments add constraint report_departments_active_canonical
  check(not active or template_key in('management','marketing'));
create unique index report_departments_one_active_type
  on public.report_departments(organization_id,template_key) where active;

create function momo_reports_private.ensure_department(org uuid,actor uuid,kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.report_departments; ids uuid[]; canonical_name text;
begin
  if not momo_reports_private.is_owner(actor) or not exists(
    select 1 from public.profiles p where p.id=actor and p.organization_id=org and p.status='active') then
    raise exception 'Only the configured owner can configure report types' using errcode='42501';end if;
  if kind not in('management','marketing') or kind is null then raise exception 'Only management and marketing reports are supported' using errcode='22023';end if;
  select * into result from public.report_departments d where d.organization_id=org and d.template_key=kind and d.active;
  if found then return to_jsonb(result);end if;
  select array_agg(d.id order by d.created_at,d.id) into ids from public.report_departments d where d.organization_id=org and d.template_key=kind;
  if coalesce(cardinality(ids),0)>1 then raise exception 'Historical report type is ambiguous; owner review required' using errcode='22023';end if;
  if cardinality(ids)=1 then
    update public.report_departments set active=true where id=ids[1] returning * into result;
  else
    canonical_name:=case kind when 'management' then 'Удирлагын тайлан' else 'Маркетингийн тайлан' end;
    insert into public.report_departments(organization_id,name,template_key,created_by)
      values(org,canonical_name,kind,actor) returning * into result;
  end if;
  return to_jsonb(result);
end $$;
create or replace function momo_reports_private.create_department(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();
begin
  if org is null or not public.has_permission('reports.manage') then raise exception 'Report management denied' using errcode='42501';end if;
  if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid report type' using errcode='22023';end if;
  return momo_reports_private.ensure_department(org,auth.uid(),payload->>'template_key');
end $$;

-- Bootstrap assignments from server-owned profile departments. Unknown labels
-- are left for the owner to assign. Existing report data is never rewritten.
do $$
declare owner record; kind text; dept jsonb; employee record;
begin
  for owner in select * from momo_reports_private.settings_owners loop
    foreach kind in array array['management','marketing'] loop
      dept:=momo_reports_private.ensure_department(owner.organization_id,owner.user_id,kind);
      insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by)
        values(owner.organization_id,(dept->>'id')::uuid,owner.user_id,true,owner.user_id)
        on conflict(department_id,user_id) do nothing;
      for employee in select distinct p.id from public.profiles p
        join public.user_roles ur on ur.user_id=p.id
        join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id
        where p.organization_id=owner.organization_id and p.status='active' and r.is_system and r.name='Manager'
          and case kind when 'management' then translate(trim(coalesce(p.department,'')),
            'АБВГДЕЁЖЗИЙКЛМНОӨПРСТУҮФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмноөпрстуүфхцчшщъыьэюя') in('удирдлага','удирдлагын алба','удирлагын хэлтэс')
            else translate(trim(coalesce(p.department,'')),
            'АБВГДЕЁЖЗИЙКЛМНОӨПРСТУҮФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмноөпрстуүфхцчшщъыьэюя') in('маркетинг','маркетингийн алба','маркетингийн хэлтэс') end loop
        insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by)
          values(owner.organization_id,(dept->>'id')::uuid,employee.id,true,owner.user_id)
          on conflict(department_id,user_id) do nothing;
        if not exists(select 1 from public.report_assignments a where
          a.department_id=(dept->>'id')::uuid and a.user_id=employee.id and a.can_edit) then
          raise exception 'Existing read-only Manager assignment requires owner review' using errcode='22023';
        end if;
      end loop;
    end loop;
  end loop;
end $$;

revoke all on function momo_reports_private.raw_actor_permission(uuid,text),momo_reports_private.is_owner(uuid),momo_reports_private.current_owner(),momo_reports_private.ensure_department(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function momo_reports_private.current_owner() to authenticated;
revoke all on function public.is_settings_owner() from public,anon,authenticated,service_role;
grant execute on function public.is_settings_owner() to authenticated;
-- Preserve the existing callable permission predicate, without PUBLIC/anon.
revoke all on function public.has_permission(text) from public,anon;
grant execute on function public.has_permission(text) to authenticated;
-- actor_permission remains internal; its callers execute with their own guarded
-- definer context, including service-only AI persistence authorization.
revoke all on function momo_reports_private.actor_permission(uuid,text) from public,anon,authenticated,service_role;
