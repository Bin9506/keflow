-- 009 安装安排：管家录入师傅与进场时间
ALTER TABLE projects ADD COLUMN installer_name TEXT;
ALTER TABLE projects ADD COLUMN installer_phone TEXT;
ALTER TABLE projects ADD COLUMN install_at TEXT;
