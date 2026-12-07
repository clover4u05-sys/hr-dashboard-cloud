/**
 * HRDashboard Server Sync Helper
 * Aligned 100% with HRDashboard.html (hrOperationsServerConfig_v3 & hrOperationsDashboard_v3)
 */
(function (global) {
  const CFG_KEY = 'hrOperationsServerConfig_v3';
  const DATA_KEY = 'hrOperationsDashboard_v3';
  const DEFAULT_BASE = '/api/hr';

  function getStoredConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
      return {
        enabled: Boolean(raw.enabled),
        baseUrl: String(raw.baseUrl || DEFAULT_BASE).trim().replace(/\/+$/, '') || DEFAULT_BASE,
        apiKey: String(raw.apiKey || '').trim(),
        lastSyncAt: raw.lastSyncAt || ''
      };
    } catch (e) {
      return { enabled: false, baseUrl: DEFAULT_BASE, apiKey: '', lastSyncAt: '' };
    }
  }

  function buildHeaders(apiKey) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    return headers;
  }

  async function enableServerSync(baseUrl = DEFAULT_BASE, apiKey = '') {
    const cleanBase = String(baseUrl || DEFAULT_BASE).trim().replace(/\/+$/, '') || DEFAULT_BASE;
    const cleanKey = String(apiKey || '').trim();

    // Update in-memory serverSync if available in HRDashboard.html
    if (global.serverSync && typeof global.serverSync.saveConfig === 'function') {
      global.serverSync.saveConfig({
        enabled: true,
        baseUrl: cleanBase,
        apiKey: cleanKey
      });
    } else {
      localStorage.setItem(
        CFG_KEY,
        JSON.stringify({
          enabled: true,
          baseUrl: cleanBase,
          apiKey: cleanKey,
          lastSyncAt: ''
        })
      );
    }

    // Verify server health
    const healthRes = await fetch(`${cleanBase}/health`, {
      method: 'GET',
      headers: buildHeaders(cleanKey)
    });
    if (!healthRes.ok) {
      throw new Error(`Server health check failed (HTTP ${healthRes.status})`);
    }

    // Pull existing snapshot from server, or push local snapshot if server DB is empty
    const snapRes = await fetch(`${cleanBase}/snapshot`, {
      method: 'GET',
      headers: buildHeaders(cleanKey)
    });
    const snapJson = snapRes.ok ? await snapRes.json() : null;

    if (snapJson && snapJson.data && typeof snapJson.data === 'object') {
      if (typeof global.pullFromServer === 'function') {
        await global.pullFromServer();
      } else {
        localStorage.setItem(DATA_KEY, JSON.stringify(snapJson.data));
        global.location.reload();
      }
      return { ok: true, action: 'pulled' };
    } else {
      const localRaw = localStorage.getItem(DATA_KEY);
      if (localRaw) {
        await fetch(`${cleanBase}/snapshot`, {
          method: 'PUT',
          headers: buildHeaders(cleanKey),
          body: localRaw
        });
      }
      if (typeof global.pushToServer === 'function') {
        await global.pushToServer();
      }
      return { ok: true, action: 'pushed' };
    }
  }

  function disableServerSync() {
    const cur = getStoredConfig();
    if (global.serverSync && typeof global.serverSync.saveConfig === 'function') {
      global.serverSync.saveConfig({ enabled: false });
    } else {
      localStorage.setItem(
        CFG_KEY,
        JSON.stringify({ ...cur, enabled: false })
      );
    }
    return { ok: true, mode: 'localStorage' };
  }

  async function resetServerAndLocal() {
    const cfg = getStoredConfig();
    if (cfg.enabled) {
      await fetch(`${cfg.baseUrl}/snapshot`, {
        method: 'DELETE',
        headers: buildHeaders(cfg.apiKey)
      });
    }
    localStorage.removeItem(DATA_KEY);
    localStorage.removeItem('hrOperationsDashboard_v2');
    global.location.reload();
  }

  global.HRDashboardSyncHelper = {
    getConfig: getStoredConfig,
    enableServerSync,
    disableServerSync,
    resetServerAndLocal
  };
})(window);