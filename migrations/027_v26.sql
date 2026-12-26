-- 027 v2.6：阶段「方案下单」改名「深化下单」（可重复执行）
-- 其余整理（公共池天数、角色开关、admin 账号角色）在程序启动时的一次性整理里做（settings.v26_init）
UPDATE customers SET stage='深化下单' WHERE stage='方案下单';
UPDATE customer_stage_logs SET stage='深化下单' WHERE stage='方案下单';
UPDATE audit SET from_val='深化下单' WHERE from_val='方案下单';
UPDATE audit SET to_val='深化下单' WHERE to_val='方案下单';
UPDATE settings SET v=REPLACE(v,'方案下单','深化下单') WHERE k='pool_stages';
