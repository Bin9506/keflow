// 售后模块冒烟：主责交付+协同人、全店售后列表/统计（老板可见全部）、helper 协同待办、筛选
// 用法：node scripts/smoke_aftersales.mjs （端口 18786）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18786, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-as-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
const T = { butler: "pw123456", hw: "pw123456" };
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role, p) => { const s = crypto.randomBytes(16); db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync(p, s, 100000, 32, "sha256")), b64(s)); db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, role); db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role); };
  add(60, "as_butler", "交付员", "butler", T.butler);
  add(61, "as_hw", "后端员", "hw", T.hw);
  // 老库补 issue.view_all 到 butler 角色（模拟 loadRoles 的自动补全）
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

let s, j;
check("老板登录", await login("laoban"));
[s, j] = await call("POST", "/api/customers/1/projects", { name: "Codex测试售后单", install_address: "路1", owner_id: 60 });
const pid = j.id;
// 提报：主责=交付(60)，协同=后端(61)
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "Codex测试：次卧缺铰链", assignee_id: 60, helper_id: 61, due_at: "2026-12-01" });
const iid = j?.id;
check("提报主责交付+协同后端", s === 200 && iid, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/issues/${iid}`);
check("问题详情带主责/协同姓名", j.issue.assignee_name === "交付员" && j.issue.helper_name === "后端员", `${j?.issue?.assignee_name}/${j?.issue?.helper_name}`);
check("问题详情带主责岗位", j.issue.assignee_position === "butler", `${j?.issue?.assignee_position}`);

// 后端工作台有「我协同的售后」
check("后端登录", await loginAs("as_hw", T.hw));
[s, j] = await call("GET", "/api/workbench");
check("后端工作台出现协同售后", s === 200 && (j.helperIssues || []).some(x => x.id === iid), `${j?.helperIssues?.length}`);
[s, j] = await call("GET", "/api/issues/stats");
check("后端无 issue.view_all 看统计 403", s === 403, `${s}`);
[s, j] = await call("GET", "/api/issues/list?scope=all");
check("后端列表只返回自己相关", s === 200 && (j.rows || []).every(x => x.assignee_id === 61 || x.helper_id === 61 || x.created_by === 61), `${(j.rows || []).length}`);
check("售后列表带主责岗位", (j.rows || []).some(x => x.assignee_position === "butler"), JSON.stringify((j.rows || []).map(x => x.assignee_position)));

// 交付登录：全店售后 + 统计
check("交付登录", await loginAs("as_butler", T.butler));
[s, j] = await call("GET", "/api/issues/list?scope=all");
check("交付可看全部售后", s === 200 && (j.rows || []).some(x => x.id === iid) && j.can_view_all === true, `${(j.rows || []).length}`);
[s, j] = await call("GET", "/api/issues/stats");
check("交付可看售后统计", s === 200 && j.total >= 1 && j.byStatus && j.byAssignee && j.byType, `total=${j?.total}`);
check("统计按主责/协同分组", (j.byAssignee || []).some(x => x.id === 60) && (j.byHelper || []).some(x => x.id === 61), JSON.stringify({ a: j.byAssignee?.length, h: j.byHelper?.length }));

// 交付接单→提交复核（触发通知交付复核）；老板看全部
await call("POST", `/api/issues/${iid}/accept`, {});
await call("POST", `/api/issues/${iid}/submit`, { result: "已换好（协同：后端）" });
check("老板登录2", await login("laoban"));
[s, j] = await call("GET", "/api/issues/list?scope=all&status=open");
check("老板可看全部未关闭售后", s === 200 && (j.rows || []).some(x => x.id === iid), `${(j.rows || []).length}`);
[s, j] = await call("GET", "/api/issues/list?status=review&type=" + encodeURIComponent("补件"));
check("按状态+类型筛选", s === 200 && (j.rows || []).every(x => x.status === "review" && x.type === "补件"), `${(j.rows || []).length}`);
[s, j] = await call("GET", "/api/issues/stats?from=2020-01-01&to=2030-01-01");
check("老板看售后统计(时间范围)", s === 200 && j.total >= 1 && j.overdue >= 0, `total=${j?.total} overdue=${j?.overdue}`);

// 改协同人：交付或老板可改
check("交付登录2", await loginAs("as_butler", T.butler));
[s, j] = await call("POST", `/api/issues/${iid}/assign`, { assignee_id: 60, helper_id: 0, note: "取消协同" });
check("改派可清空协同人", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/issues/${iid}`);
check("协同人已清空", s === 200 && !j.issue.helper_id, `${j?.issue?.helper_id}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
