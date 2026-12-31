-- 032 v2.17：单户毛利需要的成本字段（只加列，老数据不动；NULL = 还没录，不是 0）
-- 工厂/采购成本记在每张工厂订单上；安装成本记在每个交付项目上；补件成本记在每张补件单上
ALTER TABLE factory_orders ADD COLUMN cost_amount REAL;
ALTER TABLE projects ADD COLUMN install_cost REAL;
ALTER TABLE parts ADD COLUMN cost_amount REAL;
