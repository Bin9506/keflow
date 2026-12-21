// 财务模块：最小字段应收/收款视图 + 收款归属订单 + 合同金额 + 退款申请/审批/执行
// 权限：finance.view 看应收/流水；finance.refund 发起退款；finance.approve 审批退款；deal.pay 登记收款
import { notify, usersByRole } from "./messaging.js";
import { scopeSqlFor } from "./scope.js";

export async function financeRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN } = ctx;
  const DB = env.DB;
  const q = (sql, ...a) => DB.prepare(sql).bind(...a);
  const canView = () => can(me, "finance.view") || can(me, "finance.approve") || can(me, "finance.refund");
  /* 金额字段权限：没有 cust.see_amount 时，接口里的金额字段一律为 null（计数、状态、日期不受影响） */
  const seeAmt = can(me, "cust.see_amount");
  const MONEY = ["amount", "contract_amount", "paid", "unpaid", "balance", "pay_sum", "paid_amount", "diff", "overdue_amount"];
  const maskMoney = (o, keys = MONEY) => { if (seeAmt || !o || typeof o !== "object") return o; const r = { ...o }; for (const k of keys) if (k in r) r[k] = null; return r; };
  /* 项目范围：无 project.view_all 时只看自己负责 / 参与的项目，或客户负责人在自己数据范围内（本人 / 指定人员 / 团队 / 部门，见 src/scope.js）的项目 */
  const projScope = () => {
    if (can(me, "project.view_all")) return null;
    const sc = scopeSqlFor(me, { col: "c.owner_id" });
    return { sql: `(p.owner_id=? OR p.assignee_id=? OR p.created_by=?${sc.sql ? " OR " + sc.sql : ""})`, args: [me.id, me.id, me.id, ...sc.args] };
  };

  /* 财务总览：项目合同/已收/欠款 + 未归属收款 + 退款申请 */
  if (p === "/finance/overview" && m === "GET") {
    if (!canView()) return bad("当前角色没有财务查看权限", 403);
    const rows = (await q(`SELECT p.id,p.name,p.status,p.stage,p.contract_amount,
        c.id customer_id,c.name customer_name,c.code customer_code,
        COALESCE((SELECT SUM(amount) FROM payments WHERE project_id=p.id),0) paid,
        (SELECT MAX(pay_date) FROM payments WHERE project_id=p.id) last_pay_date
      FROM projects p JOIN customers c ON c.id=p.customer_id
      ORDER BY CASE WHEN p.status='active' THEN 0 ELSE 1 END, p.id DESC LIMIT 300`).all()).results || [];
    const projects = rows.map(r => {
      const contract = Number(r.contract_amount || 0), paid = Number(r.paid || 0);
      return { ...r, contract_amount: contract, paid, balance: contract > 0 ? Math.max(0, contract - paid) : Math.max(0, -paid) };
    });
    const unQ = String(url.searchParams.get("un_q") || "").trim().slice(0, 40);
    const unWhere = "pay.project_id IS NULL" + (unQ ? " AND (c.name LIKE ? OR pay.kind LIKE ? OR pay.method LIKE ? OR pay.note LIKE ?)" : "");
    const unArgs = unQ ? [`%${unQ}%`, `%${unQ}%`, `%${unQ}%`, `%${unQ}%`] : [];
    const unCount = (await q(`SELECT COUNT(*) n, COALESCE(SUM(pay.amount),0) amt FROM payments pay JOIN customers c ON c.id=pay.customer_id WHERE ${unWhere}`, ...unArgs).first()) || { n: 0, amt: 0 };
    const unPage = Math.max(0, Number(url.searchParams.get("un_page")) || 0);
    const unLimit = 100;
    const unassigned = (await q(`SELECT pay.id,pay.customer_id,c.name customer_name,c.code customer_code,pay.pay_date,pay.amount,pay.method,pay.kind,pay.note,pay.created_at
      FROM payments pay JOIN customers c ON c.id=pay.customer_id WHERE ${unWhere} ORDER BY pay.id DESC LIMIT ? OFFSET ?`, ...unArgs, unLimit, unPage * unLimit).all()).results || [];
    const refunds = (await q(`SELECT r.*,c.name customer_name,p.name project_name
      FROM refund_requests r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN projects p ON p.id=r.project_id
      ORDER BY r.id DESC LIMIT 100`).all()).results || [];
    const active = projects.filter(r => r.status === 'active');
    const summary = {
      contracts: active.reduce((a, r) => a + (r.contract_amount || 0), 0),
      paid: active.reduce((a, r) => a + (r.paid || 0), 0),
      balance: active.reduce((a, r) => a + (r.balance || 0), 0),
      pendingRefunds: refunds.filter(r => r.status === 'pending').length,
      approvedRefunds: refunds.filter(r => r.status === 'approved').length,
    };
    return json({ projects: projects.map(r => maskMoney(r)), unassigned: unassigned.map(r => maskMoney(r)),
      unassigned_total: maskMoney({ count: Number(unCount.n || 0), amount: Number(unCount.amt || 0) }), un_page: unPage, un_limit: unLimit, un_q: unQ,
      refunds: refunds.map(r => maskMoney(r)), summary: maskMoney(summary, [...MONEY, "contracts"]) });
  }

  /* 某订单/客户的收款流水（最小字段） */
  if (p === "/finance/payments" && m === "GET") {
    if (!canView()) return bad("当前角色没有财务查看权限", 403);
    const pid = Number(url.searchParams.get("project_id")) || 0;
    const cid = Number(url.searchParams.get("customer_id")) || 0;
    const w = pid ? " AND pay.project_id=?" : (cid ? " AND pay.customer_id=?" : "");
    const args = pid ? [pid] : (cid ? [cid] : []);
    const rows = (await q(`SELECT pay.id,pay.customer_id,pay.project_id,pay.pay_date,pay.amount,pay.method,pay.kind,pay.note,pay.created_at,
        c.name customer_name, p.name project_name
      FROM payments pay JOIN customers c ON c.id=pay.customer_id LEFT JOIN projects p ON p.id=pay.project_id
      WHERE 1=1${w} ORDER BY pay.id DESC LIMIT 300`, ...args).all()).results || [];
    return json({ rows: rows.map(r => maskMoney(r)) });
  }

  /* 应收账款：按项目列出合同额/已收/未收/约定基准日/逾期/账龄（finance.view；无 project.view_all 只看自己负责或参与的项目） */
  if (p === "/finance/receivables" && m === "GET") {
    if (!can(me, "finance.view")) return bad("当前角色没有财务查看权限", 403);
    const where = ["1=1"], args = [];
    { const ps = projScope(); if (ps) { where.push(ps.sql); args.push(...ps.args); } }
    const ownerId = Number(url.searchParams.get("owner_id")) || 0;
    if (ownerId) { where.push("p.owner_id=?"); args.push(ownerId); }
    const raw = (await q(`SELECT p.id project_id,p.name project_name,p.status,p.stage,
        c.id customer_id,c.name customer_name,c.code customer_code,
        COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id=p.id),0) paid,
        (SELECT SUM(ct.amount) FROM contracts ct WHERE ct.project_id=p.id AND ct.status IN ('active','changed','done')) contract_sum,
        p.contract_amount,p.due_date,p.install_at,
        (SELECT MAX(substr(ac.at,1,10)) FROM acceptances ac WHERE ac.project_id=p.id AND ac.at IS NOT NULL AND substr(ac.at,1,10)<>'') accept_date,
        o.id owner_id,o.name owner_name
      FROM projects p JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users o ON o.id=p.owner_id
      WHERE ${where.join(" AND ")}
      ORDER BY p.id DESC LIMIT 1000`, ...args).all()).results || [];
    const today = nowCN().slice(0, 10);
    const d10 = (v) => { const s = String(v || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
    const days = (d) => Math.round((Date.parse(today + "T00:00:00+08:00") - Date.parse(d + "T00:00:00+08:00")) / 86400000);
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    let rows = raw.map(r => {
      const paid = r2(r.paid);
      const csum = r2(r.contract_sum);
      const contract = csum > 0 ? csum : r2(r.contract_amount);
      const unpaid = r2(Math.max(0, contract - paid));
      const acceptDate = d10(r.accept_date), installDate = d10(r.install_at), dueDate = d10(r.due_date);
      const base_date = acceptDate || installDate || dueDate;
      const base_source = acceptDate ? "acceptance" : (installDate ? "install" : (dueDate ? "due" : null));
      const overdue_days = base_date && base_date < today && unpaid > 0 ? days(base_date) : 0;
      const overdue_amount = overdue_days > 0 ? unpaid : 0;
      let aging = "未约定";
      if (base_date) { const d = days(base_date); aging = d <= 30 ? "0-30" : (d <= 60 ? "31-60" : (d <= 90 ? "61-90" : "90+")); }
      return { project_id: r.project_id, project_name: r.project_name, status: r.status, stage: r.stage,
        customer_id: r.customer_id, customer_name: r.customer_name, customer_code: r.customer_code,
        contract_amount: contract, paid, unpaid, base_date, base_source, overdue_days, overdue_amount, aging,
        owner_id: r.owner_id, owner_name: r.owner_name };
    });
    if (url.searchParams.get("overdue_only") === "1") rows = rows.filter(r => r.overdue_amount > 0);
    rows.sort((a, b) => b.overdue_amount - a.overdue_amount || b.overdue_days - a.overdue_days || b.unpaid - a.unpaid || b.project_id - a.project_id);
    const totals = rows.reduce((t, r) => ({ contract_amount: t.contract_amount + r.contract_amount, paid: t.paid + r.paid,
      unpaid: t.unpaid + r.unpaid, overdue_amount: t.overdue_amount + r.overdue_amount }),
      { contract_amount: 0, paid: 0, unpaid: 0, overdue_amount: 0 });
    for (const k of Object.keys(totals)) totals[k] = r2(totals[k]);
    return json({ rows: rows.map(r => maskMoney(r)), totals: maskMoney(totals) });
  }

  /* 对账：区间内 payments 合计 vs customers.paid_amount，逐客户列出不一致 */
  if (p === "/finance/reconciliation" && m === "GET") {
    if (!can(me, "finance.view")) return bad("当前角色没有财务查看权限", 403);
    const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
    const from = String(url.searchParams.get("from") || "").trim().slice(0, 10);
    const to = String(url.searchParams.get("to") || "").trim().slice(0, 10);
    if (from && !dateOk(from)) return bad("起始日期格式应为 YYYY-MM-DD");
    if (to && !dateOk(to)) return bad("截止日期格式应为 YYYY-MM-DD");
    // 口径：收款流水合计（全部历史）vs 客户表累计已收，二者应始终相等；日期区间只用来圈定「区间内有收款的客户」
    const where = ["c.deleted_at IS NULL"], args = [];
    if (from || to) {
      where.push("c.id IN (SELECT customer_id FROM payments WHERE 1=1" + (from ? " AND pay_date>=?" : "") + (to ? " AND pay_date<=?" : "") + ")");
      if (from) args.push(from); if (to) args.push(to);
    }
    const raw = (await q(`SELECT c.id customer_id,c.name customer_name,c.code customer_code,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=c.id) pay_sum,COALESCE(c.paid_amount,0) paid_amount
      FROM customers c
      WHERE ${where.join(" AND ")} AND ABS((SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=c.id)-COALESCE(c.paid_amount,0))>0.005
      ORDER BY ABS((SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=c.id)-COALESCE(c.paid_amount,0)) DESC,c.id DESC
      LIMIT 1000`, ...args).all()).results || [];
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    const rows = raw.map(r => ({ customer_id: r.customer_id, customer_name: r.customer_name, customer_code: r.customer_code,
      pay_sum: r2(r.pay_sum), paid_amount: r2(r.paid_amount), diff: r2(Number(r.pay_sum) - Number(r.paid_amount)) }));
    const totals = rows.reduce((t, r) => ({ count: t.count + 1, pay_sum: t.pay_sum + r.pay_sum, paid_amount: t.paid_amount + r.paid_amount, diff: t.diff + r.diff }),
      { count: 0, pay_sum: 0, paid_amount: 0, diff: 0 });
    for (const k of ["pay_sum", "paid_amount", "diff"]) totals[k] = r2(totals[k]);
    return json({ rows: rows.map(r => maskMoney(r)), totals: maskMoney(totals) });
  }

  /* 退款报表：区间内退款申请列表 + 按状态合计 */
  if (p === "/finance/refunds" && m === "GET") {
    if (!can(me, "finance.view")) return bad("当前角色没有财务查看权限", 403);
    const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
    const from = String(url.searchParams.get("from") || "").trim().slice(0, 10);
    const to = String(url.searchParams.get("to") || "").trim().slice(0, 10);
    if (from && !dateOk(from)) return bad("起始日期格式应为 YYYY-MM-DD");
    if (to && !dateOk(to)) return bad("截止日期格式应为 YYYY-MM-DD");
    const where = ["1=1"], args = [];
    { const ps = projScope(); if (ps) { where.push(`(r.project_id IS NULL OR ${ps.sql})`); args.push(...ps.args); } }
    if (from) { where.push("substr(r.created_at,1,10)>=?"); args.push(from); }
    if (to) { where.push("substr(r.created_at,1,10)<=?"); args.push(to); }
    const raw = (await q(`SELECT r.id,r.customer_id,r.project_id,r.payment_id,r.amount,r.reason,r.status,
        r.requested_by,r.requested_name,r.requested_at,
        r.approved_by,r.approved_name,r.approved_at,r.approve_note,
        r.executed_by,r.executed_name,r.executed_at,r.created_at,
        c.name customer_name,p.name project_name
      FROM refund_requests r
      LEFT JOIN customers c ON c.id=r.customer_id
      LEFT JOIN projects p ON p.id=r.project_id
      WHERE ${where.join(" AND ")}
      ORDER BY r.created_at DESC,r.id DESC LIMIT 1000`, ...args).all()).results || [];
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
    const rows = raw.map(r => ({ ...r, amount: r2(r.amount) }));
    const by_status = {};
    for (const st of ["pending", "approved", "rejected", "executed", "cancelled"]) by_status[st] = { count: 0, amount: 0 };
    for (const r of rows) { const b = by_status[r.status] || (by_status[r.status] = { count: 0, amount: 0 }); b.count++; b.amount = r2(b.amount + r.amount); }
    const totals = { count: rows.length, amount: r2(rows.reduce((a, r) => a + r.amount, 0)), by_status };
    const byStatus = Object.fromEntries(Object.entries(by_status).map(([k, v]) => [k, maskMoney(v)]));
    return json({ rows: rows.map(r => maskMoney(r)), by_status: byStatus, totals: maskMoney({ ...totals, by_status: byStatus }) });
  }

  /* 设置订单合同金额 */
  if (p === "/finance/contract" && m === "POST") {
    if (!can(me, "finance.write_contract")) return bad("当前角色没有「设置合同金额」权限", 403);
    const b = await body();
    const pid = Number(b.project_id) || 0;
    const amt = Number(b.contract_amount);
    if (!pid) return bad("缺少订单");
    if (Number.isNaN(amt) || amt < 0) return bad("合同金额不合法");
    const pr = await q("SELECT id,contract_amount FROM projects WHERE id=?", pid).first();
    if (!pr) return bad("订单不存在", 404);
    await q("UPDATE projects SET contract_amount=?, updated_at=? WHERE id=?", amt, nowCN(), pid).run();
    await audit(env, me, "project", pid, "contract_amount", pr.contract_amount == null ? "" : String(pr.contract_amount), String(amt), "");
    return json({ ok: true });
  }

  /* 收款归属到订单（历史未归属收款不猜测，由财务明确分配） */
  let pm = p.match(/^\/finance\/payments\/(\d+)\/assign$/);
  if (pm && m === "POST") {
    const payId = Number(pm[1]);
    if (!can(me, "finance.assign_payment")) return bad("当前角色没有「收款归属」权限", 403);
    const b = await body();
    const pid = Number(b.project_id) || 0;
    if (!pid) return bad("请选择订单");
    const pay = await q("SELECT * FROM payments WHERE id=?", payId).first();
    if (!pay) return bad("收款记录不存在", 404);
    const pr = await q("SELECT id,customer_id,name FROM projects WHERE id=?", pid).first();
    if (!pr) return bad("订单不存在", 404);
    if (pr.customer_id !== pay.customer_id) return bad("订单不属于该收款的客户");
    await q("UPDATE payments SET project_id=?, assigned_by=?, assigned_at=? WHERE id=?", pid, me.id, nowCN(), payId).run();
    await audit(env, me, "payment", payId, "assign", "", pr.name, "收款归属订单");
    return json({ ok: true });
  }

  /* 财务登记收款（按订单）：复用最小字段，不要求客户详情权限 */
  if (p === "/finance/payment" && m === "POST") {
    if (!can(me, "finance.write_payment")) return bad("当前角色没有「登记收款」权限", 403);
    const b = await body();
    const pid = Number(b.project_id) || 0;
    const amount = Number(b.amount);
    if (!pid) return bad("请选择订单");
    if (!(amount > 0)) return bad("收款金额必须大于 0");
    const pr = await q("SELECT id,customer_id,name FROM projects WHERE id=?", pid).first();
    if (!pr) return bad("订单不存在", 404);
    const cnt = await q("SELECT COUNT(*) n FROM payments WHERE customer_id=?", pr.customer_id).first();
    await q("INSERT INTO payments(customer_id,project_id,seq,pay_date,amount,method,kind,proof_key,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      pr.customer_id, pid, (cnt?.n || 0) + 1, String(b.pay_date || "").slice(0, 10) || nowCN().slice(0, 10), amount,
      String(b.method || "银行转账").slice(0, 20), String(b.kind || "收款").slice(0, 20), String(b.proof_key || "") || null, String(b.note || "").slice(0, 200), nowCN()).run();
    await q("UPDATE customers SET paid_amount=(SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=?), updated_at=? WHERE id=?", pr.customer_id, nowCN(), pr.customer_id).run();
    await audit(env, me, "payment", pid, "finance_payment", "", amount, String(b.kind || "收款"));
    return json({ ok: true });
  }

  /* 发起退款申请 */
  if (p === "/finance/refund-request" && m === "POST") {
    if (!can(me, "finance.refund")) return bad("当前角色没有「发起退款申请」权限", 403);
    const b = await body();
    const pid = Number(b.project_id) || 0;
    const amount = Number(b.amount);
    if (!(amount > 0)) return bad("退款金额必须大于 0");
    const reason = String(b.reason || "").trim().slice(0, 300);
    if (!reason) return bad("请填写退款原因");
    let pr = null;
    if (pid) { pr = await q("SELECT id,customer_id,name FROM projects WHERE id=?", pid).first(); if (!pr) return bad("订单不存在", 404); }
    const cid = pr ? pr.customer_id : (Number(b.customer_id) || 0);
    if (!cid) return bad("缺少客户/订单");
    if (!pr) { const c = await q("SELECT id FROM customers WHERE id=?", cid).first(); if (!c) return bad("客户不存在", 404); }
    // 退款必须关联有效原收款，且同客户同订单，金额不超过该收款净额
    const payId = Number(b.payment_id) || 0;
    if (!payId) return bad("退款必须关联原收款");
    const pay = await q("SELECT id,customer_id,project_id,amount FROM payments WHERE id=?", payId).first();
    if (!pay) return bad("原收款不存在", 404);
    if (pay.customer_id !== cid) return bad("原收款不属于该客户");
    if (pid && pay.project_id && pay.project_id !== pid) return bad("原收款不属于该订单");
    if (Number(pay.amount) <= 0) return bad("原收款是退款冲销，不能再退款");
    const refunded = await q("SELECT COALESCE(SUM(amount),0) v FROM refund_requests WHERE payment_id=? AND status IN ('pending','approved','executed')", payId).first();
    const remain = Number(pay.amount) - Math.abs(Number(refunded?.v || 0));
    if (amount > remain + 0.001) return bad("退款金额超过原收款可退余额 ¥" + remain.toFixed(2));
    const now = nowCN();
    const r = await q("INSERT INTO refund_requests(customer_id,project_id,payment_id,amount,reason,status,requested_by,requested_name,requested_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      cid, pid || (pay.project_id || null), payId, amount, reason, "pending", me.id, me.name, now, now).run();
    const id = Number(r.meta.last_row_id);
    await audit(env, me, "refund", id, "request", "", amount, reason);
    try {
      const approvers = await usersByRole(env, ["owner", "manager"]);
      for (const u of approvers) await notify(env, { to_id: u.id, kind: "refund_request", title: `待审批退款 ¥${amount}`, body: `${me.name} 发起退款申请：${reason}`, next_step: "审批退款", event_key: `refund_req:${id}:${u.id}` });
    } catch { }
    return json({ ok: true, id });
  }

  /* 退款审批 / 拒绝 / 执行 */
  let rm = p.match(/^\/finance\/refunds\/(\d+)\/(approve|reject|execute)$/);
  if (rm && m === "POST") {
    const id = Number(rm[1]), act = rm[2];
    const rf = await q("SELECT * FROM refund_requests WHERE id=?", id).first();
    if (!rf) return bad("退款申请不存在", 404);
    const b = await body();
    const now = nowCN();
    if (act === "approve" || act === "reject") {
      if (!can(me, "finance.approve")) return bad("当前角色没有「审批退款」权限", 403);
      if (rf.status !== "pending") return bad(`该退款申请已是「${rf.status}」状态`);
      const note = String(b.note || "").trim().slice(0, 200);
      if (act === "reject" && !note) return bad("拒绝请填写原因");
      await q("UPDATE refund_requests SET status=?, approved_by=?, approved_name=?, approved_at=?, approve_note=? WHERE id=?",
        act === "approve" ? "approved" : "rejected", me.id, me.name, now, note, id).run();
      await audit(env, me, "refund", id, act, "", act === "approve" ? "approved" : "rejected", note);
      if (rf.requested_by && rf.requested_by !== me.id) {
        try { await notify(env, { to_id: rf.requested_by, kind: "refund_" + act, title: act === "approve" ? `退款已批准 ¥${rf.amount}` : `退款被拒绝 ¥${rf.amount}`, body: note || "", next_step: act === "approve" ? "执行退款" : "知悉", event_key: `refund_${act}:${id}:${rf.requested_by}` }); } catch { }
      }
      return json({ ok: true, status: act === "approve" ? "approved" : "rejected" });
    }
    if (act === "execute") {
      if (!can(me, "finance.approve") && !can(me, "finance.refund")) return bad("当前角色没有执行退款的权限", 403);
      if (rf.status !== "approved") return bad(`只有已批准的退款才能执行（当前：${rf.status}）`);
      // 事务 + 条件更新：只有仍为 approved 才能抢占，避免重复执行/并发重复冲销
      const stmts = [
        DB.prepare("UPDATE refund_requests SET status='executing', executed_by=?, executed_name=?, executed_at=? WHERE id=? AND status='approved'").bind(me.id, me.name, now, id),
        DB.prepare("INSERT INTO payments(customer_id,project_id,seq,pay_date,amount,method,kind,note,created_at) SELECT customer_id,project_id,0,?,?,?,?,?,? FROM refund_requests WHERE id=? AND status='executing'").bind(now.slice(0,10), -Math.abs(Number(rf.amount)), "退款", "退款", "退款申请#" + id + "：" + (rf.reason || ""), now, id),
        DB.prepare("UPDATE customers SET paid_amount=(SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=?), updated_at=? WHERE id=?").bind(rf.customer_id, now, rf.customer_id),
        DB.prepare("UPDATE refund_requests SET status='executed' WHERE id=? AND status='executing'").bind(id),
      ];
      const out = await DB.batch(stmts);
      const claimed = Number(out?.[0]?.meta?.changes || out?.[0]?.results?.length || 0);
      if (!claimed) return bad("退款已被执行或状态已变化（防止重复冲销）");
      await audit(env, me, "refund", id, "execute", "approved", "executed", "冲销收款 ¥" + rf.amount);
      if (rf.requested_by && rf.requested_by !== me.id) { try { await notify(env, { to_id: rf.requested_by, kind: "refund_executed", title: `退款已执行 ¥${rf.amount}`, body: "已冲销对应收款", next_step: "知悉", event_key: `refund_exec:${id}:${rf.requested_by}` }); } catch { } }
      return json({ ok: true, status: "executed" });
    }
  }

  return null;
}
