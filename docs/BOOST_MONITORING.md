# MOMO ERP — бүүстийн хяналт

Хэрэглэгчийн тодруулсан хүрээ: **зөвхөн MOMO ERP / https://erp.momoshop.mn, өөрийн Meta холболт ба ERP хэрэглэгчийн эрх**. AUTOBOOST нь зөвхөн үйлдлийн зан төлөвийн жишээ байсан. Өөр аппын credential, зарын данс, backend нь MOMO-ийн эх сурвалж болохгүй. Өмнөх хүрээ зөрсөн Meta асуулт, түүнээс гарсан MOMO-ийн дүгнэлтийг хүчингүй болгосон; [залруулгын бүртгэл](evidence/boost-momo-scope-correction.json).

## Хэрэгжүүлсэн боломж

- Нүүр самбарт бүүстийн хураангуй, цэсэнд Бүүст хэсэг нэмсэн.
- Зар бүрт ERP-ийн эрхээр шүүсэн Page нэр, Meta төлөв, зарцуулалт, мессежийн яриа, нэг ярианы өртөг, тайлангийн хугацаа харагдана.
- Бодит 0, дутуу өгөгдөл, API алдаа тусдаа төлөвтэй. Яриа 0 үед хуваахгүй; өөр валютын дүнг нийлүүлэхгүй.
- Доод зарцуулалт, нэг ярианы дээд өртгийн ил босгоор муу зарыг шүүж шалтгааныг харуулна. Дутуу өгөгдөл/API алдааг муу гүйцэтгэл гэж тооцохгүй.
- Самбарт архивлах / Архиваас сэргээх нь байгууллага, хэрэглэгч, Page, данс, зараар тусгаарлагдсан ERP-ийн харагдах сонголт. Meta зарын төлөв өөрчлөгдөхгүй.
- Сайжруулах цонх эх пост, санал, төсөв, хугацааг харуулна. Өдрийн ба нийт хугацааны эх төсвийг ялгана; дутуу эх өгөгдлийг тэмдэглэнэ.
- Болих, Escape, цонхны гадна дарах нь өөрчлөлтийг хадгалахгүй.
- Шинэчлээд бүүстлэх / Зогсоох нь локал симуляци. Туршилтууд браузер, байгууллага, хэрэглэгч, Page, дансаар тусгаарлагдана. Устгах / Болих нь зөвхөн локал туршилтын бүртгэлд үйлчилнэ.

## MOMO-ийн өөрийн эрх ба өгөгдөл

Browser → одоогийн MOMO Supabase session → boost-dashboard Edge Function → Meta Graph GET.

Одоогийн ERP JWT, идэвхтэй profile/байгууллага, social_inbox.read, can_access_social_page(...,'read'), Page-ийн external ID-г сервер дээр шалгана. Dashboard-ийн dashboard.view болон ai-social/Phase9 тохиргоог хадгалсан. Түр хаалттай ERP модулийн эрхийг өргөжүүлэхгүй.

Provider зөвхөн MOMO серверийн баталгаажсан Page–данс–credential reference холбоос ашиглана. ERP JWT-г Meta руу дамжуулахгүй; Meta нууц утгыг frontend, runtime config, localStorage, Git, нотолгоонд хадгалахгүй. Нэг Page-д олон дансны холбоос байвал таамаглан сонгохгүй.

Яриаг Meta-ийн onsite_conversion.messaging_conversation_started_7d action-оос авна. Өөр action/window-ийг давхар нэмж тооцохгүй; action байхгүйг 0 гэж үзэхгүй. Энэ нь ERP Inbox-ийн нийт чат эсвэл баталгаажсан борлуулалт биш. Хугацаа нь Meta дансны цагийн бүсээр өмнөх 7 бүтэн өдөр.

## Одоогийн баталгаажсан төлөв

- Production Supabase: lxjkkqypiwnnrjmnpick; ERP Meta Page: 390502957490832.
- Одоо байгаа MOMO credential reference: render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN.
- Одоогийн MOMO Supabase серверт Meta зарын token/binding тохиргоо байхгүй. Messenger token байгаа нь ads_read эсвэл зарын дансны membership-ийг батлахгүй; эдгээр нь хараахан баталгаажаагүй.
- Локал Messenger .env-ийн Page нь ERP Page-тай таараагүй тул түүгээр Meta API хүсэлт хийгээгүй.
- Өөр аппын credential-ийг MOMO-д ашиглаагүй, хуулж шилжүүлээгүй. Өмнөх өөр аппын зарын шалгалт MOMO-ийн бэлэн байдлын нотолгоо биш.

Бодит MOMO зарын acceptance: **BLOCKED — зөв MOMO сервер credential, Page/дансны холбоос, ads_read баталгаа шаардлагатай**. Уншигдаагүй өгөгдлийг бодит 0 гэж харуулахгүй.

## Шалгалт ба байршуулалт

| Шалгалт | Үр дүн | Хүрээ |
| --- | --- | --- |
| ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED | Локал; SKIPPED-ийг PASS гэж тооцохгүй |
| Нэмэлт boost navigation unit | 1 PASS | MOMO-only навигаци |
| MOMO-only release browser | 13 PASS | Тусгаарласан Auth/PostgREST/RLS/Chromium; Meta provider synthetic |
| Public build | PASS | 20 public файл ба logo; ai-social/Phase9 хадгалсан |
| Production архивын migration, backup/restore, RLS | PASS | Hosted schema gate; бодит Meta acceptance-аас тусдаа |
| Production Edge | ACTIVE v3, JWT true | MOMO-only direct provider |
| Production frontend commit/push/deploy | PENDING | Git → Vercel зам бэлэн; эцсийн нийтлэлт хараахан баталгаажаагүй |

Page нэр, архивлах/сэргээх, 0/дутуу/API алдаа, Болих/Escape, симуляци, туршилт устгах/болих болон тусгаарлалтыг браузераар шалгасан. Synthetic Meta үр дүнг production Meta PASS гэж мэдээлэхгүй.

UI: dist/boost-model.js, boost-service.js, boost-ui.js, boost.css. Backend: supabase/functions/boost-dashboard. Архивын migration: 20261210081758_boost_dashboard_archives.sql. Шалгалт: test/boost-*.test.mjs, scripts/browser-boost-acceptance.mjs.

Commit/push, production frontend болон үлдсэн сервер тохиргооны төлөвийг [байршуулалтын тайлан](BOOST_DEPLOYMENT.md)-аас харна уу. Бодит зар нийтлэх/зогсоох/устгах, төлбөр үүсгэх нь симуляциас тусдаа бөгөөд тусдаа зөвшөөрөл шаардсан хэвээр.
