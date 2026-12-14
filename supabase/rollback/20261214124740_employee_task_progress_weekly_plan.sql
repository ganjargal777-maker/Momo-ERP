-- Restore exact previous code while retaining every task, progress, timestamp and audit row.
do $$declare b record;begin
 if (select count(*) from momo_employee_private.task_plan_baselines)<>5 then raise exception 'Exact task plan baseline required';end if;
 for b in select * from momo_employee_private.task_plan_baselines order by signature loop execute b.definition;end loop;
end $$;
drop function public.employee_task_week(date);
drop function momo_employee_private.task_week(date);
drop function momo_employee_private.task_week_row(momo_employee_private.records);
drop function momo_employee_private.task_plan_base_context();
drop function momo_employee_private.task_in_scope(jsonb,jsonb,text);
notify pgrst,'reload schema';

