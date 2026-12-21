// 第三阶段补充：数据范围增加部门维度 + 客户金额字段权限
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18798, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-perms3-"));
const DB = path.join(tmp, "crm.db");
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
{
  const db = new DatabaseSync(DB);
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role, department, managerId) => {
    const s = crypto.randomBytes(16);
    db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync("123456", s, 100000, 32, "sha256")), b64(s));
    const r = db.prepare("INSERT INTO employees(employee_no,name,user_id,department,position,status,manager_id,created_at,updated_at) VALUES(?,?,?,?,?,'active',?,datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, department, role, managerId);
    db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role);
    return Number(r.lastInsertRowid);
  };
  // 80/81 同部门（设计部）互看；82 工程部无部门权限；83/84 团队；85/86 部门+团队合并
  add(80, "deptlead", "设计主管", "deptlead", "设计部", null);
  add(81, "dept_a", "设计师甲", "dept", "设计部", null);
  add(82, "dept_b", "工程乙", "sales", "工程部", null);
  const leadEmp = add(83, "teamlead3", "销售主管", "teamlead3", "销售部", null);
  add(84, "tm_c", "组员丙", "sales", "销售部", leadEmp);
  const comboEmp = add(85, "combo", "兼管主管", "combo", "设计部", null);
  add(86, "combo_m", "兼管组员", "sales", "工程部", comboEmp);
  const raw = [
    { key: "deptlead", name: "设计主管", perms: { "cust.view_all": 0, "data.view_dept": 1, "cust.create": 1, "cust.edit": 1, "cust.see_phone": 1, "cust.see_address": 1, "cust.see_amount": 0, "project.create": 1 } },
    { key: "dept", name: "设计部员工", perms: { "cust.view_all": 0, "data.view_dept": 1, "cust.create": 1, "cust.edit": 1, "cust.see_phone": 1, "cust.see_address": 1, "cust.see_amount": 0, "project.create": 1, "issue.handle": 1 } },
    // 故意不写 see_amount：验证老角色回填为 1（除 hr 外）
    { key: "teamlead3", name: "销售主管", perms: { "cust.view_all": 0, "data.view_team": 1, "cust.create": 1, "cust.edit": 1, "cust.see_phone": 1, "cust.see_address": 1 } },
    { key: "combo", name: "兼管主管", perms: { "cust.view_all": 0, "data.view_team": 1, "data.view_dept": 1, "cust.create": 1, "cust.edit": 1, "cust.see_amount": 0 } },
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
let s, j;

// ---- 造数据：各部门/团队各建一个客户 ----
check("设计主管登录", await loginAs("deptlead", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "部门客户甲", phone: "13800008080", address: "测试市设计路 1 号" });
const c80 = j?.id; check("设计主管建客户", s === 200 && c80, `${s} ${j?.error || ""}`);
check("设计师甲登录", await loginAs("dept_a", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "部门客户乙", phone: "13800008181", address: "测试市设计路 2 号" });
const c81 = j?.id; check("设计师甲建客户", s === 200 && c81, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${c81}/projects`, { name: "设计部交付", install_address: "测试市设计路 2 号", owner_id: 81 });
const p81 = j?.id; check("设计师甲建交付项目", s === 200 && p81, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/projects/${p81}/issues`, { type: "安装", descr: "部门问题单" });
const i81 = j?.id; check("设计师甲提报问题单", s === 200 && i81, `${s} ${j?.error || ""}`);
check("工程乙登录", await loginAs("dept_b", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "工程客户丙", phone: "13800008282", address: "测试市工程路 3 号" });
const c82 = j?.id; check("工程乙建客户", s === 200 && c82, `${s} ${j?.error || ""}`);
check("组员丙登录", await loginAs("tm_c", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "团队客户丁", phone: "13800008484", address: "测试市销售路 4 号" });
const c84 = j?.id; check("组员丙建客户", s === 200 && c84, `${s} ${j?.error || ""}`);
check("兼管组员登录", await loginAs("combo_m", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "兼管客户戊", phone: "13800008686", address: "测试市工程路 6 号" });
const c86 = j?.id; check("兼管组员建客户", s === 200 && c86, `${s} ${j?.error || ""}`);
// 直接写金额，便于验证字段权限
{ const db = new DatabaseSync(DB); for (const [id, q, d, p, b] of [[c80, 111, 222, 33, 444], [c81, 12000, 50000, 20000, 80000], [c84, 999, 999, 99, 9999], [c86, 777, 777, 77, 7777]]) db.prepare("UPDATE customers SET quote_amount=?,deal_amount=?,paid_amount=?,budget=? WHERE id=?").run(q, d, p, b, id); db.close(); }

// ---- 部门数据范围 ----
check("设计主管重新登录", await loginAs("deptlead", "123456"));
[s, j] = await call("GET", "/api/customers");
check("同部门：设计主管能看到设计师甲的客户", s === 200 && names(j).includes("部门客户乙"), `${s} ${names(j).join("/")}`);
check("不同部门：设计主管看不到工程部客户", !names(j).includes("工程客户丙"), names(j).join("/"));
check("设计主管看不到无部门关系的团队/兼管客户", !names(j).includes("团队客户丁") && !names(j).includes("兼管客户戊"), names(j).join("/"));
[s, j] = await call("GET", `/api/customers/${c82}`);
check("设计主管直接访问工程部客户 → 404", s === 404, `${s}`);
[s, j] = await call("GET", "/api/projects?scope=mine");
check("设计主管「我的项目」含同部门客户的项目", s === 200 && (j?.rows || []).some(p => p.id === p81), `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", "/api/issues/list");
check("设计主管售后列表含同部门项目的问题单", s === 200 && (j?.rows || []).some(r => r.id === i81), `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", "/api/me");
const dIds = j?.user?.dept_ids || [];
check("设计主管 dept_ids 含同部门设计师、不含工程部", dIds.includes(81) && !dIds.includes(82), JSON.stringify(dIds));
check("设计主管 scope_ids 为合并范围数组", Array.isArray(j?.user?.scope_ids) && j.user.scope_ids.includes(81), JSON.stringify(j?.user?.scope_ids));
check("设计师甲登录", await loginAs("dept_a", "123456"));
[s, j] = await call("GET", "/api/customers");
check("同部门互看：设计师甲能看到设计主管的客户", s === 200 && names(j).includes("部门客户甲"), `${s} ${names(j).join("/")}`);

// ---- 两个权限都没有：仅本人 ----
check("工程乙（无团队/部门权限）登录", await loginAs("dept_b", "123456"));
[s, j] = await call("GET", "/api/customers");
check("无团队/部门权限时只能看到自己的客户", s === 200 && names(j).length === 1 && names(j)[0] === "工程客户丙", `${s} ${names(j).join("/")}`);
[s, j] = await call("GET", `/api/customers/${c81}`);
check("无权限直接访问他人客户 → 404", s === 404, `${s}`);

// ---- 团队数据范围 ----
check("销售主管登录", await loginAs("teamlead3", "123456"));
[s, j] = await call("GET", "/api/customers");
check("团队：销售主管能看到直属下属的客户", s === 200 && names(j).includes("团队客户丁"), `${s} ${names(j).join("/")}`);
check("团队：销售主管看不到设计部客户", !names(j).includes("部门客户乙"), names(j).join("/"));

// ---- 部门 + 团队合并 ----
check("兼管主管登录", await loginAs("combo", "123456"));
[s, j] = await call("GET", "/api/customers");
check("合并：兼管主管能看到同部门客户", s === 200 && names(j).includes("部门客户乙"), `${s} ${names(j).join("/")}`);
check("合并：兼管主管能看到团队下属客户", names(j).includes("兼管客户戊"), names(j).join("/"));
check("合并：兼管主管看不到工程部无关系客户", !names(j).includes("工程客户丙"), names(j).join("/"));

// ---- 金额字段权限 ----
check("设计主管（无 see_amount）登录", await loginAs("deptlead", "123456"));
[s, j] = await call("GET", "/api/customers");
const r81 = (j?.rows || []).find(r => r.id === c81);
check("无 see_amount：列表四个金额字段为 null", r81 && r81.quote_amount === null && r81.deal_amount === null && r81.paid_amount === null && r81.budget === null, JSON.stringify(r81 && [r81.quote_amount, r81.deal_amount, r81.paid_amount, r81.budget]));
check("无 see_amount：sum 全 0", j?.sum && j.sum.quote === 0 && j.sum.deal === 0 && j.sum.paid === 0, JSON.stringify(j?.sum));
[s, j] = await call("GET", `/api/customers/${c81}`);
check("无 see_amount：详情四个金额字段为 null", s === 200 && j?.customer?.quote_amount === null && j?.customer?.deal_amount === null && j?.customer?.paid_amount === null && j?.customer?.budget === null, JSON.stringify(j?.customer && [j.customer.quote_amount, j.customer.deal_amount, j.customer.paid_amount, j.customer.budget]));
{ const r = await fetch(B + "/api/export?t=customers", { headers: { cookie } }); s = r.status; j = await r.text(); }
const csv = String(j);
const line81 = csv.split(/\r?\n/).find(l => l.includes("部门客户乙")) || "";
const cells = line81.split(",");
check("无 see_amount：导出金额四列为空", s === 200 && line81 && cells[12] === "" && cells[13] === "" && cells[14] === "" && cells[15] === "", `${s} [${cells.slice(12, 16).join("|")}]`);
check("老角色回填：销售主管（未配置 see_amount）能看到金额", await (async () => { await loginAs("teamlead3", "123456"); const [s2, j2] = await call("GET", "/api/customers"); const r = (j2?.rows || []).find(x => x.id === c84); return s2 === 200 && r && r.deal_amount === 999; })(), "");

// ---- 老板看完整 ----
check("老板登录", await loginAs("laoban", pw("laoban")));
[s, j] = await call("GET", `/api/customers/${c81}`);
check("老板看到完整金额", s === 200 && j?.customer?.quote_amount === 12000 && j?.customer?.deal_amount === 50000 && j?.customer?.paid_amount === 20000 && j?.customer?.budget === 80000, JSON.stringify(j?.customer && [j.customer.quote_amount, j.customer.deal_amount, j.customer.paid_amount, j.customer.budget]));
[s, j] = await call("GET", "/api/customers");
const bossRow = (j?.rows || []).find(r => r.id === c81);
check("老板列表金额完整且 sum 非全 0", bossRow?.deal_amount === 50000 && j?.sum?.deal > 0, JSON.stringify(j?.sum));
{ const r = await fetch(B + "/api/export?t=customers", { headers: { cookie } }); s = r.status; j = await r.text(); }
check("老板导出含完整金额", s === 200 && String(j).includes("50000") && String(j).includes("12000"), `${s}`);

srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);