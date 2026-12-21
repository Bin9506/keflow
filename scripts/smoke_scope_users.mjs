// 数据范围「指定人员」（规划 17.3）+ 金额字段权限覆盖到报价 / 财务 / 统计
// 流程：临时 seed → 起 server.js → HTTP：老板给销售甲设置「指定人员=销售乙」→ 甲能看到乙的客户、看不到丙的；
//       改回「仅本人」后立即失效；非法 id 400；未登录 401；无 cust.see_amount 的账号金额字段为 null / CSV 留空
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18799, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-scope-users-"));
const DB = path.join(tmp, "crm.db");
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
{
  const db = new DatabaseSync(DB);
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role, department) => {
    const s = crypto.randomBytes(16);
    db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync("123456", s, 100000, 32, "sha256")), b64(s));
    db.prepare("INSERT INTO employees(employee_no,name,user_id,department,position,status,created_at,updated_at) VALUES(?,?,?,?,?,'active',datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, department, role);
    db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role);
  };
  // 90 销售甲：被设置范围的人（带财务查看权限，便于验证应收）；91 销售乙：被指定的人；92 销售丙：无关的人；93 无金额权限的核对账号
  add(90, "scope_a", "销售甲", "sales_scope", "销售部");
  add(91, "scope_b", "销售乙", "sales", "销售部");
  add(92, "scope_c", "销售丙", "sales", "销售部");
  add(93, "scope_noamt", "无金额账号", "noamt", "财务部");
  const SALES = { "cust.view_all": 0, "cust.create": 1, "cust.edit": 1, "cust.phone": 1, "cust.see_phone": 1, "cust.see_address": 1, "cust.see_amount": 1,
    "deal.quote": 1, "deal.pay": 1, "cust.claim": 1, "stats.view": 1, "project.create": 1, "project.edit": 1, "issue.handle": 1 };
  const raw = [
    { key: "sales_scope", name: "销售（可看财务）", perms: { ...SALES, "finance.view": 1 } },
    { key: "noamt", name: "财务核对（无金额）", perms: { ...SALES, "cust.see_amount": 0, "finance.view": 1 } },
  ];
  db.prepare("INSERT OR REPLACE INTO settings(k,v) VALUES('roles',?)").run(JSON.stringify(raw));
  db.close();
}

const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
let srvErr = ""; srv.stderr.on("data", (d) => srvErr += d);
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未就绪", srvErr); process.exit(1); }
let cookie = "";
const call = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, p) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: p }))[0] === 200; };
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
const names = (j) => (j?.rows || []).map(r => r.name);
const empOf = async (uid) => { const [, j] = await call("GET", "/api/employees"); return (j?.rows || []).find(e => e.user_id === uid); };
let s, j;

// ---- 老板造数据：甲 / 乙 / 丙 各一户客户，乙、丙各有合同、报价单、交付项目 ----
check("老板登录", await loginAs("laoban", pw("laoban")));
[s, j] = await call("POST", "/api/customers", { name: "指定客户甲", phone: "13800000090", address: "测试市范围路 1 号", owner_id: 90 }); const cA = j?.id;
check("建客户甲（负责人=销售甲）", s === 200 && cA, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/customers", { name: "指定客户乙", phone: "13800000091", address: "测试市范围路 2 号", owner_id: 91 }); const cB = j?.id;
check("建客户乙（负责人=销售乙）", s === 200 && cB, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/customers", { name: "指定客户丙", phone: "13800000092", address: "测试市范围路 3 号", owner_id: 92 }); const cC = j?.id;
check("建客户丙（负责人=销售丙）", s === 200 && cC, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/contracts", { customer_id: cB, amount: 30000, sign_date: "2026-12-10", status: "active" }); const ctB = j?.id;
check("乙的客户登记合同", s === 200 && ctB, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/contracts", { customer_id: cC, amount: 40000, sign_date: "2026-12-10", status: "active" }); const ctC = j?.id;
check("丙的客户登记合同", s === 200 && ctC, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/quote-sheets", { customer_id: cB, items: [{ space: "客厅", name: "沙发", qty: 2, unit_price: 1500 }] }); const qsB = j?.id;
check("乙的客户建报价单 V1", s === 200 && qsB, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/quote-sheets", { customer_id: cB, items: [{ space: "客厅", name: "沙发", qty: 2, unit_price: 1600 }] }); const qsB2 = j?.id;
check("乙的客户建报价单 V2（单价不同）", s === 200 && qsB2, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/quote-sheets", { customer_id: cC, items: [{ space: "卧室", name: "床", qty: 1, unit_price: 5000 }] }); const qsC = j?.id;
check("丙的客户建报价单", s === 200 && qsC, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${cB}/projects`, { name: "乙的交付", install_address: "测试市范围路 2 号", owner_id: 91 }); const pB = j?.id;
check("乙的客户建交付项目", s === 200 && pB, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${cC}/projects`, { name: "丙的交付", install_address: "测试市范围路 3 号", owner_id: 92 }); const pC = j?.id;
check("丙的客户建交付项目", s === 200 && pC, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/contract", { project_id: pB, contract_amount: 30000 });
check("乙的项目设置合同额", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/contract", { project_id: pC, contract_amount: 40000 });
check("丙的项目设置合同额", s === 200, `${s} ${j?.error || ""}`);
{ const db = new DatabaseSync(DB); db.prepare("UPDATE customers SET quote_amount=3000,deal_amount=30000,paid_amount=10000,budget=50000 WHERE id=?").run(cB); db.close(); }

// ---- 设置前：销售甲只能看自己 ----
check("销售甲登录（未设置范围）", await loginAs("scope_a", "123456"));
[s, j] = await call("GET", "/api/customers");
check("设置前：销售甲只看到自己的客户", s === 200 && names(j).length === 1 && names(j)[0] === "指定客户甲", `${s} ${names(j).join("/")}`);
[s, j] = await call("GET", "/api/me");
check("me 默认 data_scope=self、scope_user_ids 为空", j?.user?.data_scope === "self" && Array.isArray(j?.user?.scope_user_ids) && j.user.scope_user_ids.length === 0, JSON.stringify(j?.user?.data_scope));

// ---- 老板设置「指定人员」----
check("老板登录", await loginAs("laoban", pw("laoban")));
const empA = await empOf(90);
check("员工列表含销售甲，默认范围仅本人", !!empA && empA.data_scope === "self", JSON.stringify(empA && [empA.data_scope, empA.scope_user_ids]));
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "users", scope_user_ids: [91] });
check("老板把销售甲设为「指定人员=销售乙」", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
{ const r = await empOf(90); check("员工列表回显 users + [91]", r?.data_scope === "users" && JSON.stringify(r?.scope_user_ids) === "[91]", JSON.stringify(r && [r.data_scope, r.scope_user_ids])); }
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "users", scope_user_ids: [99999] });
check("不存在的用户 id → 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "users", scope_user_ids: [] });
check("指定人员为空数组 → 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "users", scope_user_ids: "91" });
check("指定人员不是数组 → 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "everyone" });
check("非法范围取值 → 400", s === 400, `${s} ${j?.error || ""}`);
{ const r = await empOf(90); check("非法请求没有改动范围", r?.data_scope === "users" && JSON.stringify(r?.scope_user_ids) === "[91]"); }
[s, j] = await call("POST", `/api/employees/${empA.id}/account`, { roles: ["sales_scope"], data_scope: "users", scope_user_ids: [91] });
check("账号接口同样可保存指定人员范围", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
{ const r = await fetch(B + `/api/employees/${empA.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ data_scope: "self" }) });
  check("未登录调用 → 401", r.status === 401, `${r.status}`); }
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "users", scope_user_ids: [91, 91] });
check("重复 id 去重后仍为 [91]", s === 200 && JSON.stringify((await empOf(90))?.scope_user_ids) === "[91]", `${s}`);

// ---- 销售甲：能看到乙的、看不到丙的 ----
check("销售甲重新登录", await loginAs("scope_a", "123456"));
[s, j] = await call("GET", "/api/me");
check("me.scope_user_ids=[91]、data_scope=users", JSON.stringify(j?.user?.scope_user_ids) === "[91]" && j?.user?.data_scope === "users", JSON.stringify(j?.user?.scope_user_ids));
check("me.scope_ids = 本人 + 乙，不含丙", [90, 91].every(x => (j?.user?.scope_ids || []).includes(x)) && !(j?.user?.scope_ids || []).includes(92), JSON.stringify(j?.user?.scope_ids));
[s, j] = await call("GET", "/api/customers");
check("客户列表：能看到乙的客户", s === 200 && names(j).includes("指定客户乙"), `${s} ${names(j).join("/")}`);
check("客户列表：看不到丙的客户", !names(j).includes("指定客户丙"), names(j).join("/"));
[s, j] = await call("GET", `/api/customers/${cB}`);
check("客户详情：乙的客户 200", s === 200 && j?.customer?.name === "指定客户乙", `${s}`);
[s, j] = await call("GET", `/api/customers/${cC}`);
check("客户详情：直接访问丙的客户 → 404", s === 404, `${s}`);
[s, j] = await call("GET", "/api/stats?range=all");
{ const owners = (j?.byOwner || []).map(r => r.name); check("统计：按负责人含销售乙、不含销售丙", s === 200 && owners.includes("销售乙") && !owners.includes("销售丙"), `${s} ${owners.join("/")}`); }
[s, j] = await call("GET", "/api/contracts");
check("合同列表：含乙的合同、不含丙的", s === 200 && (j?.rows || []).some(r => r.id === ctB) && !(j?.rows || []).some(r => r.id === ctC), `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", "/api/quote-sheets");
check("报价列表：含乙的报价单、不含丙的", s === 200 && (j?.rows || []).some(r => r.id === qsB) && !(j?.rows || []).some(r => r.id === qsC), `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", `/api/quote-sheets/${qsB}`);
check("报价详情：乙的 200", s === 200 && j?.id === qsB, `${s}`);
[s, j] = await call("GET", `/api/quote-sheets/${qsC}`);
check("报价详情：丙的 → 404", s === 404, `${s}`);
[s, j] = await call("GET", "/api/finance/receivables");
check("财务应收：含乙的项目、不含丙的", s === 200 && (j?.rows || []).some(r => r.project_id === pB) && !(j?.rows || []).some(r => r.project_id === pC), `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", "/api/projects?scope=mine");
check("交付项目「我的进行中」含乙的项目", s === 200 && (j?.rows || []).some(p => p.id === pB), `${s} ${(j?.rows || []).length}`);

// ---- 改回「仅本人」：重新登录后立即失效 ----
check("老板登录", await loginAs("laoban", pw("laoban")));
[s, j] = await call("PATCH", `/api/employees/${empA.id}`, { data_scope: "self" });
check("老板把销售甲改回「仅本人」", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
{ const r = await empOf(90); check("员工列表回显 self、指定人员清空", r?.data_scope === "self" && (r?.scope_user_ids || []).length === 0, JSON.stringify(r && [r.data_scope, r.scope_user_ids])); }
check("销售甲重新登录", await loginAs("scope_a", "123456"));
[s, j] = await call("GET", "/api/customers");
check("改回后：看不到乙的客户", s === 200 && !names(j).includes("指定客户乙"), `${s} ${names(j).join("/")}`);
[s, j] = await call("GET", `/api/customers/${cB}`);
check("改回后：乙的客户详情 → 404", s === 404, `${s}`);
[s, j] = await call("GET", "/api/contracts");
check("改回后：合同列表不含乙的", !(j?.rows || []).some(r => r.id === ctB), `${(j?.rows || []).length}`);
[s, j] = await call("GET", "/api/finance/receivables");
check("改回后：应收不含乙的项目", !(j?.rows || []).some(r => r.project_id === pB), `${(j?.rows || []).length}`);

// ---- 金额字段权限：无 cust.see_amount 的账号 ----
check("老板登录", await loginAs("laoban", pw("laoban")));
const empN = await empOf(93);
[s, j] = await call("POST", `/api/employees/${empN.id}/account`, { roles: ["noamt"], data_scope: "users", scope_user_ids: [91] });
check("老板给核对账号指定人员=销售乙", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
check("无金额权限账号登录", await loginAs("scope_noamt", "123456"));
[s, j] = await call("GET", "/api/customers");
{ const r = (j?.rows || []).find(x => x.id === cB); check("无 see_amount：客户列表金额字段为 null", s === 200 && r && r.quote_amount === null && r.deal_amount === null && r.paid_amount === null, JSON.stringify(r && [r.quote_amount, r.deal_amount, r.paid_amount])); }
[s, j] = await call("GET", "/api/quote-sheets");
{ const r = (j?.rows || []).find(x => x.id === qsB); check("无 see_amount：报价列表合计 / 优惠为 null", s === 200 && r && r.total_amount === null && r.discount === null, JSON.stringify(r && [r.total_amount, r.discount])); }
[s, j] = await call("GET", `/api/quote-sheets/${qsB}`);
check("无 see_amount：报价详情单价 / 小计 / 合计为 null", s === 200 && j?.total_amount === null && j?.items?.[0]?.unit_price === null && j?.items?.[0]?.subtotal === null && j?.items?.[0]?.discount === null, JSON.stringify(j && [j.total_amount, j.items && j.items[0]]));
[s, j] = await call("GET", `/api/quote-sheets/${qsB}/compare?to=${qsB2}`);
check("无 see_amount：版本对比里的单价为 null（数量仍可见）", s === 200 && j?.changed?.length === 1 && j.changed[0].a.unit_price === null && j.changed[0].b.unit_price === null && j.changed[0].a.qty === 2, JSON.stringify(j?.changed));
{ const r = await fetch(B + `/api/quote-sheets/${qsB}/export`, { headers: { cookie } }); s = r.status; j = await r.text(); }
{ const lines = String(j).split(/\r?\n/); const item = lines.find(l => l.startsWith("客厅,沙发")) || ""; const sum = lines.find(l => l.startsWith("合计")) || "";
  const c1 = item.split(","), c2 = sum.split(",");
  check("无 see_amount：CSV 单价 / 小计 / 优惠列留空，合计行金额留空", s === 200 && c1[10] === "" && c1[11] === "" && c1[12] === "" && c2[11] === "" && c2[12] === "" && !String(j).includes("3000") && !String(j).includes("1500"), `[${c1.slice(10, 13).join("|")}] [${c2.slice(11, 14).join("|")}]`); }
[s, j] = await call("GET", "/api/finance/receivables");
{ const r = (j?.rows || []).find(x => x.project_id === pB); check("无 see_amount：应收金额列与合计为 null", s === 200 && r && r.contract_amount === null && r.paid === null && r.unpaid === null && j?.totals?.unpaid === null, JSON.stringify(r && [r.contract_amount, r.paid, r.unpaid])); }
[s, j] = await call("GET", "/api/stats?range=all");
check("无 see_amount：统计金额指标为 null（计数仍在）", s === 200 && j?.amt?.deal === null && j?.amt?.quote === null && j?.cash?.net === null && j?.contracts?.deal === null && Array.isArray(j?.byOwner) && j.byOwner.every(r => r.deal === null), JSON.stringify(j?.amt));
// ---- 有权限的账号照常看到金额 ----
check("老板登录", await loginAs("laoban", pw("laoban")));
[s, j] = await call("GET", `/api/quote-sheets/${qsB}`);
check("老板：报价详情金额完整", s === 200 && j?.total_amount === 3000 && j?.items?.[0]?.unit_price === 1500 && j?.items?.[0]?.subtotal === 3000, JSON.stringify(j && [j.total_amount]));
[s, j] = await call("GET", "/api/finance/receivables");
{ const r = (j?.rows || []).find(x => x.project_id === pB); check("老板：应收金额完整", s === 200 && r && r.contract_amount === 30000 && r.unpaid === 30000, JSON.stringify(r && [r.contract_amount, r.unpaid])); }
[s, j] = await call("GET", "/api/stats?range=all");
check("老板：统计金额完整", s === 200 && j?.amt?.deal >= 30000 && j?.contracts?.deal >= 70000, JSON.stringify(j?.amt));

srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
