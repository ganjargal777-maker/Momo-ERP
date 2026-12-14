# MOMO ERP · Тайлангийн эрх

Удирлагын болон Маркетингийн тайлангийн эрхийг **Тайлан → Тайлангийн эрх** хэсгээс ажилтан бүрээр тохируулна. Хоёр тайланд «Эрхгүй / Харах / Засах» сонгоод тухайн ажилтны «Хадгалах» товчийг дарна. Энэ хэсэг зөвхөн бүртгэлтэй эзэмшигчид харагдана; эзэмшигч өөрийн бүрэн эрхийг эндээс бууруулахгүй.

- **Эрхгүй:** тухайн тайлан харагдахгүй.
- **Харах:** одоогийн болон архивын тайланг уншина, слайд үзүүлнэ.
- **Засах:** оноосон тайлангийн одоогийн үеийн мэдээллийг бөглөж, засаж, хадгална. Архив засагдахгүй.
- Ажилтан шинэ эрхээ авахдаа хуудсаа шинэчилнэ. Сервер бүх хүсэлтэд тухайн үеийн эрхийг дахин шалгана.

Хоёр тайлангийн сонголт нэг гүйлгээгээр хадгалагдана. Өөр цонхноос эрх солигдсон бол хуучин сонголтоор дарж бичихгүй; «Одоогийн эрхийг унших» гэж шинэ төлөвтэй харьцуулна. Эрх хадгалах үед нээлттэй тайлангийн хадгалаагүй бичвэр хэвээр үлдэнэ.

Settings дэх байгууллагын хуучин статистикийн `reports.view` эрхийг **Нэгдсэн статистик** гэж ялгасан. Долоо хоног, сар, улирлын хоёр тайланд энэ дүрийн эрх давхар өгөх шаардлагагүй. Одоо байгаа далд хуучин grant-уудыг энгийн засвар болон бэлэн загвар сонголт хадгална; шинэ дүр, хуулбар луу үл үзэгдэх grant дамжихгүй.

## Өөрчлөлтийн хүрээ

- `dist/auth.js`, `navigation-policy.js`: серверийн `report_access_capabilities()` нотолгооноос зөвхөн `periodic_reports.*` клиент чадамж үүсгэнэ. Нийт байгууллагын аналитикийн `reports.view` эрх өргөжихгүй.
- `dist/report-model.js`, `report-service.js`, `report-ui.js`, `reports.css`: ажилтан бүрийн нэг хүснэгт, хоёр сонголт, хадгалалтын болон зөрчлийн төлөв.
- `dist/settings-permissions.js`: зөв тайлбар, тусдаа тайлангийн эрх олгох давхар алхмыг арилгасан.
- `supabase/migrations/20261211155116_unified_periodic_report_access.sql`: зөвхөн DDL, шинэ мөр/seed үүсгэхгүй. Хуучин хуваарилалт, тайлан, архивыг хадгална. Шинэ owner-only `report_set_access()` хоёр төрлийг атомикаар шинэчилнэ, expected төлөв зөрвөл `40001` буцаана.
- `supabase/functions/report-analysis/handler.mjs`: шинэ scoped proof ашиглана; алба, ажилтан, байгууллага, идэвхтэй session болон засах эрхийг шалгасаар байна.
- Холбогдох auth/navigation/model/service/UI/DB/Edge тестүүд, локал browser acceptance, production-ийн файл hash шалгагч шинэчлэгдсэн.

## Баталгаажуулалт

2026-12-14-нд production-д байрлуулж шалгасан. Нийт 547 PASS / 10 SKIPPED / 0 FAIL; тусдаа PostgreSQL15/17 дээр 24 PASS; локал бодит Auth/RLS/browser 14 PASS. Production-ийн 28 public файл (27 Git blob + runtime шалгалт) release `e4f8401`-тэй таарсан. Supabase migration remote `20261214052506`, Edge `report-analysis` v8 (`verify_jwt=true`). Одоо байгаа 5 хуваарилалт, 5 тайлангийн fingerprint өөрчлөгдөөгүй. Дэлгэрэнгүй: `docs/evidence/unified-report-access-release.json`. AI шинэ түлхүүрийн аюулгүй баталгаажуулалт хүлээгдэж байгаа; paid request болон billing өөрчлөлт 0.

- Браузер: тусдаа PostgreSQL15 + GoTrue + PostgREST + Chromium, provider mock. Production өгөгдөл, имэйл, OpenAI хүсэлт ашиглахгүй. View/Edit/revoke, role-less ажилтан, owner-only Settings, хуучин табын зөрчил, хадгалаагүй draft, слайд, архив, сарын/улирлын тайланг шалгана.
- PostgreSQL15 болон17: owner/other Admin, tenant тусгаарлалт, бодит session/expiry/revocation, atomic CAS/concurrency, шууд DML хориг, архив хадгалалт, хуучин аналитик өргөжихгүйг тусад нь шалгана.
- Нийт тест дэх DB opt-in skip-уудыг production PASS гэж тооцохгүй. Шинэ DB тестүүдийг тусдаа Docker орчинд ажиллуулсан үр дүнг тусад нь тайлагнана.
- Windows ACL тест sandbox дотор FAIL болсон; эзэмшигчийн эрхээр давтахад PASS. ACL хамгаалалт болон committed backup validator-ийг сулруулаагүй.
- Production-ийн шинэ төлөвийн 104 хүснэгт/9 schema-г нэг snapshot-оос нөөцөлж, тусдаа PostgreSQL17 дээр сэргээх болон буцаах gate шаардана. Нөөц, Auth мөр, credential Git-д орохгүй. Аюулгүй шинэ metadata: `unified-report-access-backup-preflight-20261214.json`. Өмнөх 102 хүснэгтийн proof нь 2026-12-11-ний түүхэн шалгалт.
- Production-ийн өмнөх/дараах тайлангийн fingerprint, owner proof болон аюулгүй байдлын advisor-ийг `unified-report-access-production.json`-д харьцуулна. HTTP/source hash шалгалт нь production бизнесийн хүсэлт эсвэл paid AI шалгалт биш.

## Буцаах ба AI

2026-12-14-нд main-ийн ажилтан устгах/сэргээх шинэчлэлтийг merge хийсэн. Frontend буцаах эх commit: `b53dd3ecc6b473383bc0dca2bfcc6f08b57b4092`. Зөвхөн энэ ажлын файлуудыг буцаана; зэрэг орсон unrelated main өөрчлөлтийг reset/force push хийхгүй. Өгөгдлийн сангийн өмнөх таван function/policy/ACL-ийг сэргээж, шинэ дөрвөн function-ийг dependency дарааллаар арилгах SQL-ийг хамгаалалттай private artifact болгон хадгалж, тусдаа сэргээсэн орчинд шалгана. Энэ нь тайлангийн мөр устгахгүй. Edge өмнөх source нь `report-analysis` v7 (эх bundle v5-тай ижил), `verify_jwt=true`; эх source hash-ийг evidence-д хадгална.

AI нь Personal байгууллагын тусдаа MOMO ERP төсөлд л холбогдоно. AutoboosT, sage, Messenger/Meta provider тохиргоо болон Render үйлчилгээнд өөрчлөлт хийхгүй. Түлхүүрийг аюулгүй picker болон local destination баталгаажуулалтаар үүсгэнэ. `REPORT_AI_MODEL` байхгүй үед paid автомат анализ идэвхжихгүй. Төлбөртэй API тест, credit авах болон billing өөрчлөлт хийхээс өмнө зогсоно.
