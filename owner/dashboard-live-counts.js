(() => {
  const counters = [
    { id: 'ownerActiveTeams', path: '/team-accounts', field: 'accounts' },
    { id: 'ownerActiveWallets', path: '/wallet-addresses', field: 'wallets' }
  ];
  let refreshing = false;

  async function updateCounter({ id, path, field }) {
    const value = document.getElementById(id);
    try {
      const result = await adminFetch(path, { cache: 'no-store' });
      if (!Array.isArray(result[field])) throw new Error('missing_count_data');
      const activeCount = result[field].filter(item => item.active !== false && !item.deletedAt).length;
      value.textContent = activeCount.toLocaleString('tr-TR');
    } catch {
      value.textContent = 'Alınamadı';
    }
  }

  async function refresh() {
    if (refreshing || document.hidden) return;
    refreshing = true;
    try {
      await Promise.all(counters.map(updateCounter));
    } finally {
      refreshing = false;
    }
  }
  refresh();
  window.setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', refresh);
  document.getElementById('financeRefresh')?.addEventListener('click', refresh);
})();
