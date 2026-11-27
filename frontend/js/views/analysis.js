/* Análise de custos: explorador no estilo Cost Analysis do Azure (agrupar por, granularidade, tipo de gráfico, drill-down). */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc, icon } = FO;
  const DRILL = { subscription: 'resourceGroup', resourceGroup: 'resource', service: 'meter', meter: 'resource', region: 'service', serviceCategory: 'service', resourceType: 'resource', pricingCategory: 'service', chargeCategory: 'service' };
  const st = (FO.state.analysis = FO.state.analysis || { groupBy: 'service', granularity: 'day', chart: 'columns' });

  FO.views.analysis = {
    title: 'Análise de custos',
    actions: () => `<button class="btn" id="act-export">${icon('download')}Exportar CSV</button>`,
    bindActions: a => {
      a.querySelector('#act-export').onclick = async () => {
        try {
          const data = await FO.api.post('breakdown', FO.app.body({ groupBy: st.groupBy, top: 500 }));
          const lines = [[FO.dimLabel(st.groupBy), 'Custo (BRL)', 'Período anterior (BRL)', 'Variação (BRL)', 'Variação %', '% do total'].join(';')];
          data.rows.forEach(r => lines.push([`"${String(r.label).replace(/"/g, '""')}"`, r.cost, r.prevCost, r.delta, r.deltaPct == null ? '' : r.deltaPct, r.share].map(x => String(x).replace('.', ',')).join(';')));
          const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
          const el = document.createElement('a'); el.href = URL.createObjectURL(blob); el.download = `analise-${st.groupBy.replace(':', '-')}-${FO.date.today()}.csv`; el.click();
        } catch (e) { ui.toast(e.message, 'error'); }
      };
    },

    async render(root, { gen }) {
      const app = FO.app;
      const opts = await app.options();
      if (app.stale(gen)) return;
      const dims = ['subscription', 'resourceGroup', 'resource', 'resourceType', 'service', 'serviceCategory', 'region', 'meter', 'pricingCategory', 'chargeCategory'];
      const tagDims = (opts.tags || []).map(t => 'tag:' + t.key);
      if (![...dims, ...tagDims].includes(st.groupBy)) st.groupBy = 'service';

      root.innerHTML = `
        <div class="card" id="an-main">
          <div class="card-head" style="gap:8px">
            <label class="small muted" for="an-group">Agrupar por</label>
            <select class="select" id="an-group" style="min-width:200px">
              <optgroup label="Dimensões">${dims.map(d => `<option value="${d}" ${d === st.groupBy ? 'selected' : ''}>${esc(FO.dimLabel(d))}</option>`).join('')}</optgroup>
              ${tagDims.length ? `<optgroup label="Tags">${tagDims.map(d => `<option value="${esc(d)}" ${d === st.groupBy ? 'selected' : ''}>${esc(d.slice(4))}</option>`).join('')}</optgroup>` : ''}
            </select>
            ${ui.seg('gran', [['day', 'Diário'], ['month', 'Mensal']], st.granularity)}
            <div class="tools">${ui.seg('chart', [['columns', 'Colunas'], ['area', 'Área'], ['lines', 'Linhas'], ['cum', 'Acumulado']], st.chart)}</div>
          </div>
          <div class="card-body">
            <div style="display:flex;gap:24px;flex-wrap:wrap;margin:4px 0 8px" id="an-figs"></div>
            <div class="chart tall" id="an-chart"></div>
          </div>
        </div>
        <div class="grid g-3 mt">
          ${ui.card({ title: 'Serviço', body: '<div class="chart xs" id="an-d1"></div><div id="an-l1"></div>' })}
          ${ui.card({ title: 'Região', body: '<div class="chart xs" id="an-d2"></div><div id="an-l2"></div>' })}
          ${ui.card({ title: 'Grupo de recursos', body: '<div class="chart xs" id="an-d3"></div><div id="an-l3"></div>' })}
        </div>
        <div class="card mt">
          <div class="card-head"><h3 id="an-tbl-title">Detalhamento</h3><div class="hint">Clique numa linha para filtrar e aprofundar para o próximo nível (${esc(FO.dimLabel(st.groupBy))} › ${esc(FO.dimLabel(DRILL[st.groupBy] || 'resource'))}).</div></div>
          <div id="an-table"></div>
        </div>`;

      const main = root.querySelector('#an-main');
      main.querySelector('#an-group').onchange = e => { st.groupBy = e.target.value; FO.app.render(); };
      ui.bindSeg(main, 'gran', v => { st.granularity = v; drawMain(); });
      ui.bindSeg(main, 'chart', v => { st.chart = v; drawMain(); });

      async function drawMain() {
        const el = document.getElementById('an-chart');
        const gran = st.chart === 'cum' ? 'day' : st.granularity;
        const t = await FO.api.post('trend', app.body({ granularity: gran, groupBy: st.chart === 'cum' ? null : st.groupBy, top: 7 }));
        if (app.stale(gen)) return;
        const total = t.total.reduce((a, b) => a + b, 0);
        const figs = document.getElementById('an-figs');
        figs.innerHTML = `<div><div class="small muted">Total</div><div style="font-size:22px;font-weight:600" class="num">${fmt.money(total)}</div></div>
          ${t.forecast ? `<div><div class="small muted">Previsão até ${fmt.date(t.forecast.dates[t.forecast.dates.length - 1], { day: '2-digit', month: '2-digit' })}</div><div style="font-size:22px;font-weight:600" class="num">${fmt.money(total + t.forecast.total)}</div></div>` : ''}
          ${t.budgetMonthly ? `<div><div class="small muted">Orçamento mensal</div><div style="font-size:22px;font-weight:600" class="num">${fmt.money(t.budgetMonthly)}</div></div>` : ''}`;
        if (st.chart === 'cum') {
          const oneMonth = FO.date.monthStart(t.periods[0]) === FO.date.monthStart(t.periods[t.periods.length - 1]);
          charts.mount(el, FO.cumulativeOption(t, { budget: oneMonth ? t.budgetMonthly : null }));
          return;
        }
        const xf = gran === 'day' ? (p => fmt.dayShort(p)) : (p => fmt.month(p));
        const tt = gran === 'day' ? (d => fmt.date(d, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })) : (d => fmt.monthLong(d));
        let option;
        if (st.chart === 'columns') {
          option = charts.stackedColumns(t.periods, t.series, st.groupBy, { xFormatter: xf, tooltipTitle: tt });
        } else {
          const keys = t.series.map(s => s.key);
          const area = st.chart === 'area';
          option = {
            grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
            legend: { top: 0, left: 0, data: t.series.map(s => s.label) },
            tooltip: charts.axisTooltip({ pointer: 'line', title: tt }),
            xAxis: { type: 'category', data: t.periods, boundaryGap: false, axisLabel: { formatter: xf } },
            yAxis: charts.moneyAxis(),
            series: t.series.map(s => {
              const c = charts.color(st.groupBy, s.key, keys);
              return { name: s.label, type: 'line', data: s.values, stack: area ? 'total' : undefined, symbol: 'circle', symbolSize: 8, showSymbol: false,
                lineStyle: { width: 2, color: c }, itemStyle: { color: c, borderColor: charts.vars().surface, borderWidth: 2 }, areaStyle: area ? { color: c, opacity: 0.18 } : undefined, emphasis: { focus: 'series' } };
            }),
          };
        }
        charts.mount(el, option, {
          click: p => {
            const s = t.series[p.seriesIndex];
            if (!s || s.key === 'Outros') return;
            const dim = st.groupBy;
            if (dim === 'resource') { FO.openResource(s.key, s.label); return; }
            const next = dim.startsWith('tag:') ? 'resource' : DRILL[dim];
            if (next) st.groupBy = next;
            app.addFilter(dim, s.key, s.label);
          },
        });
      }

      const [d1, d2, d3, tbl] = await Promise.all([
        FO.api.post('breakdown', app.body({ groupBy: 'service', top: 5 })),
        FO.api.post('breakdown', app.body({ groupBy: 'region', top: 5 })),
        FO.api.post('breakdown', app.body({ groupBy: 'resourceGroup', top: 5 })),
        FO.api.post('breakdown', app.body({ groupBy: st.groupBy, top: 200 })),
        drawMain(),
      ]);
      if (app.stale(gen)) return;

      [['an-d1', 'an-l1', d1, 'service'], ['an-d2', 'an-l2', d2, 'region'], ['an-d3', 'an-l3', d3, 'resourceGroup']].forEach(([cid, lid, data, dim]) => {
        const rows = data.rows.concat(data.others ? [data.others] : []);
        charts.mount(document.getElementById(cid), charts.donut(rows, dim, { center: fmt.moneyShort(data.total) }), { click: p => app.addFilter(dim, p.data._key, p.name) });
        document.getElementById(lid).appendChild(FO.legendList(rows, dim, r => app.addFilter(dim, r.key, r.label)));
      });

      document.getElementById('an-tbl-title').textContent = `Detalhamento por ${FO.dimLabel(st.groupBy).toLowerCase()} (${tbl.count})`;
      const keys = tbl.rows.slice(0, 7).map(r => r.key);
      const dimNow = st.groupBy;
      ui.table(document.getElementById('an-table'), {
        rows: tbl.rows, sortKey: 'cost', maxHeight: 560,
        columns: [
          { key: 'label', label: FO.dimLabel(dimNow), render: r => `<span style="display:flex;gap:8px;align-items:center">${keys.includes(r.key) ? charts.swatch(charts.color(dimNow, r.key, keys)) : '<span class="swatch"></span>'}<span style="min-width:0"><span class="cell-main" title="${esc(r.label)}">${esc(dimNow === 'resourceType' ? fmt.resourceType(r.label) : dimNow === 'subscription' ? app.subName(r.key) : r.label)}</span>${dimNow === 'resource' || dimNow === 'resourceGroup' ? `<span class="cell-sub">${esc(app.subName(r.subscriptionId))}</span>` : ''}</span></span>` },
          { key: 'cost', label: 'Custo', align: 'r', render: r => fmt.money(r.cost) },
          { key: 'prevCost', label: 'Período anterior', align: 'r', render: r => fmt.money(r.prevCost) },
          { key: 'delta', label: 'Variação', align: 'r', render: r => `${r.delta > 0 ? '+' : ''}${fmt.money(r.delta)}` },
          { key: 'deltaPct', label: 'Var. %', align: 'r', render: r => r.deltaPct == null ? (r.cost > 0 ? ui.status('info', 'Novo') : '—') : ui.delta(r.deltaPct) },
          { key: 'share', label: '% do total', render: r => ui.shareBar(r.share) },
        ],
        onRowClick: r => {
          if (dimNow === 'resource') { FO.openResource(r.key, r.label); return; }
          const next = dimNow.startsWith('tag:') ? 'resource' : DRILL[dimNow];
          if (next) st.groupBy = next;
          app.addFilter(dimNow, r.key, r.label);
        },
      });
    },
  };
})();
