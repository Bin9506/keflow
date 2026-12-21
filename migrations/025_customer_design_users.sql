-- 025 客户档案上的方案 / 深化负责人（销售可指派、可更改；列表「方案」「深化」列直接显示）
ALTER TABLE customers ADD COLUMN scheme_user_id INTEGER;
ALTER TABLE customers ADD COLUMN detail_user_id INTEGER;
