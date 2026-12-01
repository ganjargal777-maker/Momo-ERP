import test from 'node:test';
import assert from 'node:assert/strict';
import { stagingConfiguration } from '../scripts/validate-phase6c-staging-pipeline.mjs';

const valid = Object.freeze({
  PHASE6C_APPROVED_PROJECT_REF: 'ronbbmspyipchlxnanra',
  PHASE6C_SUPABASE_ORIGIN: 'https://ronbbmspyipchlxnanra.supabase.co',
  PHASE6C_BOT_ORIGIN: 'https://momoshop-messenger-bot-phase6c-sandbox.onrender.com',
  PHASE6C_PUBLISHABLE_KEY: 'sb_publishable_synthetic_public_key_1234567890',
  PHASE6C_ACTOR_JWT: 'synthetic.header.payload',
  PHASE6C_BOT_TOKEN: 'synthetic-bot-token-0000000000000000000001',
  PHASE6C_ACTOR_ID: '00000000-0000-4000-8000-000000000101',
  PHASE6C_ORGANIZATION_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  PHASE6C_ERP_PAGE_ID: '11111111-1111-4111-8111-111111111111',
  PHASE6C_PRODUCT_ID: 'aaaaaaaa-4000-4000-8000-000000000001',
  PHASE6C_WAREHOUSE_ID: 'aaaaaaaa-3000-4000-8000-000000000001',
  PHASE6C_EXTERNAL_PAGE_ID: '12345',
});

test('Phase 6C hosted pipeline accepts only an exact isolated target and credential shapes', () => {
  const result = stagingConfiguration(valid);
  assert.equal(result.projectRef, valid.PHASE6C_APPROVED_PROJECT_REF);
  assert.equal(result.externalPageId, '12345');
});

test('Phase 6C hosted pipeline rejects production, mismatched and unsafe targets before network access', () => {
  for (const override of [
    { PHASE6C_APPROVED_PROJECT_REF: 'lxjkkqypiwnnrjmnpick', PHASE6C_SUPABASE_ORIGIN: 'https://lxjkkqypiwnnrjmnpick.supabase.co' },
    { PHASE6C_SUPABASE_ORIGIN: 'https://otherprojectrefxxxx.supabase.co' },
    { PHASE6C_BOT_ORIGIN: 'https://example.com' },
    { PHASE6C_BOT_ORIGIN: 'http://momoshop-messenger-bot-phase6c-sandbox.onrender.com' },
    { PHASE6C_ACTOR_JWT: 'not-a-jwt' },
    { PHASE6C_BOT_TOKEN: 'short' },
  ]) assert.throws(() => stagingConfiguration({ ...valid, ...override }));
});
