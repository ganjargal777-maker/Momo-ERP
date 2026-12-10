import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { createBoostDashboardHandler } from './handler.mjs';

// The employee JWT and existing Page grants are verified again by the handler.
// Never add a service-role client or Meta token to this adapter.
Deno.serve(createBoostDashboardHandler({ createClient, env: (name: string) => Deno.env.get(name), fetchImpl: fetch }));
