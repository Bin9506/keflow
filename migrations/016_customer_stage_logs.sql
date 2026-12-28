-- 016 客户阶段起止记录：每进入一个阶段记开始时间，离开时补结束时间（精确到日期+时分）
CREATE TABLE IF NOT EXISTS customer_stage_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  stage TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  actor_id INTEGER,
  actor_name TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_csl_customer ON customer_stage_logs(customer_id, id);
CREATE INDEX IF NOT EXISTS idx_csl_stage ON customer_stage_logs(stage);
