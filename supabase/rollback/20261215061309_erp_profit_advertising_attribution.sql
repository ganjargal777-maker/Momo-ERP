-- Restore the report source and disable the new APIs. Keep every cash entry and attribution.
do $$declare d text;begin select definition into d from momo_finance_private.profit_report_baseline;execute d;end $$;
revoke all on function public.core_record_advertising_expense(jsonb),public.core_sales_profit(jsonb),momo_finance_private.record_advertising(jsonb),momo_finance_private.sales_profit(jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
