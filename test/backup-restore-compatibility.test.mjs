import test from 'node:test';
import assert from 'node:assert/strict';
import {selectPendingRestoreMigrations,prepareLocalDataRestoreSql} from '../scripts/backup-restore-compatibility.mjs';

const old={name:'202612010001_reviewed_old.sql',version:'202612010001',path:'/reviewed/old.sql'};
const next={name:'202612080001_reviewed_new.sql',version:'202612080001',path:'/reviewed/new.sql'};

test('fresh up-to-date history is an explicit zero-migration rehearsal without reapplication',()=>{
  const history=new Set([old.version,next.version]);
  assert.deepEqual(selectPendingRestoreMigrations([old,next],history),[]);
  assert.deepEqual(selectPendingRestoreMigrations([old,next],history,next.name),[]);
  assert.deepEqual(selectPendingRestoreMigrations([old,next],history,''),[]);
  assert.deepEqual([...history],[old.version,next.version]);
});
test('reviewed pending selection excludes applied history and preserves chronological order',()=>{
  assert.deepEqual(selectPendingRestoreMigrations([next,old],new Set()),[old,next]);
  assert.deepEqual(selectPendingRestoreMigrations([old,next],new Set([old.version])),[next]);
  assert.deepEqual(selectPendingRestoreMigrations([old,next],new Set([old.version]),next.name+','+old.name),[next]);
});
test('an empty environment value preserves automatic pending selection instead of bypassing it',()=>{
  assert.deepEqual(selectPendingRestoreMigrations([next,old],new Set(),''),[old,next]);
  assert.deepEqual(selectPendingRestoreMigrations([old,next],new Set([old.version]),''),[next]);
  for(const value of [' ','\t\n',',',' , , ']) {
    assert.throws(()=>selectPendingRestoreMigrations([old,next],new Set(),value));
  }
});
test('unknown, duplicate, malformed and mismatched migration requests fail closed',()=>{
  assert.throws(()=>selectPendingRestoreMigrations([old,next],new Set(),next.name+','+next.name));
  assert.throws(()=>selectPendingRestoreMigrations([old,next],new Set(),'202612080002_unknown.sql'));
  assert.throws(()=>selectPendingRestoreMigrations([old,next],new Set(),'../secret.sql'));
  assert.throws(()=>selectPendingRestoreMigrations([old,{...old,path:'/other.sql'}],new Set()));
  assert.throws(()=>selectPendingRestoreMigrations([{...next,version:old.version}],new Set()));
});

const nativeData='-- native COPY projection\nCOPY "auth"."users" ("id", "value") FROM stdin;\n1\tSYNTHETIC\nCOMMIT;\nSET session_replication_role = origin;\n\\.\nSELECT pg_catalog.setval(\'"auth"."users_id_seq"\', 1, true);\n';
test('native COPY loads under transaction-scoped replica and returns to origin before commit',()=>{
  const wrapped=prepareLocalDataRestoreSql(nativeData);
  assert.ok(wrapped.startsWith('BEGIN;\nSET LOCAL session_replication_role = replica;\n'));
  assert.ok(wrapped.includes(nativeData));
  assert.ok(wrapped.endsWith('SET LOCAL session_replication_role = origin;\nCOMMIT;\n'));
  assert.ok(nativeData.startsWith('-- native COPY projection'));
});
test('legacy CLI global replica/origin controls are replaced only outside COPY row contents',()=>{
  const wrapped=prepareLocalDataRestoreSql('SET session_replication_role = replica;\n'+nativeData+'SET session_replication_role = origin;\n');
  assert.ok(wrapped.includes(nativeData));
  assert.equal(wrapped.split('SET session_replication_role = origin;').length-1,1); // synthetic row is unchanged
  assert.equal(wrapped.split('SET LOCAL session_replication_role = replica;').length-1,1);
});
test('unexpected transaction controls, replication controls and incomplete COPY fail closed',()=>{
  for(const suffix of ['COMMIT;','ROLLBACK;','BEGIN;','START TRANSACTION;','SAVEPOINT unsafe;',
    'SET LOCAL session_replication_role = origin;','SET session_replication_role = default;']) {
    assert.throws(()=>prepareLocalDataRestoreSql(nativeData+suffix));
  }
  assert.throws(()=>prepareLocalDataRestoreSql('COPY "public"."data" ("id") FROM stdin;\n1\n'));
});
