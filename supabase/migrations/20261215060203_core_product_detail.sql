-- Read one tenant-owned product with full stock totals; no catalogue or stock writes.
create function momo_core_private.product_detail(product_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a jsonb:=momo_employee_private.actor();org uuid:=momo_core_private.require_permission('products.read');
 product_value jsonb;stock_value jsonb;stock_allowed boolean:=public.has_permission('inventory.read');cost_allowed boolean:=public.has_permission('finance.view');
begin
 if org is distinct from (a->>'organization_id')::uuid then raise exception 'Product organization changed' using errcode='42501';end if;
 select jsonb_build_object('id',p.id,'name',p.name,'sku',p.sku,'barcode',p.barcode,'image_url',p.image_url,
  'category_id',p.category_id,'category_name',c.name,'sale_price',p.sale_price,'discount_price',p.discount_price,
  'cost_price',case when cost_allowed then p.cost_price end,'cost_visible',cost_allowed,'is_active',p.is_active,'updated_at',p.updated_at)
 into product_value from public.products p left join public.categories c on c.id=p.category_id and c.organization_id=org
 where p.id=product_id and p.organization_id=org;
 if product_value is null then raise exception 'Product unavailable' using errcode='P0002';end if;
 if stock_allowed then
  with reserved as(select o.warehouse_id,sum(i.quantity)::bigint quantity from public.orders o
   join public.order_items i on i.order_id=o.id and i.organization_id=o.organization_id
   where o.organization_id=org and i.product_id=product_detail.product_id and o.inventory_reserved and not o.reservation_released
    and o.status in('new','preparing') and not o.is_demo group by o.warehouse_id),
  rows as(select w.id warehouse_id,w.name warehouse_name,w.is_active warehouse_active,w.branch_id,b.name branch_name,
   x.quantity::bigint available_quantity,coalesce(r.quantity,0) reserved_quantity,
   x.quantity::bigint+coalesce(r.quantity,0) physical_quantity,x.updated_at
   from public.inventory_balances x join public.warehouses w on w.id=x.warehouse_id and w.organization_id=org
   left join public.branches b on b.id=w.branch_id and b.organization_id=org
   left join reserved r on r.warehouse_id=w.id where x.organization_id=org and x.product_id=product_detail.product_id),
  branch_rows as(select branch_id,branch_name,sum(available_quantity) available_quantity,sum(reserved_quantity) reserved_quantity,sum(physical_quantity) physical_quantity
   from rows group by branch_id,branch_name)
  select jsonb_build_object('available',true,'total_warehouses',(select count(*) from rows),'limited',(select count(*)>500 from rows),
   'totals',jsonb_build_object('available',coalesce(sum(available_quantity),0),'reserved',coalesce(sum(reserved_quantity),0),'physical',coalesce(sum(physical_quantity),0)),
   'branches',coalesce((select jsonb_agg(to_jsonb(b) order by branch_name nulls last,branch_id) from branch_rows b),'[]'),
   'warehouses',coalesce((select jsonb_agg(to_jsonb(q) order by q.warehouse_name,q.warehouse_id) from(select * from rows order by warehouse_name,warehouse_id limit 500)q),'[]'),
   'snapshot_at',clock_timestamp()) into stock_value from rows;
 else stock_value:=jsonb_build_object('available',false,'total_warehouses',null,'limited',false,'totals',null,'branches','[]'::jsonb,'warehouses','[]'::jsonb,'snapshot_at',null);
 end if;
 return jsonb_build_object('version',1,'product',product_value,'inventory',stock_value);
end $$;
create function public.core_product_detail(product_id uuid) returns jsonb language sql stable security invoker set search_path='' as $$select momo_core_private.product_detail($1)$$;
revoke all on function momo_core_private.product_detail(uuid),public.core_product_detail(uuid) from public,anon,authenticated,service_role;
grant usage on schema momo_core_private to authenticated;
grant execute on function momo_core_private.product_detail(uuid),public.core_product_detail(uuid) to authenticated;
notify pgrst,'reload schema';
