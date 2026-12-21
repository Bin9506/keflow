// 人事：员工档案（与账号 1:1）+ 多系统角色 + 账号开通
// 约定：
//   - employees.user_id 唯一指向 users.id；员工先建档时自动建一个「未开通」账号壳（pass_hash NULL，不能登录）
//   - users.role 保留为主角色（兼容旧逻辑）；user_roles 存多角色；auth() 取并集
//   - 岗位 position 只是档案文本（多个用逗号分隔），不与系统角色强绑定
import { buildTransferScope } from "./transfers.js";
import { parseScopeUserIds, dataScopeOf } from "./scope.js";
const q = (DB, sql, ...a) => DB.prepare(sql).bind(...a);
const b64ToBuf = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
const bufToB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function hashPw(pw, saltB64) {
  const salt = b64ToBuf(saltB64);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256);
  return bufToB64(bits);
}
const newSalt = () => bufToB64(crypto.getRandomValues(new Uint8Array(16)));

async function nextEmpNo(DB) {
  const r = await q(DB, "SELECT COALESCE(MAX(CAST(substr(employee_no,2) AS INTEGER)),0) m FROM employees WHERE employee_no LIKE 'E%'").first();
  let n = (Number(r?.m) || 0) + 1;
  for (;;) { const no = "E" + String(n).padStart(4, "0"); if (!(await q(DB, "SELECT 1 x FROM employees WHERE employee_no=?", no).first())) return no; n++; }
}

export async function hrRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, loadRoles, rankOf, isSysAdmin } = ctx;
  const DB = env.DB;

  /* 可分配负责人：在职员工（含未开通账号的） */
  if (p === "/assignees" && m === "GET") {
    const rows = (await q(DB, `SELECT e.id emp_id,e.employee_no,e.name,e.department,e.position,u.id,u.role
      FROM employees e JOIN users u ON u.id=e.user_id WHERE e.status='active' AND u.active=1 AND u.username<>'admin' AND u.deleted_at IS NULL ORDER BY e.id`).all()).results || [];
    const allRoles = (await q(DB, "SELECT user_id,role_key FROM user_roles").all()).results || [];
    const byUser = {};
    for (const r of allRoles) (byUser[r.user_id] = byUser[r.user_id] || []).push(r.role_key);
    const rolesMap = await loadRoles(env);
    const POS_ROLE = { "老板": "owner", "店长": "manager", "销售": "sales", "方案": "scheme", "深化": "detail", "后端": "hw", "交付": "butler", "管家": "butler", "总经理": "gm", "系统管理员": "admin", "财务": "finance" };
    return json({ rows: rows.map(r => {
      const keys = new Set([...(byUser[r.id] || []), r.role].filter(Boolean));
      for (const s of String(r.position || "").split(/[,，、\s]+/)) if (POS_ROLE[s]) keys.add(POS_ROLE[s]);
      for (const rk of [...keys]) { const rr = rolesMap[rk]; if (rr && rr.workflow_role) keys.add(rr.workflow_role); }
      return { id: r.id, name: r.name, role: r.role || "", roles: [...keys], employee_no: r.employee_no, position: r.position || "", department: r.department || "" };
    }) });
  }

  /* 数据范围字段（编辑员工 / 开通账号共用）：data_scope = self | team | dept | users
   * users（指定人员）时 scope_user_ids 必须是非空数组、元素都是存在的用户 id；其它取值清空指定人员，回到角色权限决定 */
  const scopeFields = async (b) => {
    if (b.data_scope === undefined && b.scope_user_ids === undefined) return null;
    const ds = String(b.data_scope === undefined ? "users" : b.data_scope);
    if (!["self", "team", "dept", "users"].includes(ds)) return { error: "数据范围取值不对" };
    if (ds !== "users") return { sets: ["scope_user_ids=NULL"], args: [], value: ds };
    const raw = b.scope_user_ids;
    if (!Array.isArray(raw)) return { error: "指定人员必须是数组" };
    if (!raw.length) return { error: "指定人员范围至少选择一人" };
    const ids = [...new Set(raw.map(Number))];
    if (ids.some((x) => !Number.isInteger(x) || x <= 0)) return { error: "指定人员 id 不合法" };
    for (const id of ids) if (!(await q(DB, "SELECT 1 x FROM users WHERE id=?", id).first())) return { error: `指定人员不存在：${id}` };
    return { sets: ["scope_user_ids=?"], args: [JSON.stringify(ids)], value: "users:" + ids.join(",") };
  };

  /* 员工列表（管理页） */
  if (p === "/employees" && m === "GET") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const rows = (await q(DB, `SELECT e.*, u.username, u.role, u.active user_active, u.scope_user_ids, (u.pass_hash IS NOT NULL) has_account,
        mgr.name manager_name,
        (SELECT COUNT(*) FROM customers c WHERE c.owner_id=e.user_id AND c.deleted_at IS NULL) cust_n,
        (SELECT COUNT(*) FROM projects p WHERE (p.owner_id=e.user_id OR p.assignee_id=e.user_id) AND p.status='active') proj_n,
        (SELECT COUNT(*) FROM issues i WHERE i.assignee_id=e.user_id AND i.status<>'closed') issue_n
      FROM employees e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN employees mgr ON mgr.id=e.manager_id
      WHERE (u.username IS NULL OR u.username<>'admin') AND (u.deleted_at IS NULL) ORDER BY e.id`).all()).results || [];
    const allRoles = (await q(DB, "SELECT user_id,role_key FROM user_roles").all()).results || [];
    const byUser = {};
    for (const r of allRoles) (byUser[r.user_id] = byUser[r.user_id] || []).push(r.role_key);
    const rolesMap = await loadRoles(env);
    // 每个账号生效的数据范围：按其全部角色的权限（owner / admin 恒为全店）+ 指定人员字段推导
    const keysOf = (r) => [...new Set([...(byUser[r.user_id] || []), ...(r.role ? [r.role] : [])])];
    const permOf = (keys, k) => keys.some(rk => rk === "owner" || rk === "admin" || !!(rolesMap[rk] && rolesMap[rk].perms && rolesMap[rk].perms[k]));
    return json({ rows: rows.map(r => {
      const scope_user_ids = parseScopeUserIds(r.scope_user_ids), rkeys = keysOf(r);
      return { ...r, scope_user_ids, has_account: !!r.has_account, roles: rkeys,
        data_scope: dataScopeOf({ perms: { "cust.view_all": permOf(rkeys, "cust.view_all"), "data.view_team": permOf(rkeys, "data.view_team"), "data.view_dept": permOf(rkeys, "data.view_dept") }, scope_user_ids }) };
    }) });
  }

  /* 新建员工（先建档；自动建未开通账号壳） */
  if (p === "/employees" && m === "POST") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const b = await body();
    const name = String(b.name || "").trim().slice(0, 40);
    if (!name) return bad("姓名必填");
    let no = String(b.employee_no || "").trim();
    if (no) {
      if (!/^[A-Za-z0-9_-]{2,20}$/.test(no)) return bad("工号 2-20 位字母数字");
      if (await q(DB, "SELECT 1 x FROM employees WHERE employee_no=?", no).first()) return bad("工号已存在");
    } else no = await nextEmpNo(DB);
    const mgr = Number(b.manager_id) || 0;
    if (mgr && !(await q(DB, "SELECT 1 x FROM employees WHERE id=?", mgr).first())) return bad("直属负责人不存在");
    const now = nowCN();
    let uname = "emp" + no.toLowerCase().replace(/[^a-z0-9]/g, "");
    while (await q(DB, "SELECT 1 x FROM users WHERE username=?", uname).first()) uname += String(Math.floor(Math.random() * 10));
    const ur = await q(DB, "INSERT INTO users(username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,NULL,1,1,?)",
      uname, name, "", null, now).run();
    const uid = Number(ur.meta.last_row_id);
    await q(DB, `INSERT INTO employees(employee_no,name,user_id,department,position,manager_id,status,hire_date,leave_date,phone,note,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,NULL,?,?,?,?)`,
      no, name, uid, String(b.department || "").trim().slice(0, 40) || null, String(b.position || "").trim().slice(0, 100) || null,
      mgr || null, "active", String(b.hire_date || "").slice(0, 10) || null, String(b.phone || "").trim().slice(0, 30) || null,
      String(b.note || "").trim().slice(0, 300) || null, now, now).run();
    await audit(env, me, "employee", uid, "create", "", no + " " + name, "");
    return json({ ok: true, user_id: uid, employee_no: no });
  }

  /* 编辑员工 / 状态变更（调岗、停用、离职） */
  let em = p.match(/^\/employees\/(\d+)$/);
  if (em && m === "PATCH") {
    if (!can(me, "user.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const e = await q(DB, "SELECT * FROM employees WHERE id=?", Number(em[1])).first();
    if (!e) return bad("员工不存在", 404);
    const b = await body();
    const sets = [], args = [];
    if (b.name !== undefined) {
      const nm = String(b.name).trim().slice(0, 40);
      if (!nm) return bad("姓名不能为空");
      sets.push("name=?"); args.push(nm);
    }
    const s = (k, col, max) => { if (b[k] !== undefined) { sets.push(col + "=?"); args.push(String(b[k] ?? "").trim().slice(0, max) || null); } };
    s("department", "department", 40); s("position", "position", 100); s("phone", "phone", 30); s("note", "note", 300); s("hire_date", "hire_date", 10);
    const sf = await scopeFields(b);
    if (sf && sf.error) return bad(sf.error);
    if (sf && !e.user_id) return bad("员工缺少关联账号，不能设置数据范围");
    if (b.manager_id !== undefined) {
      const mgr = Number(b.manager_id) || 0;
      if (mgr === e.id) return bad("直属负责人不能是自己");
      if (mgr && !(await q(DB, "SELECT 1 x FROM employees WHERE id=?", mgr).first())) return bad("直属负责人不存在");
      sets.push("manager_id=?"); args.push(mgr || null);
    }
    let statusChanged = null;
    if (b.status && ["active", "leave", "resigned"].includes(b.status) && b.status !== e.status) {
      statusChanged = b.status;
      sets.push("status=?"); args.push(b.status);
      if (b.status === "resigned") { sets.push("leave_date=?"); args.push(String(b.leave_date || "").slice(0, 10) || nowCN().slice(0, 10)); }
      if (b.status === "active") { sets.push("leave_date=?"); args.push(null); }
    }
    if (!sets.length && !sf) return bad("没有要修改的内容");
    if (sets.length) {
      sets.push("updated_at=?"); args.push(nowCN());
      await q(DB, `UPDATE employees SET ${sets.join(",")} WHERE id=?`, ...args, e.id).run();
    }
    if (e.user_id) {
      if (b.name !== undefined) await q(DB, "UPDATE users SET name=? WHERE id=?", String(b.name).trim().slice(0, 40), e.user_id).run();
      if (sf) await q(DB, `UPDATE users SET ${sf.sets.join(",")} WHERE id=?`, ...sf.args, e.user_id).run();
      if (statusChanged) {
        const active = statusChanged === "active" ? 1 : 0;
        await q(DB, "UPDATE users SET active=? WHERE id=?", active, e.user_id).run();
        if (!active) await q(DB, "DELETE FROM sessions WHERE user_id=?", e.user_id).run();
      }
    }
    await audit(env, me, "employee", e.id, statusChanged ? "status" : "edit", e.name,
      statusChanged || (b.name !== undefined ? String(b.name).trim() : e.name), statusChanged || "");
    if (sf) await audit(env, me, "user", e.user_id, "data_scope", "", sf.value, "");
    let pending = null;
    if (statusChanged && statusChanged !== "active" && e.user_id) {
      try { const sc = await buildTransferScope(env, e.user_id);
        pending = { customers: sc.customers.length, projects: sc.project_owners.length + sc.project_assignees.length, issues: sc.issues.length };
      } catch { }
    }
    return json({ ok: true, pending });
  }

  /* 开通/修改账号 + 设置多角色 */
  if ((em = p.match(/^\/employees\/(\d+)\/account$/)) && m === "POST") {
    if (!can(me, "user.manage") && !can(me, "role.manage")) return bad("当前角色没有「人员管理」权限", 403);
    const e = await q(DB, "SELECT * FROM employees WHERE id=?", Number(em[1])).first();
    if (!e) return bad("员工不存在", 404);
    if (e.status !== "active") return bad("已离职/停用的员工不能开通或修改账号");
    const u = await q(DB, "SELECT * FROM users WHERE id=?", e.user_id).first();
    if (!u) return bad("员工缺少关联账号", 500);
    const b = await body();
    const rolesMap = await loadRoles(env);
    const myRank = Math.max(...(me.roles || [me.role]).map(k => rankOf(null, k)));
    // P1-10 原子操作：先完成全部校验，再一次 batch 写入账号 + 角色，任一步失败不留部分变更
    const hasAccount = !!(u.pass_hash && u.salt);
    const sets = [], args = [];
    const roleKeys = Array.isArray(b.roles) ? [...new Set(b.roles.map(x => String(x)).filter(k => rolesMap[k]))] : null;
    if (roleKeys) {
      for (const k of roleKeys) {
        if (k === "admin" && !isSysAdmin(me)) return bad("系统管理员只能由运维授予", 403);
        if (!isSysAdmin(me) && rankOf(rolesMap, k) >= myRank) return bad("不能授予权限不低于自己的角色", 403);
      }
    }
    if (!hasAccount) {
      const un = String(b.username || "").trim();
      if (!/^[a-z0-9_.-]{3,20}$/i.test(un)) return bad("账号 3-20 位字母/数字");
      if (await q(DB, "SELECT 1 x FROM users WHERE username=? AND id<>?", un, u.id).first()) return bad("该登录账号已存在");
      if (!b.password || String(b.password).length < 6) return bad("密码至少 6 位");
    } else if (b.password) {
      if (String(b.password).length < 6) return bad("密码至少 6 位");
    }
    // 数据范围（指定人员 / 团队 / 部门 / 仅本人）：与角色同在 users 表，校验通过后一并写入
    const sf = await scopeFields(b);
    if (sf && sf.error) return bad(sf.error);
    if (sf) { sets.push(...sf.sets); args.push(...sf.args); }
    // 校验全部通过后再构建写入语句
if (roleKeys) { sets.push("role=?"); args.push(roleKeys[0] || ""); }
    if (!hasAccount) {
      const un = String(b.username || "").trim();
      const salt = newSalt();
      sets.push("username=?", "salt=?", "pass_hash=?", "must_change=?"); args.push(un, salt, await hashPw(String(b.password), salt), 0);
    } else if (b.password) {
      const salt = newSalt();
      sets.push("salt=?", "pass_hash=?", "must_change=?"); args.push(salt, await hashPw(String(b.password), salt), 0);
    }
    if (!sets.length && !roleKeys) return bad("没有要修改的内容");
    const stmts = [];
    if (sets.length) stmts.push(DB.prepare(`UPDATE users SET ${sets.join(",")} WHERE id=?`).bind(...args, u.id));
    if (roleKeys) {
      stmts.push(DB.prepare("DELETE FROM user_roles WHERE user_id=?").bind(u.id));
      for (const k of roleKeys) stmts.push(DB.prepare("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)").bind(u.id, k));
    }
    if (b.password || !hasAccount) stmts.push(DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(u.id));
    await DB.batch(stmts);
    if (roleKeys) await audit(env, me, "user", u.id, "roles", "", roleKeys.join(","), "");
    if (sf) await audit(env, me, "user", u.id, "data_scope", "", sf.value, "");
    if (!hasAccount) await audit(env, me, "user", u.id, "account_open", "", String(b.username || "").trim(), "");
    else if (b.password) await audit(env, me, "user", u.id, "password", "", "", "");
    return json({ ok: true });
  }

  return null;
}
