/* Tags e showback: conformidade das tags obrigatórias, alocação de custo (showback/chargeback) por tag. */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc, icon } = FO;
  const st = (FO.state.tags = FO.state.tags || { key: null });

  FO.views.tags = {
    title: 'Tags e showback',
    actions: () => `<button class="btn" id="act-csv">${icon('download')}Exportar showback</button>`,
    bindActions: a => {
      a.querySelector('#act-csv').onclick = () => {
        const sb = FO.state.tags.last;
        if (!sb) return;
        const lines = [['Tag ' + sb.key, 'Custo (BRL)', 'Período anterior (BRL)', 'Variação (BRL)', '% do total'].join(';')];
        sb.rows.concat(sb.others ? [sb.others] : []).forEach(r => lines.push([`"${String(r.label).replace(/"/g, '""')}"`, r.cost, r.prevCost, r.delta, r.share].map(x => String(x).replace('.', ',')).join(';')));
        const el = document.createElement('a');
        el.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
        el.download = `showback-${sb.key}-${FO.date.today()}.csv`; el.click();
      };
    },

    async render(root, { gen }) {
      const app = FO.app;
      const opts = await app.options();
      if (app.stale(gen)) return;
      const keys = (opts.tags || []).map(t => t.key);
      const req = FO.state.me.requiredTags || [];
      if (!st.key || !keys.includes(st.key)) st.key = req.find(k => keys.includes(k)) || keys[0] || null;

      root.innerHTML = `
        <div class="grid g-kpi" id="tg-kpis">${Array(4).fill(`<div class="card kpi">${ui.skeleton(90)}</div>`).join('')}</div>
        <div class="grid g-12 mt">
          ${ui.card({ title: 'Conformidade por tag obrigatória', hint: '% do custo em recursos que possuem a tag', body: '<div id="tg-comp"></div>' })}
          <div class="card">
            <div class="card-head"><h3>Showback por tag</h3>
              <div class="tools"><label class="small muted" for="tg-key">Chave</label><select class="select" id="tg-key">${keys.map(k => `<option ${k === st.key ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></div>
              <div class="hint">Distribuição do custo pelos valores da tag. "(sem tag)" é o custo não alocado.</div></div>
            <div class="card-body"><div class="chart" id="tg-bars"></div></div>
          </div>
        </div>
        ${ui.card({ cls: 'mt', title: 'Tendência mensal por valor da tag (12 meses)', body: '<div class="chart" id="tg-trend"></div>' })}
        <div class="card mt"><div class="card-head"><h3>Relatório de showback</h3><div class="hint">Clique numa linha para filtrar a dashboard por esse valor.</div></div><div id="tg-table"></div></div>
        <div class="card mt"><div class="card-head"><h3>Recursos de maior custo sem as tags obrigatórias</h3><div class="hint">Priorize a correção destes recursos para aumentar o custo alocável.</div></div><div id="tg-untagged"></div></div>`;
      root.querySelector('#tg-key').onchange = e => { st.key = e.target.value; FO.app.render(); };

      const data = await FO.api.post('tags/compliance', app.body({ showbackKey: st.key }));
      if (app.stale(gen)) return;
      st.last = data.showback;

      document.getElementById('tg-kpis').innerHTML = [
        ui.kpi({ hero: true, iconName: 'tag', label: 'Custo com todas as tags obrigatórias', value: fmt.pct(data.fullyTaggedPct), meter: ui.meter(data.fullyTaggedPct, null, null, { higherIsBetter: true }), foot: '<span>meta FinOps: ≥ 90% do custo alocável</span>' }),
        ui.kpi({ iconName: 'alert', label: 'Custo não alocado', value: fmt.money(data.untaggedCost), foot: `<span>${fmt.pct(data.total ? data.untaggedCost / data.total * 100 : null)} do total</span>` }),
        ui.kpi({ iconName: 'shield', label: 'Tags obrigatórias', value: fmt.int(data.perTag.length), foot: `<span>${esc(data.perTag.map(t => t.key).join(', ') || 'nenhuma')}</span>` }),
        ui.kpi({ iconName: 'pie', label: 'Valores de ' + (st.key || '—'), value: fmt.int(data.showback ? data.showback.count : 0), foot: '<span>valores distintos no período</span>' }),
      ].join('');

      const comp = document.getElementById('tg-comp');
      comp.innerHTML = data.perTag.length ? data.perTag.map(t => {
        const pol = data.policies.find(p => p.key === t.key) || {};
        return `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px"><span><b>${esc(pol.displayName || t.key)}</b> <span class="muted small">${esc(t.key)}</span></span><b class="num">${fmt.pct(t.pct)}</b></div>
          ${ui.meter(t.pct, null, null, { higherIsBetter: true })}
          <div class="small muted" style="margin-top:6px">${fmt.money0(t.untaggedCost)} sem esta tag</div></div>`;
      }).join('') : ui.empty('Nenhuma tag obrigatória configurada. Defina em Configurações.', 'tag');

      const sb = data.showback;
      if (!sb) return;
      const dim = 'tag:' + sb.key;
      const rows = sb.rows.slice(0, 12);
      charts.mount(document.getElementById('tg-bars'), charts.rankBars(rows, { showPrev: true, colorFn: r => r.key === '(sem tag)' ? charts.vars().other : charts.vars().series[0] }), {
        click: p => { const r = rows[rows.length - 1 - p.dataIndex]; if (r) app.addFilter(dim, r.key, r.label); },
      });
      charts.mount(document.getElementById('tg-trend'), charts.stackedColumns(sb.trend.periods, sb.trend.series, dim, { xFormatter: p => fmt.month(p), tooltipTitle: p => fmt.monthLong(p) }), {
        click: p => { const s = sb.trend.series[p.seriesIndex]; if (s) app.addFilter(dim, s.key, s.label); },
      });
      ui.table(document.getElementById('tg-table'), {
        rows: sb.rows, sortKey: 'cost', maxHeight: 480,
        columns: [
          { key: 'label', label: 'Valor de ' + sb.key, render: r => r.key === '(sem tag)' ? `<i class="muted">(sem tag)</i>` : `<b>${esc(r.label)}</b>` },
          { key: 'cost', label: 'Custo', align: 'r', render: r => fmt.money(r.cost) },
          { key: 'prevCost', label: 'Período anterior', align: 'r', render: r => fmt.money(r.prevCost) },
          { key: 'deltaPct', label: 'Var. %', align: 'r', render: r => ui.delta(r.deltaPct) },
          { key: 'share', label: '% do total', render: r => ui.shareBar(r.share) },
        ],
        onRowClick: r => app.addFilter(dim, r.key, r.label),
      });

      ui.table(document.getElementById('tg-untagged'), {
        rows: data.untaggedTop, sortKey: 'cost', maxHeight: 520, emptyText: 'Todos os recursos possuem as tags obrigatórias',
        columns: [
          { key: 'name', label: 'Recurso', render: r => `<span class="cell-main">${esc(r.name)}</span><span class="cell-sub">${esc(fmt.resourceType(r.type))}</span>` },
          { key: 'rg', label: 'Grupo / assinatura', render: r => `<span class="cell-main">${esc(r.rg || '—')}</span><span class="cell-sub">${esc(r.subName)}</span>` },
          { key: 'missing', label: 'Tags ausentes', sortable: false, render: r => { let t = {}; try { t = typeof r.tags === 'string' ? JSON.parse(r.tags || '{}') : (r.tags || {}); } catch (e) { /* sem tags */ } return data.perTag.filter(p => t[p.key] == null).map(p => `<span class="tag" style="border-color:var(--critical)">${esc(p.key)}</span>`).join(''); } },
          { key: 'cost', label: 'Custo', align: 'r', render: r => `<b>${fmt.money(r.cost)}</b>` },
        ],
        onRowClick: r => FO.openResource(r.id, r.name),
      });
    },
  };
})();
