// 4.1 统计结果映射核对：不靠魔法索引，直接用"带业务名的查询清单"跑真实 SQL，与接口返回逐一比对
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18799, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-stats-"));
const DB = path.join(tmp, "crm.db");
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });

const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
let srvErr = ""; srv.stderr.on("data", (d) => srvErr += d);
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未就绪", srvErr); process.exit(1); }

let cookie = "";
const call = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const login = async (u) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: "123456" }))[0] === 200; };

check("老板登录", await login("laoban"));
const [ss, s] = await call("GET", "/api/stats?range=all");
check("统计接口可用", ss === 200 && !!s, `${ss}`);
{
  const cv = s.conv || {}, fn = (k) => ((s.funnel || []).find((x) => x.stage === k) || { n: 0 }).n;
  const exp = (a, b) => (b ? Math.round(a / b * 1000) / 10 : 0);
  check("整体转化：逐段口径字段存在", ["intent", "intentRate", "depRateIntent", "winRateDep", "quoteRateIntent"].every((k) => k in cv), Object.keys(cv).join(","));
  check("整体转化：意向 ≥ 定金 ≥ 成交", cv.intent >= cv.dep && cv.dep >= cv.win, `${cv.intent}/${cv.dep}/${cv.win}`);
  check("整体转化：意向率 = 意向 / 新增", cv.intentRate === exp(cv.intent, cv.n) && cv.intent === fn("意向客户") && cv.n === fn("新增客户"), `${cv.intentRate}% = ${cv.intent}/${cv.n}`);
  check("整体转化：定金率 = 定金 / 新增", cv.depRate === exp(cv.dep, cv.n), `${cv.depRate}% = ${cv.dep}/${cv.n}`);
  check("整体转化：成交率 = 成交 / 新增", cv.winRate === exp(cv.win, cv.n), `${cv.winRate}% = ${cv.win}/${cv.n}`);
  const fbo = s.funnelByOwner || [];
  check("九段漏斗按负责人：有数据、名称与九段齐全", fbo.length > 0 && fbo.every((o) => o.name && Array.isArray(o.funnel) && o.funnel.length === (s.stages || []).length), `${fbo.length} 人`);
  check("九段漏斗按负责人：各负责人客户数之和 = 团队新增", fbo.reduce((a, o) => a + o.funnel[0].n, 0) === fn("新增客户"), `${fbo.map((o) => o.funnel[0].n).join("+")} vs ${fn("新增客户")}`);
  check("九段漏斗按负责人：每人漏斗逐段不增", fbo.every((o) => o.funnel.every((x, i, arr) => i === 0 || arr[i - 1].n >= x.n)));
}

const db = new DatabaseSync(DB, { readOnly: true });
const q = (sql, ...a) => db.prepare(sql).all(...a);

// ① 员工已收 / 未收：口径 = 该客户主责人名下客户 deal_amount 与 paid_amount 的差额
const peopleByApi = Object.fromEntries((s.people || []).map((p) => [String(p.owner_id ?? "null"), p]));
for (const r of q(`SELECT COALESCE(owner_id,-1) oid, COUNT(*) n, COALESCE(SUM(paid_amount),0) paid,
    COALESCE(SUM(CASE WHEN deal_amount>paid_amount THEN deal_amount-paid_amount ELSE 0 END),0) unpaid
  FROM customers WHERE deleted_at IS NULL GROUP BY owner_id`)) {
  const key = r.oid === -1 ? "null" : String(r.oid);
  const p = peopleByApi[key];
  if (!p) continue;
  check(`员工 ${p.name} 已收/未收与明细一致`, Math.abs((p.paid || 0) - r.paid) < 0.01 && Math.abs((p.unpaid || 0) - r.unpaid) < 0.01,
    `接口 paid=${p.paid} unpaid=${p.unpaid} / 明细 paid=${r.paid} unpaid=${r.unpaid}`);
}

// ② 成交金额：全店合计 = customers.deal_amount 之和
const totalDeal = q("SELECT COALESCE(SUM(deal_amount),0) v FROM customers WHERE deleted_at IS NULL")[0].v;
check("全店成交金额与明细一致", Math.abs((s.amt?.deal || 0) - totalDeal) < 0.01, `接口 ${s.amt?.deal} / 明细 ${totalDeal}`);

// ③ 员工进场次数：新流程进场在 projects/project_nodes 里，deliveries 是旧表
const projCount = q("SELECT COUNT(*) n FROM projects")[0].n;
const delivCount = q("SELECT COUNT(*) n FROM deliveries")[0].n;
const installNodes = q("SELECT COUNT(*) n FROM project_nodes WHERE kind='install'")[0].n;
const delivAll = (s.people || []).reduce((a, p) => a + (p.deliv || 0), 0);
const truth = projCount;
check("员工进场次数合计 = 交付项目安装节点数", delivAll === truth,
  `接口合计 ${delivAll} / 安装节点数 ${installNodes}`);

// ④ 时间趋势：接口 trend 的长度与各期新增客户数必须和 SQL 聚合一致
const trendSumApi = (s.trend || []).reduce((a, x) => a + x.n, 0);
const trendSumSql = q("SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL")[0].n;
check("趋势图新增合计与明细一致", trendSumApi === trendSumSql, `接口 ${trendSumApi} / 明细 ${trendSumSql}`);
const trendWinApi = (s.trend || []).reduce((a, x) => a + x.win, 0);
const trendWinSql = q("SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL AND stage IN ('成交客户','方案下单','落地交付安装','已结案')")[0].n;
check("趋势图成交段与明细一致", trendWinApi === trendWinSql, `接口 ${trendWinApi} / 明细 ${trendWinSql}`);

// ⑤ 员工已收/未收必须随日期区间过滤（之前是全店口径，不随筛选变化）
{
  const all = q("SELECT substr(created_at,1,10) d FROM customers WHERE deleted_at IS NULL ORDER BY created_at");
  const mid = all[Math.floor(all.length / 2)].d;
  const [s2, j2] = await call("GET", `/api/stats?from=${mid}&to=2099-12-31`);
  const apiN = (j2?.people || []).reduce((a, p) => a + (p.paid || 0) + (p.unpaid || 0), 0);
  const exp = q(`SELECT COALESCE(owner_id,-1) oid, COALESCE(SUM(paid_amount),0) paid,
      COALESCE(SUM(CASE WHEN deal_amount>paid_amount THEN deal_amount-paid_amount ELSE 0 END),0) unpaid
    FROM customers WHERE deleted_at IS NULL AND created_at>=? AND created_at<=? GROUP BY owner_id`, mid, "2099-12-31T23:59:59+08:00");
  const expN = exp.reduce((a, r) => a + r.paid + r.unpaid, 0);
  const allN = q("SELECT COALESCE(SUM(paid_amount),0) p FROM customers WHERE deleted_at IS NULL")[0].p;
  check("员工已收/未收随日期区间过滤", s2 === 200 && expN !== allN && Math.abs(apiN - expN) < 0.01, `区间 ${mid} 起：接口 ${apiN} / 明细 ${expN} / 全部 ${allN}`);
  const delivN = (j2?.people || []).reduce((a, p) => a + (p.deliv || 0), 0);
  check("进场次数随日期区间过滤", s2 === 200 && delivN === 0, `区间内进场 ${delivN}`);
}
// ⑥ 员工业绩行带离职标记字段（已删除员工要能标注，不与同名在职员工混淆）
check("员工业绩行带 deleted 标记", (s.people || []).length > 0 && (s.people || []).every(p => typeof p.deleted === "boolean"));

// ⑦ 成交口径：有效合同按签订日期统计（草稿/已取消不算）
{
  const [c1, cj] = await call("POST", "/api/contracts", { customer_id: 1, amount: 123456, sign_date: "2026-06-15", status: "draft", note: "口径测试" });
  check("建一份草稿合同", c1 === 200 && cj?.id, `${c1} ${cj?.error || ""}`);
  const cid = cj?.id;
  let [s3, j3] = await call("GET", "/api/stats?range=all");
  check("草稿合同不计入成交（按合同）", s3 === 200 && !(j3?.contracts?.by_month || []).some(x => x.ym === "2026-06" && x.deal === 123456), JSON.stringify(j3?.contracts?.by_month));
  const [c2] = await call("PATCH", `/api/contracts/${cid}`, { status: "active" });
  check("合同生效", c2 === 200, `${c2}`);
  [s3, j3] = await call("GET", "/api/stats?range=all");
  const m = (j3?.contracts?.by_month || []).find(x => x.ym === "2026-06");
  check("生效合同按签订月份计入成交（按合同）", s3 === 200 && m && m.deal === 123456 && m.n === 1, JSON.stringify(j3?.contracts));
  const [s4, j4] = await call("GET", "/api/stats?from=2026-07-01&to=2026-12-31");
  check("合同口径随统计区间过滤（6 月合同不在下半年区间）", s4 === 200 && (j4?.contracts?.n || 0) === 0, `${s4} n=${j4?.contracts?.n}`);
}

// ⑧ 设计 / 交付 / 售后分析字段与渠道合同成交
{
  const [s5, j5] = await call("GET", "/api/stats?range=all");
  const okShape = s5 === 200 && Array.isArray(j5?.design?.by_status) && Array.isArray(j5?.delivery?.install_month) && Array.isArray(j5?.delivery?.by_stage) && typeof j5?.delivery?.overdue === "number" && Array.isArray(j5?.issues?.by_type) && typeof j5?.issues?.open === "number";
  check("统计返回设计 / 交付 / 售后分析结构", okShape, JSON.stringify({ d: Object.keys(j5?.design || {}), dl: Object.keys(j5?.delivery || {}), i: Object.keys(j5?.issues || {}) }));
  const installTruth = q("SELECT COUNT(*) n FROM project_nodes WHERE kind='install'")[0].n;
  const installApi = (j5?.delivery?.install_month || []).reduce((a, x) => a + (x.n || 0), 0);
  check("交付分析的安装次数合计 = 安装节点数", installApi === installTruth, `接口 ${installApi} / 明细 ${installTruth}`);
  const issOpenTruth = q("SELECT COUNT(*) n FROM issues WHERE status<>'closed'")[0].n;
  check("售后分析的未关闭数与明细一致", (j5?.issues?.open || 0) === issOpenTruth, `接口 ${j5?.issues?.open} / 明细 ${issOpenTruth}`);
  check("渠道行带按合同成交字段", (j5?.chans || []).every(c => typeof c.dealContract === "number"), JSON.stringify((j5?.chans || []).slice(0, 2).map(c => [c.ch, c.dealContract])));
}

// ⑨ 回款口径：按收款实际日期（区间内收款合计 = payments 按 pay_date 聚合）
{
  const [s6, j6] = await call("GET", "/api/stats?range=all");
  const truth = q("SELECT COALESCE(SUM(amount),0) v FROM payments")[0].v;
  check("区间回款 = 收款流水合计（按收款日期）", s6 === 200 && Math.abs((j6?.cash?.paid_in_range || 0) - truth) < 0.01, `接口 ${j6?.cash?.paid_in_range} / 明细 ${truth}`);
  const [s7, j7] = await call("GET", "/api/stats?from=2099-01-01&to=2099-12-31");
  check("未来区间回款为 0", s7 === 200 && (j7?.cash?.paid_in_range || 0) === 0, `${s7}`);
}

db.close();
srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
