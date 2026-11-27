/* =====================================================================
   Modo demonstração: gera dados de custo FOCUS fictícios (13 meses, 5 assinaturas)
   e implementa os mesmos contratos da API no navegador.
   Ativado com FINOPS_CONFIG.mock = true.
   ===================================================================== */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  if (!window.FINOPS_CONFIG.mock) return;
  const D = FO.date;

  /* ---------------------------------------------------------------- PRNG determinístico */
  let seed = 20261127;
  function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  const between = (a, b) => a + (b - a) * rnd();
  const pick = arr => arr[Math.floor(rnd() * arr.length)];
  const guid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.floor(rnd() * 16); return (c === 'x' ? r : (r & 3) | 8).toString(16); });

  const LAST = D.add(D.today(), -1);              // dados disponíveis até ontem (D-1)
  const FIRST = D.addMonths(D.monthStart(LAST), -13);
  const DAYS = D.range(FIRST, LAST);
  const N = DAYS.length;
  const dayIndex = Object.fromEntries(DAYS.map((d, i) => [d, i]));

  /* ---------------------------------------------------------------- assinaturas */
  const SUBS = [
    { name: 'Produção', owner: 'infra@contoso.com', costCenter: 'CC-1001', env: 'Produção', wk: 0.96, tagRate: 0.93, growth: 0.0006 },
    { name: 'Homologação', owner: 'qa@contoso.com', costCenter: 'CC-1002', env: 'Homologação', wk: 0.55, tagRate: 0.8, growth: 0.0003 },
    { name: 'Desenvolvimento', owner: 'dev@contoso.com', costCenter: 'CC-1003', env: 'Dev', wk: 0.45, tagRate: 0.62, growth: 0.0005 },
    { name: 'Dados e Analytics', owner: 'dados@contoso.com', costCenter: 'CC-2001', env: 'Produção', wk: 0.7, tagRate: 0.85, growth: 0.0011 },
    { name: 'Sandbox e Inovação', owner: 'inovacao@contoso.com', costCenter: 'CC-3001', env: 'Sandbox', wk: 0.5, tagRate: 0.3, growth: 0.0018 },
  ].map(s => ({ ...s, id: guid() }));

  /* ---------------------------------------------------------------- catálogo de tipos */
  const T = {
    vm: { type: 'microsoft.compute/virtualmachines', service: 'Virtual Machines', cat: 'Compute', meter: 'Virtual Machines', min: 45, max: 380, eligible: true, prefix: 'vm' },
    disk: { type: 'microsoft.compute/disks', service: 'Storage', cat: 'Storage', meter: 'Storage', min: 3, max: 28, prefix: 'disk' },
    sql: { type: 'microsoft.sql/servers/databases', service: 'SQL Database', cat: 'Databases', meter: 'SQL Database', min: 35, max: 320, eligible: true, prefix: 'sqldb' },
    st: { type: 'microsoft.storage/storageaccounts', service: 'Storage', cat: 'Storage', meter: 'Storage', min: 4, max: 85, prefix: 'st' },
    asp: { type: 'microsoft.web/serverfarms', service: 'Azure App Service', cat: 'Web', meter: 'Azure App Service', min: 18, max: 170, eligible: true, prefix: 'asp' },
    aks: { type: 'microsoft.containerservice/managedclusters', service: 'Azure Kubernetes Service', cat: 'Containers', meter: 'Virtual Machines', min: 160, max: 620, eligible: true, prefix: 'aks' },
    agw: { type: 'microsoft.network/applicationgateways', service: 'Application Gateway', cat: 'Networking', meter: 'Application Gateway', min: 55, max: 120, prefix: 'agw' },
    pip: { type: 'microsoft.network/publicipaddresses', service: 'Virtual Network', cat: 'Networking', meter: 'Virtual Network', min: 0.9, max: 1.4, prefix: 'pip' },
    vpn: { type: 'microsoft.network/virtualnetworkgateways', service: 'VPN Gateway', cat: 'Networking', meter: 'VPN Gateway', min: 40, max: 95, prefix: 'vpng' },
    afd: { type: 'microsoft.cdn/profiles', service: 'Azure Front Door Service', cat: 'Networking', meter: 'Azure Front Door Service', min: 25, max: 80, prefix: 'afd' },
    adf: { type: 'microsoft.datafactory/factories', service: 'Azure Data Factory v2', cat: 'Analytics', meter: 'Azure Data Factory v2', min: 8, max: 130, prefix: 'adf' },
    dbw: { type: 'microsoft.databricks/workspaces', service: 'Azure Databricks', cat: 'Analytics', meter: 'Azure Databricks', min: 90, max: 520, prefix: 'dbw', weekdayHeavy: true },
    syn: { type: 'microsoft.synapse/workspaces', service: 'Azure Synapse Analytics', cat: 'Analytics', meter: 'Azure Synapse Analytics', min: 50, max: 280, prefix: 'syn' },
    log: { type: 'microsoft.operationalinsights/workspaces', service: 'Log Analytics', cat: 'Management and Governance', meter: 'Log Analytics', min: 18, max: 210, prefix: 'log' },
    appi: { type: 'microsoft.insights/components', service: 'Application Insights', cat: 'Management and Governance', meter: 'Application Insights', min: 4, max: 38, prefix: 'appi' },
    kv: { type: 'microsoft.keyvault/vaults', service: 'Key Vault', cat: 'Security', meter: 'Key Vault', min: 0.4, max: 3, prefix: 'kv' },
    aoai: { type: 'microsoft.cognitiveservices/accounts', service: 'Azure OpenAI', cat: 'AI + Machine Learning', meter: 'Cognitive Services', min: 25, max: 380, prefix: 'aoai', growth: 0.004 },
    rsv: { type: 'microsoft.recoveryservices/vaults', service: 'Backup', cat: 'Storage', meter: 'Backup', min: 10, max: 65, prefix: 'rsv' },
    redis: { type: 'microsoft.cache/redis', service: 'Redis Cache', cat: 'Databases', meter: 'Redis Cache', min: 14, max: 85, prefix: 'redis' },
    cosmos: { type: 'microsoft.documentdb/databaseaccounts', service: 'Azure Cosmos DB', cat: 'Databases', meter: 'Azure Cosmos DB', min: 30, max: 210, prefix: 'cosmos' },
    snap: { type: 'microsoft.compute/snapshots', service: 'Storage', cat: 'Storage', meter: 'Storage', min: 1, max: 9, prefix: 'snap' },
  };
  const PROFILES = {
    web: ['asp', 'asp', 'sql', 'st', 'appi', 'kv', 'redis'],
    vm: ['vm', 'vm', 'vm', 'disk', 'disk', 'disk', 'pip', 'rsv'],
    aks: ['aks', 'st', 'log', 'kv', 'pip'],
    data: ['adf', 'dbw', 'syn', 'st', 'st', 'kv'],
    net: ['agw', 'vpn', 'afd', 'pip', 'pip'],
    ai: ['aoai', 'aoai', 'st', 'cosmos'],
    mon: ['log', 'appi', 'rsv'],
  };
  const LAYOUT = [
    // [assinatura, rg, app, perfil, região, fator de escala]
    [0, 'rg-erp-prod', 'erp', 'vm', 'brazilsouth', 1.4], [0, 'rg-portal-prod', 'portal', 'web', 'brazilsouth', 1.2],
    [0, 'rg-integracao-prod', 'integracao', 'aks', 'brazilsouth', 1.0], [0, 'rg-rede-prod', 'rede', 'net', 'brazilsouth', 1],
    [0, 'rg-monitoramento-prod', 'monitoramento', 'mon', 'brazilsouth', 1.1], [0, 'rg-dr-prod', 'erp', 'vm', 'southcentralus', 0.4],
    [1, 'rg-erp-hml', 'erp', 'vm', 'brazilsouth', 0.6], [1, 'rg-portal-hml', 'portal', 'web', 'brazilsouth', 0.5],
    [1, 'rg-integracao-hml', 'integracao', 'aks', 'brazilsouth', 0.45],
    [2, 'rg-portal-dev', 'portal', 'web', 'brazilsouth', 0.35], [2, 'rg-integracao-dev', 'integracao', 'aks', 'eastus2', 0.35],
    [2, 'rg-labs-dev', 'labs', 'vm', 'eastus2', 0.5], [2, 'rg-monitoramento-dev', 'monitoramento', 'mon', 'eastus2', 0.4],
    [3, 'rg-datalake-prod', 'datalake', 'data', 'brazilsouth', 1.3], [3, 'rg-bi-prod', 'bi', 'web', 'brazilsouth', 0.7],
    [3, 'rg-ml-prod', 'ml', 'ai', 'eastus2', 0.9],
    [4, 'rg-poc-genai', 'genai', 'ai', 'eastus2', 0.7], [4, 'rg-poc-iot', 'iot', 'vm', 'brazilsouth', 0.4], [4, 'rg-sandbox-teste', 'teste', 'web', 'brazilsouth', 0.3],
  ];
  const ENV_TAG = ['prod', 'hml', 'dev', 'prod', 'sandbox'];
  const OWNERS = ['ana.souza@contoso.com', 'bruno.lima@contoso.com', 'carla.dias@contoso.com', 'diego.melo@contoso.com', 'erica.rocha@contoso.com'];

  const RES = [];
  LAYOUT.forEach(([s, rg, app, profile, region, scale]) => {
    const sub = SUBS[s];
    const counters = {};
    PROFILES[profile].forEach(key => {
      const t = T[key];
      counters[key] = (counters[key] || 0) + 1;
      const name = (t.prefix === 'st' ? 'st' + app.replace(/-/g, '') + ENV_TAG[s] + counters[key] : `${t.prefix}-${app}-${ENV_TAG[s]}-${String(counters[key]).padStart(2, '0')}`);
      const tags = {};
      if (rnd() < sub.tagRate) tags['centro-de-custo'] = sub.costCenter;
      if (rnd() < sub.tagRate + 0.04) tags['ambiente'] = ENV_TAG[s];
      if (rnd() < sub.tagRate) tags['aplicacao'] = app;
      if (rnd() < sub.tagRate - 0.08) tags['owner'] = pick(OWNERS);
      if (rnd() < 0.35) tags['criticidade'] = pick(['alta', 'media', 'baixa']);
      const start = rnd() < 0.82 ? 0 : Math.floor(between(30, N - 40));
      const end = rnd() < 0.05 ? Math.floor(between(start + 30, N - 10)) : N - 1;
      RES.push({
        idx: RES.length, s, sub: sub.id, rg, name, type: t.type, service: t.service, cat: t.cat, meter: t.meter, region,
        id: `/subscriptions/${sub.id}/resourcegroups/${rg}/providers/${t.type}/${name}`.toLowerCase(),
        base: between(t.min, t.max) * scale, wk: t.weekdayHeavy ? 0.3 : sub.wk, growth: (t.growth || 0) + sub.growth * between(0.2, 1.6),
        eligible: !!t.eligible, committed: s === 0 && (key === 'vm' || key === 'aks') && rnd() < 0.8, spot: s === 2 && key === 'aks',
        tags, start, end, spikes: {},
      });
    });
  });
  // pseudo-recurso da reserva (compras e compromisso não utilizado)
  const RESV = { idx: RES.length, s: 0, sub: SUBS[0].id, rg: null, name: 'Reserva VM Dsv5 (3 anos)', type: 'microsoft.capacity/reservationorders', service: 'Virtual Machines', cat: 'Compute', meter: 'Reservations', region: 'brazilsouth', id: '/providers/microsoft.capacity/reservationorders/' + guid(), tags: {}, start: 0, end: N - 1, spikes: {} };
  RES.push(RESV);

  // anomalias injetadas (picos) para demonstração
  function spike(predicate, dayFromEnd, factor, len = 1) {
    const r = RES.find(predicate);
    if (!r) return;
    for (let k = 0; k < len; k++) r.spikes[N - 1 - dayFromEnd + k] = factor;
  }
  spike(r => r.type.includes('databricks'), 9, 3.6, 3);
  spike(r => r.type.includes('cognitiveservices') && r.s === 4, 3, 5.5, 2);
  spike(r => r.type.includes('storageaccounts') && r.s === 0, 21, 9);
  spike(r => r.type.includes('virtualmachines') && r.s === 2, 15, 2.6, 6);
  spike(r => r.type.includes('loganalytics') || r.type.includes('operationalinsights'), 48, 4.2, 2);
  spike(r => r.type.includes('synapse'), 140, 5, 2);

  /* ---------------------------------------------------------------- linhas de custo diárias */
  const ROWS_BY_DAY = DAYS.map(() => []);
  RES.forEach(r => {
    if (r === RESV) return;
    for (let i = r.start; i <= r.end; i++) {
      const wd = D.weekday(DAYS[i]);
      const weekend = wd >= 5;
      let cost = r.base * (1 + r.growth * i) * (weekend ? r.wk : 1) * between(0.9, 1.1);
      if (r.spikes[i]) cost *= r.spikes[i];
      const list = cost;
      if (r.committed) {
        ROWS_BY_DAY[i].push({ r: r.idx, b: 0, e: cost * 0.6, l: list, pc: 'Committed', cs: 'Used', cc: 'Usage' });
      } else if (r.spot) {
        ROWS_BY_DAY[i].push({ r: r.idx, b: cost * 0.35, e: cost * 0.35, l: list, pc: 'Dynamic', cs: null, cc: 'Usage' });
      } else {
        ROWS_BY_DAY[i].push({ r: r.idx, b: cost * 0.96, e: cost * 0.96, l: list, pc: 'Standard', cs: null, cc: 'Usage', el: r.eligible });
      }
    }
  });
  // reserva: compra mensal (custo real) e parcela não utilizada (custo amortizado)
  const committedDaily = RES.filter(r => r.committed).reduce((a, r) => a + r.base * 0.6, 0);
  DAYS.forEach((d, i) => {
    if (d.endsWith('-01')) ROWS_BY_DAY[i].push({ r: RESV.idx, b: committedDaily * 30.4 * 1.08, e: 0, l: 0, pc: 'Committed', cs: null, cc: 'Purchase' });
    ROWS_BY_DAY[i].push({ r: RESV.idx, b: 0, e: committedDaily * between(0.05, 0.1), l: 0, pc: 'Committed', cs: 'Unused', cc: 'Usage' });
  });

  /* ---------------------------------------------------------------- filtros */
  const LIST_MAP = {
    subscriptions: (row, r) => r.sub,
    resourceGroups: (row, r) => r.rg,
    resourceTypes: (row, r) => r.type,
    services: (row, r) => r.service.toLowerCase(),
    serviceCategories: (row, r) => r.cat.toLowerCase(),
    regions: (row, r) => r.region,
    resources: (row, r) => r.id,
    meters: (row, r) => r.meter.toLowerCase(),
    pricingCategories: (row, r) => (row.pc || '').toLowerCase(),
  };

  function parse(body) {
    const f = (body && body.filters) || {};
    const lists = {};
    Object.keys(LIST_MAP).forEach(k => { if (f[k] && f[k].length) lists[k] = new Set(f[k].map(v => String(v).toLowerCase())); });
    const tags = {};
    (f.tags || []).forEach(t => { (tags[t.key] = tags[t.key] || []).push(t.value == null || t.value === '(sem tag)' ? null : t.value); });
    return { from: f.from, to: f.to, lists, tags, metric: (body && body.metric) || 'effective' };
  }

  function previous(f) {
    const days = D.diff(f.from, f.to) + 1;
    let from, to;
    if (f.from.endsWith('-01') && D.add(f.to, 1).endsWith('-01')) {
      const months = (+f.to.slice(0, 4) - +f.from.slice(0, 4)) * 12 + (+f.to.slice(5, 7) - +f.from.slice(5, 7)) + 1;
      from = D.addMonths(f.from, -months); to = D.add(f.from, -1);
    } else if (f.from.endsWith('-01') && f.from.slice(0, 7) === f.to.slice(0, 7)) {
      from = D.addMonths(f.from, -1); const pe = D.add(f.from, -1); to = D.add(from, days - 1); if (to > pe) to = pe;
    } else { to = D.add(f.from, -1); from = D.add(to, -(days - 1)); }
    return { ...f, from, to };
  }

  function match(row, r, f, ignore) {
    for (const k in f.lists) {
      if (ignore && ignore.has(k)) continue;
      const v = LIST_MAP[k](row, r);
      if (!f.lists[k].has(String(v == null ? '' : v).toLowerCase())) return false;
    }
    if (!(ignore && ignore.has('tags'))) {
      for (const k in f.tags) {
        const v = r.tags[k];
        if (!f.tags[k].some(want => (want === null ? v == null : v === want))) return false;
      }
    }
    return true;
  }

  function each(f, cb, opts = {}) {
    const from = Math.max(0, dayIndex[f.from] != null ? dayIndex[f.from] : (f.from < FIRST ? 0 : N));
    const to = Math.min(N - 1, dayIndex[f.to] != null ? dayIndex[f.to] : (f.to > LAST ? N - 1 : -1));
    const val = f.metric === 'billed' ? 'b' : 'e';
    for (let i = from; i <= to; i++) {
      const rows = ROWS_BY_DAY[i];
      for (let j = 0; j < rows.length; j++) {
        const row = rows[j];
        const r = RES[row.r];
        if (!match(row, r, f, opts.ignore)) continue;
        cb(row, r, row[val], i);
      }
    }
  }

  const subName = id => (SUBS.find(s => s.id === id) || {}).name || id;
  function dim(groupBy) {
    if (groupBy.startsWith('tag:')) { const k = groupBy.slice(4); return (row, r) => { const v = r.tags[k] == null ? '(sem tag)' : r.tags[k]; return [v, v]; }; }
    return {
      subscription: (row, r) => [r.sub, subName(r.sub)],
      resourceGroup: (row, r) => [r.rg || '(sem grupo)', r.rg || '(sem grupo)'],
      resource: (row, r) => [r.id, r.name],
      resourceType: (row, r) => [r.type, r.type],
      service: (row, r) => [r.service, r.service],
      serviceCategory: (row, r) => [r.cat, r.cat],
      region: (row, r) => [r.region, r.region],
      meter: (row, r) => [r.meter, r.meter],
      chargeCategory: (row) => [row.cc, row.cc],
      pricingCategory: (row) => [row.pc, row.pc],
    }[groupBy];
  }
  const round = v => Math.round(v * 100) / 100;

  /* ---------------------------------------------------------------- forecast / anomalias (mesmo algoritmo da API) */
  function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
  function median(a) { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function forecast(series, last, until) {
    const out = { dates: [], values: [], lower: [], upper: [], total: 0 };
    if (until <= last) return out;
    const recent = []; for (let i = 0; i < 14; i++) recent.push(series[D.add(last, -i)] || 0);
    if (!recent.some(Boolean)) return out;
    const win = []; for (let i = 0; i < 56; i++) win.push(D.add(last, -i));
    const overall = mean(win.map(d => series[d] || 0));
    const factors = [0, 1, 2, 3, 4, 5, 6].map(w => { const v = win.filter(d => D.weekday(d) === w).map(d => series[d] || 0); const f = overall > 0 ? mean(v) / overall : 1; return Math.min(Math.max(f, 0.3), 3); });
    let des = recent.map((v, i) => v / factors[D.weekday(D.add(last, -i))]);
    const cap = median(des) * 2; if (cap > 0) des = des.map(v => Math.min(v, cap));
    const w = des.map((_, i) => Math.exp(-i / 7));
    const base = des.reduce((a, v, i) => a + v * w[i], 0) / w.reduce((a, b) => a + b, 0);
    const mu = mean(des); const sd = Math.sqrt(mean(des.map(v => (v - mu) ** 2)));
    let d = D.add(last, 1), n = 0;
    while (d <= until) {
      n++; const f = factors[D.weekday(d)]; const v = base * f; const band = 1.2816 * sd * f * Math.sqrt(1 + n / 14);
      out.dates.push(d); out.values.push(round(v)); out.lower.push(round(Math.max(v - band, 0))); out.upper.push(round(v + band));
      d = D.add(d, 1);
    }
    out.total = round(out.values.reduce((a, b) => a + b, 0));
    return out;
  }
  function seriesFor(f, from, to) { const s = {}; each({ ...f, from, to }, (row, r, v, i) => { s[DAYS[i]] = (s[DAYS[i]] || 0) + v; }); return s; }
  function monthForecast(series, last) {
    const ms = D.monthStart(last); let mtd = 0; Object.keys(series).forEach(d => { if (d >= ms && d <= last) mtd += series[d]; });
    return [round(mtd), round(mtd + forecast(series, last, D.monthEnd(last)).total)];
  }

  function detect(series, from, to, minDelta) {
    const out = []; let d = from;
    while (d <= to) {
      const hist = []; for (let i = 1; i <= 28; i++) hist.push(series[D.add(d, -i)] || 0);
      const actual = series[d] || 0;
      if (hist.filter(h => h > 0).length >= 14) {
        const med = median(hist); let mad = median(hist.map(h => Math.abs(h - med))) * 1.4826; mad = Math.max(mad, med * 0.05, 1);
        const score = (actual - med) / mad; const delta = actual - med;
        if (score >= 3.5 && delta >= minDelta) out.push({ date: d, actual: round(actual), expected: round(med), upper: round(med + 3.5 * mad), delta: round(delta), deltaPct: med > 0 ? round(delta / med * 100) : null, score: round(Math.min(score, 9999)), severity: score >= 10 ? 'Crítica' : score >= 6 ? 'Alta' : score >= 4.5 ? 'Média' : 'Baixa' });
      }
      d = D.add(d, 1);
    }
    return out;
  }

  /* ---------------------------------------------------------------- estado mutável (orçamentos, anomalias, acessos) */
  const allF = { from: FIRST, to: LAST, lists: {}, tags: {}, metric: 'effective' };
  const lastMonthStart = D.addMonths(D.monthStart(LAST), -1);
  function subMonthly(subId, rg) {
    let t = 0; each({ ...allF, from: lastMonthStart, to: D.monthEnd(lastMonthStart) }, (row, r, v) => { if (r.sub === subId && (!rg || r.rg === rg)) t += v; }); return t;
  }
  let nextId = 100;
  const BUDGETS = SUBS.map((s, i) => ({ id: nextId++, name: 'Orçamento ' + s.name, scopeType: 'Subscription', subscriptionId: s.id, resourceGroup: null, amount: Math.round(subMonthly(s.id) * [1.08, 1.15, 1.05, 0.97, 1.3][i] / 100) * 100, startDate: FIRST.slice(0, 8) + '01', endDate: null, thresholds: '50,80,100', ownerEmail: s.owner, isActive: true }));
  BUDGETS.push({ id: nextId++, name: 'IA Generativa (POC)', scopeType: 'ResourceGroup', subscriptionId: SUBS[4].id, resourceGroup: 'rg-poc-genai', amount: Math.round(subMonthly(SUBS[4].id, 'rg-poc-genai') * 0.9 / 100) * 100, startDate: FIRST.slice(0, 8) + '01', endDate: null, thresholds: '80,100', ownerEmail: 'inovacao@contoso.com', isActive: true });

  const ANOMALIES = [];
  (function buildAnomalies() {
    const series = {};
    each(allF, (row, r, v, i) => {
      const add = (k, dimn, val) => { const key = r.sub + '|' + dimn + '|' + val; (series[key] = series[key] || { sub: r.sub, dim: dimn, val, s: {} }).s[DAYS[i]] = (series[key].s[DAYS[i]] || 0) + v; };
      add(r.sub, 'Subscription', r.sub); add(r.sub, 'Service', r.service); add(r.sub, 'ResourceGroup', r.rg || '(sem grupo)');
    });
    Object.values(series).forEach(x => {
      detect(x.s, D.add(FIRST, 35), LAST, x.dim === 'Subscription' ? 100 : 50).forEach(a => {
        const age = D.diff(a.date, LAST);
        ANOMALIES.push({ id: nextId++, ...a, subscriptionId: x.sub, subscriptionName: subName(x.sub), dimension: x.dim, dimensionValue: x.dim === 'Subscription' ? subName(x.sub) : x.val, status: age > 30 ? pick(['Resolvida', 'Esperada']) : age > 10 ? 'Em análise' : 'Nova', comment: null, updatedBy: null });
      });
    });
  })();

  const ADVISOR = [];
  RES.filter(r => r.type.includes('virtualmachines') && !r.committed && rnd() < 0.55).forEach(r => ADVISOR.push({ id: guid(), subscriptionId: r.sub, subscriptionName: subName(r.sub), resourceGroup: r.rg, resourceId: r.id, impactedField: 'Microsoft.Compute/virtualMachines', impactedValue: r.name, impact: 'High', problem: 'Redimensione ou desligue máquinas virtuais subutilizadas', solution: 'CPU média abaixo de 5% nos últimos 7 dias: reduza o tamanho da VM ou desligue-a.', annualSavings: round(r.base * 365 * between(0.3, 0.55)), lastUpdated: LAST }));
  RES.filter(r => (r.type.includes('serverfarms') || r.type.includes('databases')) && rnd() < 0.3).forEach(r => ADVISOR.push({ id: guid(), subscriptionId: r.sub, subscriptionName: subName(r.sub), resourceGroup: r.rg, resourceId: r.id, impactedField: r.type, impactedValue: r.name, impact: 'Medium', problem: r.type.includes('databases') ? 'Considere reduzir o tier do banco de dados SQL' : 'Considere reduzir o plano do App Service', solution: 'Uso médio abaixo de 20% da capacidade provisionada.', annualSavings: round(r.base * 365 * between(0.2, 0.4)), lastUpdated: LAST }));
  ADVISOR.push({ id: guid(), subscriptionId: SUBS[0].id, subscriptionName: SUBS[0].name, resourceGroup: null, resourceId: null, impactedField: 'Microsoft.Subscriptions/subscriptions', impactedValue: SUBS[0].name, impact: 'High', problem: 'Compre um Savings Plan para computação', solution: 'Compromisso horário recomendado de R$ 38,00/h (3 anos) com base no uso on-demand dos últimos 30 dias.', annualSavings: 98200, lastUpdated: LAST });
  ADVISOR.push({ id: guid(), subscriptionId: SUBS[3].id, subscriptionName: SUBS[3].name, resourceGroup: null, resourceId: null, impactedField: 'Microsoft.Subscriptions/subscriptions', impactedValue: SUBS[3].name, impact: 'Medium', problem: 'Compre instâncias reservadas de Databricks (DBCU)', solution: 'Pré-compra de 25.000 DBCUs com base no consumo dos últimos 60 dias.', annualSavings: 41500, lastUpdated: LAST });

  const IDLE_REASONS = { 'microsoft.compute/disks': 'Disco não anexado', 'microsoft.network/publicipaddresses': 'IP público sem associação', 'microsoft.compute/virtualmachines': 'VM desalocada (discos continuam cobrados)', 'microsoft.web/serverfarms': 'App Service Plan sem aplicações', 'microsoft.compute/snapshots': 'Snapshot com mais de 90 dias' };
  const IDLE = RES.filter(r => IDLE_REASONS[r.type] && r.s >= 1 && rnd() < 0.28).map(r => ({ id: r.id, subscriptionId: r.sub, subscriptionName: subName(r.sub), resourceGroup: r.rg, name: r.name, type: r.type, reason: IDLE_REASONS[r.type], details: r.type.includes('disks') ? 'Premium SSD P10 128 GB' : r.type.includes('serverfarms') ? 'PremiumV3 P1v3' : '', monthlyCost: round(r.base * 30 * (r.type.includes('virtualmachines') ? 0.12 : 1)) }));

  const POLICIES = [
    { key: 'centro-de-custo', displayName: 'Centro de custo', required: true, description: 'Centro de custo responsável pelo recurso (chargeback)' },
    { key: 'ambiente', displayName: 'Ambiente', required: true, description: 'prod, hml, dev, sandbox' },
    { key: 'aplicacao', displayName: 'Aplicação', required: true, description: 'Sistema/produto ao qual o recurso pertence' },
    { key: 'owner', displayName: 'Responsável', required: true, description: 'E-mail do responsável técnico' },
  ];
  const GRANTS = [
    { id: 1, principalId: guid(), principalName: 'FinOps-Admins', principalType: 'Group', subscriptionId: '*', subscriptionName: 'Todas as assinaturas', role: 'Admin', createdBy: 'bootstrap', createdAt: FIRST },
    { id: 2, principalId: guid(), principalName: 'GRP-Infra-Producao', principalType: 'Group', subscriptionId: SUBS[0].id, subscriptionName: SUBS[0].name, role: 'Reader', createdBy: 'admin@contoso.com', createdAt: FIRST },
    { id: 3, principalId: guid(), principalName: 'GRP-Time-Dados', principalType: 'Group', subscriptionId: SUBS[3].id, subscriptionName: SUBS[3].name, role: 'Reader', createdBy: 'admin@contoso.com', createdAt: FIRST },
    { id: 4, principalId: guid(), principalName: 'GRP-Desenvolvimento', principalType: 'Group', subscriptionId: SUBS[2].id, subscriptionName: SUBS[2].name, role: 'Reader', createdBy: 'admin@contoso.com', createdAt: FIRST },
  ];

  /* ---------------------------------------------------------------- handlers (mesmo contrato da API) */
  const requiredTags = () => POLICIES.filter(p => p.required).map(p => p.key);
  const visibleSubs = f => (f.lists.subscriptions ? SUBS.filter(s => f.lists.subscriptions.has(s.id)) : SUBS).map(s => s.id);
  const onlySubFilter = f => !Object.keys(f.tags).length && Object.keys(f.lists).every(k => k === 'subscriptions');
  function budgetFor(f) {
    if (!onlySubFilter(f)) return null;
    const subs = new Set(visibleSubs(f));
    const t = BUDGETS.filter(b => b.isActive && b.scopeType === 'Subscription' && subs.has(b.subscriptionId)).reduce((a, b) => a + b.amount, 0);
    return t || null;
  }

  function summary(f) {
    let total = 0, list = 0, effList = 0, committed = 0, eligible = 0, used = 0, unused = 0, untagged = 0; const resSet = new Set(); const daily = {};
    const req = requiredTags();
    each(f, (row, r, v, i) => {
      total += v; daily[DAYS[i]] = (daily[DAYS[i]] || 0) + v; if (r !== RESV) resSet.add(r.id);
      if (row.cc === 'Usage' && row.l > 0) { list += row.l; effList += row.e; }
      if (row.pc === 'Committed' && row.cs !== 'Unused' && row.cc === 'Usage') committed += row.e;
      if (row.pc === 'Standard' && row.el) eligible += row.e;
      if (row.cs === 'Used') used += row.e; if (row.cs === 'Unused') unused += row.e;
      if (req.some(k => r.tags[k] == null)) untagged += v;
    });
    let prevTotal = 0; each(previous(f), (row, r, v) => { prevTotal += v; });
    const hist = seriesFor(f, D.add(LAST, -62), LAST);
    const [mtd, fc] = monthForecast(hist, LAST);
    const budget = budgetFor(f);
    const subs = new Set(visibleSubs(f));
    const advisor = ADVISOR.filter(a => subs.has(a.subscriptionId)).reduce((a, x) => a + x.annualSavings, 0);
    const idle = IDLE.filter(a => subs.has(a.subscriptionId)).reduce((a, x) => a + x.monthlyCost, 0);
    const days = Object.keys(daily).sort();
    return {
      period: { from: f.from, to: f.to, days: D.diff(f.from, f.to) + 1 }, previousPeriod: (({ from, to }) => ({ from, to }))(previous(f)),
      total: round(total), previousTotal: round(prevTotal), deltaPct: prevTotal ? round((total - prevTotal) / prevTotal * 100) : null,
      avgDaily: round(total / Math.max(days.length, 1)), runRateMonthly: round(total / Math.max(days.length, 1) * 30.4),
      sparkline: days.map(d => round(daily[d])), lastDataDate: LAST, monthToDate: mtd, forecastMonth: fc, budgetMonth: budget,
      budgetPct: budget ? round(mtd / budget * 100) : null, forecastBudgetPct: budget ? round(fc / budget * 100) : null,
      esr: list ? round((list - effList) / list * 100) : null, savingsRealized: round(list - effList),
      commitmentCoverage: committed + eligible ? round(committed / (committed + eligible) * 100) : null,
      commitmentUtilization: used + unused ? round(used / (used + unused) * 100) : null,
      untaggedCost: round(untagged), allocatedPct: total ? round((1 - untagged / total) * 100) : null,
      potentialSavingsMonthly: round(advisor / 12 + idle),
      openAnomalies: ANOMALIES.filter(a => subs.has(a.subscriptionId) && (a.status === 'Nova' || a.status === 'Em análise') && a.date >= f.from && a.date <= f.to).length,
      resourceCount: resSet.size,
    };
  }

  function trend(f, granularity, groupBy, top) {
    top = top || 7;
    const periods = []; let d = granularity === 'day' ? f.from : D.monthStart(f.from);
    while (d <= f.to) { periods.push(d); d = granularity === 'day' ? D.add(d, 1) : D.addMonths(d, 1); }
    const idx = Object.fromEntries(periods.map((p, i) => [p, i]));
    const fn = groupBy ? dim(groupBy) : () => ['total', 'Total'];
    const map = {}; const labels = {}; const totals = {};
    each(f, (row, r, v, i) => {
      const [k, l] = fn(row, r); const p = granularity === 'day' ? DAYS[i] : D.monthStart(DAYS[i]);
      (map[k] = map[k] || new Array(periods.length).fill(0))[idx[p]] += v; labels[k] = l; totals[k] = (totals[k] || 0) + v;
    });
    const ranked = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
    const keep = ranked.slice(0, top); const series = keep.map(k => ({ key: k, label: labels[k], values: map[k].map(round), total: round(totals[k]) }));
    if (ranked.length > top) {
      const vals = new Array(periods.length).fill(0); ranked.slice(top).forEach(k => map[k].forEach((v, i) => { vals[i] += v; }));
      series.push({ key: 'Outros', label: 'Outros', values: vals.map(round), total: round(vals.reduce((a, b) => a + b, 0)) });
    }
    const total = periods.map((_, i) => round(series.reduce((a, s) => a + s.values[i], 0)));
    let acc = 0; const cumulative = total.map(v => round(acc += v));
    const res = { granularity, groupBy, periods, series, total, cumulative, forecast: null, budgetMonthly: budgetFor(f) };
    if (granularity === 'day' && f.from <= LAST && LAST <= D.add(f.to, 1) && f.to >= LAST) {
      const until = f.to > D.monthEnd(LAST) ? f.to : D.monthEnd(LAST);
      res.forecast = forecast(seriesFor(f, D.add(LAST, -62), LAST), LAST, until); res.lastDataDate = LAST;
    }
    return res;
  }

  function breakdown(f, groupBy, top) {
    top = Math.min(top || 10, 500);
    const fn = dim(groupBy); const cur = {}; const prev = {}; const labels = {}; const subsOf = {};
    each(f, (row, r, v) => { const [k, l] = fn(row, r); cur[k] = (cur[k] || 0) + v; labels[k] = l; subsOf[k] = r.sub; });
    each(previous(f), (row, r, v) => { const [k] = fn(row, r); prev[k] = (prev[k] || 0) + v; });
    const total = Object.values(cur).reduce((a, b) => a + b, 0);
    const ranked = Object.keys(cur).sort((a, b) => cur[b] - cur[a]);
    const rows = ranked.slice(0, top).map(k => { const v = cur[k], p = prev[k] || 0; return { key: k, label: labels[k], subscriptionId: subsOf[k], cost: round(v), prevCost: round(p), delta: round(v - p), deltaPct: p ? round((v - p) / p * 100) : null, share: total ? round(v / total * 100) : 0 }; });
    const rest = ranked.slice(top); let others = null;
    if (rest.length) { const ov = rest.reduce((a, k) => a + cur[k], 0); const op = rest.reduce((a, k) => a + (prev[k] || 0), 0); others = { key: 'Outros', label: `Outros (${rest.length})`, cost: round(ov), prevCost: round(op), delta: round(ov - op), share: total ? round(ov / total * 100) : 0 }; }
    return { groupBy, total: round(total), previousTotal: round(Object.values(prev).reduce((a, b) => a + b, 0)), rows, others, count: ranked.length };
  }

  function treemap(f) {
    const agg = {};
    each(f, (row, r, v) => { const k = r.sub + '|' + (r.rg || '(sem grupo)') + '|' + r.id; (agg[k] = agg[k] || { r, v: 0 }).v += v; });
    const tree = {};
    Object.values(agg).filter(x => x.v > 0).sort((a, b) => b.v - a.v).slice(0, 400).forEach(({ r, v }) => {
      const s = tree[r.sub] = tree[r.sub] || { key: r.sub, name: subName(r.sub), children: {} };
      const g = s.children[r.rg || '(sem grupo)'] = s.children[r.rg || '(sem grupo)'] || { key: r.rg || '(sem grupo)', name: r.rg || '(sem grupo)', children: [] };
      g.children.push({ key: r.id, name: r.name, value: round(v) });
    });
    return { children: Object.values(tree).map(s => ({ key: s.key, name: s.name, children: Object.values(s.children) })) };
  }

  function resources(f, page, pageSize, sort, dir, search) {
    const agg = {};
    each(f, (row, r, v) => { if (r === RESV) return; (agg[r.id] = agg[r.id] || { r, v: 0 }).v += v; });
    const prev = {}; each(previous(f), (row, r, v) => { prev[r.id] = (prev[r.id] || 0) + v; });
    let rows = Object.values(agg).map(({ r, v }) => ({ id: r.id, name: r.name, type: r.type, resourceGroup: r.rg, subscriptionId: r.sub, subscriptionName: subName(r.sub), service: r.service, region: r.region, cost: round(v), prevCost: round(prev[r.id] || 0), delta: round(v - (prev[r.id] || 0)), deltaPct: prev[r.id] ? round((v - prev[r.id]) / prev[r.id] * 100) : null, tags: r.tags }));
    if (search) { const s = search.toLowerCase(); rows = rows.filter(x => (x.name + ' ' + x.resourceGroup + ' ' + x.type).toLowerCase().includes(s)); }
    const key = { cost: 'cost', name: 'name', type: 'type', resourceGroup: 'resourceGroup', subscription: 'subscriptionName', region: 'region', service: 'service' }[sort] || 'cost';
    rows.sort((a, b) => { const x = a[key], y = b[key]; const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y)); return dir === 'asc' ? c : -c; });
    const total = rows.length; page = Math.max(1, page || 1); pageSize = pageSize || 50;
    return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize };
  }

  function csv(f) {
    const data = resources(f, 1, 100000, 'cost', 'desc');
    const fmt = v => v == null ? '' : String(v.toFixed(2)).replace('.', ',');
    const lines = [['Recurso', 'Tipo', 'Grupo de recursos', 'Assinatura', 'Serviço', 'Região', 'Custo (BRL)', 'Período anterior (BRL)', 'Variação (BRL)', 'Variação %', 'Tags', 'ResourceId'].join(';')];
    data.rows.forEach(r => lines.push([r.name, r.type, r.resourceGroup, r.subscriptionName, r.service, r.region, fmt(r.cost), fmt(r.prevCost), fmt(r.delta), r.deltaPct == null ? '' : fmt(r.deltaPct), Object.entries(r.tags).map(([k, v]) => k + '=' + v).join(', '), r.id].map(x => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"').join(';')));
    return '﻿' + lines.join('\r\n');
  }

  function commitment(f) {
    const months = {}; const byC = {};
    each(f, (row, r, v, i) => {
      const m = D.monthStart(DAYS[i]); const x = months[m] = months[m] || { m, committed: 0, onDemand: 0, unused: 0, spot: 0, savings: 0 };
      if (row.pc === 'Committed' && row.cs !== 'Unused' && row.cc === 'Usage') x.committed += row.e;
      if (row.pc === 'Standard' && row.el) x.onDemand += row.e;
      if (row.cs === 'Unused') x.unused += row.e;
      if (row.pc === 'Dynamic') x.spot += row.e;
      if (row.pc === 'Committed' && row.l > 0) x.savings += row.l - row.e;
      if (row.cs) { const c = byC[RESV.name] = byC[RESV.name] || { name: RESV.name, type: 'Reservation', used: 0, unused: 0 }; c[row.cs === 'Used' ? 'used' : 'unused'] += row.e; }
    });
    const monthly = Object.values(months).sort((a, b) => a.m.localeCompare(b.m)).map(x => ({ m: x.m, committed: round(x.committed), onDemand: round(x.onDemand), unused: round(x.unused), spot: round(x.spot), savings: round(x.savings) }));
    const commitments = Object.values(byC).map(c => ({ ...c, used: round(c.used), unused: round(c.unused), utilization: round(c.used / (c.used + c.unused) * 100) }));
    return { monthly, commitments };
  }

  function tagCompliance(f, showbackKey) {
    const req = requiredTags(); let total = 0, missing = 0; const tagged = Object.fromEntries(req.map(k => [k, 0])); const untag = {};
    each(f, (row, r, v) => {
      total += v; req.forEach(k => { if (r.tags[k] != null) tagged[k] += v; });
      if (req.some(k => r.tags[k] == null)) { missing += v; if (r !== RESV) (untag[r.id] = untag[r.id] || { id: r.id, name: r.name, type: r.type, rg: r.rg, subName: subName(r.sub), cost: 0, tags: JSON.stringify(r.tags) }).cost += v; }
    });
    const key = showbackKey || req[0];
    let showback = null;
    if (key) {
      showback = breakdown(f, 'tag:' + key, 50); showback.key = key;
      showback.trend = trend({ ...f, from: D.addMonths(D.monthStart(f.to), -11) }, 'month', 'tag:' + key, 7);
    }
    return {
      total: round(total), policies: POLICIES, perTag: req.map(k => ({ key: k, taggedCost: round(tagged[k]), untaggedCost: round(total - tagged[k]), pct: total ? round(tagged[k] / total * 100) : null })),
      fullyTaggedPct: total ? round((1 - missing / total) * 100) : null, untaggedCost: round(missing),
      untaggedTop: Object.values(untag).sort((a, b) => b.cost - a.cost).slice(0, 25).map(x => ({ ...x, cost: round(x.cost) })), showback,
    };
  }

  function budgets() {
    const ms = D.monthStart(LAST), me = D.monthEnd(LAST);
    const items = BUDGETS.map(b => {
      const s = {}; each({ ...allF, from: D.add(LAST, -62), to: LAST }, (row, r, v, i) => { if (r.sub === b.subscriptionId && (b.scopeType === 'Subscription' || r.rg === b.resourceGroup)) s[DAYS[i]] = (s[DAYS[i]] || 0) + v; });
      const [mtd, fc] = monthForecast(s, LAST);
      const cum = []; let acc = 0; D.range(ms, LAST).forEach(d => { acc += s[d] || 0; cum.push(round(acc)); });
      const fcd = forecast(s, LAST, me); let a2 = acc; const fcum = fcd.values.map(v => round(a2 += v));
      const status = mtd >= b.amount ? 'exceeded' : fc >= b.amount ? 'forecastExceeded' : fc >= b.amount * 0.8 ? 'warning' : 'ok';
      return { ...b, subscriptionName: subName(b.subscriptionId), spent: mtd, forecast: fc, spentPct: round(mtd / b.amount * 100), forecastPct: round(fc / b.amount * 100), burn: { from: ms, actualCumulative: cum, forecastCumulative: fcum, daysInMonth: +me.slice(8) }, status };
    });
    return { budgets: items, lastDataDate: LAST };
  }

  function body404(path) { const e = new Error('Rota não encontrada no mock: ' + path); e.status = 404; throw e; }

  FO.mock = {
    handle(method, path, body) {
      const f = body && body.filters ? parse(body) : null;
      const clone = x => JSON.parse(JSON.stringify(x));
      if (method === 'GET' && path === 'me') return { name: 'Usuário Demonstração', upn: 'demo@contoso.com', isAdmin: true, subscriptions: SUBS.map(s => ({ id: s.id, name: s.name, owner: s.owner, costCenter: s.costCenter, environment: s.env })), lastDataDate: LAST, currency: 'BRL', requiredTags: requiredTags(), firstDataDate: FIRST };
      if (path === 'filters') {
        const opts = { resourceGroups: {}, resourceTypes: {}, services: {}, regions: {}, serviceCategories: {}, meters: {}, pricingCategories: {}, resources: {} };
        each(f, (row, r, v) => {
          const add = (k, val, label, type) => { if (val == null) return; const o = opts[k][val] = opts[k][val] || { value: val, cost: 0 }; o.cost += v; if (label) o.label = label; if (type) o.type = type; };
          add('resourceGroups', r.rg); add('resourceTypes', r.type); add('services', r.service); add('regions', r.region); add('serviceCategories', r.cat); add('meters', r.meter); add('pricingCategories', row.pc); add('resources', r.id, r.name, r.type);
        }, { ignore: new Set(['resourceGroups', 'resourceTypes', 'services', 'regions', 'resources', 'serviceCategories', 'meters', 'pricingCategories', 'tags']) });
        const out = {}; Object.keys(opts).forEach(k => { out[k] = Object.values(opts[k]).sort((a, b) => b.cost - a.cost).map(o => ({ ...o, cost: round(o.cost) })); });
        const tags = {}; RES.forEach(r => Object.entries(r.tags).forEach(([k, v]) => { (tags[k] = tags[k] || new Set()).add(v); }));
        out.tags = Object.keys(tags).sort().map(k => ({ key: k, values: [...tags[k]].sort() }));
        return out;
      }
      if (path === 'summary') return summary(f);
      if (path === 'trend') return trend(f, body.granularity || 'day', body.groupBy, body.top);
      if (path === 'breakdown') return breakdown(f, body.groupBy || 'service', body.top);
      if (path === 'treemap') return treemap(f);
      if (path === 'resources') return resources(f, body.page, body.pageSize, body.sort, body.dir, body.search);
      if (path === 'resources/export') return csv(f);
      if (path.startsWith('resources/tags')) { const id = decodeURIComponent(path.split('id=')[1] || ''); const r = RES.find(x => x.id === id); return { tags: r ? r.tags : {} }; }
      if (path === 'commitment') return commitment(f);
      if (path === 'tags/compliance') return tagCompliance(f, body.showbackKey);
      if (path === 'optimization') { const subs = new Set(visibleSubs(f)); return clone({ advisor: ADVISOR.filter(a => subs.has(a.subscriptionId)).sort((a, b) => b.annualSavings - a.annualSavings), idle: IDLE.filter(a => subs.has(a.subscriptionId)).sort((a, b) => b.monthlyCost - a.monthlyCost) }); }
      if (path === 'anomalies' && method === 'POST') { const subs = new Set(visibleSubs(f)); return clone({ items: ANOMALIES.filter(a => subs.has(a.subscriptionId) && a.date >= f.from && a.date <= f.to && (!body.status || a.status === body.status)).sort((a, b) => b.date.localeCompare(a.date) || b.delta - a.delta) }); }
      if (path.startsWith('anomalies/') && method === 'PATCH') { const a = ANOMALIES.find(x => x.id === +path.split('/')[1]); if (a) { a.status = body.status; a.comment = body.comment || null; a.updatedBy = 'demo@contoso.com'; } return { ok: true }; }
      if (path === 'budgets' && method === 'GET') return clone(budgets());
      if (path === 'budgets' && method === 'POST') { const b = { id: nextId++, isActive: true, thresholds: '50,80,100', startDate: D.monthStart(LAST), ...body, amount: +body.amount }; BUDGETS.push(b); return { id: b.id }; }
      if (path.startsWith('budgets/')) { const id = +path.split('/')[1]; const i = BUDGETS.findIndex(b => b.id === id); if (method === 'DELETE') { BUDGETS.splice(i, 1); return { ok: true }; } Object.assign(BUDGETS[i], body, { amount: +body.amount }); return { id }; }
      if (path === 'admin/grants' && method === 'GET') return clone(GRANTS);
      if (path === 'admin/grants' && method === 'POST') { const s = SUBS.find(x => x.id === body.subscriptionId); GRANTS.push({ id: nextId++, ...body, subscriptionName: body.subscriptionId === '*' ? 'Todas as assinaturas' : (s && s.name), createdBy: 'demo@contoso.com', createdAt: D.today() }); return { ok: true }; }
      if (path.startsWith('admin/grants/')) { const i = GRANTS.findIndex(g => g.id === +path.split('/')[2]); GRANTS.splice(i, 1); return { ok: true }; }
      if (path === 'admin/tag-policies' && method === 'GET') return clone(POLICIES);
      if (path === 'admin/tag-policies' && method === 'PUT') { const p = POLICIES.find(x => x.key === body.key); if (p) Object.assign(p, body); else POLICIES.push(body); return { ok: true }; }
      if (path.startsWith('admin/tag-policies/')) { const i = POLICIES.findIndex(p => p.key === decodeURIComponent(path.split('/')[2])); POLICIES.splice(i, 1); return { ok: true }; }
      if (path === 'admin/subscriptions') return SUBS.map(s => ({ id: s.id, name: s.name, owner: s.owner, costCenter: s.costCenter, environment: s.env, isActive: true }));
      if (path.startsWith('admin/subscriptions/')) { const s = SUBS.find(x => x.id === path.split('/')[2]); if (s) Object.assign(s, { owner: body.owner, costCenter: body.costCenter, env: body.environment }); return { ok: true }; }
      if (path === 'admin/ingestion') return {
        logs: SUBS.map((s, i) => ({ id: 900 + i, source: 'FocusExport', manifest: `cost-exports/focus/${s.id}/finops-focus-daily/${LAST.replace(/-/g, '').slice(0, 6)}01-${LAST.replace(/-/g, '')}/manifest.json`, subscriptionId: s.id, startDate: D.monthStart(LAST), endDate: D.monthEnd(LAST), rowsRead: Math.floor(between(8000, 90000)), rowsLoaded: Math.floor(between(2000, 15000)), status: 'Succeeded', message: null, startedAt: LAST + 'T07:10:00', finishedAt: LAST + 'T07:11:' + String(10 + i * 7).padStart(2, '0') }))
          .concat([{ id: 950, source: 'Advisor', rowsLoaded: ADVISOR.length + IDLE.length, status: 'Succeeded', startedAt: LAST + 'T06:00:00', finishedAt: LAST + 'T06:00:41' }, { id: 951, source: 'Anomaly', rowsLoaded: 3, status: 'Succeeded', startedAt: LAST + 'T08:30:00', finishedAt: LAST + 'T08:30:12' }]),
        freshness: SUBS.map(s => ({ subscriptionId: s.id, name: s.name, lastDate: LAST, lastLoad: LAST + 'T07:11:00' })),
      };
      if (path.startsWith('admin/run/')) return { ok: true, message: 'Executado (demonstração)' };
      return body404(path);
    },
  };
})();
