// keflow · Cloudflare Worker (D1 + R2)
const STAGES = ["新增客户", "意向客户", "方案报价", "定金客户", "方案深化", "成交客户", "方案下单", "落地交付安装", "已结案"];
const RANK = Object.fromEntries(STAGES.map((s, i) => [s, i + 1]));
const POOLS = ["正常", "待跟进", "蓄水池", "无效"];
const CHANNELS = ["验房渠道", "小区渠道", "设计师渠道", "异业渠道", "自然客流", "线上渠道", "老带新"];
const BRAND_COLORS = ["blue", "green", "purple", "red", "black"];
const BRAND_DEF = { brand_name: "keflow", brand_sub: "客户全流程", login_sub: "客户全流程管理 · 从进店到交付，一户一档", brand_color: "blue", brand_logo: "" };
const TRASH_DAYS = 30;   // 回收站保留天数，到期自动彻底删除

/* ---------------- 工具 ---------------- */
/* 快捷时间段：返回 {from,to,label} 或 null（null=不限时间） */
function rangeOf(k) {
  const t = dayCN(0), d = new Date(t + "T00:00:00+08:00");
  const Y = d.getUTCFullYear(), M = d.getUTCMonth();
  const fmt = x => x.toISOString().slice(0, 10);
  const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0));
  switch (k) {
    case "7d": return { from: dayCN(6), to: t, label: "近 7 天" };
    case "30d": return { from: dayCN(29), to: t, label: "近 30 天" };
    case "90d": return { from: dayCN(89), to: t, label: "近 90 天" };
    case "this_month": return { from: fmt(new Date(Date.UTC(Y, M, 1))), to: t, label: "本月" };
    case "last_month": return { from: fmt(new Date(Date.UTC(Y, M - 1, 1))), to: fmt(lastDay(Y, M - 1)), label: "上月" };
    case "this_quarter": { const q = Math.floor(M / 3) * 3; return { from: fmt(new Date(Date.UTC(Y, q, 1))), to: t, label: "本季度" }; }
    case "this_year": return { from: `${Y}-01-01`, to: t, label: "今年" };
    default: return null;
  }
}
/* 上一段等长区间（用于环比） */
function prevRange(from, to) {
  if (!from || !to) return null;
  const a = new Date(from + "T00:00:00Z"), b = new Date(to + "T00:00:00Z");
  const n = Math.round((b - a) / 86400e3) + 1;
  const pb = new Date(a.getTime() - 86400e3), pa = new Date(a.getTime() - n * 86400e3);
  return { from: pa.toISOString().slice(0, 10), to: pb.toISOString().slice(0, 10) };
}

/* 去年同期（用于同比） */
function yoyRange(from, to) {
  if (!from || !to) return null;
  const s = d => { const p = d.split("-"); return `${Number(p[0]) - 1}-${p[1]}-${p[2]}`; };
  return { from: s(from), to: s(to) };
}

import { projectRoutes, ROLE_PRESETS, DEFAULT_WORKFLOW } from "./projects.js";
import { issueRoutes } from "./issues.js";
import { messageRoutes } from "./messaging.js";
import { hrRoutes } from "./hr.js";
import { transferRoutes } from "./transfers.js";
import { financeRoutes } from "./finance.js";
import { contractRoutes } from "./contracts.js";
import { designRoutes } from "./design.js";
import { quoteSheetRoutes } from "./quote_sheets.js";
import { productionRoutes } from "./production.js";
import { timelineRoutes } from "./timeline.js";
import { scheduleRoutes } from "./schedule.js";
import { taskRoutes, spawnAutoTasks } from "./tasks.js";
import { channelRoutes } from "./channels.js";
import { scopeSqlFor, scopeUserIds, parseScopeUserIds, dataScopeOf } from "./scope.js";
const nowCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().replace("Z", "+08:00").slice(0, 19) + "+08:00";
const dayCN = (d = 0) => new Date(Date.now() + 8 * 3600e3 - d * 86400e3).toISOString().slice(0, 10);
const json = (o, status = 200, headers = {}) => {
  if (status && typeof status === "object") { headers = status; status = 200; }  // 容错：第二个参数误传 headers
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
};
const bad = (msg, status = 400, extra = {}) => json({ error: msg, ...extra }, status);

function cookie(req, name) {
  const raw = req.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

async function all(env, sql, ...a) { return (await env.DB.prepare(sql).bind(...a).all()).results || []; }
async function one(env, sql, ...a) { return await env.DB.prepare(sql).bind(...a).first(); }
async function run(env, sql, ...a) { return await env.DB.prepare(sql).bind(...a).run(); }

function b64ToBuf(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function bufToB64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }

async function hashPw(pw, saltB64) {
  const salt = b64ToBuf(saltB64);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return bufToB64(bits);
}
const newSalt = () => bufToB64(crypto.getRandomValues(new Uint8Array(16)));
const newToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");

async function getSetting(env, k, d) { const r = await one(env, "SELECT v FROM settings WHERE k=?", k); return r && r.v != null ? r.v : d; }
/* 渠道字典：默认用内置 7 个，管理员在「管理 → 规则」里改过就用设置里的 */
async function loadChannels(env) {
  try {
    const a = JSON.parse(await getSetting(env, "channels", "[]"));
    if (Array.isArray(a) && a.length) return a.map(x => String(x).trim()).filter(Boolean);
  } catch (e) { }
  return CHANNELS;
}
async function brandOf(env) {
  const rows = await all(env, "SELECT k,v FROM settings WHERE k IN ('brand_name','brand_sub','login_sub','brand_color','brand_logo')");
  const m = Object.fromEntries(rows.map(r => [r.k, r.v]));
  return { name: m.brand_name || BRAND_DEF.brand_name, sub: m.brand_sub || BRAND_DEF.brand_sub,
    login_sub: m.login_sub || BRAND_DEF.login_sub,
    color: BRAND_COLORS.includes(m.brand_color) ? m.brand_color : "blue",
    logo: m.brand_logo || "" };
}
const trashCut = (days = TRASH_DAYS) => nowCN().replace(/^(\d{4}-\d{2}-\d{2})/, dayCN(days));
/* 真删一批客户（回收站到期 / 管理页手动彻底删除），连同报价、收款、跟进、交付、照片 */
async function purgeCustomerIds(env, ids) {
  for (const id of ids) {
    const pkeys = await all(env, "SELECT photo_key k FROM deliveries WHERE customer_id=? AND photo_key IS NOT NULL UNION SELECT proof_key k FROM payments WHERE customer_id=? AND proof_key IS NOT NULL", id, id);
    const stageLogOn = (await one(env, "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'"))?.n > 0;
    for (const t of ["quotes", "payments", "followups", "deliveries", ...(stageLogOn ? ["customer_stage_logs"] : [])]) await run(env, `DELETE FROM ${t} WHERE customer_id=?`, id);
    for (const k of pkeys) await run(env, "DELETE FROM photos WHERE key=?", k.k);
    await run(env, "DELETE FROM photos WHERE cid=?", id);
    await run(env, "DELETE FROM customers WHERE id=?", id);
  }
  return ids.length;
}

async function auth(req, env) {
  const t = cookie(req, "sid");
  if (!t) return null;
  const u = await one(env,
    "SELECT u.id,u.username,u.name,u.role,u.must_change,u.scope_user_ids FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.active=1",
    t, nowCN());
  if (!u) return null;
  const primary = roleOf(u);
  // 多角色：user_roles 存全部角色（无记录时回退 users.role 单角色）；权限取并集，rank 取最高
  let keys = [];
  try { keys = (await all(env, "SELECT role_key FROM user_roles WHERE user_id=?", u.id)).map(r => r.role_key); } catch { keys = []; }
  if (!keys.length) keys = [primary];
  if (!keys.includes(primary)) keys.unshift(primary);
  const rolesMap = await loadRoles(env);
  const perms = {};
  for (const k of PERM_KEYS) perms[k] = 0;
  for (const k of keys) { const d = rolesMap[k]; if (d && d.perms) for (const p of PERM_KEYS) if (d.perms[p]) perms[p] = 1; }
  if (keys.some(k => PERM_LOCKED.includes(k))) for (const p of PERM_KEYS) perms[p] = 1;
  const rank = Math.max(0, ...keys.map(k => rankOf(rolesMap, k)));
  // 团队范围：有「看团队数据」权限时，预计算本人 + 直属下属（员工档案里上级 = 本人）的 user_id
  let team_ids = null;
  if (perms["data.view_team"]) {
    try { const rows = await all(env, "SELECT e.user_id FROM employees e JOIN employees m ON m.id=e.manager_id WHERE m.user_id=? AND e.status='active' AND e.user_id IS NOT NULL", u.id); team_ids = [...new Set([u.id, ...rows.map(r => r.user_id).filter(Boolean)])]; }
    catch { team_ids = [u.id]; }
  }
  // 部门范围：有「看部门数据」权限时，预计算本人 + 同部门在职员工（员工档案里部门相同）的 user_id
  let dept_ids = null;
  if (perms["data.view_dept"]) {
    try { const rows = await all(env, "SELECT e.user_id FROM employees e WHERE e.department IS NOT NULL AND e.department<>'' AND e.department=(SELECT department FROM employees WHERE user_id=? AND department IS NOT NULL AND department<>'' LIMIT 1) AND e.status='active' AND e.user_id IS NOT NULL", u.id); dept_ids = [...new Set([u.id, ...rows.map(r => r.user_id).filter(Boolean)])]; }
    catch { dept_ids = [u.id]; }
  }
  // 指定人员范围（users.scope_user_ids，JSON 数组）：有值时与团队 / 部门并列，只看本人 + 所选人员
  const scope_user_ids = parseScopeUserIds(u.scope_user_ids);
  // 合并范围（团队 ∪ 部门 ∪ 指定人员），交付/售后模块直接用；没有任何范围时为空数组，调用方回退仅本人
  const scope_ids = scopeUserIds({ id: u.id, perms, team_ids, dept_ids, scope_user_ids }) || [];
  return { ...u, role: primary, roles: keys, rank, perms, team_ids, dept_ids, scope_ids, scope_user_ids,
    data_scope: dataScopeOf({ perms, scope_user_ids }), see_all: perms["cust.view_all"] ? 1 : 0, dele: perms["cust.del"] ? 1 : 0 };
}

async function audit(env, actor, entity, entityId, action, from, to, reason) {
  await run(env, "INSERT INTO audit(at,actor_id,actor_name,entity,entity_id,action,from_val,to_val,reason) VALUES(?,?,?,?,?,?,?,?,?)",
    nowCN(), actor?.id || null, actor?.name || "系统", entity, entityId, action,
    from == null ? "" : String(from), to == null ? "" : String(to), reason || "");
}

// 销售只能看自己名下
// 说明：users.role 的 CHECK 约束已移除（2026-12 迁移），自定义角色可以直接落真实 role key。
// 历史账号若还带 r:<role>|<账号> 前缀（旧方案），roleOf 仍能解析；新写入一律不带前缀。
// 「系统管理员」账号在数据层仍记为 owner，由 username 特判在代码层映射为 admin。
const PRIV = ["owner", "manager", "admin"];            // 看全店 / 判无效
const ADMINS = ["owner", "admin"];                     // 管人、改设置、删数据
// 老板(owner) 与 系统管理员(admin) 职责分离：
//   isBoss    —— 业务最高权限（管人、管业务、规则），但不碰运维
//   isSysAdmin —— 系统运维（备份/恢复/清空数据/门店外观/数据库维护），仅 admin 账号
// 备份、清空、门店外观等系统级功能一律用 isSysAdmin，不用 role 字符串散散写死。
const hasRole = (me, k) => !!(me && (me.role === k || (Array.isArray(me.roles) && me.roles.includes(k))));
const isBoss = (me) => hasRole(me, "owner");
const isSysAdmin = (me) => hasRole(me, "admin");
const CUSTOM_PREFIX = "r:";                       // users.username 前缀标记自定义角色账号
const parseAlias = (un) => {
  const s = String(un || "");
  if (!s.startsWith(CUSTOM_PREFIX)) return null;
  const body = s.slice(2), bar = body.indexOf("|");
  return bar < 0 ? { role: body, login: body } : { role: body.slice(0, bar), login: body.slice(bar + 1) };
};
const roleOf = (u) => {
  if (!u) return "sales";
  if (u.username === "admin") return "admin";
  const a = parseAlias(u.username);
  return a ? a.role : (u.role || "sales");
};
/* ================= 权限模型 =================
 * 每个角色有一组权限点（perms: {key: 1/0}）。老板与系统管理员恒定全权限，防止把自己锁在门外。
 * 权限点定义统一放在 PERM_DEF，前端直接用它渲染勾选矩阵，后端用它做守卫，两边不各写一份。
 */
const PERM_DEF = [
  { g: "客户数据", k: "cust.view_all", n: "看全店客户", d: "不勾＝只能看自己名下" },
  { g: "数据范围", k: "data.view_team", n: "看团队数据", d: "本人 + 直属下属（员工档案里的上级）名下的客户、项目与售后" },
  { g: "数据范围", k: "data.view_dept", n: "看部门数据", d: "本人 + 同部门在职员工（员工档案里部门相同）名下的客户、项目与售后" },
  { g: "客户数据", k: "cust.create", n: "新增客户" },
  { g: "客户数据", k: "cust.edit", n: "修改客户资料", d: "阶段、金额、备注等" },
  { g: "客户数据", k: "cust.edit_other", n: "改他人客户", d: "不勾＝只能改自己名下" },
  { g: "客户数据", k: "cust.phone", n: "改客户手机号", d: "有撞单风险，建议只给店长" },
  { g: "客户数据", k: "cust.see_phone", n: "查看客户手机号", d: "不勾＝列表 / 详情 / 导出里手机号打码" },
  { g: "客户数据", k: "cust.see_address", n: "查看客户详细地址", d: "不勾＝详细地址打码（小区、户型仍可见）" },
  { g: "客户数据", k: "cust.see_amount", n: "查看客户金额", d: "不勾＝列表 / 详情 / 导出里报价合计、成交额、已收款、预算为空" },
  { g: "业务操作", k: "fu.other", n: "跟进他人客户", d: "不勾＝只能给自己客户写跟进" },
  { g: "业务操作", k: "deal.quote", n: "录报价" },
  { g: "业务操作", k: "deal.pay", n: "录收款" },
  { g: "业务操作", k: "deal.deliver", n: "登记交付进场" },
  { g: "业务操作", k: "cust.assign", n: "改负责人（派单）" },
  { g: "业务操作", k: "cust.assign_design", n: "指派方案/深化负责人", d: "在客户详情里指定或更改方案负责人、深化负责人" },
  { g: "业务操作", k: "cust.pool", n: "客户转池 / 判无效" },
  { g: "业务操作", k: "cust.claim", n: "认领蓄水池客户", d: "不勾＝不能在蓄水池抢客户" },
  { g: "管理", k: "cust.del", n: "删除客户（项目）" },
  { g: "管理", k: "stats.view", n: "看统计报表" },
  { g: "管理", k: "audit.view", n: "看操作日志" },
  { g: "管理", k: "user.manage", n: "人员管理", d: "加人、改人、停用、重置密码" },
  { g: "管理", k: "role.manage", n: "角色管理" },
  { g: "交付", k: "project.view_all", n: "看全部交付项目", d: "不勾＝只看自己负责或参与的项目" },
  { g: "交付", k: "project.create", n: "创建交付项目" },
  { g: "交付", k: "project.edit", n: "编辑交付项目", d: "资料、送货安装计划与完成、备注" },
  { g: "交付", k: "project.assign", n: "指派交付/交接负责人", d: "推进下一阶段时可指定由谁接手；不勾则由系统按岗位自动分配" },
  { g: "交付", k: "project.advance", n: "推进交付阶段" },
  { g: "交付", k: "project.correct", n: "更正阶段", d: "跳阶或回退，须填原因" },
  { g: "交付", k: "project.drawing", n: "发布确认图纸版本" },
  { g: "交付", k: "project.close", n: "结案", d: "验收完成后结案（须填验收记录，且无未关闭问题）" },
  { g: "交付", k: "project.cancel", n: "取消交付项目" },
  { g: "问题单", k: "issue.assign", n: "派单 / 转派" },
  { g: "问题单", k: "issue.handle", n: "接单 / 处理 / 提交复核", d: "被指派的人默认可以" },
  { g: "问题单", k: "issue.review", n: "复核（通过 / 退回）" },
  { g: "问题单", k: "issue.close", n: "关闭 / 重开问题单" },
  { g: "问题单", k: "issue.view_all", n: "查看全部售后", d: "老板/店长/交付可看全店售后" },
  { g: "财务", k: "finance.view", n: "查看应收/收款（最小字段）", d: "仅客户姓名/订单/合同/已收/欠款/收款流水" },
  { g: "财务", k: "finance.refund", n: "发起退款申请", d: "不能删除收款、不能自行批准退款" },
  { g: "财务", k: "finance.approve", n: "审批退款", d: "老板/店长或有审批权的人" },
  { g: "财务", k: "finance.write_contract", n: "设置合同金额", d: "修改订单合同额" },
  { g: "财务", k: "finance.write_payment", n: "登记收款", d: "按订单登记收款" },
  { g: "财务", k: "finance.assign_payment", n: "收款归属订单", d: "把未归属收款分配到订单" },
];
const PERM_KEYS = PERM_DEF.map(x => x.k);
const allPerms = () => Object.fromEntries(PERM_KEYS.map(k => [k, 1]));
const DEFAULT_PERMS = {
  owner: allPerms(),
  admin: allPerms(),
  manager: { "cust.view_all": 1, "cust.create": 1, "cust.edit": 1, "cust.edit_other": 1, "cust.phone": 1, "cust.see_phone": 1, "cust.see_address": 1, "cust.see_amount": 1,
    "fu.other": 1, "deal.quote": 1, "deal.pay": 1, "deal.deliver": 1, "cust.assign": 1, "cust.pool": 1,
    "cust.claim": 1, "cust.del": 0, "stats.view": 1, "audit.view": 0, "user.manage": 0, "role.manage": 0,
    "project.view_all": 1, "project.create": 1, "project.edit": 1, "project.assign": 1, "project.advance": 1, "project.correct": 1, "project.drawing": 1, "project.cancel": 1, "project.close": 1,
    "issue.assign": 1, "issue.handle": 1, "issue.review": 1, "issue.close": 1, "issue.view_all": 1, "finance.approve": 1, "finance.write_contract": 1, "finance.write_payment": 1, "finance.assign_payment": 1 },
  sales: { "cust.view_all": 0, "cust.create": 1, "cust.edit": 1, "cust.edit_other": 0, "cust.phone": 1, "cust.see_phone": 1, "cust.see_address": 1, "cust.see_amount": 1,
    "fu.other": 0, "deal.quote": 1, "deal.pay": 1, "deal.deliver": 0, "cust.assign": 0, "cust.pool": 0,
    "cust.claim": 1, "cust.del": 0, "stats.view": 1, "audit.view": 0, "user.manage": 0, "role.manage": 0,
    "project.view_all": 0, "project.create": 1, "project.edit": 1, "project.advance": 0, "project.correct": 0, "project.drawing": 0, "project.cancel": 0,
    "issue.assign": 0, "issue.handle": 1, "issue.review": 0, "issue.close": 0 },
  finance: { "cust.view_all": 0, "cust.create": 0, "cust.edit": 0, "cust.edit_other": 0, "cust.phone": 0, "cust.see_phone": 0, "cust.see_address": 0, "cust.see_amount": 1,
    "fu.other": 0, "deal.quote": 0, "deal.pay": 1, "deal.deliver": 0, "cust.assign": 0, "cust.pool": 0,
    "cust.claim": 0, "cust.del": 0, "stats.view": 0, "audit.view": 0, "user.manage": 0, "role.manage": 0,
    "project.view_all": 0, "project.create": 0, "project.edit": 0, "project.advance": 0, "project.correct": 0, "project.drawing": 0, "project.cancel": 0, "project.close": 0,
    "issue.assign": 0, "issue.handle": 0, "issue.review": 0, "issue.close": 0,
    "finance.view": 1, "finance.refund": 1, "finance.approve": 0, "finance.write_contract": 0, "finance.write_payment": 0, "finance.assign_payment": 0, "issue.view_all": 0 },
  // 人事：只管员工档案与账号，不看客户、不看经营/财务数据（其余权限点由 normPerms 补 0）
  hr: { "user.manage": 1 },
};
const normPerms = (p, base) => {
  const out = {};
  for (const k of PERM_KEYS) out[k] = (p && p[k] !== undefined) ? (p[k] ? 1 : 0) : ((base && base[k]) ? 1 : 0);
  { const AD = "cust.assign_design"; if (!(p && p[AD] !== void 0) && !(base && base[AD] !== void 0)) { const g = (x) => (p && p[x] !== void 0) ? p[x] : (base && base[x]); out[AD] = (g("cust.edit") || g("cust.assign")) ? 1 : 0; } }
  return out;
};
// 老板 / 系统管理员恒定全权限
const PERM_LOCKED = ["owner", "admin"];
const isAdmin = (me) => ADMINS.includes(me.role) || !!me?.perms?.["user.manage"];
// 看全店还是只看自己
const isSales = (me) => !me?.perms?.["cust.view_all"];
const can = (me, k) => !!(me?.perms && me.perms[k]);
/* 数据范围：全店 / 指定人员（本人 + users.scope_user_ids）/ 团队（本人 + 直属下属）/ 部门（本人 + 同部门在职员工）/ 仅本人。
 * 规则在 src/scope.js；团队 / 部门按员工档案的上级 / 部门关系在 auth() 里算好。
 * scopeIds 返回合并后的 user_id 数组，null 表示无团队 / 部门 / 指定人员范围 */
const scopeIds = (me) => scopeUserIds(me);
/* 客户表查询片段：带前导 AND（customers 直接拼在 WHERE 后；带别名的表由调用方 replace 列名） */
const scope = (me) => {
  const sc = scopeSqlFor(me, { col: "owner_id" });
  return sc.sql ? { sql: " AND " + sc.sql, args: sc.args } : sc;
};

/* v1.3 scopeX */
const finRole = (me) => (me.roles || [me.role]).includes("finance");
const finSee = (me, c) => finRole(me) && (Number(c.quote_amount) > 0 || Number(c.deal_amount) > 0 || Number(c.paid_amount) > 0);
const scopeX = (me) => { const sc = scope(me); if (!sc.sql) return sc;
  const fin = finRole(me) ? " OR COALESCE(c.quote_amount,0)>0 OR COALESCE(c.deal_amount,0)>0 OR COALESCE(c.paid_amount,0)>0" : "";
  return { sql: " AND (" + sc.sql.replace(/^\s*AND\s+/i, "").replace(/owner_id/g, "c.owner_id") + " OR c.scheme_user_id=? OR c.detail_user_id=?" + fin + ")", args: [...sc.args, me.id, me.id] }; };
/* 字段权限：没有「查看手机号 / 详细地址 / 金额」权限的账号，列表、详情、导出一律打码或置空（后端执行，不只靠前端隐藏） */
const maskPhone = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 7 ? d.slice(0, 3) + "****" + d.slice(-4) : (p ? "****" : p); };
const maskAddr = (a) => { const s = String(a || ""); return s.length > 6 ? s.slice(0, 6) + "…" : (s ? "…" : s); };
const maskCustomer = (me, c) => {
  const seePhone = can(me, "cust.see_phone"), seeAddr = can(me, "cust.see_address"), seeAmt = can(me, "cust.see_amount");
  if (seePhone && seeAddr && seeAmt) return c;
  const o = { ...c };
  if (!seePhone) { o.phone = maskPhone(c.phone); o.phone_norm = ""; if (o.wechat) o.wechat = "****"; }
  if (!seeAddr) o.address = maskAddr(c.address);
  if (!seeAmt) { o.quote_amount = null; o.deal_amount = null; o.paid_amount = null; o.budget = null; }
  return o;
};
// 角色排序：数字越大权限越高（用于「不能动比自己权限高的人」）
const ROLE_RANK = { sales: 1, manager: 2, owner: 3, admin: 4 };
const ROLE_NAME = { owner: "老板", manager: "店长", sales: "销售", admin: "系统管理员" };
const BUILTIN_ROLES = ["owner", "manager", "sales", "admin"];
/* 首次启动预置的岗位（自定义角色）：总经理沿用店长权限，其余按销售基线，老板可在「角色与权限」里改或删 */
const DEFAULT_CUSTOM_ROLES = [["gm", "总经理", "manager"], ["scheme", "方案", "sales"], ["detail", "深化", "sales"], ["hw", "后端", "sales"], ["butler", "交付", "sales"], ["finance", "财务", "finance"], ["hr", "人事", "hr"]];
// 工作台模板 / 可映射到的流程阶段默认岗位
const ROLE_TEMPLATES = ["sales", "scheme", "detail", "hw", "butler", "finance", "manager", "hr"];
const STAGE_ROLE_KEYS = ["sales", "scheme", "detail", "hw", "butler", "owner"];
const DEFAULT_CUSTOM_META = { gm: { template: "manager" }, scheme: { template: "scheme", workflow_role: "scheme" }, detail: { template: "detail", workflow_role: "detail" }, hw: { template: "hw", workflow_role: "hw" }, butler: { template: "butler", workflow_role: "butler" }, finance: { template: "finance" }, hr: { template: "hr" } };
const canSeeAll = (r) => (r?.perms?.["cust.view_all"] ? 1 : 0);
// users.role 的 CHECK 约束已移除（2026-12 迁移）：自定义角色直接落真实 role key；历史 r:<role>|<账号> 前缀仍兼容

/* 角色表：内置四种 + 自定义（存 settings.roles，JSON 数组）。30 秒内存缓存，改完立刻失效。 */
let ROLES_CACHE = { at: 0, val: null };
const dropRoleCache = () => { ROLES_CACHE = { at: 0, val: null }; };
async function loadRoles(env, fresh) {
  const now = Date.now();
  if (!fresh && ROLES_CACHE.val && now - ROLES_CACHE.at < 30000) return ROLES_CACHE.val;
  const m = {};
  for (const k of BUILTIN_ROLES) m[k] = { key: k, name: ROLE_NAME[k], builtin: 1, perms: normPerms(DEFAULT_PERMS[k], null) };
  let custom = [], firstRun = false;
  try { const raw = (await one(env, "SELECT v FROM settings WHERE k='roles'"))?.v; if (raw == null) firstRun = true; custom = JSON.parse(raw || "[]"); } catch { custom = []; }
  if (firstRun) custom = DEFAULT_CUSTOM_ROLES.map(([key, name, base]) => ({ key, name, perms: { ...DEFAULT_PERMS[base], ...(ROLE_PRESETS[key] || {}) }, ...(DEFAULT_CUSTOM_META[key] || {}) }));
  for (const r of custom) {
    if (!r || !r.key || m[r.key]) continue;
    // 兼容早期只存 see_all / dele 的角色
    // 老角色没有 see_phone / see_address / see_amount 三个新权限点：手机号、地址除财务/人事外默认可看；金额除人事外默认可看（保持升级前行为）
    const pii = ["finance", "hr"].includes(r.key) ? 0 : 1;
    const baseP = { "cust.view_all": r.see_all ? 1 : 0, "cust.del": r.dele ? 1 : 0,
      "cust.see_phone": (r.perms && r.perms["cust.see_phone"] !== undefined) ? undefined : pii,
      "cust.see_address": (r.perms && r.perms["cust.see_address"] !== undefined) ? undefined : pii,
      "cust.see_amount": (r.perms && r.perms["cust.see_amount"] !== undefined) ? undefined : (r.key === "hr" ? 0 : 1) };
    m[r.key] = { key: r.key, name: r.name || r.key, builtin: 0, perms: normPerms(r.perms, baseP), template: r.template || null, workflow_role: r.workflow_role || null };
  }
  // 内置角色的权限可以被改（存 overrides），但老板/管理员永远全权限
  try {
    const ov = JSON.parse((await one(env, "SELECT v FROM settings WHERE k='role_overrides'"))?.v || "{}");
    for (const k of Object.keys(ov)) if (m[k] && !PERM_LOCKED.includes(k)) m[k].perms = normPerms(ov[k], DEFAULT_PERMS[k]);
  } catch {}
  for (const k of PERM_LOCKED) if (m[k]) m[k].perms = allPerms();
  // 管家负责收尾结案：默认给管家「结案」权限（仍受结案条件约束：验收完成 + 无未关闭问题）
  if (m.butler) m.butler.perms["project.close"] = 1;
  if (m.butler) m.butler.perms["issue.view_all"] = 1;
  // 财务角色模板：老库（settings.roles 已存在）也自动补上
  if (!m.finance) { m.finance = { key: "finance", name: "财务", builtin: 0, perms: normPerms(null, DEFAULT_PERMS.finance), template: "finance" }; await saveRoles(env, m); }
  // 人事角色模板：老库（settings.roles 已存在）也自动补上
  if (!m.hr) { m.hr = { key: "hr", name: "人事", builtin: 0, perms: normPerms(null, DEFAULT_PERMS.hr), template: "hr" }; await saveRoles(env, m); }
  if (firstRun) await saveRoles(env, m);
  ROLES_CACHE = { at: now, val: m };
  return m;
}
const rankOf = (roles, key) => (BUILTIN_ROLES.includes(key) ? (ROLE_RANK[key] || 0) : 2);
const permCount = (r) => PERM_KEYS.filter(k => r?.perms?.[k]).length;
async function saveRoles(env, roles) {
  dropRoleCache();
  const custom = Object.values(roles).filter(r => !r.builtin).map(r => ({ key: r.key, name: r.name, perms: r.perms, ...(r.template ? { template: r.template } : {}), ...(r.workflow_role ? { workflow_role: r.workflow_role } : {}) }));
  await run(env, "INSERT INTO settings(k,v) VALUES('roles',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(custom));
  const ov = {};
  for (const r of Object.values(roles)) if (r.builtin && !PERM_LOCKED.includes(r.key)) ov[r.key] = r.perms;
  await run(env, "INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", JSON.stringify(ov));
}
// 系统管理员是系统账号、不是业务员：他建档的客户挂到老板名下，避免出现在业绩排行里
const bossId = async (env) => {
  const u = await one(env, "SELECT id FROM users WHERE username='laoban' AND role='owner'") || await one(env, "SELECT id FROM users WHERE role='owner' AND username<>'admin' ORDER BY id LIMIT 1");
  return u ? u.id : null;
};
const canTouch = (me, target) => (rankOf(null, target?.role) < rankOf(null, me.role));
/** 账号的最高角色等级（多角色取最高；无 user_roles 时回退 users.role） */
async function userRank(env, uid, fallbackRole) {
  try {
    const ks = (await all(env, "SELECT role_key FROM user_roles WHERE user_id=?", uid)).map(r => r.role_key);
    const list = ks.length ? ks : [fallbackRole];
    return Math.max(0, ...list.map(k => rankOf(null, k)));
  } catch { return rankOf(null, fallbackRole); }
}
const meRank = (me) => Math.max(0, ...((me && (me.roles && me.roles.length ? me.roles : [me.role])) || []).map(k => rankOf(null, k)));
/** 可分配负责人：在职员工（employees.status='active' 且关联账号存在） */
async function isActiveEmployee(env, uid) {
  if (!uid) return false;
  const e = await one(env, "SELECT 1 x FROM employees WHERE user_id=? AND status='active'", uid);
  return !!e;
}

async function recalc(env, cid) {
  const q = await one(env, "SELECT COALESCE(SUM(amount),0) v FROM quotes WHERE customer_id=?", cid);
  const p = await one(env, "SELECT COALESCE(SUM(amount),0) v, COUNT(*) n FROM payments WHERE customer_id=?", cid);
  await run(env, "UPDATE customers SET quote_amount=?, paid_amount=?, updated_at=? WHERE id=?", q.v, p.v, nowCN(), cid);
  return { quote: q.v, paid: p.v, payCount: p.n };
}

async function loadCustomer(env, me, id) {
  const c = await one(env, "SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", id);
  if (!c) return null;
  const ids = scopeIds(me) || [me.id];
  if (isSales(me) && !ids.includes(c.owner_id) && c.scheme_user_id !== me.id && c.detail_user_id !== me.id && !finSee(me, c)) return null;
  const owner = c.owner_id ? await one(env, "SELECT id,name FROM users WHERE id=?", c.owner_id) : null;
  const [quotes, payments, followups, deliveries, logs, projects, stageLogs] = await Promise.all([
    all(env, "SELECT * FROM quotes WHERE customer_id=? ORDER BY seq,id", id),
    all(env, "SELECT * FROM payments WHERE customer_id=? ORDER BY pay_date,id", id),
    all(env, "SELECT f.*,u.name uname FROM followups f LEFT JOIN users u ON u.id=f.user_id WHERE f.customer_id=? ORDER BY f.at DESC,f.id DESC", id),
    all(env, "SELECT * FROM deliveries WHERE customer_id=? ORDER BY at DESC,id DESC", id),
    all(env, "SELECT * FROM audit WHERE entity='customer' AND entity_id=? ORDER BY id DESC LIMIT 30", id),
    all(env, `SELECT p.id,p.name,p.stage,p.status,p.owner_id,p.assignee_id,p.workflow,o.name owner_name,a.name assignee_name,p.next_step,p.due_date
      FROM projects p LEFT JOIN users o ON o.id=p.owner_id LEFT JOIN users a ON a.id=p.assignee_id WHERE p.customer_id=? ORDER BY p.id DESC`, id),
    (await stageLogReady(env)) ? all(env, "SELECT * FROM customer_stage_logs WHERE customer_id=? ORDER BY id", id) : [],
  ]);
  // 关联订单：补当前阶段岗位名与责任人头像（前端直接展示）
  let wf = null;
  try { const w = await one(env, "SELECT v FROM settings WHERE k='workflow'"); wf = w ? JSON.parse(w.v) : null; } catch { wf = null; }
  const stageRoleName = (project, key) => {
    let stages = [];
    try { const pw = project.workflow ? JSON.parse(project.workflow) : null; if (pw && Array.isArray(pw.stages)) stages = pw.stages; } catch { }
    if (!stages.length && wf && Array.isArray(wf.stages)) stages = wf.stages;
    const st = stages.find(x => x.key === key);
    return st ? st.name : key;
  };
  const projectsOut = (projects || []).map(p => ({ ...p,
    stage_name: stageRoleName(p, p.stage),
    current_name: p.assignee_name || p.owner_name || null,
  }));
  return { ...c, owner_name: owner?.name || null, quotes, payments, followups, deliveries, audit: logs, projects: projectsOut, stage_logs: stageLogs };
}

/* 客户阶段起止（customer_stage_logs）：进入阶段记开始时间，离开时补结束时间。表不存在则静默跳过 */
let STAGE_LOG_OK = null;
async function stageLogReady(env) {
  if (STAGE_LOG_OK !== null) return STAGE_LOG_OK;
  try { STAGE_LOG_OK = (await one(env, "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'"))?.n > 0; }
  catch { STAGE_LOG_OK = false; }
  return STAGE_LOG_OK;
}
async function openStageLog(env, customerId, stage, actor, at) {
  if (!(await stageLogReady(env))) return;
  const now = at || nowCN();
  await run(env, "INSERT INTO customer_stage_logs(customer_id,stage,started_at,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)",
    customerId, stage, now, actor?.id || null, actor?.name || "系统", now);
}
async function logStageChange(env, customerId, toStage, actor, at) {
  if (!(await stageLogReady(env))) return;
  const now = at || nowCN();
  await run(env, "UPDATE customer_stage_logs SET ended_at=? WHERE customer_id=? AND ended_at IS NULL", now, customerId);
  await openStageLog(env, customerId, toStage, actor, now);
}

/* ---------------- 池子流转 ---------------- */
async function runPools(env, actor) {
  const get = async (k, d) => (await one(env, "SELECT v FROM settings WHERE k=?", k))?.v ?? d;
  const warnDays = Number(await get("pool_days_warn", 6));   // 多少天不跟进 -> 进蓄水池
  const stages = (await get("pool_stages", "新增客户,意向客户,方案报价,定金客户,方案深化")).split(",");
  const winIdx = STAGES.indexOf("成交客户");
  const postWins = STAGES.slice(winIdx);
  const stageLogOn = await stageLogReady(env);
  const postCut = stageLogOn ? ` AND c.id NOT IN (SELECT customer_id FROM customer_stage_logs WHERE stage IN (${postWins.map(() => "?").join(",")}))` : "";
  const notPostWins = ` AND c.stage NOT IN (${postWins.map(() => "?").join(",")})`;
  const warnCut = nowCN().replace(/^(\d{4}-\d{2}-\d{2})/, dayCN(warnDays));
  const res = { warned: 0, reclaimed: 0, warnDays };

  // ① 正常池：连续 N 天没跟进 -> 直接进蓄水池（谁都能认领）
  const toPool = await all(env,
    `SELECT c.id,c.name,c.owner_id FROM customers c
     WHERE c.pool='正常' AND c.stage IN (${stages.map(() => "?").join(",")})
       AND c.deleted_at IS NULL${notPostWins}${postCut}
       AND COALESCE(c.last_follow_at,c.created_at) <= ?`, ...stages, ...postWins, ...postWins, warnCut);
  for (const c of toPool) {
    await run(env, "UPDATE customers SET pool='蓄水池',updated_at=? WHERE id=?", nowCN(), c.id);
    await audit(env, actor, "customer", c.id, "pool", "正常", "蓄水池", `${warnDays}天未跟进自动进蓄水池`);
    res.warned++;
  }
  // ② 旧「待跟进」池里的历史客户：同样按 N 天口径收进蓄水池
  const toPool2 = await all(env,
    `SELECT c.id FROM customers c WHERE c.pool='待跟进' AND c.deleted_at IS NULL${notPostWins}${postCut} AND COALESCE(c.last_follow_at,c.created_at) <= ?`,
    ...postWins, ...postWins, warnCut);
  for (const c of toPool2) {
    await run(env, "UPDATE customers SET pool='蓄水池',updated_at=? WHERE id=?", nowCN(), c.id);
    await audit(env, actor, "customer", c.id, "pool", "待跟进", "蓄水池", `${warnDays}天未跟进自动进蓄水池`);
    res.reclaimed++;
  }
  return res;
}

/* ---------------- 备份 ---------------- */
// 业务表全部进快照（不含 sessions / backups）；老库没有的表在 makeBackup 里自动跳过
const BACKUP_TABLES = ["users", "employees", "user_roles", "customers", "customer_stage_logs", "quotes", "payments", "followups", "deliveries", "settings", "audit", "photos", "projects", "project_nodes", "attachments", "project_handovers", "acceptances", "contracts", "measure_visits", "design_tasks", "design_versions", "issues", "issue_logs", "transfer_requests", "refund_requests", "messages", "events"];
async function makeBackup(env, kind) {
  const dump = { app: "keflow", at: nowCN(), kind, tables: {} };
  for (const t of BACKUP_TABLES) {
    // 照片体积大，只备份键名与归属，不把 base64 塞进快照
    try {
      if (t === "photos") dump.tables[t] = await all(env, "SELECT key,cid,mime,size,by_id,created_at FROM photos");
      else if (t === "audit") dump.tables[t] = await all(env, "SELECT * FROM audit ORDER BY id DESC LIMIT 20000");
      else dump.tables[t] = await all(env, "SELECT * FROM " + t);
    } catch (e) { /* 老库没有这张表：跳过 */ }
  }
  const text = JSON.stringify(dump);
  let at = nowCN();
  // gzip 后再 base64 落库：D1 单行有体积上限，压缩后通常只有原来的 1/6
  let enc = "gzip", payload = "";
  try {
    const cs = new CompressionStream("gzip");
    const buf = await new Response(new Blob([text]).stream().pipeThrough(cs)).arrayBuffer();
    payload = bufToB64(buf);
  } catch (e) { enc = "raw"; payload = text; }
  // at 精确到秒：同一秒内连续两次备份（如恢复前自动留档）会撞唯一键，等一秒再写
  for (let attempt = 0; ; attempt++) {
    try { await run(env, "INSERT INTO backups(at,kind,bytes,json,enc,raw) VALUES(?,?,?,?,?,?)", at, kind, payload.length, payload, enc, text.length); break; }
    catch (e) { if (attempt >= 2 || !/UNIQUE|constraint/i.test(e.message || "")) throw e; await new Promise(r => setTimeout(r, 1100)); at = nowCN(); }
  }
  // 只留最近 14 份（定时 9 份 + 手动若干）
  await run(env, "DELETE FROM backups WHERE at NOT IN (SELECT at FROM backups ORDER BY at DESC LIMIT 14)");
  return { at, bytes: payload.length, raw: text.length, enc };
}

/* ---------------- 路由 ---------------- */
export default {
  async scheduled(_e, env) {
    await runPools(env, { id: null, name: "系统" });
    try {
      const old = await all(env, "SELECT id FROM customers WHERE deleted_at IS NOT NULL AND deleted_at < ?", trashCut());
      if (old.length) await purgeCustomerIds(env, old.map(r => r.id));
    } catch (e) { /* 回收站清理失败不影响主流程 */ }
    try { await makeBackup(env, "auto"); } catch (e) { /* 备份失败不能影响池子流转 */ }
    try {
      await run(env, "DELETE FROM photos WHERE created_at < ? AND key NOT IN (SELECT photo_key FROM deliveries WHERE photo_key IS NOT NULL UNION SELECT proof_key FROM payments WHERE proof_key IS NOT NULL)", new Date(Date.now() - 2 * 864e5).toISOString());
    } catch (e) { /* 清理孤儿照片失败不影响主流程 */ }
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    try { return await api(req, env, url); }
    catch (e) { return bad("服务器错误: " + (e.message || e), 500); }
  },
};

async function api(req, env, url) {
  const p = url.pathname.slice(4); // 去掉 /api
  const m = req.method;
  if (p === "/health") return json({ ok: true, ts: nowCN(), app: "keflow" }); // 容器健康检查
  const me = await auth(req, env);
  const body = async () => { try { return await req.json(); } catch { return {}; } };

  /* 登录 */
  if (p === "/login" && m === "POST") {
    const { username, password } = await body();
    const un = (username || "").trim();
    // 自定义角色账号在库里存成 r:<roleKey>|<账号>，登录时用账号名或全名都能登
    const u = await one(env, "SELECT * FROM users WHERE (username=? OR username LIKE ?) AND active=1", un, CUSTOM_PREFIX + "%|" + un);
    if (!u) return bad("账号或密码不对", 401);
    // 未开通账号的员工（账号壳：pass_hash/salt 为空）不能登录
    if (!u.pass_hash || !u.salt) return bad("账号或密码不对", 401);
    if ((await hashPw(password || "", u.salt)) !== u.pass_hash) return bad("账号或密码不对", 401);
    const token = newToken();
    await run(env, "INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)", token, u.id,
      new Date(Date.now() + 30 * 86400e3).toISOString());
    try { await run(env, "UPDATE users SET last_login=? WHERE id=?", nowCN(), u.id); } catch (e) { }
    await audit(env, u, "user", u.id, "login", "", "", "");
    return json({ ok: true, user: { id: u.id, name: u.name, role: roleOf(u), must_change: u.must_change } },
      200, { "set-cookie": `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` });
  }

  /* 登录页品牌：不需要登录，读店名/副标题/主题色/Logo */
  if (p === "/public/brand" && m === "GET") return json(await brandOf(env));

  if (!me) return bad("请先登录", 401);

  /* ---- 交付模块：项目 / 阶段 / 节点 / 图纸（src/projects.js）---- */
  const prj = await projectRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, loadRoles, saveRoles, DEFAULT_PERMS });
  if (prj) return prj;
  const isr = await issueRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN });
  if (isr) return isr;
  const msg = await messageRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, loadRoles });
  if (msg) return msg;
  const hr = await hrRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, loadRoles, rankOf, isSysAdmin });
  if (hr) return hr;
  const trf = await transferRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, isActiveEmployee });
  if (trf) return trf;
  const fin = await financeRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, loadRoles, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });
  if (fin) return fin;
  // 合同管理 / 设计中心（量房、设计任务、方案版本）：ctx 与财务模块同形
  const ctr = await contractRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });
  if (ctr) return ctr;
  const dsn = await designRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });
  if (dsn) return dsn;
  // 报价多版本 / 工厂订单与生产跟踪 / 客户全流程时间轴：ctx 与合同模块同形
  const qs = await quoteSheetRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });
  if (qs) return qs;
  const prd = await productionRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });
  if (prd) return prd;
  const tln = await timelineRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });
  if (tln) return tln;
  // 安装排期 / 统一任务中心 / 渠道管理
  const tdb = { all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) };
  // 自动任务：同一业务事件只生成一次（event_key 幂等），失败不阻断主流程
  const autoTask = (event, payload) => spawnAutoTasks(tdb, event, { created_by: me.id, ...payload }, nowCN()).catch(() => {});
  const sch = await scheduleRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: tdb.all, one: tdb.one, run: tdb.run });
  if (sch) return sch;
  const tsk = await taskRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: tdb.all, one: tdb.one, run: tdb.run });
  if (tsk) return tsk;
  const chn = await channelRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: tdb.all, one: tdb.one, run: tdb.run });
  if (chn) return chn;

  if (p === "/logout" && m === "POST") {
    await run(env, "DELETE FROM sessions WHERE token=?", cookie(req, "sid"));
    return json({ ok: true }, 200, { "set-cookie": "sid=; Path=/; Max-Age=0" });
  }
  if (p === "/me" && url.searchParams.get("dash") !== "1") {
    const roles = await loadRoles(env);
    const names = Object.fromEntries(Object.values(roles).map(r => [r.key, r.name]));
    const [channels, brand] = await Promise.all([loadChannels(env), brandOf(env)]);
    return json({ user: { ...me }, stages: STAGES, channels, brand, pools: POOLS, roles: names,
      workflow: (await projectRoutes({ req, env, url, p: "/workflow", m: "GET", me, can, json, bad })).workflow,
      roles_meta: Object.values(roles).filter(r => r.key !== "admin" && r.key !== "owner").map(r => ({ ...r, nperm: permCount(r), locked: PERM_LOCKED.includes(r.key), builtin: BUILTIN_ROLES.includes(r.key) })),
      perm_def: PERM_DEF, my_perms: me.perms, my_rank: (me.rank != null ? me.rank : rankOf(roles, me.role)), my_template: (roles[me.role] && roles[me.role].template) || null, builtin: BUILTIN_ROLES });
  }

  if (p === "/me/password" && m === "POST") {
    const _pw = await body();
    const old_password = _pw.old_password || _pw.old || "";
    const new_password = _pw.new_password || _pw.password || "";
    const u = await one(env, "SELECT * FROM users WHERE id=?", me.id);
    if ((await hashPw(old_password || "", u.salt)) !== u.pass_hash) return bad("原密码不对");
    if (!new_password || new_password.length < 6) return bad("新密码至少 6 位");
    const salt = newSalt();
    await run(env, "UPDATE users SET salt=?,pass_hash=?,must_change=0 WHERE id=?", salt, await hashPw(new_password, salt), me.id);
    await audit(env, me, "user", me.id, "password", "", "", "");
    return json({ ok: true });
  }

  /* 负责人列表（在职员工，排除系统 admin），供客户页按负责人筛选、统计个人转化下拉 */
  if (p === "/owners" && m === "GET") {
    const rows = await all(env, `SELECT u.id,u.name FROM users u
      LEFT JOIN employees e ON e.user_id=u.id
      WHERE COALESCE(e.status,'active')='active' AND u.active=1 AND u.username<>'admin' AND u.deleted_at IS NULL
      ORDER BY u.id`);
    return json({ rows });
  }

  /* 客户列表 */
  if (p === "/customers" && m === "GET") {
    const qs = url.searchParams;
    const sc = scopeX(me);
    let sql = "SELECT c.*,u.name owner_name,su.name scheme_user_name,du.name detail_user_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id LEFT JOIN users su ON su.id=c.scheme_user_id LEFT JOIN users du ON du.id=c.detail_user_id WHERE 1=1 AND c.deleted_at IS NULL" + sc.sql;
    const args = [...sc.args];
    if (qs.get("stage")) { sql += " AND c.stage=?"; args.push(qs.get("stage")); }
    if (qs.get("pool")) { sql += " AND c.pool=?"; args.push(qs.get("pool")); }
    if (qs.get("owner")) { sql += " AND c.owner_id=?"; args.push(Number(qs.get("owner"))); }
    if (qs.get("scheme")) { sql += " AND c.scheme_user_id=?"; args.push(Number(qs.get("scheme"))); }
    if (qs.get("detail")) { sql += " AND c.detail_user_id=?"; args.push(Number(qs.get("detail"))); }
    if (qs.get("channel")) { sql += " AND c.channel=?"; args.push(qs.get("channel")); }
    if (qs.get("grade")) { sql += " AND c.grade=?"; args.push(qs.get("grade")); }
    if (qs.get("q")) { sql += " AND (c.name LIKE ? OR c.phone LIKE ? OR c.address LIKE ? OR c.community LIKE ?)"; const k = `%${qs.get("q")}%`; args.push(k, k, k, k); }
    if (qs.get("from")) { sql += " AND c.created_at>=?"; args.push(qs.get("from")); }
    if (qs.get("to")) { sql += " AND c.created_at<=?"; args.push(qs.get("to") + "T23:59:59+08:00"); }
    // 排序白名单：默认按阶段（跟进中→已结案），支持按最近更新 / 最近跟进 / 意向等级 / 报价 / 创建时间 / 姓名
    const SORT = { stage: "CASE c.stage " + STAGES.map((s, i) => `WHEN '${s}' THEN ${i + 1}`).join(" ") + " ELSE 99 END, c.updated_at DESC",
      updated: "c.updated_at DESC", follow: "COALESCE(c.last_follow_at,c.created_at) DESC",
      follow_asc: "COALESCE(c.last_follow_at,c.created_at) ASC", grade: "CASE c.grade WHEN 'A' THEN 1 WHEN 'B' THEN 2 WHEN 'C' THEN 3 ELSE 4 END, c.updated_at DESC",
      quote: "c.quote_amount DESC", deal: "c.deal_amount DESC", created: "c.created_at DESC", name: "c.name ASC" };
    sql += " ORDER BY " + (SORT[qs.get("sort")] || SORT.stage) + ", c.id DESC LIMIT 1000";
    const rows = await all(env, sql, ...args);
    // 方案 / 深化 两人分列：方案取方案类阶段责任人；深化取深化/图纸/下单类阶段责任人
    if (rows.length) {
      const ids = rows.map(r => r.id);
      const ph = ids.map(() => "?").join(",");
      const ps = await all(env, `SELECT p.customer_id, p.stage, a.name nm
        FROM projects p LEFT JOIN users a ON a.id = COALESCE(p.assignee_id, p.owner_id)
        WHERE p.customer_id IN (${ph}) AND p.status='active' ORDER BY p.customer_id, p.id DESC`, ...ids);
      const byCust = {};
      for (const p of ps) { (byCust[p.customer_id] = byCust[p.customer_id] || []).push(p); }
      const isScheme = st => /scheme/.test(String(st));
      const isDetail = st => /detail|drawing|ordered|图纸/.test(String(st));
      for (const r of rows) {
        const list = byCust[r.id] || [];
        const sp = list.find(p => isScheme(p.stage));
        const dp = list.find(p => isDetail(p.stage));
        // 客户上直接指派的方案 / 深化优先；没指派时退回「项目当前阶段负责人」
        r.scheme_name = r.scheme_user_name || (sp ? sp.nm : null);
        r.detail_name = r.detail_user_name || (dp ? dp.nm : null);
        // 兼容旧字段：design_* 仍指向「正在方案/深化的谁」（优先深化，其次方案）
        const cur = dp || sp; r.design_name = cur ? cur.nm : null;
      }
    }
    const sum = can(me, "cust.see_amount") ? rows.reduce((a, r) => ({ quote: a.quote + r.quote_amount, deal: a.deal + r.deal_amount, paid: a.paid + r.paid_amount }), { quote: 0, deal: 0, paid: 0 }) : { quote: 0, deal: 0, paid: 0 };
    return json({ rows: rows.map(r => maskCustomer(me, r)), total: rows.length, sum });
  }

  /* 新建客户 */
  if (p === "/customers" && m === "POST") {
    if (!can(me, "cust.create")) return bad("当前角色没有「新增客户」权限", 403);
    const b = await body();
    if (!b.name || !String(b.name).trim()) return bad("客户姓名必填");
    const pn = (b.phone || "").replace(/\D/g, "");
    if (pn) {
      const dup = await one(env, "SELECT c.id,c.name,c.owner_id,u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE c.phone_norm=? AND c.pool!='无效' AND c.deleted_at IS NULL", pn);
      if (dup) return bad(`撞单：${dup.name}（${dup.owner_name || "未分配"}）已登记`, 409, { dup: { id: dup.id, name: dup.name, owner: dup.owner_name } });
    }
    const ownerId = isSales(me) ? me.id : (b.owner_id || (me.role === "admin" ? await bossId(env) : me.id));
    if (ownerId && Number(ownerId) !== me.id && !(await isActiveEmployee(env, Number(ownerId)))) return bad("负责人须为在职员工");
    { /* double-submit guard: same owner + same name/phone/community within 20s -> return the one just created */
      const cut = new Date(Date.now() + 8 * 36e5 - 2e4).toISOString().slice(0, 19) + "+08:00";
      const tw = await one(env, "SELECT id FROM customers WHERE name=? AND phone_norm=? AND COALESCE(community,'')=? AND COALESCE(owner_id,0)=? AND created_at>=? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1", String(b.name).trim(), pn, b.community || "", Number(ownerId) || 0, cut);
      if (tw) return json({ ok: true, id: tw.id, twin: true });
    }
    if (!pn && !b.force) { /* no phone: same name + same community as an existing customer -> soft warning, nothing created */
      const sd = await one(env, "SELECT c.id,c.name,c.community,u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE c.name=? AND COALESCE(c.community,'')=? AND c.pool!='无效' AND c.deleted_at IS NULL ORDER BY c.id DESC LIMIT 1", String(b.name).trim(), String(b.community || "").trim());
      if (sd) return json({ ok: false, soft: { id: sd.id, name: sd.name, community: sd.community || "", owner: sd.owner_name || "" } });
    }
    const stage = STAGES.includes(b.stage) ? b.stage : "新增客户";
    const r = await run(env,
      `INSERT INTO customers(code,name,phone,phone_norm,address,channel,stage,stage_rank,max_rank,pool,owner_id,created_at,last_follow_at,next_follow_at,quote_amount,deal_amount,paid_amount,tags,note,updated_at,
        community,house_type,area,style,grade,measure_at,decorate_stage,wechat,budget)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      b.code || null, String(b.name).trim(), b.phone || "", pn, b.address || "", b.channel || "", stage, RANK[stage], RANK[stage],
      "正常", ownerId, nowCN(), null, b.next_follow_at || null, 0, 0, 0, b.tags || "", b.note || "", nowCN(),
      b.community || "", b.house_type || "", Number(b.area) || 0, b.style || "", b.grade || "", b.measure_at || "", b.decorate_stage || "", b.wechat || "", Number(b.budget) || 0);
    const id = r.meta.last_row_id;
    await run(env, "UPDATE customers SET code=? WHERE id=? AND code IS NULL", "C" + String(id).padStart(4, "0"), id);
    await openStageLog(env, id, stage, me);
    await audit(env, me, "customer", id, "create", "", stage, "");
    return json({ ok: true, id });
  }

  /* 批量导入客户（CSV 解析在前端完成，这里逐行校验入库） */
  if (p === "/customers/import" && m === "POST") {
    if (!can(me, "cust.create")) return bad("当前角色没有「新增客户」权限", 403);
    const b = await body();
    const list = Array.isArray(b.rows) ? b.rows.slice(0, 500) : [];
    if (!list.length) return bad("没有可导入的数据");
    const ownerId = isSales(me) ? me.id : (b.owner_id || (me.role === "admin" ? await bossId(env) : me.id));
    if (ownerId && Number(ownerId) !== me.id && !(await isActiveEmployee(env, Number(ownerId)))) return bad("负责人须为在职员工");
    const seen = new Set();
    const out = { ok: 0, dup: 0, fail: 0, errors: [] };
    const note = (msg) => { if (out.errors.length < 30) out.errors.push(msg); };
    for (let i = 0; i < list.length; i++) {
      const r = list[i] || {};
      const rowNo = i + 2; // 表头占第 1 行
      const name = String(r.name || "").trim().slice(0, 40);
      if (!name) { out.fail++; note(`第 ${rowNo} 行：缺客户姓名`); continue; }
      const pn = String(r.phone || "").replace(/\D/g, "");
      if (pn && (seen.has(pn) || await one(env, "SELECT id FROM customers WHERE phone_norm=? AND pool!='无效' AND deleted_at IS NULL", pn))) {
        out.dup++; note(`第 ${rowNo} 行：${name} 电话 ${pn} 已存在，跳过`); continue;
      }
      const stage = STAGES.includes(r.stage) ? r.stage : "新增客户";
      const grade = ["A", "B", "C"].includes(String(r.grade || "").toUpperCase()) ? String(r.grade).toUpperCase() : "";
      try {
        const res = await run(env,
          `INSERT INTO customers(code,name,phone,phone_norm,address,channel,stage,stage_rank,max_rank,pool,owner_id,created_at,last_follow_at,next_follow_at,quote_amount,deal_amount,paid_amount,tags,note,updated_at,
            community,house_type,area,style,grade,measure_at,decorate_stage,wechat,budget)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          null, name, String(r.phone || "").trim(), pn, String(r.address || "").trim(), String(r.channel || "").trim(), stage, RANK[stage], RANK[stage],
          "正常", ownerId, nowCN(), null, null, 0, 0, 0, "", String(r.note || "").slice(0, 500), nowCN(),
          String(r.community || "").trim(), String(r.house_type || "").trim(), Number(r.area) || 0, String(r.style || "").trim(), grade, "", "", String(r.wechat || "").trim(), Number(r.budget) || 0);
        const id = res.meta.last_row_id;
        await run(env, "UPDATE customers SET code=? WHERE id=? AND code IS NULL", "C" + String(id).padStart(4, "0"), id);
        await openStageLog(env, id, stage, me);
        if (pn) seen.add(pn);
        out.ok++;
      } catch (e) {
        out.fail++; note(`第 ${rowNo} 行：${name} 写入失败`);
      }
    }
    await audit(env, me, "customer", 0, "import", "", `成功 ${out.ok} / 重复 ${out.dup} / 失败 ${out.fail}`, "");
    return json(out);
  }

  /* 删除客户（项目）：老板/系统管理员，或在「无效」池里的可让店长删 */
  let mm = p.match(/^\/customers\/(\d+)$/);
  if (mm && m === "DELETE") {
    const id = Number(mm[1]);
    const c = await one(env, "SELECT id,name,stage,pool FROM customers WHERE id=? AND deleted_at IS NULL", id);
    if (!c) return bad("客户不存在或已在回收站", 404);
    if (!(can(me, "cust.del") || (c.pool === "无效" && can(me, "cust.pool")))) return bad("当前角色没有「删除客户」权限", 403);
    const b = await body().catch(() => ({}));
    // 软删除：进回收站，30 天内可以整条恢复；到期由定时任务彻底删除
    await run(env, "UPDATE customers SET deleted_at=?,deleted_by=?,del_reason=?,del_batch=NULL,updated_at=? WHERE id=?",
      nowCN(), me.id, String((b && b.reason) || "手动删除").slice(0, 60), nowCN(), id);
    await audit(env, me, "customer", id, "trash", `${c.name}/${c.stage}`, "", (b && b.reason) || "删除客户（进回收站）");
    return json({ ok: true, trashed: 1 });
  }
  if (mm && m === "GET") {
    const c = await loadCustomer(env, me, Number(mm[1]));
    if (!c) return bad("客户不存在或无权查看", 404);
    const dn = await all(env, "SELECT id,name FROM users WHERE id IN (?,?)", c.scheme_user_id || 0, c.detail_user_id || 0);
    c.scheme_user_name = (dn.find(x => x.id === c.scheme_user_id) || {}).name || null;
    c.detail_user_name = (dn.find(x => x.id === c.detail_user_id) || {}).name || null;
    return json({ customer: maskCustomer(me, c) });
  }

  /* 销售（及管理岗）指派 / 更改方案、深化负责人：客户上直接选，随时可改，每次记审计 */
  let md;
  if ((md = p.match(/^\/customers\/(\d+)\/assign-design$/)) && m === "POST") {
    const id = Number(md[1]);
    if (!can(me, "cust.assign_design")) return bad("当前角色没有「指派方案/深化负责人」权限", 403);
    const c = await one(env, "SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", id);
    if (!c) return bad("客户不存在或已在回收站", 404);
    const sc = scope(me);
    if (sc.sql) { const ok = await one(env, `SELECT 1 x FROM customers c WHERE c.id=? AND ${sc.sql.replace(/^\s*AND\s+/i, "")}`, id, ...sc.args); if (!ok) return bad("只能为自己名下的客户指派", 403); }
    const b = await body();
    const sets = [], args = [], changed = [];
    let errMsg = "";
    const pick = async (key, label) => {
      if (b[key] === undefined) return;
      let v = b[key];
      if (v === null || v === "" || Number(v) === 0) v = null;
      else {
        v = Number(v);
        const u = await one(env, "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", v);
        if (!u) { errMsg = `${label}不存在或已离职`; return; }
      }
      if (String(c[key] ?? "") === String(v ?? "")) return;
      const oldName = c[key] ? ((await one(env, "SELECT name FROM users WHERE id=?", c[key])) || {}).name || "未知" : "未指派";
      const newName = v ? ((await one(env, "SELECT name FROM users WHERE id=?", v)) || {}).name || "未知" : "未指派";
      sets.push(`${key}=?`); args.push(v); changed.push(`${label}：${oldName} → ${newName}`);
    };
    await pick("scheme_user_id", "方案负责人");
    if (errMsg) return bad(errMsg);
    await pick("detail_user_id", "深化负责人");
    if (errMsg) return bad(errMsg);
    if (!sets.length) return json({ ok: true, changed: 0 });
    sets.push("updated_at=?"); args.push(nowCN(), id);
    await run(env, `UPDATE customers SET ${sets.join(",")} WHERE id=?`, ...args);
    await audit(env, me, "customer", id, "assign_design", c.name, "", changed.join("；"));
    return json({ ok: true, changed: changed.length, log: changed });
  }

  /* 客户流程条：按客户的 9 个阶段显示走到哪一步、每一步谁负责
     sales=销售负责人 owner；scheme=方案负责人；design=方案+深化；detail=深化负责人；deliver=交付项目负责人 */
  if ((md = p.match(/^\/customers\/(\d+)\/flow$/)) && m === "GET") {
    const c = await loadCustomer(env, me, Number(md[1]));
    if (!c) return bad("客户不存在或无权查看", 404);
    const pr = await one(env, "SELECT id,name,status,stage,assignee_id,owner_id,workflow FROM projects WHERE customer_id=? AND status='active' ORDER BY id DESC LIMIT 1", c.id);
    const uname = async (uid) => { if (!uid) return null; const u = await one(env, "SELECT id,name FROM users WHERE id=?", uid); return u ? { id: u.id, name: u.name } : null; };
    const owner = await uname(c.owner_id), scheme = await uname(c.scheme_user_id), detail = await uname(c.detail_user_id);
    const deliver = pr ? ((await uname(pr.assignee_id)) || (await uname(pr.owner_id))) : null;
    const cur = STAGES.indexOf(c.stage);
    const ROLE = ["sales", "sales", "scheme", "sales", "design", "sales", "detail", "deliver", "deliver"];
    const HINT = { sales: "销售", scheme: "方案", design: "方案 / 深化", detail: "深化", deliver: "后端 / 交付" };
    let projStage = "";
    if (pr) { try { const w = JSON.parse(pr.workflow || "null"); projStage = ((w && w.stages) || []).find((x) => x.key === pr.stage)?.name || pr.stage; } catch (e) { projStage = pr.stage; } }
    const rows = STAGES.map((name, i) => {
      const role = ROLE[i] || "sales";
      const users = role === "design" ? [scheme, detail] : role === "scheme" ? [scheme || owner] : role === "detail" ? [detail] : role === "deliver" ? [deliver] : [owner];
      return { name, role, status: i < cur ? "done" : i === cur ? "current" : "todo", hint: HINT[role],
        users: users.filter(Boolean).map((u) => ({ id: u.id, name: u.name })) };
    });
    return json({ current: cur, stages: rows,
      project: pr ? { id: pr.id, name: pr.name, stage: projStage, user: deliver } : null,
      customer: { scheme_user_id: c.scheme_user_id || null, scheme_user: scheme, detail_user_id: c.detail_user_id || null, detail_user: detail, owner } });
  }

  /* 改客户（阶段/池/负责人/备注/金额） */
  if (mm && m === "PATCH") {
    const id = Number(mm[1]);
    const c = await one(env, "SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", id);
    if (!c) return bad("客户不存在或已在回收站", 404);
    if (!can(me, "cust.edit")) return bad("当前角色没有「修改客户资料」权限", 403);
    if (c.owner_id !== me.id && !can(me, "cust.edit_other")) return bad("只能改自己的客户", 403);
    const b = await body();
    const sets = [], args = [];

    if (b.stage && b.stage !== c.stage) {
      if (!STAGES.includes(b.stage)) return bad("阶段不合法");
      if (b.stage === "定金客户") {
        const pc = await one(env, "SELECT COUNT(*) n FROM payments WHERE customer_id=?", id);
        if (pc.n < 2) return bad(`定金客户要求收款≥2笔且带凭证，当前只有 ${pc.n} 笔`);
      }
      const rank = RANK[b.stage];
      sets.push("stage=?", "stage_rank=?", "max_rank=?");
      args.push(b.stage, rank, Math.max(rank, c.max_rank));
      await audit(env, me, "customer", id, "stage", c.stage, b.stage, b.reason || "");
      await logStageChange(env, id, b.stage, me);
    }
    if (b.pool && b.pool !== c.pool) {
      if (!POOLS.includes(b.pool)) return bad("池状态不合法");
      if (b.pool && b.pool !== c.pool && !can(me, "cust.pool")) return bad("当前角色没有「转池/判无效」权限", 403);
      if (b.pool === "无效") {
        if (c.pool !== "蓄水池") return bad("无效只能从蓄水池判定转入");
        sets.push("invalid_reason=?");
        args.push(b.reason || "");
      }
      sets.push("pool=?"); args.push(b.pool);
      await audit(env, me, "customer", id, "pool", c.pool, b.pool, b.reason || "");
    }
    for (const k of ["address", "channel", "note", "tags", "next_follow_at", "deal_amount",
      "community", "house_type", "area", "style", "grade", "measure_at", "decorate_stage", "wechat", "budget"]) {
      if (b[k] !== undefined) { sets.push(`${k}=?`); args.push((k === "area" || k === "budget") ? (Number(b[k]) || 0) : b[k]); }
    }
    if (b.name) { sets.push("name=?"); args.push(b.name); }
    if (b.phone) {
      if (!can(me, "cust.phone")) return bad("当前角色没有「改手机号」权限", 403);
      const pn = b.phone.replace(/\D/g, "");
      const dup = await one(env, "SELECT id,name FROM customers WHERE phone_norm=? AND id!=? AND deleted_at IS NULL", pn, id);
      if (dup) return bad(`撞单：该手机号已属于 ${dup.name}`, 409);
      sets.push("phone=?", "phone_norm=?"); args.push(b.phone, pn);
    }
    if (!sets.length) return json({ ok: true, changed: 0 });
    sets.push("updated_at=?"); args.push(nowCN(), id);
    await run(env, `UPDATE customers SET ${sets.join(",")} WHERE id=?`, ...args);
    return json({ ok: true });
  }

  /* 转池 / 改负责人 */
  if ((mm = p.match(/^\/customers\/(\d+)\/(pool|assign)$/)) && m === "POST") {
    const id = Number(mm[1]), kind = mm[2];
    const b = await body();
    const c = await one(env, "SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", id);
    if (!c) return bad("客户不存在或已在回收站", 404);
    if (kind === "assign") {
      if (!can(me, "cust.assign")) return bad("当前角色没有「改负责人」权限", 403);
      const u = await one(env, "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", b.owner_id);
      if (!u) return bad("负责人不存在");
      await run(env, "UPDATE customers SET owner_id=?,updated_at=? WHERE id=?", u.id, nowCN(), id);
      await audit(env, me, "customer", id, "assign", c.owner_id, u.id, b.reason || "");
      if (Number(c.owner_id) !== Number(u.id)) await autoTask("customer_assigned", { owner_id: u.id, customer_id: id, note: `${me.name} 把客户「${c.name}」分配给 ${u.name}` });
      return json({ ok: true });
    }
    if (!POOLS.includes(b.pool)) return bad("池状态不合法");
    if (!can(me, "cust.pool")) return bad("当前角色没有「转池/判无效」权限", 403);
    if (b.pool === "无效" && c.pool !== "蓄水池") return bad("无效只能从蓄水池判定转入");
    await run(env, "UPDATE customers SET pool=?,invalid_reason=?,updated_at=? WHERE id=?",
      b.pool, b.pool === "无效" ? (b.reason || "") : c.invalid_reason, nowCN(), id);
    await audit(env, me, "customer", id, "pool", c.pool, b.pool, b.reason || "");
    return json({ ok: true });
  }

  /* 跟进 */
  if ((mm = p.match(/^\/customers\/(\d+)\/followups$/)) && m === "POST") {
    const id = Number(mm[1]);
    const c = await one(env, "SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", id);
    if (!c) return bad("客户不存在或已在回收站", 404);
    if (c.owner_id !== me.id && !can(me, "fu.other")) return bad("只能跟进自己的客户", 403);
    const b = await body();
    if (!b.content) return bad("跟进内容必填");
    const at = b.at ? b.at + "T00:00:00+08:00" : nowCN();
    await run(env, "INSERT INTO followups(customer_id,at,method,content,next_action,user_id,effective,created_at) VALUES(?,?,?,?,?,?,?,?)",
      id, at, b.method || "微信", b.content, b.next_action || "", me.id, b.effective === false ? 0 : 1, nowCN());
    // 写跟进即复位池状态（正常），并更新最后跟进时间
    const nf = b.next_follow_at || ((!c.next_follow_at || c.next_follow_at.slice(0, 10) === at.slice(0, 10)) ? at.slice(0, 10) : c.next_follow_at);
    await run(env, "UPDATE customers SET last_follow_at=?,next_follow_at=?,pool=CASE WHEN pool='待跟进' THEN '正常' ELSE pool END,updated_at=? WHERE id=?",
      at, nf, nowCN(), id);
    await audit(env, me, "customer", id, "followup", "", b.content.slice(0, 60), "");
    return json({ ok: true });
  }

  /* 报价 */
  if ((mm = p.match(/^\/customers\/(\d+)\/quotes$/)) && m === "POST") {
    if (!can(me, "deal.quote")) return bad("当前角色没有「录报价」权限", 403);
    const id = Number(mm[1]);
    if (!(await one(env, "SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", id))) return bad("客户已在回收站或不存在", 404);
    const b = await body();
    const qty = Number(b.qty || 1), price = Number(b.price || 0);
    const amount = Number(b.amount || qty * price);
    await run(env, "INSERT INTO quotes(customer_id,seq,category,name,spec,qty,price,amount,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      id, Number(b.seq || 0), b.category || "柜体", b.name || "未命名项目", b.spec || "", qty, price, amount, b.note || "", nowCN());
    const r = await recalc(env, id);
    await audit(env, me, "customer", id, "quote", "", amount, b.name || "");
    return json({ ok: true, ...r });
  }

  /* 收款 */
  if ((mm = p.match(/^\/customers\/(\d+)\/payments$/)) && m === "POST") {
    if (!can(me, "deal.pay")) return bad("当前角色没有「录收款」权限", 403);
    const id = Number(mm[1]);
    if (!(await one(env, "SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", id))) return bad("客户已在回收站或不存在", 404);
    const b = await body();
    if (!b.amount) return bad("金额必填");
    const projId = Number(b.project_id) || 0;
    const prj = projId ? await one(env, "SELECT id,customer_id FROM projects WHERE id=?", projId) : null;
    if (projId && (!prj || prj.customer_id !== id)) return bad("订单不属于该客户");
    const cnt = await one(env, "SELECT COUNT(*) n FROM payments WHERE customer_id=?", id);
    await run(env, "INSERT INTO payments(customer_id,project_id,seq,pay_date,amount,method,kind,proof_key,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      id, projId || null, cnt.n + 1, b.pay_date || dayCN(), Number(b.amount), b.method || "银行转账", b.kind || "定金", b.proof_key || null, b.note || "", nowCN());
    const r = await recalc(env, id);
    await audit(env, me, "customer", id, "payment", prj ? ("订单#" + projId) : "", b.amount, b.kind || "");
    if (/定金|订金/.test(String(b.kind || "定金"))) {
      const cu = await one(env, "SELECT owner_id,name FROM customers WHERE id=?", id);
      const pr = prj ? await one(env, "SELECT owner_id,assignee_id FROM projects WHERE id=?", projId) : null;
      const designer = pr && (pr.assignee_id || pr.owner_id);
      await autoTask("deposit_paid", { owner_id: designer || (cu && cu.owner_id) || me.id, customer_id: id, project_id: projId || 0, note: `客户「${cu ? cu.name : ""}」已交${b.kind || "定金"} ¥${b.amount}，请安排方案深化` });
    }
    return json({ ok: true, ...r });
  }

  /* 交付 */
  if ((mm = p.match(/^\/customers\/(\d+)\/deliveries$/)) && m === "POST") {
    if (!can(me, "deal.deliver")) return bad("当前角色没有「登记交付」权限", 403);
    const id = Number(mm[1]);
    if (!(await one(env, "SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", id))) return bad("客户已在回收站或不存在", 404);
    const b = await body();
    // 进场次数按现存记录算，删掉一条后补登记不会串号
    const cnt = await one(env, "SELECT COUNT(*) n FROM deliveries WHERE customer_id=?", id);
    const maxi = await one(env, "SELECT COALESCE(MAX(times),0) mx FROM deliveries WHERE customer_id=?", id);
    const times = Math.max(cnt.n, maxi.mx) + 1;
    if (times >= 2 && !b.note) return bad("第二次及以后进场必须填情况说明");
    if (!b.photo_key) return bad("现场照片必须上传");
    await run(env, "INSERT INTO deliveries(customer_id,at,times,kind,note,photo_key,checker,created_at) VALUES(?,?,?,?,?,?,?,?)",
      id, b.at ? b.at + "T00:00:00+08:00" : nowCN(), times, times === 1 ? "首次进场" : "二次进场", b.note || "", b.photo_key, b.checker || me.name, nowCN());
    await audit(env, me, "customer", id, "delivery", "", times, b.note || "");
    {
      const cu = await one(env, "SELECT owner_id,name FROM customers WHERE id=?", id);
      const pr = await one(env, "SELECT id,owner_id,assignee_id FROM projects WHERE customer_id=? AND status='active' ORDER BY id DESC LIMIT 1", id);
      await autoTask("install_done", { owner_id: (pr && (pr.assignee_id || pr.owner_id)) || (cu && cu.owner_id) || me.id, customer_id: id, project_id: pr ? pr.id : 0, note: `客户「${cu ? cu.name : ""}」第 ${times} 次进场已登记，请安排客户验收` });
    }
    return json({ ok: true, times });
  }

  /* 单条明细删除：报价 / 收款 / 跟进 / 交付（整单删除是另一条路由） */
  if ((mm = p.match(/^\/customers\/(\d+)\/(quotes|payments|followups|deliveries)\/(\d+)$/)) && m === "DELETE") {
    const id = Number(mm[1]), tbl = mm[2], subId = Number(mm[3]);
    if (!(await one(env, "SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", id))) return bad("客户已在回收站或不存在", 404);

    const perm = { quotes: "deal.quote", payments: "finance.approve", deliveries: "deal.deliver", followups: null }[tbl];
    if (perm && !can(me, perm)) return bad("当前角色没有「" + PERM_DEF.find(d => d.k === perm).n + "」权限", 403);
    const b = await body();
    const reason = String(b.reason || "").trim();
    if (!reason) return bad("请填写删除原因");
    const row = await one(env, `SELECT * FROM ${tbl} WHERE id=? AND customer_id=?`, subId, id);
    if (!row) return bad("记录不存在", 404);
    await run(env, `DELETE FROM ${tbl} WHERE id=? AND customer_id=?`, subId, id);
    if (tbl === "deliveries" || tbl === "payments") await run(env, "DELETE FROM photos WHERE cid=? AND key NOT IN (SELECT photo_key FROM deliveries WHERE photo_key IS NOT NULL UNION SELECT proof_key FROM payments WHERE proof_key IS NOT NULL)", id);
    const r = tbl === "followups" ? {} : await recalc(env, id);
    await audit(env, me, "customer", id, tbl.slice(0, -1) + "_del", JSON.stringify(row).slice(0, 300), reason.slice(0, 60), "");
    return json({ ok: true, ...r });
  }

  /* 统计：支持日期区间/快捷时间段/同期对比（D1 batch 一次往返） */
  if (p === "/stats" && m === "GET") {
    if (!can(me, "stats.view")) return bad("当前角色没有「看统计」权限", 403);
    const sc = scope(me);
    const qs = url.searchParams;
    const range = rangeOf(qs.get("range"));              // 预设：7d/30d/90d/this_month/last_month/this_quarter/this_year/全部
    const from = range ? range.from : (qs.get("from") || "");
    const to = range ? range.to : (qs.get("to") || "");
    const mk = (f, t) => {
      let w = " WHERE 1=1 AND deleted_at IS NULL" + sc.sql; const a = [...sc.args];
      if (f) { w += " AND created_at>=?"; a.push(f); }
      if (t) { w += " AND created_at<=?"; a.push(t + "T23:59:59+08:00"); }
      return { w, a };
    };
    const W = mk(from, to);
    // 关联 users 的查询里列名要加 c. 前缀，否则 D1 报 ambiguous column
    const Wc = { w: W.w.replace(/owner_id/g, "c.owner_id").replace(/created_at/g, "c.created_at").replace(/deleted_at/g, "c.deleted_at"), a: W.a };
    // 同期（等长上一段）
    const prev = range ? prevRange(from, to) : null;
    const P = prev ? mk(prev.from, prev.to) : null;
    const yr = yoyRange(from, to);
    const Y = yr ? mk(yr.from, yr.to) : null;

    const B = (sql, ...x) => env.DB.prepare(sql).bind(...x);
    // 查询清单全部带业务名：结果按名字取（stats.k.xxx），新增/删减查询不会造成下标错位
    const qs1 = [];
    const addQ = (k, label, stmt) => { qs1.push(stmt); labels.push([k, label]); };
    const labels = [];
    addQ("stage", "客户按阶段分布", B(`SELECT stage,COUNT(*) n FROM customers${W.w} AND pool!='无效' GROUP BY stage`, ...W.a));
    addQ("pool", "客户按池分布", B(`SELECT pool,COUNT(*) n FROM customers${W.w} GROUP BY pool`, ...W.a));
    addQ("amount", "本区间金额汇总", B(`SELECT COALESCE(SUM(quote_amount),0) quote,COALESCE(SUM(deal_amount),0) deal,COALESCE(SUM(paid_amount),0) paid,COUNT(*) n,
      SUM(CASE WHEN grade IN ('A','B','C') THEN 1 ELSE 0 END) intent FROM customers${W.w}`, ...W.a));
    addQ("byOwner", "按负责人金额", B(`SELECT u.name,COUNT(c.id) n,COALESCE(SUM(c.quote_amount),0) quote,COALESCE(SUM(c.deal_amount),0) deal,COALESCE(SUM(c.paid_amount),0) paid
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id${Wc.w} AND (u.username IS NULL OR u.username<>'admin') GROUP BY c.owner_id ORDER BY deal DESC`, ...W.a));
    addQ("cohort", "同期群到各段人数", B(`SELECT substr(created_at,1,7) ym,COUNT(*) n,
      SUM(CASE WHEN max_rank>=2 THEN 1 ELSE 0 END) r2, SUM(CASE WHEN max_rank>=3 THEN 1 ELSE 0 END) r3,
      SUM(CASE WHEN max_rank>=4 THEN 1 ELSE 0 END) r4, SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) r6
      FROM customers${W.w} AND pool!='无效' GROUP BY ym ORDER BY ym`, ...W.a));
    // 渠道转化：每个渠道 录入数 / 到报价 / 到定金 / 成交 / 成交额 / 转化率
    addQ("channels", "渠道转化", B(`SELECT COALESCE(NULLIF(channel,''),'未填') ch,COUNT(*) n,
      SUM(CASE WHEN max_rank>=3 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN max_rank>=4 THEN 1 ELSE 0 END) dep,
      SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win, COALESCE(SUM(deal_amount),0) deal
      FROM customers${W.w} AND pool!='无效' GROUP BY ch ORDER BY n DESC`, ...W.a));
    // 个人转化：每人 录入 / 已跟进 / 到报价 / 到定金 / 成交 / 成交额 / 无效
    addQ("people", "按负责人转化", B(`SELECT c.owner_id,u.name,COUNT(c.id) n,
      SUM(CASE WHEN c.grade IN ('A','B','C') THEN 1 ELSE 0 END) intent,
      SUM(CASE WHEN c.stage!='新增客户' THEN 1 ELSE 0 END) touch,
      SUM(CASE WHEN c.max_rank>=3 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN c.max_rank>=4 THEN 1 ELSE 0 END) dep,
      SUM(CASE WHEN c.stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win, COALESCE(SUM(c.deal_amount),0) deal,
      SUM(CASE WHEN c.pool='无效' THEN 1 ELSE 0 END) void, MAX(u.deleted_at) owner_deleted_at
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id${Wc.w} AND (u.username IS NULL OR u.username<>'admin') GROUP BY c.owner_id ORDER BY win DESC, n DESC`, ...W.a));
    // 时间趋势（按天或按月，看区间长度）
    const days = from && to ? Math.round((new Date(to) - new Date(from)) / 86400e3) + 1 : 365;
    const g = days <= 62 ? "substr(created_at,1,10)" : "substr(created_at,1,7)";
    addQ("trend", "新增/成交趋势", B(`SELECT ${g} k,COUNT(*) n,SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win FROM customers${W.w} GROUP BY k ORDER BY k`, ...W.a));
    if (P) addQ("prev", "上一等长区间", B(`SELECT COALESCE(SUM(deal_amount),0) deal,COUNT(*) n,SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win FROM customers${P.w}`, ...P.a));
    else addQ("prev", "上一等长区间(空)", B("SELECT 0 deal,0 n"));
    if (Y) addQ("yoy", "去年同期", B(`SELECT COALESCE(SUM(deal_amount),0) deal,COUNT(*) n,SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win FROM customers${Y.w}`, ...Y.a));
    else addQ("yoy", "去年同期(空)", B("SELECT 0 deal,0 n"));
    // 各负责人的九段漏斗原始分布（按 owner_id + stage 分组）
    addQ("funnelByOwner", "九段漏斗按负责人", B(`SELECT c.owner_id, c.stage, COUNT(*) n FROM customers c${Wc.w} AND c.pool!='无效' GROUP BY c.owner_id, c.stage`, ...W.a));

    const rs = await env.DB.batch(qs1);
    const stats = {};
    labels.forEach(([k, label], i) => {
      const r = rs[i];
      if (!r) throw new Error("统计结果缺失：「" + label + "」");
      stats[k] = r.results || [];
    });
    const R = (k) => { const v = stats[k]; if (!v) throw new Error("统计结果缺失：" + k); return v; };
    // 漏斗：raw = 当前所在各阶段人数；funnel = 累计到达（含之后阶段），保证逐段不增、转化率 ≤100%
    const funnelRaw = STAGES.map(x => ({ stage: x, n: (R("stage").find(y => y.stage === x) || { n: 0 }).n }));
    const funnel = [];
    { let acc = 0; for (let i = STAGES.length - 1; i >= 0; i--) { acc += funnelRaw[i].n; funnel[i] = { stage: STAGES[i], n: acc }; } }
    // 九段漏斗按负责人（恢复线上原有功能）：按负责人分组后同样做累计，前端切换数据、不重复请求
    const funnelByOwner = (() => {
      const groups = {};
      for (const r of R("funnelByOwner")) { const key = r.owner_id == null ? "null" : String(r.owner_id); (groups[key] = groups[key] || {})[r.stage] = r.n; }
      return Object.keys(groups).map(key => {
        const raw = STAGES.map(x => ({ stage: x, n: groups[key][x] || 0 })); const acc = []; let a = 0;
        for (let i = STAGES.length - 1; i >= 0; i--) { a += raw[i].n; acc[i] = { stage: STAGES[i], n: a }; }
        const p = R("people").find(x => (x.owner_id == null ? "null" : String(x.owner_id)) === key);
        return { owner_id: key === "null" ? null : Number(key), name: (p && p.name) || "未分配", funnel: acc };
      }).sort((x, y) => y.funnel[STAGES.length - 1].n - x.funnel[STAGES.length - 1].n);
    })();
    const pools = POOLS.map(x => ({ pool: x, n: (R("pool").find(y => y.pool === x) || { n: 0 }).n }));
    const amt = R("amount")[0] || { quote: 0, deal: 0, paid: 0, n: 0 };
    const warnDays = Number((await one(env, "SELECT v FROM settings WHERE k='pool_days_warn'"))?.v || 6);
    const warn = await one(env, `SELECT
      SUM(CASE WHEN pool='待跟进' THEN 1 ELSE 0 END) pending,
      SUM(CASE WHEN pool='蓄水池' THEN 1 ELSE 0 END) reservoir,
      SUM(CASE WHEN pool='正常' AND stage IN ('新增客户','意向客户','方案报价','定金客户','方案深化') AND COALESCE(last_follow_at,created_at)<=? THEN 1 ELSE 0 END) due
      FROM customers${W.w}`, nowCN().replace(/^(\d{4}-\d{2}-\d{2})/, dayCN(Math.max(0, warnDays - 2))), ...W.a);
    const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
    // 金额字段权限：没有 cust.see_amount 时，金额与金额占比一律为 null（计数、人数、转化率不受影响）
    const seeAmt = can(me, "cust.see_amount");
    const noMoney = (o, keys) => { if (seeAmt || !o) return o; const r = { ...o }; for (const k of keys) r[k] = null; return r; };
    const chans = R("channels").map(r => ({ ...r, winRate: pct(r.win, r.n), quoteRate: pct(r.quote, r.n) }));
    const dlvByOwner = {};
    // 员工进场次数：新流程的进场都记在交付项目节点上（kind='install'）；旧 deliveries 表仅作兼容
    // 口径：安装数量 = 实际进场日期（节点 created_at）落在所选区间；负责人范围与页面筛选一致
    const instW = ["n.kind='install'"], instA = [];
    if (from) { instW.push("n.created_at>=?"); instA.push(from); }
    if (to) { instW.push("n.created_at<=?"); instA.push(to + "T23:59:59+08:00"); }
    if (sc.sql) { instW.push(sc.sql.replace(/^\s*AND\s+/i, "").replace("owner_id", "p.owner_id")); instA.push(...sc.args); }
    for (const r of await all(env, `SELECT p.owner_id, COUNT(*) n FROM project_nodes n JOIN projects p ON p.id=n.project_id
      WHERE ${instW.join(" AND ")} GROUP BY p.owner_id`, ...instA)) {
      const k = r.owner_id == null ? "null" : String(r.owner_id);
      dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.n || 0);
    }
    // 每人自己的合同额 / 已收 / 待收（按明细聚合；日期区间与负责人范围和页面筛选一致）
    // 成交口径（规划 15.1）：成交金额按「有效合同签订日期」统计（active/changed/done；草稿、已取消不算）
    const cW = ["status IN ('active','changed','done')"], cA = [];
    if (from) { cW.push("sign_date>=?"); cA.push(from); }
    if (to) { cW.push("sign_date<=?"); cA.push(to); }
    const cSql = cW.join(" AND ");
    const [contractDeal, contractMonth, contractSales] = await Promise.all([
      one(env, `SELECT COALESCE(SUM(amount),0) deal, COUNT(*) n FROM contracts WHERE ${cSql}`, ...cA).catch(() => ({ deal: 0, n: 0 })),
      all(env, `SELECT substr(sign_date,1,7) ym, COUNT(*) n, COALESCE(SUM(amount),0) deal FROM contracts WHERE ${cSql} GROUP BY ym ORDER BY ym`, ...cA).catch(() => []),
      all(env, `SELECT sales_id, COUNT(*) n, COALESCE(SUM(amount),0) deal FROM contracts WHERE ${cSql} GROUP BY sales_id`, ...cA).catch(() => []),
    ]);
    const contractBySales = {}; for (const r of contractSales) contractBySales[r.sales_id == null ? "null" : String(r.sales_id)] = r;
    // 设计 / 交付 / 售后分析（规划 14.6–14.8）：能从现有数据算的先出，按区间与负责人范围过滤
    const today = dayCN(0);
    const rng = (col) => { const w = [], a = []; if (from) { w.push(`${col}>=?`); a.push(from); } if (to) { w.push(`${col}<=?`); a.push(to + "T23:59:59+08:00"); } return { w: w.length ? " AND " + w.join(" AND ") : "", a }; };
    const scCust = sc.sql ? sc.sql.replace("owner_id", "c.owner_id") : "";           // customers 别名 c
    const scProj = sc.sql ? sc.sql.replace("owner_id", "p.owner_id") : "";           // projects 别名 p
    const rTask = rng("t.created_at"), rNode = rng("n.created_at"), rAcc = rng("a.created_at"), rIss = rng("i.created_at");
    const [taskByStatus, taskOverdue, taskAvgDays, visitsDone, installMonth, projByStage, projOverdue, acceptMonth, issByStatus, issByType, issAvgDays, chanContract] = await Promise.all([
      all(env, `SELECT t.status, COUNT(*) n FROM design_tasks t JOIN customers c ON c.id=t.customer_id WHERE 1=1${scCust}${rTask.w.replace(/t\.created_at/g, "t.created_at")} GROUP BY t.status`, ...sc.args, ...rTask.a).catch(() => []),
      all(env, `SELECT COUNT(*) n FROM design_tasks t JOIN customers c ON c.id=t.customer_id WHERE t.status<>'done' AND t.due_at<?${scCust}`, today, ...sc.args).catch(() => []),
      all(env, `SELECT AVG(julianday(t.finished_at)-julianday(t.created_at)) d FROM design_tasks t JOIN customers c ON c.id=t.customer_id WHERE t.finished_at IS NOT NULL${scCust}`, ...sc.args).catch(() => []),
      all(env, `SELECT COUNT(*) n FROM measure_visits v JOIN customers c ON c.id=v.customer_id WHERE v.status='done'${scCust}${rNode.w.replace(/n\.created_at/g, "v.done_at")}`, ...sc.args, ...rNode.a).catch(() => []),
      all(env, `SELECT substr(n.created_at,1,7) ym, COUNT(*) n FROM project_nodes n JOIN projects p ON p.id=n.project_id WHERE n.kind='install'${scProj}${rNode.w}`, ...sc.args, ...rNode.a).catch(() => []),
      all(env, `SELECT p.stage, COUNT(*) n FROM projects p WHERE p.status='active'${scProj}`, ...sc.args).catch(() => []),
      all(env, `SELECT COUNT(*) n FROM projects p WHERE p.status='active' AND p.stage_due_at<?${scProj}`, today, ...sc.args).catch(() => []),
      all(env, `SELECT substr(a.created_at,1,7) ym, COUNT(*) n FROM acceptances a JOIN projects p ON p.id=a.project_id WHERE 1=1${scProj}${rAcc.w}`, ...sc.args, ...rAcc.a).catch(() => []),
      all(env, `SELECT i.status, COUNT(*) n FROM issues i JOIN projects p ON p.id=i.project_id WHERE 1=1${scProj}${rIss.w}`, ...sc.args, ...rIss.a).catch(() => []),
      all(env, `SELECT i.type, COUNT(*) n FROM issues i JOIN projects p ON p.id=i.project_id WHERE 1=1${scProj}${rIss.w} GROUP BY i.type ORDER BY n DESC LIMIT 6`, ...sc.args, ...rIss.a).catch(() => []),
      all(env, `SELECT AVG(julianday(i.closed_at)-julianday(i.created_at)) d FROM issues i JOIN projects p ON p.id=i.project_id WHERE i.closed_at IS NOT NULL${scProj}`, ...sc.args).catch(() => []),
      all(env, `SELECT COALESCE(NULLIF(c.channel,''),'未填') ch, COUNT(*) n, COALESCE(SUM(k.amount),0) deal FROM contracts k JOIN customers c ON c.id=k.customer_id WHERE ${cSql}${scCust} GROUP BY ch`, ...cA, ...sc.args).catch(() => []),
    ]);
    const chanContractMap = {}; for (const r of chanContract) chanContractMap[r.ch] = r;
    for (const r of chans) r.dealContract = chanContractMap[r.ch]?.deal || 0;   // 渠道成交（按合同签订日期）
    const design = { by_status: taskByStatus, overdue: taskOverdue[0]?.n || 0, avg_days: taskAvgDays[0]?.d == null ? null : Math.round(taskAvgDays[0].d * 10) / 10, visits_done: visitsDone[0]?.n || 0 };
    const delivery = { install_month: installMonth, by_stage: projByStage, overdue: projOverdue[0]?.n || 0, accept_month: acceptMonth };
    // 回款口径（规划 15.1）：回款按实际收款日期、退款按实际退款（执行）日期，不再跟着客户录入时间走
    const rPay = rng("pay_date"), rRef = rng("executed_at");
    const paidInRange = (await one(env, `SELECT COALESCE(SUM(amount),0) v FROM payments WHERE 1=1${rPay.w}`, ...rPay.a).catch(() => ({ v: 0 })))?.v || 0;
    const refundInRange = (await one(env, `SELECT COALESCE(SUM(amount),0) v FROM refund_requests WHERE status='executed'${rRef.w}`, ...rRef.a).catch(() => ({ v: 0 })))?.v || 0;
    const cash = { paid_in_range: Math.round(paidInRange * 100) / 100, refund_in_range: Math.round(refundInRange * 100) / 100, net: Math.round((paidInRange - refundInRange) * 100) / 100 };
    const issOpen = (issByStatus || []).filter(r => r.status !== "closed").reduce((a, r) => a + (r.n || 0), 0);
    const issues = { by_status: issByStatus, open: issOpen, by_type: issByType, avg_days: issAvgDays[0]?.d == null ? null : Math.round(issAvgDays[0].d * 10) / 10 };
    const moneyByOwner = {};
    for (const r of await all(env, `SELECT COALESCE(owner_id,-1) oid, COALESCE(SUM(deal_amount),0) deal,
        COALESCE(SUM(paid_amount),0) paid,
        COALESCE(SUM(CASE WHEN deal_amount>paid_amount THEN deal_amount-paid_amount ELSE 0 END),0) unpaid
      FROM customers${W.w} GROUP BY owner_id`, ...W.a)) moneyByOwner[r.oid === -1 ? "null" : String(r.oid)] = r;
    const people = R("people").map(r => {
      const key = r.owner_id == null ? "null" : String(r.owner_id);
      const valid = Math.max(0, r.n - (r.void || 0));
      return { ...r, valid, deleted: !!r.owner_deleted_at,
        winRate: pct(r.win, r.n),            // 成交率（含无效）：成交 / 全部录入
        winRateValid: pct(r.win, valid),     // 净成交率：成交 / 有效客户
        quoteRate: pct(r.quote, r.n), depRate: pct(r.dep, r.n), voidRate: pct(r.void, r.n),
        paid: (moneyByOwner[key]?.paid) || 0, unpaid: (moneyByOwner[key]?.unpaid) || 0, deal: (moneyByOwner[key]?.deal) || 0, deliv: dlvByOwner[key] || 0,
        dealContract: (contractBySales[key]?.deal) || 0, contractN: (contractBySales[key]?.n) || 0,
        collectRate: pct(r.paid || 0, r.deal || 0) };
    });
    const prevAmt = R("prev")[0] || { deal: 0, n: 0, win: 0 };
    const yoyAmt = R("yoy")[0] || { deal: 0, n: 0, win: 0 };
    // 总转化率：录入 → 抵达各段 → 成交 / 定金（漏斗已累计，直接取累计值）
    const fn = k => (funnel.find(x => x.stage === k) || { n: 0 }).n;
    const fnRaw = k => (funnelRaw.find(x => x.stage === k) || { n: 0 }).n;
    const totN = funnelRaw.reduce((a, b) => a + b.n, 0);
    const totWin = fn("成交客户");
    const totDep = fn("定金客户");
    const totQuote = fn("方案报价");
    const totTouch = totN - fnRaw("新增客户");
    // 逐段转化（2026-12-17 门店要求）：意向 / 新增、定金 / 意向、成交 / 定金；分母为 0 时后端给 0，前端大数字显示 —
    const totIntent = fn("意向客户");
    const conv = { n: totN, valid: totN - (pools.find(x => x.pool === "无效") || { n: 0 }).n,
      touch: totTouch, quote: totQuote, dep: totDep, win: totWin, intent: totIntent,
      touchRate: pct(totTouch, totN), quoteRate: pct(totQuote, totN), depRate: pct(totDep, totN),
      winRate: pct(totWin, totN), winRateValid: pct(totWin, totN - (pools.find(x => x.pool === "无效") || { n: 0 }).n),
      intentRate: pct(totIntent, totN), depRateIntent: pct(totDep, totIntent), winRateDep: pct(totWin, totDep), quoteRateIntent: pct(totQuote, totIntent) };
    return json({ range: { from, to, label: range ? range.label : (from || to ? "自定义" : "全部") }, funnel, pools, amt: noMoney(amt, ["quote", "deal", "paid"]),
      contracts: noMoney({ deal: contractDeal?.deal || 0, n: contractDeal?.n || 0, by_month: (contractMonth || []).map(r => noMoney(r, ["deal"])) }, ["deal"]),
      design, delivery, issues, cash: noMoney(cash, ["paid_in_range", "refund_in_range", "net"]),
      byOwner: R("byOwner").map(r => noMoney(r, ["quote", "deal", "paid"])), cohort: R("cohort"), warn: warn || {},
      chans: chans.map(r => noMoney(r, ["deal", "dealContract"])),
      people: people.map(r => noMoney(r, ["paid", "unpaid", "deal", "dealContract", "collectRate"])), trend: R("trend"), conv,
      prev: noMoney({ deal: prevAmt.deal || 0, n: prevAmt.n || 0, win: prevAmt.win || 0 }, ["deal"]),
      yoy: noMoney({ deal: yoyAmt.deal || 0, n: yoyAmt.n || 0, win: yoyAmt.win || 0, from: yr ? yr.from : "", to: yr ? yr.to : "" }, ["deal"]),
      stages: STAGES, funnelByOwner, channels: await loadChannels(env) });
  }

  /* 工作台：今日待办 + 目标 + 趋势（D1 batch：8 条 SQL 一次往返） */
  if ((p === "/dashboard" || p === "/me") && m === "GET" && (p === "/dashboard" || url.searchParams.get("dash") === "1")) {
    const sc = scope(me);
    const today = dayCN(0), ym = today.slice(0, 7);
    const w = " WHERE 1=1 AND c.deleted_at IS NULL" + sc.sql.replace(/owner_id/g, "c.owner_id"), a = sc.args;
    const B = (sql, ...x) => env.DB.prepare(sql).bind(...a, ...x);
    const COLS = "c.id,c.name,c.phone,c.stage,c.pool,c.community,c.next_follow_at,c.deal_amount,c.paid_amount,u.name owner_name";
    const qs = [
      B(`SELECT ${COLS} FROM customers c LEFT JOIN users u ON u.id=c.owner_id${w} AND c.pool='正常' AND substr(c.next_follow_at,1,10)=? ORDER BY c.next_follow_at LIMIT 30`, today),
      B(`SELECT ${COLS} FROM customers c LEFT JOIN users u ON u.id=c.owner_id${w} AND c.pool='正常' AND substr(c.next_follow_at,1,10)<? ORDER BY c.next_follow_at LIMIT 30`, today),
      B(`SELECT ${COLS},c.quote_amount,c.updated_at FROM customers c LEFT JOIN users u ON u.id=c.owner_id${w} AND c.pool='正常' AND c.stage=? AND c.updated_at<=? ORDER BY c.updated_at LIMIT 30`, "方案报价", dayCN(7) + "T00:00:00+08:00"),
      B(`SELECT ${COLS} FROM customers c LEFT JOIN users u ON u.id=c.owner_id${w} AND c.deal_amount>c.paid_amount+0.5 ORDER BY (c.deal_amount-c.paid_amount) DESC LIMIT 30`),
      B(`SELECT COUNT(*) n FROM customers c${w} AND c.created_at>=?`, ym + "-01"),
      env.DB.prepare("SELECT v FROM settings WHERE k=?").bind("goal:" + ym),
      B(`SELECT substr(c.created_at,1,7) ym, COUNT(*) n, SUM(CASE WHEN c.max_rank>=4 THEN 1 ELSE 0 END) r4 FROM customers c${w} GROUP BY ym ORDER BY ym DESC LIMIT 12`),
      B(`SELECT u.name, COUNT(c.id) n, COALESCE(SUM(c.deal_amount),0) deal, COALESCE(SUM(c.paid_amount),0) paid
         FROM customers c LEFT JOIN users u ON u.id=c.owner_id${w} AND (u.username IS NULL OR u.username<>'admin') GROUP BY c.owner_id ORDER BY deal DESC LIMIT 8`),
      // 工作台图形：阶段分布 / 池子分布 / 近14天跟进 / 本月成交 / 收款 / 近7天进场
      B(`SELECT c.stage, COUNT(*) n FROM customers c${w} GROUP BY c.stage`),
      B(`SELECT c.pool, COUNT(*) n FROM customers c${w} GROUP BY c.pool`),
      B(`SELECT substr(f.at,1,10) d, COUNT(*) n FROM followups f JOIN customers c ON c.id=f.customer_id${w} AND f.at>=? GROUP BY d`, dayCN(13)),
      B(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN c.stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END),0) win,
          COALESCE(SUM(CASE WHEN c.stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN c.deal_amount ELSE 0 END),0) deal
         FROM customers c${w} AND c.created_at>=?`, ym + "-01"),
      B(`SELECT COALESCE(SUM(c.deal_amount),0) deal, COALESCE(SUM(c.paid_amount),0) paid FROM customers c${w} AND c.deal_amount>0`),
      B(`SELECT COUNT(*) n FROM deliveries d JOIN customers c ON c.id=d.customer_id${w} AND substr(d.at,1,10)>=?`, dayCN(6)),
      env.DB.prepare("SELECT v FROM settings WHERE k=?").bind("goal_new:" + ym),
    ];
    const rs = await env.DB.batch(qs);
    const rows = k => rs[k].results || [];
    const dash = { today, ym, mine: (rows(4)[0] || {}).n || 0, goal: Number(((rows(5)[0] || {}).v) || 0), goalNew: Number((rows(14)[0] || {}).v || 0),
      todoDue: rows(0), overdue: rows(1), staleQuote: rows(2), receivable: rows(3),
      trend: rows(6).reverse(), rank: rows(7), stages: STAGES,
      stageDist: rows(8), poolDist: rows(9), flow: rows(10), month: rows(11)[0] || {},
      cash: rows(12)[0] || {}, installs: (rows(13)[0] || {}).n || 0 };
    if (p === "/dashboard") return json(dash);
    /* /me?dash=1：把工作台数据一起带回，首屏只花一次往返 */
    const roles = await loadRoles(env);
    const names = Object.fromEntries(Object.values(roles).map(r => [r.key, r.name]));
    const [channels, brand] = await Promise.all([loadChannels(env), brandOf(env)]);
    return json({ user: { ...me }, stages: STAGES, channels, brand, pools: POOLS, roles: names,
      roles_meta: Object.values(roles).filter(r => r.key !== "admin" && r.key !== "owner").map(r => ({ ...r, nperm: permCount(r), locked: PERM_LOCKED.includes(r.key), builtin: BUILTIN_ROLES.includes(r.key) })),
      perm_def: PERM_DEF, my_perms: me.perms, my_rank: (me.rank != null ? me.rank : rankOf(roles, me.role)), my_template: (roles[me.role] && roles[me.role].template) || null, builtin: BUILTIN_ROLES, dash });
  }

  /* 系统设置：销售目标 / 公海规则 */
  if (p === "/settings" && m === "GET") {
    const rows = await all(env, "SELECT k,v FROM settings");
    return json({ rows: Object.fromEntries(rows.map(r => [r.k, r.v])) });
  }
  if (p === "/settings" && m === "POST") {
    // 业务规则（池子天数、目标、门店参数）只给有「角色管理」的管理层；人事（仅 user.manage）不能改业务设置
    if (!can(me, "role.manage")) return bad("当前角色没有「系统设置」权限", 403);
    const b = await body();
    /* 门店外观（店名/副标题/主题色/Logo）只有系统管理员能改；老板等角色不显示也不允许写。先校验再写库。 */
    if (['brand_name','brand_sub','login_sub','brand_color','brand_logo'].some(k => b[k] !== undefined) && !isSysAdmin(me))
      return bad("门店外观只能由系统管理员修改", 403);
    const allow = ["pool_days_warn", "pool_days_reclaim", "pool_stages", "claim_max"];
    {
      const lim = { pool_days_warn: [1, 60, "几天不跟进自动进蓄水池"], pool_days_reclaim: [1, 120, "蓄水池空闲多少天标红"], claim_max: [0, 999, "每人最多持有多少户"], goal: [0, 1e12, "本月销售目标"], goal_new: [0, 99999, "本月新增客户目标"] };
      for (const k in lim) if (b[k] !== undefined) {
        const n = Number(b[k]);
        if (!Number.isFinite(n) || n < lim[k][0] || n > lim[k][1] || (k !== "goal" && !Number.isInteger(n)))
          return bad("「" + lim[k][2] + "」要填 " + lim[k][0] + (k === "goal" ? " 以上的数" : "–" + lim[k][1] + " 的整数"));
        b[k] = n;
      }
    }
    const ym = dayCN(0).slice(0, 7);
    for (const k of allow) if (b[k] !== undefined) {
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, String(b[k]));
    }
    if (b.brand_name !== undefined) {
      const v = String(b.brand_name).trim();
      if (!v) return bad("店名不能为空");
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "brand_name", v.slice(0, 20));
    }
    if (b.brand_sub !== undefined)
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "brand_sub", String(b.brand_sub).trim().slice(0, 20));
    if (b.login_sub !== undefined)
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "login_sub", String(b.login_sub).trim().slice(0, 60));
    if (b.brand_color !== undefined) {
      if (!BRAND_COLORS.includes(String(b.brand_color))) return bad("主题色只能是蓝/绿/紫/红/黑");
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "brand_color", String(b.brand_color));
    }
    if (b.brand_logo !== undefined) {
      const lg = String(b.brand_logo || "");
      if (lg && !/^data:image\/(png|jpeg|svg\+xml|webp);base64,[A-Za-z0-9+/=]+$/.test(lg)) return bad("Logo 只能是 PNG/JPG/SVG 图片");
      if (lg.length > 400000) return bad("Logo 太大了，请换一张小图（建议 100KB 以内）");
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "brand_logo", lg);
    }
    if (b.channels !== undefined) {
      const arr = (Array.isArray(b.channels) ? b.channels : String(b.channels).split(/[,，\n]/))
        .map(x => String(x).trim()).filter(Boolean).slice(0, 30);
      if (!arr.length) return bad("至少保留一个渠道");
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "channels", JSON.stringify(arr));
    }
    if (b.goal !== undefined) {
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "goal:" + ym, String(Number(b.goal) || 0));
    }
    if (b.goal_new !== undefined) {
      await run(env, "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", "goal_new:" + ym, String(Math.max(0, Math.round(Number(b.goal_new) || 0))));
    }
    await audit(env, me, "settings", 0, "edit", "", JSON.stringify(b).slice(0, 120), "");
    return json({ ok: true });
  }

  /* 蓄水池（公海）：列表 / 认领 / 分配 / 判无效 */
  if (p === "/reservoir" && m === "GET") {
    const qs = url.searchParams;
    // 已签约进入交付流程的客户不参与「未跟进自动收回」，快到期列表也不提示（与池子流转口径一致）
    const winIdx0 = STAGES.indexOf("成交客户");
    const postWins0 = STAGES.slice(winIdx0);
    const hasStageLog = (await one(env, "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'"))?.n > 0;
    const postCut0 = hasStageLog ? ` AND c.id NOT IN (SELECT customer_id FROM customer_stage_logs WHERE stage IN (${postWins0.map(() => "?").join(",")}))` : "";
    const notPostWins0 = ` AND c.stage NOT IN (${postWins0.map(() => "?").join(",")})`;

    const cfg = await all(env, "SELECT k,v FROM settings WHERE k IN ('pool_days_warn','pool_stages')");
    const cfgM = Object.fromEntries(cfg.map(r => [r.k, r.v]));
    const warnDays = Number(cfgM.pool_days_warn || 6);
    const pStages = (cfgM.pool_stages || "新增客户,意向客户,方案报价,定金客户,方案深化").split(",");
    let sql = `SELECT c.*,u.name owner_name,CAST(julianday(?)-julianday(COALESCE(c.last_follow_at,c.created_at)) AS INTEGER) idle_days
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE c.pool='蓄水池' AND c.deleted_at IS NULL`;
    const a = [nowCN().slice(0, 19)];
    if (qs.get("q")) { sql += " AND (c.name LIKE ? OR c.community LIKE ? OR c.phone LIKE ?)"; const k = `%${qs.get("q")}%`; a.push(k, k, k); }
    if (qs.get("grade")) { sql += " AND c.grade=?"; a.push(qs.get("grade")); }
    sql += " ORDER BY idle_days DESC, c.id DESC LIMIT 500";
    const rows = await all(env, sql, ...a);
    const canClaim = can(me, "cust.claim") || can(me, "cust.assign");
    // 保有量：每人当前正常客户数，供分配时参考
    const load = await all(env, "SELECT u.id,u.name,COUNT(c.id) n FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' LEFT JOIN customers c ON c.owner_id=u.id AND c.pool='正常' AND c.deleted_at IS NULL WHERE u.active=1 GROUP BY u.id ORDER BY n ASC");
    // 快进蓄水池的：正常池里 N 天内没跟进（已过一半天数就提醒）
    const dueCut = dayCN(Math.floor(warnDays / 2));
    const due = await all(env, `SELECT c.id,c.name,c.community,c.stage,c.next_follow_at,c.last_follow_at,c.created_at,u.name owner_name,
      CAST(julianday(?)-julianday(COALESCE(c.last_follow_at,c.created_at)) AS INTEGER) idle_days
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id
      WHERE c.pool='正常' AND c.deleted_at IS NULL AND c.stage IN (${pStages.map(() => "?").join(",")})${notPostWins0}${postCut0}
        AND COALESCE(c.last_follow_at,c.created_at) <= ?
      ORDER BY idle_days DESC`, nowCN().slice(0, 19), ...pStages, ...postWins0, ...postWins0, dueCut + "T00:00:00+08:00");
    return json({ rows, total: rows.length, canClaim, load, due, warnDays, hotDays: Number(cfgM.pool_days_reclaim || 14), pools: POOLS });
  }
  if (p === "/reservoir" && m === "POST") {
    const b = await body();
    const id = Number(b.id);
    const target = String(b.action || "");
    const c = await one(env, "SELECT * FROM customers WHERE id=? AND pool='蓄水池' AND deleted_at IS NULL", id);
    if (!c) return bad("这条客户不在蓄水池里（可能已被别人认领）", 404);
    const why = String(b.reason || "").trim();
    if (target === "claim") {
      if (!(can(me, "cust.claim") || can(me, "cust.assign"))) return bad("当前角色没有「认领蓄水池客户」权限，请老板在 管理 → 角色与权限 里打开", 403);
      const cap = Number(await getSetting(env, "claim_max", "0")) || 0;
      if (cap > 0) {
        const mine = (await one(env, "SELECT COUNT(*) n FROM customers WHERE owner_id=? AND pool='正常' AND deleted_at IS NULL", me.id)).n;
        if (mine >= cap) return bad(`每人最多持有 ${cap} 个客户，你先把手上的客户推进或释放后再来认领`);
      }
      await run(env, "UPDATE customers SET owner_id=?,pool='正常',updated_at=?,next_follow_at=? WHERE id=?", me.id, nowCN(), dayCN(1), id);
      await audit(env, me, "customer", id, "assign", c.owner_id, me.id, "从蓄水池认领");
      return json({ ok: true, owner: me.name });
    }
    if (target === "assign") {
      if (!can(me, "cust.assign")) return bad("当前角色没有「分配客户」权限", 403);
      const uid = Number(b.owner_id);
      const u = await one(env, "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", uid);
      if (!u) return bad("选的人不存在或已停用");
      await run(env, "UPDATE customers SET owner_id=?,pool='正常',updated_at=?,next_follow_at=? WHERE id=?", uid, nowCN(), dayCN(1), id);
      await audit(env, me, "customer", id, "assign", c.owner_id, uid, `从蓄水池分配给${u.name}`);
      return json({ ok: true, owner: u.name });
    }
    if (target === "invalid" || target === "normal") {
      if (!why) return bad("请写明原因（会记入审计）");
      const to = target === "invalid" ? "无效" : "正常";
      await run(env, "UPDATE customers SET pool=?,updated_at=? WHERE id=?", to, nowCN(), id);
      await audit(env, me, "customer", id, "pool", "蓄水池", to, why.slice(0, 60), "");
      return json({ ok: true, pool: to });
    }
    return bad("未知操作");
  }

  /* 池子立即跑一次 */
  if (p === "/pools/run" && m === "POST") {
    if (!can(me, "cust.pool")) return bad("当前角色没有「转池/判无效」权限", 403);
    return json({ ok: true, ...(await runPools(env, me)) });
  }

  /* 审计 */
  if (p === "/activity" && m === "GET") {
    const sc = scopeX(me), since = Number(url.searchParams.get("since") || 0) || 0;
    const rows = await all(env, `SELECT a.id,a.at,a.actor_name,a.action,a.from_val,a.to_val,a.reason,c.id cid,c.name cname FROM audit a JOIN customers c ON c.id=a.entity_id WHERE a.entity='customer' AND a.entity_id>0 AND a.id>? AND c.deleted_at IS NULL AND a.action IN ('create','stage','pool','assign','assign_design','followup','quote','payment','delivery')${sc.sql} ORDER BY a.id DESC LIMIT 30`, since, ...sc.args);
    const seeAmt = can(me, "cust.see_amount"), un = {};
    if (rows.some(r => r.action === "assign")) (await all(env, "SELECT id,name FROM users")).forEach(u => { un[u.id] = u.name; });
    rows.forEach(r => { if (r.action === "assign") { r.to_val = un[r.to_val] || ""; r.from_val = un[r.from_val] || ""; }
      if ((r.action === "quote" || r.action === "payment") && !seeAmt) r.to_val = ""; });
    return json({ rows, since: rows.length ? rows[0].id : since });
  }
  if (p === "/audit" && m === "GET") {
    if (!can(me, "audit.view")) return bad("当前角色没有「看操作日志」权限", 403);
    const qs = url.searchParams, where = [], args = [];
    if (qs.get("actor")) { where.push("actor_name=?"); args.push(qs.get("actor")); }
    if (qs.get("action")) { where.push("action=?"); args.push(qs.get("action")); }
    if (qs.get("entity")) { where.push("entity=?"); args.push(qs.get("entity")); }
    if (qs.get("from")) { where.push("at>=?"); args.push(qs.get("from") + "T00:00:00+08:00"); }
    if (qs.get("to")) { where.push("at<=?"); args.push(qs.get("to") + "T23:59:59+08:00"); }
    if (qs.get("q")) { const k = `%${qs.get("q")}%`; where.push("(COALESCE(from_val,'') LIKE ? OR COALESCE(to_val,'') LIKE ? OR COALESCE(reason,'') LIKE ? OR actor_name LIKE ?)"); args.push(k, k, k, k); }
    const lim = Math.min(500, Math.max(20, Number(qs.get("limit") || 200) || 200));
    const w = where.length ? " WHERE " + where.join(" AND ") : "";
    const rows = await all(env, `SELECT * FROM audit${w} ORDER BY id DESC LIMIT ${lim}`, ...args);
    const total = (await one(env, `SELECT COUNT(*) n FROM audit${w}`, ...args)).n;
    const actions = (await all(env, "SELECT action,COUNT(*) n FROM audit GROUP BY action ORDER BY n DESC LIMIT 40")).map(r => r.action);
    const actors = (await all(env, "SELECT actor_name n,COUNT(*) c FROM audit GROUP BY actor_name ORDER BY c DESC LIMIT 40")).map(r => r.n);
    return json({ rows, total, actions, actors });
  }
  if (p === "/audit/export" && m === "GET") {
    if (!can(me, "audit.view")) return bad("当前角色没有「看操作日志」权限", 403);
    const qs = url.searchParams, where = [], args = [];
    if (qs.get("actor")) { where.push("actor_name=?"); args.push(qs.get("actor")); }
    if (qs.get("action")) { where.push("action=?"); args.push(qs.get("action")); }
    if (qs.get("from")) { where.push("at>=?"); args.push(qs.get("from") + "T00:00:00+08:00"); }
    if (qs.get("to")) { where.push("at<=?"); args.push(qs.get("to") + "T23:59:59+08:00"); }
    if (qs.get("q")) { const k = `%${qs.get("q")}%`; where.push("(COALESCE(from_val,'') LIKE ? OR COALESCE(to_val,'') LIKE ? OR COALESCE(reason,'') LIKE ? OR actor_name LIKE ?)"); args.push(k, k, k, k); }
    const w = where.length ? " WHERE " + where.join(" AND ") : "";
    const rows = await all(env, `SELECT * FROM audit${w} ORDER BY id DESC LIMIT 20000`, ...args);
    const cell = (v) => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const head = "时间,操作人,对象,对象ID,动作,原值,新值,备注";
    const lines = rows.map(r => [r.at, r.actor_name, r.entity, r.entity_id, r.action, r.from_val, r.to_val, r.reason].map(cell).join(","));
    const br = await brandOf(env);
    const base = `${br.name}-操作日志-${dayCN()}.csv`;
    return new Response("\ufeff" + [head, ...lines].join("\n"), { headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="audit-${dayCN()}.csv"; filename*=UTF-8''${encodeURIComponent(base)}` } });
  }

  /* 角色管理（内置 + 自定义，权限矩阵可改） */
  if (p === "/roles" && m === "GET") {
    const roles = await loadRoles(env);
    return json({ rows: Object.values(roles).filter(r => r.key !== "admin" && r.key !== "owner").map(r => ({ ...r, nperm: permCount(r), locked: PERM_LOCKED.includes(r.key) })),
      perm_def: PERM_DEF });
  }
  let rg = p.match(/^\/roles\/([a-z0-9]+)$/);
  if (rg && m === "GET") {
    const roles = await loadRoles(env);
    const r = roles[rg[1]];
    if (!r) return bad("角色不存在", 404);
    return json({ role: r, perms: r.perms, perm_def: PERM_DEF });
  }
  if (p === "/roles" && m === "POST") {
    if (!can(me, "role.manage")) return bad("当前角色没有「角色管理」权限", 403);
    const b = await body();
    const name = String(b.name || "").trim();
    if (!name) return bad("角色名称必填");
    if (name.length > 8) return bad("角色名称最多 8 个字");
    const roles = await loadRoles(env, true);
    if (Object.values(roles).some(r => r.name === name)) return bad("同名角色已存在");
    // 角色 key：优先用拼音/英文，没给就随机
    let key = String(b.key || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!key) key = "r" + Date.now().toString(36);
    if (roles[key]) key = key + Math.floor(Math.random() * 90 + 10);
    if (BUILTIN_ROLES.includes(key)) key = "r" + key;
    const base = b.from && roles[b.from] ? roles[b.from].perms : DEFAULT_PERMS.sales;
    const src = Array.isArray(b.perms) ? Object.fromEntries(PERM_KEYS.map(k => [k, b.perms.includes(k) ? 1 : 0])) : b.perms;
    const next = normPerms(src, base);
    // 新建角色时也不能授予自己没有的权限（否则可造一个全权限角色再把自己改过去）
    for (const k of PERM_KEYS) {
      if (next[k] && !can(me, k)) return bad(`不能授予自己没有的权限：${PERM_DEF.find(d => d.k === k)?.n || k}`, 403);
    }
    const tpl = ROLE_TEMPLATES.includes(String(b.template || "")) ? String(b.template) : null;
    const wfr = STAGE_ROLE_KEYS.includes(String(b.workflow_role || "")) ? String(b.workflow_role) : null;
    roles[key] = { key, name, builtin: 0, perms: next, ...(tpl ? { template: tpl } : {}), ...(wfr ? { workflow_role: wfr } : {}) };
    await saveRoles(env, roles);
    await audit(env, me, "role", 0, "create", "", name, "");
    return json({ ok: true, key });
  }
  let rm = p.match(/^\/roles\/([a-z0-9]+)$/);
  if (rm && (m === "PATCH" || m === "DELETE")) {
    if (!can(me, "role.manage")) return bad("当前角色没有「角色管理」权限", 403);
    const key = rm[1];
    const roles = await loadRoles(env, true);
    if (!roles[key]) return bad("角色不存在", 404);
    if (PERM_LOCKED.includes(key)) return bad("老板与系统管理员固定全部权限，不能改", 403);
    if (m === "PATCH") {
      const b = await body();
      if (b.name != null) {
        const name = String(b.name).trim();
        if (!name) return bad("角色名称不能为空");
        if (name.length > 8) return bad("角色名称最多 8 个字");
        if (Object.values(roles).some(r => r.key !== key && r.name === name)) return bad("同名角色已存在");
        roles[key].name = name;
      }
      if (!roles[key].builtin) {
        if (b.template !== undefined) { const t = String(b.template || ""); roles[key].template = ROLE_TEMPLATES.includes(t) ? t : null; }
        if (b.workflow_role !== undefined) { const w = String(b.workflow_role || ""); roles[key].workflow_role = STAGE_ROLE_KEYS.includes(w) ? w : null; }
      }
      if (b.perms) {
        // 前端传的是勾选的权限数组（[key,...]），也兼容 {key:1} 对象；数组按「勾了=1、没勾=0」处理
        const src = Array.isArray(b.perms) ? Object.fromEntries(PERM_KEYS.map(k => [k, b.perms.includes(k) ? 1 : 0])) : b.perms;
        const next = normPerms(src, roles[key].perms);
        // 自己没的权限不能给别人（防止店长给自己涨权限）
        for (const k of PERM_KEYS) {
          if (next[k] && !roles[key].perms[k] && !can(me, k)) return bad(`不能授予自己没有的权限：${PERM_DEF.find(d => d.k === k)?.n || k}`, 403);
        }
        roles[key].perms = next;
      }
      await saveRoles(env, roles);
      await audit(env, me, "role", 0, "edit", "", roles[key].name, "");
      return json({ ok: true, role: roles[key] });
    }
    if (BUILTIN_ROLES.includes(key)) return bad("内置角色不能删除，可以改它的权限", 403);
    const used = await one(env, "SELECT COUNT(*) n FROM users WHERE role=? OR (role='manager' AND username LIKE ?) OR id IN (SELECT user_id FROM user_roles WHERE role_key=?)", key, CUSTOM_PREFIX + key + "|%", key);
    if (used.n) return bad(`还有 ${used.n} 个账号在用这个角色，请先改掉他们的角色`, 400);
    const nm = roles[key].name;
    delete roles[key];
    await saveRoles(env, roles);
    await audit(env, me, "role", 0, "delete", nm, "", "删除角色");
    return json({ ok: true });
  }

  /* 用户管理 */
  if (p === "/users" && m === "GET") {
    const rows = await all(env, `SELECT u.id,u.username,u.name,u.role,u.active,u.must_change,u.last_login,u.created_at,
      (SELECT COUNT(*) FROM customers c WHERE c.owner_id=u.id AND c.deleted_at IS NULL) cust_n
      FROM users u WHERE u.username<>'admin' AND u.pass_hash IS NOT NULL AND u.deleted_at IS NULL ORDER BY u.id`);
    const full = can(me, "user.manage");
    return json({ rows: rows.map(r => {
      const a = parseAlias(r.username);
      const k = roleOf(r);
      if (!full) return { id: r.id, name: r.name, role: k, active: r.active };   // 普通角色只给挑人用的字段
      return { ...r, username: a ? a.login : r.username, db_username: r.username,
        role: k, role_key: k, alias: !!a };
    }) });
  }
  if (p === "/users" && m === "POST") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const b = await body();
    if (!b.username || !b.name || !b.password) return bad("用户名/姓名/密码必填");
    if (!/^[a-z0-9_.-]{3,20}$/i.test(String(b.username).trim())) return bad("账号 3-20 位字母/数字");
    b.role = b.role || "sales";
    const roles = await loadRoles(env);
    if (!roles[b.role]) return bad("角色不合法");
    if (String(b.password).length < 6) return bad("密码至少 6 位");
    // 不能建系统管理员；也不能建权限不低于自己的角色（防止店长等提权成老板）
    if (b.role === "admin") return bad("系统管理员账号只能由运维创建", 403);
    if (rankOf(roles, b.role) >= meRank(me)) return bad("不能创建权限不低于自己的账号", 403);
    // 自定义角色直接落真实 role key（users.role 已无 CHECK 约束），账号名原样保存
    const dbRole = b.role;
    const dbName = String(b.username).trim();
    const salt = newSalt();
    // 先查重，给出明确提示；再用唯一约束兜底并发
    if (await one(env, "SELECT 1 FROM users WHERE username=?", dbName)) return bad("该登录账号已存在");
    let newId = 0;
    try {
      const r = await run(env, "INSERT INTO users(username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,0,1,?)",
        dbName, String(b.name).trim(), dbRole, await hashPw(b.password, salt), salt, nowCN());
      newId = Number(r?.meta?.last_row_id || 0);
    } catch (e) {
      if (/UNIQUE|constraint/i.test(e.message || "")) return bad("该登录账号已存在");
      throw e;
    }
    await audit(env, me, "user", newId, "create", "", dbName, "");
    // 人事 1:1：建账号同时补员工档案 + 主角色进 user_roles
    try {
      const mx = await one(env, "SELECT COALESCE(MAX(CAST(substr(employee_no,2) AS INTEGER)),0) m FROM employees WHERE employee_no LIKE 'E%'");
      let n = (Number(mx?.m) || 0) + 1; let empNo = "E" + String(n).padStart(4, "0");
      while (await one(env, "SELECT 1 x FROM employees WHERE employee_no=?", empNo)) { n++; empNo = "E" + String(n).padStart(4, "0"); }
      const posName = (roles[b.role] && roles[b.role].name) || b.role;
      await run(env, "INSERT OR IGNORE INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        empNo, String(b.name).trim(), newId, posName, "active", nowCN(), nowCN());
    } catch { }
    try { await run(env, "INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)", newId, dbRole); } catch { }
    return json({ ok: true, id: newId });
  }
  let upw = p.match(/^\/users\/(\d+)\/password$/);
  if (upw && m === "POST") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const id = Number(upw[1]);
    const u = await one(env, "SELECT id,username,name,role,active FROM users WHERE id=?", id);
    if (!u) return bad("账号不存在", 404);
    if (id === me.id) return bad("请用「改我的密码」修改自己的密码");
    if (u.username === "admin") return bad("系统管理员账号只能在数据库里维护", 403);
    if (!((await userRank(env, id, u.role)) < meRank(me))) return bad("不能重置权限不低于自己的账号密码", 403);
    const b = await body();
    const npw = String(b.password || "");
    if (npw.length < 6) return bad("密码至少 6 位");
    const salt = newSalt();
    await run(env, "UPDATE users SET salt=?,pass_hash=?,must_change=0 WHERE id=?", salt, await hashPw(npw, salt), id);
    await run(env, "DELETE FROM sessions WHERE user_id=?", id);
    await audit(env, me, "user", id, "reset_pw", u.name, "", "重置密码");
    return json({ ok: true });
  }
  let um = p.match(/^\/users\/(\d+)$/);
  if (um && (m === "PATCH" || m === "DELETE")) {
    const id = Number(um[1]);
    const u = await one(env, "SELECT id,username,name,role,active FROM users WHERE id=?", id);
    if (!u) return bad("账号不存在", 404);
    if (id === me.id) return bad("不能改自己，请用「改我的密码」");
    if (u.username === "admin") return bad("系统管理员账号只能在数据库里维护", 403);
    if (!((await userRank(env, id, u.role)) < meRank(me))) return bad("不能修改权限不低于自己的账号", 403);

    if (m === "PATCH") {
      if (!can(me, "user.manage")) return bad("无权修改该账号", 403);
      const b = await body();
      let moved = 0;
      if (b.owner_id != null && Number(b.owner_id) !== id) {
        const rcv = Number(b.owner_id) || 0;
        if (rcv) {
          const to = await one(env, "SELECT id,name FROM users WHERE id=? AND active=1", rcv);
          if (!to || !(await isActiveEmployee(env, rcv))) return bad("接收人不存在或已停用（须为在职员工）");
          moved = (await one(env, "SELECT COUNT(*) n FROM customers WHERE owner_id=? AND deleted_at IS NULL", id)).n;
          if (moved) await run(env, "UPDATE customers SET owner_id=?,updated_at=? WHERE owner_id=? AND deleted_at IS NULL", rcv, nowCN(), id);
          await audit(env, me, "customer", 0, "assign", u.name, to.name, `交接 ${moved} 户`);
        }
      }
      const sets = [], args = [];
      let newRoles = null;
      if (b.name != null && String(b.name).trim()) { sets.push("name=?"); args.push(String(b.name).trim()); }
      if (Array.isArray(b.roles)) {
        const roles = await loadRoles(env);
        const keys = [...new Set(b.roles.map(x => String(x)).filter(k => roles[k]))];
        for (const k of keys) {
          if (k === "admin" && !isSysAdmin(me)) return bad("系统管理员只能由运维授予", 403);
          if (!isSysAdmin(me) && rankOf(roles, k) >= meRank(me)) return bad("不能授予权限不低于自己的角色", 403);
        }
        newRoles = keys;
      } else if (b.role && b.role !== roleOf(u)) {
        const roles = await loadRoles(env);
        if (!roles[b.role]) return bad("角色不合法");
        if (b.role === "admin") return bad("系统管理员只能由运维授予", 403);
        // 不能把人改成权限不低于自己的角色（防止提权）
        if (rankOf(roles, b.role) >= meRank(me)) return bad("不能把账号改成权限不低于自己的角色", 403);
        sets.push("role=?"); args.push(b.role);
        newRoles = [b.role];
        // 老方案账号名带 r:<role>| 前缀，改角色时顺手还原成纯账号名
        const cur = parseAlias(u.username);
        if (cur) { sets.push("username=?"); args.push(cur.login); }
      }
      if (b.active != null && Number(b.active) !== Number(u.active)) {
        if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
        sets.push("active=?"); args.push(Number(b.active) ? 1 : 0);
      }
      if (b.password) {
        if (String(b.password).length < 6) return bad("密码至少 6 位");
        const salt = newSalt();
        sets.push("salt=?", "pass_hash=?", "must_change=0");
        args.push(salt, await hashPw(String(b.password), salt));
      }
      if (!sets.length && !moved && !newRoles) return bad("没有要修改的内容");
      if (sets.length) {
        args.push(id);
        await run(env, `UPDATE users SET ${sets.join(",")} WHERE id=?`, ...args);
        if (b.active != null && !Number(b.active)) await run(env, "DELETE FROM sessions WHERE user_id=?", id);
        if (b.password) await run(env, "DELETE FROM sessions WHERE user_id=?", id);
      }
      if (newRoles) {
        await run(env, "DELETE FROM user_roles WHERE user_id=?", id);
        for (const k of newRoles) await run(env, "INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)", id, k);
        if (Array.isArray(b.roles)) await run(env, "UPDATE users SET role=? WHERE id=?", newRoles[0] || "", id);
      }
      // 人事档案同步：姓名 / 停用→leave / 启用→active
      try {
        if (b.name != null && String(b.name).trim()) await run(env, "UPDATE employees SET name=?, updated_at=? WHERE user_id=?", String(b.name).trim(), nowCN(), id);
        if (b.active != null && Number(b.active) !== Number(u.active)) {
          const st = Number(b.active) ? "active" : "leave";
          await run(env, "UPDATE employees SET status=?, updated_at=? WHERE user_id=? AND status<>'resigned'", st, nowCN(), id);
        }
      } catch { }
      if (moved) await audit(env, me, "user", id, "handover", u.name, `转出 ${moved} 户`, "账号交接");
      if (sets.length) await audit(env, me, "user", id, "edit", u.role + "/" + u.name,
        [b.name, b.role, b.active == null ? "" : (Number(b.active) ? "启用" : "停用"), b.password ? "重置密码" : ""].filter(Boolean).join("/"), "");
      return json({ ok: true, moved });
    }

    // 归档/离职（不再物理删除账号）：名下有客户的先转给操作人；保留账号与历史，仅停用
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const b = await body().catch(() => ({}));
    const rcv = Number((b && b.owner_id) || 0);
    let to = { id: me.id, name: me.name };
    if (rcv && rcv !== id) {
      const r2 = await one(env, "SELECT id,name FROM users WHERE id=? AND active=1", rcv);
      if (!r2 || !(await isActiveEmployee(env, rcv))) return bad("接收人不存在或已停用（须为在职员工）");
      to = r2;
    }
    const cnt = (await one(env, "SELECT COUNT(*) n FROM customers WHERE owner_id=? AND deleted_at IS NULL", id)).n;
    await run(env, "UPDATE customers SET owner_id=?,updated_at=? WHERE owner_id=? AND deleted_at IS NULL", to.id, nowCN(), id);
    await run(env, "UPDATE users SET active=0, deleted_at=? WHERE id=?", nowCN(), id);
    await run(env, "DELETE FROM sessions WHERE user_id=?", id);
    try { await run(env, "UPDATE employees SET status='resigned', leave_date=COALESCE(leave_date,?), updated_at=? WHERE user_id=?", nowCN().slice(0, 10), nowCN(), id); } catch { }
    await audit(env, me, "user", id, "archive", u.username + "/" + u.name,
      cnt ? `名下 ${cnt} 户转给 ${to.name}` : "", "离职归档（保留账号与历史）");
    return json({ ok: true, moved: cnt, to: to.name });
  }

  /* 上传 / 读文件：R2 未启用时落 D1 photos 表（base64），前端接口不变 */
  if (p === "/upload" && m === "POST") {
    let b64 = "", mime = "image/jpeg", cid = null, name = "";
    const ct = (req.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/json")) {
      const b = await body();
      const raw = String(b.data || "");
      const mm = raw.match(/^data:([\w/+.-]+);base64,(.*)$/s);
      if (mm) { mime = mm[1]; b64 = mm[2]; } else b64 = raw;
      if (b.cid) cid = Number(b.cid) || null;
      name = String(b.name || "").trim().slice(0, 200);
    } else {
      const form = await req.formData();
      const f = form.get("file");
      if (!f || !f.size) return bad("没有文件");
      mime = f.type || "application/octet-stream";
      name = String(f.name || "").trim().slice(0, 200);
      const buf = new Uint8Array(await f.arrayBuffer());
      let str = "";
      for (let i = 0; i < buf.length; i += 0x8000) str += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      b64 = btoa(str);
    }
    if (!b64) return bad("没有文件");
    // 放行图片 / PDF / DWG / DXF；octet-stream 仅在文件名以 .dwg/.dxf 结尾时放行
    const isDwgName = (n) => /\.(dwg|dxf)$/i.test(n || "");
    const allowed = /^image\//.test(mime) || mime === "application/pdf" ||
      ["image/vnd.dwg", "application/dwg", "application/x-dwg", "application/dxf"].includes(mime) ||
      ((mime === "application/octet-stream" || !mime) && isDwgName(name));
    if (!allowed) return bad("不支持的文件类型");
    b64 = b64.replace(/\s+/g, "");
    const size = Math.floor(b64.length * 3 / 4);
    if (size > 12 * 1024 * 1024) return bad("文件太大（" + Math.round(size / 1024) + "KB），请控制在 12MB 以内", 413);
    const ext = (name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || mime.split("/")[1] || "bin")
      .toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "bin";
    const key = `p/${dayCN()}/${crypto.randomUUID()}.${ext}`;
    if (env.BUCKET) {
      await env.BUCKET.put(key, b64ToBuf(b64), { httpMetadata: { contentType: mime }, customMetadata: { name } });
    } else {
      try {
        await run(env, "INSERT INTO photos(key,cid,mime,b64,size,by_id,created_at,name) VALUES(?,?,?,?,?,?,?,?)",
          key, cid, mime, b64, size, me?.id || null, nowCN(), name || null);
      } catch (e) {
        // 兼容尚未执行 019 迁移（photos 无 name 列）的库
        await run(env, "INSERT INTO photos(key,cid,mime,b64,size,by_id,created_at) VALUES(?,?,?,?,?,?,?)",
          key, cid, mime, b64, size, me?.id || null, nowCN());
      }
    }
    return json({ ok: true, key, size, mime, name, url: "/api/file?key=" + encodeURIComponent(key) });
  }
  if (p === "/file" && m === "GET") {
    const key = url.searchParams.get("key");
    if (!key) return bad("缺少 key");
    const metaOnly = url.searchParams.get("meta") === "1";
    const isDwg = (mime, name) => /dwg|dxf/i.test(mime || "") || /\.(dwg|dxf)$/i.test(name || "");
    // 非 ASCII 文件名用 filename*（RFC 5987），同时给 ASCII 回退
    const fileHeaders = (mime, name) => {
      const n = String(name || "").replace(/[\r\n]/g, "").trim() || key.split("/").pop() || "file";
      const ascii = n.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "") || "file";
      const encoded = encodeURIComponent(n).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
      const type = isDwg(mime, name) ? "attachment" : "inline";
      return {
        "content-type": mime || "application/octet-stream",
        "cache-control": "private,max-age=86400",
        "content-disposition": `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
        "x-content-type-options": "nosniff",
      };
    };
    if (env.BUCKET) {
      const obj = await env.BUCKET.get(key);
      if (!obj) return bad("文件不存在", 404);
      const mime = obj.httpMetadata?.contentType || "application/octet-stream";
      const name = obj.customMetadata?.name || "";
      if (metaOnly) return json({ ok: true, key, mime, name, size: obj.size });
      return new Response(obj.body, { headers: fileHeaders(mime, name) });
    }
    let row;
    try { row = await one(env, "SELECT mime,b64,size,name FROM photos WHERE key=?", key); }
    catch (e) { row = await one(env, "SELECT mime,b64,size FROM photos WHERE key=?", key); }
    if (!row) return bad("文件不存在", 404);
    const mime = row.mime || "image/jpeg", name = row.name || "";
    if (metaOnly) return json({ ok: true, key, mime, name, size: row.size || 0 });
    return new Response(b64ToBuf(row.b64), { headers: fileHeaders(mime, name) });
  }

  /* 导出 Excel 可打开的 CSV（UTF-8 BOM + CRLF） */
  if (p === "/export" && m === "GET") {
    const t = url.searchParams.get("t") || "customers";
    const sc = scope(me);
    const cell = (v) => { const x = v == null ? "" : String(v); return /[",\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
    let rows = [], cols = [], label = t;
    if (t === "customers") {
      label = "客户清单";
      rows = (await all(env, `SELECT c.*, u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE 1=1${sc.sql} AND c.deleted_at IS NULL ORDER BY c.id`, ...sc.args)).map(r => maskCustomer(me, r));
      cols = [["编号", "code"], ["客户", "name"], ["手机", "phone"], ["微信", "wechat"], ["小区", "community"], ["户型", "house_type"],
        ["面积", "area"], ["风格", "style"], ["阶段", "stage"], ["池子", "pool"], ["渠道", "channel"], ["负责人", "owner_name"],
        ["报价合计", r => r.quote_amount == null ? "" : r.quote_amount], ["成交额", r => r.deal_amount == null ? "" : r.deal_amount],
        ["已收款", r => r.paid_amount == null ? "" : r.paid_amount],
        ["未收款", r => (r.deal_amount == null || r.paid_amount == null) ? "" : Math.max(0, Number(r.deal_amount || 0) - Number(r.paid_amount || 0))],
        ["最高进度", r => r.max_rank || 0], ["建档时间", "created_at"], ["最后跟进", r => r.last_follow_at || ""],
        ["备注", r => r.note || ""], ["无效原因", r => r.invalid_reason || ""]];
    } else if (t === "followups") {
      label = "跟进记录";
      rows = await all(env, `SELECT f.*, c.name cname, c.code ccode, u.name uname FROM followups f JOIN customers c ON c.id=f.customer_id LEFT JOIN users u ON u.id=f.user_id WHERE 1=1${sc.sql.replace("owner_id", "c.owner_id")} AND c.deleted_at IS NULL ORDER BY f.at DESC`, ...sc.args);
      cols = [["时间", "at"], ["客户编号", "ccode"], ["客户", "cname"], ["方式", "method"], ["内容", "content"],
        ["下一步", "next_action"], ["有效", r => (r.effective ? "是" : "否")], ["记录人", "uname"]];
    } else if (t === "payments") {
      label = "收款记录";
      rows = await all(env, `SELECT p.*, c.name cname, c.code ccode FROM payments p JOIN customers c ON c.id=p.customer_id WHERE 1=1${sc.sql.replace("owner_id", "c.owner_id")} AND c.deleted_at IS NULL ORDER BY p.pay_date DESC, p.id DESC`, ...sc.args);
      cols = [["日期", "pay_date"], ["客户编号", "ccode"], ["客户", "cname"], ["类型", "kind"], ["方式", "method"],
        ["金额", r => r.amount || 0], ["备注", r => r.note || ""]];
    } else if (t === "deliveries") {
      label = "交付进场";
      rows = await all(env, `SELECT d.*, c.name cname, c.code ccode FROM deliveries d JOIN customers c ON c.id=d.customer_id WHERE 1=1${sc.sql.replace("owner_id", "c.owner_id")} AND c.deleted_at IS NULL ORDER BY d.at DESC, d.id DESC`, ...sc.args);
      cols = [["进场时间", "at"], ["客户编号", "ccode"], ["客户", "cname"], ["第几次", "times"], ["类型", "kind"],
        ["说明", r => r.note || ""], ["有照片", r => (r.photo_key ? "是" : "否")], ["验收人", r => r.checker || ""]];
    } else return bad("不支持的导出类型");
    const csv = "\ufeff" + [cols.map(c => cell(c[0])).join(",")]
      .concat(rows.map(r => cols.map(c => cell(typeof c[1] === "function" ? c[1](r) : r[c[1]])).join(","))).join("\r\n");
    await audit(env, me, "export", rows.length, "export", "", label, "导出 " + rows.length + " 行");
    const br = await brandOf(env);
    const fn = `crm-${t}-${dayCN()}.csv`, base = `${br.name}-${label}-${dayCN()}.csv`;
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${fn}"; filename*=UTF-8''${encodeURIComponent(base)}`, "cache-control": "no-store" } });
  }

  /* 备份：定时快照 + 手动下载 */
  if (p === "/backups" && m === "GET") {
    if (!isSysAdmin(me)) return bad("只有系统管理员能操作备份", 403);
    const rows = await all(env, "SELECT at,kind,bytes,raw,enc FROM backups ORDER BY at DESC LIMIT 20");
    return json({ rows });
  }
  if (p === "/backups" && m === "POST") {
    if (!isSysAdmin(me)) return bad("只有系统管理员能操作备份", 403);
    const r = await makeBackup(env, "manual");
    return json({ ok: true, ...r });
  }
  if (p === "/backups/restore" && m === "POST") {
    // 数据恢复（规划 18 / 25）：仅系统管理员；用库内快照整体覆盖业务表（photos 只备份元数据，恢复时跳过，避免把图片字节清掉）
    if (!isSysAdmin(me)) return bad("只有系统管理员能恢复数据", 403);
    const b = await body().catch(() => ({}));
    if (String(b.confirm || "") !== "RESTORE") return bad("请传 confirm=\"RESTORE\" 确认覆盖当前数据", 400);
    const at = String(b.at || "");
    const row = at ? await one(env, "SELECT * FROM backups WHERE at=?", at) : await one(env, "SELECT * FROM backups ORDER BY at DESC LIMIT 1");
    if (!row) return bad("找不到这份备份", 404);
    let dump = row.json;
    if (row.enc === "gzip") {
      const ds = new DecompressionStream("gzip");
      dump = await new Response(new Blob([b64ToBuf(row.json)]).stream().pipeThrough(ds)).text();
    }
    let data; try { data = JSON.parse(dump); } catch { return bad("备份内容无法解析", 500); }
    if (!data || data.app !== "keflow" || !data.tables) return bad("不是 keflow 的备份文件", 400);
    await makeBackup(env, "auto");                       // 恢复前先留一份当前状态，便于反悔
    const report = {};
    for (const [t, rows] of Object.entries(data.tables)) {
      if (t === "photos" || t === "sessions" || t === "backups") continue;
      if (!await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(t).first()) { report[t] = "skipped(no table)"; continue; }
      if (!Array.isArray(rows)) { report[t] = "skipped(bad)"; continue; }
      const cols = (await env.DB.prepare(`PRAGMA table_info(${t})`).all()).results || [];
      const names = new Set(cols.map(c => c.name));
      const keys = rows.length ? Object.keys(rows[0]).filter(k => names.has(k)) : [];
      const stmts = [env.DB.prepare(`DELETE FROM ${t}`)];
      for (const r of rows.slice(0, 20000)) {
        if (!keys.length) break;
        stmts.push(env.DB.prepare(`INSERT INTO ${t} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).bind(...keys.map(k => r[k] ?? null)));
        if (stmts.length >= 400) { await env.DB.batch(stmts.splice(0, stmts.length)); }   // 分批，避免单批过大
      }
      if (stmts.length) await env.DB.batch(stmts);
      report[t] = rows.length;
    }
    await audit(env, me, "system", 0, "restore", row.at, nowCN(), "从库内快照恢复 " + Object.keys(report).length + " 张表");
    return json({ ok: true, restored_at: row.at, tables: report });
  }
  if (p === "/backups/latest" && m === "GET") {
    if (!isSysAdmin(me)) return bad("只有系统管理员能操作备份", 403);
    const at = url.searchParams.get("at");
    const row = at ? await one(env, "SELECT * FROM backups WHERE at=?", at) : await one(env, "SELECT * FROM backups ORDER BY at DESC LIMIT 1");
    if (!row) return bad("还没有备份", 404);
    let out = row.json;
    if (row.enc === "gzip") {
      const ds = new DecompressionStream("gzip");
      out = await new Response(new Blob([b64ToBuf(row.json)]).stream().pipeThrough(ds)).text();
    }
    return new Response(out, { headers: { "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${row.at.replace(/[^0-9]/g, "").slice(0, 12)}-backup.json"; filename*=UTF-8''${encodeURIComponent(`${(await brandOf(env)).name}-备份-${row.at.slice(0, 10)}.json`)}`, "cache-control": "no-store" } });
  }

  /* ---------------- 回收站（删除的客户先放这里，30 天内可恢复） ---------------- */
  const canTrash = can(me, "cust.del") || can(me, "cust.edit") || can(me, "user.manage");
  if (p === "/trash" && m === "GET") {
    if (!canTrash) return bad("当前角色没有「回收站」权限", 403);
    const rows = await all(env, `SELECT c.id,c.code,c.name,c.phone,c.community,c.stage,c.pool,
        c.quote_amount,c.deal_amount,c.deleted_at,c.del_reason,c.del_batch,u.name del_by,
        CAST(julianday(?) - julianday(substr(c.deleted_at,1,19)) AS INTEGER) gone_days
      FROM customers c LEFT JOIN users u ON u.id=c.deleted_by
      WHERE c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC LIMIT 500`, nowCN().slice(0, 19));
    const list = rows.map(r => ({ ...r, days_left: Math.max(0, TRASH_DAYS - (Number(r.gone_days) || 0)) }));
    const bm = {};
    for (const r of list) if (r.del_batch) {
      bm[r.del_batch] = bm[r.del_batch] || { batch: r.del_batch, n: 0, at: r.deleted_at, by: r.del_by };
      bm[r.del_batch].n++;
    }
    const live = {
      customers: (await one(env, "SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL")).n,
      followups: (await one(env, "SELECT COUNT(*) n FROM followups f JOIN customers c ON c.id=f.customer_id WHERE c.deleted_at IS NULL")).n,
      payments: (await one(env, "SELECT COUNT(*) n FROM payments p JOIN customers c ON c.id=p.customer_id WHERE c.deleted_at IS NULL")).n,
      quotes: (await one(env, "SELECT COUNT(*) n FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE c.deleted_at IS NULL")).n,
      deliveries: (await one(env, "SELECT COUNT(*) n FROM deliveries d JOIN customers c ON c.id=d.customer_id WHERE c.deleted_at IS NULL")).n
    };
    return json({ rows: list, total: list.length, days: TRASH_DAYS, batches: Object.values(bm), live });
  }
  if (p === "/trash/restore-batch" && m === "POST") {
    if (!canTrash) return bad("当前角色没有「回收站」权限", 403);
    const b = await body();
    const batch = String(b.batch || "");
    if (!batch) return bad("缺少批次号");
    const n = (await one(env, "SELECT COUNT(*) n FROM customers WHERE del_batch=? AND deleted_at IS NOT NULL", batch)).n;
    await run(env, "UPDATE customers SET deleted_at=NULL,deleted_by=NULL,del_reason='',del_batch=NULL WHERE del_batch=? AND deleted_at IS NOT NULL", batch);
    await audit(env, me, "customer", 0, "restore", batch, `恢复 ${n} 户`, "整批恢复");
    return json({ ok: true, n });
  }
  if (p === "/trash/purge" && m === "POST") {
    if (!can(me, "cust.del") && !can(me, "user.manage")) return bad("当前角色没有「彻底删除」权限", 403);
    const b = await body();
    const batch = String(b.batch || "");
    const ids = batch
      ? (await all(env, "SELECT id FROM customers WHERE del_batch=? AND deleted_at IS NOT NULL", batch)).map(r => r.id)
      : (await all(env, "SELECT id FROM customers WHERE deleted_at IS NOT NULL")).map(r => r.id);
    await purgeCustomerIds(env, ids);
    await audit(env, me, "customer", 0, "purge", batch || "全部", `彻底删除 ${ids.length} 户`, "");
    return json({ ok: true, n: ids.length });
  }
  let tm = p.match(/^\/trash\/(\d+)(\/restore)?$/);
  if (tm) {
    if (!canTrash) return bad("当前角色没有「回收站」权限", 403);
    const id = Number(tm[1]);
    const c = await one(env, "SELECT id,name FROM customers WHERE id=? AND deleted_at IS NOT NULL", id);
    if (!c) return bad("回收站里没有这条客户", 404);
    if (tm[2]) {
      await run(env, "UPDATE customers SET deleted_at=NULL,deleted_by=NULL,del_reason='',del_batch=NULL WHERE id=?", id);
      await audit(env, me, "customer", id, "restore", c.name, "", "从回收站恢复");
      return json({ ok: true });
    }
    if (m !== "DELETE") return bad("接口不存在", 404);
    if (!can(me, "cust.del") && !can(me, "user.manage")) return bad("当前角色没有「彻底删除」权限", 403);
    await purgeCustomerIds(env, [id]);
    await audit(env, me, "customer", id, "purge", c.name, "", "彻底删除");
    return json({ ok: true });
  }

  /* 交店前清空：账号与设置保留，业务数据整批进回收站 */
  if (p === "/wipe" && m === "POST") {
    if (!isSysAdmin(me)) return bad("只有系统管理员能清空数据", 403);
    const b = await body();
    if (String(b.confirm || "").trim() !== "清空") return bad("请按提示输入「清空」两个字");
    const u = await one(env, "SELECT pass_hash,salt FROM users WHERE id=?", me.id);
    if (!u || (await hashPw(String(b.password || ""), u.salt)) !== u.pass_hash) return bad("登录密码不对");
    const n = (await one(env, "SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL")).n;
    const nf = (await one(env, "SELECT COUNT(*) n FROM followups")).n;
    const batch = "W" + Date.now().toString(36).toUpperCase();
    await run(env, "UPDATE customers SET deleted_at=?,deleted_by=?,del_reason=?,del_batch=? WHERE deleted_at IS NULL",
      nowCN(), me.id, "交店前整批清空", batch);
    await run(env, "DELETE FROM backups");
    await run(env, "DELETE FROM audit");
    await run(env, "DELETE FROM sessions WHERE user_id<>?", me.id);
    await audit(env, me, "settings", 0, "wipe", "", `${n} 户`, `清空全部业务数据（含 ${nf} 条跟进），可在回收站整批恢复`);
    return json({ ok: true, n, nf, batch });
  }

  return bad("接口不存在: " + p, 404);
}
