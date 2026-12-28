-- 004 人事基础：员工档案（与账号 1:1）+ 多系统角色
-- 现有 users 账号回填为员工档案；一个员工可挂多个系统角色（user_roles），users.role 保留为主角色兼容旧逻辑
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_no TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  user_id INTEGER UNIQUE,
  department TEXT,
  position TEXT,
  manager_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  hire_date TEXT,
  leave_date TEXT,
  phone TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emp_user ON employees(user_id);
CREATE INDEX IF NOT EXISTS idx_emp_status ON employees(status);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id INTEGER NOT NULL,
  role_key TEXT NOT NULL,
  PRIMARY KEY (user_id, role_key)
);

INSERT OR IGNORE INTO user_roles(user_id, role_key)
  SELECT id, role FROM users WHERE role IS NOT NULL AND role <> '';

INSERT OR IGNORE INTO employees(employee_no, name, user_id, position, status, created_at, updated_at)
  SELECT 'E' || printf('%04d', u.id), u.name, u.id,
         CASE u.role
           WHEN 'owner' THEN '老板' WHEN 'manager' THEN '店长' WHEN 'sales' THEN '销售'
           WHEN 'scheme' THEN '方案' WHEN 'detail' THEN '深化' WHEN 'hw' THEN '后端'
           WHEN 'butler' THEN '管家' WHEN 'gm' THEN '总经理' WHEN 'admin' THEN '系统管理员'
           ELSE COALESCE(NULLIF(u.role, ''), '') END,
         CASE WHEN u.active = 1 THEN 'active' ELSE 'leave' END,
         u.created_at, u.created_at
  FROM users u
  WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id);
