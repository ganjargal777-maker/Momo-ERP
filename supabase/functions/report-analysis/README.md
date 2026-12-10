# Хэлтсийн тайлангийн AI анализ

`report-analysis` нь хадгалсан долоо хоног, сар, улирлын **нэг хэлтсийн тайланг** дүгнэнэ. Browser зөвхөн `report_id`, `expected_version` илгээнэ; сервер хэмжүүр, ажлын тайлбарыг RLS-ээр дахин уншина. Анализыг эх тайлангийн `version`-той холбож хадгалдаг. Засвар хийвэл хуучин анализ шинэ өгөгдөлд хүчинтэй гэж харагдахгүй.

Серверийн одоо байгаа `OPENAI_API_KEY`-г ашиглана. Түлхүүрийг frontend runtime config, HTML, log, Git-д оруулахгүй. Шинэ түлхүүр үүсгээгүй, серверийн secret өөрчлөөгүй.

Серверт шаардлагатай тохиргоо:

- `OPENAI_API_KEY`: одоо байгаа OpenAI серверийн нууц түлхүүр.
- `REPORT_AI_MODEL`: Responses API, strict JSON schema дэмждэг зөвшөөрөгдсөн загварын нэр. Жишээ нь `gpt-6.2-astra`; зардлын шийдвэрийг өөрөө таахгүйн тулд default сонгодоггүй.
- Supabase-ийн серверийн `SUPABASE_URL`, publishable/anon key, service-role/secret key. Privileged key зөвхөн `report_claim_ai`, `report_store_ai`, `report_release_ai` RPC-д ашиглагдана.
- `REPORT_ALLOWED_ORIGINS`: шаардлагатай нэмэлт exact origin-уудыг таслалаар тусгаарлана. `https://erp.momoshop.mn` үндсэн allowlist-д байна. Local synthetic туршилтад `http://localhost:4173` зэрэг loopback origin-ийг ил тод нэмнэ. Wildcard, path, олон нийтэд нээлттэй plain HTTP origin зөвшөөрөхгүй.

Function-ийн platform JWT verification `true` хэвээр байна. Код нэмэлтээр `getUser`, идэвхтэй profile, tenant, `reports.manage` эсвэл `reports.view` + `reports.edit` + тухайн хэлтсийн засах assignment-ийг шалгана. Хадгалах RPC эрх, assignment, архив, хувилбарыг дахин шалгана.

Тухайн хувилбарын анализ бэлэн бол provider руу дахин хүсэлт илгээхгүй. Database дахь 90 секундийн token-той claim нь зэрэг ирсэн хүсэлтүүдийг хамгаална. Хугацаа дууссан эсвэл архивласан тайланд шинэ анализ хийхгүй. Хадгалалт, AI эсвэл тохиргооны алдаа нь үндсэн тайланг устгахгүй, зохиомол анализ үзүүлэхгүй. Тайлангийн зөвшөөрөгдсөн хэмжүүр ба тайлбар OpenAI API-д дамжина; ажилтны profile, owner талбар, өмнөх AI текст дамжуулахгүй. `store: false` ашиглана. Серверт зөвшөөрсөн 150 хэмжүүр, 100 ажил болон тайлбарын бүтэн текстийг авч, AI evidence нийт 200 КБ-аас хэтэрвэл текстийг чимээгүй таслахын оронд тодорхой алдаа буцаана.

Хариу: `{ report, cached, requestId }`. Анализын бүтэц: `summary`, `findings[]`, `risks[]`, `recommendations[]`, `missing_data[]`, Монгол хэлээр. Timeout, refusal, incomplete output, schema validation болон provider алдааг хэрэглэгчид аюулгүй тайлбарлаж буцаана.

Баталгаажуулалт: `node --test test/report-analysis.test.mjs` нь injected Auth/DB/provider-той synthetic unit tests. Эдгээр нь бодит OpenAI хүсэлт, байршуулсан Edge gateway, production эрх/RLS-ийн баталгаа биш. Энэ ажлаар production deploy, secret update, төлбөртэй API хүсэлт хийгээгүй.

API хэлбэрийн эх сурвалж: [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [Supabase Securing Edge Functions](https://supabase.com/docs/guides/functions/auth). Project-ийн pinned `supabase-js@2.112.3` болон одоогийн function factory хэв маягийг дагасан.
