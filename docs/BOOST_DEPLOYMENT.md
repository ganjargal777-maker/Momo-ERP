# MOMO ERP — бүүстийн байршуулалт

2026-12-11. Хүрээ: **зөвхөн [erp.momoshop.mn](https://erp.momoshop.mn), өөрийн Meta холболт ба ERP эрх**. [Хүрээний залруулга](evidence/boost-momo-scope-correction.json).

## Production-д ажиллаж байгаа хувилбар

- Frontend **READY**. Анхны бүүст нийтэлсэн commit: `358a751532fa8c26b87b4b134eced91d2b022bb3`.
- Анхны Vercel deployment: `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`; GitHub deployment ID: `8436212945`.
- Анхны нийтлэлтийн **21 public файлын hash** таарсан нь түүхэн нотолгоо. **Хамгийн сүүлийн read-only шалгалтаар 26 versioned public файл `main` `160f9d2e81e89678201a3ee3662462a1804a93af`-тай таарсан**, Edge v4 bundle hash `07dbc8af…` өөрчлөгдөөгүй. Одоо байгаа тайлан, AI/Inbox, `ai-social`/Phase9 runtime хадгалагдсан.
- 2026-12-11-нд татсан remote `main`: `d11cd03246b2e9cbf49f78e9096a1dc65c28b1aa`. Owner/Social/тайлангийн өөрчлөлтүүдийг release branch-д `3b316e0efc5a9a7b9bf8065ffa6c74cd4fdd8963` merge commit-аар бүрэн хадгалж нэгтгэсэн. Энэ нэгтгэл нь production deployment биш; өмнөх 21 hash-ийн нотолгоог шинэ commit-ийн бүрэн шалгалт гэж тооцохгүй.
- MOMO Supabase: `lxjkkqypiwnnrjmnpick`; `boost-dashboard` **ACTIVE v4**, `verify_jwt=true`. USER token-ийг server-only **`BOOST_META_ACCESS_TOKEN_MOMO`** secret-д хадгалсан; зарын binding идэвхгүй.
- `20261210081758_boost_dashboard_archives.sql` production-д хэрэгжсэн. Архив нь ERP-ийн харагдах сонголт; Meta төлөвийг өөрчлөхгүй.
- Public/Auth backup-ийг тусгаарласан PostgreSQL 17 дээр сэргээж, migration/rollback/RLS gate-ийг шалгасан; локал RLS **8/8 PASS**. Private schema backup hash баталгаажсан, private-data restore **SKIPPED**; migration тэдгээр schema-г өөрчлөхгүй.

Нотолгоо: [backup/restore](evidence/boost-production-backup.json), [өмнөх backend deployment](evidence/boost-production-deployment.json), [v4 deployment](evidence/boost-provider-v4-deployment.json). V4-ийн гурван code файл server readback-тай таарсан; bundle SHA-256 `07dbc8afe9946b1c52e1142dc4ab50ab202d4d02cea2be310cd48abb99485333`. ERP origin-ийн OPTIONS **204**, `Access-Control-Allow-Origin: https://erp.momoshop.mn`; эрхгүй POST **401** батлагдсан. Эдгээр нь бодит зарын үзүүлэлт батлагдсаныг илэрхийлэхгүй.

Байршуулалтын өмнөх v3 source backup: `C:/Users/begii/.codex/backups/momo-erp/boost-provider-v3-20261211-f52538a9/boost-dashboard-v3.json`, SHA-256 `40ad376cc5878f9821bc64e6d07ff54b49aba6eef559438473999d09870a6091`. Backup-ийн модулиуд Git `358a751…` суурьтай таарсан; тусгаарласан rollback baseline **79 PASS / 0 FAIL / 0 SKIPPED**.

## Бодит Meta өгөгдөл — хэсэгчилсэн уншилт батлагдсан, ERP acceptance BLOCKED

Одоо байгаа ERP Page: `390502957490832` — **MOMO SHOP Хороолол**. Messenger credential reference: `render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN`.

Энэ MOMO credential нь хүчинтэй **PAGE token**, зөвхөн `pages_messaging`, `public_profile` эрхтэй; **`ads_read` байхгүй**. Messenger холболт байгаа ч зарын үзүүлэлтийг унших эрхгүй. Уншигдаагүй мэдээллийг бодит 0 гэж харуулахгүй.

Зөв MOMO апп: **MomoShop чат туслах**, app ID `1629471241698666`. Энэ аппын шинэ USER token-ийн `ads_read` болон яг сонгосон зарын дансны read access албан debugger/API-аар батлагдсан. Хуучин Messenger PAGE token-ийг advertising token гэж ашиглаагүй. Өөр аппын token эсвэл дансаар орлуулахгүй. [MOMO Meta readiness нотолгоо](evidence/boost-momo-meta-readiness.json).

`momoshopmn` бизнесийн тохиргоонд Page нь батлагдсан боловч зарын данс, апп, Page-ийн connected assets харагдаагүй. Тухайн браузерын Page Ad Center эхний зар үүсгэх хоосон төлөв үзүүлсэн. Эдгээр нь бүх MOMO зарын тоо бодит 0 гэдгийг батлахгүй; яг зарын дансны membership-ийг шалгана.

## Хэрэглэгчийн баталсан дансны сонголт — 2026-12-11

Хэрэглэгч MOMO app `1629471241698666`-д `ads_read` зөвшөөрөх, token-ийг зөвхөн MOMO Supabase secret-д аюулгүй хадгалахыг зөвшөөрч, **Team ZERO** дансыг сонгосон. Root agent Native Chrome-ийн Meta UI дээр үүнийг **зарын данс** болохыг баталсан:

- Зарын данс: **Team ZERO**, `322535540444762` буюу `act_322535540444762`.
- Business portfolio: **Minjvvr**, `5326933820763446`.
- Энэ нь Facebook login эсвэл Page-ийн нэрийг таамгаар сонгосон бүртгэл биш.

Яг **`act_322535540444762` GET** амжилттай: API нэр **Team ZERO**, валют **USD**, цагийн бүс **Asia/Shanghai**. Энэ нь сонгосон дансны унших хандалтыг батална; удирдах/write эрх эсвэл бүх Page-ийн mapping-ийг батлахгүй.

`ads`-ийн limit 5 нарийн хүсэлтийн харагдсан эхний **3 ACTIVE** зарын creative Page, post prefix нь **`111230446983932`**-тай таарсан. Native Facebook энэ ID-г **`momoshop.mn`**, **MOMO Shop** verified Page рүү чиглүүлсэн. Энэ нь зөвхөн харагдсан sample-ийн нотолгоо; бүх зарын цорын ганц Page гэж дүгнэхгүй. Эрхтэй ERP registry mapping хараахан батлагдаагүй. **`390502957490832` Хороолол Page нь тусдаа; overwrite хийхгүй.**

Root одоо байгаа logged-in Edge session-оор production `erp.momoshop.mn/#boost`-ийг **зөвхөн уншиж** шалгасан: **Бүүстийн хяналт** heading, Page dropdown-д зөвхөн **MOMO SHOP Хороолол**, холболт тохируулаагүй тухай мэдэгдэл харагдсан. Бүх хураангуй үзүүлэлт **—** буюу тодорхойгүй, **Бүрэн өгөгдөл шаардлагатай** төлөвтэй байсан. Энэ нь бодит зарын үзүүлэлт ирсэн гэсэн үг биш; production дээр live metrics acceptance болон архивын CRUD хийгээгүй.

Mapping-ийн хэрэглэгчийн тодруулга хүлээгдэж байна: existing **Momoshop.mn** ERP мөрийн ID prefix `2e655ee7…`, external Page ID нь `null`. Үүнийг зарын sample-ийн Page-тай автоматаар холбохгүй; Хороолол мөрийг өөрчлөхгүй.

Root-ийн **raw Meta Graph GET** нэг зар (`120251287192550682`)-ын **2026-12-04–2026-12-10** insights-ийг уншсан: зарцуулалт **6.84 USD**, `onsite_conversion.messaging_conversation_started_7d` **7**, нэг ярианы өртөг **6.84 / 7 ≈ 0.977143 USD**. Энэ нь нэг sample API уншилтын PASS; бүх зарын үзүүлэлт эсвэл production ERP-ийн acceptance биш.

USER `me/accounts?fields=id,name,tasks` хүсэлтэд **10 Page** ирсэн боловч `111230446983932` болон `390502957490832` тэр хариунд байгаагүй. Энэ жагсаалтыг бүх Page-ийг бүрэн хамарсан гэж үзэхгүй; token-д тухайн Page-үүдийн админ эрх байна гэж дүгнэхгүй. Зарын дансны `ads_read` хандалт нь дээрх тусдаа account/insights GET-ээр батлагдсан.

## MOMO аппад хийсэн зөвшөөрөгдсөн өөрчлөлт

2026-12-11-нд root agent existing MOMO app `1629471241698666` дээр **Measure ad performance data with Marketing API** (`MARKETING_API_ADS_ANALYTICS`) use case-ийг **Save**-аар нэмсэн. Messenger use case болон **Published** төлөв хэвээр байгааг баталсан.

Analytics permission хүснэгтэд `ads_read` нь **READY FOR TESTING / Limited Marketing API Tier** төлөвтэй байна. Аппын анхны жагсаалтад `ads_management`, `business_management` бас харагдсан боловч эдгээр scope-той token хүсэлт хийгээгүй, зар өөрчлөх API ашиглаагүй. Permission хүснэгт бэлэн болсон нь token-ийн scope баталгаажсан гэсэн үг биш.

Root existing MOMO аппад **Facebook Login for Business — MOMO ERP Boost Readonly**, config ID **`1133807382812445`** үүсгэсэн: **General / User token / бүтээгдэхүүн сонгоогүй / зөвхөн `ads_read` хүссэн**. Explicit consent хадгалагдсан.

Албан debugger шинэ token-ийг **valid USER**, зөв app `1629471241698666`, `ads_read`-тай гэж баталсан. Мөн өмнөх grant-ууд болох `pages_show_list`, `pages_messaging`, `pages_manage_metadata`, `public_profile` харагдсан; эдгээрийг энэ config-оор шинээр хүсээгүй. Token expiry **`1796983200`**, шалгах үеэр ойролцоогоор 1 цаг; data-access expiry **`1804752753`**. Token утгыг баримтад оруулаагүй.

**Token одоо MOMO Supabase server secret-д хадгалагдсан.** Root authenticated `lxjkkqypiwnnrjmnpick` project UI-д **`BOOST_META_ACCESS_TOKEN_MOMO`**-г хадгалж, custom name харагдаж form цэвэрлэгдсэнийг шалгасан. Бие даасан **names-only CLI** 16 secret нэрийн дотор шинэ нэр байгааг баталсан; нууц утгыг тайланд оруулаагүй. Token богино хугацаатай, expiry `1796983200` хэвээр. Long-lived exchange нь Meta password re-entry дээр BLOCKED. Binding идэвхжүүлээгүй; хуучин token revoke хийгээгүй.

## Байршуулсан backend — v4 ACTIVE, binding идэвхгүй

Шинэ source нь таасан `expiresAt` утгын оронд binding-д **`expiryMode: 'meta'`** хэрэглэнэ. Сервер read бүрийн өмнө Meta token debug хийж апп, token төрөл, scope, хүчинтэй хугацааг баталгаажуулна.

Серверийн тохиргоо:

- `BOOST_META_BINDINGS_JSON`: `organizationId`, `pageId`, `externalPageId`, `adAccountId`, `tokenSecretName`, `expiryMode: 'meta'` талбартай exact binding.
- `tokenSecretName`: `BOOST_META_ACCESS_TOKEN_[A-Z0-9_]+` хэлбэрийн Supabase secret reference.
- `META_APP_ID=1629471241698666`, тухайн аппын `META_APP_SECRET`.
- Сонголтоор `META_GRAPH_VERSION=v27.0`; version-ийн форматыг хатуу шалгана.

Нууц утгыг зөвхөн серверийн secret хадгалалтад оруулна. Chat, frontend/runtime config, Git, лог, нотолгоонд тавихгүй. ERP JWT-г Meta руу дамжуулахгүй. Meta provider нь зөвхөн унших GET хүсэлт ашиглана; зар нийтлэх/зогсоох/устгах, төлбөрийн API идэвхжихгүй.

Provider нь MOMO-ийн Meta API-г шууд уншина. Тусдаа provider-mode тохиргоо шаардлагагүй. `adAccountId` нь баталсан `act_322535540444762`; `pageId`/`externalPageId` нь эрхтэй ERP registry болон creative Page identity-тай заавал таарна.

**Provider commit `32d088f` болон readiness commit `db031ef`-ийг тухайн үеийн `main` `d11cd032…`-тай release branch-д нэгтгэсэн; интеграцийн commit `ee99b4bd2764ffb731783233de6f962f91333268`. Root Edge code-ийг v4 болгон байршуулж readback-аар баталсан. Эдгээр нь түүхэн интеграцийн мэдээлэл; сүүлийн production read-only шалгалтын суурь нь дээрх `main` `160f9d2…`.**

Root backup-тай **Edge code-ийн v4 rollout** хийж, дараа нь USER token-ийг server secret-д хадгалсан. Production ERP-ийн Meta binding идэвхжээгүй. Existing Render PAGE token болон app secret-ээр debug хийсэн **dry preflight** яг MOMO app `1629471241698666`-тай таарч **PASS** болсон. Дараа нь **`META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION` гэсэн 3 key-ийн server transfer амжилттай хийгдсэн**. Names-only шалгалтаар secret нэр 16-аас 19 болж, өмнөх бүх нэр хадгалагдсан. Token-ийг оруулаад нийт 4 шинэ server secret хадгалсан; нууц утга файл, лог, Git-д ороогүй. Receipt Git-ээс гадуур `C:/Users/begii/.codex/releases/momo-boost-app-credential-transfer-20261211.json`-д байна. Long-lived handling, эрхтэй ERP Page mapping, binding activation дуусаагүй тул production ERP live acceptance **BLOCKED** хэвээр.

## Шалгалтын хүрээ

| Шалгалт | Үр дүн |
| --- | --- |
| Өмнөх ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED; локал |
| MOMO release browser | 13 PASS; тусгаарласан Auth/PostgREST/RLS/Chromium, synthetic Meta provider |
| Production frontend | READY; хамгийн сүүлд 26 versioned public файл `main` `160f9d2…`-тай таарсан; өмнөх 21 нь түүхэн шалгалт |
| Production Edge | v4 ACTIVE, JWT true; 3 файл readback таарсан; OPTIONS 204 / эрхгүй POST 401; binding идэвхгүй |
| Шинэ source-ийн targeted тест | 107 PASS; локал |
| Provider-ийн бие даасан шалгалт | 63 PASS; локал |
| V3 rollback baseline | 79 PASS / 0 FAIL / 0 SKIPPED; тусгаарласан локал |
| Нэгтгэсэн release-ийн regression | 615 PASS / 0 FAIL / 2 SKIPPED, нийт 617; локал Docker PostgreSQL15, production environment тусгаарласан |
| MOMO debugger / selected account GET | PASS; valid USER, зөв app, `ads_read`; Team ZERO/USD/Asia/Shanghai |
| Нэг зарын raw Meta insights sample | PASS; 2026-12-04–10, 6.84 USD / 7 яриа ≈ 0.977143 USD; ERP acceptance биш |
| Token secure storage | PASS; MOMO server secret name + цэвэрлэгдсэн form; names-only CLI 16 нэр, шинэ нэр орсон |
| MOMO app-secret transfer | PASS preflight + APPLY; 3 key хадгалсан, names-only 16 → 19, бүх өмнөх нэр хадгалагдсан; token-тай нийт 4 шинэ secret |
| Production UI read-only | PASS; Бүүстийн хяналт, зөвхөн Хороолол Page, тохируулаагүй холболт, **—** тодорхойгүй төлөв; live metrics/архивын CRUD хийгээгүй |
| Production ERP-ийн бодит Meta acceptance | BLOCKED — Meta password re-entry, эрхтэй Page mapping болон binding activation дутуу |

Нэгтгэсэн regression: `node --test --test-concurrency=1 --test-reporter=tap test/*.test.mjs`. Targeted provider/backend **107/107 PASS**, тайлангийн тусгаарласан DB **11/11 PASS**. `profiles.status`-ийн шууд UPDATE эрхийг шинэ `main` цуцалсан тул хуучин core тестийг `42501` татгалзлыг шаардахаар нийцүүлсэн; disabled төлөв өөрчлөгдөхгүй, унших эрхгүй хэвээр гэдгийг давхар баталсан. Эхний зэрэгцээ run дахь Docker startup timeout болон хуучин assertion-ийн FAIL-ийг readiness JSON-д хадгалсан.

SKIPPED хоёр шалгалт: тусгай loopback `LOCAL_DB_URL` шаарддаг давхар Phase4 integration; одоогийн зөвшөөрөгдсөн гэрээнд хэрэгжээгүй own-assigned-only хязгаарлалт. Сүүлийнх нь мэдэгдэж байгаа эрхийн хүрээний зөрүү бөгөөд энэ ажлаар policy өөрчлөөгүй. Эдгээрийг PASS гэж тооцоогүй.

## Дараагийн аюулгүй алхам

1. **MOMO app `1629471241698666`-ийн одоо байгаа админ урсгалд** Meta password re-entry-ийг аюулгүй гүйцэтгэж, long-lived credential handling-ийг дуусгана. Password/token-ийг chat-д илгээхгүй.
2. Хэрэглэгчийн mapping тодруулгыг авсны дараа sample-ийн **`111230446983932` MOMO Shop** Page-ийг existing **Momoshop.mn** мөртэй (ID prefix `2e655ee7…`, external ID `null`) тулган батална. Хороолол `390502957490832` мөрийг солихгүй. Бүх зар нэг Page-тэй гэж таамаглахгүй.
3. USER token болон 3 server configuration key MOMO Supabase-д хадгалагдсан. Meta password re-entry, зөв Page mapping дууссаны дараа зөвхөн exact binding-ийг идэвхжүүлнэ; secret-ийг chat, лог, Git-д оруулахгүй.
4. Edge code v4 байрласан боловч binding идэвхгүй. Page mapping болон үлдсэн credential/config баталгаажсаны дараа л binding идэвхжүүлж, production ERP read-only acceptance хийнэ. Нэг raw API sample-ийг ERP-ийн PASS гэж мэдээлэхгүй.

Өмнөх frontend/runtime болон Edge хувилбарын rollback-ийг хадгална; архивын өгөгдлийг устгахгүй. Бодит зарын өөрчлөлт, төлбөр нь локал симуляциас тусдаа бөгөөд тусдаа зөвшөөрөл шаардсан хэвээр.
