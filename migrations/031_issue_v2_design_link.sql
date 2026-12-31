-- 031 交付问题单补全 + 方案→深化 设计联动（只加列 / 新建表；老数据不动）

-- ===== 1) issues：问题单补全 =====
ALTER TABLE issues ADD COLUMN customer_id INTEGER;
ALTER TABLE issues ADD COLUMN room TEXT;
ALTER TABLE issues ADD COLUMN cabinet TEXT;
ALTER TABLE issues ADD COLUMN source_stage TEXT;
ALTER TABLE issues ADD COLUMN cause TEXT;
ALTER TABLE issues ADD COLUMN handle_mode TEXT;
ALTER TABLE issues ADD COLUMN resp_type TEXT;
ALTER TABLE issues ADD COLUMN resp_user_id INTEGER;
ALTER TABLE issues ADD COLUMN resp_party TEXT;
ALTER TABLE issues ADD COLUMN cost_estimate REAL;
ALTER TABLE issues ADD COLUMN cost_final REAL;
ALTER TABLE issues ADD COLUMN cost_bearer TEXT;
ALTER TABLE issues ADD COLUMN cost_bearer_user_id INTEGER;
ALTER TABLE issues ADD COLUMN cost_settled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN cost_settled_at TEXT;
ALTER TABLE issues ADD COLUMN cost_note TEXT;
ALTER TABLE issues ADD COLUMN to_factory_account INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN in_project_cost INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN part_id INTEGER;
ALTER TABLE issues ADD COLUMN factory_order_id INTEGER;
ALTER TABLE issues ADD COLUMN design_task_id INTEGER;
ALTER TABLE issues ADD COLUMN client_key TEXT;
ALTER TABLE issues ADD COLUMN nudge_at TEXT;
ALTER TABLE issues ADD COLUMN nudge_by INTEGER;
CREATE INDEX IF NOT EXISTS idx_issue_resp ON issues(resp_type, status);
CREATE INDEX IF NOT EXISTS idx_issue_cust ON issues(customer_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_issue_client_key ON issues(client_key) WHERE client_key IS NOT NULL;

-- ===== 2) parts：补件单关联问题单 =====
ALTER TABLE parts ADD COLUMN issue_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_part_issue ON parts(issue_id);

-- ===== 3) factory_orders：关联深化任务 =====
ALTER TABLE factory_orders ADD COLUMN design_task_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_fo_dtask ON factory_orders(design_task_id);

-- ===== 4) design_tasks / design_versions：方案/深化区分、定稿、客户确认 =====
ALTER TABLE design_tasks ADD COLUMN kind TEXT;
ALTER TABLE design_tasks ADD COLUMN source_task_id INTEGER;
ALTER TABLE design_tasks ADD COLUMN issue_id INTEGER;
ALTER TABLE design_tasks ADD COLUMN handoff_id INTEGER;
ALTER TABLE design_tasks ADD COLUMN confirmed_at TEXT;
ALTER TABLE design_tasks ADD COLUMN confirmed_by INTEGER;
ALTER TABLE design_tasks ADD COLUMN confirm_method TEXT;
ALTER TABLE design_versions ADD COLUMN is_final INTEGER NOT NULL DEFAULT 0;
ALTER TABLE design_versions ADD COLUMN kind TEXT;
CREATE INDEX IF NOT EXISTS idx_dt_cust_kind ON design_tasks(customer_id, kind, status);
CREATE INDEX IF NOT EXISTS idx_dt_designer_kind ON design_tasks(designer_id, kind, status);

-- ===== 5) 设计交接卡 =====
CREATE TABLE IF NOT EXISTS design_handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  customer_id INTEGER NOT NULL,
  project_id INTEGER,
  kind TEXT NOT NULL,
  from_user_id INTEGER, from_name TEXT,
  to_user_id INTEGER, to_name TEXT,
  task_id INTEGER,
  checklist_json TEXT NOT NULL DEFAULT '{}',
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reject_note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dh_cust ON design_handoffs(customer_id, id);
CREATE INDEX IF NOT EXISTS idx_dh_to ON design_handoffs(to_user_id, status);

-- ===== 6) 报价增项（变更单） =====
CREATE TABLE IF NOT EXISTS quote_addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  customer_id INTEGER NOT NULL,
  project_id INTEGER,
  title TEXT NOT NULL,
  reason TEXT,
  amount REAL NOT NULL DEFAULT 0,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_by INTEGER, requested_name TEXT, requested_at TEXT NOT NULL,
  approved_by INTEGER, approved_name TEXT, approved_at TEXT, approve_note TEXT,
  contract_id INTEGER,
  task_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qa_cust ON quote_addons(customer_id, status);
