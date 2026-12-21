-- 005 责任转交申请：接收人确认后才实际生效（确认前原负责人不变）
CREATE TABLE IF NOT EXISTS transfer_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user_id INTEGER NOT NULL,
  from_name TEXT,
  to_user_id INTEGER NOT NULL,
  to_name TEXT,
  reason TEXT,
  scope_json TEXT NOT NULL,          -- 发起时的转交清单快照
  summary TEXT,                      -- 人读摘要
  status TEXT NOT NULL DEFAULT 'pending', -- pending / confirmed / rejected / cancelled
  created_by INTEGER,
  created_by_name TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by INTEGER,
  decide_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_tr_to ON transfer_requests(to_user_id, status);
CREATE INDEX IF NOT EXISTS idx_tr_from ON transfer_requests(from_user_id, status);
