/* 管理 → 交付流程设置（阶段 / 问题单类型） */
(function () {
  let W = null;           // 当前编辑中的 {stages, issueTypes}
  let CAN = false;
  let BOX = null;

  const roleOpts = (sel, empty) => (empty ? `<option value="">不指定</option>` : '') +
    (S.rolesMeta || []).map(r => `<option value="${esc(r.key)}" ${r.key === sel ? 'selected' : ''}>${esc(r.name)}</option>`).join('');

  function render() {
    if (!BOX || !W) return;
    const ro = !!CAN;
    BOX.innerHTML = `<h3>交付流程 <span class="hint" style="font-weight:400">阶段顺序决定项目推进路径；只影响之后新建的项目</span></h3>
    ${ro ? '' : '<p class="hint">只有老板或有授权的管理员能修改交付流程</p>'}
    <div class="wfList">${W.stages.map((s, i) => `<div class="row wfRow" data-i="${i}" style="align-items:end;gap:8px;flex-wrap:wrap">
      <div style="flex:1;min-width:120px"><label>阶段名称</label><input class="wfName" maxlength="20" value="${esc(s.name)}" ${ro ? '' : 'disabled'}></div>
      <div style="min-width:110px"><label>负责人岗位</label><select class="wfRole" ${ro ? '' : 'disabled'}>${roleOpts(s.role, true)}</select></div>
      <div style="min-width:150px"><label>&nbsp;</label><label class="tag" style="cursor:${ro ? 'pointer' : 'default'}"><input type="checkbox" class="wfReq" ${s.require === 'drawing' ? 'checked' : ''} ${ro ? '' : 'disabled'} style="width:auto;margin-right:4px">推进前必须有确认图纸</label></div>
      ${ro ? `<div style="display:flex;gap:4px"><button class="sm ghost" onclick="wfUp(${i})" ${i === 0 ? 'disabled' : ''}>↑</button><button class="sm ghost" onclick="wfDown(${i})" ${i === W.stages.length - 1 ? 'disabled' : ''}>↓</button><button class="sm ghost" onclick="wfDel(${i})">删除</button></div>` : ''}
    </div>`).join('')}</div>
    ${ro ? '<button class="sm" onclick="wfAdd()">+ 添加阶段</button>' : ''}
    <h3 style="margin-top:18px">问题单类型</h3>
    <div class="wfList">${W.issueTypes.map((t, i) => `<div class="row wfIRow" data-i="${i}" style="align-items:end;gap:8px;flex-wrap:wrap">
      <div style="flex:1;min-width:120px"><label>类型名称</label><input class="wfIName" maxlength="20" value="${esc(t.name)}" ${ro ? '' : 'disabled'}></div>
      <div style="min-width:110px"><label>默认岗位</label><select class="wfIRole" ${ro ? '' : 'disabled'}>${roleOpts(t.role, true)}</select></div>
      ${ro ? `<div><button class="sm ghost" onclick="wfIDel(${i})">删除</button></div>` : ''}
    </div>`).join('') || '<p class="hint">还没有问题单类型</p>'}</div>
    ${ro ? '<button class="sm" onclick="wfIAdd()">+ 添加类型</button>' : ''}
    ${ro ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:18px"><button class="pri" onclick="wfSave()">保存流程</button><button class="ghost" onclick="wfTemplate()">载入推荐模板</button></div>` : ''}`;
  }

  // 保存前先把 DOM 里的输入同步回 W
  function collect() {
    BOX.querySelectorAll('.wfRow').forEach(el => {
      const s = W.stages[+el.dataset.i]; if (!s) return;
      s.name = el.querySelector('.wfName').value.trim();
      s.role = el.querySelector('.wfRole').value;
      if (el.querySelector('.wfReq').checked) s.require = 'drawing'; else delete s.require;
    });
    BOX.querySelectorAll('.wfIRow').forEach(el => {
      const t = W.issueTypes[+el.dataset.i]; if (!t) return;
      t.name = el.querySelector('.wfIName').value.trim();
      t.role = el.querySelector('.wfIRole').value;
    });
  }

  async function load() {
    const r = await api('/workflow');
    W = { stages: (r.workflow.stages || []).map(s => ({ ...s })), issueTypes: (r.workflow.issueTypes || []).map(t => ({ ...t })) };
    render();
  }

  window.wfAdd = function () { collect(); W.stages.push({ key: 's' + Date.now() + Math.random().toString(36).slice(2, 6), name: '', role: '' }); render(); };
  window.wfUp = function (i) { collect(); if (i > 0) { [W.stages[i - 1], W.stages[i]] = [W.stages[i], W.stages[i - 1]]; render(); } };
  window.wfDown = function (i) { collect(); if (i < W.stages.length - 1) { [W.stages[i + 1], W.stages[i]] = [W.stages[i], W.stages[i + 1]]; render(); } };
  window.wfDel = function (i) { collect(); W.stages.splice(i, 1); render(); };
  window.wfIAdd = function () { collect(); W.issueTypes.push({ name: '', role: '' }); render(); };
  window.wfIDel = function (i) { collect(); W.issueTypes.splice(i, 1); render(); };

  window.wfSave = async function () {
    collect();
    const stages = W.stages.map(s => ({ key: s.key, name: s.name, role: s.role, ...(s.require ? { require: s.require } : {}) }));
    if (stages.some(s => !s.name)) return toast('阶段名称不能为空', 'bad');
    const issueTypes = W.issueTypes.map(t => ({ name: t.name, role: t.role }));
    if (issueTypes.some(t => !t.name)) return toast('问题单类型名称不能为空', 'bad');
    try {
      await api('/workflow', { method: 'PUT', body: JSON.stringify({ stages, issueTypes }) });
      toast('流程已保存，只影响之后新建的项目', 'ok');
      await load();
    } catch (e) { toast(e.message, 'bad'); }
  };

  window.wfTemplate = function () {
    openModal(`<div class="card"><h3>载入推荐模板</h3><p class="hint">将用推荐流程覆盖当前设置（缺少的岗位会自动创建：方案 / 深化 / 后端 / 交付）。</p>
      <div style="display:flex;gap:8px;margin-top:12px"><button class="pri" onclick="wfTemplateGo()">确认载入</button><button class="ghost" onclick="closeModal()">取消</button></div></div>`);
  };
  window.wfTemplateGo = async function () {
    try {
      const r = await api('/workflow/template', { method: 'POST' });
      closeModal();
      toast(r.created && r.created.length ? `已载入模板，新建岗位：${r.created.join('、')}` : '已载入推荐模板', 'ok');
      await load();
    } catch (e) { toast(e.message, 'bad'); }
  };

  window.viewWorkflowAdmin = async function (container, canEdit) {
    CAN = !!canEdit;
    BOX = document.createElement('div');
    BOX.className = 'card';
    BOX.innerHTML = '<h3>交付流程</h3><p class="hint">加载中…</p>';
    container.appendChild(BOX);
    try { await load(); } catch (e) { BOX.innerHTML = `<h3>交付流程</h3><p class="hint">${esc(e.message || '加载失败')}</p>`; }
  };
})();
