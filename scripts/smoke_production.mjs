// 生产模块接口冒烟：工厂订单 / 到货 / 缺件补件 / 汇总 / 数据范围
// 用法：node scripts/smoke_production.mjs（临时目录初始化 seed → 起 server.js → 逐项调用接口）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18797;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-smoke-prod-"));
const DATA_DIR = tmp;
const BACKUP_DIR = path.join(tmp, "bk");
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 初始化演示库
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 2. 启动服务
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
const login = async (u, password) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: password || pw(u) }); return s === 200; };

let s, j;
check("老板登录", await login("laoban"));
[s, j] = await call("POST", "/api/workflow/template"); check("载入推荐模板（建岗位）", s === 200, JSON.stringify(j?.created));

/* ---------- 订单主流程 ---------- */
[s, j] = await call("POST", "/api/customers/1/projects", { name: "生产测试项目", install_address: "测试地址 1 号", owner_id: 1 });
check("创建交付项目", s === 200 && j.ok, `${s} ${j?.error || ""}`);
const pid = j.id;

[s, j] = await call("POST", "/api/production/orders", { project_id: pid, factory_name: "欧派", category: "柜体", order_date: "2026-12-01", expected_at: "2026-12-20" });
check("创建工厂订单", s === 200 && j.ok, `${s} ${j?.error || ""}`);
check("订单编号格式 GD+yyyymm+序号", /^GD\d{9}$/.test(j.code || ""), j.code);
const oid = j.id;
[s, j] = await call("POST", "/api/production/orders", { project_id: pid, category: "柜体" });
check("缺工厂名称被拒", s === 400, j?.error);

[s, j] = await call("GET", `/api/production/orders?project_id=${pid}`);
check("订单列表（按项目）", s === 200 && j.rows.length === 1 && j.rows[0].id === oid, `${s} ${j.rows?.length} 行`);

for (const to of ["ordered", "producing", "shipped"]) {
  [s, j] = await call("PATCH", `/api/production/orders/${oid}`, { status: to });
  check(`推进到 ${to}`, s === 200 && j.order?.status === to, `${s} ${j?.error || ""}`);
}

[s, j] = await call("POST", `/api/production/orders/${oid}/arrivals`, { qty: 3, expected_qty: 10 });
check("登记部分到货 → partial", s === 200 && j.status === "partial", `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/production/orders/${oid}`);
check("订单详情含到货记录", s === 200 && j.order.status === "partial" && j.arrivals.length === 1 && j.order.received_qty === 3, `${s} ${j.order?.status}`);

[s, j] = await call("POST", `/api/production/orders/${oid}/arrivals`, { qty: 7, expected_qty: 10 });
check("再登记到齐 → arrived", s === 200 && j.status === "arrived" && j.received_qty === 10, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/production/orders/${oid}`);
check("到齐后写 arrived_at", !!j.order.arrived_at && j.arrivals.length === 2, j.order?.arrived_at);

[s, j] = await call("PATCH", `/api/production/orders/${oid}`, { status: "done" });
check("完成订单 → done", s === 200 && j.order?.status === "done", `${s} ${j?.error || ""}`);

/* ---------- 非法流转 / 取消 ---------- */
[s, j] = await call("POST", "/api/production/orders", { project_id: pid, factory_name: "志邦", order_date: "2026-12-02" });
check("再建一张待下单订单", s === 200 && j.ok, j?.error);
const oid2 = j.id;
[s, j] = await call("PATCH", `/api/production/orders/${oid2}`, { status: "done" });
check("非法流转 pending→done 被拒 400", s === 400, j?.error);
[s, j] = await call("PATCH", `/api/production/orders/${oid2}`, { status: "exception" });
check("取消缺原因被拒", s === 400, j?.error);
[s, j] = await call("PATCH", `/api/production/orders/${oid2}`, { status: "exception", note: "客户改方案" });
check("待下单取消 → exception", s === 200 && j.order?.status === "exception" && j.order.note === "客户改方案", `${s} ${j?.error || ""}`);

[s, j] = await call("POST", "/api/production/orders", { project_id: pid, factory_name: "未发货厂" });
check("建未发货订单", s === 200 && j.ok, j?.error);
const oid3 = j.id;
[s, j] = await call("POST", `/api/production/orders/${oid3}/arrivals`, { qty: 1 });
check("未发货就登记到货被拒", s === 400, j?.error);

[s, j] = await call("POST", "/api/production/orders", { project_id: pid, factory_name: "逾期厂", expected_at: "2020-01-01" });
check("建逾期订单（expected_at 过去）", s === 200 && j.ok, j?.error);

/* ---------- 缺件 / 补件 ---------- */
[s, j] = await call("POST", "/api/production/parts", { project_id: pid, order_id: oid, name: "柜门铰链", qty: 2, reason: "运输破损，需补发" });
check("登记缺件", s === 200 && j.ok, `${s} ${j?.error || ""}`);
check("补件编号格式 BJ+yyyymm+序号", /^BJ\d{9}$/.test(j.code || ""), j.code);
const partId = j.id;
[s, j] = await call("POST", `/api/production/parts/${partId}/order`, {});
check("补件下单", s === 200 && j.part?.status === "ordered" && !!j.part.ordered_at, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/production/parts/${partId}/arrive`, {});
check("补件到货", s === 200 && j.part?.status === "arrived" && !!j.part.arrived_at, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/production/parts/${partId}/install`, {});
check("补件安装", s === 200 && j.part?.status === "installed" && !!j.part.installed_at, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/production/parts/${partId}/install`, {});
check("重复安装被拒 400", s === 400, j?.error);

[s, j] = await call("PATCH", `/api/production/parts/${partId}`, { qty: 3, reason: "破损 2 个，补发 3 个" });
check("编辑补件", s === 200 && j.part?.qty === 3, `${s} ${j?.error || ""}`);

[s, j] = await call("POST", "/api/production/parts", { project_id: pid, name: "门板", qty: 1, reason: "色差" });
check("再登记一张补件", s === 200 && j.ok, j?.error);
const partId2 = j.id;
[s, j] = await call("POST", `/api/production/parts/${partId2}/cancel`, {});
check("补件取消 → cancelled", s === 200 && j.part?.status === "cancelled", `${s} ${j?.error || ""}`);

// 补件动作要同步更新订单 updated_at
[s, j] = await call("POST", "/api/production/parts", { project_id: pid, order_id: oid, name: "拉手", qty: 4, reason: "漏发" });
check("登记关联订单的补件", s === 200 && j.ok, j?.error);
const partId3 = j.id;
const [, before] = await call("GET", `/api/production/orders/${oid}`);
await new Promise((r) => setTimeout(r, 1100));
await call("POST", `/api/production/parts/${partId3}/order`, {});
const [, after] = await call("GET", `/api/production/orders/${oid}`);
check("补件动作同步订单 updated_at", before.order.updated_at !== after.order.updated_at, `${before.order?.updated_at} → ${after.order?.updated_at}`);

/* ---------- 权限与数据范围 ---------- */
[s, j] = await call("POST", "/api/roles", { name: "生产查看", key: "prodview", perms: ["issue.handle"] });
check("创建仅查看权限角色（无 project.edit）", s === 200 && j.ok, `${s} ${j?.error || ""}`);
const viewRole = j.key;
[s, j] = await call("POST", "/api/users", { username: "prodview", name: "生产查看", password: "123456", role: viewRole });
check("创建无 project.edit 的交付账号", s === 200 && j.ok, j?.error);
const viewId = j.id;
[s, j] = await call("POST", "/api/customers/1/projects", { name: "后端测试项目", install_address: "测试地址 2 号", owner_id: viewId });
check("创建后端负责的项目", s === 200 && j.ok, j?.error);
const pidHw = j.id;

check("prodview 登录", await login("prodview", "123456"));
[s, j] = await call("POST", "/api/production/orders", { project_id: pidHw, factory_name: "无权限厂" });
check("无 project.edit 的交付账号不能建订单 403", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/production/orders?project_id=${pidHw}`);
check("交付账号能看自己项目的订单列表", s === 200 && Array.isArray(j.rows), `${s}`);

check("老板重新登录", await login("laoban"));
[s, j] = await call("POST", "/api/users", { username: "prodbutler", name: "交付管家", password: "123456", role: "butler" });
check("创建交付账号 prodbutler（含 project.edit）", s === 200 && j.ok, j?.error);
const butlerId = j.id;
[s, j] = await call("POST", "/api/customers/1/projects", { name: "交付测试项目", install_address: "测试地址 3 号", owner_id: butlerId });
check("创建交付负责的项目", s === 200 && j.ok, j?.error);
const pidButler = j.id;

check("prodbutler 登录", await login("prodbutler", "123456"));
[s, j] = await call("POST", "/api/production/orders", { project_id: pidButler, factory_name: "有权限厂" });
check("有 project.edit 的交付账号可建订单", s === 200 && j.ok, `${s} ${j?.error || ""}`);

check("老板重新登录", await login("laoban"));
// 销售李四（id=4）名下客户 2 建项目，验证只能看自己的
[s, j] = await call("POST", "/api/customers/2/projects", { name: "销售测试项目", install_address: "测试地址 4 号", owner_id: 4 });
check("创建销售负责的项目", s === 200 && j.ok, j?.error);
const pidSales = j.id;
[s, j] = await call("POST", "/api/production/orders", { project_id: pidSales, factory_name: "销售订单厂", order_date: "2026-12-04" });
check("销售项目下建订单", s === 200 && j.ok, j?.error);
const oidSales = j.id;

check("销售 lisi 登录", await login("lisi"));
[s, j] = await call("GET", "/api/production/orders");
check("销售只看自己项目的订单", s === 200 && j.rows.length >= 1 && j.rows.every((r) => r.project_id === pidSales), `${s} ${j.rows?.length} 行`);
[s, j] = await call("GET", `/api/production/orders/${oid}`);
check("销售访问他人项目订单 404", s === 404, `${s}`);
[s, j] = await call("POST", "/api/production/orders", { project_id: pid, factory_name: "越权建单" });
check("销售在他人项目上建订单 404（项目不可见）", s === 404, `${s} ${j?.error || ""}`);

check("老板重新登录", await login("laoban"));
[s, j] = await call("GET", "/api/production/orders");
check("老板能看全部订单", s === 200 && j.rows.some((r) => r.id === oid) && j.rows.some((r) => r.id === oidSales), `${s} ${j.rows?.length} 行`);

/* ---------- 汇总一致性 ---------- */
const [sr, ordersRes] = await call("GET", "/api/production/orders");
const rows = ordersRes.rows || [];
const [ps, partsRes] = await call("GET", "/api/production/parts");
const parts = partsRes.rows || [];
const [ss, sum] = await call("GET", "/api/production/summary");
check("读取汇总", ss === 200 && !!sum?.by_status, `${ss}`);
const statusSum = Object.values(sum.by_status || {}).reduce((a, b) => a + Number(b || 0), 0);
check("汇总订单按状态数量 = 明细总数", statusSum === rows.length, `${statusSum} vs ${rows.length}`);
const od = rows.filter((r) => r.expected_at && String(r.expected_at).slice(0, 10) < today && !["arrived", "done"].includes(r.status)).length;
check("汇总逾期未到货 = 明细计算", sum.overdue === od, `${sum.overdue} vs ${od}`);
check("逾期统计包含过去的 expected_at", od >= 1, `${od}`);
const open = parts.filter((r) => !["installed", "cancelled"].includes(r.status)).length;
check("汇总未关闭补件 = 明细计算", sum.open_parts === open, `${sum.open_parts} vs ${open}`);
const factorySum = (sum.by_factory || []).reduce((a, b) => a + Number(b.count || 0), 0);
check("汇总按工厂分组数量 = 明细总数", factorySum === rows.length, `${factorySum} vs ${rows.length}`);
const [, sumRange] = await call("GET", "/api/production/summary?from=2026-12-02&to=2026-12-03");
const inRange = rows.filter((r) => r.order_date >= "2026-12-02" && r.order_date <= "2026-12-03").length;
check("汇总支持 from/to 按下单日期筛选", sumRange.total === inRange, `${sumRange.total} vs ${inRange}`);

srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);