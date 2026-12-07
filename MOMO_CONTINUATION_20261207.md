# MOMO ERP — 2026-12-07 continuation

**Feature code and isolated validation passed; production live messaging remains NO-GO.** Business Verification is now durably **In review**, rather than the previous Pending submission/Needs more information state. This report supersedes the affected Dec 4 status, without rewriting historical evidence.

## Implemented and integrated

- `dist/social.js` hides saved AI replies before authorization/feature flags are confirmed and clears old AI transcripts when actor, organization or AI permission changes. Failed workspace refreshes invalidate the old actionable Inbox. A late success or failure from a replaced actor also clears private views; a superseded request from the same actor cannot erase a newer valid view. New cases are in `test/social-ui-contract.test.mjs`.
- `scripts/combined-backup-restore.mjs` integrates real restored Auth and application data into a single new isolated PostgreSQL17 database. The existing validator enables this only with both Auth/combined opt-ins. It restores the exact original profile-trigger function, revalidates foreign keys after COPY, compares protected full-row HMACs and rehearses the reviewed migrations and their rollback. It uses no no-op trigger or synthetic Auth stub in the combined database. Synthetic probes are rolled back.
- `scripts/capture-consistent-postgres-backup.mjs`, shared target contract and cached Docker adapter implement a default-inert, read-only, single-exported-snapshot collector for seven required schemas. One canonical dump supplies all six offline SQL projections. Exact target/TLS, owner-only paths outside Git, tool argument allowlists, bounded transport and owned-container cleanup fail closed. The Docker option requires no new PostgreSQL installation, registry pull, database server, published port or host mount. See [operator contract](docs/MOMO_CONSISTENT_CAPTURE.md).
- Merged upstream main `1e42efd9df46be538bf8d66ec29cd9224724146b` into this feature branch, preserving the public legal About page, curated build inventory and associated existing validation. No production branch/alias was changed by this merge.

## Executed checks

| Check | Result | Actual scope |
| --- | --- | --- |
| Final `node --test test/*.test.mjs` with existing local Docker path | **352 PASS / 0 FAIL / 2 SKIPPED** | Full local suite, including actual PG15 harness and PG17 consistent-capture integration |
| Focused UI/service suite | **76 PASS / 0 FAIL / 0 SKIPPED** | Includes actor replacement during delayed success/failure and superseded same-actor refresh |
| Capture/Docker/coverage suite, opted in | **18 PASS / 0 FAIL / 0 SKIPPED** | Same operator Docker backend; concurrent post-snapshot application/Auth/private mutations excluded; canonical archive and derived SQL restored locally |
| Same focused capture suite without opt-in | **15 PASS / 0 FAIL / 3 SKIPPED** | Private filesystem and real Docker opt-ins clearly skipped |
| Combined restore focused tests | **14 PASS / 0 FAIL / 0 SKIPPED** | Test helpers; separate actual combined restore below |
| Actual combined restore/archive/rollback | **PASS for executed isolated scope** | 62 application tables/138 rows + 26 Auth tables/49 rows; exact retained HMACs, 159 FK revalidations, 12 synthetic probe categories on both initial and recovered databases |
| Actual CUA browser | **PASS, synthetic only** | Page selection, draft, employee edit, approval v3, disabled send, unknown-SKU refusal, old draft cleared on Page change; zero browser errors |
| Final production-public-config build | **PASS** | Current source/build hashes match, legal About included, legacy catalog excluded; authored runtime restored; no deployment |
| Production capture preflight | **BLOCKED / checker FAIL** | `database_password_required`; zero database connections, no capture, no password reset |

These suites overlap and must not be summed as unique tests. The two full-suite skips remain the standalone external `LOCAL_DB_URL` entry (compatibility checks execute in the allocated harness) and the intentionally unimplemented own-assigned-only policy. Current authorized primary/backup teams share their Page inbox.

The first actual restore attempt stopped before database/container creation because Docker Engine was not running. Starting the already installed Docker Desktop hidden resolved that local prerequisite; the subsequent real run passed. No installation, pull or paid resource was used. Host-loopback tests require normal desktop access; a restricted-shell TEMP lookup did not locate the host log and was not a product-test failure.

Evidence: [combined restore](docs/evidence/20261207-combined-auth-backup-restore.json), [browser](docs/evidence/continuation-20261207/browser-synthetic.json), [build](docs/evidence/continuation-20261207/build.json), [validation](docs/evidence/continuation-20261207/validation.json), [private input preparation](docs/evidence/continuation-20261207/private-input-preparation.json), [capture preflight](docs/evidence/continuation-20261207/production-capture-preflight.json).

## Remaining production gates

1. The six Dec 2 artifacts remain byte-for-byte unchanged. Their combined local restore now passes, but their original shared atomic snapshot and current freshness are still unproved. New synthetic capture tests cannot retroactively prove the old source snapshot. A fresh production capture needs the **existing database password**, which was not found in the narrowly checked authorized local inputs. An empty owner-only template and official public CA have been prepared outside Git. Do not reset the password or export full production `.env`.
2. A seven-schema logical backup is not a full cluster/PITR backup. Global roles/passwords, unsupported schemas/objects, storage object bytes, managed Auth/provider configuration, signed hosted JWT/password recovery and external hosting recovery remain separate gates. No hosted GoTrue recovery is claimed from local session/RLS probes.
3. Fresh production employee gateway preflight is still **503 `user_disabled`**. Exact Khoroolol registry Page is active but disconnected with zero runtime bindings. No enablement, migration, secret change or runtime cutover was attempted under failed gates. Current production employee JWT/RLS acceptance is not established.
4. Meta Business Verification is **In review, not approved**. App Review is not submitted; icon, truthful real-flow recording and protected reviewer access remain incomplete. App Basic category now persists as **Messenger bots for business**; privacy/deletion instructions URLs were verified. The real Page token, Page subscription and Messenger → ERP employee flow still need exact-Page proof.
5. Original production Bot is still SQLite with `AUTO_REPLY=false`; current read-only aggregate order count is 10, so its older backup is not a current snapshot. A new narrowly scoped backup channel must not reuse expired SSH authority.

No production ERP/Supabase/Render/Vercel deployment, schema mutation, new paid service or Messenger send occurred. Meta business legal name/site were corrected and the already approved original-document packet was submitted; app category was saved. Those are the explicit Meta changes, not a claim of zero external changes.

Safe next step: the owner enters the existing production database password locally in the prepared private input, without sending it in chat. The authorized read-only collector can then be preflighted/executed and the fresh result restored in isolation before considering any gated production change.
