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
    gl.renew_sid = None;
    let r = api_inner(db, gl, req);
    // 登录保持：auth() 续了会话，这里把 cookie 也续上（退出 / 登录自己会发 cookie，不重复发）
    let renew = gl.renew_sid.take();
    match (r, renew) {
        (Ok(mut resp), Some(tok)) => {
            if resp.status < 400 && !resp.headers.iter().any(|(k, _)| k == "set-cookie") { resp.headers.push(("set-cookie".into(), sid_cookie(&tok, req_is_https(req)))); }
            Ok(resp)
        }
        (r, _) => r,
    }
}
fn api_inner(db: &Db, gl: &mut Glob, req: &Req) -> R<Resp> {
    let pth: String = req.path.chars().skip(4).collect(); // strip /api
    let m = req.method.clone();
    if pth == "/health" { return Ok(json(json!({"ok": true, "ts": now_cn(), "app": "keflow"}))); }
    let me = auth(db, gl, req)?;

    if pth == "/login" && m == "POST" {
        let b = req.body_json();
        let un = s0(g(&b, "username")).trim().to_string();
        // 基础内存限流：同一 IP+账号 10 分钟内输错 8 次、同一 IP 10 分钟内输错 40 次，就暂停登录几分钟
        let ip = req.client_ip(); let nowm = now_ms(); let win: i64 = 10 * 60 * 1000;
        let ukey = format!("u|{}|{}", ip, un.to_lowercase()); let ikey = format!("i|{}", ip);
        if gl.login_fail.len() > 500 { gl.login_fail.retain(|_, (t, _)| nowm - *t < win); }
        let blocked = |gl: &Glob, k: &str, lim: u32| gl.login_fail.get(k).map(|(t, c)| nowm - *t < win && *c >= lim).unwrap_or(false);
        if blocked(gl, &ukey, 8) || blocked(gl, &ikey, 40) { return Ok(bad("登录尝试太频繁，请稍等几分钟后再试", 429)); }
        let u = db.one("SELECT * FROM users WHERE (username=? OR (substr(username,1,2)='r:' AND instr(username,'|')>0 AND substr(username,instr(username,'|')+1)=?)) AND active=1", &p![un, un])?;
        let ok_pw = truthy(&u) && truthy(g(&u, "pass_hash")) && truthy(g(&u, "salt")) && hash_pw(&s0(g(&b, "password")), &s(g(&u, "salt"))) == s(g(&u, "pass_hash"));
        if !ok_pw {
            for k in [&ukey, &ikey] {
                let e = gl.login_fail.entry(k.clone()).or_insert((nowm, 0));
                if nowm - e.0 >= win { *e = (nowm, 0); }
                e.1 += 1;
            }
            return Ok(bad("账号或密码不对", 401));
        }
        gl.login_fail.remove(&ukey);
        let token = new_token();
        db.run("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)", &p![token, g(&u, "id"), iso(now_ms() + SESSION_DAYS * 86400_000)])?;
        let _ = db.run("UPDATE users SET last_login=? WHERE id=?", &p![now_cn(), g(&u, "id")]);
        audit_s(db, &u, "user", g(&u, "id"), "login", "", "", "")?;
        return Ok(json_h(json!({"ok": true, "user": {"id": g(&u, "id"), "name": g(&u, "name"), "role": role_of(&u), "must_change": g(&u, "must_change")}}),
            200, vec![("set-cookie".into(), sid_cookie(&token, req_is_https(req)))]));
    }
    if pth == "/public/brand" && m == "GET" { return Ok(json(brand_of(db)?)); }
    if !truthy(&me) { return Ok(bad("请先登录", 401)); }
    // 初始密码未改（must_change=1）：只放行改密、读当前用户（启动页需要）、退出登录，其余接口一律拦下
    if truthy(g(&me, "must_change")) {
        let allowed = (pth == "/me" && m == "GET") || (pth == "/me/password" && m == "POST") || (pth == "/logout" && m == "POST")
            || (pth == "/me/prefs" && (m == "GET" || m == "POST"));
        if !allowed { return Ok(bad("请先修改初始密码，改完后再使用", 403)); }
    }

    let mut cx = Cx { db, gl, req, p: pth.clone(), m: m.clone(), me };
    // cust.view_lite 只读闸：靠这个权限才看得到的客户，任何写操作一律拒绝（有些老接口只查「有没有录报价/收款权限」，不查客户归属）
    if m != "GET" && m != "HEAD" && is_lite(&cx.me) {
        let mut ids: Vec<V> = vec![];
        if let Some(mm) = rmatch(r"^/customers/(\d+)(?:/|$)", &pth) { ids.push(cap_n(&mm, 1)); }
        let b = cx.body();
        for k in ["customer_id", "cid"] { if truthy(g(&b, k)) { ids.push(num(n(g(&b, k)))); } }
        for id in ids {
            let c = db.one("SELECT id,owner_id,scheme_user_id,detail_user_id,pool,quote_amount,deal_amount,paid_amount FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
            // 池里的客户照旧走原来的认领 / 分配规则，不归这道闸管
            if truthy(&c) && !["蓄水池", "储备池"].contains(&st(g(&c, "pool"))) && !cust_mine(&cx.me, &c) { return Ok(bad("这位客户不在你名下，只能查看进度，不能修改", 403)); }
        }
    }
    // v2.11 归属闸：按客户写入的接口，除了各自的权限开关，还要「够得着这位客户」。老接口（录报价 / 收款 / 进场、删单条明细、建项目…）以前只查开关不查归属。
    if m != "GET" && m != "HEAD" && is_sales(&cx.me) {
        let deny = || Ok(bad("这位客户不在你名下，不能修改", 403));
        if let Some(mm) = rmatch(r"^/customers/(\d+)(/[a-z-]+)?(?:/|$)", &pth) {
            let id = cap_n(&mm, 1);
            let sub = mm.get(2).cloned().unwrap_or_default();
            let c = db.one("SELECT id,owner_id,scheme_user_id,detail_user_id,pool,quote_amount,deal_amount,paid_amount FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
            // 池里 / 无效的客户没有负责人：转池、分配、判无效后删除照旧只看各自的权限开关；其余写入一样要够得着
            let pool_op = ["蓄水池", "储备池", "无效"].contains(&st(g(&c, "pool"))) && (sub.is_empty() || sub == "/pool" || sub == "/assign");
            if truthy(&c) && !pool_op && !cust_reach(db, &cx.me, &c) { return deny(); }
        }
        // 请求体里带客户 id 的：传文件、预约量房、建设计任务、建待办
        if (pth == "/upload" || pth == "/measure-visits" || pth == "/design-tasks" || pth == "/tasks" || pth == "/design-handoffs" || pth == "/quote-addons") {
            let b = cx.body();
            for k in ["customer_id", "cid"] {
                if !truthy(g(&b, k)) { continue; }
                let id = num(n(g(&b, k)));
                if cust_reach_id(db, &cx.me, &id)? == Some(false) { return deny(); }
            }
        }
    }
    macro_rules! tryr { ($f:path) => { if let Some(r) = $f(&mut cx)? { return Ok(r); } }; }
    tryr!(crate::projects::routes);
    tryr!(crate::issues::routes);
    tryr!(crate::messaging::routes);
    tryr!(crate::hr::routes);
    tryr!(crate::transfers::routes);
    tryr!(crate::finance::routes);
    tryr!(crate::contracts::routes);
    tryr!(crate::design::routes);
    tryr!(crate::link::routes);
    tryr!(crate::quote_sheets::routes);
    tryr!(crate::production::routes);
    tryr!(crate::timeline::routes);
    tryr!(crate::schedule::routes);
    tryr!(crate::tasks::routes);
    tryr!(crate::channels::routes);
    tryr!(crate::v25::routes);
    tryr!(crate::v28::routes);
    tryr!(crate::v29::routes);
    tryr!(crate::v217::routes);
    tryr!(crate::v217_fin::routes);
    tryr!(crate::data_io::routes);
    tryr!(crate::stage_flow::routes);
    tryr!(crate::deadlines::routes);
    tryr!(crate::design_board::routes);

    if pth == "/logout" && m == "POST" {
        db.run("DELETE FROM sessions WHERE token=?", &p![req.cookie("sid").map(V::String).unwrap_or(V::Null)])?;
        let clr = format!("sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{}", if req_is_https(req) { "; Secure" } else { "" });
        return Ok(json_h(json!({"ok": true}), 200, vec![("set-cookie".into(), clr)]));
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
        return Ok(json(json!({"user": me, "stages": STAGES, "stage_meta": stage_meta_json(), "channels": channels, "products": crate::v213::load_products(db)?, "brand": brand, "pools": POOLS, "roles": names,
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
