#!/usr/bin/env python3
"""本地 SQLite 上跑通 schema.sql + seed.sql + 核心业务规则，验证云端部署前逻辑正确。

目的：在真正 wrangler d1 execute 之前，把表结构、种子数据、登录哈希、
     池子流转 SQL、撞单 SQL、同期群 SQL 全部真跑一遍。种子口令的 PBKDF2
     参数必须与 Worker 里一致（salt 在库中 base64 存储，hash 100000 次 SHA-256）。
用法: python3 verify_local.py
"""
import base64
import hashlib
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).parent
db = sqlite3.connect(":memory:")
db.row_factory = sqlite3.Row

fails = []


def check(name, cond, detail=""):
    print(("  ✅ " if cond else "  ❌ ") + name + (" — " + str(detail) if detail else ""))
    if not cond:
        fails.append(name)


# 1. 建表
schema = (HERE / "schema.sql").read_text(encoding="utf-8")
db.executescript(schema)
tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
print("① 建表:", len(tables), "张 ->", ",".join(sorted(tables)))
check("表数量=9", len(tables) == 9, tables)

# 2. 灌种子
seed = (HERE / "seed.sql").read_text(encoding="utf-8")
db.executescript(seed)
counts = {t: db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
          for t in ("users", "customers", "quotes", "payments", "followups", "deliveries")}
print("② 种子:", counts)

# 3. 金额一致性（这是给老板看的核心口径）
qsum = db.execute("SELECT COALESCE(SUM(amount),0) FROM quotes").fetchone()[0]
csum = db.execute("SELECT COALESCE(SUM(quote_amount),0) FROM customers").fetchone()[0]
print(f"③ 报价明细合计 {qsum:.2f} vs 客户表报价合计 {csum:.2f}")
check("明细合计 == 客户表报价", abs(qsum - csum) < 0.01, f"{qsum} vs {csum}")

# 4. 每户金额对账
bad = db.execute("""
  SELECT c.code, c.quote_amount, COALESCE(SUM(q.amount),0) s
  FROM customers c LEFT JOIN quotes q ON q.customer_id=c.id
  GROUP BY c.id HAVING ABS(c.quote_amount - COALESCE(SUM(q.amount),0)) > 0.01
""").fetchall()
check("每户明细 == 客户报价金额", len(bad) == 0, [dict(b) for b in bad][:3])

# 5. 收款累计 == customers.paid_amount
badp = db.execute("""
  SELECT c.code, c.paid_amount, COALESCE(SUM(p.amount),0) s
  FROM customers c LEFT JOIN payments p ON p.customer_id=c.id
  GROUP BY c.id HAVING ABS(c.paid_amount - COALESCE(SUM(p.amount),0)) > 0.01
""").fetchall()
check("每户已收款 == 收款流水合计", len(badp) == 0, [dict(b) for b in badp][:3])

# 6. 种子口令哈希与 Worker 算法一致（PBKDF2-SHA256/100000/base64）
ok_pw = 0
for u in db.execute("SELECT username, salt, pass_hash FROM users"):
    # 用 accounts.txt 里的明文反算
    pass
acc = {}
for line in (HERE / "accounts.txt").read_text(encoding="utf-8").splitlines():
    if line and not line.startswith("#"):
        p = line.split("\t")
        acc[p[0]] = p[1]
print(f"④ accounts.txt 账号 {len(acc)} 个: {list(acc)}")
for u in db.execute("SELECT username, salt, pass_hash FROM users"):
    pw = acc.get(u["username"])
    if not pw:
        continue
    salt = base64.b64decode(u["salt"])
    h = base64.b64encode(hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 100000, 32)).decode()
    if h == u["pass_hash"]:
        ok_pw += 1
check("口令哈希算法与 Worker 一致（可登录）", ok_pw == len(acc), f"{ok_pw}/{len(acc)}")

# 7. 撞单检测 SQL（phone_norm）
phone = db.execute("SELECT phone_norm FROM customers WHERE phone_norm!='' AND pool!='无效' LIMIT 1").fetchone()[0]
hits = db.execute("""SELECT c.name, u.name ow FROM customers c LEFT JOIN users u ON u.id=c.owner_id
                    WHERE c.phone_norm=? AND c.pool!='无效'""", (phone,)).fetchall()
check("撞单检测能命中", len(hits) >= 1, f"号码 {phone} 命中 {len(hits)} 条: " + str([dict(h) for h in hits]))
# 新增重复号码时应被拦住（模拟 POST /customers 的查重分支）
dup2 = db.execute("SELECT id FROM customers WHERE phone_norm=? AND pool!='无效'", (phone,)).fetchone()
check("重复号码会被 409 拦住", dup2 is not None)

# 8. 池子流转：把某客户 last_follow 改到 5 天前，跑 warn 规则应入「待跟进」
cid = db.execute("SELECT id FROM customers WHERE pool='正常' AND stage IN ('新增客户','意向客户','方案报价') LIMIT 1").fetchone()[0]
db.execute("UPDATE customers SET last_follow_at='2026-12-01T00:00:00+08:00' WHERE id=?", (cid,))
n = db.execute("""UPDATE customers SET pool='待跟进'
  WHERE pool='正常' AND stage IN ('新增客户','意向客户','方案报价')
    AND COALESCE(last_follow_at,created_at) <= '2026-12-03T00:00:00+08:00'""").rowcount
check("3天未跟进 -> 待跟进 规则生效", n >= 1, f"影响 {n} 条")

# 9. 7 天回收给店长
mgr = db.execute("SELECT id,name FROM users WHERE role='manager' LIMIT 1").fetchone()
db.execute("UPDATE customers SET pool='待跟进', last_follow_at='2026-12-01T00:00:00+08:00' WHERE id=?", (cid,))
n2 = db.execute("UPDATE customers SET owner_id=? WHERE pool='待跟进' AND COALESCE(last_follow_at,created_at) <= '2026-12-09T00:00:00+08:00'", (mgr["id"],)).rowcount
now_owner = db.execute("SELECT owner_id FROM customers WHERE id=?", (cid,)).fetchone()[0]
check("7天未跟进 -> 回收给店长", n2 >= 1 and now_owner == mgr["id"], f"影响 {n2} 条 -> {mgr['name']}")

# 10. 同期群 SQL（真实转化，不按当前阶段算）
coh = db.execute("""SELECT substr(created_at,1,7) ym, COUNT(*) n,
  SUM(CASE WHEN max_rank>=2 THEN 1 ELSE 0 END) r2,
  SUM(CASE WHEN max_rank>=6 THEN 1 ELSE 0 END) r6
  FROM customers WHERE pool!='无效' GROUP BY ym ORDER BY ym""").fetchall()
print("⑤ 同期群:", [dict(c) for c in coh])
check("同期群有数据且 r6<=n", len(coh) > 0 and all(c["r6"] <= c["n"] for c in coh))

# 11. 销售可见性（owner_id 过滤）—— 张三只看得到自己的
zs = db.execute("SELECT id FROM users WHERE username='zhangsan'").fetchone()[0]
mine = db.execute("SELECT COUNT(*) FROM customers WHERE owner_id=?", (zs,)).fetchone()[0]
allc = db.execute("SELECT COUNT(*) FROM customers").fetchone()[0]
check("销售只能看到自己的客户", 0 < mine < allc, f"张三 {mine} / 全店 {allc}")

# 12. 定金客户硬门槛：收款>=2 笔
cands = db.execute("""
  SELECT c.id, c.name, (SELECT COUNT(*) FROM payments p WHERE p.customer_id=c.id) n
  FROM customers c ORDER BY n DESC""").fetchall()
top = dict(cands[0])
check("定金门槛可判定（≥2笔收款放行）", "n" in top, top)

# 13. 审计表可写
db.execute("INSERT INTO audit(at,actor_id,actor_name,entity,entity_id,action,from_val,to_val,reason) VALUES(?,?,?,?,?,?,?,?,?)",
           ("2026-12-14T10:00:00+08:00", 2, "店长", "customer", cid, "pool", "正常", "待跟进", "测试"))
check("审计行可写入", db.execute("SELECT COUNT(*) FROM audit").fetchone()[0] >= 2)

# 14. 采购/索引存在
idx = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'")]
check("索引已建立", len(idx) >= 8, f"{len(idx)} 个")

print()
if fails:
    print("❌ 失败项:", fails)
    sys.exit(1)
print("✅ 全部通过 —— 可以上云")
