-- 021 报价多版本 + 按空间明细（规划 10.3）
-- 一张报价单 quote_sheets 含多个版本：同一客户 version 从 1 自增；明细 quote_sheet_items 按空间分组。
-- 金额：行小计 = 数量 × 单价 - 行优惠（不落库，读取时计算）；整单合计 = Σ行小计 - 整单优惠。
-- 状态：draft 草稿（可改可删）→ confirmed 已确认（锁定，只能复制出新版本）/ archived 归档。
CREATE TABLE IF NOT EXISTS quote_sheets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,                   -- 报价单号 BJ+yyyymm+3 位序号
  customer_id INTEGER NOT NULL,
  project_id INTEGER,                 -- 可关联交付/回款项目
  version INTEGER NOT NULL DEFAULT 1, -- 同一客户内自增
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  discount REAL NOT NULL DEFAULT 0,   -- 整单优惠
  note TEXT,
  total_amount REAL NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qs_customer ON quote_sheets(customer_id);
CREATE INDEX IF NOT EXISTS idx_qs_status ON quote_sheets(status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_qs_customer_version ON quote_sheets(customer_id, version);

CREATE TABLE IF NOT EXISTS quote_sheet_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id INTEGER NOT NULL,
  space TEXT NOT NULL,                -- 空间（前端传入，后端只校验非空）
  sort INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,                 -- 产品
  category TEXT,
  material TEXT,
  color TEXT,
  length REAL,
  width REAL,
  height REAL,
  qty REAL NOT NULL DEFAULT 1,
  unit TEXT,
  unit_price REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,   -- 行优惠
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qsi_sheet ON quote_sheet_items(sheet_id);
