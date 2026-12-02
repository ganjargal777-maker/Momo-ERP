# Хоёр цэсийн ERP release — 2026-12-02

Chrome-д нэвтэрсэн бодит Admin session-ийг ашиглав. Одоогийн e80c48c production нь Vercel build default-оос `full` горимд байсан; hard refresh хийсний дараа ч бүх цэс ажиллаж байсан тул cache гэж тайлбарлаагүй. Шинэ main-ийн засваруудыг тусгаарласан feature branch-д нэгтгэж, default-ийг `ai-social` болгон засав. Бусад10цэс “Тун удахгүй”, эхний view “Чат шүүх”; хуучин код, бизнес өгөгдөл хадгалагдана. Explicit full-mode override нь хэвээр, Phase9 үед send хоригийг хоёр service layer болон UI-д хадгалсан.

AI хариу хадгалах нэрийг browser prompt-оос харагдах, label-тэй input болгосон. Эрх, хариу бэлэн байх, нэрийн урт, trim/хоосон утга, давхар save, actor солигдох болон эрх цуцлагдах хамгаалалттай. `ai_suggestions.create` эрх нь saved reply RLS-тэй таарна. Local browser дээр10,000₮/7ш catalog хариу болон saved reply нь бодит local database-аас ирж, reload дараа хадгалагдсан.

## Шалгалт ба нотолгоо

- PostgreSQL15 бүрэн regression:297PASS,0FAIL,2SKIPPED. Хоёр skip нь тусдаа external database entrypoint; owned local RLS/concurrency/rollback тест бодитоор ажилласан.
- CUA local browser:19PASS. Бодит local Auth/PostgREST/PG15; Inbox draft/edit/approve нь зөвхөн тодорхой тэмдэглэсэн localhost mock. Эрхгүй actor хоёр модуль болон өмнөх saved reply-г харахгүй.
- Hosted synthetic sandbox:22PASS,0FAIL,1SKIPPED,1optional legacy-v1 BLOCKED. Сонгосон Phase9 adapter PASS; production болон Meta хүсэлт0.
- Хамгаалагдсан production backup-ийн6файлын hash өмнөх ff28f5d evidence-тэй яг таарав. Root энэ session-д local PostgreSQL17.6.1.166 дээр33public table/30migration болон тусдаа Auth database-д26Auth table/49row сэргээж шалгав. Public fixture4synthetic Auth identity stub ашиглаж, restored Auth user ID-тай тулгасан. Pending2migration болон rollback restore PASS. Storage object restore хийсэн гэж тайлагнахгүй. Нууц өгөгдөл, SQL болон credential Git/chat/frontend-д ороогүй.
- Одоогийн frontend12файлын SHA snapshot, тусгаарласан restore/cleanup PASS. Raw immutable HTTP нь Vercel auth хамгаалалтаар BLOCKED; тойроогүй. Хэвийн нэвтэрсэн Vercel browser дээр Ready/Current/Production e80c48c болон immutable login form батлагдсан. Rollback deployment `9fiJYebhfB8ZwNAPWmQAqaxTv5WX`, `https://momo-46d0l5u6u-momoshop1.vercel.app`. Remote rollback эхлүүлээгүй.
- Анхны build нь public environment байхгүйгээс FAIL болсон; энэ нь кодын regression байгаагүй. Дараа нь зөвхөн нийтэд байгаа production publishable configuration-оор build хийж, project binding, ai-social, Phase9 review, curated public allowlist, legacy catalog excluded гэдгийг PASS болгосон. Private server credential ашиглаагүй.

## UI release ба бодит Messenger-ийн ялгаа

Production Admin-аар “Чат шүүх”, Хороолол Page сонголт, honest disconnected төлөв болон AI-ийн natural catalog query ажилласныг шалгав. Энэ query энгийн AI thread/message хадгалсан; өмнө online actor presence heartbeat бичдэг тул production browser шалгалтыг бүхэлд нь read-only гэж тайлагнаагүй. Production өгөгдөл устгаагүй.

Хороолол `disconnected`; бодит чат хараахан холбогдоогүйг UI ил харуулна. `social-integration-phase9` OPTIONS503`user_disabled` нь `_shared/phase9-user.mjs` дахь `PHASE9_USER_ENABLED !== 'true'` хамгаалалтаас гардаг; platform boot error гэж таамаглаагүй. Энэ flag-ийг өөрчлөөгүй. UI нь disconnected үед provider endpoint руу очихгүй. Энэ нь бүрэн Messenger integration PASS гэсэн үг биш.

Бүрэн live Messenger GO хэвээр NO-GO: production Render хуучин SQLite runtime, ERP/PG configuration байхгүй; Meta token190; account confirmation дуусаагүй. Хуучин runtime existing AUTO_REPLY=true учраас Meta-г сэргээхээс өмнө auto-reply-г аюулгүй унтраасан нь батлагдах ёстой. Энэ release түүнийг асаахгүй, өөрчлөхгүй. Meta код хүсэх үйлдэл automatic approval review-д зогссон; тойрч гүйцэтгээгүй.

UI release нь зөвхөн өмнө зөвшөөрсөн frontend өөрчлөлт. Database migration, Auth тохиргоо, Edge Function deploy, Page connected төлөв, Render/Meta/send flag өөрчлөх шаардлагагүй. Preview болон production HTTP/browser-ийн эцсийн үр дүн readiness JSON-д deployment ID/commit-тай тусдаа нэмэгдэнэ; төлөвлөгөөг гүйцэтгэл мэт тайлагнахгүй.

Concurrent feature commit9213d03-ийн Inbox filter/pagination/stale-response хамгаалалтыг дарж бичилгүй нэгтгэв. Branch concurrency-аас хамгаалж codex/two-module-chrome-20261202 тусдаа release branch ашиглав. Shared contract-ийн source өөрчлөлт repository-д хадгалагдах боловч Edge Function deploy хийхгүй.

Preview6eLEme33NLy7Xf5z8jzyqFECjVtm / source59d9e5e нь Ready. Хэвийн Vercel browser build logs дээр ai-social + Phase9 review + legacyCatalogPublished:false батлагдсан; preview login shell нээгдсэн. Preview-д production credential болон synthetic sandbox login оруулаагүй. UI-only release gate PASS; бүрэн Messenger production GO гэсэн үг биш.

## Бодит production үр дүн

Production frontend commit c007a8db4f84f776049d3689109f16f61b572008 / deployment EGTUTmCKtV8HJXzzXtoXZxgE381u нь Ready / Current / Production. https://erp.momoshop.mn/#ai-inbox alias батлагдсан. HTTP13GET/12файл/6шалгалт PASS;11Git blob яг таарсан, runtime ai-social/Phase9review, legacy products.json404, Messenger/comment send localtransport0.

Нэвтэрсэн Native Chrome дээр15production UI шалгалт PASS: reload дараах Admin session, defaultChat,10Soonцэсний toast/routeхориг, Хороолол Page сонголт ба honest disconnected төлөв, groundedAIcomposer болон naturalcatalogquery, inline savedreplycontrol. ProdLogout хийж user session алдуулаагүй; logout болон savedreply persistence нь owned local realAuth/database browser дээр батлагдсан. User native цонхоо өөр tab руу шилжүүлсэн тул finalfocus өөрчилсөн гэж тайлагнаагүй.

Зөвхөн Vercel frontend productionд гарсан. Supabase migration/Authadmin/Edgeconfig, Render/Meta/providerflags, бодитMessenger/commentилгээлт, төлбөртэйшинэнөөц0; production өгөгдөл устгаагүй. Existing onlinepresence болон хүссэнAIquery нь хэвийн timestamp/transcript хадгалсан. Meta/Pageбодитчат холболт хүлээгдэж байна; нийт liveMessenger GO гэж тайлагнахгүй.

Шинэ цэс болон AIажиллагааг туршихад хүний нэмэлт үйлдэл шаардлагагүй. Бодит чат холбох дараагийн аюулгүй алхам: verifiedbackup/rollback-ийн хүрээнд хуучин botauto-reply-г унтрааж шалгасны дараа userөөрийнMetaidentityconfirmation-ийг дуусгах. Энэ UI release тэрхамгаалалтыг өөрчлөөгүй.
