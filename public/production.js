/* 生产模块（订单详情页独立组件）：工厂订单 / 到货 / 缺件补件
 * 只依赖页面全局函数：hasPerm / openModal / closeModal / toast / esc / dt / api
 * 用法：在订单详情页需要展示的位置插入 window.renderProductionSection(project) 的返回值。
 */
const PROD_OS = { pending:'待下单', ordered:'已下单', producing:'生产中', shipped:'已发货', partial:'部分到货', arrived:'已到货', exception:'异常', done:'已完成' };
const PROD_OC = { pending:'', ordered:'acc', producing:'s4', shipped:'s1', partial:'s2', arrived:'ok', exception:'risk', done:'ok' };
const PROD_PS = { requested:'待下单', ordered:'已下单', arrived:'已到货', installed:'已安装', cancelled:'已取消' };
const PROD_PC = { requested:'s2', ordered:'acc', arrived:'s1', installed:'ok', cancelled:'' };
const PROD_NEXT = { pending:'ordered', ordered:'producing', producing:'shipped', partial:'done', arrived:'done' };

let PROD_PID = 0;          // 当前项目 id（操作后局部刷新用）
let PROD_ORDERS = [];      // 最近一次加载的订单，供编辑弹窗取值
let PROD_PARTS = [];       // 最近一次加载的补件
let PROD_BACKUP = null;    // 打开二级弹窗前备份的项目详情 HTML（避免覆盖订单详情）

const prodCanEdit = () => hasPerm('project.edit') || hasPerm('project.create');
const prodCanPart = () => hasPerm('issue.handle') || hasPerm('project.edit');
const prodToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const prodEmpty = (t) => `<div class="empty"><p>${esc(t)}</p></div>`;

/* 打开二级弹窗：若当前在项目详情弹窗内，先备份内容，操作完成后恢复 */
function prodOpenModal(html){
  const mask = document.getElementById('mask');
  if (mask && mask.classList.contains('on') && !PROD_BACKUP) {
    const box = document.getElementById('modal');
    if (box) PROD_BACKUP = box.innerHTML;
  }
  openModal(html);
}
function prodBack(){
  if (PROD_BACKUP) { const h = PROD_BACKUP; PROD_BACKUP = null; openModal(h); prodLoad(PROD_PID); }
  else { closeModal(); prodLoad(PROD_PID); }
}
/* Esc 关闭二级弹窗时也恢复项目详情（捕获阶段先于页面全局 Esc 处理） */
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && PROD_BACKUP) { e.stopImmediatePropagation(); prodBack(); }
}, true);

/* ---------- 入口：两块卡片 ---------- */
function renderProductionSection(project){
  const pid = Number(project && project.id) || 0;
  PROD_PID = pid;
  setTimeout(() => prodLoad(pid), 30);
  return `<div class="card" style="margin-bottom:12px" id="prodOrdersCard"><h3>工厂订单</h3><div class="loading"><i></i>加载中…</div></div>
    <div class="card" style="margin-bottom:12px" id="prodPartsCard"><h3>缺件 / 补件</h3><div class="loading"><i></i>加载中…</div></div>`;
}

async function prodLoad(pid, tries = 0){
  pid = pid || PROD_PID;
  if (!pid) return;
  PROD_PID = pid;
  const oc = document.getElementById('prodOrdersCard'), pc = document.getElementById('prodPartsCard');
  if (!oc || !pc) { if (tries < 20) setTimeout(() => prodLoad(pid, tries + 1), 100); return; }
  let orders = [], parts = [];
  try {
    const [o, pt] = await Promise.all([api('/production/orders?project_id=' + pid), api('/production/parts?project_id=' + pid)]);
    orders = o.rows || []; parts = pt.rows || [];
  } catch (e) {
    if (document.getElementById('prodOrdersCard') === oc) oc.innerHTML = `<h3>工厂订单</h3><div class="err">${esc(e.message)}</div>`;
    if (document.getElementById('prodPartsCard') === pc) pc.innerHTML = `<h3>缺件 / 补件</h3><div class="err">${esc(e.message)}</div>`;
    return;
  }
  PROD_ORDERS = orders; PROD_PARTS = parts;
  const nOc = document.getElementById('prodOrdersCard'), nPc = document.getElementById('prodPartsCard');
  if (nOc) nOc.outerHTML = prodOrdersCard(pid, orders);
  if (nPc) nPc.outerHTML = prodPartsCard(pid, parts);
}

/* ---------- 工厂订单 ---------- */
function prodOrdersCard(pid, rows){
  const canEdit = prodCanEdit();
  return `<div class="card" style="margin-bottom:12px" id="prodOrdersCard">
    <h3 style="justify-content:space-between"><span>工厂订单 · ${rows.length}</span>${canEdit ? `<button class="sm pri" style="margin-left:auto" onclick="prodOpenOrderModal(${pid})">＋ 新增订单</button>` : ''}</h3>
    ${rows.length ? `<table class="mob"><thead><tr><th>编号</th><th>工厂</th><th>类别</th><th>下单</th><th>预计到货</th><th>实际到货</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((o) => prodOrderRow(o)).join('')}</tbody></table>` : prodEmpty('还没有工厂订单')}
  </div>`;
}
function prodOrderRow(o){
  const st = o.status, acts = [];
  if (PROD_NEXT[st] && prodCanEdit()) acts.push(`<button class="sm ${st === 'partial' || st === 'arrived' ? 'pri' : ''}" onclick="prodOrderAdvance(${o.id},'${PROD_NEXT[st]}')">${st === 'partial' || st === 'arrived' ? '完成订单' : '推进'}</button>`);
  if (st === 'shipped' || st === 'partial') acts.push(`<button class="sm" onclick="prodOrderArrive(${o.id})">登记到货</button>`);
  if ((st === 'pending' || st === 'ordered') && prodCanEdit()) acts.push(`<button class="sm danger" onclick="prodOrderCancel(${o.id})">取消</button>`);
  const actual = o.arrived_at ? dt(o.arrived_at) : (Number(o.received_qty) ? `${o.received_qty}${o.expected_qty ? '/' + o.expected_qty : ''}` : '—');
  const late = o.expected_at && dt(o.expected_at) < prodToday() && st !== 'arrived' && st !== 'done';
  return `<tr>
    <td class="t" data-l="编号"><b>${esc(o.code)}</b>${o.note ? `<span class="sub">${esc(o.note)}</span>` : ''}</td>
    <td class="hm" data-l="工厂">${esc(o.factory_name || '—')}</td>
    <td class="hm" data-l="类别">${esc(o.category || '—')}</td>
    <td class="hm" data-l="下单">${esc(dt(o.order_date) || '—')}</td>
    <td class="hm" data-l="预计到货">${esc(dt(o.expected_at) || '—')}${late ? ' <span class="tag risk">逾期</span>' : ''}</td>
    <td class="hm" data-l="实际到货">${esc(actual)}</td>
    <td class="hm" data-l="状态"><span class="tag ${PROD_OC[st] || ''}">${PROD_OS[st] || esc(st)}</span></td>
    <td data-l="操作" style="white-space:nowrap"><span style="display:inline-flex;gap:6px;flex-wrap:wrap">${acts.join('')}</span></td>
  </tr>`;
}

async function prodOpenOrderModal(projectId, orderId){
  let o = {};
  if (orderId) {
    o = PROD_ORDERS.find((x) => x.id === orderId) || {};
    if (!o.id) { try { o = (await api('/production/orders/' + orderId)).order || {}; } catch (e) { toast(e.message, 'bad'); return; } }
  }
  prodOpenModal(`<div class="mhead"><h3>${orderId ? '编辑' : '新增'}工厂订单</h3></div>
    <label>工厂名称 *</label><input id="poFactory" value="${esc(o.factory_name || '')}" placeholder="如：欧派 / 志邦">
    <div class="row"><div><label>类别</label><input id="poCategory" value="${esc(o.category || '')}" placeholder="如：柜体 / 门板 / 五金"></div>
      <div><label>下单日期</label><input id="poDate" type="date" value="${esc(o.order_date ? dt(o.order_date) : '')}"></div></div>
    <div class="row"><div><label>预计到货</label><input id="poExpected" type="date" value="${esc(o.expected_at ? dt(o.expected_at) : '')}"></div>
      <div><label>订单负责人</label><input id="poOwner" type="number" min="1" value="${esc(o.owner_id || '')}" placeholder="留空=自己"></div></div>
    <label>备注</label><textarea id="poNote" placeholder="如：分两批到货，第一批柜体">${esc(o.note || '')}</textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="prodSaveOrder(${projectId},${orderId || 0})">保存</button><button class="ghost" onclick="prodBack()">返回</button></div>`);
}
async function prodSaveOrder(projectId, id){
  const payload = {
    factory_name: $('#poFactory').value.trim(), category: $('#poCategory').value.trim(),
    order_date: $('#poDate').value || null, expected_at: $('#poExpected').value || null,
    owner_id: Number($('#poOwner').value) || 0, note: $('#poNote').value.trim(),
  };
  if (!payload.factory_name) { toast('请填写工厂名称', 'bad'); return; }
  try {
    if (id) await api('/production/orders/' + id, { method: 'PATCH', body: JSON.stringify(payload) });
    else await api('/production/orders', { method: 'POST', body: JSON.stringify({ ...payload, project_id: projectId }) });
    toast(id ? '订单已保存' : '订单已创建', 'ok');
    if (PROD_BACKUP) { const h = PROD_BACKUP; PROD_BACKUP = null; openModal(h); }
    else closeModal();
    prodLoad(projectId);
  } catch (e) { toast(e.message, 'bad'); }
}
async function prodOrderAdvance(id, to){
  const label = to === 'done' ? '完成订单' : `推进到「${PROD_OS[to] || to}」`;
  if (!confirm('确定' + label + '？')) return;
  try { await api('/production/orders/' + id, { method: 'PATCH', body: JSON.stringify({ status: to }) }); toast('已' + label, 'ok'); prodLoad(PROD_PID); }
  catch (e) { toast(e.message, 'bad'); }
}
function prodOrderArrive(id){
  prodOpenModal(`<div class="mhead"><h3>登记到货</h3></div>
    <div class="row"><div><label>本次到货数量 *</label><input id="paQty" type="number" min="1" value="1"></div>
      <div><label>订单预期数量</label><input id="paExpected" type="number" min="1" placeholder="留空沿用上次"></div></div>
    <label>到货日期</label><input id="paAt" type="date" value="${prodToday()}">
    <label>备注</label><input id="paNote" placeholder="如：第一批柜体已到">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="prodArriveGo(${id})">登记</button><button class="ghost" onclick="prodBack()">返回</button></div>`);
}
async function prodArriveGo(id){
  const qty = Number($('#paQty').value), expected = Number($('#paExpected').value) || 0;
  if (!qty || qty <= 0) { toast('请填写本次到货数量', 'bad'); return; }
  try {
    const r = await api('/production/orders/' + id + '/arrivals', { method: 'POST', body: JSON.stringify({
      qty, expected_qty: expected || undefined, arrived_at: $('#paAt').value || undefined, note: $('#paNote').value.trim(),
    }) });
    toast(r.status === 'arrived' ? '已全部到货' : '已登记，订单转为部分到货', 'ok');
    prodBack();
  } catch (e) { toast(e.message, 'bad'); }
}
function prodOrderCancel(id){
  prodOpenModal(`<div class="mhead"><h3>取消工厂订单</h3></div><p class="hint">仅「待下单 / 已下单」订单可取消，取消后状态记为异常。</p>
    <label>取消原因 *</label><textarea id="pcReason" placeholder="如：客户改方案，暂时不下单"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="prodCancelGo(${id})">确认取消</button><button class="ghost" onclick="prodBack()">返回</button></div>`);
}
async function prodCancelGo(id){
  const reason = $('#pcReason').value.trim();
  if (!reason) { toast('请填写取消原因', 'bad'); return; }
  try { await api('/production/orders/' + id, { method: 'PATCH', body: JSON.stringify({ status: 'exception', note: reason }) }); toast('订单已取消', 'ok'); prodBack(); }
  catch (e) { toast(e.message, 'bad'); }
}

/* ---------- 缺件 / 补件 ---------- */
function prodPartsCard(pid, rows){
  const canPart = prodCanPart();
  return `<div class="card" style="margin-bottom:12px" id="prodPartsCard">
    <h3 style="justify-content:space-between"><span>缺件 / 补件 · ${rows.length}</span>${canPart ? `<button class="sm pri" style="margin-left:auto" onclick="prodOpenPartModal(${pid})">＋ 登记缺件</button>` : ''}</h3>
    ${rows.length ? `<table class="mob"><thead><tr><th>编号</th><th>名称</th><th>数量</th><th>原因</th><th>状态</th><th>操作</th></tr></thead><tbody>${rows.map((pt) => prodPartRow(pt)).join('')}</tbody></table>` : prodEmpty('没有缺件 / 补件记录')}
  </div>`;
}
function prodPartRow(pt){
  const acts = [];
  if (prodCanPart()) {
    if (pt.status === 'requested') acts.push(`<button class="sm pri" onclick="prodPartAction(${pt.id},'order')">下单</button>`);
    if (pt.status === 'ordered') acts.push(`<button class="sm pri" onclick="prodPartAction(${pt.id},'arrive')">到货</button>`);
    if (pt.status === 'arrived') acts.push(`<button class="sm pri" onclick="prodPartAction(${pt.id},'install')">安装</button>`);
    if (pt.status === 'requested' || pt.status === 'ordered') acts.push(`<button class="sm" onclick="prodPartEdit(${pt.id})">编辑</button><button class="sm danger" onclick="prodPartAction(${pt.id},'cancel')">取消</button>`);
  }
  return `<tr>
    <td class="t" data-l="编号"><b>${esc(pt.code || ('#' + pt.id))}</b><span class="sub">${esc(pt.name)}</span></td>
    <td class="hm" data-l="名称">${esc(pt.name)}</td>
    <td class="hm" data-l="数量">${esc(pt.qty)}</td>
    <td class="hm" data-l="原因">${esc(pt.reason || '—')}</td>
    <td class="hm" data-l="状态"><span class="tag ${PROD_PC[pt.status] || ''}">${PROD_PS[pt.status] || esc(pt.status)}</span></td>
    <td data-l="操作" style="white-space:nowrap"><span style="display:inline-flex;gap:6px;flex-wrap:wrap">${acts.join('')}</span></td>
  </tr>`;
}
function prodOpenPartModal(projectId, orderId){
  const os = PROD_ORDERS.filter((o) => o.status !== 'done' && o.status !== 'exception' && o.status !== 'cancelled');
  prodOpenModal(`<div class="mhead"><h3>登记缺件 / 补件</h3></div>
    <label>补件名称 *</label><input id="ppName" placeholder="如：柜门铰链 / 门板">
    <div class="row"><div><label>数量 *</label><input id="ppQty" type="number" min="1" value="1"></div>
      <div><label>关联工厂订单</label><select id="ppOrder"><option value="">不关联</option>${os.map((o) => `<option value="${o.id}" ${o.id === orderId ? 'selected' : ''}>${esc(o.code)} · ${esc(o.factory_name || '')}</option>`).join('')}</select></div></div>
    <div class="row"><div><label>工厂</label><input id="ppFactory" placeholder="如：欧派"></div>
      <div><label>预计到货</label><input id="ppExpected" type="date"></div></div>
    <label>原因 / 说明</label><textarea id="ppReason" placeholder="如：运输破损，需补发 2 块门板"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="prodSavePart(${projectId})">登记</button><button class="ghost" onclick="prodBack()">返回</button></div>`);
}
async function prodSavePart(projectId){
  const name = $('#ppName').value.trim(), qty = Number($('#ppQty').value) || 0;
  if (!name) { toast('请填写补件名称', 'bad'); return; }
  if (!qty || qty <= 0) { toast('数量必须大于 0', 'bad'); return; }
  try {
    await api('/production/parts', { method: 'POST', body: JSON.stringify({
      project_id: projectId, name, qty, reason: $('#ppReason').value.trim(),
      order_id: Number($('#ppOrder').value) || 0, factory: $('#ppFactory').value.trim(),
      expected_at: $('#ppExpected').value || null,
    }) });
    toast('缺件已登记', 'ok'); prodBack();
  } catch (e) { toast(e.message, 'bad'); }
}
function prodPartEdit(id){
  const pt = PROD_PARTS.find((x) => x.id === id);
  if (!pt) { toast('补件数据已刷新，请重试', 'bad'); return; }
  prodOpenModal(`<div class="mhead"><h3>编辑补件</h3></div>
    <label>补件名称 *</label><input id="peName" value="${esc(pt.name)}">
    <div class="row"><div><label>数量 *</label><input id="peQty" type="number" min="1" value="${esc(pt.qty)}"></div>
      <div><label>预计到货</label><input id="peExpected" type="date" value="${esc(pt.expected_at ? dt(pt.expected_at) : '')}"></div></div>
    <label>工厂</label><input id="peFactory" value="${esc(pt.factory || '')}">
    <label>原因 / 说明</label><textarea id="peReason">${esc(pt.reason || '')}</textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="prodSavePartEdit(${id})">保存</button><button class="ghost" onclick="prodBack()">返回</button></div>`);
}
async function prodSavePartEdit(id){
  const name = $('#peName').value.trim(), qty = Number($('#peQty').value) || 0;
  if (!name) { toast('请填写补件名称', 'bad'); return; }
  if (!qty || qty <= 0) { toast('数量必须大于 0', 'bad'); return; }
  try {
    await api('/production/parts/' + id, { method: 'PATCH', body: JSON.stringify({
      name, qty, reason: $('#peReason').value.trim(), factory: $('#peFactory').value.trim(), expected_at: $('#peExpected').value || null,
    }) });
    toast('补件已保存', 'ok'); prodBack();
  } catch (e) { toast(e.message, 'bad'); }
}
async function prodPartAction(id, act){
  const label = { order: '下单', arrive: '登记到货', install: '确认安装', cancel: '取消' }[act];
  if (!confirm('确定' + label + '？')) return;
  try { await api('/production/parts/' + id + '/' + act, { method: 'POST', body: '{}' }); toast('已' + label, 'ok'); prodLoad(PROD_PID); }
  catch (e) { toast(e.message, 'bad'); }
}

/* 暴露给页面（onclick 的全局函数 + 订单详情入口） */
window.renderProductionSection = renderProductionSection;
window.loadProductionSection = prodLoad;
window.prodOrderAdvance = prodOrderAdvance;
window.prodOrderArrive = prodOrderArrive;
window.prodOrderCancel = prodOrderCancel;
window.prodOpenOrderModal = prodOpenOrderModal;
window.prodPartAction = prodPartAction;
window.prodOpenPartModal = prodOpenPartModal;