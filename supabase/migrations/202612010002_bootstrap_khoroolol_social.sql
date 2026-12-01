-- Production-safe bootstrap for the explicitly approved Khoroolol Page.
-- Send/UI feature flags remain disabled until the hosted runtime is verified.
do $$
declare
  admin_ids uuid[];
  organization_ids uuid[];
  target_admin uuid;
  target_organization uuid;
  target_page uuid;
  target_team uuid;
  matching_pages uuid[];
begin
  select array_agg(distinct p.id), array_agg(distinct p.organization_id)
    into admin_ids, organization_ids
  from public.profiles p
  join public.user_roles ur on ur.user_id = p.id
  join public.roles r on r.id = ur.role_id and r.organization_id = p.organization_id
  where p.status::text = 'active' and lower(r.name) = 'admin';

  if coalesce(cardinality(admin_ids), 0) <> 1
    or coalesce(cardinality(organization_ids), 0) <> 1 then
    raise exception 'Expected exactly one active bootstrap Admin and organization';
  end if;
  target_admin := admin_ids[1];
  target_organization := organization_ids[1];

  select array_agg(id order by id) into matching_pages
  from public.facebook_pages
  where organization_id = target_organization
    and (external_page_id = '390502957490832' or name = 'MOMO SHOP Хороолол');
  if coalesce(cardinality(matching_pages), 0) > 1 then
    raise exception 'Khoroolol Page identity conflicts with existing records';
  end if;

  if coalesce(cardinality(matching_pages), 0) = 0 then
    insert into public.facebook_pages(
      organization_id, name, external_page_id, credential_reference,
      connection_status, is_active, settings
    ) values (
      target_organization, 'MOMO SHOP Хороолол', '390502957490832',
      'render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN',
      'disconnected', true, '{"autoReply":false,"commentsSend":false}'::jsonb
    ) returning id into target_page;
  else
    target_page := matching_pages[1];
    update public.facebook_pages
    set external_page_id = coalesce(external_page_id, '390502957490832'),
        credential_reference = coalesce(credential_reference, 'render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN'),
        updated_at = clock_timestamp()
    where id = target_page;
  end if;

  insert into public.social_teams(organization_id, name, leader_id, is_active, page_capacity)
  values(target_organization, 'Хороолол сошиал баг', target_admin, true, 8)
  on conflict (organization_id, name) do nothing;
  select id into strict target_team
  from public.social_teams
  where organization_id = target_organization and name = 'Хороолол сошиал баг';

  insert into public.social_team_members(team_id, user_id, is_active)
  values(target_team, target_admin, true)
  on conflict (team_id, user_id) do update set is_active = true;

  insert into public.social_page_teams(page_id, team_id, assignment_type, priority)
  values(target_page, target_team, 'primary', 1)
  on conflict (page_id, team_id, assignment_type) do nothing;

  insert into public.social_page_user_access(page_id, user_id, can_read, can_reply, can_assign)
  values(target_page, target_admin, true, true, true)
  on conflict (page_id, user_id) do update
    set can_read = true, can_reply = true, can_assign = true;
end
$$;
