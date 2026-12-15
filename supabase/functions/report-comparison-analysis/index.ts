import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { createComparisonAnalysisHandler } from './handler.mjs';

// The authored calculation modules are identical to the public report modules.
// No service-role key, report write, provider tools or automatic paid request.
const shared=globalThis as unknown as Record<string, unknown>;
if(!shared.window)shared.window=globalThis;
await import('../../../dist/report-model.js');
await import('../../../dist/product-order-report.js');
await import('../../../dist/report-statistics-model.js');
await import('../../../dist/report-weekly-comparison.js');
await import('../../../dist/report-insights-core.js');
Deno.serve(createComparisonAnalysisHandler({createClient,
  models:{M:shared.MomoReportModel,A:shared.MomoReportStatisticsModel,W:shared.MomoReportWeeklyComparison},
  core:shared.MomoReportInsightsCore,providerReleaseApproved:false,env:(name:string)=>Deno.env.get(name)}));
