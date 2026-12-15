// Real local GoTrue/PostgREST/PostgreSQL15/Mailpit acceptance. Synthetic data only.
import test from'node:test';import assert from'node:assert/strict';import{randomUUID,randomBytes}from'node:crypto';import{readFile,readdir}from'node:fs/promises';import{resolve,join}from'node:path';import pg from'pg';import{createClient}from'@supabase/supabase-js';
import{startBrowserStack}from'./helpers/local-browser-stack.mjs';import{createInviteHandler}from'../supabase/functions/invite-user/handler.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('Manager and Head invitation uses real local Auth mail password setup and scoped employee linking',{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:360000},async t=>{
 let stack,db,stage='start',actor,employeeRole,managerRole,headRole,canonicalEmployee,org,head,manager,admin,handler,invitedHead,invitedManager;
 const credentials=[],actors={},events=[],tag=randomUUID().replaceAll('-','').slice(0,10),uiOrigin='http://127.0.0.1:4173';
 const check=(ok,name)=>{if(!ok)throw new Error(name);};
 const safeError=e=>Object.assign(new Error('Local invitation acceptance failed at '+stage),{code:/^[A-Z0-9]{3,12}$/u.test(e?.code??'')?e.code:'local_acceptance_failed'});
 const client=()=>createClient(stack.apiUrl,stack.publicKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 const call=async(client,name,args={})=>{const r=await client.rpc(name,args);check(!r.error,'RPC rejected: '+name);return r.data;};
 const emailCount=async()=>{const r=await fetch(stack.mailUrl+'/api/v1/messages',{signal:AbortSignal.timeout(5000)});check(r.ok,'Mailpit unavailable');const v=await r.json();return v.total;};
 const send=async(who,body,customHandler=handler)=>{const r=await customHandler(new Request(stack.apiUrl+'/functions/v1/invite-user',{method:'POST',headers:{Origin:uiOrigin,Authorization:'Bearer '+actors[who].token,'Content-Type':'application/json'},body:JSON.stringify(body)}));const v=await r.json();for(const value of credentials)check(!JSON.stringify(v).includes(value),'Credential response leak');return{status:r.status,body:v};};
 const body=(email,role=employeeRole)=>({email,firstName:'SYNTHETIC',lastName:'Invited',phone:'00000001',department:'Sales',position:'SYNTHETIC local employee',startDate:'2026-01-01',active:true,roleId:role});
 const createActor=async(name,roleId)=>{const email=name+'.'+tag+'@example.invalid',password='Synthetic!'+randomBytes(18).toString('hex');credentials.push(password);const r=await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{organization_id:org}});check(!r.error&&r.data?.user?.id,'Synthetic Auth user creation failed');const id=r.data.user.id;await db.query("update public.profiles set organization_id=$1,status='active',department='Sales',first_name='SYNTHETIC',last_name=$3 where id=$2",[org,id,name]);if(roleId)await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[id,roleId]);const sdk=client(),login=await sdk.auth.signInWithPassword({email,password});check(!login.error&&login.data?.session?.access_token,'Synthetic login failed');const token=login.data.session.access_token;credentials.push(token);actors[name]={id,email,password,sdk,token,sessionId:JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString()).session_id};return id;};
 const readInviteToken=async email=>{const end=Date.now()+10000;while(Date.now()<end){const inbox=await(await fetch(stack.mailUrl+'/api/v1/messages',{signal:AbortSignal.timeout(5000)})).json();for(const item of inbox.messages??[]){if(!(item.To??[]).some(to=>to.Address?.toLowerCase()===email.toLowerCase()))continue;const mail=await(await fetch(stack.mailUrl+'/api/v1/message/'+encodeURIComponent(item.ID),{signal:AbortSignal.timeout(5000)})).json();for(const entry of String(mail.HTML??'').matchAll(/href="([^"]+)"/gu)){const link=entry[1].replaceAll('&amp;','&');let url;try{url=new URL(link);}catch{continue;}if(url.origin!==stack.apiUrl||url.searchParams.get('type')!=='invite')continue;const token=url.searchParams.get('token');check(Boolean(token),'Invite token missing');credentials.push(link,token);return token;}}await sleep(100);}throw new Error('Local invitation email missing');};
 try{
  stack=await startBrowserStack({dockerBin,uiOrigin});credentials.push(stack.serviceKey,stack.publicKey);
  db=new pg.Client({connectionString:stack.dbUrl});await db.connect();admin=createClient(stack.apiUrl,stack.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  stage='local migrations';
  const skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']),dir=join(root,'supabase/migrations');
  for(const f of(await readdir(dir)).filter(f=>f.endsWith('.sql')&&!skip.has(f)).sort()){await db.query('begin');try{await db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/gu,'\n'));await db.query('commit');}catch(e){await db.query('rollback');stage='migration '+f;throw e;}}
  stage='synthetic organization and presets';
  org=randomUUID();await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[org,'SYNTHETIC invitation org','synthetic-'+tag]);await db.query('select public.provision_default_roles($1)',[org]);await db.query('select momo_employee_private.seed_presets($1)',[org]);
  const rs=(await db.query('select id,name,preset_key from public.roles where organization_id=$1',[org])).rows,coreAdmin=rs.find(r=>r.name==='Admin').id;managerRole=rs.find(r=>r.preset_key==='manager').id;headRole=rs.find(r=>r.preset_key==='department_head').id;canonicalEmployee=rs.find(r=>r.preset_key==='employee').id;
  // Explicit isolated trust fixture. Never upgrades existing/hosted employees.
  stage='synthetic actual role grants';
  await db.query('update public.roles set hierarchy_level=2 where id=$1',[managerRole]);await db.query('update public.roles set hierarchy_level=1 where id=$1',[headRole]);
  for(const role of[managerRole,headRole])for(const code of['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete','leads.read','leads.create','social.tasks.read'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2) on conflict do nothing',[role,code]);
  stage='synthetic supervisor social scopes';
  await db.query("insert into public.role_permission_scopes(role_id,permission_code,scope) select $1,permission_code,case when permission_code='social.attendance.clock' then 'own' else 'organization' end from public.role_permissions where role_id=$1 and left(permission_code,7)='social.' on conflict(role_id,permission_code) do update set scope=excluded.scope",[coreAdmin]);
  stage='synthetic Auth users and explicit delegation';
  const owner=await createActor('owner',coreAdmin);await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2)',[org,owner]);manager=await createActor('manager',managerRole);head=await createActor('head',headRole);
  await call(actors.owner.sdk,'settings_save_delegation',{payload:{principal_id:manager,allowed_codes:['leads.read','leads.create','social.tasks.read'],departments:['Sales'],employee_ids:[]}});
  await call(actors.manager.sdk,'settings_save_delegation',{payload:{principal_id:head,allowed_codes:['leads.read','leads.create','social.tasks.read'],departments:['Sales'],employee_ids:[]}});
  const role=await call(actors.manager.sdk,'settings_save_role',{payload:{name:'SYNTHETIC scoped employee '+tag,description:'Local acceptance only',permission_codes:['leads.read'],scopes:{},hierarchy_level:0,scope_department:'Sales'}});employeeRole=role.id;
  const env={SUPABASE_URL:stack.apiUrl,SUPABASE_ANON_KEY:stack.publicKey,SUPABASE_SERVICE_ROLE_KEY:stack.serviceKey,ERP_INVITE_REDIRECT_URL:uiOrigin+'/?setup=1'};
  handler=createInviteHandler({createClient,env,logger:e=>events.push(e.stage)});
  stage='manager scoped invite';
  await t.test('Manager scoped invite reaches local email and persists exact organization department and role',async()=>{
   const email='manager.employee.'+tag+'@example.invalid',r=await send('manager',body(email));check(r.status===200&&r.body.ok===true,'Manager invitation rejected');invitedManager=r.body.userId;
   const p=(await db.query('select organization_id,department,status,employment_start_date::text start from public.profiles where id=$1',[invitedManager])).rows[0];assert.deepEqual(p,{organization_id:org,department:'Sales',status:'active',start:'2026-01-01'});assert.deepEqual((await db.query('select role_id,assigned_by from public.user_roles where user_id=$1',[invitedManager])).rows,[{role_id:employeeRole,assigned_by:manager}]);check(Boolean(await readInviteToken(email)),'Manager invite mail missing');
  });
  stage='head scoped invite and team';
  await t.test('Head new employee is attached only to authorized team and employee_invited audit',async()=>{
   const email='head.employee.'+tag+'@example.invalid',r=await send('head',body(email));check(r.status===200&&r.body.ok===true,'Head invitation rejected');invitedHead=r.body.userId;
   const team=(await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[head])).rows[0].employee_ids;assert.deepEqual(team,[invitedHead]);const context=await call(actors.head.sdk,'settings_role_context');check(context.scope.employee_ids.includes(invitedHead),'New Head team member missing');
   const audit=(await db.query("select actor_id,record_id,details->>'department' department from momo_employee_private.audit where action='employee_invited' and record_id=$1",[invitedHead])).rows;assert.deepEqual(audit,[{actor_id:head,record_id:invitedHead,department:'Sales'}]);
  });
  stage='local mail invitation password setup login';
  await t.test('Invited employee verifies real Auth link sets password and signs in with bounded permissions',async()=>{
   const email='head.employee.'+tag+'@example.invalid',token=await readInviteToken(email),sdk=client(),verified=await sdk.auth.verifyOtp({token_hash:token,type:'invite'});check(!verified.error&&verified.data?.session?.user?.id===invitedHead,'Invite verification failed');if(verified.data.session.access_token)credentials.push(verified.data.session.access_token);
   const password='Invited!'+randomBytes(18).toString('hex');credentials.push(password);check(!(await sdk.auth.updateUser({password})).error,'Password setup failed');await sdk.auth.signOut();const login=await sdk.auth.signInWithPassword({email,password});check(!login.error&&login.data?.user?.id===invitedHead,'Invited employee login failed');credentials.push(login.data.session.access_token);
   check(await call(sdk,'has_permission',{required_permission:'leads.read'})===true,'Assigned permission missing');check(await call(sdk,'has_permission',{required_permission:'finance.view'})===false,'Finance permission leaked');check((await call(sdk,'settings_access_context')).can_invite===false,'Employee invitation authority leaked');
  });
  stage='scope rejection before email';
  await t.test('Wrong department and higher Admin role never create Auth users or mail',async()=>{
   const n=await emailCount(),users=(await db.query('select count(*)::int n from auth.users')).rows[0].n;for(const input of[{...body('wrong.department.'+tag+'@example.invalid'),department:'Other'},body('wrong.admin.'+tag+'@example.invalid',coreAdmin)]){const r=await send('head',input);check(r.status===403,'Forbidden invitation accepted');}
   assert.equal(await emailCount(),n);assert.equal((await db.query('select count(*)::int n from auth.users')).rows[0].n,users);
  });
  stage='exact duplicate email metacharacters';
  await t.test('Valid underscore email is not blocked by a different matching wildcard address',async()=>{
   const existing='axb.'+tag+'@example.invalid',target='a_b.'+tag+'@example.invalid',r=await admin.auth.admin.createUser({email:existing,email_confirm:true});check(!r.error,'Synthetic collision user failed');const result=await send('manager',body(target));check(result.status===200,'Wildcard email collision blocked exact distinct email');const n=await emailCount(),again=await send('manager',body(target));check(again.status===409&&again.body.code==='duplicate_user','Exact duplicate was not rejected');assert.equal(await emailCount(),n);
  });
  stage='canonical Employee bounded invitation';
  await t.test('Manager and Head invite canonical Employee through a bounded derived role without changing preset or existing staff',async()=>{
   const before=(await db.query('select permission_code from public.role_permissions where role_id=$1 order by permission_code',[canonicalEmployee])).rows;
   for(const who of['manager','head']){const context=await call(actors[who].sdk,'settings_role_context');check(context.invitation_role_ids.includes(canonicalEmployee),'Canonical Employee not available for scoped invitation');check(!context.allowed_role_ids.includes(canonicalEmployee),'Whole Employee role unexpectedly assignable');const result=await send(who,body('bounded.'+who+'.'+tag+'@example.invalid',canonicalEmployee));check(result.status===200,'Bounded canonical Employee invitation rejected');const id=result.body.userId,effective=(await db.query('select r.id,r.hierarchy_level,r.scope_department from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=$1',[id])).rows;check(effective.length===1&&effective[0].id!==canonicalEmployee&&effective[0].hierarchy_level===0&&effective[0].scope_department==='Sales','Unexpected derived employee role');const codes=(await db.query('select permission_code from public.role_permissions where role_id=$1 order by permission_code',[effective[0].id])).rows.map(r=>r.permission_code);assert.deepEqual(codes,['social.tasks.read']);const scopes=(await db.query('select scope from public.role_permission_scopes where role_id=$1',[effective[0].id])).rows;assert.deepEqual(scopes,[{scope:'own'}]);if(who==='head'){const team=(await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[head])).rows[0].employee_ids;check(team.includes(id)&&team.includes(invitedHead)&&!team.includes(invitedManager),'Head bounded employee team linking mismatch');}}
   assert.deepEqual((await db.query('select permission_code from public.role_permissions where role_id=$1 order by permission_code',[canonicalEmployee])).rows,before);
  });
  stage='future Manager Head appointment defaults';
  await t.test('Future Manager-to-Head appointment enables bounded invites and explicit or upstream revocation survives reappointment',async()=>{
   const appointed=[];
   for(const[who,role,supervisor]of[['futuremanager',managerRole,'owner'],['futurehead',headRole,'futuremanager']]){
    const id=await createActor(who,canonicalEmployee);
    await call(actors[supervisor].sdk,'assign_user_role',{target_user_id:id,target_role_id:role});
    const config=(await db.query('select configured_by,allowed_codes,departments,employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[id])).rows[0];
    check(Boolean(config),'Appointment did not initialize bounded invitation default');check(config.configured_by===actors[supervisor].id,'Appointment default supervisor mismatch');assert.deepEqual(config.departments,['Sales']);assert.deepEqual(config.employee_ids,[]);
    const held=(await db.query('select distinct rp.permission_code code from public.user_roles ur join public.roles r on r.id=ur.role_id and r.is_active join public.role_permissions rp on rp.role_id=r.id where ur.user_id=$1',[id])).rows.map(r=>r.code);
    const upstream=(await db.query('select unnest(momo_employee_private.grantable_codes($1)) code',[actors[supervisor].id])).rows.map(r=>r.code);
    check(config.allowed_codes.length>0&&config.allowed_codes.every(c=>held.includes(c)&&upstream.includes(c)),'Default exceeds held or supervisor-authorized grants');check(!config.allowed_codes.some(c=>['settings.system_manage','settings.manage','users.manage','reports.manage','social.technical.manage'].includes(c)),'Protected system grant entered appointment default');
    const context=await call(actors[who].sdk,'settings_role_context');check(context.invitation_role_ids.includes(canonicalEmployee),'New Manager/Head cannot invite bounded Employee');
    const result=await send(who,body('future.invited.'+who+'.'+tag+'@example.invalid',canonicalEmployee));check(result.status===200&&result.body.ok===true,'Future appointment Employee invite failed');
    const target=result.body.userId,profile=(await db.query('select department,organization_id from public.profiles where id=$1',[target])).rows[0];assert.deepEqual(profile,{department:'Sales',organization_id:org});
    const after=(await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[id])).rows[0].employee_ids;if(who==='futurehead')assert.deepEqual(after,[target]);else assert.deepEqual(after,[]);
    const employee=(await db.query('select hierarchy_level from public.roles r join public.user_roles ur on ur.role_id=r.id where ur.user_id=$1',[target])).rows[0];assert.equal(employee.hierarchy_level,0);assert.equal((await db.query('select count(*)::int n from momo_employee_private.delegation_configs where principal_id=$1',[target])).rows[0].n,0);
    appointed.push({who,id,role,after});
   }
   // The service-only Head provisioner is a separate appointment entry point.
   const headEmail='future.invited.head.'+tag+'@example.invalid',headInvite=await send('futuremanager',body(headEmail,headRole));check(headInvite.status===200,'Future Manager could not invite Head through service path');
   const hId=headInvite.body.userId,hConfig=(await db.query('select configured_by,departments,employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[hId])).rows[0];assert.deepEqual(hConfig,{configured_by:actors.futuremanager.id,departments:['Sales'],employee_ids:[]});
   const headSdk=client(),headToken=await readInviteToken(headEmail),verified=await headSdk.auth.verifyOtp({token_hash:headToken,type:'invite'});check(!verified.error&&verified.data?.session?.user?.id===hId,'New Head local Auth acceptance failed');const token=verified.data.session.access_token;credentials.push(token);actors.invitedfuturehead={id:hId,email:headEmail,sdk:headSdk,token,sessionId:JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString()).session_id};
   const hEmployee=await send('invitedfuturehead',body('future.head.employee.'+tag+'@example.invalid',canonicalEmployee));check(hEmployee.status===200,'Newly invited Head could not invite bounded Employee');assert.deepEqual((await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[hId])).rows[0].employee_ids,[hEmployee.body.userId]);
   for(const{who,id,role,after}of appointed){
    await call(actors.owner.sdk,'settings_save_delegation',{payload:{principal_id:id,allowed_codes:[],departments:['Sales'],employee_ids:after}});
    await call(actors.owner.sdk,'assign_user_role',{target_user_id:id,target_role_id:role});
    const retained=(await db.query('select allowed_codes,departments,employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[id])).rows[0];assert.deepEqual(retained,{allowed_codes:[],departments:['Sales'],employee_ids:after});
    const count=await emailCount(),rejected=await send(who,body('future.revoked.'+who+'.'+tag+'@example.invalid',canonicalEmployee));check(rejected.status===403,'Reappointment resurrected revoked invitation rights');assert.equal(await emailCount(),count);
    if(who==='futuremanager'){const before=await emailCount(),upstream=await send('futurehead',body('future.upstream.revoked.'+tag+'@example.invalid',canonicalEmployee));check(upstream.status===403,'Upstream revoked Manager still authorizes Head invitation');assert.equal(await emailCount(),before);}
   }
  });
  stage='service postcheck revoked invitation authority';
  await t.test('Revocation after Auth email preserves pending identity without role and requests reconciliation',async()=>{
   const target='revoked.'+tag+'@example.invalid';let revokedId;const bridge=(url,key,options)=>{const sdk=createClient(url,key,options);if(key!==stack.serviceKey)return sdk;const original=sdk.auth.admin.inviteUserByEmail.bind(sdk.auth.admin);sdk.auth.admin.inviteUserByEmail=async(...args)=>{const r=await original(...args);revokedId=r.data?.user?.id;await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[actors.head.sessionId]);return r;};return sdk;};
   const guarded=createInviteHandler({createClient:bridge,env,logger:e=>events.push(e.stage)}),r=await send('head',body(target),guarded);check(r.status===500&&r.body.code==='profile_provisioning_failed'&&r.body.reconciliationRequired===true,'Revoked invitation was not rejected at provisioning');check(Boolean(revokedId),'Expected pending Auth identity');assert.equal((await db.query('select count(*)::int n from public.user_roles where user_id=$1',[revokedId])).rows[0].n,0);check((await db.query('select status from public.profiles where id=$1',[revokedId])).rows[0].status!=='active','Failed invitation accidentally enabled employee');
   const c=(await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[head])).rows[0];check(!c.employee_ids.includes(revokedId),'Failed invitation leaked into team');
  });
 }catch(e){throw safeError(e);}finally{for(const a of Object.values(actors))await a.sdk.auth.signOut().catch(()=>{});if(db)await db.end();if(stack)await stack.stop();}
});
