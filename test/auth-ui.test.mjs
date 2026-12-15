import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';

const source = readFileSync(new URL('../dist/auth.js', import.meta.url), 'utf8');
const SESSION = { user: { id: 'fixture-user', email: 'fixture@example.invalid' }, access_token: 'fixture.jwt.not-a-real-token' };
const REVIEWER = { user: { id: 'fixture-reviewer', email: 'reviewer@example.invalid' }, access_token: 'reviewer.fixture.token' };
const flush = async () => { await new Promise(done => setImmediate(done)); await new Promise(done => setTimeout(done, 2)); };
const plain = value => JSON.parse(JSON.stringify(value));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

class Element {
  constructor() { this.hidden = true; this.disabled = false; this.textContent = ''; this.value = ''; this.elements = {}; this.children = []; this.attributes = new Map(); this.listeners = new Map(); this.nodes = new Map(); }
  querySelector(selector) { if (!this.nodes.has(selector)) this.nodes.set(selector, new Element()); return this.nodes.get(selector); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  removeAttribute(key) { this.attributes.delete(key); }
  addEventListener(type, handler) { this.listeners.set(type, handler); }
  appendChild(child) { this.children.push(child); return child; }
  focus() {}
  async emit(type) { return this.listeners.get(type)?.({ preventDefault() {} }); }
}

function fixture(options = {}) {
  const elements = new Map();
  const document = { body: new Element(), title: 'Synthetic ERP', querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, new Element()); return elements.get(selector);
  }, createElement() { return new Element(); } };
  for (const selector of ['#login-form', '#reset-password-form', '#setup-password-form']) {
    const element = document.querySelector(selector);
    for (const key of ['email', 'password', 'confirmPassword']) element.elements[key] = new Element();
    element.elements.email.value = 'fixture@example.invalid';
    element.elements.password.value = 'synthetic-valid-password';
    element.elements.confirmPassword.value = 'synthetic-valid-password';
  }
  let authCallback;
  const calls = { create: [], signIn: [], reset: [], update: [], signOut: [], queries: [], rpc: [], fetch: [], reload: 0, history: [] };
  const resultFor = async table => {
    calls.queries.push(table);
    if (table === 'profiles') return options.profileResult ?? { data: { organization_id: 'fixture-org', first_name: 'Synthetic', last_name: 'Person', email: SESSION.user.email, status: options.inactive ? 'inactive' : 'active' } };
    if (table === 'user_roles') return options.roleError?{error:{code:'42501'}}:{ data: options.assignments ?? (options.noRoles ? [] : [{ roles: { name: options.roleName??'Synthetic role', is_active: options.roleActive ?? true, role_permissions: (options.permissions ?? ['orders.read']).map(permission_code => ({permission_code})) } }]) };
    if (table === 'organizations') return { data: { name: 'Synthetic organization' } };
    throw new Error('Unexpected fixture query.');
  };
  const session = () => calls.create[0]?.[2]?.auth?.storageKey && options.recoverySession !== undefined
    ? options.recoverySession : options.session ?? null;
  const client = {
    async rpc(name) {
      calls.rpc.push(name);
      if (name === 'is_settings_owner') return options.ownerProof ? options.ownerProof() : { data: options.settingsOwner === true };
      if (name === 'settings_access_context') return options.settingsProof ? options.settingsProof() : {data:{actor_id:SESSION.user.id,organization_id:'fixture-org',can_manage:options.settingsOwner===true,is_global_admin:options.settingsOwner===true,management_level:options.settingsOwner?4:0}};
      if (name === 'report_access_capabilities') return options.reportProof ? options.reportProof() : { data: options.reportCapabilities ?? {can_view:false,can_edit:false,can_manage:false} };
      throw new Error('Unexpected fixture RPC.');
    },
    from(table) { const query = {
      select() { return query; }, eq() { return query; }, single() { return resultFor(table); }, maybeSingle() { return resultFor(table); },
      then(yes, no) { return resultFor(table).then(yes, no); },
    }; return query; },
    auth: {
      async getSession() { if (options.getSession) return options.getSession(); return { data: { session: session() } }; },
      async signInWithPassword(value) { calls.signIn.push(value); if (options.signIn) return options.signIn(value); return { data: { session: SESSION } }; },
      async resetPasswordForEmail(...args) { calls.reset.push(args); if (options.reset) return options.reset(...args); return {}; },
      async updateUser(value) { calls.update.push(value); if (options.update) return options.update(value); return {}; },
      async signOut(value) { calls.signOut.push(value); if (options.signOutEmitsEvent) authCallback?.('SIGNED_OUT', null); return {}; },
      onAuthStateChange(callback) { authCallback = callback; return { data: { subscription: { unsubscribe() {} } } }; },
    },
  };
  const location = { origin: 'https://synthetic-erp.example.invalid', pathname: '/', search: options.search ?? '', hash: options.hash ?? '', reload() { calls.reload++; } };
  const storage = options.storage ?? new Map();
  const window = { __NEXERP_CONFIG__: options.config ?? { url: 'https://synthetic-supabase.example.invalid', publishableKey: 'sb_publishable_fixture_only_12345678' },
    crypto: { randomUUID }, sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    supabase: { createClient(...args) { calls.create.push(args); return client; } } };
  const sandbox = { document, window, location, history: { replaceState(...args) { calls.history.push(args); } },
    URL, URLSearchParams, atob, AbortSignal, setTimeout, clearTimeout, confirm: () => true,
    FormData: class { constructor(form) { this.form = form; } get(key) { return this.form.elements[key]?.value; } },
    fetch: async (...args) => { calls.fetch.push(args); return options.fetch ? options.fetch(...args) : new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } }); },
  };
  runInNewContext(source, sandbox);
  return { window, document, calls, options, client, storage, node: selector => document.querySelector(selector),
    emitAuth: (event, data = SESSION) => authCallback?.(event, data) };
}

test('active authenticated profile loads app once and exposes only assigned permissions', async () => {
  const f = fixture({ session: SESSION }); await flush();
  assert.equal(f.node('#auth-gate').hidden, true);
  assert.equal(f.document.body.className, 'auth-ready');
  assert.equal(f.window.nexerpAuth.profile.organizationId, 'fixture-org');
  assert.equal(f.window.nexerpAuth.can('orders.read'), true);
  assert.equal(f.window.nexerpAuth.can('users.manage'), false);
  assert.deepEqual(f.document.body.children.map(node => node.src), ['app.js']);
});

test('protected settings and report administration require server owner proof even with raw Admin grants', async () => {
  const permissions = ['orders.read', 'reports.edit', 'users.manage', 'settings.manage', 'reports.manage'];
  for (const settingsOwner of [false, true]) {
    const f = fixture({ session: SESSION, permissions, settingsOwner }); await flush();
    assert.equal(f.window.nexerpAuth.settingsOwner, settingsOwner);
    assert.equal(f.window.nexerpAuth.can('reports.edit'), true);
    for (const code of ['users.manage', 'settings.manage', 'reports.manage']) assert.equal(f.window.nexerpAuth.can(code), settingsOwner);
    assert.deepEqual(f.calls.rpc, ['is_settings_owner', 'settings_access_context', 'report_access_capabilities']);
  }
});

test('disabled roles retain assignments without exposing their UI permissions', async () => {
  const f=fixture({session:SESSION,roleActive:false,permissions:['orders.read','settings.manage'],settingsOwner:true});await flush();
  assert.equal(f.node('#auth-gate').hidden,true);
  assert.equal(f.window.nexerpAuth.can('orders.read'),false);
  assert.equal(f.window.nexerpAuth.can('settings.manage'),false);
  assert.equal(f.window.nexerpAuth.employeeAccess,false);
  assert.equal(f.window.nexerpAuth.profile.roleName,'Идэвхгүй эрх');
});

test('mixed role assignments expose only enabled grants and keep reviewer isolation', async () => {
  const assignments=[{roles:{name:'Disabled',is_active:false,role_permissions:[{permission_code:'finance.manage'}]}},
    {roles:{name:'Employee',is_active:true,role_permissions:[{permission_code:'orders.read'}]}}];
  const f=fixture({session:SESSION,assignments});await flush();
  assert.equal(f.window.nexerpAuth.can('orders.read'),true);
  assert.equal(f.window.nexerpAuth.can('finance.manage'),false);
  assert.equal(f.window.nexerpAuth.profile.roleName,'Employee');
  const reviewer=fixture({session:SESSION,assignments:[...assignments,{roles:{name:'Meta App Reviewer',is_active:false,role_permissions:[]}}]});await flush();
  assert.equal(reviewer.window.nexerpAuth.employeeAccess,false);
});

test('explicit authorization refresh invalidates a live UI after role disable', async () => {
  const f=fixture({session:SESSION});await flush();
  const previous=f.window.nexerpAuth;f.options.roleActive=false;
  await previous.refreshAuthorization();
  assert.equal(f.window.nexerpAuth,undefined);
  assert.equal(f.calls.reload,1);
});

const settingsProof=(level,extra={})=>({actor_id:SESSION.user.id,organization_id:'fixture-org',can_manage:level>0,is_global_admin:level>=3,management_level:level,...extra});
test('scoped Settings proof enables head navigation without global management grants', async()=>{
  const f=fixture({session:SESSION,permissions:['orders.read','users.manage','settings.manage'],settingsProof:async()=>({data:settingsProof(1)})});await flush();
  assert.equal(f.window.nexerpAuth.settingsAccess,true);
  assert.equal(f.window.nexerpAuth.settingsManagementLevel,1);
  assert.equal(f.window.nexerpAuth.settingsGlobalAdmin,false);
  assert.equal(f.window.nexerpAuth.settingsOwner,false);
  assert.equal(f.window.nexerpAuth.can('users.manage'),false);
  assert.equal(f.window.nexerpAuth.can('settings.manage'),false);
});
test('Director Settings proof permits explicit global management without fabricating owner identity',async()=>{
  const f=fixture({session:SESSION,permissions:['users.manage','settings.manage','reports.manage'],settingsProof:async()=>({data:settingsProof(3)})});await flush();
  assert.equal(f.window.nexerpAuth.settingsGlobalAdmin,true);
  assert.equal(f.window.nexerpAuth.settingsOwner,false);
  assert.equal(f.window.nexerpAuth.can('users.manage'),true);
  assert.equal(f.window.nexerpAuth.can('settings.manage'),true);
  assert.equal(f.window.nexerpAuth.can('reports.manage'),false);
});
test('mismatched and malformed scoped Settings proofs cannot expose administration',async()=>{
  for(const proof of [settingsProof(2,{actor_id:'another-user'}),settingsProof(2,{organization_id:'another-org'}),settingsProof(1,{is_global_admin:true}),settingsProof(0,{can_manage:true})]){
    const f=fixture({session:SESSION,settingsProof:async()=>({data:proof})});await flush();
    assert.equal(f.window.nexerpAuth.settingsAccess,false);
    assert.equal(f.window.nexerpAuth.settingsGlobalAdmin,false);
  }
});
test('scoped Settings revocation clears previously loaded private administration state',async()=>{
  let active=true;const f=fixture({session:SESSION,settingsProof:async()=>({data:settingsProof(active?2:0)})});await flush();
  const previous=f.window.nexerpAuth;active=false;await previous.refreshAuthorization();
  assert.equal(f.window.nexerpAuth,undefined);assert.equal(f.calls.reload,1);
});

test('owner proof errors fail closed without blocking ordinary authenticated access', async () => {
  for (const ownerProof of [async () => ({data:true,error:{message:'private'}}), async () => { throw new Error('private'); }]) {
    const f = fixture({session:SESSION,permissions:['orders.read','settings.manage'],ownerProof}); await flush();
    assert.equal(f.node('#auth-gate').hidden,true);assert.equal(f.window.nexerpAuth.settingsOwner,false);
    assert.equal(f.window.nexerpAuth.can('orders.read'),true);assert.equal(f.window.nexerpAuth.can('settings.manage'),false);
  }
});

test('a delayed owner proof cannot reopen private state after logout', async () => {
  const wait=deferred(),f=fixture({session:SESSION,ownerProof:()=>wait.promise});await flush();
  f.emitAuth('SIGNED_OUT',null);wait.resolve({data:true});await flush();
  assert.equal(f.window.nexerpAuth,undefined);assert.equal(f.node('#auth-gate').hidden,false);
  assert.equal(f.document.body.children.length,0);
});

test('ordinary token renewal keeps the same authorization identity for open report drafts', async () => {
  const f=fixture({session:SESSION,settingsOwner:true,permissions:['reports.view','settings.manage'],reportCapabilities:{can_view:true,can_edit:true,can_manage:true}});await flush();
  const before=f.window.nexerpAuth;f.emitAuth('TOKEN_REFRESHED');await flush();
  assert.equal(f.window.nexerpAuth,before);assert.equal(f.calls.reload,0);assert.equal(f.document.body.children.length,1);
});

test('periodic report assignment proof grants scoped access to a role-less employee', async () => {
  const f=fixture({session:SESSION,noRoles:true,reportCapabilities:{can_view:true,can_edit:true,can_manage:false}});await flush();
  assert.equal(f.window.nexerpAuth.can('periodic_reports.view'),true);
  assert.equal(f.window.nexerpAuth.can('periodic_reports.edit'),true);
  for(const code of ['periodic_reports.manage','reports.view','reports.edit','reports.manage','settings.manage'])assert.equal(f.window.nexerpAuth.can(code),false);
});

test('raw legacy report grants cannot manufacture periodic report capabilities', async () => {
  const f=fixture({session:SESSION,settingsOwner:true,permissions:['reports.view','reports.edit','reports.manage','periodic_reports.view','periodic_reports.edit','periodic_reports.manage']});await flush();
  for(const level of ['view','edit','manage'])assert.equal(f.window.nexerpAuth.can(`periodic_reports.${level}`),false);
  assert.equal(f.window.nexerpAuth.can('reports.view'),true);
});

test('invalid or failed periodic report proof denies only periodic access', async () => {
  const invalid=[null,[],true,{can_view:'true',can_edit:false,can_manage:false},{can_view:false,can_edit:true,can_manage:false},{can_view:true,can_edit:true,can_manage:true},{can_view:true,can_edit:false}];
  const proofs=[...invalid.map(data=>async()=>({data})),async()=>({data:{can_view:true,can_edit:true,can_manage:false},error:{code:'42501'}}),async()=>{throw new Error('private');}];
  for(const reportProof of proofs){
    const f=fixture({session:SESSION,permissions:['orders.read','reports.view'],reportProof});await flush();
    assert.equal(f.node('#auth-gate').hidden,true);assert.equal(f.window.nexerpAuth.can('orders.read'),true);
    assert.equal(f.window.nexerpAuth.can('reports.view'),true);
    for(const level of ['view','edit','manage'])assert.equal(f.window.nexerpAuth.can(`periodic_reports.${level}`),false);
  }
});

test('a delayed periodic proof cannot reopen state after logout', async () => {
  const wait=deferred(),f=fixture({session:SESSION,reportProof:()=>wait.promise});await flush();
  f.emitAuth('SIGNED_OUT',null);wait.resolve({data:{can_view:true,can_edit:true,can_manage:false}});await flush();
  assert.equal(f.window.nexerpAuth,undefined);assert.equal(f.document.body.children.length,0);
});

test('periodic report access changes clear private authorization on renewal', async () => {
  const f=fixture({session:SESSION,reportCapabilities:{can_view:true,can_edit:true,can_manage:false}});await flush();
  f.options.reportCapabilities={can_view:false,can_edit:false,can_manage:false};
  f.emitAuth('TOKEN_REFRESHED');await flush();assert.equal(f.window.nexerpAuth,undefined);assert.equal(f.calls.reload,1);
});

test('changed owner proof or permission grants on renewal clear private state', async () => {
  for(const changed of ['owner','grant']){
    const f=fixture({session:SESSION,settingsOwner:true,permissions:['reports.view','settings.manage']});await flush();
    if(changed==='owner')f.options.settingsOwner=false;else f.options.permissions=['reports.view'];
    f.emitAuth('TOKEN_REFRESHED');await flush();assert.equal(f.window.nexerpAuth,undefined);assert.equal(f.calls.reload,1);
  }
});

test('invalid login and thrown network errors show safe errors and release submit button', async () => {
  for (const signIn of [async () => ({ error: { message: 'private-provider-error' } }), async () => { throw new Error('private-provider-secret'); }]) {
    const f = fixture({ signIn }); await flush(); await f.node('#login-form').emit('submit');
    assert.equal(f.node('#login-form').querySelector('button[type="submit"]').disabled, false);
    assert.equal(f.node('#auth-error').hidden, false);
    assert.ok(!f.node('#auth-error').textContent.includes('private-provider'));
    assert.equal(f.window.nexerpAuth, undefined);
  }
});

test('concurrent login submit is deduplicated while the first request is pending', async () => {
  const wait = deferred(), f = fixture({ signIn: () => wait.promise }); await flush();
  const first = f.node('#login-form').emit('submit');
  await f.node('#login-form').emit('submit'); assert.equal(f.calls.signIn.length, 1);
  wait.resolve({ data: { session: SESSION } }); await first;
  assert.equal(f.node('#auth-gate').hidden, true);
});

test('reset request uses same-origin explicit recovery marker and non-enumerating success', async () => {
  const f = fixture(); await flush(); await f.node('#show-reset-password').emit('click');
  await f.node('#reset-password-form').emit('submit');
  assert.deepEqual(plain(f.calls.reset), [[SESSION.user.email, { redirectTo: 'https://synthetic-erp.example.invalid/?reset=1' }]]);
  assert.equal(f.node('#reset-success').hidden, false);
  assert.ok(f.node('#reset-success').textContent.includes('Хэрэв'));
  assert.equal(f.node('#reset-password-form').querySelector('button[type="submit"]').disabled, false);
});

test('reset/update network failures recover their form without printing provider secrets', async () => {
  const f = fixture({ session: SESSION, search: '?reset=1',
    reset: async () => { throw new Error('private-mail-provider-secret'); },
    update: async () => { throw new Error('private-password-provider-secret'); } });
  await flush(); await f.node('#reset-password-form').emit('submit'); await f.node('#setup-password-form').emit('submit');
  assert.equal(f.node('#reset-password-form').querySelector('button[type="submit"]').disabled, false);
  assert.equal(f.node('#setup-password-form').querySelector('button[type="submit"]').disabled, false);
  assert.ok(!f.node('#reset-error').textContent.includes('private-'));
  assert.ok(!f.node('#setup-error').textContent.includes('private-'));
});

test('a recovery event in a normal tab cancels pending authorization and cannot update the shared session', async () => {
  const wait = deferred(), f = fixture({ session: SESSION, profileResult: wait.promise });
  await flush(); f.emitAuth('PASSWORD_RECOVERY');
  wait.resolve({ data: { organization_id: 'fixture-org', status: 'active' } }); await flush();
  assert.equal(f.node('#setup-password-form').hidden, true);
  await f.node('#setup-password-form').emit('submit');
  assert.equal(f.calls.update.length, 0);
  assert.equal(f.calls.signOut.length, 0);
  assert.equal(f.window.nexerpAuth, undefined);
  assert.equal(f.document.body.children.length, 0);
  assert.equal(f.document.body.className, 'auth-pending');
});

test('explicit reset marker waits for password update before loading app; mismatch never calls update', async () => {
  const f = fixture({ session: SESSION, search: '?reset=1' }); await flush();
  assert.equal(f.node('#setup-password-form').hidden, false); assert.equal(f.calls.queries.length, 0);
  const form = f.node('#setup-password-form'); form.elements.confirmPassword.value = 'wrong-password';
  await form.emit('submit'); assert.equal(f.calls.update.length, 0);
  form.elements.confirmPassword.value = form.elements.password.value;
  await form.emit('submit');
  assert.equal(f.calls.update.length, 1); assert.equal(f.node('#auth-gate').hidden, true);
  assert.equal(f.calls.history[0][2], '/');
});

test('expired recovery link shows login and a bounded error without loading app', async () => {
  const f = fixture({ search: '?reset=1' }); await flush();
  assert.equal(f.node('#login-form').hidden, false);
  assert.ok(f.node('#auth-error').textContent.includes('хүчингүй'));
  assert.equal(f.document.body.children.length, 0);
});

test('an expired dashboard recovery callback without a reset marker cannot load an existing Admin', async () => {
  const f = fixture({ session: SESSION, recoverySession: null,
    hash: '#error=access_denied&error_code=otp_expired&error_description=expired' });
  await flush();
  assert.match(f.calls.create[0][2].auth.storageKey, /^momoerp-recovery-/u);
  assert.ok(f.node('#auth-error').textContent.includes('хугацаа дууссан'));
  assert.equal(f.calls.history[0][2], '/');
  assert.equal(f.calls.queries.length, 0);
  assert.equal(f.calls.signOut.length, 0);
  assert.equal(f.window.nexerpAuth, undefined);
});

test('an explicit reset URL with no callback session cannot change the shared user password', async () => {
  const f = fixture({ session: SESSION, recoverySession: null, search: '?reset=1' });
  await flush();
  await f.node('#setup-password-form').emit('submit');
  assert.equal(f.calls.update.length, 0);
  assert.equal(f.calls.queries.length, 0);
  assert.equal(f.node('#setup-password-form').hidden, true);
});

test('a valid recovery event keeps the reviewer isolated through reload and password confirmation', async () => {
  const f = fixture({ session: SESSION, recoverySession: REVIEWER, roleName: 'Meta App Reviewer',
    hash: '#access_token=fixture&refresh_token=fixture&type=recovery' });
  f.emitAuth('PASSWORD_RECOVERY', REVIEWER);
  await flush();
  assert.equal(f.node('#setup-password-form').hidden, false);
  assert.equal(f.calls.queries.length, 0);
  const storageKey = f.calls.create[0][2].auth.storageKey;
  const resumed = fixture({ session: SESSION, recoverySession: REVIEWER, roleName: 'Meta App Reviewer', storage: f.storage });
  await flush();
  assert.equal(resumed.calls.create[0][2].auth.storageKey, storageKey);
  assert.equal(resumed.node('#setup-password-form').hidden, false);
  resumed.options.recoverySession = SESSION;
  await resumed.node('#setup-password-form').emit('submit');
  assert.equal(resumed.calls.update.length, 0);
  resumed.options.recoverySession = REVIEWER;
  await resumed.node('#setup-password-form').emit('submit');
  assert.equal(resumed.calls.update.length, 1);
  assert.equal(resumed.window.nexerpAuth.profile.id, REVIEWER.user.id);
  assert.equal(resumed.window.nexerpAuth.employeeAccess, false);

  const reopened = fixture({ session: SESSION, recoverySession: REVIEWER, roleName: 'Meta App Reviewer', storage: f.storage });
  await flush();
  assert.equal(reopened.window.nexerpAuth.profile.id, REVIEWER.user.id);
  assert.equal(reopened.node('#setup-password-form').hidden, true);
  const admin = fixture({ session: SESSION });
  await flush();
  assert.equal(admin.window.nexerpAuth.profile.id, SESSION.user.id);
  assert.equal(admin.calls.create[0][2].auth.storageKey, undefined);
});

test('SIGNED_OUT clears authorization and reloads private app state', async () => {
  const f = fixture({ session: SESSION }); await flush(); f.emitAuth('SIGNED_OUT', null);
  assert.equal(f.window.nexerpAuth, undefined); assert.equal(f.node('#auth-gate').hidden, false);
  assert.equal(f.node('.app-shell').attributes.get('aria-hidden'), 'true'); assert.equal(f.calls.reload, 1);
});

test('late getSession or deferred SIGNED_IN cannot restore a signed-out user', async () => {
  const wait = deferred(), f = fixture({ getSession: () => wait.promise });
  f.emitAuth('SIGNED_IN'); f.emitAuth('SIGNED_OUT', null);
  wait.resolve({ data: { session: SESSION } }); await flush();
  assert.equal(f.window.nexerpAuth, undefined); assert.equal(f.calls.queries.length, 0);
  assert.equal(f.document.body.children.length, 0);
});

test('late initial session failure cannot hide a subsequent successful login', async () => {
  const wait = deferred(), f = fixture({ getSession: () => wait.promise });
  await f.node('#login-form').emit('submit');
  assert.equal(f.node('#auth-gate').hidden, true);
  wait.reject(new Error('private-stale-bootstrap-error')); await flush();
  assert.equal(f.document.body.className, 'auth-ready');
  assert.equal(f.node('#auth-gate').hidden, true);
  assert.equal(f.node('#auth-error').hidden, true);
  assert.equal(f.window.nexerpAuth.profile.id, SESSION.user.id);
});

test('manual logout plus SIGNED_OUT event schedules one reload and cannot reauthorize before navigation', async () => {
  const f = fixture({ session: SESSION, signOutEmitsEvent: true }); await flush();
  await f.node('#auth-profile').emit('click');
  f.emitAuth('SIGNED_OUT', null); f.emitAuth('SIGNED_IN'); await flush();
  assert.equal(f.calls.signOut.length, 1);
  assert.equal(f.calls.reload, 1);
  assert.equal(f.window.nexerpAuth, undefined);
  assert.equal(f.node('#auth-gate').hidden, false);
  assert.equal(f.document.body.className, 'auth-pending');
});

test('inactive employees and role-query errors remain denied with no private application', async () => {
  for (const options of [{ inactive: true }, { roleError: true }]) {
    const f = fixture({ session: SESSION, ...options }); await flush();
    assert.equal(f.window.nexerpAuth, undefined); assert.equal(f.document.body.children.length, 0);
    assert.equal(f.calls.signOut.length, 1); assert.equal(f.node('#auth-error').hidden, false);
  }
});

test('active role-less employee receives Social membership without business permissions', async () => {
  const f=fixture({session:SESSION,noRoles:true});await flush();
  assert.equal(f.window.nexerpAuth.employeeAccess,true);
  assert.equal(f.window.nexerpAuth.profile.roleName,'Ажилтан');
  assert.deepEqual(plain(f.window.nexerpAuth.permissions),[]);
  assert.equal(f.window.nexerpAuth.can('users.manage'),false);
  assert.equal(f.window.nexerpAuth.can('social_inbox.read'),false);
  assert.equal(f.calls.signOut.length,0);
  assert.equal(f.document.body.className,'auth-ready');
});

test('external Meta reviewer keeps existing review login without employee portal access', async () => {
  const f=fixture({session:SESSION,roleName:'Meta App Reviewer'});await flush();
  assert.equal(f.document.body.className,'auth-ready');
  assert.equal(f.window.nexerpAuth.employeeAccess,false);
  assert.equal(f.window.nexerpAuth.can('orders.read'),true);
});

test('missing/privileged frontend config fails closed before SDK construction', async () => {
  for (const config of [{}, { url: 'http://unsafe.example.invalid', publishableKey: 'sb_publishable_fixture12345678' },
    { url: 'https://synthetic.example.invalid', publishableKey: 'sb_secret_private_12345678' }]) {
    const f = fixture({ config }); await flush();
    assert.equal(f.calls.create.length, 0); assert.equal(f.node('#login-form').querySelector('button[type="submit"]').disabled, true);
    assert.equal(f.document.body.children.length, 0);
  }
});

test('authenticated function transport retains structured safe errors and does not accept a path', async () => {
  const f = fixture({ session: SESSION, fetch: async () => new Response(JSON.stringify({ ok: false,
    error: { code: 'permission_denied', message: 'Synthetic denied', requestId: 'fixture-request-1' } }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }) }); await flush();
  await assert.rejects(f.window.nexerpAuth.invokeAuthenticated('../admin', {}), /нэр буруу/);
  assert.equal(f.calls.fetch.length, 0);
  await assert.rejects(f.window.nexerpAuth.invokeAuthenticated('invite-user', {}), /Synthetic denied \(ID: fixture-request-1\)/);
  assert.equal(f.calls.fetch[0][1].redirect, 'error');
  assert.equal(f.calls.fetch[0][1].headers.Authorization, `Bearer ${SESSION.access_token}`);
});

const granularSettingsProof=(extra={})=>settingsProof(0,{can_manage:false,can_view_settings:true,can_view_users:false,can_invite:false,can_assign_roles:false,can_create_roles:false,can_edit_roles:false,can_delete_roles:false,can_manage_system:false,...extra});
test('Settings menu and each operation follow server capabilities independently',async()=>{
 const codes={'settings.read':'can_view_settings','users.read':'can_view_users','users.invite':'can_invite','users.assign_role':'can_assign_roles','roles.create':'can_create_roles','roles.update':'can_edit_roles','roles.delete':'can_delete_roles','settings.system_manage':'can_manage_system'};
 for(const [code,key]of Object.entries(codes)){
  const f=fixture({session:SESSION,permissions:Object.keys(codes),settingsProof:async()=>({data:granularSettingsProof({[key]:true})})});await flush();
  assert.equal(f.window.nexerpAuth.settingsAccess,true);assert.equal(f.window.nexerpAuth.can('settings.read'),true);
  for(const [other,field]of Object.entries(codes))if(other!=='settings.read')assert.equal(f.window.nexerpAuth.can(other),field===key,other+' must be independent');
  assert.equal(f.window.nexerpAuth.can('settings.manage'),false);assert.equal(f.window.nexerpAuth.can('users.manage'),false);
 }
 const raw=fixture({session:SESSION,permissions:['settings.read','users.invite'],settingsProof:async()=>({error:{code:'42501'}})});await flush();assert.equal(raw.window.nexerpAuth.can('settings.read'),false);assert.equal(raw.window.nexerpAuth.can('users.invite'),false);
 const malformed=fixture({session:SESSION,permissions:['settings.read'],settingsProof:async()=>({data:granularSettingsProof({can_invite:'true'})})});await flush();assert.equal(malformed.window.nexerpAuth.settingsAccess,false);
});
test('revoking only one Settings action invalidates the loaded authorization identity',async()=>{
 let editable=true;const f=fixture({session:SESSION,permissions:['settings.read','roles.update'],settingsProof:async()=>({data:granularSettingsProof({can_edit_roles:editable})})});await flush();
 const previous=f.window.nexerpAuth;assert.equal(previous.can('roles.update'),true);editable=false;await previous.refreshAuthorization();assert.equal(f.window.nexerpAuth,undefined);assert.equal(f.calls.reload,1);
});
