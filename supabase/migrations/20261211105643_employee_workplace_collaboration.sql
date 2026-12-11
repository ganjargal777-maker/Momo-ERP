-- Internal workplace collaboration. No provider, email, Meta or production data.
create schema momo_workplace_private;
revoke all on schema momo_workplace_private from public,anon,authenticated,service_role;
grant usage on schema momo_workplace_private to authenticated;
create table momo_workplace_private.notifications(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 recipient_id uuid not null references public.profiles(id),source_type text not null check(source_type in('task','feedback','poll')),
 source_id uuid not null,source_version integer not null default 1,data jsonb not null,
 created_at timestamptz not null default clock_timestamp(),read_at timestamptz,
 unique(organization_id,recipient_id,source_type,source_id,source_version));
create index workplace_notifications_recipient_idx on momo_workplace_private.notifications(organization_id,recipient_id,created_at desc,id desc);
create table momo_workplace_private.feedback(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 sender_id uuid not null references public.profiles(id),recipient_id uuid not null references public.profiles(id),
 anonymous boolean not null,title text not null check(length(title) between 1 and 200),body text not null check(length(body) between 1 and 4000),
 created_at timestamptz not null default clock_timestamp());
create index workplace_feedback_recipient_idx on momo_workplace_private.feedback(organization_id,recipient_id,created_at desc,id desc);
create index workplace_feedback_sender_idx on momo_workplace_private.feedback(organization_id,sender_id,created_at desc,id desc);
create table momo_workplace_private.polls(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 creator_id uuid not null references public.profiles(id),question text not null check(length(question) between 1 and 200),
 description text not null default '' check(length(description)<=2000),options text[] not null check(cardinality(options) between 2 and 8),
 closes_at timestamptz,closed_at timestamptz,version integer not null default 1 check(version>0),created_at timestamptz not null default clock_timestamp());
create index workplace_polls_org_idx on momo_workplace_private.polls(organization_id,created_at desc,id desc);
create table momo_workplace_private.votes(
 poll_id uuid not null references momo_workplace_private.polls(id),voter_id uuid not null references public.profiles(id),
 option_index integer not null check(option_index between 0 and 7),created_at timestamptz not null default clock_timestamp(),primary key(poll_id,voter_id));
create table momo_workplace_private.receipts(
 actor_id uuid not null references public.profiles(id),operation text not null,request_id uuid not null,payload_hash text not null,
 result_id uuid not null,created_at timestamptz not null default clock_timestamp(),primary key(actor_id,operation,request_id));
create table momo_workplace_private.audit(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),
 actor_id uuid not null references public.profiles(id),action text not null,resource_type text not null,resource_id uuid not null,
 details jsonb not null default '{}'::jsonb,created_at timestamptz not null default clock_timestamp());
do $$declare tab text;begin foreach tab in array array['notifications','feedback','polls','votes','receipts','audit'] loop
 execute format('alter table momo_workplace_private.%I enable row level security',tab);
 execute format('revoke all on momo_workplace_private.%I from public,anon,authenticated,service_role',tab);
end loop;end $$;

create function momo_workplace_private.actor(mutating boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;begin
 if mutating then perform pg_advisory_xact_lock(hashtextextended(org::text,110));a:=momo_employee_private.actor();
  if (a->>'organization_id')::uuid<>org then raise exception 'Workplace authority changed' using errcode='42501';end if;end if;
 return a||jsonb_build_object('workplace_admin',momo_employee_private.management_tier((a->>'id')::uuid)>=3);
end $$;
create function momo_workplace_private.export_feedback(r momo_workplace_private.feedback,a jsonb) returns jsonb
language sql stable security definer set search_path='' as $$select jsonb_build_object('id',r.id,'title',r.title,'body',r.body,'anonymous',r.anonymous,
 'recipient',jsonb_build_object('id',r.recipient_id,'name',coalesce(momo_employee_private.subject_descriptor(r.recipient_id)->>'name','Ажилтан')),
 'sender',case when not r.anonymous or coalesce((a->>'workplace_admin')::boolean,false) then jsonb_build_object('id',r.sender_id,'name',coalesce(momo_employee_private.subject_descriptor(r.sender_id)->>'name','Ажилтан')) else null end,
 'mine',r.sender_id=(a->>'id')::uuid,'created_at',r.created_at)$$;
create function momo_workplace_private.export_poll(r momo_workplace_private.polls,a jsonb) returns jsonb
language sql stable security definer set search_path='' as $$select jsonb_build_object('id',r.id,'question',r.question,'description',r.description,
 'creator',jsonb_build_object('id',r.creator_id,'name',coalesce(momo_employee_private.subject_descriptor(r.creator_id)->>'name','Ажилтан')),
 'options',(select jsonb_agg(jsonb_build_object('index',i-1,'text',r.options[i],'votes',(select count(*) from momo_workplace_private.votes v where v.poll_id=r.id and v.option_index=i-1)) order by i) from generate_subscripts(r.options,1) i),
 'total_votes',(select count(*) from momo_workplace_private.votes v where v.poll_id=r.id),
 'my_vote',(select option_index from momo_workplace_private.votes v where v.poll_id=r.id and v.voter_id=(a->>'id')::uuid),
 'closed',r.closed_at is not null or(r.closes_at is not null and r.closes_at<=clock_timestamp()),'closes_at',r.closes_at,'closed_at',r.closed_at,'version',r.version,
 'can_close',r.creator_id=(a->>'id')::uuid or coalesce((a->>'workplace_admin')::boolean,false),'created_at',r.created_at)$$;
create function momo_workplace_private.context() returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor();members jsonb;begin
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',m.value->>'name','department',m.value->>'department') order by m.value->>'name',p.id),'[]'::jsonb) into members
 from public.profiles p cross join lateral(select momo_employee_private.member(p.id) value) m
 where p.organization_id=(a->>'organization_id')::uuid and m.value is not null;
 return jsonb_build_object('actor_id',a->>'id','organization_id',a->>'organization_id','is_admin',(a->>'workplace_admin')::boolean,'members',members,
 'unread_count',(select count(*) from momo_workplace_private.notifications n where n.organization_id=(a->>'organization_id')::uuid and n.recipient_id=(a->>'id')::uuid and n.read_at is null));
end $$;
create function momo_workplace_private.list(resource text,before_time timestamptz,before_id uuid,page_size integer) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor();items jsonb;last_row jsonb;begin
 if resource is null or resource not in('notification','feedback','poll') or page_size is null or page_size not between 1 and 100 or (before_time is null)<>(before_id is null) or(before_time is not null and not isfinite(before_time)) then raise exception 'Invalid workplace list' using errcode='22023';end if;
 if resource='notification' then
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id desc),'[]'::jsonb) into items from(select n.id,n.source_type,n.source_id,n.data,n.created_at,n.read_at from momo_workplace_private.notifications n
   where n.organization_id=(a->>'organization_id')::uuid and n.recipient_id=(a->>'id')::uuid and(before_time is null or(n.created_at,n.id)<(before_time,before_id)) order by n.created_at desc,n.id desc limit page_size) x;
 elsif resource='feedback' then
  select coalesce(jsonb_agg(momo_workplace_private.export_feedback(x,a) order by x.created_at desc,x.id desc),'[]'::jsonb) into items from(select f.* from momo_workplace_private.feedback f
   where f.organization_id=(a->>'organization_id')::uuid and(f.sender_id=(a->>'id')::uuid or f.recipient_id=(a->>'id')::uuid or(a->>'workplace_admin')::boolean) and(before_time is null or(f.created_at,f.id)<(before_time,before_id)) order by f.created_at desc,f.id desc limit page_size) x;
 else
  select coalesce(jsonb_agg(momo_workplace_private.export_poll(x,a) order by x.created_at desc,x.id desc),'[]'::jsonb) into items from(select p.* from momo_workplace_private.polls p
   where p.organization_id=(a->>'organization_id')::uuid and(before_time is null or(p.created_at,p.id)<(before_time,before_id)) order by p.created_at desc,p.id desc limit page_size) x;
 end if;
 last_row:=items->(jsonb_array_length(items)-1);return jsonb_build_object('items',items,'next_cursor',case when jsonb_array_length(items)=page_size then jsonb_build_object('created_at',last_row->'created_at','id',last_row->'id') else null end);
end $$;
create function momo_workplace_private.feedback_send(request_id uuid,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor(true);org uuid:=(a->>'organization_id')::uuid;uid uuid:=(a->>'id')::uuid;target uuid;b jsonb;r momo_workplace_private.feedback;receipt momo_workplace_private.receipts;begin
 if request_id is null or payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>20000 or exists(select 1 from jsonb_object_keys(payload) k where k not in('recipient_id','title','body','anonymous')) or
 jsonb_typeof(payload->'recipient_id') is distinct from 'string' or jsonb_typeof(payload->'title') is distinct from 'string' or length(trim(payload->>'title')) not between 1 and 200 or jsonb_typeof(payload->'body') is distinct from 'string' or length(trim(payload->>'body')) not between 1 and 4000 or jsonb_typeof(payload->'anonymous') is distinct from 'boolean' then raise exception 'Invalid feedback' using errcode='22023';end if;
 select * into receipt from momo_workplace_private.receipts q where q.actor_id=uid and q.operation='feedback' and q.request_id=feedback_send.request_id;
 if found then if receipt.payload_hash<>md5(payload::text) then raise exception 'Request key reused' using errcode='22023';end if;select * into r from momo_workplace_private.feedback f where f.id=receipt.result_id and f.organization_id=org;return momo_workplace_private.export_feedback(r,a)||jsonb_build_object('replayed',true);end if;
 target:=(payload->>'recipient_id')::uuid;b:=momo_employee_private.member(target);if b is null or(b->>'organization_id')::uuid<>org then raise exception 'Active recipient required' using errcode='42501';end if;
 if(select count(*) from momo_workplace_private.feedback f where f.sender_id=uid and f.created_at>clock_timestamp()-interval '1 day')>=100 then raise exception 'Feedback usage limit' using errcode='54000';end if;
 insert into momo_workplace_private.feedback(organization_id,sender_id,recipient_id,anonymous,title,body) values(org,uid,target,(payload->>'anonymous')::boolean,trim(payload->>'title'),trim(payload->>'body')) returning * into r;
 insert into momo_workplace_private.notifications(organization_id,recipient_id,source_type,source_id,data) values(org,target,'feedback',r.id,jsonb_build_object('title','Шинэ санал хүсэлт','body','Танд санал хүсэлт ирлээ.')) on conflict do nothing;
 insert into momo_workplace_private.receipts values(uid,'feedback',request_id,md5(payload::text),r.id,clock_timestamp());
 insert into momo_workplace_private.audit(organization_id,actor_id,action,resource_type,resource_id) values(org,uid,'created','feedback',r.id);
 return momo_workplace_private.export_feedback(r,a)||jsonb_build_object('replayed',false);
exception when invalid_text_representation then raise exception 'Invalid feedback field' using errcode='22023';end $$;
create function momo_workplace_private.poll_create(request_id uuid,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor(true);org uuid:=(a->>'organization_id')::uuid;uid uuid:=(a->>'id')::uuid;r momo_workplace_private.polls;receipt momo_workplace_private.receipts;choices text[];closing timestamptz;begin
 if request_id is null or payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>20000 or exists(select 1 from jsonb_object_keys(payload) k where k not in('question','description','options','closes_at')) or jsonb_typeof(payload->'question') is distinct from 'string' or length(trim(payload->>'question')) not between 1 and 200 or jsonb_typeof(payload->'options') is distinct from 'array' or jsonb_array_length(payload->'options') not between 2 and 8 or exists(select 1 from jsonb_array_elements(payload->'options') v where jsonb_typeof(v)<>'string' or length(trim(v#>>'{}')) not between 1 and 120) or(payload?'description' and(jsonb_typeof(payload->'description') is distinct from 'string' or length(payload->>'description')>2000)) then raise exception 'Invalid poll' using errcode='22023';end if;
 select array_agg(trim(v) order by i) into choices from jsonb_array_elements_text(payload->'options') with ordinality o(v,i);if(select count(distinct lower(v)) from unnest(choices) v)<>cardinality(choices) then raise exception 'Duplicate poll options' using errcode='22023';end if;
 select * into receipt from momo_workplace_private.receipts q where q.actor_id=uid and q.operation='poll' and q.request_id=poll_create.request_id;
 if found then if receipt.payload_hash<>md5(payload::text) then raise exception 'Request key reused' using errcode='22023';end if;select * into r from momo_workplace_private.polls p where p.id=receipt.result_id and p.organization_id=org;return momo_workplace_private.export_poll(r,a)||jsonb_build_object('replayed',true);end if;
 if payload->>'closes_at' is not null then if jsonb_typeof(payload->'closes_at')<>'string' then raise exception 'Invalid poll close time' using errcode='22023';end if;closing:=(payload->>'closes_at')::timestamptz;if not isfinite(closing) or closing<=clock_timestamp() or closing>clock_timestamp()+interval '366 days' then raise exception 'Invalid poll close time' using errcode='22023';end if;end if;
 if(select count(*) from momo_workplace_private.polls p where p.creator_id=uid and p.created_at>clock_timestamp()-interval '1 day')>=20 then raise exception 'Poll usage limit' using errcode='54000';end if;
 insert into momo_workplace_private.polls(organization_id,creator_id,question,description,options,closes_at) values(org,uid,trim(payload->>'question'),coalesce(payload->>'description',''),choices,closing) returning * into r;
 insert into momo_workplace_private.notifications(organization_id,recipient_id,source_type,source_id,data) select org,p.id,'poll',r.id,jsonb_build_object('title','Шинэ санал асуулга','body',r.question) from public.profiles p where p.organization_id=org and momo_employee_private.member(p.id) is not null on conflict do nothing;
 insert into momo_workplace_private.receipts values(uid,'poll',request_id,md5(payload::text),r.id,clock_timestamp());
 insert into momo_workplace_private.audit(organization_id,actor_id,action,resource_type,resource_id) values(org,uid,'created','poll',r.id);
 return momo_workplace_private.export_poll(r,a)||jsonb_build_object('replayed',false);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid poll field' using errcode='22023';end $$;
create function momo_workplace_private.poll_vote(request_id uuid,target_poll uuid,choice integer) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor(true);uid uuid:=(a->>'id')::uuid;org uuid:=(a->>'organization_id')::uuid;r momo_workplace_private.polls;receipt momo_workplace_private.receipts;prior integer;hash text:=md5(jsonb_build_array(target_poll,choice)::text);replay boolean:=false;begin
 if request_id is null or target_poll is null or choice is null then raise exception 'Invalid vote' using errcode='22023';end if;
 select * into r from momo_workplace_private.polls p where p.id=target_poll and p.organization_id=org for update;if not found then raise exception 'Poll unavailable' using errcode='42501';end if;
 if choice<0 or choice>=cardinality(r.options) then raise exception 'Invalid option' using errcode='22023';end if;
 select * into receipt from momo_workplace_private.receipts q where q.actor_id=uid and q.operation='vote' and q.request_id=poll_vote.request_id;
 if found then if receipt.payload_hash<>hash then raise exception 'Request key reused' using errcode='22023';end if;return momo_workplace_private.export_poll(r,a)||jsonb_build_object('replayed',true);end if;
 select v.option_index into prior from momo_workplace_private.votes v where v.poll_id=target_poll and v.voter_id=uid;
 if found then if prior<>choice then raise exception 'Vote already recorded' using errcode='40001';end if;replay:=true;
 else if r.closed_at is not null or(r.closes_at is not null and r.closes_at<=clock_timestamp()) then raise exception 'Poll closed' using errcode='40001';end if;
  insert into momo_workplace_private.votes(poll_id,voter_id,option_index) values(target_poll,uid,choice);
  insert into momo_workplace_private.audit(organization_id,actor_id,action,resource_type,resource_id) values(org,uid,'voted','poll',r.id);
 end if;
 insert into momo_workplace_private.receipts values(uid,'vote',request_id,hash,r.id,clock_timestamp());return momo_workplace_private.export_poll(r,a)||jsonb_build_object('replayed',replay);
end $$;
create function momo_workplace_private.poll_close(target_poll uuid,expected_version integer) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor(true);r momo_workplace_private.polls;begin
 select * into r from momo_workplace_private.polls p where p.id=target_poll and p.organization_id=(a->>'organization_id')::uuid for update;
 if not found or(r.creator_id<>(a->>'id')::uuid and not(a->>'workplace_admin')::boolean) then raise exception 'Poll closing denied' using errcode='42501';end if;
 if expected_version is null then raise exception 'Version required' using errcode='22023';end if;
 if r.closed_at is not null then return momo_workplace_private.export_poll(r,a)||jsonb_build_object('replayed',true);end if;
 if expected_version<>r.version then raise exception 'Poll changed' using errcode='40001';end if;
 update momo_workplace_private.polls p set closed_at=clock_timestamp(),version=p.version+1 where p.id=r.id returning * into r;
 insert into momo_workplace_private.audit(organization_id,actor_id,action,resource_type,resource_id) values((a->>'organization_id')::uuid,(a->>'id')::uuid,'closed','poll',r.id);
 return momo_workplace_private.export_poll(r,a)||jsonb_build_object('replayed',false);
end $$;
create function momo_workplace_private.notification_read(target_notification uuid) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor(true);n momo_workplace_private.notifications;begin
 update momo_workplace_private.notifications x set read_at=coalesce(x.read_at,clock_timestamp()) where x.id=target_notification and x.organization_id=(a->>'organization_id')::uuid and x.recipient_id=(a->>'id')::uuid returning * into n;
 if not found then raise exception 'Notification unavailable' using errcode='42501';end if;
 return jsonb_build_object('id',n.id,'read_at',n.read_at);
end $$;
-- Existing tasks/directives remain existing employee Social records. The AFTER
-- trigger and notice commit together; an assignment version is delivered once.
create function momo_workplace_private.task_notification() returns trigger
language plpgsql security definer set search_path='' as $$declare a jsonb;b jsonb;begin
 if new.kind<>'task' or auth.uid() is null or new.subject_id is null or new.subject_id=new.updated_by then return new;end if;
 if TG_OP='UPDATE' and new.subject_id is not distinct from old.subject_id then return new;end if;
 a:=momo_employee_private.actor();b:=momo_employee_private.member(new.subject_id);
 if b is null or(a->>'organization_id')::uuid<>new.organization_id or(a->>'id')::uuid<>new.updated_by or not momo_employee_private.can_assign(a,b) then raise exception 'Task notification authority denied' using errcode='42501';end if;
 insert into momo_workplace_private.notifications(organization_id,recipient_id,source_type,source_id,source_version,data)
 values(new.organization_id,new.subject_id,'task',new.id,new.version,jsonb_build_object('title','Шинэ даалгавар','body',new.data->>'title')) on conflict do nothing;return new;
end $$;
create trigger workplace_task_assignment after insert or update on momo_employee_private.records for each row execute function momo_workplace_private.task_notification();
create function momo_workplace_private.task_save(request_id uuid,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$declare a jsonb:=momo_workplace_private.actor(true);uid uuid:=(a->>'id')::uuid;r jsonb;receipt momo_workplace_private.receipts;record momo_employee_private.records;begin
 if request_id is null or payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>30000 then raise exception 'Invalid task request' using errcode='22023';end if;
 select * into receipt from momo_workplace_private.receipts q where q.actor_id=uid and q.operation='task' and q.request_id=task_save.request_id;
 if found then if receipt.payload_hash<>md5(payload::text) then raise exception 'Request key reused' using errcode='22023';end if;select * into record from momo_employee_private.records x where x.id=receipt.result_id and x.organization_id=(a->>'organization_id')::uuid;
  if not found or not momo_employee_private.visible(a,record) then raise exception 'Task unavailable' using errcode='42501';end if;return momo_employee_private.export_record(record)||jsonb_build_object('replayed',true);end if;
 r:=momo_employee_private.save('task',payload);insert into momo_workplace_private.receipts values(uid,'task',request_id,md5(payload::text),(r->>'id')::uuid,clock_timestamp());return r||jsonb_build_object('replayed',false);
end $$;
revoke all on all functions in schema momo_workplace_private from public,anon,authenticated,service_role;
grant execute on function momo_workplace_private.context(),momo_workplace_private.list(text,timestamptz,uuid,integer),momo_workplace_private.feedback_send(uuid,jsonb),momo_workplace_private.poll_create(uuid,jsonb),momo_workplace_private.poll_vote(uuid,uuid,integer),momo_workplace_private.poll_close(uuid,integer),momo_workplace_private.notification_read(uuid),momo_workplace_private.task_save(uuid,jsonb) to authenticated;
create function public.employee_workplace_context() returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.context()$$;
create function public.employee_workplace_list(resource text,before_time timestamptz default null,before_id uuid default null,page_size integer default 50) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.list(resource,before_time,before_id,page_size)$$;
create function public.employee_workplace_feedback_send(request_id uuid,payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.feedback_send(request_id,payload)$$;
create function public.employee_workplace_poll_create(request_id uuid,payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.poll_create(request_id,payload)$$;
create function public.employee_workplace_poll_vote(request_id uuid,target_poll uuid,choice integer) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.poll_vote(request_id,target_poll,choice)$$;
create function public.employee_workplace_poll_close(target_poll uuid,expected_version integer) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.poll_close(target_poll,expected_version)$$;
create function public.employee_workplace_notification_read(target_notification uuid) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.notification_read(target_notification)$$;
create function public.employee_workplace_task_save(request_id uuid,payload jsonb) returns jsonb language sql security invoker set search_path='' as $$select momo_workplace_private.task_save(request_id,payload)$$;
revoke all on function public.employee_workplace_context(),public.employee_workplace_list(text,timestamptz,uuid,integer),public.employee_workplace_feedback_send(uuid,jsonb),public.employee_workplace_poll_create(uuid,jsonb),public.employee_workplace_poll_vote(uuid,uuid,integer),public.employee_workplace_poll_close(uuid,integer),public.employee_workplace_notification_read(uuid),public.employee_workplace_task_save(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.employee_workplace_context(),public.employee_workplace_list(text,timestamptz,uuid,integer),public.employee_workplace_feedback_send(uuid,jsonb),public.employee_workplace_poll_create(uuid,jsonb),public.employee_workplace_poll_vote(uuid,uuid,integer),public.employee_workplace_poll_close(uuid,integer),public.employee_workplace_notification_read(uuid),public.employee_workplace_task_save(uuid,jsonb) to authenticated;
