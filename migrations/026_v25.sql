-- 026 v2.5：池认领申请、报价版本、负责人接手时间
-- 可重复执行：表用 IF NOT EXISTS，加列重复时由迁移器忽略 duplicate column
CREATE TABLE IF NOT EXISTS pool_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  pool TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  user_name TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_at TEXT NOT NULL,
  decided_by INTEGER, decided_name TEXT, decided_at TEXT, decide_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_pool_claims_status ON pool_claims(status, id);
CREATE INDEX IF NOT EXISTS idx_pool_claims_cust ON pool_claims(customer_id);
CREATE TABLE IF NOT EXISTS quote_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  file_key TEXT, file_name TEXT,
  note TEXT,
  created_by INTEGER, created_name TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_versions_cust ON quote_versions(customer_id, version);
ALTER TABLE customers ADD COLUMN assigned_at TEXT;
