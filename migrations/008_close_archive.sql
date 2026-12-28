-- 008 结案归档逐项确认 + 收款归属审计
-- archive_items: [{key,label,status:'done'|'na',reason}] 逐项确认（合同/图纸/交接/验收/收款）
ALTER TABLE projects ADD COLUMN archive_items TEXT;
-- 收款归属操作人/时间
ALTER TABLE payments ADD COLUMN assigned_by INTEGER;
ALTER TABLE payments ADD COLUMN assigned_at TEXT;

-- 遗留问题后续责任人 / 截止（结案前未关闭问题必须已指定后续）
ALTER TABLE issues ADD COLUMN follow_owner_id INTEGER;
ALTER TABLE issues ADD COLUMN follow_due_at TEXT;
ALTER TABLE issues ADD COLUMN follow_note TEXT;
