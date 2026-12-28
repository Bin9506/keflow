-- 018 设计中心：量房记录 + 设计任务 / 方案版本（规划 10.1、10.2）
CREATE TABLE IF NOT EXISTS measure_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  project_id INTEGER,
  visit_at TEXT,
  address TEXT,
  measurer_id INTEGER,
  contact TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'planned',   -- planned / done / cancelled
  done_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mv_customer ON measure_visits(customer_id);
CREATE INDEX IF NOT EXISTS idx_mv_project ON measure_visits(project_id);
CREATE INDEX IF NOT EXISTS idx_mv_status ON measure_visits(status);

CREATE TABLE IF NOT EXISTS design_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  customer_id INTEGER NOT NULL,
  project_id INTEGER,
  designer_id INTEGER,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo',      -- todo / accepted / in_progress / revision / confirm_pending / confirmed / done
  due_at TEXT,
  accepted_at TEXT,
  finished_at TEXT,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dt_customer ON design_tasks(customer_id);
CREATE INDEX IF NOT EXISTS idx_dt_project ON design_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_dt_designer ON design_tasks(designer_id);
CREATE INDEX IF NOT EXISTS idx_dt_status ON design_tasks(status);

CREATE TABLE IF NOT EXISTS design_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  file_key TEXT NOT NULL,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dv_task ON design_versions(task_id, version);