/* v2.19 设计师团队看板；v2.20.1 起从看板页挪到顶部「团队」页的「设计师团队」子视图，
   看板页只留一张紧凑的「设计师团队」摘要卡（kbDsgCard / kbDsgLoad / kbDsgPaint / goDesignTeam）。 */
function teamView(){
  try{ return localStorage.getItem('kf_teamview_' + ((S.me && S.me.id) || 0)) === 'design' ? 'design' : 'sales'; }
  catch(e){ return S.cache && S.cache.teamView === 'design' ? 'design' : 'sales'; }
}
function teamViewSetRaw(v){
  const val = v === 'design' ? 'design' : 'sales';
  if(S.cache) S.cache.teamView = val;
  try{ localStorage.setItem('kf_teamview_' + ((S.me && S.me.id) || 0), val); }catch(e){}
}
function teamViewSet(v){
  teamViewSetRaw(v);
  if(S.tab === 'list'){ render(); window.scrollTo(0, 0); }
  else { S.cache.autoDock = false; go('list'); }
}
/* 顶部「团队」页的子视图切换：销售团队（原客户列表）| 设计师团队（设计师看板） */
function teamSeg(){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return '';
  const cur = teamView();
  return '<div class="seg tm-vseg" role="group" aria-label="团队视图">' +
    '<button type="button" class="' + (cur !== 'design' ? 'pri' : '') + '" onclick="teamViewSet(\'sales\')">销售团队</button>' +
    '<button type="button" class="' + (cur === 'design' ? 'pri' : '') + '" onclick="teamViewSet(\'design\')">设计师团队</button></div>';
}
function dbState(){
  if(!S.cache.db) S.cache.db = { designer_id: '', q: '', stage: '', df: '' };
  return S.cache.db;
}
function dbPatch(patch){
  const st = dbState(); Object.keys(patch).forEach(k => { st[k] = patch[k]; });
  viewDesignBoard(document.getElementById('view'));
}
/* 旧的「设计师团队」入口（本地缓存 kf_kbview_<uid> = design）或旧 hash 链接 → 平滑跳到 团队 → 设计师团队 */
function kbHashDesign(){ return /^#(?:design(?:ers|-board|-team)?|team-design|team\/design)$/i.test(String(location.hash || '')); }
function kbLegacyDesignRoute(){
  const oldKey = 'kf_kbview_' + ((S.me && S.me.id) || 0);
  let legacy = false; try{ legacy = localStorage.getItem(oldKey) === 'design'; }catch(e){}
  const hash = kbHashDesign();
  if(!legacy && !hash) return false;
  try{ localStorage.removeItem(oldKey); }catch(e){}
  if(hash){ try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){} }
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return false;
  teamViewSetRaw('design');
  return true;
}
function kbHashRoute(){
  if(!kbHashDesign() || typeof hasPerm !== 'function' || !hasPerm('design.board')) return;
  try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){}
  teamViewSetRaw('design');
  if(S.tab === 'list'){ render(); window.scrollTo(0, 0); }
  else { S.cache.autoDock = false; go('list'); }
}
if(window.addEventListener) window.addEventListener('hashchange', () => { if(typeof kbHashRoute === 'function') kbHashRoute(); });

/* 看板里的「设计师团队」摘要卡（v2.20.1）：4+ 个阶段各自单数、超期标红；点卡片或阶段进团队页的设计师视图 */
function kbDsgLoad(){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return;
  api('/design/board').then(b => { S.cache.kbDsg = b; if(S.tab === 'home') kbDsgPaint(); }).catch(() => {});
}
function kbDsgInner(){
  const b = S.cache.kbDsg;
  if(!b) return '<h3><span>设计师团队</span><span class="kbds-sum">正在读取…</span></h3><div class="kbds-wait">' + (typeof loadingBox === 'function' ? loadingBox() : '') + '</div>';
  const stages = b.stages || [], tot = (b.selected && b.selected.totals) || {};
  const od = Number(tot.overdue_orders || 0);
  const blocks = stages.map(s => {
    const n = Number(s.count || 0), odc = Number(s.overdue || 0);
    const avg = s.avg_dwell_days == null ? '—' : s.avg_dwell_days;
    const tip = s.virtual ? '成交待下单 / 已下单' : (s.name || s.key);
    return '<button type="button" class="kbds-st' + (odc ? ' od' : '') + (n ? '' : ' z') + '" title="看设计师团队的「' + esc(s.name || s.key) + '」明细"' +
      ' onclick="event.stopPropagation();goDesignTeam(\'' + esc(s.key) + '\')">' +
      '<span class="kbds-h">' + esc(s.name || s.key) + '</span>' +
      '<b class="kbds-v cu">' + n + '<i>单</i></b>' +
      '<span class="kbds-m">' + (n ? '均停 ' + avg + ' 天' : '暂无在手') + '</span>' +
      '<span class="kbds-od' + (odc ? '' : ' zero') + '"' + (s.virtual ? ' title="' + tip + '"' : '') + '>' + (odc ? '超期 ' + odc + ' 单' : '无超期') + '</span>' +
      '</button>';
  }).join('');
  return '<h3><span>设计师团队</span><span class="kbds-sum">在手 <b>' + Number(tot.orders || 0) + '</b> 单 · ' +
    (od ? '<b class="bad">超期 ' + od + ' 单</b>' : '超期 0 单') + ' · 均停 ' + (tot.avg_dwell_days == null ? '—' : tot.avg_dwell_days) + ' 天</span>' +
    '<button type="button" class="sm ghost kbds-go" onclick="event.stopPropagation();goDesignTeam()">查看明细 →</button></h3>' +
    '<div class="kbds-grid">' + blocks + '</div>';
}
function kbDsgPaint(){
  const el = document.getElementById('kbDsg'); if(!el) return;
  el.innerHTML = kbDsgInner();
  if(typeof kfCount === 'function') kfCount(el);
}
function kbDsgCard(){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return '';
  return '<div class="card kb-dsg" id="kbDsg" onclick="goDesignTeam()">' + kbDsgInner() + '</div>';
}
function goDesignTeam(stage){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return;
  teamViewSetRaw('design');
  const st = dbState();
  st.stage = stage || ''; st.df = ''; st.q = '';
  if(S.tab === 'list'){ render(); window.scrollTo(0, 0); }
  else { S.cache.autoDock = false; go('list'); }
}

async function viewDesignBoard(v){
  if(!v) return;
  const st = dbState();
  const head = (typeof phead === 'function') ? phead('团队', null, teamSeg()) : '';
  v.innerHTML = head + '<div class="dbBox">' + loadingBox() + '</div>';
  const p = new URLSearchParams();
  if(st.designer_id) p.set('designer_id', st.designer_id);
  if(st.q) p.set('q', st.q);
  if(st.stage) p.set('stage', st.stage);
  let board, ppl;
  try{
    const qs = p.toString();
    const res = await Promise.all([api('/design/board' + (qs ? '?' + qs : '')), api('/design/designers')]);
    board = res[0]; ppl = res[1];
  }catch(e){
    if(S.tab !== 'list' || teamView() !== 'design') return;
    v.innerHTML = head + '<div class="err">设计师看板加载失败：' + esc(e.message) + '</div>';
    return;
  }
  if(S.tab !== 'list' || teamView() !== 'design') return;
  S.cache.dbData = board; S.cache.dbPpl = (ppl && ppl.rows) || board.designers || [];
  dbPaint(v);
}
function dbPaint(v){
  v = v || document.getElementById('view'); if(!v) return;
  const b = S.cache.dbData || { stages: [], designers: [], orders: [], selected: {} };
  const st = dbState();
  const ppl = S.cache.dbPpl || b.designers || [];
  const selId = st.designer_id || (b.selected && b.selected.id != null ? String(b.selected.id) : '');
  const df = st.df || '';
  let orders = b.orders || [];
  if(df === 'overdue') orders = orders.filter(o => o.overdue);
  if(df === 'soon') orders = orders.filter(o => o.deadline_state === 'soon' || o.overdue);
  const sel = b.selected || { totals: {} };
  const tot = sel.totals || {};
  const chips = '<button class="' + (!selId ? 'on' : '') + '" onclick="dbPatch({designer_id:\'\',q:\'\'})">全部设计师</button>' +
    ppl.map(d => '<button class="' + (String(d.id) === String(selId) ? 'on' : '') + '" onclick="dbPatch({designer_id:\'' + d.id + '\',q:\'\'})">' +
      esc(d.name) + ' <span>' + (d.open_n || 0) + '</span>' + (d.overdue_n ? '<span class="odn">超期 ' + d.overdue_n + '</span>' : '') +
      (d.active === false ? '<span class="hint"> 已离职</span>' : '') + '</button>').join('');
  const stageCard = s => {
    const od = Number(s.overdue || 0);
    const avg = s.avg_dwell_days == null ? '—' : s.avg_dwell_days;
    return '<div class="dc' + (st.stage === s.key ? ' on' : '') + '" onclick="dbPatch({stage:\'' + (st.stage === s.key ? '' : s.key) + '\'})">' +
      '<div class="dn">' + esc(s.name || s.key) + (s.virtual ? ' <span class="hint">成交待下单 / 已下单</span>' : '') + '</div>' +
      '<div class="dv cu">' + (s.count || 0) + '<span style="font-size:12px;font-weight:400"> 单</span></div>' +
      '<div class="dm">均停 ' + avg + ' 天 · 最长 ' + (s.max_dwell_days || 0) + ' 天' + (od ? '<br><b class="od">超期 ' + od + ' 单</b>' : '') + '</div></div>';
  };
  const stateTag = o => o.overdue ? '<span class="od-tag">已超期 ' + (o.overdue_days || '') + ' 天</span>'
    : o.deadline_state === 'soon' ? '<span class="od-soon">临近截止</span>'
    : o.deadline_state === 'unset' ? '<span class="hint">未设节点</span>' : '<span class="tag">正常</span>';
  const row = o => {
    const enter = String(o.stage_entered_at || '').slice(5, 10);
    return '<tr class="' + (o.overdue ? 'od-red' : '') + '" onclick="openCust(' + o.customer_id + ')">' +
      '<td data-l="客户"><b>' + esc(o.name) + '</b>' + (o.designer_name ? '<span class="hint"> · ' + esc(o.designer_name) + '</span>' : '') + '</td>' +
      '<td data-l="小区 / 项目">' + esc([o.community, o.project_name].filter(Boolean).join(' · ') || '—') + '</td>' +
      '<td data-l="当前阶段"><span class="tagn">' + esc(o.stage) + '</span></td>' +
      '<td data-l="进入本阶段">' + (enter ? (o.entered_estimated ? '约 ' : '') + enter : '—') + '</td>' +
      '<td data-l="已停留">' + (o.dwell_days || 0) + ' 天</td>' +
      '<td data-l="节点截止">' + (o.due_date ? esc(o.due_date) + (o.overdue ? ' <span class="od-tag">超期 ' + (o.overdue_days || '') + ' 天</span>' : '') : '<span class="hint">未设</span>') + '</td>' +
      '<td data-l="状态">' + stateTag(o) + (o.actual_stage === '成交' ? ' <button class="sm pri" onclick="event.stopPropagation();dbPlaceOrder(' + o.customer_id + ')">标记已下单</button>' : '') + '</td></tr>';
  };
  const dfChip = (k, label, n) => '<button class="tm-chip' + (df === k ? ' on' : '') + ((k === 'overdue' && n) ? ' bad' : '') + '" onclick="dbPatch({df:\'' + k + '\'})">' + label + ' <i>' + n + '</i></button>';
  const odN = (b.orders || []).filter(o => o.overdue).length;
  const soonN = (b.orders || []).filter(o => o.deadline_state === 'soon').length;
  const head = (typeof phead === 'function') ? phead('团队', null, teamSeg()) : '';
  v.innerHTML = head + '<div class="dbbar">' +
    '<label class="dbsearch"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
    '<input id="dbQ" placeholder="搜设计师 / 客户 / 小区" value="' + esc(st.q || '') + '" onkeydown="if(event.key===\'Enter\')dbSearch()"></label>' +
    '<button class="sm" onclick="dbSearch()">搜索</button>' + (st.q ? '<button class="sm ghost" onclick="dbPatch({q:\'\'})">清除</button>' : '') + '</div>' +
    '<div class="card"><div class="dbd">' + chips + '</div>' +
    '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:baseline;margin:4px 0 10px"><b>' + esc(sel.name || '全部设计师') + '</b>' +
    (sel.role_label ? '<span class="hint">' + esc(sel.role_label) + '</span>' : '') +
    '<span class="hint">在手 ' + (tot.orders || 0) + ' 单 · 超期 ' + (tot.overdue_orders || 0) + ' 单 · 均停 ' + (tot.avg_dwell_days == null ? '—' : tot.avg_dwell_days) + ' 天</span></div>' +
    '<div class="dbstg">' + (b.stages || []).map(stageCard).join('') + '</div>' +
    '<div class="tm-bar"><div id="dbChips" class="tm-chips">' + dfChip('', '全部', (b.orders || []).length) + dfChip('soon', '临近截止', soonN) + dfChip('overdue', '已超期', odN) + '</div>' +
    '<span class="tm-sum"><b>' + orders.length + '</b> 单' + (st.stage ? ' · 阶段「' + esc(st.stage) + '」' : '') + '</span></div>' +
    '<table class="mob dbtb"><thead><tr><th>客户</th><th>小区 / 项目</th><th>当前阶段</th><th>进入本阶段</th><th>已停留</th><th>节点截止</th><th>状态 / 操作</th></tr></thead><tbody>' +
    (orders.length ? orders.map(row).join('') : '<tr><td colspan="7">' + (window.emptyBox ? emptyBox('没有符合条件的订单') : '<span class="hint">没有符合条件的订单</span>') + '</td></tr>') +
    '</tbody></table></div>';
}
function dbSearch(){
  const el = document.getElementById('dbQ');
  dbPatch({ q: el ? el.value.trim() : '', stage: '', df: '' });
}
async function dbPlaceOrder(cid){
  try{
    await api('/customers/' + cid + '/place-order', { method: 'POST', body: JSON.stringify({}) });
    if(window.toast) toast('已标记下单', 'ok');
    S.dash = null; S.cache.dbBase = null; S.cache.kbDsg = null;
    viewDesignBoard(document.getElementById('view'));
  }catch(e){ if(window.toast) toast(e.message, 'bad'); }
}
