-- 014 移除头像功能：删除员工/账号的 avatar 列、删除头像库表
DROP TABLE IF EXISTS avatar_lib;
ALTER TABLE employees DROP COLUMN avatar;
ALTER TABLE users DROP COLUMN avatar;
