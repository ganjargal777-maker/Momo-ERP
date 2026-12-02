# Messenger stored-intent review readiness

This feature branch extends the existing **Чат шүүх** interface. It adds an
explicit read of the selected conversation's stored order intent. It does not
automatically turn chat text into an order or enable Messenger sending.

The existing employee JWT client calls:

```json
{"pageId":"<ERP Page UUID>","operation":"order_intents","args":{"conversationId":"<conversation UUID>"}}
```

The service checks response Page and conversation binding, allowlists only the
displayed fields and returns `canCreateOrder:false`, `canLinkOrder:false`. The UI
escapes text, distinguishes unknown facts, labels unverified extraction, and
discards late responses after Page or actor changes and revoked read permission.
Server-side organization, team, Page override, feature flag and Auth session
checks remain authoritative. No credential is added to frontend configuration.

The existing loopback-only `socialMock=1` path now supports the same read-only
order panel. `scripts/serve-social-mock.mjs` serves only the authored Social Inbox
assets and a visibly synthetic fixture on an ephemeral `127.0.0.1` port. It has
no SDK/backend credentials and `connect-src 'none'`. The production build does
not include this fixture server or test bootstrap.

Validation:

- `node --test test/*.test.mjs`: **232 PASS, 0 FAIL, 2 SKIPPED**. The skipped
  opt-in database suites are not represented as executed here.
- Production-bound curated static build: **PASS** with the existing public
  runtime configuration (`ai-social`, Phase9 review, production Supabase origin).
- Actual CUA browser on the isolated mock fixture: **8 PASS**, including
  draft/edit/approve, stored-intent review, Page isolation and disabled send.
  These are mock-backend browser checks, not live Meta or real authentication.
- Separate bot branch PostgreSQL17 and hosted sandbox evidence cover database
  guards. Production activation still requires verified old Render backup,
  safe incoming-only deployment and Meta's required approvals.

No production deployment, migration, Page state or send/order flag was changed
by this ERP feature branch. Existing production commit remains `c007a8d`.

Evidence: `docs/evidence/20261202-messenger-review-browser.json`.
