-- Harden the private replay-protection ledger for projects where
-- 202612010001 was applied before row-level security was added there.
-- All reads and writes continue through the SECURITY DEFINER decision RPC.

alter table momo_bot_private.access_request_nonces enable row level security;

revoke all on momo_bot_private.access_request_nonces
  from public, anon, authenticated, service_role;
