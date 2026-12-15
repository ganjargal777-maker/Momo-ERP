-- Expand report-draft imports only. No ERP product, inventory or business row changes.
create table momo_reports_private.product_import_baselines(signature text primary key,definition text not null);
alter table momo_reports_private.product_import_baselines enable row level security;
revoke all on momo_reports_private.product_import_baselines from public,anon,authenticated,service_role;
insert into momo_reports_private.product_import_baselines
select signature,pg_get_functiondef(signature::regprocedure) from unnest(array[
 'momo_reports_private.validate_data(jsonb)','momo_reports_private.validate_product_order(jsonb)',
 'momo_reports_private.source_report_rows(uuid,uuid,text,date,date)']) signature;

do $patch$ declare definition text;needle text;begin
 definition:=pg_get_functiondef('momo_reports_private.validate_data(jsonb)'::regprocedure);
 needle:='octet_length(value::text)>800000';
 if position(needle in definition)=0 then raise exception 'Report import size predecessor requires review';end if;
 execute replace(definition,needle,'octet_length(value::text)>2097152');

 definition:=pg_get_functiondef('momo_reports_private.validate_product_order(jsonb)'::regprocedure);
 needle:='octet_length(value::text)>700000';
 if position(needle in definition)=0 then raise exception 'Product import size predecessor requires review';end if;
 definition:=replace(definition,needle,'octet_length(value::text)>2097152');
 needle:='jsonb_array_length(value->section)>100';
 if position(needle in definition)=0 then raise exception 'Product import row limit predecessor requires review';end if;
 definition:=replace(definition,needle,'jsonb_array_length(value->section)>2000');
 definition:=replace(definition,'At most 100 product/order rows per section','At most 2000 product/order rows per section');
 needle:='when ''inventory'' then array[''name'',''image'',''code'',''category'',''warehouse_stock'',''weekly_sales'',''cover_days'',''status'',''stockout_risk'',''reorder_suggestion'']';
 if position(needle in definition)=0 then raise exception 'Stock import field predecessor requires review';end if;
 definition:=replace(definition,needle,'when ''inventory'' then array[''name'',''image'',''code'',''category'',''unit_cost'',''warehouse_stock'',''weekly_sales'',''cover_days'',''status'',''stockout_risk'',''reorder_suggestion'']');
 needle:='when ''inventory'' then array[''warehouse_stock'',''weekly_sales'',''cover_days'']';
 if position(needle in definition)=0 then raise exception 'Stock import numeric predecessor requires review';end if;
 definition:=replace(definition,needle,'when ''inventory'' then array[''unit_cost'',''warehouse_stock'',''weekly_sales'',''cover_days'']');
 needle:='when ''purchases'' then array[''name'',''image'',''link'',''buy_price'',''sell_price'',''quantity'',''transport'',''total_cost'',''planned_profit'',''status'',''eta'']';
 if position(needle in definition)=0 then raise exception 'Purchase import SKU predecessor requires review';end if;
 definition:=replace(definition,needle,'when ''purchases'' then array[''name'',''image'',''code'',''link'',''buy_price'',''sell_price'',''quantity'',''transport'',''total_cost'',''planned_profit'',''status'',''eta'']');
 execute definition;

 -- These are user-entered report action fields, not employee directory records.
 definition:=pg_get_functiondef('momo_reports_private.source_report_rows(uuid,uuid,text,date,date)'::regprocedure);
 needle:='jsonb_build_object(''title'',a->>''title'',''due_date'',a->>''due_date'',''status'',a->>''status'')';
 if position(needle in definition)=0 then raise exception 'Meeting action source predecessor requires review';end if;
 execute replace(definition,needle,'jsonb_build_object(''title'',a->>''title'',''owner'',a->>''owner'',''due_date'',a->>''due_date'',''status'',a->>''status'',''note'',a->>''note'')');
end $patch$;
-- CREATE OR REPLACE preserves the exact existing guarded function ACLs.
