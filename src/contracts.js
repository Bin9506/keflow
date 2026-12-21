// 合同管理模块：合同台账（客户 / 项目 / 金额 / 签订日期 / 状态 / 销售 / 设计 / 地址 / 交期 / 付款计划）
// 状态流转：draft 草稿 → active 生效 → changed 变更 / done 完成；任意状态 → cancelled（终态，须填原因）
// 数据范围：没有 cust.view_all 且没有 project.view_all 的人，只能看自己数据范围内客户（本人 / 指定人员 / 团队 / 部门）或自己参与项目（projects.owner_id/assignee_id）的合同
// 写权限：cust.edit 或 project.create，且必须是该客户负责人（或有 cust.edit_other / cust.view_all），或参与该项目
// 金额：只有草稿可改；合同生效后（非 draft）不允许再改金额（如需变更请作废重签）
import { scopeSqlFor } from "./scope.js";

const STATUS = ["draft", "active", "changed", "done", "cancelled"];
// 允许的状态流转：cancelled 为终态，不在此表内
const NEXT_STATUS = {
  draft: ["active", "cancelled"],
  active: ["changed", "done", "cancelled"],
  changed: ["done", "cancelled"],
  done: ["cancelled"],
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

export async function contractRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, all, one, run } = ctx;

  const seeAll = () => can(me, "cust.view_all") || can(me, "project.view_all");
  // 数据范围 SQL 片段（查询需 JOIN customers c / projects p）：客户负责人走共用范围（全店 / 指定人员 / 团队 / 部门 / 仅本人，见 src/scope.js），
  // 自己负责或参与的项目（p.owner_id / p.assignee_id）也能看
  const scopeSql = () => {
    if (seeAll()) return { sql: "", args: [] };
    const sc = scopeSqlFor(me, { col: "c.owner_id" });
    return { sql: `(p.owner_id=? OR p.assignee_id=? OR ${sc.sql})`, args: [me.id, me.id, ...sc.args] };
  };
  const canWrite = () => can(me, "cust.edit") || can(me, "project.create");
  // 能否操作这条合同：客户负责人 / 有客户编辑权，或（有 project.create 且）参与该项目
  const canAct = (r) => {
    const customerOk = can(me, "cust.view_all") || can(me, "cust.edit_other") || Number(r.cowner) === Number(me.id);
    const projectOk = !!r.project_id && can(me, "project.create") &&
      (can(me, "project.view_all") || Number(r.powner) === Number(me.id) || Number(r.pasignee) === Number(me.id));
    return customerOk || projectOk;
  };
  const loadVisible = async (id) => {
    const sc = scopeSql();
    return one(`SELECT ct.*, c.owner_id cowner, p.owner_id powner, p.assignee_id pasignee
      FROM contracts ct JOIN customers c ON c.id=ct.customer_id LEFT JOIN projects p ON p.id=ct.project_id
      WHERE ct.id=? ${sc.sql ? "AND " + sc.sql : ""}`, id, ...sc.args);
  };
  const userExists = async (uid) => !!(await one("SELECT id FROM users WHERE id=?", uid));

  /* ---------- 列表 ---------- */
  if (p === "/contracts" && m === "GET") {
    const where = ["1=1"], args = [];
    const sc = scopeSql();
    if (sc.sql) { where.push(sc.sql); args.push(...sc.args); }
    const cid = Number(url.searchParams.get("customer_id")) || 0;
    if (cid) { where.push("ct.customer_id=?"); args.push(cid); }
    const pid = Number(url.searchParams.get("project_id")) || 0;
    if (pid) { where.push("ct.project_id=?"); args.push(pid); }
    const st = str(url.searchParams.get("status"), 20);
    if (st) {
      if (!STATUS.includes(st)) return bad("状态取值不对");
      where.push("ct.status=?"); args.push(st);
    }
    const from = str(url.searchParams.get("from"), 10), to = str(url.searchParams.get("to"), 10);
    if (from) {
      if (!dateOk(from)) return bad("起始日期格式应为 YYYY-MM-DD");
      where.push("ct.sign_date>=?"); args.push(from);
    }
    if (to) {
      if (!dateOk(to)) return bad("截止日期格式应为 YYYY-MM-DD");
      where.push("ct.sign_date<=?"); args.push(to);
    }
    const kw = str(url.searchParams.get("q"), 40);
    if (kw) { where.push("(ct.code LIKE ? OR c.name LIKE ?)"); args.push(`%${kw}%`, `%${kw}%`); }
    const rows = await all(`SELECT ct.id,ct.code,ct.customer_id,ct.project_id,ct.amount,ct.sign_date,ct.status,
        ct.sales_id,ct.design_id,ct.address,ct.delivery_date,ct.payment_plan,ct.note,
        ct.created_by,ct.created_at,ct.updated_at,ct.cancel_reason,ct.cancelled_at,
        c.name customer_name, c.owner_id customer_owner_id,
        p.name project_name, p.owner_id project_owner_id, p.assignee_id project_assignee_id,
        s.name sales_name, d.name design_name
      FROM contracts ct
      JOIN customers c ON c.id=ct.customer_id
      LEFT JOIN projects p ON p.id=ct.project_id
      LEFT JOIN users s ON s.id=ct.sales_id
      LEFT JOIN users d ON d.id=ct.design_id
      WHERE ${where.join(" AND ")}
      ORDER BY ct.sign_date DESC, ct.id DESC LIMIT 300`, ...args);
    return json({ rows });
  }

  /* ---------- 汇总：按状态统计数量/金额；按签订月份统计成交（active/changed/done） ---------- */
  if (p === "/contracts/summary" && m === "GET") {
    const where = ["1=1"], args = [];
    const sc = scopeSql();
    if (sc.sql) { where.push(sc.sql); args.push(...sc.args); }
    const from = str(url.searchParams.get("from"), 10), to = str(url.searchParams.get("to"), 10);
    if (from) {
      if (!dateOk(from)) return bad("起始日期格式应为 YYYY-MM-DD");
      where.push("ct.sign_date>=?"); args.push(from);
    }
    if (to) {
      if (!dateOk(to)) return bad("截止日期格式应为 YYYY-MM-DD");
      where.push("ct.sign_date<=?"); args.push(to);
    }
    const base = `FROM contracts ct
      JOIN customers c ON c.id=ct.customer_id
      LEFT JOIN projects p ON p.id=ct.project_id
      WHERE ${where.join(" AND ")}`;
    const [byStatus, byMonth] = await Promise.all([
      all(`SELECT ct.status, COUNT(*) n, COALESCE(SUM(ct.amount),0) amt ${base} GROUP BY ct.status`, ...args),
      all(`SELECT substr(ct.sign_date,1,7) ym, COUNT(*) n, COALESCE(SUM(ct.amount),0) amt ${base}
        AND ct.status IN ('active','changed','done') AND ct.sign_date IS NOT NULL
        GROUP BY substr(ct.sign_date,1,7) ORDER BY ym`, ...args),
    ]);
    const by_status = Object.fromEntries(STATUS.map((s) => [s, { count: 0, amount: 0 }]));
    for (const r of byStatus) {
      if (!by_status[r.status]) continue;
      by_status[r.status] = { count: Number(r.n || 0), amount: Number(r.amt || 0) };
    }
    const total_active_amount = ["active", "changed", "done"].reduce((a, s) => a + by_status[s].amount, 0);
    return json({
      total_active_amount,
      draft_amount: by_status.draft.amount,
      cancelled_amount: by_status.cancelled.amount,
      by_status,
      by_month: byMonth.map((r) => ({ month: r.ym, count: Number(r.n || 0), amount: Number(r.amt || 0) })),
    });
  }

  /* ---------- 新建 ---------- */
  if (p === "/contracts" && m === "POST") {
    if (!canWrite()) return bad("当前角色没有登记合同的权限", 403);
    const b = await body();
    const cid = Number(b.customer_id) || 0;
    if (!cid) return bad("请选择客户");
    const c = await one("SELECT id,name,owner_id,address FROM customers WHERE id=? AND deleted_at IS NULL", cid);
    if (!c) return bad("客户不存在或已在回收站", 404);
    const amount = num(b.amount);
    if (!(amount > 0)) return bad("合同金额必须大于 0");
    const signDate = str(b.sign_date, 10);
    if (!signDate) return bad("请填写签订日期");
    if (!dateOk(signDate)) return bad("签订日期格式应为 YYYY-MM-DD");
    let project = null;
    if (b.project_id !== undefined && b.project_id !== null && b.project_id !== "") {
      const pid = Number(b.project_id) || 0;
      project = pid ? await one("SELECT id,name,customer_id,owner_id,assignee_id FROM projects WHERE id=?", pid) : null;
      if (!project) return bad("关联项目不存在", 404);
      if (Number(project.customer_id) !== cid) return bad("关联项目不属于该客户");
    }
    if (!canAct({ cowner: c.owner_id, project_id: project?.id || null, powner: project?.owner_id, pasignee: project?.assignee_id })) {
      return bad("只能为自己名下客户或自己参与的项目登记合同", 403);
    }
    const status = b.status === undefined || b.status === null || b.status === "" ? "draft" : String(b.status);
    if (!["draft", "active"].includes(status)) return bad("新建合同状态只能是 draft 或 active");
    let salesId = Number(b.sales_id) || 0;
    if (salesId && !(await userExists(salesId))) return bad("销售不存在");
    if (!salesId) salesId = Number(c.owner_id) || Number(me.id);
    let designId = Number(b.design_id) || 0;
    if (designId && !(await userExists(designId))) return bad("设计不存在");
    const deliveryDate = str(b.delivery_date, 10);
    if (deliveryDate && !dateOk(deliveryDate)) return bad("交期格式应为 YYYY-MM-DD");
    let plan = null;
    if (b.payment_plan !== undefined && b.payment_plan !== null && b.payment_plan !== "") {
      plan = typeof b.payment_plan === "string" ? b.payment_plan.trim() : JSON.stringify(b.payment_plan);
      if (!plan) plan = null;
    }
    const now = nowCN();
    const yyyymm = signDate.slice(0, 7).replace("-", "");
    let id = 0, code = "";
    // 编号：HT + 签订年月 + 3 位序号；并发下撞 UNIQUE 时重算一次
    for (let i = 0; i < 5 && !id; i++) {
      const mx = await one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM contracts WHERE code LIKE ?", `HT${yyyymm}%`);
      code = `HT${yyyymm}${String(Number(mx?.n || 0) + 1).padStart(3, "0")}`;
      try {
        const r = await run(`INSERT INTO contracts(code,customer_id,project_id,amount,sign_date,status,sales_id,design_id,
            address,delivery_date,payment_plan,note,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          code, cid, project ? project.id : null, amount, signDate, status, salesId, designId || null,
          str(b.address, 200) || str(c.address, 200) || null, deliveryDate || null, plan,
          str(b.note, 500) || null, me.id, now, now);
        id = Number(r.meta.last_row_id);
      } catch (e) {
        if (!/UNIQUE/.test(String(e.message || e))) throw e;
      }
    }
    if (!id) return bad("合同编号生成失败，请重试", 500);
    await audit(env, me, "contract", id, "create", c.name, code, "");
    return json({ ok: true, id, code, status });
  }

  /* ---------- 编辑 / 状态流转 ---------- */
  let mm;
  if ((mm = p.match(/^\/contracts\/(\d+)$/)) && m === "PATCH") {
    const id = Number(mm[1]);
    if (!canWrite()) return bad("当前角色没有编辑合同的权限", 403);
    const ct = await loadVisible(id);
    if (!ct) return bad("合同不存在，或你没有权限查看", 404);
    if (!canAct(ct)) return bad("只能编辑自己名下客户或自己参与项目的合同", 403);
    if (ct.status === "cancelled") return bad("合同已取消，不能再修改");
    const b = await body();
    if (b.customer_id !== undefined && Number(b.customer_id) !== Number(ct.customer_id)) return bad("合同不能更换客户");
    const sets = [], args = [], changed = [];
    const now = nowCN();

    if (b.amount !== undefined) {
      const amount = num(b.amount);
      if (!(amount > 0)) return bad("合同金额必须大于 0");
      if (amount !== Number(ct.amount)) {
        if (ct.status !== "draft") return bad("合同已生效，不能再修改金额");
        sets.push("amount=?"); args.push(amount);
        changed.push({ field: "amount", from: ct.amount, to: amount });
      }
    }
    if (b.sign_date !== undefined) {
      const sd = str(b.sign_date, 10);
      if (!dateOk(sd)) return bad("签订日期格式应为 YYYY-MM-DD");
      if (sd !== ct.sign_date) {
        sets.push("sign_date=?"); args.push(sd);
        changed.push({ field: "sign_date", from: ct.sign_date, to: sd });
      }
    }
    if (b.project_id !== undefined) {
      if (b.project_id === null || b.project_id === "") {
        if (ct.project_id !== null) { sets.push("project_id=?"); args.push(null); changed.push({ field: "project_id", from: ct.project_id, to: null }); }
      } else {
        const pid = Number(b.project_id) || 0;
        const project = pid ? await one("SELECT id,name,customer_id,owner_id,assignee_id FROM projects WHERE id=?", pid) : null;
        if (!project) return bad("关联项目不存在", 404);
        if (Number(project.customer_id) !== Number(ct.customer_id)) return bad("关联项目不属于该客户");
        if (pid !== Number(ct.project_id)) { sets.push("project_id=?"); args.push(pid); changed.push({ field: "project_id", from: ct.project_id, to: pid }); }
      }
    }
    if (b.sales_id !== undefined) {
      const sid = Number(b.sales_id) || 0;
      if (sid && !(await userExists(sid))) return bad("销售不存在");
      if (sid !== Number(ct.sales_id)) { sets.push("sales_id=?"); args.push(sid || null); changed.push({ field: "sales_id", from: ct.sales_id, to: sid || null }); }
    }
    if (b.design_id !== undefined) {
      const did = Number(b.design_id) || 0;
      if (did && !(await userExists(did))) return bad("设计不存在");
      if (did !== Number(ct.design_id)) { sets.push("design_id=?"); args.push(did || null); changed.push({ field: "design_id", from: ct.design_id, to: did || null }); }
    }
    if (b.address !== undefined) {
      const v = str(b.address, 200) || null;
      if (v !== (ct.address || null)) { sets.push("address=?"); args.push(v); changed.push({ field: "address", from: ct.address, to: v }); }
    }
    if (b.delivery_date !== undefined) {
      const v = str(b.delivery_date, 10);
      if (v && !dateOk(v)) return bad("交期格式应为 YYYY-MM-DD");
      if ((v || null) !== (ct.delivery_date || null)) { sets.push("delivery_date=?"); args.push(v || null); changed.push({ field: "delivery_date", from: ct.delivery_date, to: v || null }); }
    }
    if (b.payment_plan !== undefined) {
      let v = null;
      if (b.payment_plan !== null && b.payment_plan !== "") v = typeof b.payment_plan === "string" ? b.payment_plan.trim() : JSON.stringify(b.payment_plan);
      if (v !== (ct.payment_plan || null)) { sets.push("payment_plan=?"); args.push(v); changed.push({ field: "payment_plan", from: ct.payment_plan, to: v }); }
    }
    if (b.note !== undefined) {
      const v = str(b.note, 500) || null;
      if (v !== (ct.note || null)) { sets.push("note=?"); args.push(v); changed.push({ field: "note", from: ct.note, to: v }); }
    }

    // 状态流转
    let newStatus = ct.status, cancelReason = "";
    if (b.status !== undefined) {
      const target = String(b.status || "");
      if (!STATUS.includes(target)) return bad("状态取值不对");
      if (target !== ct.status) {
        if (!(NEXT_STATUS[ct.status] || []).includes(target)) return bad(`合同状态不能从 ${ct.status} 改为 ${target}`);
        if (target === "active" || target === "changed" || target === "done") {
          const amount = b.amount !== undefined ? num(b.amount) : Number(ct.amount);
          const sd = b.sign_date !== undefined ? str(b.sign_date, 10) : ct.sign_date;
          if (!(amount > 0) || !sd) return bad("生效前请填写合同金额和签订日期");
        }
        if (target === "cancelled") {
          cancelReason = str(b.cancel_reason, 200);
          if (!cancelReason) return bad("取消合同必须填写原因");
          sets.push("cancel_reason=?", "cancelled_at=?"); args.push(cancelReason, now);
        }
        newStatus = target;
        sets.push("status=?"); args.push(target);
      }
    }

    if (!sets.length) return bad("没有要更新的内容");
    sets.push("updated_at=?"); args.push(now);
    await run(`UPDATE contracts SET ${sets.join(",")} WHERE id=?`, ...args, id);
    if (newStatus === "active") { try { const { spawnAutoTasks } = await import("./tasks.js");
      const cu = await one("SELECT owner_id,name FROM customers WHERE id=?", ct.customer_id);
      const prj = ct.project_id ? await one("SELECT owner_id,assignee_id FROM projects WHERE id=?", ct.project_id) : null;
      await spawnAutoTasks({ all: (sql, ...a) => all(sql, ...a), one: (sql, ...a) => one(sql, ...a), run: (sql, ...a) => run(sql, ...a) },
        "contract_active", { owner_id: (prj && (prj.assignee_id || prj.owner_id)) || (cu && cu.owner_id) || me.id, customer_id: ct.customer_id, project_id: ct.project_id || 0, created_by: me.id,
          note: `客户「${cu ? cu.name : ""}」合同 ${ct.code} 已生效，请审核下单资料` }, now);
    } catch (e) { } }
    if (changed.length) {
      await audit(env, me, "contract", id, "edit",
        JSON.stringify(Object.fromEntries(changed.map((x) => [x.field, x.from]))).slice(0, 300),
        JSON.stringify(Object.fromEntries(changed.map((x) => [x.field, x.to]))).slice(0, 300),
        str(b.reason, 200));
    }
    if (newStatus !== ct.status) {
      await audit(env, me, "contract", id, newStatus === "cancelled" ? "cancel" : "status", ct.status, newStatus,
        newStatus === "cancelled" ? cancelReason : str(b.reason, 200));
    }
    const row = await one("SELECT * FROM contracts WHERE id=?", id);
    return json({ ok: true, contract: row });
  }

  /* ---------- 删除：仅草稿 ---------- */
  if ((mm = p.match(/^\/contracts\/(\d+)$/)) && m === "DELETE") {
    const id = Number(mm[1]);
    if (!canWrite()) return bad("当前角色没有删除合同的权限", 403);
    const ct = await loadVisible(id);
    if (!ct) return bad("合同不存在，或你没有权限查看", 404);
    if (!canAct(ct)) return bad("只能删除自己名下客户或自己参与项目的合同", 403);
    if (ct.status !== "draft") return bad("只有草稿合同可以删除");
    await run("DELETE FROM contracts WHERE id=?", id);
    await audit(env, me, "contract", id, "delete", ct.code, "", "");
    return json({ ok: true });
  }

  return null;
}