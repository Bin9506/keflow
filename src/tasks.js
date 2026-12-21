// 统一任务中心 + 自动任务规则（规划第九节）
// 任务来源两种：手工新建（POST /tasks，event_key 为空）与业务事件自动生成（spawnAutoTasks，event_key 唯一去重）。
// 状态：pending 待接收 → accepted 已接收 → doing 处理中 → confirm 待确认 → done 已完成；cancelled 已取消（终态）。
// 超期：due_at 早于今天且未完成/未取消，输出为独立字段 overdue，不改 status。
// 数据范围：scope=mine 只看我是负责人或协同人的；scope=all 需 project.view_all 或 issue.view_all，否则自动降级为 mine。
// 每次流转写 task_logs + audit(entity='task')；换人/待确认时用 messaging.notify 给相关人发站内消息。
import { notify } from "./messaging.js";
import { isActiveEmployee } from "./projects.js";

const STATUS = ["pending", "accepted", "doing", "confirm", "done", "cancelled"];
const OPEN = ["pending", "accepted", "doing", "confirm"];
const PRIORITY = ["low", "normal", "high"];
const RULE_FALLBACK = { enabled: 1, due_days: 3 };   // 规则表里没有该事件时：默认启用、3 天后到期
const nowISO = () => new Date(Date.now() + 8 * 3600e3).toISOString().replace("Z", "+08:00").slice(0, 19) + "+08:00";
const dayCN = (d = 0) => new Date(Date.now() + 8 * 3600e3 - d * 86400e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400e3).toISOString().slice(0, 10);
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const dayOf = (v) => { const s = str(v, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const collabOf = (t) => { try { const a = JSON.parse(t?.collaborators || "[]"); return Array.isArray(a) ? a.map(Number).filter(Boolean) : []; } catch { return []; } };
const isMember = (t, uid) => Number(t?.owner_id) === Number(uid) || collabOf(t).includes(Number(uid));
/* 对外输出：collaborators 转数组，补 overdue（不改 status） */
const pub = (t, today) => ({ ...t, collaborators: collabOf(t),
  overdue: OPEN.includes(t.status) && !!t.due_at && String(t.due_at).slice(0, 10) < today });
/* 编号：RW + 年月 + 3 位序号（仿 quote_sheets.nextCode） */
const nextCode = async (one, now) => {
  const yyyymm = String(now).slice(0, 7).replace("-", "");
  const mx = await one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM tasks WHERE code LIKE ?", `RW${yyyymm}%`);
  return `RW${yyyymm}${String(Number(mx?.n || 0) + 1).padStart(3, "0")}`;
};

/** 业务事件 → 自动生成任务。db 为已绑定的 { all, one, run }；now 为 ISO 时间（可省略）。
 *  payload: { owner_id, customer_id, project_id, factory_order_id, title, note, created_by }
 *  event_key = `${event}:${customer_id||0}:${project_id||0}:${factory_order_id||0}`，INSERT OR IGNORE 保证同一业务事件只生成一次；
 *  规则不存在默认启用、due_days=3；规则停用则不生成。返回 { created, id }。 */
export async function spawnAutoTasks(db, event, payload = {}, now) {
  const ev = str(event, 40);
  if (!ev) return { created: false, id: 0 };
  const cid = idOf(payload.customer_id), pid = idOf(payload.project_id), foid = idOf(payload.factory_order_id);
  const ownerId = idOf(payload.owner_id), createdBy = idOf(payload.created_by);
  const rule = await db.one("SELECT title,due_days,enabled FROM task_rules WHERE event=?", ev) || RULE_FALLBACK;
  if (!Number(rule.enabled)) return { created: false, id: 0 };
  const key = `${ev}:${cid || 0}:${pid || 0}:${foid || 0}`;
  const nowStr = now || nowISO();
  const due = addDays(nowStr.slice(0, 10), Math.max(0, Number(rule.due_days) || 0));
  const title = str(payload.title, 100) || str(rule.title, 100) || ev;
  let id = 0, code = "";
  for (let i = 0; i < 5 && !id; i++) {
    code = await nextCode(db.one, nowStr);
    await db.run(`INSERT OR IGNORE INTO tasks(code,type,customer_id,project_id,factory_order_id,created_by,owner_id,collaborators,priority,title,note,status,event_key,due_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code, ev, cid, pid, foid, createdBy, ownerId, "[]", "normal", title, str(payload.note, 500) || null, "pending", key, due, nowStr, nowStr);
    const row = await db.one("SELECT id,code FROM tasks WHERE event_key=?", key);
    if (!row) continue;                         // 编号撞 UNIQUE 被忽略：换下一个编号重试
    if (row.code !== code) return { created: false, id: Number(row.id) };   // 同一业务事件已生成过
    id = Number(row.id);
  }
  if (!id) return { created: false, id: 0 };
  if (ownerId && createdBy !== ownerId) {
    // notify 需要 env.DB.prepare().bind().run() 的形状，这里用 db.run 包一层
    const shim = { DB: { prepare: (sql) => ({ bind: (...a) => ({ run: () => db.run(sql, ...a) }) }) } };
    await notify(shim, { to_id: ownerId, kind: "task", project_id: pid, title: `新任务：${title}`,
      body: str(payload.note, 200) || "系统按规则自动生成，请及时处理", next_step: "接收并处理", event_key: `task_spawn:${id}` });
  }
  return { created: true, id };
}

export async function taskRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, all, one, run } = ctx;
  const canAll = () => can(me, "project.view_all") || can(me, "issue.view_all");
  const canAssign = () => can(me, "project.assign") || can(me, "cust.assign");
  const canConfirm = (t) => Number(t.created_by) === me.id || canAssign() || canAll();
  // settings.manage 为规划权限点（主开发接入时加入 PERM_DEF）；在此之前回退到「角色管理」，避免规则无人可管
  const canRules = () => can(me, "settings.manage") || can(me, "role.manage");
  const deny = (msg = "当前角色没有该权限") => bad(msg, 403);
  const SELECT = `SELECT t.*, c.name customer_name, u.name owner_name, cu.name creator_name
    FROM tasks t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.owner_id LEFT JOIN users cu ON cu.id=t.created_by`;
  const load = (id) => one(`${SELECT} WHERE t.id=?`, id);
  const log = (id, action, note) => run("INSERT INTO task_logs(task_id,at,user_id,action,note) VALUES(?,?,?,?,?)", id, nowCN(), me.id, action, str(note, 500) || null);
  /* 站内消息：只发给不是操作人本人的对象 */
  const msg = (t, toId, title, text, key, nextStep) => (toId && Number(toId) !== me.id)
    ? notify(env, { to_id: Number(toId), kind: "task", project_id: t.project_id, title, body: text, next_step: nextStep, event_key: key })
    : Promise.resolve(false);

  /* ---------- 列表 ---------- */
  if (p === "/tasks" && m === "GET") {
    const useAll = url.searchParams.get("scope") === "all" && canAll();   // 无权限自动降级为 mine
    const where = [], args = [];
    if (!useAll) {
      where.push("(t.owner_id=? OR EXISTS (SELECT 1 FROM json_each(t.collaborators) j WHERE j.value=?))");
      args.push(me.id, me.id);
    }
    const st = str(url.searchParams.get("status"), 20);
    if (st) { if (!STATUS.includes(st)) return bad("状态取值不对"); where.push("t.status=?"); args.push(st); }
    const cid = idOf(url.searchParams.get("customer_id"));
    if (cid) { where.push("t.customer_id=?"); args.push(cid); }
    const rows = await all(`${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY CASE WHEN t.status IN ('done','cancelled') THEN 1 ELSE 0 END,
        CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
        CASE WHEN t.due_at IS NULL THEN 1 ELSE 0 END, t.due_at, t.id DESC
      LIMIT 500`, ...args);
    const today = dayCN();
    return json({ rows: rows.map((t) => pub(t, today)), scope: useAll ? "all" : "mine", can_all: canAll(), today });
  }

  /* ---------- 手工新建（需 project.edit 或 cust.edit） ---------- */
  if (p === "/tasks" && m === "POST") {
    if (!can(me, "project.edit") && !can(me, "cust.edit")) return deny("当前角色没有「新建任务」权限");
    const b = await body();
    const title = str(b.title, 100);
    if (!title) return bad("请填写任务标题");
    const cid = idOf(b.customer_id), pid = idOf(b.project_id), foid = idOf(b.factory_order_id);
    if (cid) { const c = await one("SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", cid); if (!c) return bad("客户不存在或已在回收站", 404); }
    if (pid) {
      const pr = await one("SELECT id,customer_id FROM projects WHERE id=?", pid);
      if (!pr) return bad("关联项目不存在", 404);
      if (cid && Number(pr.customer_id) !== cid) return bad("关联项目不属于该客户");
    }
    const ownerId = b.owner_id === undefined || b.owner_id === null || b.owner_id === "" ? me.id : idOf(b.owner_id);
    if (!ownerId) return bad("负责人不存在");
    if (ownerId !== me.id && !(await isActiveEmployee(env, ownerId))) return bad("负责人须为在职员工");
    const collab = [...new Set((Array.isArray(b.collaborators) ? b.collaborators : []).map(idOf).filter((x) => x && x !== ownerId))];
    const priority = PRIORITY.includes(b.priority) ? b.priority : "normal";
    const due = dayOf(b.due_at);
    const now = nowCN();
    let id = 0, code = "";
    for (let i = 0; i < 5 && !id; i++) {
      code = await nextCode(one, now);
      try {
        const r = await run(`INSERT INTO tasks(code,type,customer_id,project_id,factory_order_id,created_by,owner_id,collaborators,priority,title,note,status,due_at,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          code, str(b.type, 30) || "manual", cid, pid, foid, me.id, ownerId, JSON.stringify(collab), priority, title,
          str(b.note, 500) || null, "pending", due, now, now);
        id = Number(r.meta.last_row_id);
      } catch (e) { if (!/UNIQUE/.test(String(e.message || e))) throw e; }
    }
    if (!id) return bad("任务编号生成失败，请重试", 500);
    await log(id, "create", b.note);
    await audit(env, me, "task", id, "create", "", "pending", title);
    if (ownerId !== me.id) await msg({ id, project_id: pid }, ownerId, `新任务：${title}`, `${me.name} 把任务指派给你`, `task:${id}:assign`, "接收并处理");
    return json({ ok: true, id, code, status: "pending" });
  }

  let mm;
  /* ---------- 流转：接单 / 开始 / 完成（doing→confirm 提交，confirm→done 确认）/ 取消 ---------- */
  if ((mm = p.match(/^\/tasks\/(\d+)\/(accept|start|complete|cancel)$/)) && m === "POST") {
    const t = await load(Number(mm[1]));
    if (!t) return bad("任务不存在", 404);
    const act = mm[2], mine = isMember(t, me.id), creator = Number(t.created_by) === me.id;
    const b = await body();
    const note = str(b.note, 500);
    const hint = "只有负责人、协同人、创建人或 有派单权限的人可以操作";
    let to = "";
    if (act === "accept" || act === "start") {
      if (!(mine || canAssign())) return deny(hint);                      // 先验权限，再看状态
      const need = act === "accept" ? "pending" : "accepted";
      if (t.status !== need) return bad(`当前状态「${t.status}」不能${act === "accept" ? "接单" : "开始"}`);
      to = act === "accept" ? "accepted" : "doing";
    } else if (act === "complete") {
      if (t.status === "doing") { if (!(mine || canAssign())) return deny(hint); to = "confirm"; }
      else if (t.status === "confirm") { if (!canConfirm(t)) return deny(hint); to = "done"; }
      else return bad(`当前状态「${t.status}」不能完成`);
    } else {
      if (t.status === "done" || t.status === "cancelled") return bad("任务已结束，不能再取消");
      if (!(mine || creator || canAssign())) return deny(hint);
      to = "cancelled";
    }
    const now = nowCN();
    await run("UPDATE tasks SET status=?,done_at=?,updated_at=? WHERE id=?", to, to === "done" ? now : t.done_at, now, t.id);
    await log(t.id, act, note);
    await audit(env, me, "task", t.id, act, t.status, to, note || t.title);
    const full = t.customer_name ? `${t.customer_name} · ${t.title}` : t.title;
    if (to === "confirm") await msg(t, t.created_by, `任务待确认：${t.title}`, `${me.name} 已完成「${full}」，请确认`, `task:${t.id}:confirm:${me.id}`, "确认完成");
    else if (to === "done") await msg(t, t.owner_id, `任务已完成：${t.title}`, `${me.name} 已确认「${full}」完成${note ? "：" + note : ""}`, `task:${t.id}:done`, "知悉");
    else if (to === "cancelled") await msg(t, t.owner_id, `任务已取消：${t.title}`, `${me.name} 取消了任务${note ? "：" + note : ""}`, `task:${t.id}:cancel`, "知悉");
    return json({ ok: true, id: t.id, status: to });
  }

  /* ---------- 转交：换负责人 + 说明，任务回到待接收 ---------- */
  if ((mm = p.match(/^\/tasks\/(\d+)\/transfer$/)) && m === "POST") {
    const t = await load(Number(mm[1]));
    if (!t) return bad("任务不存在", 404);
    if (t.status === "done" || t.status === "cancelled") return bad("已结束的任务不能转交");
    if (!isMember(t, me.id) && !canAssign()) return deny("只有负责人、协同人或 有派单权限的人可以转交");
    const b = await body();
    const to = idOf(b.owner_id), note = str(b.note, 500);
    if (!to) return bad("请选择新负责人");
    if (!note) return bad("请填写转交说明");
    if (to === Number(t.owner_id)) return bad("新负责人与当前负责人相同");
    if (!(await isActiveEmployee(env, to))) return bad("新负责人须为在职员工");
    const nu = await one("SELECT name FROM users WHERE id=?", to);
    const collab = JSON.stringify(collabOf(t).filter((x) => x !== to));
    await run("UPDATE tasks SET owner_id=?,collaborators=?,status='pending',updated_at=? WHERE id=?", to, collab, nowCN(), t.id);
    await log(t.id, "transfer", `转交给 ${nu?.name || to}：${note}`);
    await audit(env, me, "task", t.id, "transfer", t.owner_id, to, note);
    await msg(t, to, `任务转交给你：${t.title}`, `${me.name} 把任务转交给你${note ? "：" + note : ""}`, `task:${t.id}:transfer:${to}`, "接收并处理");
    return json({ ok: true, id: t.id, status: "pending", owner_id: to });
  }

  /* ---------- 自动任务规则 ---------- */
  if (p === "/task-rules" && m === "GET") {
    const rows = await all("SELECT * FROM task_rules ORDER BY id");
    return json({ rows, can_manage: canRules() });
  }
  if ((mm = p.match(/^\/task-rules\/(\d+)$/)) && m === "PATCH") {
    if (!canRules()) return deny("当前角色没有「规则管理」权限");
    const r = await one("SELECT * FROM task_rules WHERE id=?", Number(mm[1]));
    if (!r) return bad("规则不存在", 404);
    const b = await body();
    const sets = [], args = [], changed = [];
    if (b.enabled !== undefined) {
      const v = b.enabled ? 1 : 0;
      if (v !== Number(r.enabled)) { sets.push("enabled=?"); args.push(v); changed.push(`启用 ${r.enabled}→${v}`); }
    }
    if (b.due_days !== undefined) {
      const v = Math.trunc(Number(b.due_days));
      if (!Number.isFinite(v) || v < 0 || v > 365) return bad("天数须为 0~365 的整数");
      if (v !== Number(r.due_days)) { sets.push("due_days=?"); args.push(v); changed.push(`天数 ${r.due_days}→${v}`); }
    }
    if (b.title !== undefined) {
      const v = str(b.title, 100);
      if (!v) return bad("规则标题不能为空");
      if (v !== r.title) { sets.push("title=?"); args.push(v); changed.push(`标题 ${r.title}→${v}`); }
    }
    if (!sets.length) return bad("没有要修改的内容");
    await run(`UPDATE task_rules SET ${sets.join(",")} WHERE id=?`, ...args, r.id);
    await audit(env, me, "task_rule", r.id, "update", r.event, "", changed.join("；"));
    return json({ ok: true, rule: await one("SELECT * FROM task_rules WHERE id=?", r.id) });
  }

  return null;
}
