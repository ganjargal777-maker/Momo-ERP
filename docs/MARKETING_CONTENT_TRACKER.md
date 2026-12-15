# Маркетинг · Контентын бүртгэл

MOMO ERP-ийн #marketing цэс. ZIP аппын контентын ажлыг ERP каталог болон хүчинтэй ажилтны нэвтрэлттэй холбоно. Хуучин inventory reset/seed, үнэ/үлдэгдэл тараах код болон Sites identity-г ашиглахгүй.

## Ашиглах боломжууд

- Ажилтан бүтээгдэхүүн бүрээр өөрийн контентын ажил, төлөв, хугацаа, Page, постны текст, бичлэг/хоолой/бүүст/дахин нийтлэх огноог хадгална.
- Хоёр ажилтан нэг бүтээгдэхүүн дээр тусдаа бүртгэлтэй. Өөр ажилтны бүртгэлийг энгийн ажилтан засахгүй.
- Менежер/албаны ахлах ERP-д тогтоосон харьяа ажилтнуудын гүйцэтгэл, бүртгэлийг уншина. Explicit employee list болон upstream эрхийн хязгаар үйлчилнэ.
- Захирал байгууллагын нийт гүйцэтгэл, ажилтан тус бүрийн дүнг харна. Бусдын ажлыг засах тусгай боломж зөвхөн үндсэн Admin-д байна.
- Дуусгалтын огноо/хэрэглэгчийг сервер тогтооно. Дахин нээсэн ажлын өмнөх дуусгалтын үйл явдал хувийн audit-д үлдэнэ.
- Хайлт, ангилал, ажлын төлөв, өдөр/долоо хоног/сар/хугацааны дүн, ажилтнаар CSV экспорттой.
- Контентын зургаан үзүүлэлт маркетингийн автомат тайлан болон удирдлагын маркетингийн бүрэлдэхүүнд харагдана; хоёр хугацааны харьцуулалт, одоогийн export pipeline-д орно. Гараар хадгалсан тайланг дарж бичихгүй.

Контентод салбар/багийн баталгаатай холбоос байхгүй тул эдгээр тайлангийн шүүлтэд контентын нийт дүнг оруулахгүй, тайлбар харуулна. Ажилтны шүүлт дэмжигдэнэ. Видео/хоолой/бүүст/дахин нийтлэл нь хамгийн сүүлд хадгалсан огноогоор тоологдоно; дуусгасан/шинэчилсэн бүртгэл нь серверийн audit-аас хугацаагаар тоологдоно. Meta руу нийтлэх/зар удирдах үйлдэл байхгүй. Хуучин D1 live контент архивт байгаагүй, түүхэн контент импортлоогүй.

## Эрх ба хадгалалт

marketing.read нь цэс/хүрээний дүн харах, marketing.manage нь өөрийн контент засах эрх. Модуль сервер дээр own/team/organization хүрээг тогтооно; ерөнхий RBAC-ийн organization утгаар ажилтны хүрээг тэлэхгүй.

Migration шинэ Маркетинг · Контентын ажилтан дүр үүсгээд одоогийн идэвхтэй, ERP-ийн дотоод Маркетинг хэлтсийн ажилтнуудад нэмэлтээр холбоно. Өмнөх дүрүүдийг хадгална. Найдвартай system manager/head/director дүрд хяналтын read эрх, core Admin-д read/manage эрх олгоно. Шинэ маркетингийн ажилтанд цаашид Тохиргоо → Хандах эрх хэсгээс контентын дүрийг олгоно. Гаднын Meta reviewer болон борлуулалтын энгийн ажилтанд контент засах эрх нийтээр өгөхгүй.

Production-ийн өөрчлөлтгүй агрегат шалгалтаар маркетингийн менежерийн одоогийн canonical харьяалал өөрөөс нь бусад 4 маркетингийн ажилтныг хамарч байгааг баталсан. Борлуулалтын ахлах болон өөр хэлтсийн менежер маркетингийн эдгээр ажилтныг харахгүй; одоогийн hierarchy/delegation-г өөрчлөөгүй.

Хувийн momo_marketing_private.content/audit хүснэгтүүд RLS-тэй, хүснэгтэд шууд API эрхгүй. Нэвтрэлтийг live session-оор шалгасан RPC-үүд л уншиж/хадгална. Үнэ, өртөг, агуулах, захиалга, санхүүг өөрчлөхгүй. Хувилбарын зөрчил 40001 өгч нээлттэй нооргийг хадгална.

## Release файлууд ба шалгалт

Production main суурь: 43cc665774c03c14d7c0ca677719a79a7c8efbdd (Dashboard, Leads, Messenger AI, order recovery болон урилгын шинэ хүрээг хадгалсан). Тусдаа checkout: codex/marketing-content-20261215. Тайлан, invitation, Messenger AI зэрэг өмнөх main өөрчлөлтүүдийг хадгалсан.

Шинэ dist/marketing-{model,service,ui,report}.js, marketing.css; index/navigation/settings permission label/build allowlist; migration+rollback 20261215063954_marketing_content_tracker_scoped.sql; маркетингийн зорилтот тест/хөтөч/backup gate.

PASS: өөрчлөгдсөн model/service 17 тест; хүрээ/тайлангийн холбоос 5 тест + одоогийн flexible-report service 1 тест; navigation 2; тусгаарласан локал PostgreSQL17 DB 10; шинэ browser acceptance 6; curated synthetic-loopback build 54 public файл. Өмнөх өргөн regression-ийг давтаагүй. Browser evidence нь synthetic RPC; production нэвтэрсэн ажилтны acceptance гэж тооцоогүй.

## Нэвтрүүлэлт

Migration болон frontend-ийг хамтад нь гаргана. Өмнө нь: шинэ read-only canonical backup; хамгаалалттай owner-only байрлал; network:none локал restore; яг энэ SQL/rollback хэштэй шалгалт; production дүр/эрхийн бүтцийн нийцэл; immutable frontend rollback snapshot. Production дээр restore хийхгүй. Rollback нь контент/audit/дүрийн түүхийг хадгалж feature RPC болон анх олгосон эрхүүдийг идэвхгүй болгоно.

Эзэмшигчийн шинэ зөвшөөрлөөр Supabase provider-ийн 7 COMPLETED physical backup-ийг metadata-аар баталсан. Full provider backup-ийг татаж эсвэл production restore ажиллуулаагүй. Шинэ локал backup нь app schema ба хамгийн бага RBAC projection; Windows DPAPI CurrentUser шифрлэлт, owner-only ACL, decrypt roundtrip баталгаажсан. Auth schema/мөр, session, токен, password hash, бодит нэр/имэйл/утас болон бизнесийн мөр экспортлоогүй. Хамгийн бага локал restore/яг migration+rollback gate дууссаны дараа production-д хэрэглэнэ.

Messenger Bot, AutoBoost, SAGE, Meta тохиргоо, бусад тусдаа репог өөрчлөхгүй. Үндсэн dirty checkout-ийн social өөрчлөлтүүдийг тусдаа checkout руу хуулж эсвэл дарж бичээгүй.

## Каталоггүй контент бүртгэх

Production ERP каталог хоосон байсан тул Контент бүртгэх товчоор ажилтан гарчиг/тэмдэглэгээтэй өөрийн контентын ажил үүсгэнэ. Энэ нь хувийн маркетингийн бүртгэл; public.products, үнэ, нөөц үүсгэхгүй. Нэг request_id-тай давтан/зэрэг хүсэлт нэг бүртгэлд буцна. Өөрийн текст, огноо, төлөвөө засна; удирдлагын хяналт, тайланд мөн тоологдоно.

Нэмэлт зорилтот баталгаажуулалт: standalone create/service 1 PASS, хоосон каталогоос create/edit/status browser 1 PASS (өмнөх 6 browser шалгалтыг давтаагүй), шинэ SQL PG17 gate 11 PASS. Public frontend backup 51 файл яг одоогийн production Git blob/runtime-тай таарч, DPAPI шифрлэсэн нөөцөөс loopback restore PASS; plaintext backup файл 0.

## Production нэвтрүүлэлт · PASS

2026-12-15T07:39:34Z-д marketing_content_tracker_scoped migration production-д хэрэглэгдсэн (remote version20261215073934; reviewed source063954, SHA33e36774deba9b7c453b9733fefd43eb99e8eebd12e3748b433b7ad996357d4e). Код commit7e4eb225302c967cc7e976c47dcb1e3e323f4ad3 branch/main-д normal push хийгдсэн. GitHub Production deployment8560486900 SUCCESS; online https://erp.momoshop.mn/#marketing.

Production: marketing5 ажилтан read/manage, шинэrole1, grants7, assignments5; externalreviewer болон ordinarysales нэмэлтmanage0.5 public RPC нь authenticated-only,5private table RLS/API direct accessгүй. Өмнөх19хүснэгтийн мөр/count/SHA256 fingerprint PASS. Critical security issues0.

Онлайн56 public asset/logo нь reviewed codecommit-той ягтаарсан; runtime Momo ERP-тэй зөвхолбогдсон, productsexport404. Anonymous context/list RPC401/42501 PASS. Production provider restore хийгээгүй; local restore нь minimal7RBACprojection + app schema + syntheticAuthstubs ашигласан. Нэвтэрсэн бодит ажилтны өмнөөс үйлдвэрлэлийн контент үүсгэж/засаж туршаагүй; үүсгэх/хадгалах/төлөв солих урсгал localPG17/browser дээр PASS, deployedSQL/эрх/staticcode productionд баталгаажсан.

Ашиглах: ERP хуудсаа шинэчлээд Маркетинг → Контентын бүртгэл → Контент бүртгэх. Таван одоогийн маркетингийн ажилтанд өөрийн бүртгэл засах эрх идэвхтэй. Менежер/ахлахын харьяаллын хязгаар хадгалагдсан; захирлын байгууллагын дүнгийн боломж нэвтэрсэн (одоогоор director дүртэй идэвхтэй ажилтан0). Messenger Bot, AutoBoost, SAGE болон бусад модуль/бизнесийн өгөгдөлд өөрчлөлт хийгээгүй.

Нотолгоо: docs/evidence/marketing-production-release.json, marketing-production-ui.json, marketing-release-backup.json, marketing-release-restore.json, marketing-production-ui-backup.json.
