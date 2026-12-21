// 回归用例：线上容器基线（9caf251）已修复的能力，不能被 main 的重复实现改回去
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18798, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-regress-"));
const DB = path.join(tmp, "crm.db");
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });

// 加人事/交付/财务账号（seed 只有老板/店长/销售），并把活跃客户的跟进时间做成「30 天没跟进」
{
  const db = new DatabaseSync(DB);
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role) => {
    const s = crypto.randomBytes(16);
    db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync("123456", s, 100000, 32, "sha256")), b64(s));
    db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, role);
    db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role);
  };
  add(50, "hr01", "人事小王", "manager");
  add(51, "butler1", "交付小李", "butler");
  add(52, "fin1", "财务小陈", "finance");
  const old = new Date(Date.now() + 8 * 3600e3 - 30 * 86400e3).toISOString().slice(0, 10) + "T09:00:00+08:00";
  db.prepare("UPDATE customers SET last_follow_at=?, next_follow_at=NULL").run(old);
  // 3 号客户：成交后走项目交付（方案下单），无跟进
  db.prepare("DELETE FROM customer_stage_logs WHERE customer_id=3").run();
  db.prepare("INSERT INTO customer_stage_logs(customer_id,stage,started_at,created_at) VALUES(3,'方案下单',datetime('now'),datetime('now'))").run();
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
const login = async (u) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: "123456" }))[0] === 200; };
const poolOf = (id) => { const db = new DatabaseSync(DB, { readOnly: true }); const r = db.prepare("SELECT pool FROM customers WHERE id=?").get(id); db.close(); return r?.pool; };

let s, j;

// 1) 客户详情带回阶段记录（客户详情页「阶段记录」卡片依赖 stage_logs）
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/customers/1");
check("客户详情返回 stage_logs 数组", s === 200 && Array.isArray(j.customer?.stage_logs), `${s} ${typeof j.customer?.stage_logs}`);
[s, j] = await call("POST", "/api/customers", { name: "回归阶段测试", phone: "13900000001" });
const nid = j?.id;
[s, j] = await call("PATCH", `/api/customers/${nid}`, { stage: "意向客户", reason: "回归" });
const [, cd] = await call("GET", `/api/customers/${nid}`);
const logs = cd.customer?.stage_logs || [];
check("阶段变更写入起止记录", logs.length === 2 && logs[0].stage === "新增客户" && !!logs[0].ended_at && logs[1].stage === "意向客户" && !logs[1].ended_at,
  JSON.stringify(logs.map(x => [x.stage, !!x.ended_at])));

// 2) 已进入交付流程的客户（成交/下单/安装）不参与「未跟进自动收回」；前期阶段客户照常收回
const openBefore = poolOf(4) === "正常" ? 4 : 5;
[s, j] = await call("POST", "/api/pools/run", {});
check("池子流转可执行", s === 200, `${s}`);
check("交付中客户不会被自动收回蓄水池", poolOf(3) === "正常", `pool=${poolOf(3)}`);
check("前期阶段无跟进客户照常收回", poolOf(openBefore) === "蓄水池" || poolOf(nid) === "蓄水池", `${openBefore}=${poolOf(openBefore)} 新客户=${poolOf(nid)}`);

// 3) 待跟进「快进蓄水池」列表不包含已签约客户
[s, j] = await call("GET", "/api/reservoir");
check("快到期列表排除交付中客户", s === 200 && !(j.due || []).some(x => x.id === 3), JSON.stringify((j.due || []).map(x => x.id)));

// 4) 负责人筛选接口（客户页按负责人筛选 / 统计个人转化下拉依赖 /owners）
[s, j] = await call("GET", "/api/owners");
check("/owners 返回在职员工列表", s === 200 && Array.isArray(j.rows) && j.rows.length >= 5, `${s} rows=${j.rows?.length}`);
check("/owners 不含系统管理员", !(j.rows || []).some(x => x.name === "系统管理员"), JSON.stringify((j.rows || []).map(x => x.name)));

// 5) 项目详情返回各阶段起止（stage_times）
[s, j] = await call("POST", "/api/customers/4/projects", { name: "回归项目", install_address: "回归路1号", owner_id: 51 });
const pid = j?.id;
check("建交付项目（交付负责人必须在职）", s === 200 && pid, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/projects/${pid}`);
check("项目详情返回 stage_times", s === 200 && Array.isArray(j.stage_times), `${s} ${typeof j.stage_times}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
