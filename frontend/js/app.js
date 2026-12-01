/* Aplicação: estado global, barra de filtros (escopo, período, métrica, dimensões), rotas e ciclo de vida das telas. */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  const { esc, fmt, icon, ui } = FO;
  const cfg = window.FINOPS_CONFIG;
  FO.views = FO.views || {};

  const FILTER_DIMS = [
    { dim: 'resourceGroup', key: 'resourceGroups', label: 'Grupo de recursos' },
    { dim: 'resource', key: 'resources', label: 'Recurso' },
    { dim: 'resourceType', key: 'resourceTypes', label: 'Tipo de recurso' },
    { dim: 'service', key: 'services', label: 'Serviço' },
    { dim: 'serviceCategory', key: 'serviceCategories', label: 'Categoria de serviço' },
    { dim: 'region', key: 'regions', label: 'Região' },
    { dim: 'meter', key: 'meters', label: 'Categoria do medidor' },
    { dim: 'pricingCategory', key: 'pricingCategories', label: 'Modelo de preço' },
  ];
  FO.FILTER_DIMS = FILTER_DIMS;
  FO.DIM_LABELS = {
    subscription: 'Assinatura', resourceGroup: 'Grupo de recursos', resource: 'Recurso', resourceType: 'Tipo de recurso',
    service: 'Serviço', serviceCategory: 'Categoria de serviço', region: 'Região', meter: 'Categoria do medidor',
    chargeCategory: 'Tipo de cobrança', pricingCategory: 'Modelo de preço',
  };
  FO.dimLabel = d => d && d.startsWith('tag:') ? 'Tag: ' + d.slice(4) : (FO.DIM_LABELS[d] || d);

  const state = Object.assign(FO.state, {
    me: null, view: 'overview', preset: 'mtd', custom: null, metric: 'effective',
    filters: { subscriptions: [], tags: [] }, labels: {}, options: null, optionsKey: null, gen: 0,
  });
  FILTER_DIMS.forEach(d => { state.filters[d.key] = []; });

  /* ---------------------------------------------------------------- utilidades de estado */
  const app = (FO.app = {
    refDate() { return (state.me && state.me.lastDataDate) || FO.date.add(FO.date.today(), -1); },
    period() { return FO.resolvePeriod(state.preset, app.refDate(), state.custom); },
    subName(id) { const s = (state.me.subscriptions || []).find(x => x.id === id); return s ? s.name : id; },

    body(extra, override) {
      const p = override && override.period ? override.period : app.period();
      const f = { from: p.from, to: p.to };
      Object.keys(state.filters).forEach(k => { if (state.filters[k].length) f[k] = state.filters[k]; });
      if (override && override.filters) Object.assign(f, override.filters);
      return { filters: f, metric: state.metric, ...(extra || {}) };
    },

    hasFilters() { return Object.keys(state.filters).some(k => k !== 'subscriptions' && state.filters[k].length); },

    /** Adiciona filtro a partir de um clique em gráfico/tabela (drill-down / filtro cruzado). */
    addFilter(dim, value, label) {
      if (value == null || value === 'Outros' || value === 'total') return;
      if (dim === 'subscription') {
        state.filters.subscriptions = [value];
      } else if (dim.startsWith('tag:')) {
        const key = dim.slice(4);
        if (!state.filters.tags.some(t => t.key === key && t.value === value)) state.filters.tags.push({ key, value: value === '(sem tag)' ? null : value });
      } else {
        const d = FILTER_DIMS.find(x => x.dim === dim);
        if (!d) return;
        if (!state.filters[d.key].includes(value)) state.filters[d.key] = [...state.filters[d.key], value];
      }
      if (label) state.labels[dim + '|' + value] = label;
      ui.toast(`Filtro aplicado: ${FO.dimLabel(dim)} = ${label || value}`);
      app.changed();
    },

    changed() { app.writeHash(); renderFilterBar(); renderView(); },
    go(view) { location.hash = '#' + view + app.hashQuery(); },

    hashQuery() {
      const payload = { p: state.preset, m: state.metric, f: state.filters, c: state.custom, l: state.labels };
      try { return '?s=' + btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/=+$/, ''); } catch (e) { return ''; }
    },
    writeHash() { history.replaceState(null, '', '#' + state.view + app.hashQuery()); },
    readHash() {
      const [view, query] = location.hash.slice(1).split('?');
      if (view && FO.views[view]) state.view = view;
      const m = /(?:^|&)s=([^&]+)/.exec(query || '');
      if (m) {
        try {
          const p = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
          state.preset = p.p || state.preset; state.metric = p.m || state.metric; state.custom = p.c || null; state.labels = p.l || {};
          Object.keys(state.filters).forEach(k => { state.filters[k] = (p.f && p.f[k]) || []; });
        } catch (e) { /* link inválido: ignora */ }
      }
    },

    async options() {
      const key = JSON.stringify([app.period(), state.filters.subscriptions, state.metric]);
      if (state.optionsKey !== key) {
        state.options = await FO.api.post('filters', app.body(null, { filters: {} }));
        state.optionsKey = key;
      }
      return state.options;
    },

    labelFor(dim, value) {
      if (dim === 'subscription') return app.subName(value);
      if (dim === 'resourceType') return fmt.resourceType(value);
      return state.labels[dim + '|' + value] || (dim === 'resource' ? String(value).split('/').pop() : value);
    },

    gen() { return state.gen; },
    stale(g) { return g !== state.gen; },
  });

  /* ---------------------------------------------------------------- barra de filtros */
  function renderFilterBar() {
    const bar = document.getElementById('filterbar');
    const p = app.period();
    const subs = state.me.subscriptions;
    const selSubs = state.filters.subscriptions;
    const subsLabel = !selSubs.length ? `Todas (${subs.length})` : selSubs.length === 1 ? app.subName(selSubs[0]) : `${selSubs.length} de ${subs.length}`;
    const periodLabel = (FO.PERIODS.find(x => x.id === state.preset) || {}).label;
    const chips = [];
    FILTER_DIMS.forEach(d => {
      const vals = state.filters[d.key];
      if (!vals.length) return;
      const shown = vals.slice(0, 2).map(v => app.labelFor(d.dim, v)).join(', ') + (vals.length > 2 ? ` +${vals.length - 2}` : '');
      chips.push(`<span class="chip" title="${esc(vals.map(v => app.labelFor(d.dim, v)).join(', '))}"><span><span class="k">${esc(d.label)}:</span> ${esc(shown)}</span><button aria-label="Remover filtro ${esc(d.label)}" data-rm="${d.key}">${icon('x')}</button></span>`);
    });
    const byKey = {};
    state.filters.tags.forEach(t => { (byKey[t.key] = byKey[t.key] || []).push(t.value == null ? '(sem tag)' : t.value); });
    Object.entries(byKey).forEach(([k, vals]) => chips.push(`<span class="chip"><span><span class="k">Tag ${esc(k)}:</span> ${esc(vals.join(', '))}</span><button aria-label="Remover filtro de tag ${esc(k)}" data-rmtag="${esc(k)}">${icon('x')}</button></span>`));

    bar.innerHTML = `
      <button class="pill-btn" id="f-subs" aria-haspopup="listbox">${icon('layers')}<span class="k">Assinaturas:</span><b>${esc(subsLabel)}</b>${icon('chevron')}</button>
      <button class="pill-btn" id="f-period" aria-haspopup="listbox">${icon('calendar')}<b>${esc(periodLabel)}</b><span class="k num">${fmt.date(p.from, { day: '2-digit', month: '2-digit' })} – ${fmt.date(p.to)}</span>${icon('chevron')}</button>
      ${ui.seg('metric', [['effective', 'Amortizado'], ['billed', 'Real (faturado)']], state.metric)}
      <span class="divider"></span>
      <button class="btn ghost" id="f-add">${icon('filter')}Adicionar filtro</button>
      ${chips.join('')}
      ${chips.length ? '<button class="link-btn" id="f-clear">Limpar filtros</button>' : ''}`;

    bar.querySelector('#f-subs').onclick = e => ui.multiSelect(e.currentTarget, {
      title: 'Assinaturas', selected: selSubs,
      options: subs.map(s => ({ value: s.id, label: s.name, meta: s.environment || '' })),
      onApply: vals => { state.filters.subscriptions = vals.length === subs.length ? [] : vals; app.changed(); },
    });
    bar.querySelector('#f-period').onclick = e => openPeriod(e.currentTarget);
    ui.bindSeg(bar, 'metric', v => { state.metric = v; app.changed(); });
    bar.querySelector('#f-add').onclick = e => openAddFilter(e.currentTarget);
    bar.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { state.filters[b.dataset.rm] = []; app.changed(); });
    bar.querySelectorAll('[data-rmtag]').forEach(b => b.onclick = () => { state.filters.tags = state.filters.tags.filter(t => t.key !== b.dataset.rmtag); app.changed(); });
    const clear = bar.querySelector('#f-clear');
    if (clear) clear.onclick = () => { FILTER_DIMS.forEach(d => { state.filters[d.key] = []; }); state.filters.tags = []; app.changed(); };
  }

  function openPeriod(anchor) {
    const p = app.period();
    const root = FO.h(`<div style="display:flex;flex-direction:column;min-height:0">
      <div class="pop-body">${FO.PERIODS.filter(x => x.id !== 'custom').map(x => {
        const r = FO.resolvePeriod(x.id, app.refDate());
        return `<div class="opt ${x.id === state.preset ? 'sel' : ''}" data-p="${x.id}" tabindex="0" role="option"><span class="check">${x.id === state.preset ? '✓' : ''}</span><span class="lbl">${esc(x.label)}</span><span class="meta num">${fmt.date(r.from, { day: '2-digit', month: '2-digit' })} – ${fmt.date(r.to, { day: '2-digit', month: '2-digit' })}</span></div>`;
      }).join('')}</div>
      <div class="pop-foot" style="flex-direction:column;align-items:stretch;gap:8px">
        <div class="small muted">Intervalo personalizado</div>
        <div style="display:flex;gap:6px;align-items:center"><input class="input" type="date" id="pc-from" value="${p.from}" aria-label="Data inicial"><span>–</span><input class="input" type="date" id="pc-to" value="${p.to}" aria-label="Data final"></div>
        <button class="btn primary" id="pc-apply">Aplicar intervalo</button>
      </div></div>`);
    root.querySelectorAll('[data-p]').forEach(o => {
      const pickIt = () => { state.preset = o.dataset.p; state.custom = null; ui.closePopover(); app.changed(); };
      o.onclick = pickIt; o.onkeydown = e => { if (e.key === 'Enter') pickIt(); };
    });
    root.querySelector('#pc-apply').onclick = () => {
      const from = root.querySelector('#pc-from').value, to = root.querySelector('#pc-to').value;
      if (!from || !to || to < from) { ui.toast('Intervalo inválido', 'error'); return; }
      if (FO.date.diff(from, to) > 800) { ui.toast('Período máximo de 800 dias', 'error'); return; }
      state.preset = 'custom'; state.custom = { from, to }; ui.closePopover(); app.changed();
    };
    ui.popover(anchor, root);
  }

  async function openAddFilter(anchor) {
    const items = FILTER_DIMS.map(d => ({ value: d.dim, label: d.label }));
    items.push({ value: '__tag', label: 'Tag…' });
    ui.multiSelect(anchor, {
      title: 'Filtrar por', options: items, single: true,
      onApply: async ([dim]) => {
        let opts;
        try { opts = await app.options(); } catch (e) { ui.toast(e.message, 'error'); return; }
        if (dim === '__tag') {
          ui.multiSelect(anchor, {
            title: 'Chave da tag', single: true, options: (opts.tags || []).map(t => ({ value: t.key, label: t.key, meta: t.values.length + ' valores' })),
            onApply: ([key]) => {
              const t = opts.tags.find(x => x.key === key);
              const current = state.filters.tags.filter(x => x.key === key).map(x => x.value == null ? '(sem tag)' : x.value);
              ui.multiSelect(anchor, {
                title: 'Tag ' + key, selected: current,
                options: [{ value: '(sem tag)', label: '(sem tag)' }].concat(t.values.map(v => ({ value: v, label: v }))),
                onApply: vals => { state.filters.tags = state.filters.tags.filter(x => x.key !== key).concat(vals.map(v => ({ key, value: v === '(sem tag)' ? null : v }))); app.changed(); },
              });
            },
          });
          return;
        }
        const d = FILTER_DIMS.find(x => x.dim === dim);
        const list = opts[d.key] || [];
        ui.multiSelect(anchor, {
          title: d.label, selected: state.filters[d.key],
          options: list.map(o => ({ value: o.value, label: dim === 'resource' ? (o.label || o.value) : dim === 'resourceType' ? fmt.resourceType(o.value) : o.value, meta: fmt.moneyShort(o.cost) })),
          onApply: vals => {
            state.filters[d.key] = vals;
            if (dim === 'resource') vals.forEach(v => { const o = list.find(x => x.value === v); if (o) state.labels['resource|' + v] = o.label; });
            app.changed();
          },
        });
      },
    });
  }

  /* ---------------------------------------------------------------- telas */
  async function renderView() {
    const view = FO.views[state.view] || FO.views.overview;
    const g = ++state.gen;
    FO.$$('.sidenav a').forEach(a => a.classList.toggle('active', a.dataset.view === state.view));
    document.getElementById('sidenav').classList.remove('open');
    document.getElementById('page-title').textContent = view.title;
    document.title = view.title + ' · ' + (cfg.appName || 'Azure FinOps');
    const p = app.period();
    const scope = state.filters.subscriptions.length ? state.filters.subscriptions.map(app.subName).join(', ') : 'Todas as assinaturas';
    document.getElementById('page-sub').textContent = view.subtitle ? view.subtitle() : `${scope} · ${fmt.date(p.from)} a ${fmt.date(p.to)} · ${state.metric === 'effective' ? 'custo amortizado' : 'custo real'} em BRL`;
    const actions = document.getElementById('page-actions');
    actions.innerHTML = `${view.actions ? view.actions() : ''}
      <button class="btn" id="act-link" title="Copiar link com os filtros atuais">${icon('link')}Copiar link</button>
      <button class="btn" id="act-refresh" title="Recarregar dados">${icon('refresh')}Atualizar</button>`;
    actions.querySelector('#act-link').onclick = async () => { try { await navigator.clipboard.writeText(location.href); ui.toast('Link copiado para a área de transferência'); } catch (e) { ui.toast('Não foi possível copiar o link', 'error'); } };
    actions.querySelector('#act-refresh').onclick = () => { state.optionsKey = null; renderView(); };
    if (view.bindActions) view.bindActions(actions);
    document.getElementById('filterbar').classList.toggle('hidden', !!view.noFilters);

    const root = document.getElementById('view');
    FO.charts.disposeAll();
    root.innerHTML = '';
    try {
      await view.render(root, { gen: g });
    } catch (e) {
      if (app.stale(g)) return;
      console.error(e);
      root.innerHTML = `<div class="card"><div class="card-body">${ui.empty('Não foi possível carregar os dados: ' + e.message, 'alert')}</div></div>`;
      if (e.status === 401 || e.status === 403) ui.toast(e.message, 'error');
    }
  }
  FO.app.render = renderView;

  function bindKpiLinks(root) {
    root.addEventListener('click', e => { const k = e.target.closest('[data-goto]'); if (k) app.go(k.dataset.goto); });
    root.addEventListener('keydown', e => { const k = e.target.closest('[data-goto]'); if (k && e.key === 'Enter') app.go(k.dataset.goto); });
  }

  /* ---------------------------------------------------------------- shell */
  function renderShell() {
    const me = state.me;
    document.getElementById('app-name').textContent = cfg.appName || 'Azure FinOps';
    document.getElementById('user-name').textContent = me.name || me.upn;
    document.getElementById('user-role').textContent = me.isAdmin ? 'Administrador FinOps' : 'Leitor';
    document.getElementById('user-avatar').textContent = fmt.initials(me.name || me.upn);
    FO.$$('.admin-only').forEach(el => el.classList.toggle('hidden', !me.isAdmin));
    const fresh = document.getElementById('fresh-pill');
    if (me.lastDataDate) {
      const age = FO.date.diff(me.lastDataDate, FO.date.today());
      document.getElementById('fresh-text').textContent = 'Dados até ' + fmt.date(me.lastDataDate);
      fresh.classList.toggle('stale', age > 3);
      fresh.title = age > 3 ? 'Atenção: dados com mais de 3 dias de atraso. Verifique a ingestão.' : 'Custos do Azure são consolidados com 1 a 2 dias de atraso.';
    } else {
      document.getElementById('fresh-text').textContent = 'Sem dados carregados';
      fresh.classList.add('stale');
    }
    if (cfg.mock) document.getElementById('notices').innerHTML = `<div class="notice info">${icon('info')}<div><b>Modo demonstração.</b> Os dados são fictícios e gerados no navegador. Configure <code>js/config.js</code> com <code>mock: false</code> para usar a API real com Entra ID.</div></div>`;
    if (!me.subscriptions.length) document.getElementById('notices').innerHTML += `<div class="notice warn">${icon('alert')}<div>Nenhuma assinatura com dados carregados. Verifique os exports FOCUS e a ingestão em <a href="#admin">Configurações</a>.</div></div>`;
    FO.charts.seedColors('subscription', me.subscriptions.map(s => s.id));

    const setTheme = mode => {   // 'light' | 'dark' | 'auto' (segue o sistema)
      if (mode === 'auto') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', mode);
      try { mode === 'auto' ? localStorage.removeItem('finops.theme') : localStorage.setItem('finops.theme', mode); } catch (e) { /* armazenamento indisponível */ }
      renderView();
    };
    document.getElementById('theme-toggle').onclick = () => {
      const cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      setTheme(cur === 'dark' ? 'light' : 'dark');
    };
    document.getElementById('menu-toggle').onclick = () => document.getElementById('sidenav').classList.toggle('open');
    document.getElementById('user-btn').onclick = e => {
      const pop = ui.popover(e.currentTarget, `<div class="pop-head"><div class="pop-title">${esc(me.name)}</div><div class="small muted">${esc(me.upn)}</div>
        <div>${me.isAdmin ? ui.status('info', 'Administrador FinOps') : ui.status('good', 'Leitor')}</div>
        <div class="small muted">${me.subscriptions.length} assinatura(s) visível(is)</div></div>
        <div class="pop-body"><div class="small muted" style="padding:4px 8px">Tema</div>
        ${[['light', 'Claro'], ['dark', 'Escuro'], ['auto', 'Automático (sistema)']].map(([k, l]) =>
          `<div class="opt" data-theme-opt="${k}"><span class="lbl">${(document.documentElement.getAttribute('data-theme') || 'auto') === k ? '✓ ' : ''}${l}</span></div>`).join('')}
        <div class="opt" id="logout">${icon('logout')}<span class="lbl">Sair</span></div></div>`);
      pop.querySelectorAll('[data-theme-opt]').forEach(o => o.onclick = () => { ui.closePopover(); setTheme(o.dataset.themeOpt); });
      pop.querySelector('#logout').onclick = () => FO.auth.logout();
    };
    FO.$$('.sidenav a').forEach(a => a.addEventListener('click', e => { e.preventDefault(); app.go(a.dataset.view); }));
    bindKpiLinks(document.getElementById('view'));
    window.addEventListener('hashchange', () => { app.readHash(); renderFilterBar(); renderView(); });
    let lastScheme = matchMedia('(prefers-color-scheme: dark)').matches;
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => { if (e.matches !== lastScheme && !document.documentElement.getAttribute('data-theme')) { lastScheme = e.matches; renderView(); } });

    // contador de anomalias novas no menu
    const ref = app.refDate();
    FO.api.post('anomalies', { filters: { from: FO.date.add(ref, -30), to: ref }, status: 'Nova' }).then(r => {
      const n = (r.items || []).length; const b = document.getElementById('nav-anomalies');
      b.textContent = n; b.classList.toggle('hidden', !n); b.title = n + ' anomalia(s) nova(s) nos últimos 30 dias';
    }).catch(() => {});
  }

  /* ---------------------------------------------------------------- inicialização */
  async function start() {
    if (!FO.auth.molduraPermitida()) {
      // Emoldurado por um site que não é o Newave Core: não carrega nada (proteção contra clickjacking).
      document.body.innerHTML = `<div class="login-screen"><div class="login-card"><h1>Abra no endereço próprio</h1>
        <p>Este portal só pode ser exibido dentro do Newave Core.</p>
        <a class="btn primary" href="${esc(location.origin + location.pathname)}" target="_blank" rel="noopener">Abrir o portal</a></div></div>`;
      return;
    }
    try {
      const account = await FO.auth.init();
      if (!account) {
        document.getElementById('login').classList.remove('hidden');
        document.getElementById('btn-login').onclick = () => FO.auth.login().catch(e => { document.getElementById('login-error').textContent = e.message; });
        return;
      }
      state.me = await FO.api.get('me');
      document.getElementById('app').classList.remove('hidden');
      app.readHash();
      renderShell();
      renderFilterBar();
      app.writeHash();
      renderView();
    } catch (e) {
      console.error(e);
      document.getElementById('app').classList.add('hidden');
      document.getElementById('login').classList.remove('hidden');
      document.getElementById('btn-login').onclick = () => FO.auth.login();
      document.getElementById('login-error').textContent = e.status === 403
        ? e.message
        : 'Falha ao iniciar: ' + e.message;
    }
  }
  document.addEventListener('DOMContentLoaded', start);
})();
