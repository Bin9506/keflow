// 第三阶段：数据范围（团队）+ 字段权限（手机号/地址打码）回归
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18797, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-perms2-"));
const DB = path.join(tmp, "crm.db");
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
{
  const db = new DatabaseSync(DB);
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role, managerId) => {
    const s = crypto.randomBytes(16);
    db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync("123456", s, 100000, 32, "sha256")), b64(s));
    const r = db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,manager_id,created_at,updated_at) VALUES(?,?,?,?,'active',?,datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, role, managerId);
    db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role);
    return Number(r.lastInsertRowid);
  };
  const leadEmp = add(70, "teamlead", "销售主管", "teamlead", null);
  add(71, "tm_a", "组员甲", "sales", leadEmp);
  add(72, "tm_b", "组员乙", "sales", null);
  // 自定义角色「销售主管」：看团队数据，但没有查看手机号/详细地址权限
  const raw = [];
  raw.push({ key: "teamlead", name: "销售主管", template: "manager", perms: { "cust.view_all": 0, "data.view_team": 1, "cust.create": 1, "cust.edit": 1, "cust.phone": 1, "cust.see_phone": 0, "cust.see_address": 0 } });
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
let s, j;

check("组员甲登录", await loginAs("tm_a", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "团队客户甲", phone: "13800001111", address: "测试市测试区测试路 1 号 101" });
const custA = j?.id; check("组员甲建客户", s === 200 && custA, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${custA}/projects`, { name: "甲的交付", install_address: "测试路 1 号", owner_id: 71 });
const projA = j?.id; check("组员甲建项目", s === 200 && projA, `${s} ${j?.error || ""}`);
check("组员乙登录", await loginAs("tm_b", "123456"));
[s, j] = await call("POST", "/api/customers", { name: "团队客户乙", phone: "13900002222", address: "测试市测试区测试路 2 号 202" });
const custB = j?.id; check("组员乙建客户", s === 200 && custB, `${s}`);

// ---- 团队数据范围 ----
check("主管登录", await loginAs("teamlead", "123456"));
[s, j] = await call("GET", "/api/customers");
const names = (j?.rows || []).map(r => r.name);
check("主管能看到直属下属的客户", s === 200 && names.includes("团队客户甲"), `${s} ${names.join("/")}`);
check("主管看不到非团队客户", !names.includes("团队客户乙"), names.join("/"));
[s, j] = await call("GET", `/api/customers/${custB}`);
check("主管直接访问非团队客户 → 404", s === 404, `${s}`);
[s, j] = await call("GET", "/api/projects?scope=mine");
check("主管的「我的项目」包含下属客户的项目", s === 200 && (j?.rows || []).some(p => p.id === projA), `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", "/api/me");
check("主管的 team_ids = 本人 + 组员甲", JSON.stringify(j?.user?.team_ids) === JSON.stringify([70, 71]), JSON.stringify(j?.user?.team_ids));

// ---- 字段权限：主管无 see_phone/see_address ----
const rowA = (j?.rows || [])[0];
[s, j] = await call("GET", "/api/customers");
const ra = (j?.rows || []).find(r => r.id === custA);
check("主管列表里手机号打码", ra && /\*\*\*\*/.test(ra.phone) && !ra.phone.includes("00001111"), ra?.phone);
check("主管列表里详细地址打码（保留前 6 字）", ra && ra.address.endsWith("…") && !ra.address.includes("101"), ra?.address);
[s, j] = await call("GET", `/api/customers/${custA}`);
check("主管详情里手机号/地址打码", s === 200 && /\*\*\*\*/.test(j?.customer?.phone || "") && (j?.customer?.address || "").endsWith("…"), `${j?.customer?.phone} / ${j?.customer?.address}`);
{ const r = await fetch(B + "/api/export?t=customers", { headers: { cookie } }); s = r.status; j = await r.text(); }
const csv = String(j);
check("主管导出 CSV 里手机号打码", s === 200 && csv.includes("****") && !csv.includes("13800001111"), `${s}`);

// ---- 对照：老板看完整 ----
check("老板登录", await loginAs("laoban", pw("laoban")));
[s, j] = await call("GET", `/api/customers/${custA}`);
check("老板看到完整手机号与地址", s === 200 && j?.customer?.phone === "13800001111" && (j?.customer?.address || "").includes("101"), `${j?.customer?.phone}`);
{ const r = await fetch(B + "/api/export?t=customers", { headers: { cookie } }); s = r.status; j = await r.text(); }
check("老板导出含完整手机号", s === 200 && String(j).includes("13800001111"), `${s}`);

// ---- 去掉团队权限后回到「仅本人」----
[s, j] = await call("PATCH", "/api/roles/teamlead", { perms: ["cust.create", "cust.edit", "cust.phone"] });
check("老板修改角色去掉团队权限", s === 200, `${s} ${j?.error || ""}`);
check("主管重新登录", await loginAs("teamlead", "123456"));
[s, j] = await call("GET", "/api/customers");
check("去掉团队权限后主管看不到下属客户", s === 200 && (j?.rows || []).length === 0, `${s} ${(j?.rows || []).length}`);
[s, j] = await call("GET", `/api/customers/${custA}`);
check("去掉团队权限后直接访问下属客户 → 404", s === 404, `${s}`);

srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
