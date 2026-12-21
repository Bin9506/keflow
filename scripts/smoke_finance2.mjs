// 财务报表冒烟：应收账款 / 对账 / 退款报表（临时库 seed → 起 server → 造数 → 断言）
// 用法：node scripts/smoke_finance2.mjs （端口 18791）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18791, B = `http://127.0.0.1:${PORT}`;
const PW = "123456"; // 初始账号默认口令，仅测试用
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-fin2-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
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
const loginAs = async (u) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: PW }))[0] === 200; };

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const ym = today.slice(0, 7);
const FROM = ym + "-01", TO = ym + "-31";
const past = new Date(Date.now() + 8 * 3600e3 - 120 * 86400000).toISOString().slice(0, 10);

let s, j;
check("老板登录", await loginAs("laoban"));
[s, j] = await call("GET", "/api/me?dash=1");
const uid = j.user.id;
[s, j] = await call("POST", "/api/customers", { name: "报表客户" });
const cid = j.id;
check("新建客户", s === 200 && cid > 0, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${cid}/projects`, { name: "报表项目", install_address: "报表路 1 号", owner_id: uid });
const pid = j.id;
check("新建项目", s === 200 && pid > 0, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/contract", { project_id: pid, contract_amount: 100000 });
check("设置项目合同金额", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: 30000, kind: "定金" });
check("登记第一笔收款", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: 20000, kind: "进度款" });
check("登记第二笔收款", s === 200, `${s} ${j?.error || ""}`);

[s, j] = await call("GET", "/api/finance/receivables");
let row = (j.rows || []).find(r => r.project_id === pid);
check("应收合同额/已收/未收正确", row && row.contract_amount === 100000 && row.paid === 50000 && row.unpaid === 50000,
  JSON.stringify(row && { c: row.contract_amount, p: row.paid, u: row.unpaid }));
check("无基准日 → 账龄「未约定」且不逾期", row && row.base_date === null && row.aging === "未约定" && row.overdue_days === 0 && row.overdue_amount === 0,
  JSON.stringify(row && { b: row.base_date, a: row.aging, d: row.overdue_days }));
check("应收合计包含该项目", !!j.totals && j.totals.contract_amount >= 100000 && j.totals.paid >= 50000 && j.totals.unpaid >= 50000,
  JSON.stringify(j.totals));

// 有效合同金额优先于 projects.contract_amount
[s, j] = await call("POST", "/api/contracts", { customer_id: cid, project_id: pid, amount: 120000, sign_date: today });
const ctId = j?.id;
check("创建草稿合同", s === 200 && ctId > 0, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/finance/receivables");
row = (j.rows || []).find(r => r.project_id === pid);
check("草稿合同不计入应收合同额", row && row.contract_amount === 100000, `contract=${row?.contract_amount}`);
[s, j] = await call("PATCH", `/api/contracts/${ctId}`, { status: "active" });
check("合同生效", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/finance/receivables");
row = (j.rows || []).find(r => r.project_id === pid);
check("有效合同金额优先于项目合同额", row && row.contract_amount === 120000 && row.unpaid === 70000,
  JSON.stringify(row && { c: row.contract_amount, u: row.unpaid }));

// 用安装计划造过去的约定基准日
[s, j] = await call("PATCH", `/api/projects/${pid}`, { install_at: past });
check("安装计划改为过去日期", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/finance/receivables");
row = (j.rows || []).find(r => r.project_id === pid);
check("基准日取安装计划且逾期天数>0", row && row.base_date === past && row.overdue_days > 0 && row.aging === "90+" && row.overdue_amount === 70000,
  JSON.stringify(row && { b: row.base_date, d: row.overdue_days, a: row.aging, o: row.overdue_amount }));
[s, j] = await call("GET", "/api/finance/receivables?overdue_only=1");
check("overdue_only=1 只返回逾期项目", s === 200 && (j.rows || []).length > 0 && j.rows.every(r => r.overdue_amount > 0) && j.rows.some(r => r.project_id === pid),
  `${s} rows=${j.rows?.length}`);
[s, j] = await call("GET", `/api/finance/receivables?owner_id=${uid}`);
check("owner_id 筛选", s === 200 && (j.rows || []).length > 0 && j.rows.every(r => r.owner_id === uid) && j.rows.some(r => r.project_id === pid),
  `${s} rows=${j.rows?.length}`);

// 权限：没有 finance.view 一律 403
check("销售登录", await loginAs("zhangsan"));
[s, j] = await call("GET", "/api/finance/receivables");
check("无 finance.view 看应收被拒", s === 403, `${s}`);
[s, j] = await call("GET", `/api/finance/reconciliation?from=${FROM}&to=${TO}`);
check("无 finance.view 看对账被拒", s === 403, `${s}`);
[s, j] = await call("GET", `/api/finance/refunds?from=${FROM}&to=${TO}`);
check("无 finance.view 看退款报表被拒", s === 403, `${s}`);

// 数据范围：没有 project.view_all 的人只看自己负责/参与的项目
check("老板登录", await loginAs("laoban"));
[s, j] = await call("POST", "/api/employees", { name: "财务乙", department: "财务部", position: "财务" });
const finUid = j?.user_id;
[s, j] = await call("GET", "/api/employees");
const finEmp = (j.rows || []).find(r => r.user_id === finUid);
[s, j] = await call("POST", `/api/employees/${finEmp.id}/account`, { username: "fin2", password: PW, roles: ["finance"] });
check("开通财务账号", s === 200, `${s} ${j?.error || ""}`);
check("财务登录", await loginAs("fin2"));
[s, j] = await call("GET", "/api/finance/receivables");
check("财务无 project.view_all 看不到他人项目", s === 200 && !(j.rows || []).some(r => r.project_id === pid), `${s} rows=${j.rows?.length}`);
check("老板登录", await loginAs("laoban"));
[s, j] = await call("PATCH", `/api/projects/${pid}`, { owner_id: finUid });
check("项目改由财务负责", s === 200, `${s} ${j?.error || ""}`);
check("财务重新登录", await loginAs("fin2"));
[s, j] = await call("GET", "/api/finance/receivables");
check("财务负责项目后可见", s === 200 && (j.rows || []).some(r => r.project_id === pid), `${s} rows=${j.rows?.length}`);
check("老板登录", await loginAs("laoban"));
[s, j] = await call("PATCH", `/api/projects/${pid}`, { owner_id: uid });
check("项目改回老板负责", s === 200, `${s} ${j?.error || ""}`);

// 对账：直接改 customers.paid_amount 制造差异
const db = new DatabaseSync(path.join(tmp, "crm.db"));
db.prepare("UPDATE customers SET paid_amount=? WHERE id=?").run(45000, cid);
db.close();
[s, j] = await call("GET", `/api/finance/reconciliation?from=${FROM}&to=${TO}`);
const rec = (j.rows || []).find(r => r.customer_id === cid);
check("对账列出收款与客户已收不一致的客户", s === 200 && !!rec, `${s} ${rec ? "found" : "missing"}`);
check("对账差额正确", !!rec && rec.pay_sum === 50000 && rec.paid_amount === 45000 && rec.diff === 5000,
  JSON.stringify(rec && { p: rec.pay_sum, c: rec.paid_amount, d: rec.diff }));
check("对账合计与明细一致", !!j.totals && Math.abs((j.rows || []).reduce((a, r) => a + r.diff, 0) - j.totals.diff) < 0.01,
  JSON.stringify(j.totals));

// 退款报表
[s, j] = await call("GET", `/api/finance/payments?project_id=${pid}`);
const payRow = (j.rows || []).find(r => Number(r.amount) > 0);
[s, j] = await call("POST", "/api/finance/refund-request", { project_id: pid, payment_id: payRow?.id, amount: 5000, reason: "冒烟退款" });
const rfId = j?.id;
check("发起退款申请", s === 200 && rfId > 0, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/finance/refunds?from=${FROM}&to=${TO}`);
const rf = (j.rows || []).find(r => r.id === rfId);
check("退款报表出现该申请", s === 200 && !!rf, `${s} ${rf ? "found" : "missing"}`);
check("退款行字段完整（状态/金额/原因/申请人/审批人）", !!rf && rf.status === "pending" && rf.amount === 5000 && rf.reason === "冒烟退款" && rf.requested_name === "老板" && rf.approved_name == null,
  JSON.stringify(rf && { st: rf.status, a: rf.amount, r: rf.reason, req: rf.requested_name, ap: rf.approved_name }));
check("按状态合计 pending", !!j.by_status && j.by_status.pending.count >= 1 && j.by_status.pending.amount >= 5000,
  JSON.stringify(j.by_status?.pending));
check("退款合计", !!j.totals && j.totals.count >= 1 && j.totals.amount >= 5000, JSON.stringify(j.totals));
[s, j] = await call("GET", "/api/finance/refunds?from=2020-01-01&to=2020-12-31");
check("退款区间筛选排除区间外申请", s === 200 && !(j.rows || []).some(r => r.id === rfId), `${s} rows=${j.rows?.length}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
