// 责任转交申请：接收人确认后才实际生效（确认前原负责人仍是当前责任人）
// 转交范围：客户负责人、项目主负责人、项目下一步责任人、未关闭问题单责任人
// 「我提交的 / 待我复核 / 待派单」等按角色或状态推导的待办不批量转交，确认后按新负责人和当前状态重新计算
import { notify } from "./messaging.js";

const q = (DB, sql, ...a) => DB.prepare(sql).bind(...a);

function summarize(scope) {
  const parts = [];
  if (scope.customers.length) parts.push(`客户 ${scope.customers.length} 户`);
  if (scope.project_owners.length) parts.push(`项目负责人 ${scope.project_owners.length} 单`);
  if (scope.project_assignees.length) parts.push(`项目下一步责任人 ${scope.project_assignees.length} 单`);
  if (scope.issues.length) parts.push(`未关闭工单 ${scope.issues.length} 条`);
  return parts.join('、') || '无可转交项';
}

export async function buildTransferScope(env, fromUid) {
  const DB = env.DB;
  const customers = (await q(DB, "SELECT id,name FROM customers WHERE owner_id=? AND deleted_at IS NULL LIMIT 200", fromUid).all()).results || [];
  const pOwn = (await q(DB, "SELECT id,name FROM projects WHERE owner_id=? AND status='active' LIMIT 200", fromUid).all()).results || [];
  const pAsg = (await q(DB, "SELECT id,name FROM projects WHERE assignee_id=? AND status='active' LIMIT 200", fromUid).all()).results || [];
  const issues = (await q(DB, "SELECT id,project_id,type,descr FROM issues WHERE assignee_id=? AND status<>'closed' LIMIT 200", fromUid).all()).results || [];
  // 无法自动归属：创建人是该员工、但已不是负责人/下一步责任人的进行中项目（供管理员人工处理）
  const unresolved = (await q(DB, `SELECT id,name FROM projects WHERE created_by=? AND status='active'
      AND (owner_id IS NULL OR owner_id<>?) AND (assignee_id IS NULL OR assignee_id<>?) LIMIT 100`, fromUid, fromUid, fromUid).all()).results || [];
  // 由角色/状态推导的待办（不批量转交，仅提示）
  const submitted = (await q(DB, "SELECT COUNT(*) n FROM issues WHERE created_by=? AND status<>'closed'", fromUid).first())?.n || 0;
  return {
    customers: customers.map((r) => r.id), customers_detail: customers,
    project_owners: pOwn.map((r) => r.id), project_owners_detail: pOwn,
    project_assignees: pAsg.map((r) => r.id), project_assignees_detail: pAsg,
    issues: issues.map((r) => r.id), issues_detail: issues,
    unresolved,
    derived_note: submitted ? `另有 ${submitted} 条由该员工提报且未关闭的工单属于「我提交的」推导待办，不批量转交` : "",
  };
}

export async function transferRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, isActiveEmployee } = ctx;
  const DB = env.DB;

  /* 转交预览：统计将被转交的客户/项目/工单 */
  if (p === "/transfers/preview" && m === "GET") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const fromUid = Number(url.searchParams.get("from")) || 0;
    if (!fromUid) return bad("缺少原负责人");
    const fe = await q(DB, "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id WHERE u.id=?", fromUid).first();
    if (!fe) return bad("原员工不存在", 404);
    const scope = await buildTransferScope(env, fromUid);
    return json({ from: fe, scope, summary: summarize(scope) });
  }

  /* 发起转交申请（不立即生效，等待接收人确认） */
  if (p === "/transfers" && m === "POST") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const b = await body();
    const fromUid = Number(b.from_user_id) || 0, toUid = Number(b.to_user_id) || 0;
    if (!fromUid || !toUid) return bad("请选择原负责人和接收人");
    if (fromUid === toUid) return bad("接收人不能是原负责人");
    const fe = await q(DB, "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id WHERE u.id=?", fromUid).first();
    if (!fe) return bad("原员工不存在", 404);
    if (!(await isActiveEmployee(env, toUid))) return bad("接收人须为在职员工");
    const scope = await buildTransferScope(env, fromUid);
    const total = scope.customers.length + scope.project_owners.length + scope.project_assignees.length + scope.issues.length;
    if (!total) return bad("该员工名下没有可转交的客户/项目/工单");
    const reason = String(b.reason || "").trim().slice(0, 200);
    const summary = summarize(scope);
    const now = nowCN();
    const to = await q(DB, "SELECT name FROM users WHERE id=?", toUid).first();
    const r = await q(DB, `INSERT INTO transfer_requests(from_user_id,from_name,to_user_id,to_name,reason,scope_json,summary,status,created_by,created_by_name,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, fromUid, fe.name, toUid, to?.name || "", reason, JSON.stringify(scope), summary, "pending", me.id, me.name, now).run();
    const id = Number(r.meta.last_row_id);
    await notify(env, { to_id: toUid, kind: "transfer_request", title: `待确认的责任转交：${fe.name} → 你`,
      body: `${me.name} 发起责任转交：${summary}${reason ? "（" + reason + "）" : ""}，请确认是否接收`, next_step: "确认转交",
      event_key: `transfer_request:${id}:${toUid}` });
    await audit(env, me, "transfer", id, "create", fe.name, to?.name || "", reason || summary);
    return json({ ok: true, id, summary });
  }

  /* 列表：我收到的待确认 + 我发起的（管理岗可看全部） */
  if (p === "/transfers" && m === "GET") {
    const all = url.searchParams.get("scope") === "all" && can(me, "user.manage");
    const rows = (await q(DB, all
      ? "SELECT * FROM transfer_requests ORDER BY id DESC LIMIT 100"
      : "SELECT * FROM transfer_requests WHERE to_user_id=? OR created_by=? ORDER BY id DESC LIMIT 100", ...(all ? [] : [me.id, me.id])).all()).results || [];
    return json({ rows: rows.map((r) => { let sc = null; try { sc = JSON.parse(r.scope_json); } catch { } return { ...r, scope: sc }; }) });
  }

  /* 接收人确认 → 执行转交 */
  let tm = p.match(/^\/transfers\/(\d+)(?:\/(confirm|reject|cancel))?$/);
  if (tm) {
    const id = Number(tm[1]), act = tm[2] || "";
    const tr = await q(DB, "SELECT * FROM transfer_requests WHERE id=?", id).first();
    if (!tr) return bad("转交申请不存在", 404);
    if (act === "confirm" && m === "POST") {
      if (tr.to_user_id !== me.id) return bad("只有接收人可以确认转交", 403);
      if (tr.status !== "pending") return bad(`该转交申请已是「${tr.status}」状态`);
      if (!(await isActiveEmployee(env, tr.to_user_id))) return bad("接收人已不在职，无法接收转交");
      let sc = {}; try { sc = JSON.parse(tr.scope_json); } catch { sc = {}; }
      const now = nowCN(); const from = tr.from_user_id, to = tr.to_user_id;
      let nCust = 0, nOwn = 0, nAsg = 0, nIssue = 0;
      for (const cid of (sc.customers || [])) {
        const r = await q(DB, "UPDATE customers SET owner_id=?, updated_at=? WHERE id=? AND owner_id=? AND deleted_at IS NULL", to, now, cid, from).run();
        nCust += Number(r.meta?.changes || 0);
      }
      for (const pid of (sc.project_owners || [])) {
        const r = await q(DB, "UPDATE projects SET owner_id=?, updated_at=? WHERE id=? AND owner_id=? AND status='active'", to, now, pid, from).run();
        nOwn += Number(r.meta?.changes || 0);
      }
      for (const pid of (sc.project_assignees || [])) {
        const r = await q(DB, "UPDATE projects SET assignee_id=?, updated_at=? WHERE id=? AND assignee_id=? AND status='active'", to, now, pid, from).run();
        nAsg += Number(r.meta?.changes || 0);
      }
      for (const iid of (sc.issues || [])) {
        const r = await q(DB, "UPDATE issues SET assignee_id=?, updated_at=? WHERE id=? AND assignee_id=? AND status<>'closed'", to, now, iid, from).run();
        nIssue += Number(r.meta?.changes || 0);
      }
      await q(DB, "UPDATE transfer_requests SET status='confirmed', decided_at=?, decided_by=?, decide_note=? WHERE id=?", now, me.id, String((await body()).note || "").slice(0, 200), id).run();
      await audit(env, me, "transfer", id, "confirm", tr.from_name, tr.to_name, `客户${nCust}/项目负责人${nOwn}/下一步${nAsg}/工单${nIssue}`);
      if (tr.created_by && tr.created_by !== me.id) {
        await notify(env, { to_id: tr.created_by, kind: "transfer_confirmed", title: `转交已确认：${tr.from_name} → ${tr.to_name}`,
          body: `${me.name} 已确认接收（客户${nCust}户/项目负责人${nOwn}单/下一步${nAsg}单/工单${nIssue}条）`, next_step: "知悉", event_key: `transfer_confirmed:${id}` });
      }
      return json({ ok: true, applied: { customers: nCust, project_owners: nOwn, project_assignees: nAsg, issues: nIssue } });
    }
    if (act === "reject" && m === "POST") {
      if (tr.to_user_id !== me.id) return bad("只有接收人可以拒绝转交", 403);
      if (tr.status !== "pending") return bad(`该转交申请已是「${tr.status}」状态`);
      const note = String((await body()).note || "").trim().slice(0, 200);
      const now = nowCN();
      await q(DB, "UPDATE transfer_requests SET status='rejected', decided_at=?, decided_by=?, decide_note=? WHERE id=?", now, me.id, note, id).run();
      await audit(env, me, "transfer", id, "reject", tr.from_name, tr.to_name, note);
      if (tr.created_by && tr.created_by !== me.id) {
        await notify(env, { to_id: tr.created_by, kind: "transfer_rejected", title: `转交被拒绝：${tr.from_name} → ${tr.to_name}`,
          body: `${me.name} 拒绝了转交${note ? "：" + note : ""}`, next_step: "重新选择接收人", event_key: `transfer_rejected:${id}` });
      }
      return json({ ok: true, status: "rejected" });
    }
    if (act === "cancel" && m === "POST") {
      if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
      if (tr.status !== "pending") return bad("只能取消待确认的转交申请");
      await q(DB, "UPDATE transfer_requests SET status='cancelled', decided_at=?, decided_by=? WHERE id=?", nowCN(), me.id, id);
      await audit(env, me, "transfer", id, "cancel", tr.from_name, tr.to_name, "");
      return json({ ok: true, status: "cancelled" });
    }
  }

  return null;
}
