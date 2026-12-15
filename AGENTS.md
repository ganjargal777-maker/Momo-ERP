# MOMO ERP — autonomous development

## Үндсэн зарчим — Working First, Improve Later

Эзэмшигчийн 2026-12-14-ний заавраар одоо хэрэгжиж байгаа болон цаашид шинээр эхлэх бүх төсөлд дараах үндсэн дүрмийг мөрдөнө.

1. Ажиллах боломжтой функцүүдийг шууд ашиглалтад оруул.
2. Бүх функц 100% бэлэн болохыг хүлээхгүй.
3. Алдаатай хэсгийг тусгаарлаж, ажиллаж байгаа хэсгийг бүү зогсоо.
4. Шаардлагагүй олон зуун давтан тест, аудит, тайлан, төлөвлөгөө боловсруулахыг зогсоо.
5. Бодит хэрэглээнд гарсан алдааг эрэмбэлж, ашиглалтын явцад зас.
6. Ач холбогдол багатай сайжруулалтаас болж нэвтрүүлэлтийг бүү хойшлуул.
7. Нэг асуудал дээр гацвал бусад боломжтой ажлыг үргэлжлүүл.
8. Шаардлагагүйгээр дахин дахин зөвшөөрөл бүү асуу.
9. Өгөгдөл алдагдах, санхүүгийн хохирол учрах, нууцлал болон эрхийн зөрчил гарахаас сэргийлэх зайлшгүй шалгалтыг хэвээр мөрд.
10. Төслийн гүйцэтгэлийг тестийн тоогоор биш, бодитоор ашиглаж байгаа функцээр хэмж.

Шинээр үүсгэх төсөл бүрийн `AGENTS.md` файлд энэ зарчмыг үндсэн дүрэм болгон хадгал.

**БЭЛЭН БАЙГААГ АЖЛУУЛ. АЛДААТАЙГ НЬ ТУСГААРЛА. АШИГЛАХ ЯВЦДАА САЙЖРУУЛ.**

These project instructions record the owner's working preferences, accepted on
2026-11-26. Preserve other applicable instructions and explicit session limits.

- Continue authorized implementation, testing, debugging, commits and pushes
  independently. Avoid intermediate questions, choices and confirmations when
  repository/config/logs/approved environments can supply the answer.
- Delegate independent work to subagents when useful. Coordinate file ownership
  and preserve changes made by other agents or developers.
- Use isolated local synthetic users/data when a dedicated acceptance user is
  unavailable. Never copy real customers, orders, financial records or production
  credentials into fixtures, reports, browser bundles or logs.
- Missing input or a blocked workstream must not stop independent safe work.
  Mark its concrete dependency **BLOCKED** and continue the remaining tasks.
- If no verified production backup exists, skip production acceptance and
  deployment; complete local tests and code fixes. Never invent backup, test or
  delivery evidence.
- Before any production rollout, verify backup/restore, rollback, RBAC/RLS and
  acceptance gates. Do not perform production changes while their required gates
  remain unverified. Never reset production databases or delete production data.
- Do not buy/upgrade paid plans or create paid resources without explicit later
  authorization. Existing task limits remain in effect.
- Preserve the Messenger Bot's completed Phase 6B code and Phase 6A hosted service
  during ERP readiness work. ERP–Messenger contract tests may read the bot source
  but must use mock/local providers and leave live Meta configuration unchanged.
- Keep secrets server-side. Do not put Meta tokens, service-role keys or backend
  Bearer credentials into public/frontend configuration or reports.
- Report changes, commit hash, test results (PASS/FAIL/SKIPPED), working modules,
  concrete blockers and remaining deployment gates in Mongolian. Distinguish
  local synthetic acceptance from verified hosted/production behavior.

These instructions do not convert missing answers into permission, authorize
destructive operations, or relax security/production gates.

## Working First, Improve Later — owner instruction 2026-12-14

Release ready functions without waiting for every module. Isolate broken areas and keep working modules usable. Fix real-use blockers before optional refactoring, repeated audits or documentation. Keep necessary data-retention, financial, privacy, authorization, backup and rollback checks. Avoid repeated permission questions within the authorized task. Never count plans, test volume or code size as delivered functionality. New projects must carry this rule in AGENTS.md.
