# MOMO ERP — албадын хугацаат тайлан

Энэ өөрчлөлт нь **локал кодод бэлтгэсэн**. Production migration, Edge deploy,
secret/config өөрчлөлт, Vercel deploy, commit/push хийгээгүй. Бодит серверийн
OpenAI түлхүүрийг уншаагүй, төлбөртэй AI хүсэлт илгээгээгүй.

## Хэрэглэгчийн урсгал

Одоогийн **Тайлан** цэсийг `full` болон `ai-social` горимд эрхийн дагуу нээнэ.
Бусад хаалттай бизнесийн модуль хэвээрээ байна. `full` горимын өмнөх CSV
тайлангийн хэсэг хадгалагдана; `ai-social` горимд шинэ хугацаат тайлан харагдана.

1. Удирдах эрхтэй ажилтан алба үүсгэж, ажилтанд унших/засах хуваарилалт өгнө.
2. Долоо хоног, сар, улирал болон албаа сонгоно.
3. Үндсэн тоо, өмнөх үе, зорилт, ажлын гүйцэтгэл, асуудал, дараагийн төлөвлөгөө,
   хариуцах хүн/хугацааг бөглөнө. Нооргийг хадгалж дахин засаж болно.
4. Хадгалсны дараа тухайн албаны яг хадгалсан хувилбарт AI анализ автоматаар
   хүснэ. AI боломжгүй үед тайлангийн хадгалалт хүчинтэй хэвээр, алдаа харагдана.
5. **Слайд үзүүлэх** товч тайланг браузерт танилцуулна. Өмнөх/дараах товч,
   сум, Page Up/Down, Home/End, Escape дэмжинэ. Fullscreen боломжгүй браузерт
   дэлгэц дүүргэсэн dialog ашиглана. PPTX импорт/экспорт, Google Slides sync
   энэ өөрчлөлтийн хэсэг биш.

Хавсаргасан 31 ба 36 слайдтай удирдлага/маркетингийн тайлангаас **зөвхөн
талбарын бүтэц** авсан. Тэдгээрийн бодит бизнесийн тоонуудыг fixture, шинэ
тайлан эсвэл public bundle-д оруулаагүй. Удирдлага, маркетинг, цахим борлуулалт,
шууд борлуулалт, санхүү, бүтээгдэхүүн/захиалгын зургаан хоосон загвар байна.

## Тооцоолол

- Өөрчлөлт: `(гүйцэтгэл − өмнөх) / abs(өмнөх) × 100`. Өмнөх утга 0 бол хувь
  тодорхойгүй гэж харуулна. Хувийн үзүүлэлтийг пунктээр харьцуулна.
- Биелэлт: `гүйцэтгэл / зорилт × 100`; зорилт 0 эсвэл хоосон бол бодохгүй.
- Ижил баг/салбар болон нэгжтэй суурь мөр байвал бүүст/орлого, дугаар → захиалга,
  хүргэлтийн хувь, сагсны дундаж, `орлого − өртөг − зардал`-ыг автоматаар бодно.
- Ижил үзүүлэлт/нэгжийн дүнг нэгтгэнэ. Нийт мөрийг салбаруудтай давхар нэмэхгүй.
  Хувь, дундаж, үлдэгдлийг шууд нэмэхгүй. Дутуу мэдээллийг 0 болгохгүй.
- USD, MNT тусдаа. Ханш нь лавлагаа; валютыг далд хөрвүүлэхгүй.
- Тоон хязгаар `abs(утга) < 1,000,000,000,000`; сөрөг санхүүгийн үр дүн
  хадгалагдана. Нэг тайланд 150 үзүүлэлт, 100 ажил.

## Ажилтны эрх

| Эрх | Хамрах хүрээ |
| --- | --- |
| `reports.view` + албаны хуваарилалт | Зөвхөн хуваарилсан албаны тайлан, архив харах |
| Нэмээд `reports.edit` + `can_edit=true` | Тухайн албаны одоогийн тайлан бөглөх, засах, AI хүсэх |
| `reports.manage` | Өөрийн байгууллагын тайлан, алба, ажилтны хуваарилалт удирдах |

Эрхийн каталогийг одоогийн role picker DB-ээс уншдаг тул шинэ хоёр эрх тэнд
гарна. Migration нь зөвхөн өмнө нь `users.manage` ба `reports.view`-тэй,
`is_system=true`, `name='Admin'` дүрд шинэ эрх өгнө. Manager/Operator/custom
дүрд автоматаар эрх нэмэхгүй. Алба үүсгэх, ажилтан хуваарилах нь ил тод үйлдэл;
`report_context()` мэдээлэл уншаад буцаана, өөрөө default алба үүсгэхгүй.

RLS ба private-schema RPC нь байгууллага, идэвхтэй profile, дүрийн эрх,
албаны хуваарилалтыг серверт шалгана. Browser-д шууд table INSERT/UPDATE/DELETE
эрх өгөөгүй. Хоёр ажилтан зэрэг засвал `expected_version` зөрүүг илрүүлж,
өмнөх хадгалалтыг чимээгүй дарж бичихгүй.

## Хугацаа, архив

Хугацааг `Asia/Ulaanbaatar`-аар тооцно: Даваа–Ням, бүтэн сар, календарийн улирал.
Өмнөх тайлангийн өгөгдөл болон AI анализ устахгүй. Хугацаа өнгөрсөн тайланг
серверийн цагийн шалгалтаар шууд засах боломжгүй; архивын metadata нь модуль
нээх/шинэчлэх үеийн `report_rollover` RPC-ээр тэмдэглэгдэнэ. Одоогийн шинэ
ноорог мөн энэ үед эрхтэй албанд нэг л удаа үүснэ. Background cron
тохируулаагүй; хэрэглэгч нээгээгүй үед хоосон тайлангийн мөр үүсгэх шаардлагагүй.
Дэлгэц нээлттэй байвал 60 секунд тутамд зөвхөн огноог шалгана. Огноо өөрчлөгдөж,
засвар хадгалагдсан, хүсэлт дууссан үед тайланг автоматаар шинэчилнэ; нуугдсан
tab буцаж нээгдэхэд мөн шалгана. Хадгалаагүй бичвэрийг дарж устгахгүй. Хугацаа
дууссан нооргийн бичвэрийг хуулж хадгалах шаардлагыг тайлбарлана.

Хоосон шинэ тайланд өмнөх бодит гүйцэтгэлийг хуулаад шинэ үр дүн мэт үзүүлэхгүй.
Архивын эх тайлан хэвээр, өмнөх үеийн утгыг бэлтгэгч өөрөө бөглөнө. Сар/улирал
дээр долоо хоногийн хувь, үлдэгдлийг буруу нэгтгэх автомат rollup хийгээгүй.

## AI холболт

`supabase/functions/report-analysis` нь одоо байгаа **серверийн**
`OPENAI_API_KEY`, зөвшөөрөгдсөн `REPORT_AI_MODEL`-ийг ашиглана. Runtime config-д
зөвхөн public Supabase тохиргоо орно. Түлхүүрийг код/Git/log-д оруулахгүй.
Auth getUser, эрх, assignment, архив, хувилбарыг хүсэлтийн эхэнд болон хадгалахдаа
шалгана. Version/token-той claim нь зэрэг давтагдсан provider хүсэлтээс хамгаална.
Тухайн хувилбарын бэлэн анализ cache-аас буцна. Refusal/timeout/буруу JSON
тохиолдолд зохиомол анализ хадгалахгүй. Хадгалаагүй засварт хуучин AI дүгнэлтийг
одоогийн гэж үзүүлэхгүй. Нэмэлт гэрээ ба тохиргоо:
[report-analysis README](../supabase/functions/report-analysis/README.md).

## Шалгалт, байршуулалтын зааг

```powershell
node --test test/report-model.test.mjs test/report-service.test.mjs test/report-analysis.test.mjs test/navigation-policy.test.mjs
$env:MOMO_LOCAL_DOCKER_BIN='C:/Users/begii/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe'
node --test test/report-db.local.test.mjs
node scripts/browser-reports-acceptance.mjs --docker-bin <installed-local-docker.exe> --chromium <installed-chrome.exe>
npm test
```

Бүх DB/browser fixture нь шинээр үүссэн локал орчин, `example.invalid`
хэрэглэгч, зохиомол тоо ашиглана. Browser-ийн AI provider хариуг mock хийдэг;
Auth, REST, RLS, AI хадгалах RPC нь бодит локал үйлчилгээ байна. Үүнийг бодит
OpenAI/hosted Edge/production PASS гэж тайлбарлахгүй. Browser evidence:
`docs/evidence/periodic-reports-browser.json`; зураг нь зөвхөн synthetic орчин.

Production нэвтрүүлэлт **BLOCKED**: энэ ажлын хүрээнд одоогийн backup/restore,
байршуулалтын rollback, зорилтот эрх/acceptance gates-ийг шинээр батлаагүй.
Дараагийн аюулгүй алхам нь тусгаарласан staging дээр migration + Edge + UI-г
хамтад нь хүлээн авах, одоо байгаа серверийн key/model тохиргоог нууц задлахгүй
батлах, дараа нь production gate-уудыг хангаж байрлуулах юм.

Локал migration-ийг transaction-д буцаахад өмнөх schema/role grant сэргэсэн
тест бий. Production rollback хийхдээ тайлангийн хүснэгт, архивыг DROP хийхгүй:
өмнөх frontend рүү буцаж, шинэ модуль руу орох урсгалыг хаан, шинэ өгөгдлийг
хадгалж үлдээнэ. Бодит үйлдвэрлэлийн rollback runbook-ийг staging дээр тусад нь
баталж байж rollout хийнэ. Meta, Messenger, Render болон бусад production
өгөгдөл/үйлчилгээ энэ ажилд өөрчлөгдөөгүй.

## Өөрчлөгдсөн файлууд

- `dist/report-model.js`, `dist/report-service.js`, `dist/report-ui.js`,
  `dist/reports.css`: шинэ тооцоолол, хадгалалтын adapter, тайлан/архив/слайдын UI.
- `dist/index.html`, `dist/app.js`, `dist/navigation-policy.js`: модуль ачаалах,
  хуучин цэстэй холбох, хандах эрхийн дагуу нээх.
- `scripts/build-deployment.mjs`: дөрвөн шинэ public asset-ийг allowlist-д нэмэх.
- `supabase/migrations/20261210071123_periodic_department_reports.sql`:
  хүснэгт, RLS, RPC, албаны хуваарилалт, AI claim болон шинэ эрх.
- `supabase/functions/report-analysis/`: серверийн анализ, тайлбар, гэрээ.
- `supabase/config.toml`, `.env.example`: JWT хамгаалалт ба нууцгүй config загвар.
- `test/report-model.test.mjs`, `test/report-service.test.mjs`,
  `test/report-analysis.test.mjs`, `test/report-db.local.test.mjs`,
  `test/navigation-policy.test.mjs`: тооцоолол, adapter, AI, бодит локал DB, цэс.
- `scripts/browser-reports-acceptance.mjs`,
  `docs/evidence/periodic-reports-*`: локал Chromium acceptance ба synthetic зураг.

Ажил эхлэхээс өмнө dirty байсан core/social болон өмнөх evidence файлуудын
хэрэглэгчийн өөрчлөлтийг буцаах, цэвэрлэх, commit хийх үйлдэл хийгээгүй.

## Эцсийн үр дүн — 2026-12-10

| Шалгалт | Үр дүн |
| --- | --- |
| `npm test` | PASS 294, FAIL 0, SKIPPED 3; optional DB entry point-ууд энгийн unit run-д тусгаарлагдсан орчингүй тул skip |
| `node --test test/report-db.local.test.mjs` + explicit local Docker | PASS 11, FAIL 0, SKIPPED 0; шинэ локал PostgreSQL15, rollback/RLS/concurrency/архив/AI claims |
| `browser-reports-acceptance.mjs` | PASS 11, FAIL 0; бодит локал Auth/REST/DB/Chromium, зөвхөн AI provider mock |
| Actual authored-source public build in owned temporary directory | PASS; 15 allowlisted public file, шинэ 4 asset орсон, legacy catalog ороогүй |
| JS syntax, `git diff --check` | PASS; өмнө dirty байсан evidence файлын CRLF warning нь шалгалтын алдаа биш |
| Live OpenAI, hosted Edge, production verification | SKIPPED; remote үйлдэл хийгээгүй |
| Commit, push, production deploy | Хийгээгүй; production rollout BLOCKED, дээрх gates-ийг эхлээд батална |

Хөтчийн шалгалтад ажилтан зөвхөн өөрийн албыг засах, засах эрх цуцлагдсаны
дараа унших горим болох, хадгалаагүй өөрчлөлттэй слайдад хуучин AI орохгүй
байх, гар утасны дэлгэц, archive/reload, сар/улирлын idempotency хамрагдсан.
Өмнөх локал fixture-ийн publication болон SQL parameter shadowing алдаа,
хөтчийн асинхрон шүүлтийн үед input дарж байсан алдааг зассаны дараах эцсийн
үр дүнг дээр харуулав. Нээлттэй FAIL үлдээгүй.

## Байршуулалтын тусгаарласан хувилбар — 2026-12-10

Одоогийн production `1e42efd9df46be538bf8d66ec29cd9224724146b` эх кодод суурилан зөвхөн тайлангийн өөрчлөлтийг тусгаарласан. Legal болон deployed core/social файлуудыг SHA256-аар хэвээр тулгасан. Тусгаарласан regression:312 PASS,0 FAIL,3 SKIPPED; local browser:11 PASS. Production өгөгдлийн сангийн нөөц/restore gate болон AI credential холболтын төлөвийг `docs/evidence/report-deployment-preflight.json` болон дараагийн deployment evidence-ээс үзнэ.

Шинэ consistent backup болон 62 application/real Auth/159 FK/full-row retention/transaction/archive rollback gate PASS болсон. Зөвхөн report migration production-д `20261210084606` ledger version-оор нэвтэрсэн; локал `20261210071123` migration-тай SHA256 ижил. `report-analysis` v1 ACTIVE, JWT хамгаалалттай. Frontend promotion болон шинэ AI key setup үргэлжилж байна; эцсийн live шалгалтыг deployment evidence-ээр тусад нь батална.
