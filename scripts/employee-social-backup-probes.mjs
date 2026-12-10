// Execute ONLY in the owned isolated combined Auth/application backup restore.
// Everything is synthetic and transaction rolled back. No source identity,
// business row, password, email, or JWT is returned in this probe's output.
export const EMPLOYEE_SOCIAL_RESTORE_CHECKS=Object.freeze([
  'real_restored_Auth_trigger_creates_active_profiles',
  'roleless_employee_context_and_narrow_directory',
  'foreign_organization_and_external_reviewer_excluded',
  'reviewer_legacy_Messenger_permission_preserved',
  'finance_draft_private_and_developer_denied',
  'unified_public_Settings_roles_and_permission_local_scopes',
  'legacy_self_role_edit_guard_restored',
  'configured_Owner_only_protected_Settings_permissions',
  'published_payslip_recipient_only',
  'department_head_approves_other_employee_leave',
  'self_leave_approval_denied',
  'inactive_employee_denied',
  'all_synthetic_social_Auth_and_business_writes_rolled_back',
]);
export function employeeSocialBackupProbeSql(){return `BEGIN;
DO $social_restore$
declare org uuid:=gen_random_uuid();foreign_org uuid:=gen_random_uuid();emp uuid:=gen_random_uuid();
 fin uuid:=gen_random_uuid();head uuid:=gen_random_uuid();dev uuid:=gen_random_uuid();reviewer uuid:=gen_random_uuid();outsider uuid:=gen_random_uuid();director uuid:=gen_random_uuid();
 admin_role uuid:=gen_random_uuid();reviewer_role uuid:=gen_random_uuid();u uuid;claims jsonb;c jsonb;pay jsonb;l jsonb;custom jsonb;blocked boolean;
begin
 if current_setting('session_replication_role')<>'origin' then raise exception 'social_restore_replication_mode';end if;
 insert into public.organizations(id,name,slug) values(org,'ISOLATED SYNTHETIC SOCIAL RESTORE','social-restore-'||org::text),
  (foreign_org,'ISOLATED SYNTHETIC FOREIGN RESTORE','social-restore-'||foreign_org::text);
 foreach u in array array[emp,fin,head,dev,reviewer,outsider,director] loop
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
   values(u,'synthetic-'||u::text||'@example.invalid',clock_timestamp(),
    jsonb_build_object('organization_id',case when u=outsider then foreign_org else org end),
    jsonb_build_object('first_name','Synthetic','last_name','Social','organization_id',gen_random_uuid()));
 end loop;
 if (select count(*) from public.profiles where id=any(array[emp,fin,head,dev,reviewer,outsider,director]) and status='active')<>7
  or not exists(select 1 from public.profiles where id=emp and organization_id=org)
  then raise exception 'social_restore_real_profile_trigger';end if;
 update public.profiles set department='SYNTHETIC DEPARTMENT' where id=any(array[emp,fin,head,dev,reviewer,director]);
 insert into public.roles(id,organization_id,name,is_system) values(admin_role,org,'Admin',true),(reviewer_role,org,'Meta App Reviewer',false);
 insert into public.role_permissions(role_id,permission_code) values(admin_role,'users.manage'),(admin_role,'settings.manage'),(reviewer_role,'social_inbox.read');
 insert into public.user_roles(user_id,role_id) values(dev,admin_role),(reviewer,reviewer_role);
 perform momo_employee_private.seed_presets(org);perform momo_employee_private.seed_presets(foreign_org);
 insert into public.user_roles(user_id,role_id) select fin,r.id from public.roles r where r.organization_id=org and r.preset_key='finance';
 insert into public.user_roles(user_id,role_id) select head,r.id from public.roles r where r.organization_id=org and r.preset_key='department_head';
 insert into public.user_roles(user_id,role_id) select director,r.id from public.roles r where r.organization_id=org and r.preset_key='director';
 -- Owner identity is provisioned only by this trusted isolated fixture, never
 -- inferred from the Developer/Director grant or a client-supplied claim.
 insert into momo_reports_private.settings_owners(organization_id,user_id) values(org,dev);
 perform set_config('request.jwt.claim.sub',emp::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',emp,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 c:=public.employee_social_context();
 if c->'actor'->>'role'<>'employee' or jsonb_array_length(c->'members')<>5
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
 perform set_config('request.jwt.claim.sub',director::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',director,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 c:=public.employee_social_context();
 if (c->>'is_owner')::boolean or c->'scopes' ? 'users.manage' or c->'scopes' ? 'settings.manage' or c->'scopes' ? 'reports.manage' then raise exception 'social_restore_nonowner_protected_scope';end if;
 if not(c->'capabilities' ? 'social.payroll.prepare') then raise exception 'social_restore_director_business_rights';end if;
 blocked:=false;begin perform public.settings_role_context();exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_nonowner_Settings_context';end if;
 blocked:=false;begin perform public.assign_user_role(emp,admin_role);exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_nonowner_legacy_role_assign';end if;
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
 if not(public.settings_role_context()->>'is_owner')::boolean then raise exception 'social_restore_real_owner_proof';end if;
 blocked:=false;begin perform public.employee_social_save('payroll',jsonb_build_object('id',pay->>'id','version',pay->'version','status','published'));
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_developer_payroll_mutation';end if;
 custom:=public.settings_save_role(jsonb_build_object('name','Synthetic scoped custom','description','Synthetic restored Auth only',
  'permission_codes',jsonb_build_array('social.payroll.read','social.directory.read'),
  'scopes',jsonb_build_object('social.payroll.read','own','social.directory.read','organization')));
 perform public.assign_user_role(emp,(custom->>'id')::uuid);
 blocked:=false;begin perform public.update_custom_role(admin_role,'Forbidden self edit','',array['users.manage']);exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'social_restore_legacy_self_role_edit';end if;
 RESET ROLE;
 perform set_config('request.jwt.claim.sub',emp::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',emp,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 if public.employee_social_context()->'scopes'->>'social.payroll.read'<>'own' then raise exception 'social_restore_scope_permission_mix';end if;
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
