import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { createBotAccessCheckHandler } from '../_shared/bot-access-check.mjs';

// This endpoint authenticates a dedicated server credential itself, so the
// platform JWT verifier is intentionally disabled only for this function.
// The service-role key remains inside the Supabase Edge runtime.
Deno.serve(createBotAccessCheckHandler({
  createClient,
  env: (name: string) => Deno.env.get(name),
}));
