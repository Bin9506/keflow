-- 013 头像库：管理员维护的共享头像库（供员工选择）+ 员工可自定义上传头像
CREATE TABLE IF NOT EXISTS avatar_lib (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  data TEXT NOT NULL,          -- avatar:<key>（内置）或 data:image/...（管理员上传）
  sort INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
