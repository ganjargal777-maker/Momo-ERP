-- Server-to-server authorization decision for queued Messenger replies.
-- Browser roles never receive access to the private replay ledger or the RPC.

create schema if not exists momo_bot_private;
revoke all on schema momo_bot_private from public, anon, authenticated;

create table if not exists momo_bot_private.access_request_nonces (
  credential_key_id text not null check (credential_key_id ~ '^[0-9a-f]{64}$'),
  request_id uuid not null,
  created_at timestamptz not null default statement_timestamp(),
  expires_at timestamptz not null,
  primary key (credential_key_id, request_id),
  check (expires_at > created_at)
);
alter table momo_bot_private.access_request_nonces enable row level security;
revoke all on momo_bot_private.access_request_nonces from public, anon, authenticated;

drop function if exists public.bot_staff_access_decision(uuid,text,text,uuid,uuid);

create or replace function public.bot_staff_access_decision(
  access_request_id uuid,
  credential_key_id text,
  target_user uuid,
  target_assignment uuid,
  target_external_page text,
  required_permission text,
  expected_organization uuid,
  required_team uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  profile_active boolean := false;
  selected_page_id uuid;
  page_active boolean := false;
  direct_access public.social_page_user_access;
  direct_found boolean := false;
  permission_ok boolean := false;
  read_permission_ok boolean := false;
  page_read_ok boolean := false;
  page_reply_ok boolean := false;
  requested_team_ok boolean := false;
  assignment_ok boolean := false;
  flags_ok boolean := false;
  decision_active boolean := false;
begin
  if access_request_id is null or target_user is null or target_assignment is null
     or expected_organization is null or required_team is null
     or credential_key_id is null or credential_key_id !~ '^[0-9a-f]{64}$'
     or target_external_page is null or target_external_page !~ '^[1-9][0-9]{0,31}$'
     or required_permission <> 'social_inbox.reply_send' then
    raise exception 'invalid access decision request' using errcode = '22023';
  end if;

  -- A credential-scoped request ID is accepted once for five minutes. Any
  -- duplicate raises 23505 and is mapped by the Edge Function to HTTP 409.
  delete from momo_bot_private.access_request_nonces
  where expires_at <= statement_timestamp();
  insert into momo_bot_private.access_request_nonces(
    credential_key_id, request_id, expires_at
  ) values (
    credential_key_id, access_request_id, statement_timestamp() + interval '5 minutes'
  );

  select p.status = 'active'
    into profile_active
  from public.profiles p
  where p.id = target_user
    and p.organization_id = expected_organization;

  select p.id,
         p.is_active and p.connection_status = 'connected'
    into selected_page_id, page_active
  from public.facebook_pages p
  where p.organization_id = expected_organization
    and p.external_page_id = target_external_page;

  select exists(
    select 1
    from public.user_roles ur
    join public.roles r
      on r.id = ur.role_id
     and r.organization_id = expected_organization
    join public.role_permissions rp
      on rp.role_id = r.id
    where ur.user_id = target_user
      and rp.permission_code = required_permission
  ), exists(
    select 1
    from public.user_roles ur
    join public.roles r
      on r.id = ur.role_id
     and r.organization_id = expected_organization
    join public.role_permissions rp
      on rp.role_id = r.id
    where ur.user_id = target_user
      and rp.permission_code = 'social_inbox.read'
  )
  into permission_ok, read_permission_ok;

  if selected_page_id is not null then
    select a.* into direct_access
    from public.social_page_user_access a
    where a.page_id = selected_page_id and a.user_id = target_user;
    direct_found := found;

    select exists(
      select 1
      from public.social_page_teams pt
      join public.social_teams t
        on t.id = pt.team_id
       and t.organization_id = expected_organization
       and t.is_active
      join public.social_team_members tm
        on tm.team_id = t.id
       and tm.user_id = target_user
       and tm.is_active
      where pt.page_id = selected_page_id
        and pt.team_id = required_team
        and pt.assignment_type in ('primary', 'backup')
    ) into requested_team_ok;

    if direct_found then
      page_read_ok := direct_access.can_read;
      page_reply_ok := direct_access.can_read and direct_access.can_reply;
    else
      page_read_ok := requested_team_ok;
      page_reply_ok := requested_team_ok;
    end if;

    select exists(
      select 1
      from public.social_conversation_assignments assignment
      where assignment.id = target_assignment
        and assignment.organization_id = expected_organization
        and assignment.page_id = selected_page_id
        and assignment.team_id = required_team
        and assignment.status <> 'resolved'
    ) into assignment_ok;
  end if;

  select count(*) = 2 and bool_and(enabled)
    into flags_ok
  from public.feature_flags
  where organization_id = expected_organization
    and key in ('social_inbox_read', 'social_inbox_reply_send');

  decision_active := profile_active
    and page_active
    and read_permission_ok
    and permission_ok
    and page_read_ok
    and page_reply_ok
    and requested_team_ok
    and assignment_ok
    and flags_ok;

  return jsonb_build_object(
    'active', decision_active,
    'userId', target_user::text,
    'organizationId', expected_organization::text,
    'teamIds', case when decision_active
      then jsonb_build_array(required_team::text) else '[]'::jsonb end,
    'pageIds', case when decision_active
      then jsonb_build_array(target_external_page) else '[]'::jsonb end,
    'permissions', case when decision_active
      then jsonb_build_array(required_permission) else '[]'::jsonb end,
    'assignmentId', target_assignment::text
  );
end;
$$;

revoke all on function public.bot_staff_access_decision(uuid,text,uuid,uuid,text,text,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.bot_staff_access_decision(uuid,text,uuid,uuid,text,text,uuid,uuid)
  to service_role;

comment on function public.bot_staff_access_decision(uuid,text,uuid,uuid,text,text,uuid,uuid) is
  'Service-role-only, replay-protected, fail-closed queued staff authorization decision for the Messenger bot.';
