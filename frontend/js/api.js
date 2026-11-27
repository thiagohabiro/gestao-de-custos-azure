/* Cliente da API (ou do mock local). Envia o token do Entra ID em cada chamada. */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  const cfg = window.FINOPS_CONFIG;
  let inflight = 0;

  function progress(delta) {
    inflight = Math.max(0, inflight + delta);
    const bar = document.getElementById('loading-bar');
    if (!bar) return;
    if (inflight > 0) { bar.style.opacity = '1'; bar.style.width = '70%'; }
    else { bar.style.width = '100%'; setTimeout(() => { if (!inflight) { bar.style.opacity = '0'; bar.style.width = '0'; } }, 250); }
  }

  async function request(method, path, body, opts = {}) {
    progress(1);
    try {
      if (cfg.mock) {
        await new Promise(r => setTimeout(r, 120 + Math.random() * 180));
        return FO.mock.handle(method, path, body);
      }
      const token = await FO.auth.token();
      const res = await fetch(cfg.apiBaseUrl.replace(/\/$/, '') + '/' + path, {
        method,
        headers: { 'Authorization': 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (opts.raw) {
        if (!res.ok) throw new Error('Falha ao exportar (' + res.status + ')');
        return res;
      }
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const err = new Error((data && data.error) || ('Erro ' + res.status));
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      progress(-1);
    }
  }

  FO.api = {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body || {}),
    put: (path, body) => request('PUT', path, body || {}),
    patch: (path, body) => request('PATCH', path, body || {}),
    del: (path) => request('DELETE', path),
    async download(path, body, filename) {
      let blob;
      if (cfg.mock) {
        blob = new Blob([FO.mock.handle('POST', path, body)], { type: 'text/csv;charset=utf-8' });
      } else {
        progress(0);
        const res = await request('POST', path, body, { raw: true });
        blob = await res.blob();
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
  };
})();
