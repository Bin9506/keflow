/* 交付项目 → 问题单（列表 / 详情 / 派单 / 接单 / 复核 / 关闭 / 重开） */
const IS_STATUS = { pending:'待派单', assigned:'待接单', working:'处理中', review:'待复核', closed:'已关闭' };
const IS_ACT = { create:'提报', assign:'派单', accept:'接单', submit:'提交复核', review:'复核', close:'关闭', reopen:'重开' };
const IS_TYPES_FALLBACK = ['补件','安装','工厂','木作','五金','设计','客户反馈','其他'];
let IS_TYPES = null;      // 当前提报表单可选的类型 [{name, role}]
let IS_CUR = null;        // 当前打开详情的问题单

const isToday = () => new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
const isPid = () => (S.cache.proj && S.cache.proj.project.id) || (IS_CUR && IS_CUR.project_id) || 0;
const isFind = id => ((S.cache.proj && S.cache.proj.issues) || []).find(x=>x.id===id) || null;
const isStCls = st => st==='closed' ? 'ok' : (st==='review'||st==='pending') ? 'risk' : '';
const isMine = i => !!(S.me && i.assignee_id && S.me.id === i.assignee_id);
// 截止日：过了今天且未关闭标红
const isDueTag = i => { const d = i.due_at ? dt(i.due_at) : ''; if(!d) return ''; const late = d < isToday() && i.status !== 'closed';
  return `<span class="tag ${late?'risk':''}" ${late?'':'style="background:var(--line2);color:var(--mut)"'}>截止 ${esc(d)}${late?' · 逾期':''}</span>`; };
// 责任人下拉：roles 为岗位 key 数组时只列这些岗位的人；末尾附「暂不派单」
const isUserSel = (sel, roles) => {
  const us = S.cache.projUsers || [];
  const fit = roles ? us.filter(u => (u.roles || []).some(r => roles.includes(r))) : [];
  const selId = sel || (fit[0] && fit[0].id) || '';
  return '<select id="isAssignee"><option value=""> 暂不派单</option>' + us.map(u => `<option value="${u.id}" ${u.id === selId ? 'selected' : ''}>${esc(u.name)}（${esc(u.position || '')}）</option>`).join('') + '</select>';
};
const isHelperRole = r => (r && !['butler','manager','owner','admin'].includes(r)) ? [r] : null;
const isHelperSel = (sel, roles) => {
  const us = S.cache.projUsers || [];
  const fit = roles ? us.filter(u => (u.roles || []).some(r => roles.includes(r))) : [];
  const selId = sel || (fit[0] && fit[0].id) || '';
  return '<select id="isHelper"><option value=""> 无协同</option>' + us.map(u => `<option value="${u.id}" ${u.id === selId ? 'selected' : ''}>${esc(u.name)}（${esc(u.position || '')}）</option>`).join('') + '</select>';
};
const isNeed = (sel, msg) => { const v = $(sel).value.trim(); if(!v){ toast(msg,'bad'); return null; } return v; };

/* ---------- 列表 ---------- */
function issueListHtml(d){
  const p = d.project, list = d.issues || [];
  const canCreate = (hasPerm('project.edit') || hasPerm('issue.assign') || hasPerm('issue.handle')) && p.status === 'active';
  return `<div class="card"><h3 style="justify-content:space-between"><span>问题单 · ${list.length}</span>${canCreate?`<button class="sm pri" style="margin-left:auto" onclick="isAskCreate(${p.id})">＋ 提报问题</button>`:''}</h3>
    ${list.map(i => { const btns = isActions(i); return `<div class="tl-item" style="cursor:pointer" onclick="isOpen(${i.id})">
      <div class="th"><span class="tag acc">${esc(i.type)}</span><span class="tag ${isStCls(i.status)}">${IS_STATUS[i.status]||esc(i.status)}</span>${isDueTag(i)}</div>
      <p class="tc">${esc(i.descr)}${(i.part||i.qty)?` <span class="hint">${esc(i.part||'')}${i.qty?' × '+esc(i.qty):''}</span>`:''}</p>
      <div class="tn" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span>责任人 ${esc(i.assignee_name||'待派单')}${i.assignee_position?` <span class="hint">${esc(i.assignee_position)}</span>`:''}</span> <span>协同 ${esc(i.helper_name||"—")}</span>
        <span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap" onclick="event.stopPropagation()">${btns}</span></div>
    </div>`; }).join('') || emptyBox('没有问题单，一切顺利')}
  </div>`;
}

/* 按状态与权限生成操作按钮 */
function isActions(i){
  const st = i.status, mine = isMine(i), b = [];
  if (st !== 'closed' && hasPerm('issue.assign')) b.push(`<button class="sm" onclick="isAskAssign(${i.id})">${i.assignee_id?'转派':'派单'}</button>`);
  if (st === 'assigned' && mine) b.push(`<button class="sm pri" onclick="isAccept(${i.id})">接单</button>`);
  if (st === 'working' && mine) b.push(`<button class="sm pri" onclick="isAskSubmit(${i.id})">提交复核</button>`);
  if (st === 'review' && hasPerm('issue.review')) b.push(`<button class="sm pri" onclick="isAskReview(${i.id})">复核</button>`);
  if (st !== 'closed' && (hasPerm('project.edit') || hasPerm('project.close'))) b.push(`<button class="sm ghost" onclick="isAskFollow(${i.id})">安排后续</button>`);
  if (st !== 'closed' && hasPerm('issue.close')) b.push(`<button class="sm danger" onclick="isAskClose(${i.id})">关闭</button>`);
  if (st === 'closed' && hasPerm('issue.close')) b.push(`<button class="sm" onclick="isAskReopen(${i.id})">重开</button>`);
  return b.join('');
}

/* ---------- 详情 ---------- */
async function isOpen(id){
  openModal('<p class="hint" style="padding:6px 2px">加载中…</p>');
  let d; try { d = await api('/issues/'+id); } catch(e){ $('#modal').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const i = d.issue, logs = d.logs || [], pid = i.project_id || isPid(); IS_CUR = i;
  const pj = S.cache.proj && S.cache.proj.project;
  const log = l => `<div class="tl-item"><div class="th"><b>${IS_ACT[l.action]||esc(l.action)}</b><span>${dt(l.created_at)} · ${esc(l.actor_name||'')}</span>${l.to_status?`<span class="tag ${isStCls(l.to_status)}">${IS_STATUS[l.to_status]||esc(l.to_status)}</span>`:''}</div>${l.note?`<p class="tc">${esc(l.note)}</p>`:''}</div>`;
  $('#modal').innerHTML = `<div class="mhead">
    <div style="display:flex;align-items:flex-start;gap:12px">
      <div style="flex:1;min-width:0"><h3>${esc(i.type)}${pj?` · ${esc(pj.name)}`:''}</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><span class="tag ${isStCls(i.status)}">${IS_STATUS[i.status]||esc(i.status)}</span>${isDueTag(i)}</div></div>
      <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="isBack(${pid})">✕</button>
    </div></div>
    <div class="card" style="margin-bottom:12px">
      <p style="margin:0;font-size:14px;line-height:1.65;white-space:pre-wrap;word-break:break-word">${esc(i.descr)}</p>
      ${(i.part||i.qty)?`<p class="hint" style="margin:4px 0 0">部位 ${esc(i.part||'—')} · 数量 ${esc(i.qty||'—')}</p>`:''}
      <div class="kv" style="margin-top:12px">
        <div class="k"><label>责任人</label><b>${esc(i.assignee_name||'待派单')}${i.assignee_position?` <span class="hint">${esc(i.assignee_position)}</span>`:''}</b></div>
        <div class="k"><label>协同人</label><b>${esc(i.helper_name||'无')}</b></div>
        <div class="k"><label>提报人</label><b>${esc(i.created_name||'—')}</b></div>
        <div class="k"><label>提报时间</label><b>${dt(i.created_at)||'—'}</b></div>
        <div class="k"><label>截止日</label><b>${i.due_at?esc(dt(i.due_at)):'—'}</b></div>
        ${i.result?`<div class="k"><label>处理结果</label><b>${esc(i.result)}</b></div>`:''}
      </div>
      ${i.note?`<p class="hint" style="margin:10px 0 0;padding-top:10px;border-top:1px solid var(--line2)">备注：${esc(i.note)}</p>`:''}
      <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">${isActions(i)}<button class="sm ghost" onclick="isBack(${pid})">返回</button></div>
    </div>
    <div class="card"><h3>处理记录 · ${logs.length}</h3>${logs.map(log).join('')||emptyBox('还没有处理记录')}</div>`;
}
async function isBack(pid){ IS_CUR = null; await openProj(pid); projTab('issue'); }

/* ---------- 提报 ---------- */
async function isAskCreate(pid){
  await projUsers();
  const wf = S.cache.proj && S.cache.proj.workflow;
  IS_TYPES = (wf && Array.isArray(wf.issueTypes) && wf.issueTypes.length) ? wf.issueTypes : IS_TYPES_FALLBACK.map(n=>({name:n, role:''}));
  const r0 = IS_TYPES[0] ? IS_TYPES[0].role : '';
  openModal(`<div class="mhead"><h3>提报问题</h3></div>
    <div class="row"><div style="flex:1;min-width:130px"><label>类型</label><select id="isType" onchange="isTypeChange()">${IS_TYPES.map(t=>`<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('')}</select></div>
      <div style="flex:2;min-width:160px"><label>主责人（交付负责现场）</label>${isUserSel(0, ['butler'])}</div></div>
    <div class="row"><div style="flex:2;min-width:160px"><label>协同人（可选，后端/深化/方案配合）</label>${isHelperSel(0, isHelperRole(r0))}</div></div>
    <label>问题描述 *</label><textarea id="isDescr" placeholder="例：次卧柜缺两个铰链、客户反馈门板有色差"></textarea>
    <div class="row"><div style="flex:1;min-width:120px"><label>部位</label><input id="isPart" placeholder="例：次卧衣柜"></div><div style="width:100px"><label>数量</label><input id="isQty" placeholder="例：2 个"></div><div style="min-width:150px"><label>截止日</label><input id="isDue" type="date"></div></div>
    <label>备注</label><input id="isNote" placeholder="处理结果要求、客户特殊说明">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isCreateGo(${pid})">提报</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
function isTypeChange(){
  const t = IS_TYPES.find(x=>x.name===$('#isType').value), r = t && t.role;
  const hel = $('#isHelper'); if(hel) hel.outerHTML = isHelperSel(0, isHelperRole(r));
}
async function isCreateGo(pid){
  const descr = isNeed('#isDescr','请填写问题描述'); if(descr===null) return;
  const q = $('#isQty').value.trim();
  try{
    await api('/projects/'+pid+'/issues', { method:'POST', body: JSON.stringify({ type: $('#isType').value, descr, part: $('#isPart').value.trim() || null, qty: q ? (isNaN(+q) ? q : +q) : null,
      assignee_id: Number($('#isAssignee').value)||0, helper_id: Number($('#isHelper') && $('#isHelper').value)||0, due_at: $('#isDue').value || null, note: $('#isNote').value.trim() || null }) });
    toast('问题单已提报','ok'); await openProj(pid); projTab('issue');
  }catch(e){ toast(e.message,'bad'); }
}

async function isAskAssign(id){
  await projUsers();
  const cur = (IS_CUR && IS_CUR.id===id) ? IS_CUR : isFind(id), pid = isPid();
  openModal(`<div class="mhead"><h3>${cur && cur.assignee_id ? '转派' : '派单'}</h3></div>
    ${cur?'<p class="hint" style="margin:0 0 4px">'+esc(cur.type)+' · '+esc(cur.descr)+'</p>':''}
    <label>主责人（交付负责现场）*</label>${isUserSel((cur && cur.assignee_id)||0, null)}
    <label>协同人（可选）</label>${isHelperSel((cur && cur.helper_id)||0, null)}
    <label>备注</label><input id="isNote" placeholder="请说明处理要求或转派原因">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isAssignGo(${id})">确认</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isAssignGo(id){
  const pid = isPid();
  try{ await api('/issues/'+id+'/assign', { method:'POST', body: JSON.stringify({ assignee_id: Number($('#isAssignee').value), helper_id: Number($('#isHelper') && $('#isHelper').value)||0, note: $('#isNote').value.trim() }) });
    toast('已派单','ok'); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

async function isAccept(id){
  const pid = isPid();
  try{ await api('/issues/'+id+'/accept', { method:'POST' }); toast('已接单','ok'); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}
function isAskSubmit(id){
  const pid = isPid();
  openModal(`<div class="mhead"><h3>提交复核</h3></div><p class="hint">提交后由有复核权限的人确认。</p>
    <label>处理结果 / 说明 *</label><textarea id="isResult" placeholder="如：铰链已补装完成，客户已确认"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isSubmitGo(${id})">提交复核</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isSubmitGo(id){
  const r = isNeed('#isResult','请填写处理结果'); if(r===null) return;
  const pid = isPid();
  try{ await api('/issues/'+id+'/submit', { method:'POST', body: JSON.stringify({ note: r, result: r }) }); toast('已提交复核','ok'); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 复核 ---------- */
function isAskReview(id){
  const pid = isPid();
  openModal(`<div class="mhead"><h3>复核问题单</h3></div>
    <label>复核说明</label><textarea id="isNote" placeholder="可填：通过原因 / 退回原因"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap"><button class="pri" onclick="isReviewGo(${id},1)">通过并关闭</button><button onclick="isReviewGo(${id},0)">退回处理</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isReviewGo(id, pass){
  const pid = isPid();
  try{ await api('/issues/'+id+'/review', { method:'POST', body: JSON.stringify({ pass: !!pass, note: $('#isNote').value.trim() }) });
    toast(pass ? '复核通过，问题单已关闭' : '已退回处理','ok'); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 关闭 / 重开 ---------- */
function isAskClose(id){
  const pid = isPid();
  openModal(`<div class="mhead"><h3>关闭问题单</h3></div><p class="hint">关闭后记录保留，必要时可重开。</p>
    <label>实际处理结果 *</label><textarea id="isResult" placeholder="如：补件已安装，客户验收无异议"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isCloseGo(${id})">关闭</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isCloseGo(id){
  const r = isNeed('#isResult','请填写实际处理结果'); if(r===null) return;
  const pid = isPid();
  try{ await api('/issues/'+id+'/close', { method:'POST', body: JSON.stringify({ result: r }) }); toast('问题单已关闭','ok'); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}
function isAskReopen(id){
  const pid = isPid();
  openModal(`<div class="mhead"><h3>重开问题单</h3></div>
    <label>重开原因 *</label><textarea id="isReason" placeholder="如：客户反映同一问题再次出现"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isReopenGo(${id})">重开</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isReopenGo(id){
  const r = isNeed('#isReason','请填写重开原因'); if(r===null) return;
  const pid = isPid();
  try{ await api('/issues/'+id+'/reopen', { method:'POST', body: JSON.stringify({ reason: r }) }); toast('问题单已重开','ok'); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

window.issueListHtml = issueListHtml;

/* 遗留问题后续安排（指定后续负责人+截止，结案校验用） */
async function isAskFollow(id){
  let as=[]; try{ as=(await api('/assignees')).rows; }catch(e){}
  openModal(`<div class="mhead"><h3>安排遗留问题后续</h3></div>
    <p class="hint">未关闭问题结案前必须指定后续负责人和截止日期（或直接关闭）。</p>
    <label>后续负责人（在职员工）*</label><select id="foOwner"><option value="">请选择</option>${as.map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
    <label>截止日期 *</label><input id="foDue" type="date">
    <label>说明</label><input id="foNote" placeholder="如：等工厂补件到货后上门">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isFollowGo(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function isFollowGo(id){
  const owner=Number($('#foOwner').value)||0, due=$('#foDue').value;
  if(!owner){ toast('请选择后续负责人','bad'); return; }
  if(!due){ toast('请选择截止日期','bad'); return; }
  try{ await api('/issues/'+id+'/follow',{method:'POST',body:JSON.stringify({follow_owner_id:owner, follow_due_at:due, follow_note:($('#foNote').value||'').trim()})});
    toast('已安排后续','ok'); closeModal(); if(S.cache.proj){ await openProj(S.cache.proj.project.id); projTab('issue'); }
  }catch(e){ toast(e.message,'bad'); }
}
