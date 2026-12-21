// 设计中心接口冒烟测试：临时目录初始化 seed → 起 server.js → 逐项调用接口。
// 用法：node scripts/smoke_design.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18788;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-smoke-design-"));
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
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 2. 启动服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", () => {}); srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try { healthy = (await fetch(B + "/api/health")).ok; } catch {}
}
if (!healthy) { srv.kill(); console.error("服务未能就绪"); process.exit(1); }

let cookie = "";
const call = async (mth, p, body, headers = {}) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, pass) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pass }); return s === 200; };
const login = (u) => loginAs(u, pw(u));

let s, j;
check("老板登录", await login("laoban"));

/* ---------- 量房记录 ---------- */
[s, j] = await call("POST", "/api/measure-visits", { customer_id: 1, visit_at: "2026-12-20 09:00", address: "梧桐苑 3-501", measurer_id: 3, contact: "王女士 13800000000", note: "带卷尺和激光尺" });
check("预约量房", s === 200 && j.ok, `${s} ${j?.error || ""}`); const vid = j.id;
[s, j] = await call("GET", "/api/measure-visits?customer_id=1");
check("量房列表", s === 200 && j.rows.length === 1, `${s} ${j?.rows?.length} 行`);
[s, j] = await call("PATCH", `/api/measure-visits/${vid}`, { status: "done", note: "量房完成，尺寸已记录" });
check("完成量房", s === 200 && j.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/measure-visits?customer_id=1&status=done");
check("完成时写入 done_at", s === 200 && j.rows.length === 1 && !!j.rows[0].done_at, `${s} done_at=${j?.rows?.[0]?.done_at}`);
[s, j] = await call("GET", "/api/measure-visits?customer_id=1&status=planned");
check("按状态筛选量房记录", s === 200 && j.rows.length === 0, `${s} ${j?.rows?.length} 行`);

/* ---------- 设计任务 ---------- */
[s, j] = await call("POST", "/api/design-tasks", { customer_id: 2, designer_id: 3, title: "方案 A" });
check("创建任务并自动编号", s === 200 && j.ok && /^SJ\d{6}\d{3}$/.test(j.code), `${s} code=${j?.code} ${j?.error || ""}`); const taskA = j.id, codeA = j.code;
[s, j] = await call("POST", "/api/design-tasks", { customer_id: 2, designer_id: 4, title: "方案 B" });
check("第二个任务编号递增", s === 200 && j.ok && j.code !== codeA, `${s} code=${j?.code} ${j?.error || ""}`); const taskB = j.id;
[s, j] = await call("GET", "/api/design-tasks");
check("老板看全部任务", s === 200 && j.rows.length === 2, `${s} ${j?.rows?.length} 行`);

check("张三登录", await login("zhangsan"));
[s, j] = await call("POST", `/api/design-tasks/${taskA}/submit`, {});
check("未接单不能提交", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/design-tasks/${taskA}/accept`, {});
check("设计师接单", s === 200 && j.status === "accepted", `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/design-tasks/${taskA}/start`, {});
check("开始设计", s === 200 && j.status === "in_progress", `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/design-tasks/${taskA}/submit`, {});
check("提交方案待确认", s === 200 && j.status === "confirm_pending", `${s} ${j?.error || ""}`);

check("老板登录", await login("laoban"));
[s, j] = await call("POST", `/api/design-tasks/${taskB}/confirm`, {});
check("未提交不能确认", s === 400, `${s} ${j?.error || ""}`);

/* ---------- 方案版本 ---------- */
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
[s, j] = await call("POST", "/api/upload", { data: "data:image/png;base64," + png, cid: 2 });
check("上传方案文件", s === 200 && !!j.key, `${s} ${j?.error || ""}`); const key = j.key;
[s, j] = await call("POST", `/api/design-tasks/${taskA}/versions`, { file_key: key, note: "初稿" });
check("发布方案 V1", s === 200 && j.version === 1, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/design-tasks/${taskA}/versions`, { file_key: key, note: "按客户意见调整柜体" });
check("发布方案 V2（版本递增）", s === 200 && j.version === 2, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/design-tasks/${taskA}/versions`);
check("方案版本列表保留两版", s === 200 && j.rows.length === 2 && j.rows[0].version === 2 && j.rows[1].version === 1, `${s} ${j?.rows?.length} 版`);

/* ---------- 确认 / 完成 ---------- */
[s, j] = await call("POST", `/api/design-tasks/${taskA}/confirm`, {});
check("老板确认方案", s === 200 && j.status === "confirmed", `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/design-tasks/${taskA}/finish`, {});
check("任务完成", s === 200 && j.status === "done", `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/design-tasks?status=done");
check("完成时写入 finished_at", s === 200 && j.rows.length === 1 && !!j.rows[0].finished_at, `${s} finished_at=${j?.rows?.[0]?.finished_at}`);
[s, j] = await call("POST", `/api/design-tasks/${taskA}/accept`, {});
check("已完成任务不能再接单（非法流转）", s === 400, `${s} ${j?.error || ""}`);

/* ---------- 数据范围 ---------- */
check("张三登录", await login("zhangsan"));
[s, j] = await call("GET", "/api/design-tasks");
check("设计师只能看自己的任务", s === 200 && j.rows.length === 1 && j.rows[0].id === taskA, `${s} ${j?.rows?.length} 行`);
check("王五登录", await login("wangwu"));
[s, j] = await call("GET", "/api/design-tasks");
check("无关销售看不到任务", s === 200 && j.rows.length === 0, `${s} ${j?.rows?.length} 行`);

/* ---------- 无权限账号 ---------- */
check("老板登录", await login("laoban"));
[s, j] = await call("POST", "/api/users", { username: "caiwu_smoke", name: "财务测试", password: "123456", role: "finance" });
check("创建财务测试账号", s === 200 && j.ok, `${s} ${j?.error || ""}`);
check("财务账号登录", await loginAs("caiwu_smoke", "123456"));
[s, j] = await call("POST", "/api/design-tasks", { customer_id: 2, designer_id: 3, title: "越权建任务" });
check("无权限账号不能建任务", s === 403, `${s} ${j?.error || ""}`);

/* ---------- 老板全量 / 修改 ---------- */
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/design-tasks");
check("老板看全部任务（不受数据范围限制）", s === 200 && j.rows.length === 2, `${s} ${j?.rows?.length} 行`);
[s, j] = await call("PATCH", `/api/design-tasks/${taskB}`, { due_at: "2026-12-31", note: "客户想改布局" });
check("修改任务截止日/备注", s === 200 && j.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/measure-visits/${vid}`, { visit_at: "2026-12-21 10:00", measurer_id: 4, note: "改约到周四" });
check("修改量房时间/人员/备注", s === 200 && j.ok, `${s} ${j?.error || ""}`);

srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);