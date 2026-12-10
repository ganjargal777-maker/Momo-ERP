import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const window = {};
runInNewContext(readFileSync(new URL('../dist/navigation-policy.js', import.meta.url), 'utf8'), { window });
test('MOMO boost reuses social read rights without granting access from dashboard or local mock', () => {
  for (const mode of ['full', 'ai-social']) {
    const policy = window.MomoNavigationPolicy.create({ mode, can: code => code === 'social_inbox.read' });
    assert.equal(policy.allowed('boost'), true);
    assert.equal(policy.initial('boost'), 'boost');
    assert.equal(policy.comingSoon('boost'), false);
    for (const can of [() => false, code => code === 'dashboard.view']) {
      const denied = window.MomoNavigationPolicy.create({ mode, can, localMock: true });
      assert.equal(denied.allowed('boost'), false);
    }
  }
});
