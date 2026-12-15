-- Role-administration authority is distinct from daily runtime permissions.
-- This migration changes no role, grant, assignment, policy or public API ACL.
create table momo_employee_private.core_admin_catalogue_grant_baselines(
 signature text primary key,definition text not null,acl text
);
alter table momo_employee_private.core_admin_catalogue_grant_baselines enable row level security;
revoke all on momo_employee_private.core_admin_catalogue_grant_baselines from public,anon,authenticated,service_role;
insert into momo_employee_private.core_admin_catalogue_grant_baselines(signature,definition,acl)
select signature,pg_get_functiondef(signature::regprocedure),(select proacl::text from pg_proc where oid=signature::regprocedure)
from unnest(array['momo_employee_private.grantable_codes(uuid,uuid[])','momo_employee_private.grant_scope_rank(uuid,text,uuid[])']) signature;

do $catalogue_authority$
declare definition text;needle text;trusted text;begin
 trusted:='momo_employee_private.management_level(actor)=4 and momo_employee_private.is_global_role_admin(actor) and exists(select 1 from public.profiles p join public.user_roles ur on ur.user_id=p.id join public.roles r on r.id=ur.role_id and r.organization_id=p.organization_id and r.is_active and r.is_core_admin and r.hierarchy_level=4 where p.id=actor and p.status=''active'')';
 select b.definition into definition from momo_employee_private.core_admin_catalogue_grant_baselines b
 where b.signature='momo_employee_private.grantable_codes(uuid,uuid[])';
 needle:='codes:=momo_employee_private.granular_base_grantable_codes(actor,visited);';
 if (length(definition)-length(replace(definition,needle,'')))<>length(needle) then raise exception 'Core Admin catalogue predecessor requires review';end if;
 definition:=replace(definition,needle,'if actor=any(visited) then return ''{}'';end if;'||chr(10)||needle);
 needle:='if momo_employee_private.management_level(actor)=4 and momo_employee_private.is_global_role_admin(actor) then';
 if (length(definition)-length(replace(definition,needle,'')))<>length(needle) then raise exception 'Core Admin identity predecessor requires review';end if;
 definition:=replace(definition,needle,'if '||trusted||' then');
 needle:='codes:=codes||array[''settings.read'',''users.read'',''users.invite'',''users.assign_role'',''roles.create'',''roles.update'',''roles.delete'',''settings.system_manage''];';
 if (length(definition)-length(replace(definition,needle,'')))<>length(needle) then raise exception 'Core Admin grant predecessor requires review';end if;
 definition:=replace(definition,needle,'select coalesce(array_agg(p.code order by p.code),''{}''::text[]) into codes from public.permissions p where p.code not in(''users.manage'',''settings.manage'',''reports.manage'');');
 execute definition;
 select b.definition into definition from momo_employee_private.core_admin_catalogue_grant_baselines b
 where b.signature='momo_employee_private.grant_scope_rank(uuid,text,uuid[])';
 needle:='scope_value:=momo_employee_private.permission_scopes(actor)->>code;';
 if (length(definition)-length(replace(definition,needle,'')))<>length(needle) then raise exception 'Core Admin scope predecessor requires review';end if;
 execute replace(definition,needle,'if '||trusted||' then return 2;end if;'||chr(10)||needle);
end $catalogue_authority$;