// 渠道模块接口冒烟测试：临时目录 seed → 造数据 → 复制服务到临时目录并在副本 index.js 接入渠道路由 → 起副本 server.js → 真实 HTTP 调用。
// 说明：本分支不允许改 src/index.js，所以把 server.js / adapter / init / migrations / src 复制到临时目录，只在副本里打补丁；
//       迁移（含 022）仍从仓库读取执行，保证测的是仓库里的 migrations 与 src/channels.js。端口 18798。
// 用法：node scripts/smoke_channels.mjs   （需要 node-cron：优先用仓库或兄弟目录 keflow-v2 的 node_modules，否则临时 npm 安装）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18798;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-chan-"));
const APP = path.join(tmp, "app");           // 打过补丁的服务副本

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.006;

// 1. 初始化演示库（含 022 渠道表迁移）
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 2. 造数据（直接写临时库，数值用于和 /channels/stats 对照）+ 两个测试账号
const R = { from: "2026-12-01", to: "2026-12-31" };
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const addUser = (id, username, name, role, password) => {
    const salt = crypto.randomBytes(16);
    db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))")
      .run(id, username, name, role, b64(crypto.pbkdf2Sync(password, salt, 100000, 32, "sha256")), b64(salt));
    db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))")
      .run("E00" + id, name, id, role);
    db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role);
  };
  addUser(61, "chan_sales", "渠道销售", "sales", "pw123456");
  addUser(62, "chan_noamt", "无金额账号", "hr", "pw123456");     // hr 角色没有 cust.see_amount

  db.prepare("INSERT INTO channels(id,name,type,note,active,created_at) VALUES(?,?,?,?,?,?)").run(1, "冒烟渠道A", "异业", "冒烟用", 1, "2026-12-01T00:00:00+08:00");
  db.prepare("INSERT INTO channels(id,name,type,note,active,created_at) VALUES(?,?,?,?,?,?)").run(2, "冒烟渠道B", "线上", null, 1, "2026-12-01T00:00:00+08:00");
  db.prepare("INSERT INTO channel_costs(channel_id,period,amount,note) VALUES(?,?,?,?)").run(1, "2026-12", 100000, "12 月投放");   // 1000 元
  db.prepare("INSERT INTO channel_costs(channel_id,period,amount,note) VALUES(?,?,?,?)").run(1, "2026-11", 50000, null);            // 500 元（12 月区间不含）

  const cust = db.prepare("INSERT INTO customers(id,name,channel,stage,stage_rank,max_rank,pool,owner_id,created_at,updated_at,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const T = (d) => `${d}T10:00:00+08:00`;
  cust.run(101, "渠道A-成交", "冒烟渠道A", "成交客户", 6, 6, "正常", 3, T("2026-12-02"), T("2026-12-02"), null);
  cust.run(102, "渠道A-无效", "冒烟渠道A", "新增客户", 1, 2, "无效", 3, T("2026-12-05"), T("2026-12-05"), null);
  cust.run(103, "渠道A-上月", "冒烟渠道A", "已结案", 9, 9, "正常", 4, T("2026-11-20"), T("2026-11-20"), null);
  cust.run(104, "渠道A-变更", "冒烟渠道A", "方案下单", 7, 7, "正常", 3, T("2026-12-10"), T("2026-12-10"), null);
  cust.run(105, "渠道A-回收站", "冒烟渠道A", "新增客户", 1, 1, "正常", 3, T("2026-12-15"), T("2026-12-15"), T("2026-12-16"));
  cust.run(201, "渠道B-新客", "冒烟渠道B", "意向客户", 2, 2, "正常", 4, T("2026-12-03"), T("2026-12-03"), null);
  cust.run(301, "野生渠道客户", "野生渠道", "新增客户", 1, 1, "正常", 3, T("2026-12-07"), T("2026-12-07"), null);

  const visit = db.prepare("INSERT INTO measure_visits(customer_id,visit_at,status,done_at,created_at) VALUES(?,?,?,?,?)");
  visit.run(101, T("2026-12-03"), "done", T("2026-12-03"), T("2026-12-03"));
  visit.run(102, T("2026-12-06"), "done", T("2026-12-06"), T("2026-12-06"));
  visit.run(103, T("2026-12-01"), "done", T("2026-12-01"), T("2026-12-01"));
  visit.run(104, T("2026-12-12"), "planned", null, T("2026-12-12"));    // 未完成：不计

  db.prepare("INSERT INTO quotes(customer_id,seq,category,name,amount,created_at) VALUES(?,?,?,?,?,?)").run(101, 1, "柜体", "报价行", 8000, T("2026-12-04"));
  db.prepare("INSERT INTO quote_sheets(customer_id,version,title,status,total_amount,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(101, 1, "V1", "confirmed", 10000, T("2026-12-12"), T("2026-12-12"));
  db.prepare("INSERT INTO quote_sheets(customer_id,version,title,status,total_amount,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(104, 1, "V1", "draft", 5000, T("2026-12-11"), T("2026-12-11"));

  const pay = db.prepare("INSERT INTO payments(customer_id,seq,pay_date,amount,method,kind,created_at) VALUES(?,?,?,?,?,?,?)");
  pay.run(101, 1, "2026-12-04", 3000, "银行转账", "定金", T("2026-12-04"));
  pay.run(101, 2, "2026-12-05", 2000, "微信/支付宝", "进度款", T("2026-12-05"));   // 非定金：不计
  pay.run(104, 1, "2026-11-30", 1000, "银行转账", "定金", T("2026-11-30"));       // 区间外：不计

  const kon = db.prepare("INSERT INTO contracts(customer_id,amount,sign_date,status,created_at,updated_at) VALUES(?,?,?,?,?,?)");
  kon.run(101, 10000, "2026-12-08", "active", T("2026-12-08"), T("2026-12-08"));
  kon.run(101, 888, "2026-12-02", "cancelled", T("2026-12-02"), T("2026-12-02"));    // 已取消：不计
  kon.run(102, 999, "2026-12-01", "draft", T("2026-12-01"), T("2026-12-01"));        // 草稿：不计
  kon.run(103, 7000, "2026-11-25", "done", T("2026-11-25"), T("2026-11-25"));        // 区间外：不计
  kon.run(104, 5000, "2026-12-09", "changed", T("2026-12-09"), T("2026-12-09"));
  db.close();
}

// 3. 复制服务到临时目录，副本 index.js 接入渠道路由（仓库 src/index.js 不动）
{
  fs.mkdirSync(APP, { recursive: true });
  for (const f of ["server.js", "schema.sql", "seed.sql"]) fs.copyFileSync(path.join(ROOT, f), path.join(APP, f));
  for (const d of ["src", "adapter", "init", "migrations"]) fs.cpSync(path.join(ROOT, d), path.join(APP, d), { recursive: true });
  const idx = path.join(APP, "src", "index.js");
  let src = fs.readFileSync(idx, "utf8");
  const imp = 'import { timelineRoutes } from "./timeline.js";';
  const dsp = "  if (tln) return tln;";
  if (src.split(imp).length !== 2 || src.split(dsp).length !== 2) { console.error("副本 index.js 没找到接入点（import timelineRoutes / if (tln)）"); process.exit(1); }
if (!src.includes('channelRoutes')) {
  src = src.replace(imp, imp + '\nimport { channelRoutes } from "./channels.js";');
  src = src.replace(dsp, dsp + "\n  const chn = await channelRoutes({ req, env, url, p, m, me, body, can, bad, json, audit, nowCN, all: (sql, ...a) => all(env, sql, ...a), one: (sql, ...a) => one(env, sql, ...a), run: (sql, ...a) => run(env, sql, ...a) });\n  if (chn) return chn;");
}
  fs.writeFileSync(idx, src);
  // node-cron：沿用已有依赖（不引入新依赖），找不到时临时 npm 安装到副本目录
  const cands = [process.env.KEFLOW_NODE_MODULES, path.join(ROOT, "node_modules"), path.resolve(ROOT, "..", "keflow-v2", "node_modules")].filter(Boolean);
  const nm = cands.find((d) => fs.existsSync(path.join(d, "node-cron", "package.json")));
  if (nm) fs.cpSync(nm, path.join(APP, "node_modules"), { recursive: true });   // node-cron 还依赖 uuid，整包复制（不建 junction，便于清理）
  else {
    const r = spawnSync("npm", ["install", "--no-save", "--no-audit", "--no-fund", "node-cron@3.0.3"], { cwd: APP, encoding: "utf8", shell: true });
    if (r.status !== 0) { console.error("缺少 node-cron，自动安装失败。请在仓库根执行：npm install --no-save node-cron@3.0.3\n" + (r.stderr || r.stdout)); process.exit(1); }
  }
}

// 4. 起服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], {
  cwd: APP,
  env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" },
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
const stats = async (from, to) => { const [s, j] = await call("GET", `/api/channels/stats?from=${from}&to=${to}`); return [s, j]; };
const rowOf = (j, name) => (j?.rows || []).find((r) => r.name === name);

let s, j;
check("老板登录", await login("laoban"));

/* ---- 权限：销售（无设置权）---- */
check("销售登录", await loginAs("chan_sales", "pw123456"));
[s, j] = await call("GET", "/api/channels");
check("销售能看渠道列表（登录即可）", s === 200 && Array.isArray(j?.rows) && j?.can_manage === 0, `${s} can_manage=${j?.can_manage}`);
[s, j] = await call("POST", "/api/channels", { name: "销售私建" });
check("销售新增渠道被拒 403", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", "/api/channels/1", { note: "私改" });
check("销售编辑渠道被拒 403", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/channels/1/costs", { period: "2026-12", amount: 1 });
check("销售登记费用被拒 403", s === 403, `${s} ${j?.error || ""}`);

/* ---- 渠道 CRUD（老板）---- */
check("老板重新登录", await login("laoban"));
[s, j] = await call("GET", "/api/channels");
check("老板看渠道列表含 can_manage", s === 200 && j?.can_manage === 1 && rowOf({ rows: j?.rows }, "冒烟渠道A")?.costs?.length === 2, `${s}`);
[s, j] = await call("POST", "/api/channels", { name: "冒烟渠道C", type: "线上", note: "接口新建" });
const cC = j?.id;
check("新增渠道", s === 200 && j?.ok && cC > 0, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/channels", { name: "冒烟渠道C" });
check("重名渠道被拒 409", s === 409, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/channels", { name: "  " });
check("空名称被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/channels/${cC}`, { type: "异业", active: 0, note: "改过了" });
check("编辑渠道（类型 / 停用 / 备注）", s === 200 && j?.channel?.type === "异业" && j?.channel?.active === 0 && j?.channel?.note === "改过了", `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/channels/${cC}`, { name: "冒烟渠道A" });
check("改成已有名称被拒 409", s === 409, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", "/api/channels/999999", { note: "x" });
check("编辑不存在渠道 404", s === 404, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/channels");
check("列表反映编辑结果", s === 200 && rowOf(j, "冒烟渠道C")?.active === 0, `${s}`);

/* ---- 统计：与手工插入的数据一致（区间 2026-12）---- */
[s, j] = await stats(R.from, R.to);
const A = rowOf(j, "冒烟渠道A"), Bc = rowOf(j, "冒烟渠道B"), U = rowOf(j, "未匹配渠道"), T = j?.total;
check("统计接口 200", s === 200 && Array.isArray(j?.rows), `${s} ${j?.error || ""}`);
check("渠道A 新增 3 / 有效 2（有效排除无效；回收站不计）", A?.new_customers === 3 && A?.valid_customers === 2, `新增 ${A?.new_customers} 有效 ${A?.valid_customers}`);
check("渠道A 量房 3（只算已完成，含区间内完成的上月客户）", A?.visits === 3, `${A?.visits}`);
check("渠道A 报价 2（quotes 与 quote_sheets 按客户去重）", A?.quotes === 2, `${A?.quotes}`);
check("渠道A 定金 1（只算 kind=定金 且日期在区间）", A?.deposits === 1, `${A?.deposits}`);
check("渠道A 成交 2 单 / 15000 元（active+changed，草稿/取消/区间外不计）", A?.deals === 2 && near(A?.deal_amount, 15000), `${A?.deals} 单 ${A?.deal_amount}`);
check("渠道A 成交率 100%", near(A?.win_rate, 100), `${A?.win_rate}`);
check("渠道A 费用 1000 元（只合计区间内月份）", near(A?.cost, 1000), `${A?.cost}`);
check("渠道A 获客成本 333.33 = 1000/3（按新增客户）", near(A?.cac, 333.33), `${A?.cac}`);
check("渠道A 成交客户成本 500 = 1000/2", near(A?.cost_per_deal, 500), `${A?.cost_per_deal}`);
check("渠道A ROI 15 = 15000/1000", near(A?.roi, 15), `${A?.roi}`);
check("渠道B 无费用：成本类指标为 null", Bc?.new_customers === 1 && Bc?.cost === 0 && Bc?.cac === null && Bc?.cost_per_deal === null && Bc?.roi === null, `cost ${Bc?.cost} cac ${Bc?.cac} roi ${Bc?.roi}`);
check("渠道B 成交率 0（分母 1，成交 0）", Bc?.win_rate === 0, `${Bc?.win_rate}`);
check("字典外渠道汇总到「未匹配渠道」", U?.id === 0 && U?.new_customers >= 1 && U?.cost === null, `${U?.new_customers}`);
check("合计行：新增 9 / 有效 8 / 成交 2 / 15000 / 费用 1000 / 成交率 25%", T?.new_customers === 9 && T?.valid_customers === 8 && T?.deals === 2 && near(T?.deal_amount, 15000) && near(T?.cost, 1000) && near(T?.win_rate, 25), JSON.stringify(T));
[s, j] = await call("GET", "/api/channels/stats");
check("不传区间也能统计", s === 200 && rowOf(j, "冒烟渠道A")?.deals === 3, `${s} 成交 ${rowOf(j, "冒烟渠道A")?.deals}`);
[s, j] = await stats("2026-11-01", "2026-12-31");
const A2 = rowOf(j, "冒烟渠道A");
check("跨月区间：费用 1500（11 月 + 12 月）/ 新增 4 / 成交 3 / 22000", near(A2?.cost, 1500) && A2?.new_customers === 4 && A2?.deals === 3 && near(A2?.deal_amount, 22000), `费用 ${A2?.cost} 新增 ${A2?.new_customers} 成交 ${A2?.deals} ${A2?.deal_amount}`);
[s, j] = await stats("2026/12/01", R.to);
check("日期格式错误被拒", s === 400, `${s} ${j?.error || ""}`);

/* ---- 费用登记 / 覆盖 ---- */
[s, j] = await call("POST", "/api/channels/2/costs", { period: "2026-12", amount: 300, note: "线上投放" });
check("登记渠道B 12 月费用 300", s === 200 && j?.ok && near(j?.amount, 300) && j?.amount_fen === 30000, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/channels/2/costs", { period: "2026-12", amount: 250, note: "改成 250" });
check("同月再登记即覆盖", s === 200 && near(j?.amount, 250), `${s} ${j?.amount}`);
[s, j] = await call("GET", "/api/channels");
check("渠道列表里 B 只有一条 12 月费用 250", s === 200 && rowOf(j, "冒烟渠道B")?.costs?.length === 1 && near(rowOf(j, "冒烟渠道B")?.costs[0]?.amount, 250), JSON.stringify(rowOf(j, "冒烟渠道B")?.costs));
[s, j] = await stats(R.from, R.to);
check("覆盖后统计：B 费用 250 / 获客成本 250", near(rowOf(j, "冒烟渠道B")?.cost, 250) && near(rowOf(j, "冒烟渠道B")?.cac, 250), `${rowOf(j, "冒烟渠道B")?.cost} ${rowOf(j, "冒烟渠道B")?.cac}`);
[s, j] = await call("POST", "/api/channels/2/costs", { period: "2026-13", amount: 1 });
check("月份格式错误被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/channels/2/costs", { period: "2026-12", amount: -1 });
check("负数金额被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/channels/999999/costs", { period: "2026-12", amount: 1 });
check("给不存在渠道登记费用 404", s === 404, `${s} ${j?.error || ""}`);

/* ---- 无金额权限：金额类字段为 null ---- */
check("无金额权限账号登录", await loginAs("chan_noamt", "pw123456"));
[s, j] = await stats(R.from, R.to);
const An = rowOf(j, "冒烟渠道A"), Tn = j?.total;
check("无金额权限：see_amount=0 且金额类字段全部 null", s === 200 && j?.see_amount === 0 && An?.deal_amount === null && An?.cost === null && An?.cac === null && An?.cost_per_deal === null && An?.roi === null && Tn?.deal_amount === null, JSON.stringify({ see: j?.see_amount, deal: An?.deal_amount, cost: An?.cost, roi: An?.roi }));
check("无金额权限：数量类统计照常", An?.new_customers === 3 && An?.visits === 3 && An?.deals === 2, `新增 ${An?.new_customers} 量房 ${An?.visits} 成交 ${An?.deals}`);
[s, j] = await call("GET", "/api/channels");
check("无金额权限：列表里的费用明细为 null", s === 200 && rowOf(j, "冒烟渠道A")?.costs === null, `${s}`);

/* ---- 审计 ---- */
srv.kill();
await new Promise((r) => srv.once("exit", r));
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const n = Number(db.prepare("SELECT COUNT(*) n FROM audit WHERE entity='channel'").get().n);
  const acts = db.prepare("SELECT action, COUNT(*) n FROM audit WHERE entity='channel_cost' GROUP BY action").all();
  db.close();
  check("渠道写操作写入审计", n >= 2, `${n} 条`);
  check("费用登记 / 覆盖都写入审计", acts.some((a) => a.action === "create") && acts.some((a) => a.action === "update"), JSON.stringify(acts));
}

console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
