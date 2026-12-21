// 安装排期日历（规划 12.1）：只读查询「安装安排」。
// 录入仍走 POST /projects/:id/install-plan（src/projects.js），本模块只做排期查询、按日聚合与冲突 / 超期检测，不重复造录入接口。
// GET /schedule?from=YYYY-MM-DD&to=YYYY-MM-DD&view=day|week|month → 区间内有进场时间的项目 + 按日计数
// GET /schedule/conflicts?from&to → 同一师傅同一天排了 ≥2 单的冲突 + 进场日早于今天、项目仍进行中且未进场的超期项
// 数据范围与 /projects 列表一致：project.view_all → 全部；否则本人 / 团队 / 部门范围内负责、跟进、创建或客户归属的项目
// 字段权限：没有 cust.see_phone → 师傅电话打码；没有 cust.see_address → 安装地址打码（后端执行，与 index.js maskCustomer 同规则）
import { workflow } from "./projects.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s) => DATE_RE.test(s) && !Number.isNaN(new Date(s + "T00:00:00Z").getTime());
const todayCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const dayOf = (s) => String(s || "").slice(0, 10);
const VIEWS = ["day", "week", "month"];
// 已进场：阶段已到「已安装」及之后，或客户进场记录（deliveries）日期不早于进场日
const ENTERED_SQL = `(p.stage IN ('installed','accepted','closed') OR EXISTS(SELECT 1 FROM deliveries d WHERE d.customer_id=p.customer_id AND d.at IS NOT NULL AND substr(d.at,1,10)>=substr(p.install_at,1,10)))`;
const parseWf = (s) => { try { const w = JSON.parse(s); return Array.isArray(w.stages) && w.stages.length ? w : null; } catch { return null; } };
const stageName = (wf, key) => wf.stages.find((s) => s.key === key)?.name || key;

/* 数据范围：与 /projects 列表同规则（project.view_all → 全部；否则 scope_ids 范围内 负责人 / 跟进人 / 创建人 / 客户负责人） */
const scopeSql = (me, can) => {
  if (can(me, "project.view_all")) return { sql: "", args: [] };
  const ids = (Array.isArray(me.scope_ids) && me.scope_ids.length) ? me.scope_ids : [me.id];
  const ph = ids.map(() => "?").join(",");
  return { sql: ` AND (p.owner_id IN (${ph}) OR p.assignee_id IN (${ph}) OR p.created_by IN (${ph}) OR c.owner_id IN (${ph}))`, args: [...ids, ...ids, ...ids, ...ids] };
};
/* 脱敏：与 index.js 的 maskPhone / maskAddr 同算法 */
const maskPhone = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 7 ? d.slice(0, 3) + "****" + d.slice(-4) : (p ? "****" : p); };
const maskAddr = (a) => { const s = String(a || ""); return s.length > 6 ? s.slice(0, 6) + "…" : (s ? "…" : s); };

function rangeOf(url) {
  const from = (url.searchParams.get("from") || "").trim(), to = (url.searchParams.get("to") || "").trim();
  if (!isDate(from) || !isDate(to)) return { error: "请提供合法的日期区间 from / to（格式 YYYY-MM-DD）" };
  if (from > to) return { error: "开始日期不能晚于结束日期" };
  return { from, to };
}

export async function scheduleRoutes(ctx) {
  const { env, url, p, m, me, can, bad, json, all } = ctx;
  if (m !== "GET" || (p !== "/schedule" && p !== "/schedule/conflicts")) return null;
  const { from, to, error } = rangeOf(url);
  if (error) return bad(error);

  const sc = scopeSql(me, can);
  const seePhone = can(me, "cust.see_phone"), seeAddr = can(me, "cust.see_address");
  const wf = await workflow(env);
  const pub = (r) => ({
    id: r.id, name: r.name, customer_id: r.customer_id, customer_name: r.customer_name,
    stage: r.stage, stage_name: stageName(parseWf(r.workflow) || wf, r.stage), status: r.status,
    install_at: r.install_at, install_date: dayOf(r.install_at),
    installer_name: r.installer_name, installer_phone: seePhone ? r.installer_phone : maskPhone(r.installer_phone),
    install_address: seeAddr ? r.install_address : maskAddr(r.install_address),
    entered: !!r.entered,
  });
  const COLS = `p.id,p.name,p.stage,p.status,p.install_at,p.installer_name,p.installer_phone,p.install_address,p.customer_id,p.workflow,
    c.name customer_name, ${ENTERED_SQL} entered`;
  const BASE = `FROM projects p JOIN customers c ON c.id=p.customer_id
    WHERE p.status='active' AND p.install_at IS NOT NULL${sc.sql}`;

  /* ---------- 区间项目 + 按日聚合 ---------- */
  if (p === "/schedule") {
    const view = (url.searchParams.get("view") || "").trim();
    if (view && !VIEWS.includes(view)) return bad("view 只能是 day / week / month");
    const rows = await all(`SELECT ${COLS} ${BASE} AND substr(p.install_at,1,10) BETWEEN ? AND ? ORDER BY p.install_at,p.id`, ...sc.args, from, to);
    const list = rows.map(pub);
    const days = [], idx = {};
    for (const r of list) {
      if (!(r.install_date in idx)) { idx[r.install_date] = days.length; days.push({ date: r.install_date, count: 0 }); }
      days[idx[r.install_date]].count++;
    }
    return json({ from, to, view: view || "week", today: todayCN(), total: list.length, rows: list, days });
  }

  /* ---------- 冲突（同师傅同日 ≥2 单）+ 超期（进场日早于今天、仍进行中、未进场） ---------- */
  const inRange = await all(`SELECT ${COLS} ${BASE} AND substr(p.install_at,1,10) BETWEEN ? AND ? AND p.installer_name IS NOT NULL AND p.installer_name<>''
    ORDER BY p.install_at,p.id`, ...sc.args, from, to);
  const groups = new Map();
  for (const r of inRange) {
    const k = r.installer_name + "\u0000" + dayOf(r.install_at);
    if (!groups.has(k)) groups.set(k, { date: dayOf(r.install_at), installer_name: r.installer_name, projects: [] });
    groups.get(k).projects.push(pub(r));
  }
  const conflicts = [...groups.values()].filter((g) => g.projects.length >= 2).map((g) => ({ ...g, count: g.projects.length }));

  const today = todayCN();
  const odRows = await all(`SELECT ${COLS} ${BASE} AND substr(p.install_at,1,10)<? AND NOT ${ENTERED_SQL} ORDER BY p.install_at,p.id`, ...sc.args, today);
  const overdue = odRows.map((r) => {
    const o = pub(r);
    o.days_over = Math.max(1, Math.round((new Date(today) - new Date(o.install_date)) / 86400e3));
    return o;
  });
  return json({ from, to, today, conflicts, conflict_count: conflicts.length, overdue, overdue_count: overdue.length });
}
