/* Utilitários: formatação pt-BR, datas, DOM. */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  FO.views = FO.views || {};
  FO.state = FO.state || {};   // estado global (preenchido por app.js e pelas telas)

  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const brl0 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const num = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
  const int = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });

  FO.fmt = {
    money(v) { return v == null || isNaN(v) ? '—' : brl.format(v); },
    money0(v) { return v == null || isNaN(v) ? '—' : brl0.format(v); },
    /** Valor compacto: R$ 1,2 mil / R$ 3,4 mi */
    moneyShort(v) {
      if (v == null || isNaN(v)) return '—';
      const a = Math.abs(v);
      if (a >= 1e6) return 'R$ ' + num.format(v / 1e6) + ' mi';
      if (a >= 1e4) return 'R$ ' + num.format(v / 1e3) + ' mil';
      return brl0.format(v);
    },
    axisMoney(v) {
      const a = Math.abs(v);
      if (a >= 1e6) return num.format(v / 1e6) + ' mi';
      if (a >= 1e3) return num.format(v / 1e3) + ' mil';
      return int.format(v);
    },
    pct(v, digits = 1) { return v == null || isNaN(v) ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: digits, minimumFractionDigits: digits }) + '%'; },
    num(v) { return v == null ? '—' : num.format(v); },
    int(v) { return v == null ? '—' : int.format(v); },
    date(iso, opts) {
      if (!iso) return '—';
      const d = FO.date.parse(iso);
      return d.toLocaleDateString('pt-BR', opts || { day: '2-digit', month: '2-digit', year: 'numeric' });
    },
    dayShort(iso) { const d = FO.date.parse(iso); return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', ''); },
    month(iso) { const d = FO.date.parse(iso); const s = d.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }).replace('.', '').replace(' de ', '/'); return s.charAt(0).toUpperCase() + s.slice(1); },
    monthLong(iso) { const d = FO.date.parse(iso); const s = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); },
    resourceType(t) {
      if (!t) return '—';
      const map = FO.RESOURCE_TYPE_NAMES;
      return map[t.toLowerCase()] || t.split('/').slice(-1)[0];
    },
    initials(name) { return (name || '?').split(/[\s.@]+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join(''); },
  };

  FO.RESOURCE_TYPE_NAMES = {
    'microsoft.compute/virtualmachines': 'Máquina virtual',
    'microsoft.compute/disks': 'Disco gerenciado',
    'microsoft.compute/snapshots': 'Snapshot',
    'microsoft.compute/virtualmachinescalesets': 'Conjunto de dimensionamento de VMs',
    'microsoft.sql/servers/databases': 'Banco SQL',
    'microsoft.sql/servers/elasticpools': 'Pool elástico SQL',
    'microsoft.storage/storageaccounts': 'Conta de armazenamento',
    'microsoft.web/serverfarms': 'Plano do App Service',
    'microsoft.web/sites': 'App Service',
    'microsoft.containerservice/managedclusters': 'Cluster AKS',
    'microsoft.network/applicationgateways': 'Application Gateway',
    'microsoft.network/publicipaddresses': 'IP público',
    'microsoft.network/virtualnetworkgateways': 'Gateway de VPN',
    'microsoft.network/loadbalancers': 'Load Balancer',
    'microsoft.network/frontdoors': 'Front Door',
    'microsoft.cdn/profiles': 'Front Door / CDN',
    'microsoft.network/natgateways': 'NAT Gateway',
    'microsoft.datafactory/factories': 'Data Factory',
    'microsoft.synapse/workspaces': 'Synapse Analytics',
    'microsoft.databricks/workspaces': 'Databricks',
    'microsoft.operationalinsights/workspaces': 'Log Analytics',
    'microsoft.insights/components': 'Application Insights',
    'microsoft.keyvault/vaults': 'Key Vault',
    'microsoft.cognitiveservices/accounts': 'Azure OpenAI / IA',
    'microsoft.recoveryservices/vaults': 'Cofre de backup',
    'microsoft.documentdb/databaseaccounts': 'Cosmos DB',
    'microsoft.cache/redis': 'Cache Redis',
    'microsoft.capacity/reservationorders': 'Reserva',
  };

  /* ---------------------------------------------------------------- datas (sempre em "data local" AAAA-MM-DD) */
  FO.date = {
    parse(iso) { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); },
    iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); },
    add(iso, days) { const d = FO.date.parse(iso); d.setDate(d.getDate() + days); return FO.date.iso(d); },
    addMonths(iso, n) { const d = FO.date.parse(iso); return FO.date.iso(new Date(d.getFullYear(), d.getMonth() + n, 1)); },
    monthStart(iso) { return iso.slice(0, 8) + '01'; },
    monthEnd(iso) { const d = FO.date.parse(iso); return FO.date.iso(new Date(d.getFullYear(), d.getMonth() + 1, 0)); },
    diff(a, b) { return Math.round((FO.date.parse(b) - FO.date.parse(a)) / 86400000); },
    range(from, to) { const out = []; let d = from; while (d <= to) { out.push(d); d = FO.date.add(d, 1); } return out; },
    today() { return FO.date.iso(new Date()); },
    weekday(iso) { return (FO.date.parse(iso).getDay() + 6) % 7; }, // 0 = segunda
  };

  /* Presets de período (como o seletor do Cost Analysis) */
  FO.PERIODS = [
    { id: 'mtd', label: 'Mês atual' },
    { id: 'lastMonth', label: 'Mês anterior' },
    { id: 'last7', label: 'Últimos 7 dias' },
    { id: 'last30', label: 'Últimos 30 dias' },
    { id: 'last90', label: 'Últimos 90 dias' },
    { id: 'last3m', label: 'Últimos 3 meses' },
    { id: 'last6m', label: 'Últimos 6 meses' },
    { id: 'last12m', label: 'Últimos 12 meses' },
    { id: 'ytd', label: 'Ano atual' },
    { id: 'custom', label: 'Personalizado' },
  ];

  FO.resolvePeriod = function (preset, ref, custom) {
    const D = FO.date;
    const ms = D.monthStart(ref);
    switch (preset) {
      case 'mtd': return { from: ms, to: ref };
      case 'lastMonth': { const f = D.addMonths(ms, -1); return { from: f, to: D.monthEnd(f) }; }
      case 'last7': return { from: D.add(ref, -6), to: ref };
      case 'last30': return { from: D.add(ref, -29), to: ref };
      case 'last90': return { from: D.add(ref, -89), to: ref };
      case 'last3m': { const f = D.addMonths(ms, -3); return { from: f, to: D.add(ms, -1) }; }
      case 'last6m': { const f = D.addMonths(ms, -6); return { from: f, to: D.add(ms, -1) }; }
      case 'last12m': { const f = D.addMonths(ms, -12); return { from: f, to: D.add(ms, -1) }; }
      case 'ytd': return { from: ref.slice(0, 4) + '-01-01', to: ref };
      case 'custom': return custom || { from: ms, to: ref };
      default: return { from: ms, to: ref };
    }
  };

  /* ---------------------------------------------------------------- DOM */
  FO.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  };
  FO.$ = (sel, root) => (root || document).querySelector(sel);
  FO.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  FO.h = function (html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  FO.debounce = function (fn, ms) { let t; return function (...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), ms); }; };
  FO.icon = function (name) {
    const paths = {
      download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
      refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      x: '<path d="M6 6l12 12M18 6L6 18"/>',
      filter: '<path d="M3 5h18l-7 8v6l-4 2v-8L3 5z"/>',
      calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>',
      layers: '<path d="M12 2l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/>',
      chevron: '<path d="M6 9l6 6 6-6"/>',
      edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/>',
      trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
      info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>',
      money: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>',
      trend: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
      target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
      bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
      tag: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/>',
      alert: '<path d="M12 3l9.5 17h-19L12 3z"/><path d="M12 10v4M12 17.5v.01"/>',
      shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/>',
      pie: '<path d="M21 12A9 9 0 1 1 12 3v9h9z"/>',
      calc: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 11h2M14 11h2M8 15h2M14 15h2M8 19h2M14 19h2"/>',
      logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
      link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
      table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/>',
      chart: '<path d="M3 3v18h18"/><path d="M8 17V11M13 17V7M18 17v-4"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5"/>',
      external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    };
    return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + (paths[name] || '') + '</svg>';
  };
})();
