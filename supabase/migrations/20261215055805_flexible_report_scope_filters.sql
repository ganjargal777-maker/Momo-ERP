-- Read-only scoped comparisons. Existing reports, assignments, roles and work plans are never mutated.
create table momo_reports_private.flexible_scope_baselines(signature text primary key,definition text not null);
alter table momo_reports_private.flexible_scope_baselines enable row level security;
revoke all on momo_reports_private.flexible_scope_baselines from public,anon,authenticated,service_role;
insert into momo_reports_private.flexible_scope_baselines select s,pg_get_functiondef(s::regprocedure) from unnest(array['public.report_data_summary(jsonb)','momo_reports_private.actor_department(uuid,uuid,boolean)'])s;

create or replace function momo_reports_private.actor_department(actor uuid,department uuid,editing boolean)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join public.report_departments d on d.organization_id=p.organization_id
 where p.id=$1 and p.status='active' and d.id=$2 and(not $3 or d.active) and(
 momo_reports_private.actor_permission($1,'reports.manage') or
 not $3 and momo_employee_private.is_global_role_admin($1) and momo_reports_private.raw_actor_permission($1,'reports.view') or
 exists(select 1 from public.report_assignments a where a.organization_id=p.organization_id and a.department_id=d.id and a.user_id=p.id and(not $3 or a.can_edit))))
$$;

create function momo_reports_private.filter_employee_allowed(actor uuid,target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles a join public.profiles p on p.organization_id=a.organization_id
 where a.id=$1 and a.status='active' and p.id=$2 and($1=$2 or momo_employee_private.is_global_role_admin($1) or momo_employee_private.scope_employee_allowed($1,$2)))
$$;
create function momo_reports_private.report_filter_options(payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();actor uuid:=auth.uid();department uuid;people jsonb;teams jsonb;branches jsonb;global_actor boolean;
begin
 perform momo_employee_private.require_live_session();
 if org is null or jsonb_typeof(payload) is distinct from 'object' or exists(select 1 from jsonb_object_keys(payload) k where k<>'department_id') then raise exception 'Report filter access denied' using errcode='42501';end if;
 begin department:=(payload->>'department_id')::uuid;exception when invalid_text_representation then raise exception 'Invalid report department' using errcode='22023';end;
 if department is null or not momo_reports_private.can_department(department,false) or not exists(select 1 from public.report_departments d where d.id=department and d.organization_id=org and d.active) then raise exception 'Report filter access denied' using errcode='42501';end if;
 global_actor:=momo_employee_private.is_global_role_admin(actor);
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'label',coalesce(nullif(trim(p.first_name||' '||p.last_name),''),'Ажилтан')) order by p.first_name,p.id),'[]') into people from public.profiles p where p.organization_id=org and p.status='active' and momo_reports_private.filter_employee_allowed(actor,p.id);
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'label',t.name) order by t.name,t.id),'[]') into teams from public.social_teams t where t.organization_id=org and t.is_active and(global_actor or exists(select 1 from public.social_team_members m where m.team_id=t.id and m.is_active and momo_reports_private.filter_employee_allowed(actor,m.user_id)));
 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'label',b.name) order by b.name,b.id),'[]') into branches from public.branches b where b.organization_id=org and b.is_active and(global_actor or exists(select 1 from public.orders o where o.organization_id=org and o.branch_id=b.id and not o.is_demo and momo_reports_private.filter_employee_allowed(actor,o.created_by)) or exists(select 1 from public.finance_entries f where f.organization_id=org and f.branch_id=b.id and not f.is_demo and momo_reports_private.filter_employee_allowed(actor,f.created_by)));
 return jsonb_build_object('branches',branches,'teams',teams,'employees',people,'scope_label',case when global_actor then 'Байгууллагын зөвшөөрөгдсөн тайлан' else 'Өөрийн болон хариуцсан ажилтны бүртгэл' end,'warnings',jsonb_build_array('Багийн шүүлтүүр нь одоогийн идэвхтэй гишүүнчлэлд тулгуурлана. Ажилтны үзүүлэлт нь захиалга/санхүүгийн бүртгэл үүсгэгч, хандалтын хариуцагчийн холбоосоор тооцогдоно.'));
end $$;
create function public.report_filter_options(payload jsonb) returns jsonb language sql stable security invoker set search_path='' as $$select momo_reports_private.report_filter_options(payload)$$;

create function momo_reports_private.match_report_scope(org uuid,employee uuid,branch uuid,filters jsonb) returns boolean
language sql stable security definer set search_path='' as $$
 select org=public.current_organization_id() and
 (momo_employee_private.is_global_role_admin(auth.uid()) or momo_reports_private.filter_employee_allowed(auth.uid(),employee)) and
 (nullif(filters->>'employee_id','') is null or employee=(filters->>'employee_id')::uuid) and
 (nullif(filters->>'branch_id','') is null or branch=(filters->>'branch_id')::uuid) and
 (nullif(filters->>'team_id','') is null or exists(select 1 from public.social_team_members m join public.social_teams t on t.id=m.team_id and t.organization_id=org and t.is_active where m.user_id=employee and m.team_id=(filters->>'team_id')::uuid and m.is_active))
$$;

-- Clone the exact currently installed core-aligned source. Only row predicates change.
do $clone$ declare d text;needle text;begin
 select pg_get_functiondef('momo_reports_private.erp_period_summary(uuid,text,date,date)'::regprocedure) into d;
 d:=replace(d,'momo_reports_private.erp_period_summary(org uuid, kind text, starts date, ends date)','momo_reports_private.scoped_erp_period_summary(org uuid, kind text, starts date, ends date, filters jsonb)');
 if position('scoped_erp_period_summary' in d)=0 then raise exception 'ERP source signature requires review';end if;
 foreach needle in array array['from public.orders o where o.organization_id=org','from public.leads l where l.organization_id=org','from public.finance_entries f where f.organization_id=org'] loop
  if position(needle in d)=0 then raise exception 'ERP source predicate requires review';end if;
  d:=replace(d,needle,needle||case when needle like '%orders o %' then ' and momo_reports_private.match_report_scope(org,o.created_by,o.branch_id,filters)' when needle like '%leads l %' then ' and momo_reports_private.match_report_scope(org,coalesce(l.assigned_operator_id,l.created_by),null,filters)' else ' and momo_reports_private.match_report_scope(org,f.created_by,f.branch_id,filters)' end);
 end loop;
 execute d;
end $clone$;

create function momo_reports_private.scoped_report_rows(org uuid,department uuid,kind text,starts date,ends date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;amount integer;begin
 select count(*) into amount from public.periodic_reports r where r.organization_id=org and r.department_id=department and(kind is null or r.period_type=kind) and r.period_start>=starts and r.period_end<=ends;
 if amount>500 then raise exception 'Too many source reports' using errcode='22023';end if;
 -- Preserve full stored rows only for an already authorized department. No customer/contact join.
 select coalesce(jsonb_agg(to_jsonb(r) order by r.period_start,r.id),'[]') into result from public.periodic_reports r where r.organization_id=org and r.department_id=department and(kind is null or r.period_type=kind) and r.period_start>=starts and r.period_end<=ends;
 return jsonb_build_object('rows',result,'total',amount);
end $$;

create function momo_reports_private.scoped_data_summary(payload jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();kind text:=coalesce(payload->>'period_kind','weekly');source_kind text;filters jsonb:=coalesce(payload->'filters','{}');opts jsonb;key text;v text;normalized jsonb:='{}';base jsonb;current_data jsonb;previous_data jsonb;starts date;ends date;dept uuid;type text;fine boolean;scoped boolean;components jsonb:='[]';c record;component_data jsonb;labels jsonb:='{}';
begin
 perform momo_employee_private.require_live_session();
 if org is null or jsonb_typeof(payload) is distinct from 'object' or exists(select 1 from jsonb_object_keys(payload) k where k not in('department_id','from','to','period_kind','filters')) or kind not in('daily','weekly','monthly','quarterly','custom') or jsonb_typeof(filters) is distinct from 'object' or exists(select 1 from jsonb_object_keys(filters) k where k not in('branch_id','team_id','employee_id')) then raise exception 'Invalid scoped report request' using errcode='22023';end if;
 opts:=momo_reports_private.report_filter_options(jsonb_build_object('department_id',payload->>'department_id'));
 foreach key in array array['branch_id','team_id','employee_id'] loop
  if filters?key and jsonb_typeof(filters->key) not in('string','null') then raise exception 'Invalid filter value' using errcode='22023';end if;
  v:=nullif(filters->>key,'');if v is null then continue;end if;
  if not exists(select 1 from jsonb_array_elements(opts->case key when 'branch_id' then 'branches' when 'team_id' then 'teams' else 'employees' end) o where o->>'id'=v) then raise exception 'Filter outside allowed report scope' using errcode='42501';end if;
  normalized:=normalized||jsonb_build_object(key,v);select labels||jsonb_build_object(key,o->>'label') into labels from jsonb_array_elements(opts->case key when 'branch_id' then 'branches' when 'team_id' then 'teams' else 'employees' end)o where o->>'id'=v;
 end loop;
 filters:=normalized;fine:=filters<>'{}';scoped:=not momo_employee_private.is_global_role_admin(auth.uid());source_kind:=case when kind in('daily','custom') then 'weekly' else kind end;
 -- Reuse exact predecessor validation, time-zone handling, source notes and purchasing support.
 base:=momo_reports_private.data_summary((payload-'filters')||jsonb_build_object('period_kind',coalesce(source_kind,'weekly')));
 starts:=(payload->>'from')::date;ends:=(payload->>'to')::date;dept:=(payload->>'department_id')::uuid;type:=base->'department'->>'template_key';
 if scoped or fine then
  if type='purchasing' then
   current_data:=jsonb_build_object('from',starts,'to',ends,'metrics','[]'::jsonb,'series','[]'::jsonb);previous_data:=current_data||jsonb_build_object('from',starts-(ends-starts+1),'to',starts-1);base:=base-'product_order';
   base:=jsonb_set(base,'{warnings}',(base->'warnings')||jsonb_build_array('Худалдан авалт/агуулахын нийт snapshot-ыг ажилтан, багийн холбоосгүй тул энэ хүрээнд тооцоогүй.'));
  else
   current_data:=momo_reports_private.scoped_erp_period_summary(org,type,starts,ends,filters);previous_data:=momo_reports_private.scoped_erp_period_summary(org,type,starts-(ends-starts+1),starts-1,filters);
   if filters?'branch_id' then
    current_data:=jsonb_set(current_data,'{metrics}',(select jsonb_agg(case when m->>'key'='leads' then m||'{"actual":null,"available":false,"source":"missing_branch_attribution"}'::jsonb else m end) from jsonb_array_elements(current_data->'metrics')m));
    previous_data:=jsonb_set(previous_data,'{metrics}',(select jsonb_agg(case when m->>'key'='leads' then m||'{"actual":null,"available":false,"source":"missing_branch_attribution"}'::jsonb else m end) from jsonb_array_elements(previous_data->'metrics')m));
    current_data:=jsonb_set(current_data,'{series}',(select coalesce(jsonb_agg(m||'{"leads":null}'::jsonb),'[]') from jsonb_array_elements(current_data->'series')m));
   end if;
  end if;
  base:=base||jsonb_build_object('current',current_data-'series','previous',previous_data-'series','series',current_data->'series');
  base:=jsonb_set(base,'{warnings}',(base->'warnings')||(opts->'warnings'));
 end if;
 if fine or scoped and type='management' then base:=jsonb_set(base,'{manual}','{"rows":[],"total":0}'::jsonb);else base:=jsonb_set(base,'{manual}',momo_reports_private.scoped_report_rows(org,dept,source_kind,starts,ends));end if;
 if fine then base:=jsonb_set(base,'{warnings}',(base->'warnings')||jsonb_build_array('Гараар нэгтгэсэн тайлан салбар/баг/ажилтны баталгаатай ID холбоосгүй тул нарийвчилсан шүүлтэд нийт дүнг зөөж харуулаагүй.'));end if;
 if kind in('daily','custom') then base:=jsonb_set(base,'{warnings}',(base->'warnings')||jsonb_build_array('Гараар хадгалсан тайлангаас бүтнээр багтсан долоо хоногийн эхийг ашиглав. Давхардсан сарын дүнг нэмж тооцоогүй; нийт дүнг өдрөөр хуваагаагүй.'));end if;
 if type='management' then
  for c in select * from public.report_departments d where d.organization_id=org and d.active and d.template_key in('marketing','online_sales','retail','finance','purchasing') and momo_reports_private.can_department(d.id,false) order by d.template_key loop
   component_data:=momo_reports_private.scoped_data_summary(payload||jsonb_build_object('department_id',c.id));
   components:=components||jsonb_build_array(jsonb_build_object('department',component_data->'department','rows',component_data->'manual'->'rows','total',component_data->'manual'->'total','current',component_data->'current','previous',component_data->'previous','series',component_data->'series','warnings',component_data->'warnings')||case when component_data?'product_order' then jsonb_build_object('product_order',component_data->'product_order') else '{}'::jsonb end);
  end loop;
  base:=jsonb_set(base,'{components}',components);
 end if;
 return base||jsonb_build_object('period_kind',kind,'filters',filters,'filterLabels',labels,'scope_label',opts->>'scope_label');
end $$;
create or replace function public.report_data_summary(payload jsonb) returns jsonb language sql stable security invoker set search_path='' as $$select momo_reports_private.scoped_data_summary(payload)$$;

revoke all on function momo_reports_private.filter_employee_allowed(uuid,uuid),momo_reports_private.match_report_scope(uuid,uuid,uuid,jsonb),momo_reports_private.scoped_erp_period_summary(uuid,text,date,date,jsonb),momo_reports_private.scoped_report_rows(uuid,uuid,text,date,date),momo_reports_private.scoped_data_summary(jsonb),momo_reports_private.report_filter_options(jsonb),public.report_filter_options(jsonb) from public,anon,authenticated,service_role;
revoke execute on function momo_reports_private.data_summary(jsonb) from authenticated;
grant execute on function momo_reports_private.scoped_data_summary(jsonb),momo_reports_private.report_filter_options(jsonb),public.report_filter_options(jsonb) to authenticated;
notify pgrst,'reload schema';
