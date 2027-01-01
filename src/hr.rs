//! Port of node-ref/src/hr.js (employee files, multi-role accounts, data scope).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

fn next_emp_no(db: &Db) -> R<String> {
    let r = db.one("SELECT COALESCE(MAX(CAST(substr(employee_no,2) AS INTEGER)),0) m FROM employees WHERE employee_no LIKE 'E%'", &[])?;
    let mut k = n0(g(&r, "m")) + 1.0;
    loop {
        let no = format!("E{}", pad_start(&fstr(k), 4, '0'));
        if !truthy(&db.one("SELECT 1 x FROM employees WHERE employee_no=?", &p![no])?) { return Ok(no); }
        k += 1.0;
    }
}
fn pos_role(x: &str) -> Option<&'static str> {
    Some(match x { "店长" => "manager", "销售" => "sales", "方案" => "scheme", "深化" => "detail", "后端" => "hw", "交付" | "管家" => "butler", "总经理" => "gm", "系统管理员" | "管理员" => "admin", "财务" => "finance", _ => return None })
}
struct Sf { sets: Vec<String>, args: Vec<V>, value: String }
/// scopeFields(b): Ok(None) = not requested; Ok(Some(Err(msg))) = validation error
fn scope_fields(db: &Db, b: &V) -> R<Option<Result<Sf, String>>> {
    if !has(b, "data_scope") && !has(b, "scope_user_ids") { return Ok(None); }
    let ds = if has(b, "data_scope") { s(g(b, "data_scope")) } else { "users".to_string() };
    if !["self", "team", "dept", "users"].contains(&ds.as_str()) { return Ok(Some(Err("数据范围取值不对".into()))); }
    if ds != "users" { return Ok(Some(Ok(Sf { sets: vec!["scope_user_ids=NULL".into()], args: vec![], value: ds }))); }
    let raw = match g(b, "scope_user_ids").as_array() { Some(a) => a, None => return Ok(Some(Err("指定人员必须是数组".into()))) };
    if raw.is_empty() { return Ok(Some(Err("指定人员范围至少选择一人".into()))); }
    let mut ids: Vec<f64> = vec![];
    for x in raw { let f = n(x); if !ids.iter().any(|y| *y == f || (y.is_nan() && f.is_nan())) { ids.push(f); } }
    if ids.iter().any(|x| !x.is_finite() || x.fract() != 0.0 || *x <= 0.0) { return Ok(Some(Err("指定人员 id 不合法".into()))); }
    for id in &ids { if !truthy(&db.one("SELECT 1 x FROM users WHERE id=?", &p![num(*id)])?) { return Ok(Some(Err(format!("指定人员不存在：{}", fstr(*id))))); } }
    let list: Vec<String> = ids.iter().map(|x| fstr(*x)).collect();
    Ok(Some(Ok(Sf { sets: vec!["scope_user_ids=?".into()], args: vec![json!(format!("[{}]", list.join(",")))], value: format!("users:{}", list.join(",")) })))
}
fn by_user(db: &Db) -> R<Vec<(V, Vec<V>)>> {
    let mut out: Vec<(V, Vec<V>)> = vec![];
    for r in db.all("SELECT user_id,role_key FROM user_roles", &[])? {
        match out.iter_mut().find(|(k, _)| eq(k, g(&r, "user_id"))) { Some((_, v)) => v.push(g(&r, "role_key").clone()), None => out.push((g(&r, "user_id").clone(), vec![g(&r, "role_key").clone()])) }
    }
    Ok(out)
}
fn roles_of<'a>(bu: &'a [(V, Vec<V>)], uid: &V) -> &'a [V] { bu.iter().find(|(k, _)| eq(k, uid) && !uid.is_null()).map(|(_, v)| v.as_slice()).unwrap_or(&[]) }
fn push_u(v: &mut Vec<V>, x: V) { if !v.iter().any(|y| y == &x) { v.push(x); } }
const NOPERM: &str = "当前角色没有「人员管理」权限";

/// S1：员工侧改账号 / 改资料不能绕过 /users 的账号保护（与 admin.rs 同一条规则）。
/// - 内置 admin 账号只能在数据库维护，接口里不动；
/// - 带管理员角色（admin / owner）的账号，只有管理员（admin / owner 角色）能操作；
/// - 其他调用者（如人事 hr）只能操作职级严格低于自己的账号（user_rank < me_rank）；
///   尚未分配角色的账号按默认销售（rank 1）算，保证人事能给新员工开通账号。
/// 返回 Some(resp) 表示拒绝。
fn guard_manage_account(db: &Db, me: &V, target_uid: &V) -> R<Option<Resp>> {
    if !truthy(target_uid) { return Ok(None); }
    let u = db.one("SELECT id,username,role FROM users WHERE id=?", &p![target_uid])?;
    if !truthy(&u) { return Ok(None); }
    if g(&u, "username").as_str() == Some("admin") { return Ok(Some(bad("管理员账号只能在数据库里维护", 403))); }
    let trole = st(g(&u, "role"));
    let reff = role_of(&u);
    let target_admin = trole == "admin" || trole == "owner" || reff == "admin" || reff == "owner" || is_admin_account(db, target_uid)?;
    let caller_admin = is_sys_admin(me) || is_boss(me);
    if target_admin {
        if !caller_admin { return Ok(Some(bad("管理员账号只能由管理员操作", 403))); }
        return Ok(None);
    }
    if caller_admin { return Ok(None); }
    let has_roles = truthy(&db.one("SELECT 1 x FROM user_roles WHERE user_id=? LIMIT 1", &p![target_uid])?);
    let fallback = if has_roles { g(&u, "role").clone() } else { json!(reff) };
    if !(user_rank(db, target_uid, &fallback) < me_rank(me)) { return Ok(Some(bad("不能修改权限不低于自己的账号", 403))); }
    Ok(None)
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    if p == "/assignees" && m == "GET" {
        let rows = db.all("SELECT e.id emp_id,e.employee_no,e.name,e.department,e.position,u.id,u.role, (u.role IN ('admin','chairman') OR EXISTS(SELECT 1 FROM user_roles r9 WHERE r9.user_id=u.id AND r9.role_key IN ('admin','chairman'))) is_admin
      FROM employees e JOIN users u ON u.id=e.user_id WHERE e.status='active' AND u.active=1 AND u.username<>'admin' AND u.deleted_at IS NULL ORDER BY e.id", &[])?;
        let bu = by_user(db)?;
        let roles_map = load_roles(db, cx.gl, false)?;
        let out: Vec<V> = rows.iter().map(|r| {
            let mut keys: Vec<V> = vec![];
            for k in roles_of(&bu, g(r, "id")) { if truthy(k) { push_u(&mut keys, k.clone()); } }
            if truthy(g(r, "role")) { push_u(&mut keys, g(r, "role").clone()); }
            for part in re(r"[,，、\s]+").split(&s0(g(r, "position"))) { if let Some(k) = pos_role(part) { push_u(&mut keys, json!(k)); } }
            for rk in keys.clone() { let wr = g(g(&roles_map, st(&rk)), "workflow_role"); if truthy(wr) { push_u(&mut keys, wr.clone()); } }
            json!({"id": g(r, "id"), "name": g(r, "name"), "admin": truthy(g(r, "is_admin")), "role": or(g(r, "role"), json!("")), "roles": keys, "employee_no": g(r, "employee_no"), "position": or(g(r, "position"), json!("")), "department": or(g(r, "department"), json!(""))})
        }).collect();
        return o(json(json!({"rows": out})));
    }

    if p == "/employees" && m == "GET" {
        if !can(&me, "user.manage") { return o(bad(NOPERM, 403)); }
        let rows = db.all("SELECT e.*, u.username, u.role, u.active user_active, u.scope_user_ids, (u.pass_hash IS NOT NULL) has_account,
        mgr.name manager_name,
        (SELECT COUNT(*) FROM customers c WHERE c.owner_id=e.user_id AND c.deleted_at IS NULL) cust_n,
        (SELECT COUNT(*) FROM projects p WHERE (p.owner_id=e.user_id OR p.assignee_id=e.user_id) AND p.status='active') proj_n,
        (SELECT COUNT(*) FROM issues i WHERE i.assignee_id=e.user_id AND i.status<>'closed') issue_n
      FROM employees e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN employees mgr ON mgr.id=e.manager_id
      WHERE (u.username IS NULL OR u.username<>'admin') AND (u.deleted_at IS NULL) ORDER BY e.id", &[])?;
        let bu = by_user(db)?;
        let roles_map = load_roles(db, cx.gl, false)?;
        let out: Vec<V> = rows.iter().map(|r| {
            let mut rkeys: Vec<V> = vec![];
            for k in roles_of(&bu, g(r, "user_id")) { push_u(&mut rkeys, k.clone()); }
            if truthy(g(r, "role")) { push_u(&mut rkeys, g(r, "role").clone()); }
            let perm = |k: &str| rkeys.iter().any(|rk| { let x = st(rk); x == "owner" || x == "admin" || truthy(g(g(g(&roles_map, x), "perms"), k)) });
            let sids = parse_scope_user_ids(g(r, "scope_user_ids"));
            let dsc = data_scope_of(&json!({"perms": {"cust.view_all": perm("cust.view_all"), "data.view_team": perm("data.view_team"), "data.view_dept": perm("data.view_dept")}, "scope_user_ids": sids}));
            merge(r, json!({"scope_user_ids": sids, "has_account": truthy(g(r, "has_account")), "roles": rkeys, "data_scope": dsc}))
        }).collect();
        return o(json(json!({"rows": out})));
    }

    if p == "/employees" && m == "POST" {
        if !can(&me, "user.manage") { return o(bad(NOPERM, 403)); }
        let b = cx.body();
        let tr = |k: &str, max: i64| jslice(s0(g(&b, k)).trim(), 0, Some(max));
        let name = tr("name", 40);
        if name.is_empty() { return o(bad400("姓名必填")); }
        let mut no = s0(g(&b, "employee_no")).trim().to_string();
        if !no.is_empty() {
            if !rtest(r"^[A-Za-z0-9_-]{2,20}$", &no) { return o(bad400("工号 2-20 位字母数字")); }
            if truthy(&db.one("SELECT 1 x FROM employees WHERE employee_no=?", &p![no])?) { return o(bad400("工号已存在")); }
        } else { no = next_emp_no(db)?; }
        let mgr = n0(g(&b, "manager_id"));
        if mgr != 0.0 && !truthy(&db.one("SELECT 1 x FROM employees WHERE id=?", &p![num(mgr)])?) { return o(bad400("直属负责人不存在")); }
        let now = now_cn();
        let mut uname = format!("emp{}", re(r"[^a-z0-9]").replace_all(&no.to_lowercase(), ""));
        while truthy(&db.one("SELECT 1 x FROM users WHERE username=?", &p![uname])?) { uname.push_str(&(rand_bytes(1)[0] % 10).to_string()); }
        let ur = db.run("INSERT INTO users(username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,NULL,1,1,?)", &p![uname, name, "", V::Null, now])?;
        let uid = rid(&ur);
        db.run("INSERT INTO employees(employee_no,name,user_id,department,position,manager_id,status,hire_date,leave_date,phone,note,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,NULL,?,?,?,?)",
            &p![no, name, uid, sn(&tr("department", 40)), sn(&tr("position", 100)), if mgr == 0.0 { V::Null } else { num(mgr) }, "active", sn(&jslice(&s0(g(&b, "hire_date")), 0, Some(10))), sn(&tr("phone", 30)), sn(&tr("note", 300)), now, now])?;
        audit_s(db, &me, "employee", &uid, "create", "", &format!("{} {}", no, name), "")?;
        return o(json(json!({"ok": true, "user_id": uid, "employee_no": no})));
    }

    if let (Some(em), true) = (rmatch(r"^/employees/(\d+)$", &p), m == "PATCH") {
        if !can(&me, "user.manage") { return o(bad(NOPERM, 403)); }
        let e = db.one("SELECT * FROM employees WHERE id=?", &p![cap_n(&em, 1)])?;
        if !truthy(&e) { return o(bad("员工不存在", 404)); }
        if let Some(r) = guard_manage_account(db, &me, g(&e, "user_id"))? { return o(r); }
        let b = cx.body();
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        let bname = if has(&b, "name") { Some(s(g(&b, "name")).trim().to_string()) } else { None };
        if let Some(nm) = &bname {
            let nm = jslice(nm, 0, Some(40));
            if nm.is_empty() { return o(bad400("姓名不能为空")); }
            sets.push("name=?".into()); args.push(json!(nm));
        }
        for (k, max) in [("department", 40), ("position", 100), ("phone", 30), ("note", 300), ("hire_date", 10)] {
            if has(&b, k) { sets.push(format!("{}=?", k)); let v = g(&b, k); args.push(sn(&jslice(if v.is_null() { String::new() } else { s(v) }.trim(), 0, Some(max)))); }
        }
        let sf = match scope_fields(db, &b)? { Some(Err(e)) => return o(bad400(&e)), Some(Ok(x)) => Some(x), None => None };
        let uid = g(&e, "user_id").clone();
        if sf.is_some() && !truthy(&uid) { return o(bad400("员工缺少关联账号，不能设置数据范围")); }
        if has(&b, "manager_id") {
            let mgr = n0(g(&b, "manager_id"));
            if mgr == n(g(&e, "id")) { return o(bad400("直属负责人不能是自己")); }
            if mgr != 0.0 && !truthy(&db.one("SELECT 1 x FROM employees WHERE id=?", &p![num(mgr)])?) { return o(bad400("直属负责人不存在")); }
            sets.push("manager_id=?".into()); args.push(if mgr == 0.0 { V::Null } else { num(mgr) });
        }
        let mut changed: Option<String> = None;
        if let Some(stv) = g(&b, "status").as_str() {
            if ["active", "leave", "resigned"].contains(&stv) && g(&e, "status").as_str() != Some(stv) {
                changed = Some(stv.to_string());
                sets.push("status=?".into()); args.push(json!(stv));
                if stv == "resigned" { sets.push("leave_date=?".into()); let ld = jslice(&s0(g(&b, "leave_date")), 0, Some(10)); args.push(json!(if ld.is_empty() { jslice(&now_cn(), 0, Some(10)) } else { ld })); }
                if stv == "active" { sets.push("leave_date=?".into()); args.push(V::Null); }
            }
        }
        if sets.is_empty() && sf.is_none() { return o(bad400("没有要修改的内容")); }
        if !sets.is_empty() {
            sets.push("updated_at=?".into()); args.push(json!(now_cn())); args.push(g(&e, "id").clone());
            db.run(&format!("UPDATE employees SET {} WHERE id=?", sets.join(",")), &args)?;
        }
        if truthy(&uid) {
            if let Some(nm) = &bname { db.run("UPDATE users SET name=? WHERE id=?", &p![jslice(nm, 0, Some(40)), uid])?; }
            if let Some(x) = &sf { db.run(&format!("UPDATE users SET {} WHERE id=?", x.sets.join(",")), &cat(&x.args, &[uid.clone()]))?; }
            if let Some(c) = &changed {
                let active = if c == "active" { 1 } else { 0 };
                db.run("UPDATE users SET active=? WHERE id=?", &p![active, uid])?;
                if active == 0 { db.run("DELETE FROM sessions WHERE user_id=?", &p![uid])?; }
            }
        }
        let to = match (&changed, &bname) { (Some(c), _) => json!(c), (None, Some(nm)) => json!(nm), _ => g(&e, "name").clone() };
        audit(db, &me, "employee", g(&e, "id"), if changed.is_some() { "status" } else { "edit" }, g(&e, "name"), &to, &json!(changed.clone().unwrap_or_default()))?;
        if let Some(x) = &sf { audit_s(db, &me, "user", &uid, "data_scope", "", &x.value, "")?; }
        let mut pending = V::Null;
        if let Some(c) = &changed {
            if c != "active" && truthy(&uid) {
                if let Ok(sc) = crate::transfers::build_transfer_scope(db, &uid) {
                    let l = |k: &str| arr(g(&sc, k)).len();
                    pending = json!({"customers": l("customers"), "customer_design": l("customer_scheme") + l("customer_detail") + l("customer_jc"),
                        "projects": l("project_owners") + l("project_assignees"), "handovers": l("project_handovers"), "design_tasks": l("design_tasks"),
                        "issues": l("issues"), "issue_roles": l("issue_resps") + l("issue_helpers") + l("issue_follows"), "factory_orders": l("factory_orders")});
                }
            }
        }
        return o(json(json!({"ok": true, "pending": pending})));
    }

    if let (Some(em), true) = (rmatch(r"^/employees/(\d+)/account$", &p), m == "POST") {
        if !can(&me, "user.manage") && !can(&me, "role.manage") { return o(bad(NOPERM, 403)); }
        let e = db.one("SELECT * FROM employees WHERE id=?", &p![cap_n(&em, 1)])?;
        if !truthy(&e) { return o(bad("员工不存在", 404)); }
        if let Some(r) = guard_manage_account(db, &me, g(&e, "user_id"))? { return o(r); }
        if g(&e, "status").as_str() != Some("active") { return o(bad400("已离职/停用的员工不能开通或修改账号")); }
        let u = db.one("SELECT * FROM users WHERE id=?", &p![g(&e, "user_id")])?;
        if !truthy(&u) { return o(bad("员工缺少关联账号", 500)); }
        let b = cx.body();
        let roles_map = load_roles(db, cx.gl, false)?;
        let my_roles: Vec<V> = if truthy(g(&me, "roles")) { arr(g(&me, "roles")).to_vec() } else { vec![g(&me, "role").clone()] };
        let my_rank = my_roles.iter().map(rank_of_v).max().unwrap_or(i64::MIN);
        let has_account = truthy(g(&u, "pass_hash")) && truthy(g(&u, "salt"));
        let uid = g(&u, "id").clone();
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        let role_keys: Option<Vec<String>> = g(&b, "roles").as_array().map(|a| { let mut v: Vec<String> = vec![]; for x in a { let k = s(x); if truthy(g(&roles_map, &k)) && !v.contains(&k) { v.push(k); } } v });
        if let Some(rk) = &role_keys {
            for k in rk {
                if k == "admin" && !is_sys_admin(&me) { return o(bad("管理员只能由运维授予", 403)); }
                if !is_sys_admin(&me) && rank_of(k) >= my_rank { return o(bad("不能授予权限不低于自己的角色", 403)); }
            }
        }
        if role_keys.as_ref().map(|rk| rk.iter().any(|k| k == "admin")).unwrap_or(false) && crate::core::owned_customers(db, &uid)? > 0.0 { return o(bad400("这个人名下还有客户，管理员名下不能有客户：先把客户交接出去，再设成管理员")); }
        let un = s0(g(&b, "username")).trim().to_string();
        let pw = g(&b, "password");
        if !has_account {
            if !rtest(r"(?i)^[a-z0-9_.-]{3,20}$", &un) { return o(bad400("账号 3-20 位字母/数字")); }
            if truthy(&db.one("SELECT 1 x FROM users WHERE username=? AND id<>?", &p![un, uid])?) { return o(bad400("该登录账号已存在")); }
            if !truthy(pw) || jlen(&s(pw)) < 6 { return o(bad400("密码至少 6 位")); }
        } else if truthy(pw) && jlen(&s(pw)) < 6 { return o(bad400("密码至少 6 位")); }
        let sf = match scope_fields(db, &b)? { Some(Err(e)) => return o(bad400(&e)), Some(Ok(x)) => Some(x), None => None };
        if let Some(x) = &sf { sets.extend(x.sets.iter().cloned()); args.extend(x.args.iter().cloned()); }
        if let Some(rk) = &role_keys { sets.push("role=?".into()); args.push(json!(rk.first().cloned().unwrap_or_default())); }
        if !has_account {
            let salt = new_salt();
            for c in ["username=?", "salt=?", "pass_hash=?", "must_change=?"] { sets.push(c.into()); }
            let h = hash_pw(&s(pw), &salt);
            args.push(json!(un)); args.push(json!(salt)); args.push(json!(h)); args.push(json!(0));
        } else if truthy(pw) {
            let salt = new_salt();
            for c in ["salt=?", "pass_hash=?", "must_change=?"] { sets.push(c.into()); }
            let h = hash_pw(&s(pw), &salt);
            args.push(json!(salt)); args.push(json!(h)); args.push(json!(0));
        }
        if sets.is_empty() && role_keys.is_none() { return o(bad400("没有要修改的内容")); }
        let mut stmts: Vec<(String, Vec<V>)> = vec![];
        if !sets.is_empty() { stmts.push((format!("UPDATE users SET {} WHERE id=?", sets.join(",")), cat(&args, &[uid.clone()]))); }
        if let Some(rk) = &role_keys {
            stmts.push(("DELETE FROM user_roles WHERE user_id=?".into(), vec![uid.clone()]));
            for k in rk { stmts.push(("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)".into(), vec![uid.clone(), json!(k)])); }
        }
        if truthy(pw) || !has_account { stmts.push(("DELETE FROM sessions WHERE user_id=?".into(), vec![uid.clone()])); }
        db.batch(&stmts)?;
        if let Some(rk) = &role_keys { audit_s(db, &me, "user", &uid, "roles", "", &rk.join(","), "")?; }
        if let Some(x) = &sf { audit_s(db, &me, "user", &uid, "data_scope", "", &x.value, "")?; }
        if !has_account { audit_s(db, &me, "user", &uid, "account_open", "", &un, "")?; }
        else if truthy(pw) { audit_s(db, &me, "user", &uid, "password", "", "", "")?; }
        return o(json(json!({"ok": true})));
    }
    Ok(None)
}
