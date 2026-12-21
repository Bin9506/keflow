-- 012 员工头像：员工档案与账号都记录头像（图片 data URL），没有则由前端生成几何头像
ALTER TABLE employees ADD COLUMN avatar TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;
