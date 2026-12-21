/* 方案 / 深化工作台：我的设计任务 + 量房 + 任务中心
   由 public/app.js 的 viewHome 调用：renderDesignWorkbench(w) 返回 HTML；
   操作走现有 /design-tasks/:id/:act、/measure-visits/:id、/tasks/:id/complete，成功后局部刷新。 */
(function(){
  'use strict';

  const STATUS_NAME = { todo:'待接单', accepted:'已接单', in_progress:'进行中', revision:'修改中', confirm_pending:'待确认', confirmed:'已确认', done:'已完成' };
  const STATUS_CLS  = { todo:'s2', accepted:'p3', in_progress:'acc', revision:'p4', confirm_pending:'p7', confirmed:'ok', done:'p1' };
  const VISIT_NAME  = { planned:'待量房', done:'已完成', cancelled:'已取消' };
  const VISIT_CLS   = { planned:'s2', done:'ok', cancelled:'p1' };
  const TASK_NAME   = { pending:'待接收', accepted:'已接收', doing:'处理中', confirm:'待确认', done:'已完成', cancelled:'已取消' };
  const TASK_CLS    = { pending:'s2', accepted:'p3', doing:'acc', confirm:'p7', done:'ok', cancelled:'p1' };

  const roleKey = () => (S && (S.template || (S.me && S.me.role))) || '';
  const isDesign = () => roleKey() === 'scheme' || roleKey() === 'detail';
  const arr = v => Array.isArray(v) ? v : [];

  function styleOnce(){
    if(document.getElementById('wbStyle')) return;
    const st = document.createElement('style');
    st.id = 'wbStyle';
    st.textContent = `
.wb{margin-top:12px}
.wb-kpis{margin:0 0 12px}
.wb-panel{margin-top:12px}
.wb-board{display:flex;gap:12px;overflow-x:auto;padding:2px 2px 10px;align-items:flex-start}
.wb-col{flex:0 0 236px;background:var(--c-bg);border:1px solid var(--c-line);border-radius:12px;padding:10px;min-height:100px}
.wb-col h4{margin:0 0 8px;font-size:12.5px;color:var(--c-text-2);display:flex;align-items:center;justify-content:space-between;gap:6px}
.wb-col h4 b{background:var(--c-card);border:1px solid var(--c-line);border-radius:999px;padding:0 7px;font-size:11px;color:var(--c-muted)}
.wb-tcard .kt{cursor:pointer}
.wb-tcard .kt:hover{color:var(--acc)}
.wb-comm{color:var(--mut);font-weight:400;font-size:11.5px;margin-left:6px}
.wb-title{font-size:12px;color:#344054;line-height:1.45;margin-top:4px}
.wb-act{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}
.wb-act .sm{height:28px;padding:0 9px;font-size:12px}
.wb-list{display:flex;flex-direction:column;gap:1px;margin:0 -6px}
.wb-row{display:flex;align-items:center;gap:10px;padding:8px 8px;border-radius:7px;font-size:12.5px;flex-wrap:wrap}
.wb-row:hover{background:#f5f7fb}
.wb-date{color:var(--mut);min-width:78px}
.wb-cust{cursor:pointer;min-width:60px}
.wb-cust:hover{color:var(--acc)}
.wb-addr{color:var(--mut);flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-task{flex:1;min-width:140px}
.wb-cust2{color:var(--mut);cursor:pointer}
.wb-cust2:hover{color:var(--acc)}
.wb-row .tag{flex:0 0 auto}
.wb-row .sm{height:28px;padding:0 9px;font-size:12px}
@media(max-width:900px){
  .wb-board{flex-direction:column;overflow:visible}
  .wb-col{flex:1 1 auto;width:100%}
  .wb-row{align-items:flex-start}
  .wb-addr{flex-basis:100%;white-space:normal}
}`;
    document.head.appendChild(st);
  }

  const kpi = (n, label, bad) => `<div class="kpi"><div class="l">${label}</div><div class="v"${bad ? ' style="color:var(--bad)"' : ''}>${n}</div></div>`;

  function designAction(t){
    const id = Number(t.id) || 0, st = String(t.status || '');
    const mine = Number(t.designer_id) === Number(S.me && S.me.id);
    const canAssign = hasPerm('project.assign');
    const canConfirm = hasPerm('project.advance') || hasPerm('cust.edit');
    const b = (act, label) => `<button class="sm pri" onclick="wbDesignAct(${id},'${act}')">${label}</button>`;
    if(st === 'todo' && (mine || canAssign)) return b('accept', '接单');
    if(st === 'accepted' && (mine || canAssign)) return b('start', '开始');
    if(st === 'in_progress' && (mine || canAssign)) return b('submit', '提交');
    if(st === 'revision' && (mine || canAssign)) return b('start', '开始');
    if(st === 'confirm_pending' && canConfirm) return b('confirm', '确认');
    if(st === 'confirmed' && (mine || canAssign || canConfirm)) return b('finish', '完成');
    return '';
  }

  function designCard(t){
    const st = String(t.status || 'todo'), od = !!t.overdue;
    const act = designAction(t);
    const cust = Number(t.customer_id) || 0;
    return `<div class="kcard wb-tcard">
      <div class="kt wb-cust" onclick="openCust(${cust},'design')">${esc(t.customer_name || '')}${t.community ? `<span class="wb-comm">${esc(t.community)}</span>` : ''}</div>
      <div class="wb-title">${esc(t.title || '')}</div>
      <div class="ks">
        ${t.due_at ? `<span class="${od ? 'risk' : ''}">截止 ${esc(dt(t.due_at))}${od ? '（超期）' : ''}</span>` : '<span>无截止日</span>'}
        <span class="tag ${STATUS_CLS[st] || 'p1'}">${STATUS_NAME[st] || esc(st)}</span>
      </div>
      ${act ? `<div class="wb-act">${act}</div>` : ''}
    </div>`;
  }

  const col = (title, rows) => `<div class="kcol wb-col"><h4>${title}<b>${rows.length}</b></h4>${rows.length ? rows.map(designCard).join('') : '<div class="kempty">暂无</div>'}</div>`;

  function visitRow(v){
    const st = String(v.status || 'planned');
    const cust = Number(v.customer_id) || 0;
    return `<div class="wb-row">
      <span class="wb-date">${esc(dt(v.visit_at) || '未约')}</span>
      <b class="wb-cust" onclick="openCust(${cust},'design')">${esc(v.customer_name || '')}</b>
      <span class="wb-addr" title="${esc(v.address || v.customer_address || '')}">${esc(v.address || v.customer_address || '')}</span>
      <span class="tag ${VISIT_CLS[st] || 'p1'}">${VISIT_NAME[st] || esc(st)}</span>
      ${st === 'planned' ? `<button class="sm pri" onclick="wbVisitDone(${Number(v.id) || 0})">标记完成</button>` : ''}
    </div>`;
  }

  function taskRow(t){
    const st = String(t.status || '');
    const cust = Number(t.customer_id) || 0;
    return `<div class="wb-row">
      <b class="wb-task">${esc(t.title || '')}</b>
      ${cust ? `<span class="wb-cust2" onclick="openCust(${cust},'design')">${esc(t.customer_name || '')}</span>` : '<span class="wb-cust2">—</span>'}
      <span class="${t.overdue ? 'risk' : ''}">${t.due_at ? '截止 ' + esc(dt(t.due_at)) : '无截止'}${t.overdue ? '（超期）' : ''}</span>
      <span class="tag ${TASK_CLS[st] || 'p1'}">${TASK_NAME[st] || esc(st)}</span>
      ${(st === 'doing' || st === 'confirm') ? `<button class="sm pri" onclick="wbTaskDone(${Number(t.id) || 0})">完成</button>` : ''}
    </div>`;
  }

  function designHtml(w){
    w = w || {};
    const rows = arr(w.myDesign), visits = arr(w.myVisits), tasks = arr(w.myTasks);
    let h = '';
    if(isDesign()){
      const todo = rows.filter(r => r.status === 'todo');
      const doing = rows.filter(r => ['accepted', 'in_progress', 'revision'].includes(r.status));
      const confirm = rows.filter(r => r.status === 'confirm_pending');
      const done = rows.filter(r => ['confirmed', 'done'].includes(r.status))
        .slice().sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''))).slice(0, 10);
      const nOver = rows.filter(r => r.overdue).length;
      h += `<div class="kpis wb-kpis">${kpi(todo.length, '待接单')}${kpi(doing.length, '进行中')}${kpi(confirm.length, '待确认')}${kpi(nOver, '已超期', true)}</div>`;
      h += `<div class="card wb-panel"><h3>我的设计任务 <span class="hint" style="font-weight:400">接单 → 开始 → 提交 → 确认 → 完成</span></h3>
        <div class="kboard wb-board">${col('待接单', todo)}${col('进行中', doing)}${col('待确认', confirm)}${col('已完成', done)}</div></div>`;
      h += `<div class="card wb-panel"><h3>我的量房 <span class="hint" style="font-weight:400">共 ${visits.length} 条</span></h3>
        <div class="wb-list">${visits.length ? visits.map(visitRow).join('') : '<p class="hint" style="padding:8px 0">暂无量房记录</p>'}</div></div>`;
    }
    if (!(typeof STAT_HIDE !== 'undefined' && STAT_HIDE.myTasks)) h += `<div class="card wb-panel"><h3>我的任务 <span class="hint" style="font-weight:400">任务中心 · 未完成 ${tasks.length} 项</span></h3>
      <div class="wb-list">${tasks.length ? tasks.map(taskRow).join('') : '<p class="hint" style="padding:8px 0">暂无待办任务</p>'}</div></div>`;
    return h;
  }

  function renderDesignWorkbench(w){
    styleOnce();
    return `<div class="wb" id="wbDesign">${designHtml(w)}</div>`;
  }

  async function wbRefresh(){
    try{
      const r = await api('/me?dash=1');
      const w = (r && r.dash && (Array.isArray(r.dash.myDesign) || Array.isArray(r.dash.myVisits) || Array.isArray(r.dash.myTasks))) ? r.dash : (r || {});
      const el = document.getElementById('wbDesign');
      if(el) el.innerHTML = designHtml(w);
    }catch(e){ toast(e.message, 'bad'); }
  }

  async function wbDesignAct(id, act){
    try{
      await api('/design-tasks/' + id + '/' + act, { method: 'POST', body: JSON.stringify({}) });
      toast('设计任务已更新', 'ok');
      await wbRefresh();
    }catch(e){ toast(e.message, 'bad'); }
  }

  async function wbVisitDone(id){
    try{
      await api('/measure-visits/' + id, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) });
      toast('量房已完成', 'ok');
      await wbRefresh();
    }catch(e){ toast(e.message, 'bad'); }
  }

  async function wbTaskDone(id){
    try{
      await api('/tasks/' + id + '/complete', { method: 'POST', body: JSON.stringify({}) });
      toast('任务已更新', 'ok');
      await wbRefresh();
    }catch(e){ toast(e.message, 'bad'); }
  }

  window.renderDesignWorkbench = renderDesignWorkbench;
  window.wbDesignAct = wbDesignAct;
  window.wbVisitDone = wbVisitDone;
  window.wbTaskDone = wbTaskDone;
})();
