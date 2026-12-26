//! Port of api() in src/index.js: dispatcher + session routes. Customer routes live in customers.rs,
//! /stats + /dashboard in stats.rs, settings/reservoir/audit/roles/users in admin.rs, upload/export/backups/trash in files.rs.
#![allow(non_snake_case)]
use crate::core::*;
use crate::p;
use crate::rt::*;

/// autoTask(event, payload): spawnAutoTasks(..., {created_by: me.id, ...payload}, nowCN()).catch(() => {})
pub fn auto_task(cx: &Cx, event: &str, payload: V) {
    let pl = merge(&json!({"created_by": cx.me_id()}), payload);
    let _ = crate::tasks::spawn_auto_tasks(cx.db, event, &pl, &now_cn());
}

pub fn api(db: &Db, gl: &mut Glob, req: &Req) -> R<Resp> {
    let pth: String = req.path.chars().skip(4).collect(); // strip /api
    let m = req.method.clone();
    if pth == "/health" { return Ok(json(json!({"ok": true, "ts": now_cn(), "app": "keflow"}))); }
    let me = auth(db, gl, req)?;

    if pth == "/login" && m == "POST" {
        let b = req.body_json();
        let un = s0(g(&b, "username")).trim().to_string();
        let u = db.one("SELECT * FROM users WHERE (username=? OR username LIKE ?) AND active=1", &p![un, format!("{}%|{}", CUSTOM_PREFIX, un)])?;
        if !truthy(&u) { return Ok(bad("账号或密码不对", 401)); }
        if !truthy(g(&u, "pass_hash")) || !truthy(g(&u, "salt")) { return Ok(bad("账号或密码不对", 401)); }
        if hash_pw(&s0(g(&b, "password")), &s(g(&u, "salt"))) != s(g(&u, "pass_hash")) { return Ok(bad("账号或密码不对", 401)); }
        let token = new_token();
        db.run("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)", &p![token, g(&u, "id"), iso(now_ms() + 30 * 86400_000)])?;
        let _ = db.run("UPDATE users SET last_login=? WHERE id=?", &p![now_cn(), g(&u, "id")]);
        audit_s(db, &u, "user", g(&u, "id"), "login", "", "", "")?;
        return Ok(json_h(json!({"ok": true, "user": {"id": g(&u, "id"), "name": g(&u, "name"), "role": role_of(&u), "must_change": g(&u, "must_change")}}),
            200, vec![("set-cookie".into(), format!("sid={}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000", token))]));
    }
    if pth == "/public/brand" && m == "GET" { return Ok(json(brand_of(db)?)); }
    if !truthy(&me) { return Ok(bad("请先登录", 401)); }

    let mut cx = Cx { db, gl, req, p: pth.clone(), m: m.clone(), me };
    macro_rules! tryr { ($f:path) => { if let Some(r) = $f(&mut cx)? { return Ok(r); } }; }
    tryr!(crate::projects::routes);
    tryr!(crate::issues::routes);
    tryr!(crate::messaging::routes);
    tryr!(crate::hr::routes);
    tryr!(crate::transfers::routes);
    tryr!(crate::finance::routes);
    tryr!(crate::contracts::routes);
    tryr!(crate::design::routes);
    tryr!(crate::quote_sheets::routes);
    tryr!(crate::production::routes);
    tryr!(crate::timeline::routes);
    tryr!(crate::schedule::routes);
    tryr!(crate::tasks::routes);
    tryr!(crate::channels::routes);
    tryr!(crate::v25::routes);
    tryr!(crate::v28::routes);
    tryr!(crate::v29::routes);
    tryr!(crate::data_io::routes);

    if pth == "/logout" && m == "POST" {
        db.run("DELETE FROM sessions WHERE token=?", &p![req.cookie("sid").map(V::String).unwrap_or(V::Null)])?;
        return Ok(json_h(json!({"ok": true}), 200, vec![("set-cookie".into(), "sid=; Path=/; Max-Age=0".into())]));
    }
    if pth == "/me" && req.q("dash").as_deref() != Some("1") {
        let roles = load_roles(db, cx.gl, false)?;
        let empty = Map::new();
        let ro = roles.as_object().unwrap_or(&empty);
        let mut names = json!({});
        for r in ro.values() { set(&mut names, &s(g(r, "key")), g(r, "name").clone()); }
        let channels = load_channels(db)?;
        let brand = brand_of(db)?;
        let wf = {
            let mut c2 = Cx { db, gl: &mut *cx.gl, req, p: "/workflow".into(), m: "GET".into(), me: cx.me.clone() };
            // Node: (await projectRoutes(...)).workflow -> Response has no .workflow -> undefined (dropped)
            let r = crate::projects::routes(&mut c2)?;
            let _ = r; V::Null
        };
        let _ = wf;
        let roles_meta: Vec<V> = ro.values().filter(|r| st(g(r, "key")) != "admin" && st(g(r, "key")) != "owner").map(|r| {
            let k = st(g(r, "key"));
            merge(r, json!({"nperm": perm_count(r), "locked": PERM_LOCKED.contains(&k), "builtin": BUILTIN_ROLES.contains(&k)}))
        }).collect();
        let me = &cx.me;
        let my_rank = if !g(me, "rank").is_null() { g(me, "rank").clone() } else { json!(rank_of_v(g(me, "role"))) };
        let my_role = st(g(me, "role"));
        let my_template = or(g(g(&roles, my_role), "template"), V::Null);
        return Ok(json(json!({"user": me, "stages": STAGES, "channels": channels, "brand": brand, "pools": POOLS, "roles": names,
            "roles_meta": roles_meta, "perm_def": PERM_DEF(), "my_perms": g(me, "perms"), "my_rank": my_rank, "my_template": my_template, "builtin": BUILTIN_ROLES})));
    }
    if pth == "/me/password" && m == "POST" {
        let b = cx.body();
        let oldp = or(g(&b, "old_password"), g(&b, "old").clone());
        let newp = or(g(&b, "new_password"), g(&b, "password").clone());
        let u = db.one("SELECT * FROM users WHERE id=?", &p![cx.me_id()])?;
        if hash_pw(&s0(&oldp), &s0(g(&u, "salt"))) != s(g(&u, "pass_hash")) { return Ok(bad400("原密码不对")); }
        if !truthy(&newp) || jlen(&s(&newp)) < 6 { return Ok(bad400("新密码至少 6 位")); }
        let salt = new_salt();
        db.run("UPDATE users SET salt=?,pass_hash=?,must_change=0 WHERE id=?", &p![salt, hash_pw(&s(&newp), &salt), cx.me_id()])?;
        audit_s(db, &cx.me, "user", cx.me_id(), "password", "", "", "")?;
        return Ok(json(json!({"ok": true})));
    }
    if pth == "/owners" && m == "GET" {
        let rows = db.all("SELECT u.id,u.name FROM users u
      LEFT JOIN employees e ON e.user_id=u.id
      WHERE COALESCE(e.status,'active')='active' AND u.active=1 AND u.username<>'admin' AND u.deleted_at IS NULL
      ORDER BY u.id", &[])?;
        return Ok(json(json!({"rows": rows})));
    }
    tryr!(crate::customers::routes);
    tryr!(crate::stats::routes);
    tryr!(crate::admin::routes);
    tryr!(crate::files::routes);
    Ok(bad(&format!("接口不存在: {}", pth), 404))
}
