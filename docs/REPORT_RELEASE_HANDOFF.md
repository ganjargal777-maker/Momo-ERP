# Тайлангийн хөгжүүлэлтийг хаах, дараагийн шатны холболт

Эзэмшигчийн 2026-12-15-ны заавар: тайлангийн хөгжүүлэлтийг одоогоор дууссан гэж үзнэ. Шаардлагагүй шинэ функц, дахин эхнээс нь хөгжүүлэх ажил, давтан аудит/тест хийхгүй. Бодит хэрэглээнд гарсан алдааг шаардлагатай үед засна.

Хадгалах суурь: report feature `93637edd6fc70056c35e68f9ab326c43e5565be7`, production asset `09b215eee2635961244c1703c8965b1f80d9cba2`, эцсийн validator/evidence `ad2b5e388a4e23a682743ccb6892210bcbe5be65`. Нотолгоо: [report-flexible-comparison-release.json](evidence/report-flexible-comparison-release.json), [production HTTP PASS](evidence/report-flexible-comparison-http.json). Өмнөх тайлан, өгөгдөл, эрхийн хуваарилалт, ажлын төлөвлөгөө, хадгалсан target утга хэвээр. Энэ handoff production код, schema, тохиргоог өөрчлөхгүй.

## Дараагийн ажлыг эхлүүлэх нөхцөл

Messenger Chatbot бодитоор ажиллаж эхэлснийг баталгаажуулсны дараа Дугаар, Захиалга, Орон нутаг, Dashboard-ийг өмнөх шаардлагаар гүйцээж, тайлантай бодит өгөгдлөөр холбоно. Одоо энэ нөхцөл биелсэн гэж зарлахгүй, модулийн navigation хаалтыг шинээр нээхгүй.

Бодит хэрэглээний incoming event → серверийн хадгалалт/outbox → remote message ID → хэрэглэгчид нэг харагдах хариу гэсэн холбоосыг ашиглана. Демо, mock, dry-run, дан HTTP 200/health-ийг ажилласан нотолгоо гэж үзэхгүй. Давхар event захиалга/хариуг давхар үүсгэхгүй, одоогийн эрхийн хүрээг мөрдөх шаардлага хэвээр. Зөвхөн нотолгоо бүрдүүлэхийн тулд зөвшөөрөлгүй бодит хүнд мессеж явуулахгүй. Одоо байгаа заавар: [Phase 6C hosted acceptance](MOMO_PHASE6C_HOSTED_ACCEPTANCE.md).

| Модуль | Байгаа хэрэгжүүлэлт | Дараагийн шатанд үргэлжлүүлэх эх |
| --- | --- | --- |
| Дугаар | `#leads` navigation-аар хаалттай; create/update/call/convert код байгаа | `dist/core-service.js`, `dist/core-ui.js`, `core_create_leads`, `core_update_lead`, `leads`, `call_logs` |
| Захиалга | `#orders` эрхээр нээлттэй; нөөц, захиалга, хүргэлтийн атомик урсгал байгаа | `core_create_order`, `core_update_order`, `orders`, `order_items`, `deliveries`; шинэ системээр солихгүй |
| Орон нутаг | Тусдаа бүрэн модуль хараахан байхгүй; тайлангийн `ocloo/west/east/other` нь гар ангилал | Баталгаатай бүс/чиглэлийн ID, захиалга/хүргэлтийн холбоос бүрдүүлнэ. Хаягаас бүс таахгүй; үл мэдэгдэхийг 0 гэж нөхөхгүй |
| Dashboard | `#dashboard` navigation-аар хаалттай; бодит нэгтгэл байгаа | `core_dashboard_summary`, `dist/core-ui.js`; demo мөр хасах, дутуу мэдээллийг ялгах логикийг хадгална |

Тайлангийн одоогийн `report_data_summary` болон `20261215055805_flexible_report_scope_filters.sql`-ийн огноо/алба/салбар/баг/ажилтны хүрээтэй тооцоог дахин ашиглана. Шинээр lead/order эх үүсвэр нэмэхэд actor/organization/page/source event ID, бодит огноо, идемпотент холбоосыг серверээс тогтооно. Албадын давхардсан орлогыг нийлүүлэхгүй. Захиалга нь төлбөр орсны нотолгоо биш.

## Messenger AI-ийн серверийн холболтыг дахин ашиглах гэрээ

Одоо байгаа MOMO Agent сервер `AGENT_AI_GATEWAY_URL`, `AGENT_AI_GATEWAY_TOKEN`-оор HTTPS `/internal/ai` gateway ашиглах боломжтой. `GET /status` нь бэлэн байдлыг, `POST /draft` нь чатны `{text, needsReview}` хариуг өгдөг. Direct хувилбар нь зөвхөн серверийн `OPENAI_API_KEY`, `AGENT_AI_MODEL`-ийг ашиглана. Эдгээр нь кодоос тогтоосон нэр; бодит нууц утгыг энэ ажлаар уншаагүй, хуулж аваагүй.

Тайлангийн `report-comparison-analysis` нь тусдаа caller JWT/session/RBAC шалгалт, хоёр хугацааны серверийн шинэ эх, харагдаж буй дүнгийн fingerprint, нэгтгэсэн evidence-ээ бэлэн агуулж байгаа. Direct provider-ийн одоогийн нэр нь `OPENAI_API_KEY`, `REPORT_AI_MODEL`. Messenger-ийн OpenAI холболт зөвхөн Render/gateway дээр байвал түлхүүрийг браузер эсвэл тайлангийн frontend рүү хуулж болохгүй.

Дараагийн холболтын гэрээ:

- Ижил MOMO AI сервер/provider connection ашиглана; тайланд зориулж шинэ төлбөртэй үйлчилгээ эсвэл OpenAI төсөл/түлхүүр үүсгэх шаардлага гэж үзэхгүй.
- Gateway-д тусдаа `purpose: report_analysis` хүсэлт/хариуг нэмэх эсвэл ижил утгатай тусгай report endpoint тохирно. Энэ нь **бэлтгэсэн гэрээ**; одоогийн `/draft` тайланг дэмждэг гэж үзэхгүй, тийш тайлан илгээхгүй.
- Хүсэлтийн `organizationId`-г серверийн баталгаажуулсан хэрэглэгчээс тогтооно; frontend-ийн organization/actor мэдээллийг эрхийн нотолгоо болгохгүй. Gateway token нь зөвхөн серверт, MOMO байгууллага болон зөвшөөрөгдсөн purpose-ийн хүрээнд байна.
- Provider evidence-д хоёр хугацааны стандарт үзүүлэлт, нэгж, бодит дүн/өөрчлөлт болон шүүлтүүр хэрэглэсэн эсэхийг дамжуулна. Ажилтны нэр/ID, багийн ID, харилцагчийн холбоо барих мэдээлэл, raw message, чөлөөт тэмдэглэл, secret дамжуулахгүй.
- Хариу нь strict JSON `{summary, findings, recommendations, limitations}`. `mode: ai`-г зөвхөн бодит model хариу амжилттай, шинэ эрх/өгөгдлийн шалгалт таарсны дараа сервер тогтооно. `/draft`-ийн plain text-ийг энэ schema гэж жүжиглэхгүй.
- Timeout, output token хязгаар, rate limit, `store:false`, шалтгаан зохиохгүй заавар болон сайтад харагдах snapshot/export parity хэвээр. Provider/gateway боломжгүй үед одоогийн төлбөргүй evidence дүгнэлт, үндсэн тайлан ажиллана.

Одоогийн production `providerReleaseApproved:false` хаалтыг энэ handoff нээхгүй. Байгаа холболтыг ашиглах боломж нь төлбөрийн зөвшөөрөл гэсэн үг биш. Нэмэлт төлбөртэй үйлчилгээ, plan/credit худалдан авалт, billing өөрчлөлтийг зөвшөөрөлгүй хийхгүй; өмнөх төлбөрийн хязгаарыг мөрдөнө.

## Энэ удаагийн хамрах хүрээ

Зөвхөн handoff/connection contract хадгалсан. Runtime код, өгөгдөл, эрх, OpenAI key/project, Messenger runtime, AutoBoost болон SAGE-д өөрчлөлт хийгээгүй. Тест, production deploy, AI provider дуудлага SKIPPED — ажиллагааны код өөрчлөгдөөгүй тул давтаагүй. Дараагийн нөхцөл баталгаажих хүртэл дээрх модулийн хөгжүүлэлт эхлээгүй; автомат мониторинг эхлүүлсэн гэж зарлахгүй.
