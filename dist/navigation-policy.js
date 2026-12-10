(() => {
  const permissions = Object.freeze({dashboard:['dashboard.view'],leads:['leads.read'],orders:['orders.read'],delivery:['deliveries.read'],products:['products.read'],warehouse:['inventory.read'],finance:['finance.view'],reports:['reports.view','reports.manage'],customers:['orders.read','leads.read'],settings:['settings.manage'],'ai-assistant':['ai_assistant.use'],'ai-inbox':['social_inbox.read']});
  window.MomoNavigationPolicy = {
    create({mode='full',can=()=>false,localMock=false}={}) {
      if(!['full','ai-social'].includes(mode))throw new Error('Unknown ERP UI mode.');
      const active=new Set(['ai-assistant','ai-inbox','reports','settings']);
      const comingSoon=view=>mode==='ai-social'&&Object.hasOwn(permissions,view)&&!active.has(view);
      const allowed=view=>Object.hasOwn(permissions,view)&&!comingSoon(view)&&((localMock&&['ai-assistant','ai-inbox'].includes(view))||permissions[view].some(can));
      const initial=requested=>mode==='ai-social'
        ? (['reports','settings'].includes(requested)&&allowed(requested)?requested:['ai-inbox','ai-assistant','reports','settings'].find(allowed)||null)
        : allowed(requested)?requested:Object.keys(permissions).find(allowed)||null;
      return Object.freeze({mode,comingSoon,allowed,initial});
    }
  };
})();
