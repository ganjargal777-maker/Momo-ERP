-- Personal employee chat reuses existing ai_threads/ai_messages. No ERP read or
-- administrative grant is implied by general-purpose chat access.
create or replace function momo_employee_private.base_codes() returns text[] language sql immutable set search_path='' as $$
 select array['social.posts.read','social.posts.write','social.tasks.read','social.tasks.create','social.tasks.update',
 'social.directory.read','social.events.read','social.events.write','social.leave.read','social.leave.request','social.attendance.read','social.payroll.read',
 'social.attendance.clock','social.attendance.actual.read','ai_assistant.use']::text[]
$$;
insert into public.role_permissions(role_id,permission_code)
 select id,'ai_assistant.use' from public.roles where name<>'Meta App Reviewer' on conflict do nothing;
insert into public.role_permission_scopes(role_id,permission_code,scope)
 select role_id,'ai_assistant.use','organization' from public.role_permissions where permission_code='ai_assistant.use' on conflict do nothing;

create function momo_employee_private.ai_chat_actor(target uuid,sid uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select momo_employee_private.member(target) where exists(
  select 1 from auth.sessions s join auth.users u on u.id=s.user_id
  where s.id=sid and s.user_id=target and (s.not_after is null or s.not_after>clock_timestamp())
   and u.deleted_at is null and (u.banned_until is null or u.banned_until<=clock_timestamp()))
$$;
create function public.employee_ai_chat_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_variable
declare a jsonb:=momo_employee_private.actor();begin
 return jsonb_build_object('actor_id',a->>'id','organization_id',a->>'organization_id',
  'session_id',auth.jwt()->>'session_id','expires_at',to_timestamp((auth.jwt()->>'exp')::numeric),
  'general_chat',true,'enabled',exists(select 1 from public.feature_flags f where f.organization_id=(a->>'organization_id')::uuid and f.key='momo_ai_ui' and f.enabled));
end $$;
create function public.employee_ai_chat_allowed() returns boolean
language plpgsql stable security definer set search_path='' as $$begin
 perform momo_employee_private.require_live_session();
 return momo_employee_private.member(auth.uid()) is not null;
end $$;

-- Existing client-authored grounded answers are preserved and explicitly labelled.
-- Only the service receipt RPCs may author future assistant turns.
alter table public.ai_messages add column origin text not null default 'legacy'
 check(origin in('legacy','personal-ai'));

-- RLS remains own-user and own-organization, including employees without roles.
-- The live session is rechecked on every direct history access.
drop policy ai_threads_owner on public.ai_threads;
create policy ai_threads_owner on public.ai_threads for all to authenticated
 using(organization_id=public.current_organization_id() and owner_id=auth.uid() and (select public.employee_ai_chat_allowed()))
 with check(organization_id=public.current_organization_id() and owner_id=auth.uid() and (select public.employee_ai_chat_allowed()));
drop policy ai_messages_owner_read on public.ai_messages;
create policy ai_messages_owner_read on public.ai_messages for select to authenticated
 using(organization_id=public.current_organization_id() and (select public.employee_ai_chat_allowed()) and exists(select 1 from public.ai_threads t where t.id=thread_id and t.owner_id=auth.uid() and t.organization_id=ai_messages.organization_id));
drop policy ai_messages_owner_insert on public.ai_messages;
create policy ai_messages_owner_insert on public.ai_messages for insert to authenticated
 with check(role='user' and origin='legacy' and organization_id=public.current_organization_id() and created_by=auth.uid() and (select public.employee_ai_chat_allowed()) and exists(select 1 from public.ai_threads t where t.id=thread_id and t.owner_id=auth.uid() and t.organization_id=ai_messages.organization_id));
create index ai_messages_thread_history_idx on public.ai_messages(thread_id,created_at,id);
create table momo_employee_private.ai_chat_requests(
 actor_id uuid not null references public.profiles(id) on delete restrict,
 request_id uuid not null,organization_id uuid not null references public.organizations(id) on delete restrict,
 thread_id uuid not null references public.ai_threads(id) on delete cascade,session_id uuid not null,
 jwt_expires_at timestamptz not null,prompt_hash text not null,
 state text not null check(state in('pending','completed','failed','uncertain')),
 user_message_id uuid not null references public.ai_messages(id) on delete cascade,
 assistant_message_id uuid references public.ai_messages(id) on delete set null,
 created_at timestamptz not null default now(),finished_at timestamptz,
 primary key(actor_id,request_id));
alter table momo_employee_private.ai_chat_requests enable row level security;
revoke all on momo_employee_private.ai_chat_requests from public,anon,authenticated,service_role;
create index ai_chat_requests_actor_time_idx on momo_employee_private.ai_chat_requests(actor_id,created_at);

create function public.employee_ai_chat_claim(actor_id uuid,session_id uuid,jwt_expires_at timestamptz,thread_id uuid,request_id uuid,prompt text) returns jsonb
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare a jsonb;t public.ai_threads;r momo_employee_private.ai_chat_requests;mid uuid;history jsonb;lock_org uuid;begin
 if actor_id is null or session_id is null or thread_id is null or request_id is null or jwt_expires_at is null or jwt_expires_at<=clock_timestamp()
  or prompt is null or length(trim(prompt)) not between 1 and 4000 then raise exception 'Invalid AI request' using errcode='22023';end if;
 -- Share the management revocation lock before any actor/thread/receipt lock.
 -- This admission is linearized before or after revoke; a provider already
 -- admitted before revoke can finish remotely, but finish rechecks authority.
 select p.organization_id into lock_org from public.profiles p where p.id=actor_id;
 if lock_org is null then raise exception 'AI access revoked' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(lock_org::text,110));
 perform pg_advisory_xact_lock(hashtextextended(actor_id::text,290));
 a:=momo_employee_private.ai_chat_actor(actor_id,session_id);
 if a is null or (a->>'organization_id')::uuid<>lock_org or jwt_expires_at<=clock_timestamp() or not exists(select 1 from public.feature_flags f where f.organization_id=(a->>'organization_id')::uuid and f.key='momo_ai_ui' and f.enabled) then raise exception 'AI access revoked' using errcode='42501';end if;
 select * into t from public.ai_threads x where x.id=thread_id and x.owner_id=actor_id and x.organization_id=(a->>'organization_id')::uuid for update;
 if not found then raise exception 'AI thread unavailable' using errcode='42501';end if;
 select * into r from momo_employee_private.ai_chat_requests q where q.actor_id=employee_ai_chat_claim.actor_id and q.request_id=employee_ai_chat_claim.request_id for update;
 if found then
  if r.thread_id<>thread_id or r.prompt_hash<>md5(prompt) then raise exception 'AI request key reused' using errcode='22023';end if;
  if r.state='completed' then return jsonb_build_object('cached',true,'message',(select to_jsonb(m) from public.ai_messages m where m.id=r.assistant_message_id),'thread_id',thread_id);end if;
  raise exception 'AI request already started; check history before retry' using errcode='40001';
 end if;
 if (select count(*) from momo_employee_private.ai_chat_requests q where q.actor_id=employee_ai_chat_claim.actor_id and q.created_at>clock_timestamp()-interval '1 minute')>=6
  or (select count(*) from momo_employee_private.ai_chat_requests q where q.actor_id=employee_ai_chat_claim.actor_id and q.created_at>clock_timestamp()-interval '1 day')>=60 then raise exception 'AI usage limit reached' using errcode='54000';end if;
 update momo_employee_private.ai_chat_requests q set state='uncertain',finished_at=now() where q.actor_id=employee_ai_chat_claim.actor_id and q.thread_id=employee_ai_chat_claim.thread_id and q.state='pending' and q.created_at<clock_timestamp()-interval '2 minutes';
 if exists(select 1 from momo_employee_private.ai_chat_requests q where q.thread_id=employee_ai_chat_claim.thread_id and q.state='pending') then raise exception 'AI thread busy' using errcode='40001';end if;
 insert into public.ai_messages(organization_id,thread_id,role,content,created_by,origin) values(t.organization_id,t.id,'user',prompt,actor_id,'personal-ai') returning id into mid;
 insert into momo_employee_private.ai_chat_requests values(actor_id,request_id,t.organization_id,t.id,session_id,jwt_expires_at,md5(prompt),'pending',mid,null,now(),null);
 update public.ai_threads x set updated_at=now() where x.id=t.id;
 select coalesce(jsonb_agg(jsonb_build_object('role',m.role,'content',left(m.content,6000)) order by m.created_at,m.id),'[]'::jsonb) into history
 from(select x.* from public.ai_messages x where x.thread_id=t.id and x.organization_id=t.organization_id
  and exists(select 1 from momo_employee_private.ai_chat_requests q where q.actor_id=employee_ai_chat_claim.actor_id and q.thread_id=t.id
   and (q.user_message_id=x.id or(q.state='completed' and q.assistant_message_id=x.id)))
  order by x.created_at desc,x.id desc limit 20) m;
 return jsonb_build_object('cached',false,'history',history,'thread_id',t.id,'user_message_id',mid);
end $$;

create function public.employee_ai_chat_finish(actor_id uuid,request_id uuid,answer text) returns jsonb
language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
declare r momo_employee_private.ai_chat_requests;m public.ai_messages;a jsonb;lock_org uuid;lock_thread uuid;begin
 if answer is null or length(trim(answer)) not between 1 and 6000 then raise exception 'Invalid AI response' using errcode='22023';end if;
 -- Resolve lock keys without a row lock; every AI transaction takes locks in
 -- the same order: organization110 -> actor290 -> thread -> receipt.
 select q.organization_id,q.thread_id into lock_org,lock_thread from momo_employee_private.ai_chat_requests q
  where q.actor_id=employee_ai_chat_finish.actor_id and q.request_id=employee_ai_chat_finish.request_id;
 if lock_org is null then raise exception 'AI request unavailable' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(lock_org::text,110));
 perform pg_advisory_xact_lock(hashtextextended(actor_id::text,290));
 perform 1 from public.ai_threads t where t.id=lock_thread and t.organization_id=lock_org and t.owner_id=actor_id for update;
 if not found then raise exception 'AI thread unavailable' using errcode='42501';end if;
 select * into r from momo_employee_private.ai_chat_requests q where q.actor_id=employee_ai_chat_finish.actor_id and q.request_id=employee_ai_chat_finish.request_id for update;
 if not found or r.organization_id<>lock_org or r.thread_id<>lock_thread then raise exception 'AI request unavailable' using errcode='42501';end if;
 a:=momo_employee_private.ai_chat_actor(actor_id,r.session_id);
 if a is null or a->>'organization_id'<>r.organization_id::text or r.jwt_expires_at<=clock_timestamp()
  or not exists(select 1 from public.feature_flags f where f.organization_id=r.organization_id and f.key='momo_ai_ui' and f.enabled)
  or not exists(select 1 from public.ai_threads t where t.id=r.thread_id and t.owner_id=actor_id and t.organization_id=r.organization_id) then raise exception 'AI access revoked' using errcode='42501';end if;
 if r.state='completed' then select * into m from public.ai_messages where id=r.assistant_message_id;return to_jsonb(m);end if;
 if r.state<>'pending' then raise exception 'AI request outcome uncertain' using errcode='40001';end if;
 insert into public.ai_messages(organization_id,thread_id,role,content,created_by,origin) values(r.organization_id,r.thread_id,'assistant',answer,actor_id,'personal-ai') returning * into m;
 update momo_employee_private.ai_chat_requests q set state='completed',assistant_message_id=m.id,finished_at=now() where q.actor_id=actor_id and q.request_id=request_id;
 update public.ai_threads t set updated_at=now() where t.id=r.thread_id;
 return to_jsonb(m);
end $$;
create function public.employee_ai_chat_fail(actor_id uuid,request_id uuid,uncertain boolean) returns void
language plpgsql security definer set search_path='' as $$begin
 update momo_employee_private.ai_chat_requests q set state=case when uncertain then 'uncertain' else 'failed' end,finished_at=now()
  where q.actor_id=employee_ai_chat_fail.actor_id and q.request_id=employee_ai_chat_fail.request_id and q.state='pending';
end $$;
revoke all on function momo_employee_private.ai_chat_actor(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.employee_ai_chat_context(),public.employee_ai_chat_allowed() from public,anon,authenticated,service_role;
grant execute on function public.employee_ai_chat_context(),public.employee_ai_chat_allowed() to authenticated;
revoke all on function public.employee_ai_chat_claim(uuid,uuid,timestamptz,uuid,uuid,text),public.employee_ai_chat_finish(uuid,uuid,text),public.employee_ai_chat_fail(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.employee_ai_chat_claim(uuid,uuid,timestamptz,uuid,uuid,text),public.employee_ai_chat_finish(uuid,uuid,text),public.employee_ai_chat_fail(uuid,uuid,boolean) to service_role;
