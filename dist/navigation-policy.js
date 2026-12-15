(() => {
  const permissions = Object.freeze({dashboard:['dashboard.view'],leads:['leads.read'],regional:['regional.read'],marketing:['marketing.read'],orders:['orders.read'],delivery:['deliveries.read'],products:['products.read'],warehouse:['inventory.read'],finance:['finance.view'],reports:['periodic_reports.view'],boost:['social_inbox.read'],customers:['orders.read','leads.read'],settings:['settings.read','settings.manage'],'ai-assistant':['ai_assistant.use'],'ai-agent':['ai_assistant.use'],'ai-inbox':['social_inbox.read']});
  window.MomoNavigationPolicy = {
    create({mode='full',can=()=>false,localMock=false,employee=false,settingsAccess=false,marketingAccess=()=>false}={}) {
      if(!['full','ai-social'].includes(mode))throw new Error('Unknown ERP UI mode.');
      const active=new Set(['dashboard','leads','regional','marketing','ai-assistant','ai-agent','ai-inbox','reports','boost','settings','products','warehouse','orders','delivery','finance']);
      const comingSoon=view=>mode==='ai-social'&&Object.hasOwn(permissions,view)&&!active.has(view);
      const allowed=view=>view==='employee-social'?employee===true:view==='marketing'?can('marketing.read')===true||employee===true&&typeof marketingAccess==='function'&&marketingAccess()===true:Object.hasOwn(permissions,view)&&!comingSoon(view)&&((view==='settings'&&settingsAccess===true)||(localMock&&['ai-assistant','ai-inbox'].includes(view))||permissions[view].some(can))&&(view!=='ai-agent'||can('pages.read'));
      const initial=requested=>mode==='ai-social'
        ? (['dashboard','leads','regional','marketing','reports','settings','boost','employee-social','ai-agent','products','warehouse','orders','delivery','finance'].includes(requested)&&allowed(requested)?requested:['ai-inbox','ai-assistant','ai-agent','reports','employee-social','settings','orders','products','warehouse','delivery','finance','dashboard','leads','regional','marketing'].find(allowed)||null)
        : allowed(requested)?requested:[...Object.keys(permissions).filter(view=>view!=='boost'),'employee-social'].find(allowed)||null;
      return Object.freeze({mode,comingSoon,allowed,initial});
    }
  };
})();
