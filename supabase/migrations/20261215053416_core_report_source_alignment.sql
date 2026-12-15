-- Read-only operational source alignment; saved reports and manual figures are untouched.
create table momo_reports_private.core_source_baselines(signature text primary key,definition text not null);
alter table momo_reports_private.core_source_baselines enable row level security;
revoke all on momo_reports_private.core_source_baselines from public,anon,authenticated,service_role;
insert into momo_reports_private.core_source_baselines select s,pg_get_functiondef(s::regprocedure) from unnest(array['momo_reports_private.erp_period_summary(uuid,text,date,date)','momo_reports_private.product_order_erp(uuid,date,date)','momo_reports_private.data_summary(jsonb)'])s;
create function momo_reports_private.procurement_report_source(org uuid,starts date,ends date) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare first_at timestamptz:=starts::timestamp at time zone 'Asia/Ulaanbaatar';last_at timestamptz:=(ends+1)::timestamp at time zone 'Asia/Ulaanbaatar';ordered_units numeric;received_units numeric;docs jsonb;total_documents bigint;remaining_units numeric;cost_allowed boolean:=public.has_permission('finance.view');
begin
 select coalesce(sum(i.quantity),0) into ordered_units from public.core_procurements p join public.core_procurement_items i on i.procurement_id=p.id and i.organization_id=org where p.organization_id=org and p.status<>'cancelled' and p.created_at>=first_at and p.created_at<last_at;
 select coalesce(sum(m.quantity_delta),0) into received_units from public.inventory_movements m join public.core_procurements p on p.id=m.reference_id and p.organization_id=m.organization_id where m.organization_id=org and m.reference_type='procurement' and m.movement_type='income' and m.quantity_delta>0 and m.created_at>=first_at and m.created_at<last_at;
 select count(*) into total_documents from public.core_procurements where organization_id=org;
 select coalesce(sum(i.quantity-i.received_quantity),0) into remaining_units from public.core_procurements p join public.core_procurement_items i on i.procurement_id=p.id and i.organization_id=org where p.organization_id=org and p.status<>'cancelled';
 select coalesce(jsonb_agg(q.obj order by q.created_at desc,q.id),'[]') into docs from(select p.id,p.created_at,jsonb_build_object('document_id',p.id,'warehouse',w.name,'branch',b.name,'status',p.status,'ordered_on',(p.created_at at time zone 'Asia/Ulaanbaatar')::date,'expected_on',p.expected_on,'units',sum(i.quantity),'received_units',sum(i.received_quantity),'remaining_units',case when p.status<>'cancelled' then sum(i.quantity-i.received_quantity) else 0 end,'total_amount',case when cost_allowed then p.total_amount end,
 'paid',case when cost_allowed then momo_finance_private.procurement_paid(org,p.id) end,'payable',case when cost_allowed and p.total_amount is not null and p.status<>'cancelled' then greatest(p.total_amount-momo_finance_private.procurement_paid(org,p.id),0) end)obj
 from public.core_procurements p join public.core_procurement_items i on i.procurement_id=p.id and i.organization_id=org join public.warehouses w on w.id=p.warehouse_id and w.organization_id=org left join public.branches b on b.id=p.branch_id and b.organization_id=org where p.organization_id=org group by p.id,w.name,b.name order by p.created_at desc,p.id limit 100)q;
 return jsonb_build_object('source','core_procurements','from',starts,'to',ends,'snapshot_at',clock_timestamp(),'cost_visible',cost_allowed,'total_documents',total_documents,'truncated',total_documents>100,'current_remaining_units',remaining_units,'rows',docs,'metrics',jsonb_build_array(
 jsonb_build_object('key','procurement_ordered_units','label','ERP · Хүчинтэй татан авалтын захиалсан тоо (үүссэн хугацаа)','unit','тоо','actual',ordered_units,'available',true,'source','erp_procurements'),
 jsonb_build_object('key','procurement_received_units','label','ERP · Хүлээн авсан бараа (хүлээн авсан хугацаа)','unit','тоо','actual',received_units,'available',true,'source','erp_procurement_receipts')),
 'note','Захиалсан тоо нь сонгосон хугацаанд үүссэн, одоо хүчинтэй баримтаас; ирсэн тоо нь бодит агуулахын хүлээн авалтын хөдөлгөөнөөс. Дэлгэрэнгүй мөр ба үлдсэн тоо нь одоогийн snapshot. Гараар хадгалсан худалдан авалтад нэмж нэгтгээгүй.');
end $$;
revoke all on function momo_reports_private.procurement_report_source(uuid,date,date) from public,anon,authenticated,service_role;
do $align$
declare d text;needle text;replacement text;
begin
 select replace(definition,E'\r\n',E'\n') into d from momo_reports_private.core_source_baselines where signature='momo_reports_private.erp_period_summary(uuid,text,date,date)';
 needle:='if kind=''retail'' then'||chr(10)||'  return jsonb_build_object(''from'',starts,''to'',ends,''metrics'',jsonb_build_array('||chr(10)||'   jsonb_build_object(''key'',''revenue'',''label'',''Шууд борлуулалтын орлого'',''unit'',''₮'',''actual'',null,''available'',false,''source'',''unavailable''),'||chr(10)||'   jsonb_build_object(''key'',''transactions'',''label'',''Шууд худалдан авалт'',''unit'',''тоо'',''actual'',null,''available'',false,''source'',''unavailable'')),''series'',''[]''::jsonb);'||chr(10)||' end if;';
 if position(needle in d)=0 then raise exception 'Retail source predecessor requires review';end if;d:=replace(d,needle,'');
 needle:='kind=''online_sales'' and\s*\(o.facebook_page_id is not null or o.lead_id is not null\)';
 if(select count(*) from regexp_matches(d,needle,'g'))<>3 then raise exception 'Online source predecessor requires review';end if;
 replacement:='kind=''retail'' and o.sales_channel=''store'' or kind=''online_sales'' and (o.sales_channel in(''facebook'',''instagram'',''website'') or o.sales_channel is null and(o.facebook_page_id is not null or o.lead_id is not null))';
 d:=regexp_replace(d,needle,replacement,'g');
 needle:='metrics jsonb;daily jsonb;';if position(needle in d)=0 then raise exception 'Period declaration requires review';end if;d:=replace(d,needle,needle||'auto_period jsonb;');
 needle:='if kind=''purchasing'' then return momo_reports_private.product_order_period(org,starts,ends);end if;';
 if position(needle in d)=0 then raise exception 'Purchasing period predecessor requires review';end if;
 d:=replace(d,needle,'if kind=''purchasing'' then auto_period:=momo_reports_private.product_order_period(org,starts,ends);return auto_period||jsonb_build_object(''metrics'',(auto_period->''metrics'')||(momo_reports_private.procurement_report_source(org,starts,ends)->''metrics''));end if;');
 needle:='else'||chr(10)||'  metrics:=jsonb_build_array';
 if position(needle in d)=0 then raise exception 'Retail metric predecessor requires review';end if;
 replacement:='elsif kind=''retail'' then metrics:=jsonb_build_array(jsonb_build_object(''key'',''revenue'',''label'',''Шууд борлуулалтын орлого · хүргэгдсэн'',''unit'',''₮'',''actual'',revenue,''available'',true,''source'',''erp_store_orders''),jsonb_build_object(''key'',''transactions'',''label'',''Шууд худалдан авалт · хүргэгдсэн'',''unit'',''тоо'',''actual'',delivered_count,''available'',true,''source'',''erp_store_orders''),jsonb_build_object(''key'',''basket_average'',''label'',''Шууд борлуулалтын сагсны дундаж'',''unit'',''₮'',''actual'',case when delivered_count>0 then round(revenue/delivered_count,2) end,''available'',delivered_count>0,''source'',''erp_store_orders''));'||chr(10)||needle;
 d:=replace(d,needle,replacement);execute d;
 select replace(definition,E'\r\n',E'\n') into d from momo_reports_private.core_source_baselines where signature='momo_reports_private.product_order_erp(uuid,date,date)';
 needle:='''availability'',jsonb_build_object(''stock'',stock_available,''images'',false,''procurement'',false';
 if position(needle in d)=0 then raise exception 'Procurement availability predecessor requires review';end if;
 d:=replace(d,needle,'''procurement'',momo_reports_private.procurement_report_source(org,starts,ends),''availability'',jsonb_build_object(''stock'',stock_available,''images'',false,''procurement'',true');
 d:=replace(d,'Зураг, нийлүүлэгчийн худалдан авалт, CNY санхүүжилт, бүс болон дэлгүүр/хүргэлтийн хувь батлах эх сурвалж байхгүй тул гараар бүртгэнэ.','ERP татан авалт нь тусдаа бодит эх сурвалж; гараар хадгалсан худалдан авалттай нийлүүлж давхар тооцоогүй. Зураг, CNY санхүүжилт, бүс болон дэлгүүр/хүргэлтийн хувийг гараар бүртгэнэ.');
 execute d;
 select replace(definition,E'\r\n',E'\n') into d from momo_reports_private.core_source_baselines where signature='momo_reports_private.data_summary(jsonb)';
 d:=replace(d,'Шууд борлуулалтын POS/суваг батлах өгөгдөл ERP-д байхгүй. Холбоосгүй захиалгыг шууд борлуулалт гэж таамаглаагүй; гараар бүртгэсэн тайланг ашиглана.','Шууд борлуулалтад store сувагтай, хүргэгдсэн захиалгыг тооцов. Суваггүй хуучин захиалгыг дэлгүүрийн борлуулалт гэж таамаглаагүй; гараар хадгалсан дүн тусдаа хэвээр.');
 d:=replace(d,'Автомат цахим борлуулалтад Page эсвэл дугаарын холбоостой захиалгыг хамруулсан.','Цахим борлуулалтад facebook, instagram, website сувагтай захиалга; зөвхөн суваггүй хуучин мөрд Page/дугаарын холбоосыг ашиглав. Store/phone/other сувгийг Page холбоостой байсан ч цахимд давхар оруулаагүй.');
 execute d;
end $align$;
notify pgrst,'reload schema';
