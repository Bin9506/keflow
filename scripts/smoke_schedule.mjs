// 安装排期日历冒烟测试：把仓库复制到临时目录 → 在副本 src/index.js 里接入 scheduleRoutes → 起 server.js 走真实 HTTP。
// 说明：任务约定不改 src/index.js，所以路由接入只发生在临时副本里；端口 18862。
// 用法：node scripts/smoke_schedule.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18862;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-sched-"));
const app = path.join(tmp, "app");          // 仓库副本（含接入 scheduleRoutes 的 index.js）
const DATA_DIR = path.join(tmp, "data");
fs.mkdirSync(app);

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 复制仓库运行所需文件到临时目录（src / public / adapter / init / migrations / schema / seed / server.js）
for (const f of ["src", "public", "adapter", "init", "migrations"]) fs.cpSync(path.join(ROOT, f), path.join(app, f), { recursive: true });
for (const f of ["schema.sql", "seed.sql", "server.js", "package.json"]) fs.copyFileSync(path.join(ROOT, f), path.join(app, f));

// 2. 在副本 index.js 里接入排期路由（真实接入方式：import + dispatch，紧跟时间轴路由）
{
  const file = path.join(app, "src", "index.js");
  let s = fs.readFileSync(file, "utf8");
  const imp = 'import { timelineRoutes } from "./timeline.js";';
  const disp = "if (tln) return tln;";
  if (!s.includes(imp) || !s.includes(disp)) { console.error("副本 index.js 未找到接入点（import timelineRoutes / if (tln) return tln;）"); process.exit(1); }
if (!s.includes('scheduleRoutes')) {
  s = s.replace(imp, imp + '\nimport { scheduleRoutes } from "./schedule.js";');
  s = s.replace(disp, disp + '\n  const sch = await scheduleRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });\n  if (sch) return sch;');
}
  fs.writeFileSync(file, s);
  check("副本 index.js 接入 scheduleRoutes", s.includes('scheduleRoutes({ req, env, url, p, m, me') && s.includes('import { scheduleRoutes }'), "import + dispatch 各 1 处");
}

// 3. node_modules（仓库已安装）用目录联接带进副本，server.js 才能加载 node-cron
{
  const nm = path.join(ROOT, "node_modules");
  if (fs.existsSync(nm)) {
    try { fs.symlinkSync(nm, path.join(app, "node_modules"), "junction"); }
    catch { fs.symlinkSync(nm, path.join(app, "node_modules"), "dir"); }
  } else { console.error("仓库缺少 node_modules，请先在仓库执行 npm ci"); process.exit(1); }
}

// 4. 初始化演示库（从副本目录执行，迁移 / seed 都来自副本）
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: app, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban") || !pw("zhangsan")) { console.error("初始账号.txt 缺少 laoban / zhangsan"); process.exit(1); }

// 5. 造一个财务账号（finance 角色：没有 cust.see_phone / cust.see_address，也没有 project.view_all）用于脱敏与数据范围对照
{
  const db = new DatabaseSync(path.join(DATA_DIR, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const salt = crypto.randomBytes(16);
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))")
    .run(70, "sch_fin", "财务测试", "finance", b64(crypto.pbkdf2Sync("pw123456", salt, 100000, 32, "sha256")), b64(salt));
  db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(70, "finance");
  db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))")
    .run("E0070", "财务测试", 70, "finance");
  db.close();
}

// 6. 启动服务（从副本目录），等 /api/health
const srv = spawn(process.execPath, ["server.js"], {
  cwd: app,
  env: { ...process.env, DATA_DIR, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" },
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
const call = async (mth, p, body, headers = {}) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const login = async (u, pass) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pass || pw(u) }); return s === 200; };

// ---------- 造数据 ----------
// D1 周二 / D2 周三（同一周：2027-03-01 ~ 03-07）；超期用 2026-01-10（早于今天）
const D1 = "2027-03-02", D2 = "2027-03-03", PAST = "2026-01-10";
let s, j;
check("老板登录", await login("laoban"));
const mk = async (cid, name, owner, installer, phone, at, addr = "测试地址 1 号楼 101") => {
  const [s1, j1] = await call("POST", `/api/customers/${cid}/projects`, { name, install_address: addr, owner_id: owner });
  if (s1 !== 200) return { err: `${s1} ${j1?.error || ""}` };
  const [s2, j2] = await call("POST", `/api/projects/${j1.id}/install-plan`, { installer_name: installer, installer_phone: phone, install_at: at });
  return s2 === 200 ? { id: j1.id } : { err: `install-plan ${s2} ${j2?.error || ""}` };
};
const A = await mk(1, "排期A-厨房", 1, "王师傅", "13800001111", D1 + "T09:30");
const Bp = await mk(1, "排期B-衣柜", 1, "王师傅", "13800001111", D1 + "T14:00");
const C = await mk(1, "排期C-阳台", 1, "李师傅", "13800002222", D1 + "T10:00");
const Dd = await mk(2, "排期D-书房", 4, "赵师傅", "13800003333", D2 + "T09:00");
const E = await mk(2, "排期E-全屋", 70, "钱师傅", "13900002222", D1 + "T08:00", "建邺区江东中路 100 号 3 幢 1801");
const F = await mk(5, "排期F-超期", 1, "孙师傅", "13800005555", PAST + "T09:00");
const G = await mk(1, "排期G-已进场", 1, "周师傅", "13800006666", "2026-05-01T09:00");
check("造 7 个带安装安排的项目", [A, Bp, C, Dd, E, F, G].every((x) => x.id), JSON.stringify([A, Bp, C, Dd, E, F, G].filter((x) => x.err)));
// G 的客户（蔡悦）有 2026-12-11 的进场记录，晚于约定 2026-05-01 → 已进场，不算超期

// ---------- 区间查询 ----------
[s, j] = await call("GET", `/api/schedule?from=2027-03-01&to=2027-03-07&view=week`);
check("周区间查询 200", s === 200 && Array.isArray(j?.rows), `${s} ${j?.error || ""}`);
check("区间内项目 = A/B/C/E（3-02）+ D（3-03），不含超期 F 与已进场 G", s === 200 && j.rows.length === 5 && [A, Bp, C, E, Dd].every((x) => j.rows.some((r) => r.id === x.id)) && !j.rows.some((r) => r.id === F.id || r.id === G.id), `${j?.rows?.length} 行`);
check("项目带客户名 / 阶段名 / 师傅 / 电话 / 进场时间 / 是否已进场", s === 200 && j.rows.every((r) => r.customer_name && r.stage_name && r.install_at && r.installer_name && r.installer_phone && typeof r.entered === "boolean" && r.status === "active"), JSON.stringify(j.rows?.[0]));
check("按日聚合计数：03-02 → 4，03-03 → 1", s === 200 && JSON.stringify(j.days) === JSON.stringify([{ date: D1, count: 4 }, { date: D2, count: 1 }]), JSON.stringify(j.days));
check("view 原样返回", s === 200 && j.view === "week" && j.total === 5, `${j.view}/${j.total}`);

[s, j] = await call("GET", `/api/schedule?from=2027-03-01&to=2027-03-31&view=month`);
check("月视图：区间总 5 单，03-02 聚合 4", s === 200 && j.total === 5 && j.days.find((x) => x.date === D1)?.count === 4, `${j?.total} / ${JSON.stringify(j?.days)}`);

[s, j] = await call("GET", `/api/schedule?from=2027-03-02&to=2027-03-02&view=day`);
check("日视图：只含当天 4 单", s === 200 && j.rows.length === 4 && j.view === "day", `${s} ${j.rows?.length} 行`);

[s, j] = await call("GET", `/api/schedule?from=2027-04-01&to=2027-04-07`);
check("空区间：rows / days 为空，total=0", s === 200 && j.total === 0 && j.rows.length === 0 && j.days.length === 0, `${s} ${j?.total}`);

// ---------- 参数校验 ----------
[s, j] = await call("GET", `/api/schedule?from=2027-13-01&to=2027-13-05`);
check("非法日期 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/schedule?to=2027-03-05`);
check("缺 from 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/schedule?from=2027-03-05&to=2027-03-01`);
check("from 晚于 to 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/schedule?from=2027-03-01&to=2027-03-07&view=year`);
check("非法 view 400", s === 400, `${s} ${j?.error || ""}`);

// ---------- 未登录 ----------
{ const keep = cookie; cookie = ""; [s, j] = await call("GET", `/api/schedule?from=2027-03-01&to=2027-03-07`); cookie = keep; }
check("未登录 401", s === 401, `${s} ${j?.error || ""}`);

// ---------- 数据范围：销售只看自己客户的项目 ----------
check("销售张三登录", await login("zhangsan"));
[s, j] = await call("GET", `/api/schedule?from=2027-03-01&to=2027-03-07`);
check("销售看不到非自己客户的项目（只含客户 1 的 A/B/C）", s === 200 && j.rows.length === 3 && j.rows.every((r) => r.customer_id === 1), `${s} ${j?.rows?.length} 行`);
[s, j] = await call("GET", `/api/schedule/conflicts?from=2027-03-01&to=2027-03-07`);
check("销售冲突检测同样受范围限制（王师傅 2 单仍在，钱师傅不可见）", s === 200 && j.conflict_count === 1 && j.conflicts[0].projects.every((r) => r.customer_id === 1), `${s} ${JSON.stringify(j?.conflicts?.map((c) => c.installer_name))}`);

// ---------- 脱敏：财务账号（无 see_phone / see_address）----------
check("财务账号登录", await login("sch_fin", "pw123456"));
[s, j] = await call("GET", `/api/schedule?from=2027-03-01&to=2027-03-07`);
check("财务只看自己负责的项目 E", s === 200 && j.rows.length === 1 && j.rows[0].id === E.id, `${s} ${j?.rows?.length} 行`);
check("无 see_phone → 师傅电话打码", s === 200 && j.rows[0]?.installer_phone === "139****2222", j.rows[0]?.installer_phone);
check("无 see_address → 安装地址打码", s === 200 && j.rows[0]?.install_address === "建邺区江东中…", j.rows[0]?.install_address);

// ---------- 冲突 / 超期（老板） ----------
check("老板重新登录", await login("laoban"));
[s, j] = await call("GET", `/api/schedule/conflicts?from=2027-03-01&to=2027-03-07`);
check("冲突检测 200", s === 200, `${s} ${j?.error || ""}`);
check("同师傅同日 ≥2 单：王师傅 03-02 两个项目（A、B）", s === 200 && j.conflict_count === 1 && j.conflicts[0].installer_name === "王师傅" && j.conflicts[0].date === D1 && j.conflicts[0].count === 2 && [A.id, Bp.id].every((id) => j.conflicts[0].projects.some((r) => r.id === id)), JSON.stringify(j.conflicts?.map((c) => [c.installer_name, c.date, c.count])));
check("同日不同师傅（李师傅 / 钱师傅）不算冲突", s === 200 && !j.conflicts.some((c) => c.installer_name !== "王师傅"), JSON.stringify(j.conflicts?.map((c) => c.installer_name)));
check("超期：F（约定 2026-01-10，仍进行中未进场）", s === 200 && j.overdue_count === 1 && j.overdue[0].id === F.id && j.overdue[0].days_over > 0 && j.overdue[0].entered === false, JSON.stringify(j.overdue?.map((r) => [r.name, r.days_over])));
check("已进场 / 区间内项目不算超期（G 不在超期里）", s === 200 && !j.overdue.some((r) => r.id === G.id || r.id === A.id));
[s, j] = await call("GET", `/api/schedule/conflicts?from=2027-04-01&to=2027-04-07`);
check("空区间无冲突，但超期提醒仍在", s === 200 && j.conflict_count === 0 && j.overdue_count === 1, `${j?.conflict_count}/${j?.overdue_count}`);

// ---------- 收尾 ----------
srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
