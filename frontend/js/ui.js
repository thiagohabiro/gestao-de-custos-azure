/* Componentes de interface: toasts, modais, popovers, seleção múltipla, KPIs, tabelas. */
(function () {
  'use strict';
  const FO = (window.FO = window.FO || {});
  const { esc, fmt, icon } = FO;
  let openPopover = null;

  const UI = (FO.ui = {
    toast(message, type) {
      const el = FO.h(`<div class="toast ${type === 'error' ? 'error' : ''}">${type === 'error' ? icon('alert') : icon('info')}<span>${esc(message)}</span></div>`);
      document.getElementById('toasts').appendChild(el);
      setTimeout(() => el.remove(), type === 'error' ? 7000 : 3500);
    },

    modal({ title, body, actions, wide }) {
      const back = FO.h(`<div class="backdrop" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal" ${wide ? 'style="width:min(760px,100%)"' : ''}>
          <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button></div>
          <div class="modal-body"></div><div class="modal-foot"></div></div></div>`);
      const bodyEl = back.querySelector('.modal-body');
      if (typeof body === 'string') bodyEl.innerHTML = body; else bodyEl.appendChild(body);
      const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
      const onKey = e => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onKey);
      back.addEventListener('mousedown', e => { if (e.target === back) close(); });
      back.querySelector('[data-close]').onclick = close;
      (actions || [{ label: 'Fechar' }]).forEach(a => {
        const b = FO.h(`<button class="btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}">${esc(a.label)}</button>`);
        b.onclick = async () => {
          if (!a.onClick) return close();
          b.disabled = true;
          try { const keep = await a.onClick(bodyEl); if (keep !== false) close(); } catch (e) { UI.toast(e.message, 'error'); } finally { b.disabled = false; }
        };
        back.querySelector('.modal-foot').appendChild(b);
      });
      document.body.appendChild(back);
      const first = bodyEl.querySelector('input,select,textarea');
      if (first) first.focus();
      return { close, body: bodyEl };
    },

    confirm(title, message, label = 'Confirmar') {
      return new Promise(resolve => {
        UI.modal({ title, body: `<p style="margin:0">${esc(message)}</p>`, actions: [{ label: 'Cancelar', onClick: () => resolve(false) }, { label, primary: true, danger: true, onClick: () => resolve(true) }] });
      });
    },

    drawer(title, subtitle, bodyHtml) {
      const d = document.getElementById('drawer');
      FO.charts.disposeIn(d);
      d.innerHTML = `<div class="drawer-head"><div style="flex:1;min-width:0"><h2>${esc(title)}</h2><div class="muted small">${subtitle || ''}</div></div>
        <button class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button></div><div class="drawer-body">${bodyHtml}</div>`;
      d.classList.add('open'); d.setAttribute('aria-hidden', 'false');
      d.querySelector('[data-close]').onclick = UI.closeDrawer;
      return d.querySelector('.drawer-body');
    },
    closeDrawer() { const d = document.getElementById('drawer'); d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); FO.charts.disposeIn(d); },

    /* ------------------------------------------------------------ popover */
    popover(anchor, content, opts = {}) {
      UI.closePopover();
      const pop = FO.h('<div class="popover" role="dialog"></div>');
      if (typeof content === 'string') pop.innerHTML = content; else pop.appendChild(content);
      document.body.appendChild(pop);
      const r = anchor.getBoundingClientRect();
      const w = pop.offsetWidth;
      let left = Math.min(r.left, window.innerWidth - w - 12);
      left = Math.max(12, left);
      let top = r.bottom + 6;
      if (top + pop.offsetHeight > window.innerHeight - 12) top = Math.max(12, r.top - pop.offsetHeight - 6);
      pop.style.left = left + 'px'; pop.style.top = top + 'px';
      const onDoc = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) UI.closePopover(); };
      const onKey = e => { if (e.key === 'Escape') UI.closePopover(); };
      setTimeout(() => document.addEventListener('mousedown', onDoc), 0);
      document.addEventListener('keydown', onKey);
      openPopover = { pop, cleanup: () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); if (opts.onClose) opts.onClose(); } };
      return pop;
    },
    closePopover() { if (openPopover) { openPopover.pop.remove(); openPopover.cleanup(); openPopover = null; } },

    /** Lista de opções com busca e caixas de seleção (filtros por dimensão). */
    multiSelect(anchor, { title, options, selected, onApply, single }) {
      const sel = new Set(selected || []);
      const root = FO.h(`<div style="display:flex;flex-direction:column;min-height:0;flex:1">
        <div class="pop-head"><div class="pop-title">${esc(title)}</div>
          ${options.length > 8 ? `<input class="input" type="search" placeholder="Pesquisar…" aria-label="Pesquisar">` : ''}</div>
        <div class="pop-body" role="listbox" aria-multiselectable="${!single}"></div>
        ${single ? '' : `<div class="pop-foot"><button class="link-btn" data-all>Selecionar todos</button><button class="link-btn" data-none>Limpar</button><span style="flex:1"></span><button class="btn primary" data-apply>Aplicar</button></div>`}
      </div>`);
      const list = root.querySelector('.pop-body');
      const search = root.querySelector('input[type=search]');
      function render() {
        const q = search ? search.value.trim().toLowerCase() : '';
        const shown = options.filter(o => !q || (o.label + ' ' + o.value).toLowerCase().includes(q)).slice(0, 300);
        list.innerHTML = shown.length ? shown.map(o => single
          ? `<div class="opt ${sel.has(o.value) ? 'sel' : ''}" data-v="${esc(o.value)}" role="option" tabindex="0"><span class="check">${sel.has(o.value) ? '✓' : ''}</span><span class="lbl" title="${esc(o.label)}">${esc(o.label)}</span>${o.meta ? `<span class="meta">${esc(o.meta)}</span>` : ''}</div>`
          : `<label class="opt" role="option"><input type="checkbox" value="${esc(o.value)}" ${sel.has(o.value) ? 'checked' : ''}><span class="lbl" title="${esc(o.label)}">${esc(o.label)}</span>${o.meta ? `<span class="meta">${esc(o.meta)}</span>` : ''}</label>`).join('')
          : '<div class="empty small">Nenhum item</div>';
      }
      render();
      if (search) search.addEventListener('input', FO.debounce(render, 120));
      list.addEventListener('change', e => { if (e.target.type === 'checkbox') { e.target.checked ? sel.add(e.target.value) : sel.delete(e.target.value); } });
      list.addEventListener('click', e => { const o = e.target.closest('.opt[data-v]'); if (o && single) { UI.closePopover(); onApply([o.dataset.v]); } });
      list.addEventListener('keydown', e => { const o = e.target.closest('.opt[data-v]'); if (o && single && e.key === 'Enter') { UI.closePopover(); onApply([o.dataset.v]); } });
      if (!single) {
        root.querySelector('[data-all]').onclick = () => { list.querySelectorAll('input').forEach(i => { i.checked = true; sel.add(i.value); }); };
        root.querySelector('[data-none]').onclick = () => { sel.clear(); render(); };
        root.querySelector('[data-apply]').onclick = () => { UI.closePopover(); onApply([...sel]); };
      }
      const pop = UI.popover(anchor, root);
      if (search) search.focus();
      return pop;
    },

    /* ------------------------------------------------------------ blocos de conteúdo */
    delta(pct, { invert } = {}) {
      if (pct == null || isNaN(pct)) return '<span class="delta neutral">—</span>';
      const up = pct > 0.05, down = pct < -0.05;
      const bad = invert ? down : up;
      const cls = !up && !down ? 'neutral' : bad ? 'up-bad' : 'down-good';
      const arrow = up ? '▲' : down ? '▼' : '■';
      return `<span class="delta ${cls}" title="${bad ? 'Aumento de custo' : 'Redução de custo'}"><span aria-hidden="true">${arrow}</span>${fmt.pct(Math.abs(pct))}</span>`;
    },

    meter(pct, markerPct, markerLabel, opts) {
      const p = Math.max(0, Math.min(pct || 0, 100));
      const cls = opts && opts.higherIsBetter ? '' : pct >= 100 ? 'critical' : pct >= 90 ? 'serious' : pct >= 75 ? 'warning' : '';
      const marker = markerPct != null ? `<span class="marker" style="left:calc(${Math.min(markerPct, 100)}% - 1px)" data-label="${esc(markerLabel || '')}"></span>` : '';
      return `<div class="meter" role="meter" aria-valuenow="${Math.round(pct || 0)}" aria-valuemin="0" aria-valuemax="100"><span class="fill ${cls}" style="width:${p}%"></span>${marker}</div>`;
    },

    status(kind, label) {
      return `<span class="badge ${kind}"><span class="sdot" aria-hidden="true"></span>${esc(label)}</span>`;
    },

    kpi({ label, value, iconName, foot, spark, meter, hero, id, title, onClickView }) {
      return `<div class="card kpi ${hero ? 'hero' : ''} ${onClickView ? 'clickable' : ''}" ${onClickView ? `data-goto="${onClickView}" tabindex="0" role="link"` : ''} ${title ? `title="${esc(title)}"` : ''}>
        <div class="label">${iconName ? icon(iconName) : ''}<span>${esc(label)}</span></div>
        <div class="value num">${value}</div>
        ${meter || ''}
        <div class="foot">${foot || ''}</div>
        ${spark ? `<div class="spark" id="${id}-spark"></div>` : ''}
      </div>`;
    },

    card({ id, title, hint, tools, body, cls }) {
      return `<div class="card ${cls || ''}" ${id ? `id="${id}"` : ''}>
        <div class="card-head"><h3>${esc(title)}</h3>${tools ? `<div class="tools">${tools}</div>` : ''}${hint ? `<div class="hint">${hint}</div>` : ''}</div>
        <div class="card-body">${body || ''}</div></div>`;
    },

    seg(name, options, current) {
      return `<div class="seg" role="group" data-seg="${name}">${options.map(([v, l]) => `<button type="button" data-v="${esc(v)}" class="${v === current ? 'on' : ''}" aria-pressed="${v === current}">${esc(l)}</button>`).join('')}</div>`;
    },
    bindSeg(root, name, onChange) {
      const seg = root.querySelector(`[data-seg="${name}"]`);
      if (!seg) return;
      seg.addEventListener('click', e => {
        const b = e.target.closest('button[data-v]'); if (!b) return;
        seg.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
        onChange(b.dataset.v);
      });
    },

    empty(message, iconName) {
      return `<div class="empty">${icon(iconName || 'info')}<div>${esc(message)}</div></div>`;
    },
    skeleton(h) { return `<div class="skeleton" style="height:${h || 260}px"></div>`; },

    /** Tabela com ordenação no cliente. columns: [{key,label,align,render,sortable,sortValue}] */
    table(container, { columns, rows, sortKey, sortDir, onRowClick, rowKey, maxHeight, emptyText }) {
      let key = sortKey || null, dir = sortDir || 'desc';
      function draw() {
        let data = rows;
        if (key) {
          const col = columns.find(c => c.key === key);
          const val = col && col.sortValue ? col.sortValue : (r => r[key]);
          data = [...rows].sort((a, b) => { const x = val(a), y = val(b); const c = (typeof x === 'number' || typeof y === 'number') ? (x || 0) - (y || 0) : String(x || '').localeCompare(String(y || ''), 'pt-BR'); return dir === 'asc' ? c : -c; });
        }
        container.innerHTML = !rows.length ? UI.empty(emptyText || 'Nenhum dado para os filtros selecionados') : `<div class="table-wrap" style="${maxHeight ? `max-height:${maxHeight}px` : ''}"><table class="data">
          <thead><tr>${columns.map(c => `<th class="${c.align === 'r' ? 'r' : ''} ${c.sortable !== false ? 'sortable' : ''}" data-k="${c.key}" ${c.width ? `style="width:${c.width}"` : ''} scope="col">${esc(c.label)}${key === c.key ? `<span class="arrow">${dir === 'asc' ? '↑' : '↓'}</span>` : ''}</th>`).join('')}</tr></thead>
          <tbody>${data.map((r, i) => `<tr class="${onRowClick ? 'clickable' : ''}" data-i="${rows.indexOf(r)}">${columns.map(c => `<td class="${c.align === 'r' ? 'r' : ''}">${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        container.querySelectorAll('th.sortable').forEach(th => th.onclick = () => { const k = th.dataset.k; if (key === k) dir = dir === 'asc' ? 'desc' : 'asc'; else { key = k; dir = 'desc'; } draw(); });
        if (onRowClick) container.querySelectorAll('tbody tr').forEach(tr => tr.addEventListener('click', e => { if (e.target.closest('button,a,select,input')) return; onRowClick(rows[+tr.dataset.i], e); }));
      }
      draw();
    },

    shareBar(pct, color) {
      return `<div class="sharebar"><div class="bar"><i style="width:${Math.max(0, Math.min(pct || 0, 100))}%;${color ? `background:${color}` : ''}"></i></div><span>${fmt.pct(pct)}</span></div>`;
    },

    tags(tags, max = 4) {
      const entries = Object.entries(tags || {});
      if (!entries.length) return '<span class="muted small">sem tags</span>';
      return entries.slice(0, max).map(([k, v]) => `<span class="tag" title="${esc(k)}=${esc(v)}">${esc(k)}: <b>${esc(v)}</b></span>`).join('') + (entries.length > max ? `<span class="tag">+${entries.length - max}</span>` : '');
    },
  });
})();
