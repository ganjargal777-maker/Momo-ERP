# MOMO ERP — бүүстийн байршуулалт

2026-12-12. [Бүүстийн хяналт](https://erp.momoshop.mn/#boost) production дээр ажиллаж байна. Facebook Page сонголтоос **Momoshop.mn**-ийг сонговол үндсэн MOMO Shop Page-ийн 129 зар харагдана. Одоогийн Meta апп, Team ZERO данс, ERP хэрэглэгчийн болон Page-ийн эрхийг ашигласан.

| Холбогдсон ERP Page | Meta Page ID | Эх зар | Самбар / архив |
| --- | --- | ---: | --- |
| Momoshop.mn | 111230446983932 |129|129 / 0|
| MOMO SHOP Хороолол | 390502957490832 |5|4 / 1|
| 19900 хүргэлт үнэгүй | 519281584605540 |1|1 / 0|

Үндсэн Page-ийг хэрэглэгчийн баталсан existing ERP мөртэй холбосон. 19900 Page-ийн numeric Facebook URL нь canonical Hureltunegui хаяг руу шилжиж, Manage Page болон profile дээрх нэр нь ERP-ийн цорын ганц ижил нэртэй мөртэй таарсан. Шинэ registry мөр эсвэл Page grant үүсгээгүй. Хорооллын өмнөх архив 1-ийг хэвээр хадгалсан. Тайлангийн хугацаа 2026-12-05–2026-12-11; нэр, Meta төлөв, зарцуулалт, мессежийн яриа, нэг ярианы өртөг харагдана.

## Браузерын шалгалт

Existing authenticated ERP Admin session дээр native Chrome-оор шалгасан. [Бодит шалгалтын нотолгоо](evidence/boost-live-main-browser-20261212.json).

| Шалгалт | Үр дүн |
| --- | --- |
| Үндсэн Page архивлах, сэргээх |129/0 →128/1 →129/0; дараах шинэ Meta уншилтад туршсан зар ACTIVE хэвээр |
| Сайжруулах, Болих | Эх пост/холбоос харагдсан. Санал, төсөв, хугацааг өөрчлөөд Болих; дахин нээхэд эх санал буцсан. Эх төсөв дутуу нь unknown хэвээр, хугацаа 7 нь draft санал |
| Шинэчлээд бүүстлэх | Зөвхөн локал симуляци үүссэн. Устгах→Болих нь бүртгэлийг хадгалсан; баталсан устгалт арилгасан |
| Зогсоох | Зөвхөн локал туршилтын бүртгэл үүссэн; өөрийн бүртгэлийг устгаж цэвэрлэсэн |
| Үр дүн муутай | Туршилтын босгоор шүүж шалтгаан харагдсан; дутуу мэдээлэл/API алдааг муу үр дүн гэж тооцоогүй |
| 19900 Page | 1 PAUSED зар, хэмжүүрүүд Өгөгдөл дутуу; 0 гэж харуулаагүй |
| Эцсийн төлөв | Үндсэн Momoshop.mn 129/0 шинэ Meta уншилтаар батлагдсан; өөрийн локал туршилт 0; хайлт, туршилтын босго цэвэрлэсэн |

Бодит уншилтад nonzero болон missing ажиглагдсан. Explicit 0 болон API error-ийн тусгаарлалтыг synthetic тестээр шалгасан; production дээр зориуд алдаа/хиймэл өгөгдөл үүсгээгүй. Нийт зарцуулалтыг бүх зарын хэмжүүр бүрэн үед л гаргана. Үр дүн муутай хэсэгт доод зарцуулалт, ярианы дээд өртгийн босго оруулна.

## Сервер, нөөц ба баталгаажуулалт

- MOMO Supabase lxjkkqypiwnnrjmnpick, boost-dashboard **v10 ACTIVE**, JWT required. Гурван module-ийн bundle SHA256: 07dbc8afe9946b1c52e1142dc4ab50ab202d4d02cea2be310cd48abb99485333; source өөрчлөгдөөгүй. Metadata version өссөн шалтгааныг таамаглахгүй.
- Зөвхөн хоёр existing Page-ийн external_page_id болон trigger timestamp өөрчлөгдсөн. Өөрчлөлт бүрд бусад 6 Page-ийн бүтэн мөрийн fingerprint, 9 grant/ACL/RLS surface өөрчлөгдөөгүйг шалгасан. Архивын одоогийн DB тоо: үндсэн 0, Хороолол 1, «19900 хүргэлт үнэгүй» 0.
- Үндсэн mapping-ийн локал guard/rollback 17 PASS, scoped backup restore 11 PASS. 19900 mapping-ийн PostgreSQL 17 restore/guard/rollback 21 PASS. Owner-only нөөц болон receipts Git-ээс гадуур; зөвхөн шалгасан баганын recovery бөгөөд full production backup гэж үзэхгүй.
- Existing server binding-д append хийж 3 binding болгосон. 20 secret нэр болон бусад secret digest хэвээр; credential утга frontend, log, Git-д ороогүй.
- Targeted тест: **127 PASS / 0 FAIL / 0 SKIP**, main merge-ийн дараа дахин PASS. Команд: node --test --test-reporter=tap test/boost-model.test.mjs test/boost-service.test.mjs test/boost-meta-provider.test.mjs test/boost-backend.test.mjs test/boost-navigation.test.mjs.
- Isolated build PASS, 28 public file, synthetic public runtime key ашигласан; deploy хийх artifact биш. Эхний PowerShell npm.ps1 launcher хориглогдсоныг installed Node/npm CLI-ээр шийдсэн; системийн policy өөрчлөөгүй.
- Production HTML-д заасан 22 public JS/CSS/SVG/PNG asset бүгд HTTP 200, main b53dd3 source hash-тай таарсан. Generated runtime-config, external vendor, заагдаагүй файл ороогүй. Эрхгүй Edge POST 401, OPTIONS 204, ERP CORS origin зөв.
- origin/main b53dd3-ийг 9a8e791 merge-д нэгтгэсэн; бусад чатын өөрчлөлт хадгалагдсан. Release branch codex/momo-boost-release-20261210 push батлагдсан. Энэ checkpoint-д main push/source redeploy хийгээгүй; production server configuration идэвхжүүлсэн.
- Энэ checkpoint-д full regression давтаагүй. Өмнөх 617 тестийн 615 PASS / 0 FAIL / 2 SKIP нь түүхэн. [Өмнөх Хорооллын нотолгоо](evidence/boost-live-khoroolol-browser-20261211.json), [readiness](evidence/boost-momo-meta-readiness.json), [source deployment](evidence/boost-provider-v4-deployment.json).

## Холбоогүй үлдсэн Page

| Meta Page | Зарын тоо | Төлөв |
| --- | ---: | --- |
| MOMO SHOP 11-р хороолол (591372227389215) | 9 | Exact ERP UUID батлагдаагүй; Хороолол 390-ээс өөр Page |
| Momy брэнд (574979225690328) | 2 | Exact ERP UUID батлагдаагүй |
| Timu (469740319548682) | 2 | Canonical timu.mongolia, existing 7 ERP мөрт яг таарах нэргүй |

Эдгээр 13 зарыг ERP-д холбосон гэж тооцохгүй. Аюулгүй дараагийн алхам нь Page бүрийн яг ERP мөрийг тогтоох, эсвэл бодит шинэ registry мөр үүсгэх хүрээ/эрхийг тусад нь батлах. MOMO/Ebrand/MD мөрийг таамгаар ашиглаагүй.

Үндсэн файлууд: dist/boost-model.js, boost-service.js, boost-ui.js, boost.css; supabase/functions/boost-dashboard/; supabase/migrations/20261210081758_boost_dashboard_archives.sql. Энэ checkpoint-ийн tracked өөрчлөлт нь тайлангийн 3 файл. Token-ийн effective/data-access deadline 2027-03-11 16:12:33 Asia/Ulaanbaatar; forever гэж үзэхгүй. Архив ERP хэрэглэгч/байгууллага/Page/данс/зараар тусгаарлагдсан. Бодит Meta зар нийтлэх, зогсоох, устгах, төлбөр үүсгэх үйлдэл хийгээгүй; тусдаа зөвшөөрөл шаардлагатай хэвээр. AUTOBOOST болон Messenger-ийн ажиллагааг өөрчлөөгүй.
