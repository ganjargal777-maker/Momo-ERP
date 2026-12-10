import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { createReportAnalysisHandler } from './handler.mjs';

// Keep the platform JWT verifier enabled. The handler also verifies the live
// Auth user, active profile, role permissions and report-department assignment.
Deno.serve(createReportAnalysisHandler({
  createClient,
  env: (name: string) => Deno.env.get(name),
  logger: (event: { stage: string }) => console.info('report-analysis', event),
}));
