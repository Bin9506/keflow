-- 023 统一任务中心 + 自动任务规则（规划第九节）
-- tasks：手工任务（event_key 为空）与业务事件自动生成的任务（event_key 唯一，同一业务事件只生成一次）
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,                        -- 任务编号 RW+yyyymm+3 位序号
  type TEXT NOT NULL DEFAULT 'manual',     -- manual 手工 / 业务事件名
  customer_id INTEGER,
  project_id INTEGER,
  factory_order_id INTEGER,
  created_by INTEGER,
  owner_id INTEGER,                        -- 负责人
  collaborators TEXT NOT NULL DEFAULT '[]', -- 协同人 user id 的 JSON 数组
  priority TEXT NOT NULL DEFAULT 'normal', -- low / normal / high
  title TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending 待接收 / accepted 已接收 / doing 处理中 / confirm 待确认 / done 已完成 / cancelled 已取消
  event_key TEXT UNIQUE,                   -- 幂等键 ${event}:${customer_id}:${project_id}:${factory_order_id}，手工任务为 NULL
  due_at TEXT,                             -- 截止日 YYYY-MM-DD
  done_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_owner_status ON tasks(owner_id, status);
CREATE INDEX IF NOT EXISTS idx_task_due ON tasks(due_at);
CREATE INDEX IF NOT EXISTS idx_task_customer ON tasks(customer_id);
CREATE INDEX IF NOT EXISTS idx_task_event ON tasks(event_key);

CREATE TABLE IF NOT EXISTS task_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,                    -- create / accept / start / complete / cancel / transfer
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_log ON task_logs(task_id);

-- 自动任务规则：业务事件 → 默认标题 + 几天后到期；role_key 预留给按岗位解析负责人
CREATE TABLE IF NOT EXISTS task_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  due_days INTEGER NOT NULL DEFAULT 3,
  enabled INTEGER NOT NULL DEFAULT 1,
  role_key TEXT
);

INSERT OR IGNORE INTO task_rules(event,title,due_days,enabled) VALUES
  ('customer_assigned', '首次跟进', 3, 1),
  ('measure_booked', '确认量房', 1, 1),
  ('measure_done', '制作方案', 5, 1),
  ('design_done', '邀约客户', 2, 1),
  ('deposit_paid', '方案深化', 3, 1),
  ('contract_active', '审核下单', 2, 1),
  ('factory_ordered', '生产跟踪', 7, 1),
  ('order_arrived', '安排安装', 2, 1),
  ('install_done', '客户验收', 2, 1),
  ('acceptance_done', '检查尾款', 2, 1),
  ('install_issue', '售后及补件', 1, 1),
  ('part_arrived', '重新安装', 2, 1);
