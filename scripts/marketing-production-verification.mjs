// Emits reviewed SELECT queries; never connects, changes claims, impersonates a
// real employee, or writes production/test content. Run through the Momo link.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const PROJECT_REF='lxjkkqypiwnnrjmnpick';
export const MIGRATION_VERSION='20261215063954';
export const TABLES=Object.freeze(['public.permissions','public.roles','public.role_permissions','public.user_roles','public.role_permission_scopes','momo_employee_private.delegation_configs','public.profiles','public.products','public.categories','public.warehouses','public.inventory_balances','public.inventory_movements','public.orders','public.order_items','public.finance_entries','public.report_departments','public.report_assignments','public.periodic_reports','momo_employee_private.audit']);

export const readiness=`select jsonb_build_object(
 'checked_at_utc',now() at time zone 'UTC','server_version',current_setting('server_version'),'timezone',current_setting('TimeZone'),
 'marketing_schema_exists',to_regnamespace('momo_marketing_private') is not null,
 'marketing_permission_count',(select count(*) from public.permissions where code in('marketing.read','marketing.manage')),
 'marketing_migration_applied',exists(select 1 from supabase_migrations.schema_migrations where name='marketing_content_tracker_scoped'),
 'latest_migrations',(select jsonb_agg(to_jsonb(q) order by version desc) from(select version,name from supabase_migrations.schema_migrations order by version desc limit 5)q)) readiness;`;

export const prerequisites=`with internal as (
 select p.id,p.organization_id,trim(p.department) department,p.status,momo_employee_private.member(p.id) is not null internal_member,momo_employee_private.management_level(p.id) management_level from public.profiles p
), monitor_roles as (
 select r.id,r.preset_key,(select count(*) from public.user_roles ur join public.profiles p on p.id=ur.user_id where ur.role_id=r.id and p.status='active') active_holders
 from public.roles r where r.is_active and r.is_system and r.preset_key in('manager','department_head','director')
), marketing as(select * from internal where status='active' and internal_member and department='Маркетинг')
select jsonb_build_object(
 'active_profiles',(select count(*) from internal where status='active'),'active_internal_profiles',(select count(*) from internal where status='active' and internal_member),
 'active_marketing_internal',(select count(*) from marketing),'active_marketing_employee_rank',(select count(*) from marketing where management_level=0),'active_marketing_manager_rank',(select count(*) from marketing where management_level=2),
 'marketing_external_excluded',(select count(*) from internal where status='active' and department='Маркетинг' and not internal_member),
 'core_admin_roles',(select count(*) from public.roles where is_active and is_system and is_core_admin and name='Admin'),
 'trusted_monitor_roles',(select count(*) from monitor_roles),
 'trusted_monitor_breakdown',(select jsonb_agg(to_jsonb(q) order by preset_key) from(select preset_key,count(*) roles,sum(active_holders) active_holders from monitor_roles group by preset_key)q),
 'expected_new_marketing_roles',(select count(distinct organization_id) from marketing),'expected_new_marketing_assignments',(select count(*) from marketing),
 'role_name_collision',(select count(*) from public.roles where name='Маркетинг · Контентын ажилтан'),
 'delegation_configs',(select jsonb_agg(to_jsonb(q) order by department,management_level) from(
  select i.department,i.management_level,cardinality(c.departments) departments,cardinality(c.employee_ids) explicit_employees,momo_employee_private.management_level(c.configured_by) configured_by_management_level
  from internal i join momo_employee_private.delegation_configs c on c.principal_id=i.id where i.status='active' and i.management_level in(1,2))q)) prerequisites;`;

export const hierarchy=`with recursive supervisors as (
 select distinct p.id,p.organization_id,trim(p.department) department,momo_employee_private.management_level(p.id) management_level,
 case when exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id and r.is_active where ur.user_id=p.id and r.preset_key='manager') then 'manager' else 'department_head' end supervisor_type
 from public.profiles p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id and r.is_active
 where p.status='active' and r.is_system and r.preset_key in('manager','department_head')
), chain as (
 select s.id actor_id,s.id current_id,0 depth,array[s.id] path from supervisors s
 union all select c.actor_id,d.configured_by,c.depth+1,c.path||d.configured_by from chain c join momo_employee_private.delegation_configs d on d.principal_id=c.current_id
 where c.depth<10 and not d.configured_by=any(c.path) and not momo_employee_private.is_global_role_admin(c.current_id)
), candidates as (
 select s.id actor_id,s.department,s.management_level,s.supervisor_type,t.id target_id,
 momo_employee_private.scope_employee_allowed(s.id,t.id) canonical_scope,momo_employee_private.can_manage_employee(s.id,t.id) canonical_subordinate,
 not exists(select 1 from chain c join momo_employee_private.delegation_configs d on d.principal_id=c.current_id where c.actor_id=s.id and not momo_employee_private.is_global_role_admin(c.current_id) and cardinality(d.employee_ids)>0 and not t.id=any(d.employee_ids)) explicit_clamp
 from supervisors s join public.profiles t on t.organization_id=s.organization_id and t.status='active' and trim(t.department)='Маркетинг' where momo_employee_private.member(t.id) is not null and t.id<>s.id
)
select supervisor_type,department,management_level,count(distinct actor_id)::int supervisors,count(*)::int active_marketing_other_profiles,
 count(*) filter(where canonical_scope)::int canonical_scope_allowed,count(*) filter(where canonical_subordinate)::int canonical_subordinates_allowed,
 count(*) filter(where canonical_subordinate and explicit_clamp)::int final_marketing_subordinates_allowed from candidates group by supervisor_type,department,management_level order by department,supervisor_type;`;

export function fingerprints(phase='preflight') {
 if(!['preflight','postflight'].includes(phase))throw new Error('Use preflight or postflight.');
 const post=phase==='postflight';
 const retainedPredicate=table=>!post?'':({
  'public.permissions':" where t.code not in('marketing.read','marketing.manage')",
  'public.roles':' where not exists(select 1 from momo_marketing_private.installed_roles m where m.role_id=t.id)',
  'public.role_permissions':' where not exists(select 1 from momo_marketing_private.installed_roles m where m.role_id=t.role_id) and not exists(select 1 from momo_marketing_private.installed_grants m where m.role_id=t.role_id and m.permission_code=t.permission_code and m.created_at=t.created_at)',
  'public.user_roles':' where not exists(select 1 from momo_marketing_private.installed_roles m where m.role_id=t.role_id) and not exists(select 1 from momo_marketing_private.installed_assignments m where m.user_id=t.user_id and m.role_id=t.role_id and m.created_at=t.created_at)',
 }[table]??'');
 const parts=TABLES.map(table=>`select '${table}'::text table_name,count(*)::bigint row_count,encode(sha256(convert_to(coalesce(string_agg(row_hash,'' order by row_hash),''),'UTF8')),'hex') sha256 from(select encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') row_hash from ${table} t${retainedPredicate(table)})s`);
 return `select jsonb_build_object('captured_at_utc',now() at time zone 'UTC','timezone',current_setting('TimeZone'),'hash_algorithm','sha256(sorted sha256(canonical server jsonb rows))','phase','${phase}','tables',(select jsonb_agg(to_jsonb(f) order by table_name) from(${parts.join('\nunion all\n')})f)) fingerprints;`;
}

// Postflight only. Eligibility is evaluated by existing server authorization
// helpers with explicit target IDs kept on-server; no JWT claim/session spoofing.
export const feature=`with eligible as (
 select p.id from public.profiles p where p.status='active' and trim(p.department)='Маркетинг' and momo_employee_private.member(p.id) is not null
), wrappers as (
 select oid::regprocedure::text signature,prosecdef,proconfig,has_function_privilege('authenticated',oid,'EXECUTE') authenticated,
 has_function_privilege('anon',oid,'EXECUTE') anon,has_function_privilege('service_role',oid,'EXECUTE') service_role
 from pg_proc where oid=any(array['public.marketing_content_context()'::regprocedure,'public.marketing_content_list(uuid,integer,uuid)'::regprocedure,'public.marketing_content_save(jsonb)'::regprocedure,'public.marketing_content_create(jsonb)'::regprocedure,'public.marketing_content_summary(date,date,uuid)'::regprocedure])
), private_tables as (
 select c.relname name,c.relrowsecurity rls,has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') authenticated,
 has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') anon,has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE') service_role
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='momo_marketing_private' and c.relkind='r'
)
select jsonb_build_object(
 'eligible_marketing_count',(select count(*) from eligible),
 'eligible_can_read',(select count(*) from eligible e where momo_reports_private.actor_permission(e.id,'marketing.read')),
 'eligible_can_manage',(select count(*) from eligible e where momo_reports_private.actor_permission(e.id,'marketing.manage')),
 'external_reviewer_marketing_grants',(select count(*) from public.profiles p where exists(select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=p.id and r.name='Meta App Reviewer') and(momo_reports_private.actor_permission(p.id,'marketing.read') or momo_reports_private.actor_permission(p.id,'marketing.manage'))),
 'ordinary_sales_can_manage',(select count(*) from public.profiles p where p.status='active' and trim(p.department)='Борлуулалт' and momo_employee_private.management_level(p.id)=0 and momo_reports_private.actor_permission(p.id,'marketing.manage')),
 'installed_roles',(select count(*) from momo_marketing_private.installed_roles),'installed_grants',(select count(*) from momo_marketing_private.installed_grants),'installed_assignments',(select count(*) from momo_marketing_private.installed_assignments),
 'content_rows',(select count(*) from momo_marketing_private.content),'audit_rows',(select count(*) from momo_marketing_private.audit),
 'wrappers',(select jsonb_agg(to_jsonb(w) order by signature) from wrappers w),'private_tables',(select jsonb_agg(to_jsonb(p) order by name) from private_tables p)) feature;`;

export const acceptancePlan=Object.freeze([
 'Confirm project ACTIVE_HEALTHY and fresh authorized backup/restore/schema+minimal-RBAC evidence matches latest remote migration history before rollout.',
 'After root applies the exact reviewed migration, run feature and postflight fingerprints; compare all retained table hashes to preflight, excluding only installed additions.',
 'Verify five eligible Marketing staff read/manage, one new role, five assignments, seven grants, external reviewer/ordinary Sales manage zero; canonical Marketing Manager covers four staff.',
 'Verify public wrappers authenticated-only, all private tables RLS enabled and direct API/service-role grants absent; invoke no real employee session through SQL claims.',
 'Public asset/runtime hash checks plus current owner-operated browser session may inspect the actual menu, scoped employee selection, empty catalog and report summaries read-only.',
 'Production products currently zero: standalone owned content supports real registration independently of the ERP catalog. Actual production register/edit/status acceptance requires an authenticated owner performing a real workflow; no synthetic production content or employee impersonation.',
 'Use existing changed-behavior local PG17 eleven-check and synthetic-browser evidence for persistence/status behavior; do not relabel it production acceptance or repeat it without a new failure/change.',
]);

export function compareRetainedTables(before,after){
 if(before?.timezone!=='UTC'||after?.timezone!=='UTC')throw new Error('Fingerprint timezone must remain UTC.');
 const normalized=input=>new Map(input.tables.map(row=>[row.table_name,row]));
 const a=normalized(before),b=normalized(after);
 return TABLES.map(name=>{const left=a.get(name),right=b.get(name);return{table:name,status:left&&right&&left.row_count===right.row_count&&left.sha256===right.sha256?'PASS':'FAIL'};});
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const name=process.argv[2]??'plan';
 if(name==='plan')console.log(JSON.stringify({projectRef:PROJECT_REF,networkRequests:0,productionWrites:0,acceptancePlan},null,2));
 else if(name==='fingerprints')console.log(fingerprints(process.argv[3]??'preflight'));
 else if(['readiness','prerequisites','hierarchy','feature'].includes(name))console.log({readiness,prerequisites,hierarchy,feature}[name]);
 else if(name==='compare'){
  const before=JSON.parse(readFileSync(process.argv[3],'utf8')),after=JSON.parse(readFileSync(process.argv[4],'utf8'));
  const results=compareRetainedTables(before.fingerprints??before,after.fingerprints??after);console.log(JSON.stringify(results,null,2));if(results.some(row=>row.status!=='PASS'))process.exitCode=1;
 }else throw new Error('Use plan, readiness, prerequisites, hierarchy, feature, fingerprints [preflight|postflight], or compare <before.json> <after.json>.');
}
