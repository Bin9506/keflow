-- 017 合同管理：合同台账（客户/项目/金额/签订日期/状态/销售/设计/地址/交期/付款计划）
-- 状态：draft 草稿 / active 生效 / changed 变更 / done 完成 / cancelled 已取消（终态）
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,                   -- 合同编号 HT+yyyymm+3 位序号
  customer_id INTEGER NOT NULL,
  project_id INTEGER,                 -- 可关联回款/交付项目
  amount REAL NOT NULL DEFAULT 0,
  sign_date TEXT,                     -- 签订日期 YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'draft',
  sales_id INTEGER,                   -- 销售
  design_id INTEGER,                  -- 设计
  address TEXT,                       -- 安装/收货地址
  delivery_date TEXT,                 -- 交期
  payment_plan TEXT,                  -- 付款计划（JSON 文本）
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cancel_reason TEXT,                 -- 取消原因（取消时必填）
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_contract_customer ON contracts(customer_id);
CREATE INDEX IF NOT EXISTS idx_contract_project ON contracts(project_id);
CREATE INDEX IF NOT EXISTS idx_contract_sign ON contracts(sign_date);
CREATE INDEX IF NOT EXISTS idx_contract_status ON contracts(status);