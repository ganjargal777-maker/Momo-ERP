-- Invitation-only bounded Employee roles. Existing roles, grants and holders are unchanged.
create table momo_employee_private.invitation_scope_baselines(signature text primary key,definition text not null,acl text,owner_name text not null);
alter table momo_employee_private.invitation_scope_baselines enable row level security;
revoke all on momo_employee_private.invitation_scope_baselines from public,anon,authenticated,service_role;
insert into momo_employee_private.invitation_scope_baselines
select s,pg_get_functiondef(p.oid),p.proacl::text,p.proowner::regrole::text
from unnest(array['momo_employee_private.settings_context()','public.authorize_employee_invitation(uuid,text)',
 'public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)','momo_employee_private.settings_role_history()']) s join pg_proc p on p.oid=s::regprocedure;
create table momo_employee_private.invitation_employee_roles(
 organization_id uuid not null references public.organizations(id) on delete restrict,
 actor_id uuid not null references public.profiles(id) on delete restrict,
 department text not null,source_role_id uuid not null references public.roles(id) on delete cascade,
 fingerprint text not null,role_id uuid not null references public.roles(id) on delete cascade,
 primary key(organization_id,actor_id,department,fingerprint)
);
alter table momo_employee_private.invitation_employee_roles enable row level security;
revoke all on momo_employee_private.invitation_employee_roles from public,anon,authenticated,service_role;

create function momo_employee_private.employee_invitation_grants(actor uuid,target_role uuid,department_value text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.profiles;r public.roles;c momo_employee_private.delegation_configs;codes text[];result jsonb;begin
 select * into p from public.profiles where id=actor and status='active';
 select * into r from public.roles where id=target_role and organization_id=p.organization_id and is_active and preset_key='employee' and hierarchy_level=0 and not is_core_admin and(scope_department is null or scope_department=trim(department_value));
 if p.id is null or r.id is null or momo_employee_private.management_level(actor) not in(1,2)
 or not momo_employee_private.settings_capability(actor,'settings.read') or not momo_employee_private.settings_capability(actor,'users.invite')
 or not momo_employee_private.department_allowed(actor,department_value) then return null;end if;
 select * into c from momo_employee_private.delegation_configs where principal_id=actor and organization_id=p.organization_id;
 if c.principal_id is null then return null;end if;
 codes:=momo_employee_private.grantable_codes(actor);
 with permitted as(select rp.permission_code,least(case coalesce(s.scope,'own') when 'organization' then 2 when 'department' then 1 else 0 end,
  momo_employee_private.grant_scope_rank(actor,rp.permission_code)) rank
  from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code
  where rp.role_id=r.id and rp.permission_code=any(momo_employee_private.base_codes()) and rp.permission_code=any(codes)
  and momo_employee_private.grant_scope_rank(actor,rp.permission_code)>=0)
 select jsonb_build_object('permission_codes',jsonb_agg(permission_code order by permission_code),
  'scopes',jsonb_object_agg(permission_code,case rank when 2 then 'organization' when 1 then 'department' else 'own' end)) into result from permitted;
 if result->'permission_codes' is null or result->'permission_codes'='null'::jsonb then return null;end if;
 return result||jsonb_build_object('department',trim(department_value),'configured_by',c.configured_by,
  'team_principal_id',case when momo_employee_private.management_level(actor)=1 then actor else null end);
end $$;
create function momo_employee_private.invitation_role_allowed(actor uuid,target_role uuid,department_value text)
returns boolean language sql stable security definer set search_path='' as $$
 select momo_employee_private.can_delegate_role(actor,target_role,department_value)
 or momo_employee_private.employee_invitation_grants(actor,target_role,department_value) is not null
$$;
create function momo_employee_private.materialize_invitation_employee(actor uuid,target_role uuid,department_value text)
returns uuid language plpgsql security definer set search_path='' as $$
declare p public.profiles;r public.roles;g jsonb;fingerprint_value text;existing uuid;result uuid;actual_codes jsonb;actual_scopes jsonb;code text;begin
 select * into p from public.profiles where id=actor and status='active';
 perform pg_advisory_xact_lock(hashtextextended(p.organization_id::text,110));
 g:=momo_employee_private.employee_invitation_grants(actor,target_role,department_value);
 if g is null then raise exception 'No basic Employee permissions within invitation ceiling' using errcode='42501';end if;
 select * into r from public.roles where id=target_role and organization_id=p.organization_id and is_active and preset_key='employee' and hierarchy_level=0 and not is_core_admin and(scope_department is null or scope_department=trim(department_value));
 fingerprint_value:=encode(sha256(convert_to(jsonb_build_object('source_role_id',target_role,'permission_codes',g->'permission_codes','scopes',g->'scopes')::text,'UTF8')),'hex');
 select m.role_id into existing from momo_employee_private.invitation_employee_roles m join public.roles x on x.id=m.role_id
 where m.organization_id=p.organization_id and m.actor_id=actor and m.department=trim(department_value) and m.fingerprint=fingerprint_value
 and m.source_role_id=target_role and x.organization_id=p.organization_id and x.is_active and x.hierarchy_level=0 and not x.is_system
 and not x.is_core_admin and x.preset_key is null and x.role_type='employee' and x.created_by=actor and x.scope_department=trim(department_value) for update of m,x;
 if existing is not null then
  select coalesce(jsonb_agg(rp.permission_code order by rp.permission_code),'[]'::jsonb),coalesce(jsonb_object_agg(rp.permission_code,coalesce(s.scope,'own')),'{}'::jsonb)
  into actual_codes,actual_scopes from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=existing;
  if actual_codes=g->'permission_codes' and actual_scopes=g->'scopes' then return existing;end if;
 end if;
 result:=gen_random_uuid();
 insert into public.roles(id,organization_id,name,description,is_system,preset_key,role_type,hierarchy_level,created_by,scope_department)
 values(result,p.organization_id,left(r.name,40)||' · '||left(trim(department_value),35)||' · '||left(actor::text,8)||' · '||left(result::text,8),
 'Ажилтан урих үед дамжуулах эрхийн хүрээнд үүссэн хязгаарласан эрх.',false,null,'employee',0,actor,trim(department_value));
 for code in select jsonb_array_elements_text(g->'permission_codes') loop
  insert into public.role_permissions(role_id,permission_code) values(result,code);
  insert into public.role_permission_scopes(role_id,permission_code,scope) values(result,code,g->'scopes'->>code);
 end loop;
 insert into momo_employee_private.invitation_employee_roles(organization_id,actor_id,department,source_role_id,fingerprint,role_id)
 values(p.organization_id,actor,trim(department_value),target_role,fingerprint_value,result)
 on conflict(organization_id,actor_id,department,fingerprint) do update set role_id=excluded.role_id,source_role_id=excluded.source_role_id;
 insert into momo_employee_private.audit(organization_id,actor_id,action,kind,record_id,details)
 values(p.organization_id,actor,'invitation_employee_role_created','settings_role',result,
 jsonb_build_object('requested_role_id',target_role,'effective_role_id',result,'scope_department',trim(department_value),'permission_codes',g->'permission_codes','scopes',g->'scopes','configured_by',g->'configured_by'));
 return result;
end $$;

-- Add invitation-only metadata; employee editing/assignment IDs remain authoritative and unchanged.
do $$declare d text;begin
 select definition into d from momo_employee_private.invitation_scope_baselines where signature='momo_employee_private.settings_context()';
 if position('FUNCTION momo_employee_private.settings_context(' in d)=0 then raise exception 'Invitation context predecessor requires review';end if;
 execute replace(d,'FUNCTION momo_employee_private.settings_context(','FUNCTION momo_employee_private.invitation_base_settings_context(');
end $$;
create or replace function momo_employee_private.settings_context() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb:=momo_employee_private.invitation_base_settings_context();a jsonb:=momo_employee_private.management_actor();
 org uuid:=(a->>'organization_id')::uuid;r public.roles;departments_value text[];first_department text;g jsonb;codes jsonb;scopes jsonb;
 invitation_rows jsonb:='[]';invitation_ids jsonb:='[]';mode_value text;global_value boolean:=(a->>'is_global_admin')::boolean;begin
 if coalesce((result->>'can_invite')::boolean,false) then
  for r in select * from public.roles where organization_id=org and is_active and name<>'Meta App Reviewer' order by name,id loop
   if global_value then
    if not momo_employee_private.can_delegate_role(auth.uid(),r.id,null) then continue;end if;
    departments_value:=null;first_department:=null;
   else
    departments_value:=array(select d from unnest(momo_employee_private.management_departments(auth.uid())) d where momo_employee_private.invitation_role_allowed(auth.uid(),r.id,d) order by d);
    if cardinality(departments_value)=0 then continue;end if;first_department:=departments_value[1];
   end if;
   if momo_employee_private.can_delegate_role(auth.uid(),r.id,first_department) then
    mode_value:='existing_role';
    select coalesce(jsonb_agg(rp.permission_code order by rp.permission_code),'[]'::jsonb),coalesce(jsonb_object_agg(rp.permission_code,coalesce(s.scope,case when left(rp.permission_code,7)='social.' then 'own' else 'organization' end)),'{}'::jsonb)
    into codes,scopes from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=r.id;
   else
    mode_value:='scoped_employee';g:=momo_employee_private.employee_invitation_grants(auth.uid(),r.id,first_department);codes:=g->'permission_codes';scopes:=g->'scopes';
   end if;
   invitation_ids:=invitation_ids||jsonb_build_array(r.id);
   invitation_rows:=invitation_rows||jsonb_build_array(jsonb_build_object('id',r.id,'name',r.name,'description',r.description,'preset',coalesce(r.preset_key,r.role_type),
    'hierarchy_level',r.hierarchy_level,'is_active',r.is_active,'scope_department',r.scope_department,'permission_codes',codes,'scopes',scopes,
    'invitation_mode',mode_value,'allowed_departments',to_jsonb(departments_value)));
  end loop;
 end if;
 return result||jsonb_build_object('invitation_role_ids',invitation_ids,'invitation_roles',invitation_rows,
  'invitation_block_reason',case when not coalesce((result->>'can_invite')::boolean,false) then 'Ажилтан урих эрх олгогдоогүй байна.'
   when jsonb_array_length(invitation_rows)=0 then 'Урих боломжтой эрх эсвэл дамжуулах үндсэн эрхийн хүрээ тохируулагдаагүй байна. Админаар хүрээг тохируулна уу.' else null end);
end $$;
create or replace function public.authorize_employee_invitation(target_role_id uuid,target_department text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.management_actor();g jsonb;mode_value text;begin
 perform momo_employee_private.require_settings_capability('users.invite');
 if not momo_employee_private.invitation_role_allowed(auth.uid(),target_role_id,target_department) then
  raise exception 'Invitation role, department or basic permission ceiling denied' using errcode='42501';end if;
 mode_value:=case when momo_employee_private.can_delegate_role(auth.uid(),target_role_id,target_department) then 'existing_role' else 'scoped_employee' end;
 if mode_value='scoped_employee' then g:=momo_employee_private.employee_invitation_grants(auth.uid(),target_role_id,target_department);end if;
 return jsonb_build_object('authorized',true,'actor_id',auth.uid(),'organization_id',a->>'organization_id','session_id',auth.jwt()->>'session_id',
  'requested_role_id',target_role_id,'invitation_mode',mode_value,'effective_permission_codes',g->'permission_codes','effective_scopes',g->'scopes');
end $$;
-- Retain the reviewed service-only provisioner, adding the same bounded resolution after every live postcheck.
do $$declare d text;needle text;replacement text;begin
 select replace(definition,E'\r\n',E'\n') into d from momo_employee_private.invitation_scope_baselines where signature like 'public.provision_delegated_invited_user(%';
 needle:='begin'||chr(10)||' perform pg_advisory_xact_lock';
 replacement:='declare requested_role uuid:=target_role_id;effective_role uuid;invitation_mode text;begin'||chr(10)||' perform pg_advisory_xact_lock';
 if position(needle in d)=0 then raise exception 'Invitation provision declaration predecessor requires review';end if;d:=replace(d,needle,replacement);
 needle:='or not momo_employee_private.can_delegate_role(actor_user_id,target_role_id,profile_department)';
 if position(needle in d)=0 then raise exception 'Invitation provision authority predecessor requires review';end if;
 d:=replace(d,needle,'or not momo_employee_private.invitation_role_allowed(actor_user_id,target_role_id,profile_department)');
 needle:=' insert into public.profiles(id,organization_id,email';
 replacement:=' if momo_employee_private.can_delegate_role(actor_user_id,target_role_id,profile_department) then effective_role:=target_role_id;invitation_mode:=''existing_role'';'||chr(10)||
 ' else effective_role:=momo_employee_private.materialize_invitation_employee(actor_user_id,target_role_id,profile_department);invitation_mode:=''scoped_employee'';end if;'||chr(10)||needle;
 if position(needle in d)=0 then raise exception 'Invitation profile predecessor requires review';end if;d:=replace(d,needle,replacement);
 needle:='values(invited_user_id,target_role_id,actor_user_id)';if position(needle in d)=0 then raise exception 'Invitation assignment predecessor requires review';end if;
 d:=replace(d,needle,'values(invited_user_id,effective_role,actor_user_id)');
 needle:='jsonb_build_object(''role_id'',target_role_id,''department'',trim(profile_department))';
 replacement:='jsonb_build_object(''role_id'',effective_role,''requested_role_id'',requested_role,''effective_role_id'',effective_role,''department'',trim(profile_department),''invitation_mode'',invitation_mode,'||
 '''permission_codes'',(select coalesce(jsonb_agg(rp.permission_code order by rp.permission_code),''[]''::jsonb) from public.role_permissions rp where rp.role_id=effective_role),'||
 '''scopes'',(select coalesce(jsonb_object_agg(rp.permission_code,coalesce(s.scope,case when left(rp.permission_code,7)=''social.'' then ''own'' else ''organization'' end)),''{}''::jsonb) from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=effective_role),'||
 '''team_principal_id'',case when momo_employee_private.management_level(actor_user_id)=1 then actor_user_id else null end,''team_configured_by'',(select configured_by from momo_employee_private.delegation_configs where principal_id=actor_user_id and organization_id=target_organization_id))';
 if position(needle in d)=0 then raise exception 'Invitation audit predecessor requires review';end if;d:=replace(d,needle,replacement);execute d;
end $$;
-- Label the already-visible employee-access audit without adding rows or widening its predicates.
do $$declare d text;needle text;begin
 select replace(definition,E'\r\n',E'\n') into d from momo_employee_private.invitation_scope_baselines where signature='momo_employee_private.settings_role_history()';
 needle:='''role_label'',coalesce(h.details->>''role_label'',r.name),''details'',h.details';
 if position(needle in d)=0 then raise exception 'Invitation history label predecessor requires review';end if;
 d:=replace(d,needle,'''role_label'',coalesce(h.details->>''role_label'',r.name),''employee_id'',employee_subject.id,''employee_label'',nullif(trim(concat_ws('' '',employee_subject.last_name,employee_subject.first_name)),''''),''details'',h.details');
 needle:='left join public.roles r on r.id=h.record_id';
 if position(needle in d)=0 then raise exception 'Invitation history subject predecessor requires review';end if;
 d:=replace(d,needle,needle||' left join public.profiles employee_subject on employee_subject.id=h.record_id and employee_subject.organization_id=h.organization_id and h.kind=''employee_access''');
 execute d;
end $$;
revoke all on function momo_employee_private.employee_invitation_grants(uuid,uuid,text),momo_employee_private.invitation_role_allowed(uuid,uuid,text),
 momo_employee_private.materialize_invitation_employee(uuid,uuid,text),momo_employee_private.invitation_base_settings_context() from public,anon,authenticated,service_role;
-- Existing public function ACLs and all role/employee data are unchanged at installation.
notify pgrst,'reload schema';
