# MOMO ERP — бүүстийн байршуулалт

Хэрэглэгчийн тодруулсан хүрээ: **зөвхөн MOMO ERP / https://erp.momoshop.mn, өөрийн Meta холболт ба ERP хэрэглэгчийн эрх**. Өөр аппын credential, зарын данс, proxy нь энэ хэрэгжүүлэлтийн эх сурвалж болохгүй. Өмнөх хүрээ зөрсөн Meta асуулт ба дүгнэлтийг хүчингүй болгосон; [залруулгын бүртгэл](evidence/boost-momo-scope-correction.json).

2026-12-10-ны төлөв: **backend production-д байрласан; frontend commit/push/deployment-ийн эцсийн баталгаажуулалт PENDING; бодит MOMO Meta зарын сервер холбоос BLOCKED**. Хэрэглэгчийн бэлэн болгоод сайтад байрлуулах зөвшөөрөл хүчинтэй. Git → Vercel байршуулалтын зам бэлэн, push dry-run PASS.

## Production backend — PASS

- Supabase: lxjkkqypiwnnrjmnpick — MOMO ERP.
- boost-dashboard: ACTIVE v3, verify_jwt=true, MOMO-only Meta Graph direct provider.
- Байршуулсан function SHA-256: 54b7abe18ffbe7cd31edecd03ea66b7cf69eb46724f1b994aa99487590cf12fc.
- 20261210081758_boost_dashboard_archives.sql migration production-д хэрэгжсэн. SQL hash: 2e7b1963fb22e4aa6f5d340a9fa56f5b1883bfe6e4a4759526b6cb0c72e0b4c9.
- Архивын RLS болон байгууллага/хэрэглэгч/Page/дансны тусгаарлалт шалгагдсан; зөвхөн ERP-ийн харагдах сонголт хадгална.
- Эрхгүй POST 401, ERP origin-ийн OPTIONS 204 шалгагдсан. Энэ нь эрхтэй хэрэглэгчийн бодит Meta acceptance биш.

Public/Auth backup-ийг Git-ээс гадуур хамгаалсан, тусгаарласан PostgreSQL 17 дээр сэргээж, migration, rollback, identity уялдаа, RLS gate-ийг шалгасан. Локал RLS 8/8 PASS. Private schema backup hash баталгаажсан, private-data restore SKIPPED; migration эдгээр schema-г өөрчлөхгүй.

Нотолгоо: [backup/restore](evidence/boost-production-backup.json), [deployment metadata](evidence/boost-production-deployment.json).

## Frontend release — PENDING

Цэвэр main суурьтай release checkout ашигласан; суурь commit prefix 45ff. Release bundle: boost-20261210T085645Z-aeae8c6d. Одоогийн production тайлан/Phase9 asset, runtime болон ai-social тохиргоог хадгалсан. Эцсийн commit/push, production deploy болон домэйн дээрх шалгалтын үр дүнг дуусмагц шинэчилнэ.

| Шалгалт | Үр дүн |
| --- | --- |
| ERP regression | 411 PASS / 0 FAIL / 4 SKIPPED |
| Нэмэлт boost navigation unit | 1 PASS |
| MOMO-only release browser | 13 PASS; synthetic Meta provider |
| Build | PASS; 20 public файл ба logo |
| Git push dry-run | PASS; бодит push/deployment-ийн үр дүн биш |
| Production frontend asset/browser verification | PENDING |

Браузерын шалгалт нь Page нэр, архивлах/сэргээх, Болих/Escape, локал симуляци, туршилт устгах/болих, тусгаарлалтыг хамарсан. Үүнийг бодит Meta зарын үзүүлэлт батлагдсан гэж тооцохгүй.

## MOMO Meta сервер тохиргоо — BLOCKED

ERP external Page: 390502957490832. Баталгаажсан credential reference: render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN. Энэ нь MOMO Messenger серверийн credential; ads_read болон зарын дансны membership хараахан баталгаажаагүй.

MOMO Supabase Edge secret metadata-д Meta зарын token/binding байхгүй, Page-ийн Ad Account тохиргоо байхгүй. Локал Messenger .env-ийн Page нь ERP Page-тай таараагүй тул түүгээр Meta хүсэлт хийгээгүй. Өөр аппын credential-ийг MOMO-д ашиглаагүй, хуулж шилжүүлээгүй.

Одоогийн MOMO Supabase Edge runtime provider-ийг ажиллуулна. Шинэ төлбөртэй host шаардлагагүй. Зөв MOMO credential-ийн Page, permission, account membership-ийг баталгаажуулсны дараа зөвхөн серверт:

- BOOST_PROVIDER_MODE=meta.
- BOOST_META_BINDINGS_JSON: яг organizationId, pageId, externalPageId, adAccountId, tokenSecretName, expiresAt талбартай объектуудын массив.
- tokenSecretName: BOOST_META_ACCESS_TOKEN_[A-Z0-9_]+ хэлбэрийн сервер нууцын reference.
- expiresAt: баталгаажсан token-ийн дуусах хугацаа, Unix millisecond; таамгаар зохиохгүй.
- META_APP_SECRET болон provider-ийн Graph version тохиргоо.

Нууц утгыг command output, frontend, Git, баримт, нотолгоонд тавихгүй. ERP JWT-г Graph руу явуулахгүй. Fixed Graph GET host, баталгаажсан cursor/creative Page identity, нийт 12 секунд ба хүсэлт тус бүр 5 секундийн timeout хэрэглэнэ. Тохиргоо дутуу бол 503; дутуу өгөгдөл, бодит 0, API алдаа тусдаа харагдана.

Өмнөх өөр аппын зарын шалгалтаас MOMO-ийн Page/данс сонгох эсвэл бэлэн байдал дүгнэхгүй. Raw нотолгооны файлыг өөрчлөөгүй; MOMO-ийн шийдвэрт ашиглах эрхгүй болсныг [залруулгын JSON](evidence/boost-momo-scope-correction.json)-т тэмдэглэсэн.

## Үлдсэн алхам

1. Release commit/push, Vercel production нийтлэлтийг дуусгаж бодит үр дүнг тайланд шинэчлэх.
2. erp.momoshop.mn дээр asset hash, эрхтэй браузерын Бүүст хэсэг, Page нэр, архивын урсгалыг баталгаажуулах.
3. MOMO-ийн өөрийн сервер credential-ийн яг Page, ads_read, Ad Account membership-ийг баталгаажуулж binding тохируулаад read-only acceptance хийх.

Өмнөх frontend/runtime болон Edge хувилбар руу буцах rollback-ийг хадгална; архивын өгөгдлийг устгахгүй. Бодит зар нийтлэх/зогсоох/устгах, төлбөр үүсгэх нь симуляциас тусдаа; энэ deployment зөвшөөрлөөр автоматаар идэвхжихгүй. Production business/Auth өгөгдөл, Messenger болон Meta зарын төлөвт өөрчлөлт оруулаагүй.
