-- 024 数据范围「指定人员」（规划 17.3）：users.scope_user_ids 存 JSON 数组（user_id 列表）
-- 有值时该账号的数据范围 = 本人 + 所选人员名下的客户（与团队 / 部门并列，不再叠加）；
-- 为空时仍由角色的「看团队数据」data.view_team / 「看部门数据」data.view_dept 决定，再没有就仅本人。
ALTER TABLE users ADD COLUMN scope_user_ids TEXT;
