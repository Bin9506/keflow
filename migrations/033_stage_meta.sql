-- 033 v2.19：客户阶段统一为 10 步（意向 -> 提案 -> 报价 -> 定金 -> 方案 -> 深化 -> 成交 -> 生产 -> 交付 -> 验收），无效仍是池状态
-- 统一阶段元数据表：与 src/core.rs 的 STAGE_META 常量表保持一致（同一份口径）
CREATE TABLE IF NOT EXISTS stage_meta (
  name TEXT PRIMARY KEY,
  sort INTEGER NOT NULL UNIQUE,
  is_win INTEGER NOT NULL DEFAULT 0,
  is_design INTEGER NOT NULL DEFAULT 0,
  precheck TEXT NOT NULL DEFAULT 'none',
  default_days INTEGER,
  color TEXT
);
INSERT OR IGNORE INTO stage_meta(name,sort,is_win,is_design,precheck,default_days,color) VALUES
 ('意向',1,0,0,'none',3,'#64748B'),
 ('提案',2,0,1,'none',5,'#2563EB'),
 ('报价',3,0,1,'quote',3,'#0891B2'),
 ('定金',4,0,1,'deposit_paid',3,'#D97706'),
 ('方案',5,0,1,'scheme_confirmed',5,'#7C3AED'),
 ('深化',6,0,1,'detail_started',7,'#9333EA'),
 ('成交',7,1,0,'contract_active',3,'#0C9D3F'),
 ('生产',8,1,0,'order_placed',15,'#16A34A'),
 ('交付',9,1,0,'none',7,'#0E7490'),
 ('验收',10,1,0,'acceptance',3,'#334155');
ALTER TABLE customers ADD COLUMN order_placed_at TEXT;
CREATE INDEX IF NOT EXISTS idx_cust_stage_sort ON customers(stage);
-- 历史数据无损迁移（旧值不存在的第二次执行自动跳过；反向映射见文件末尾注释）
UPDATE customers SET stage='意向' WHERE stage IN ('新增客户','意向客户');
UPDATE customers SET stage='报价' WHERE stage='方案报价';
UPDATE customers SET stage='定金' WHERE stage='定金客户';
UPDATE customers SET stage='方案' WHERE stage='方案深化' AND COALESCE(detail_user_id,0)=0 AND COALESCE(detail_assigned_at,'')='' AND COALESCE(detail_done_at,'')='';
UPDATE customers SET stage='深化' WHERE stage='方案深化';
UPDATE customers SET stage='成交' WHERE stage='成交客户';
UPDATE customers SET order_placed_at=COALESCE(order_placed_at,(SELECT MIN(COALESCE(NULLIF(order_date,''),substr(created_at,1,10))) FROM factory_orders fo WHERE fo.customer_id=customers.id AND fo.status<>'exception')) WHERE order_placed_at IS NULL AND EXISTS(SELECT 1 FROM factory_orders fo WHERE fo.customer_id=customers.id AND fo.status<>'exception');
UPDATE customers SET stage='生产' WHERE stage='深化下单' AND order_placed_at IS NOT NULL;
UPDATE customers SET stage='成交' WHERE stage='深化下单';
UPDATE customers SET stage='交付' WHERE stage='落地交付安装';
UPDATE customers SET stage='验收' WHERE stage='已结案';
UPDATE customer_stage_logs SET stage='意向' WHERE stage IN ('新增客户','意向客户');
UPDATE customer_stage_logs SET stage='报价' WHERE stage='方案报价';
UPDATE customer_stage_logs SET stage='定金' WHERE stage='定金客户';
UPDATE customer_stage_logs SET stage='深化' WHERE stage='方案深化';
UPDATE customer_stage_logs SET stage='成交' WHERE stage='成交客户';
UPDATE customer_stage_logs SET stage='生产' WHERE stage='深化下单' AND customer_id IN (SELECT id FROM customers WHERE stage IN ('生产','交付','验收'));
UPDATE customer_stage_logs SET stage='成交' WHERE stage='深化下单';
UPDATE customer_stage_logs SET stage='交付' WHERE stage='落地交付安装';
UPDATE customer_stage_logs SET stage='验收' WHERE stage='已结案';
UPDATE customers SET stage_rank = CASE stage WHEN '意向' THEN 1 WHEN '提案' THEN 2 WHEN '报价' THEN 3 WHEN '定金' THEN 4 WHEN '方案' THEN 5 WHEN '深化' THEN 6 WHEN '成交' THEN 7 WHEN '生产' THEN 8 WHEN '交付' THEN 9 WHEN '验收' THEN 10 ELSE COALESCE(stage_rank,1) END;
UPDATE customers SET max_rank = MAX(COALESCE(stage_rank,1), CASE COALESCE(max_rank,1) WHEN 1 THEN 1 WHEN 2 THEN 2 WHEN 3 THEN 3 WHEN 4 THEN 4 WHEN 5 THEN 6 WHEN 6 THEN 7 WHEN 7 THEN CASE WHEN stage='生产' THEN 8 ELSE 7 END WHEN 8 THEN 9 WHEN 9 THEN 10 ELSE COALESCE(max_rank,1) END);
UPDATE settings SET v='意向,提案,报价,定金,方案,深化' WHERE k='pool_stages' AND v='新增客户,意向客户,方案报价,定金客户,方案深化';
INSERT OR IGNORE INTO settings(k,v) VALUES ('designer_board_stages','提案,报价,定金,方案,深化,下单');
INSERT OR IGNORE INTO settings(k,v) VALUES ('deadline_remind_on','1');
INSERT OR IGNORE INTO settings(k,v) VALUES ('deadline_remind_days','2');
-- 反向映射（仅应急回滚参考）：意向 -> 新增客户/意向客户 无法区分，只能统一回退成 意向客户；提案 无旧值；报价->方案报价；定金->定金客户；方案/深化->方案深化；成交->成交客户；生产->深化下单；交付->落地交付安装；验收->已结案
