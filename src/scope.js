// 数据范围（各模块共用）：全店 / 指定人员 / 团队 / 部门 / 仅本人（规划 17.3）
//   - cust.view_all                          → 全店（sql 为空串，不再加条件）
//   - users.scope_user_ids 非空（指定人员）    → 本人 + 所选人员名下；与团队 / 部门并列，不再叠加
//   - data.view_team / data.view_dept          → 团队 ∪ 部门（auth() 预计算 team_ids / dept_ids，已含本人）
//   - 以上都没有                               → 仅本人
// 查询方按列名取片段：scopeSqlFor(me, { col: "c.owner_id" }) → { sql, args }；sql 为空串表示不限。

/* 解析 users.scope_user_ids（JSON 数组文本）；坏数据一律当作空 */
export function parseScopeUserIds(raw) {
  try {
    const a = JSON.parse(raw || "[]");
    if (!Array.isArray(a)) return [];
    return [...new Set(a.map(Number).filter((x) => Number.isInteger(x) && x > 0))];
  } catch { return []; }
}

/* 当前账号可见的 user_id 列表（含本人）；null 表示没有团队 / 部门 / 指定人员范围，调用方回退仅本人 */
export function scopeUserIds(me) {
  if (!me) return null;
  if (Array.isArray(me.scope_user_ids) && me.scope_user_ids.length) {
    return [...new Set([Number(me.id), ...me.scope_user_ids.map(Number)].filter((x) => Number.isInteger(x) && x > 0))];
  }
  const ids = new Set();
  if (me.perms && me.perms["data.view_team"] && Array.isArray(me.team_ids)) for (const id of me.team_ids) if (id) ids.add(id);
  if (me.perms && me.perms["data.view_dept"] && Array.isArray(me.dept_ids)) for (const id of me.dept_ids) if (id) ids.add(id);
  return ids.size ? [...ids] : null;
}

/* 数据范围 SQL 片段：col 为客户负责人列（如 "owner_id" / "c.owner_id"） */
export function scopeSqlFor(me, { col }) {
  if (me && me.perms && me.perms["cust.view_all"]) return { sql: "", args: [] };
  const ids = scopeUserIds(me) || [me.id];
  if (ids.length === 1) return { sql: `${col}=?`, args: [ids[0]] };
  return { sql: `${col} IN (${ids.map(() => "?").join(",")})`, args: [...ids] };
}

/* 当前生效的范围类型（all / users / team / dept / self），给前端展示与 /employees 列表用 */
export function dataScopeOf(me) {
  if (me && me.perms && me.perms["cust.view_all"]) return "all";
  if (me && Array.isArray(me.scope_user_ids) && me.scope_user_ids.length) return "users";
  if (me && me.perms && me.perms["data.view_team"]) return "team";
  if (me && me.perms && me.perms["data.view_dept"]) return "dept";
  return "self";
}
