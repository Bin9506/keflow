-- 035 v2.20：客户阶段扩成十二步（新增 / 意向 / 提案 / 报价 / 定金 / 方案 / 深化 / 成交 / 下单 / 生产 / 交付 / 验收，无效仍是池状态）
-- 数据迁移（v2.19 十步 -> 十二步：成交且已下单 -> 下单、stage_rank/max_rank 重算、stage_meta 重建）由启动时的
-- src/stage_flow.rs init35 幂等执行（同样在 .kfdata 导入与库内快照恢复后执行），本文件只补索引。
CREATE INDEX IF NOT EXISTS idx_cust_order_placed ON customers(order_placed_at);
