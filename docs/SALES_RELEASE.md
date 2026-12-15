# MOMO ERP sales release — 2026-12-15

Implemented in the isolated release branch; the current complete archive
restore/rollback gate is GREEN. Production activation still requires the root's
strict predecessor check and deployment verification. Draft PR #5 is preserved.
Current main `bc1b82b` is reconciled, preserving its existing Marketing content
tracker. The fresh post-Marketing backup succeeded at 07:48:05 UTC;
all 1,266 original rows across 133 tables/11 schemas survived the exact eleven-file
apply and preserving rollback rehearsal, including the existing Marketing tracker.
the earlier `28P01` failures below are historical evidence. Exact new SQL, installed
dependency mappings and rollback order: [SALES_DEPLOYMENT_ORDER.md](SALES_DEPLOYMENT_ORDER.md).
The user-requested Marketing hub adds server-verified department visibility and
only three existing read permissions plus read-only Marketing report assignments;
Page/team access, finance and publication/send/budget rights remain unchanged.
Final consolidated Mongolian report: [SALES_RELEASE_REPORT.mn.md](SALES_RELEASE_REPORT.mn.md).

| Function | Main files | Behavior |
|---|---|---|
| Product detail | `core-catalog-service.js`, `core-catalog-ui.js`, migration `20261215060203` | Verified image/code/barcode/category/price; branch/warehouse available, reserved and physical quantities; cost requires finance permission. Existing manual entry and previewed XLSX import are reused. |
| Orders and assignment | `order-workflow-service.js`, `order-workflow-ui.js`, migration `20261215060205` | Rich create/edit, current server prices for new lines, agreed prices/costs retained for old lines, atomic stock, confirmation, scoped employee assignment and source Page/channel. |
| Messenger intake | `messenger-sales-ui.js`, migration `20261215061229`, companion Bot release | Existing canonical messages → one cycle/lead/order; exact retry and basis deduplication; explicit new purchases stay separate; verified sent quote required for auto conversion. MOMY excluded. |
| Leads and regional orders | `sales-workspace-service.js`, `sales-workspace-ui.js`, migration `20261215062435` | Six lead states, seven regional states, source chat, employee completion, separate payment verification permission, one actual existing income receipt and prepaid conversion. No duplicate cash ledger. |
| Delivery | existing order workflow assets, migration `20261215062439` | Eight user-facing states including confirmation, postponement and return; actor/time/reason history. Dispatched cancellation cannot claim a stock receipt; return status does not invent returned stock or refunds. |
| Prepaid accounting | migration `20261215064004`, existing regional/order UI | Allocated income and reversals counted once; returned/cancelled refunds, true receivables and payment holds. Replacement income needs separate verification before delivery resumes. |
| Dashboard and profit | `sales-dashboard-*`, `erp-profit-*`, migrations `20261215062503`, `20261215061309` | UB day/week/month and Page/employee/department filters, actual source/call/conversion/outcome counts, cost snapshots and recorded expenses. Unknown stock/cost/chat coverage stays unknown. Meta total ad spend remains unavailable until verified. |
| SIS preparation | existing SIS assets, migration `20261215060205` | 21:10 UB readiness/cutoff dashboard, immutable blocked snapshots, no live sync, dispatch or scheduler. API-independent manual import preview/history stays usable. |

All new tables are private metadata, audit, attribution or idempotency records.
Business leads/orders/products/inventory/cash continue in their existing tables.
Private functions check live sessions, tenant and managed-team scope. No frontend
service-role key, Meta token or provider secret is introduced.

Necessary checks passed on isolated synthetic PostgreSQL17 and local browser/Node
fixtures: scoped access, existing API/read-policy guards, immutable costs/cash,
duplicate retries and separate purchases, sent-quote confirmation, atomic stock
failure recovery, regional real-receipt allocation and preserving rollback. The
first delivery DB harness attempt failed on a CRLF-sensitive predecessor check;
normalizing fixture SQL fixed it and the same acceptance then passed.

Final review also found legacy delivery transitions bypassing preparation and
regional prepayments missing from receivable/refund calculations. A canonical-table
transition guard now covers legacy APIs, with dedicated passing regression checks.
The companion finance migration links allocation/reversal evidence and holds unpaid
regional dispatch; original cash entries remain immutable.

The owner approved minimized OpenAI product recognition during this work. The
companion Bot uses the existing server key/model, fixed Responses endpoint and
strict offered-product-ID output. Both activation flags remain false. Mocked provider
checks passed; no real model request or Meta send was performed.

Evidence: `docs/evidence/order-workflow-local.json`, `delivery-workflow-local.json`,
`regional-sales-local.json`, `messenger-sales-local.json`; current production findings
and the two failed read-only backup attempts are in `erp-independent-preflight.json`
and `erp-independent-backup.json`. Local PASS does not mean production PASS.

This release made no production changes. The initial 06:10 UTC preflight observed
ERP `da54a5c`, Messenger `e2adf6c`, legacy Bot runtime and `AUTO_REPLY=false`.
Subsequent main/readiness updates were preserved in the final merges (`6ea0193`
and `4ee6abc`); the initial observation is not a fresh production status claim.
Only one ERP Page had a connected credential reference; other Pages still need
verified provider access and runtime binding. A current Meta permission/recipient
gate has not passed. No SIS API credentials exist; actual sync remains disabled.
AutoBoost, SAGE, production customer/business rows and live Meta configuration are
unchanged. No paid service was created.

`vercel.json` suppresses automatic deployment only for this new release branch,
so pushing its reviewable draft cannot publish it against the unmigrated production
database. Other branches are unaffected by this branch rule. The setting follows
[Vercel's branch deployment configuration](https://vercel.com/docs/project-configuration/git-configuration).
Local build verification uses a synthetic loopback runtime; that ignored build is
not a production artifact and must be rebuilt with verified public configuration.

The earlier temporary read-only and protected-owner attempts failed at
`source_snapshot` with `28P01`; neither produced an archive. A fresh direct IPv6
read-only capture has now succeeded; see `sales-production-backup-20261215.json`.
The historical Dec14 archive still cannot satisfy the current finance restore gate.
Keep credentials in the existing owner-protected connection file or server secret
store; never paste them into chat, Git or browser runtime config.

After that blocker is resolved: capture and verify the current complete archive,
restore it in isolation, apply this exact release and rehearse preserving rollbacks.
Production migration history uses different timestamps for already-installed core
operations; compare predecessor definitions and deploy only the new reviewed files.
Do not blindly run an unrestricted `supabase db push`. Deploy the existing functions
and curated static build only after those gates; then reconcile the legacy Bot
archive before enabling canonical intake on one verified Page. Actual automatic
Meta replies and SIS dispatch remain separate, currently disabled gates.
