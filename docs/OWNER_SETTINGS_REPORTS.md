# Эзэмшигчийн тохиргоо ба хоёр тайлан

2026-12-10. Өмнө гарсан тайлангийн модулийг “Удирлагын тайлан”,
“Маркетингийн тайлан” гэсэн хоёр сонголттой болгосон. Хоёр төрөлд долоо
хоног, сар, улирал, архив, автоматаар бодох дүн болон Slide show хэвээр ажиллана.
Хуучин тайлангийн ID, гарчиг, оруулсан мэдээллийг өөрчлөхгүй.

Тохиргоог зөвхөн серверт бүртгэсэн идэвхтэй эзэмшигч удирдана. Role нэр эсвэл
`users.manage`, `settings.manage`, `reports.manage` raw grant дангаараа эрх
олгохгүй. Client proof RPC нь параметргүй, зөвхөн boolean буцаана. Private owner
хүснэгтийг client болон service-role API-аар өөрчлөх эрхгүй. Эзэмшигчийг UI-аар
шилжүүлэх урсгал байхгүй. Ижил байгууллагын ганц тохирох системийн Admin-ийг
migration танина; эзэмшигч тодорхойгүй бол өөрчлөлтийг бүхэлд нь зогсооно.

Системийн Manager хэрэглэгчдэд тайлан харах, засах эрх нэмнэ. Удирдлага,
Маркетинг гэсэн одоо байгаа server-side хэлтсийн мэдээллээр хариуцах тайланг
онооно. Бусад хэлтсийг эзэмшигч Тайлан дахь “Ажилтны тайлангийн хуваарилалт”
хэсгээс онооно. Reviewer/Operator эрхэд нэмэлт зөвшөөрөл олгохгүй. Ажилтан
харах эрх + хуваарилалттай, засахдаа нэмээд edit grant + edit assignment-тай байна.

Тохиргоо тусдаа `dist/settings-ui.js`-аар идэвхжинэ; түр хаалттай ERP модулиудын
CRUD ачаалал эхлэхгүй. Stored profile/role/permission шошгыг HTML escape хийнэ.
Owner-only permission-уудыг custom role picker-ээр бусдад дамжуулахгүй. Token
ердийн шинэчлэлт open report draft-ийг хадгална; tenant/grant/owner proof өөрчлөгдвөл
private төлөвийг цэвэрлэж дахин ачаална.

Үндсэн өөрчлөлт: `dist/auth.js`, `dist/app.js`, `dist/navigation-policy.js`,
`dist/settings-ui.js`, `dist/report-*.js`, `dist/reports.css`, `dist/index.html`,
public build allowlist болон `20261210090224_owner_settings_two_report_types.sql`.
Нэмэлт unit/VM, real local PostgreSQL болон browser acceptance тестүүд орсон.

Шалгалт:

- PASS: `npm test` — 326 pass, 0 fail, 4 skipped. Optional DB entry point-ууд
  тусдаа explicit local Docker орчин шаарддаг тул ердийн ажиллуулалтад skipped.
- PASS: owner DB — PostgreSQL17 11/11, PostgreSQL15 11/11; owner/other Admin/
  Manager, tenant/RLS, private DML, service-only AI permission, bootstrap ambiguity,
  migration rollback болон хуучин current/archive row хадгалалт.
- PASS: `browser-reports-acceptance.mjs` — 14/14; real local Auth/PostgREST/PG15/
  Chromium. Зөвхөн AI provider болон icon loader mock. Production write, бодит
  имэйл урилга, live OpenAI хүсэлт 0.
- PASS: public build — 17 public file + logo asset; legacy catalog нийтлэгдэхгүй.
- PASS: JS syntax, `git diff --check`.
- PASS: fresh PostgreSQL15 social RLS/core regression — 75 pass, 0 fail,
  1 existing skip; nested legacy regression 6 pass. Synthetic fixture owner-уудыг
  trusted SQL-ээр тодорхой оноосон; privileged tenant/FK denial шалгалтууд хэвээр.

Production rollout нь fresh consistent backup/restore, rollback болон remote
permission preflight-ийн дараа хийгдэнэ. Бодит өгөгдөлтэй production acceptance
mutation хийхгүй. Rollback үед тайлан/архивыг DROP хийхгүй, өмнөх immutable
frontend deployment рүү буцаж шинэ өгөгдлийг хадгална. Migration rollback-ийг
локал transaction-аар шалгасан. AI provider credential setup тусдаа pending.
Meta, Messenger, Render болон зэрэгцээ Boost өөрчлөлтүүд энэ release-д ороогүй.
