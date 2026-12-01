// The unchanged once-only production bootstrap, tested on an owned local DB.
// All actors, configuration and Page rows below are synthetic SQL fixtures;
// there is no provider call, token, Supabase project or external connection.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const migration = '202612010002_bootstrap_khoroolol_social.sql';
const externalPageId = '390502957490832';
const flags = ['momo_ai_ui','momo_ai_grounded_search','social_inbox_ui',
  'social_inbox_read','social_inbox_ai_draft','social_inbox_reply_send','social_inbox_order_create'];
const tables = ['organizations','profiles','roles','role_permissions','user_roles',
  'facebook_pages','social_teams','social_team_members','social_page_teams','social_page_user_access','feature_flags'];

async function counts(client) {
  const result = {};
  for (const table of tables) result[table] = Number((await client.query('SELECT count(*) AS n FROM public.' + table)).rows[0].n);
  result.authUsers = Number((await client.query('SELECT count(*) AS n FROM auth.users')).rows[0].n);
  return result;
}

export async function proveKhoroololBootstrap({t,admin,erpRoot}) {
  const sql = await readFile(join(erpRoot,'supabase','migrations',migration),'utf8');
  const before = await counts(admin);
  assert.equal(before.organizations,0,'Bootstrap acceptance requires the newly allocated empty local fixture');
  assert.equal(before.authUsers,0);
  const evidence = {status:'PASS',migration,sha256:createHash('sha256').update(sql).digest('hex'),
    unchangedProductionSql:true,syntheticOnly:true,remoteChanges:false,providerRequests:0,checks:[]};
  const check = async (name, fn) => {
    await t.test(name,fn);
    // node:test records assertion failures itself; do not misreport PASS if the
    // callback failed while the outer test continues to its cleanup checks.
  };
  await check('one-time Khoroolol bootstrap rejects a missing Admin without leaving Page or team rows',async()=>{
    await admin.query('BEGIN');
    try { await assert.rejects(admin.query(sql),error=>['23502','P0001'].includes(error.code)); }
    finally { await admin.query('ROLLBACK'); }
    assert.deepEqual(await counts(admin),before);
    evidence.checks.push('missing Admin denied; transaction leaves no fixture rows');
  });

  const org=randomUUID(),foreignOrg=randomUUID(),actor=randomUUID(),foreignPage=randomUUID();
  let firstPage,firstTeam;
  await admin.query('BEGIN');
  try {
    await admin.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3),($4,$5,$6)',
      [org,'SYNTHETIC bootstrap org','synthetic-bootstrap-'+org,foreignOrg,'SYNTHETIC foreign org','synthetic-foreign-'+foreignOrg]);
    await admin.query('INSERT INTO auth.users(id,email,raw_app_meta_data,email_confirmed_at) VALUES($1,$2,$3,now())',
      [actor,'bootstrap-owner@example.invalid',JSON.stringify({organization_id:org})]);
    await admin.query('SELECT public.provision_default_roles($1)',[org]);
    await admin.query("INSERT INTO public.user_roles(user_id,role_id) SELECT $1,id FROM public.roles WHERE organization_id=$2 AND name='Admin'",[actor,org]);
    for(const key of flags)await admin.query('INSERT INTO public.feature_flags(organization_id,key,enabled) VALUES($1,$2,false)',[org,key]);
    await admin.query("INSERT INTO public.facebook_pages(id,organization_id,name,external_page_id) VALUES($1,$2,'SYNTHETIC unrelated Page','880000000001')",[foreignPage,foreignOrg]);
    const seeded = await counts(admin);
    const featureSnapshot = async()=> (await admin.query('SELECT key,enabled FROM public.feature_flags WHERE organization_id=$1 ORDER BY key',[org])).rows;
    const originalFlags = await featureSnapshot();
    await check('synthetic Admin bootstrap pins the exact Khoroolol Page and primary team with every flag still false',async()=>{
      await admin.query(sql);
      const pages=(await admin.query('SELECT * FROM public.facebook_pages WHERE organization_id=$1',[org])).rows;
      assert.equal(pages.length,1);firstPage=pages[0];
      assert.equal(firstPage.external_page_id,externalPageId);
      assert.equal(firstPage.name,'MOMO SHOP Хороолол');
      assert.equal(firstPage.connection_status,'disconnected');assert.equal(firstPage.is_active,true);
      assert.deepEqual(firstPage.settings,{autoReply:false,commentsSend:false});
      assert.equal(firstPage.credential_reference,'render:momoshop-messenger-bot:META_PAGE_ACCESS_TOKEN');
      const teams=(await admin.query('SELECT * FROM public.social_teams WHERE organization_id=$1',[org])).rows;
      assert.equal(teams.length,1);firstTeam=teams[0];assert.equal(firstTeam.leader_id,actor);
      assert.equal(firstTeam.name,'Хороолол сошиал баг');
      assert.deepEqual((await admin.query('SELECT team_id,user_id,is_active FROM public.social_team_members WHERE team_id=$1',[firstTeam.id])).rows,
        [{team_id:firstTeam.id,user_id:actor,is_active:true}]);
      assert.deepEqual((await admin.query('SELECT page_id,team_id,assignment_type,priority FROM public.social_page_teams WHERE page_id=$1',[firstPage.id])).rows,
        [{page_id:firstPage.id,team_id:firstTeam.id,assignment_type:'primary',priority:1}]);
      assert.deepEqual((await admin.query('SELECT page_id,user_id,can_read,can_reply,can_assign FROM public.social_page_user_access WHERE page_id=$1',[firstPage.id])).rows,
        [{page_id:firstPage.id,user_id:actor,can_read:true,can_reply:true,can_assign:true}]);
      const after=await counts(admin);
      for(const table of ['facebook_pages','social_teams','social_team_members','social_page_teams','social_page_user_access'])assert.equal(after[table],seeded[table]+1,table);
      assert.deepEqual(await featureSnapshot(),originalFlags);
      assert.equal(originalFlags.length,7);assert.ok(originalFlags.every(flag=>flag.enabled===false));
      assert.equal((await admin.query('SELECT external_page_id FROM public.facebook_pages WHERE id=$1',[foreignPage])).rows[0].external_page_id,'880000000001');
      evidence.checks.push('exact external mapping, primary membership, foreign Page preserved, seven flags false');
    });
    await check('repeating the one-time bootstrap preserves Page/team identity, existing connection state and row counts',async()=>{
      assert.ok(firstPage&&firstTeam,'The synthetic initial bootstrap must succeed');
      await admin.query("UPDATE public.facebook_pages SET connection_status='pending' WHERE id=$1",[firstPage.id]);
      const prior=await counts(admin);await admin.query(sql);
      assert.deepEqual(await counts(admin),prior);
      const row=(await admin.query('SELECT id,external_page_id,connection_status FROM public.facebook_pages WHERE organization_id=$1',[org])).rows[0];
      assert.deepEqual(row,{id:firstPage.id,external_page_id:externalPageId,connection_status:'pending'});
      assert.equal((await admin.query('SELECT id FROM public.social_teams WHERE organization_id=$1',[org])).rows[0].id,firstTeam.id);
      assert.deepEqual(await featureSnapshot(),originalFlags);
      evidence.checks.push('idempotent rows/identities and preexisting connection state retained');
    });
    await check('multiple active Admins make the one-time bootstrap fail closed',async()=>{
      const prior=await counts(admin),other=randomUUID();await admin.query('SAVEPOINT ambiguous_admin');
      try {
        await admin.query('INSERT INTO auth.users(id,email,raw_app_meta_data,email_confirmed_at) VALUES($1,$2,$3,now())',
          [other,'bootstrap-other@example.invalid',JSON.stringify({organization_id:org})]);
        await admin.query("INSERT INTO public.user_roles(user_id,role_id) SELECT $1,id FROM public.roles WHERE organization_id=$2 AND name='Admin'",[other,org]);
        await assert.rejects(admin.query(sql),error=>error.code==='P0001'&&/exactly one/.test(error.message));
      } finally { await admin.query('ROLLBACK TO SAVEPOINT ambiguous_admin');await admin.query('RELEASE SAVEPOINT ambiguous_admin'); }
      assert.deepEqual(await counts(admin),prior);
      evidence.checks.push('ambiguous Admin identity denied');
    });
    await check('conflicting Khoroolol Page records are rejected without remapping another external identity',async()=>{
      const prior=await counts(admin);await admin.query('SAVEPOINT conflicting_page');
      try {
        // Name and external-ID uniqueness are separate. One row can hold the
        // approved external identity while another holds the approved name.
        await admin.query("UPDATE public.facebook_pages SET name='SYNTHETIC original external identity' WHERE id=$1",[firstPage.id]);
        await admin.query("INSERT INTO public.facebook_pages(organization_id,name,external_page_id) VALUES($1,'MOMO SHOP Хороолол','880000000002')",[org]);
        await assert.rejects(admin.query(sql),error=>error.code==='P0001'&&/identity conflicts/.test(error.message));
      } finally { await admin.query('ROLLBACK TO SAVEPOINT conflicting_page');await admin.query('RELEASE SAVEPOINT conflicting_page'); }
      assert.deepEqual(await counts(admin),prior);
      assert.equal((await admin.query('SELECT external_page_id FROM public.facebook_pages WHERE id=$1',[firstPage.id])).rows[0].external_page_id,externalPageId);
      evidence.checks.push('conflicting Page identities denied');
    });
  } finally { await admin.query('ROLLBACK'); }
  await check('rolling back the bootstrap fixture restores every original organization, actor, routing and flag row count',async()=>{
    assert.deepEqual(await counts(admin),before);
    evidence.checks.push('bootstrap and all synthetic fixture data rolled back');
  });
  if(evidence.checks.length!==6)evidence.status='FAIL';
  return evidence;
}
