// Execute ONLY in the owned isolated combined Auth/application backup restore.
// Everything is synthetic and transaction rolled back. No source identity,
// business row, password, email, or JWT is returned in this probe's output.
export const EMPLOYEE_SOCIAL_RESTORE_CHECKS=Object.freeze([
  'real_restored_Auth_trigger_creates_active_profiles',
  'roleless_employee_context_and_narrow_directory',
  'foreign_organization_and_external_reviewer_excluded',
  'reviewer_legacy_Messenger_permission_preserved',
  'finance_draft_private_and_developer_denied',
  'published_payslip_recipient_only',
  'department_head_approves_other_employee_leave',
  'self_leave_approval_denied',
  'inactive_employee_denied',
  'all_synthetic_social_Auth_and_business_writes_rolled_back',
]);
export function employeeSocialBackupProbeSql(){return `BEGIN;
DO $social_restore$
declare org uuid:=gen_random_uuid();foreign_org uuid:=gen_random_uuid();emp uuid:=gen_random_uuid();
 fin uuid:=gen_random_uuid();head uuid:=gen_random_uuid();dev uuid:=gen_random_uuid();reviewer uuid:=gen_random_uuid();outsider uuid:=gen_random_uuid();
 admin_role uuid:=gen_random_uuid();reviewer_role uuid:=gen_random_uuid();u uuid;claims jsonb;c jsonb;pay jsonb;l jsonb;blocked boolean;
begin
 if current_setting('session_replication_role')<>'origin' then raise exception 'social_restore_replication_mode';end if;
 insert into public.organizations(id,name,slug) values(org,'ISOLATED SYNTHETIC SOCIAL RESTORE','social-restore-'||org::text),
  (foreign_org,'ISOLATED SYNTHETIC FOREIGN RESTORE','social-restore-'||foreign_org::text);
 foreach u in array array[emp,fin,head,dev,reviewer,outsider] loop
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
   values(u,'synthetic-'||u::text||'@example.invalid',clock_timestamp(),
    jsonb_build_object('organization_id',case when u=outsider then foreign_org else org end),
    jsonb_build_object('first_name','Synthetic','last_name','Social','organization_id',gen_random_uuid()));
 end loop;
 if (select count(*) from public.profiles where id=any(array[emp,fin,head,dev,reviewer,outsider]) and status='active')<>6
  or not exists(select 1 from public.profiles where id=emp and organization_id=org)
  then raise exception 'social_restore_real_profile_trigger';end if;
 update public.profiles set department='SYNTHETIC DEPARTMENT' where id=any(array[emp,fin,head,dev,reviewer]);
 insert into public.roles(id,organization_id,name,is_system) values(admin_role,org,'Admin',true),(reviewer_role,org,'Meta App Reviewer',false);
 insert into public.role_permissions(role_id,permission_code) values(admin_role,'users.manage'),(reviewer_role,'social_inbox.read');
 insert into public.user_roles(user_id,role_id) values(dev,admin_role),(reviewer,reviewer_role);
 insert into momo_employee_private.memberships(user_id,organization_id,role_code,department_name,assigned_by)
 values(fin,org,'finance','SYNTHETIC DEPARTMENT',dev),(head,org,'department_head','SYNTHETIC DEPARTMENT',dev);
 perform set_config('request.jwt.claim.sub',emp::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',emp,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 c:=public.employee_social_context();
 if c->'actor'->>'role'<>'employee' or jsonb_array_length(c->'members')<>4
  or exists(select 1 from jsonb_array_elements(c->'members') m where m ? 'email' or m ? 'phone' or m->>'id' in(reviewer::text,outsider::text))
  then raise exception 'social_restore_directory_boundary';end if;
 l:=public.employee_social_save('leave',jsonb_build_object('starts_on','2026-12-20','ends_on','2026-12-21','reason','Synthetic backup probe'));
 blocked:=false;begin perform public.employee_social_save('leave',jsonb_build_object('id',l->>'id','version',l->'version','status','approved'));
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_self_leave_approval';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',reviewer::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',reviewer,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 if not public.has_permission('social_inbox.read') then raise exception 'social_restore_reviewer_legacy_permission';end if;
 blocked:=false;begin perform public.employee_social_context();exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_reviewer_context';end if;
 blocked:=false;begin perform public.employee_social_list('payroll');exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_reviewer_private_list';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',fin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',fin,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 pay:=public.employee_social_save('payroll',jsonb_build_object('user_id',emp,'period','2026-12','base_amount',1000,'additions',200,'deductions',50));
 if pay->>'status'<>'draft' or (pay->>'net_amount')::numeric<>1150 then raise exception 'social_restore_payroll_arithmetic';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',dev::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',dev,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 if public.employee_social_context()->'actor'->>'role'<>'developer' or jsonb_array_length(public.employee_social_list('payroll'))<>0 then raise exception 'social_restore_developer_salary_boundary';end if;
 blocked:=false;begin perform public.employee_social_save('payroll',jsonb_build_object('id',pay->>'id','version',pay->'version','status','published'));
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_developer_payroll_mutation';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',emp::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',emp,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 if jsonb_array_length(public.employee_social_list('payroll'))<>0 then raise exception 'social_restore_payroll_draft_leak';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',fin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',fin,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 pay:=public.employee_social_save('payroll',jsonb_build_object('id',pay->>'id','version',pay->'version','status','published'));
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',emp::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',emp,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 if jsonb_array_length(public.employee_social_list('payroll'))<>1 then raise exception 'social_restore_private_payslip_delivery';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',head::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',head,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 l:=public.employee_social_save('leave',jsonb_build_object('id',l->>'id','version',l->'version','status','approved'));
 if l->>'status'<>'approved' then raise exception 'social_restore_head_approval';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',outsider::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 if jsonb_array_length(public.employee_social_list('payroll'))<>0 or jsonb_array_length(public.employee_social_list('leave'))<>0
 then raise exception 'social_restore_foreign_isolation';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claims','{}',true);
 update public.profiles set status='disabled' where id=emp;
 perform set_config('request.jwt.claim.sub',emp::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',emp,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 blocked:=false;begin perform public.employee_social_context();exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_inactive_staff';end if;
 RESET ROLE;
end $social_restore$;
SELECT 'EMPLOYEE_SOCIAL_RESTORED_AUTH_PROBES_PASS';
ROLLBACK;
`;}
