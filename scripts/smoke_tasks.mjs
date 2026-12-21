// 任务中心冒烟测试：把仓库复制到临时目录 → 在副本 index.js 接入 tasks 路由（仓库的 index.js 不动）
// → 从副本目录起 server.js 走真实 HTTP → 逐项验证接口；幂等（spawnAutoTasks）直接 import 仓库 src/tasks.js，
// 用副本库 adapter/db.js 打开 D1Database 来跑。测试账号只用 seed 生成的临时库。
// 用法：node scripts/smoke_tasks.mjs   （端口 18798）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18798;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-tasks-"));
const app = path.join(tmp, "app"), data = path.join(tmp, "data");
const nmLink = path.join(app, "node_modules");

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => {
  // 先拆掉 node_modules 的 junction，再删临时目录，绝不递归进仓库的 node_modules
  try { fs.unlinkSync(nmLink); } catch { try { fs.rmdirSync(nmLink); } catch { } }
  for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } }
};
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 复制仓库（不含 .git / node_modules / data / backups），node_modules 用 junction 指回仓库
fs.cpSync(ROOT, app, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules|data|backups|test-data[^\\/]*)([\\/]|$)/.test(src) });
fs.symlinkSync(path.join(ROOT, "node_modules"), nmLink, "junction");

// 2. 副本 index.js 接入 tasks 路由：import 加在 timelineRoutes 之后，dispatch 加在 if (tln) 之后
const idxFile = path.join(app, "src", "index.js");
let idx = fs.readFileSync(idxFile, "utf8");
const IMP = 'import { timelineRoutes } from "./timeline.js";';
const DISP = "if (tln) return tln;";
if (!idx.includes(IMP) || !idx.includes(DISP)) { console.error("副本 index.js 缺少接入锚点"); process.exit(1); }
if (!idx.includes('taskRoutes')) {
  idx = idx.replace(IMP, IMP + '\nimport { taskRoutes } from "./tasks.js";')
  .replace(DISP, DISP + '\n  const tsk = await taskRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });\n  if (tsk) return tsk;');
}
fs.writeFileSync(idxFile, idx);

// 3. 初始化演示库（含 023 任务表迁移）
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: app, env: { ...process.env, DATA_DIR: data }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
check("迁移 023_tasks.sql 已执行", /023_tasks\.sql/.test(init.stdout || ""), (init.stdout || "").trim().split("\n").pop());
const acc = fs.readFileSync(path.join(data, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 4. 造一个财务账号（无建任务权限）；seed 账号已由 init 回填 employees（在职），可直接当负责人
{
  const db = new DatabaseSync(path.join(data, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const salt = crypto.randomBytes(16);
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(80,'tk_fin','财务小赵','finance',?,?,0,1,datetime('now'))")
    .run(b64(crypto.pbkdf2Sync("pw123456", salt, 100000, 32, "sha256")), b64(salt));
  db.close();
}

// 5. 从副本目录启动服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], {
  cwd: app,
  env: { ...process.env, DATA_DIR: data, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" },
  stdio: ["ignore", "pipe", "pipe"],
});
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
const loginAs = async (u, p) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: p }); return s === 200; };
const login = (u) => loginAs(u, pw(u));
const dayCN = (d = 0) => new Date(Date.now() + 8 * 3600e3 - d * 86400e3).toISOString().slice(0, 10);

let s, j;
check("老板登录", await login("laoban"));

/* ---------- 自动任务规则 ---------- */
[s, j] = await call("GET", "/api/task-rules");
check("规则列表预置 12 条且可管理", s === 200 && j?.rows?.length === 12 && j?.can_manage === true, `${s} ${j?.rows?.length} 条`);
check("预置 customer_assigned=首次跟进/3 天", (j?.rows || []).some((r) => r.event === "customer_assigned" && r.title === "首次跟进" && Number(r.due_days) === 3));
check("预置 install_issue=售后及补件/1 天、part_arrived=重新安装/2 天", (j?.rows || []).some((r) => r.event === "install_issue" && r.title === "售后及补件" && Number(r.due_days) === 1) && (j?.rows || []).some((r) => r.event === "part_arrived" && r.title === "重新安装"));
const rid = (j?.rows || []).find((r) => r.event === "customer_assigned")?.id;
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, { due_days: 5, title: "首次跟进（改）", enabled: 0 });
check("修改规则 标题 / 天数 / 停用", s === 200 && j?.rule?.due_days === 5 && j?.rule?.title === "首次跟进（改）" && Number(j?.rule?.enabled) === 0, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, { due_days: 400 });
check("天数超范围被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, { due_days: -1 });
check("天数为负被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, { title: "" });
check("空标题被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, {});
check("空修改被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", "/api/task-rules/999", { due_days: 1 });
check("不存在的规则 404", s === 404, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, { enabled: true, due_days: 3, title: "首次跟进" });
check("重新启用并恢复规则", s === 200 && Number(j?.rule?.enabled) === 1 && j?.rule?.due_days === 3, `${s} ${j?.error || ""}`);

/* ---------- 手工新建 + 列表 ---------- */
const yesterday = dayCN(1), tomorrow = dayCN(-1);
[s, j] = await call("GET", "/api/assignees");
check("人员列表含在职的张三 / 李四", s === 200 && (j?.rows || []).some((u) => u.id === 3) && (j?.rows || []).some((u) => u.id === 4), `${s} ${j?.rows?.length} 人`);
[s, j] = await call("POST", "/api/tasks", { title: "联系蔡悦确认量房时间", customer_id: 1, owner_id: 3, due_at: yesterday, priority: "high", note: "客户白天不方便接电话" });
check("手工新建任务（指派张三、昨天截止）", s === 200 && j?.ok && j?.id > 0 && j?.status === "pending", `${s} ${j?.error || ""}`);
const t1 = j?.id, code1 = j?.code || "";
check("任务编号 RW+yyyymm+3 位序号", /^RW\d{6}\d{3}$/.test(code1), code1);
[s, j] = await call("POST", "/api/tasks", { title: "给李四的方案深化", customer_id: 1, owner_id: 4, due_at: tomorrow });
const t2 = j?.id;
check("再建一个明天截止的任务给李四", s === 200 && !!t2, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/tasks", { title: "老板自己的任务", due_at: tomorrow });
const t3 = j?.id;
check("不填负责人默认本人", s === 200 && !!t3, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/tasks", { title: "协同任务", owner_id: 3, collaborators: [4, 3, "x"] });
const t4 = j?.id;
[s, j] = await call("POST", "/api/tasks", { title: "李四不能碰的任务", owner_id: 3 });
const t6 = j?.id;
check("带协同人建任务", s === 200 && !!t4 && !!t6, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/tasks", { title: "" });
check("空标题被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/tasks", { title: "x", owner_id: 99 });
check("负责人不是在职员工被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/tasks", { title: "x", customer_id: 999 });
check("客户不存在 404", s === 404, `${s} ${j?.error || ""}`);

[s, j] = await call("GET", "/api/tasks?scope=all");
const rows = j?.rows || [];
const r1 = rows.find((r) => r.id === t1), r2 = rows.find((r) => r.id === t2), r3 = rows.find((r) => r.id === t3), r4 = rows.find((r) => r.id === t4);
check("老板 scope=all 看全部", s === 200 && j?.scope === "all" && j?.can_all === true && rows.length >= 4, `${s} ${rows.length} 行`);
check("超期任务 overdue=true 且 status 不变", r1?.overdue === true && r1?.status === "pending", JSON.stringify({ o: r1?.overdue, s: r1?.status }));
check("未到期任务 overdue=false", r2?.overdue === false);
check("任务带客户名 / 负责人名", r1?.customer_name === "蔡悦" && r1?.owner_name === "张三", `${r1?.customer_name}/${r1?.owner_name}`);
check("默认负责人=创建人", r3?.owner_id === 1 && r3?.owner_name === "老板", `${r3?.owner_id}`);
check("协同人去重、过滤非法值并排除负责人", Array.isArray(r4?.collaborators) && r4.collaborators.length === 1 && r4.collaborators[0] === 4, JSON.stringify(r4?.collaborators));
[s, j] = await call("GET", `/api/tasks?scope=all&status=pending&customer_id=1`);
check("按状态 + 客户筛选", s === 200 && (j?.rows || []).length === 2 && (j?.rows || []).every((r) => r.status === "pending" && r.customer_id === 1), `${s} ${j?.rows?.length} 行`);
[s, j] = await call("GET", "/api/tasks?status=weird");
check("非法状态 400", s === 400, `${s} ${j?.error || ""}`);

/* ---------- 数据范围：销售只看自己的；无权限 scope=all 降级 ---------- */
check("张三登录", await login("zhangsan"));
[s, j] = await call("GET", "/api/tasks?scope=all");
check("无权限 scope=all 自动降级为 mine", s === 200 && j?.scope === "mine" && j?.can_all === false, `${s} scope=${j?.scope}`);
check("张三只看到自己负责 / 协同的任务", (j?.rows || []).some((r) => r.id === t1) && !(j?.rows || []).some((r) => r.id === t2) && (j?.rows || []).some((r) => r.id === t4), `${(j?.rows || []).length} 行`);
[s, j] = await call("GET", "/api/task-rules");
check("销售看规则 can_manage=false", s === 200 && j?.can_manage === false);
[s, j] = await call("PATCH", `/api/task-rules/${rid}`, { due_days: 9 });
check("销售改规则 403", s === 403, `${s} ${j?.error || ""}`);

/* ---------- 全流程流转 ---------- */
[s, j] = await call("POST", `/api/tasks/${t1}/start`);
check("未接单不能开始", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/accept`);
check("接单 pending→accepted", s === 200 && j?.status === "accepted", `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/accept`);
check("重复接单被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/start`);
check("开始 accepted→doing", s === 200 && j?.status === "doing", `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/complete`, { note: "已电话确认周日下午量房" });
check("完成 doing→confirm（提交待确认）", s === 200 && j?.status === "confirm", `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/complete`);
check("非创建人 / 无派单权不能确认完成 403", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t4}/accept`);
check("协同人可以接单", s === 200 && j?.status === "accepted", `${s} ${j?.error || ""}`);

check("李四登录", await login("lisi"));
[s, j] = await call("GET", "/api/tasks?scope=mine");
check("李四看不到张三单独负责的任务", !(j?.rows || []).some((r) => r.id === t1) && (j?.rows || []).some((r) => r.id === t2), `${(j?.rows || []).length} 行`);
[s, j] = await call("POST", `/api/tasks/${t6}/accept`);
check("非负责人 / 非协同不能接单 403", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t6}/transfer`, { owner_id: 4, note: "x" });
check("非负责人 / 非协同不能转交 403", s === 403, `${s} ${j?.error || ""}`);

/* ---------- 转交 ---------- */
[s, j] = await call("POST", `/api/tasks/${t2}/transfer`, { owner_id: 3 });
check("转交缺说明被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t2}/transfer`, { owner_id: 4, note: "我休假" });
check("转交给自己被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t2}/transfer`, { owner_id: 99, note: "x" });
check("转交给非在职员工被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t2}/transfer`, { owner_id: 3, note: "我这两天休假，请帮忙跟进" });
check("转交成功：换负责人并回到待接收", s === 200 && j?.status === "pending" && j?.owner_id === 3, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/tasks?scope=mine");
check("转交后原负责人不再看到该任务", !(j?.rows || []).some((r) => r.id === t2), `${(j?.rows || []).length} 行`);
[s, j] = await call("GET", "/api/messages");
check("转交不给自己发消息", !(j?.rows || []).some((r) => r.kind === "task" && /转交给你/.test(r.title || "")));

check("张三登录", await login("zhangsan"));
[s, j] = await call("GET", "/api/messages");
check("新负责人收到转交站内消息", s === 200 && (j?.rows || []).some((r) => r.kind === "task" && r.title === "任务转交给你：给李四的方案深化" && r.next_step === "接收并处理"), JSON.stringify((j?.rows || []).filter((r) => r.kind === "task").map((r) => r.title)));
[s, j] = await call("GET", "/api/tasks?scope=mine");
const rt = (j?.rows || []).find((r) => r.id === t2);
check("新负责人在「我的任务」里看到转交来的任务", rt?.owner_id === 3 && rt?.status === "pending", JSON.stringify(rt && { o: rt.owner_id, s: rt.status }));

/* ---------- 取消 ---------- */
[s, j] = await call("POST", "/api/tasks", { title: "张三自己的任务", due_at: yesterday });
const t5 = j?.id;
check("销售可给自己建任务", s === 200 && !!t5, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t5}/cancel`, { note: "客户取消" });
check("取消 pending→cancelled", s === 200 && j?.status === "cancelled", `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/tasks?scope=mine");
check("已取消任务不再标超期", (j?.rows || []).find((r) => r.id === t5)?.overdue === false);
[s, j] = await call("POST", `/api/tasks/${t5}/accept`);
check("已取消任务不能接单", s === 400, `${s} ${j?.error || ""}`);

/* ---------- 老板确认完成 ---------- */
check("老板重新登录", await login("laoban"));
[s, j] = await call("POST", `/api/tasks/${t1}/complete`);
check("创建人确认完成 confirm→done", s === 200 && j?.status === "done", `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/tasks?scope=all&status=done");
const rd = (j?.rows || []).find((r) => r.id === t1);
check("已完成任务：只按 done 筛出、不再标超期", (j?.rows || []).length === 1 && rd?.overdue === false && !!rd?.done_at, `${(j?.rows || []).length} 行`);
[s, j] = await call("POST", `/api/tasks/${t1}/complete`);
check("已完成不能再完成", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/cancel`);
check("已完成不能取消", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/tasks/${t1}/transfer`, { owner_id: 4, note: "x" });
check("已完成不能转交", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/tasks/999/accept");
check("不存在的任务 404", s === 404, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/messages");
check("创建人收到「待确认」站内消息", (j?.rows || []).some((r) => r.kind === "task" && r.title === "任务待确认：联系蔡悦确认量房时间" && r.next_step === "确认完成"), JSON.stringify((j?.rows || []).filter((r) => r.kind === "task").map((r) => r.title)));

/* ---------- 财务：无建任务权限 ---------- */
check("财务账号登录", await loginAs("tk_fin", "pw123456"));
[s, j] = await call("POST", "/api/tasks", { title: "财务建任务" });
check("无 project.edit / cust.edit 不能建任务 403", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/tasks?scope=all");
check("财务 scope=all 降级为 mine", s === 200 && j?.scope === "mine", `${s} scope=${j?.scope}`);

/* ---------- 未登录 ---------- */
cookie = "";
[s, j] = await call("GET", "/api/tasks");
check("未登录 401", s === 401, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/task-rules");
check("未登录看规则 401", s === 401, `${s} ${j?.error || ""}`);

/* ---------- 业务钩子：客户分配 / 定金 → 自动任务（走真实 HTTP） ---------- */
{
  await login("laoban");
  const [sc, cj] = await call("GET", "/api/customers?scope=all&q=&page=1");
  const cust = ((cj && cj.rows) || []).find((c) => Number(c.owner_id) !== 0 && c.owner_name === "张三") || ((cj && cj.rows) || [])[0];
  check("钩子：找到一个客户用于分配", !!cust, cust ? `#${cust.id} ${cust.name} 负责人 ${cust.owner_name}` : "");
  if (cust) {
    const [, uj] = await call("GET", "/api/assignees");
    const target = ((uj && uj.rows) || []).find((u) => u.name === "王五") || ((uj && uj.rows) || []).find((u) => u.id !== cust.owner_id);
    const [as] = await call("POST", `/api/customers/${cust.id}/assign`, { owner_id: target ? target.id : 0, reason: "冒烟：自动任务" });
    check("钩子：分配客户成功", as === 200, `${as}`);
    const [as2] = await call("POST", `/api/customers/${cust.id}/assign`, { owner_id: target ? target.id : 0, reason: "冒烟：重复分配" });
    check("钩子：重复分配不报错", as2 === 200, `${as2}`);
    if (target && pw("wangwu")) {
      await login("wangwu");
      const [ts, tj] = await call("GET", "/api/tasks?scope=mine");
      const mine = ((tj && tj.rows) || []).filter((t) => Number(t.customer_id) === Number(cust.id));
      check("钩子：新负责人收到「首次跟进」自动任务且只有 1 条", mine.length === 1 && /首次跟进/.test(mine[0].title), `${mine.length} 条`);
    }
    await login("laoban");
    const [ps] = await call("POST", `/api/customers/${cust.id}/payments`, { amount: 1000, kind: "定金", method: "银行转账" });
    check("钩子：登记定金成功", ps === 200, `${ps}`);
    const [ts2, tj2] = await call("GET", `/api/tasks?scope=all`);
    const dep = ((tj2 && tj2.rows) || []).filter((t) => Number(t.customer_id) === Number(cust.id) && /深化/.test(t.title));
    check("钩子：定金后生成「方案深化」任务且只有 1 条", dep.length === 1, `${dep.length} 条`);
  }
}

/* ---------- 关库后直查：日志 / 审计 / 消息 ---------- */
srv.kill();
await new Promise((r) => srv.once("exit", r));
{
  const db = new DatabaseSync(path.join(data, "crm.db"));
  const logs = db.prepare("SELECT action,user_id,note FROM task_logs WHERE task_id=? ORDER BY id").all(t1);
  check("全流程写 task_logs（create/accept/start/complete/complete）", logs.map((l) => l.action).join(",") === "create,accept,start,complete,complete" && logs.every((l) => l.user_id), JSON.stringify(logs.map((l) => l.action)));
  const tl = db.prepare("SELECT note FROM task_logs WHERE task_id=? AND action='transfer'").get(t2);
  check("转交日志记录新负责人与说明", !!tl && /张三/.test(tl.note) && /休假/.test(tl.note), tl?.note);
  const n = Number(db.prepare("SELECT COUNT(*) n FROM audit WHERE entity='task'").get().n);
  check("任务操作写入审计", n >= 10, `${n} 条`);
  const nr = Number(db.prepare("SELECT COUNT(*) n FROM audit WHERE entity='task_rule'").get().n);
  check("规则修改写入审计", nr >= 2, `${nr} 条`);
  const msgs = db.prepare("SELECT to_id,title FROM messages WHERE kind='task' ORDER BY id").all();
  check("站内消息：转交→新负责人、待确认→创建人、已完成→负责人", msgs.some((m) => m.to_id === 3 && /转交给你/.test(m.title)) && msgs.some((m) => m.to_id === 1 && /待确认/.test(m.title)) && msgs.some((m) => m.to_id === 3 && /已完成/.test(m.title)), JSON.stringify(msgs));
  db.close();
}

/* ---------- 幂等：直接 import 仓库 src/tasks.js，用副本库 adapter/db.js 打开 D1Database ---------- */
const { D1Database } = await import(pathToFileURL(path.join(app, "adapter", "db.js")).href);
const { spawnAutoTasks } = await import(pathToFileURL(path.join(ROOT, "src", "tasks.js")).href);
{
  const db = new D1Database(path.join(data, "crm.db"));
  const bound = {
    all: async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results,
    one: (sql, ...a) => db.prepare(sql).bind(...a).first(),
    run: (sql, ...a) => db.prepare(sql).bind(...a).run(),
  };
  const NOW = "2026-12-17T10:00:00+08:00";
  const a = await spawnAutoTasks(bound, "customer_assigned", { owner_id: 3, customer_id: 1, created_by: 1, note: "新客户首次跟进" }, NOW);
  check("自动任务首次生成", a.created === true && a.id > 0, JSON.stringify(a));
  const b = await spawnAutoTasks(bound, "customer_assigned", { owner_id: 4, customer_id: 1, created_by: 1, title: "换个标题也不会重复" }, NOW);
  check("同一 event_key 第二次不重复（幂等）", b.created === false && b.id === a.id, JSON.stringify(b));
  const row = await bound.one("SELECT * FROM tasks WHERE id=?", a.id);
  check("自动任务按规则取标题 / 到期日，type=事件名", row?.title === "首次跟进" && row?.due_at === "2026-12-20" && row?.type === "customer_assigned" && row?.event_key === "customer_assigned:1:0:0" && Number(row?.owner_id) === 3 && Number(row?.created_by) === 1, JSON.stringify({ t: row?.title, d: row?.due_at, k: row?.event_key }));
  const c = await spawnAutoTasks(bound, "customer_assigned", { owner_id: 3, customer_id: 1, project_id: 7, factory_order_id: 55, created_by: 1 }, NOW);
  const rc = c.id ? await bound.one("SELECT event_key FROM tasks WHERE id=?", c.id) : null;
  check("不同项目 / 工厂单（event_key 不同）生成新任务", c.created === true && c.id !== a.id && rc?.event_key === "customer_assigned:1:7:55", JSON.stringify(rc));
  await bound.run("UPDATE task_rules SET enabled=0 WHERE event='measure_booked'");
  const d = await spawnAutoTasks(bound, "measure_booked", { owner_id: 3, customer_id: 1, created_by: 1 }, NOW);
  check("规则停用则不生成", d.created === false && d.id === 0, JSON.stringify(d));
  const e = await spawnAutoTasks(bound, "unknown_event", { owner_id: 3, customer_id: 2, created_by: 1 }, NOW);
  const re = e.id ? await bound.one("SELECT due_at,title FROM tasks WHERE id=?", e.id) : null;
  check("未知事件：默认启用、3 天到期、标题取事件名", e.created === true && re?.due_at === "2026-12-20" && re?.title === "unknown_event", JSON.stringify(re));
  const cnt = await bound.one("SELECT COUNT(*) n FROM tasks WHERE event_key='customer_assigned:1:0:0'");
  check("库里同一业务事件只有 1 条任务", Number(cnt?.n) === 1, `${cnt?.n} 条`);
  const nm = await bound.one("SELECT COUNT(*) n FROM messages WHERE kind='task' AND event_key LIKE 'task_spawn:%'");
  check("自动生成的任务给负责人发了站内消息", Number(nm?.n) >= 2, `${nm?.n} 条`);
  db.close();
}

console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
