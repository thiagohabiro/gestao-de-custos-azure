/* Configurações (somente administradores): acessos por assinatura, metadados, tags obrigatórias e saúde da ingestão. */
(function () {
  'use strict';
  const FO = window.FO;
  const { fmt, ui, esc, icon } = FO;
  const st = (FO.state.admin = FO.state.admin || { tab: 'access' });

  async function access(el) {
    const grants = await FO.api.get('admin/grants');
    const subs = FO.state.me.subscriptions;
    el.innerHTML = `<div class="notice info">${icon('info')}<div>O acesso é controlado por <b>grupos do Microsoft Entra ID</b>. O grupo precisa estar atribuído ao aplicativo "Azure FinOps Dashboard API" (app role FinOps.Reader ou FinOps.Admin) e mapeado aqui para as assinaturas que pode ver. <b>*</b> = todas as assinaturas.</div></div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button class="btn primary" id="g-add">${icon('plus')}Conceder acesso</button></div><div class="card"><div id="g-table"></div></div>`;
    ui.table(el.querySelector('#g-table'), {
      rows: grants, sortKey: 'principalName',
      columns: [
        { key: 'principalName', label: 'Grupo / usuário', render: g => `<span class="cell-main">${esc(g.principalName || '—')}</span><span class="cell-sub">${esc(g.principalType)} · ${esc(g.principalId)}</span>` },
        { key: 'subscriptionName', label: 'Assinatura', render: g => g.subscriptionId === '*' ? '<b>Todas as assinaturas</b>' : esc(g.subscriptionName || g.subscriptionId) },
        { key: 'role', label: 'Papel', render: g => g.role === 'Admin' ? ui.status('info', 'Administrador') : ui.status('good', 'Leitor') },
        { key: 'createdBy', label: 'Concedido por', render: g => `<span class="cell-main">${esc(g.createdBy || '—')}</span><span class="cell-sub">${fmt.date(g.createdAt)}</span>` },
        { key: 'x', label: '', sortable: false, render: g => `<button class="icon-btn" data-del="${g.id}" title="Revogar">${icon('trash')}</button>` },
      ],
    });
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!(await ui.confirm('Revogar acesso', 'Remover este acesso? Os membros deixam de ver a assinatura em até 5 minutos.', 'Revogar'))) return;
      await FO.api.del('admin/grants/' + b.dataset.del); ui.toast('Acesso revogado'); render(el);
    });
    el.querySelector('#g-add').onclick = () => {
      const form = FO.h(`<form onsubmit="return false">
        <label class="field">Object ID do grupo ou usuário (Entra ID)<input class="input" name="principalId" required pattern="[0-9a-fA-F-]{36}" placeholder="00000000-0000-0000-0000-000000000000"></label>
        <label class="field">Nome de exibição<input class="input" name="principalName" required placeholder="GRP-Time-Dados"></label>
        <div class="form-row">
          <label class="field">Tipo<select class="select" name="principalType"><option value="Group">Grupo</option><option value="User">Usuário</option></select></label>
          <label class="field">Papel<select class="select" name="role"><option value="Reader">Leitor</option><option value="Admin">Administrador</option></select></label>
        </div>
        <label class="field">Assinatura<select class="select" name="subscriptionId"><option value="*">Todas as assinaturas (*)</option>${subs.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>
      </form>`);
      ui.modal({ title: 'Conceder acesso', body: form, actions: [{ label: 'Cancelar' }, { label: 'Conceder', primary: true, onClick: async () => {
        if (!form.reportValidity()) return false;
        await FO.api.post('admin/grants', Object.fromEntries(new FormData(form).entries()));
        ui.toast('Acesso concedido'); render(el);
      } }] });
    };
  }

  async function subscriptions(el) {
    const subs = await FO.api.get('admin/subscriptions');
    el.innerHTML = '<div class="card"><div id="s-table"></div></div>';
    ui.table(el.querySelector('#s-table'), {
      rows: subs, sortKey: 'name',
      columns: [
        { key: 'name', label: 'Assinatura', render: s => `<span class="cell-main">${esc(s.name)}</span><span class="cell-sub">${esc(s.id)}</span>` },
        { key: 'environment', label: 'Ambiente', render: s => esc(s.environment || '—') },
        { key: 'costCenter', label: 'Centro de custo', render: s => esc(s.costCenter || '—') },
        { key: 'owner', label: 'Responsável', render: s => esc(s.owner || '—') },
        { key: 'isActive', label: 'Status', render: s => s.isActive ? ui.status('good', 'Ativa') : ui.status('warning', 'Inativa') },
        { key: 'x', label: '', sortable: false, render: s => `<button class="icon-btn" data-edit="${esc(s.id)}" title="Editar">${icon('edit')}</button>` },
      ],
    });
    el.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const s = subs.find(x => x.id === b.dataset.edit);
      const form = FO.h(`<form onsubmit="return false">
        <label class="field">Ambiente<select class="select" name="environment">${['', 'Produção', 'Homologação', 'Dev', 'Sandbox'].map(e => `<option ${e === (s.environment || '') ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
        <label class="field">Centro de custo<input class="input" name="costCenter" value="${esc(s.costCenter || '')}"></label>
        <label class="field">Responsável (e-mail)<input class="input" type="email" name="owner" value="${esc(s.owner || '')}"></label>
        <label class="opt"><input type="checkbox" name="isActive" ${s.isActive ? 'checked' : ''}> Assinatura ativa (exibida na dashboard)</label>
      </form>`);
      ui.modal({ title: s.name, body: form, actions: [{ label: 'Cancelar' }, { label: 'Salvar', primary: true, onClick: async () => {
        const d = Object.fromEntries(new FormData(form).entries()); d.isActive = form.isActive.checked;
        await FO.api.put('admin/subscriptions/' + s.id, d); ui.toast('Assinatura atualizada'); render(el);
      } }] });
    });
  }

  async function tagPolicies(el) {
    const pols = await FO.api.get('admin/tag-policies');
    el.innerHTML = `<div class="notice info">${icon('info')}<div>As tags obrigatórias definem o <b>custo alocado</b> (KPI de governança). As chaves são comparadas sem diferenciar maiúsculas/minúsculas.</div></div>
      <div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button class="btn primary" id="t-add">${icon('plus')}Nova tag</button></div><div class="card"><div id="t-table"></div></div>`;
    const edit = p => {
      const form = FO.h(`<form onsubmit="return false">
        <label class="field">Chave da tag<input class="input" name="key" required value="${esc(p ? p.key : '')}" ${p ? 'readonly' : ''}></label>
        <label class="field">Nome de exibição<input class="input" name="displayName" required value="${esc(p ? p.displayName : '')}"></label>
        <label class="field">Descrição<input class="input" name="description" value="${esc(p ? p.description || '' : '')}"></label>
        <label class="opt"><input type="checkbox" name="required" ${!p || p.required ? 'checked' : ''}> Obrigatória</label></form>`);
      ui.modal({ title: p ? 'Editar tag' : 'Nova tag', body: form, actions: [{ label: 'Cancelar' }, { label: 'Salvar', primary: true, onClick: async () => {
        if (!form.reportValidity()) return false;
        const d = Object.fromEntries(new FormData(form).entries()); d.required = form.required.checked; d.key = d.key.toLowerCase();
        await FO.api.put('admin/tag-policies', d); ui.toast('Política salva'); FO.state.me.requiredTags = (await FO.api.get('admin/tag-policies')).filter(x => x.required).map(x => x.key); render(el);
      } }] });
    };
    ui.table(el.querySelector('#t-table'), {
      rows: pols, sortKey: 'key',
      columns: [
        { key: 'key', label: 'Chave', render: p => `<code>${esc(p.key)}</code>` },
        { key: 'displayName', label: 'Nome' },
        { key: 'description', label: 'Descrição', render: p => esc(p.description || '—') },
        { key: 'required', label: 'Obrigatória', render: p => p.required ? ui.status('good', 'Sim') : ui.status('info', 'Não') },
        { key: 'x', label: '', sortable: false, render: p => `<button class="icon-btn" data-edit="${esc(p.key)}" title="Editar">${icon('edit')}</button><button class="icon-btn" data-del="${esc(p.key)}" title="Excluir">${icon('trash')}</button>` },
      ],
    });
    el.querySelector('#t-add').onclick = () => edit(null);
    el.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => edit(pols.find(p => p.key === b.dataset.edit)));
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (await ui.confirm('Excluir tag', `Remover a política da tag "${b.dataset.del}"?`, 'Excluir')) { await FO.api.del('admin/tag-policies/' + encodeURIComponent(b.dataset.del)); render(el); } });
  }

  async function ingestion(el) {
    const data = await FO.api.get('admin/ingestion');
    const jobs = [['ingest', 'Ingerir exports agora'], ['advisor', 'Atualizar Advisor e ociosos'], ['anomalies', 'Detectar anomalias'], ['fx', 'Atualizar câmbio (PTAX)'], ['eventos', 'Enviar eventos ao Core']];
    el.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">${jobs.map(([j, l]) => `<button class="btn" data-job="${j}">${icon('refresh')}${l}</button>`).join('')}</div>
      <div class="grid g-12">${ui.card({ title: 'Atualização por assinatura', body: '<div id="i-fresh"></div>' })}${ui.card({ title: 'Últimas execuções', body: '<div id="i-logs"></div>' })}</div>`;
    const today = FO.date.today();
    ui.table(el.querySelector('#i-fresh'), {
      rows: data.freshness, sortKey: 'lastDate', sortDir: 'asc',
      columns: [
        { key: 'name', label: 'Assinatura', render: f => esc(f.name || f.subscriptionId) },
        { key: 'lastDate', label: 'Dados até', render: f => fmt.date(f.lastDate) },
        { key: 'age', label: 'Situação', sortValue: f => FO.date.diff(f.lastDate, today), render: f => { const age = FO.date.diff(f.lastDate, today); return age <= 2 ? ui.status('good', 'Em dia') : age <= 4 ? ui.status('warning', age + ' dias') : ui.status('critical', age + ' dias de atraso'); } },
      ],
    });
    ui.table(el.querySelector('#i-logs'), {
      rows: data.logs, sortKey: 'startedAt', maxHeight: 520,
      columns: [
        { key: 'startedAt', label: 'Início', render: l => esc((l.startedAt || '').replace('T', ' ').slice(0, 16)) },
        { key: 'source', label: 'Origem', render: l => `<span class="cell-main">${esc(l.source)}</span><span class="cell-sub" title="${esc(l.manifest || '')}">${esc(l.manifest ? l.manifest.split('/').slice(-3).join('/') : '')}</span>` },
        { key: 'rowsLoaded', label: 'Linhas', align: 'r', render: l => fmt.int(l.rowsLoaded) },
        { key: 'status', label: 'Status', render: l => `${l.status === 'Succeeded' ? ui.status('good', 'Sucesso') : l.status === 'Running' ? ui.status('info', 'Executando') : ui.status('critical', 'Falha')}${l.message ? `<div class="small muted" style="max-width:360px;white-space:normal">${esc(l.message)}</div>` : ''}` },
      ],
    });
    el.querySelectorAll('[data-job]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await FO.api.post('admin/run/' + b.dataset.job); ui.toast('Job executado: ' + b.textContent.trim()); render(el); } catch (e) { ui.toast(e.message, 'error'); } finally { b.disabled = false; }
    });
  }

  const TABS = { access: ['Acessos', access], subs: ['Assinaturas', subscriptions], tags: ['Tags obrigatórias', tagPolicies], ingest: ['Ingestão de dados', ingestion] };
  async function render(el) { el.innerHTML = ui.skeleton(300); try { await TABS[st.tab][1](el); } catch (e) { el.innerHTML = ui.empty(e.message, 'alert'); } }

  FO.views.admin = {
    title: 'Configurações',
    noFilters: true,
    subtitle: () => 'Controle de acesso por assinatura, metadados, políticas de tags e saúde da ingestão',
    async render(root) {
      if (!FO.state.me.isAdmin) { root.innerHTML = `<div class="card"><div class="card-body">${ui.empty('Acesso restrito a administradores FinOps.', 'shield')}</div></div>`; return; }
      root.innerHTML = `<div style="margin-bottom:16px">${ui.seg('tab', Object.entries(TABS).map(([k, [l]]) => [k, l]), st.tab)}</div><div id="adm-body"></div>`;
      const body = root.querySelector('#adm-body');
      ui.bindSeg(root, 'tab', t => { st.tab = t; render(body); });
      await render(body);
    },
  };
})();
