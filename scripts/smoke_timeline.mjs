// 客户全流程时间轴冒烟测试：临时目录 seed → 起真实 server.js → 走 HTTP 逐项校验。
// 用法：node scripts/smoke_timeline.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18845;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-timeline-"));
const DATA_DIR = path.join(tmp, "data");
fs.mkdirSync(DATA_DIR);

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 初始化 seed
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban") || !pw("wangwu")) { console.error("初始账号.txt 缺少 laoban / wangwu"); process.exit(1); }

// 2. 启动服务（时间轴路由已接入 src/index.js），等 /api/health
const BACKUP_DIR = path.join(tmp, "backup");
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
const login = async (u) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pw(u) }); return s === 200; };

let s, j;
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/customers/1/timeline");
check("初始时间轴可读", s === 200 && Array.isArray(j?.rows) && j.rows.length > 0, `${s} ${j?.rows?.length} 条`);
const baseTypes = new Set((j?.rows || []).map((r) => r.type));
check("初始含报价/收款/跟进", ["quote", "payment", "followup"].every((t) => baseTypes.has(t)), [...baseTypes].join(","));

// 建业务记录
const stamp = String(Date.now()).slice(-6);
[s, j] = await call("POST", "/api/customers/1/followups", { content: "时间轴冒烟跟进 " + stamp, method: "微信", next_action: "明天出方案" });
check("新建跟进", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/customers/1/quotes", { category: "柜体", name: "时间轴冒烟衣柜" + stamp, qty: 2, price: 1000, amount: 2000 });
check("新建报价", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/customers/1/payments", { amount: 2000, kind: "定金", method: "银行转账", pay_date: "2026-12-17", note: "时间轴冒烟收款" });
check("登记收款", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/contracts", { customer_id: 1, amount: 50000, sign_date: "2026-12-17", status: "draft", note: "时间轴冒烟合同" });
check("新建合同", s === 200 && !!j?.id, `${s} ${j?.error || ""}`);
const ctid = j?.id;
[s, j] = await call("PATCH", `/api/contracts/${ctid}`, { status: "active" });
check("合同生效", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/measure-visits", { customer_id: 1, visit_at: "2026-12-18T10:00", address: "星河湾 12-2-1801", measurer_id: 1, status: "planned", note: "时间轴冒烟量房" });
check("预约量房", s === 200 && !!j?.id, `${s} ${j?.error || ""}`);

// 聚合结果
[s, j] = await call("GET", "/api/customers/1/timeline");
const rows = j?.rows || [];
const types = new Set(rows.map((r) => r.type));
check("聚合跟进/报价/收款/合同/量房", ["followup", "quote", "payment", "contract", "measure"].every((t) => types.has(t)), [...types].join(","));
check("合同事件显示生效", rows.some((r) => r.type === "contract" && /生效/.test(r.desc)), "");
check("跟进内容可追溯", rows.some((r) => r.type === "followup" && r.desc.includes("时间轴冒烟跟进")), "");
check("按 at 倒序", rows.every((r, i) => !i || String(rows[i - 1].at) >= String(r.at)), "");
check("事件结构完整", rows.every((r) => typeof r.at === "string" && r.type && r.title && typeof r.desc === "string" && typeof r.actor === "string" && r.ref), "");
check("不含手机号", !JSON.stringify(j).includes("13838000001") && !rows.some((r) => "phone" in r), "");

// 改阶段 → 出现 stage 事件
[s, j] = await call("PATCH", "/api/customers/1", { stage: "方案报价" });
check("修改客户阶段", s === 200 && j?.ok, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/customers/1/timeline");
check("改阶段后出现 stage 事件", (j?.rows || []).some((r) => r.type === "stage" && r.title.includes("方案报价")), "");

// limit
[s, j] = await call("GET", "/api/customers/1/timeline?limit=2");
check("limit 生效", s === 200 && j?.rows?.length === 2, `${s} ${j?.rows?.length} 条`);
[s, j] = await call("GET", "/api/customers/1/timeline?limit=abc");
check("limit 非法返回 400", s === 400, `${s}`);

// 权限
const r0 = await fetch(B + "/api/customers/1/timeline");
check("未登录返回 401", r0.status === 401, `${r0.status}`);
check("销售登录", await login("wangwu"));
[s, j] = await call("GET", "/api/customers/1/timeline");
check("销售访问非自己客户 404", s === 404, `${s}`);

srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
