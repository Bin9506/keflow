// 设计中心模块：量房记录 / 设计任务 / 方案版本（规划 10.1、10.2）
// 方案文件先走现有 /upload 接口拿到 key，这里只保存 key，不处理文件本体。
import { isActiveEmployee } from "./projects.js";
import { scopeSqlFor, scopeUserIds } from "./scope.js";

const VISIT_STATUS = ["planned", "done", "cancelled"];
const TASK_STATUS = ["todo", "accepted", "in_progress", "revision", "confirm_pending", "confirmed", "done"];

const canSeeAll = (me, can) => can(me, "project.view_all") || can(me, "cust.view_all");
const canEdit = (me, can) => can(me, "cust.edit") || can(me, "project.create");

// 非全店权限时的可见范围：自己负责/创建，或自己客户、参与项目（负责人/创建人/问题单参与人/交接接收人）
/* own = 客户负责人按共用数据范围（仅本人 / 指定人员 / 团队 / 部门，见 src/scope.js）的 SQL 片段；其余条件仍是本人参与 */
const TASK_SCOPE = (own) => `(t.designer_id=? OR t.created_by=? OR ${own} OR p.owner_id=? OR p.assignee_id=? OR p.created_by=?
  OR EXISTS(SELECT 1 FROM issues i WHERE i.project_id=t.project_id AND (i.assignee_id=? OR i.helper_id=? OR i.created_by=?))
  OR EXISTS(SELECT 1 FROM project_handovers h WHERE h.project_id=t.project_id AND h.to_user_id=?))`;
const VISIT_SCOPE = (own) => `(v.measurer_id=? OR v.created_by=? OR ${own} OR p.owner_id=? OR p.assignee_id=? OR p.created_by=?
  OR EXISTS(SELECT 1 FROM issues i WHERE i.project_id=v.project_id AND (i.assignee_id=? OR i.helper_id=? OR i.created_by=?))
  OR EXISTS(SELECT 1 FROM project_handovers h WHERE h.project_id=v.project_id AND h.to_user_id=?))`;
const scopeOf = (me) => scopeSqlFor(me, { col: "c.owner_id" });
const scopeArgs = (me) => { const sc = scopeOf(me); return [me.id, me.id, ...sc.args, me.id, me.id, me.id, me.id, me.id, me.id, me.id]; };
const ownCustomer = (me, cowner) => (scopeUserIds(me) || [me.id]).includes(Number(cowner));

async function isProjectParticipant(env, projectId, meId) {
  if (!projectId) return false;
  const part = await env.DB.prepare("SELECT 1 FROM issues WHERE project_id=? AND (assignee_id=? OR helper_id=? OR created_by=?) LIMIT 1")
    .bind(projectId, meId, meId, meId).first();
  if (part) return true;
  return !!(await env.DB.prepare("SELECT 1 FROM project_handovers WHERE project_id=? AND to_user_id=? LIMIT 1").bind(projectId, meId).first());
}

async function loadTask(env, me, id, can) {
  const t = await env.DB.prepare(`SELECT t.*, c.owner_id cowner, p.owner_id powner, p.assignee_id passignee, p.created_by pcreated
    FROM design_tasks t JOIN customers c ON c.id=t.customer_id LEFT JOIN projects p ON p.id=t.project_id
    WHERE t.id=?`).bind(id).first();
  if (!t) return null;
  if (canSeeAll(me, can)) return t;
  const own = t.designer_id === me.id || t.created_by === me.id || ownCustomer(me, t.cowner) ||
    t.powner === me.id || t.passignee === me.id || t.pcreated === me.id;
  return (own || (await isProjectParticipant(env, t.project_id, me.id))) ? t : null;
}

async function loadVisit(env, me, id, can) {
  const v = await env.DB.prepare(`SELECT v.*, c.owner_id cowner, p.owner_id powner, p.assignee_id passignee, p.created_by pcreated
    FROM measure_visits v JOIN customers c ON c.id=v.customer_id LEFT JOIN projects p ON p.id=v.project_id
    WHERE v.id=?`).bind(id).first();
  if (!v) return null;
  if (canSeeAll(me, can)) return v;
  const own = v.measurer_id === me.id || v.created_by === me.id || ownCustomer(me, v.cowner) ||
    v.powner === me.id || v.passignee === me.id || v.pcreated === me.id;
  return (own || (await isProjectParticipant(env, v.project_id, me.id))) ? v : null;
}

export async function designRoutes(ctx) {
  const { req, env, url, p, m, me, body, can, bad, json, audit, nowCN } = ctx;
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);

  /* ---------- 量房记录 ---------- */
  if (p === "/measure-visits" && m === "GET") {
    const where = ["1=1"], args = [];
    if (!canSeeAll(me, can)) { where.push(VISIT_SCOPE(scopeOf(me).sql)); args.push(...scopeArgs(me)); }
    const cid = Number(url.searchParams.get("customer_id")) || 0;
    const pid = Number(url.searchParams.get("project_id")) || 0;
    const st = String(url.searchParams.get("status") || "").trim();
    if (cid) { where.push("v.customer_id=?"); args.push(cid); }
    if (pid) { where.push("v.project_id=?"); args.push(pid); }
    if (st) { if (!VISIT_STATUS.includes(st)) return bad("量房状态不合法"); where.push("v.status=?"); args.push(st); }
    const rows = await q(`SELECT v.*, c.name customer_name, u.name measurer_name, p.name project_name
      FROM measure_visits v JOIN customers c ON c.id=v.customer_id
      LEFT JOIN users u ON u.id=v.measurer_id LEFT JOIN projects p ON p.id=v.project_id
      WHERE ${where.join(" AND ")} ORDER BY v.visit_at DESC, v.id DESC LIMIT 500`, ...args).all();
    return json({ rows: rows.results || [] });
  }

  if (p === "/measure-visits" && m === "POST") {
    if (!canEdit(me, can)) return bad("当前角色没有预约量房的权限", 403);
    const b = await body();
    const cid = Number(b.customer_id) || 0;
    const c = await q("SELECT id,name FROM customers WHERE id=? AND deleted_at IS NULL", cid).first();
    if (!c) return bad("客户不存在或已在回收站", 404);
    let pid = Number(b.project_id) || 0;
    if (pid) {
      const pr = await q("SELECT id,customer_id FROM projects WHERE id=?", pid).first();
      if (!pr) return bad("项目不存在", 404);
      if (pr.customer_id !== cid) return bad("项目不属于该客户");
    }
    const status = String(b.status || "planned");
    if (!VISIT_STATUS.includes(status)) return bad("量房状态不合法");
    const measurerId = Number(b.measurer_id) || 0;
    if (measurerId && !(await isActiveEmployee(env, measurerId))) return bad("量房人员不存在或已离职");
    const now = nowCN();
    const r = await q(`INSERT INTO measure_visits(customer_id,project_id,visit_at,address,measurer_id,contact,note,status,done_at,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, cid, pid || null, String(b.visit_at || "").trim().slice(0, 20) || null,
      String(b.address || "").trim().slice(0, 200) || null, measurerId || null,
      String(b.contact || "").trim().slice(0, 60) || null, String(b.note || "").trim().slice(0, 500) || null,
      status, status === "done" ? now : null, me.id, now).run();
    const id = Number(r.meta.last_row_id);
    await audit(env, me, "measure_visit", id, "create", "", status, b.note || "");
    try { const { spawnAutoTasks } = await import("./tasks.js");
      const cu = await one("SELECT owner_id,name FROM customers WHERE id=?", cid);
      await spawnAutoTasks({ all: (sql, ...a) => all(sql, ...a), one: (sql, ...a) => one(sql, ...a), run: (sql, ...a) => run(sql, ...a) },
        status === "done" ? "measure_done" : "measure_booked",
        { owner_id: measurerId || me.id, customer_id: cid, project_id: pid || 0, created_by: me.id,
          note: status === "done" ? `客户「${cu ? cu.name : ""}」量房已完成，请制作方案` : `客户「${cu ? cu.name : ""}」已预约量房（${String(b.visit_at || "").slice(0, 16)}），请确认量房时间` }, now);
    } catch (e) { }
    return json({ ok: true, id });
  }

  let mm;
  if ((mm = p.match(/^\/measure-visits\/(\d+)$/)) && m === "PATCH") {
    const v = await loadVisit(env, me, Number(mm[1]), can);
    if (!v) return bad("量房记录不存在，或你没有权限查看", 404);
    if (!canEdit(me, can) && v.measurer_id !== me.id && v.created_by !== me.id) return bad("没有修改量房记录的权限", 403);
    const b = await body();
    const sets = [], args = [];
    if (b.visit_at !== undefined) { sets.push("visit_at=?"); args.push(String(b.visit_at || "").trim().slice(0, 20) || null); }
    if (b.address !== undefined) { sets.push("address=?"); args.push(String(b.address || "").trim().slice(0, 200) || null); }
    if (b.measurer_id !== undefined) {
      const mid = Number(b.measurer_id) || 0;
      if (mid && !(await isActiveEmployee(env, mid))) return bad("量房人员不存在或已离职");
      sets.push("measurer_id=?"); args.push(mid || null);
    }
    if (b.contact !== undefined) { sets.push("contact=?"); args.push(String(b.contact || "").trim().slice(0, 60) || null); }
    if (b.note !== undefined) { sets.push("note=?"); args.push(String(b.note || "").trim().slice(0, 500) || null); }
    if (b.status !== undefined) {
      const st = String(b.status);
      if (!VISIT_STATUS.includes(st)) return bad("量房状态不合法");
      sets.push("status=?"); args.push(st);
      sets.push("done_at=?"); args.push(st === "done" ? (v.done_at || nowCN()) : null);
    }
    if (!sets.length) return bad("没有要修改的内容");
    await q(`UPDATE measure_visits SET ${sets.join(",")} WHERE id=?`, ...args, v.id).run();
    const newStatus = b.status !== undefined ? String(b.status) : v.status;
    await audit(env, me, "measure_visit", v.id, newStatus !== v.status ? "status" : "edit", v.status, newStatus, b.note || "");
    return json({ ok: true });
  }

  /* ---------- 设计任务 ---------- */
  if (p === "/design-tasks" && m === "GET") {
    const where = ["1=1"], args = [];
    if (!canSeeAll(me, can)) { where.push(TASK_SCOPE(scopeOf(me).sql)); args.push(...scopeArgs(me)); }
    const cid = Number(url.searchParams.get("customer_id")) || 0;
    const pid = Number(url.searchParams.get("project_id")) || 0;
    const did = Number(url.searchParams.get("designer_id")) || 0;
    const st = String(url.searchParams.get("status") || "").trim();
    if (cid) { where.push("t.customer_id=?"); args.push(cid); }
    if (pid) { where.push("t.project_id=?"); args.push(pid); }
    if (did) { where.push("t.designer_id=?"); args.push(did); }
    if (st) { if (!TASK_STATUS.includes(st)) return bad("任务状态不合法"); where.push("t.status=?"); args.push(st); }
    const rows = await q(`SELECT t.*, c.name customer_name, p.name project_name, u.name designer_name, cu.name created_name,
        (SELECT COUNT(*) FROM design_versions dv WHERE dv.task_id=t.id) version_count
      FROM design_tasks t JOIN customers c ON c.id=t.customer_id
      LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN users u ON u.id=t.designer_id LEFT JOIN users cu ON cu.id=t.created_by
      WHERE ${where.join(" AND ")} ORDER BY t.id DESC LIMIT 500`, ...args).all();
    return json({ rows: rows.results || [] });
  }

  if (p === "/design-tasks" && m === "POST") {
    if (!canEdit(me, can)) return bad("当前角色没有创建设计任务的权限", 403);
    const b = await body();
    const cid = Number(b.customer_id) || 0;
    const c = await q("SELECT id,name FROM customers WHERE id=? AND deleted_at IS NULL", cid).first();
    if (!c) return bad("客户不存在或已在回收站", 404);
    let pid = Number(b.project_id) || 0;
    if (pid) {
      const pr = await q("SELECT id,customer_id FROM projects WHERE id=?", pid).first();
      if (!pr) return bad("项目不存在", 404);
      if (pr.customer_id !== cid) return bad("项目不属于该客户");
    }
    const designerId = Number(b.designer_id) || 0;
    if (!designerId) return bad("请选择设计师");
    if (!(await isActiveEmployee(env, designerId))) return bad("设计师必须是在职员工");
    const title = String(b.title || "").trim().slice(0, 100);
    if (!title) return bad("请填写任务标题");
    const now = nowCN();
    const prefix = "SJ" + now.slice(0, 7).replace("-", "");
    const last = await q("SELECT code FROM design_tasks WHERE code LIKE ? ORDER BY length(code) DESC, code DESC LIMIT 1", prefix + "%").first();
    let seq = 1;
    if (last && last.code) { const n = Number(String(last.code).slice(prefix.length)); if (n > 0) seq = n + 1; }
    const code = prefix + String(seq).padStart(3, "0");
    const r = await q(`INSERT INTO design_tasks(code,customer_id,project_id,designer_id,title,status,due_at,accepted_at,finished_at,note,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, code, cid, pid || null, designerId, title, "todo",
      String(b.due_at || "").trim().slice(0, 10) || null, null, null,
      String(b.note || "").trim().slice(0, 500) || null, me.id, now, now).run();
    const id = Number(r.meta.last_row_id);
    await audit(env, me, "design_task", id, "create", "", "todo", title);
    return json({ ok: true, id, code });
  }

  if ((mm = p.match(/^\/design-tasks\/(\d+)\/versions$/)) && m === "GET") {
    const t = await loadTask(env, me, Number(mm[1]), can);
    if (!t) return bad("设计任务不存在，或你没有权限查看", 404);
    const rows = await q(`SELECT dv.*, u.name creator_name FROM design_versions dv
      LEFT JOIN users u ON u.id=dv.created_by WHERE dv.task_id=? ORDER BY dv.version DESC, dv.id DESC`, t.id).all();
    return json({ rows: rows.results || [] });
  }

  if ((mm = p.match(/^\/design-tasks\/(\d+)\/versions$/)) && m === "POST") {
    const t = await loadTask(env, me, Number(mm[1]), can);
    if (!t) return bad("设计任务不存在，或你没有权限查看", 404);
    if (t.designer_id !== me.id && !can(me, "project.assign") && !canEdit(me, can)) return bad("没有上传方案版本的权限", 403);
    const b = await body();
    const fileKey = String(b.file_key || "").trim();
    if (!fileKey) return bad("请先上传方案文件");
    if (fileKey.length > 200) return bad("文件标识过长");
    const last = await q("SELECT MAX(version) v FROM design_versions WHERE task_id=?", t.id).first();
    const version = (Number(last && last.v) || 0) + 1;
    const r = await q(`INSERT INTO design_versions(task_id,version,file_key,note,created_by,created_at) VALUES(?,?,?,?,?,?)`,
      t.id, version, fileKey, String(b.note || "").trim().slice(0, 500) || null, me.id, nowCN()).run();
    await audit(env, me, "design_task", t.id, "version", "", "V" + version, b.note || "");
    return json({ ok: true, id: Number(r.meta.last_row_id), version });
  }

  if ((mm = p.match(/^\/design-tasks\/(\d+)$/)) && m === "PATCH") {
    const t = await loadTask(env, me, Number(mm[1]), can);
    if (!t) return bad("设计任务不存在，或你没有权限查看", 404);
    const privileged = canEdit(me, can);
    if (!privileged && t.designer_id !== me.id) return bad("没有修改该设计任务的权限", 403);
    const b = await body();
    const sets = [], args = [];
    if (b.due_at !== undefined) { sets.push("due_at=?"); args.push(String(b.due_at || "").trim().slice(0, 10) || null); }
    if (b.note !== undefined) { sets.push("note=?"); args.push(String(b.note || "").trim().slice(0, 500) || null); }
    if (b.designer_id !== undefined) {
      if (!privileged) return bad("只有管理员能更换负责人", 403);
      const did = Number(b.designer_id) || 0;
      if (!did) return bad("请选择设计师");
      if (!(await isActiveEmployee(env, did))) return bad("设计师必须是在职员工");
      sets.push("designer_id=?"); args.push(did);
    }
    if (!sets.length) return bad("没有要修改的内容");
    sets.push("updated_at=?"); args.push(nowCN());
    await q(`UPDATE design_tasks SET ${sets.join(",")} WHERE id=?`, ...args, t.id).run();
    await audit(env, me, "design_task", t.id, "edit", "", JSON.stringify({ due_at: b.due_at, designer_id: b.designer_id, note: b.note }).slice(0, 150), b.note || "");
    return json({ ok: true });
  }

  /* ---------- 状态流转 ---------- */
  const TRANS = {
    accept:           { from: ["todo"], to: "accepted",       at: "accepted_at",  allow: (t) => t.designer_id === me.id || can(me, "project.assign") },
    start:            { from: ["accepted", "revision"], to: "in_progress",          allow: (t) => t.designer_id === me.id || can(me, "project.assign") },
    submit:           { from: ["in_progress"], to: "confirm_pending",                 allow: (t) => t.designer_id === me.id || can(me, "project.assign") },
    "request-revision": { from: ["confirm_pending"], to: "revision", needNote: true, allow: (t) => t.designer_id === me.id || can(me, "project.assign") || can(me, "cust.edit") || can(me, "project.advance") },
    confirm:          { from: ["confirm_pending"], to: "confirmed",                    allow: () => can(me, "project.advance") || can(me, "cust.edit") },
    finish:           { from: ["confirmed"], to: "done", at: "finished_at",           allow: (t) => t.designer_id === me.id || can(me, "project.assign") || can(me, "project.advance") || can(me, "cust.edit") },
  };
  if ((mm = p.match(/^\/design-tasks\/(\d+)\/(accept|start|submit|request-revision|confirm|finish)$/)) && m === "POST") {
    const t = await loadTask(env, me, Number(mm[1]), can);
    if (!t) return bad("设计任务不存在，或你没有权限查看", 404);
    const tr = TRANS[mm[2]];
    if (!tr.allow(t)) return bad("没有操作该设计任务的权限", 403);
    if (!tr.from.includes(t.status)) return bad(`当前状态「${t.status}」不能执行该操作`);
    const b = await body();
    if (tr.needNote && !String(b.note || "").trim()) return bad("请填写修改意见");
    const now = nowCN();
    const sets = ["status=?", "updated_at=?"], args = [tr.to, now];
    if (tr.at) { sets.push(`${tr.at}=?`); args.push(now); }
    if (tr.needNote) { sets.push("note=?"); args.push(String(b.note || "").trim().slice(0, 500)); }
    await q(`UPDATE design_tasks SET ${sets.join(",")} WHERE id=?`, ...args, t.id).run();
    await audit(env, me, "design_task", t.id, mm[2].replace(/-/g, "_"), t.status, tr.to, b.note || "");
    if (mm[2] === "finish") { try { const { spawnAutoTasks } = await import("./tasks.js");
      const cu = await one("SELECT owner_id,name FROM customers WHERE id=?", t.customer_id);
      await spawnAutoTasks({ all: (sql, ...a) => all(sql, ...a), one: (sql, ...a) => one(sql, ...a), run: (sql, ...a) => run(sql, ...a) },
        "design_done", { owner_id: (cu && cu.owner_id) || me.id, customer_id: t.customer_id, project_id: t.project_id || 0, created_by: me.id,
          note: `客户「${cu ? cu.name : ""}」方案已完成，请邀约客户到店沟通` }, now);
    } catch (e) { } }
    return json({ ok: true, status: tr.to });
  }

  return null;
}