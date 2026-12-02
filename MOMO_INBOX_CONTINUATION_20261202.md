# MOMO ERP — Inbox production readiness, 2026-12-02

Энэ release branch нь production `main`-ийн `e80c48c184001c29e4b6d58ccec7ae8e55be5541` суурь дээр Inbox filter, grounded AI болон fail-closed authorization хамгаалалтыг нэгтгэсэн. Production Supabase schema, Auth, feature flag болон бизнес өгөгдөлд энэ ажлаар бичилт хийгээгүй.

## Нэгтгэсэн өөрчлөлт

- Inbox-ийн Page, баг, ажилтан, төлөвийн filter нь Page-д хамаарах ERP assignment-ийг ашиглаж, cursor pagination-ийг бүрэн уншина. Хуучин/өөр Page-ийн хожимдсон response UI-г дарж бичихгүй.
- MOMO AI нь workspace flag, байгууллага, хэрэглэгчийн identity болон `ai_assistant.use` эрх баталгаажих хүртэл хаалттай. Эрх цуцлагдах, actor солигдох, concurrent submit болон failed retry үед хуучин хариу render/save болохгүй.
- Үнэ болон үлдэгдэл зөвхөн ERP-ээс баталгаажсан утгаар харагдана. Null, буруу төрөл, сөрөг эсвэл баталгаажаагүй утгыг зохиомол тоо болгохгүй.
- Хариулт хадгалах үйлдэл `ai_suggestions.create` эрхийг UI болон service/RLS хамгаалалттай нь мөрдөнө.
- Production frontend backup validator нь одоогийн `full` ERP + Phase9 Inbox runtime binding-ийг яг шалгадаг болсон.

## Шалгалтын нотолгоо

- `npm test`: **210 PASS, 0 FAIL, 2 SKIPPED**. SKIPPED хоёр entrypoint нь тусдаа explicit local DB URL шаарддаг; owned PostgreSQL harness дараагийн алхамд бодитоор ажилласан.
- `npm run test:pg15`: **284 PASS, 0 FAIL, 2 SKIPPED**. PostgreSQL 15 Docker дээр migration/RLS/RPC/concurrency/rollback/cleanup, дөрвөн зэрэгцээ assignment, Auth invitation, core inventory/order/delivery/finance бүгд PASS.
- Browser acceptance: **31/31 PASS** — real local GoTrue, PostgREST, PostgreSQL 15, Mailpit; external email 0, production write 0, backend mock 0.
- Production public static baseline: 10 runtime файл `e80c48c`-тай byte-for-byte таарсан; runtime нь `lxjkkqypiwnnrjmnpick`, `uiMode=full`, `phase9Messaging=true`.
- Production read-only database gate: 30 migration, 4 Auth user, 4 profile, 3 role, 4 user-role, 7 Page; critical хүснэгтүүдийн RLS missing 0, anonymous SECURITY DEFINER execute 0.
- 2026-12-02-ны бүрэн logical backup/restore evidence: public + Auth тусгаарлагдсан PostgreSQL 17 restore, profile/Auth identity match, pending migration rollback/apply rehearsal, rollback database restore бүгд PASS; production migration/write 0.

## Аюулгүй байдлын төлөв

- Inbox нь зөвхөн review/draft/edit/approve урсгалтай. Browser-оос Messenger/comment send хийхийг release mode хаана.
- Meta token, Supabase service-role, Messenger Bearer credential болон private runtime field frontend/Git-д ороогүй.
- Supabase security advisor-ийн leaked-password protection warning болон authenticated SECURITY DEFINER RPC warning-уудыг production schema өөрчлөлтгүйгээр бүртгэсэн. RPC бүрийн permission/RLS deny tests local PostgreSQL дээр PASS; production hardening нь тусдаа migration review шаардлагатай.
- Fresh CLI dump-ийг дахин авах оролдлого server PostgreSQL 17.6 ба Supabase CLI dump image PostgreSQL 15.20 version mismatch-ээр зогссон. Credential-bearing workaround хийгээгүй; өмнөх бүрэн backup evidence-г хадгалсан.

## Deployment gate

Release branch preview, immutable rollback deployment mapping, final secret scan болон production HTTP/browser smoke PASS болсны дараа л `main`-д нэгтгэнэ. Алдаа гарвал production өөрчлөхгүй, `e80c48c` baseline commit болон Vercel deployment `9fiJYebhfB8ZwNAPWmQAqaxTv5WX` rollback target хэвээр байна.
