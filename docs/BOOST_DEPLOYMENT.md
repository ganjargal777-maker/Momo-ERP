# MOMO ERP — бүүстийн байршуулалт

2026-12-10. Хүрээ: **зөвхөн [erp.momoshop.mn](https://erp.momoshop.mn), өөрийн Meta холболт ба ERP эрх**. Өөр аппын credential, данс, proxy ашиглахгүй. AUTOBOOST нь үйлдлийн зан төлөвийн жишээ; холбогдох систем биш. [Хүрээний залруулга](evidence/boost-momo-scope-correction.json).

## Production-д ажиллаж байгаа хувилбар

- Frontend **READY**. Бүүст нийтэлсэн commit: `358a751532fa8c26b87b4b134eced91d2b022bb3`.
- Vercel deployment: `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`; GitHub deployment ID: `8436212945`.
- Нийтэлсний дараах шалгалтаар домэйнээс уншсан **21 public файлын hash** release багцтай таарсан. Одоо байгаа тайлан, AI/Inbox, `ai-social`/Phase9 runtime хадгалагдсан.
- Remote `main` дараа нь өөр Owner/Social ажлаар `51e361b043512587546e3f6680eacc9d2a7c5ac4` болсон. Хамгийн сүүлийн HTTP 200 шалгалтаар Boost navigation/view/script/summary байгаа; өмнөх 21 hash-ийн шалгалтыг энэ шинэ commit-ийн бүрэн шалгалт гэж тооцохгүй.
- MOMO Supabase: `lxjkkqypiwnnrjmnpick`; `boost-dashboard` **ACTIVE v3**, `verify_jwt=true`.
- `20261210081758_boost_dashboard_archives.sql` production-д хэрэгжсэн. Архив нь ERP-ийн харагдах сонголт; Meta төлөвийг өөрчлөхгүй.
- Public/Auth backup-ийг тусгаарласан PostgreSQL 17 дээр сэргээж, migration/rollback/RLS gate-ийг шалгасан; локал RLS **8/8 PASS**. Private schema backup hash баталгаажсан, private-data restore **SKIPPED**; migration тэдгээр schema-г өөрчлөхгүй.

Нотолгоо: [backup/restore](evidence/boost-production-backup.json), [backend deployment](evidence/boost-production-deployment.json). Эрхгүй POST 401 болон ERP origin-ийн OPTIONS 204 нь бодит зарын үзүүлэлт батлагдсаныг илэрхийлэхгүй.

## Бодит Meta өгөгдөл — BLOCKED

ERP Page: `390502957490832`. Одоогийн credential reference: `render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN`.

Энэ MOMO credential нь хүчинтэй **PAGE token**, зөвхөн `pages_messaging`, `public_profile` эрхтэй; **`ads_read` байхгүй**. Messenger холболт байгаа ч зарын үзүүлэлтийг унших эрхгүй. Уншигдаагүй мэдээллийг бодит 0 гэж харуулахгүй.

Credential гаргасан зөв MOMO апп: **MomoShop чат туслах**, app ID `1629471241698666`. Native Chrome-д энэ аппын админ нэвтрэлт бэлэн, апп Published төлөвтэй байна. In-app browser дахь тусдаа данс аппад хандах эрхгүй байсан. Зар унших token болон дансны холбоос баталгаажаагүй хэвээр. Өөр аппын token эсвэл дансаар орлуулахгүй. [MOMO Meta readiness нотолгоо](evidence/boost-momo-meta-readiness.json).

`momoshopmn` бизнесийн тохиргоонд Page нь батлагдсан боловч зарын данс, апп, Page-ийн connected assets харагдаагүй. Тухайн браузерын Page Ad Center эхний зар үүсгэх хоосон төлөв үзүүлсэн. Эдгээр нь бүх MOMO зарын тоо бодит 0 гэдгийг батлахгүй; яг зарын дансны membership-ийг шалгана.

## Бэлтгэсэн дараагийн backend — байршаагүй

Шинэ source нь таасан `expiresAt` утгын оронд binding-д **`expiryMode: 'meta'`** хэрэглэнэ. Сервер read бүрийн өмнө Meta token debug хийж апп, token төрөл, scope, хүчинтэй хугацааг баталгаажуулна.

Серверийн тохиргоо:

- `BOOST_PROVIDER_MODE=meta`.
- `BOOST_META_BINDINGS_JSON`: `organizationId`, `pageId`, `externalPageId`, `adAccountId`, `tokenSecretName`, `expiryMode: 'meta'` талбартай exact binding.
- `tokenSecretName`: `BOOST_META_ACCESS_TOKEN_[A-Z0-9_]+` хэлбэрийн Supabase secret reference.
- `META_APP_ID=1629471241698666`, тухайн аппын `META_APP_SECRET`.
- Сонголтоор `META_GRAPH_VERSION=v27.0`; version-ийн форматыг хатуу шалгана.

Нууц утгыг зөвхөн серверийн secret хадгалалтад оруулна. Chat, frontend/runtime config, Git, лог, нотолгоонд тавихгүй. ERP JWT-г Meta руу дамжуулахгүй. Meta provider нь зөвхөн унших GET хүсэлт ашиглана; зар нийтлэх/зогсоох/устгах, төлбөрийн API идэвхжихгүй.

**Энэ бэлтгэсэн өөрчлөлтийг release branch-д хадгална; production-д байршаагүй, `main`-д оруулаагүй. Зөв MOMO token болон binding-ийн баталгаа бэлэн болох хүртэл production v3 хэвээр байна.**

## Шалгалтын хүрээ

| Шалгалт | Үр дүн |
| --- | --- |
| Өмнөх ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED; локал |
| MOMO release browser | 13 PASS; тусгаарласан Auth/PostgREST/RLS/Chromium, synthetic Meta provider |
| Production frontend | READY; 21 public файлын hash таарсан |
| Production Edge | v3 ACTIVE; шинэ token-validation source байршаагүй |
| Шинэ source-ийн targeted тест | 107 PASS; локал |
| Provider-ийн бие даасан шалгалт | 63 PASS; локал |
| Бодит MOMO зарын read-only acceptance | BLOCKED — `ads_read` token, зөв аппын хандалт, дансны membership шаардлагатай |

## Дараагийн аюулгүй алхам

1. **MOMO app `1629471241698666`-ийн одоо байгаа Chrome админ нэвтрэлтийг** ашиглана. Ижил цонхыг MOMO Messenger-ийн өөр чат ашиглаж байгаа тул давхар input хийхгүй.
2. Тухайн аппын **`ads_read` эрхтэй User/SystemUser token** бэлтгэж, бодит зарын дансны membership болон Page–дансны холбоосыг баталгаажуулна.
3. Token, app secret-ийг **Supabase secret**-д шууд, аюулгүй оруулна; chat-д илгээхгүй. Дээрх binding-ийг тохируулна.
4. Зөв MOMO token/binding-ийн acceptance бэлэн болсны дараа шалгасан source-ийн байршуулалт, бодит read-only acceptance-ийг гүйцэтгэнэ. Тэр хүртэл бодит үзүүлэлтийг PASS гэж мэдээлэхгүй.

Өмнөх frontend/runtime болон Edge хувилбарын rollback-ийг хадгална; архивын өгөгдлийг устгахгүй. Бодит зарын өөрчлөлт, төлбөр нь локал симуляциас тусдаа бөгөөд тусдаа зөвшөөрөл шаардсан хэвээр.
