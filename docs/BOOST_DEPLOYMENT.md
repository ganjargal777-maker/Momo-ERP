# MOMO ERP — бүүстийн байршуулалт

2026-12-11. **Хороолол Page LIVE PASS**: existing эрхтэй Page `390502957490832`-ийн **нийт 5 бодит зар**, одоогийн production [Бүүстийн хяналт](https://erp.momoshop.mn/#boost)-д **самбар 4 / архив 1**. Бүх Meta төлөв **PAUSED**; тухайн хугацааны metrics **MISSING**, бодит 0 болгон харуулаагүй. Одоогийн 4/1 нь fresh DB-тэй таарсан, root-ийн өмнөх cleanup-ээс хойш үүссэн шинэ archive preference-ийг хэвээр хадгалсан зөв төлөв; 5/0 гэж мэдээлэхгүй.

**Хязгаар:** үндсэн MOMO Shop Page `111230446983932`-ийн **129 зарын ERP mapping хэрэглэгчийн тодруулга хүлээж байна**. 148 зарыг бүгдийг ERP-д харуулсан гэж тооцохгүй. **Ердийн same-app server OAuth long-lived exchange PASS**; authoritative effective/data-access deadline **2027-03-11 16:12:33 (Asia/Ulaanbaatar)**. Энэ нь forever эсвэл таамагласан 60 хоног гэсэн үг биш. Өмнөх 2026-12-11 18:00 expiry нь солигдсон богино token-ийн түүхэн утга.

Хүрээ: зөвхөн MOMO ERP, өөрийн Meta апп/данс ба одоогийн ERP эрх. [Хүрээний залруулга](evidence/boost-momo-scope-correction.json).

## Үндсэн файлууд

- `dist/boost-model.js`, `boost-service.js`, `boost-ui.js`, `boost.css`: зарын хяналт, Page нэр, хэмжүүрийн ялгалт, шүүлтийн шалтгаан, хувийн архив, цонхны Болих болон локал симуляци.
- `supabase/functions/boost-dashboard/`: одоогийн ERP JWT/эрх, яг тохирох Page–дансны серверийн binding, Meta-ийн зөвхөн унших хүсэлт, token-ийн authoritative expiry шалгалт.
- `supabase/migrations/20261210081758_boost_dashboard_archives.sql`: хэрэглэгч/байгууллага/Page/данс/зараар тусгаарласан архивын RLS.
- Энэ тайлан, `evidence/boost-momo-meta-readiness.json`, `evidence/boost-live-khoroolol-browser-20261211.json`: байршуулалт, бодит браузер болон үлдсэн mapping-ийн нотолгоо. Энэ checkpoint-д бүтээгдэхүүний source өөрчлөөгүй; серверийн холболтыг идэвхжүүлсэн.

## Production төлөв

- MOMO Supabase `lxjkkqypiwnnrjmnpick`, `boost-dashboard` **metadata v8 ACTIVE**, `verify_jwt=true`; source нь өмнөх v4 code rollout-тай яг ижил, гурван module readback таарсан. Нэмэлт code source redeploy хийгээгүй; version өссөн шалтгааныг бие даан батлаагүй. Token replacement-ийн дараах бие даасан backend audit **v8 ACTIVE**, JWT true, ижил source hash болон 20 secret нэр хэвээр гэдгийг баталсан. Version 7 нь credential refresh-ээс өмнөх түүхэн шалгалт; version өссөн шалтгааныг таамаглахгүй. Token replacement-ийн дараах UI reload 4/1 нь fresh DB-тэй таарч PASS; дараа үүссэн preference-ийг өөрчлөөгүй. Bundle SHA-256: `07dbc8afe9946b1c52e1142dc4ab50ab202d4d02cea2be310cd48abb99485333`.
- Team ZERO `act_322535540444762`, USD, Asia/Shanghai. Existing Хороолол ERP Page ID prefix `a2aadc9f`, organization prefix `6c8`; registry-г fresh шалгахад active, өөрчлөгдөөгүй. Одоо байгаа эрхтэй админ session ашигласан, grant нэмээгүй.
- Шинэ **`BOOST_META_BINDINGS_JSON`** secret зөвхөн энэ existing Хороолол Page-д зориулсан exact 6 key binding: `organizationId`, `pageId`, `externalPageId`, `adAccountId`, `tokenSecretName`, `expiryMode`. External ID `390502957490832`, token reference `BOOST_META_ACCESS_TOKEN_MOMO`, expiry mode `meta`. Өмнөх binding overwrite хийгээгүй.
- Token болон `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION`, binding — нийт **5 шинэ server secret**, names-only жагсаалтад нийт **20 нэр**. Secret утга баримт, лог, Git-д ороогүй. Binding receipt Git-ээс гадуур `momo-boost-khoroolol-binding-activation-20261211.json`.
- Root-ийн өмнөх own test нь archive INSERT 1 + restore DELETE 1, тухайн үеийн cleanup baseline 0. Одоогийн scoped preference **1** нь cleanup-ээс хойш шинээр INSERT хийгдсэн; root үүнийг restore/undo хийгээгүй, actor/шалтгааныг таамаглаагүй. Бүх **7 Page мөрийн whole-row MD5**, **9 grant/ACL/RLS surface** өөрчлөгдөөгүй. Token/app keys/binding/credential refresh гэсэн **4 secret-set operation**, нийт 20 secret нэрд шинэ 5 бүгд байна. Page registry/grant өөрчлөлт **0**, Meta ad write **0**, төлбөр **0**.

## Бодит браузерын acceptance — PASS, дараа үүссэн preference хадгалагдсан

Root **native UI дээр гараар** production session-оор шалгасан; agent-ийн автомат браузер тест гэж мэдээлэхгүй. Доорх own CRUD sequence нь өмнөх тестийн 5/0 cleanup-ийг баталсан. Дараах token replacement reload **4/1** нь fresh DB-тэй таарч PASS: scoped row `120242979637370682`-ийн `created_at=2026-12-11T09:00:47.684031Z` буюу **17:00:47.684031 local**, root-ийн **16:47** cleanup-ээс хойш. DB-г **09:11:26 UTC / 17:11:26 local**-д шалгахад 1 мөр байсан. Actor/шалтгаан батлагдаагүй, хувийн hash хадгалаагүй; шинэ preference-ийг root өөрчлөхгүй. [Дэлгэрэнгүй нотолгоо](evidence/boost-live-khoroolol-browser-20261211.json).

| Шалгалт | Бодит үр дүн |
| --- | --- |
| Эх үүсвэр | 2026-12-04–2026-12-10; Хороолол Page-ийн 5 бодит зар; бүгд PAUSED, metrics MISSING |
| Самбарт архивлах | `120242979637370682` → самбар 4 / архив 1 |
| Full reload | 4 / 1 хэвээр; archive preference persistence PASS |
| Архиваас сэргээх | Архивын row-д Page `390502957490832`, PAUSED, Restore; сэргээсний дараа 5 / 0 |
| Сайжруулах → Болих | Эх пост/текст/холбоос харагдсан; эх төсөв/хугацаа тодорхойгүй гэж тэмдэглэсэн. Санал/17 USD/3 хоног оруулаад Болих, дахин нээхэд эх санал болон draft defaults 0/7 буцсан; хадгалаагүй. 0/7-г бодит эх төсөв/хугацаа гэж үзэхгүй |
| Локал симуляци | Boost 3 USD/2 хоног + Stop → зөвхөн own local trial 2; Meta-д өөрчлөлтгүй |
| Туршилт устгах | Delete → Болих нь 2 хэвээр; Stop устгах → 1, Boost устгах → 0, жагсаалт хоосон |
| Өмнөх own test-ийн full reload | 5 бодит Хороолол зар, бүгд PAUSED, архив 0; тухайн үеийн cleanup PASS |
| Одоогийн post-token reload + DB | Нийт5, самбар4/архив1; бүгд PAUSED. Дараа үүссэн INSERT мөрийг хадгалсан; PASS |

Service-ийн read-only review, 18 оронтой ID-ийн **13 локал тест PASS**: DELETE-г await хийж дараах fresh SELECT absence-ийг баталдаг; archive cache байхгүй, RLS UPDATE байхгүй, row-г зөвхөн шинэ INSERT дахин үүсгэнэ. ID precision/race bug олдоогүй, code өөрчлөөгүй, review agent live call хийгээгүй.

## Зарын Page inventory ба үлдсэн mapping

Root raw Graph UI-ийн **2 page-ийг бүрэн** шалгаж, Team ZERO-ийн **148 зарын** creative Page inventory-г тоолсон:

| Creative Page ID | Зар |
| --- | ---: |
| `111230446983932` | 129 |
| `591372227389215` | 9 |
| `390502957490832` | 5 |
| `574979225690328` | 2 |
| `519281584605540` | 1 |
| `469740319548682` | 2 |

Хорооллын бүх 5 зарын actor болон effective-story prefix `390502957490832`-тай таарсан. Зарын данс нэг Page-тэй гэсэн таамаг хэрэглэхгүй. Үндсэн `111230446983932` нь Facebook дээр `momoshop.mn` → MOMO Shop verified гэж харагдсан; existing **Momoshop.mn** ERP мөрийн ID prefix `2e655ee7…`, external ID `null`. Энэ тусдаа mapping хэрэглэгчийн тодруулга хүлээж байна; Хороолол мөрийг солихгүй. Төлөвлөгөө Git-ээс гадуур; локал **17 PASS**, scoped-backup **11 PASS** нь бэлтгэлийн шалгалт, production mapping mutation биш.

## Credential ба sample үзүүлэлт

Existing MOMO app **MomoShop чат туслах `1629471241698666`** дээр analytics use case `MARKETING_API_ADS_ANALYTICS` нэмсэн; Messenger/Published хэвээр. Facebook Login for Business config **MOMO ERP Boost Readonly `1133807382812445`**, General/User/no products, шинээр зөвхөн `ads_read`; explicit consent хадгалагдсан. Default `ads_management`/`business_management`-тай token request хийгээгүй.

Албан debugger шинэ credential-ийг **valid USER**, яг ижил MOMO app `1629471241698666`/ижил Meta user, `ads_read` болон өмнөх дөрвөн grant буюу нийт **5 scope өөрчлөгдөөгүй** гэж баталсан. Team ZERO account GET дахин PASS. Албан `GET fb_exchange_token` урсгал existing same-app secret + valid short USER token-оор амжилттай; API reauthentication checkpoint алдаа гараагүй. Хуучин UI password prompt-ийг тойроогүй, шаардлагыг нь биелүүлээгүй; prompt түүхэн байдлаар цуцлагдсан, manual handoff хүлээгдээгүй.

Exchange response нь `access_token`, `token_type=BEARER` агуулсан ч **`expires_in` байгаагүй: unknown, 0 гэж тооцохгүй**. Authoritative `debug_token` нь **`expires_at=0`-ийг explicit**, `data_access_expires_at=1804752753` гэж өгсөн. Иймээс effective deadline **2027-03-11 16:12:33 (Asia/Ulaanbaatar)** (`2027-03-11T08:12:33Z`); forever/60 days гэж дүгнэхгүй. Өмнөх `1796983200` expiry нь short token-ийн түүхэн утга.

Шинэ credential зөвхөн existing **`BOOST_META_ACCESS_TOKEN_MOMO`** key-г сольсон; metadata SHA болон concurrency guard шалгасан, **20 нэр бүгд хэвээр**, шинэ key 0, бусад credential солигдоогүй. Нууц утга model/log/file-д ороогүй; crypto synthetic **4 PASS**. Эхний хоёр оролдлого server credential солихоос өмнө зогссон; authoritative debug expiry-гаар баталсан гурав дахь оролдлого амжилттай. Metadata receipt Git-ээс гадуур `C:/Users/begii/.codex/releases/momo-boost-long-lived-exchange-20261211.json`. Explorer-ээс сэргээсэн valid short token нь өмнөх server token-той ижил байгаагүй; яг ижил Meta апп, хэрэглэгч, эрх болон хуучин server hash өөрчлөгдөөгүйг баталсны дараа зөвхөн MOMO secret-ийг шинэчилсэн.

Raw API sample-ийн зарцуулалт, messaging-conversation action болон нэг ярианы өртгийг Meta-тай тулгасан; бодит business metric утгуудыг owner-only evidence-д хадгалсан. Public repository-д тэдгээрийг давтан нийтлэхгүй. Account ads_read, exact Хороолол creative болон ERP эрхийг тусад нь баталсан.

## Deployment ба өмнөх шалгалтын нотолгоо

- Сүүлийн read-only production verification: **26 versioned public файл** `main` `160f9d2e81e89678201a3ee3662462a1804a93af`-тай таарсан, Одоогийн metadata version 8 боловч v4-өөс source hash өөрчлөгдөөгүй. Өмнөх 21 файл нь анхны нийтлэлтийн түүхэн шалгалт.
- Credential refresh-ийн дараах шинэ шалгалт: **4/4 Boost asset HTTP 200**, local/main source hash-тай таарсан; Edge OPTIONS **204**, ERP origin зөв, эрхгүй POST **401**. Эдгээр хүсэлтэд credential дамжуулаагүй.
- Анхны boost commit `358a751532fa8c26b87b4b134eced91d2b022bb3`, Vercel `7VGzMCuhtVE4LUHfA3tZ3p34ZVWn`, GitHub deployment `8436212945`. Owner/Social/тайлангийн source хадгалагдсан. Root `59252d1` commit-ийн дараа `main` `160f9d2…`-г `e9b81d8`-д нэгтгэж, **release branch л push хийсэн**, `main` code өөрчлөөгүй.
- V3 source backup: `C:/Users/begii/.codex/backups/momo-erp/boost-provider-v3-20261211-f52538a9/boost-dashboard-v3.json`, SHA-256 `40ad376cc5878f9821bc64e6d07ff54b49aba6eef559438473999d09870a6091`; isolated rollback baseline **79 PASS / 0 FAIL / 0 SKIP**.
- Интеграцийн локал regression: **617 нийт, 615 PASS / 0 FAIL / 2 SKIP**; targeted **107 PASS**, independent provider **63 PASS**. SKIP нь тусгай LOCAL_DB_URL шаарддаг давхар Phase4 болон хэрэгжээгүй own-assigned-only restriction; PASS гэж тооцоогүй.
- Өмнөх full regression команд: `node --test --test-concurrency=1 --test-reporter=tap test/*.test.mjs`. Targeted команд: `node --test --test-reporter=tap test/boost-meta-provider.test.mjs test/boost-backend.test.mjs`. Эдгээр нь тухайн release source-ийн локал шалгалт; энэ docs/config checkpoint-д full suite дахин ажиллуулаагүй. Шинэ JSON validation, `git diff --check`, дээрх production HTTP болон native UI шалгалтууд PASS.
- Өмнөх synthetic browser **13 PASS**-ийг дээрх бодит manual production acceptance-тай тусад нь хадгалсан. Өмнөх unconfigured/— UI snapshot одоо superseded, readiness JSON-д түүхэн байдлаар үлдсэн.

[Readiness](evidence/boost-momo-meta-readiness.json), [v4 deployment](evidence/boost-provider-v4-deployment.json), [backup/restore](evidence/boost-production-backup.json). Дараагийн тодруулга нь үндсэн MOMO Page-ийн ERP mapping; бусад account Page-ийг ERP мөртэй таамгаар холбоогүй. Long-lived exchange PASS, authentication handoff хүлээгдээгүй. Бодит зар нийтлэх/зогсоох/устгах эсвэл төлбөр үүсгэх нь тусдаа зөвшөөрөл шаардсан хэвээр.
