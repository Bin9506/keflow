-- 020 生产模块：工厂订单 / 到货登记 / 缺件补件（规划 11.2、11.3、13）
-- 订单状态：pending 待下单 / ordered 已下单 / producing 生产中 / shipped 已发货 /
--          partial 部分到货 / arrived 已到货 / exception 异常 / done 已完成
CREATE TABLE IF NOT EXISTS factory_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,                   -- 工厂订单编号 GD+yyyymm+3 位序号
  project_id INTEGER NOT NULL,        -- 交付项目
  customer_id INTEGER,                -- 冗余客户，便于按客户负责人做数据范围
  factory_name TEXT,                  -- 工厂
  category TEXT,                      -- 类别（柜体/门板/五金…）
  order_date TEXT,                    -- 下单日期 YYYY-MM-DD
  expected_at TEXT,                   -- 预计到货日期
  arrived_at TEXT,                    -- 全部到货时间
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,                          -- 备注 / 取消原因
  owner_id INTEGER,                   -- 订单负责人
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fo_project ON factory_orders(project_id);
CREATE INDEX IF NOT EXISTS idx_fo_status ON factory_orders(status);
CREATE INDEX IF NOT EXISTS idx_fo_expected ON factory_orders(expected_at);

-- 到货登记：一张订单可分多批到货；累计 qty 与 expected_qty 比较决定 partial / arrived
CREATE TABLE IF NOT EXISTS arrivals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  arrived_at TEXT,
  qty REAL NOT NULL DEFAULT 0,
  expected_qty REAL,                  -- 本批登记时的订单预期数量（留空沿用上一批）
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_arr_order ON arrivals(order_id);
CREATE INDEX IF NOT EXISTS idx_arr_project ON arrivals(project_id);

-- 缺件 / 补件：requested 待下单 / ordered 已下单 / arrived 已到货 / installed 已安装 / cancelled 已取消
CREATE TABLE IF NOT EXISTS parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,                   -- 补件编号 BJ+yyyymm+3 位序号
  project_id INTEGER NOT NULL,
  order_id INTEGER,                   -- 可关联工厂订单
  name TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'requested',
  factory TEXT,
  ordered_at TEXT,
  expected_at TEXT,
  arrived_at TEXT,
  installed_at TEXT,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_part_project ON parts(project_id);
CREATE INDEX IF NOT EXISTS idx_part_status ON parts(status);
CREATE INDEX IF NOT EXISTS idx_part_order ON parts(order_id);