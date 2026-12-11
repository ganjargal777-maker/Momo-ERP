import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { createEmployeeAiChatHandler } from './handler.mjs';
Deno.serve(createEmployeeAiChatHandler({createClient,env:(name:string)=>Deno.env.get(name),logger:(event:{stage:string})=>console.info('employee-ai-chat',event)}));
