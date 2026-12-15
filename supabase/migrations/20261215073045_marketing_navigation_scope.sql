-- Navigation proof only. No permission grants, business writes or new ledger.
create function momo_core_private.marketing_navigation() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=(a->>'organization_id')::uuid;eligible boolean;report_allowed boolean:=false;begin
 select p.department='Маркетинг' or momo_employee_private.is_global_role_admin(p.id)into eligible from public.profiles p where p.id=auth.uid()and p.organization_id=org and p.status='active';
 eligible:=coalesce(eligible,false);
 if eligible then select exists(select 1 from public.report_departments d where d.organization_id=org and d.template_key='marketing'and d.active and momo_reports_private.actor_department(auth.uid(),d.id,false))into report_allowed;end if;
 return jsonb_build_object('version',1,'actor_id',auth.uid(),'organization_id',org,'eligible',eligible,'links',jsonb_build_object(
 'agent',eligible and public.has_permission('ai_assistant.use')and public.has_permission('pages.read'),
 'inbox',eligible and public.has_permission('social_inbox.read'),
 'pages',eligible and public.has_permission('pages.read')and public.has_permission('social_inbox.read'),
 'boost',eligible and public.has_permission('social_inbox.read'),
 'reports',eligible and report_allowed),'verified_at',statement_timestamp());
end $$;
create function public.core_marketing_navigation() returns jsonb language sql stable security invoker set search_path=''as $$select momo_core_private.marketing_navigation()$$;
revoke all on function momo_core_private.marketing_navigation(),public.core_marketing_navigation()from public,anon,authenticated,service_role;
grant execute on function momo_core_private.marketing_navigation(),public.core_marketing_navigation()to authenticated;
notify pgrst,'reload schema';
