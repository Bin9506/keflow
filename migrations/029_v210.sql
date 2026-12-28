-- 029 v2.10：客户进公共池后不再挂在原销售名下。只加一列记「原负责人」，不动已有数据；
-- 已经在公共池里、还挂着负责人的客户，程序启动时整理一次（把负责人记到这一列，再清空负责人；可重复执行）
ALTER TABLE customers ADD COLUMN pool_from_owner_id INTEGER;
