-- 022 渠道管理 + 渠道分析（规划 5.2 / 14.5）
-- channels：渠道字典（统计时按 customers.channel 文本 = channels.name 匹配）
-- channel_costs：渠道月度费用，amount 为整数分；同一渠道同一月份只保留一条（登记即覆盖）
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,          -- 渠道名称（与客户档案「渠道」一致）
  type TEXT,                          -- 渠道类型（自由填写：线上 / 异业 / 自然客流…）
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,  -- 1 启用 / 0 停用
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL,
  period TEXT NOT NULL,               -- 月份 YYYY-MM
  amount INTEGER NOT NULL DEFAULT 0,  -- 整数（分）
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_channel_cost_channel ON channel_costs(channel_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_cost_period ON channel_costs(channel_id, period);
