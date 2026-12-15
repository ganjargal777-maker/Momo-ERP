# PR #6 production rollout order

Target: Momo project `lxjkkqypiwnnrjmnpick`; release branch
`codex/erp-independent-release-20261215`. Current main reconciled: `bc1b82b`.
Draft PR #5 is untouched. This document does not authorize bypassing the current
archive restore gate. Exact reviewed source/rollback hashes and read-only metadata
are in [the migration manifest](evidence/sales-release-migration-plan.json).

The post-Marketing restore gate is now GREEN: all 1,266 original rows in 133 tables
and 11 schemas survived forward application and preserving reverse rollback. The
root must still compare production head `20261215073934` and absence of all eleven
new names immediately before applying the reviewed SQL. No second production
writer is authorized by this preparation.

The fresh complete backup receipt is
[sales-production-backup-20261215-postmarketing.json](evidence/sales-production-backup-20261215-postmarketing.json):
133 tables, 11 schemas, captured 2026-12-15 07:48:05 UTC. It includes the concurrent
production Marketing content tracker. The earlier 07:32 archive passed its own
rehearsal, but predates that schema and is retained only as historical proof. The failed
`28P01` attempts are retained as history; this current archive must separately pass
isolated restore, exact migration application, row retention and rollback checks.

## Already installed: do not apply again

Production versions differ from repository filenames. Seven dependencies match the
repository SQL after whitespace normalization. Flexible reports additionally
contain a six-line production predecessor gate; the remaining SQL is identical.

| Repository suffix | Production version | Action |
|---|---|---|
| core_inventory_operations | 20261215054330 | Preserve |
| core_finance_operations | 20261215054334 | Preserve |
| core_catalog_media_import | 20261215054339 | Preserve |
| core_report_source_alignment | 20261215054343 | Preserve |
| flexible_report_scope_filters | 20261215060945 | Preserve, including its source gate |
| employee_invitation_scope | 20261215061002 | Preserve |
| manager_head_invitation_defaults | 20261215064741 | Preserve |
| marketing_content_tracker_scoped | 20261215073934 | Preserve existing native tracker and grants |

Do not run an unrestricted `supabase db push` or repair history based only on
filenames. Record each new migration by reviewed name/content through the existing
deployment mechanism after restore is GREEN.

## Apply new SQL in this order

Use a separate committed transaction for each file. The delivery enum extension
must commit before later files reference its new values.

1. `20261215054241_sis_read_only_integration.sql`
2. `20261215060203_core_product_detail.sql`
3. `20261215060205_erp_order_workflow_preparation.sql`
4. `20261215061229_messenger_sales_intake.sql`
5. `20261215061309_erp_profit_advertising_attribution.sql`
6. `20261215062435_regional_sales_workspace.sql`
7. `20261215062439_delivery_workflow.sql`
8. `20261215062503_sales_dashboard_verified_metrics.sql`
9. `20261215064004_regional_finance_payment_hold.sql`
10. `20261215073045_marketing_navigation_scope.sql`
11. `20261215073434_marketing_department_read_scope.sql`

Read-only production metadata confirmed the new schemas/surfaces and new order/lead
columns absent, with canonical Messenger registry/index, live-session helpers,
immutable line costs, finance entries and existing core order APIs present. The
manifest records current predecessor function digests. Guarded replacements abort
when a predecessor differs; stop that transaction and review any drift.

Order preparation depends on the SIS outbox and existing stock/cost guards.
Messenger intake depends on the existing canonical Phase8/9 schema. Regional
processing depends on preparation scopes, intake/source columns and actual finance
receipts. Payment holds depend on regional allocations and delivery states. New
Marketing navigation uses the live server profile and current rights; its read-role
rollout adds only `ai_assistant.use`, `pages.read`, `social_inbox.read` to active exact
department `Маркетинг` and existing Marketing report assignments with `can_edit=false`.
Stronger existing assignments are preserved. Leaving the department or becoming
inactive removes only unchanged rollout-owned links. Page/team memberships,
publication, send, assignment, budget and finance rights are not granted.

## Deploy code after SQL

Deploy the reviewed companion gateway compatibility and ERP Edge code before the
curated frontend. Rebuild using the verified production public configuration and
expected project ref. The ignored current `build/` and runtime config are synthetic
loopback verification artifacts and must not be published.

Preserve the existing Marketing content tracker, its native module/service/report
assets, role assignments and stored content. The new `marketing-hub-ui.js` appends
links alongside it in the single Marketing view. Existing `marketing.read`
navigation remains available; the new hub proof adds no tracker write right.
Preserve current main's server lead paging, uncertain-order request recovery,
staff-reviewed AI drafts, invitation scopes/defaults and flexible reports/insights.
The release-branch Vercel deployment rule remains false while reviewing/pushing;
main merge/deployment happens only after the root restore gate is GREEN.

Verify deployed static hashes, endpoint/permission availability, Page-scoped reads
and the five Marketing employees' read visibility without creating synthetic
production business records. Check that Sales received no Marketing role, no new
finance/action grants exist and stronger report assignments remain unchanged.
Canonical intake, actual Meta sending and SIS dispatch stay disabled until their
existing separate runtime/provider gates pass. MOMY stays outside activation.

## Preserving rollback

Stop new intake/automatic work first, then apply the matching rollback files in
reverse order: 73434, 73045, 64004, 62503, 62439, 62435, 61309, 61229, 60205, 60203,
54241. Restore the captured previous frontend/Edge release; retain all new data,
columns, history, enums, receipt links and audit evidence.

The Marketing rollback removes only unchanged rollout-created assignments. The
order rollback restores captured original RLS policies before revoking its private
helpers. Regional and delivery rollbacks retain all-path payment/final-state guards.
When regional orders/recoveries exist, payment-hold rollback retains allocation-aware
accounting and dispatch holds and only disables recovery entry points. Never replace
those finance guards with an earlier unsafe baseline once real paid regional records
exist. Do not drop schemas, truncate data, or fabricate stock/cash refunds.

The root's isolated current-archive rehearsal must verify original keyed rows,
existing authenticated lead/order reads, exact read-scope grants, SIS off and no
changes to standalone Messenger delivery configuration before production rollout.
