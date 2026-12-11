-- Five real departmental reports and server-authoritative finance privacy.
-- Preserve historical rows, periods, assignments and AI records.
create function momo_reports_private.executive_actor(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select momo_employee_private.member(target) is not null and (momo_employee_private.management_tier(target)>=3 or exists(
 select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id
 where p.id=target and r.is_system and r.preset_key='director' and r.role_type='director'))
$$;
create function momo_reports_private.finance_actor(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select momo_employee_private.member(target) is not null and (momo_reports_private.executive_actor(target) or exists(
 select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id
 where p.id=target and r.is_system and r.preset_key='finance' and r.role_type='finance'))
$$;
create function momo_reports_private.department_key(value text) returns text language sql immutable set search_path='' as $$
 select case translate(lower(trim(coalesce(value,''))),'АБВГДЕЁЖЗИЙКЛМНОӨПРСТУҮФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмноөпрстуүфхцчшщъыьэюя') when 'маркетинг' then 'marketing' when 'маркетингийн алба' then 'marketing' when 'маркетингийн хэлтэс' then 'marketing' when 'marketing' then 'marketing'
 when 'цахим борлуулалт' then 'online_sales' when 'цахим борлуулалтын алба' then 'online_sales' when 'online_sales' then 'online_sales'
 when 'шууд борлуулалт' then 'retail' when 'шууд борлуулалтын алба' then 'retail' when 'retail' then 'retail'
 when 'бүтээгдэхүүн хөгжүүлэлт' then 'purchasing' when 'бүтээгдэхүүн хөгжүүлэлтийн алба' then 'purchasing' when 'purchasing' then 'purchasing'
 when 'санхүү' then 'finance' when 'санхүүгийн алба' then 'finance' when 'finance' then 'finance' else null end
$$;
create function momo_reports_private.report_keys(target uuid) returns text[] language plpgsql stable security definer set search_path='' as $$
declare key text;begin
 if momo_employee_private.member(target) is null then return array[]::text[];end if;
 if momo_reports_private.executive_actor(target) then return array['marketing','online_sales','retail','purchasing','finance'];end if;
 if momo_reports_private.finance_actor(target) then return array['finance'];end if;
 select momo_reports_private.department_key(p.department) into key from public.profiles p where p.id=target;
 if key is null or key='finance' then return array[]::text[];end if;return array[key];
end $$;
create or replace function momo_reports_private.actor_permission(actor uuid,code text) returns boolean language sql stable security definer set search_path='' as $$
 select case when $2 in('finance.view','finance.manage','reports.view','reports.edit','reports.manage') then
 (case when $1=auth.uid() then momo_employee_private.require_live_session() else true end) and
 (case when $2 in('finance.view','finance.manage') then momo_reports_private.finance_actor($1)
 when $2='reports.manage' then momo_reports_private.executive_actor($1) else cardinality(momo_reports_private.report_keys($1))>0 end)
 else momo_reports_private.raw_actor_permission($1,$2) and not exists(select 1 from momo_employee_private.deleted_accounts where user_id=$1)
 and (case when $2 in('users.manage','settings.manage') then momo_employee_private.management_tier($1)>=3 else true end) end
$$;
-- Existing core finance mutations and summaries already call has_permission;
-- the narrow predicate above therefore protects those SECURITY DEFINER paths.
create function momo_reports_private.access_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();keys text[]:=momo_reports_private.report_keys(auth.uid());executive boolean:=momo_reports_private.executive_actor(auth.uid());begin
 return jsonb_build_object('actor_id',auth.uid(),'organization_id',a->>'organization_id','can_view',cardinality(keys)>0,'can_edit',cardinality(keys)>0,'can_manage',executive,'can_view_finance',momo_reports_private.finance_actor(auth.uid()),'can_view_executive',executive,'department_keys',to_jsonb(keys));end $$;
create function public.report_access_context() returns jsonb language sql stable security invoker set search_path='' as $$select momo_reports_private.access_context()$$;
create or replace function momo_reports_private.actor_department(actor uuid,department uuid,editing boolean) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join public.report_departments d on d.organization_id=p.organization_id where p.id=$1 and p.status='active' and d.id=$2
 and momo_employee_private.member($1) is not null and (not $3 or d.active)
 and ((d.template_key='management' and not $3 and momo_reports_private.executive_actor($1)) or
 (d.template_key=any(momo_reports_private.report_keys($1)) and (not $3 or momo_reports_private.executive_actor($1) or not exists(select 1 from public.report_assignments a where a.user_id=$1 and a.department_id=d.id and not a.can_edit)))))
$$;
create or replace function momo_reports_private.can_department(department uuid,editing boolean default false) returns boolean language plpgsql stable security definer set search_path='' as $$begin
 perform momo_employee_private.require_live_session();return momo_reports_private.actor_department(auth.uid(),department,editing);end $$;
alter table public.report_departments drop constraint report_departments_active_canonical;
alter table public.report_departments add constraint report_departments_active_canonical check(not active or template_key in('management','marketing','online_sales','retail','purchasing','finance'));
create or replace function momo_reports_private.ensure_department(org uuid,actor uuid,kind text) returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.report_departments;ids uuid[];label text;begin
 if kind is null or kind<>all(array['marketing','online_sales','retail','purchasing','finance']) then raise exception 'Unsupported department' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,719));
 select * into result from public.report_departments d where d.organization_id=org and d.template_key=kind and d.active;if found then return to_jsonb(result);end if;
 select array_agg(d.id order by d.created_at,d.id) into ids from public.report_departments d where d.organization_id=org and d.template_key=kind;
 if coalesce(cardinality(ids),0)>1 then raise exception 'Historical department is ambiguous' using errcode='22023';end if;
 if cardinality(ids)=1 then update public.report_departments set active=true where id=ids[1] returning * into result;
 else label:=case kind when 'marketing' then 'Маркетинг' when 'online_sales' then 'Цахим борлуулалт' when 'retail' then 'Шууд борлуулалт' when 'purchasing' then 'Бүтээгдэхүүн хөгжүүлэлт' else 'Санхүү' end;
 insert into public.report_departments(organization_id,name,template_key,created_by) values(org,label,kind,actor) returning * into result;end if;return to_jsonb(result);end $$;
do $$declare owner record;key text;begin for owner in select * from momo_reports_private.settings_owners loop
 foreach key in array array['marketing','online_sales','retail','purchasing','finance'] loop perform momo_reports_private.ensure_department(owner.organization_id,owner.user_id,key);end loop;end loop;end $$;
create or replace function momo_reports_private.create_department(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
 if (a->>'organization_id')::uuid<>org or not momo_reports_private.executive_actor(auth.uid()) then raise exception 'Report management denied' using errcode='42501';end if;
 if jsonb_typeof(payload)<>'object' then raise exception 'Invalid department' using errcode='22023';end if;
 return momo_reports_private.ensure_department((a->>'organization_id')::uuid,auth.uid(),payload->>'template_key');end $$;
create or replace function momo_reports_private.context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;c jsonb:=momo_reports_private.access_context();manage boolean:=(c->>'can_manage')::boolean;begin
 if not(c->>'can_view')::boolean then raise exception 'Report access denied' using errcode='42501';end if;
 return jsonb_build_object('capabilities',c,
 'departments',coalesce((select jsonb_agg(to_jsonb(d) order by d.name) from public.report_departments d where d.organization_id=org and momo_reports_private.actor_department(auth.uid(),d.id,false)),'[]'::jsonb),
 'assignments',coalesce((select jsonb_agg(x) from(select to_jsonb(r) x from public.report_assignments r where r.organization_id=org and (manage or r.user_id=auth.uid()) and momo_reports_private.actor_department(auth.uid(),r.department_id,false)
 union all select jsonb_build_object('organization_id',org,'department_id',d.id,'user_id',auth.uid(),'can_edit',momo_reports_private.actor_department(auth.uid(),d.id,true),'derived',true) from public.report_departments d where d.organization_id=org and momo_reports_private.actor_department(auth.uid(),d.id,false) and not exists(select 1 from public.report_assignments r where r.department_id=d.id and r.user_id=auth.uid()))q),'[]'::jsonb),
 'employees',case when manage then coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'first_name',p.first_name,'last_name',p.last_name,'email',p.email,'department',p.department,'status',p.status) order by p.first_name,p.id) from public.profiles p where p.organization_id=org and momo_employee_private.member(p.id) is not null),'[]'::jsonb) else '[]'::jsonb end);end $$;
create or replace function momo_reports_private.set_assignment(payload jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;department uuid:=(payload->>'department_id')::uuid;employee uuid:=(payload->>'user_id')::uuid;result public.report_assignments;begin
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
 if (a->>'organization_id')::uuid<>org or not momo_reports_private.executive_actor(auth.uid()) then raise exception 'Report management denied' using errcode='42501';end if;
 if not exists(select 1 from public.report_departments d where d.id=department and d.organization_id=org) or not exists(select 1 from public.profiles p where p.id=employee and p.organization_id=org and momo_employee_private.member(p.id) is not null) then raise exception 'Invalid department or employee' using errcode='22023';end if;
 if coalesce((payload->>'remove')::boolean,false) then delete from public.report_assignments where department_id=department and user_id=employee and organization_id=org;return jsonb_build_object('removed',true,'department_id',department,'user_id',employee);end if;
 if not momo_reports_private.actor_department(employee,department,false) or jsonb_typeof(payload->'can_edit') is distinct from 'boolean' then raise exception 'Department assignment denied' using errcode='42501';end if;
 insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by) values(org,department,employee,(payload->>'can_edit')::boolean,auth.uid()) on conflict(department_id,user_id) do update set can_edit=excluded.can_edit,assigned_by=excluded.assigned_by,updated_at=now() returning * into result;return to_jsonb(result);end $$;
-- Serialize report writes with management revocation before any department or
-- row lock. Fresh actor checks linearize admission on either side of revoke.
-- Preserve existing validation, optimistic versions, exact periods and data.
create or replace function momo_reports_private.save(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;department uuid:=(payload->>'department_id')::uuid;
  requested_id uuid:=nullif(payload->>'id','')::uuid;kind text:=payload->>'period_type';
  starts date:=(payload->>'period_start')::date;ends date:=(payload->>'period_end')::date;
  bounds record;result public.periodic_reports;expected integer:=(payload->>'expected_version')::integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
  if (a->>'organization_id')::uuid<>org or not momo_reports_private.can_department(department,true) then raise exception 'Report editing denied' using errcode='42501'; end if;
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
create or replace function momo_reports_private.rollover(kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;bounds record;dept record;created integer:=0;archived integer:=0;affected integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
  if (a->>'organization_id')::uuid<>org or not(public.has_permission('reports.view') or public.has_permission('reports.manage')) then raise exception 'Report access denied' using errcode='42501'; end if;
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

-- Legacy report-AI service RPCs keep their existing protocol, but serialize
-- role/department revocation before report rows. Original JWT/session binding
-- remains a separate activation prerequisite for the disabled legacy provider.
create or replace function momo_reports_private.ai_report(target uuid,expected integer,actor uuid)
returns public.periodic_reports language plpgsql security definer set search_path='' as $$
declare result public.periodic_reports;org uuid;
begin
 select r.organization_id into org from public.periodic_reports r where r.id=target;
 if org is null then raise exception 'Report editing denied' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,110));
 select * into result from public.periodic_reports where id=target and organization_id=org for update;
 if not found or not momo_reports_private.actor_department(actor,result.department_id,true)
  or not exists(select 1 from public.profiles p where p.id=actor and p.organization_id=org and momo_employee_private.member(p.id) is not null) then raise exception 'Report editing denied' using errcode='42501';end if;
 if result.archived_at is not null or result.period_start>(now() at time zone 'Asia/Ulaanbaatar')::date or result.period_end<(now() at time zone 'Asia/Ulaanbaatar')::date then raise exception 'Archived or future report is read-only' using errcode='42501';end if;
 if expected is null or result.version<>expected then raise exception 'Report changed' using errcode='40001';end if;
 return result;
end $$;
drop policy report_assignments_read on public.report_assignments;
create policy report_assignments_read on public.report_assignments for select to authenticated using(organization_id=public.current_organization_id() and momo_reports_private.can_department(department_id,false) and(user_id=auth.uid() or (public.report_access_context()->>'can_manage')::boolean));
-- Force live authorization for every direct finance read, even when an older
-- permissive policy or a custom raw finance grant remains in the catalogue.
-- These authorization results are request-invariant: evaluate once per SQL
-- statement, without caching permissions across requests or changing rows.
alter policy finance_entries_select on public.finance_entries using(organization_id=(select public.current_organization_id()) and(select public.has_permission('finance.view')));
create policy finance_live_exact_roles on public.finance_entries as restrictive for all to authenticated using((select momo_employee_private.require_live_session()) and (select public.has_permission('finance.view'))) with check((select momo_employee_private.require_live_session()) and (select public.has_permission('finance.manage')));
create function public.report_executive_summary(period_kind text,period_anchor date default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_variable
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;anchor date:=coalesce(period_anchor,(now() at time zone 'Asia/Ulaanbaatar')::date);starts date;ends date;begin
 if not momo_reports_private.executive_actor(auth.uid()) then raise exception 'Executive reports denied' using errcode='42501';end if;
 if period_kind='weekly' then starts:=date_trunc('week',anchor::timestamp)::date;ends:=starts+6;
 elsif period_kind='monthly' then starts:=date_trunc('month',anchor::timestamp)::date;ends:=(starts+interval '1 month - 1 day')::date;
 elsif period_kind='quarterly' then starts:=date_trunc('quarter',anchor::timestamp)::date;ends:=(starts+interval '3 months - 1 day')::date;
 else raise exception 'Unsupported report period' using errcode='22023';end if;
 return jsonb_build_object('period_kind',period_kind,'period_start',starts,'period_end',ends,'financial_totals_computed',false,
 'departments',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'template_key',d.template_key,'name',d.name,'report',(select to_jsonb(r) from public.periodic_reports r where r.department_id=d.id and r.organization_id=org and r.period_type=period_kind and r.period_start=starts and r.period_end=ends),'source','stored_department_report') order by d.template_key) from public.report_departments d where d.organization_id=org and d.active and d.template_key in('marketing','online_sales','retail','purchasing','finance')),'[]'::jsonb));end $$;
create function public.report_can_edit(target_report uuid,expected_version integer) returns boolean language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();begin return exists(select 1 from public.periodic_reports r where r.id=target_report and r.organization_id=(a->>'organization_id')::uuid and expected_version is not null and r.version=expected_version and r.archived_at is null and r.period_start<=(now() at time zone 'Asia/Ulaanbaatar')::date and r.period_end>=(now() at time zone 'Asia/Ulaanbaatar')::date and momo_reports_private.actor_department(auth.uid(),r.department_id,true));end $$;
revoke all on function public.report_can_edit(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.report_can_edit(uuid,integer) to authenticated;
revoke all on function momo_reports_private.executive_actor(uuid),momo_reports_private.finance_actor(uuid),momo_reports_private.department_key(text),momo_reports_private.report_keys(uuid),momo_reports_private.access_context() from public,anon,authenticated,service_role;
grant execute on function momo_reports_private.access_context() to authenticated;
revoke all on function public.report_access_context(),public.report_executive_summary(text,date) from public,anon,authenticated,service_role;
grant execute on function public.report_access_context(),public.report_executive_summary(text,date) to authenticated;
