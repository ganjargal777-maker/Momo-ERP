# Таван албын тайланг ашиглах

## Excel импорт

Тайлан → Бүтээгдэхүүн болон захиалга → одоогийн засах эрхтэй тайлан → **Excel импорт**. `.xlsx` файл сонгоод worksheet, толгой мөр, импортлох Нөөц/Өртөг, Борлуулалт эсвэл Барааны захиалга хэсэг, баганын тохиргоог шалгана. Урьдчилсан хүснэгт нь нийт мөр, алдаа, давхардал, нэгжийг харуулна. Нэмэх/сонгосон хүснэгтийг солихыг илэрхий сонгож, **Ноорогт оруулах** → тайлангийн **Хадгалах** дарна. Бусад хүснэгт, төлөвлөгөө болон архив хэвээр.

Импорт нь тухайн тайлангийн ноорогт өгөгдөл оруулна; глобал ERP product/inventory/order/finance мөрийг үүсгэх, солихгүй. Файлыг гадагш upload хийхгүй, браузерт ExcelJS-ээр уншина. 10 MiB файл, 50 MiB задлагдсан ZIP, хүснэгт тус бүр 2,000 мөр, хадгалах report data 2 MiB хязгаартай. Урт код, тэргүүлэх 0, огноо, cached formula result-ийг хадгална; formula/macros ажиллуулахгүй. Үнэ, өртөг, орлого нь ₮; CNY/USD гэж тодорхойлсон утгыг ханшгүйгээр ₮ болгож импортлохгүй. Popup дотроос хоосон Excel загвар татаж болно. Хуучин `.xls`-ийг Excel-ээр `.xlsx` болгон хадгална.

## Долоо хоног, төлөвлөгөө

Архив/rollover/шинэ хоосон тайлан үүсгэх өмнөх функцийг дахин хийгээгүй. Шинэ долоо хоногийн хугацаа эхлэхэд өмнөх тайлан архивт үлдэж, засах эрхтэй албанд одоогийн хоосон тайлан үүснэ. Одоогийн тайланг Долоо хоног → Одоогийн → Шинэчлэх, хуучныг Архив хэсгээс нээнэ.

Яг өмнөх долоо хоногийн хадгалсан эх тайлангаас хоосон `previous` утгуудыг автоматаар авна. key/нэгж/хамрах хүрээ таарсан үзүүлэлт, бүтээгдэхүүний салбар/бүс/сувгийн ижил борлуулалт, агуулахын өмнөх quantity/cost-г харьцуулна. Өмнө гараар оруулсан previous утгыг солихгүй. Эх тайлан байхгүй/дутуу бол — хэвээр. Хуучин тайланд бичилт хийхгүй; одоогийн тооцсон утгыг хэрэглэгч Хадгалах үед л хадгална. Харьцуулалт унших алдаа нь тайлан бөглөхийг хаахгүй.

Алба бүрийн completed/issues/next_plan болон actions(title,owner,due_date,status,note) урсгалыг хэвээр ашиглана. Удирдлагын эрхтэй нэгтгэсэн харагдац, PPT-д тухайн тайлангийн хариуцагч ба үр дүнгийн тайлбар орно; ажилтны directory/хувийн холбоо барих мэдээлэл нэмж нээгээгүй.

## Хурлын нэгдсэн PPT

Тайлангийн тооцоо/графикийн хэсэгт хугацаа сонгоод **Хурлын нэгдсэн PPT · 5 алба** дарна. Удирдлагын тайлан харах эрхийг серверээс шинээр шалгаж, Маркетинг → Цахим борлуулалт → Шууд борлуулалт → Санхүү → Бүтээгдэхүүн болон захиалгыг нэг файлд гаргана. Тайлангүй албыг «Бөглөгдөөгүй» гэж оруулна. Нэгтгэлийн төлөө өөр албын REST эрхийг нээгээгүй; зөвшөөрөгдсөн management RPC-ийн мөрүүдийг ашиглана.

12.14-ний эх PPT-ийн 16:9 (10×5.625), цайвар `ECE7D7`, хар `191919`, Unbounded нүүр/зааг, Comfortaa үндсэн бичвэр, хөх/улаан/шар акцент, нүүр/хөтөлбөр/01–05 бүлэг/дүгнэлтийн бүтцийг баримталсан. Native editable график, хүснэгт, бүтэн хуудасласан бүтээгдэхүүний мөр болон ажлын төлөвлөгөө орно. Фонтын binary embed хийгээгүй тул viewer дээр тухайн фонт байхгүй бол орлуулж болно. Эх PPT-ийн хувийн тоонууд, зураг, ажилтны нэрийг static код/asset/fixture-д хуулж оруулаагүй. [Загварын нарийвчилсан mapping](meeting-ppt-style.md).

## Өөрчлөлт, баталгаажуулалт

Нэмсэн: XLSX popup/parser/template, exact prior-week comparison helper, management data fetch + one-click meeting export, structured stock unit_cost/purchase code, 2,000-row/2-MiB limits. Одоогийн архив, rollover, Save/CAS, таван алба, эрхийн шатлал, төлөвлөгөө, тусдаа Excel/PDF/PPT экспортыг хадгалсан. Үндсэн файлууд: `dist/report-{excel-import,weekly-comparison,meeting-export}.js`, model/product-order/service/ui/statistics/index, curated build; `20261214112425_product_order_import_capacity.sql` ба rollback.

PASS: XLSX бодит браузерийн 1 урсгал (930/931 мөр, Save, preview, template, эрх), meeting PPT бодит браузерийн 1 урсгал (5 бүлэг, native XML/style, auth/org, outbound 0), previous-week + fresh management service 2/2, PostgreSQL17 импорт/архив/буцаалт 6/6, нөөцийн physical gate 3, build 41 файл. Зассан FAIL: эхний comparison fixture-ийн note default, импортын duplicate fixture, sandbox Edge profile. SKIPPED: бүтэн давтан suite, шинэ backup/full restore, production synthetic бичилт, AI/provider хүсэлт. Нотолгоог `docs/evidence/report-operations-production.json`-д нэгтгэнэ.

Production **PASS**: feature commit `dcd2c55`, upstream Admin/Director болон password recovery засваруудыг хадгалсан release `44fe7839891cb72f7d447aa247da01d2ce25caec` main-д push хийгдэж, Vercel success болсон. Migration production version `20261214114108`, source SHA `aa47f33e832a681cf8ff5d368984c8c2ece524587eb77dee93ac42425d6a5617`. Өмнөх 12 тайлан, 18 хуваарилалт, department metadata, role grants/user-role links, багийн хүрээ, ERP бизнесийн мөр болон has_permission өөрчлөгдөөгүй. Шинэ baseline хүснэгт болон өөрчилсөн private функцүүдэд хэрэглэгч шууд SELECT/EXECUTE хийх эрхгүй. Нийтлэгдсэн 42 файл PASS; 41 Git blob release-тэй таарсан. Нотолгоо: `docs/evidence/report-operations-production.json`, `report-operations-production-http.json`.

PPT нь бүрэн дэлгэрэнгүй мөрүүдийг хуудасладаг тул их хэмжээний импорт олон слайд гаргаж болно. Rollback нь өгөгдлийг устгахгүй боловч өмнөх багтаамж/талбарын дүрмээр том шинэ импортыг засах боломж хязгаарлагдаж болно; compatible code-г дахин нэвтрүүлнэ. AutoBoost, SAGE, Messenger Bot, OpenAI түлхүүр/төслүүд болон provider тохиргоонд хүрээгүй.
