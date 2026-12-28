-- 010 角色/岗位更名：管家 → 交付（角色 key 仍为 butler，权限不变）
UPDATE settings SET v = REPLACE(v, '"name":"管家"', '"name":"交付"') WHERE k = 'roles';
UPDATE employees SET position = REPLACE(position, '管家', '交付') WHERE position LIKE '%管家%';
