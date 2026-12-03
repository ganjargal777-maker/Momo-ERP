import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { retentionLayout, retentionSql, digestRetentionRows, compareRetentionRows } from '../scripts/backup-row-retention.mjs';
const metadata = [{schema:'public',table:'orders',name:'id',type:'bigint',ordinal:1}, {schema:'public',table:'orders',name:'note',type:'text',ordinal:2}];
const layout = retentionLayout(metadata, ['public.orders']);
const key = randomBytes(32);
const digest = wire => digestRetentionRows(layout, wire, key);

test('same-count row changes and deletions fail without leaking private values', () => {
  const before = digest('0\t[9223372036854775807, "PRIVATE-SYNTHETIC"]');
  const changed = digest('0\t[9223372036854775807, "CHANGED-SYNTHETIC"]');
  assert.throws(() => compareRetentionRows(before, changed), error => !/PRIVATE|CHANGED/.test(error.message));
  assert.throws(() => compareRetentionRows(before, digest('')));
  assert.ok(!JSON.stringify(before).includes('PRIVATE-SYNTHETIC'));
});

test('bigint, bytea JSON escapes, nulls and duplicate multiplicity preserve exact rows', () => {
  const a = '0\t[9223372036854775807,"\\\\x010203\\nline"]', b = '0\t[null,null]';
  const before = digest([a,a,b].join('\n')), reordered = digest([b,a,a].join('\n'));
  assert.equal(compareRetentionRows(before,reordered).exactProjectionEqual,true);
  assert.throws(() => compareRetentionRows(before,digest([a,b,b].join('\n'))));
});

test('additions allowed only explicitly and never replace original values', () => {
  const before = digest('0\t[1,"original"]'), more = digest('0\t[1,"original"]\n0\t[2,"new"]');
  assert.throws(() => compareRetentionRows(before,more));
  const result = compareRetentionRows(before,more,{allowAdditionalRows:new Set(['public.orders'])});
  assert.equal(result.additionalRows,1); assert.equal(result.exactProjectionEqual,false);
  assert.throws(() => compareRetentionRows(before,digest('0\t[1,"changed"]\n0\t[2,"new"]'),{allowAdditionalRows:new Set(['public.orders'])}));
});

test('baseline projection ignores new columns but rejects type/removal changes', () => {
  const appended = [...metadata,{schema:'public',table:'orders',name:'added',type:'boolean',ordinal:3}];
  assert.deepEqual(retentionLayout(appended,['public.orders'],layout),layout);
  assert.throws(() => retentionLayout(metadata.slice(0,1),['public.orders'],layout));
  assert.throws(() => retentionLayout(metadata.map(row=>row.name==='id'?{...row,type:'text'}:row),['public.orders'],layout));
});

test('SQL uses stable explicit projections and narrow before/after migration policies', () => {
  const policies = {'public.orders':{note:{when:'t."id"=1',before:"to_jsonb('expected'::text)",after:'to_jsonb(t."note")'}}};
  const before = retentionSql(layout,{phase:'before',policies}), after = retentionSql(layout,{phase:'after',policies});
  assert.match(before,/case when \(t\."id"=1\) then \(to_jsonb\('expected'::text\)\)/);
  assert.match(after,/then \(to_jsonb\(t\."note"\)\)/);
  assert.doesNotMatch(retentionSql(layout),/select \*/i);
  assert.throws(()=>retentionLayout(metadata,['public.orders;bad']));
});

test('fresh keys prevent reusable low-entropy row fingerprints and malformed wire is denied', () => {
  const row='0\t[1,"low entropy"]';
  assert.notEqual(digestRetentionRows(layout,row,randomBytes(32)).aggregateHmac,digestRetentionRows(layout,row,randomBytes(32)).aggregateHmac);
  for(const bad of ['bad','9\t[1,"a"]','0\t[1]','0\t[not-json]']) assert.throws(()=>digest(bad),error=>!error.message.includes(bad));
});
