-- 007 财务：收款关联订单、订单合同金额、退款申请（申请→审批→执行）
ALTER TABLE payments ADD COLUMN project_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_pay_proj ON payments(project_id);
ALTER TABLE projects ADD COLUMN contract_amount REAL;
CREATE TABLE IF NOT EXISTS refund_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  project_id INTEGER,
  payment_id INTEGER,
  amount REAL NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',    -- pending / approved / rejected / executed / cancelled
  requested_by INTEGER, requested_name TEXT, requested_at TEXT NOT NULL,
  approved_by INTEGER, approved_name TEXT, approved_at TEXT, approve_note TEXT,
  executed_by INTEGER, executed_name TEXT, executed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refund_status ON refund_requests(status, id);
