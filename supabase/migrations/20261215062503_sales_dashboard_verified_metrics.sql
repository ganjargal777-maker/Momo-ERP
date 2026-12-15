-- Read-only dashboard: canonical ERP cohorts and verified, bounded Messenger counts.
create schema momo_dashboard_private;
revoke all on schema momo_dashboard_private from public,anon,authenticated,service_role;
create function momo_dashboard_private.records(org uuid,starts timestamptz,ends timestamptz,page uuid,employee uuid,dept text)
returns table(kind text,id uuid,page_id uuid,employee_id uuid,department text,origin text,status text,called boolean,converted boolean,regional boolean,pending_payment boolean,confirmed boolean)
language sql stable security definer set search_path='' as $$
 select 'lead',l.id,l.facebook_page_id,coalesce(l.assigned_operator_id,l.created_by),l.department,l.origin,l.status::text,
 l.call_attempts>0 or l.last_called_at is not null,l.converted_order_id is not null and exists(select 1 from public.orders o where o.id=l.converted_order_id and o.organization_id=org and not o.is_demo),l.regional_required,l.regional_required and l.regional_status in('payment_pending','payment_review'),false
 from public.leads l where l.organization_id=org and not l.is_demo and l.created_at>=starts and l.created_at<ends
 and momo_order_workflow_private.record_allowed(l.assigned_operator_id,l.created_by,l.department)
 and(page is null or l.facebook_page_id=page)and(employee is null or coalesce(l.assigned_operator_id,l.created_by)=employee)and(dept is null or l.department=dept)
 union all
 select 'order',o.id,o.facebook_page_id,coalesce(o.assignee_id,o.created_by),o.department,o.origin,o.status::text,false,false,false,false,o.confirmed_at is not null
 from public.orders o where o.organization_id=org and not o.is_demo and o.created_at>=starts and o.created_at<ends
 and momo_order_workflow_private.record_allowed(o.assignee_id,o.created_by,o.department)
 and(page is null or o.facebook_page_id=page)and(employee is null or coalesce(o.assignee_id,o.created_by)=employee)and(dept is null or o.department=dept)
$$;
create function momo_dashboard_private.outcomes(rows jsonb) returns jsonb language sql immutable set search_path='' as $$
 with r as(select * from jsonb_to_recordset(rows)as x(kind text,origin text,status text,called boolean,converted boolean,regional boolean,pending_payment boolean,confirmed boolean)),
 n as(select count(*)filter(where kind='lead')leads,count(*)filter(where kind='order')orders,count(*)filter(where kind='lead' and converted)converted,count(*)filter(where kind='order' and status='delivered')delivered,count(*)filter(where kind='order' and status='cancelled')cancelled,count(*)filter(where kind='order' and status in('delivered','cancelled','returned'))terminal from r)
 select jsonb_build_object('leads',n.leads,'orders',n.orders,'aiLeads',(select count(*)from r where kind='lead'and origin='messenger_ai'),'manualLeads',(select count(*)from r where kind='lead'and origin='manual'),'legacyLeads',(select count(*)from r where kind='lead'and origin='legacy'),
 'aiOrders',(select count(*)from r where kind='order'and origin='messenger_ai'),'manualOrders',(select count(*)from r where kind='order'and origin='manual'),'legacyOrders',(select count(*)from r where kind='order'and origin='legacy'),
 'calledLeads',(select count(*)from r where kind='lead'and called),'uncalledLeads',(select count(*)from r where kind='lead'and not called),'convertedLeads',n.converted,'leadConversionPercent',round(100.0*n.converted/nullif(n.leads,0),2),
 'regionalLeads',(select count(*)from r where kind='lead'and regional),'pendingPaymentLeads',(select count(*)from r where kind='lead'and pending_payment),
 'confirmedOrders',(select count(*)from r where kind='order'and status='new'and confirmed),'newUnconfirmedOrders',(select count(*)from r where kind='order'and status='new'and not confirmed),
 'preparingOrders',(select count(*)from r where kind='order'and status='preparing'),'inTransitOrders',(select count(*)from r where kind='order'and status='in_transit'),'deliveredOrders',n.delivered,
 'postponedOrders',(select count(*)from r where kind='order'and status='postponed'),'cancelledOrders',n.cancelled,'returnedOrders',(select count(*)from r where kind='order'and status='returned'),
 'deliveryOutcomePercent',round(100.0*n.delivered/nullif(n.terminal,0),2),'cancellationPercent',round(100.0*n.cancelled/nullif(n.orders,0),2))from n
$$;
create function momo_dashboard_private.chats(org uuid,starts timestamptz,ends timestamptz,page uuid,employee uuid,dept text)returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;tables text;begin
 if not public.has_permission('social_inbox.read')then return jsonb_build_object('available',false,'coverage_verified',false,'conversations',null,'inboundMessages',null,'reason','social_inbox_permission_required');end if;
 if not momo_employee_private.is_global_role_admin(auth.uid())or employee is not null or dept is not null then return jsonb_build_object('available',false,'coverage_verified',false,'conversations',null,'inboundMessages',null,'reason','canonical_conversation_assignment_unavailable');end if;
 foreach tables in array array['namespaces','phase9_registry','phase9_contexts','messages','phase9_message_index']loop
 if to_regclass('momo_messaging.'||tables)is null then return jsonb_build_object('available',false,'coverage_verified',false,'conversations',null,'inboundMessages',null,'reason','canonical_messaging_unavailable');end if;end loop;
 execute $query$
 with bound as(select g.namespace_id,g.erp_page_id from momo_messaging.phase9_registry g join momo_messaging.namespaces n on n.id=g.namespace_id and n.organization_id=g.organization_id and n.erp_page_id=g.erp_page_id and n.page_id=g.page_id
 join public.facebook_pages p on p.id=g.erp_page_id and p.organization_id=g.organization_id and p.external_page_id=g.page_id
 join public.profiles a on a.id=g.runtime_actor and a.organization_id=g.organization_id and a.status='active'
 where g.organization_id=$1 and g.active and not n.restore_only and p.is_active and p.connection_status='connected' and g.page_id<>'574979225690328' and p.id<>'854feefb-fb18-4d1f-b5d0-147d44d401f6'::uuid
 and($4 is null or g.erp_page_id=$4)and public.can_access_social_page(g.erp_page_id,'read')),
 inbound as(select b.erp_page_id,m.namespace_id,m.conversation_id,m.id from bound b join momo_messaging.messages m on m.namespace_id=b.namespace_id
 join momo_messaging.phase9_message_index i on i.namespace_id=m.namespace_id and i.message_id=m.id and i.direction='in'
 join momo_messaging.phase9_contexts c on c.namespace_id=m.namespace_id and c.conversation_id=m.conversation_id and c.channel='messenger' and not c.deleted
 where m.event_at>=$2 and m.event_at<$3),
 grouped as(select erp_page_id,count(*)messages,count(distinct(namespace_id,conversation_id))conversations from inbound group by erp_page_id)
 select jsonb_build_object('available',(select count(*)>0 from bound),'coverage_verified',(select count(*)>0 from bound),'coverage','bound_canonical_pages_only','boundPages',(select count(*)from bound),
 'conversations',case when exists(select 1 from bound)then(select count(distinct(namespace_id,conversation_id))from inbound)end,'inboundMessages',case when exists(select 1 from bound)then(select count(*)from inbound)end,
 'by_page',coalesce((select jsonb_agg(jsonb_build_object('page_id',b.erp_page_id,'conversations',coalesce(g.conversations,0),'inboundMessages',coalesce(g.messages,0)))from bound b left join grouped g on g.erp_page_id=b.erp_page_id),'[]'::jsonb),
 'reason',case when not exists(select 1 from bound)then 'verified_tenant_page_binding_unavailable' end)
 $query$ into result using org,starts,ends,page;return result;
end $$;
create function momo_dashboard_private.summary(payload jsonb)returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;starts date:=coalesce((payload->>'from')::date,(clock_timestamp()at time zone'Asia/Ulaanbaatar')::date);ends date:=coalesce((payload->>'to')::date,starts);first_at timestamptz;last_at timestamptz;
 page uuid:=nullif(payload->>'page_id','')::uuid;employee uuid:=nullif(payload->>'employee_id','')::uuid;dept text:=nullif(trim(payload->>'department'),'');raw jsonb;totals jsonb;pages jsonb;employees jsonb;options jsonb;chats jsonb;financials jsonb;profit jsonb;begin
 if not public.has_permission('dashboard.view')then raise exception 'Dashboard permission required'using errcode='42501';end if;
 perform momo_core_private.check_payload(payload,array['from','to','page_id','employee_id','department']);
 if ends<starts or ends-starts>366 or length(dept)>200 or dept~'[[:cntrl:]]'then raise exception 'Invalid Dashboard period or department'using errcode='22023';end if;
 if page is not null and not exists(select 1 from public.facebook_pages where id=page and organization_id=org)or employee is not null and not exists(select 1 from public.profiles p where p.id=employee and p.organization_id=org and momo_order_workflow_private.record_allowed(p.id,p.id,p.department))then raise exception 'Dashboard filter outside assigned tenant/team'using errcode='42501';end if;
 first_at:=starts::timestamp at time zone'Asia/Ulaanbaatar';last_at:=(ends+1)::timestamp at time zone'Asia/Ulaanbaatar';
 select coalesce(jsonb_agg(to_jsonb(r)),'[]')into raw from momo_dashboard_private.records(org,first_at,last_at,page,employee,dept)r;totals:=momo_dashboard_private.outcomes(raw);
 with r as(select *from jsonb_to_recordset(raw)as x(kind text,id uuid,page_id uuid,employee_id uuid,department text,origin text,status text,called boolean,converted boolean,regional boolean,pending_payment boolean,confirmed boolean)),g as(select page_id,jsonb_agg(to_jsonb(r))rows from r group by page_id)
 select coalesce(jsonb_agg(jsonb_build_object('page_id',g.page_id,'name',coalesce(p.name,'Page оноогоогүй'),'totals',momo_dashboard_private.outcomes(g.rows))),'[]')into pages from g left join public.facebook_pages p on p.id=g.page_id and p.organization_id=org;
 with r as(select *from jsonb_to_recordset(raw)as x(kind text,id uuid,page_id uuid,employee_id uuid,department text,origin text,status text,called boolean,converted boolean,regional boolean,pending_payment boolean,confirmed boolean)),g as(select employee_id,jsonb_agg(to_jsonb(r))rows from r group by employee_id)
 select coalesce(jsonb_agg(jsonb_build_object('employee_id',g.employee_id,'name',coalesce(nullif(concat_ws(' ',p.last_name,p.first_name),''),'Ажилтан оноогоогүй'),'totals',momo_dashboard_private.outcomes(g.rows))),'[]')into employees from g left join public.profiles p on p.id=g.employee_id and p.organization_id=org;
 select jsonb_build_object('employees',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',concat_ws(' ',p.last_name,p.first_name),'department',p.department)order by p.first_name),'[]')from public.profiles p where p.organization_id=org and p.status='active'and momo_order_workflow_private.record_allowed(p.id,p.id,p.department)),
 'pages',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name)order by p.name),'[]')from public.facebook_pages p where p.organization_id=org and(exists(select 1 from public.leads l where l.facebook_page_id=p.id and l.organization_id=org and not l.is_demo and momo_order_workflow_private.record_allowed(l.assigned_operator_id,l.created_by,l.department))or exists(select 1 from public.orders o where o.facebook_page_id=p.id and o.organization_id=org and not o.is_demo and momo_order_workflow_private.record_allowed(o.assignee_id,o.created_by,o.department))or public.can_access_social_page(p.id,'read'))))into options;
 chats:=momo_dashboard_private.chats(org,first_at,last_at,page,employee,dept);
 if not public.has_permission('finance.view')then financials:=jsonb_build_object('available',false,'reason','finance_permission_required');
 elsif not momo_employee_private.is_global_role_admin(auth.uid())and employee is null then financials:=jsonb_build_object('available',false,'reason','select_scoped_employee_for_finance');
 else profit:=momo_finance_private.sales_profit(jsonb_strip_nulls(jsonb_build_object('from',starts,'to',ends,'page_id',page,'employee_id',employee,'department',dept)));
 financials:=jsonb_build_object('available',true,'basis','delivered_at_period_and_recorded_expenses','currency','MNT','totals',profit->'totals','by_page',profit->'by_page','by_employee',profit->'by_employee','by_product',profit->'by_product','advertising',profit->'advertising','note',profit->'note');end if;
 return jsonb_build_object('version',1,'source','canonical_erp_and_bound_messenger','timezone','Asia/Ulaanbaatar','from',starts,'to',ends,'snapshot_at',statement_timestamp(),'cohort','created_at_current_outcome','totals',totals,'by_page',pages,'by_employee',employees,'options',options,'chats',chats,'financials',financials,
 'note','Дугаар/захиалга нь сонгосон хугацаанд бүртгэгдсэн мэдээллийн өнөөгийн төлөв. Хөрвөлтийг тэр хугацаанд бүртгэгдсэн дугааруудаас тооцно. Хүргэлтийн хувь нь хүргэгдсэн/(хүргэгдсэн+цуцлагдсан+буцаагдсан). Санхүү нь хүргэгдсэн өдрийн орлого, санхүүгийн бүртгэлийн өдрийн зарлагаар тусдаа тооцогдоно. Эх үүсвэр тодорхойгүй бүртгэлийг AI эсвэл гараар гэж таамаглаагүй.');
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'Invalid Dashboard filter'using errcode='22023';end $$;
create function public.core_sales_dashboard(payload jsonb default'{}')returns jsonb language sql stable security invoker set search_path=''as $$select momo_dashboard_private.summary(payload)$$;
revoke all on all functions in schema momo_dashboard_private from public,anon,authenticated,service_role;
revoke all on function public.core_sales_dashboard(jsonb)from public,anon,authenticated,service_role;
grant usage on schema momo_dashboard_private to authenticated;
grant execute on function momo_dashboard_private.summary(jsonb),public.core_sales_dashboard(jsonb)to authenticated;
notify pgrst,'reload schema';
