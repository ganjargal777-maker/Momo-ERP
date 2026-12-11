// Synthetic fixture helpers only; never provision hosted Auth or read .env.
import {randomUUID} from 'node:crypto';
export const LIVE_SESSION_MIGRATION='20261211045304_social_live_session_and_attendance_name_bounds.sql';
export async function installEmployeeAuthSessionFixture(client){
 await client.query(`alter table auth.users add column if not exists deleted_at timestamptz;
  alter table auth.users add column if not exists banned_until timestamptz;
  create table if not exists auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,not_after timestamptz);
  create or replace function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)$$;
  grant execute on function auth.jwt() to authenticated,anon,service_role;`);
}
export async function createEmployeeAuthSession(client,user,sessions){
 const id=randomUUID();await client.query("insert into auth.sessions(id,user_id,not_after) values($1,$2,now()+interval '1 hour')",[id,user]);sessions.set(user,id);return id;
}
export async function setEmployeeAuthClaims(client,user,sessions,overrides={}){
 const claims=user?{sub:user,role:'authenticated',session_id:sessions.get(user),exp:Math.floor(Date.now()/1000)+3600,...overrides}:{};
 await client.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",[user??'',JSON.stringify(claims)]);
}
