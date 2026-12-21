/* 统一任务中心（规划第九节）：「我的任务」看板 + 自动任务规则表格。
 * 用法：在待办页（viewWarn 之类）调用 renderTasksSection(container)；container 省略时渲染到 #view。
 * 只依赖页面已有全局：api / esc / dt / hasPerm / openModal / closeModal / toast / emptyBox / loadingBox。
 * 接口：GET /tasks?scope=mine|all、POST /tasks/:id/accept|start|complete|cancel|transfer、GET/PATCH /task-rules。 */
const TK_STATUS = { pending: "待接收", accepted: "已接收", doing: "处理中", confirm: "待确认", done: "已完成", cancelled: "已取消" };
const TK_PRI = { low: "低", normal: "普通", high: "高" };
/* 看板四列：处理中含「已接收 + 处理中」两种状态 */
const TK_COLS = [
  { key: "pending", name: "待接收", statuses: ["pending"], color: "#2f6bff" },
  { key: "doing", name: "处理中", statuses: ["accepted", "doing"], color: "#d97706" },
  { key: "confirm", name: "待确认", statuses: ["confirm"], color: "#7c3aed" },
  { key: "done", name: "已完成", statuses: ["done"], color: "#0a7a70" },
];
let TK_STYLE = false;
const tkToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const tkMine = (t) => !!S.me && (Number(t.owner_id) === Number(S.me.id) || (t.collaborators || []).map(Number).includes(Number(S.me.id)));
const tkCanAssign = () => hasPerm("project.assign") || hasPerm("cust.assign");
const tkCanConfirm = (t) => (S.me && Number(t.created_by) === Number(S.me.id)) || tkCanAssign() || hasPerm("project.view_all") || hasPerm("issue.view_all");

/* 新样式只注入一次；手机端四列变单列 */
function tkInjectStyle() {
  if (TK_STYLE) return;
  TK_STYLE = true;
  const st = document.createElement("style");
  st.id = "tk-style";
  st.textContent = `.tk-board{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.tk-board .col{min-height:160px}
.tk-card{cursor:default}
.tk-card:hover{transform:none;box-shadow:none;border-color:var(--line)}
.tk-card .tk-acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.tk-card .tk-acts:empty{display:none}
.tk-card .tk-code{margin-top:6px;font-size:10.5px}
.tk-rules input[type=number]{width:84px}
@media(max-width:900px){.tk-board{grid-template-columns:1fr}}`;
  document.head.appendChild(st);
}

/* 可转交的人员：/assignees 只返回在职员工 */
async function tkUsers() {
  if (!S.cache.tkUsers) { try { S.cache.tkUsers = (await api("/assignees")).rows || []; } catch (e) { S.cache.tkUsers = []; } }
  return S.cache.tkUsers;
}

/* 按状态与权限生成操作按钮 */
function tkActions(t) {
  const mine = tkMine(t), creator = S.me && Number(t.created_by) === Number(S.me.id), b = [];
  const btn = (act, label, cls) => `<button class="sm ${cls || ""}" onclick="tkAct(${t.id},'${act}')">${label}</button>`;
  const open = t.status !== "done" && t.status !== "cancelled";
  if (t.status === "pending" && (mine || tkCanAssign())) b.push(btn("accept", "接单", "pri"));
  if (t.status === "accepted" && (mine || tkCanAssign())) b.push(btn("start", "开始", "pri"));
  if (t.status === "doing" && (mine || tkCanAssign())) b.push(btn("complete", "完成", "pri"));
  if (t.status === "confirm" && tkCanConfirm(t)) b.push(btn("complete", "确认完成", "pri"));
  if (open && (mine || tkCanAssign())) b.push(`<button class="sm" onclick="tkAskTransfer(${t.id})">转交</button>`);
  if (open && (mine || creator || tkCanAssign())) b.push(`<button class="sm danger" onclick="tkAskCancel(${t.id})">取消</button>`);
  return b.join("");
}

function tkCard(t) {
  const late = !!t.overdue, high = t.priority === "high";
  const pri = `<span class="tag ${high ? "risk" : "acc"}">${TK_PRI[t.priority] || "普通"}</span>`;
  return `<div class="mini tk-card">
    <div class="mh"><b title="${esc(t.title)}">${esc(t.title)}</b>${pri}</div>
    ${t.customer_name ? `<span class="m">${esc(t.customer_name)}${t.project_id ? " · 关联项目" : ""}</span>` : ""}
    <div class="mf"><span class="av">${esc((t.owner_name || "?").slice(0, 1))}</span>${esc(t.owner_name || "未分配")}
      ${t.due_at ? `<span class="due ${late ? "od" : ""}">${late ? "超期 " : "截止 "}${esc(dt(t.due_at))}</span>` : ""}</div>
    <div class="tk-acts" onclick="event.stopPropagation()">${tkActions(t)}</div>
    <div class="tk-code hint">${esc(t.code || "")}${t.status === "accepted" ? " · 已接收" : ""}</div>
  </div>`;
}

function tkCol(c, rows) {
  const list = rows.filter((t) => c.statuses.includes(t.status));
  return `<div class="col" style="--c:${c.color}"><h4><span><i class="dot"></i>${c.name}</span><span>${list.length}</span></h4>
    ${list.map(tkCard).join("") || '<div class="hint" style="padding:4px 0 6px">暂无</div>'}</div>`;
}

async function tkRulesHtml() {
  let d;
  try { d = await api("/task-rules"); } catch (e) { return ""; }
  if (!d || !d.can_manage) return "";           // 仅 settings.manage（或角色管理）可见可改
  const rows = d.rows || [];
  return `<div class="card tk-rules"><h3>自动任务规则 <span class="hint" style="font-weight:400">业务事件发生后自动生成任务；改标题 / 天数 / 停用只影响之后生成的任务</span></h3>
    ${rows.length ? `<table class="mob"><thead><tr><th>业务事件</th><th>任务标题</th><th>几天后到期</th><th>启用</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td data-l="业务事件"><code>${esc(r.event)}</code></td>
      <td data-l="任务标题"><input id="tkr_t_${r.id}" value="${esc(r.title)}" style="min-width:120px"></td>
      <td data-l="几天后到期"><input id="tkr_d_${r.id}" type="number" min="0" max="365" value="${Number(r.due_days)}"></td>
      <td data-l="启用"><input id="tkr_e_${r.id}" type="checkbox" ${Number(r.enabled) ? "checked" : ""} style="width:auto;margin:0"></td>
      <td data-l=""><button class="sm pri" onclick="tkSaveRule(${r.id})">保存</button></td></tr>`).join("")}</tbody></table>` : emptyBox("还没有自动任务规则")}
  </div>`;
}

/* 入口：渲染「我的任务」看板 + 规则表格 */
async function renderTasksSection(v) {
  const el = typeof v === "string" ? $(v) : (v || $("#view"));
  if (!el) return;
  tkInjectStyle();
  const f = (S.cache.tk = S.cache.tk || { scope: "mine" });
  el.innerHTML = loadingBox();
  let d;
  try { d = await api(`/tasks?scope=${f.scope}`); }
  catch (e) { el.innerHTML = `<div class="err">加载失败：${esc(e.message)}</div>`; return; }
  f.scope = d.scope || "mine";                    // 无权限时后端已降级为 mine
  const rows = d.rows || [], open = rows.filter((t) => t.status !== "cancelled");
  const late = rows.filter((t) => t.overdue).length;
  const seg = d.can_all ? `<div class="seg"><button class="${f.scope === "mine" ? "pri" : ""}" onclick="S.cache.tk.scope='mine';renderTasksSection()">我的任务</button>
    <button class="${f.scope === "all" ? "pri" : ""}" onclick="S.cache.tk.scope='all';renderTasksSection()">全部任务</button></div>` : "";
  el.innerHTML = `<div class="phead"><div><h1>任务中心</h1><p>${f.scope === "all" ? "全店任务（负责人 / 协同人）" : "我负责或协同的任务"} · ${open.length} 个未结束${late ? `，<b style="color:var(--bad)">${late} 个已超期</b>` : ""}</p></div>
      <div class="pact">${seg}<button class="sm" onclick="renderTasksSection()">刷新</button></div></div>
    <div class="card"><h3>${f.scope === "all" ? "全部任务" : "我的任务"} <span class="hint" style="font-weight:400">待接收 → 接单 → 开始 → 完成 → 创建人确认；截止日过了未完成会标「超期」</span></h3>
      ${open.length ? `<div class="tk-board">${TK_COLS.map((c) => tkCol(c, open)).join("")}</div>` : emptyBox("没有任务，一切顺利")}
    </div>
    ${await tkRulesHtml()}`;
}

/* 流转：接单 / 开始 / 完成 / 取消（带说明） */
async function tkAct(id, act, extra) {
  const okMsg = { accept: "已接单", start: "已开始处理", complete: "已完成", cancel: "已取消", transfer: "已转交" }[act] || "已保存";
  try {
    await api(`/tasks/${id}/${act}`, { method: "POST", body: JSON.stringify(extra || {}) });
    toast(okMsg, "ok"); closeModal(); renderTasksSection();
  } catch (e) { toast(e.message, "bad"); }
}

async function tkAskTransfer(id) {
  const us = await tkUsers();
  openModal(`<div class="mhead"><h3>转交任务</h3></div>
    <label>新负责人 *</label><select id="tkOwner">${us.map((u) => `<option value="${u.id}">${esc(u.name)}${u.position ? "（" + esc(u.position) + "）" : ""}</option>`).join("")}</select>
    <label>转交说明 *</label><textarea id="tkNote" placeholder="例：我这两天休假，请帮忙跟进客户量房"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="tkTransferGo(${id})">确认转交</button><button class="ghost" onclick="closeModal()">返回</button></div>`);
}
async function tkTransferGo(id) {
  const note = $("#tkNote").value.trim();
  if (!note) { toast("请填写转交说明", "bad"); return; }
  const owner = Number($("#tkOwner").value) || 0;
  if (!owner) { toast("请选择新负责人", "bad"); return; }
  tkAct(id, "transfer", { owner_id: owner, note });
}

async function tkAskCancel(id) {
  openModal(`<div class="mhead"><h3>取消任务</h3></div>
    <label>取消原因（可选）</label><textarea id="tkCancelNote" placeholder="例：客户取消、重复任务"></textarea>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" onclick="tkCancelGo(${id})">确认取消</button><button class="ghost" onclick="closeModal()">返回</button></div>`);
}
async function tkCancelGo(id) { tkAct(id, "cancel", { note: $("#tkCancelNote").value.trim() }); }

async function tkSaveRule(id) {
  try {
    await api(`/task-rules/${id}`, { method: "PATCH", body: JSON.stringify({
      title: $(`#tkr_t_${id}`).value.trim(), due_days: Number($(`#tkr_d_${id}`).value), enabled: $(`#tkr_e_${id}`).checked }) });
    toast("规则已保存", "ok");
  } catch (e) { toast(e.message, "bad"); }
}

window.renderTasksSection = renderTasksSection;
window.tkAct = tkAct;
window.tkAskTransfer = tkAskTransfer;
window.tkTransferGo = tkTransferGo;
window.tkAskCancel = tkAskCancel;
window.tkCancelGo = tkCancelGo;
window.tkSaveRule = tkSaveRule;
