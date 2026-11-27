/* Camada de gráficos (ECharts) com tokens de tema e cores estáveis por entidade. */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  const instances = new Map();
  const registries = {};   // dimensão -> Map(chave -> slot)
  const SLOTS = 8;

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  const C = (FO.charts = {
    vars() {
      return {
        surface: css('--surface'), text: css('--text'), text2: css('--text-2'), text3: css('--text-3'),
        grid: css('--grid'), axis: css('--axis'), border: css('--border'), accent: css('--accent'),
        other: css('--s-other'), good: css('--good'), warning: css('--warning'), serious: css('--serious'), critical: css('--critical'),
        series: [1, 2, 3, 4, 5, 6, 7, 8].map(i => css('--s' + i)),
        seq: [1, 3, 5, 7, 9].map(i => css('--seq-' + i)),
      };
    },

    /** Cor estável por entidade: a cor segue a entidade, nunca a posição no ranking. */
    color(dimension, key, activeKeys) {
      if (key === 'Outros' || key === 'Others') return C.vars().other;
      const reg = registries[dimension] = registries[dimension] || new Map();
      if (!reg.has(key)) {
        const used = new Set(reg.values());
        let slot = [...Array(SLOTS).keys()].find(s => !used.has(s));
        if (slot === undefined && activeKeys) {
          // libera slots de entidades que não estão mais visíveis (sobreviventes mantêm a cor)
          for (const [k, s] of reg) { if (!activeKeys.includes(k)) { reg.delete(k); slot = s; break; } }
        }
        if (slot === undefined) return C.vars().other;
        reg.set(key, slot);
      }
      return C.vars().series[reg.get(key)];
    },
    seedColors(dimension, keys) { keys.forEach(k => C.color(dimension, k)); },

    mount(el, option, handlers) {
      if (!el) return null;
      let chart = instances.get(el);
      if (!chart) {
        chart = echarts.init(el, null, { renderer: 'canvas' });
        instances.set(el, chart);
        const ro = new ResizeObserver(() => chart.resize());
        ro.observe(el);
        chart.__ro = ro;
      }
      chart.off('click');
      chart.setOption(C.base(option), { notMerge: true });
      if (handlers && handlers.click) chart.on('click', handlers.click);
      return chart;
    },

    disposeAll() {
      instances.forEach((chart, el) => { if (chart.__ro) chart.__ro.disconnect(); chart.dispose(); });
      instances.clear();
    },
    disposeIn(root) {
      instances.forEach((chart, el) => { if (root.contains(el)) { if (chart.__ro) chart.__ro.disconnect(); chart.dispose(); instances.delete(el); } });
    },

    base(option) {
      const v = C.vars();
      const axisCommon = {
        axisLine: { lineStyle: { color: v.axis } }, axisTick: { show: false },
        axisLabel: { color: v.text2, fontSize: 11, hideOverlap: true }, splitLine: { lineStyle: { color: v.grid, width: 1 } },
        nameTextStyle: { color: v.text2 },
      };
      const merge = (ax, extra) => Array.isArray(ax) ? ax.map(a => ({ ...extra, ...a })) : ax ? { ...extra, ...ax } : ax;
      const out = {
        animationDuration: 350,
        textStyle: { fontFamily: getComputedStyle(document.body).fontFamily, color: v.text },
        color: v.series,
        ...option,
        tooltip: option.tooltip === false ? undefined : {
          backgroundColor: v.surface, borderColor: v.border, borderWidth: 1, padding: [8, 10],
          textStyle: { color: v.text, fontSize: 12 }, extraCssText: 'box-shadow: 0 8px 24px rgba(0,0,0,.18); border-radius: 8px;',
          confine: true, ...(option.tooltip || {}),
        },
      };
      if (option.xAxis) out.xAxis = merge(option.xAxis, axisCommon);
      if (option.yAxis) out.yAxis = merge(option.yAxis, axisCommon);
      if (option.legend) out.legend = { textStyle: { color: v.text2, fontSize: 12 }, icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 14, type: 'scroll', pageTextStyle: { color: v.text2 }, ...option.legend };
      return out;
    },

    swatch(color) { return `<span class="swatch" style="background:${color}"></span>`; },

    /** Tooltip de eixo com séries ordenadas, total e cores como marcas (texto em tinta neutra). */
    axisTooltip(opts = {}) {
      return {
        trigger: 'axis', axisPointer: { type: opts.pointer || 'shadow', shadowStyle: { color: 'rgba(127,127,127,.08)' }, lineStyle: { color: C.vars().axis } },
        formatter(params) {
          if (!params.length) return '';
          const title = opts.title ? opts.title(params[0].axisValue) : params[0].axisValueLabel;
          const items = params.filter(p => p.value != null && p.value !== '-' && !(opts.skip && opts.skip(p)));
          const sorted = opts.keepOrder ? items : [...items].sort((a, b) => (+b.value || 0) - (+a.value || 0));
          let total = 0;
          const rows = sorted.map(p => {
            if (!opts.noTotal && !p.seriesName.startsWith('Previsão') && !p.seriesName.startsWith('Orçamento') && !p.seriesName.startsWith('Faixa')) total += +p.value || 0;
            return `<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;min-width:200px">
              <span style="display:flex;gap:6px;align-items:center">${C.swatch(p.color)}${FO.esc(p.seriesName)}</span>
              <b class="num">${FO.fmt.money(+p.value)}</b></div>`;
          }).join('');
          const tot = !opts.noTotal && sorted.length > 1 ? `<div style="border-top:1px solid ${C.vars().border};margin-top:6px;padding-top:6px;display:flex;justify-content:space-between"><span>Total</span><b class="num">${FO.fmt.money(total)}</b></div>` : '';
          return `<div style="font-weight:600;margin-bottom:6px">${FO.esc(title)}</div>${rows}${tot}${opts.footer ? opts.footer(params) : ''}`;
        },
      };
    },

    moneyAxis(extra) {
      return { type: 'value', axisLabel: { formatter: v => FO.fmt.axisMoney(v) }, splitNumber: 4, ...(extra || {}) };
    },

    /** Barras empilhadas no tempo (custo diário/mensal por entidade). */
    stackedColumns(periods, series, dimension, opts = {}) {
      const v = C.vars();
      const keys = series.map(s => s.key);
      const last = series.length - 1;
      return {
        grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
        legend: { top: 0, left: 0, data: series.map(s => s.label) },
        tooltip: C.axisTooltip({ title: opts.tooltipTitle }),
        xAxis: { type: 'category', data: periods, axisLabel: { formatter: opts.xFormatter || (p => FO.fmt.dayShort(p)) } },
        yAxis: C.moneyAxis(),
        series: series.map((s, i) => ({
          name: s.label, type: 'bar', stack: 'total', barMaxWidth: 24, data: s.values,
          itemStyle: { color: C.color(dimension, s.key, keys), borderColor: v.surface, borderWidth: 1, borderRadius: i === last ? [4, 4, 0, 0] : 0 },
          emphasis: { focus: 'series' }, _key: s.key,
        })).concat(opts.extra || []),
      };
    },

    donut(rows, dimension, opts = {}) {
      const v = C.vars();
      const keys = rows.map(r => r.key);
      return {
        tooltip: { trigger: 'item', formatter: p => `<div style="display:flex;gap:6px;align-items:center">${C.swatch(p.color)}<b>${FO.esc(p.name)}</b></div><div class="num">${FO.fmt.money(p.value)} · ${FO.fmt.pct(p.percent)}</div>` },
        series: [{
          type: 'pie', radius: ['58%', '84%'], center: ['50%', '50%'], avoidLabelOverlap: true, padAngle: 1,
          itemStyle: { borderColor: v.surface, borderWidth: 2, borderRadius: 4 },
          label: { show: true, position: 'center', formatter: () => opts.center || '', color: v.text, fontSize: 15, fontWeight: 600, lineHeight: 20, rich: { a: { fontSize: 11, color: v.text2, fontWeight: 400, lineHeight: 16 } } },
          labelLine: { show: false },
          emphasis: { scale: true, scaleSize: 4, label: { show: true } },
          data: rows.map(r => ({ name: r.label, value: r.cost, _key: r.key, itemStyle: { color: C.color(dimension, r.key, keys) } })),
        }],
      };
    },

    /** Barras horizontais ranqueadas (uma série = uma cor). Comparação com período anterior como marcador. */
    rankBars(rows, opts = {}) {
      const v = C.vars();
      const data = [...rows].reverse();
      return {
        grid: { left: 8, right: 70, top: 8, bottom: 8, containLabel: true },
        tooltip: {
          trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(127,127,127,.08)' } },
          formatter: ps => { const r = data[ps[0].dataIndex]; return `<b>${FO.esc(r.label)}</b>${r.sub ? `<div class="muted small">${FO.esc(r.sub)}</div>` : ''}<div class="num" style="margin-top:4px">Atual: <b>${FO.fmt.money(r.cost)}</b></div>${r.prevCost != null ? `<div class="num">Anterior: ${FO.fmt.money(r.prevCost)} ${r.deltaPct != null ? '(' + (r.deltaPct > 0 ? '+' : '') + FO.fmt.pct(r.deltaPct) + ')' : ''}</div>` : ''}`; },
        },
        xAxis: { type: 'value', axisLabel: { show: false }, splitLine: { show: false } },
        yAxis: { type: 'category', data: data.map(r => r.label), axisLine: { show: false }, axisLabel: { width: opts.labelWidth || 150, overflow: 'truncate', color: v.text } },
        series: [
          {
            type: 'bar', barMaxWidth: 16, data: data.map(r => ({ value: r.cost, _key: r.key, itemStyle: { color: opts.colorFn ? opts.colorFn(r) : v.series[0] } })),
            itemStyle: { borderRadius: [0, 4, 4, 0] },
            label: { show: true, position: 'right', color: v.text2, fontSize: 11, formatter: p => FO.fmt.moneyShort(p.value) },
          },
          ...(opts.showPrev ? [{
            type: 'scatter', symbol: 'rect', symbolSize: [2, 18], z: 5, tooltip: { show: false },
            data: data.map(r => r.prevCost), itemStyle: { color: v.text },
          }] : []),
        ],
      };
    },

    sparkline(values, color) {
      const v = C.vars();
      return {
        grid: { left: 0, right: 0, top: 2, bottom: 2 }, tooltip: false,
        xAxis: { type: 'category', show: false, data: values.map((_, i) => i) },
        yAxis: { type: 'value', show: false, min: 'dataMin' },
        series: [{ type: 'line', data: values, symbol: 'none', smooth: 0.3, lineStyle: { width: 2, color: color || v.series[0] }, areaStyle: { color: color || v.series[0], opacity: 0.1 } }],
      };
    },
  });
})();
