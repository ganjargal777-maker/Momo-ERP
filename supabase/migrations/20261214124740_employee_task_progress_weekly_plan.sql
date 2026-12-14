-- Extend the existing private task records; installation never edits task data.
create table momo_employee_private.task_plan_baselines(signature text primary key,definition text not null,acl text);
alter table momo_employee_private.task_plan_baselines enable row level security;
revoke all on momo_employee_private.task_plan_baselines from public,anon,authenticated,service_role;
insert into momo_employee_private.task_plan_baselines
select signature,pg_get_functiondef(signature::regprocedure),(select proacl::text from pg_proc where oid=signature::regprocedure)
from unnest(array[
 'momo_employee_private.can_assign(jsonb,jsonb)',
 'momo_employee_private.visible(jsonb,momo_employee_private.records)',
 'momo_employee_private.save(text,jsonb)',
 'momo_employee_private.export_record(momo_employee_private.records)',
 'momo_employee_private.context()'
]) signature;

-- A broad permission is still bounded by the current organization management
-- scope. Heads use their explicitly delegated team; Managers their departments.
create function momo_employee_private.task_in_scope(a jsonb,b jsonb,code text)
returns boolean language sql stable set search_path='' as $$
 select coalesce(code=any(array['social.tasks.read','social.tasks.create','social.tasks.update','social.tasks.assign','social.tasks.assign_heads'])
 and momo_employee_private.in_scope(a,b,code)
 and (a->>'id'=b->>'id'
 or momo_employee_private.management_level((a->>'id')::uuid)>=3
 or momo_employee_private.management_level((a->>'id')::uuid) in(1,2)
 and momo_employee_private.scope_employee_allowed((a->>'id')::uuid,(b->>'id')::uuid)),false)
$$;

do $patch$ declare definition text;needle text;begin
 select b.definition into definition from momo_employee_private.task_plan_baselines b where signature='momo_employee_private.can_assign(jsonb,jsonb)';
 definition:=replace(definition,E'\r\n',E'\n');
 if position('momo_employee_private.in_scope(a, b,' in definition)>0 then
  definition:=replace(definition,'momo_employee_private.in_scope(a, b,','momo_employee_private.task_in_scope(a, b,');
 elsif position('momo_employee_private.in_scope(a,b,' in definition)>0 then
  definition:=replace(definition,'momo_employee_private.in_scope(a,b,','momo_employee_private.task_in_scope(a,b,');
 else raise exception 'Task assignment predecessor requires review';end if;
 definition:=replace(definition,' IMMUTABLE',' STABLE');execute definition;

 select b.definition into definition from momo_employee_private.task_plan_baselines b where signature='momo_employee_private.visible(jsonb,momo_employee_private.records)';
 definition:=replace(definition,E'\r\n',E'\n');
 needle:='elsif r.kind=''task'' then return momo_employee_private.in_scope(a,b,''social.tasks.read'') or
  (r.created_by=(a->>''id'')::uuid and momo_employee_private.has(a,''social.tasks.read''));';
 if position(needle in definition)=0 then raise exception 'Task visibility predecessor requires review';end if;
 execute replace(definition,needle,'elsif r.kind=''task'' then return momo_employee_private.task_in_scope(a,b,''social.tasks.read'');');

 select b.definition into definition from momo_employee_private.task_plan_baselines b where signature='momo_employee_private.save(text,jsonb)';
 definition:=replace(definition,E'\r\n',E'\n');
 needle:='when ''task'' then array[''title'',''description'',''assignee_id'',''due_date'',''status'']';
 if position(needle in definition)=0 then raise exception 'Task payload predecessor requires review';end if;
 definition:=replace(definition,needle,'when ''task'' then array[''title'',''description'',''assignee_id'',''due_date'',''status'',''progress_percent'']');
 needle:='if target<>actor_id or (body-''status'')<>(old.data-''status'') or not momo_employee_private.in_scope(a,b,''social.tasks.update'') then';
 if position(needle in definition)=0 then raise exception 'Assigned task progress predecessor requires review';end if;
 definition:=replace(definition,needle,'if target<>actor_id or (body-array[''status'',''progress_percent'',''completed_at''])<>(old.data-array[''status'',''progress_percent'',''completed_at'']) or not momo_employee_private.task_in_scope(a,b,''social.tasks.update'') then');
 needle:='momo_employee_private.in_scope(a,momo_employee_private.subject_descriptor(old.subject_id),''social.tasks.update'')';
 if position(needle in definition)=0 then raise exception 'Task update predecessor requires review';end if;
 definition:=replace(definition,needle,'momo_employee_private.task_in_scope(a,momo_employee_private.subject_descriptor(old.subject_id),''social.tasks.update'')');
 needle:='    elsif record_kind=''leave'' then';
 if position(needle in definition)=0 then raise exception 'Task validation predecessor requires review';end if;
 definition:=replace(definition,needle,$body$
      if body ? 'progress_percent' and (jsonb_typeof(body->'progress_percent') is distinct from 'number'
        or (body->>'progress_percent')::numeric<>trunc((body->>'progress_percent')::numeric)
        or (body->>'progress_percent')::numeric not between 0 and 100) then
        raise exception 'Task progress must be an integer between 0 and 100' using errcode='22023';end if;
      if body->>'status'='done' then
        body:=body||jsonb_build_object('progress_percent',100);
        if creating or old.data->>'status' is distinct from 'done' then body:=body||jsonb_build_object('completed_at',clock_timestamp());end if;
      else
        if old.data->>'status'='done' then
          body:=body-'completed_at';
          if not(payload?'progress_percent') then body:=body||jsonb_build_object('progress_percent',0);end if;
        end if;
        if body->>'progress_percent'='100' then raise exception 'Completed progress requires done status' using errcode='22023';end if;
        if creating and not(body?'progress_percent') then body:=body||jsonb_build_object('progress_percent',0);end if;
      end if;
    elsif record_kind='leave' then$body$);
 execute definition;

 select b.definition into definition from momo_employee_private.task_plan_baselines b where signature='momo_employee_private.export_record(momo_employee_private.records)';
 definition:=replace(definition,E'\r\n',E'\n');
 needle:='r.data || jsonb_build_object(';
 if position(needle in definition)=0 then raise exception 'Task export predecessor requires review';end if;
 definition:=replace(definition,needle,'r.data || case when r.kind=''task'' then jsonb_build_object(''progress_percent'',case when r.data->>''status''=''done'' then 100 when r.data?''progress_percent'' then (r.data->>''progress_percent'')::integer when r.data->>''status''=''planned'' then 0 else null end,''completed_at'',r.data->>''completed_at'') else ''{}''::jsonb end || jsonb_build_object(');
 execute definition;

 select b.definition into definition from momo_employee_private.task_plan_baselines b where signature='momo_employee_private.context()';
 definition:=replace(definition,E'\r\n',E'\n');
 execute replace(definition,'FUNCTION momo_employee_private.context(','FUNCTION momo_employee_private.task_plan_base_context(');
end $patch$;

create or replace function momo_employee_private.context() returns jsonb
language sql stable security definer set search_path='' as $$
 select momo_employee_private.task_plan_base_context()||jsonb_build_object('task_progress_supported',true,'task_week_supported',true,'task_scope_notice',case when momo_employee_private.management_level(auth.uid())=1 and not exists(select 1 from momo_employee_private.delegation_configs c where c.principal_id=auth.uid() and cardinality(c.employee_ids)>0) then 'Багийн ажилтнуудын хүрээ тохируулаагүй байна. Admin / Менежер Тохиргоо → Эрх олгох хязгаар хэсэгт хариуцах багийг сонгоно.' else null end)
$$;

create function momo_employee_private.task_week_row(r momo_employee_private.records) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',r.id,'title',r.data->>'title','assignee_label',momo_employee_private.subject_descriptor(r.subject_id)->>'name',
 'department',momo_employee_private.subject_descriptor(r.subject_id)->>'department','due_date',r.data->>'due_date',
 'status',r.data->>'status','progress_percent',case when r.data->>'status'='done' then 100 when r.data?'progress_percent' then (r.data->>'progress_percent')::integer when r.data->>'status'='planned' then 0 else null end,
 'completed_at',r.data->>'completed_at')
$$;

create function momo_employee_private.task_week(week_start date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();today date:=(clock_timestamp() at time zone 'Asia/Ulaanbaatar')::date;
 start_value date;bucket integer;rows_value jsonb;outcome jsonb;total_value integer;done_value integer;running_value integer;overdue_value integer;known_value integer;completed_value integer;unknown_value integer;average_value numeric;
begin
 if week_start is null or not isfinite(week_start) or week_start not between date '2000-01-01' and date '2100-12-31' or extract(isodow from week_start)<>1 then
  raise exception 'A Monday week_start is required' using errcode='22023';end if;
 if not momo_employee_private.has(a,'social.tasks.read') then raise exception 'Task read permission required' using errcode='42501';end if;
 outcome:=jsonb_build_object('week_start',week_start,'week_end',week_start+6,'scope_label',
 case when a->'scopes'->>'social.tasks.read'='own' or momo_employee_private.management_level(auth.uid())=0 then 'Өөрийн ажил'
 when momo_employee_private.management_level(auth.uid())=1 then 'Хариуцсан баг'
 when momo_employee_private.management_level(auth.uid())=2 then 'Хариуцсан алба' when a->'scopes'->>'social.tasks.read'='department' then 'Өөрийн хэлтэс' else 'Байгууллагын зөвшөөрөгдсөн ажил' end);
 for bucket in -1..1 loop
  start_value:=week_start+bucket*7;
  with visible_rows as(
   select r.* from momo_employee_private.records r where r.organization_id=(a->>'organization_id')::uuid and r.kind='task'
    and momo_employee_private.visible(a,r)
    and ((nullif(r.data->>'due_date',''))::date between start_value and start_value+6
     or nullif(r.data->>'completed_at','')::timestamptz at time zone 'Asia/Ulaanbaatar' >=start_value::timestamp
      and nullif(r.data->>'completed_at','')::timestamptz at time zone 'Asia/Ulaanbaatar' <(start_value+7)::timestamp
      and nullif(r.data->>'completed_at','')::timestamptz<=clock_timestamp()
     or bucket=0 and r.data->>'status'<>'done' and (r.data->>'due_date' is null or nullif(r.data->>'due_date','')::date<week_start))
  ), limited as(select * from visible_rows order by coalesce(data->>'due_date','9999'),created_at,id limit 200)
  select coalesce((select jsonb_agg(momo_employee_private.task_week_row(q) order by coalesce(q.data->>'due_date','9999'),q.created_at,q.id) from limited q),'[]'),
   count(*)::integer,count(*) filter(where data->>'status'='done')::integer,
   count(*) filter(where data->>'status' in('in_progress','review'))::integer,
   count(*) filter(where data->>'status'<>'done' and nullif(data->>'due_date','')::date<today)::integer,
   count(*) filter(where data?'progress_percent' or data->>'status' in('planned','done'))::integer,
   round(avg(case when data->>'status'='done' then 100 when data?'progress_percent' then (data->>'progress_percent')::numeric when data->>'status'='planned' then 0 end),1),
   count(*) filter(where data->>'status'='done' and nullif(data->>'completed_at','')::timestamptz<=clock_timestamp() and (nullif(data->>'completed_at','')::timestamptz at time zone 'Asia/Ulaanbaatar')::date between start_value and start_value+6)::integer,
   count(*) filter(where data->>'status'='done' and (nullif(data->>'completed_at','') is null or nullif(data->>'completed_at','')::timestamptz>clock_timestamp()))::integer
  into rows_value,total_value,done_value,running_value,overdue_value,known_value,average_value,completed_value,unknown_value from visible_rows;
  outcome:=outcome||jsonb_build_object(case bucket when -1 then 'previous' when 0 then 'current' else 'next' end,rows_value,
   case bucket when -1 then 'previous_summary' when 0 then 'summary' else 'next_summary' end,
   jsonb_build_object('total',total_value,'done',done_value,'in_progress',running_value,'overdue',overdue_value,'average_progress',average_value,'known_progress',known_value,'completed_in_period',completed_value,'unknown_completion_date',unknown_value,'truncated',total_value>200));
 end loop;
 return outcome;
end $$;
create function public.employee_task_week(week_start date) returns jsonb
language sql stable security invoker set search_path='' as $$select momo_employee_private.task_week($1)$$;
revoke all on function momo_employee_private.task_in_scope(jsonb,jsonb,text),momo_employee_private.task_plan_base_context(),
 momo_employee_private.task_week_row(momo_employee_private.records),momo_employee_private.task_week(date),public.employee_task_week(date) from public,anon,authenticated,service_role;
grant execute on function momo_employee_private.task_week(date),public.employee_task_week(date) to authenticated;
notify pgrst,'reload schema';

