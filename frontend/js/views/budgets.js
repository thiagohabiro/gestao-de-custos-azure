/* Orçamentos: consumo do mês, previsão de fechamento, burn-down e gestão (admins). */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, charts, esc, icon } = FO;
  const STATUS = {
    ok: ['good', 'Dentro do orçamento'], warning: ['warning', 'Atenção (≥ 80%)'],
    forecastExceeded: ['serious', 'Estouro previsto'], exceeded: ['critical', 'Orçamento estourado'],
  };

  function burnOption(b) {
    const v = charts.vars();
    const days = [];
    for (let d = 1; d <= b.burn.daysInMonth; d++) days.push(b.burn.from.slice(0, 8) + String(d).padStart(2, '0'));
    const n = b.burn.actualCumulative.length;
    const actual = days.map((_, i) => i < n ? b.burn.actualCumulative[i] : null);
    const fc = days.map((_, i) => i === n - 1 ? b.burn.actualCumulative[n - 1] : i >= n ? b.burn.forecastCumulative[i - n] : null);
    const thresholds = String(b.thresholds || '').split(',').map(Number).filter(x => x > 0 && x < 100);
    return {
      grid: { left: 4, right: 8, top: 10, bottom: 4, containLabel: true },
      tooltip: charts.axisTooltip({ pointer: 'line', keepOrder: true, noTotal: true, title: d => fmt.date(d) }),
      xAxis: { type: 'category', data: days, boundaryGap: false, axisLabel: { formatter: d => d.slice(8), interval: 6 } },
      yAxis: charts.moneyAxis({ max: v => Math.max(v.max, b.amount) * 1.08 }),
      series: [
        { name: 'Realizado', type: 'line', data: actual, symbol: 'none', lineStyle: { width: 2, color: v.series[0] }, itemStyle: { color: v.series[0] }, areaStyle: { color: v.series[0], opacity: 0.1 } },
        { name: 'Previsão', type: 'line', data: fc, symbol: 'none', lineStyle: { width: 2, type: [6, 4], color: v.series[0] }, itemStyle: { color: v.series[0] } },
        { name: 'Orçamento', type: 'line', data: days.map(() => b.amount), symbol: 'none', lineStyle: { width: 1.5, color: v.critical }, itemStyle: { color: v.critical },
          markLine: thresholds.length ? { silent: true, symbol: 'none', label: { formatter: p => p.name, color: v.text3, fontSize: 10, position: 'insideStartTop' }, lineStyle: { color: v.axis, type: 'solid', width: 1 }, data: thresholds.map(t => ({ name: t + '%', yAxis: b.amount * t / 100 })) } : undefined },
      ],
    };
  }

  async function editBudget(existing) {
    const app = FO.app;
    const subs = FO.state.me.subscriptions;
    const b = existing || { scopeType: 'Subscription', subscriptionId: subs[0] && subs[0].id, thresholds: '50,80,100', startDate: FO.date.monthStart(app.refDate()) };
    let rgOptions = [];
    try { rgOptions = (await app.options()).resourceGroups.map(o => o.value); } catch (e) { /* opcional */ }
    const form = FO.h(`<form onsubmit="return false">
      <label class="field">Nome<input class="input" name="name" required maxlength="200" value="${esc(b.name || '')}"></label>
      <div class="form-row">
        <label class="field">Escopo<select class="select" name="scopeType"><option value="Subscription" ${b.scopeType === 'Subscription' ? 'selected' : ''}>Assinatura</option><option value="ResourceGroup" ${b.scopeType === 'ResourceGroup' ? 'selected' : ''}>Grupo de recursos</option></select></label>
        <label class="field">Assinatura<select class="select" name="subscriptionId">${subs.map(s => `<option value="${s.id}" ${s.id === b.subscriptionId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      </div>
      <label class="field" data-rg>Grupo de recursos<input class="input" name="resourceGroup" list="rg-list" value="${esc(b.resourceGroup || '')}"><datalist id="rg-list">${rgOptions.map(r => `<option value="${esc(r)}">`).join('')}</datalist></label>
      <div class="form-row">
        <label class="field">Valor mensal (R$)<input class="input" name="amount" type="number" min="1" step="0.01" required value="${b.amount || ''}"></label>
        <label class="field">Limites de alerta (%)<input class="input" name="thresholds" value="${esc(b.thresholds || '50,80,100')}" placeholder="50,80,100"></label>
      </div>
      <div class="form-row">
        <label class="field">Início<input class="input" name="startDate" type="date" value="${esc((b.startDate || '').slice(0, 10))}"></label>
        <label class="field">Fim (opcional)<input class="input" name="endDate" type="date" value="${esc((b.endDate || '').slice(0, 10))}"></label>
      </div>
      <label class="field">E-mail do responsável<input class="input" name="ownerEmail" type="email" value="${esc(b.ownerEmail || '')}"></label>
    </form>`);
    const syncRg = () => form.querySelector('[data-rg]').classList.toggle('hidden', form.scopeType.value !== 'ResourceGroup');
    form.scopeType.onchange = syncRg; syncRg();
    ui.modal({
      title: existing ? 'Editar orçamento' : 'Novo orçamento', body: form,
      actions: [{ label: 'Cancelar' }, {
        label: 'Salvar', primary: true, onClick: async () => {
          if (!form.reportValidity()) return false;
          const data = Object.fromEntries(new FormData(form).entries());
          data.amount = +data.amount;
          if (data.scopeType !== 'ResourceGroup') data.resourceGroup = null;
          else if (!data.resourceGroup) { ui.toast('Informe o grupo de recursos', 'error'); return false; }
          if (existing) await FO.api.put('budgets/' + existing.id, data); else await FO.api.post('budgets', data);
          ui.toast('Orçamento salvo');
          FO.app.render();
        },
      }],
    });
  }

  FO.views.budgets = {
    title: 'Orçamentos',
    noFilters: true,
    subtitle: () => 'Consumo do mês corrente (custo amortizado) e previsão de fechamento · dados até ' + fmt.date(FO.app.refDate()),
    actions: () => FO.state.me.isAdmin ? `<button class="btn primary" id="act-new">${icon('plus')}Novo orçamento</button>` : '',
    bindActions: a => { const b = a.querySelector('#act-new'); if (b) b.onclick = () => editBudget(null); },

    async render(root, { gen }) {
      const data = await FO.api.get('budgets');
      if (FO.app.stale(gen)) return;
      const items = data.budgets.filter(b => b.isActive !== false);
      if (!items.length) {
        root.innerHTML = `<div class="card"><div class="card-body">${ui.empty('Nenhum orçamento cadastrado. ' + (FO.state.me.isAdmin ? 'Use "Novo orçamento" para criar o primeiro.' : 'Peça a um administrador FinOps para criar.'), 'target')}</div></div>`;
        return;
      }
      const subOnly = items.filter(b => b.scopeType === 'Subscription');
      const totBudget = subOnly.reduce((a, b) => a + b.amount, 0);
      const totSpent = subOnly.reduce((a, b) => a + (b.spent || 0), 0);
      const totFc = subOnly.reduce((a, b) => a + (b.forecast || 0), 0);
      const risk = items.filter(b => b.status === 'forecastExceeded' || b.status === 'exceeded').length;
      const order = { exceeded: 0, forecastExceeded: 1, warning: 2, ok: 3 };
      items.sort((a, b) => order[a.status] - order[b.status] || (b.forecastPct || 0) - (a.forecastPct || 0));

      root.innerHTML = `
        <div class="grid g-kpi">
          ${ui.kpi({ iconName: 'target', label: 'Orçado no mês (assinaturas)', value: fmt.money(totBudget), foot: `<span>${subOnly.length} orçamento(s) de assinatura</span>` })}
          ${ui.kpi({ iconName: 'money', label: 'Realizado no mês', value: fmt.money(totSpent), meter: ui.meter(totBudget ? totSpent / totBudget * 100 : 0), foot: `<span>${fmt.pct(totBudget ? totSpent / totBudget * 100 : null)} do orçado</span>` })}
          ${ui.kpi({ iconName: 'trend', label: 'Previsão de fechamento', value: fmt.money(totFc), foot: `${ui.delta(totBudget ? (totFc - totBudget) / totBudget * 100 : null)}<span>vs orçado</span>` })}
          ${ui.kpi({ iconName: 'alert', label: 'Orçamentos em risco', value: fmt.int(risk), foot: risk ? ui.status('critical', 'Estouro previsto ou realizado') : ui.status('good', 'Todos dentro do previsto') })}
        </div>
        ${ui.card({ cls: 'mt', title: 'Previsão vs orçamento', hint: 'Barras: previsão de fechamento em % do orçamento. Linha vermelha: 100%.', body: '<div class="chart short" id="bd-cmp"></div>' })}
        <div class="grid g-3 mt" id="bd-cards"></div>`;

      const v = charts.vars();
      const cmp = [...items].reverse();
      charts.mount(document.getElementById('bd-cmp'), {
        grid: { left: 8, right: 60, top: 8, bottom: 8, containLabel: true },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => { const b = cmp[ps[0].dataIndex]; return `<b>${esc(b.name)}</b><div class="num">Orçamento: ${fmt.money(b.amount)}</div><div class="num">Realizado: ${fmt.money(b.spent)} (${fmt.pct(b.spentPct)})</div><div class="num">Previsão: ${fmt.money(b.forecast)} (${fmt.pct(b.forecastPct)})</div>`; } },
        xAxis: { type: 'value', axisLabel: { formatter: x => x + '%' }, max: x => Math.max(110, Math.ceil(x.max / 10) * 10) },
        yAxis: { type: 'category', data: cmp.map(b => b.name), axisLabel: { width: 180, overflow: 'truncate', color: v.text } },
        series: [
          { name: 'Realizado', type: 'bar', barMaxWidth: 14, barGap: '-100%', z: 3, data: cmp.map(b => b.spentPct), itemStyle: { color: v.series[0], borderRadius: [0, 4, 4, 0] } },
          { name: 'Previsão', type: 'bar', barMaxWidth: 14, z: 2, data: cmp.map(b => ({ value: b.forecastPct, itemStyle: { color: b.forecastPct >= 100 ? v.critical : b.forecastPct >= 80 ? v.warning : v.seq[1], borderRadius: [0, 4, 4, 0] } })),
            label: { show: true, position: 'right', formatter: p => fmt.pct(p.value, 0), color: v.text2, fontSize: 11 },
            markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: v.critical, width: 1.5, type: 'solid' }, data: [{ xAxis: 100 }] } },
        ],
      });

      const wrap = document.getElementById('bd-cards');
      items.forEach(b => {
        const [cls, label] = STATUS[b.status] || STATUS.ok;
        const card = FO.h(ui.card({
          cls: 'budget-card', title: b.name,
          tools: FO.state.me.isAdmin ? `<button class="icon-btn" data-edit title="Editar">${icon('edit')}</button><button class="icon-btn" data-del title="Excluir">${icon('trash')}</button>` : '',
          hint: `${b.scopeType === 'Subscription' ? 'Assinatura' : 'Grupo de recursos'}: ${esc(b.subscriptionName)}${b.resourceGroup ? ' › ' + esc(b.resourceGroup) : ''}`,
          body: `<div>${ui.status(cls, label)}</div>
            <div class="budget-figs">
              <div><small>Orçamento</small><b class="num">${fmt.money0(b.amount)}</b></div>
              <div><small>Realizado</small><b class="num">${fmt.money0(b.spent)}</b></div>
              <div><small>Previsão</small><b class="num">${fmt.money0(b.forecast)}</b></div>
            </div>
            ${ui.meter(b.spentPct, b.forecastPct, 'prev. ' + fmt.pct(b.forecastPct, 0))}
            <div class="small muted" style="margin-top:10px">${fmt.pct(b.spentPct, 0)} consumido · alertas em ${esc(b.thresholds)}%${b.ownerEmail ? ' · ' + esc(b.ownerEmail) : ''}</div>
            <div class="chart xs bd-burn"></div>`,
        }));
        wrap.appendChild(card);
        charts.mount(card.querySelector('.bd-burn'), burnOption(b));
        const ed = card.querySelector('[data-edit]'); if (ed) ed.onclick = () => editBudget(b);
        const del = card.querySelector('[data-del]');
        if (del) del.onclick = async () => { if (await ui.confirm('Excluir orçamento', `Excluir "${b.name}"? Esta ação não pode ser desfeita.`, 'Excluir')) { await FO.api.del('budgets/' + b.id); ui.toast('Orçamento excluído'); FO.app.render(); } };
      });
    },
  };
})();
