/* Otimização: recomendações de custo do Advisor, recursos ociosos e eficiência de compromissos (RI / Savings Plan). */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc, icon } = FO;
  const IMPACT = { High: ['critical', 'Alto'], Medium: ['warning', 'Médio'], Low: ['info', 'Baixo'] };

  FO.views.optimization = {
    title: 'Otimização',
    subtitle: () => 'Recomendações do Azure Advisor, desperdício (recursos ociosos) e eficiência de reservas e savings plans',

    async render(root, { gen }) {
      const app = FO.app;
      root.innerHTML = `
        <div class="grid g-kpi" id="op-kpis">${Array(4).fill(`<div class="card kpi">${ui.skeleton(90)}</div>`).join('')}</div>
        <div class="grid g-2 mt">
          ${ui.card({ title: 'Economia potencial por assinatura', hint: 'Anual (Advisor) + 12 × mensal (recursos ociosos)', body: '<div class="chart short" id="op-subs"></div>' })}
          ${ui.card({ title: 'Economia potencial por tipo de ação', body: '<div class="chart short" id="op-kind"></div>' })}
        </div>
        <div class="grid g-21 mt">
          ${ui.card({ title: 'Cobertura de compromissos por mês', hint: 'Últimos 12 meses. Gasto elegível coberto por reserva/savings plan vs on-demand. A parcela não utilizada é desperdício do compromisso.', body: '<div class="chart" id="op-cov"></div>' })}
          ${ui.card({ title: 'Utilização dos compromissos', body: '<div id="op-util"></div>' })}
        </div>
        <div class="card mt"><div class="card-head"><h3 id="op-adv-title">Recomendações do Advisor</h3><div class="hint">Categoria Custo, coletadas diariamente via Azure Resource Graph.</div></div><div id="op-adv"></div></div>
        <div class="card mt"><div class="card-head"><h3 id="op-idle-title">Recursos ociosos</h3><div class="hint">Discos não anexados, IPs públicos sem uso, VMs desalocadas, planos vazios, snapshots antigos, load balancers sem backend.</div></div><div id="op-idle"></div></div>`;

      const [opt, com, sum] = await Promise.all([
        FO.api.post('optimization', app.body()),
        FO.api.post('commitment', app.body(null, { period: { from: FO.date.addMonths(FO.date.monthStart(app.refDate()), -11), to: app.refDate() } })),
        FO.api.post('summary', app.body()),
      ]);
      if (app.stale(gen)) return;
      const advAnnual = opt.advisor.reduce((a, x) => a + (x.annualSavings || 0), 0);
      const idleMonthly = opt.idle.reduce((a, x) => a + (x.monthlyCost || 0), 0);
      const totalUnused = com.monthly.reduce((a, x) => a + x.unused, 0);

      document.getElementById('op-kpis').innerHTML = [
        ui.kpi({ hero: true, iconName: 'bolt', label: 'Economia potencial anual', value: fmt.money(advAnnual + idleMonthly * 12), foot: `<span>${opt.advisor.length} recomendações · ${opt.idle.length} recursos ociosos</span>` }),
        ui.kpi({ iconName: 'trash', label: 'Desperdício com recursos ociosos', value: fmt.money(idleMonthly), foot: '<span>custo nos últimos 30 dias</span>' }),
        ui.kpi({ iconName: 'shield', label: 'Cobertura de compromissos', value: fmt.pct(sum.commitmentCoverage), meter: sum.commitmentCoverage == null ? '' : ui.meter(sum.commitmentCoverage, null, null, { higherIsBetter: true }), foot: '<span>meta FinOps típica: 70–80% do gasto estável</span>' }),
        ui.kpi({ iconName: 'target', label: 'Utilização de compromissos', value: fmt.pct(sum.commitmentUtilization), meter: sum.commitmentUtilization == null ? '' : ui.meter(sum.commitmentUtilization, null, null, { higherIsBetter: true }), foot: `<span>${fmt.money0(totalUnused)} não utilizados no período</span>` }),
      ].join('');

      /* economia por assinatura e por tipo */
      const bySub = {}; const byKind = {};
      opt.advisor.forEach(a => { bySub[a.subscriptionId] = (bySub[a.subscriptionId] || 0) + (a.annualSavings || 0); byKind[a.problem] = (byKind[a.problem] || 0) + (a.annualSavings || 0); });
      opt.idle.forEach(a => { bySub[a.subscriptionId] = (bySub[a.subscriptionId] || 0) + (a.monthlyCost || 0) * 12; byKind['Remover: ' + a.reason.toLowerCase()] = (byKind['Remover: ' + a.reason.toLowerCase()] || 0) + (a.monthlyCost || 0) * 12; });
      const subRows = Object.entries(bySub).map(([k, v]) => ({ key: k, label: app.subName(k), cost: v })).sort((a, b) => b.cost - a.cost);
      const kindRows = Object.entries(byKind).map(([k, v]) => ({ key: k, label: k, cost: v })).sort((a, b) => b.cost - a.cost).slice(0, 8);
      charts.mount(document.getElementById('op-subs'), charts.rankBars(subRows, { colorFn: r => charts.color('subscription', r.key) }), {
        click: p => { const r = subRows[subRows.length - 1 - p.dataIndex]; if (r) app.addFilter('subscription', r.key, r.label); },
      });
      charts.mount(document.getElementById('op-kind'), charts.rankBars(kindRows, { labelWidth: 230 }));

      /* cobertura mensal */
      const v = charts.vars();
      const cats = [['committed', 'Coberto por compromisso', v.series[0]], ['onDemand', 'On-demand elegível', v.series[1]], ['spot', 'Spot', v.series[2]], ['unused', 'Compromisso não utilizado', v.series[7]]];
      charts.mount(document.getElementById('op-cov'), {
        grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
        legend: { top: 0, left: 0 },
        tooltip: charts.axisTooltip({ title: m => fmt.monthLong(m), keepOrder: true, footer: ps => { const m = com.monthly[ps[0].dataIndex]; const cov = m.committed + m.onDemand ? m.committed / (m.committed + m.onDemand) * 100 : null; return `<div class="muted small" style="margin-top:4px">Cobertura: <b>${fmt.pct(cov)}</b> · Economia: <b>${fmt.money0(m.savings)}</b></div>`; } }),
        xAxis: { type: 'category', data: com.monthly.map(m => m.m), axisLabel: { formatter: p => fmt.month(p) } },
        yAxis: charts.moneyAxis(),
        series: cats.map(([k, label, color], i) => ({ name: label, type: 'bar', stack: 'c', barMaxWidth: 24, data: com.monthly.map(m => m[k]), itemStyle: { color, borderColor: v.surface, borderWidth: 1, borderRadius: i === cats.length - 1 ? [4, 4, 0, 0] : 0 } })),
      });

      const util = document.getElementById('op-util');
      util.innerHTML = com.commitments.length ? com.commitments.map(c => `
        <div style="padding:10px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px"><b>${esc(c.name)}</b><span class="num">${fmt.pct(c.utilization)}</span></div>
          ${ui.meter(c.utilization, null, null, { higherIsBetter: true })}
          <div class="small muted" style="margin-top:6px">${esc(c.type || '')} · utilizado ${fmt.money0(c.used)} · não utilizado ${fmt.money0(c.unused)}</div>
        </div>`).join('') : ui.empty('Nenhuma reserva ou savings plan no escopo. Avalie as recomendações de compra do Advisor.', 'shield');

      /* tabelas */
      document.getElementById('op-adv-title').textContent = `Recomendações do Advisor (${opt.advisor.length})`;
      ui.table(document.getElementById('op-adv'), {
        rows: opt.advisor, sortKey: 'annualSavings', maxHeight: 520, emptyText: 'Nenhuma recomendação de custo pendente',
        columns: [
          { key: 'impact', label: 'Impacto', sortValue: a => ({ High: 3, Medium: 2, Low: 1 }[a.impact] || 0), render: a => { const [c, l] = IMPACT[a.impact] || ['info', a.impact || '—']; return ui.status(c, l); } },
          { key: 'problem', label: 'Recomendação', render: a => `<span class="cell-main" style="white-space:normal">${esc(a.problem)}</span><span class="cell-sub" style="white-space:normal">${esc(a.solution || '')}</span>` },
          { key: 'impactedValue', label: 'Recurso', render: a => `<span class="cell-main">${esc(a.impactedValue || '—')}</span><span class="cell-sub">${esc(a.subscriptionName)}${a.resourceGroup ? ' › ' + esc(a.resourceGroup) : ''}</span>` },
          { key: 'annualSavings', label: 'Economia anual', align: 'r', render: a => `<b>${fmt.money(a.annualSavings)}</b><div class="small muted">${fmt.money0((a.annualSavings || 0) / 12)}/mês</div>` },
          { key: 'link', label: '', sortable: false, render: a => a.resourceId ? `<a class="icon-btn" href="https://portal.azure.com/#@/resource${esc(a.resourceId)}" target="_blank" rel="noopener" title="Abrir no portal">${icon('external')}</a>` : '' },
        ],
        onRowClick: a => a.resourceId && FO.openResource(a.resourceId, a.impactedValue),
      });
      document.getElementById('op-idle-title').textContent = `Recursos ociosos (${opt.idle.length})`;
      ui.table(document.getElementById('op-idle'), {
        rows: opt.idle, sortKey: 'monthlyCost', maxHeight: 520, emptyText: 'Nenhum recurso ocioso encontrado',
        columns: [
          { key: 'reason', label: 'Motivo', render: a => ui.status('warning', a.reason) },
          { key: 'name', label: 'Recurso', render: a => `<span class="cell-main">${esc(a.name)}</span><span class="cell-sub">${esc(fmt.resourceType(a.type))}${a.details ? ' · ' + esc(a.details) : ''}</span>` },
          { key: 'resourceGroup', label: 'Grupo / assinatura', render: a => `<span class="cell-main">${esc(a.resourceGroup)}</span><span class="cell-sub">${esc(a.subscriptionName)}</span>` },
          { key: 'monthlyCost', label: 'Custo 30 dias', align: 'r', render: a => `<b>${fmt.money(a.monthlyCost)}</b>` },
          { key: 'link', label: '', sortable: false, render: a => `<a class="icon-btn" href="https://portal.azure.com/#@/resource${esc(a.id)}" target="_blank" rel="noopener" title="Abrir no portal">${icon('external')}</a>` },
        ],
        onRowClick: a => FO.openResource(a.id, a.name),
      });
    },
  };
})();
