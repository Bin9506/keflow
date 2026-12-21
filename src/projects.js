// 交付模块：交付项目 / 节点记录 / 图纸版本 / 问题单（V1）
// 流程可配置：settings.workflow = { stages:[{key,name,role,require?}], issueTypes:[{name,role}] }
// 项目创建时把当时的流程存进 projects.workflow，之后改配置不影响进行中的项目。
export const DEFAULT_WORKFLOW = {
  stages: [
    { key: "handover",   name: "待交接",     role: "sales",  days: 2 },
    { key: "scheme",     name: "方案设计中", role: "scheme", days: 5 },
    { key: "scheme_ok",  name: "方案已确认", role: "scheme", days: 3 },
    { key: "detail",     name: "深化中",     role: "detail", require: "drawing", days: 5 },
    { key: "drawing_ok", name: "图纸已确认", role: "detail", days: 2 },
    { key: "ordered",    name: "已下单",     role: "detail", days: 2 },
    { key: "shipping",   name: "待到货",     role: "hw",     days: 15 },
    { key: "arrived",    name: "已到货",     role: "hw",     days: 2 },
    { key: "installing", name: "待安装",     role: "butler", days: 7 },
    { key: "installed",  name: "已安装",     role: "butler", days: 3 },
    { key: "accepted",   name: "已验收",     role: "butler", days: 3 },
    { key: "closed",     name: "已结案",     role: "butler" },
  ],
  issueTypes: [
    { name: "补件", role: "hw" }, { name: "安装", role: "butler" }, { name: "工厂/木作", role: "detail" },
    { name: "五金", role: "hw" }, { name: "设计", role: "scheme" }, { name: "客户反馈", role: "butler" }, { name: "其他", role: "manager" },
  ],
};

// 交接清单模板：按现有流程节点，只列系统里真实存在的资料（确认图纸/验收/合同附件），不臆造
export const HANDOVER_CHECKLISTS = {
  handover: [
    { key: "contract", label: "合同资料", required: true },
    { key: "address", label: "地址与交期已确认", required: true },
    { key: "payment", label: "收款/定金状态已登记", required: true },
    { key: "legacy", label: "遗留问题已说明", required: false },
  ],
  scheme_ok: [
    { key: "plan", label: "方案已确认", required: true },
    { key: "quote", label: "报价/预算已确认", required: true },
    { key: "address", label: "尺寸与交期已核对", required: true },
  ],
  accepted: [
    { key: "install", label: "安装已完成", required: true },
    { key: "issues", label: "现场问题已提报", required: true },
  ],
};
const checklistFor = (stageKey) => (HANDOVER_CHECKLISTS[stageKey] || []).map(c => ({ ...c, checked: false }));
// 结案归档项（逐项确认：done / na + 原因）
export const ARCHIVE_ITEMS = [
  { key: "contract", label: "合同资料" },
  { key: "drawing", label: "确认图纸" },
  { key: "handover", label: "交接记录" },
  { key: "acceptance", label: "验收记录" },
  { key: "payment", label: "收款/欠款记录" },
];
/** 进入某阶段时的默认截止日 = 今天 + 该阶段默认天数 */
const dueAfter = (days) => {
  const d = new Date(Date.now() + 8 * 3600e3); d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  return d.toISOString().slice(0, 10);
};
// 推荐岗位（自定义角色 key → 名称），「载入推荐模板」时缺哪个建哪个
export const TEMPLATE_ROLES = [["gm", "总经理"], ["scheme", "方案"], ["detail", "深化"], ["hw", "后端"], ["butler", "交付"], ["finance", "财务"]];
// 各岗位的默认权限（在 sales 基线上叠加）：让六岗位流程开箱即用
export const ROLE_PRESETS = {
  scheme: { "project.assign": 1, "project.advance": 1, "issue.handle": 1 },
  detail: { "project.assign": 1, "project.advance": 1, "project.drawing": 1, "issue.handle": 1 },
  hw:     { "issue.handle": 1 },
  butler: { "project.assign": 1, "project.advance": 1, "project.edit": 1, "project.close": 1, "issue.assign": 1, "issue.handle": 1, "issue.review": 1, "issue.close": 1, "issue.view_all": 1 },
};

const parseWf = (s) => { try { const w = JSON.parse(s); return Array.isArray(w.stages) && w.stages.length ? w : null; } catch { return null; } };
// 默认交付流程固定（不读 settings，不在管理页配置）；已有项目仍按创建时的快照 projects.workflow 走
export async function workflow(env) {
  return DEFAULT_WORKFLOW;
}
/** 可分配负责人：须为在职员工（employees.status='active'） */
export async function isActiveEmployee(env, uid) {
  if (!uid) return false;
  const e = await env.DB.prepare("SELECT 1 x FROM employees WHERE user_id=? AND status='active'").bind(uid).first();
  return !!e;
}
const stageName = (wf, key) => wf.stages.find((s) => s.key === key)?.name || key;
const idxOf = (wf, key) => wf.stages.findIndex((s) => s.key === key);

export async function loadProject(env, me, id, can) {
  const p = await env.DB.prepare(`SELECT p.*, c.name cname, c.phone cphone, c.owner_id cowner,
      o.name owner_name, eo.status owner_emp_status, a.name assignee_name, ea.status assignee_status, cb.name created_name
    FROM projects p JOIN customers c ON c.id=p.customer_id
    LEFT JOIN users o ON o.id=p.owner_id LEFT JOIN employees eo ON eo.user_id=p.owner_id
    LEFT JOIN users a ON a.id=p.assignee_id LEFT JOIN employees ea ON ea.user_id=p.assignee_id
    LEFT JOIN users cb ON cb.id=p.created_by
    WHERE p.id=?`).bind(id).first();
  if (!p) return null;
  const ids = (Array.isArray(me.scope_ids) && me.scope_ids.length) ? me.scope_ids : [me.id];
  let visible = can(me, "project.view_all") || can(me, "issue.view_all") || p.owner_id === me.id || p.assignee_id === me.id || p.cowner === me.id || p.created_by === me.id || ids.includes(p.owner_id) || ids.includes(p.cowner);
  if (!visible) {
    // 问题单的参与人（责任人 / 提报人）也能看所属项目（如后端处理到货/补件工单）
    const part = await env.DB.prepare("SELECT 1 FROM issues WHERE project_id=? AND (assignee_id=? OR created_by=?) LIMIT 1").bind(id, me.id, me.id).first();
    if (part) visible = true;
  }
  if (!visible) {
    // 有指向我、待我确认的交接，也能看（接收人需要核对资料并确认/退回）
    const ho = await env.DB.prepare("SELECT 1 FROM project_handovers WHERE project_id=? AND to_user_id=? AND status='pending' LIMIT 1").bind(id, me.id).first();
    if (ho) visible = true;
  }
  return visible ? p : null;
}

export async function projectRoutes(ctx) {
  const { req, env, url, p, m, me, body, can, bad, json, audit, nowCN, loadRoles, saveRoles, PERM_DEF, allPerms, DEFAULT_PERMS } = ctx;
  const DB = env.DB;
  const q = (sql, ...a) => DB.prepare(sql).bind(...a);

  /* ---------- 流程（固定默认，不开放修改） ---------- */
  if (p === "/workflow" && m === "GET") return json({ workflow: await workflow(env), template: DEFAULT_WORKFLOW });
  if (p === "/workflow" && m === "PUT") return bad("交付流程已固定，不支持修改", 403);
  if (p === "/workflow/template" && m === "POST") {
    if (!can(me, "role.manage")) return bad("只有老板或有授权的管理员能修改交付流程", 403);
    const roles = await loadRoles(env, true);
    const created = [];
    const baseOf = { gm: "manager", finance: "finance" };
    for (const [key, name] of TEMPLATE_ROLES) if (!roles[key]) {
      const base = DEFAULT_PERMS[baseOf[key] || "sales"] || DEFAULT_PERMS.sales || {};
      roles[key] = { key, name, builtin: 0, perms: { ...base, ...(ROLE_PRESETS[key] || {}) } };
      created.push(name);
    }
    if (created.length) await saveRoles(env, roles);
    await DB.prepare("INSERT INTO settings(k,v) VALUES('workflow',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(JSON.stringify(DEFAULT_WORKFLOW)).run();
    await audit(env, me, "workflow", 0, "template", "", "载入推荐模板" + (created.length ? "，新建岗位：" + created.join("、") : ""), "");
    return json({ ok: true, created, workflow: DEFAULT_WORKFLOW });
  }

  /* ---------- 列表 ---------- */
  if (p === "/projects" && m === "GET") {
    const scope = url.searchParams.get("scope") || "mine";
    const stage = url.searchParams.get("stage") || "";
    const owner = Number(url.searchParams.get("owner")) || 0;
    const kw = (url.searchParams.get("q") || "").trim();
    const wf = await workflow(env);
    const where = ["p.status='active'"], args = [];
    const ids = (Array.isArray(me.scope_ids) && me.scope_ids.length) ? me.scope_ids : [me.id];
    if (scope === "mine") { const ph = ids.map(() => "?").join(","); where.push(`(p.owner_id IN (${ph}) OR p.assignee_id IN (${ph}) OR p.created_by IN (${ph}) OR c.owner_id IN (${ph}))`); args.push(...ids, ...ids, ...ids, ...ids); }
    else if (!can(me, "project.view_all")) return bad("当前角色不能查看全部交付项目", 403);
    if (stage) { where.push("p.stage=?"); args.push(stage); }
    if (owner) { where.push("p.owner_id=?"); args.push(owner); }
    if (kw) { where.push("(p.name LIKE ? OR c.name LIKE ? OR p.ref_no LIKE ?)"); args.push(`%${kw}%`, `%${kw}%`, `%${kw}%`); }
    const rows = await q(`SELECT p.id,p.name,p.stage,p.status,p.due_date,p.next_step,p.updated_at,p.customer_id,p.owner_id,p.assignee_id,
        p.workflow,
        c.name cname, o.name owner_name, a.name assignee_name,
        (SELECT COUNT(*) FROM issues i WHERE i.project_id=p.id AND i.status<>'closed') open_issues,
        (SELECT COUNT(*) FROM issues i WHERE i.project_id=p.id AND i.status<>'closed' AND i.type LIKE '%补件%') open_parts,
        (SELECT MAX(planned_at) FROM project_nodes n WHERE n.project_id=p.id AND n.done_at IS NULL AND n.planned_at IS NOT NULL) next_plan,
        (SELECT COUNT(*) FROM project_nodes n WHERE n.project_id=p.id AND n.done_at IS NULL AND n.planned_at IS NOT NULL AND substr(n.planned_at,1,10)<?) overdue
      FROM projects p JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users o ON o.id=p.owner_id LEFT JOIN users a ON a.id=p.assignee_id
      WHERE ${where.join(" AND ")} ORDER BY p.updated_at DESC, p.id DESC LIMIT 300`, new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), ...args).all();



    return json({ rows: (rows.results || []).map((r) => {
      const rwf = parseWf(r.workflow) || wf;
      const stg = (rwf.stages || []).find((x) => x.key === r.stage) || {};
      return { ...r, stage_name: stageName(rwf, r.stage), stage_role: stg.role || "", current_assignee_name: r.assignee_name || r.owner_name || "" };
    }), workflow: wf });
  }

  /* ---------- 创建（客户详情里发起） ---------- */
  let mm;
  if ((mm = p.match(/^\/customers\/(\d+)\/projects$/)) && m === "POST") {
    if (!can(me, "project.create")) return bad("当前角色没有「创建交付项目」权限", 403);
    const cid = Number(mm[1]);
    const c = await q("SELECT id,name,phone,owner_id FROM customers WHERE id=? AND deleted_at IS NULL", cid).first();
    if (!c) return bad("客户不存在或已在回收站", 404);
    const b = await body();
    const name = String(b.name || "").trim().slice(0, 40), addr = String(b.install_address || "").trim().slice(0, 120);
    const ownerId = Number(b.owner_id) || 0;
    if (!name) return bad("请填项目名称");
    if (!addr) return bad("请填安装地址");
    if (!ownerId) return bad("请选择交付负责人");
    if (!(await isActiveEmployee(env, ownerId))) return bad("交付负责人不存在或已离职");
    const idem = String(req.headers.get("idem-key") || "").slice(0, 64);
    if (idem && (await q("SELECT id FROM projects WHERE idem_key=?", idem).first())) return json({ ok: true, duplicate: true, id: (await q("SELECT id FROM projects WHERE idem_key=?", idem).first()).id });
    const wf = await workflow(env);
    const now = nowCN();
    const due = b.due_date ? String(b.due_date).slice(0, 10) : null;
    const r = await q(`INSERT INTO projects(customer_id,name,install_address,ref_no,owner_id,stage,due_date,handover_note,assignee_id,workflow,idem_key,created_by,created_at,updated_at,stage_due_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      cid, name, addr, String(b.ref_no || "").trim().slice(0, 40) || null, ownerId, wf.stages[0].key, due,
      String(b.handover_note || "").trim().slice(0, 500) || null, ownerId, JSON.stringify(wf), idem || null, me.id, now, now, dueAfter(wf.stages[0].days)).run();
    await q("UPDATE projects SET next_step=? WHERE id=?", wf.stages[0].name, Number(r.meta.last_row_id)).run();
    const id = Number(r.meta.last_row_id);
    if (b.drawing_key) {
      await q("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('project',?,'drawing',1,?,?,?,?,?,?,?)",
        id, String(b.drawing_key), b.drawing_mime || "image/jpeg", Number(b.drawing_size) || 0, "创建时上传", me.id, me.name, now).run();
      await q("UPDATE projects SET drawing_version=1, drawing_key=? WHERE id=?", String(b.drawing_key), id).run();
    }
    await q("INSERT INTO project_nodes(project_id,kind,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)", id, "create", "创建交付项目" + (b.handover_note ? "：" + String(b.handover_note).slice(0, 200) : ""), me.id, me.name, now).run();
    await audit(env, me, "project", id, "create", c.name, name, "");
    try {
      const { emitEvent } = await import("./messaging.js");
      await emitEvent(env, { entity: "project", entity_id: id, project_id: id, customer_id: cid,
        actor_id: me.id, actor_name: me.name, actor_role: me.role, action: "create",
        summary: `创建交付项目：${name}`, to_val: wf.stages[0].name, next_step: wf.stages[0].name, created_at: now });
    } catch { }
    return json({ ok: true, id });
  }

  /* ---------- 单条 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)$/)) && m === "GET") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    const wf = parseWf(pr.workflow) || await workflow(env);
    const pays = await q("SELECT id,pay_date,amount,method,kind,note,created_at FROM payments WHERE project_id=? ORDER BY pay_date, id", pr.id).all();
    const order_paid = (pays.results || []).reduce((a, r) => a + Number(r.amount || 0), 0);
    const [nodes, atts, issues, accepts, handovers] = await Promise.all([
      q("SELECT * FROM project_nodes WHERE project_id=? ORDER BY id DESC", pr.id).all(),
      q("SELECT id,kind,version,key,mime,size,note,uploaded_name,created_at FROM attachments WHERE entity='project' AND entity_id=? ORDER BY id DESC", pr.id).all(),
      q("SELECT i.id,i.type,i.descr,i.status,i.assignee_id,i.helper_id,i.due_at,i.part,i.qty,i.follow_owner_id,i.follow_due_at,i.follow_note,u.name assignee_name,uh.name helper_name FROM issues i LEFT JOIN users u ON u.id=i.assignee_id LEFT JOIN users uh ON uh.id=i.helper_id WHERE i.project_id=? ORDER BY i.id DESC", pr.id).all(),
      q("SELECT * FROM acceptances WHERE project_id=? ORDER BY id DESC", pr.id).all(),
      q("SELECT * FROM project_handovers WHERE project_id=? ORDER BY id DESC", pr.id).all(),
    ]);
    // 各阶段起止：按阶段节点（推进/更正）推算每段开始、离开时间；最后一段为当前进行中
    const ascNodes = (nodes.results || []).slice().reverse();
    let curKey = wf.stages[0]?.key, curStart = pr.created_at, curActor = null;
    const stageTimes = [];
    for (const n of ascNodes) {
      if ((n.kind === "stage" || n.kind === "correct") && n.to_stage) {
        if (curKey) stageTimes.push({ stage_key: curKey, started_at: curStart, ended_at: n.created_at, actor_name: curActor });
        curKey = n.to_stage; curStart = n.created_at; curActor = n.actor_name || null;
      }
    }
    if (curKey) stageTimes.push({ stage_key: curKey, started_at: curStart, ended_at: null, actor_name: curActor });
    for (const st of stageTimes) st.stage_name = stageName(wf, st.stage_key);

    const stageChecklist = checklistFor(pr.stage); const nextStage = wf.stages[idxOf(wf, pr.stage) + 1] || null;
    return json({ project: { ...pr, stage_name: stageName(wf, pr.stage), stage_index: idxOf(wf, pr.stage) }, workflow: wf, stage_checklist: stageChecklist, require_handover: stageChecklist.length > 0 && !!nextStage,
      stage_times: stageTimes,
      nodes: nodes.results || [], attachments: atts.results || [], issues: issues.results || [], acceptances: accepts.results || [],
      payments: pays.results || [], order_paid,
      handovers: (handovers.results || []).map(h => { let c = null; try { c = JSON.parse(h.checklist_json); } catch {} return { ...h, checklist: c }; }) });
  }
  /* 登记验收记录（结案前必须有一条） */
  if ((mm = p.match(/^\/projects\/(\d+)\/acceptance$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.edit") && !can(me, "project.close")) return bad("当前角色没有登记验收的权限", 403);
    const b = await body();
    const result = String(b.result || "").trim().slice(0, 500);
    if (!result) return bad("请填写验收结果");
    const hasLegacy = b.has_legacy ? 1 : 0;
    const legacyNote = String(b.legacy_note || "").trim().slice(0, 300);
    if (hasLegacy && !legacyNote) return bad("带遗留问题请写明遗留说明");
    const now = nowCN();
    const r = await q(`INSERT INTO acceptances(project_id,at,confirmed_by,result,has_legacy,legacy_note,photo_key,by_id,by_name,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, pr.id, String(b.at || "").slice(0, 10) || now.slice(0, 10), String(b.confirmed_by || "").trim().slice(0, 40) || null,
      result, hasLegacy, legacyNote || null, String(b.photo_key || "").trim() || null, me.id, me.name, now).run();
    await audit(env, me, "project", pr.id, "acceptance", "", result, legacyNote);
    try { const { spawnAutoTasks } = await import("./tasks.js");
      const cu = await q("SELECT owner_id,name FROM customers WHERE id=?", pr.customer_id).first();
      const tdb = { all: async (sql, ...a) => (await q(sql, ...a).all()).results, one: (sql, ...a) => q(sql, ...a).first(), run: (sql, ...a) => q(sql, ...a).run() };
      await spawnAutoTasks(tdb, "acceptance_done", { owner_id: (cu && cu.owner_id) || me.id, customer_id: pr.customer_id, project_id: pr.id, created_by: me.id,
        note: `客户「${cu ? cu.name : ""}」已验收（${result}），请检查尾款` }, now);
    } catch (e) { }
    try { const { emitEvent } = await import("./messaging.js");
      await emitEvent(env, { entity: "project", entity_id: pr.id, project_id: pr.id, customer_id: pr.customer_id,
        actor_id: me.id, actor_name: me.name, actor_role: me.role, action: "acceptance",
        summary: `登记验收：${result}` + (hasLegacy ? `（遗留：${legacyNote}）` : ""), risk: hasLegacy ? 1 : 0, created_at: now });
    } catch { }
    return json({ ok: true, id: Number(r.meta.last_row_id) });
  }
  if ((mm = p.match(/^\/projects\/(\d+)$/)) && m === "PATCH") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.edit")) return bad("当前角色没有「编辑交付项目」权限", 403);
    const b = await body(); const sets = [], args = [];
    const str = (k, col, max) => { if (b[k] !== undefined) { sets.push(`${col}=?`); args.push(String(b[k]).trim().slice(0, max) || null); } };
    str("name", "name", 40); str("install_address", "install_address", 120); str("ref_no", "ref_no", 40); str("due_date", "due_date", 10); str("handover_note", "handover_note", 500); str("stage_due_at", "stage_due_at", 10); str("stage_due_reason", "stage_due_reason", 200); str("installer_name", "installer_name", 40); str("installer_phone", "installer_phone", 30); str("install_at", "install_at", 20);
    if (b.owner_id !== undefined) { const oid = Number(b.owner_id); if (!(await isActiveEmployee(env, oid))) return bad("负责人不存在或已离职"); sets.push("owner_id=?"); args.push(oid); }
    if (b.contract_amount !== undefined) { sets.push("contract_amount=?"); args.push(Number(b.contract_amount) || 0); }
    if (!sets.length) return bad("没有要修改的内容");
    sets.push("updated_at=?"); args.push(nowCN());
    await q(`UPDATE projects SET ${sets.join(",")} WHERE id=?`, ...args, pr.id).run();
    await audit(env, me, "project", pr.id, "edit", pr.name, b.name ?? pr.name, "");
    return json({ ok: true });
  }
  if ((mm = p.match(/^\/projects\/(\d+)\/cancel$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.cancel")) return bad("当前角色没有「取消项目」权限", 403);
    const b = await body(); const reason = String(b.reason || "").trim();
    if (!reason) return bad("取消项目必须填写原因");
    const now = nowCN();
    await q("UPDATE projects SET status='cancelled', cancel_reason=?, updated_at=? WHERE id=?", reason.slice(0, 200), now, pr.id).run();
    await q("INSERT INTO project_nodes(project_id,kind,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)", pr.id, "note", "取消项目：" + reason.slice(0, 200), me.id, me.name, now).run();
    await audit(env, me, "project", pr.id, "cancel", pr.name, "", reason);
    return json({ ok: true });
  }

  /** 结案校验（/stage 推进到最后阶段 与 交接确认到结案 共用）；返回 null=通过，否则返回错误文案 */
  async function validateClose(pr) {
    const openIssues = (await q("SELECT id,type,descr,follow_owner_id,follow_due_at FROM issues WHERE project_id=? AND status<>'closed'", pr.id).all()).results || [];
    const noFollow = openIssues.filter(i => !i.follow_owner_id || !i.follow_due_at);
    if (noFollow.length) return `还有 ${noFollow.length} 个遗留问题未安排后续（请为每个未关闭问题指定后续负责人和截止日期，或关闭它）`;
    const ac = await q("SELECT COUNT(*) n FROM acceptances WHERE project_id=?", pr.id).first();
    if (!ac.n) return "结案前请先登记验收记录（验收时间、确认人、结果）";
    let ai = {};
    try { ai = JSON.parse(pr.archive_items || "{}"); } catch { ai = {}; }
    const missed = [];
    for (const it of ARCHIVE_ITEMS) {
      const st = ai[it.key];
      if (!st || (st.status !== "done" && st.status !== "na")) { missed.push(it.label); continue; }
      if (st.status === "na" && !String(st.reason || "").trim()) missed.push(it.label + "（不适用未填原因）");
    }
    if (missed.length) return "结案前请逐项确认归档：" + missed.join("、");
    if (ai.drawing && ai.drawing.status === "done" && !(await q("SELECT id FROM attachments WHERE entity='project' AND entity_id=? AND kind='drawing'", pr.id).first()))
      return "图纸归档标记为已完成，但系统里没有确认图纸";
    if (ai.handover && ai.handover.status === "done" && !(await q("SELECT id FROM project_handovers WHERE project_id=? AND status='confirmed'", pr.id).first()))
      return "交接归档标记为已完成，但系统里没有已确认的交接";
    const contract = Number(pr.contract_amount || 0);
    let outstanding = 0;
    if (contract > 0) {
      const paidRow = await q("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE project_id=?", pr.id).first();
      outstanding = Math.max(0, contract - Number(paidRow?.v || 0));
    } else {
      const cust = await q("SELECT deal_amount,paid_amount FROM customers WHERE id=?", pr.customer_id).first();
      outstanding = Math.max(0, Number(cust?.deal_amount || 0) - Number(cust?.paid_amount || 0));
    }
    if (outstanding > 0.5) {
      const balAmt = Number(pr.close_balance_amount || 0);
      if (!(balAmt > 0)) return `还有欠款 ¥${outstanding.toFixed(2)} 未收清，结案前请登记未收金额`;
      if (!String(pr.close_balance_reason || "").trim()) return "结案前请填写欠款原因";
      if (!pr.close_balance_owner_id || !(await isActiveEmployee(env, pr.close_balance_owner_id))) return "结案前请指定在职的欠款跟进人";
      if (!pr.close_next_follow_at) return "结案前请填写欠款下次跟进日期";
      if (Math.abs(balAmt - outstanding) > 0.5 && !String(pr.close_balance_reason || "").trim())
        return `登记的未收金额 ¥${balAmt} 与订单应收 ¥${outstanding.toFixed(2)} 不一致，请写明差额原因`;
    }
    return null;
  }

  /* ---------- 阶段推进 / 更正 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/stage$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (pr.status !== "active") return bad("项目已取消，不能再推进");
    const wf = parseWf(pr.workflow) || await workflow(env);
    const b = await body();
    const to = String(b.to || ""), from = idxOf(wf, pr.stage), ti = idxOf(wf, to);
    if (ti < 0) return bad("目标阶段不存在");
    if (ti === from) return bad("项目已经在这个阶段");
    const forward = ti === from + 1;
    // 需要岗位交接的阶段：普通前进必须先有待确认/已确认交接；有「更正」权限者可跳过（须原因+审计）
    if (forward && HANDOVER_CHECKLISTS[pr.stage]) {
      const hoOk = await q("SELECT 1 x FROM project_handovers WHERE project_id=? AND from_stage=? AND to_stage=? AND status='confirmed' LIMIT 1", pr.id, pr.stage, to).first();
      if (!hoOk) {
        if (!can(me, "project.correct")) return bad("该阶段需要先发起并完成交接（接收人确认）后才能推进；或由有「更正」权限的人填写原因直接推进");
        if (!String(b.reason || "").trim()) return bad("跳过交接直接推进必须填写原因");
      }
    }
    if (!forward && !can(me, "project.correct")) return bad("只有有「更正阶段」权限的人才能跳阶或回退", 403);
    if (!forward && !String(b.reason || "").trim()) return bad("跳阶或回退必须填写原因");
    if (!forward && !can(me, "project.advance")) return bad("当前角色没有「推进阶段」权限", 403);
    if (forward && !can(me, "project.advance")) return bad("当前角色没有「推进阶段」权限", 403);
    // 推进到已验收/结案这一步需要「结案」权限（管家默认具备）
    if (forward && ti === wf.stages.length - 1 && !can(me, "project.close") && !can(me, "project.correct")) return bad("当前角色没有「结案」权限（交付/店长/老板具备）", 403);
    const last0 = ti === wf.stages.length - 1;
    if (last0) { const cerr = await validateClose(pr); if (cerr) return bad(cerr); }
    const need = wf.stages[from]?.require;
    if (forward && need === "drawing" && !(await q("SELECT id FROM attachments WHERE entity='project' AND entity_id=? AND kind='drawing'", pr.id).first()))
      return bad(`「${stageName(wf, pr.stage)}」阶段必须先上传确认图纸及版本，才能推进`);
    const last = ti === wf.stages.length - 1;
    // 下一阶段负责人：手选优先；未选则按「下一阶段岗位」自动查找在职员工（岗位职责驱动）；
    // 都没有则回退订单负责人。老板/管理员不再被强制参与推进。
    // 谁能"安排"由权限决定：有 project.assign 才可指定具体人，否则系统按下一阶段岗位自动分配
    const canAssign = can(me, "project.assign");
    let assignee = canAssign ? (Number(b.assignee_id) || 0) : 0;
    if (!assignee && !last) {
      const nextRole = wf.stages[ti]?.role;
      if (nextRole) {
        const auto = await q(`SELECT u.id FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.active=1 AND (u.role=? OR u.id IN (SELECT user_id FROM user_roles WHERE role_key=?)) ORDER BY u.id LIMIT 1`, nextRole, nextRole).first();
        if (auto) assignee = Number(auto.id);
      }
      if (!assignee) assignee = pr.owner_id || 0;
    }
    if (!last && !assignee) return bad("请选择下一步负责人");
    if (assignee && !(await isActiveEmployee(env, assignee))) return bad("下一步负责人不存在或已离职");
    const now = nowCN(), note = String(b.note || "").trim().slice(0, 500), reason = String(b.reason || "").trim().slice(0, 200);
    const nextStep = String(b.next_step || "").trim().slice(0, 60) || stageName(wf, to);
    // 阶段截止：默认=今天+该阶段天数；允许负责人调整并填原因
    const stageDue = b.stage_due_at ? String(b.stage_due_at).slice(0, 10) : (last ? null : dueAfter(wf.stages[ti]?.days));
    const stageDueReason = b.stage_due_reason ? String(b.stage_due_reason).trim().slice(0, 200) : null;
    await q("UPDATE projects SET stage=?, assignee_id=?, next_step=?, updated_at=?, stage_due_at=?, stage_due_reason=? WHERE id=?", to, last ? null : assignee, last ? null : nextStep, now, last ? null : stageDue, stageDueReason, pr.id).run();
    await q("INSERT INTO project_nodes(project_id,kind,note,from_stage,to_stage,reason,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      pr.id, forward ? "stage" : "correct", note || null, pr.stage, to, reason || null, me.id, me.name, now).run();
    await audit(env, me, "project", pr.id, forward ? "stage" : "correct", stageName(wf, pr.stage), stageName(wf, to), reason || note);
    // 自动双推：推进到「到货类」阶段（该阶段默认岗位=后端 hw）时，若选了后端的人，自动生成一条「到货/五金」工单派给他，
    // 这样深化下单完成 → 管家接送装（主负责人）+ 后端接到货工单 同时亮起。
    const hwAssignee = Number(b.hw_assignee_id) || 0;
    let autoIssueId = 0;
    try {
      if (forward && wf.stages[ti]?.role === "hw" && hwAssignee && (await isActiveEmployee(env, hwAssignee))) {
        const ir = await q(`INSERT INTO issues(project_id,type,descr,status,assignee_id,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?)`, pr.id, "到货/五金", `待跟进到货/五金（${stageName(wf, to)}）`, "assigned", hwAssignee, me.id, now, now).run();
        autoIssueId = Number(ir.meta.last_row_id);
        await q("INSERT INTO issue_logs(issue_id,action,actor_id,actor_name,note,from_status,to_status,created_at) VALUES(?,?,?,?,?,?,?,?)",
          autoIssueId, "create", me.id, me.name, "下单完成自动派给后端", null, "assigned", now).run();
      }
    } catch { /* 自动工单失败不影响推进 */ }
    // 事件 + 通知下一个岗位的人
    try {
      const { emitEvent, notify } = await import("./messaging.js");
      await emitEvent(env, { entity: "project", entity_id: pr.id, project_id: pr.id, customer_id: pr.customer_id,
        actor_id: me.id, actor_name: me.name, actor_role: me.role, action: forward ? "stage" : "correct",
        summary: (forward ? "推进：" : "更正：") + stageName(wf, pr.stage) + " → " + stageName(wf, to) + (note ? "（" + note + "）" : ""),
        from_val: stageName(wf, pr.stage), to_val: stageName(wf, to),
        next_step: last ? null : nextStep, assignee_id: last ? null : assignee, risk: !forward && reason ? 1 : 0, created_at: now });
      if (!last && assignee) {
        await notify(env, { to_id: assignee, kind: "project_advance", project_id: pr.id,
          title: `${pr.name} → ${stageName(wf, to)}`, body: `${me.name} 把「${pr.name}」推进到「${stageName(wf, to)}」，下一步：${nextStep}`,
          next_step: "推进 / 处理", event_key: `project_advance:${pr.id}:${to}:${assignee}:${now}` });
      }
      if (autoIssueId && hwAssignee) {
        await notify(env, { to_id: hwAssignee, kind: "issue_pending", project_id: pr.id, issue_id: autoIssueId,
          title: `${pr.name} · 到货/五金`, body: `${me.name} 下单完成，请跟到货/补件`, next_step: "接单",
          event_key: `auto_hw:${autoIssueId}:${hwAssignee}` });
      }
    } catch { /* 事件/通知失败不影响主流程 */ }
    return json({ ok: true, stage: to, auto_issue_id: autoIssueId || null });
  }

  /* ---------- 送货 / 安装 计划与完成、备注 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/nodes$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.edit")) return bad("当前角色没有「编辑交付项目」权限", 403);
    const b = await body();
    const kind = String(b.kind || "");
    if (!["shipping", "install", "note"].includes(kind)) return bad("节点类型不对");
    const planned = b.planned_at ? String(b.planned_at).slice(0, 10) : null;
    const done = b.done_at ? String(b.done_at).slice(0, 10) : null;
    if (kind !== "note" && !planned && !done) return bad("计划日期和实际完成时间至少填一个");
    if (done && planned && done < planned) { /* 允许：提前完成 */ }
    const note = String(b.note || "").trim().slice(0, 500);
    if (kind === "note" && !note) return bad("备注不能为空");
    const now = nowCN();
    const r = await q("INSERT INTO project_nodes(project_id,kind,planned_at,done_at,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)",
      pr.id, kind, planned, done, note || null, me.id, me.name, now).run();
    await q("UPDATE projects SET updated_at=? WHERE id=?", now, pr.id).run();
    await audit(env, me, "project", pr.id, kind, "", (planned || "") + (done ? " 完成 " + done : ""), note);
    try {
      const { emitEvent } = await import("./messaging.js");
      const label = { shipping: "送货", install: "安装", note: "备注" }[kind] || kind;
      const summary = kind === "note" ? `现场备注：${note}` :
        `${label}${done ? "已完成 " + done : ""}${planned ? (done ? "（计划 " + planned + "）" : "计划 " + planned) : ""}` + (note ? "：" + note : "");
      await emitEvent(env, { entity: "project", entity_id: pr.id, project_id: pr.id, customer_id: pr.customer_id,
        actor_id: me.id, actor_name: me.name, actor_role: me.role, action: "node_" + kind,
        summary, to_val: done ? "完成" : (planned || ""), created_at: now });
    } catch { }
    return json({ ok: true, id: Number(r.meta.last_row_id) });
  }

  /* ---------- 图纸新版本 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/drawings$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.drawing")) return bad("当前角色没有「发布确认图纸」权限", 403);
    const b = await body();
    const key = String(b.key || "");
    if (!key) return bad("请先上传图纸");
    if (!(await env.DB.prepare("SELECT key FROM photos WHERE key=? UNION SELECT photo_key FROM deliveries WHERE photo_key=?").bind(key, key).first())) return bad("图纸文件不存在，请重新上传");
    const reason = String(b.note || "").trim().slice(0, 200);
    if (pr.drawing_version > 0 && !reason) return bad("更新图纸必须写明变更原因");
    const now = nowCN(), ver = pr.drawing_version + 1;
    await q("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('project',?,'drawing',?,?,?,?,?,?,?,?)",
      pr.id, ver, key, b.mime || "image/jpeg", Number(b.size) || 0, reason || "首版", me.id, me.name, now).run();
    await q("UPDATE projects SET drawing_version=?, drawing_key=?, updated_at=? WHERE id=?", ver, key, now, pr.id).run();
    await q("INSERT INTO project_nodes(project_id,kind,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)", pr.id, "drawing", `确认图纸 V${ver}` + (reason ? "：" + reason : ""), me.id, me.name, now).run();
    await audit(env, me, "project", pr.id, "drawing", pr.drawing_version ? `V${pr.drawing_version}` : "", `V${ver}`, reason);
    try {
      const { emitEvent } = await import("./messaging.js");
      await emitEvent(env, { entity: "project", entity_id: pr.id, project_id: pr.id, customer_id: pr.customer_id,
        actor_id: me.id, actor_name: me.name, actor_role: me.role, action: "drawing",
        summary: `确认图纸更新为 V${ver}` + (reason ? "（" + reason + "）" : ""),
        from_val: pr.drawing_version ? `V${pr.drawing_version}` : "", to_val: `V${ver}`, created_at: now });
    } catch { }
    return json({ ok: true, version: ver });
  }

  /* ---------- 交接清单：发起 / 确认 / 退回 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/handover$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (pr.status !== "active") return bad("项目已取消");
    if (!can(me, "project.advance") && !can(me, "project.edit")) return bad("当前角色没有发起交接的权限", 403);
    const b = await body();
    const wf = parseWf(pr.workflow) || await workflow(env);
    const from = idxOf(wf, pr.stage), ti = from + 1;
    if (ti >= wf.stages.length) return bad("已是最后阶段，无需交接");
    const canAssignHo = can(me, "project.assign");
    let toUid = canAssignHo ? (Number(b.to_user_id) || 0) : 0;
    if (!toUid) {
      // 按下一阶段岗位自动选择接收人
      const nextRole = wf.stages[ti]?.role;
      if (nextRole) {
        const auto = await q("SELECT u.id FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.active=1 AND (u.role=? OR u.id IN (SELECT user_id FROM user_roles WHERE role_key=?)) ORDER BY u.id LIMIT 1", nextRole, nextRole).first();
        if (auto) toUid = Number(auto.id);
      }
    }
    if (!toUid) return bad("请选择接收人（未匹配到下一岗位的在职员工）");
    if (!(await isActiveEmployee(env, toUid))) return bad("接收人须为在职员工");
    const toUser = await q("SELECT name FROM users WHERE id=?", toUid).first();
    const base = checklistFor(pr.stage);
    if (!base.length) return bad("当前阶段没有配置交接清单");
    const items = Array.isArray(b.items) ? base.map(x => { const f = b.items.find(y => y.key === x.key) || {}; return { ...x, checked: !!f.checked, na: !!f.na, na_reason: String(f.na_reason || "").slice(0, 120) }; }) : base;
    // 不适用必须填原因
    const naNoReason = items.filter(x => x.na && !String(x.na_reason || "").trim());
    if (naNoReason.length) return bad("标记「不适用」请填写原因：" + naNoReason.map(x => x.label).join("、"));
    const isDraft = b.draft === true || b.draft === 1 || b.draft === "true";
    const missing = items.filter(x => x.required && !x.checked && !x.na);
    // 草稿允许存在缺项；正式提交才拦截
    if (!isDraft && missing.length) return bad("还有必填资料未核对：" + missing.map(x => x.label).join("、") + "（可先暂存草稿）");
    const now = nowCN();
    const note = String(b.note || "").trim().slice(0, 300);
    const r = await q("INSERT INTO project_handovers(project_id,from_user_id,from_name,to_user_id,to_name,from_stage,to_stage,checklist_json,status,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      pr.id, me.id, me.name, toUid, toUser?.name || "", pr.stage, wf.stages[ti].key, JSON.stringify(items), isDraft ? "draft" : "pending", note || null, now).run();
    const hid = Number(r.meta.last_row_id);
    await q("INSERT INTO project_nodes(project_id,kind,note,from_stage,to_stage,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)",
      pr.id, "note", "发起交接 → " + (toUser?.name || ""), pr.stage, wf.stages[ti].key, me.id, me.name, now).run();
    await audit(env, me, "project", pr.id, "handover_request", stageName(wf, pr.stage), toUser?.name || "", note);
    if (!isDraft) try { const { notify } = await import("./messaging.js");
      await notify(env, { to_id: toUid, kind: "handover_pending", project_id: pr.id, title: "待接收交接：" + pr.name,
        body: me.name + " 向你发起交接（" + stageName(wf, pr.stage) + " → " + stageName(wf, wf.stages[ti].key) + "），请核对资料后确认", next_step: "确认交接", event_key: "handover:" + hid + ":" + toUid });
    } catch {}
    return json({ ok: true, id: hid });
  }
  /* 更新草稿交接（补齐后再正式提交） */
  if ((mm = p.match(/^\/projects\/(\d+)\/handover\/(\d+)$/)) && m === "PUT") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    const hid = Number(mm[2]);
    const h = await q("SELECT * FROM project_handovers WHERE id=? AND project_id=?", hid, pr.id).first();
    if (!h) return bad("交接记录不存在", 404);
    if (h.status !== "draft") return bad("只有草稿可以修改");
    if (h.from_user_id !== me.id && !can(me, "project.correct")) return bad("只能修改自己发起的交接草稿", 403);
    const b = await body();
    const base = checklistFor(h.from_stage);
    const items = Array.isArray(b.items) ? base.map(x => { const f = b.items.find(y => y.key === x.key) || {}; return { ...x, checked: !!f.checked, na: !!f.na, na_reason: String(f.na_reason || "").slice(0, 120) }; }) : base;
    const naNoReason = items.filter(x => x.na && !String(x.na_reason || "").trim());
    if (naNoReason.length) return bad("标记「不适用」请填写原因：" + naNoReason.map(x => x.label).join("、"));
    const stillDraft = b.draft === true || b.draft === 1 || b.draft === "true";
    if (!stillDraft) { const missing = items.filter(x => x.required && !x.checked && !x.na); if (missing.length) return bad("还有必填资料未核对：" + missing.map(x => x.label).join("、")); }
    await q("UPDATE project_handovers SET checklist_json=?, status=?, note=? WHERE id=?", JSON.stringify(items), stillDraft ? "draft" : "pending", String(b.note || h.note || "").slice(0, 300), hid).run();
    if (!stillDraft && h.to_user_id) { try { const { notify } = await import("./messaging.js");
      await notify(env, { to_id: h.to_user_id, kind: "handover_pending", project_id: pr.id, title: "待接收交接：" + pr.name, body: me.name + " 已提交交接，请核对资料后确认", next_step: "确认交接", event_key: "handover:" + hid + ":" + h.to_user_id }); } catch {} }
    return json({ ok: true, status: stillDraft ? "draft" : "pending" });
  }
  if ((mm = p.match(/^\/projects\/(\d+)\/handover\/(\d+)\/(confirm|reject)$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    const hid = Number(mm[2]), act = mm[3];
    const h = await q("SELECT * FROM project_handovers WHERE id=? AND project_id=?", hid, pr.id).first();
    if (!h) return bad("交接记录不存在", 404);
    if (h.to_user_id !== me.id && !can(me, "project.correct")) return bad("只有接收人可以确认/退回交接", 403);
    if (h.status !== "pending") return bad("该交接已是「" + h.status + "」状态");
    const now = nowCN();
    const wf = parseWf(pr.workflow) || await workflow(env);
    if (act === "confirm") {
      if (pr.stage !== h.from_stage) return bad("项目阶段已变化，该交接已失效，请重新发起");
      if (idxOf(wf, h.to_stage) === wf.stages.length - 1) { const cerr = await validateClose(pr); if (cerr) return bad(cerr); }
      const b = await body();
      // P0-1：接收人即新阶段主责/下一步负责人；订单负责人 owner_id 保持不变
      const assignee = me.id;
      const tDti = idxOf(wf, h.to_stage);
      const stageDue = b.stage_due_at ? String(b.stage_due_at).slice(0, 10) : dueAfter(tDti >= 0 ? wf.stages[tDti].days : 3);
      await q("UPDATE project_handovers SET status='confirmed', decided_at=?, decided_by=? WHERE id=?", now, me.id, hid).run();
      await q("UPDATE projects SET stage=?, assignee_id=?, next_step=?, stage_due_at=?, updated_at=? WHERE id=?", h.to_stage, assignee || null, stageName(wf, h.to_stage), stageDue, now, pr.id).run();
      await q("INSERT INTO project_nodes(project_id,kind,note,from_stage,to_stage,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)",
        pr.id, "stage", "交接确认：" + h.from_name + " → " + me.name, h.from_stage, h.to_stage, me.id, me.name, now).run();
      await audit(env, me, "project", pr.id, "handover_confirm", stageName(wf, h.from_stage), stageName(wf, h.to_stage), "交接清单确认");
      try { const { emitEvent, notify } = await import("./messaging.js");
        await emitEvent(env, { entity: "project", entity_id: pr.id, project_id: pr.id, customer_id: pr.customer_id, actor_id: me.id, actor_name: me.name, actor_role: me.role, action: "handover", summary: "交接确认：" + stageName(wf, h.from_stage) + " → " + stageName(wf, h.to_stage), from_val: stageName(wf, h.from_stage), to_val: stageName(wf, h.to_stage), next_step: stageName(wf, h.to_stage), assignee_id: assignee || null, created_at: now });
        if (assignee) await notify(env, { to_id: assignee, kind: "project_advance", project_id: pr.id, title: pr.name + " → " + stageName(wf, h.to_stage), body: "交接已确认，轮到你推进", next_step: "推进 / 处理", event_key: "project_advance:" + pr.id + ":" + h.to_stage + ":" + assignee + ":" + now });
        if (h.from_user_id) await notify(env, { to_id: h.from_user_id, kind: "handover_confirmed", project_id: pr.id, title: "交接已被确认：" + pr.name, body: me.name + " 已确认接收，交接完成", next_step: "知悉", event_key: "handover_ok:" + hid + ":" + h.from_user_id });
      } catch {}
      return json({ ok: true, stage: h.to_stage });
    }
    const reason = String((await body()).reject_note || "").trim().slice(0, 300);
    if (!reason) return bad("退回请写明缺项或原因");
    await q("UPDATE project_handovers SET status='rejected', reject_note=?, decided_at=?, decided_by=? WHERE id=?", reason, now, me.id, hid).run();
    await audit(env, me, "project", pr.id, "handover_reject", stageName(wf, h.from_stage), stageName(wf, h.to_stage), reason);
    try { const { notify } = await import("./messaging.js");
      if (h.from_user_id) await notify(env, { to_id: h.from_user_id, kind: "handover_rejected", project_id: pr.id, title: "交接被退回：" + pr.name, body: me.name + " 退回交接：" + reason, next_step: "补齐资料后重新交接", event_key: "handover_rej:" + hid + ":" + h.from_user_id });
    } catch {}
    return json({ ok: true, status: "rejected" });
  }

  /* ---------- 安装安排：师傅 / 电话 / 进场时间 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/install-plan$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.advance") && !can(me, "project.edit") && !can(me, "project.close")) return bad("当前角色没有安排安装的权限", 403);
    const b = await body();
    const name = b.installer_name !== undefined ? String(b.installer_name || "").trim().slice(0, 40) : pr.installer_name;
    const phone = b.installer_phone !== undefined ? String(b.installer_phone || "").trim().slice(0, 30) : pr.installer_phone;
    const at = b.install_at !== undefined ? (String(b.install_at || "").trim().slice(0, 20) || null) : pr.install_at;
    await q("UPDATE projects SET installer_name=?, installer_phone=?, install_at=?, updated_at=? WHERE id=?", name || null, phone || null, at, nowCN(), pr.id).run();
    await q("INSERT INTO project_nodes(project_id,kind,note,planned_at,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?)",
      pr.id, "install", "安装安排：" + (name || "未指定师傅") + (phone ? " " + phone : "") + (at ? " · 进场 " + at : ""), at ? String(at).slice(0, 10) : null, me.id, me.name, nowCN()).run();
    await audit(env, me, "project", pr.id, "install_plan", "", (name || "") + " " + (at || ""), "");
    return json({ ok: true, installer_name: name || null, installer_phone: phone || null, install_at: at });
  }

  /* ---------- 结案准备：欠款/归档 ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/close-prep$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.close") && !can(me, "project.edit")) return bad("当前角色没有结案准备的权限", 403);
    const b = await body();
    const sets = [], args = [];
    if (b.balance_amount !== undefined) { sets.push("close_balance_amount=?"); args.push(Number(b.balance_amount) || 0); }
    if (b.balance_reason !== undefined) { sets.push("close_balance_reason=?"); args.push(String(b.balance_reason || "").trim().slice(0, 300) || null); }
    if (b.balance_owner_id !== undefined) { const oid = Number(b.balance_owner_id) || 0; if (oid && !(await isActiveEmployee(env, oid))) return bad("跟进人须为在职员工"); sets.push("close_balance_owner_id=?"); args.push(oid || null); }
    if (b.next_follow_at !== undefined) { sets.push("close_next_follow_at=?"); args.push(String(b.next_follow_at || "").slice(0, 10) || null); }
    if (b.archive_ok !== undefined) { sets.push("archive_ok=?"); args.push(b.archive_ok ? 1 : 0); }
    if (b.archive_items !== undefined) {
      const list = Array.isArray(b.archive_items) ? b.archive_items : [];
      const m2 = {};
      for (const it of ARCHIVE_ITEMS) { const f = list.find(x => x.key === it.key); if (f) m2[it.key] = { status: f.status === "na" ? "na" : (f.status === "done" ? "done" : ""), reason: String(f.reason || "").slice(0, 120) }; }
      sets.push("archive_items=?"); args.push(JSON.stringify(m2));
    }
    if (!sets.length) return bad("没有要更新的内容");
    sets.push("updated_at=?"); args.push(nowCN());
    await q("UPDATE projects SET " + sets.join(",") + " WHERE id=?", ...args, pr.id).run();
    await audit(env, me, "project", pr.id, "close_prep", "", JSON.stringify(b).slice(0, 150), "");
    return json({ ok: true });
  }

  /* ---------- 资料附件登记（沿用 attachments） ---------- */
  if ((mm = p.match(/^\/projects\/(\d+)\/attach$/)) && m === "POST") {
    const pr = await loadProject(env, me, Number(mm[1]), can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    if (!can(me, "project.edit") && !can(me, "project.drawing")) return bad("当前角色没有上传资料的权限", 403);
    const b = await body();
    const kind = String(b.kind || ""); if (!["contract", "acceptance", "other"].includes(kind)) return bad("资料类型不对");
    const key = String(b.key || ""); if (!key) return bad("请先上传文件");
    if (!(await q("SELECT key FROM photos WHERE key=? UNION SELECT photo_key FROM deliveries WHERE photo_key=?", key, key).first())) return bad("文件不存在，请重新上传");
    const now = nowCN();
    await q("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('project',?,?,?,?,?,?,?,?,?,?)",
      pr.id, kind, null, key, b.mime || "image/jpeg", Number(b.size) || 0, String(b.note || "").trim().slice(0, 200) || null, me.id, me.name, now).run();
    await audit(env, me, "project", pr.id, "attach", "", kind, b.note || "");
    return json({ ok: true });
  }


  return null;
}