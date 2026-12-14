# AI Agent удирдлага

ERP-ийн **AI Agent удирдлага** цэс: `https://erp.momoshop.mn/#ai-agent`.

- Page сонгоод барааны мэдээлэл, пост/бичлэгийн текст болон хариулах заавраа хадгална.
- Үнэ/нөхцөл өөрчлөгдвөл эх сурвалжаа засна; хэрэггүй мэдээллийг архивлана. Архивлах нь мөр устгахгүй.
- Хадгалсан заавар, мэдээллээр чат/сэтгэгдлийн хариуны санал туршина. Facebook рүү автоматаар илгээхгүй.
- AI түлхүүр болон `AGENT_AI_MODEL` тохируулаагүй үед хариу үүсгэх идэвхгүй. Бараа, заавар хадгалах ажиллана.
- Facebook серверийн унших холболтгүй үед импорт идэвхгүй; текстээ гараар нэмнэ. Видео импорт нь тайлбар текст, яриа буулгахгүй.

Харах эрх: `ai_assistant.use`, `pages.read`, тухайн Page-ийн унших эрх.
Засах эрх: нэмэлт `ai_suggestions.create`, Page-ийн хариулах эрх.
Шинэ хадгалалт, импорт, preview нь `agent-management` Edge-ээр live session,
байгууллага, Page, одоогийн эрх болон caller RLS-ийг шалгана. API түлхүүрийг
браузерт оруулахгүй. Өөрчлөлтийн хувилбар зөрвөл хуучин бичвэрээр дарж бичихгүй.

Шинэ database schema, grant, migration байхгүй. `social_knowledge_entries`-ийн
`momo-agent:*` тэмдэглэгээтэй мөрүүдийг ашиглана; хуучин мэдээллийг шилжүүлэхгүй.
Эдгээр мөрийг хуучин Social knowledge хариулттай хольж харуулахгүй.

Буцаах frontend baseline: `92f2b97ed2aa9d1aaf67b3cedd5b4a34b03ee30d`.
Нөөц/локал сэргээх gate: `docs/evidence/agent-release-baseline.json`.
Frontend rollback хийхэд database мөрүүдийг устгах шаардлагагүй. Шинэ Edge
нь хуучин frontend-д ашиглагдахгүй бөгөөд JWT/RLS хамгаалалттай хэвээр үлдэнэ.

Өөрчилсөн файлууд: `dist/agent-*`, `dist/agent.css`, `dist/app.js`, `dist/index.html`,
`dist/navigation-policy.js`, `dist/social-service.js`, `scripts/build-deployment.mjs`,
production hash шалгагч, `supabase/functions/agent-management`, function config,
холбогдох focused tests болон frontend нөөцийн helper.

Локал regression: 578 PASS / 11 SKIPPED / 0 FAIL; дараагийн хадгалалтын
өөрчлөлтөд focused Edge 17 PASS, client/navigation 12 PASS, UI browser 7 PASS.
Бүх fixture зохиомол; production customer, Meta send, paid AI хүсэлт ашиглаагүй.
