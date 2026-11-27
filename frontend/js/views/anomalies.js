/* Anomalias: picos de custo detectados (mediana móvel + MAD) com marcação na série diária e triagem. */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc } = FO;
  const SEV = { 'Crítica': 'critical', 'Alta': 'serious', 'Média': 'warning', 'Baixa': 'info' };
  const STATUS = { 'Nova': 'critical', 'Em análise': 'warning', 'Esperada': 'info', 'Resolvida': 'good' };
  const DIM = { Subscription: 'Assinatura', Service: 'Serviço', ResourceGroup: 'Grupo de recursos' };
  const st = (FO.state.anomalies = FO.state.anomalies || { status: '' });

  FO.views.anomalies = {
    title: 'Anomalias de custo',
    subtitle: () => 'Picos de custo diário fora do padrão (mediana móvel de 28 dias + desvio absoluto mediano) · custo amortizado',

    async render(root, { gen }) {
      const app = FO.app;
      root.innerHTML = `
        <div class="grid g-kpi" id="an-kpis"></div>
        ${ui.card({ cls: 'mt', title: 'Custo diário e anomalias detectadas', hint: 'Pontos marcados indicam dias com anomalia em alguma assinatura, serviço ou grupo de recursos do escopo.', body: '<div class="chart" id="an-chart"></div>' })}
        <div class="card mt">
          <div class="card-head"><h3>Ocorrências</h3>
            <div class="tools">${ui.seg('st', [['', 'Todas'], ['Nova', 'Novas'], ['Em análise', 'Em análise'], ['Esperada', 'Esperadas'], ['Resolvida', 'Resolvidas']], st.status)}</div>
            <div class="hint">Clique numa linha para analisar o custo daquele dia. ${FO.state.me.isAdmin ? 'Altere o status para registrar a triagem.' : ''}</div>
          </div>
          <div id="an-table"></div>
        </div>`;

      const body = app.body({ status: null });
      const [res, trend] = await Promise.all([
        FO.api.post('anomalies', body),
        FO.api.post('trend', app.body({ granularity: 'day' })),
      ]);
      if (app.stale(gen)) return;
      const all = res.items;
      const v = charts.vars();
      const open = all.filter(a => a.status === 'Nova' || a.status === 'Em análise');
      const impact = open.reduce((a, x) => a + (x.delta || 0), 0);
      document.getElementById('an-kpis').innerHTML = [
        ui.kpi({ iconName: 'alert', label: 'Anomalias no período', value: fmt.int(all.length), foot: `<span>${all.filter(a => a.severity === 'Crítica' || a.severity === 'Alta').length} de severidade alta ou crítica</span>` }),
        ui.kpi({ iconName: 'bolt', label: 'Em aberto', value: fmt.int(open.length), foot: open.length ? ui.status('serious', 'Requer triagem') : ui.status('good', 'Nenhuma pendente') }),
        ui.kpi({ iconName: 'money', label: 'Impacto em aberto', value: fmt.money(impact), title: 'Soma do custo acima do esperado nas anomalias não resolvidas', foot: '<span>acima do valor esperado</span>' }),
        ui.kpi({ iconName: 'shield', label: 'Taxa de resolução', value: fmt.pct(all.length ? (all.length - open.length) / all.length * 100 : null), foot: '<span>resolvidas ou esperadas</span>' }),
      ].join('');

      const byDay = {};
      all.forEach(a => { (byDay[a.date] = byDay[a.date] || []).push(a); });
      const points = trend.periods.map((d, i) => byDay[d] ? { value: [d, trend.total[i]], items: byDay[d], itemStyle: { color: Math.max(...byDay[d].map(a => ({ 'Crítica': 4, 'Alta': 3, 'Média': 2, 'Baixa': 1 }[a.severity] || 0))) >= 3 ? v.critical : v.serious } } : null).filter(Boolean);
      const sevRank = s => ({ 'Crítica': 4, 'Alta': 3, 'Média': 2, 'Baixa': 1 }[s] || 0);
      charts.mount(document.getElementById('an-chart'), {
        grid: { left: 8, right: 16, top: 30, bottom: 8, containLabel: true },
        legend: { top: 0, left: 0, data: ['Custo diário', 'Dia com anomalia'] },
        tooltip: {
          trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: v.axis } },
          formatter: ps => {
            const d = ps[0].axisValue; const i = trend.periods.indexOf(d); const items = byDay[d] || [];
            return `<b>${fmt.date(d, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</b><div class="num">Custo: <b>${fmt.money(trend.total[i])}</b></div>` +
              items.slice(0, 6).map(a => `<div style="margin-top:4px">${ui.status(SEV[a.severity] || 'info', a.severity)} ${esc(DIM[a.dimension] || a.dimension)}: <b>${esc(a.dimensionValue)}</b><div class="muted small num">${fmt.money(a.actual)} vs esperado ${fmt.money(a.expected)}</div></div>`).join('') +
              (items.length > 6 ? `<div class="muted small">+${items.length - 6} ocorrência(s)</div>` : '');
          },
        },
        xAxis: { type: 'category', data: trend.periods, boundaryGap: false, axisLabel: { formatter: p => fmt.dayShort(p) } },
        yAxis: charts.moneyAxis(),
        series: [
          { name: 'Custo diário', type: 'line', data: trend.total, symbol: 'none', lineStyle: { width: 2, color: v.series[0] }, itemStyle: { color: v.series[0] }, areaStyle: { color: v.series[0], opacity: 0.08 } },
          { name: 'Dia com anomalia', type: 'scatter', data: points, symbolSize: p => 10, z: 5,
            itemStyle: { color: v.critical, borderColor: v.surface, borderWidth: 2 } },
        ],
      }, { click: p => { if (p.seriesType === 'scatter') { FO.state.preset = 'custom'; FO.state.custom = { from: p.value[0], to: p.value[0] }; FO.app.go('analysis'); } } });

      const tbl = document.getElementById('an-table');
      const draw = () => {
        const rows = st.status ? all.filter(a => a.status === st.status) : all;
        ui.table(tbl, {
          rows, sortKey: 'date', maxHeight: 640, emptyText: 'Nenhuma anomalia para os filtros selecionados',
          columns: [
            { key: 'date', label: 'Data', render: a => fmt.date(a.date) },
            { key: 'severity', label: 'Severidade', sortValue: a => sevRank(a.severity), render: a => ui.status(SEV[a.severity] || 'info', a.severity) },
            { key: 'dimensionValue', label: 'Onde', render: a => `<span class="cell-main">${esc(a.dimensionValue)}</span><span class="cell-sub">${esc(DIM[a.dimension] || a.dimension)} · ${esc(a.subscriptionName)}</span>` },
            { key: 'actual', label: 'Real', align: 'r', render: a => fmt.money(a.actual) },
            { key: 'expected', label: 'Esperado', align: 'r', render: a => fmt.money(a.expected) },
            { key: 'delta', label: 'Acima do esperado', align: 'r', render: a => `<b>+${fmt.money(a.delta)}</b>${a.deltaPct != null ? `<div class="small muted">+${fmt.pct(a.deltaPct, 0)}</div>` : ''}` },
            { key: 'status', label: 'Status', render: a => FO.state.me.isAdmin
              ? `<select class="select" data-id="${a.id}" aria-label="Status da anomalia">${Object.keys(STATUS).map(s => `<option ${s === a.status ? 'selected' : ''}>${s}</option>`).join('')}</select>`
              : ui.status(STATUS[a.status], a.status) },
          ],
          onRowClick: a => {
            FO.state.preset = 'custom'; FO.state.custom = { from: a.date, to: a.date };
            FO.state.filters.subscriptions = [a.subscriptionId];
            if (a.dimension === 'Service') FO.state.filters.services = [a.dimensionValue];
            if (a.dimension === 'ResourceGroup') FO.state.filters.resourceGroups = [a.dimensionValue];
            FO.state.analysis = { ...(FO.state.analysis || {}), groupBy: 'resource', chart: 'columns', granularity: 'day' };
            FO.app.go('analysis');
          },
        });
        tbl.querySelectorAll('select[data-id]').forEach(sel => sel.onchange = async () => {
          try {
            await FO.api.patch('anomalies/' + sel.dataset.id, { status: sel.value });
            const a = all.find(x => String(x.id) === sel.dataset.id); if (a) a.status = sel.value;
            ui.toast('Status atualizado');
          } catch (e) { ui.toast(e.message, 'error'); }
        });
      };
      ui.bindSeg(root, 'st', s => { st.status = s; draw(); });
      draw();
    },
  };
})();
