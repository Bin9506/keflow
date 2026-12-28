/* 渠道管理 + 渠道分析（规划 5.2 / 14.5）：页面独立组件
 * 只依赖页面全局：api / esc / money / openModal / closeModal / toast / emptyBox
 * 用法：在统计页 viewStats() 的模板末尾追加 ${renderChannelsSection()}；返回 HTML 后自行异步加载。
 * 数据：GET /channels（渠道字典 + 月度费用 + can_manage）、GET /channels/stats?from&to（按渠道统计）。
 * 新增 / 编辑渠道、登记月度费用：弹窗内提交；写权限由后端 can_manage 决定（前端只控制按钮显示）。
 */
let CH_FROM = "", CH_TO = "", CH_ROWS = [];
const chToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

/* 样式只注入一次，不改 index.html */
(function () {
  if (document.getElementById("chStyle")) return;
  const s = document.createElement("style");
  s.id = "chStyle";
  s.textContent = `
.ch-wrap .ch-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 12px}
.ch-wrap .ch-tools input{width:150px}
.ch-wrap .ch-tools .ch-sp{flex:1}
.ch-wrap td.num,.ch-wrap th.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.ch-wrap .ch-total td{font-weight:600;background:#fafbfc}
.ch-wrap .ch-muted{color:var(--mut)}
.ch-wrap .ch-bar{display:inline-block;width:64px;height:6px;border-radius:3px;background:var(--line2);vertical-align:middle;margin-right:6px;overflow:hidden}
.ch-wrap .ch-bar i{display:block;height:100%;background:var(--acc)}
.ch-form label{display:block;margin:12px 0 4px;font-size:12.5px;color:var(--fg2)}
.ch-form .ch-btns{margin-top:18px;display:flex;gap:8px}
.ch-form .ch-costs{margin:10px 0 4px;max-height:200px;overflow:auto}`;
  document.head.appendChild(s);
})();

/* ---------- 入口：返回容器，异步加载 ---------- */
function renderChannelsSection(){
  if (!CH_FROM) CH_FROM = chToday().slice(0, 7) + "-01";
  if (!CH_TO) CH_TO = chToday();
  setTimeout(chLoad, 30);
  return `<div class="card ch-wrap" id="chCard">
    <h3>渠道分析 <span class="hint" style="font-weight:400">客户「渠道」= 渠道名 · 成交按合同签订日期 · 费用按区间内月份合计</span></h3>
    <div class="ch-tools"><input type="date" id="chFrom" value="${esc(CH_FROM)}" onchange="CH_FROM=this.value"> 至
      <input type="date" id="chTo" value="${esc(CH_TO)}" onchange="CH_TO=this.value">
      <button class="sm" onclick="chLoad()">查询</button><button class="sm" onclick="CH_FROM='';CH_TO='';chLoad()">全部时间</button>
      <span class="hint ch-sp">获客成本＝费用÷新增客户 · 成交客户成本＝费用÷成交数 · ROI＝成交金额÷费用</span>
      <button class="sm pri" id="chAdd" style="display:none" onclick="chEdit(0)">新增渠道</button></div>
    <div id="chBody"><div class="hint">加载中…</div></div></div>`;
}

async function chLoad(){
  const box = document.getElementById("chBody");
  if (!box) return;
  try {
    const qs = new URLSearchParams(Object.entries({ from: CH_FROM, to: CH_TO }).filter(([, v]) => v)).toString();
    const [d, s] = await Promise.all([api("/channels"), api("/channels/stats?" + qs)]);
    CH_ROWS = d.rows || [];
    const add = document.getElementById("chAdd");
    if (add) add.style.display = d.can_manage ? "" : "none";
    const seeAmt = !!s.see_amount;
    const na = '<span class="ch-muted">—</span>';
    const num = (v) => (v == null ? na : esc(v));
    const amt = (v) => (seeAmt ? (v == null ? na : "¥" + money(v)) : '<span class="ch-muted" title="当前角色没有「查看客户金额」权限">—</span>');
    const rate = (v) => `<span class="ch-bar"><i style="width:${Math.min(100, Number(v) || 0)}%"></i></span>${v == null ? na : esc(v) + "%"}`;
    const tr = (r, isTotal) => `<tr class="${isTotal ? "ch-total" : ""}"><td class="t"><b>${esc(r.name)}</b>${!isTotal && r.type ? `<span class="hint" style="margin-left:6px">${esc(r.type)}</span>` : ""}</td>
      <td class="num">${num(r.new_customers)}</td><td class="num">${num(r.valid_customers)}</td><td class="num">${num(r.visits)}</td>
      <td class="num">${num(r.quotes)}</td><td class="num">${num(r.deposits)}</td><td class="num">${num(r.deals)}</td>
      <td class="num">${amt(r.deal_amount)}</td><td class="num">${rate(r.win_rate)}</td>
      <td class="num">${amt(r.cost)}</td><td class="num">${amt(r.cac)}</td><td class="num">${amt(r.cost_per_deal)}</td>
      <td class="num">${seeAmt && r.roi != null ? esc(r.roi) + "×" : na}</td>
      <td class="num">${!isTotal && r.id > 0 && d.can_manage ? `<button class="sm" onclick="chEdit(${r.id})">编辑</button> <button class="sm" onclick="chCost(${r.id})">费用</button>` : ""}</td></tr>`;
    const costRows = CH_ROWS.filter((c) => c.costs && c.costs.length)
      .map((c) => `<tr><td>${esc(c.name)}</td><td>${c.costs.map((x) => `${esc(x.period)} ¥${money(x.amount)}${x.note ? "（" + esc(x.note) + "）" : ""}`).join(" · ")}</td></tr>`).join("");
    box.innerHTML = `<div style="overflow:auto"><table class="mob"><thead><tr><th>渠道</th>${["新增", "有效", "量房", "报价", "定金", "成交"].map((t) => `<th class="num">${t}</th>`).join("")}
        <th class="num">成交金额</th><th class="num">成交率</th><th class="num">费用</th><th class="num">获客成本</th><th class="num">成交客户成本</th><th class="num">ROI</th><th></th></tr></thead>
      <tbody>${(s.rows || []).map((r) => tr(r, false)).join("")}${tr(s.total || {}, true)}</tbody></table></div>
      ${seeAmt ? "" : '<p class="hint" style="margin:10px 0 0">当前角色没有「查看客户金额」权限，成交金额与费用、成本、ROI 不显示。</p>'}
      <p class="hint" style="margin:10px 0 0">成交率＝成交数÷有效客户；费用、获客成本、成交客户成本、ROI 在费用为 0 时显示「—」。</p>
      ${d.can_manage ? `<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line2)"><h3 style="margin-bottom:8px">月度费用登记 <span class="hint" style="font-weight:400">按渠道登记 / 覆盖某月费用（元）</span></h3>
        ${costRows ? `<table><thead><tr><th>渠道</th><th>已登记月份</th></tr></thead><tbody>${costRows}</tbody></table>` : emptyBox("还没有登记渠道费用")}
        <div style="margin-top:8px"><button class="sm pri" onclick="chCost(0)">登记月度费用</button></div></div>` : ""}`;
  } catch (e) {
    box.innerHTML = `<div class="err">加载失败：${esc(e.message)}</div>`;
  }
}

/* ---------- 新增 / 编辑渠道 ---------- */
function chEdit(id){
  const c = CH_ROWS.find((x) => x.id === id) || {};
  openModal(`<div class="mhead"><h3>${id ? "编辑" : "新增"}渠道</h3></div>
    <div class="ch-form">
      <label>渠道名称 *</label><input id="chName" maxlength="50" value="${esc(c.name || "")}" placeholder="如：小区渠道（与客户档案里的渠道名一致）">
      <div class="row"><div><label>类型</label><input id="chType" maxlength="30" value="${esc(c.type || "")}" placeholder="如：线上 / 异业 / 自然客流"></div>
        <div><label>状态</label><select id="chActive"><option value="1" ${c.active !== 0 ? "selected" : ""}>启用</option><option value="0" ${c.active === 0 ? "selected" : ""}>停用</option></select></div></div>
      <label>备注</label><textarea id="chNote" maxlength="200" placeholder="选填">${esc(c.note || "")}</textarea>
      <div class="ch-btns"><button class="pri" onclick="chSave(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>
    </div>`);
}

async function chSave(id){
  const payload = {
    name: document.getElementById("chName").value.trim(),
    type: document.getElementById("chType").value.trim(),
    note: document.getElementById("chNote").value.trim(),
    active: Number(document.getElementById("chActive").value),
  };
  if (!payload.name) { toast("请填写渠道名称", "bad"); return; }
  try {
    await api(id ? "/channels/" + id : "/channels", { method: id ? "PATCH" : "POST", body: JSON.stringify(payload) });
    closeModal(); toast(id ? "渠道已更新" : "渠道已新增", "ok"); chLoad();
  } catch (e) { toast(e.message, "bad"); }
}

/* ---------- 登记月度费用（id=0 时在弹窗里选渠道） ---------- */
function chCost(id){
  const c = CH_ROWS.find((x) => x.id === id) || null;
  const opts = CH_ROWS.map((x) => `<option value="${x.id}" ${x.id === id ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  openModal(`<div class="mhead"><h3>登记月度费用</h3></div>
    <div class="ch-form">
      <label>渠道 *</label><select id="chCostChannel" ${c ? "disabled" : ""}>${opts}</select>
      <div class="row"><div><label>月份 *</label><input id="chCostPeriod" type="month" value="${chToday().slice(0, 7)}"></div>
        <div><label>费用（元）*</label><input id="chCostAmount" type="number" min="0" step="0.01" placeholder="如 1500"></div></div>
      <label>备注</label><input id="chCostNote" maxlength="200" placeholder="选填，如：抖音投放">
      ${c && c.costs && c.costs.length ? `<div class="ch-costs"><table><thead><tr><th>已登记月份</th><th>金额</th><th>备注</th></tr></thead><tbody>
        ${c.costs.map((x) => `<tr><td>${esc(x.period)}</td><td>¥${money(x.amount)}</td><td>${esc(x.note || "")}</td></tr>`).join("")}</tbody></table></div>` : ""}
      <p class="hint">同一渠道同一月份只保留一条，再次登记即覆盖。</p>
      <div class="ch-btns"><button class="pri" onclick="chCostSave(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>
    </div>`);
}

async function chCostSave(id){
  const cid = id || Number(document.getElementById("chCostChannel").value);
  const payload = {
    period: document.getElementById("chCostPeriod").value,
    amount: Number(document.getElementById("chCostAmount").value),
    note: document.getElementById("chCostNote").value.trim(),
  };
  if (!cid) { toast("请选择渠道", "bad"); return; }
  if (!/^\d{4}-\d{2}$/.test(payload.period)) { toast("请选择月份", "bad"); return; }
  if (!Number.isFinite(payload.amount) || payload.amount < 0) { toast("请填写正确的费用金额", "bad"); return; }
  try {
    await api(`/channels/${cid}/costs`, { method: "POST", body: JSON.stringify(payload) });
    closeModal(); toast("费用已登记", "ok"); chLoad();
  } catch (e) { toast(e.message, "bad"); }
}
