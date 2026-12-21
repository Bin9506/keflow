/* 报价单（多版本 · 按空间明细）——客户详情「报价」页签下方的卡片。
 * 只依赖页面全局：api / $ / esc / dt / money / hasPerm / openModal / closeModal / toast / emptyBox / loadingBox
 * 后端：src/quote_sheets.js（/quote-sheets 系列） */
let QS_CID = 0;
let QS_EDIT = null;      // 编辑中的报价单 { id, cid, title, note, discount, project_id, items[] }
const qsCan = () => hasPerm('deal.quote');
const QS_SPACES = ['玄关','客厅','餐厅','厨房','主卧','次卧','儿童房','书房','阳台','卫生间','其他空间'];
const qmoney = n => (Number(n)||0).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const qsSub = it => Math.round(((Number(it.qty)||0) * (Number(it.unit_price)||0) - (Number(it.discount)||0)) * 100) / 100;
const qsTag = s => s==='confirmed' ? '<span class="tag ok">已确认</span>' : s==='archived' ? '<span class="tag">已归档</span>' : '<span class="tag s2">草稿</span>';

function renderQuoteSheetsSection(cid){
  QS_CID = Number(cid)||0;
  setTimeout(() => qsLoad(QS_CID), 30);
  return `<div class="card" id="qsCard"><h3 style="justify-content:space-between"><span>报价单（多版本）</h3>${qsCan()?`<button class="sm pri" style="margin-left:auto" onclick="qsNew(${QS_CID})">＋ 新建报价单</button>`:''}</h3>${loadingBox()}</div>`;
}

async function qsLoad(cid){
  const el = $('#qsCard'); if(!el) return;
  try{
    const r = await api('/quote-sheets?customer_id=' + cid);
    const rows = (r && r.rows) || [];
    el.innerHTML = `<h3 style="justify-content:space-between"><span>报价单（多版本） · ${rows.length}</span>${qsCan()?`<button class="sm pri" style="margin-left:auto" onclick="qsNew(${cid})">＋ 新建报价单</button>`:''}</h3>
      <p class="hint" style="margin:0 0 10px">按空间逐项报价，可复制为新版本并对比差异；草稿可改，确认后锁定。</p>
      ${rows.length ? `<table class="mob"><thead><tr><th>版本</th><th>标题</th><th>明细</th><th>合计</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
        ${rows.map(s => { const draft = s.status==='draft'; return `<tr>
          <td data-l="版本"><b>V${s.version}</b><div class="sub">${esc(s.code)}</div></td>
          <td data-l="标题">${esc(s.title||'')}</td>
          <td data-l="明细">${s.item_count||0} 行</td>
          <td data-l="合计">¥${qmoney(s.total_amount)}</td>
          <td data-l="状态">${qsTag(s.status)}</td>
          <td data-l="更新时间">${esc(dt(s.updated_at||s.created_at))}</td>
          <td data-l="操作" style="text-align:right;white-space:nowrap">
            <button class="sm" onclick="qsView(${s.id})">查看</button>
            <button class="sm" onclick="qsCopy(${s.id})">复制为新版本</button>
            ${rows.length>1?`<button class="sm" onclick="qsCompare(${s.id})">对比</button>`:''}
            <a class="sm" href="/api/quote-sheets/${s.id}/export" target="_blank">CSV</a>
            ${draft && qsCan()?`<button class="sm" onclick="qsEdit(${s.id})">编辑</button><button class="sm pri" onclick="qsConfirm(${s.id})">确认</button><button class="sm danger" onclick="qsDelete(${s.id},'${esc(s.code)}')">删除</button>`:''}
          </td></tr>`; }).join('')}
      </tbody></table>` : emptyBox('暂无报价单，点击右上角新建')}`;
  }catch(e){
    el.innerHTML = `<h3>报价单（多版本）</h3><div class="err">${esc(e.message)} <button class="sm" onclick="qsLoad(${cid})">重试</button></div>`;
  }
}

/* ---------- 查看 ---------- */
function qsItemsTable(items, editable){
  const th = ['空间','产品','分类','材质','颜色','长×宽×高','数量','单位','单价','优惠','小计'];
  if(editable) th.push('');
  const head = `<thead><tr>${th.map((t,i)=>`<th${i>=5?' class="hm"':''}>${t}</th>`).join('')}</tr></thead>`;
  if(editable){
    const opt = (v) => QS_SPACES.map(s=>`<option${s===v?' selected':''}>${s}</option>`).join('');
    return `<table class="qs-t"><colgroup><col style="width:88px"><col style="width:150px"><col style="width:90px"><col style="width:90px"><col style="width:70px"><col style="width:190px"><col style="width:60px"><col style="width:54px"><col style="width:90px"><col style="width:80px"><col style="width:90px"><col style="width:36px"></colgroup>${head}<tbody>
      ${items.map((it,i)=>`<tr data-i="${i}">
        <td><select data-k="space">${opt(it.space)}</select></td>
        <td><input data-k="name" value="${esc(it.name)}" maxlength="100"></td>
        <td><input data-k="category" value="${esc(it.category||'')}" maxlength="50"></td>
        <td><input data-k="material" value="${esc(it.material||'')}" maxlength="50"></td>
        <td><input data-k="color" value="${esc(it.color||'')}" maxlength="30"></td>
        <td><span class="qs-dim"><input data-k="length" value="${it.length??''}" inputmode="decimal"><input data-k="width" value="${it.width??''}" inputmode="decimal"><input data-k="height" value="${it.height??''}" inputmode="decimal"></span></td>
        <td><input data-k="qty" value="${it.qty??1}" inputmode="decimal"></td>
        <td><input data-k="unit" value="${esc(it.unit||'件')}" maxlength="10"></td>
        <td><input data-k="unit_price" value="${it.unit_price??''}" inputmode="decimal"></td>
        <td><input data-k="discount" value="${it.discount??''}" inputmode="decimal"></td>
        <td class="qs-sub">¥${qmoney(qsSub(it))}</td>
        <td><button class="sm danger" onclick="qsRemoveRow(${i})">删</button></td>
      </tr>`).join('')}
    </tbody></table>`;
  }
  return `<table class="mob"><thead><tr><th>空间</th><th>产品</th><th>分类 / 材质 / 颜色</th><th class="hm">尺寸</th><th>数量</th><th>单价</th><th>优惠</th><th>小计</th></tr></thead><tbody>
    ${items.map(it=>`<tr><td data-l="空间">${esc(it.space)}</td><td data-l="产品"><b>${esc(it.name)}</b>${it.note?`<div class="sub">${esc(it.note)}</div>`:''}</td>
      <td data-l="分类">${[it.category,it.material,it.color].filter(Boolean).map(esc).join(' / ')||'—'}</td>
      <td data-l="尺寸" class="hm">${[it.length,it.width,it.height].filter(v=>v!=null&&v!=='').length?esc([it.length,it.width,it.height].map(v=>v==null?'—':v).join(' × ')):'—'}</td>
      <td data-l="数量">${it.qty} ${esc(it.unit||'')}</td><td data-l="单价">¥${qmoney(it.unit_price)}</td><td data-l="优惠">${Number(it.discount)?'¥'+qmoney(it.discount):'—'}</td><td data-l="小计">¥${qmoney(it.subtotal)}</td></tr>`).join('')}
  </tbody></table>`;
}
function qsFooter(items, discount){
  const sum = items.reduce((a,it)=>a + qsSub(it), 0), d = Number(discount)||0;
  return `<div class="qs-total"><span>明细合计 ¥${qmoney(sum)}</span><span>整单优惠 ¥${qmoney(d)}</span><b>应付 ¥${qmoney(Math.round((sum-d)*100)/100)}</b></div>`;
}
const qsBack = () => { const cid = QS_CID; closeModal(); openCust(cid, 'quote'); };
async function qsView(id){
  try{
    const s = await api('/quote-sheets/' + id); QS_CID = Number(s.customer_id) || QS_CID;
    openModal(`<div class="mhead"><h3>${esc(s.code)} · ${esc(s.title)}</h3><button class="ghost" style="width:36px;height:36px;padding:0" onclick="qsBack()">✕</button></div>
      <p class="hint">${qsTag(s.status)} · V${s.version} · ${esc(dt(s.updated_at||s.created_at))}${s.note?' · '+esc(s.note):''}</p>
      ${s.items.length ? qsItemsTable(s.items,false) : emptyBox('暂无明细')}${qsFooter(s.items, s.discount)}`);
  }catch(e){ toast(e.message,'bad'); }
}

/* ---------- 新建 / 编辑（共用编辑器） ---------- */
async function qsNew(cid){
  if(!qsCan()) return toast('当前角色没有「录报价」权限','bad');
  let projects = [];
  try{ const r = await api('/customers/' + cid); projects = (r && r.projects) || []; }catch(e){}
  QS_EDIT = { id: 0, cid, title: '', note: '', discount: 0, project_id: '', items: [], projects };
  qsEditor();
}
async function qsEdit(id){
  try{
    const s = await api('/quote-sheets/' + id);
    const cid = Number(s.customer_id);
    let projects = [];
    try{ const r = await api('/customers/' + cid); projects = (r && r.projects) || []; }catch(e){}
    QS_EDIT = { id, cid, title: s.title||'', note: s.note||'', discount: Number(s.discount)||0, project_id: s.project_id||'', items: s.items.map(it=>({...it})), projects };
    qsEditor();
  }catch(e){ toast(e.message,'bad'); }
}
function qsEditor(){
  const e = QS_EDIT; if(!e) return;
  openModal(`<div class="mhead"><h3>${e.id?'编辑报价单':'新建报价单'}</h3><button class="ghost" style="width:36px;height:36px;padding:0" onclick="qsBack()">✕</button></div>
    <div class="fieldrow">
      <div><label>标题</label><input id="qsTitle" value="${esc(e.title)}" maxlength="100" placeholder="如 主卧+次卧衣柜报价"></div>
      <div><label>关联项目（可选）</label><select id="qsProj"><option value="">不关联</option>${(e.projects||[]).map(p=>`<option value="${p.id}"${String(e.project_id)===String(p.id)?' selected':''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div><label>整单优惠（元）</label><input id="qsDisc" type="number" inputmode="decimal" min="0" step="0.01" value="${e.discount||''}"></div>
    </div>
    <div><label>备注</label><input id="qsNote" value="${esc(e.note)}" maxlength="500"></div>
    <div class="sec-t">明细（按空间）</div>
    <div id="qsItems">${qsItemsTable(e.items,true)}</div>
    <button class="sm" onclick="qsAddRow()">＋ 加一行</button>
    <div id="qsFoot">${qsFooter(e.items, e.discount)}</div>
    <p class="hint">空间与产品名称必填；数量须大于 0。保存后仍为草稿，可继续修改，确认后锁定。</p>
    <div class="row" style="margin-top:14px"><button class="sm pri" onclick="qsSave()">保存</button><button class="sm" onclick="qsBack()">取消</button></div>`);
  const disc = $('#qsDisc'); if(disc) disc.oninput = () => { const f = $('#qsFoot'); if(f) f.innerHTML = qsFooter(qsCollect(), Number(disc.value)||0); };
  $('#qsItems').oninput = (ev) => { const f = $('#qsFoot'); if(f) f.innerHTML = qsFooter(qsCollect(), Number($('#qsDisc').value)||0); };
  $('#qsItems').onchange = (ev) => { const f = $('#qsFoot'); if(f) f.innerHTML = qsFooter(qsCollect(), Number($('#qsDisc').value)||0); };
}
const qsBlank = () => ({ space: QS_SPACES[0], name: '', category: '', material: '', color: '', length: '', width: '', height: '', qty: 1, unit: '件', unit_price: '', discount: '', note: '' });
function qsAddRow(){ QS_EDIT.items = qsCollect(); QS_EDIT.items.push(qsBlank()); $('#qsItems').innerHTML = qsItemsTable(QS_EDIT.items,true); }
function qsRemoveRow(i){ QS_EDIT.items = qsCollect(); QS_EDIT.items.splice(i,1); $('#qsItems').innerHTML = qsItemsTable(QS_EDIT.items,true); const f = $('#qsFoot'); if(f) f.innerHTML = qsFooter(QS_EDIT.items, Number($('#qsDisc').value)||0); }
function qsCollect(){
  const out = [];
  document.querySelectorAll('#qsItems tr[data-i]').forEach(tr => {
    const it = {};
    tr.querySelectorAll('[data-k]').forEach(el => { it[el.dataset.k] = el.value; });
    out.push({ space: it.space, name: it.name, category: it.category, material: it.material, color: it.color, length: it.length, width: it.width, height: it.height, qty: it.qty, unit: it.unit, unit_price: it.unit_price, discount: it.discount });
  });
  return out;
}
async function qsSave(){
  const e = QS_EDIT; if(!e) return;
  const items = qsCollect();
  if(!items.length) return toast('请至少添加一行明细','bad');
  const payload = { title: $('#qsTitle').value, note: $('#qsNote').value, discount: $('#qsDisc').value, items };
  try{
    if(e.id){ await api('/quote-sheets/' + e.id, { method: 'PATCH', body: JSON.stringify(payload) }); toast('报价单已保存'); }
    else{ await api('/quote-sheets', { method: 'POST', body: JSON.stringify({ ...payload, customer_id: e.cid, project_id: $('#qsProj').value || null }) }); toast('报价单已创建'); }
    QS_EDIT = null; closeModal(); await openCust(e.cid, 'quote');
  }catch(err){ toast(err.message,'bad'); }
}
async function qsCopy(id){ try{ const r = await api(`/quote-sheets/${id}/copy`, { method: 'POST' }); toast(`已复制为 V${r.version}`); qsLoad(QS_CID); }catch(e){ toast(e.message,'bad'); } }
async function qsConfirm(id){ try{ await api(`/quote-sheets/${id}/confirm`, { method: 'POST' }); toast('报价单已确认'); qsLoad(QS_CID); }catch(e){ toast(e.message,'bad'); } }
function qsDelete(id, code){ if(!confirm(`删除报价单 ${code}？仅草稿可删，删除后不可恢复。`)) return; api(`/quote-sheets/${id}`, { method: 'DELETE' }).then(()=>{ toast('已删除'); qsLoad(QS_CID); }).catch(e=>toast(e.message,'bad')); }

/* ---------- 版本对比 ---------- */
async function qsCompare(id){
  try{
    const r = await api('/quote-sheets?customer_id=' + QS_CID);
    const rows = (r.rows||[]).filter(s=>s.id!==id);
    if(!rows.length) return toast('没有其他版本可对比','bad');
    openModal(`<div class="mhead"><h3>版本对比</h3><button class="ghost" style="width:36px;height:36px;padding:0" onclick="qsBack()">✕</button></div>
      <div class="row"><div><label>对比对象</label><select id="qsCmpTo">${rows.map(s=>`<option value="${s.id}">V${s.version} ${esc(s.title||'')}（${s.status==='confirmed'?'已确认':s.status==='archived'?'已归档':'草稿'}）</option>`).join('')}</select></div>
      <div class="btncell"><button class="sm pri" onclick="qsCompareGo(${id})">对比</button></div></div><div id="qsCmpOut"></div>`);
  }catch(e){ toast(e.message,'bad'); }
}
async function qsCompareGo(id){
  const to = $('#qsCmpTo').value; if(!to) return;
  const out = $('#qsCmpOut'); out.innerHTML = loadingBox();
  try{
    const d = await api(`/quote-sheets/${id}/compare?to=${to}`);
    const row = (it) => `<tr><td data-l="空间">${esc(it.space)}</td><td data-l="产品">${esc(it.name)}</td><td data-l="数量">${it.qty}</td><td data-l="单价">¥${qmoney(it.unit_price)}</td><td data-l="小计">¥${qmoney(it.subtotal)}</td></tr>`;
    out.innerHTML = `<p class="hint">当前版本 <b>V${d.a.version}</b> → 对比版本 <b>V${d.b.version}</b></p>
      <div class="card"><h3>数量或单价变化 · ${d.changed.length}</h3>${d.changed.length?`<table class="mob"><thead><tr><th>空间</th><th>产品</th><th>V${d.a.version}</th><th>V${d.b.version}</th></tr></thead><tbody>${d.changed.map(c=>`<tr><td data-l="空间">${esc(c.space)}</td><td data-l="产品">${esc(c.name)}</td><td data-l="V${d.a.version}">${c.a.qty} × ¥${qmoney(c.a.unit_price)}</td><td data-l="V${d.b.version}">${c.b.qty} × ¥${qmoney(c.b.unit_price)}</td></tr>`).join('')}</tbody></table>`:emptyBox('无变化')}</div>
      <div class="card"><h3>仅当前版本有 · ${d.only_a.length}</h3>${d.only_a.length?`<table class="mob"><thead><tr><th>空间</th><th>产品</th><th>数量</th><th>单价</th><th>小计</th></tr></thead><tbody>${d.only_a.map(row).join('')}</tbody></table>`:emptyBox('无')}</div>
      <div class="card"><h3>仅对比版本有 · ${d.only_b.length}</h3>${d.only_b.length?`<table class="mob"><thead><tr><th>空间</th><th>产品</th><th>数量</th><th>单价</th><th>小计</th></tr></thead><tbody>${d.only_b.map(row).join('')}</tbody></table>`:emptyBox('无')}</div>`;
  }catch(e){ out.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* 样式：只补编辑表格与合计行，颜色全部取设计变量 */
(function(){
  if(document.getElementById('qsStyle')) return;
  const st = document.createElement('style'); st.id = 'qsStyle';
  st.textContent = `.qs-t{width:100%;border-collapse:collapse;font-size:12.5px}.qs-t th,.qs-t td{padding:4px 5px;border-bottom:1px solid var(--line2);text-align:left;white-space:nowrap}.qs-t input,.qs-t select{width:100%;min-width:0;height:30px;padding:0 6px;border:1px solid var(--line);border-radius:6px;font:inherit;background:var(--c-card);color:var(--fg)}.qs-dim{display:flex;gap:3px}.qs-dim input{width:56px}.qs-sub{text-align:right;font-variant-numeric:tabular-nums}.qs-total{display:flex;gap:18px;justify-content:flex-end;align-items:center;margin:12px 0 0;padding-top:10px;border-top:1px solid var(--line2);font-size:13px;color:var(--fg2)}.qs-total b{font-size:15px;color:var(--fg)}
  @media (max-width:760px){.qs-t{display:block;overflow-x:auto}.qs-t tbody{display:table;min-width:760px}}`;
  document.head.appendChild(st);
})();
