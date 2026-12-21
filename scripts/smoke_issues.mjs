// 问题单接口冒烟测试：临时目录初始化 seed → 起一个「无处理权限」的自定义角色账号 → 起 server.js → 按状态机逐项验证。
// 用法：node scripts/smoke_issues.mjs   （端口 18796，避免与 smoke_delivery.mjs 的 18799 冲突）
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18796;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-smoke-issues-"));
const DATA_DIR = tmp;
const BACKUP_DIR = path.join(tmp, "bk");

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 初始化
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban") || !pw("dianzhang")) { console.error("初始账号.txt 缺少 laoban / dianzhang"); process.exit(1); }

// 2. 造一个自定义角色 guest（能看全店项目，但没有 issue.handle）和账号 guest1，用来验证「非责任人接单被拒」
const GUEST_PW = "guest12345";
{
  const db = new DatabaseSync(path.join(DATA_DIR, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const salt = crypto.randomBytes(16);
  db.prepare("INSERT INTO settings(k,v) VALUES('roles',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .run(JSON.stringify([{ key: "guest", name: "访客", perms: { "project.view_all": 1 } }]));
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(50,'guest1','访客小赵','guest',?,?,0,1,datetime('now'))")
    .run(b64(crypto.pbkdf2Sync(GUEST_PW, salt, 100000, 32, "sha256")), b64(salt));
  db.close();
}

// 3. 启动服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", () => {}); srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try { healthy = (await fetch(B + "/api/health")).ok; } catch {}
}
if (!healthy) { srv.kill(); console.error("服务未能就绪"); process.exit(1); }

let cookie = "";
const call = async (mth, p, body) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, pass) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pass }); return s === 200; };
const login = (u) => loginAs(u, pw(u));

let s, j;
check("老板登录", await login("laoban"));
[s, j] = await call("POST", "/api/customers/1/projects", { name: "梧桐苑厨房订单", install_address: "梧桐苑 3-501", owner_id: 1 });
check("创建项目", s === 200 && j.ok, `${s} ${j?.error || ""}`); const pid = j.id;

// 提报
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "次卧缺少两个铰链" });
check("提报（无责任人→pending）", s === 200 && j.status === "pending", `${s} ${j?.error || j?.status}`); const A = j.id;
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "五金", descr: "拉手型号发错", assignee_id: 2, due_at: "2026-12-20" });
check("提报（给责任人→assigned）", s === 200 && j.status === "assigned", `${s} ${j?.error || j?.status}`); const Bi = j.id;
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件" });
check("缺 descr 被拒", s === 400, j?.error);
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "x", assignee_id: 999 });
check("责任人不存在被拒", s === 400, j?.error);

// 派单 / 转派
[s, j] = await call("POST", `/api/issues/${A}/assign`, { assignee_id: 2, note: "请尽快处理" });
check("派单 → assigned", s === 200 && j.status === "assigned", `${s} ${j?.error}`);
[s, j] = await call("POST", `/api/issues/${Bi}/assign`, { assignee_id: 5 });
check("转派 → assigned", s === 200 && j.status === "assigned", `${s} ${j?.error}`);
[s, j] = await call("GET", `/api/issues/${Bi}`);
check("转派记录原责任人", s === 200 && /由 店长 转派/.test(j.logs.at(-1).note || ""), j.logs?.at(-1)?.note);
[s, j] = await call("POST", `/api/issues/${Bi}/assign`, { assignee_id: 2 });
check("转派回店长", s === 200 && j.status === "assigned", `${s} ${j?.error}`);
[s, j] = await call("GET", `/api/issues/${Bi}`);
check("二次转派记录原责任人（王五）", s === 200 && /由 王五 转派/.test(j.logs.at(-1).note || ""), j.logs?.at(-1)?.note);

// 接单
check("访客登录", await loginAs("guest1", GUEST_PW));
[s, j] = await call("POST", `/api/issues/${A}/accept`);
check("非责任人接单被拒 403", s === 403, `${s} ${j?.error}`);
check("店长登录", await login("dianzhang"));
[s, j] = await call("POST", `/api/issues/${A}/accept`);
check("责任人接单 → working", s === 200 && j.status === "working", `${s} ${j?.error}`);
[s, j] = await call("POST", `/api/issues/${A}/accept`);
check("重复接单（状态不对）被拒", s === 400, j?.error);

// 提交复核 / 复核
[s, j] = await call("POST", `/api/issues/${A}/submit`, { result: "已补齐两个铰链" });
check("提交复核 → review", s === 200 && j.status === "review", `${s} ${j?.error}`);
check("老板登录", await login("laoban"));
[s, j] = await call("POST", `/api/issues/${A}/review`, { pass: false });
check("复核退回缺原因被拒", s === 400, j?.error);
[s, j] = await call("POST", `/api/issues/${A}/review`, { pass: false, note: "还差一个" });
check("复核退回 → working", s === 200 && j.status === "working", `${s} ${j?.error}`);
check("店长登录", await login("dianzhang"));
[s, j] = await call("POST", `/api/issues/${A}/submit`, { note: "第二个也补好了" });
check("再提交 → review", s === 200 && j.status === "review", `${s} ${j?.error}`);
check("老板登录", await login("laoban"));
[s, j] = await call("POST", `/api/issues/${A}/review`, { pass: true, note: "现场确认无误" });
check("复核通过 → closed", s === 200 && j.status === "closed", `${s} ${j?.error}`);

// 关闭 / 重开
[s, j] = await call("POST", `/api/issues/${Bi}/close`, {});
check("关闭缺 result 被拒", s === 400, j?.error);
[s, j] = await call("POST", `/api/issues/${A}/reopen`, {});
check("重开缺原因被拒", s === 400, j?.error);
[s, j] = await call("POST", `/api/issues/${A}/reopen`, { reason: "客户又反馈松动" });
check("重开 → working", s === 200 && j.status === "working", `${s} ${j?.error}`);
[s, j] = await call("POST", `/api/issues/${A}/close`, { result: "重新上门紧固，客户认可" });
check("关闭成功 → closed", s === 200 && j.status === "closed", `${s} ${j?.error}`);

// 详情与日志
[s, j] = await call("GET", `/api/issues/${A}`);
const acts = (j.logs || []).map((l) => l.action).join(",");
check("GET /issues/:id 带姓名与项目", s === 200 && j.issue.assignee_name === "店长" && j.issue.created_name === "老板" && j.issue.project_name === "梧桐苑厨房订单" && !!j.issue.cname, `${s}`);
check("日志条数正确（9 条）", j.logs?.length === 9, `${j.logs?.length} 条：${acts}`);
check("日志顺序正确", acts === "create,assign,accept,submit,review_return,submit,review_pass,reopen,close", acts);

// 销售越权
let salesU = null;
for (const u of ["zhangsan", "lisi", "wangwu"]) { if (!pw(u)) continue; await login(u); const [, r] = await call("GET", "/api/projects?scope=mine"); if (r.rows.length === 0) { salesU = u; break; } }
check("找到不拥有该客户的销售", !!salesU, salesU || "");
[s, j] = await call("GET", `/api/issues/${A}`);
check("销售访问他人项目的问题单 404", s === 404, `${s}`);
[s, j] = await call("POST", `/api/issues/${A}/reopen`, { reason: "x" });
check("销售重开 404", s === 404, `${s}`);

// 我的待办
check("店长登录", await login("dianzhang"));
[s, j] = await call("GET", "/api/issues?scope=mine");
check("责任人待办能看到未关闭的 B、看不到已关闭的 A", s === 200 && j.rows.some((r) => r.id === Bi) && !j.rows.some((r) => r.id === A), `${s} ${j.rows?.length} 行`);
check("待办带项目名/客户名", j.rows?.find((r) => r.id === Bi)?.project_name === "梧桐苑厨房订单" && !!j.rows?.find((r) => r.id === Bi)?.cname);
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/issues?scope=mine");
check("老板不是责任人 → 待办为空", s === 200 && j.rows.length === 0, `${j.rows?.length} 行`);
check("访客登录", await loginAs("guest1", GUEST_PW));
[s, j] = await call("GET", "/api/issues?scope=mine");
check("访客待办为空", s === 200 && j.rows.length === 0, `${j.rows?.length} 行`);

srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
