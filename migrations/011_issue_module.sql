-- 011 售后模块：协同人 + 全店售后查看权限 + 查询索引
ALTER TABLE issues ADD COLUMN helper_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_issue_status_due ON issues(status, due_at);
CREATE INDEX IF NOT EXISTS idx_issue_assignee ON issues(assignee_id, status);
CREATE INDEX IF NOT EXISTS idx_issue_helper ON issues(helper_id, status);
