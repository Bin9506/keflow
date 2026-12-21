// 交付 V2：站内消息 + 老板实时动态（独立 events 表）+ 我的待办
// 设计要点：
//   - emitEvent：业务动作保存成功后调用，写一条 events（老板首页动态的来源）。失败不影响主流程。
//   - notify：轮到谁办就通知谁，写 messages；同一事件对同一人 event_key 去重。
//   - 数据范围与项目一致：project.view_all 看本店全部，否则只看自己参与的。
// 该模块对外导出 emitEvent / notify（供 projects.js、issues.js 调用）与 messageRoutes（路由）。
import { loadProject } from "./projects.js";

const q = (DB, sql, ...a) => DB.prepare(sql).bind(...a);
const nowISO = () => new Date(Date.now() + 8 * 3600e3).toISOString().replace("Z", "+08:00").slice(0, 19) + "+08:00";

/** 写一条业务事件（老板首页动态）。任何错误吞掉，绝不打断主流程。 */
export async function emitEvent(env, e) {
  try {
    const ev = {
      entity: String(e.entity || "project"),
      entity_id: e.entity_id != null ? Number(e.entity_id) : null,
      project_id: e.project_id != null ? Number(e.project_id) : null,
      customer_id: e.customer_id != null ? Number(e.customer_id) : null,
      actor_id: e.actor_id != null ? Number(e.actor_id) : null,
      actor_name: e.actor_name || null,
      actor_role: e.actor_role || null,
      action: String(e.action || ""),
      summary: e.summary ? String(e.summary).slice(0, 300) : null,
      from_val: e.from_val != null ? String(e.from_val).slice(0, 120) : null,
      to_val: e.to_val != null ? String(e.to_val).slice(0, 120) : null,
      next_step: e.next_step ? String(e.next_step).slice(0, 60) : null,
      assignee_id: e.assignee_id != null ? Number(e.assignee_id) : null,
      risk: e.risk ? 1 : 0,
      created_at: e.created_at || nowISO(),
    };
    await q(env.DB, `INSERT INTO events(entity,entity_id,project_id,customer_id,actor_id,actor_name,actor_role,action,summary,from_val,to_val,next_step,assignee_id,risk,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ev.entity, ev.entity_id, ev.project_id, ev.customer_id, ev.actor_id, ev.actor_name, ev.actor_role,
      ev.action, ev.summary, ev.from_val, ev.to_val, ev.next_step, ev.assignee_id, ev.risk, ev.created_at).run();
    return true;
  } catch { return false; }
}

/** 站内消息：轮到谁办就通知谁。same event_key 对同一人只写一次。 */
export async function notify(env, m) {
  if (!m || !m.to_id) return false;
  try {
    const key = String(m.event_key || `${m.kind}:${m.entity || ""}:${m.entity_id || ""}:${m.to_id}`).slice(0, 120);
    await q(env.DB, `INSERT INTO messages(to_id,kind,project_id,issue_id,title,body,next_step,event_key,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,
      Number(m.to_id), String(m.kind || "info").slice(0, 30),
      m.project_id != null ? Number(m.project_id) : null, m.issue_id != null ? Number(m.issue_id) : null,
      String(m.title || "").slice(0, 80), m.body ? String(m.body).slice(0, 300) : null,
      m.next_step ? String(m.next_step).slice(0, 40) : null, key, m.created_at || nowISO()).run();
    return true;
  } catch { return false; } // 唯一约束冲突＝已发过，忽略
}

/** 找某角色 key 下的启用账号（用于按岗位找人，如「待派单」通知主管）；含多角色 user_roles */
async function usersByRole(env, roleKeys) {
  if (!roleKeys || !roleKeys.length) return [];
  const ph = roleKeys.map(() => "?").join(",");
  return (await q(env.DB, `SELECT DISTINCT u.id,u.name,u.role FROM users u WHERE u.active=1 AND (u.role IN (${ph}) OR u.id IN (SELECT user_id FROM user_roles WHERE role_key IN (${ph})))`, ...roleKeys, ...roleKeys).all()).results || [];
}

const canSeeAllProjects = (me) => !!(me?.perms && me.perms["project.view_all"]);

/**
 * 逾期扫描（由容器 cron 每小时调用）：找出逾期未关闭的工单，给当前负责人发提醒、给主管发汇总。
 * 用 event_key 按「工单+日期」去重，同一天不重复催；转派/办完后负责人变了就催新负责人。
 * 返回 { issues, projects } 命中数量，便于日志。
 */
export async function scanOverdue(env) {
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 北京日期
  let nIssue = 0, nStage = 0, nodes = [];
  try {
    // 逾期工单：有截止日、未关闭、截止日 < 今天
    const due = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.assignee_id,i.helper_id,i.due_at,p.name project_name,c.name cname
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      WHERE i.status<>'closed' AND i.due_at IS NOT NULL AND substr(i.due_at,1,10) < ?`, today).all()).results || [];
    for (const it of due) {
      if (!it.assignee_id) continue;
      const ok = await notify(env, { to_id: it.assignee_id, kind: "issue_overdue", project_id: it.project_id, issue_id: it.id,
        title: `逾期：${it.cname || ""} · ${it.project_name || ""}`,
        body: `「${it.type}」已过处理期限（${String(it.due_at).slice(0, 10)}），请尽快处理或转派`,
        next_step: "处理或转派", event_key: `issue_overdue:${it.id}:${it.assignee_id}:${today}` });
      if (ok) nIssue++;
      if (it.helper_id) await notify(env, { to_id: it.helper_id, kind: "issue_overdue", project_id: it.project_id, issue_id: it.id,
        title: `协同逾期：${it.cname || ""} · ${it.project_name || ""}`, body: `「${it.type}」已过处理期限（${String(it.due_at).slice(0, 10)}），请配合主责处理`,
        next_step: "协同处理", event_key: `issue_overdue_helper:${it.id}:${it.helper_id}:${today}` });
    }
    // 逾期项目节点：计划日已过、未完成
    nodes = (await q(env.DB, `SELECT n.project_id, MIN(substr(n.planned_at,1,10)) plan_at, p.name project_name, p.assignee_id, c.name cname
      FROM project_nodes n JOIN projects p ON p.id=n.project_id JOIN customers c ON c.id=p.customer_id
      WHERE n.done_at IS NULL AND n.planned_at IS NOT NULL AND substr(n.planned_at,1,10) < ? AND p.status='active'
      GROUP BY n.project_id`, today).all()).results || [];
    for (const nd of nodes) {
      if (!nd.assignee_id) continue;
      await notify(env, { to_id: nd.assignee_id, kind: "node_overdue", project_id: nd.project_id,
        title: `计划已过：${nd.cname || ""} · ${nd.project_name || ""}`,
        body: `有一项计划（${nd.plan_at}）仍未登记完成`, next_step: "登记完成或改期",
        event_key: `node_overdue:${nd.project_id}:${nd.assignee_id}:${today}` });
    }
    // 阶段截止逾期：项目的 stage_due_at 已过且未结案
    try {
      const stageDue = (await q(env.DB, `SELECT p.id,p.name,p.assignee_id,p.stage_due_at,c.name cname
        FROM projects p JOIN customers c ON c.id=p.customer_id
        WHERE p.status='active' AND p.stage_due_at IS NOT NULL AND substr(p.stage_due_at,1,10)<?`, today).all()).results || [];
      const grace = Number((await q(env.DB, "SELECT v FROM settings WHERE k='overdue_grace_days'").first())?.v || 2);
      const overdueAt = (await q(env.DB, "SELECT v FROM settings WHERE k='overdue_days'").first())?.v; // unused
      for (const pp of stageDue) {
        if (!pp.assignee_id) continue;
        nStage++;
        await notify(env, { to_id: pp.assignee_id, kind: "stage_overdue", project_id: pp.id,
          title: `阶段逾期：${pp.cname || ""} · ${pp.name}`, body: `本阶段截止 ${String(pp.stage_due_at).slice(0,10)} 已过，请尽快推进或说明原因`,
          next_step: "推进 / 说明", event_key: `stage_overdue:${pp.id}:${pp.assignee_id}:${today}` });
        // 超宽限：提醒直属负责人 + 店长
        const dueDate = new Date(String(pp.stage_due_at).slice(0, 10) + "T00:00:00Z");
        const daysOver = Math.floor((new Date(today + "T00:00:00Z") - dueDate) / 86400e3);
        if (daysOver >= grace) {
          const mgr = await q(env.DB, "SELECT e.manager_id, mu.id mgr_uid FROM employees e JOIN employees m ON m.id=e.manager_id JOIN users mu ON mu.id=m.user_id WHERE e.user_id=? AND e.status='active'", pp.assignee_id).first();
          const targets = new Set();
          if (mgr && mgr.mgr_uid) targets.add(mgr.mgr_uid);
          for (const u of await usersByRole(env, ["owner", "manager"])) targets.add(u.id);
          targets.delete(pp.assignee_id);
          for (const tid of targets) await notify(env, { to_id: tid, kind: "stage_overdue_escalate", project_id: pp.id,
            title: `阶段逾期升级：${pp.cname || ""} · ${pp.name}`, body: `负责人已逾期 ${daysOver} 天（宽限 ${grace} 天），请关注`,
            next_step: "关注 / 协调", event_key: `stage_esc:${pp.id}:${tid}:${today}` });
        }
      }
    } catch { }
    // 汇总通知主管（owner/manager）：今日逾期工单总数
    if (nIssue > 0) {
      const mgrs = await usersByRole(env, ["owner", "manager"]);
      for (const u of mgrs) await notify(env, { to_id: u.id, kind: "overdue_digest",
        title: `今日逾期工单 ${nIssue} 条`, body: `有 ${nIssue} 条工单已过处理期限，请关注`, next_step: "查看",
        event_key: `overdue_digest:${today}:${u.id}` });
    }
  } catch { /* 扫描失败不影响主流程 */ }
  return { issues: nIssue, projects: (nodes?.length || 0) + nStage };
}

export async function messageRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, loadRoles } = ctx;

  /* 未读数（铃铛） */
  if (p === "/messages/unread" && m === "GET") {
    const r = await q(env.DB, "SELECT COUNT(*) n FROM messages WHERE to_id=? AND read_at IS NULL", me.id).first();
    return json({ unread: r?.n || 0 });
  }

  /* 列表：默认全部未读优先；scope=unread 只看未读 */
  if (p === "/messages" && m === "GET") {
    const onlyUnread = url.searchParams.get("scope") === "unread";
    const rows = (await q(env.DB, `SELECT m.id,m.kind,m.project_id,m.issue_id,m.title,m.body,m.next_step,m.read_at,m.created_at,
        p.name project_name, c.name cname
      FROM messages m
      LEFT JOIN projects p ON p.id=m.project_id
      LEFT JOIN customers c ON c.id=p.customer_id
      WHERE m.to_id=?${onlyUnread ? " AND m.read_at IS NULL" : ""}
      ORDER BY m.read_at IS NOT NULL, m.id DESC LIMIT 100`, me.id).all()).results || [];
    const unread = rows.filter((r) => !r.read_at).length;
    return json({ rows, unread });
  }

  /* 标已读（单条或全部） */
  if (p === "/messages/read" && m === "POST") {
    const b = await body();
    const now = nowISO();
    if (b && b.all) await q(env.DB, "UPDATE messages SET read_at=COALESCE(read_at,?) WHERE to_id=?", now, me.id).run();
    else {
      const ids = Array.isArray(b?.ids) ? b.ids.map(Number).filter(Boolean) : (b?.id ? [Number(b.id)] : []);
      for (const id of ids) await q(env.DB, "UPDATE messages SET read_at=COALESCE(read_at,?) WHERE id=? AND to_id=?", now, id, me.id).run();
    }
    return json({ ok: true });
  }

  /* 老板首页「订单实时动态」：since 增量拉取，按数据范围过滤 */
  if (p === "/events" && m === "GET") {
    const since = Number(url.searchParams.get("since")) || 0;
    const before = Number(url.searchParams.get("before")) || 0;
    const limit = Math.min(100, Math.max(10, Number(url.searchParams.get("limit")) || 40));
    const where = [before > 0 ? "e.id<?" : "e.id>?"], args = [before > 0 ? before : since];
    if (!canSeeAllProjects(me)) {
      // 只看自己参与的项目事件（项目主负责人/下一步责任人/客户归属）
      where.push(`(e.project_id IS NULL OR e.project_id IN (
        SELECT id FROM projects WHERE owner_id=? OR assignee_id=? OR created_by=?
        UNION SELECT p2.id FROM projects p2 JOIN customers c2 ON c2.id=p2.customer_id WHERE c2.owner_id=?
      ))`);
      args.push(me.id, me.id, me.id, me.id);
    }
    const rows = (await q(env.DB, `SELECT e.id,e.entity,e.entity_id,e.project_id,e.customer_id,e.actor_name,e.actor_role,
        e.action,e.summary,e.from_val,e.to_val,e.next_step,e.assignee_id,e.risk,e.created_at,
        p.name project_name, c.name cname, a.name assignee_name
      FROM events e
      LEFT JOIN projects p ON p.id=e.project_id
      LEFT JOIN customers c ON c.id=COALESCE(e.customer_id, p.customer_id)
      LEFT JOIN users a ON a.id=e.assignee_id
      WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT ?`, ...args, limit).all()).results || [];
    const latest = rows.length ? rows[0].id : since;
    const oldest = rows.length ? rows[rows.length - 1].id : before;
    return json({ rows, since: latest, oldest, has_more: rows.length === limit, server_time: nowISO() });
  }

  /* 五岗位工作台：跨「项目 + 问题单」的我的待办（按职责推导，不按岗位写死） */
  if (p === "/workbench" && m === "GET") {
    const all = canSeeAllProjects(me);
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    // 待我推进的项目：下一步责任人是我（owner 且非终态）
    const projWhere = all ? "p.status='active' AND p.assignee_id=?" : "p.status='active' AND (p.assignee_id=? OR p.owner_id=?)";
    const projArgs = all ? [me.id] : [me.id, me.id];
    const projects = (await q(env.DB, `SELECT p.id,p.name,p.stage,p.next_step,p.due_date,p.stage_due_at,c.name cname
      FROM projects p JOIN customers c ON c.id=p.customer_id
      WHERE ${projWhere} ORDER BY p.due_date IS NULL, p.due_date, p.id DESC LIMIT 50`, ...projArgs).all()).results || [];
    // 待我处理的问题单：责任人或（有处理权时）分配给我的未关闭
    const issuesMine = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,p.name project_name,c.name cname
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      WHERE i.assignee_id=? AND i.status<>'closed' ORDER BY i.due_at IS NULL, i.due_at, i.id DESC LIMIT 50`, me.id).all()).results || [];
    // 逾期：责任人是我、已过期限且未关闭的工单
    const overdue = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,p.name project_name,c.name cname
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      WHERE i.assignee_id=? AND i.status<>'closed' AND i.due_at IS NOT NULL AND substr(i.due_at,1,10)<? ORDER BY i.due_at, i.id DESC LIMIT 50`, me.id, today).all()).results || [];
    // 逾期的项目节点：下一步责任人是我，计划日已过且未完成
    const overdueProjects = (await q(env.DB, `SELECT p.id,p.name,p.stage,p.next_step,p.due_date,c.name cname, MIN(substr(n.planned_at,1,10)) plan_at
      FROM projects p JOIN customers c ON c.id=p.customer_id JOIN project_nodes n ON n.project_id=p.id
      WHERE p.status='active' AND p.assignee_id=? AND n.done_at IS NULL AND n.planned_at IS NOT NULL AND substr(n.planned_at,1,10)<?
      GROUP BY p.id ORDER BY plan_at LIMIT 50`, me.id, today).all()).results || [];
    // 我提交的：我提报且未关闭的工单（管家提的售后等）
    const submitted = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,p.name project_name,c.name cname
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      WHERE i.created_by=? AND i.status<>'closed' ORDER BY i.id DESC LIMIT 50`, me.id).all()).results || [];
    // 待我复核：有复核权且状态=待复核
    let review = [];
    if (can(me, "issue.review")) {
      review = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.descr,i.status,p.name project_name,c.name cname
        FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
        WHERE i.status='review' ORDER BY i.id DESC LIMIT 50`).all()).results || [];
    }
    // 待派单队列：有派单权且状态=待派单
    let pending = [];
    if (can(me, "issue.assign")) {
      pending = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.descr,i.status,p.name project_name,c.name cname
        FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
        WHERE i.status='pending' ORDER BY i.id DESC LIMIT 50`).all()).results || [];
    }
    // 我协同的售后（helper_id=me 且未关闭）
    const helperIssues = (await q(env.DB, `SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,i.assignee_id,p.name project_name,c.name cname,ua.name assignee_name
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id LEFT JOIN users ua ON ua.id=i.assignee_id
      WHERE i.helper_id=? AND i.status<>'closed' ORDER BY i.due_at IS NULL, i.due_at, i.id DESC LIMIT 50`, me.id).all()).results || [];
    // 待我确认的交接
    const handoversPending = (await q(env.DB, `SELECT h.id,h.project_id,h.from_name,h.from_stage,h.to_stage,h.created_at,p.name project_name,c.name cname
      FROM project_handovers h JOIN projects p ON p.id=h.project_id JOIN customers c ON c.id=p.customer_id
      WHERE h.to_user_id=? AND h.status='pending' ORDER BY h.id DESC LIMIT 30`, me.id).all()).results || [];
    // 待我确认的责任转交
    const transfers = (await q(env.DB, `SELECT id,from_name,to_name,summary,reason,created_at FROM transfer_requests WHERE to_user_id=? AND status='pending' ORDER BY id DESC LIMIT 20`, me.id).all()).results || [];
    // 财务待办：未收清订单（财务查看/审批可见）+ 待审批退款
    let finance = [];
    if (can(me, "finance.view") || can(me, "finance.approve")) {
      finance = (await q(env.DB, `SELECT p.id,p.name,p.stage,p.contract_amount,c.name cname,
          COALESCE((SELECT SUM(amount) FROM payments WHERE project_id=p.id),0) paid
        FROM projects p JOIN customers c ON c.id=p.customer_id
        WHERE p.status='active' AND COALESCE(p.contract_amount,0)>0
          AND COALESCE((SELECT SUM(amount) FROM payments WHERE project_id=p.id),0) < p.contract_amount
        ORDER BY p.id DESC LIMIT 50`).all()).results || [];
    }
    let refundsPending = [];
    if (can(me, "finance.approve")) {
      refundsPending = (await q(env.DB, `SELECT r.id,r.amount,r.reason,r.requested_name,r.created_at,c.name customer_name,p.name project_name
        FROM refund_requests r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN projects p ON p.id=r.project_id
        WHERE r.status='pending' ORDER BY r.id DESC LIMIT 50`).all()).results || [];
    }
    return json({ projects, issues: issuesMine, helperIssues, review, pending, overdue, overdueProjects, submitted, transfers, handoversPending, finance, refundsPending,
      can: { review: can(me, "issue.review"), assign: can(me, "issue.assign") } });
  }

  return null;
}

export { usersByRole };
