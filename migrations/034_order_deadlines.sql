-- 034 v2.19：订单时间节点（领导设定，每两天站内提醒，超期整笔标红）
CREATE TABLE IF NOT EXISTS order_deadlines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  node_key TEXT NOT NULL,
  stage_name TEXT NOT NULL,
  due_date TEXT NOT NULL,
  note TEXT,
  set_by INTEGER NOT NULL,
  set_by_name TEXT,
  set_at TEXT NOT NULL,
  updated_by INTEGER,
  updated_by_name TEXT,
  updated_at TEXT,
  remind_every_days INTEGER NOT NULL DEFAULT 2,
  remind_enabled INTEGER NOT NULL DEFAULT 1,
  last_reminded_at TEXT,
  remind_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  done_at TEXT,
  done_by INTEGER,
  done_note TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_deadline_active ON order_deadlines(customer_id, node_key) WHERE status='active';
CREATE INDEX IF NOT EXISTS idx_order_deadline_due ON order_deadlines(status, due_date);
CREATE INDEX IF NOT EXISTS idx_order_deadline_cust ON order_deadlines(customer_id, status);
CREATE INDEX IF NOT EXISTS idx_csl_cust_open ON customer_stage_logs(customer_id, ended_at);
