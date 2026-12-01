// Disposable real-local Auth/PostgREST fixture for manual CUA acceptance.
// No linked project, remote database, external mail, or Meta provider.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFile, readdir, writeFile, mkdir, mkdtemp, access } from 'node:fs/promises';
import { join, resolve, extname, sep } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { startBrowserStack } from '../test/helpers/local-browser-stack.mjs';

const root = resolve(import.meta.dirname, '..');
const uiOrigin = 'http://127.0.0.1:4174';
const dockerBin = process.env.MOMO_LOCAL_DOCKER_BIN;
if (!dockerBin || process.env.DATABASE_URL || process.env.SUPABASE_URL) throw new Error('Explicit local Docker and no remote database environment required.');
const types = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png' };
const allowed = new Set(['index.html','styles.css','app.js','auth.js','navigation-policy.js','core-service.js','core-ui.js','social-service.js','social.js','favicon.svg']);
let stack, database, server, timer, closing = false, publicConfig = null;
const privateDirectory = await mkdtemp(join(tmpdir(), 'momo-two-module-cua-'));
if (process.platform === 'win32') {
  execFileSync('icacls.exe', [privateDirectory, '/inheritance:r', '/grant:r', userInfo().username + ':(OI)(CI)F'], { windowsHide:true, stdio:'ignore' });
}
const statePath = join(privateDirectory,'private-state.json');
const stopPath = join(privateDirectory,'stop');
async function cleanup() {
  if (closing) return; closing = true; clearInterval(timer);
  if (server?.listening) { server.closeAllConnections(); await new Promise(done=>server.close(done)); }
  await database?.end().catch(()=>{});
  await stack?.stop();
  await writeFile(join(privateDirectory,'cleanup.json'), JSON.stringify({ status:'PASS', localOnly:true, stoppedAt:new Date().toISOString() }));
  console.log('Owned local CUA stack stopped.');
}
process.on('SIGINT',()=>cleanup().then(()=>process.exit(0)).catch(()=>process.exit(1)));
process.on('SIGTERM',()=>cleanup().then(()=>process.exit(0)).catch(()=>process.exit(1)));
try {
  server=http.createServer(async(req,res)=>{
    try {
      const pathname = new URL(req.url,uiOrigin).pathname;
      if (pathname==='/runtime-config.js') { res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});res.end('window.__NEXERP_CONFIG__='+JSON.stringify(publicConfig)+';');return; }
      if (pathname==='/test-sdk.js') { res.writeHead(200,{'Content-Type':'application/javascript'});res.end(await readFile(join(root,'node_modules/@supabase/supabase-js/dist/umd/supabase.js')));return; }
      const relative = pathname==='/'?'index.html':decodeURIComponent(pathname).slice(1);
      if (!allowed.has(relative) && !/^assets\/[A-Za-z0-9_.-]+$/u.test(relative)) throw new Error();
      const path=resolve(root,'dist',relative);if(!path.startsWith(join(root,'dist')+sep))throw new Error();
      let body=await readFile(path);
      if(relative==='index.html')body=body.toString().replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js[^"']*/u,'/test-sdk.js');
      res.writeHead(200,{'Content-Type':(types[extname(path)]||'application/octet-stream')+'; charset=utf-8','Cache-Control':'no-store'});res.end(body);
    } catch { res.writeHead(404);res.end(); }
  });
  server.listen(4174,'127.0.0.1');await once(server,'listening');
  console.log('Starting isolated local Auth/PostgREST fixture.');
  stack=await startBrowserStack({dockerBin,uiOrigin});
  publicConfig={url:stack.apiUrl,publishableKey:stack.publicKey,uiMode:'ai-social'};
  database=new pg.Client({connectionString:stack.dbUrl});await database.connect();
  // A real-Page bootstrap belongs to its separately reviewed production flow,
  // not an empty synthetic schema before this harness creates its actors.
  const skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const migrations=(await readdir(join(root,'supabase/migrations'))).filter(f=>f.endsWith('.sql')&&!skip.has(f)).sort();
  for(const file of migrations){await database.query('BEGIN');try{await database.query(await readFile(join(root,'supabase/migrations',file),'utf8'));await database.query('COMMIT');}catch(e){await database.query('ROLLBACK');throw Object.assign(new Error('Local migration failed: '+file),{code:e.code});}}
  const org=randomUUID(), role=randomUUID(), limitedRole=randomUUID();
  await database.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3)',[org,'SYNTHETIC Two-module CUA','synthetic-cua-'+randomUUID()]);
  const admin=createClient(stack.apiUrl,stack.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const actors=[];
  for(const [label,email] of [['operator','two-module-owner@example.invalid'],['limited','two-module-limited@example.invalid']]){
    const password='Synthetic!'+randomBytes(15).toString('hex');
    const created=await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{organization_id:org},user_metadata:{first_name:'SYNTHETIC',last_name:label}});
    assert.equal(created.error,null,'Local synthetic Auth creation');
    await database.query("UPDATE public.profiles SET organization_id=$1,status='active' WHERE id=$2",[org,created.data.user.id]);
    actors.push({label,email,password,id:created.data.user.id});
  }
  await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$3,'Synthetic all permission operator'),($2,$3,'Synthetic limited employee')",[role,limitedRole,org]);
  await database.query('INSERT INTO public.role_permissions(role_id,permission_code) SELECT $1,code FROM public.permissions',[role]);
  await database.query("INSERT INTO public.role_permissions(role_id,permission_code) VALUES($1,'dashboard.view')",[limitedRole]);
  for(const [actor,id]of [[actors[0],role],[actors[1],limitedRole]])await database.query('INSERT INTO public.user_roles(user_id,role_id) VALUES($1,$2)',[actor.id,id]);
  await database.query("INSERT INTO public.facebook_pages(organization_id,name,external_page_id) VALUES($1,'SYNTHETIC Page A','12345'),($1,'SYNTHETIC Page B','67890')",[org]);
  const product=randomUUID(),warehouse=randomUUID();
  await database.query("INSERT INTO public.products(id,organization_id,sku,name,sale_price,discount_price,is_active) VALUES($1,$2,'SYNTHETIC-CUA-BOX','Зохиомол хайрцаг',12345,10000,true)",[product,org]);
  await database.query("INSERT INTO public.warehouses(id,organization_id,name) VALUES($1,$2,'SYNTHETIC warehouse')",[warehouse,org]);
  await database.query('INSERT INTO public.inventory_balances(organization_id,warehouse_id,product_id,quantity) VALUES($1,$2,$3,7)',[org,warehouse,product]);
  // New fixture organizations are created after migrations. The migration seed
  // covers existing organizations only, so UPDATE alone silently affects zero.
  const enabledFlags=['momo_ai_ui','momo_ai_grounded_search','social_inbox_ui','social_inbox_read','social_inbox_ai_draft'];
  const disabledFlags=['social_inbox_reply_send','social_inbox_order_create'];
  for(const key of [...enabledFlags,...disabledFlags])await database.query('INSERT INTO public.feature_flags(organization_id,key,enabled) VALUES($1,$2,$3) ON CONFLICT (organization_id,key) DO UPDATE SET enabled=excluded.enabled',[org,key,enabledFlags.includes(key)]);
  const flagRows=(await database.query('SELECT key,enabled FROM public.feature_flags WHERE organization_id=$1',[org])).rows;
  assert.equal(flagRows.length,7,'Exactly seven local fixture flags');
  assert.deepEqual(flagRows.filter(row=>row.enabled).map(row=>row.key).sort(),enabledFlags.slice().sort());
  assert.deepEqual(flagRows.filter(row=>!row.enabled).map(row=>row.key).sort(),disabledFlags.slice().sort());
  await database.query("NOTIFY pgrst,'reload schema'");
  await writeFile(statePath,JSON.stringify({schemaVersion:1,scope:'local-synthetic-only',uiOrigin,publicConfig,projectId:stack.projectId,organizationId:org,actors,stopPath,migrations:migrations.length},null,2),{mode:0o600});
  timer=setInterval(async()=>{try{await access(stopPath);await cleanup();process.exit(0);}catch{}},1000);
  console.log(JSON.stringify({ready:true,url:uiOrigin,privateStatePath:statePath,stopMarker:stopPath,migrations:migrations.length,backend:'real local GoTrue/PostgREST/PG15',inboxProvider:'explicit localhost socialMock only'}));
} catch(error) {
  console.error(JSON.stringify({ready:false,stage:error.message,code:error.code||null}));
  await cleanup().catch(()=>{});process.exitCode=1;
}
