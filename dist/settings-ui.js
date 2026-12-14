(() => {
  'use strict';
  // Settings are independently enabled in the restricted release. Loading this
  // module never starts paused inventory, orders, finance or other core modules.
  window.addEventListener('momo:core-ready', () => {
    const auth = window.nexerpAuth;
    const allowed = () => window.nexerpAuth === auth && (auth?.settingsAccess === true ||
      (auth?.settingsAccess === undefined && auth?.settingsOwner === true && auth.can('settings.manage')));
    if (!allowed()) return;
    // The unified editor owns the escaped directory, editable staff forms and
    // permission scopes. Preserve the configured-owner boundary and report
    // assignment explanation without replacing those newer handlers.
    if (window.MomoSettingsPermissions) {
      if (!document.querySelector('#settings-owner-unified-note')) {
        const explanation = document.createElement('p');
        explanation.id = 'settings-owner-unified-note';
        explanation.className = 'settings-owner-note';
        explanation.textContent = auth.settingsOwner === true || auth.settingsGlobalAdmin === true
          ? 'Энд ажилтан, эрхийн загвар, хариуцах алба, баг болон бусдад дамжуулж болох эрхийг удирдана. Эрхийн өөрчлөлт түүхэнд хадгалагдана.'
          : 'Зөвхөн хариуцсан алба, багийн доод шатны ажилтны эрхийг удирдана. Бусдад олгох эрх нь танд олгосон болон дамжуулахаар зөвшөөрсөн хүрээнээс хэтрэхгүй.';
        document.querySelector('#view-settings .settings-tabs').before(explanation);
      }
      loadUserManagementData();
      return;
    }
    if (auth.settingsOwner !== true || !auth.can('settings.manage')) return;
    const q = selector => document.querySelector(selector);
    const h = value => String(value ?? '').replace(/[&<>"']/gu, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
    const option = (value, label, selected = false) => `<option value="${h(value)}"${selected ? ' selected' : ''}>${h(label)}</option>`;
    const manage = () => allowed() && auth.can('users.manage');
    refreshRoleOptions = function () {
      if (!allowed()) return;
      const selected = q('#user-role-filter').value;
      q('#new-user-role').innerHTML = roles.map(role => option(role.id, role.name)).join('');
      q('#user-role-filter').innerHTML = option('', 'Бүх хандах эрх') + roles.map(role => option(role.name, role.name, role.name === selected)).join('');
    };
    renderSettings = function () {
      if (!allowed()) return;
      const search = q('#user-search').value.toLocaleLowerCase('mn'), selected = q('#user-role-filter').value;
      const list = users.filter(user => (!selected || user.role === selected) &&
        `${user.firstName} ${user.lastName} ${user.email} ${user.phone} ${user.department} ${user.position}`.toLocaleLowerCase('mn').includes(search));
      q('#users-table').innerHTML = list.map(user => {
        const own = user.id === auth.profile.id;
        return `<tr><td><strong>${h(user.lastName)} ${h(user.firstName)}</strong><small>${h(user.email)}</small></td><td>${h(user.phone || '-')}</td><td>${h(user.department || '-')}<br><small>${h(user.position || '-')}</small></td><td>${manage() && !own ? `<select class="role-assignment" data-settings-role="${h(user.id)}" aria-label="${h(user.email)} хэрэглэгчийн эрх">${roles.map(role => option(role.id, role.name, role.id === user.roleId)).join('')}</select>` : `<span class="role-pill">${h(user.role)}</span>`}</td><td>${user.active ? 'Идэвхтэй' : 'Идэвхгүй'}</td><td>${manage() && !own ? `<button class="btn secondary" data-settings-toggle="${h(user.id)}">Төлөв солих</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="6">Хэрэглэгчийн мэдээлэл алга.</td></tr>';
      q('#user-count').textContent = `${list.length} хэрэглэгч`;
      q('#role-grid').innerHTML = roles.map(role => `<article class="role-card"><h3>${h(role.name)}</h3><p>${h(role.description)}</p><div class="role-card-footer"><span>${h(role.permissions.length)} зөвшөөрөл</span><strong>${users.filter(user => user.roleId === role.id).length} хэрэглэгч</strong></div>${manage() && !role.locked ? `<button class="btn secondary" data-settings-edit-role="${h(role.id)}">Засах</button>` : '<span class="role-pill">Системийн</span>'}</article>`).join('');
      document.querySelectorAll('[data-settings-role]').forEach(select => { select.onchange = async () => {
        if (!manage()) return;
        const previous = users.find(user => user.id === select.dataset.settingsRole)?.roleId;
        select.disabled = true;
        try {
          const { error } = await auth.client.rpc('assign_user_role', { target_user_id: select.dataset.settingsRole, target_role_id: select.value });
          if (error) throw new Error('Хандах эрх хадгалагдсангүй.');
          if (!allowed()) return;
          await loadUserManagementData(); showToast('Хандах эрх шинэчлэгдлээ.');
        } catch {
          if (!allowed()) return;
          select.value = previous ?? ''; select.disabled = false;
          showToast('Хандах эрх хадгалагдсангүй. Холболт болон эрхээ шалгана уу.', 'error');
        }
      }; });
      document.querySelectorAll('[data-settings-toggle]').forEach(button => { button.onclick = async () => {
        if (!manage()) return;
        const user = users.find(item => item.id === button.dataset.settingsToggle);
        if (!user || user.id === auth.profile.id) return;
        button.disabled = true;
        try { await toggleSupabaseUser(user); } finally { if (allowed()) button.disabled = false; }
      }; });
      document.querySelectorAll('[data-settings-edit-role]').forEach(button => { button.onclick = () => {
        if (manage()) openRoleModal(roles.find(role => role.id === button.dataset.settingsEditRole));
      }; });
    };
    // Stored descriptions and labels are escaped in both the directory and the
    // permission picker. Protected permissions cannot be delegated by a role.
    renderPermissionPicker = function () {
      if (!manage()) return;
      const protectedCodes = new Set(['users.manage', 'settings.manage', 'reports.manage']);
      const groups = availablePermissions.filter(permission => !protectedCodes.has(permission.code)).reduce((map, permission) => {
        (map[permission.module] ??= []).push(permission); return map;
      }, Object.create(null));
      q('#permission-grid').innerHTML = Object.entries(groups).map(([module, permissions]) => `<section class="permission-card" data-permission-module="${h(module)}"><header><label><input type="checkbox" data-module-toggle="${h(module)}"><span>${h(permissionModuleLabels[module] || module)}</span></label><b data-module-count>0 / ${permissions.length}</b></header><div>${permissions.map(permission => `<label><input type="checkbox" name="permissions" value="${h(permission.code)}"><span>${h(permission.description)}</span></label>`).join('')}</div></section>`).join('');
      document.querySelectorAll('[data-module-toggle]').forEach(master => { master.onchange = () => {
        master.closest('.permission-card').querySelectorAll('input[name="permissions"]').forEach(input => { input.checked = master.checked; }); updatePermissionCounts();
      }; });
      document.querySelectorAll('input[name="permissions"]').forEach(input => { input.onchange = updatePermissionCounts; });
      updatePermissionCounts();
    };
    q('#user-search').oninput = renderSettings; q('#user-role-filter').onchange = renderSettings;
    const explanation = document.createElement('p'); explanation.className = 'settings-owner-note';
    explanation.textContent = 'Тохиргоог зөвхөн та удирдана. Тайлан харах, бөглөх эрхийг хандах эрхээс сонгоно. Ажилтны хариуцах тайланг Тайлан хэсгийн “Ажилтны тайлангийн хуваарилалт” тохиргооноос онооно.';
    q('#view-settings .settings-tabs').before(explanation);
    refreshRoleOptions(); renderSettings();
    loadUserManagementData();
  });
})();
