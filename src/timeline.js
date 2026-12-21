// 客户全流程时间轴（规划 8.2 第 12 个标签）：把散落在各业务表里的客户记录聚合成一条事件流。
// 只读接口：GET /customers/:id/timeline?limit=N → { rows: [{ at, type, title, desc, actor, ref }] }
// 权限：能看该客户的人（cust.view_all / 本人负责 / 团队或部门范围内），否则 404。
// 说明：只输出业务摘要，不查询、不返回手机号等敏感字段。
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = (n) => num(n).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const txt = (v, n = 200) => String(v == null ? "" : v).trim().slice(0, n);
const cut = (v, n = 16) => txt(v, n).replace("T", " ");
// 说明文字里不保留手机号（用户自己写在备注里的也打码）
const noPhone = (s) => String(s == null ? "" : s).replace(/1[3-9]\d{9}/g, "***********");
const CONTRACT_STATUS = { draft: "草稿", active: "生效", changed: "变更", done: "完成", cancelled: "已取消" };
const VISIT_STATUS = { planned: "待量房", done: "已完成", cancelled: "已取消" };
const ISSUE_STATUS = { pending: "待派单", assigned: "待接单", working: "处理中", review: "待复核", closed: "已关闭" };
const TRANSFER_STATUS = { pending: "待确认", confirmed: "已确认", rejected: "已拒绝", cancelled: "已取消" };
const NODE_TITLE = {
  create: "创建交付项目", stage: "交付阶段推进", correct: "交付阶段更正", handover: "交付交接",
  close: "交付结案", note: "现场备注", shipping: "送货", install: "安装", drawing: "确认图纸",
};
const SYS_TITLE = { create: "客户录入", pool: "池状态变更", assign: "负责人变更", stage: "阶段变更", trash: "移入回收站", restore: "从回收站恢复", purge: "彻底删除" };
// 这些动作已由对应业务表生成事件，系统事件里跳过，避免时间轴重复
const SYS_SKIP = new Set(["followup", "quote", "payment", "delivery", "stage"]);

export async function timelineRoutes(ctx) {
  const { env, url, p, m, me, bad, json } = ctx;
  const mm = p.match(/^\/customers\/(\d+)\/timeline$/);
  if (!mm || m !== "GET") return null;
  const cid = Number(mm[1]);
  if (!cid) return bad("客户 ID 不合法");

  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const rows = async (sql, ...a) => (await q(sql, ...a).all()).results || [];

  const c = await q("SELECT id,owner_id,deleted_at,created_at FROM customers WHERE id=?", cid).first();
  if (!c || c.deleted_at) return bad("客户不存在或无权查看", 404);
  const allowed = (me.perms && me.perms["cust.view_all"])
    || Number(c.owner_id) === Number(me.id)
    || (me.scope_ids || []).map(Number).includes(Number(c.owner_id));
  if (!allowed) return bad("客户不存在或无权查看", 404);

  const limRaw = url.searchParams.get("limit");
  let limit = 0;
  if (limRaw != null && limRaw !== "") {
    limit = Number(limRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return bad("limit 取值应为 1-500 的整数");
  }

  const [stageLogs, fus, quotes, pays, contracts, visits, tasks, versions, nodes, accepts, issues, transfers, audits, users, delivers] = await Promise.all([
    rows("SELECT id,stage,started_at,ended_at,actor_name FROM customer_stage_logs WHERE customer_id=? ORDER BY id", cid),
    rows("SELECT f.id,f.at,f.method,f.content,f.next_action,u.name actor FROM followups f LEFT JOIN users u ON u.id=f.user_id WHERE f.customer_id=? ORDER BY f.id", cid),
    rows("SELECT id,category,name,qty,amount,note,created_at FROM quotes WHERE customer_id=? ORDER BY id", cid),
    rows("SELECT id,pay_date,amount,method,kind,note,created_at FROM payments WHERE customer_id=? ORDER BY id", cid),
    rows("SELECT ct.id,ct.code,ct.amount,ct.sign_date,ct.status,ct.note,ct.created_at,u.name actor FROM contracts ct LEFT JOIN users u ON u.id=ct.created_by WHERE ct.customer_id=? ORDER BY ct.id", cid),
    rows("SELECT v.id,v.visit_at,v.address,v.status,v.note,v.created_at,u.name actor FROM measure_visits v LEFT JOIN users u ON u.id=v.measurer_id WHERE v.customer_id=? ORDER BY v.id", cid),
    rows("SELECT t.id,t.code,t.title,t.status,t.due_at,t.finished_at,t.note,t.created_at,u.name actor FROM design_tasks t LEFT JOIN users u ON u.id=t.designer_id WHERE t.customer_id=? ORDER BY t.id", cid),
    rows("SELECT dv.id,dv.task_id,dv.version,dv.note,dv.created_at,u.name actor,t.title task_title FROM design_versions dv JOIN design_tasks t ON t.id=dv.task_id LEFT JOIN users u ON u.id=dv.created_by WHERE t.customer_id=? ORDER BY dv.id", cid),
    rows("SELECT n.id,n.kind,n.note,n.planned_at,n.done_at,n.from_stage,n.to_stage,n.created_at,n.actor_name,p.name project_name,p.workflow FROM project_nodes n JOIN projects p ON p.id=n.project_id WHERE p.customer_id=? ORDER BY n.id", cid),
    rows("SELECT a.id,a.at,a.confirmed_by,a.result,a.has_legacy,a.legacy_note,a.created_at,a.by_name,p.name project_name FROM acceptances a JOIN projects p ON p.id=a.project_id WHERE p.customer_id=? ORDER BY a.id", cid),
    rows("SELECT i.id,i.type,i.descr,i.status,i.result,i.created_at,i.closed_at,cu.name creator,cl.name closer,p.name project_name FROM issues i JOIN projects p ON p.id=i.project_id LEFT JOIN users cu ON cu.id=i.created_by LEFT JOIN users cl ON cl.id=i.closed_by WHERE p.customer_id=? ORDER BY i.id", cid),
    rows("SELECT id,from_name,to_name,reason,summary,status,scope_json,created_at,decided_at,created_by_name FROM transfer_requests ORDER BY id DESC LIMIT 500"),
    rows("SELECT id,at,actor_name,action,from_val,to_val,reason FROM audit WHERE entity='customer' AND entity_id=? ORDER BY id", cid),
    rows("SELECT id,name FROM users"),
    rows("SELECT id,at,times,kind,note,checker,created_at FROM deliveries WHERE customer_id=? ORDER BY id", cid),
  ]);

  const userName = (id) => {
    if (id === null || id === undefined || id === "") return "";
    const u = users.find((x) => String(x.id) === String(id));
    return u ? u.name : "用户#" + id;
  };
  const wfName = (wf, key) => {
    if (!key) return "";
    try {
      const w = JSON.parse(wf || "null");
      const s = w && Array.isArray(w.stages) ? w.stages.find((x) => x.key === key) : null;
      return s ? s.name : key;
    } catch { return key; }
  };
  // 报价 / 收款表没有记录人字段，用同一客户的 audit 行补操作人（按金额 + 名称/类型配对）
  const takeAudit = (action, pred) => {
    const a = audits.find((x) => x.action === action && !x._used && pred(x));
    if (a) a._used = 1;
    return a;
  };

  const ev = [];
  const push = (at, type, title, desc, actor, ref) => {
    if (!at) return;
    ev.push({ at: String(at), type, title, desc: noPhone(desc), actor: actor || "", ref });
  };

  // seed/历史数据可能没有 audit create，补一条「客户录入」作为时间轴起点
  if (!audits.some((a) => a.action === "create")) {
    push(c.created_at, "system", "客户录入", "客户档案建立", "", "customer:create");
  }
  for (const r of stageLogs) {
    push(r.started_at, "stage", `进入阶段「${r.stage}」`,
      r.ended_at ? `阶段结束于 ${cut(r.ended_at)}` : "当前所在阶段", r.actor_name, `stage:${r.id}`);
  }
  for (const r of fus) {
    const desc = [txt(r.content, 300), r.next_action ? "下一步：" + txt(r.next_action, 200) : ""].filter(Boolean).join("\n");
    push(r.at, "followup", `跟进 · ${r.method || "记录"}`, desc, r.actor, `followup:${r.id}`);
  }
  for (const r of quotes) {
    const a = takeAudit("quote", (x) => num(x.to_val) === num(r.amount) && txt(x.reason, 100) === txt(r.name, 100));
    const desc = [`¥${money(r.amount)}`, r.qty ? `数量 ${r.qty}` : "", txt(r.note, 200)].filter(Boolean).join(" · ");
    push(r.created_at, "quote", `报价 · ${[r.category, r.name].filter(Boolean).join(" ") || "明细"}`, desc, a ? a.actor_name : "", `quote:${r.id}`);
  }
  for (const r of pays) {
    const a = takeAudit("payment", (x) => num(x.to_val) === num(r.amount) && txt(x.reason, 50) === txt(r.kind, 50));
    const desc = [`¥${money(r.amount)}`, r.method, txt(r.note, 200)].filter(Boolean).join(" · ");
    push(r.pay_date || r.created_at, "payment", `收款 · ${r.kind || "收款"}`, desc, a ? a.actor_name : "", `payment:${r.id}`);
  }
  for (const r of contracts) {
    const desc = [`¥${money(r.amount)}`, CONTRACT_STATUS[r.status] || r.status, r.sign_date ? "签订 " + r.sign_date : "", txt(r.note, 200)]
      .filter(Boolean).join(" · ");
    push(r.sign_date || r.created_at, "contract", `合同 ${r.code || "#" + r.id}`, desc, r.actor, `contract:${r.id}`);
  }
  for (const r of visits) {
    const desc = [txt(r.address, 120), txt(r.note, 200)].filter(Boolean).join(" · ");
    push(r.visit_at || r.created_at, "measure", `量房 · ${VISIT_STATUS[r.status] || r.status}`, desc, r.actor, `measure:${r.id}`);
  }
  for (const r of tasks) {
    const desc = [r.code, r.due_at ? "截止 " + cut(r.due_at, 10) : "", txt(r.note, 200)].filter(Boolean).join(" · ");
    push(r.created_at, "design", `设计任务 · ${r.title}`, desc, r.actor, `task:${r.id}`);
    if (r.finished_at) push(r.finished_at, "design", `设计任务完成 · ${r.title}`, txt(r.note, 200), r.actor, `task-done:${r.id}`);
  }
  for (const r of versions) {
    push(r.created_at, "design", `方案版本 V${r.version} · ${r.task_title}`, txt(r.note, 200), r.actor, `version:${r.id}`);
  }
  for (const n of nodes) {
    const base = NODE_TITLE[n.kind];
    if (!base) continue;
    let title = base;
    if (n.kind === "shipping" || n.kind === "install") title += n.done_at ? "完成" : n.planned_at ? "计划" : "";
    const from = wfName(n.workflow, n.from_stage), to = wfName(n.workflow, n.to_stage);
    const desc = [
      txt(n.note, 200),
      from && to ? `${from} → ${to}` : (to || from),
      n.planned_at && !n.done_at ? "计划 " + cut(n.planned_at, 10) : "",
      n.done_at ? "完成 " + cut(n.done_at, 16) : "",
    ].filter(Boolean).join(" · ");
    push(n.done_at || n.planned_at || n.created_at, n.kind === "drawing" ? "design" : "install", title, desc, n.actor_name, `node:${n.id}`);
  }
  for (const r of delivers) {
    push(r.at || r.created_at, "install", `第 ${r.times || 1} 次进场 · ${r.kind || "交付"}`, txt(r.note, 200), r.checker, `delivery:${r.id}`);
  }
  for (const r of accepts) {
    const desc = [
      r.project_name ? "订单 " + r.project_name : "",
      r.confirmed_by ? "确认人 " + r.confirmed_by : "",
      r.has_legacy ? "带遗留问题" + (r.legacy_note ? "：" + txt(r.legacy_note, 200) : "") : "",
    ].filter(Boolean).join(" · ");
    push(r.at || r.created_at, "acceptance", `验收 · ${r.result || "验收记录"}`, desc, r.by_name, `acceptance:${r.id}`);
  }
  for (const r of issues) {
    const desc = [r.project_name ? "订单 " + r.project_name : "", txt(r.descr, 300)].filter(Boolean).join(" · ");
    push(r.created_at, "issue", `售后问题 · ${r.type}`, desc, r.creator, `issue:${r.id}`);
    if (r.closed_at) push(r.closed_at, "issue", `售后问题处理完成 · ${r.type}`, [ISSUE_STATUS.closed, txt(r.result, 200)].filter(Boolean).join(" · "), r.closer, `issue-closed:${r.id}`);
  }
  for (const r of transfers) {
    let sc = null;
    try { sc = JSON.parse(r.scope_json); } catch { sc = null; }
    const custs = sc && Array.isArray(sc.customers) ? sc.customers.map(Number) : [];
    if (!custs.includes(cid)) continue;
    const desc = [txt(r.summary, 200), txt(r.reason, 200), "状态：" + (TRANSFER_STATUS[r.status] || r.status)].filter(Boolean).join(" · ");
    push(r.created_at, "transfer", `责任转交 · ${r.from_name || "原负责人"} → ${r.to_name || "接收人"}`, desc, r.created_by_name, `transfer:${r.id}`);
  }
  for (const a of audits) {
    // 老数据可能没有 customer_stage_logs（迁移 016 之前），这时用 audit 里的阶段变更兜底
    if (SYS_SKIP.has(a.action) && !(a.action === "stage" && !stageLogs.length)) continue;
    const del = /_del$/.test(a.action);
    const title = del ? "删除记录" : (SYS_TITLE[a.action] || `记录 · ${a.action}`);
    let desc = "";
    if (a.action === "create") desc = `初始阶段「${a.to_val || "—"}」`;
    else if (a.action === "pool") desc = [a.from_val, a.to_val].filter(Boolean).join(" → ");
    else if (a.action === "assign") desc = `${userName(a.from_val) || "未分配"} → ${userName(a.to_val) || "未分配"}`;
    else if (del) desc = txt(a.reason, 200);
    else desc = [txt(a.from_val, 80), a.to_val && a.to_val !== a.from_val ? "→ " + txt(a.to_val, 80) : ""].filter(Boolean).join(" ");
    if (a.reason && !del) desc = [desc, "原因：" + txt(a.reason, 200)].filter(Boolean).join(" · ");
    push(a.at, "system", title, desc, a.actor_name, `audit:${a.id}`);
  }

  ev.sort((a, b) => (a.at === b.at ? (a.ref < b.ref ? -1 : 1) : (a.at < b.at ? 1 : -1)));
  const out = limit ? ev.slice(0, limit) : ev;
  return json({ rows: out, total: ev.length });
}
