# MOMO ERP: two-module release

Scope: existing AI assistant and Facebook Inbox UI only. Inbox is named **Чат шүүх**, follows Orders in the sidebar, and opens after sign-in. Ten preserved business modules show **Тун удахгүй** and cannot be activated by click or hash; no code/business records are deleted. Existing authentication, recovery, RBAC and tenant/Page checks remain. Paused core modules do not initialize background CRUD.

AI remains a grounded catalog assistant (not a configured LLM). It reuses the real catalog service and confirmed-stock RPC. Missing inventory rights or omitted stock returns unknown, never a fabricated zero. Product access still requires products.read; stock also requires inventory.read. No grants are added.

## Safety

MOMO_UI_MODE defaults to ai-social; explicit full restores old navigation on a future build. Review-only mode blocks send before transport and disables the button for both Messenger/comments. Backend send and order-create flags must remain false. Unconnected Pages show an honest connection notice; production does not render server mock chats. No Meta token, private Bearer or service key is added to the frontend.

## Verification

- Final local PostgreSQL15 regression:259 PASS,0 FAIL,2 SKIPPED (separate external database entry points; owned local integration itself ran).
- CUA browser acceptance:19 checks PASS with actual local GoTrue/PostgREST/PG15 and explicit localhost-only Inbox fixtures. Includes default route,10 Soon clicks, edit/approve, no send, Page switch isolation, real catalog+stock, logout and missing permission denial. See docs/evidence/two-module-browser.json.
- Build and JS syntax checks PASS. Build copies only curated public files and no legacy catalog/private exports.
- Production static snapshot11/11 matches9893185; isolated frontend restore11/11 SHA256 verified. See docs/evidence/two-module-ui-backup.json. This is a FRONTEND backup, not a complete database/Auth restore claim.
- Authenticated immutable Vercel deployment/rollout verification and hosted read-only acceptance recorded separately before release.

## Reversible configuration

Only organization6c8017d2-664b-4290-b8e5-c08067e23714 is eligible. Existing Page UUIDa2aadc9f-f481-4025-96ff-ce57ed9e1668 maps to Khoroolol390502957490832 and remains disconnected until a separately validated Meta connection. Existing permissions allow Admin to use the two modules; Manager/Operator roles are not broadened.

Intended five existing flags:momo_ai_ui,momo_ai_grounded_search,social_inbox_ui,social_inbox_read,social_inbox_ai_draft. Snapshot on2026-12-01:all false,updated_by null,updated_at2026-11-30T17:39:39.762991Z. Send/order flags false. Apply only after verifying exact project/org/Page and compare-and-swap preconditions. Capture post-update timestamp for safe rollback; never clobber another operator's subsequent configuration.

## Frontend rollback

Previous production deployment:JujZefmHFdnVdhcPkpsoRD2vebiQ, source9893185b8cc9563d34b24af220dad4933cc2069c, immutableURLhttps://momo-15urd9pjl-momoshop1.vercel.app. Keep it. Normal logged-in Vercel deployment page identifies it asReady/current before release. After rollout, use its Instant Rollback/Promote action to restore original aliases. Static snapshot outside Git can rebuild the exact old artifact if needed. No database rollback/migration is part of this UI release. Separately restore only five flags to captured old values using exact post-update timestamps.

Production database contents/Auth, schema, Edge Function deployments, Render services, Meta subscriptions/tokens and automatic replies are excluded from this release. A future real Messenger acceptance still needs Meta Account Confirmation and validated Khoroolol connection.

## Selected Inbox contract and release limits

The existing preview Phase9 adapter is reused behind phase9Messaging in ai-social mode for exact approved production/sandbox project origins. The legacy v1 adapter remains available for explicit rollback. Current frontend-to-hosted-sandbox HTTP/JWT acceptance:22 PASS,0 FAIL,1 SKIPPED(native capabilities is absent; mapped status is tested),1 optional BLOCKED(unconfigured generic v1 mock). The SELECTED Phase9 adapter is PASS; no legacy success is invented. Human edit/approve is validated by local fixtures and contract tests, not claimed as a real Messenger send.

Production Phase9 source v1 was read without modifying it. Read-only OPTIONS from erp.momoshop.mn returned503/user_disabled. This global backend control remains unchanged. The existing Khoroolol registry remains disconnected and the UI stops before requesting its chats. Thus this is a UI/readiness release, not a live Facebook messaging GO. Do not enable production Edge/worker/send controls under this release.

Authorized Vercel browser verified the retained immutable previous deployment is reachable and presents its existing login form; raw unauthenticated302 protection was respected. See docs/evidence/two-module-rollback-browser.json.

## Production rollout observed

PR#1 merged normally as b4aa0ac517d7bda25aab4462c822d7bb13acd2b9; tree identical to reviewed1522ef8. Vercel deploymentD2jGVWhH2Mn8iUaRC2iRX8TLQV28 isReady/Current/Production and aliases erp.momoshop.mn. Exact12-file static HTTP acceptance PASS; runtimeproduction origin,ai-social andPhase9 binding verified. Five configflags were enabled at2026-12-01T08:59:53.964049Z only after compare-and-swap of the saved snapshot, exact Khoroolol binding,RLS and send-off preconditions. Both send/order flags remain false; backend/global worker/Meta controls unchanged.

Production browser login/recovery navigation PASS without external email. Authenticated production menu session is SKIPPED because no existing production account session was available; no synthetic account/impersonation was created there. Local authenticated CUA19checks and source-identical production policy/static/no-sendchecks are recorded separately. Full database/Authrestore and liveMessengeracceptance are not claimed.

Frontend rollback target retained; five-flag rollback is documented with exacttimestampCAS in docs/two-module-flags-rollback.sql. Production rollback was not executed merely to test the UI release. The isolated frontend restore/hashvalidation PASS establishes the artifact restore path.
