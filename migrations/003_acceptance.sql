-- 003 验收记录：结案前必须有一条验收记录（时间、确认人、结果；支持凭证附件与遗留问题标记）
CREATE TABLE IF NOT EXISTS acceptances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  at TEXT,                          -- 验收时间
  confirmed_by TEXT,                -- 确认人（客户/签字人姓名）
  result TEXT NOT NULL,             -- 结果描述
  has_legacy INTEGER NOT NULL DEFAULT 0,  -- 是否带遗留问题
  legacy_note TEXT,                 -- 遗留问题说明（带遗留问题时必填）
  photo_key TEXT,                   -- 验收凭证附件
  by_id INTEGER,                    -- 登记人
  by_name TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accept_proj ON acceptances(project_id, id);
