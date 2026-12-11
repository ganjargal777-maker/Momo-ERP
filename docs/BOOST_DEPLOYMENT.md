# MOMO ERP — бүүстийн байршуулалт

2026-12-12. **Үндсэн Momoshop.mn Page LIVE PASS**: хэрэглэгчийн баталсан Facebook Page `111230446983932`-ийг existing ERP `Momoshop.mn` мөртэй (UUID prefix `2e655ee7`) холбож, [Бүүстийн хяналт](https://erp.momoshop.mn/#boost)-д **129 бодит зар / самбар 129 / архив 0** харуулсан. Root-ийн native Chrome дээрх эцсийн шинэ Meta уншилт мөн 129/0, хугацаа **2026-12-05–2026-12-11**; туршсан зарын **ACTIVE** төлөв өөрчлөгдөөгүй.

**Хороолол хадгалагдсан:** `390502957490832` Page-ийн 5 эх зар, самбар **4 / архив 1**. Өмнөх cleanup-ээс хойш үүссэн хувийн archive preference-ийг өөрчлөөгүй. Бусад дөрвөн Page-ийн **14 зар** ERP-д одоогоор холбоогүй; бүх 148 зарыг ERP-д харуулсан гэж тайлагнахгүй.

Хүрээ: зөвхөн MOMO ERP, өөрийн Meta апп/данс, одоогийн ERP эрх. Нууц credential болон бодит зарцуулалт/ярианы өртөг/үр дүн муутай зарын тоог public repository-д нийтлээгүй. [Хүрээний залруулга](evidence/boost-momo-scope-correction.json).

## Одоогийн холболт ба эрх

- Үндсэн Page mapping нь хэрэглэгчийн **explicit confirmation**-оор existing ERP мөр дээр идэвхжсэн. Хорооллын мөрийг солиогүй; exact server binding-ийг өмнөх Хороолол binding-тэй merge хийсэн.
- Одоогийн ERP JWT, `social_inbox.read`, Page-ийн `can_access_social_page(...,read)` шалгалтыг ашиглана. Шинэ Page grant нэмээгүй. Root-ийн fresh integrity check: **9 grant/ACL/RLS surface**, бусад **6 Page мөр** өөрчлөгдөөгүй.
- Team ZERO `act_322535540444762`; олон Page-тэй дансыг нэг Page гэж үзэхгүй. Binding нь `organizationId`, `pageId`, `externalPageId`, `adAccountId`, `tokenSecretName`, `expiryMode` гэсэн exact зургаан key-тэй; token зөвхөн серверт.
- MOMO Supabase `lxjkkqypiwnnrjmnpick`, `boost-dashboard` **v9 ACTIVE**, `verify_jwt=true`: root-ийн бие даасан `get_edge_function` readback-аар гурван module өмнөх source-той таарсан. Bundle SHA-256 `07dbc8afe9946b1c52e1142dc4ab50ab202d4d02cea2be310cd48abb99485333`. Root нэмэлт source redeploy хийгээгүй; metadata version өссөн шалтгааныг таамаглахгүй.
- Existing authoritative effective/data-access deadline: **2027-03-11 16:12:33 Asia/Ulaanbaatar** (`2027-03-11T08:12:33Z`). Forever эсвэл таамагласан 60 хоног гэж үзэхгүй. Authentication handoff хүлээгдээгүй.
- Main mapping apply/activation болон scoped backup/rollback receipts Git-ээс гадуур. Өөрийн main archive preference-ийг сэргээж cleanup хийсэн; schema, Meta зар, төлбөр өөрчлөөгүй.

## Үндсэн Page-ийн бодит браузерын acceptance — PASS

Эх сурвалж нь **root-ийн actual native Chrome**, existing authenticated ERP Admin session. Энэ баримтын editor UI болон production хүсэлт хийгээгүй. [Үндсэн Page-ийн нотолгоо](evidence/boost-live-main-browser-20261212.json).

| Шалгалт | Үр дүн |
| --- | --- |
| Page нэр, эх үүсвэр | Momoshop.mn; 129 бодит зар; 2026-12-05–2026-12-11 |
| Самбарт архивлах → сэргээх | 129/0 → 128/1 → 129/0; Meta төлөв өөрчлөгдөөгүй |
| Эх пост | Текст, Facebook холбоос харагдсан |
| Сайжруулах → Болих | Synthetic санал/төсөв/хугацааг өөрчлөөд Болих; дахин нээхэд эх санал буцсан. Эх төсөв unknown тул input хоосон; AX default0 нь бодит төсөв биш. Хугацаа7 нь draft default |
| Сайжруулах локал симуляци | Synthetic3USD/өдөр,2хоногийн trial үүссэн; Delete→Болих хадгалсан; баталсан Delete устгасан |
| Зогсоох локал симуляци | Эхний offscreen modal click record үүсгээгүй тул PASS гэж тооцоогүй. Screenshot+modal scroll-оор дахин ажиглаж баталсан оролдлого record үүсгэсэн, Delete-ээр устгасан |
| Үр дүн муутай шүүлт | Synthetic min5/max1 policy-оор шалтгаантай үр дүн гарсан; missing/APIerror-ийг муу гэж тооцоогүй. Бодит count/financial metrics нийтлээгүй |
| Эцсийн cleanup | Search болон туршилтын босго цэвэрлэсэн, main archive0, локал trial0 |
| Эцсийн fresh Meta refresh | Momoshop.mn129/0 дахин батлагдсан; туршсан зар ACTIVE хэвээр |

Missing болон nonzero хэмжүүр бодитоор ажиглагдсан. **Explicit0 болон APIerror бодитоор ажиглагдаагүй**; ялгалтыг локал synthetic127 targeted тестээр шалгасан. Тэдгээрийг live PASS гэж тайлагнахгүй.

## Шалгалт ба build

2026-12-12-ны тусгаарласан шалгалт, source commit `28fe222bfaff545dd22a0f86a0dda1752fa6b930`:

- Targeted **127 PASS /0FAIL /0SKIP**: `node --test --test-reporter=tap test/boost-model.test.mjs test/boost-service.test.mjs test/boost-meta-provider.test.mjs test/boost-backend.test.mjs test/boost-navigation.test.mjs`.
- Build **PASS**,28public file. Synthetic publishable key-тэй **isolated test build**; production-д deploy хийх artifact биш, original runtime/build өөрчлөөгүй.
- Production public Boost asset **4/4 HTTP200**, local source hash-тай таарсан; эрхгүй Edge POST **401**, OPTIONS **204**, ERP CORS origin зөв.
- Эхний `npm.ps1` launcher PowerShell execution policy-д хориглогдсон, build code ажиллаагүй. Installed Node/npm CLI-г шууд дуудаж retry **PASS**; policy/source өөрчлөөгүй. Үүнийг тестийн кодын FAIL гэж тооцохгүй.
- Receipt Git-ээс гадуур: `C:/Users/begii/.codex/releases/boost-readonly-verification-20261212-7a9ca943/verification-receipt.json`.

Root-ийн fresh `origin/main` нь `b53dd3ecc6b473383bc0dca2bfcc6f08b57b4092` (`Add reversible employee deletion with guarded Trash restore`) болж урагшилсан; бусад чатын зөвшөөрөгдсөн ажлыг хадгална. Дээрх127тест нь `28fe222…` source дээр, current public verification нь дөрвөн Boost asset-д хамаарна. `b53dd3…`-ийн бүх public asset эсвэл шинэ employee migration-ийг энэ checkpoint шалгасан гэж үзэхгүй. Өмнөх `160f9d2…`26file check нь түүхэн. Evidence editor merge/commit/push хийгээгүй.

Энэ checkpoint-д бүтээгдэхүүний code өөрчлөөгүй. Full regression-ийг давтан ажиллуулаагүй; өмнөх617тестийн615PASS/0FAIL/2SKIP нь түүхэн release regression. Production acceptance, synthetic test, public unauthenticated HTTP check-ийг тусад нь тэмдэглэсэн.

## Бусад Page-ийн холбоос

2026-12-11-ний бүрэн Graph inventory-д дансны148зар зургаан Page ID-д хуваагдсан. Main129 болон Хороолол5 идэвхтэй ERP binding-тэй. Үлдсэн дөрвийг existing ERP мөртэй таамгаар холбохгүй.

| Page ID | Зарын тоо | Таних/ERP mapping төлөв |
| --- | ---: | --- |
| `591372227389215` |9| Өмнө Meta me/accounts-аас MOMO SHOP 11-р хороолол нэр батлагдсан; exact ERP UUID mapping тодорхойгүй |
| `574979225690328` |2| Өмнө Meta me/accounts-аас Momy брэнд нэр батлагдсан; exact ERP UUID mapping тодорхойгүй |
| `519281584605540` |1| Root numeric Facebook URL-аар canonical `Hureltunegui` рүү шилжиж,19900хүргэлтүнэгүй нэр болон unique existing ERP UUID prefix505acfd7 таарсныг баталсан. Backup/activation preflight үргэлжилж байна; идэвхжсэн гэж тооцоогүй |
| `469740319548682` |2| Root numeric Facebook URL-аар canonical `timu.mongolia` рүү шилжиж, Manage Page/profile-ийн **Timu** нэрийг баталсан. Existing7ERP мөрт таарах нэргүй; шинэ мөр/grant үүсгээгүй,2зар unbound |

`actor_id` болон story prefix нь Page ID-г батална; creative-ийн нэр, санал, зарын дансны нэрийг canonical Page нэр гэж үзэхгүй. Үлдсэн дөрвөн Page-ийн нэр бүгд батлагдсан; 519 Page-ийн backup/activation preflight тусдаа үргэлжилж байна. MOMO11/Momy-г ambiguous MOMO/Ebrand/MD мөрөөр холбохгүй. Provider-ийн одоогийн allowlist-д `ads_volume` эсвэл дурын Graph query байхгүй. Нэр олохын тулд шинэ `pages_manage_ads`/бусад өргөн эрх хүсээгүй.

## Түүхэн release ба credential нотолгоо

- [2026-12-11 Хорооллын acceptance](evidence/boost-live-khoroolol-browser-20261211.json) нь түүхэн бөгөөд өөрчлөөгүй. Root-ийн өмнөх archive/restore cleanup5/0-ээс хойш шинэ INSERT үүссэн; fresh DB-backed4/1-ийг хадгалсан. Actor/шалтгааныг таамаглаагүй.
- 18оронтой ID service review13локалPASS: ID string хэвээр, awaitDELETE-ийн дараах scopedSELECT absence баталгаажуулдаг. ID precision/race defect олдоогүй; энэ review live call хийгээгүй.
- Анхны boost commit `358a751532fa8c26b87b4b134eced91d2b022bb3`, Vercel deployment `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`, GitHub deployment `8436212945`.21public file hash нь анхны нийтлэлтийн түүхэн шалгалт; дараах26file check нь тусдаа түүхэн checkpoint.
- [v4 source deployment](evidence/boost-provider-v4-deployment.json), [backup/restore](evidence/boost-production-backup.json). v8 metadata нь2026-12-11-ний түүхэн checkpoint; одоогийн independently readback metadata v9, source bundle хэвээр.
- Existing MOMO `MomoShop чат туслах1629471241698666` дээр зөвхөн `ads_read` consent ашигласан. Ердийн same-app server OAuth exchange PASS; credential, app болон өмнөх grant scope өөрчлөгдөөгүй. Debug `expires_at=0` explicit боловч finite data-access deadline дээрх огноо; exchange response-ийн missing `expires_in`-ийг0гэж үзээгүй. Түүхэн UI password prompt цуцлагдсан; authentication checkpoint тойроогүй.
- [Readiness](evidence/boost-momo-meta-readiness.json)-ийн `historicalCheckpoints.2026-12-11` дотор main mapping-pending болон v8 гэсэн хуучин төлөвийг **түүхэн** гэж хадгалсан. Одоогийн main mapping хэрэглэгчээр батлагдсан, идэвхтэй, live accepted.

Үндсэн файлууд: `dist/boost-model.js`, `boost-service.js`, `boost-ui.js`, `boost.css`; `supabase/functions/boost-dashboard/`; `supabase/migrations/20261210081758_boost_dashboard_archives.sql`. Архив нь ERP хэрэглэгч/байгууллага/Page/данс/зараар тусгаарлагдсан preference бөгөөд Meta төлөв өөрчилдөггүй. Сайжруулах/Зогсоох нь локал симуляци хэвээр. Бодит зар нийтлэх/зогсоох/устгах, төлбөр үүсгэхэд тусдаа зөвшөөрөл шаардлагатай.
