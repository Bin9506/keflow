// 阶段3 订单补强冒烟：阶段截止时间 / 交接清单(确认+退回) / 结案校验(欠款+归档)
// 用法：node scripts/smoke_orderflow.mjs （端口 18794）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18794, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-of-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
// 造「方案」岗位账号（接收交接）
const P = "pw123456";
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const s = crypto.randomBytes(16);
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(80,'plan1','方案员','scheme',?,?,0,1,datetime('now'))").run(b64(crypto.pbkdf2Sync(P, s, 100000, 32, "sha256")), b64(s));
  db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES('E0080','方案员',80,'方案','active',datetime('now'),datetime('now'))").run();
  db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(80,'scheme')").run();
  db.prepare("INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({ scheme: { "project.view_all": 1, "project.advance": 1, "project.edit": 1, "issue.handle": 1 } }));
  db.close();
}

const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未就绪"); process.exit(1); }

let cookie = "";
const call = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, p) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: p }))[0] === 200; };
const login = (u) => loginAs(u, pw(u));

let s, j, d;
check("老板登录", await login("laoban"));
const uid = (await call("GET", "/api/me?dash=1"))[1].user.id;
// 建单（默认进入待交接，带 stage_due_at）
[s, j] = await call("POST", "/api/customers/1/projects", { name: "流程单", install_address: "路1", owner_id: uid });
const pid = j.id;
check("建单给默认阶段截止", s === 200, `${s}`);
d = (await call("GET", `/api/projects/${pid}`))[1];
check("项目带 stage_due_at", !!d.project.stage_due_at, `${d.project.stage_due_at}`);

// 交接：必填未勾 -> 400
[s, j] = await call("POST", `/api/projects/${pid}/handover`, { to_user_id: 80, items: [{ key: "contract", checked: false }, { key: "address", checked: false }, { key: "payment", checked: false }] });
check("缺必填资料不能完成交接", s === 400, `${s} ${j?.error || ""}`);
// 交接：勾全 -> ok
[s, j] = await call("POST", `/api/projects/${pid}/handover`, { to_user_id: 80, items: [{ key: "contract", checked: true }, { key: "address", checked: true }, { key: "payment", checked: true }] });
const hid = j.id;
check("资料齐全发起交接", s === 200 && hid, `${s} ${j?.error || ""}`);

// 接收人确认前阶段不变
d = (await call("GET", `/api/projects/${pid}`))[1];
check("确认前阶段仍是待交接", d.project.stage_name === "待交接", d.project.stage_name);

// 方案登录：确认交接 -> 阶段推进到方案
check("方案登录", await loginAs("plan1", P));
[s, j] = await call("POST", `/api/projects/${pid}/handover/${hid}/confirm`, {});
check("接收人确认交接", s === 200, `${s} ${j?.error || ""}`);
check("老板登录2", await login("laoban"));
d = (await call("GET", `/api/projects/${pid}`))[1];
check("确认后阶段推进到方案设计中", d.project.stage_name === "方案设计中", d.project.stage_name);
check("交接记录已确认", (d.handovers || []).some((h) => h.status === "confirmed"), JSON.stringify((d.handovers||[]).map(h=>[h.id,h.status])));

// 方案 → 方案已确认（同岗位阶段无清单，直接推进）；方案已确认 → 深化：发起交接再退回
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "scheme_ok", assignee_id: 80, note: "方案确认" });
check("同岗位阶段直接推进", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/projects/${pid}/handover`, { to_user_id: 80, items: [{ key: "plan", checked: true }, { key: "quote", checked: true }, { key: "address", checked: true }] });
const hid2 = j.id;
check("发起第二个交接", s === 200 && hid2, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/projects/${pid}/handover/${hid2}/reject`, { reject_note: "缺确认图" });
check("主管(有更正权)可代为退回=200，普通接收人限制见实现", s === 200, `${s}`);

// 结案校验：先造欠款（客户 deal_amount > paid），直接跳结案应被欠款/验收拦
[s, j] = await call("PATCH", "/api/customers/1", { deal_amount: 100000, paid_amount: 70000 });
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "closed", assignee_id: 0, note: "", reason: "测试跳阶" });
check("结案被校验拦截（验收/归档/欠款）", s === 400, `${s} ${j?.error || ""}`);
// 登记验收 + 归档 + 欠款
await call("POST", `/api/projects/${pid}/acceptance`, { at: "2026-12-20", confirmed_by: "客户", result: "验收通过" });
[s, j] = await call("POST", `/api/projects/${pid}/close-prep`, { archive_items: [{key:"contract",status:"done"},{key:"drawing",status:"na",reason:"本单无确认图纸"},{key:"handover",status:"done"},{key:"acceptance",status:"done"},{key:"payment",status:"done"}], balance_amount: 30000, balance_reason: "尾款未付", next_follow_at: "2027-01-10", balance_owner_id: uid });
check("登记结案准备", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "closed", assignee_id: 0, note: "结案", reason: "测试跳阶" });
check("满足条件后可结案", s === 200, `${s} ${j?.error || ""}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
