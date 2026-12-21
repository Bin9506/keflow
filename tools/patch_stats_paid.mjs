import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);
const miss = [];

// ---- 1) 删掉"算完就丢"的交付侧已收/未收查询（结果从未被读取，且下标会随查询增删漂移） ----
const a = s.indexOf("    // 交付侧：每人负责客户的已收款 / 未收尾款 / 进场次数\n");
const b = s.indexOf("    qs1.push(B(`SELECT c.owner_id,COUNT(*) deliv FROM deliveries d JOIN customers c ON c.id=d.customer_id", a);
if (a < 0 || b < 0) miss.push("dead paid query");
else {
  const block = s.slice(a, b);
  const sqlHead = "    qs1.push(B(`SELECT c.owner_id,COALESCE(SUM(c.paid_amount),0) paid,";
  if (!block.includes(sqlHead)) miss.push("dead paid sql head");
  s = s.slice(0, a) + "    // 交付侧：每人进场次数（已收 / 未收从明细聚合后并入 people，见下方 moneyByOwner）\n" + s.slice(b);
}

// ---- 2) people 字段改为按明细聚合 ----
const dlvLine = 'const dlvByOwner = {}; R(7).forEach(r => { const k = r.owner_id == null ? "null" : String(r.owner_id); dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.deliv || 0); });';
if (!s.includes(dlvLine)) miss.push("dlvByOwner line");
else s = s.replace(dlvLine, `const dlvByOwner = {}; R(6).forEach(r => { const k = r.owner_id == null ? "null" : String(r.owner_id); dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.deliv || 0); });
    // 每人自己的合同额 / 已收 / 待收（按明细聚合，不再依赖结果集的固定下标）
    const moneyByOwner = {};
    for (const r of await all(env, \`SELECT COALESCE(owner_id,-1) oid, COALESCE(SUM(deal_amount),0) deal,
        COALESCE(SUM(paid_amount),0) paid,
        COALESCE(SUM(CASE WHEN deal_amount>paid_amount THEN deal_amount-paid_amount ELSE 0 END),0) unpaid
      FROM customers WHERE deleted_at IS NULL GROUP BY owner_id\`)) moneyByOwner[r.oid === -1 ? "null" : String(r.oid)] = r;`);

const paidField = "paid: r.paid || 0, unpaid: r.unpaid || 0, deliv: dlvByOwner[key] || 0,";
if (!s.includes(paidField)) miss.push("people paid field");
else s = s.replace(paidField, "paid: (moneyByOwner[key]?.paid) || 0, unpaid: (moneyByOwner[key]?.unpaid) || 0, deal: (moneyByOwner[key]?.deal) || 0, deliv: dlvByOwner[key] || 0,");

fs.writeFileSync(F, s, "utf8");
log(miss.length ? "MISSING: " + miss.join(", ") : "stats mapping patched");
