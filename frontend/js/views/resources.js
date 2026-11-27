/* Recursos: inventário de custos por recurso (paginação e ordenação no servidor) + painel de detalhes. */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc, icon } = FO;
  const st = (FO.state.resources = FO.state.resources || { page: 1, pageSize: 50, sort: 'cost', dir: 'desc', search: '' });

  /** Painel lateral com o detalhe de custo de um recurso. */
  FO.openResource = async function (id, label) {
    const app = FO.app;
    if (!id || id === 'Outros') return;
    const name = label || String(id).split('/').pop();
    const body = ui.drawer(name, esc(id), ui.skeleton(400));
    try {
      const over = { filters: { resources: [id] } };
      const [trend, meters, tagsRes, sum] = await Promise.all([
        FO.api.post('trend', app.body({ granularity: 'day', groupBy: 'meter', top: 6 }, over)),
        FO.api.post('breakdown', app.body({ groupBy: 'meter', top: 20 }, over)),
        FO.api.get('resources/tags?id=' + encodeURIComponent(id)),
        FO.api.post('breakdown', app.body({ groupBy: 'resource', top: 1 }, over)),
      ]);
      const r = sum.rows[0] || {};
      const parts = String(id).split('/');
      const iSub = parts.indexOf('subscriptions'), iRg = parts.indexOf('resourcegroups'), iProv = parts.indexOf('providers');
      const sub = iSub >= 0 ? parts[iSub + 1] : r.subscriptionId;
      const rg = iRg >= 0 ? parts[iRg + 1] : '—';
      const type = iProv >= 0 ? parts.slice(iProv + 1, iProv + 3).join('/') : '—';
      body.innerHTML = `
        <div class="grid g-2" style="gap:12px">
          <div class="card kpi"><div class="label">Custo no período</div><div class="value num">${fmt.money(r.cost)}</div><div class="foot">${ui.delta(r.deltaPct)}<span>vs ${fmt.money0(r.prevCost)}</span></div></div>
          <div class="card kpi"><div class="label">Média diária</div><div class="value num">${fmt.money((r.cost || 0) / Math.max(trend.periods.length, 1))}</div><div class="foot">${fmt.int(trend.periods.length)} dias</div></div>
        </div>
        <dl class="kv">
          <dt>Assinatura</dt><dd>${esc(app.subName(sub))}</dd>
          <dt>Grupo de recursos</dt><dd>${esc(rg)}</dd>
          <dt>Tipo</dt><dd>${esc(fmt.resourceType(type))} <span class="muted small">${esc(type)}</span></dd>
          <dt>Tags</dt><dd>${ui.tags(tagsRes.tags, 20)}</dd>
        </dl>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" id="dr-filter">${icon('filter')}Filtrar dashboard por este recurso</button>
          ${id.startsWith('/subscriptions/') ? `<a class="btn" href="https://portal.azure.com/#@/resource${esc(id)}" target="_blank" rel="noopener">${icon('external')}Abrir no portal do Azure</a>` : ''}
        </div>
        <div><h3 style="margin:0 0 6px;font-size:15px">Custo diário por categoria de medidor</h3><div class="chart short" id="dr-trend"></div></div>
        <div><h3 style="margin:0 0 6px;font-size:15px">Medidores</h3><div id="dr-meters"></div></div>`;
      body.querySelector('#dr-filter').onclick = () => { ui.closeDrawer(); app.addFilter('resource', id, name); };
      charts.mount(body.querySelector('#dr-trend'), charts.stackedColumns(trend.periods, trend.series, 'meter', { tooltipTitle: d => fmt.date(d) }));
      ui.table(body.querySelector('#dr-meters'), {
        rows: meters.rows, sortKey: 'cost',
        columns: [
          { key: 'label', label: 'Medidor' },
          { key: 'cost', label: 'Custo', align: 'r', render: x => fmt.money(x.cost) },
          { key: 'deltaPct', label: 'Var. %', align: 'r', render: x => ui.delta(x.deltaPct) },
          { key: 'share', label: '% do recurso', render: x => ui.shareBar(x.share) },
        ],
      });
    } catch (e) {
      body.innerHTML = ui.empty('Falha ao carregar o recurso: ' + e.message, 'alert');
    }
  };

  FO.views.resources = {
    title: 'Recursos',
    actions: () => `<button class="btn" id="act-export">${icon('download')}Exportar CSV</button>`,
    bindActions: a => { a.querySelector('#act-export').onclick = () => FO.api.download('resources/export', FO.app.body(), `custos-recursos-${FO.date.today()}.csv`).catch(e => ui.toast(e.message, 'error')); },

    async render(root, { gen }) {
      const app = FO.app;
      root.innerHTML = `
        <div class="grid g-2">
          ${ui.card({ title: 'Custo por tipo de recurso', body: '<div class="chart short" id="rs-types"></div>' })}
          ${ui.card({ title: 'Custo por categoria de serviço', body: '<div class="chart short" id="rs-cats"></div>' })}
        </div>
        <div class="card mt">
          <div class="card-head">
            <h3 id="rs-title">Recursos</h3>
            <div class="tools">
              <div style="position:relative"><input class="input" type="search" id="rs-search" placeholder="Pesquisar nome, grupo ou tipo…" value="${esc(st.search)}" style="width:280px;padding-left:30px" aria-label="Pesquisar recursos"><span style="position:absolute;left:9px;top:8px;color:var(--text-3)">${icon('search')}</span></div>
            </div>
          </div>
          <div id="rs-table">${ui.skeleton(400)}</div>
          <div class="pager" id="rs-pager"></div>
        </div>`;

      const [types, cats] = await Promise.all([
        FO.api.post('breakdown', app.body({ groupBy: 'resourceType', top: 10 })),
        FO.api.post('breakdown', app.body({ groupBy: 'serviceCategory', top: 10 })),
      ]);
      if (app.stale(gen)) return;
      charts.mount(document.getElementById('rs-types'), charts.rankBars(types.rows.map(r => ({ ...r, label: fmt.resourceType(r.label) })), { showPrev: true, labelWidth: 170 }), {
        click: p => { const r = types.rows[types.rows.length - 1 - p.dataIndex]; if (r) app.addFilter('resourceType', r.key, fmt.resourceType(r.key)); },
      });
      charts.mount(document.getElementById('rs-cats'), charts.rankBars(cats.rows, { showPrev: true, labelWidth: 170 }), {
        click: p => { const r = cats.rows[cats.rows.length - 1 - p.dataIndex]; if (r) app.addFilter('serviceCategory', r.key, r.label); },
      });

      const tableEl = document.getElementById('rs-table');
      const pager = document.getElementById('rs-pager');
      async function load() {
        const data = await FO.api.post('resources', app.body({ page: st.page, pageSize: st.pageSize, sort: st.sort, dir: st.dir, search: st.search || null }));
        if (app.stale(gen)) return;
        document.getElementById('rs-title').textContent = `Recursos (${fmt.int(data.total)})`;
        const cols = [
          { key: 'name', label: 'Recurso', render: r => `<span class="cell-main" title="${esc(r.id)}">${esc(r.name)}</span><span class="cell-sub">${esc(fmt.resourceType(r.type))}</span>` },
          { key: 'resourceGroup', label: 'Grupo de recursos' },
          { key: 'subscription', label: 'Assinatura', render: r => esc(r.subscriptionName) },
          { key: 'region', label: 'Região' },
          { key: 'tags', label: 'Tags', sortable: false, render: r => ui.tags(r.tags, 3) },
          { key: 'prevCost', label: 'Anterior', align: 'r', sortable: false, render: r => fmt.money(r.prevCost) },
          { key: 'cost', label: 'Custo', align: 'r', render: r => `<b>${fmt.money(r.cost)}</b>` },
          { key: 'deltaPct', label: 'Var. %', align: 'r', sortable: false, render: r => r.deltaPct == null ? (r.prevCost ? '—' : ui.status('info', 'Novo')) : ui.delta(r.deltaPct) },
        ];
        // ordenação no servidor
        tableEl.innerHTML = !data.rows.length ? ui.empty('Nenhum recurso encontrado') : `<div class="table-wrap"><table class="data"><thead><tr>${cols.map(c => `<th class="${c.align === 'r' ? 'r' : ''} ${c.sortable !== false ? 'sortable' : ''}" data-k="${c.key}" scope="col">${esc(c.label)}${st.sort === c.key ? `<span class="arrow">${st.dir === 'asc' ? '↑' : '↓'}</span>` : ''}</th>`).join('')}</tr></thead>
          <tbody>${data.rows.map((r, i) => `<tr class="clickable" data-i="${i}">${cols.map(c => `<td class="${c.align === 'r' ? 'r' : ''}">${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        tableEl.querySelectorAll('th.sortable').forEach(th => th.onclick = () => { const k = th.dataset.k; st.dir = st.sort === k && st.dir === 'desc' ? 'asc' : 'desc'; st.sort = k; st.page = 1; load(); });
        tableEl.querySelectorAll('tbody tr').forEach(tr => tr.onclick = () => { const r = data.rows[+tr.dataset.i]; FO.openResource(r.id, r.name); });
        const pages = Math.max(1, Math.ceil(data.total / st.pageSize));
        pager.innerHTML = `<span>${fmt.int((st.page - 1) * st.pageSize + 1)}–${fmt.int(Math.min(st.page * st.pageSize, data.total))} de ${fmt.int(data.total)}</span>
          <select class="select" id="rs-ps" aria-label="Itens por página">${[25, 50, 100, 200].map(n => `<option ${n === st.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <button class="btn" id="rs-prev" ${st.page <= 1 ? 'disabled' : ''}>Anterior</button><span>Página ${st.page} de ${pages}</span><button class="btn" id="rs-next" ${st.page >= pages ? 'disabled' : ''}>Próxima</button>`;
        pager.querySelector('#rs-prev').onclick = () => { st.page--; load(); };
        pager.querySelector('#rs-next').onclick = () => { st.page++; load(); };
        pager.querySelector('#rs-ps').onchange = e => { st.pageSize = +e.target.value; st.page = 1; load(); };
      }
      document.getElementById('rs-search').addEventListener('input', FO.debounce(e => { st.search = e.target.value; st.page = 1; load(); }, 350));
      await load();
    },
  };
})();
