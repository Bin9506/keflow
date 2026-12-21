// 合同模块接口冒烟测试：临时目录 seed → 起 server.js → 等 /api/health → 登录 → 逐项调用接口。
// 说明：合同路由已接入 src/index.js，脚本直接走真实服务；端口 18797。
// 用法：node scripts/smoke_contracts.mjs   （端口 18797）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18797;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-ctr-"));

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 初始化演示库（含 017 合同表迁移）
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 2. 造一个交付账号（butler，口令 pw123456，与 smoke_aftersales 同写法）
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const salt = crypto.randomBytes(16);
  db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))")
    .run(60, "ctr_butler", "交付员", "butler", b64(crypto.pbkdf2Sync("pw123456", salt, 100000, 32, "sha256")), b64(salt));
  db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))")
    .run("E0060", "交付员", 60, "butler");
  db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(60, "butler");
  db.close();
}

// 3. 启动服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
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
const call = async (mth, p, body, headers = {}) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, p) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: p }); return s === 200; };
const login = (u) => loginAs(u, pw(u));

let s, j;
check("老板登录", await login("laoban"));

// 新建 + 编号
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 12800, sign_date: "2026-12-10", address: "梧桐苑 3-501", payment_plan: [{ stage: "定金", percent: 30 }], note: "冒烟合同" });
check("创建合同（草稿）", s === 200 && j?.ok && j.id > 0, `${s} ${j?.error || ""}`);
const c1 = j?.id, code1 = j?.code || "";
check("合同编号格式 HT+yyyymm+3 位序号", /^HT\d{6}\d{3}$/.test(code1), code1);

// 必填校验
[s, j] = await call("POST", "/api/contracts", { amount: 100, sign_date: "2026-12-10" });
check("缺客户被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 0, sign_date: "2026-12-10" });
check("金额必须大于 0", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 100 });
check("缺签订日期被拒", s === 400, `${s} ${j?.error || ""}`);

// 草稿不计入成交
[s, j] = await call("GET", "/api/contracts/summary");
check("草稿不计入成交金额", s === 200 && Number(j?.total_active_amount) === 0 && Number(j?.draft_amount) === 12800, `成交 ${j?.total_active_amount} / 草稿 ${j?.draft_amount}`);

// 生效
[s, j] = await call("PATCH", `/api/contracts/${c1}`, { status: "active" });
check("草稿转生效", s === 200 && j?.contract?.status === "active", `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/contracts/summary?from=2026-12-01&to=2026-12-31");
check("生效合同计入成交金额", s === 200 && Number(j?.total_active_amount) === 12800, `${j?.total_active_amount}`);
check("成交落在签订月份", (j?.by_month || []).some((x) => x.month === "2026-12" && Number(x.amount) === 12800), JSON.stringify(j?.by_month));

// 列表筛选
[s, j] = await call("GET", "/api/contracts?status=active");
check("列表按状态筛选", s === 200 && j?.rows?.length === 1 && j.rows[0].id === c1, `${s} ${j?.rows?.length} 行`);
[s, j] = await call("GET", `/api/contracts?q=${encodeURIComponent(code1)}`);
check("列表按编号搜索", s === 200 && j?.rows?.length === 1 && j.rows[0].id === c1, `${s} ${j?.rows?.length} 行`);

// 取消
[s, j] = await call("PATCH", `/api/contracts/${c1}`, { status: "cancelled" });
check("取消合同缺原因被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/contracts/${c1}`, { status: "cancelled", cancel_reason: "客户改期" });
check("取消合同成功", s === 200 && j?.contract?.status === "cancelled" && j?.contract?.cancel_reason === "客户改期", `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/contracts/${c1}`, { note: "再改一下" });
check("已取消合同不可修改", s === 400, `${s} ${j?.error || ""}`);

// 草稿可删
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 500, sign_date: "2026-12-11" });
const c2 = j?.id;
check("再建一张草稿", s === 200 && !!c2, `${s} ${j?.error || ""}`);
[s, j] = await call("DELETE", `/api/contracts/${c2}`);
check("草稿合同可删除", s === 200 && j?.ok === true, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/contracts?customer_id=1");
check("删除后列表不再返回", s === 200 && !(j?.rows || []).some((r) => r.id === c2), `${s}`);

// 生效合同：不可删、不可改金额，可改交期
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 600, sign_date: "2026-12-12", status: "active" });
const c3 = j?.id;
check("直接建生效合同", s === 200 && j?.status === "active", `${s} ${j?.error || ""}`);
[s, j] = await call("DELETE", `/api/contracts/${c3}`);
check("生效合同不可删除", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/contracts/${c3}`, { amount: 700 });
check("非草稿不能改金额", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("PATCH", `/api/contracts/${c3}`, { delivery_date: "2027-01-15", note: "交期已确认" });
check("生效合同可改交期/备注", s === 200 && j?.contract?.delivery_date === "2027-01-15", `${s} ${j?.error || ""}`);

// 另一张客户的合同（老板建，供数据范围对照）
[s, j] = await call("POST", "/api/contracts", { customer_id: 2, amount: 9000, sign_date: "2026-12-13", status: "active" });
const cOther = j?.id;
check("给其他销售客户建合同", s === 200 && !!cOther, `${s} ${j?.error || ""}`);

// 交付账号：不能创建合同
check("交付账号登录", await loginAs("ctr_butler", "pw123456"));
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 100, sign_date: "2026-12-15" });
check("交付账号不能创建合同", s === 403, `${s} ${j?.error || ""}`);

// 销售：只看自己名下客户的合同
check("销售登录", await login("zhangsan"));
[s, j] = await call("GET", "/api/contracts");
check("销售只看自己客户的合同", s === 200 && (j?.rows || []).length === 2 && (j?.rows || []).every((r) => r.customer_id === 1), `${s} ${j?.rows?.length} 行`);
[s, j] = await call("GET", "/api/contracts/summary");
check("销售汇总只统计自己客户", s === 200 && Number(j?.total_active_amount) === 600, `成交 ${j?.total_active_amount}`);

// 老板：能看全部
check("老板重新登录", await login("laoban"));
[s, j] = await call("GET", "/api/contracts");
check("老板能看全部合同", s === 200 && (j?.rows || []).some((r) => r.id === cOther) && (j?.rows || []).length >= 3, `${s} ${j?.rows?.length} 行`);
[s, j] = await call("GET", "/api/contracts/summary");
check("老板汇总含全部客户", s === 200 && Number(j?.total_active_amount) === 9600, `成交 ${j?.total_active_amount}`);

// 审计
srv.kill();
await new Promise((r) => srv.once("exit", r));
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const n = Number(db.prepare("SELECT COUNT(*) n FROM audit WHERE entity='contract'").get().n);
  const acts = db.prepare("SELECT action, COUNT(*) n FROM audit WHERE entity='contract' GROUP BY action").all();
  db.close();
  check("合同写操作写入审计", n >= 8, `${n} 条 ${JSON.stringify(acts)}`);
}

console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);