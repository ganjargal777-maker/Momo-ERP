# MOMO ERP — Phase 9 adapter handoff

2026-11-30. Production өөрчлөгдөөгүй. Feature branch:
`codex/phase9-unified-messaging`; implementation commits `8f5f9d8`, `2adc4aa`.

## Бодит хэрэгжилт

- `dist/social-service.js`: default-off PostgreSQL sandbox adapter; browser-ийн
  authenticated SDK JWT-ээр `social-integration-phase9`-ийг дуудна. Namespace,
  subject, shared server Bearer, Meta token, service-role key frontend-д орохгүй.
- `scripts/build-runtime-config.mjs`: `MOMO_PHASE9_MESSAGING_ENABLED=false` default.
  True үед зөвхөн `https://mmvmvweitrhlgqtjadaz.supabase.co` зөвшөөрнө.
- Inbox list/detail/history/suggest/edit/approve/update mapping, Page binding,
  expectedVersion болон selected basisId хамгаалалттай. Ижил үйлдлийн retry нь
  тогтвортой operation ID, шинэ incoming basis нь шинэ ID авна. Send үргэлж хаалттай.
- `dist/social.js`: legacy profile-ийн payload хэвээр; Phase9 үед selected basis
  дамжуулж, sandbox/synthetic/no-send тайлбар харуулна. History metadata нь хуучин
  мессежүүдийг pagination-аар нээдэг.
- Assignment нь одоогийн ERP `smart_assign_social_conversation` /
  `update_social_conversation` RPC, primary/backup, online-agent eligibility,
  version/lock/transfer permission-ийг ашиглана. Бот давхар assignment table үүсгээгүй.
- Хатуу бичсэн хийсвэр багцын 68%, Business 18 хоног болон Төв салбар гэсэн
  мэдээллийг баталгаагүй/сонгоогүй төлөвөөр сольсон.

## Холболтын contract

```js
await supabase.functions.invoke('social-integration-phase9', {
  body:{pageId: ERP_PAGE_UUID, operation:'list',
    args:{channel:'messenger',limit:25}}
});
// {ok:true,data:{items,nextCursor},
//  binding:{namespaceId,organizationId,erpPageId,pageId},requestId}
```

User mutations: suggest/draft, edit, approve, update_context, update_settings,
link_order, session_revoke. Unknown arguments болон body actor/organization spoof
зөвшөөрөхгүй. SQL нь JWT signature-г Auth-аар баталсан хэрэглэгчийн active
session/profile/org/Page/team/current DB permission/feature flag-ийг дахин шалгана.
Read-only Page override settings/resolve/assignment/reply-д мөн үйлчилнэ.

`expectedAssignmentVersion` нь assignedTo өөрчлөхөд заавал (assignment байхгүй үед
0). Context `version` нь metadata CAS; ERP assignment version тусдаа. `done` filter
нь ERP resolved status-той нийцнэ. Detail message history нь latest 100;
`historyTruncated` ба `/messages` cursor ашиглан бүх түүхийг авна; terminal
`nextAfter:null` дээр pagination зогсоно.

Canonical business orders/products/stock/finance ERP-д үлдэнэ. Bot нь баталгаажаагүй
order intent хадгална; шууд ERP бизнесийн захиалга үүсгэхгүй. Primary/backup Page
inbox shared бодлого хэвээр; own-assigned-only бодлого нэмээгүй.

## Schema болон deployment-ийн эзэн

Ботын repository: `ganjargal777-maker/momoshop-messenger-bot`, feature branch
`codex/phase9-unified-messaging`. Нарийвчилсан баримт:

- `docs/MOMO_PHASE9_RUNTIME.md` — environment variable, rollout, rollback, owner.
- `docs/PHASE9_SQL_CONTRACT_DRAFT.md` — хэрэгжсэн SQL/HTTP operation/DTO/error.
- `docs/MOMO_PHASE9_PRODUCTION_GO.md` — тусдаа Production GO gate.
- `docs/MOMO_PHASE9_ACCEPTANCE.md` — эцсийн evidence/commit/deploy/тестийн тайлан.

Dedicated sandbox-д ERP-ийн curated 18 migration → Phase8 durable migration →
Phase9 `20261130051241`, `20261130083758`, `20261130090034`, `20261130090806`,
`20261130092143`
дарааллаар хэрэглэнэ. Phase9 DDL нь bot repository-д бий; ERP migrations-ийг энд
хуулж өөрчлөөгүй. Хоёр шинэ Edge Function-ийг мөн bot repository эзэмшинэ.

Зөвхөн server-side storage Edge opaque token болон Supabase built-in service key
ашиглана. Employee Edge нь public key + user JWT ашиглана. Render Free sandbox
PostgreSQL хадгалалттай болсон ч production 24/7 SLA гэж үзэхгүй.

## Баталгаажуулалт ба үлдсэн gate

- ERP regression: 216 PASS / 0 FAIL / 2 SKIPPED opt-in database tests.
- Ботын actual isolated PostgreSQL suite нь ERP migrations/RLS/RPC болон Phase9
  DDL, primary/backup, concurrency, restore, freeze rollback-ийг тусад нь шалгасан.
- Local curated ERP browser → actual hosted sandbox Auth/Edge/PostgreSQL:
  login → inbox → rules draft → ажилтан засах → approve v2 PASS, send disabled.
  ERP production эсвэл hosted static frontend deploy хийгээгүй.
- Production full database/Auth backup restore, бодит өгөгдлийн cutover,
  production Meta adapter/account confirmation/live E2E, approved always-on
  compute болон production deployment-ийн тусдаа зөвшөөрөл шаардлагатай хэвээр.

Secret-үүдийг энэ handoff/commit/frontend-д хадгалаагүй. Production Supabase
`lxjkkqypiwnnrjmnpick`, production Render болон Meta-д өөрчлөлт оруулаагүй.
