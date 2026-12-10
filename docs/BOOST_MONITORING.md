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

Frontend **READY**: бүүст нийтэлсэн commit `358a751532fa8c26b87b4b134eced91d2b022bb3`; Vercel deployment `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`; [GitHub run 8436212945](https://github.com/ganjargal777-maker/Momo-ERP/actions/runs/8436212945). Нийтэлсний дараа **21 public файлын hash таарсан**. Supabase `lxjkkqypiwnnrjmnpick` дээр Edge **v4 ACTIVE**, `verify_jwt=true`; token/source activation config болон зарын binding идэвхгүй.

2026-12-11-нд татсан remote `main` нь `d11cd03246b2e9cbf49f78e9096a1dc65c28b1aa`. Owner/Social/тайлангийн өөрчлөлтүүдийг release branch-д `3b316e0efc5a9a7b9bf8065ffa6c74cd4fdd8963` merge commit-аар хадгалж нэгтгэсэн. Өмнөх 21 hash-ийн нотолгоо нь анхны бүүст нийтлэлтийн шалгалт; энэ нэгтгэл production deployment-ийн баталгаа биш.

**Бодит зарын үзүүлэлт BLOCKED.** Page `390502957490832`-ийн одоогийн MOMO Render credential хүчинтэй PAGE token боловч зөвхөн `pages_messaging`, `public_profile` эрхтэй, `ads_read` байхгүй. Зөв апп нь **MomoShop чат туслах**, ID `1629471241698666`; Native Chrome-д админ нэвтрэлт бэлэн байгааг олсон. Зар унших token болон дансны холбоос баталгаажаагүй. Дутуу үзүүлэлтийг бодит 0 эсвэл production PASS гэж мэдээлэхгүй. [Readiness нотолгоо](evidence/boost-momo-meta-readiness.json).

Шинэ backend source `main` `d11cd032…`-тай нэгтгэгдэж, release branch-ийн commit **`ee99b4bd2764ffb731783233de6f962f91333268`**-д бэлэн болсон. Binding-д `expiresAt`-ийн оронд `expiryMode: 'meta'`; `META_APP_ID`/`META_APP_SECRET`; сонголтоор хатуу шалгах `META_GRAPH_VERSION=v27.0`. Read бүрд сервер token debug хийж app, төрөл, scope, хугацааг баталгаажуулна. Root v3 backup, тусгаарласан **79 PASS** rollback baseline-ийн дараа **v4 Edge code** байршуулсан: гурван файл readback-тай таарсан, OPTIONS **204**, зөв ERP CORS origin, эрхгүй POST **401**. Шинэ token/secret/binding бичээгүй; activation нь зөв MOMO token, дансны membership, ERP Page–creative холбоосын баталгааны дараа хийгдэнэ. [V4 deployment нотолгоо](evidence/boost-provider-v4-deployment.json).

2026-12-11-нд хэрэглэгч `ads_read` болон MOMO Supabase-д token-ийг аюулгүй хадгалахыг зөвшөөрч, **Team ZERO**-г сонгосон. Root agent-ийн Native Chrome Meta UI нотолгоогоор энэ нь **зарын данс `act_322535540444762`**, Business portfolio нь **Minjvvr `5326933820763446`**. Зөв MOMO app `1629471241698666` хэвээр байна. Зарын дансны нэрийг Facebook Page гэж тайлбарлахгүй: Page-ийн identity-г ERP-ийн эрхтэй registry болон зарын creative-тай тулгана. API membership, token grant болон Page–дансны холбоос баталгаажаагүй тул live acceptance **BLOCKED** хэвээр; уншигдаагүй зарын тоо бодит 0 биш.

Мөн энэ өдөр root existing MOMO аппад **Measure ad performance data with Marketing API** (`MARKETING_API_ADS_ANALYTICS`) use case-ийг **Save**-аар нэмсэн. Messenger use case, **Published** төлөв хэвээр. `ads_read` хүснэгтэд **READY FOR TESTING / Limited Marketing API Tier** байна; энэ нь token grant биш. Default жагсаалтад `ads_management`, `business_management` харагдсан ч эдгээр scope-той token хүсэлт хийгээгүй, зар өөрчлөх API ашиглаагүй.

**Шинэ advertising User token гараагүй.** Explorer input-ийг UI дээр хоосолсон; хуучин token revoke хийгээгүй. Native CUA helper Chrome state-ийг Render рүү буруу чиглүүлж active request/cache алдаа өгсөн, kernel restart хийсэн ч token аваагүй. Одоогийн саад нь helper-ийг сэргээх, зөв аппын token авах, account/Page холбоосыг батлах ажил юм.

## Шалгалт ба үлдсэн алхам

| Шалгалт | Үр дүн / хүрээ |
| --- | --- |
| Өмнөх ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED; локал |
| Release browser | 13 PASS; Page нэр, архивлах/сэргээх, Болих/Escape, симуляци, туршилт устгах/болих, тусгаарлалт; Meta synthetic |
| Production frontend | READY; 21 файл hash-аар батлагдсан |
| Архивын migration/backup/restore/RLS | PASS; Meta acceptance-аас тусдаа |
| Шинэ backend source | 107 targeted PASS; provider-ийн бие даасан 63 PASS; локал |
| Production Edge v4 | ACTIVE, JWT true; 3 файл readback таарсан; OPTIONS 204 / эрхгүй POST 401; binding идэвхгүй |
| V3 rollback baseline | 79 PASS / 0 FAIL / 0 SKIPPED; тусгаарласан локал |
| Нэгтгэсэн release-ийн regression | 615 PASS / 0 FAIL / 2 SKIPPED, нийт 617; тусгаарласан Docker PostgreSQL15, локал |
| Бодит Meta зарын үзүүлэлт | BLOCKED; зөв MOMO аппын `ads_read` User/SystemUser token болон дансны membership шаардлагатай |

Давтан regression-ийг `--test-concurrency=1`-ээр ажиллуулсан. Шинэ `main`-ийн profile status UPDATE эрхийн цуцлалттай хуучин core assertion-ийг нийцүүлсэн; production эрхийн policy өөрчлөөгүй. SKIPPED: тусгай `LOCAL_DB_URL` шаарддаг давхар Phase4 integration болон хэрэгжээгүй own-assigned-only эрхийн хязгаарлалт. Эхний run-ийн FAIL, шалтгаан, давтан PASS-ийг readiness JSON-д тусад нь тэмдэглэсэн.

Native helper-ийг сэргээж, зөв MOMO Chrome админ нэвтрэлтээр `ads_read` token, Team ZERO `act_322535540444762` membership болон эрхтэй ERP Page–дансны холбоосыг баталгаажуулна. Ижил цонхны бусад ажлын input-тай давхцахгүй. Credential-ийг chat-д өгөхгүй, Supabase secret-д аюулгүй оруулна. Edge v4 байрласан боловч шинэ token хадгалалт болон activation config хийгдээгүй. Бодит өгөгдлийн activation/acceptance нь token/account/Page баталгааны дараа хийгдэнэ; бодит зарын write **0**, төлбөр **0**, MOMO аппад analytics use case нэмсэн өөрчлөлт **1**.

UI: `dist/boost-model.js`, `boost-service.js`, `boost-ui.js`, `boost.css`. Backend: `supabase/functions/boost-dashboard`. Архивын migration: `20261210081758_boost_dashboard_archives.sql`. Тест: `test/boost-*.test.mjs`, `scripts/browser-boost-acceptance.mjs`.

Дэлгэрэнгүй сервер тохиргоо, байршуулалтын нотолгоо, rollback: [BOOST_DEPLOYMENT.md](BOOST_DEPLOYMENT.md). Бодит зар нийтлэх/зогсоох/устгах, төлбөр үүсгэх API ашиглаагүй; эдгээр нь тусдаа зөвшөөрөл шаардсан хэвээр.
