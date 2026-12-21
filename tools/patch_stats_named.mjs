import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);
const fail = (m) => { log("FAIL", m); process.exit(1); };

const a = s.indexOf("    const qs1 = [];\n");
const bMark = "    const rs = await env.DB.batch(qs1);";
const b = s.indexOf(bMark, a);
if (a < 0 || b < 0) fail("qs1 block anchors");

const newBlock = `    // 查询清单全部带业务名：结果按名字取（stats.k.xxx），新增/删减查询不会造成下标错位
    const qs1 = [];
    const addQ = (k, label, stmt) => { qs1.push(stmt); labels.push([k, label]); };
    const labels = [];
    addQ("stage", "客户按阶段分布", B(\`SELECT stage,COUNT(*) n FROM customers\${W.w} AND pool!='无效' GROUP BY stage\`, ...W.a));
    addQ("pool", "客户按池分布", B(\`SELECT pool,COUNT(*) n FROM customers\${W.w} GROUP BY pool\`, ...W.a));
    addQ("amount", "本区间金额汇总", B(\`SELECT COALESCE(SUM(quote_amount),0) quote,COALESCE(SUM(deal_amount),0) deal,COALESCE(SUM(paid_amount),0) paid,COUNT(*) n,
      SUM(CASE WHEN grade IN ('A','B','C') THEN 1 ELSE 0 END) intent FROM customers\${W.w}\`, ...W.a));
    addQ("byOwner", "按负责人金额", B(\`SELECT u.name,COUNT(c.id) n,COALESCE(SUM(c.quote_amount),0) quote,COALESCE(SUM(c.deal_amount),0) deal,COALESCE(SUM(c.paid_amount),0) paid
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id\${Wc.w} AND (u.username IS NULL OR u.username<>'admin') GROUP BY c.owner_id ORDER BY deal DESC\`, ...W.a));
    addQ("cohort", "同期群到各段人数", B(\`SELECT substr(created_at,1,7) ym,COUNT(*) n,
      SUM(CASE WHEN max_rank>=2 THEN 1 ELSE 0 END) r2, SUM(CASE WHEN max_rank>=3 THEN 1 ELSE 0 END) r3,
      SUM(CASE WHEN max_rank>=4 THEN 1 ELSE 0 END) r4, SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) r6
      FROM customers\${W.w} AND pool!='无效' GROUP BY ym ORDER BY ym\`, ...W.a));
    // 渠道转化：每个渠道 录入数 / 到报价 / 到定金 / 成交 / 成交额 / 转化率
    addQ("channels", "渠道转化", B(\`SELECT COALESCE(NULLIF(channel,''),'未填') ch,COUNT(*) n,
      SUM(CASE WHEN max_rank>=3 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN max_rank>=4 THEN 1 ELSE 0 END) dep,
      SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win, COALESCE(SUM(deal_amount),0) deal
      FROM customers\${W.w} AND pool!='无效' GROUP BY ch ORDER BY n DESC\`, ...W.a));
    // 个人转化：每人 录入 / 已跟进 / 到报价 / 到定金 / 成交 / 成交额 / 无效
    addQ("people", "按负责人转化", B(\`SELECT c.owner_id,u.name,COUNT(c.id) n,
      SUM(CASE WHEN c.grade IN ('A','B','C') THEN 1 ELSE 0 END) intent,
      SUM(CASE WHEN c.stage!='新增客户' THEN 1 ELSE 0 END) touch,
      SUM(CASE WHEN c.max_rank>=3 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN c.max_rank>=4 THEN 1 ELSE 0 END) dep,
      SUM(CASE WHEN c.stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win, COALESCE(SUM(c.deal_amount),0) deal,
      SUM(CASE WHEN c.pool='无效' THEN 1 ELSE 0 END) void
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id\${Wc.w} AND (u.username IS NULL OR u.username<>'admin') GROUP BY c.owner_id ORDER BY win DESC, n DESC\`, ...W.a));
    // 交付侧：每人进场次数（旧 deliveries 表口径，保留兼容；project_nodes 口径见 4.1 后续阶段）
    addQ("deliveries", "按负责人进场次数", B(\`SELECT c.owner_id,COUNT(*) deliv FROM deliveries d JOIN customers c ON c.id=d.customer_id\${Wc.w} GROUP BY c.owner_id\`, ...W.a));
    // 时间趋势（按天或按月，看区间长度）
    const days = from && to ? Math.round((new Date(to) - new Date(from)) / 86400e3) + 1 : 365;
    const g = days <= 62 ? "substr(created_at,1,10)" : "substr(created_at,1,7)";
    addQ("trend", "新增/成交趋势", B(\`SELECT \${g} k,COUNT(*) n,SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win FROM customers\${W.w} GROUP BY k ORDER BY k\`, ...W.a));
    if (P) addQ("prev", "上一等长区间", B(\`SELECT COALESCE(SUM(deal_amount),0) deal,COUNT(*) n,SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win FROM customers\${P.w}\`, ...P.a));
    else addQ("prev", "上一等长区间(空)", B("SELECT 0 deal,0 n"));
    if (Y) addQ("yoy", "去年同期", B(\`SELECT COALESCE(SUM(deal_amount),0) deal,COUNT(*) n,SUM(CASE WHEN stage IN ('成交客户','方案下单','落地交付安装','已结案') THEN 1 ELSE 0 END) win FROM customers\${Y.w}\`, ...Y.a));
    else addQ("yoy", "去年同期(空)", B("SELECT 0 deal,0 n"));
    // 各负责人的九段漏斗原始分布（按 owner_id + stage 分组）
    addQ("funnelByOwner", "九段漏斗按负责人", B(\`SELECT c.owner_id, c.stage, COUNT(*) n FROM customers c\${Wc.w} AND c.pool!='无效' GROUP BY c.owner_id, c.stage\`, ...W.a));

`;
s = s.slice(0, a) + newBlock + s.slice(b);

// batch + 按名字取结果
const batchMark = "    const rs = await env.DB.batch(qs1);\n    const R = i => rs[i].results || [];";
if (!s.includes(batchMark)) fail("batch/R anchor");
s = s.replace(batchMark, `    const rs = await env.DB.batch(qs1);
    const stats = {};
    labels.forEach(([k, label], i) => {
      const r = rs[i];
      if (!r) throw new Error("统计结果缺失：「" + label + "」");
      stats[k] = r.results || [];
    });
    const R = (k) => { const v = stats[k]; if (!v) throw new Error("统计结果缺失：" + k); return v; };`);

// 所有 R(n) -> R("name")，按清单顺序
const order = ["stage", "pool", "amount", "byOwner", "cohort", "channels", "people", "deliveries", "trend", "prev", "yoy", "funnelByOwner"];
const before = s;
for (let i = 0; i < order.length; i++) {
  s = s.split(`R(${i})`).join(`R("${order[i]}")`);
}
if (s === before) fail("no R(n) replaced?");
if (/\bR\(\d+\)/.test(s)) { const m = s.match(/\bR\(\d+\)/g); fail("leftover numeric R: " + m.join(",")); }

fs.writeFileSync(F, s, "utf8");
log("stats queries renamed; R(n) -> R(name) done");
