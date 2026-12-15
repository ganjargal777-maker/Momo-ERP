-- Five report scopes, owner-managed access and read-only ERP summaries.
-- Existing report IDs/data/assignments/roles are preserved. No AI/provider work.
alter table public.report_departments drop constraint report_departments_active_canonical;
alter table public.report_departments add constraint report_departments_active_canonical
 check(not active or template_key in('management','marketing','online_sales','retail','finance'));

create or replace function momo_reports_private.ensure_department(org uuid,actor uuid,kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.report_departments;ids uuid[];canonical_name text;
begin
 if not momo_reports_private.is_owner(actor) or not exists(select 1 from public.profiles p where p.id=actor and p.organization_id=org and p.status='active') then raise exception 'Configured owner required' using errcode='42501';end if;
 if kind is null or kind not in('management','marketing','online_sales','retail','finance') then raise exception 'Unsupported report type' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('momo-report-department:'||org::text||':'||kind,0));
 select * into result from public.report_departments d where d.organization_id=org and d.template_key=kind and d.active;
 if found then return to_jsonb(result);end if;
 select array_agg(d.id order by d.created_at,d.id) into ids from public.report_departments d where d.organization_id=org and d.template_key=kind;
 if coalesce(cardinality(ids),0)>1 then raise exception 'Ambiguous historical report type; owner review required' using errcode='22023';end if;
 if cardinality(ids)=1 then update public.report_departments set active=true where id=ids[1] returning * into result;
 else
  canonical_name:=case kind when 'management' then 'Удирлагын тайлан' when 'marketing' then 'Маркетингийн тайлан' when 'online_sales' then 'Цахим борлуулалтын тайлан' when 'retail' then 'Шууд борлуулалтын тайлан' else 'Санхүүгийн тайлан' end;
  insert into public.report_departments(organization_id,name,template_key,created_by) values(org,canonical_name,kind,actor) returning * into result;
 end if;
 return to_jsonb(result);
end $$;
create or replace function momo_reports_private.create_department(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();
begin
 perform momo_employee_private.require_live_session();
 if org is null or not public.has_permission('reports.manage') then raise exception 'Report management denied' using errcode='42501';end if;
 if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid report type' using errcode='22023';end if;
 return momo_reports_private.ensure_department(org,auth.uid(),payload->>'template_key');
end $$;
do $$
declare owner record;kind text;
begin
 for owner in select s.* from momo_reports_private.settings_owners s join public.profiles p on p.id=s.user_id and p.organization_id=s.organization_id and p.status='active'
  where exists(select 1 from public.report_departments d where d.organization_id=s.organization_id) loop
  foreach kind in array array['online_sales','retail','finance'] loop perform momo_reports_private.ensure_department(owner.organization_id,owner.user_id,kind);end loop;
 end loop;
end $$;
create or replace function momo_reports_private.access_capabilities()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid;manager boolean;viewer boolean;editor boolean;
begin
 perform momo_employee_private.require_live_session();
 select organization_id into org from public.profiles where id=actor and status='active';
 if org is null then raise exception 'Active report employee required' using errcode='42501';end if;
 manager:=momo_reports_private.actor_permission(actor,'reports.manage');
 select coalesce(bool_or(true),false),coalesce(bool_or(a.can_edit),false) into viewer,editor from public.report_assignments a join public.report_departments d on d.id=a.department_id and d.organization_id=a.organization_id
  where a.organization_id=org and a.user_id=actor and d.active and d.template_key in('management','marketing','online_sales','retail','finance');
 return jsonb_build_object('can_view',manager or viewer,'can_edit',manager or editor,'can_manage',manager);
end $$;
create function momo_reports_private.set_department_access(payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();org uuid:=public.current_organization_id();employee uuid;access jsonb;expected jsonb;current_access jsonb:='{}';departments jsonb:='{}';kind text;department uuid;level text;
begin
 perform momo_employee_private.require_live_session();
 if org is null or not momo_reports_private.actor_permission(actor,'reports.manage') then raise exception 'Report management denied' using errcode='42501';end if;
 if jsonb_typeof(payload) is distinct from 'object' or exists(select 1 from jsonb_object_keys(payload) k where k not in('user_id','access','expected')) or jsonb_typeof(payload->'user_id') is distinct from 'string' or payload->>'user_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Invalid access payload' using errcode='22023';end if;
 employee:=(payload->>'user_id')::uuid;access:=payload->'access';expected:=payload->'expected';
 if employee=actor then raise exception 'Owner access cannot be edited' using errcode='42501';end if;
 if jsonb_typeof(access) is distinct from 'object' or jsonb_typeof(expected) is distinct from 'object' then raise exception 'Full access and expected levels required' using errcode='22023';end if;
 if exists(select 1 from jsonb_object_keys(access) k where k not in('management','marketing','online_sales','retail','finance')) or exists(select 1 from jsonb_object_keys(expected) k where k not in('management','marketing','online_sales','retail','finance')) then raise exception 'Unsupported access scope' using errcode='22023';end if;
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  if jsonb_typeof(access->kind) is distinct from 'string' or access->>kind not in('none','view','edit') or jsonb_typeof(expected->kind) is distinct from 'string' or expected->>kind not in('none','view','edit') then raise exception 'Full valid access levels required' using errcode='22023';end if;
 end loop;
 perform 1 from public.profiles p where p.id=actor and p.organization_id=org and p.status='active' for share;
 if not found then raise exception 'Report management revoked' using errcode='42501';end if;
 perform 1 from public.profiles p where p.id=employee and p.organization_id=org and p.status='active' for update;
 if not found then raise exception 'Active employee not found' using errcode='P0002';end if;
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  select d.id into department from public.report_departments d where d.organization_id=org and d.template_key=kind and d.active;
  if department is null then raise exception 'Canonical report type unavailable' using errcode='P0002';end if;
  departments:=departments||jsonb_build_object(kind,department);
  select case when a.can_edit then 'edit' else 'view' end into level from public.report_assignments a where a.organization_id=org and a.department_id=department and a.user_id=employee;
  current_access:=current_access||jsonb_build_object(kind,coalesce(level,'none'));
 end loop;
 if current_access<>expected then raise exception 'Report access changed; reload employee access' using errcode='40001';end if;
 perform momo_employee_private.require_live_session();
 if not momo_reports_private.actor_permission(actor,'reports.manage') then raise exception 'Report management revoked' using errcode='42501';end if;
 foreach kind in array array['management','marketing','online_sales','retail','finance'] loop
  department:=(departments->>kind)::uuid;level:=access->>kind;
  if level='none' then delete from public.report_assignments where organization_id=org and department_id=department and user_id=employee;
  elsif level<>current_access->>kind then
   insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by) values(org,department,employee,level='edit',actor)
   on conflict(department_id,user_id) do update set can_edit=excluded.can_edit,assigned_by=excluded.assigned_by,updated_at=now();
  end if;
 end loop;
 return jsonb_build_object('user_id',employee,'access',access);
end $$;
create function public.report_set_department_access(payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select momo_reports_private.set_department_access(payload) $$;

-- Only aggregate operational ERP values. Customer/operator/contact fields never leave SQL.
create function momo_reports_private.erp_period_summary(org uuid,kind text,starts date,ends date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare first_at timestamptz:=starts::timestamp at time zone 'Asia/Ulaanbaatar';last_at timestamptz:=(ends+1)::timestamp at time zone 'Asia/Ulaanbaatar';order_count bigint;delivered_count bigint;cancelled_count bigint;revenue numeric;lead_count bigint;income numeric;expense numeric;metrics jsonb;daily jsonb;
begin
 if kind='retail' then
  return jsonb_build_object('from',starts,'to',ends,'metrics',jsonb_build_array(
   jsonb_build_object('key','revenue','label','Шууд борлуулалтын орлого','unit','₮','actual',null,'available',false,'source','unavailable'),
   jsonb_build_object('key','transactions','label','Шууд худалдан авалт','unit','тоо','actual',null,'available',false,'source','unavailable')),'series','[]'::jsonb);
 end if;
 select count(*) filter(where o.created_at>=first_at and o.created_at<last_at),count(*) filter(where o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at),count(*) filter(where o.status='cancelled' and o.created_at>=first_at and o.created_at<last_at),coalesce(sum(o.product_total) filter(where o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at),0)
 into order_count,delivered_count,cancelled_count,revenue from public.orders o where o.organization_id=org and not o.is_demo and
  (kind in('management','finance') or kind='online_sales' and (o.facebook_page_id is not null or o.lead_id is not null) or kind='marketing' and (o.facebook_page_id is not null or exists(select 1 from public.leads l where l.id=o.lead_id and l.organization_id=org and l.facebook_page_id is not null)));
 select count(*) into lead_count from public.leads l where l.organization_id=org and not l.is_demo and l.created_at>=first_at and l.created_at<last_at and (kind<>'marketing' or l.facebook_page_id is not null);
 select coalesce(sum(f.amount) filter(where f.entry_type='income'),0),coalesce(sum(f.amount) filter(where f.entry_type='expense'),0) into income,expense from public.finance_entries f where f.organization_id=org and not f.is_demo and f.occurred_at>=first_at and f.occurred_at<last_at;
 if kind='finance' then metrics:=jsonb_build_array(jsonb_build_object('key','income','label','Бүртгэсэн орлого','unit','₮','actual',income,'available',true,'source','erp'),jsonb_build_object('key','expenses','label','Бүртгэсэн зарлага','unit','₮','actual',expense,'available',true,'source','erp'),jsonb_build_object('key','net_cashflow','label','Орлого − зарлага','unit','₮','actual',income-expense,'available',true,'source','erp'));
 else
  metrics:=jsonb_build_array(jsonb_build_object('key','orders','label','Үүссэн захиалга','unit','тоо','actual',order_count,'available',true,'source','erp'),jsonb_build_object('key','delivered','label','Хүргэгдсэн захиалга','unit','тоо','actual',delivered_count,'available',true,'source','erp'),jsonb_build_object('key','cancelled','label','Цуцлагдсан захиалга','unit','тоо','actual',cancelled_count,'available',true,'source','erp'),jsonb_build_object('key','revenue','label','Хүргэгдсэн захиалгын орлого','unit','₮','actual',revenue,'available',true,'source','erp'),jsonb_build_object('key','leads','label','Бүртгэсэн дугаар / хандалт','unit','тоо','actual',lead_count,'available',true,'source','erp'));
  if kind='management' then metrics:=metrics||jsonb_build_array(jsonb_build_object('key','income','label','Бүртгэсэн орлого','unit','₮','actual',income,'available',true,'source','erp'),jsonb_build_object('key','expenses','label','Бүртгэсэн зарлага','unit','₮','actual',expense,'available',true,'source','erp'),jsonb_build_object('key','net_cashflow','label','Орлого − зарлага','unit','₮','actual',income-expense,'available',true,'source','erp'));end if;
  if kind='marketing' then metrics:=metrics||jsonb_build_array(jsonb_build_object('key','ad_spend','label','Бүүстийн зардал','unit','₮','actual',null,'available',false,'source','unavailable'),jsonb_build_object('key','ad_spend_usd','label','Бүүстийн зардал','unit','$','actual',null,'available',false,'source','unavailable'),jsonb_build_object('key','views','label','Нийт үзэлт','unit','тоо','actual',null,'available',false,'source','unavailable'),jsonb_build_object('key','content','label','Бэлтгэсэн контент','unit','тоо','actual',null,'available',false,'source','unavailable'));end if;
 end if;
 with days as(select d::date as sales_day from generate_series(starts::timestamp,ends::timestamp,interval '1 day') d),
 orders as(select (o.created_at at time zone 'Asia/Ulaanbaatar')::date as sales_day,count(*) n,count(*) filter(where o.status='cancelled') cancelled from public.orders o where o.organization_id=org and not o.is_demo and o.created_at>=first_at and o.created_at<last_at and (kind in('management','finance') or kind='online_sales' and(o.facebook_page_id is not null or o.lead_id is not null) or kind='marketing' and(o.facebook_page_id is not null or exists(select 1 from public.leads l where l.id=o.lead_id and l.organization_id=org and l.facebook_page_id is not null))) group by 1),
 delivered as(select (coalesce(o.delivered_at,o.updated_at) at time zone 'Asia/Ulaanbaatar')::date as sales_day,count(*) n,sum(o.product_total) revenue from public.orders o where o.organization_id=org and not o.is_demo and o.status='delivered' and coalesce(o.delivered_at,o.updated_at)>=first_at and coalesce(o.delivered_at,o.updated_at)<last_at and (kind in('management','finance') or kind='online_sales' and(o.facebook_page_id is not null or o.lead_id is not null) or kind='marketing' and(o.facebook_page_id is not null or exists(select 1 from public.leads l where l.id=o.lead_id and l.organization_id=org and l.facebook_page_id is not null))) group by 1),
 leads as(select (l.created_at at time zone 'Asia/Ulaanbaatar')::date as sales_day,count(*) n from public.leads l where l.organization_id=org and not l.is_demo and l.created_at>=first_at and l.created_at<last_at and(kind<>'marketing' or l.facebook_page_id is not null) group by 1),
 cash as(select (f.occurred_at at time zone 'Asia/Ulaanbaatar')::date as sales_day,sum(f.amount) filter(where f.entry_type='income') income,sum(f.amount) filter(where f.entry_type='expense') expenses from public.finance_entries f where f.organization_id=org and not f.is_demo and f.occurred_at>=first_at and f.occurred_at<last_at group by 1)
 select coalesce(jsonb_agg(jsonb_build_object('date',d.sales_day,'orders',case when kind<>'finance' then coalesce(o.n,0) end,'delivered',case when kind<>'finance' then coalesce(v.n,0) end,'cancelled',case when kind<>'finance' then coalesce(o.cancelled,0) end,'revenue',case when kind<>'finance' then coalesce(v.revenue,0) end,'leads',case when kind<>'finance' then coalesce(l.n,0) end,'income',case when kind in('management','finance') then coalesce(c.income,0) end,'expenses',case when kind in('management','finance') then coalesce(c.expenses,0) end,'net_cashflow',case when kind in('management','finance') then coalesce(c.income,0)-coalesce(c.expenses,0) end) order by d.sales_day),'[]') into daily from days d left join orders o using(sales_day) left join delivered v using(sales_day) left join leads l using(sales_day) left join cash c using(sales_day);
 return jsonb_build_object('from',starts,'to',ends,'metrics',metrics,'series',daily);
end $$;
create function momo_reports_private.source_report_rows(org uuid,department uuid,kind text,starts date,ends date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare amount integer;rows jsonb;
begin
 select count(*) into amount from public.periodic_reports r where r.organization_id=org and r.department_id=department and r.period_type=kind and r.period_end>=starts and r.period_start<=ends;
 if amount>500 then raise exception 'Too many source reports; narrow the date range' using errcode='22023';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'department_id',r.department_id,'period_type',r.period_type,'period_start',r.period_start,'period_end',r.period_end,'title',d.name||' · '||r.period_start::text,'data',jsonb_build_object('metrics',coalesce(r.data->'metrics','[]'::jsonb),'summary',coalesce(r.data->>'summary',''),'completed',coalesce(r.data->>'completed',''),'issues',coalesce(r.data->>'issues',''),'next_plan',coalesce(r.data->>'next_plan',''),'actions',coalesce((select jsonb_agg(jsonb_build_object('title',a->>'title','due_date',a->>'due_date','status',a->>'status')) from jsonb_array_elements(coalesce(r.data->'actions','[]'::jsonb)) a),'[]'::jsonb))) order by r.period_start,r.id),'[]'::jsonb) into rows
 from public.periodic_reports r join public.report_departments d on d.id=r.department_id and d.organization_id=r.organization_id where r.organization_id=org and r.department_id=department and r.period_type=kind and r.period_end>=starts and r.period_start<=ends;
 return jsonb_build_object('rows',rows,'total',amount);
end $$;
create function momo_reports_private.data_summary(payload jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare org uuid:=public.current_organization_id();department public.report_departments;starts date;ends date;previous_start date;previous_end date;kind text;current_data jsonb;previous_data jsonb;manual jsonb;components jsonb:='[]';component record;warnings jsonb:='[]';
begin
 perform momo_employee_private.require_live_session();
 if org is null or jsonb_typeof(payload) is distinct from 'object' then raise exception 'Report access denied' using errcode='42501';end if;
 if exists(select 1 from jsonb_object_keys(payload) k where k not in('department_id','from','to','period_kind')) or jsonb_typeof(payload->'department_id') is distinct from 'string' or payload->>'department_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or jsonb_typeof(payload->'from') is distinct from 'string' or jsonb_typeof(payload->'to') is distinct from 'string' then raise exception 'Invalid report range' using errcode='22023';end if;
 if payload->>'from' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or payload->>'to' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Invalid calendar dates' using errcode='22023';end if;
 begin starts:=(payload->>'from')::date;ends:=(payload->>'to')::date;exception when datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid calendar dates' using errcode='22023';end;
 if starts::text<>payload->>'from' or ends::text<>payload->>'to' or ends<starts or ends-starts>3660 then raise exception 'Invalid or excessive report range' using errcode='22023';end if;
 kind:=coalesce(payload->>'period_kind','weekly');if kind not in('weekly','monthly','quarterly') then raise exception 'Invalid source period kind' using errcode='22023';end if;
 select * into department from public.report_departments d where d.id=(payload->>'department_id')::uuid and d.organization_id=org and d.active and d.template_key in('management','marketing','online_sales','retail','finance');
 if not found or not momo_reports_private.can_department(department.id,false) then raise exception 'Report department access denied' using errcode='42501';end if;
 previous_end:=starts-1;previous_start:=starts-(ends-starts+1);
 current_data:=momo_reports_private.erp_period_summary(org,department.template_key,starts,ends);previous_data:=momo_reports_private.erp_period_summary(org,department.template_key,previous_start,previous_end);
 manual:=momo_reports_private.source_report_rows(org,department.id,kind,starts,ends);
 if department.template_key='management' then
  for component in select d.* from public.report_departments d where d.organization_id=org and d.active and d.template_key in('marketing','online_sales','retail','finance') order by case d.template_key when 'marketing' then 1 when 'online_sales' then 2 when 'retail' then 3 else 4 end loop
   components:=components||jsonb_build_array(jsonb_build_object('department',jsonb_build_object('id',component.id,'name',component.name,'template_key',component.template_key))||momo_reports_private.source_report_rows(org,component.id,kind,starts,ends));
  end loop;
  warnings:=warnings||jsonb_build_array('Нэгдсэн орлогыг ERP захиалгаас шууд тооцсон. Албадын давхардсан орлогыг хооронд нь нэмээгүй.');
 end if;
 if department.template_key<>'retail' then warnings:=warnings||jsonb_build_array('Захиалгыг үүссэн огноогоор, орлогыг хүргэсэн огноогоор тооцов. Хүргэсэн огноогүй хуучин мөрд шинэчилсэн огноог ашиглана.');end if;
 if department.template_key='retail' then warnings:=warnings||jsonb_build_array('Шууд борлуулалтын POS/суваг батлах өгөгдөл ERP-д байхгүй. Холбоосгүй захиалгыг шууд борлуулалт гэж таамаглаагүй; гараар бүртгэсэн тайланг ашиглана.');end if;
 if department.template_key='online_sales' then warnings:=warnings||jsonb_build_array('Автомат цахим борлуулалтад Page эсвэл дугаарын холбоостой захиалгыг хамруулсан.');end if;
 if department.template_key='marketing' then warnings:=warnings||jsonb_build_array('Маркетингийн автомат үзүүлэлт нь Page-тай холбоотой ERP бүртгэл. Бүүст, үзэлт, контентыг гадны үйлчилгээ дуудахгүй тул 0 гэж таамаглаагүй; гараар бүртгэсэн утга хэвээр.');end if;
 return jsonb_build_object('source','momo_erp','timezone','Asia/Ulaanbaatar','generated_at',now(),'department',jsonb_build_object('id',department.id,'name',department.name,'template_key',department.template_key),'from',starts,'to',ends,'current',current_data-'series','previous',previous_data-'series','series',current_data->'series','manual',manual,'components',components,'warnings',warnings);
end $$;
create function public.report_data_summary(payload jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$ select momo_reports_private.data_summary(payload) $$;

revoke all on function momo_reports_private.set_department_access(jsonb),momo_reports_private.erp_period_summary(uuid,text,date,date),momo_reports_private.source_report_rows(uuid,uuid,text,date,date),momo_reports_private.data_summary(jsonb) from public,anon,authenticated,service_role;
grant execute on function momo_reports_private.set_department_access(jsonb),momo_reports_private.data_summary(jsonb) to authenticated;
revoke all on function public.report_set_department_access(jsonb),public.report_data_summary(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.report_set_department_access(jsonb),public.report_data_summary(jsonb) to authenticated;
-- Existing private function ACLs and the legacy two-type report_set_access RPC remain intact.
