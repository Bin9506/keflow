-- 001 交付模块：交付项目 / 节点记录 / 附件与图纸版本 / 问题单
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  install_address TEXT,
  ref_no TEXT,
  owner_id INTEGER,
  stage TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  cancel_reason TEXT,
  due_date TEXT,
  handover_note TEXT,
  drawing_version INTEGER NOT NULL DEFAULT 0,
  drawing_key TEXT,
  next_step TEXT,
  assignee_id INTEGER,
  workflow TEXT,
  idem_key TEXT UNIQUE,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proj_cust ON projects(customer_id);
CREATE INDEX IF NOT EXISTS idx_proj_stage ON projects(status, stage);

CREATE TABLE IF NOT EXISTS project_nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  planned_at TEXT,
  done_at TEXT,
  note TEXT,
  from_stage TEXT,
  to_stage TEXT,
  reason TEXT,
  actor_id INTEGER,
  actor_name TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pnode_proj ON project_nodes(project_id, id);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  version INTEGER,
  key TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  note TEXT,
  uploaded_by INTEGER,
  uploaded_name TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_att_ent ON attachments(entity, entity_id);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  descr TEXT NOT NULL,
  part TEXT,
  qty INTEGER,
  assignee_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  due_at TEXT,
  result TEXT,
  created_by INTEGER,
  closed_by INTEGER,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issue_proj ON issues(project_id, status);

CREATE TABLE IF NOT EXISTS issue_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor_id INTEGER,
  actor_name TEXT,
  note TEXT,
  from_status TEXT,
  to_status TEXT,
  created_at TEXT NOT NULL
);
