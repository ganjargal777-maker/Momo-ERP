import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { createAgentManagementHandler } from './handler.mjs';

// Keep platform verify_jwt=true. Every action also rechecks the live caller's
// profile/session, organization, current permission and selected Page under RLS.
Deno.serve(createAgentManagementHandler({
  createClient,
  env: (name: string) => Deno.env.get(name),
}));
