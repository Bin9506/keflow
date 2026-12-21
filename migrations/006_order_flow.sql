-- 006 订单流程补强：阶段主责人截止时间 / 交接清单确认 / 结案校验字段
ALTER TABLE projects ADD COLUMN stage_due_at TEXT;
ALTER TABLE projects ADD COLUMN stage_due_reason TEXT;

-- 交接申请：接收人确认后才完成交接；缺项可退回交出岗位
CREATE TABLE IF NOT EXISTS project_handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  from_user_id INTEGER,
  from_name TEXT,
  to_user_id INTEGER,
  to_name TEXT,
  from_stage TEXT,
  to_stage TEXT,
  checklist_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending / confirmed / rejected
  reject_note TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ho_proj ON project_handovers(project_id, status);

-- 结案校验：欠款登记 + 归档确认
ALTER TABLE projects ADD COLUMN close_balance_amount REAL;
ALTER TABLE projects ADD COLUMN close_balance_reason TEXT;
ALTER TABLE projects ADD COLUMN close_balance_owner_id INTEGER;
ALTER TABLE projects ADD COLUMN close_next_follow_at TEXT;
ALTER TABLE projects ADD COLUMN archive_ok INTEGER NOT NULL DEFAULT 0;
