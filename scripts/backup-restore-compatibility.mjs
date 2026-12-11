// Pure compatibility helpers for reviewed backups restored ONLY into owned local
// PostgreSQL fixtures. No I/O, connection, credential or canonical backup edits.
import assert from 'node:assert/strict';

export function selectPendingRestoreMigrations(candidates,historyVersions,requestedValue) {
  assert.ok(Array.isArray(candidates) && historyVersions instanceof Set,'Invalid reviewed migration inputs');
  for(const item of candidates) {
    assert.match(item.name,/^\d{12,14}_[a-zA-Z0-9_\-]+\.sql$/u,'Invalid reviewed migration name');
    assert.equal(item.version,item.name.slice(0,item.name.indexOf('_')),'Migration filename/version mismatch');
  }
  assert.equal(new Set(candidates.map(item=>item.version)).size,candidates.length,'migration version collision across reviewed sources');
  let selected=candidates;
  if(requestedValue!==undefined && requestedValue!=='') {
    assert.equal(typeof requestedValue,'string','Invalid explicit pending migration list');
    const names=requestedValue.split(',').map(name=>name.trim()).filter(Boolean);
    assert.ok(names.length>0,'Explicit pending migration list must not be whitespace or separators only');
    assert.equal(new Set(names).size,names.length,'explicit pending migration list contains duplicates');
    selected=names.map(name=>{
      assert.match(name,/^\d{12,14}_[a-zA-Z0-9_\-]+\.sql$/u,'invalid explicit migration name');
      const matches=candidates.filter(item=>item.name===name);
      assert.equal(matches.length,1,'explicit pending migration must resolve exactly once: '+name);
      return matches[0];
    });
  }
  return selected.filter(item=>!historyVersions.has(item.version)).sort((a,b)=>a.name.localeCompare(b.name));
}

export function prepareLocalDataRestoreSql(sql) {
  assert.equal(typeof sql,'string');
  let copying=false;
  const lines=sql.split(/\r?\n/u).filter(line=>{
    if(copying) {if(line==='\\.')copying=false;return true;}
    if(/^COPY [^\r\n]+ FROM stdin;$/u.test(line)) {copying=true;return true;}
    assert.doesNotMatch(line,/^\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE)\b/iu,'Unexpected data restore transaction boundary');
    // Old CLI projections contain these session-wide directives. The new
    // wrapper owns this setting for one transaction, including native dumps.
    if(/^SET session_replication_role = (?:replica|origin);\s*$/iu.test(line))return false;
    assert.doesNotMatch(line,/^\s*SET\s+(?:(?:LOCAL|SESSION)\s+)?session_replication_role\b/iu,'Unexpected replication role directive');
    return true;
  });
  assert.equal(copying,false,'Incomplete data COPY section');
  return 'BEGIN;\nSET LOCAL session_replication_role = replica;\n'+lines.join('\n')+'\nSET LOCAL session_replication_role = origin;\nCOMMIT;\n';
}
