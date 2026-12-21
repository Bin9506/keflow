-- 门店客户全流程CRM · D1 schema
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,                              -- 自定义角色直接落 role key（CHECK 约束已在线上移除）
  pass_hash TEXT,
  salt TEXT,
  must_change INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  last_login TEXT,                                  -- 最近登录时间（人员列表显示）
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  phone TEXT,
  phone_norm TEXT,
  address TEXT,
  channel TEXT,
  stage TEXT NOT NULL DEFAULT '新增客户',
  stage_rank INTEGER NOT NULL DEFAULT 1,
  max_rank INTEGER NOT NULL DEFAULT 1,
  pool TEXT NOT NULL DEFAULT '正常',
  owner_id INTEGER,
  created_at TEXT NOT NULL,
  last_follow_at TEXT,
  next_follow_at TEXT,
  quote_amount REAL NOT NULL DEFAULT 0,
  deal_amount REAL NOT NULL DEFAULT 0,
  paid_amount REAL NOT NULL DEFAULT 0,
  tags TEXT,
  note TEXT,
  invalid_reason TEXT,
  updated_at TEXT NOT NULL,
  -- 客户 360 档案（商用版）
  community TEXT, house_type TEXT, area REAL, style TEXT, grade TEXT,
  measure_at TEXT, decorate_stage TEXT, wechat TEXT, budget REAL,
  -- 回收站：软删除（deleted_at 为空表示正常客户）
  deleted_at TEXT, deleted_by INTEGER, del_reason TEXT, del_batch TEXT
);
CREATE INDEX IF NOT EXISTS idx_cust_owner ON customers(owner_id);
CREATE INDEX IF NOT EXISTS idx_cust_phone ON customers(phone_norm);
CREATE INDEX IF NOT EXISTS idx_cust_stage ON customers(stage);
CREATE INDEX IF NOT EXISTS idx_cust_pool ON customers(pool);
CREATE INDEX IF NOT EXISTS idx_cust_created ON customers(created_at);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  seq INTEGER,
  category TEXT,
  name TEXT,
  spec TEXT,
  qty REAL DEFAULT 1,
  price REAL DEFAULT 0,
  amount REAL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_cust ON quotes(customer_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  seq INTEGER,
  pay_date TEXT,
  amount REAL DEFAULT 0,
  method TEXT,
  kind TEXT,
  proof_key TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pay_cust ON payments(customer_id);

CREATE TABLE IF NOT EXISTS followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  method TEXT,
  content TEXT,
  next_action TEXT,
  user_id INTEGER,
  effective INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fu_cust ON followups(customer_id);
CREATE INDEX IF NOT EXISTS idx_fu_at ON followups(at);

CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  at TEXT,
  times INTEGER DEFAULT 1,
  kind TEXT,
  note TEXT,
  photo_key TEXT,
  checker TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dl_cust ON deliveries(customer_id);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_id INTEGER,
  actor_name TEXT,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  from_val TEXT,
  to_val TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);

CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT
);
INSERT OR IGNORE INTO settings(k,v) VALUES
  ('pool_days_warn','6'),
  ('pool_days_reclaim','14'),
  ('pool_stages','新增客户,意向客户,方案报价,定金客户,方案深化');

-- 照片（R2 未启用时兜底：base64 存 D1；启用 R2 后自动走 BUCKET，本表不再写入）
CREATE TABLE IF NOT EXISTS photos (
  key TEXT PRIMARY KEY,
  cid INTEGER,
  mime TEXT NOT NULL DEFAULT 'image/jpeg',
  b64 TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  by_id INTEGER,
  created_at TEXT NOT NULL
);

-- 每日自动备份快照（只留最近 14 份）
CREATE TABLE IF NOT EXISTS backups (
  at TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'auto',
  bytes INTEGER NOT NULL DEFAULT 0,
  json TEXT NOT NULL,                -- enc=gzip 时是 base64 的 gzip 数据
  enc TEXT DEFAULT 'raw',
  raw INTEGER DEFAULT 0              -- 压缩前字节数
);
