# MOMO ERP — бүүстийн хяналт

Хүрээ: **зөвхөн [MOMO ERP](https://erp.momoshop.mn), өөрийн Meta холболт ба одоогийн ERP эрх**. [Хүрээний залруулга](evidence/boost-momo-scope-correction.json).

## Хэрэгжүүлсэн боломж

- Нүүр самбарт хураангуй, цэсэнд **Бүүст** хэсэг.
- Зар бүрт эрхтэй Facebook Page-ийн нэр, Meta төлөв, зарцуулалт, мессежийн яриа, нэг ярианы өртөг, тайлангийн хугацаа.
- Бодит **0**, **өгөгдөл дутуу**, **API алдаа** тусдаа. Яриа 0 үед хуваахгүй; өөр валютын дүнг нийлүүлэхгүй.
- Хэрэглэгчийн оруулсан доод зарцуулалт/ярианы дээд өртгийн босгоор үр дүн муутай зарыг шалтгаантай шүүнэ. Дутуу өгөгдөл, API алдааг муу гүйцэтгэл гэж тооцохгүй.
- **Самбарт архивлах / Архиваас сэргээх** нь байгууллага, хэрэглэгч, Page, данс, зараар тусгаарлагдсан ERP сонголт. Meta төлөвийг өөрчлөхгүй.
- **Сайжруулах** цонх эх пост, санал, төсөв, хугацааг харуулна; өдрийн/нийт төсөв, дутуу эх өгөгдлийг ялгана. **Болих**, Escape, цонхны гадна дарахад өөрчлөлт хадгалахгүй.
- **Шинэчлээд бүүстлэх / Зогсоох** нь локал симуляци. Туршилт нь браузер, байгууллага, хэрэглэгч, Page, дансаар тусгаарлагдана. **Устгах / Болих** нь зөвхөн локал туршилтын бүртгэлд үйлчилнэ.

## Эрх ба үзүүлэлтийн утга

Browser → одоогийн MOMO Supabase session → `boost-dashboard` → Meta Graph GET.

Сервер ERP JWT, идэвхтэй profile/байгууллага, `social_inbox.read`, `can_access_social_page(...,'read')`, Page-ийн external ID-г шалгана. Одоогийн `dashboard.view`, `ai-social`/Phase9 болон тайлангийн боломжийг хадгалсан; бусад модулийн эрхийг өргөжүүлэхгүй.

Зөвхөн MOMO-ийн баталгаажсан Page–данс–credential холбоос ашиглана. Нэг Page-д олон дансны холбоос байвал таамаглан сонгохгүй. Meta нууц утгыг frontend, runtime config, localStorage, Git, нотолгоонд хадгалахгүй; ERP JWT-г Meta руу дамжуулахгүй.

Мессежийн яриа нь Meta-ийн `onsite_conversion.messaging_conversation_started_7d` action. Давхардсан action/window-ийг нэмж тооцохгүй; action байхгүйг 0 гэж үзэхгүй. Энэ нь ERP Inbox-ийн нийт чат эсвэл батлагдсан борлуулалт биш. Хугацаа: зарын дансны цагийн бүсээр өмнөх 7 бүтэн өдөр.

## Одоогийн төлөв — 2026-12-11

Frontend **READY**: бүүст нийтэлсэн commit `358a751532fa8c26b87b4b134eced91d2b022bb3`; Vercel deployment `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`; [GitHub run 8436212945](https://github.com/ganjargal777-maker/Momo-ERP/actions/runs/8436212945). Нийтэлсний дараа **21 public файлын hash таарсан**. Supabase `lxjkkqypiwnnrjmnpick` дээр Edge **v3 ACTIVE**.

2026-12-11-нд татсан remote `main` нь `d11cd03246b2e9cbf49f78e9096a1dc65c28b1aa`. Owner/Social/тайлангийн өөрчлөлтүүдийг release branch-д `3b316e0efc5a9a7b9bf8065ffa6c74cd4fdd8963` merge commit-аар хадгалж нэгтгэсэн. Өмнөх 21 hash-ийн нотолгоо нь анхны бүүст нийтлэлтийн шалгалт; энэ нэгтгэл production deployment-ийн баталгаа биш.

**Бодит зарын үзүүлэлт BLOCKED.** Page `390502957490832`-ийн одоогийн MOMO Render credential хүчинтэй PAGE token боловч зөвхөн `pages_messaging`, `public_profile` эрхтэй, `ads_read` байхгүй. Зөв апп нь **MomoShop чат туслах**, ID `1629471241698666`; Native Chrome-д админ нэвтрэлт бэлэн байгааг олсон. Зар унших token болон дансны холбоос баталгаажаагүй. Дутуу үзүүлэлтийг бодит 0 эсвэл production PASS гэж мэдээлэхгүй. [Readiness нотолгоо](evidence/boost-momo-meta-readiness.json).

Шинэ backend source бэлтгэсэн ч **байршаагүй, release branch-д байна**: binding-д `expiresAt`-ийн оронд `expiryMode: 'meta'`; `META_APP_ID`/`META_APP_SECRET`; сонголтоор хатуу шалгах `META_GRAPH_VERSION=v27.0`. Read бүрд сервер token debug хийж app, төрөл, scope, хугацааг баталгаажуулна. Зөв MOMO token/binding-ийн acceptance бэлэн болох хүртэл production v3 хэвээр байна.

2026-12-11-нд хэрэглэгч `ads_read` болон MOMO Supabase-д token-ийг аюулгүй хадгалахыг зөвшөөрч, **Team ZERO**-г сонгосон. Root agent-ийн Native Chrome Meta UI нотолгоогоор энэ нь **зарын данс `act_322535540444762`**, Business portfolio нь **Minjvvr `5326933820763446`**. Зөв MOMO app `1629471241698666` хэвээр байна. Зарын дансны нэрийг Facebook Page гэж тайлбарлахгүй: Page-ийн identity-г ERP-ийн эрхтэй registry болон зарын creative-тай тулгана. API membership, token grant болон Page–дансны холбоос баталгаажаагүй тул live acceptance **BLOCKED** хэвээр; уншигдаагүй зарын тоо бодит 0 биш.

## Шалгалт ба үлдсэн алхам

| Шалгалт | Үр дүн / хүрээ |
| --- | --- |
| Өмнөх ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED; локал |
| Release browser | 13 PASS; Page нэр, архивлах/сэргээх, Болих/Escape, симуляци, туршилт устгах/болих, тусгаарлалт; Meta synthetic |
| Production frontend | READY; 21 файл hash-аар батлагдсан |
| Архивын migration/backup/restore/RLS | PASS; Meta acceptance-аас тусдаа |
| Шинэ backend source | 107 targeted PASS; provider-ийн бие даасан 63 PASS; локал, байршаагүй |
| Нэгтгэсэн release-ийн regression | 615 PASS / 0 FAIL / 2 SKIPPED, нийт 617; тусгаарласан Docker PostgreSQL15, локал |
| Бодит Meta зарын үзүүлэлт | BLOCKED; зөв MOMO аппын `ads_read` User/SystemUser token болон дансны membership шаардлагатай |

Давтан regression-ийг `--test-concurrency=1`-ээр ажиллуулсан. Шинэ `main`-ийн profile status UPDATE эрхийн цуцлалттай хуучин core assertion-ийг нийцүүлсэн; production эрхийн policy өөрчлөөгүй. SKIPPED: тусгай `LOCAL_DB_URL` шаарддаг давхар Phase4 integration болон хэрэгжээгүй own-assigned-only эрхийн хязгаарлалт. Эхний run-ийн FAIL, шалтгаан, давтан PASS-ийг readiness JSON-д тусад нь тэмдэглэсэн.

Одоо байгаа зөв MOMO Chrome админ нэвтрэлтээр `ads_read` token, Team ZERO `act_322535540444762` membership болон эрхтэй ERP Page–дансны холбоосыг баталгаажуулна. Ижил цонх ашиглаж буй Messenger-ийн өөр ажлын input-тай давхцахгүй. Credential-ийг chat-д өгөхгүй, Supabase secret-д аюулгүй оруулна. Энэ release интеграц нь `main` руу push, production deployment/configuration эсвэл token хадгалалт хийгээгүй. Token/binding-ийн acceptance бэлэн болсны дараа шинэ backend-ийн байршуулалт, бодит read-only acceptance хийнэ.

UI: `dist/boost-model.js`, `boost-service.js`, `boost-ui.js`, `boost.css`. Backend: `supabase/functions/boost-dashboard`. Архивын migration: `20261210081758_boost_dashboard_archives.sql`. Тест: `test/boost-*.test.mjs`, `scripts/browser-boost-acceptance.mjs`.

Дэлгэрэнгүй сервер тохиргоо, байршуулалтын нотолгоо, rollback: [BOOST_DEPLOYMENT.md](BOOST_DEPLOYMENT.md). Бодит зар нийтлэх/зогсоох/устгах, төлбөр үүсгэх API ашиглаагүй; эдгээр нь тусдаа зөвшөөрөл шаардсан хэвээр.
