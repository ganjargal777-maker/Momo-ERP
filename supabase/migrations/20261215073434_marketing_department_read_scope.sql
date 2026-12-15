-- Owner-requested exact-department READ visibility through existing role and
-- periodic-report assignment mechanisms. No Page/team/action/finance grants.
create table momo_core_private.marketing_read_roles(
 organization_id uuid primary key references public.organizations(id),role_id uuid not null unique references public.roles(id),created_here boolean not null
);
create table momo_core_private.marketing_read_grants(
 user_id uuid primary key references public.profiles(id)on delete cascade,organization_id uuid not null references public.organizations(id),
 role_id uuid not null references public.roles(id),role_added boolean not null default false,role_stamp timestamptz,
 report_department uuid references public.report_departments(id),report_added boolean not null default false,report_stamp timestamptz,assigned_by uuid references public.profiles(id)
);
alter table momo_core_private.marketing_read_roles enable row level security;
alter table momo_core_private.marketing_read_grants enable row level security;
revoke all on momo_core_private.marketing_read_roles,momo_core_private.marketing_read_grants from public,anon,authenticated,service_role;
do $$declare org uuid;rid uuid;made boolean;begin
 for org in select distinct organization_id from public.profiles where status='active'and department='Маркетинг'loop
  made:=false;select id into rid from public.roles where organization_id=org and preset_key='marketing_read';
  if rid is null then
   insert into public.roles(organization_id,name,description,is_system,preset_key,role_type,hierarchy_level,scope_department)
   values(org,'Маркетинг · Унших','Зөвхөн Маркетинг албаны унших боломж; Page болон багийн одоогийн хүрээг хадгална.',false,'marketing_read','employee',0,'Маркетинг')returning id into rid;made:=true;
  elsif not exists(select 1 from public.roles where id=rid and role_type='employee'and hierarchy_level=0 and scope_department='Маркетинг'and is_active)or exists(select 1 from public.role_permissions where role_id=rid and permission_code not in('ai_assistant.use','pages.read','social_inbox.read'))then raise exception 'Existing marketing read role differs from approved scope'using errcode='23514';end if;
  insert into public.role_permissions(role_id,permission_code)select rid,code from unnest(array['ai_assistant.use','pages.read','social_inbox.read'])code on conflict do nothing;
  insert into momo_core_private.marketing_read_roles values(org,rid,made);
 end loop;
end $$;
create function momo_core_private.sync_marketing_reads(target uuid)returns void language plpgsql security definer set search_path=''as $$
declare p public.profiles;r momo_core_private.marketing_read_roles;g momo_core_private.marketing_read_grants;owner_id uuid;dept uuid;stamp timestamptz;changed boolean:=false;begin
 select *into p from public.profiles where id=target;select *into r from momo_core_private.marketing_read_roles where organization_id=p.organization_id;
 if r.role_id is null then return;end if;select *into g from momo_core_private.marketing_read_grants where user_id=target;
 if p.status<>'active'or p.department is distinct from'Маркетинг'then
  if g.role_added then delete from public.user_roles where user_id=target and role_id=g.role_id and created_at=g.role_stamp;changed:=found;end if;
  if g.report_added then delete from public.report_assignments where user_id=target and department_id=g.report_department and not can_edit and assigned_by=g.assigned_by and updated_at=g.report_stamp;changed:=found or changed;end if;
  if g.user_id is not null then update momo_core_private.marketing_read_grants set role_added=false,report_added=false where user_id=target;end if;
  if changed then insert into public.audit_logs(organization_id,actor_id,action,entity_type,entity_id,after_data)values(p.organization_id,null,'marketing.read_scope.removed','profile',target::text,jsonb_build_object('reason','department_or_status_changed','source','marketing_department_read_scope'));end if;return;
 end if;
 select s.user_id into owner_id from momo_reports_private.settings_owners s join public.profiles a on a.id=s.user_id and a.organization_id=s.organization_id and a.status='active'where s.organization_id=p.organization_id;
 if owner_id is null then raise exception 'Verified organization owner required for marketing read assignment'using errcode='23514';end if;
 if g.user_id is null then insert into momo_core_private.marketing_read_grants(user_id,organization_id,role_id,assigned_by)values(target,p.organization_id,r.role_id,owner_id);end if;
 insert into public.user_roles(user_id,role_id,assigned_by)values(target,r.role_id,owner_id)on conflict do nothing returning created_at into stamp;
 if stamp is not null then update momo_core_private.marketing_read_grants set role_added=true,role_stamp=stamp where user_id=target;changed:=true;end if;
 select id into dept from public.report_departments where organization_id=p.organization_id and active and template_key='marketing';
 if dept is not null then
  stamp:=null;insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by)values(p.organization_id,dept,target,false,owner_id)on conflict do nothing returning updated_at into stamp;
  if stamp is not null then update momo_core_private.marketing_read_grants set report_added=true,report_department=dept,report_stamp=stamp,assigned_by=owner_id where user_id=target;changed:=true;end if;
 end if;
 if changed then insert into public.audit_logs(organization_id,actor_id,action,entity_type,entity_id,after_data)values(p.organization_id,owner_id,'marketing.read_scope.granted','profile',target::text,jsonb_build_object('permission_codes',jsonb_build_array('ai_assistant.use','pages.read','social_inbox.read'),'report_template','marketing','report_edit',false,'page_team_memberships_changed',false,'source','marketing_department_read_scope'));end if;
end $$;
create function momo_core_private.marketing_profile_read_scope()returns trigger language plpgsql security definer set search_path=''as $$begin perform momo_core_private.sync_marketing_reads(new.id);return new;end $$;
revoke all on function momo_core_private.sync_marketing_reads(uuid),momo_core_private.marketing_profile_read_scope()from public,anon,authenticated,service_role;
-- Department/status are protected server fields in the existing profile guard.
-- Existing organizations' new Marketing members use the same bounded role.
create trigger marketing_department_read_scope after insert or update of department,status on public.profiles for each row execute function momo_core_private.marketing_profile_read_scope();
do $$declare target uuid;begin for target in select p.id from public.profiles p join momo_core_private.marketing_read_roles r on r.organization_id=p.organization_id where p.status='active'and p.department='Маркетинг'loop perform momo_core_private.sync_marketing_reads(target);end loop;end $$;
notify pgrst,'reload schema';
