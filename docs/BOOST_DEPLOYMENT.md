# MOMO ERP — бүүстийн байршуулалт

2026-12-11. Хүрээ: **зөвхөн [erp.momoshop.mn](https://erp.momoshop.mn), өөрийн Meta холболт ба ERP эрх**. [Хүрээний залруулга](evidence/boost-momo-scope-correction.json).

## Production-д ажиллаж байгаа хувилбар

- Frontend **READY**. Бүүст нийтэлсэн commit: `358a751532fa8c26b87b4b134eced91d2b022bb3`.
- Vercel deployment: `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`; GitHub deployment ID: `8436212945`.
- Нийтэлсний дараах шалгалтаар домэйнээс уншсан **21 public файлын hash** release багцтай таарсан. Одоо байгаа тайлан, AI/Inbox, `ai-social`/Phase9 runtime хадгалагдсан.
- 2026-12-11-нд татсан remote `main`: `d11cd03246b2e9cbf49f78e9096a1dc65c28b1aa`. Owner/Social/тайлангийн өөрчлөлтүүдийг release branch-д `3b316e0efc5a9a7b9bf8065ffa6c74cd4fdd8963` merge commit-аар бүрэн хадгалж нэгтгэсэн. Энэ нэгтгэл нь production deployment биш; өмнөх 21 hash-ийн нотолгоог шинэ commit-ийн бүрэн шалгалт гэж тооцохгүй.
- MOMO Supabase: `lxjkkqypiwnnrjmnpick`; `boost-dashboard` **ACTIVE v4**, `verify_jwt=true`. Зөвхөн Edge code байршуулсан; зарын binding идэвхгүй, шинэ token/secret/binding бичээгүй.
- `20261210081758_boost_dashboard_archives.sql` production-д хэрэгжсэн. Архив нь ERP-ийн харагдах сонголт; Meta төлөвийг өөрчлөхгүй.
- Public/Auth backup-ийг тусгаарласан PostgreSQL 17 дээр сэргээж, migration/rollback/RLS gate-ийг шалгасан; локал RLS **8/8 PASS**. Private schema backup hash баталгаажсан, private-data restore **SKIPPED**; migration тэдгээр schema-г өөрчлөхгүй.

Нотолгоо: [backup/restore](evidence/boost-production-backup.json), [өмнөх backend deployment](evidence/boost-production-deployment.json), [v4 deployment](evidence/boost-provider-v4-deployment.json). V4-ийн гурван code файл server readback-тай таарсан; bundle SHA-256 `07dbc8afe9946b1c52e1142dc4ab50ab202d4d02cea2be310cd48abb99485333`. ERP origin-ийн OPTIONS **204**, `Access-Control-Allow-Origin: https://erp.momoshop.mn`; эрхгүй POST **401** батлагдсан. Эдгээр нь бодит зарын үзүүлэлт батлагдсаныг илэрхийлэхгүй.

Байршуулалтын өмнөх v3 source backup: `C:/Users/begii/.codex/backups/momo-erp/boost-provider-v3-20261211-f52538a9/boost-dashboard-v3.json`, SHA-256 `40ad376cc5878f9821bc64e6d07ff54b49aba6eef559438473999d09870a6091`. Backup-ийн модулиуд Git `358a751…` суурьтай таарсан; тусгаарласан rollback baseline **79 PASS / 0 FAIL / 0 SKIPPED**.

## Бодит Meta өгөгдөл — BLOCKED

ERP Page: `390502957490832`. Одоогийн credential reference: `render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN`.

Энэ MOMO credential нь хүчинтэй **PAGE token**, зөвхөн `pages_messaging`, `public_profile` эрхтэй; **`ads_read` байхгүй**. Messenger холболт байгаа ч зарын үзүүлэлтийг унших эрхгүй. Уншигдаагүй мэдээллийг бодит 0 гэж харуулахгүй.

Credential гаргасан зөв MOMO апп: **MomoShop чат туслах**, app ID `1629471241698666`. Native Chrome-д энэ аппын админ нэвтрэлт бэлэн, апп Published төлөвтэй байна. In-app browser дахь тусдаа данс аппад хандах эрхгүй байсан. Зар унших token болон дансны холбоос баталгаажаагүй хэвээр. Өөр аппын token эсвэл дансаар орлуулахгүй. [MOMO Meta readiness нотолгоо](evidence/boost-momo-meta-readiness.json).

`momoshopmn` бизнесийн тохиргоонд Page нь батлагдсан боловч зарын данс, апп, Page-ийн connected assets харагдаагүй. Тухайн браузерын Page Ad Center эхний зар үүсгэх хоосон төлөв үзүүлсэн. Эдгээр нь бүх MOMO зарын тоо бодит 0 гэдгийг батлахгүй; яг зарын дансны membership-ийг шалгана.

## Хэрэглэгчийн баталсан дансны сонголт — 2026-12-11

Хэрэглэгч MOMO app `1629471241698666`-д `ads_read` зөвшөөрөх, token-ийг зөвхөн MOMO Supabase secret-д аюулгүй хадгалахыг зөвшөөрч, **Team ZERO** дансыг сонгосон. Root agent Native Chrome-ийн Meta UI дээр үүнийг **зарын данс** болохыг баталсан:

- Зарын данс: **Team ZERO**, `322535540444762` буюу `act_322535540444762`.
- Business portfolio: **Minjvvr**, `5326933820763446`.
- Энэ нь Facebook login эсвэл Page-ийн нэрийг таамгаар сонгосон бүртгэл биш.

Token-ийн API membership болон зарын creative → Facebook Page холбоос хараахан баталгаажаагүй. ERP-ийн Page-ийг эрхтэй registry-ийн UUID/external ID-гаар батална; Team ZERO-г Page гэж үзэхгүй, одоогийн `390502957490832` мөрийг сольж бичихгүй. Энэ release интеграц нь credential, production binding, Meta grant эсвэл Page эрхэд өөрчлөлт хийгээгүй. Зөвшөөрөл авсан нь `ads_read`-тай User/System User token аль хэдийн гарсан гэсэн үг биш.

## MOMO аппад хийсэн зөвшөөрөгдсөн өөрчлөлт

2026-12-11-нд root agent existing MOMO app `1629471241698666` дээр **Measure ad performance data with Marketing API** (`MARKETING_API_ADS_ANALYTICS`) use case-ийг **Save**-аар нэмсэн. Messenger use case болон **Published** төлөв хэвээр байгааг баталсан.

Analytics permission хүснэгтэд `ads_read` нь **READY FOR TESTING / Limited Marketing API Tier** төлөвтэй байна. Аппын анхны жагсаалтад `ads_management`, `business_management` бас харагдсан боловч эдгээр scope-той token хүсэлт хийгээгүй, зар өөрчлөх API ашиглаагүй. Permission хүснэгт бэлэн болсон нь token-ийн scope баталгаажсан гэсэн үг биш.

**Шинэ advertising User token хараахан гаргаагүй.** Explorer-ийн хуучин input-ийг зөвхөн UI дээр хоосолсон; хуучин token revoke хийгээгүй. Native CUA helper Chrome-ийн window state-ийг Render рүү буруу чиглүүлж active request/cache алдаа өгсөн; kernel-ийг дахин эхлүүлсэн ч token аваагүй. Энэ хэрэгслийн саадыг шийдэж, зөв MOMO UI урсгалыг дуусгах шаардлагатай.

## Байршуулсан backend — v4 ACTIVE, binding идэвхгүй

Шинэ source нь таасан `expiresAt` утгын оронд binding-д **`expiryMode: 'meta'`** хэрэглэнэ. Сервер read бүрийн өмнө Meta token debug хийж апп, token төрөл, scope, хүчинтэй хугацааг баталгаажуулна.

Серверийн тохиргоо:

- `BOOST_META_BINDINGS_JSON`: `organizationId`, `pageId`, `externalPageId`, `adAccountId`, `tokenSecretName`, `expiryMode: 'meta'` талбартай exact binding.
- `tokenSecretName`: `BOOST_META_ACCESS_TOKEN_[A-Z0-9_]+` хэлбэрийн Supabase secret reference.
- `META_APP_ID=1629471241698666`, тухайн аппын `META_APP_SECRET`.
- Сонголтоор `META_GRAPH_VERSION=v27.0`; version-ийн форматыг хатуу шалгана.

Нууц утгыг зөвхөн серверийн secret хадгалалтад оруулна. Chat, frontend/runtime config, Git, лог, нотолгоонд тавихгүй. ERP JWT-г Meta руу дамжуулахгүй. Meta provider нь зөвхөн унших GET хүсэлт ашиглана; зар нийтлэх/зогсоох/устгах, төлбөрийн API идэвхжихгүй.

Provider нь MOMO-ийн Meta API-г шууд уншина. Тусдаа provider-mode тохиргоо шаардлагагүй. `adAccountId` нь баталсан `act_322535540444762`; `pageId`/`externalPageId` нь эрхтэй ERP registry болон creative Page identity-тай заавал таарна.

**Provider commit `32d088f` болон readiness commit `db031ef`-ийг `main` `d11cd032…`-тай release branch-д нэгтгэсэн; интеграцийн commit `ee99b4bd2764ffb731783233de6f962f91333268`. Root Edge code-ийг v4 болгон байршуулж readback-аар баталсан. Git commit/push болон `main` интеграцийн эцсийн үр дүнг root review-ийн дараа тусад нь тэмдэглэнэ.**

Root backup-тай **зөвхөн Edge code-ийн v4 rollout** хийсэн. Зарын token/source activation config болон binding тохируулаагүй; Meta өгөгдөл унших холболт идэвхжээгүй. **Идэвхжүүлэхээс өмнө** зөв MOMO token, Team ZERO-ийн API membership, эрхтэй ERP Page–creative–дансны холбоосыг батална. Бодит Meta acceptance **BLOCKED** хэвээр.

## Шалгалтын хүрээ

| Шалгалт | Үр дүн |
| --- | --- |
| Өмнөх ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED; локал |
| MOMO release browser | 13 PASS; тусгаарласан Auth/PostgREST/RLS/Chromium, synthetic Meta provider |
| Production frontend | READY; 21 public файлын hash таарсан |
| Production Edge | v4 ACTIVE, JWT true; 3 файл readback таарсан; OPTIONS 204 / эрхгүй POST 401; binding идэвхгүй |
| Шинэ source-ийн targeted тест | 107 PASS; локал |
| Provider-ийн бие даасан шалгалт | 63 PASS; локал |
| V3 rollback baseline | 79 PASS / 0 FAIL / 0 SKIPPED; тусгаарласан локал |
| Нэгтгэсэн release-ийн regression | 615 PASS / 0 FAIL / 2 SKIPPED, нийт 617; локал Docker PostgreSQL15, production environment тусгаарласан |
| Бодит MOMO зарын read-only acceptance | BLOCKED — `ads_read` token, зөв аппын хандалт, дансны membership шаардлагатай |

Нэгтгэсэн regression: `node --test --test-concurrency=1 --test-reporter=tap test/*.test.mjs`. Targeted provider/backend **107/107 PASS**, тайлангийн тусгаарласан DB **11/11 PASS**. `profiles.status`-ийн шууд UPDATE эрхийг шинэ `main` цуцалсан тул хуучин core тестийг `42501` татгалзлыг шаардахаар нийцүүлсэн; disabled төлөв өөрчлөгдөхгүй, унших эрхгүй хэвээр гэдгийг давхар баталсан. Эхний зэрэгцээ run дахь Docker startup timeout болон хуучин assertion-ийн FAIL-ийг readiness JSON-д хадгалсан.

SKIPPED хоёр шалгалт: тусгай loopback `LOCAL_DB_URL` шаарддаг давхар Phase4 integration; одоогийн зөвшөөрөгдсөн гэрээнд хэрэгжээгүй own-assigned-only хязгаарлалт. Сүүлийнх нь мэдэгдэж байгаа эрхийн хүрээний зөрүү бөгөөд энэ ажлаар policy өөрчлөөгүй. Эдгээрийг PASS гэж тооцоогүй.

## Дараагийн аюулгүй алхам

1. Native helper-ийн саадыг шийдэж, **MOMO app `1629471241698666`-ийн одоо байгаа Chrome админ нэвтрэлтийг** ашиглана. Ижил цонхны бусад ажлын input-тай давхцахгүй.
2. Нэмсэн analytics use case-ийн зөвхөн **`ads_read` эрхтэй User/SystemUser token** бэлтгэж, **Team ZERO `act_322535540444762`** membership болон эрхтэй ERP Page–дансны холбоосыг баталгаажуулна. Шинэ token хараахан гараагүй.
3. Token, app secret-ийг **Supabase secret**-д шууд, аюулгүй оруулна; chat-д илгээхгүй. Дээрх binding-ийг тохируулна.
4. Edge code v4 байрласан боловч token/source activation config идэвхгүй. Token/account/Page баталгаажсаны дараа л binding идэвхжүүлж, бодит read-only acceptance хийнэ. Тэр хүртэл бодит үзүүлэлтийг PASS гэж мэдээлэхгүй.

Өмнөх frontend/runtime болон Edge хувилбарын rollback-ийг хадгална; архивын өгөгдлийг устгахгүй. Бодит зарын өөрчлөлт, төлбөр нь локал симуляциас тусдаа бөгөөд тусдаа зөвшөөрөл шаардсан хэвээр.
