import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PUBLIC_FILES } from '../scripts/build-deployment.mjs';

const index = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const about = readFileSync(new URL('../dist/about.html', import.meta.url), 'utf8');
const required = ['МНИ гэрэлт нар ХХК', '7120593', 'MOMO SHOP'];
const officialAddress = 'Улаанбаатар хот, Баянзүрх дүүрэг, 28-р хороо, Хужирбулан 3 хэсэг 33, 1361 тоот';
const shopAddress = 'Улаанбаатар хот, Чингэлтэй дүүрэг, 8-р хороо, Баруун тасганы А тоот';

test('public login footer exposes the verified legal identity and About link', () => {
  for (const value of required) assert.ok(index.includes(value));
  assert.ok(index.includes(officialAddress));
  assert.ok(index.includes(shopAddress));
  assert.match(index, /href="about\.html"/u);
});

test('public About page distinguishes registered and store addresses without auth or secrets', () => {
  for (const value of required) assert.ok(about.includes(value));
  assert.ok(about.includes(officialAddress));
  assert.ok(about.includes(shopAddress));
  assert.doesNotMatch(about, /runtime-config|supabase|service[_-]?role|access[_-]?token/iu);
  assert.ok(PUBLIC_FILES.includes('about.html'));
});
