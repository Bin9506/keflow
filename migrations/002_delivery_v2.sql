-- 002 交付 V2：站内消息 + 老板实时动态（独立事件表）
-- messages：轮到谁办就通知谁。同一事件对同一人 event_key 去重，重试不刷屏。
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_id INTEGER NOT NULL,              -- 收件人
  kind TEXT NOT NULL,                  -- issue_assign / issue_accept / issue_review / issue_return / issue_close / project_advance / overdue ...
  project_id INTEGER,
  issue_id INTEGER,
  title TEXT NOT NULL,
  body TEXT,
  next_step TEXT,                      -- 点开该干什么
  event_key TEXT NOT NULL,             -- 去重键：kind:entity:entity_id:to_id:seq
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_event ON messages(event_key);
CREATE INDEX IF NOT EXISTS idx_msg_to ON messages(to_id, read_at, id);

-- events：老板首页「订单实时动态」的事件源。业务动作保存成功后写入，员工不另填。
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,                -- project / issue / customer / payment ...
  entity_id INTEGER,
  project_id INTEGER,
  customer_id INTEGER,
  actor_id INTEGER,
  actor_name TEXT,
  actor_role TEXT,                     -- 操作人岗位，动态里显示
  action TEXT NOT NULL,                -- create / stage / drawing / assign / review_pass ...
  summary TEXT,                        -- 关键变化（人话）
  from_val TEXT,
  to_val TEXT,
  next_step TEXT,                      -- 下一步
  assignee_id INTEGER,                 -- 下一步实际责任人
  risk INTEGER NOT NULL DEFAULT 0,     -- 1=逾期/延期/复核退回等风险，老板端标红
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evt_id ON events(id);
CREATE INDEX IF NOT EXISTS idx_evt_proj ON events(project_id, id);
CREATE INDEX IF NOT EXISTS idx_evt_at ON events(created_at);
