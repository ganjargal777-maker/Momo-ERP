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

- PASS: нэгтгэсэн хувилбарын `node --test --test-concurrency=1 test/*.test.mjs`
  — 425 pass, 0 fail, 5 skipped. Optional DB entry point-ууд
  тусдаа explicit local Docker орчин шаарддаг тул ердийн ажиллуулалтад skipped.
- PASS: owner DB — PostgreSQL17 11/11, PostgreSQL15 11/11; owner/other Admin/
  Manager, tenant/RLS, private DML, service-only AI permission, bootstrap ambiguity,
  migration rollback болон хуучин current/archive row хадгалалт.
- PASS: `browser-reports-acceptance.mjs` — 14/14; real local Auth/PostgREST/PG15/
  Chromium. Зөвхөн AI provider болон icon loader mock. Production write, бодит
  имэйл урилга, live OpenAI хүсэлт 0.
- PASS: public build — 21 public file + logo asset; legacy catalog нийтлэгдэхгүй.
- PASS: JS syntax, `git diff --check`.
- PASS: fresh PostgreSQL15 social RLS/core regression — 75 pass, 0 fail,
  1 existing skip; nested legacy regression 6 pass. Synthetic fixture owner-уудыг
  trusted SQL-ээр тодорхой оноосон; privileged tenant/FK denial шалгалтууд хэвээр.

Production rollout нь fresh consistent backup/restore, rollback болон remote
permission preflight-ийн дараа хийгдэнэ. Бодит өгөгдөлтэй production acceptance
mutation хийхгүй. Rollback үед тайлан/архив болон шинэ Social/цалингийн
өгөгдлийг хадгалж, өгөгдлийн санг буцаахгүй. Social ба нэгдсэн эрхийн шинэ
migration хэрэгжсэний дараа анхны immutable CF frontend-ийг шууд сэргээхгүй:
түүний ажилтны төлөв солих үйлдэл хориглосон `profiles.status` шууд UPDATE
ашигладаг. Шалгасан CF22 compatibility frontend-ийн App дахь энэ нэг үйлдэл
эзэмшигчийн хамгаалалттай `settings_update_employee` RPC ашиглана; бусад 21
public файл болон runtime хэвээр байна. Буцаалтыг одоогийн backend migration,
Owner хамгаалалт, өгөгдлийг хадгалсан frontend Git commit-оор хийнэ.
[Буцаалтын заавар](PRODUCTION_ROLLBACK_RUNBOOK.md)-т artifact, manifest hash,
Git script болон release commit-ийн хязгаарлалтыг заасан.

[Social browser нотолгооны](evidence/social-browser.json) `rollbackCompatibility`
хэсэгт шинэ тусгаарласан backend дээр хуучин UI-аар synthetic ажилтныг хааж,
дахин идэвхжүүлсэн, найман Social/цалингийн бүртгэл болон Owner мөр өөрчлөгдөөгүй,
эзэмшигч бус хэрэглэгч хориглогдсон локал PASS бүртгэгдсэн. Энэ нь production
rollback хийсэн гэсэн үг биш.
[Одоогийн Owner суурьтай backup/restore нотолгоо](evidence/social-current-owner-backup-validation.json)
нь хоёр шинэ migration-ийг backup-аас сэргээсэн орчинд шалгасан; release-ээс
хойш нэмэгдсэн өгөгдөл уг өмнөх backup-д байхгүй. Migration rollback-ийг локал
transaction-аар шалгасан. AI provider credential setup тусдаа pending.
Meta, Messenger, Render тохиргоог өөрчлөөгүй. Зэрэгцээ `main` дээр гарсан
Boost commit `358a751`-ийг merge хийж хадгалсан; түүний дөрвөн asset, backend
болон migration эх код `origin/main`-тай byte-аар ижил. Shared navigation,
index болон build жагсаалтад Boost болон шинэ Settings хоёуланг хадгалсан.

Зэрэгцээ Docker/browser ажиллаж байх үеийн анхны merged unit run:
424 PASS, 1 FAIL (Boost mock provider deadline), 5 SKIPPED. Код өөрчлөхгүйгээр
дарааллаар дахин ажиллуулсан бүрэн suite: 425 PASS, 0 FAIL, 5 SKIPPED.
Нэгтгэсэн бодит локал browser acceptance: 14 PASS, 0 FAIL, 22 migration compile.

Production backend migration `owner_settings_two_report_types` нь
`20261210092734` version-оор хэрэгжсэн. Server read-only preflight: эзэмшигч 1,
идэвхтэй Manager 3, төрөл тус бүр 1, edit assignment 5. Өмнөх 2 тайлангийн
бүх мөрийн fingerprint өөрчлөгдөөгүй. Эзэмшигчийн authenticated SQL claim-аар
Settings зөвшөөрөгдөж, Manager claim-аар Settings/users administration хаалттай,
тайлан засах болон өөрт хуваарилсан нэг төрөл унших эрхтэй байв. Энэ нь
production browser employee edit acceptance гэсэн үг биш; edit workflow-ийг
зөвхөн тусгаарласан synthetic орчинд шалгасан.
