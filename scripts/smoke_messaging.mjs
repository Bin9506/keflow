// 站内消息 + 老板实时动态 + 工作台 冒烟：模拟完整交付链路，验证消息到人、去重、动态增量、权限隔离
// 用法：node scripts/smoke_messaging.mjs   （端口 18795）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18795;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-smoke-msg-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
// 造「管家」账号 butler1（butler 角色），给它 project 全套权限
const BUTLER_PW = "butler1234";
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const salt = crypto.randomBytes(16);
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(70,'butler1','管家小武','butler',?,?,0,1,datetime('now'))").run(b64(crypto.pbkdf2Sync(BUTLER_PW, salt, 100000, 32, "sha256")), b64(salt));
  // butler 角色默认继承 sales；补交付权限
  db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES('E0070','管家小武',70,'管家','active',datetime('now'),datetime('now'))").run();
  db.prepare("INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({
    butler: { "cust.view_all": 0, "cust.create": 1, "cust.edit": 1, "project.view_all": 1, "project.create": 1, "project.edit": 1, "project.advance": 1, "project.drawing": 1, "issue.assign": 0, "issue.handle": 1, "issue.review": 1, "issue.close": 1 }
  }));
  db.close();
}

const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未就绪"); process.exit(1); }

let cookie = "";
const call = async (mth, p, body) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, pass) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pass }); return s === 200; };
const login = (u) => loginAs(u, pw(u));

let s, j, j2, j3;
// ---- 老板建项目、推进到管家 ----
check("老板登录", await login("laoban"));
[s, j] = await call("POST", "/api/customers/1/projects", { name: "梧桐苑厨房", install_address: "梧桐苑3-501", owner_id: 70 });
check("创建项目给管家", s === 200 && j.ok, `${s} ${j?.error || ""}`); const pid = j.id;

// 老板推进到下一阶段，指派给管家(70)
const [, wf] = await call("GET", "/api/workflow");
const stages = wf.workflow.stages;
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: stages[1].key, assignee_id: 70, note: "交接给管家", reason: "测试（跳交接）" });
check("推进并指派管家", s === 200, `${s} ${j?.error || ""}`);

// 管家应收到「下一岗位待办」消息
check("管家登录", await loginAs("butler1", BUTLER_PW));
[s, j] = await call("GET", "/api/messages/unread");
check("管家未读≥1（收到推进通知）", s === 200 && j.unread >= 1, `unread=${j?.unread}`);
[s, j] = await call("GET", "/api/messages");
check("管家消息里有该项目", s === 200 && j.rows.some((r) => r.project_id === pid), `${s}`);

// 管家工作台能看到该项目（assignee=我）
[s, j] = await call("GET", "/api/workbench");
check("管家工作台有我待推进的项目", s === 200 && j.projects.some((r) => r.id === pid), `${j?.projects?.length} 项`);

// ---- 管家提报问题（无责任人→待派单）----
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "次卧缺两个铰链" });
check("提报问题→待派单", s === 200 && j.status === "pending", `${s} ${j?.status}`); const iid = j.id;

// 老板（有派单权）应收到待派单通知
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/messages");
check("老板收到待派单通知", s === 200 && j.rows.some((r) => r.issue_id === iid && r.kind === "issue_pending"), `${s}`);

// 老板派单给管家
[s, j] = await call("POST", `/api/issues/${iid}/assign`, { assignee_id: 70 });
check("派单给管家", s === 200, `${s} ${j?.error || ""}`);

// 管家收到派单消息
check("管家登录", await loginAs("butler1", BUTLER_PW));
[s, j] = await call("GET", "/api/messages/unread");
check("管家未读含派单", j.unread >= 1, `unread=${j?.unread}`);

// ---- 去重：同一派单重复通知不应重复写 ----
const { notify } = await import(path.join(ROOT, "src/messaging.js").replace(/\\/g, "/")).catch(() => ({}));
// 直接验证 event_key 唯一：再调一次 assign（同人同 now 不可能，故用直接插入验证约束）
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  db.prepare("INSERT INTO messages(to_id,kind,title,event_key,created_at) VALUES(70,'x','t','DUPTEST',datetime('now'))").run();
  let dupErr = false;
  try { db.prepare("INSERT INTO messages(to_id,kind,title,event_key,created_at) VALUES(70,'x','t','DUPTEST',datetime('now'))").run(); } catch { dupErr = true; }
  db.close();
  check("event_key 唯一约束生效（去重）", dupErr);
}

// ---- 老板实时动态：看得到刚才的事件，且 since 增量有效 ----
// 重新登录老板（老板可能有更高 project.view_all）
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/events?since=0");
check("老板动态有事件", s === 200 && j.rows.length > 0, `${j?.rows?.length} 条`);
const maxId = j.since;
[s, j2] = await call("GET", `/api/events?since=${maxId}`);
check("since 增量：已拉到最新则无新事件", s === 200 && j2.rows.length === 0, `${j2?.rows?.length}`);

// 新事件后 since 增量能补拉
await call("POST", `/api/projects/${pid}/nodes`, { kind: "install", planned_at: "2026-12-20" });
await call("POST", `/api/issues/${iid}/accept`, {});
[s, j3] = await call("GET", `/api/events?since=${maxId}`);
check("新动作后 since 增量补拉到新事件", s === 200 && j3.rows.length > 0, `${j3?.rows?.length}`);

// 动态字段：含项目名、操作人、下一步
const evOne = (j3.rows || [])[0] || {};
check("动态含项目名/操作人/动作", !!evOne.project_name && !!evOne.actor_name && !!evOne.action, JSON.stringify({ p: evOne.project_name, a: evOne.actor_name, act: evOne.action }));

// ---- 权限隔离：销售看不到别人的动态/项目 ----
let sale = null;
for (const u of ["zhangsan", "lisi", "wangwu"]) { if (!pw(u)) continue; await login(u); const [, r] = await call("GET", "/api/events?since=0"); if (!(r.rows || []).some((e) => e.project_id === pid)) { sale = u; break; } }
check("非参与销售看不到该项目的动态", !!sale, sale || "");
if (sale) {
  await login(sale);
  [s, j] = await call("GET", `/api/projects/${pid}`);
  check("非参与销售打不开该项目详情 404", s === 404, `${s}`);
}

// ---- 消息标已读 ----
check("管家登录", await loginAs("butler1", BUTLER_PW));
[s, j] = await call("POST", "/api/messages/read", { all: true });
check("全部标已读 200", s === 200);
[s, j] = await call("GET", "/api/messages/unread");
check("标已读后未读=0", j.unread === 0, `unread=${j?.unread}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
