// 生产模块：工厂订单 / 到货登记 / 缺件补件（规划 11.2、11.3、13）
// 订单状态：pending 待下单 → ordered 已下单 → producing 生产中 → shipped 已发货
//          → partial 部分到货 / arrived 已到货（由到货登记按累计数量判定）→ done 已完成
//          pending / ordered 可取消为 exception（须填原因）
// 补件状态：requested 待下单 → ordered 已下单 → arrived 已到货 → installed 已安装；requested / ordered 可取消
// 数据范围：没有 project.view_all（或 issue.view_all）的人，只能看自己负责/参与的项目，
//          或客户负责人是自己（含团队/部门范围 me.scope_ids）的项目下的记录。
import { loadProject } from "./projects.js";
import { scopeUserIds } from "./scope.js";

const ORDER_STATUS = ["pending", "ordered", "producing", "shipped", "partial", "arrived", "exception", "done"];
const ORDER_NAME = { pending: "待下单", ordered: "已下单", producing: "生产中", shipped: "已发货", partial: "部分到货", arrived: "已到货", exception: "异常", done: "已完成" };
// 允许的手工流转；arrived 由到货登记接口写入，不走 PATCH
const ORDER_NEXT = {
  pending: ["ordered", "exception"],
  ordered: ["producing", "exception"],
  producing: ["shipped"],
  shipped: [],
  partial: ["done"],
  arrived: ["done"],
  exception: [],
  done: [],
};
const PART_STATUS = ["requested", "ordered", "arrived", "installed", "cancelled"];
const PART_NAME = { requested: "待下单", ordered: "已下单", arrived: "已到货", installed: "已安装", cancelled: "已取消" };
const PART_ACT = {
  order:   { from: ["requested"], to: "ordered",   at: "ordered_at",   label: "下单" },
  arrive:  { from: ["ordered"],   to: "arrived",   at: "arrived_at",   label: "到货" },
  install: { from: ["arrived"],   to: "installed", at: "installed_at", label: "安装" },
  cancel:  { from: ["requested", "ordered"], to: "cancelled", at: null, label: "取消" },
};

const str = (v, n) => String(v ?? "").trim().slice(0, n);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const todayCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

export async function productionRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, all, one, run } = ctx;

  const idsOf = (u) => scopeUserIds(u) || [u.id];   // 全店 / 指定人员 / 团队 / 部门 → user_id 列表（含本人），见 src/scope.js
  // 查询须 JOIN projects p / customers c；别名固定
  const scopeSql = () => {
    if (can(me, "project.view_all") || can(me, "issue.view_all")) return { sql: "", args: [] };
    const ids = idsOf(me), ph = ids.map(() => "?").join(",");
    return {
      sql: `(p.owner_id=? OR p.assignee_id=? OR p.created_by=? OR c.owner_id=? OR p.owner_id IN (${ph}) OR c.owner_id IN (${ph}))`,
      args: [me.id, me.id, me.id, me.id, ...ids, ...ids],
    };
  };
  const applyScope = (where, args) => {
    const sc = scopeSql();
    if (sc.sql) { where.push(sc.sql); args.push(...sc.args); }
  };
  const nextCode = async (prefix, table) => {
    const ym = todayCN().slice(0, 7).replace("-", "");
    const mx = await one(`SELECT COALESCE(MAX(CAST(substr(code,?) AS INTEGER)),0) n FROM ${table} WHERE code LIKE ?`,
      prefix.length + 7, `${prefix}${ym}%`);
    return `${prefix}${ym}${String(Number(mx?.n || 0) + 1).padStart(3, "0")}`;
  };
  const loadOrder = async (id) => {
    const o = await one(`SELECT o.*, p.name project_name, c.name cname
      FROM factory_orders o JOIN projects p ON p.id=o.project_id
      LEFT JOIN customers c ON c.id=o.customer_id WHERE o.id=?`, id);
    if (!o) return null;
    return (await loadProject(env, me, o.project_id, can)) ? o : null;
  };
  const loadPart = async (id) => {
    const pt = await one(`SELECT pt.*, p.name project_name, c.name cname
      FROM parts pt JOIN projects p ON p.id=pt.project_id
      LEFT JOIN customers c ON c.id=p.customer_id WHERE pt.id=?`, id);
    if (!pt) return null;
    return (await loadProject(env, me, pt.project_id, can)) ? pt : null;
  };
  const touchOrder = async (orderId, now) => {
    if (orderId) await run("UPDATE factory_orders SET updated_at=? WHERE id=?", now, orderId);
  };

  /* ---------- 订单列表 ---------- */
  if (p === "/production/orders" && m === "GET") {
    const where = ["1=1"], args = [];
    applyScope(where, args);
    const pid = Number(url.searchParams.get("project_id")) || 0;
    if (pid) { where.push("o.project_id=?"); args.push(pid); }
    const st = str(url.searchParams.get("status"), 20);
    if (st) {
      if (!ORDER_STATUS.includes(st)) return bad("订单状态取值不对");
      where.push("o.status=?"); args.push(st);
    }
    const kw = str(url.searchParams.get("q"), 40);
    if (kw) {
      where.push("(o.code LIKE ? OR o.factory_name LIKE ? OR o.category LIKE ? OR o.note LIKE ?)");
      args.push(`%${kw}%`, `%${kw}%`, `%${kw}%`, `%${kw}%`);
    }
    const rows = await all(`SELECT o.*, p.name project_name, c.name cname,
        (SELECT COALESCE(SUM(a.qty),0) FROM arrivals a WHERE a.order_id=o.id) received_qty,
        (SELECT a.expected_qty FROM arrivals a WHERE a.order_id=o.id ORDER BY a.id DESC LIMIT 1) expected_qty
      FROM factory_orders o JOIN projects p ON p.id=o.project_id
      LEFT JOIN customers c ON c.id=o.customer_id
      WHERE ${where.join(" AND ")} ORDER BY o.order_date DESC, o.id DESC LIMIT 300`, ...args);
    return json({ rows });
  }

  /* ---------- 新建订单 ---------- */
  if (p === "/production/orders" && m === "POST") {
    if (!can(me, "project.edit") && !can(me, "project.create")) return bad("当前角色没有「创建工厂订单」权限", 403);
    const b = await body();
    const pid = Number(b.project_id) || 0;
    if (!pid) return bad("请选择交付项目");
    const pr = await loadProject(env, me, pid, can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    const factory = str(b.factory_name, 60);
    if (!factory) return bad("请填写工厂名称");
    if (b.order_date && !dateOk(b.order_date)) return bad("下单日期格式应为 YYYY-MM-DD");
    if (b.expected_at && !dateOk(b.expected_at)) return bad("预计到货日期格式应为 YYYY-MM-DD");
    let ownerId = Number(b.owner_id) || me.id;
    if (b.owner_id) {
      const e = await one("SELECT 1 x FROM employees WHERE user_id=? AND status='active'", ownerId);
      if (!e) return bad("订单负责人不存在或已离职");
    }
    const now = nowCN();
    const code = await nextCode("GD", "factory_orders");
    const r = await run(`INSERT INTO factory_orders(code,project_id,customer_id,factory_name,category,order_date,expected_at,status,note,owner_id,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code, pid, pr.customer_id, factory, str(b.category, 40) || null,
      b.order_date ? str(b.order_date, 10) : todayCN(), b.expected_at ? str(b.expected_at, 10) : null,
      "pending", str(b.note, 500) || null, ownerId, me.id, now, now);
    const id = Number(r.meta.last_row_id);
    await audit(env, me, "factory_order", id, "create", "", code, str(b.note, 500));
    try { const { spawnAutoTasks } = await import("./tasks.js");
      const now2 = nowCN();
      await spawnAutoTasks({ all: (sql, ...a) => all(sql, ...a), one: (sql, ...a) => one(sql, ...a), run: (sql, ...a) => run(sql, ...a) },
        "factory_ordered", { owner_id: ownerId || me.id, customer_id: pr.customer_id, project_id: pid, factory_order_id: id, created_by: me.id, note: `工厂订单 ${code} 已下单（${factory}），请跟踪生产与到货` }, now2);
    } catch (e) { }
    return json({ ok: true, id, code });
  }

  /* ---------- 订单详情 / 编辑 ---------- */
  let mm;
  if ((mm = p.match(/^\/production\/orders\/(\d+)$/)) && (m === "GET" || m === "PATCH")) {
    const id = Number(mm[1]);
    const o = await loadOrder(id);
    if (!o) return bad("工厂订单不存在，或你没有权限查看", 404);

    if (m === "GET") {
      const [arrivals, parts, agg] = await Promise.all([
        all("SELECT * FROM arrivals WHERE order_id=? ORDER BY id", id),
        all("SELECT * FROM parts WHERE order_id=? ORDER BY id", id),
        one("SELECT COALESCE(SUM(qty),0) received_qty, MAX(expected_qty) expected_qty FROM arrivals WHERE order_id=?", id),
      ]);
      return json({
        order: { ...o, received_qty: Number(agg?.received_qty || 0), expected_qty: agg?.expected_qty == null ? null : Number(agg.expected_qty) },
        arrivals, parts,
      });
    }

    if (!can(me, "project.edit") && !can(me, "project.create")) return bad("当前角色没有「编辑工厂订单」权限", 403);
    const b = await body();
    const upd = {};
    if (b.factory_name !== undefined) {
      const v = str(b.factory_name, 60);
      if (!v) return bad("工厂名称不能为空");
      upd.factory_name = v;
    }
    if (b.category !== undefined) upd.category = str(b.category, 40) || null;
    if (b.note !== undefined) upd.note = str(b.note, 500) || null;
    if (b.order_date !== undefined) {
      const v = str(b.order_date, 10);
      if (v && !dateOk(v)) return bad("下单日期格式应为 YYYY-MM-DD");
      upd.order_date = v || null;
    }
    if (b.expected_at !== undefined) {
      const v = str(b.expected_at, 10);
      if (v && !dateOk(v)) return bad("预计到货日期格式应为 YYYY-MM-DD");
      upd.expected_at = v || null;
    }
    if (b.owner_id !== undefined) {
      const v = Number(b.owner_id) || 0;
      if (v) {
        const e = await one("SELECT 1 x FROM employees WHERE user_id=? AND status='active'", v);
        if (!e) return bad("订单负责人不存在或已离职");
      }
      upd.owner_id = v || null;
    }
    let from = o.status, to = o.status;
    if (b.status !== undefined && str(b.status, 20) !== o.status) {
      to = str(b.status, 20);
      if (!ORDER_STATUS.includes(to)) return bad("订单状态取值不对");
      const allowed = ORDER_NEXT[o.status] || [];
      if (!allowed.includes(to)) return bad(`订单当前是「${ORDER_NAME[o.status]}」，不能改为「${ORDER_NAME[to]}」`);
      if (to === "exception") {
        const reason = str(b.note || b.reason, 500);
        if (!reason) return bad("取消订单请填写原因");
        upd.note = reason;
      }
      if (to === "done" && !o.arrived_at) return bad("订单还有未到货数量，完成前请先登记到货");
      upd.status = to;
    }
    if (!Object.keys(upd).length) return bad("没有要修改的内容");
    upd.updated_at = nowCN();
    const sets = Object.keys(upd).map((k) => `${k}=?`).join(",");
    await run(`UPDATE factory_orders SET ${sets} WHERE id=?`, ...Object.values(upd), id);
    await audit(env, me, "factory_order", id, to !== from ? (to === "exception" ? "cancel" : "advance") : "edit",
      from, to, str(b.note || b.reason, 500));
    const fresh = await one("SELECT * FROM factory_orders WHERE id=?", id);
    return json({ ok: true, order: fresh });
  }

  /* ---------- 到货登记 ---------- */
  if ((mm = p.match(/^\/production\/orders\/(\d+)\/arrivals$/)) && m === "POST") {
    const id = Number(mm[1]);
    const o = await loadOrder(id);
    if (!o) return bad("工厂订单不存在，或你没有权限查看", 404);
    if (!can(me, "project.edit") && !can(me, "project.create") && !can(me, "issue.handle")) return bad("当前角色没有「登记到货」权限", 403);
    if (!["shipped", "partial", "arrived"].includes(o.status)) return bad(`订单当前是「${ORDER_NAME[o.status]}」，发货后才能登记到货`);
    const b = await body();
    const qty = num(b.qty);
    if (qty <= 0) return bad("本次到货数量必须大于 0");
    let expected = num(b.expected_qty);
    if (expected <= 0) {
      const last = await one("SELECT expected_qty FROM arrivals WHERE order_id=? ORDER BY id DESC LIMIT 1", id);
      expected = num(last?.expected_qty) || qty;
    }
    const at = b.arrived_at ? str(b.arrived_at, 19) : nowCN();
    const now = nowCN();
    await run(`INSERT INTO arrivals(order_id,project_id,arrived_at,qty,expected_qty,note,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?)`, id, o.project_id, at, qty, expected, str(b.note, 500) || null, me.id, now);
    const agg = await one("SELECT COALESCE(SUM(qty),0) received_qty FROM arrivals WHERE order_id=?", id);
    const received = Number(agg?.received_qty || 0);
    const full = received >= expected;
    const status = full ? "arrived" : "partial";
    const upd = { status, updated_at: now };
    if (full && !o.arrived_at) upd.arrived_at = at;
    await run(`UPDATE factory_orders SET ${Object.keys(upd).map((k) => `${k}=?`).join(",")} WHERE id=?`, ...Object.values(upd), id);
    await audit(env, me, "factory_order", id, "arrive", o.status, status, `到货 ${qty}，累计 ${received}/${expected}`);
    if (full) { try { const { spawnAutoTasks } = await import("./tasks.js");
      const pr = await one("SELECT owner_id,assignee_id FROM projects WHERE id=?", o.project_id);
      await spawnAutoTasks({ all: (sql, ...a) => all(sql, ...a), one: (sql, ...a) => one(sql, ...a), run: (sql, ...a) => run(sql, ...a) },
        "order_arrived", { owner_id: (pr && (pr.assignee_id || pr.owner_id)) || me.id, customer_id: o.customer_id, project_id: o.project_id, factory_order_id: id, created_by: me.id, note: `工厂订单 ${o.code} 已全部到货（${received}），请安排安装` }, now);
    } catch (e) { } }
    return json({ ok: true, status, received_qty: received, expected_qty: expected });
  }

  /* ---------- 缺件 / 补件列表 ---------- */
  if (p === "/production/parts" && m === "GET") {
    const where = ["1=1"], args = [];
    applyScope(where, args);
    const pid = Number(url.searchParams.get("project_id")) || 0;
    if (pid) { where.push("pt.project_id=?"); args.push(pid); }
    const st = str(url.searchParams.get("status"), 20);
    if (st) {
      if (!PART_STATUS.includes(st)) return bad("补件状态取值不对");
      where.push("pt.status=?"); args.push(st);
    }
    const rows = await all(`SELECT pt.*, p.name project_name, c.name cname, o.code order_code
      FROM parts pt JOIN projects p ON p.id=pt.project_id
      LEFT JOIN customers c ON c.id=p.customer_id
      LEFT JOIN factory_orders o ON o.id=pt.order_id
      WHERE ${where.join(" AND ")} ORDER BY pt.updated_at DESC, pt.id DESC LIMIT 300`, ...args);
    return json({ rows });
  }

  /* ---------- 登记缺件 / 补件 ---------- */
  if (p === "/production/parts" && m === "POST") {
    if (!can(me, "issue.handle") && !can(me, "project.edit")) return bad("当前角色没有「登记缺件 / 补件」权限", 403);
    const b = await body();
    const pid = Number(b.project_id) || 0;
    if (!pid) return bad("请选择交付项目");
    const pr = await loadProject(env, me, pid, can);
    if (!pr) return bad("项目不存在，或你没有权限查看", 404);
    const name = str(b.name, 60);
    if (!name) return bad("请填写补件名称");
    const qty = num(b.qty);
    if (qty <= 0) return bad("补件数量必须大于 0");
    let orderId = Number(b.order_id) || 0;
    if (orderId) {
      const o = await one("SELECT id,project_id FROM factory_orders WHERE id=?", orderId);
      if (!o || Number(o.project_id) !== pid) return bad("关联的工厂订单不存在，或不属于该项目");
    }
    if (b.expected_at && !dateOk(b.expected_at)) return bad("预计到货日期格式应为 YYYY-MM-DD");
    const now = nowCN();
    const code = await nextCode("BJ", "parts");
    const r = await run(`INSERT INTO parts(code,project_id,order_id,name,qty,reason,status,factory,ordered_at,expected_at,arrived_at,installed_at,note,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code, pid, orderId || null, name, qty, str(b.reason, 300) || null, "requested",
      str(b.factory, 60) || null, null, b.expected_at ? str(b.expected_at, 10) : null, null, null,
      str(b.note, 500) || null, me.id, now, now);
    const id = Number(r.meta.last_row_id);
    await touchOrder(orderId, now);
    await audit(env, me, "part", id, "create", "", "requested", str(b.reason, 300));
    return json({ ok: true, id, code });
  }

  /* ---------- 补件编辑 ---------- */
  if ((mm = p.match(/^\/production\/parts\/(\d+)$/)) && m === "PATCH") {
    const id = Number(mm[1]);
    const pt = await loadPart(id);
    if (!pt) return bad("补件不存在，或你没有权限查看", 404);
    if (!can(me, "issue.handle") && !can(me, "project.edit")) return bad("当前角色没有「编辑补件」权限", 403);
    const b = await body();
    const upd = {};
    if (b.name !== undefined) {
      const v = str(b.name, 60);
      if (!v) return bad("补件名称不能为空");
      upd.name = v;
    }
    if (b.qty !== undefined) {
      const v = num(b.qty);
      if (v <= 0) return bad("补件数量必须大于 0");
      upd.qty = v;
    }
    if (b.reason !== undefined) upd.reason = str(b.reason, 300) || null;
    if (b.factory !== undefined) upd.factory = str(b.factory, 60) || null;
    if (b.note !== undefined) upd.note = str(b.note, 500) || null;
    if (b.expected_at !== undefined) {
      const v = str(b.expected_at, 10);
      if (v && !dateOk(v)) return bad("预计到货日期格式应为 YYYY-MM-DD");
      upd.expected_at = v || null;
    }
    if (!Object.keys(upd).length) return bad("没有要修改的内容");
    upd.updated_at = nowCN();
    await run(`UPDATE parts SET ${Object.keys(upd).map((k) => `${k}=?`).join(",")} WHERE id=?`, ...Object.values(upd), id);
    await touchOrder(pt.order_id, upd.updated_at);
    await audit(env, me, "part", id, "edit", "", "", str(b.reason, 300));
    return json({ ok: true, part: await one("SELECT * FROM parts WHERE id=?", id) });
  }

  /* ---------- 补件动作：下单 / 到货 / 安装 / 取消 ---------- */
  if ((mm = p.match(/^\/production\/parts\/(\d+)\/(order|arrive|install|cancel)$/)) && m === "POST") {
    const id = Number(mm[1]), act = mm[2];
    const pt = await loadPart(id);
    if (!pt) return bad("补件不存在，或你没有权限查看", 404);
    if (!can(me, "issue.handle") && !can(me, "project.edit")) return bad("当前角色没有「处理补件」权限", 403);
    const def = PART_ACT[act];
    if (!def.from.includes(pt.status)) return bad(`补件当前是「${PART_NAME[pt.status]}」，不能执行「${def.label}」`);
    const b = await body();
    const now = nowCN();
    const upd = { status: def.to, updated_at: now };
    if (def.at) upd[def.at] = now;
    const reason = str(b.note || b.reason, 300);
    if (act === "cancel" && reason) upd.note = reason;
    await run(`UPDATE parts SET ${Object.keys(upd).map((k) => `${k}=?`).join(",")} WHERE id=?`, ...Object.values(upd), id);
    await touchOrder(pt.order_id, now);
    await audit(env, me, "part", id, act, pt.status, def.to, reason);
    if (act === "arrive") { try { const { spawnAutoTasks } = await import("./tasks.js");
      const pr = await one("SELECT owner_id,assignee_id,customer_id FROM projects WHERE id=?", pt.project_id);
      await spawnAutoTasks({ all: (sql, ...a) => all(sql, ...a), one: (sql, ...a) => one(sql, ...a), run: (sql, ...a) => run(sql, ...a) },
        "part_arrived", { owner_id: (pr && (pr.assignee_id || pr.owner_id)) || me.id, customer_id: pr ? pr.customer_id : 0, project_id: pt.project_id, factory_order_id: pt.order_id || 0, created_by: me.id, note: `补件 ${pt.code || ""}（${pt.name}）已到货，请重新安排安装` }, now);
    } catch (e) { } }
    return json({ ok: true, part: await one("SELECT * FROM parts WHERE id=?", id) });
  }

  /* ---------- 汇总 ---------- */
  if (p === "/production/summary" && m === "GET") {
    const where = ["1=1"], args = [];
    applyScope(where, args);
    const from = str(url.searchParams.get("from"), 10), to = str(url.searchParams.get("to"), 10);
    if (from) {
      if (!dateOk(from)) return bad("起始日期格式应为 YYYY-MM-DD");
      where.push("o.order_date>=?"); args.push(from);
    }
    if (to) {
      if (!dateOk(to)) return bad("截止日期格式应为 YYYY-MM-DD");
      where.push("o.order_date<=?"); args.push(to);
    }
    const base = `FROM factory_orders o JOIN projects p ON p.id=o.project_id
      LEFT JOIN customers c ON c.id=o.customer_id WHERE ${where.join(" AND ")}`;
    const pwhere = ["1=1"], pargs = [];
    applyScope(pwhere, pargs);
    const today = todayCN();
    const [byStatus, overdue, byFactory, openParts] = await Promise.all([
      all(`SELECT o.status, COUNT(*) n ${base} GROUP BY o.status`, ...args),
      all(`SELECT COUNT(*) n ${base} AND o.expected_at IS NOT NULL AND substr(o.expected_at,1,10)<? AND o.status NOT IN ('arrived','done')`, ...args, today),
      all(`SELECT COALESCE(NULLIF(TRIM(o.factory_name),''),'未填工厂') factory, COUNT(*) n,
          SUM(CASE WHEN o.expected_at IS NOT NULL AND substr(o.expected_at,1,10)<? AND o.status NOT IN ('arrived','done') THEN 1 ELSE 0 END) overdue
          ${base} GROUP BY factory ORDER BY n DESC`, ...args, today),
      one(`SELECT COUNT(*) n FROM parts pt JOIN projects p ON p.id=pt.project_id
          LEFT JOIN customers c ON c.id=p.customer_id
          WHERE ${pwhere.join(" AND ")} AND pt.status NOT IN ('installed','cancelled')`, ...pargs),
    ]);
    const by_status = Object.fromEntries(ORDER_STATUS.map((s) => [s, 0]));
    for (const r of byStatus) if (by_status[r.status] !== undefined) by_status[r.status] = Number(r.n || 0);
    return json({
      total: ORDER_STATUS.reduce((a, s) => a + by_status[s], 0),
      by_status,
      overdue: Number(overdue[0]?.n || 0),
      open_parts: Number(openParts?.n || 0),
      by_factory: byFactory.map((r) => ({ factory: r.factory, count: Number(r.n || 0), overdue: Number(r.overdue || 0) })),
    });
  }

  return null;
}