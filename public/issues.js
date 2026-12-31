/* 交付问题单 v3.1（照片 / 分类 11 类 / 房间柜体 / 处理方式 / 原因 / 责任方 / 金额 / 离线草稿）
   + 客户页「设计联动」（进度条 / 量房包 / 交接卡 / 方案与深化版本 / 客户确认 / 增项 / 抛工厂） */
const IS_STATUS = { pending:'待派单', assigned:'待接单', working:'处理中', review:'待复核', closed:'已关闭' };
const IS_ACT = { create:'提报', assign:'派单', accept:'接单', submit:'提交复核', review:'复核', review_pass:'复核通过', review_return:'复核退回', close:'关闭', reopen:'重开', judge:'定责', cost:'改金额', cost_settled:'标记结清', nudge:'催办', link_part:'生成补件单', rework:'退回返工', follow:'安排后续', part_order:'补件下单', part_arrive:'补件到货', part_install:'补件安装', part_cancel:'补件取消' };
const IS_TYPES_FALLBACK = [
  {key:'replenish',name:'补单补件',role:'hw',days:7},{key:'remake',name:'做错重做',role:'detail',days:15},{key:'transit_damage',name:'运输磕碰',role:'hw',days:5},
  {key:'beauty',name:'现场美容',role:'butler',days:3},{key:'missing_hw',name:'漏发五金',role:'hw',days:3},{key:'size_mismatch',name:'尺寸不符',role:'detail',days:7},
  {key:'color_diff',name:'色差',role:'hw',days:10},{key:'factory_delay',name:'工厂延期',role:'hw',days:5},{key:'install_damage',name:'安装损坏',role:'butler',days:5},
  {key:'design_change',name:'设计变更',role:'scheme',days:0},{key:'other',name:'其他',role:'manager',days:5}
];
const IS_RESP = [['factory','工厂'],['scheme','方案设计'],['detail','深化设计'],['measure','量尺'],['install','安装'],['store','自己店'],['customer','客户'],['logistics','物流 / 外人'],['beauty','外部美容'],['unknown','待定']];
const IS_HANDLE = [['replenish','补件补发'],['remake','重做'],['beauty','美容修复'],['replace','换货'],['adjust','现场调整'],['refund','折价减免'],['return','退货退款'],['other','其他']];
const IS_SOURCE = [['scheme','方案'],['detail','深化'],['production','生产'],['arrival','到货'],['install','安装'],['accept','验收'],['after_sale','售后']];
const IS_CAUSES = ['量尺错','方案漏项','方案画错','深化拆单错','深化漏项','工厂做错','工厂漏发','工厂延期','物流磕碰','安装失误','安装漏装','客户改单','材料/产品本身问题','其他'];
const IS_CAUSE_RESP = {'量尺错':'measure','方案漏项':'scheme','方案画错':'scheme','深化拆单错':'detail','深化漏项':'detail','工厂做错':'factory','工厂漏发':'factory','工厂延期':'factory','物流磕碰':'logistics','安装失误':'install','安装漏装':'install','材料/产品本身问题':'factory'};
let IS_TYPES = null;
let IS_CUR = null;
let IS_NEW_TYPE = null;
let IS_NEW_PHOTOS = [];   // [{data, name}] 压缩后的照片，提交时逐张上传
let IS_DRAFTS = [];
const IS_DRAFT_KEY = 'kf_issue_drafts_v31';

const isToday = () => new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
const isPid = () => (S.cache.proj && S.cache.proj.project.id) || (IS_CUR && IS_CUR.project_id) || 0;
const isFind = id => ((S.cache.proj && S.cache.proj.issues) || []).find(x=>x.id===id) || null;
const isStCls = st => st==='closed' ? 'ok' : (st==='review'||st==='pending') ? 'risk' : '';
const isMine = i => !!(S.me && i.assignee_id && S.me.id === i.assignee_id);
const isDueTag = i => { const d = i.due_at ? dt(i.due_at) : ''; if(!d) return ''; const late = d < isToday() && i.status !== 'closed';
  return `<span class="tag ${late?'risk':''}" ${late?'':'style="background:var(--line2);color:var(--mut)"'}>截止 ${esc(d)}${late?' · 逾期':''}</span>`; };
const isUserSel = (sel, roles) => {
  const us = S.cache.projUsers || [];
  const fit = roles ? us.filter(u => (u.roles || []).some(r => roles.includes(r))) : [];
  const selId = sel || (fit[0] && fit[0].id) || '';
  return '<select id="isAssignee"><option value=""> 按分类自动派 / 暂不派</option>' + us.map(u => `<option value="${u.id}" ${u.id === selId ? 'selected' : ''}>${esc(u.name)}（${esc(u.position || '')}）</option>`).join('') + '</select>';
};
const isHelperSel = (sel, roles) => {
  const us = S.cache.projUsers || [];
  const fit = roles ? us.filter(u => (u.roles || []).some(r => roles.includes(r))) : [];
  const selId = sel || (fit[0] && fit[0].id) || '';
  return '<select id="isHelper"><option value=""> 无协同</option>' + us.map(u => `<option value="${u.id}" ${u.id === selId ? 'selected' : ''}>${esc(u.name)}（${esc(u.position || '')}）</option>`).join('') + '</select>';
};
const isHelperRole = r => (r && !['butler','manager','owner','admin'].includes(r)) ? [r] : null;
const isNeed = (sel, msg) => { const el = $(sel); const v = el ? el.value.trim() : ''; if(!v){ toast(msg,'bad'); return null; } return v; };
const isTypes = () => {
  const wf = S.cache.proj && S.cache.proj.workflow;
  const raw = (wf && Array.isArray(wf.issueTypes) && wf.issueTypes.length) ? wf.issueTypes : IS_TYPES_FALLBACK;
  return raw.map(t => { const f = IS_TYPES_FALLBACK.find(x => x.name === t.name) || {}; return { key: t.key || f.key || t.name, name: t.name || t.key, role: t.role || f.role || '', days: (t.days != null ? t.days : (f.days || 5)) }; });
};
function isTypeName(t){ const x = IS_TYPES_FALLBACK.find(f=>f.key===t); if(x) return x.name; return (typeof IS_TYPE_CN !== 'undefined' && IS_TYPE_CN[t]) || t; }
function isRespName(r){ const x = IS_RESP.find(f=>f[0]===r); return x ? x[1] : (r||'未定责'); }
function isHandleName(r){ const x = IS_HANDLE.find(f=>f[0]===r); return x ? x[1] : (r||''); }
function isMoney(v){ return (v==null || v==='') ? '—' : ('¥' + Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2})); }
function isRespTag(i){ return i.resp_type ? `<span class="tag s2">${esc(isRespName(i.resp_type))}${i.resp_user_name?' · '+esc(i.resp_user_name):(i.resp_party?' · '+esc(i.resp_party):'')}</span>` : ''; }

/* 照片（attachments）只在详情里加载 */
async function isPhotos(id){ try { const d = await api('/issues/'+id); return d.issue.photos || []; } catch(e){ return []; } }
function isPhotoStrip(photos){
  if(!photos || !photos.length) return '';
  return `<div class="is-photos">${photos.map(p => `<a href="/api/file?key=${encodeURIComponent(p.key)}" target="_blank" rel="noopener"><img src="/api/file?key=${encodeURIComponent(p.key)}" alt="${esc(p.uploaded_name||'照片')}"></a>`).join('')}</div>`;
}

/* ---------- 列表 ---------- */
function issueListHtml(d){
  const p = d.project, list = d.issues || [];
  const canCreate = (hasPerm('project.edit') || hasPerm('issue.assign') || hasPerm('issue.handle')) && p.status === 'active';
  const drafts = IS_DRAFTS.filter(x => Number(x.pid) === Number(p.id)).length;
  const costLine = (d.issue_cost && (d.issue_cost.n || 0) > 0) ? `<div class="is-costline">本项目问题 ${d.issue_cost.n} 条 · 问题成本 ${isMoney(d.issue_cost.total)}</div>` : '';
  return `<div class="card"><h3 style="justify-content:space-between"><span>问题单 · ${list.length}</span>${canCreate?`<button class="sm pri" style="margin-left:auto" onclick="isAskCreate(${p.id})">📷 拍照报问题</button>`:''}</h3>
    ${drafts?`<div class="is-draftline">本机还有 ${drafts} 条没上传 · <button class="sm" onclick="isFlushDrafts()">立即上传</button></div>`:''}
    ${list.map(i => { const btns = isActions(i); return `<div class="tl-item" style="cursor:pointer" onclick="isOpen(${i.id})">
      <div class="th"><span class="tag acc">${esc(isTypeName(i.type))}</span><span class="tag ${isStCls(i.status)}">${IS_STATUS[i.status]||esc(i.status)}</span>${isDueTag(i)}${isRespTag(i)}${i.photo_count?`<span class="tag">${i.photo_count} 图</span>`:''}</div>
      <p class="tc">${esc(i.descr)}${(i.room||i.cabinet||i.part||i.qty)?` <span class="hint">${esc([i.room,i.cabinet||i.part].filter(Boolean).join(' / '))}${i.qty?' × '+esc(i.qty):''}</span>`:''}</p>
      ${i.cost_final!=null?`<div class="tn">费用 ${isMoney(i.cost_final)}${i.cost_settled?' · 已结清':''}${i.to_factory_account?' · 计入工厂对账':''}</div>`:''}
      <div class="tn" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span>责任人 ${esc(i.assignee_name||'待派单')}${i.assignee_position?` <span class="hint">${esc(i.assignee_position)}</span>`:''}</span> <span>协同 ${esc(i.helper_name||"—")}</span>
        <span class="is-acts" style="margin-left:auto" onclick="event.stopPropagation()">${btns}</span></div>
    </div>`; }).join('') || emptyBox('没有问题单，一切顺利')}
    ${costLine}
  </div>`;
}

/* 按钮收口：卡片上最多 2 个主操作按钮（当前状态最关键的一步 + 关闭；已关闭时是 金额 + 重开），
   其余次要操作（转派 / 定责 / 金额 / 催办 / 退回返工 / 生成补件单 / 安排后续）都收进「更多 ▾」下拉菜单 */
function isActionDefs(i){
  const st = i.status, mine = isMine(i), b = [];
  const add = (label, cls, fn, rank) => b.push({ label, cls: cls || '', fn, rank });
  const asg = hasPerm('issue.assign'), rev = hasPerm('issue.review'), cost = hasPerm('issue.cost'), cls = hasPerm('issue.close');
  if (st === 'closed') {
    if (cost) add('金额', '', `isAskCost(${i.id})`, 1);
    if (cls) add('重开', '', `isAskReopen(${i.id})`, 1);
    return b;
  }
  if (st === 'assigned' && mine) add('接单', 'pri', `isAccept(${i.id})`, 1);
  else if (st === 'working' && mine) add('提交复核', 'pri', `isAskSubmit(${i.id})`, 1);
  else if (st === 'review' && rev) add('复核', 'pri', `isAskReview(${i.id})`, 1);
  else if (asg) add(i.assignee_id ? '转派' : '派单', 'pri', `isAskAssign(${i.id})`, 1);
  if (cls) add('关闭', 'danger', `isAskClose(${i.id})`, 2);
  if (asg && !b.some(x => x.fn.indexOf('isAskAssign(') >= 0)) add(i.assignee_id ? '转派' : '派单', '', `isAskAssign(${i.id})`, 3);
  if (asg || rev) add('定责', '', `isAskJudge(${i.id})`, 3);
  if (cost) add('金额', '', `isAskCost(${i.id})`, 3);
  if (asg || i.created_by === S.me.id) add('催办', '', `isNudge(${i.id})`, 3);
  if ((i.resp_type === 'scheme' || i.resp_type === 'detail') && (asg || rev)) add('退回返工', '', `isAskRework(${i.id})`, 3);
  if (!i.part_id && i.resp_type !== 'scheme' && i.resp_type !== 'detail' && (hasPerm('issue.handle') || asg || hasPerm('project.edit'))) add('生成补件单', '', `isAskPart(${i.id})`, 3);
  if (hasPerm('project.edit') || hasPerm('project.close')) add('安排后续', '', `isAskFollow(${i.id})`, 3);
  return b;
}
function isActions(i){
  const list = isActionDefs(i), main = [];
  list.forEach(a => { if (a.rank <= 2 && main.length < 2) main.push(a); });
  const rest = list.filter(a => main.indexOf(a) < 0);
  const btn = a => `<button class="sm ${a.cls}" onclick="event.stopPropagation();${a.fn}">${esc(a.label)}</button>`;
  let h = main.map(btn).join('');
  if (rest.length) h += `<span class="is-more-wrap"><button class="sm is-more-btn" onclick="isMoreToggle(event,this)">更多 ▾</button><div class="is-more-menu" hidden>${rest.map(a => `<button type="button"${a.cls === 'danger' ? ' class="danger"' : ''} onclick="event.stopPropagation();isMoreClose();${a.fn}">${esc(a.label)}</button>`).join('')}</div></span>`;
  return h;
}
function isMoreToggle(e, btn){
  if (e) e.stopPropagation();
  const w = btn.closest('.is-more-wrap'), menu = w && w.querySelector('.is-more-menu'); if (!menu) return;
  const willOpen = menu.hasAttribute('hidden'); isMoreClose(); if (willOpen) menu.removeAttribute('hidden');
}
function isMoreClose(){ document.querySelectorAll('.is-more-menu').forEach(m => m.setAttribute('hidden', '')); }
document.addEventListener('click', () => isMoreClose());

/* ---------- 详情 ---------- */
async function isOpen(id){
  openModal('<p class="hint" style="padding:6px 2px">加载中…</p>');
  let d; try { d = await api('/issues/'+id); } catch(e){ $('#modal').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const i = d.issue, logs = d.logs || [], pid = i.project_id || isPid(); IS_CUR = i;
  const pj = S.cache.proj && S.cache.proj.project;
  // 旧记录里的「安排后续：8 / 2027-01-07」写的是用户 ID，能查到名字就换成姓名（新记录后端已直接写姓名）
  let isUsers = (S.cache.assignees && S.cache.assignees.length) ? S.cache.assignees : (S.cache.projUsers || []);
  if (!isUsers.length && logs.some(l => /^安排后续：\d+\s*\//.test(String(l.note || '')))) {
    try { isUsers = (await api('/assignees')).rows || []; S.cache.assignees = isUsers; } catch(e) {}
  }
  const logNote = l => {
    const t = String(l.note || ''), m = /^安排后续：(.*?)\s*\/\s*(.*)$/.exec(t);
    if (!m) return t;
    let w = m[1].trim();
    if (/^\d+$/.test(w)) { const uid = Number(w); w = uid ? ((isUsers.find(u => Number(u.id) === uid) || {}).name || ('员工#' + uid)) : ''; }
    return '安排后续：' + (w || '未指定') + (m[2] ? ' / ' + m[2] : '');
  };
  const log = l => `<div class="tl-item"><div class="th"><b>${IS_ACT[l.action]||esc(l.action)}</b><span>${dt(l.created_at)} · ${esc(l.actor_name||'')}</span>${l.to_status?`<span class="tag ${isStCls(l.to_status)}">${IS_STATUS[l.to_status]||esc(l.to_status)}</span>`:''}</div>${l.note?`<p class="tc">${esc(logNote(l))}</p>`:''}</div>`;
  const c = i.cost_final != null || i.cost_estimate != null || i.cost_note;
  const money = d.can_cost ? `<div class="kv" style="margin-top:10px">
      <div class="k"><label>预计费用</label><b>${isMoney(i.cost_estimate)}</b></div>
      <div class="k"><label>实际费用</label><b>${isMoney(i.cost_final)}</b></div>
      <div class="k"><label>谁出</label><b>${esc(i.cost_bearer ? isRespName(i.cost_bearer) : '—')}${i.cost_bearer_user_name?' · '+esc(i.cost_bearer_user_name):''}</b></div>
      <div class="k"><label>结算</label><b>${i.cost_settled?'已结清 '+esc(dt(i.cost_settled_at)):'未结清'}</b></div>
      <div class="k"><label>工厂对账</label><b>${i.to_factory_account?'计入':'不计入'}</b></div>
      <div class="k"><label>项目成本</label><b>${i.in_project_cost?'计入':'不计入'}</b></div>
      ${i.cost_note?`<div class="k"><label>费用备注</label><b>${esc(i.cost_note)}</b></div>`:''}
    </div>` : '';
  $('#modal').innerHTML = `<div class="mhead">
    <div style="display:flex;align-items:flex-start;gap:12px">
      <div style="flex:1;min-width:0"><h3>${esc(isTypeName(i.type))}${pj?` · ${esc(pj.name)}`:''}</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><span class="tag ${isStCls(i.status)}">${IS_STATUS[i.status]||esc(i.status)}</span>${isDueTag(i)}${isRespTag(i)}</div></div>
      <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="isBack(${pid})">✕</button>
    </div></div>
    <div class="card" style="margin-bottom:12px">
      <p style="margin:0;font-size:14px;line-height:1.65;white-space:pre-wrap;word-break:break-word">${esc(i.descr)}</p>
      ${(i.room||i.cabinet||i.part||i.qty)?`<p class="hint" style="margin:4px 0 0">${esc([i.room,i.cabinet||i.part].filter(Boolean).join(' / '))}${i.qty?' · 数量 '+esc(i.qty):''}</p>`:''}
      ${isPhotoStrip(i.photos)}
      <div class="kv" style="margin-top:12px">
        <div class="k"><label>责任人</label><b>${esc(i.assignee_name||'待派单')}${i.assignee_position?` <span class="hint">${esc(i.assignee_position)}</span>`:''}</b></div>
        <div class="k"><label>协同人</label><b>${esc(i.helper_name||'无')}</b></div>
        <div class="k"><label>提报人</label><b>${esc(i.created_name||'—')}</b></div>
        <div class="k"><label>提报时间</label><b>${dt(i.created_at)||'—'}</b></div>
        <div class="k"><label>截止日</label><b>${i.due_at?esc(dt(i.due_at)):'—'}</b></div>
        <div class="k"><label>发现环节</label><b>${esc((IS_SOURCE.find(x=>x[0]===i.source_stage)||[])[1] || '—')}</b></div>
        <div class="k"><label>处理方式</label><b>${esc(isHandleName(i.handle_mode)||'—')}</b></div>
        <div class="k"><label>原因</label><b>${esc(i.cause||'—')}</b></div>
        ${i.result?`<div class="k"><label>处理结果</label><b>${esc(i.result)}</b></div>`:''}
      </div>
      ${money}
      ${i.note?`<p class="hint" style="margin:10px 0 0;padding-top:10px;border-top:1px solid var(--line2)">备注：${esc(i.note)}</p>`:''}
      <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">${isActions(i)}<button class="sm ghost" onclick="isBack(${pid})">返回</button></div>
    </div>
    <div class="card"><h3>处理记录 · ${logs.length}</h3>${logs.map(log).join('')||emptyBox('还没有处理记录')}</div>`;
}
async function isBack(pid){ IS_CUR = null; await openProj(pid); projTab('issue'); }
async function isReloadCtx(pid){ const d = await api('/projects/'+pid); S.cache.proj = d; }

/* ---------- 提报（三步：拍照 / 点分类 / 写一句话；下面折叠「更多」） ---------- */
async function isAskCreate(pid){
  await projUsers();
  IS_TYPES = isTypes();
  IS_NEW_PHOTOS = [];
  IS_NEW_TYPE = IS_TYPES[0] ? IS_TYPES[0].key : 'other';
  const pj = S.cache.proj && S.cache.proj.project;
  const cid = pj ? pj.customer_id : null;
  window.__isCid = cid;
  openModal(`<div class="mhead"><h3>📷 拍照报问题</h3></div>
    <div class="is-step"><b>1 拍照（最多 6 张）</b>
      <input id="isPhotos" type="file" accept="image/*" capture="environment" multiple onchange="isPickPhotos()">
      <div id="isPhotoPrev" class="is-photos"></div></div>
    <div class="is-step"><b>2 点一个分类</b>
      <div class="is-types" id="isTypePills">${IS_TYPES.map(t=>`<button type="button" class="is-pill${t.key===IS_NEW_TYPE?' on':''}" data-k="${esc(t.key)}" onclick="isPickType('${esc(t.key)}')">${esc(t.name)}</button>`).join('')}</div></div>
    <div class="is-step"><b>3 写一句话 *</b>
      <textarea id="isDescr" rows="2" placeholder="例：主卧衣柜门板有一道划痕"></textarea></div>
    <details class="is-more"><summary>更多（可不填）</summary>
      <div class="row"><div><label>房间 / 空间</label><input id="isRoom" placeholder="主卧 / 厨房"></div><div><label>柜体 / 部位</label><input id="isCabinet" placeholder="主卧衣柜A / 门板"></div></div>
      <div class="row"><div><label>发现环节</label><select id="isSrc"><option value="">—</option>${IS_SOURCE.map(x=>`<option value="${x[0]}">${x[1]}</option>`).join('')}</select></div>
        <div><label>派给谁</label>${isUserSel(0, null)}</div></div>
      <div class="row"><div><label>协同人</label>${isHelperSel(0, null)}</div><div><label>截止日</label><input id="isDue" type="date"></div></div>
      <div class="row"><div><label>责任方（先定责可后补）</label><select id="isResp" onchange="isRespChange()"><option value="">待定</option>${IS_RESP.map(x=>`<option value="${x[0]}">${x[1]}</option>`).join('')}</select></div>
        <div><label>原因</label><input id="isCause" list="isCauseList" placeholder="快捷词或手写"><datalist id="isCauseList">${IS_CAUSES.map(x=>`<option value="${esc(x)}">`).join('')}</datalist></div></div>
      <div class="row"><div><label>处理方式</label><select id="isHandle"><option value="">—</option>${IS_HANDLE.map(x=>`<option value="${x[0]}">${x[1]}</option>`).join('')}</select></div>
        <div><label>责任方名称（工厂 / 师傅 / 客户）</label><input id="isParty"></div></div>
      ${hasPerm('issue.cost')?`<div class="row"><div><label>预计费用</label><input id="isCostEst" type="number" inputmode="decimal"></div><div><label>谁出</label><select id="isBearer"><option value="">同责任方</option>${IS_RESP.map(x=>`<option value="${x[0]}">${x[1]}</option>`).join('')}</select></div></div>`:''}
      <label>备注</label><input id="isNote" placeholder="处理结果要求、客户特殊说明">
    </details>
    <div style="margin-top:14px;display:flex;gap:8px"><button class="pri" id="isSubmitBtn" onclick="isCreateGo(${pid})">提交</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
function isPickType(k){ IS_NEW_TYPE = k; document.querySelectorAll('#isTypePills .is-pill').forEach(b => b.classList.toggle('on', b.getAttribute('data-k') === k)); }
async function isPickPhotos(){
  const inp = $('#isPhotos'); const fs = Array.from(inp.files || []).slice(0, 6 - IS_NEW_PHOTOS.length);
  for (const f of fs){ try { const data = await shrinkImg(f, 1400, 0.78); IS_NEW_PHOTOS.push({ data, name: f.name || 'photo.jpg' }); } catch(e){ toast(e.message,'bad'); } }
  try { inp.value = ''; } catch(e){}
  const box = $('#isPhotoPrev'); if(box) box.innerHTML = IS_NEW_PHOTOS.map(p=>`<img src="${p.data}" alt="">`).join('');
}
function isRespChange(){ const rt = $('#isResp') && $('#isResp').value; const cue = $('#isCause'); if(!cue || cue.value) return; const c = Object.keys(IS_CAUSE_RESP).find(k=>IS_CAUSE_RESP[k]===rt); if(c) cue.value = c; }
function isNewPayload(pid){
  const descr = ($('#isDescr') && $('#isDescr').value || '').trim();
  if(!descr){ toast('写一句话描述问题','bad'); return null; }
  if(!IS_NEW_TYPE){ toast('点一个分类','bad'); return null; }
  const val = id => { const e = $('#'+id); return e ? e.value.trim() : ''; };
  const b = { type: IS_NEW_TYPE, descr, room: val('isRoom')||null, cabinet: val('isCabinet')||null, source_stage: val('isSrc')||null, cause: val('isCause')||null,
    handle_mode: val('isHandle')||null, resp_type: val('isResp')||null, resp_party: val('isParty')||null,
    assignee_id: val('isAssignee') ? Number(val('isAssignee')) : 0, helper_id: val('isHelper') ? Number(val('isHelper')) : 0,
    due_at: val('isDue')||null, note: val('isNote')||null, photos: [] };
  if(hasPerm('issue.cost')){ const ce = val('isCostEst'); if(ce) b.cost_estimate = Number(ce); b.cost_bearer = val('isBearer')||null; }
  return b;
}
function isGenKey(){ return 'is' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function isLoadDrafts(){ try { IS_DRAFTS = JSON.parse(localStorage.getItem(IS_DRAFT_KEY) || '[]') || []; } catch(e){ IS_DRAFTS = []; } return IS_DRAFTS; }
function isSaveDrafts(){ try { localStorage.setItem(IS_DRAFT_KEY, JSON.stringify(IS_DRAFTS)); } catch(e){} }
function isQueueDraft(pid, payload){
  const cid = window.__isCid || null;
  IS_DRAFTS.push({ client_key: isGenKey(), pid: Number(pid), cid, payload, photos: IS_NEW_PHOTOS.slice(0, 6), at: Date.now() });
  isSaveDrafts();
}
async function isCreateGo(pid){
  const payload = isNewPayload(pid); if(!payload) return;
  const btn = $('#isSubmitBtn'); if(btn){ btn.disabled = true; btn.textContent = '提交中…'; }
  if(!navigator.onLine){
    payload.client_key = isGenKey();
    isQueueDraft(pid, payload);
    toast('没网，已先存到手机，有网自动上传','ok'); IS_NEW_PHOTOS = []; closeModal(); return;
  }
  try{
    for(const p of IS_NEW_PHOTOS){ const r = await api('/upload', {method:'POST', body: JSON.stringify({ data: p.data, cid: window.__isCid || null })}); if(r && r.key) payload.photos.push(r.key); }
    payload.client_key = isGenKey();
    try { await api('/projects/'+pid+'/issues', { method:'POST', body: JSON.stringify(payload) }); }
    catch(e){ if(/Failed to fetch|NetworkError|network/i.test(e.message||'')){ isQueueDraft(pid, payload); toast('网络断了，已先存到手机，有网自动上传','ok'); IS_NEW_PHOTOS = []; closeModal(); return; } throw e; }
    toast('问题单已提报','ok'); IS_NEW_PHOTOS = []; await isReloadCtx(pid); await openProj(pid); projTab('issue');
  }catch(e){ toast(e.message,'bad'); if(btn){ btn.disabled = false; btn.textContent = '提交'; } }
}
async function isFlushDrafts(){
  isLoadDrafts();
  if(!IS_DRAFTS.length){ toast('没有待上传的草稿'); return; }
  let ok = 0, fail = 0;
  const rest = [];
  for(const d of IS_DRAFTS){
    try{
      const payload = Object.assign({}, d.payload, { photos: [] });
      for(const p of (d.photos || [])){ const r = await api('/upload', {method:'POST', body: JSON.stringify({ data: p.data, cid: d.cid || null })}); if(r && r.key) payload.photos.push(r.key); }
      payload.client_key = d.client_key;
      await api('/projects/'+d.pid+'/issues', { method:'POST', body: JSON.stringify(payload) });
      ok++;
    }catch(e){ fail++; rest.push(d); }
  }
  IS_DRAFTS = rest; isSaveDrafts();
  toast(ok ? `已上传 ${ok} 条${fail?'，还有 '+fail+' 条没传上去':''}` : '暂时没传上去，稍后再试', ok ? 'ok' : 'bad');
  if(ok && S.cache.proj && S.cache.proj.project && $('#modal')) { const pid = S.cache.proj.project.id; await isReloadCtx(pid); await openProj(pid); projTab('issue'); }
}
isLoadDrafts();
window.addEventListener('online', ()=>{ if(IS_DRAFTS.length) isFlushDrafts(); });
window.addEventListener('load', ()=>{ if(IS_DRAFTS.length && navigator.onLine) isFlushDrafts(); });

/* ---------- 派单 ---------- */
async function isAskAssign(id){
  await projUsers();
  const cur = (IS_CUR && IS_CUR.id===id) ? IS_CUR : isFind(id), pid = isPid();
  openModal(`<div class="mhead"><h3>${cur && cur.assignee_id ? '转派' : '派单'}</h3></div>
    ${cur?'<p class="hint" style="margin:0 0 4px">'+esc(isTypeName(cur.type))+' · '+esc(cur.descr)+'</p>':''}
    <label>主责人 *</label>${isUserSel((cur && cur.assignee_id)||0, null)}
    <label>协同人（可选）</label>${isHelperSel((cur && cur.helper_id)||0, null)}
    <label>备注</label><input id="isNote" placeholder="请说明处理要求或转派原因">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isAssignGo(${id})">确认</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isAssignGo(id){
  const pid = isPid();
  try{ await api('/issues/'+id+'/assign', { method:'POST', body: JSON.stringify({ assignee_id: Number($('#isAssignee').value), helper_id: Number($('#isHelper') && $('#isHelper').value)||0, note: $('#isNote').value.trim() }) });
    toast('已派单','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}
async function isAccept(id){
  const pid = isPid();
  try{ await api('/issues/'+id+'/accept', { method:'POST' }); toast('已接单','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 定责 ---------- */
async function isAskJudge(id){
  let cur = IS_CUR && IS_CUR.id===id ? IS_CUR : isFind(id);
  if(cur && !cur.resp_type){ try{ cur = (await api('/issues/'+id)).issue; }catch(e){} }
  const pid = isPid();
  const rt = (cur && cur.resp_type) || '';
  openModal(`<div class="mhead"><h3>定责</h3></div>
    <p class="hint">定责在复核通过 / 关闭之前必须填完：责任方 + 原因。</p>
    <label>责任方 *</label><select id="jdResp" onchange="jdRespChange()"><option value="">请选择</option>${IS_RESP.map(x=>`<option value="${x[0]}" ${x[0]===rt?'selected':''}>${x[1]}</option>`).join('')}</select>
    <label>原因 *</label><input id="jdCause" list="jdCauseList" value="${cur && cur.cause ? esc(cur.cause) : ''}" placeholder="选一个或手写"><datalist id="jdCauseList">${IS_CAUSES.map(x=>`<option value="${esc(x)}">`).join('')}</datalist></label>
    <div class="row"><div><label>具体人（内部员工）</label>${isUserSel((cur && cur.resp_user_id)||0, null)}</div><div><label>外部方 / 客户姓名</label><input id="jdParty" value="${cur && cur.resp_party ? esc(cur.resp_party) : ''}"></div></div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isJudgeGo(${id})">保存定责</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
  if(cur && cur.resp_user_id){ const s = $('#isAssignee'); if(s && Array.from(s.options).some(o=>Number(o.value)===Number(cur.resp_user_id))) s.value = String(cur.resp_user_id); }
}
function jdRespChange(){ const rt = $('#jdResp') && $('#jdResp').value; const c = $('#jdCause'); if(!c || c.value) return; const x = Object.keys(IS_CAUSE_RESP).find(k=>IS_CAUSE_RESP[k]===rt); if(x) c.value = x; }
async function isJudgeGo(id){
  const rt = $('#jdResp').value; const cause = ($('#jdCause').value||'').trim();
  if(!rt){ toast('请选择责任方','bad'); return; } if(!cause){ toast('请填写原因','bad'); return; }
  const pid = isPid();
  try{ await api('/issues/'+id+'/judge', { method:'POST', body: JSON.stringify({ resp_type: rt, cause, resp_user_id: Number($('#isAssignee') && $('#isAssignee').value)||0, resp_party: ($('#jdParty').value||'').trim() }) });
    toast('已定责','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 金额 ---------- */
async function isAskCost(id){
  let cur = IS_CUR && IS_CUR.id===id ? IS_CUR : isFind(id);
  if(!cur || cur.cost_final === undefined){ try{ cur = (await api('/issues/'+id)).issue; }catch(e){} }
  const pid = isPid();
  openModal(`<div class="mhead"><h3>问题单金额</h3></div>
    <div class="row"><div><label>预计费用</label><input id="ctEst" type="number" inputmode="decimal" min="0" step="0.01" value="${cur && cur.cost_estimate!=null?esc(cur.cost_estimate):''}"></div>
      <div><label>实际费用</label><input id="ctFin" type="number" inputmode="decimal" min="0" step="0.01" value="${cur && cur.cost_final!=null?esc(cur.cost_final):''}"></div></div>
    <div class="row"><div><label>谁出（默认同责任方）</label><select id="ctBearer"><option value="">—</option>${IS_RESP.map(x=>`<option value="${x[0]}" ${cur && cur.cost_bearer===x[0]?'selected':''}>${x[1]}</option>`).join('')}</select></div>
      <div><label>费用备注</label><input id="ctNote" value="${cur && cur.cost_note ? esc(cur.cost_note) : ''}" placeholder="如 美容师傅 300，微信转"></div></div>
    <label style="display:flex;gap:16px;flex-wrap:wrap;margin-top:8px">
      <span><input type="checkbox" id="ctSettled" ${cur && cur.cost_settled?'checked':''}> 已结清</span>
      <span><input type="checkbox" id="ctFactory" ${cur && cur.to_factory_account?'checked':''}> 计入工厂对账</span>
      <span><input type="checkbox" id="ctProj" ${(!cur || cur.in_project_cost)?'checked':''}> 计入项目问题成本</span></label>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isCostGo(${id})">保存</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isCostGo(id){
  const val = s => { const e = $(s); return e && e.value !== '' ? Number(e.value) : null; };
  if([val('#ctEst'), val('#ctFin')].some(x => x != null && !(x >= 0))){ toast('金额不能小于 0，留空表示未录', 'bad'); return; }
  const pid = isPid();
  const body = { cost_estimate: val('#ctEst'), cost_final: val('#ctFin'), cost_bearer: $('#ctBearer').value || null, cost_note: ($('#ctNote').value||'').trim(),
    cost_settled: $('#ctSettled').checked ? 1 : 0, to_factory_account: $('#ctFactory').checked ? 1 : 0, in_project_cost: $('#ctProj').checked ? 1 : 0 };
  try{ await api('/issues/'+id+'/cost', { method:'POST', body: JSON.stringify(body) }); toast('金额已保存','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 补件单 / 催办 / 退回返工 ---------- */
async function isAskPart(id){
  const cur = (IS_CUR && IS_CUR.id===id) ? IS_CUR : isFind(id);
  const pid = isPid();
  openModal(`<div class="mhead"><h3>生成补件单</h3></div>
    <p class="hint">${esc(cur ? (cur.cabinet || cur.descr || '') : '')}</p>
    <div class="row"><div><label>补件名称 *</label><input id="ptName" value="${esc((cur && cur.cabinet) || '')}"></div><div><label>数量</label><input id="ptQty" type="number" value="1"></div></div>
    <div class="row"><div><label>工厂</label><input id="ptFactory" value="${cur && cur.resp_type==='factory' && cur.resp_party ? esc(cur.resp_party) : ''}"></div><div><label>预计到货</label><input id="ptExpected" type="date"></div></div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isPartGo(${id})">生成</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isPartGo(id){
  const pid = isPid();
  try{ const r = await api('/issues/'+id+'/part', { method:'POST', body: JSON.stringify({ name: ($('#ptName').value||'').trim(), qty: Number($('#ptQty').value)||1, factory: ($('#ptFactory').value||'').trim(), expected_at: $('#ptExpected').value||null }) });
    toast('已生成补件单 '+(r.code||''),'ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}
async function isNudge(id){
  const pid = isPid();
  try{ await api('/issues/'+id+'/nudge', { method:'POST' }); toast('已催办','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}
async function isAskRework(id){
  const pid = isPid();
  openModal(`<div class="mhead"><h3>退回设计师返工</h3></div>
    <p class="hint">会把原设计任务打回「退回修改」，并给责任设计师新开一条返工任务（5 天到期）。</p>
    <label>返工意见</label><textarea id="rwNote" placeholder="写明哪里错了、要怎么改"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isReworkGo(${id})">退回返工</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isReworkGo(id){
  const pid = isPid();
  try{ const r = await api('/issues/'+id+'/rework', { method:'POST', body: JSON.stringify({ note: ($('#rwNote').value||'').trim() }) });
    toast('已退回返工 '+(r.code||''),'ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 处理 / 提交复核 ---------- */
function isAskSubmit(id){
  const pid = isPid();
  openModal(`<div class="mhead"><h3>提交复核</h3></div><p class="hint">提交后由有复核权限的人确认。</p>
    <label>处理结果 / 说明 *</label><textarea id="isResult" placeholder="如：铰链已补装完成，客户已确认"></textarea>
    <div class="row"><div><label>处理方式</label><select id="isHandle2"><option value="">—</option>${IS_HANDLE.map(x=>`<option value="${x[0]}">${x[1]}</option>`).join('')}</select></div>
    ${hasPerm('issue.cost')?`<div><label>预计费用</label><input id="isCostEst2" type="number" inputmode="decimal" min="0" step="0.01"></div>`:''}</div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isSubmitGo(${id})">提交复核</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isSubmitGo(id){
  const r = isNeed('#isResult','请填写处理结果'); if(r===null) return;
  const pid = isPid();
  const body = { note: r, result: r, handle_mode: ($('#isHandle2') && $('#isHandle2').value) || null };
  if(hasPerm('issue.cost') && $('#isCostEst2') && $('#isCostEst2').value) body.cost_estimate = Number($('#isCostEst2').value);
  try{ await api('/issues/'+id+'/submit', { method:'POST', body: JSON.stringify(body) }); toast('已提交复核','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 复核（顺带定责；没定责不能通过） ---------- */
async function isAskReview(id){
  let cur = IS_CUR && IS_CUR.id===id ? IS_CUR : isFind(id);
  if(cur && cur.resp_type === undefined){ try{ cur = (await api('/issues/'+id)).issue; }catch(e){} }
  const pid = isPid();
  const rt = (cur && cur.resp_type) || '';
  openModal(`<div class="mhead"><h3>复核问题单</h3></div>
    <p class="hint">通过前必须定责（责任方 + 原因）。</p>
    <div class="row"><div><label>责任方 *</label><select id="jdResp"><option value="">请选择</option>${IS_RESP.map(x=>`<option value="${x[0]}" ${x[0]===rt?'selected':''}>${x[1]}</option>`).join('')}</select></div>
      <div><label>原因 *</label><input id="jdCause" list="jdCauseList" value="${cur && cur.cause ? esc(cur.cause) : ''}"><datalist id="jdCauseList">${IS_CAUSES.map(x=>`<option value="${esc(x)}">`).join('')}</datalist></div></div>
    <div class="row"><div><label>具体人（内部员工）</label>${isUserSel((cur && cur.resp_user_id)||0, null)}</div><div><label>外部方 / 客户姓名</label><input id="jdParty" value="${cur && cur.resp_party ? esc(cur.resp_party) : ''}"></div></div>
    <label>复核说明</label><textarea id="isNote" placeholder="可填：通过原因 / 退回原因"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap"><button class="pri" onclick="isReviewGo(${id},1)">通过并关闭</button><button onclick="isReviewGo(${id},0)">退回处理</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
  if(cur && cur.resp_user_id){ const s = $('#isAssignee'); if(s && Array.from(s.options).some(o=>Number(o.value)===Number(cur.resp_user_id))) s.value = String(cur.resp_user_id); }
}
async function isReviewGo(id, pass){
  const pid = isPid();
  const body = { pass: !!pass, note: ($('#isNote').value||'').trim(), resp_type: $('#jdResp').value || '', cause: ($('#jdCause').value||'').trim(),
    resp_user_id: Number($('#isAssignee') && $('#isAssignee').value)||0, resp_party: ($('#jdParty').value||'').trim() };
  try{ await api('/issues/'+id+'/review', { method:'POST', body: JSON.stringify(body) });
    toast(pass ? '复核通过，问题单已关闭' : '已退回处理','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 关闭 / 重开 ---------- */
async function isAskClose(id){
  let cur = IS_CUR && IS_CUR.id===id ? IS_CUR : isFind(id);
  if(cur && cur.resp_type === undefined){ try{ cur = (await api('/issues/'+id)).issue; }catch(e){} }
  const pid = isPid();
  const rt = (cur && cur.resp_type) || '';
  openModal(`<div class="mhead"><h3>关闭问题单</h3></div><p class="hint">关闭前必须定责（责任方 + 原因）；金额不卡结案，财务可后补。关闭后记录保留，必要时可重开。</p>
    <label>实际处理结果 *</label><textarea id="isResult" placeholder="如：补件已安装，客户验收无异议"></textarea>
    <div class="row"><div><label>责任方 *</label><select id="jdResp"><option value="">请选择</option>${IS_RESP.map(x=>`<option value="${x[0]}" ${x[0]===rt?'selected':''}>${x[1]}</option>`).join('')}</select></div>
      <div><label>原因 *</label><input id="jdCause" list="jdCauseList" value="${cur && cur.cause ? esc(cur.cause) : ''}"><datalist id="jdCauseList">${IS_CAUSES.map(x=>`<option value="${esc(x)}">`).join('')}</datalist></div></div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="isCloseGo(${id})">关闭</button><button class="ghost" onclick="isBack(${pid})">返回</button></div>`);
}
async function isCloseGo(id){
  const r = isNeed('#isResult','请填写实际处理结果'); if(r===null) return;
  const pid = isPid();
  try{ await api('/issues/'+id+'/close', { method:'POST', body: JSON.stringify({ result: r, resp_type: $('#jdResp').value||'', cause: ($('#jdCause').value||'').trim() }) }); toast('问题单已关闭','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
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
  try{ await api('/issues/'+id+'/reopen', { method:'POST', body: JSON.stringify({ reason: r }) }); toast('问题单已重开','ok'); await isReloadCtx(pid); await openProj(pid); projTab('issue'); }catch(e){ toast(e.message,'bad'); }
}

/* 遗留问题后续安排 */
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
    toast('已安排后续','ok'); closeModal(); if(S.cache.proj){ await isReloadCtx(S.cache.proj.project.id); await openProj(S.cache.proj.project.id); projTab('issue'); }
  }catch(e){ toast(e.message,'bad'); }
}

/* ================= 客户页「设计联动」 ================= */
const DZX = { cid: 0, loaded: false, prog: [], handoffs: [], tasks: [], addons: [], mfiles: [], versions: {} };
const DZX_TASK_ST = { todo:'待接单', accepted:'已接单', in_progress:'设计中', revision:'退回修改', confirm_pending:'待确认', confirmed:'已确认', done:'已完成' };
const DZX_METHOD = { store:'到店', wechat:'微信', phone:'电话', sign:'签字' };
const DZX_HK = { sale_to_scheme:'销售 → 方案', scheme_to_detail:'方案 → 深化', detail_to_factory:'深化 → 工厂' };
function dzxNum(x){ return Number(x)||0; }
function dzxIsTop(){ return !!(S.me && (S.me.role === 'admin' || S.me.role === 'owner' || String(S.me.username||'') === 'admin')); }
async function dzxLoad(cid, force){
  if(!force && DZX.cid === dzxNum(cid) && DZX.loaded) return;
  DZX.cid = dzxNum(cid); DZX.loaded = false;
  try{
    const res = await Promise.all([
      api('/customers/'+cid+'/design-progress').catch(()=>null),
      api('/design-handoffs?customer_id='+cid).catch(()=>({rows:[]})),
      api('/design-tasks?customer_id='+cid).catch(()=>({rows:[]})),
      api('/quote-addons?customer_id='+cid).catch(()=>({rows:[]})),
      api('/customers/'+cid+'/measure-files').catch(()=>({rows:[]}))
    ]);
    DZX.prog = (res[0] && res[0].steps) || []; DZX.handoffs = res[1].rows || []; DZX.tasks = res[2].rows || []; DZX.addons = res[3].rows || []; DZX.mfiles = res[4].rows || [];
    DZX.versions = {};
    for(const t of DZX.tasks){ try{ DZX.versions[t.id] = (await api('/design-tasks/'+t.id+'/versions')).rows || []; }catch(e){ DZX.versions[t.id] = []; } }
    DZX.loaded = true;
  }catch(e){ DZX.err = e.message; }
  const box = $('#dzxBox');
  if(box && S.cache.cust && dzxNum(S.cache.cust.id) === dzxNum(cid)) box.innerHTML = dzxHtml(S.cache.cust);
}
function dzxStepCls(s){ return s.status === 'done' ? 'd' : (s.status === 'doing' ? 'c' : (s.status === 'late' ? 'l' : '')); }
function dzxProgressHtml(){
  if(!DZX.prog || !DZX.prog.length) return '';
  return `<div style="overflow-x:auto;margin:8px 0 4px"><div class="dzp">${DZX.prog.map(s => {
    const who = s.owner ? (typeof s.owner === 'string' ? s.owner : (s.owner.name || '')) : '';
    const sub = s.overdue ? ('逾期 ' + (s.due_at||'')) : (s.status==='done' ? (s.due_at||'完成') : (s.days ? ('第 '+s.days+' 天' + (s.due_at?' / 到 '+s.due_at:'')) : '未开始'));
    return `<div class="dzp-i ${dzxStepCls(s)}"><i></i><b>${esc(s.name)}</b><span>${esc(who||'—')}</span><em>${esc(sub)}</em></div>`;
  }).join('')}</div></div>`;
}
function dzxVersionRow(t, v){
  const isFinal = Number(v.is_final) === 1;
  const kind = v.kind ? (' · ' + esc(v.kind)) : '';
  return `<div class="dzx-v"><a href="/api/file?key=${encodeURIComponent(v.file_key)}" target="_blank" rel="noopener">V${esc(v.version)}${isFinal?'（定稿）':''}</a><span class="hint">${esc(String(v.created_at||'').slice(0,10))}${kind}${v.note?' · '+esc(v.note):''}</span></div>`;
}
function dzxTaskCard(t, c){
  const st = String(t.status||'');
  const mine = S.me && dzxNum(t.designer_id) === dzxNum(S.me.id);
  const mgr = hasPerm('project.assign') || hasPerm('cust.edit') || dzxIsTop();
  const isOwnerSales = dzxNum(c.owner_id) === dzxNum(S.me.id);
  const label = t.kind === 'detail' ? '深化' : (t.kind === 'scheme' ? '方案' : '设计');
  const vs = DZX.versions[t.id] || [];
  const canUpload = mine || mgr;
  const btns = [];
  if(mine && st === 'todo') btns.push(`<button class="sm pri" onclick="dzxTaskAct(${t.id},'accept')">接收</button>`);
  if(mine && (st === 'accepted' || st === 'revision')) btns.push(`<button class="sm pri" onclick="dzxTaskAct(${t.id},'start')">开始设计</button>`);
  if(mine && st === 'in_progress') btns.push(`<button class="sm pri" onclick="dzxTaskAct(${t.id},'finalize')">提交定稿</button>`);
  if(st === 'confirm_pending'){
    if(isOwnerSales || mgr || (mine && t.kind === 'detail')) btns.push(`<button class="sm pri" onclick="dzxAskConfirm(${t.id})">客户已确认</button>`);
    if(isOwnerSales || mgr) btns.push(`<button class="sm" onclick="dzxAskRevision(${t.id})">退回修改</button>`);
  }
  if(st === 'confirmed' && t.kind === 'detail' && (hasPerm('project.edit') || hasPerm('project.create') || hasPerm('issue.handle') || mine)) btns.push(`<button class="sm pri" onclick="dzxAskToFactory(${t.id}, ${t.project_id||0})">抛工厂</button>`);
  if(st === 'confirmed' && t.kind === 'scheme' && (hasPerm('cust.assign_design') || dzxIsTop() || isOwnerSales)) btns.push(`<button class="sm pri" onclick="dzxAskHandoff(${c.id},'scheme_to_detail')">转深化</button>`);
  return `<div class="dzx-task"><div class="th"><b>${label}任务 · ${esc(t.title||'')}</b><span class="tag ${st==='done'||st==='confirmed'?'ok':(st==='revision'?'risk':'acc')}">${esc(DZX_TASK_ST[st]||st)}</span>
      <span class="hint">${esc(t.designer_name||'未指派')}${t.due_at?' · 截止 '+esc(dt(t.due_at)):''}${t.confirmed_at?' · 确认 '+esc(dt(t.confirmed_at))+(t.confirm_method?'（'+(DZX_METHOD[t.confirm_method]||esc(t.confirm_method))+'）':''):''}</span></div>
    ${vs.length?vs.map(v=>dzxVersionRow(t,v)).join(''):'<p class="hint" style="margin:4px 0">还没有版本</p>'}
    ${canUpload && (st === 'in_progress' || st === 'revision' || st === 'accepted')?`<div class="row" style="margin-top:6px"><div><label>上传新版本（${t.kind==='detail'?'拆单图 / 板材五金清单':'平面图 / 效果图 / 报价'})</label><input id="dzvFile${t.id}" type="file" accept=".pdf,.dwg,.dxf,.xlsx,.xls,.et,.csv,.docx,.doc,.wps,image/*"></div>
      ${t.kind==='detail'?`<div><label>文件类型</label><select id="dzvKind${t.id}"><option value="board_list">拆单图</option><option value="order_sheet">板材五金清单</option><option value="drawing">图纸</option></select></div>`:`<div><label>文件类型</label><select id="dzvKind${t.id}"><option value="plan">平面图</option><option value="render">效果图</option><option value="quote">报价单</option></select></div>`}
      <div><label>改了什么</label><input id="dzvNote${t.id}" placeholder="一句话"></div><div class="btncell"><button class="sm" onclick="dzxUploadVersion(${t.id}, ${c.id})">上传</button></div></div>`:''}
    ${btns.length?`<div class="ta" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${btns.join('')}</div>`:''}
  </div>`;
}
function dzxHtml(c){
  if(!DZX.loaded) return `<div class="hint" style="padding:6px 0">正在加载设计交接…</div>`;
  const canHandoff = hasPerm('cust.assign_design') || dzxIsTop();
  const myId = dzxNum(S.me && S.me.id);
  const hs = DZX.handoffs || [];
  const hkHtml = hs.map(h => {
    const ch = h.checklist || {};
    const cust = ch.customer || {};
    const toMe = dzxNum(h.to_user_id) === myId && h.status === 'pending';
    const files = (ch.measure_files || []);
    return `<div class="dzx-h"><div class="th"><b>${esc(DZX_HK[h.kind]||h.kind)}</b><span class="hint">${esc(h.code||'')} · ${esc(h.from_name||'')} → ${esc(h.to_name||'')} · ${esc(String(h.created_at||'').slice(0,16).replace('T',' '))}</span>
        <span class="tag ${h.status==='accepted'?'ok':(h.status==='rejected'?'risk':'acc')}">${h.status==='accepted'?'已收到':(h.status==='rejected'?'已退回':'待接收')}</span></div>
      ${ch.customer?`<p class="hint" style="margin:2px 0">客户要求：${esc([cust.community,cust.house_type,cust.area?cust.area+'㎡':'',cust.style,cust.budget?'预算 ¥'+Number(cust.budget).toLocaleString('zh-CN'):''].filter(Boolean).join(' · ')||'—')}${cust.note?' · '+esc(cust.note):''}</p>`:''}
      <p class="hint" style="margin:2px 0">量房包 ${files.length} 份${files.length?'：'+files.map(f=>`<a href="/api/file?key=${encodeURIComponent(f.key)}" target="_blank" rel="noopener">${esc(f.name||'文件')}</a>`).join('、'):''}${ch.final_version?` · 定稿 V${esc(ch.final_version.version)}`:''}${ch.quote_version?` · 报价 ${ch.quote_version.amount!=null?'¥'+Number(ch.quote_version.amount).toLocaleString('zh-CN'):'（无权看金额）'}`:''}${ch.addons_approved!=null?` · 已批增项 ¥${Number(ch.addons_approved).toLocaleString('zh-CN')}`:''}</p>
      ${h.note?`<p class="tc">${esc(h.note)}</p>`:''}${h.reject_note?`<p class="hint" style="color:var(--bad)">退回：${esc(h.reject_note)}</p>`:''}
      ${toMe?`<div class="ta" style="display:flex;gap:6px"><button class="sm pri" onclick="dzxDecide(${h.id},1, ${c.id})">收到</button><button class="sm" onclick="dzxAskReject(${h.id}, ${c.id})">退回缺资料</button></div>`:''}
    </div>`;
  }).join('') || '<p class="hint" style="margin:4px 0">还没有交接卡</p>';
  const tasks = (DZX.tasks || []);
  const schemeTasks = tasks.filter(t => t.kind === 'scheme' || !t.kind);
  const detailTasks = tasks.filter(t => t.kind === 'detail');
  const addons = DZX.addons || [];
  const canApp = dzxIsTop() || hasPerm('finance.approve');
  const addonsHtml = addons.map(a => `<div class="dzx-a"><div class="th"><b>${esc(a.title)}</b><span class="${a.amount<0?'tag risk':'tag ok'}">${a.amount==null?'金额隐藏':(a.amount<0?'减项 ¥'+Number(-a.amount).toLocaleString('zh-CN'):'增项 ¥'+Number(a.amount).toLocaleString('zh-CN'))}</span>
      <span class="tag ${a.status==='approved'?'ok':(a.status==='rejected'?'risk':'acc')}">${a.status==='approved'?'已批准':(a.status==='rejected'?'已驳回':'待审批')}</span><span class="hint">${esc(a.code||'')} · ${esc(a.requested_name||'')} · ${esc(String(a.requested_at||'').slice(0,10))}</span></div>
      ${a.reason?`<p class="hint" style="margin:2px 0">${esc(a.reason)}</p>`:''}${a.approve_note?`<p class="hint" style="margin:2px 0">审批：${esc(a.approved_name||'')} ${esc(a.approve_note)}</p>`:''}
      ${a.status==='pending' && canApp?`<div class="ta"><button class="sm pri" onclick="dzxApprove(${a.id}, 1, ${c.id})">批准</button><button class="sm" onclick="dzxApprove(${a.id}, 0, ${c.id})">驳回</button></div>`:''}</div>`).join('') || '<p class="hint" style="margin:4px 0">暂无增项</p>';
  const mf = DZX.mfiles || [];
  return `${dzxProgressHtml()}
    <div class="dzx-sec"><h4>量房包 · ${mf.length}</h4>
      ${mf.map(f=>`<div class="dzx-v"><a href="/api/file?key=${encodeURIComponent(f.key)}" target="_blank" rel="noopener">${esc(f.uploaded_name||'量房文件')}</a><span class="hint">${esc(String(f.created_at||'').slice(0,10))}${f.note?' · '+esc(f.note):''}</span></div>`).join('') || '<p class="hint" style="margin:4px 0">还没有量房包（尺迹 .zip / DXF / PDF / 照片，单个 ≤20MB）</p>'}
      <div class="row" style="margin-top:6px"><div><label>上传量房包</label><input id="dzFile" type="file" accept=".zip,.pdf,.dxf,.dwg,image/*"></div><div><label>备注</label><input id="dzFileNote" placeholder="可选"></div><div class="btncell"><button class="sm" onclick="dzxUploadMeasure(${c.id})">上传</button></div></div></div>
    <div class="dzx-sec"><h4>设计交接 · ${hs.length}</h4>
      ${canHandoff?`<div class="ta" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><button class="sm" onclick="dzxAskHandoff(${c.id},'sale_to_scheme')">销售 → 方案 交接</button><button class="sm" onclick="dzxAskHandoff(${c.id},'scheme_to_detail')">方案 → 深化 交接</button></div>`:''}
      ${hkHtml}</div>
    <div class="dzx-sec"><h4>方案版本 · ${schemeTasks.length}</h4>${schemeTasks.map(t=>dzxTaskCard(t,c)).join('') || '<p class="hint" style="margin:4px 0">还没有方案任务</p>'}</div>
    <div class="dzx-sec"><h4>深化版本 · ${detailTasks.length}</h4>${detailTasks.map(t=>dzxTaskCard(t,c)).join('') || '<p class="hint" style="margin:4px 0">还没有深化任务</p>'}</div>
    <div class="dzx-sec"><h4>增项 · ${addons.length}</h4>${addonsHtml}
      <div class="row" style="margin-top:6px"><div><label>增项项目</label><input id="qaTitle" placeholder="如 加阳台柜"></div><div><label>金额（负数=减项）</label><input id="qaAmt" type="number" inputmode="decimal"></div></div>
      <div class="row"><div><label>原因 / 来源</label><input id="qaReason" placeholder="客户加单 / 设计变更"></div><div class="btncell"><button class="sm" onclick="dzxAskAddon(${c.id})">申请增项</button></div></div></div>`;
}

function dzxStyle(){ if(document.getElementById('dzxStyle')) return; const st = document.createElement('style'); st.id = 'dzxStyle';
  st.textContent = `
.is-photos{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.is-photos img{width:68px;height:68px;object-fit:cover;border-radius:8px;border:1px solid var(--line)}
.is-step{margin-bottom:10px}.is-step>b{display:block;font-size:12.5px;color:var(--fg2);margin-bottom:5px}
.is-types{display:flex;flex-wrap:wrap;gap:6px}.is-pill{border:1px solid var(--line);background:var(--c-card);color:var(--fg);border-radius:999px;padding:5px 11px;font-size:12.5px;cursor:pointer}
.is-pill.on{background:#2563EB;border-color:#2563EB;color:#fff}
.is-more{margin-top:4px;border-top:1px solid var(--line2);padding-top:8px}.is-more summary{cursor:pointer;color:var(--fg2);font-size:13px}
.is-draftline{margin:0 0 8px;padding:7px 10px;border-radius:8px;background:#FEF3C7;color:#92400E;font-size:13px}
.is-costline{margin-top:10px;padding-top:8px;border-top:1px solid var(--line2);font-size:13px;color:var(--fg2)}
.dzp{display:flex;gap:0;min-width:max-content}.dzp-i{position:relative;min-width:78px;text-align:center;padding:0 4px;font-size:11px;color:var(--fg2)}
.dzp-i:before{content:"";position:absolute;top:7px;left:-50%;width:100%;height:2px;background:#E8EAEE}.dzp-i:first-child:before{display:none}
.dzp-i.d:before,.dzp-i.c:before{background:#2563EB}.dzp-i>i{position:relative;z-index:1;display:inline-block;width:14px;height:14px;border-radius:50%;border:2px solid #CBD5E1;background:#fff;box-sizing:border-box}
.dzp-i.d>i{background:#2563EB;border-color:#2563EB}.dzp-i.c>i{border-color:#2563EB}.dzp-i.l>i{border-color:#dc2626}
.dzp-i>b{display:block;font-size:12px;color:var(--fg);margin-top:3px;white-space:nowrap}.dzp-i.c>b{font-weight:700}.dzp-i>span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:78px;margin:0 auto}
.dzp-i>em{display:block;font-style:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:90px;margin:0 auto}.dzp-i.l>em{color:#dc2626}
.dzx-sec{border-top:1px solid var(--line2);margin-top:10px;padding-top:8px}.dzx-sec>h4{margin:0 0 4px;font-size:13px;color:var(--fg2);font-weight:600}
.dzx-task,.dzx-h,.dzx-a{padding:7px 0;border-bottom:1px solid var(--line2);font-size:13px}.dzx-task:last-child,.dzx-h:last-child,.dzx-a:last-child{border-bottom:0}
.dzx-task .th,.dzx-h .th,.dzx-a .th{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.dzx-v{display:flex;gap:8px;align-items:center;font-size:12.5px;padding:2px 0}.dzx-v a{color:#2563EB}
.is-acts{display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center;justify-content:flex-end}
.is-more-wrap{position:relative;display:inline-flex}
.is-more-btn{color:var(--fg2);background:var(--c-card)}
.is-more-menu{position:absolute;right:0;top:calc(100% + 4px);z-index:60;min-width:132px;background:var(--c-card);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.14);padding:4px;display:flex;flex-direction:column;gap:2px}
.is-more-menu[hidden]{display:none}
.is-more-menu button{display:block;width:100%;height:auto;min-height:32px;text-align:left;justify-content:flex-start;background:transparent;border:0;border-radius:7px;padding:6px 10px;font-size:13px;font-weight:500;color:var(--fg);cursor:pointer;white-space:nowrap;box-shadow:none}
.is-more-menu button:hover{background:var(--line2)}
.is-more-menu button.danger{color:var(--bad);background:transparent}
.is-more-menu button.danger:hover{background:var(--bad-soft)}
`;
  document.head.appendChild(st); }
dzxStyle();

/* 交接 */
async function dzxAskHandoff(cid, kind){
  let people = S.cache.assignees; if(!people || !people.length){ try{ people = (await api('/assignees')).rows || []; S.cache.assignees = people; }catch(e){ people = []; } }
  const want = kind === 'sale_to_scheme' ? ['scheme'] : (kind === 'scheme_to_detail' ? ['detail'] : null);
  const hit = u => !want || (u.roles || [u.role]).some(r => want.includes(r)) || String(u.position||'').includes(want[0] === 'scheme' ? '方案' : '深化');
  const list = people.filter(hit);
  openModal(`<div class="mhead"><h3>${esc(DZX_HK[kind]||'设计交接')}</h3></div>
    <p class="hint">指派即开始计时并提醒对方；对方可点「收到」或「退回缺资料」，不卡流程。</p>
    <label>交给谁 *</label><select id="dzTo">${(list.length?list:people).map(u=>`<option value="${u.id}">${esc(u.name)}${u.position?'（'+esc(u.position)+'）':''}</option>`).join('')}</select>
    <label>给对方的说明</label><textarea id="dzNote" placeholder="客户特别交代、要重点看的资料"></textarea>
    <div style="margin-top:14px;display:flex;gap:8px"><button class="pri" onclick="dzxCreateHandoff(${cid},'${kind}')">发起交接</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function dzxCreateHandoff(cid, kind){
  const to = Number($('#dzTo').value)||0; if(!to){ toast('请选择接手的负责人','bad'); return; }
  try{ const r = await api('/design-handoffs', { method:'POST', body: JSON.stringify({ customer_id: cid, kind, to_user_id: to, note: ($('#dzNote').value||'').trim() }) });
    toast('交接卡已创建'+(r.code?' '+r.code:''),'ok'); closeModal(); S.cache.cust = (await api('/customers/'+cid)).customer; await dzxLoad(cid, true); if(document.getElementById('cdPage')) custTab('overview');
  }catch(e){ toast(e.message,'bad'); }
}
async function dzxDecide(hid, accept, cid){
  try{ await api('/design-handoffs/'+hid+'/decision', { method:'POST', body: JSON.stringify({ accept: !!accept, note: accept ? '' : prompt('缺什么资料？') || '' }) });
    toast(accept ? '已确认收到' : '已退回','ok'); await dzxLoad(cid, true); }catch(e){ toast(e.message,'bad'); }
}
function dzxAskReject(hid, cid){
  const note = prompt('退回：缺什么资料？'); if(!note || !note.trim()) return;
  api('/design-handoffs/'+hid+'/decision', { method:'POST', body: JSON.stringify({ accept: false, note: note.trim() }) }).then(()=>{ toast('已退回','ok'); dzxLoad(cid, true); }).catch(e=>toast(e.message,'bad'));
}
/* 任务动作 */
async function dzxTaskAct(tid, act){
  const cid = DZX.cid;
  try{ await api('/design-tasks/'+tid+'/'+act, { method:'POST', body: JSON.stringify({}) }); toast(act==='finalize'?'已提交定稿，等确认':'已更新','ok'); await dzxLoad(cid, true); }catch(e){ toast(e.message,'bad'); }
}
function dzxAskConfirm(tid){
  const cid = DZX.cid;
  openModal(`<div class="mhead"><h3>客户已确认</h3></div>
    <p class="hint">由销售代点，记日期 + 方式；确认后该版本标记为定稿。</p>
    <div class="row"><div><label>确认日期</label><input id="cfDate" type="date" value="${isToday()}"></div><div><label>确认方式</label><select id="cfMethod"><option value="store">到店</option><option value="wechat">微信</option><option value="phone">电话</option><option value="sign">签字</option></select></div></div>
    <div style="margin-top:14px;display:flex;gap:8px"><button class="pri" onclick="dzxConfirmGo(${tid}, ${cid})">确认</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function dzxConfirmGo(tid, cid){
  try{ await api('/design-tasks/'+tid+'/confirm', { method:'POST', body: JSON.stringify({ date: $('#cfDate').value, method: $('#cfMethod').value }) });
    toast('已记录客户确认','ok'); closeModal(); await dzxLoad(cid, true); if(document.getElementById('cdPage')) custTab('overview');
  }catch(e){ toast(e.message,'bad'); }
}
function dzxAskRevision(tid){
  const cid = DZX.cid;
  openModal(`<div class="mhead"><h3>退回修改</h3></div>
    <label>修改意见 *</label><textarea id="dzRevNote" placeholder="客户的意见"></textarea>
    <div style="margin-top:14px;display:flex;gap:8px"><button class="pri" onclick="dzxRevisionGo(${tid}, ${cid})">退回</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function dzxRevisionGo(tid, cid){
  const note = ($('#dzRevNote').value||'').trim(); if(!note){ toast('请填写修改意见','bad'); return; }
  try{ await api('/design-tasks/'+tid+'/request-revision', { method:'POST', body: JSON.stringify({ note }) }); toast('已退回修改','ok'); closeModal(); await dzxLoad(cid, true); }catch(e){ toast(e.message,'bad'); }
}
async function dzxUploadVersion(tid, cid){
  const inp = $('#dzvFile'+tid); const f = inp && inp.files[0]; if(!f){ toast('请选择文件','bad'); return; }
  const ksel = $('#dzvKind'+tid); const note = ($('#dzvNote'+tid).value||'').trim();
  try{
    const fd = new FormData(); fd.append('file', f);
    const up = await api('/upload', { method:'POST', body: fd, headers: {'x-sid': S.sid||''} });
    await api('/design-tasks/'+tid+'/versions', { method:'POST', body: JSON.stringify({ file_key: up.key, note, kind: ksel ? ksel.value : null }) });
    toast('已上传新版本','ok'); await dzxLoad(cid, true);
  }catch(e){ toast(e.message,'bad'); }
}
async function dzxAskToFactory(tid, projectId){
  const cid = DZX.cid;
  openModal(`<div class="mhead"><h3>抛工厂下单</h3></div>
    <p class="hint">会生成一张工厂订单，并把这次深化任务的拆单图 / 板材五金清单带过去。</p>
    <div class="row"><div><label>工厂 *</label><input id="tfFactory" placeholder="工厂名"></div><div><label>类别</label><input id="tfCat" placeholder="柜体 / 门板 / 五金"></div></div>
    <div class="row"><div><label>预计到货</label><input id="tfExpected" type="date"></div><div><label>备注</label><input id="tfNote"></div></div>
    <div style="margin-top:14px;display:flex;gap:8px"><button class="pri" onclick="dzxToFactoryGo(${tid}, ${projectId})">抛工厂</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function dzxToFactoryGo(tid, projectId){
  const cid = DZX.cid;
  try{ const r = await api('/design-tasks/'+tid+'/to-factory', { method:'POST', body: JSON.stringify({ factory_name: ($('#tfFactory').value||'').trim(), category: ($('#tfCat').value||'').trim(), expected_at: $('#tfExpected').value||null, note: ($('#tfNote').value||'').trim(), project_id: projectId||0 }) });
    toast('已抛工厂 '+(r.code||''),'ok'); closeModal(); await dzxLoad(cid, true);
  }catch(e){ toast(e.message,'bad'); }
}
/* 增项 */
async function dzxAskAddon(cid){
  const title = ($('#qaTitle').value||'').trim(); const amt = Number($('#qaAmt').value);
  if(!title){ toast('请填写增项项目','bad'); return; }
  if(!amt){ toast('请填写金额（减项填负数）','bad'); return; }
  try{ await api('/quote-addons', { method:'POST', body: JSON.stringify({ customer_id: cid, title, amount: amt, reason: ($('#qaReason').value||'').trim() }) });
    toast('增项申请已提交，等店长审批','ok'); await dzxLoad(cid, true);
  }catch(e){ toast(e.message,'bad'); }
}
async function dzxApprove(aid, ok, cid){
  let note = ''; if(!ok){ note = prompt('驳回原因') || ''; if(!note.trim()) return; }
  try{ await api('/quote-addons/'+aid+'/approve', { method:'POST', body: JSON.stringify({ approve: !!ok, note: note.trim() }) }); toast(ok?'已批准':'已驳回','ok'); await dzxLoad(cid, true); }catch(e){ toast(e.message,'bad'); }
}
/* 量房包 */
async function dzxUploadMeasure(cid){
  const inp = $('#dzFile'); const f = inp && inp.files[0]; if(!f){ toast('请选择量房包文件','bad'); return; }
  if(f.size > 20*1024*1024){ toast('文件太大，量房包请控制在 20MB 以内','bad'); return; }
  try{
    const fd = new FormData(); fd.append('file', f); fd.append('cid', String(cid));
    const up = await api('/upload', { method:'POST', body: fd, headers: {'x-sid': S.sid||''} });
    await api('/customers/'+cid+'/measure-files', { method:'POST', body: JSON.stringify({ key: up.key, name: up.name || f.name, note: ($('#dzFileNote').value||'').trim() }) });
    toast('量房包已上传','ok'); await dzxLoad(cid, true);
  }catch(e){ toast(e.message,'bad'); }
}

/* 把设计联动接到客户页「精尺」区块后面（覆盖 app.js 的 jcSecHtml，保留原精尺表单） */
(function(){
  if(typeof jcSecHtml !== 'function' || window.__jcSecWrapped) return;
  window.__jcSecWrapped = 1;
  const orig = jcSecHtml;
  window.jcSecHtml = function(c){
    const cid = dzxNum(c && c.id);
    if(cid && (DZX.cid !== cid || !DZX.loaded)) setTimeout(()=>dzxLoad(cid), 20);
    return orig(c) + `<div class="card" id="dzxBox" style="margin-top:12px"><div class="hint" style="padding:4px 0">正在加载设计交接…</div></div>`;
  };
  jcSecHtml = window.jcSecHtml;
})();

window.issueListHtml = issueListHtml;
window.isOpen = isOpen;
window.isAskCreate = isAskCreate;
window.isFlushDrafts = isFlushDrafts;
window.dzxAskHandoff = dzxAskHandoff;
window.dzxLoad = dzxLoad;
