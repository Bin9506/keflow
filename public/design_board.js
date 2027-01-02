/* v2.20.2：顶部「团队」页合并为一页（销售 + 设计师人头卡片排在一起，统一一张表筛选），不再有「销售团队 | 设计师团队」页面级切换。
   这里只保留看板首页的「设计师团队」摘要卡（kbDsgCard / kbDsgLoad / kbDsgPaint / goDesignTeam），
   以及旧版「设计师团队」入口（localStorage.kf_kbview_<uid>='design'、#design / #designers 等 hash）的平滑兼容：
   一律跳到统一「团队」页并带上「设计师」角色筛选。 */
function kbHashDesign(){ return /^#(?:design(?:ers|-board|-team)?|team-design|team\/design)$/i.test(String(location.hash || '')); }
function kbLegacyDesignSet(){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return false;
  const f = S.cache.listFilter || (S.cache.listFilter = {});
  f.role = 'design'; delete f.dsg; delete f.owner;
  S.cache.listFilterName = '';
  return true;
}
function kbLegacyDesignRoute(){
  const uid = (S.me && S.me.id) || 0;
  const oldKey = 'kf_kbview_' + uid, oldKey2 = 'kf_teamview_' + uid;
  let legacy = false; try{ legacy = localStorage.getItem(oldKey) === 'design' || localStorage.getItem(oldKey2) === 'design'; }catch(e){}
  const hash = kbHashDesign();
  if(!legacy && !hash) return false;
  try{ localStorage.removeItem(oldKey); localStorage.removeItem(oldKey2); }catch(e){}
  if(hash){ try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){} }
  return kbLegacyDesignSet();
}
function kbHashRoute(){
  if(!kbHashDesign()) return;
  try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){}
  if(!kbLegacyDesignSet()) return;
  if(S.tab === 'list'){ render(); window.scrollTo(0, 0); }
  else { S.cache.autoDock = false; go('list'); }
}
if(window.addEventListener) window.addEventListener('hashchange', () => { if(typeof kbHashRoute === 'function') kbHashRoute(); });

/* 统一「团队」页需要的设计师数据（/design/board 一次取全：designers 人头卡片数字 + orders 各客户的停留天数 / 节点截止） */
function teamDsgFetch(){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return Promise.resolve(null);
  return api('/design/board').then(b => { S.cache.teamDsg = b; return b; }).catch(() => null);
}
function teamDsgIds(){
  const b = S.cache.teamDsg;
  return new Set(((b && b.designers) || []).map(d => String(d.id)));
}

/* 看板里的「设计师团队」摘要卡（v2.20.1）：各阶段单数、超期标红；点卡片或阶段进团队页的「设计师」筛选 */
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
/* 看板摘要卡 → 统一「团队」页，自动带上「设计师」角色筛选；点某个阶段块时同时带上阶段筛选（「下单」块 = 成交待下单 + 已下单） */
function goDesignTeam(stage){
  if(typeof hasPerm !== 'function' || !hasPerm('design.board')) return;
  const f = S.cache.listFilter = {};
  f.role = 'design';
  if(stage) f.stage = String(stage) === '下单' ? '成交,下单' : String(stage);
  S.cache.listFilterName = '';
  if(S.tab === 'list'){ render(); window.scrollTo(0, 0); }
  else { S.cache.autoDock = false; go('list'); }
}
