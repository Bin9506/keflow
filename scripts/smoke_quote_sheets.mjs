// 报价多版本 + 按空间明细 接口冒烟：临时目录初始化 seed → 起 server.js 取真实登录态/权限 → 直接调用 quoteSheetRoutes(ctx)。
// 说明：路由接入 src/index.js 由主开发完成，本脚本按接入后的 ctx 形状（与财务模块同形）直接调用模块，
//       数据库、权限、审计均用真实库与真实 /api/me 返回的权限，不造假数据。
// 用法：node scripts/smoke_quote_sheets.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { D1Database } from "../adapter/db.js";
import { quoteSheetRoutes } from "../src/quote_sheets.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18797;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-qs-"));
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

// 1. 初始化（会执行 migrations/021）
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];

// 2. 起服务，等 /api/health，并用真实登录态拿 me（含 perms / scope）
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", () => {}); srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未能就绪"); process.exit(1); }

let cookie = "";
const http = async (mth, p, body) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const login = async (u) => { cookie = ""; const [s] = await http("POST", "/api/login", { username: u, password: pw(u) }); return s === 200; };
const who = async (u) => { await login(u); const [, j] = await http("GET", "/api/me"); return { ...j.user, perms: j.my_perms }; };

check("老板登录", await login("laoban"));
const boss = await who("laoban");
const sales = await who("zhangsan");
check("取得真实权限（老板全店 / 销售仅本人）", boss.perms["cust.view_all"] === 1 && sales.perms["cust.view_all"] === 0, `sales.deal.quote=${sales.perms["deal.quote"]}`);

// 3. 直接调用模块（ctx 与财务模块同形）
const db = new D1Database(path.join(DATA_DIR, "crm.db"));
const env = { DB: db };
const nowCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().replace("Z", "+08:00").slice(0, 19) + "+08:00";
const all = async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const one = async (sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = async (sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
const bad = (msg, status = 400, extra = {}) => json({ error: msg, ...extra }, status);
const audit = async (e, actor, entity, entityId, action, from, to, reason) => {
  await run("INSERT INTO audit(at,actor_id,actor_name,entity,entity_id,action,from_val,to_val,reason) VALUES(?,?,?,?,?,?,?,?,?)",
    nowCN(), actor?.id || null, actor?.name || "系统", entity, entityId, action, from == null ? "" : String(from), to == null ? "" : String(to), reason || "");
};
const mkCtx = (me, full, m, bodyObj) => {
  const u = new URL("http://local" + full);
  return { req: {}, env, url: u, p: u.pathname.slice(4), m, me, body: async () => bodyObj ?? {}, can: (x, k) => !!(x?.perms && x.perms[k]), bad, json, audit, nowCN, all, one, run };
};
const call = async (me, m, full, bodyObj) => {
  const res = await quoteSheetRoutes(mkCtx(me, full, m, bodyObj));
  let j = null; try { j = await res.json(); } catch {}
  return [res.status, j];
};
const callCsv = async (me, full) => {
  const res = await quoteSheetRoutes(mkCtx(me, full, "GET"));
  const bytes = new Uint8Array(await res.arrayBuffer());
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return [res.status, new TextDecoder("utf-8").decode(bytes), res.headers.get("content-disposition"), bom];
};

const itemsV1 = [
  { space: "厨房", name: "地柜", category: "柜体", material: "多层板", color: "白色", length: 1200, width: 600, height: 800, qty: 2, unit: "米", unit_price: 800, discount: 100, note: "含台面, 含安装" },
  { space: "厨房", name: "吊柜", category: "柜体", material: "多层板", color: "白色", length: 900, width: 350, height: 700, qty: 1.5, unit: "米", unit_price: 600 },
  { space: "主卧", name: "衣柜", category: "柜体", material: "生态板", color: "原木", qty: 1, unit: "组", unit_price: 3200, discount: 200 },
];

let s, j;
// 建单：两个空间、3 行明细、整单优惠 400 → 500+... 合计 5000
[s, j] = await call(boss, "POST", "/api/quote-sheets", { customer_id: 1, title: "整屋报价", discount: 400, note: "首版", items: itemsV1 });
check("新建报价单 V1", s === 200 && j.ok && j.version === 1, `${s} ${j?.error || ""} v=${j?.version}`);
const v1 = j.id;
check("编号规则 BJ+年月+序号", /^BJ\d{6}\d{3,}$/.test(j.code || ""), j.code);
check("金额合计正确（5400 - 整单优惠 400）", j.total_amount === 5000, `${j.total_amount}`);

[s, j] = await call(boss, "GET", "/api/quote-sheets?customer_id=1");
check("列表含 total_amount / version / item_count", s === 200 && j.rows.length === 1 && j.rows[0].item_count === 3 && j.rows[0].total_amount === 5000 && j.rows[0].version === 1, `${s} ${JSON.stringify(j.rows?.[0])}`);

[s, j] = await call(boss, "GET", `/api/quote-sheets/${v1}`);
check("详情含 items 且行小计正确", s === 200 && j.items.length === 3 && j.items[0].subtotal === 1500 && j.items[1].subtotal === 900 && j.items[2].subtotal === 3000, `${s} ${j.items?.map((x) => x.subtotal)}`);
check("空间原样返回（前端枚举，后端不限制）", j.items?.[0].space === "厨房" && j.items?.[2].space === "主卧");

// 复制版本
[s, j] = await call(boss, "POST", `/api/quote-sheets/${v1}/copy`);
check("复制为新版本 V2", s === 200 && j.version === 2 && j.id !== v1, `${s} v=${j?.version}`);
const v2 = j.id;
[s, j] = await call(boss, "GET", `/api/quote-sheets/${v2}`);
check("复制标题加「副本」、明细与金额一致", (j.title || "").endsWith("副本") && j.items.length === 3 && j.total_amount === 5000, `${j.title} ${j.total_amount}`);

// 改 V2：地柜单价 800→850、吊柜数量 1.5→2、新增书房书柜
const itemsV2 = [
  { ...itemsV1[0], unit_price: 850 },
  { ...itemsV1[1], qty: 2 },
  itemsV1[2],
  { space: "书房", name: "书柜", category: "柜体", material: "生态板", color: "胡桃", qty: 1, unit: "组", unit_price: 1500 },
];
[s, j] = await call(boss, "PATCH", `/api/quote-sheets/${v2}`, { items: itemsV2, note: "改价" });
check("草稿改明细（整体替换）", s === 200 && j.item_count === 4 && j.total_amount === 6900, `${s} ${j?.error || ""} total=${j?.total_amount}`);

// 对比 V1 → V2
[s, j] = await call(boss, "GET", `/api/quote-sheets/${v1}/compare?to=${v2}`);
check("compare 识别单价变化", s === 200 && j.changed.some((x) => x.name === "地柜" && x.a.unit_price === 800 && x.b.unit_price === 850), JSON.stringify(j.changed));
check("compare 识别数量变化", j.changed.some((x) => x.name === "吊柜" && x.a.qty === 1.5 && x.b.qty === 2));
check("compare 识别新增行 only_b", j.only_b.length === 1 && j.only_b[0].name === "书柜" && j.only_a.length === 0, `${j.only_b?.length}/${j.only_a?.length}`);

// 导出 CSV
let csv, cd, bom;
[s, csv, cd, bom] = await callCsv(boss, `/api/quote-sheets/${v1}/export`);
const lines = csv.split("\r\n");
check("导出 CSV：UTF-8 BOM + 表头", s === 200 && bom && lines[0].includes("空间,产品,分类"), lines[0]);
check("导出 CSV：文件名用 code", /filename="?BJ\d+/.test(cd || ""), cd);
check("导出 CSV：明细 3 行 + 末行合计", lines.length === 5 && lines[4].includes("合计") && lines[4].includes("5400") && lines[4].includes("5000"), `${lines.length} 行 / ${lines[4]}`);
check("导出 CSV：逗号字段正确转义", csv.includes('"含台面, 含安装"'));

// 空项目不输出：0 明细的报价单导出只有表头 + 合计
[s, j] = await call(boss, "POST", "/api/quote-sheets", { customer_id: 1, title: "空单", items: [] });
const v3 = j.id;
[s, csv] = await callCsv(boss, `/api/quote-sheets/${v3}/export`);
check("空项目不输出（无明细行）", s === 200 && csv.split("\r\n").length === 2 && !csv.includes("地柜"), `${csv.split("\r\n").length} 行`);
[s, j] = await call(boss, "POST", "/api/quote-sheets", { customer_id: 1, title: "坏数据", items: [{ space: "  ", name: "无空间" }] });
check("空间为空被拒", s === 400 && /空间/.test(j.error || ""), `${s} ${j?.error}`);

// 确认后锁定
[s, j] = await call(boss, "POST", `/api/quote-sheets/${v1}/confirm`);
check("确认报价单", s === 200 && j.status === "confirmed", `${s} ${j?.error || ""}`);
[s, j] = await call(boss, "PATCH", `/api/quote-sheets/${v1}`, { title: "改标题" });
check("确认后不可改", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call(boss, "DELETE", `/api/quote-sheets/${v1}`);
check("确认后不可删", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call(boss, "POST", `/api/quote-sheets/${v1}/confirm`);
check("重复确认被拒", s === 400, `${s} ${j?.error || ""}`);

// 草稿可删
[s, j] = await call(boss, "DELETE", `/api/quote-sheets/${v3}`);
check("草稿可删", s === 200 && j.ok, `${s} ${j?.error || ""}`);
[s, j] = await call(boss, "GET", `/api/quote-sheets/${v3}`);
check("删除后查不到", s === 404, `${s}`);

// 数据范围：销售只能动自己名下客户
[s, j] = await call(sales, "POST", "/api/quote-sheets", { customer_id: 2, title: "别人的客户", items: itemsV1 });
check("非本人客户不能建", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call(sales, "POST", "/api/quote-sheets", { customer_id: 1, title: "自己的客户", items: itemsV1 });
check("本人客户可建且版本接着递增", s === 200 && j.version === 3, `${s} v=${j?.version} ${j?.error || ""}`);
[s, j] = await call(sales, "GET", "/api/quote-sheets");
check("销售列表只含自己客户", s === 200 && j.rows.length === 3 && j.rows.every((r) => r.customer_id === 1), `${j.rows?.length} 行`);
[s, j] = await call(sales, "GET", `/api/quote-sheets/${v1}`);
check("销售可看自己客户的报价单", s === 200 && j.id === v1, `${s}`);

// 无 deal.quote 权限
const noPerm = { id: 99, name: "无权账号", perms: {} };
[s, j] = await call(noPerm, "GET", "/api/quote-sheets");
check("无 deal.quote 权限被拒 403", s === 403, `${s} ${j?.error || ""}`);

// 只能对比同一客户
[s, j] = await call(boss, "POST", "/api/quote-sheets", { customer_id: 2, title: "客户二报价", items: itemsV1 });
const other = j.id;
[s, j] = await call(boss, "GET", `/api/quote-sheets/${v1}/compare?to=${other}`);
check("跨客户对比被拒", s === 400, `${s} ${j?.error || ""}`);

// 审计落库
const logs = await all("SELECT action FROM audit WHERE entity='quote_sheet'");
check("写操作已写审计", logs.length >= 5 && ["create", "copy", "update", "confirm", "delete", "export"].every((a) => logs.some((l) => l.action === a)), `${logs.length} 条`);

db.close();
srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
