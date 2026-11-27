/* Visão geral: KPIs FinOps, tendência acumulada com previsão e orçamento, composição do custo. */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc, icon } = FO;

  /** Gráfico acumulado: realizado (área), previsão (tracejada + faixa de 80%) e linha de orçamento. */
  FO.cumulativeOption = function (trend, opts = {}) {
    const v = charts.vars();
    const fc = trend.forecast;
    const periods = [...trend.periods];
    const lastIdx = trend.lastDataDate ? periods.indexOf(trend.lastDataDate) : periods.length - 1;
    const actual = trend.cumulative.map((x, i) => (lastIdx >= 0 && i > lastIdx ? null : x));
    const series = [{
      name: 'Custo acumulado', type: 'line', data: actual, symbol: 'circle', symbolSize: 8, showSymbol: false, smooth: false,
      lineStyle: { width: 2, color: v.series[0] }, itemStyle: { color: v.series[0], borderColor: v.surface, borderWidth: 2 },
      areaStyle: { color: v.series[0], opacity: 0.1 },
      endLabel: { show: true, formatter: p => fmt.moneyShort(p.value), color: v.text2, fontSize: 11 },
    }];
    if (fc && fc.dates.length && lastIdx >= 0) {
      fc.dates.forEach(d => { if (!periods.includes(d)) periods.push(d); });
      const base = trend.cumulative[lastIdx] || 0;
      let acc = base, lo = base, hi = base;
      const fv = periods.map(() => null), flo = periods.map(() => null), fband = periods.map(() => null);
      fv[lastIdx] = base; flo[lastIdx] = base; fband[lastIdx] = 0;
      fc.dates.forEach((d, i) => {
        const k = periods.indexOf(d);
        acc += fc.values[i]; lo += fc.lower[i]; hi += fc.upper[i];
        fv[k] = Math.round(acc * 100) / 100; flo[k] = Math.round(lo * 100) / 100; fband[k] = Math.round((hi - lo) * 100) / 100;
      });
      series.push(
        { name: 'Faixa inferior', type: 'line', data: flo, stack: 'band', symbol: 'none', lineStyle: { opacity: 0 }, tooltip: { show: false }, silent: true },
        { name: 'Faixa de previsão (80%)', type: 'line', data: fband, stack: 'band', symbol: 'none', lineStyle: { opacity: 0 }, itemStyle: { color: v.seq[1] }, areaStyle: { color: v.series[0], opacity: 0.08 }, tooltip: { show: false }, silent: true },
        { name: 'Previsão', type: 'line', data: fv, symbol: 'none', lineStyle: { width: 2, type: [6, 4], color: v.series[0] }, itemStyle: { color: v.series[0] },
          endLabel: { show: true, formatter: p => 'Previsão ' + fmt.moneyShort(p.value), color: v.text2, fontSize: 11 } },
      );
    }
    const budget = opts.budget;
    if (budget) {
      series.push({ name: 'Orçamento', type: 'line', data: periods.map(() => budget), symbol: 'none', lineStyle: { width: 1.5, color: v.critical }, itemStyle: { color: v.critical },
        endLabel: { show: true, formatter: () => 'Orçamento ' + fmt.moneyShort(budget), color: v.text2, fontSize: 11 } });
    }
    return {
      grid: { left: 8, right: 110, top: 36, bottom: 8, containLabel: true },
      legend: { top: 0, left: 0, data: series.filter(s => !s.name.startsWith('Faixa inferior')).map(s => s.name) },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: v.axis } },
        formatter: ps => {
          const d = ps[0].axisValue; const i = periods.indexOf(d);
          const row = (label, val, color, dashed) => val == null ? '' : `<div style="display:flex;justify-content:space-between;gap:12px"><span style="display:flex;gap:6px;align-items:center">${charts.swatch(color)}${label}${dashed ? ' <span class="muted">(projeção)</span>' : ''}</span><b class="num">${fmt.money(val)}</b></div>`;
          const fcS = series.find(s => s.name === 'Previsão');
          const loS = series.find(s => s.name === 'Faixa inferior'), bS = series.find(s => s.name.startsWith('Faixa de'));
          const daily = i <= lastIdx ? trend.total[i] : null;
          return `<div style="font-weight:600;margin-bottom:6px">${fmt.date(d, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</div>
            ${row('Acumulado', actual[i], v.series[0])}
            ${daily != null ? `<div class="muted small" style="margin:2px 0 4px 16px">No dia: ${fmt.money(daily)}</div>` : ''}
            ${fcS && i > lastIdx ? row('Previsão', fcS.data[i], v.series[0], true) : ''}
            ${loS && i > lastIdx && loS.data[i] != null ? `<div class="muted small" style="margin-left:16px">Faixa 80%: ${fmt.moneyShort(loS.data[i])} – ${fmt.moneyShort(loS.data[i] + bS.data[i])}</div>` : ''}
            ${budget ? row('Orçamento', budget, v.critical) : ''}`;
        },
      },
      xAxis: { type: 'category', data: periods, boundaryGap: false, axisLabel: { formatter: p => fmt.dayShort(p) } },
      yAxis: charts.moneyAxis(),
      series,
    };
  };

  function legendList(rows, dimension, onClick) {
    const keys = rows.map(r => r.key);
    const el = FO.h(`<div class="legend-list">${rows.map(r => `<div class="li" data-k="${esc(r.key)}" title="Filtrar por ${esc(r.label)}">
      <span class="swatch" style="background:${charts.color(dimension, r.key, keys)}"></span><span class="name">${esc(r.label)}</span>
      <span class="v">${fmt.moneyShort(r.cost)}</span><span class="p">${fmt.pct(r.share)}</span></div>`).join('')}</div>`);
    el.querySelectorAll('.li').forEach(li => li.onclick = () => { const r = rows.find(x => x.key === li.dataset.k); if (r && r.key !== 'Outros') onClick(r); });
    return el;
  }
  FO.legendList = legendList;

  FO.views.overview = {
    title: 'Visão geral',
    actions: () => `<button class="btn" id="act-export">${icon('download')}Exportar CSV</button>`,
    bindActions: a => { a.querySelector('#act-export').onclick = () => FO.api.download('resources/export', FO.app.body(), `custos-azure-${FO.date.today()}.csv`).catch(e => ui.toast(e.message, 'error')); },

    async render(root, { gen }) {
      const app = FO.app;
      root.innerHTML = `
        <div class="grid g-kpi" id="kpis">${Array(8).fill(`<div class="card kpi">${ui.skeleton(96)}</div>`).join('')}</div>
        <div class="grid g-21 mt">
          ${ui.card({ id: 'c-trend', title: 'Tendência de custo', hint: 'Acumulado no período com previsão até o fim do mês e orçamento. Clique numa barra para filtrar.', tools: ui.seg('trendMode', [['cum', 'Acumulado'], ['subscription', 'Por assinatura'], ['service', 'Por serviço']], 'cum'), body: '<div class="chart tall" id="ch-trend"></div>' })}
          ${ui.card({ id: 'c-subs', title: 'Custo por assinatura', body: '<div class="chart short" id="ch-subs"></div><div id="lg-subs" style="margin-top:8px"></div>' })}
        </div>
        <div class="grid g-3 mt">
          ${ui.card({ title: 'Principais serviços', hint: 'Marcador escuro = período anterior', body: '<div class="chart" id="ch-svc"></div>' })}
          ${ui.card({ title: 'Principais grupos de recursos', hint: 'Marcador escuro = período anterior', body: '<div class="chart" id="ch-rg"></div>' })}
          ${ui.card({ title: 'Principais recursos', hint: 'Clique para ver detalhes', body: '<div class="chart" id="ch-res"></div>' })}
        </div>
        <div class="grid g-2 mt">
          ${ui.card({ title: 'Tendência mensal (12 meses)', hint: 'Custo mensal por assinatura (independe do período selecionado)', body: '<div class="chart" id="ch-monthly"></div>' })}
          ${ui.card({ title: 'Mapa de custos', hint: 'Assinatura › grupo de recursos › recurso. Clique para aprofundar.', body: '<div class="chart" id="ch-tree"></div>' })}
        </div>
        <div class="grid mt">
          ${ui.card({ title: 'Maiores variações em relação ao período anterior', hint: 'Recursos que mais aumentaram ou reduziram o custo. Clique para ver detalhes.', tools: ui.seg('moverDir', [['up', 'Aumentos'], ['down', 'Reduções']], 'up'), body: '<div id="tb-movers"></div>' })}
        </div>`;

      const ref = app.refDate();
      const p12 = { from: FO.date.addMonths(FO.date.monthStart(ref), -11), to: ref };
      const [sum, trendCum, bySub, bySvc, byRg, byRes, monthly, tree, movers] = await Promise.all([
        FO.api.post('summary', app.body()),
        FO.api.post('trend', app.body({ granularity: 'day' })),
        FO.api.post('breakdown', app.body({ groupBy: 'subscription', top: 7 })),
        FO.api.post('breakdown', app.body({ groupBy: 'service', top: 10 })),
        FO.api.post('breakdown', app.body({ groupBy: 'resourceGroup', top: 10 })),
        FO.api.post('breakdown', app.body({ groupBy: 'resource', top: 10 })),
        FO.api.post('trend', app.body({ granularity: 'month', groupBy: 'subscription' }, { period: p12 })),
        FO.api.post('treemap', app.body()),
        FO.api.post('breakdown', app.body({ groupBy: 'resource', top: 500 })),
      ]);
      if (app.stale(gen)) return;

      /* ------------------------------ KPIs */
      const budgetMeter = sum.budgetMonth ? ui.meter(sum.budgetPct, Math.min(sum.forecastBudgetPct, 100), '') : '';
      const fcStatus = !sum.budgetMonth ? '' : sum.forecastBudgetPct >= 100 ? ui.status('critical', 'Estouro previsto') : sum.forecastBudgetPct >= 90 ? ui.status('serious', 'Atenção') : ui.status('good', 'Dentro do orçamento');
      const cov = sum.commitmentCoverage;
      document.getElementById('kpis').innerHTML = [
        ui.kpi({ id: 'k-total', hero: true, iconName: 'money', label: 'Custo no período', value: fmt.money(sum.total), spark: true,
          foot: `${ui.delta(sum.deltaPct)}<span>vs ${fmt.money0(sum.previousTotal)} (${fmt.date(sum.previousPeriod.from, { day: '2-digit', month: '2-digit' })}–${fmt.date(sum.previousPeriod.to, { day: '2-digit', month: '2-digit' })})</span>` }),
        ui.kpi({ iconName: 'target', label: 'Previsão para ' + fmt.monthLong(sum.lastDataDate || ref).toLowerCase(), value: fmt.money(sum.forecastMonth), meter: budgetMeter, onClickView: 'budgets',
          title: 'Previsão de fechamento do mês (realizado + projeção com sazonalidade semanal)',
          foot: sum.budgetMonth ? `${fcStatus}<span>${fmt.pct(sum.forecastBudgetPct, 0)} de ${fmt.money0(sum.budgetMonth)}</span>` : `<span>Realizado no mês: ${fmt.money0(sum.monthToDate)}</span><span class="muted">· sem orçamento para este escopo</span>` }),
        ui.kpi({ iconName: 'trend', label: 'Média diária', value: fmt.money(sum.avgDaily), foot: `<span>Taxa mensal: <b>${fmt.money0(sum.runRateMonthly)}</b></span><span>· ${fmt.int(sum.resourceCount)} recursos</span>` }),
        ui.kpi({ iconName: 'bolt', label: 'Economia potencial / mês', value: fmt.money(sum.potentialSavingsMonthly), onClickView: 'optimization',
          foot: `<span>${sum.total ? fmt.pct(sum.potentialSavingsMonthly / (sum.runRateMonthly || 1) * 100) : '—'} da taxa mensal · Advisor + recursos ociosos</span>` }),
        ui.kpi({ iconName: 'pie', label: 'Taxa de economia efetiva (ESR)', value: fmt.pct(sum.esr), title: 'Effective Savings Rate: (custo de lista − custo efetivo) ÷ custo de lista',
          foot: `<span>${fmt.money0(sum.savingsRealized)} economizados vs preço de lista</span>` }),
        ui.kpi({ iconName: 'shield', label: 'Cobertura de compromissos', value: cov == null ? '—' : fmt.pct(cov), onClickView: 'optimization',
          meter: cov == null ? '' : ui.meter(cov, null, null, { higherIsBetter: true }), title: 'Parcela do gasto elegível coberta por reservas/savings plans',
          foot: `<span>Utilização: <b>${fmt.pct(sum.commitmentUtilization)}</b></span>` }),
        ui.kpi({ iconName: 'tag', label: 'Custo alocado por tags', value: fmt.pct(sum.allocatedPct), onClickView: 'tags', meter: ui.meter(sum.allocatedPct, null, null, { higherIsBetter: true }),
          title: 'Percentual do custo em recursos com todas as tags obrigatórias', foot: `<span>${fmt.money0(sum.untaggedCost)} sem tags obrigatórias</span>` }),
        ui.kpi({ iconName: 'alert', label: 'Anomalias em aberto', value: fmt.int(sum.openAnomalies), onClickView: 'anomalies',
          foot: sum.openAnomalies ? ui.status('serious', 'Requer análise') : ui.status('good', 'Nenhuma pendente') }),
      ].join('');
      charts.mount(document.getElementById('k-total-spark'), charts.sparkline(sum.sparkline));

      /* ------------------------------ tendência */
      const trendEl = document.getElementById('ch-trend');
      const oneMonth = FO.date.monthStart(trendCum.periods[0]) === FO.date.monthStart(trendCum.periods[trendCum.periods.length - 1]);
      const drawTrend = async mode => {
        if (mode === 'cum') {
          charts.mount(trendEl, FO.cumulativeOption(trendCum, { budget: oneMonth ? trendCum.budgetMonthly : null }));
        } else {
          const t = await FO.api.post('trend', app.body({ granularity: 'day', groupBy: mode, top: 7 }));
          if (app.stale(gen)) return;
          charts.mount(trendEl, charts.stackedColumns(t.periods, t.series, mode, { tooltipTitle: d => fmt.date(d, { weekday: 'short', day: '2-digit', month: 'short' }) }), {
            click: p => { const s = t.series[p.seriesIndex]; if (s) app.addFilter(mode, s.key, s.label); },
          });
        }
      };
      ui.bindSeg(document.getElementById('c-trend'), 'trendMode', drawTrend);
      drawTrend('cum');

      /* ------------------------------ por assinatura */
      const subRows = bySub.rows.concat(bySub.others ? [bySub.others] : []);
      charts.mount(document.getElementById('ch-subs'), charts.donut(subRows, 'subscription', { center: `${fmt.moneyShort(bySub.total)}\n{a|${bySub.count} assinatura(s)}` }), {
        click: p => app.addFilter('subscription', p.data._key, p.name),
      });
      document.getElementById('lg-subs').appendChild(legendList(subRows, 'subscription', r => app.addFilter('subscription', r.key, r.label)));

      /* ------------------------------ rankings */
      const rank = (id, data, dim, opts = {}) => charts.mount(document.getElementById(id), charts.rankBars(data.rows.map(r => ({ ...r, label: dim === 'resourceType' ? fmt.resourceType(r.label) : r.label, sub: dim === 'resource' || dim === 'resourceGroup' ? app.subName(r.subscriptionId) : null })), { showPrev: true, ...opts }), {
        click: p => { const r = data.rows[data.rows.length - 1 - p.dataIndex]; if (!r) return; if (dim === 'resource') FO.openResource(r.key, r.label); else app.addFilter(dim, r.key, r.label); },
      });
      rank('ch-svc', bySvc, 'service');
      rank('ch-rg', byRg, 'resourceGroup');
      rank('ch-res', byRes, 'resource', { showPrev: false });

      /* ------------------------------ mensal 12 meses */
      charts.mount(document.getElementById('ch-monthly'), charts.stackedColumns(monthly.periods, monthly.series, 'subscription', { xFormatter: p => fmt.month(p), tooltipTitle: p => fmt.monthLong(p) }), {
        click: p => { const s = monthly.series[p.seriesIndex]; if (s) app.addFilter('subscription', s.key, s.label); },
      });

      /* ------------------------------ treemap */
      const v = charts.vars();
      const subKeys = tree.children.map(s => s.key);
      charts.mount(document.getElementById('ch-tree'), {
        tooltip: { formatter: p => `<b>${esc(p.name)}</b><div class="muted small">${esc((p.treePathInfo || []).slice(1, -1).map(x => x.name).join(' › '))}</div><div class="num">${fmt.money(p.value)}</div>` },
        series: [{
          type: 'treemap', roam: false, nodeClick: 'zoomToNode', leafDepth: 2, width: '100%', height: '88%', top: 28,
          breadcrumb: { show: true, top: 0, left: 0, itemStyle: { color: v.surface, borderColor: v.border, textStyle: { color: v.text } }, emphasis: { itemStyle: { color: v.accent } } },
          label: { show: true, formatter: p => `${p.name}\n${fmt.moneyShort(p.value)}`, fontSize: 11, color: '#fff', overflow: 'truncate' },
          upperLabel: { show: true, height: 20, color: '#fff', fontSize: 11 },
          itemStyle: { borderColor: v.surface, borderWidth: 2, gapWidth: 2, borderRadius: 4 },
          levels: [{ itemStyle: { borderWidth: 0, gapWidth: 3 } }, { itemStyle: { gapWidth: 2, borderColorSaturation: 0.6 } }, { itemStyle: { gapWidth: 1 } }],
          data: tree.children.map(s => ({ name: s.name, _key: s.key, itemStyle: { color: charts.color('subscription', s.key, subKeys) },
            children: s.children.map(g => ({ name: g.name, children: g.children.map(r => ({ name: r.name, value: r.value, _key: r.key })) })) })),
        }],
      });

      /* ------------------------------ maiores variações */
      const tb = document.getElementById('tb-movers');
      const drawMovers = dir => {
        const rows = movers.rows.filter(r => dir === 'up' ? r.delta > 0 : r.delta < 0).sort((a, b) => dir === 'up' ? b.delta - a.delta : a.delta - b.delta).slice(0, 10);
        ui.table(tb, {
          rows, emptyText: dir === 'up' ? 'Nenhum aumento no período' : 'Nenhuma redução no período',
          columns: [
            { key: 'label', label: 'Recurso', render: r => `<span class="cell-main">${esc(r.label)}</span><span class="cell-sub">${esc(app.subName(r.subscriptionId))}</span>` },
            { key: 'prevCost', label: 'Período anterior', align: 'r', render: r => fmt.money(r.prevCost) },
            { key: 'cost', label: 'Período atual', align: 'r', render: r => fmt.money(r.cost) },
            { key: 'delta', label: 'Variação', align: 'r', render: r => `<b>${r.delta > 0 ? '+' : ''}${fmt.money(r.delta)}</b>` },
            { key: 'deltaPct', label: 'Variação %', align: 'r', render: r => r.deltaPct == null ? ui.status('info', 'Novo') : ui.delta(r.deltaPct) },
          ],
          onRowClick: r => FO.openResource(r.key, r.label),
        });
      };
      ui.bindSeg(root, 'moverDir', drawMovers);
      drawMovers('up');
    },
  };
})();
