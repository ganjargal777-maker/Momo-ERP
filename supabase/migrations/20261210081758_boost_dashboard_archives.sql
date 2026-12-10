-- Personal ERP display preference only. It never changes Meta ad state.
-- Existing organization, social permission and Page grants remain authoritative.
create table public.boost_dashboard_archives (
 organization_id uuid not null references public.organizations(id) on delete restrict,
 user_id uuid not null references public.profiles(id) on delete cascade,
 page_id uuid not null references public.facebook_pages(id) on delete cascade,
 ad_account_id text not null check (ad_account_id ~ '^act_[1-9][0-9]{0,31}$'),
 ad_id text not null check (ad_id ~ '^[1-9][0-9]{0,31}$'),
 created_at timestamptz not null default now(),
 primary key (organization_id, user_id, page_id, ad_account_id, ad_id)
);

alter table public.boost_dashboard_archives enable row level security;

create policy boost_archive_select on public.boost_dashboard_archives
 for select to authenticated using (
  user_id = (select auth.uid())
  and organization_id = (select public.current_organization_id())
  and (select public.has_permission('social_inbox.read'))
  and public.can_access_social_page(page_id, 'read')
 );
create policy boost_archive_insert on public.boost_dashboard_archives
 for insert to authenticated with check (
  user_id = (select auth.uid())
  and organization_id = (select public.current_organization_id())
  and (select public.has_permission('social_inbox.read'))
  and public.can_access_social_page(page_id, 'read')
 );
create policy boost_archive_delete on public.boost_dashboard_archives
 for delete to authenticated using (
  user_id = (select auth.uid())
  and organization_id = (select public.current_organization_id())
  and (select public.has_permission('social_inbox.read'))
  and public.can_access_social_page(page_id, 'read')
 );

revoke all on public.boost_dashboard_archives from public, anon, authenticated;
grant select, insert, delete on public.boost_dashboard_archives to authenticated;

comment on table public.boost_dashboard_archives is
 'User/Page/ad-account scoped dashboard visibility. No Meta mutations. Restore deletes this preference only.';
