//! v2.5 additions (no Node counterpart): automatic follow-up deadlines, the two pools with claim requests,
//! quote versions, payment kinds, one-off data normalisation.
use crate::core::*;
use crate::customers::o;
use crate::messaging::notify;
use crate::p;
use crate::rt::*;

/// DB value of the pool shown as 「公共池」 (the old 蓄水池: auto-in after no follow-up)
pub const POOL_PUBLIC: &str = "蓄水池";
/// DB value of the new pool shown as 「蓄水池」 (chosen when creating a customer; no owner, no deadline)
pub const POOL_RESERVE: &str = "储备池";
pub const PAY_KINDS: [&str; 4] = ["意向金", "定金", "中期款", "全款"];
pub const PERM_POOL_ASSIGN: &str = "cust.pool_assign";
pub fn pool_label(p: &str) -> &str { if p == POOL_PUBLIC { "公共池" } else if p == POOL_RESERVE { "蓄水池" } else { p } }
pub fn is_pool(p: &str) -> bool { p == POOL_PUBLIC || p == POOL_RESERVE }

/// (first follow-up within N1 days, next within N2 days)
pub fn follow_days(db: &Db) -> (i64, i64) {
    let rd = |k: &str, d: i64| -> i64 {
        let v = get_setting(db, k, json!(d)).map(|x| n(&x)).unwrap_or(d as f64);
        if v.is_finite() && v >= 1.0 && v <= 365.0 { v as i64 } else { d }
    };
    (rd("follow_days_first", 3), rd("follow_days_next", 7))
}
/// YYYY-MM-DD (first 10 chars of any of our timestamps) + days
pub fn day_add(d10: &str, days: i64) -> Option<String> {
    let d = chrono::NaiveDate::parse_from_str(d10.get(..10)?, "%Y-%m-%d").ok()?;
    Some((d + chrono::Duration::days(days)).format("%Y-%m-%d").to_string())
}
/// the day a customer's next follow-up is due, or Null when nobody has to follow up
/// (in a pool / 无效, or 成交客户 and later, which covers 深化下单+)
pub fn deadline_for(c: &V, n1: i64, n2: i64) -> V {
    let pool = st(g(c, "pool"));
    if pool != "正常" && pool != "待跟进" { return V::Null; }
    if rank_of_stage(st(g(c, "stage"))).unwrap_or(1) >= 7 { return V::Null; }
    let mut due = if truthy(g(c, "last_follow_at")) { day_add(&s(g(c, "last_follow_at")), n2) } else { day_add(&s(g(c, "created_at")), n1) };
    if truthy(g(c, "assigned_at")) {
        if let Some(a) = day_add(&s(g(c, "assigned_at")), n1) { if due.as_ref().map(|d| a > *d).unwrap_or(true) { due = Some(a); } }
    }
    match due { Some(d) => json!(d), None => V::Null }
}
pub fn set_deadline(db: &Db, id: &V) -> R<()> {
    let c = db.one("SELECT id,pool,stage,created_at,last_follow_at,assigned_at FROM customers WHERE id=?", &p![id])?;
    if !truthy(&c) { return Ok(()); }
    let (n1, n2) = follow_days(db);
    db.run("UPDATE customers SET next_follow_at=? WHERE id=?", &p![deadline_for(&c, n1, n2), id])?;
    Ok(())
}
pub fn recompute_all(db: &Db) -> R<i64> {
    let (n1, n2) = follow_days(db);
    let rows = db.all("SELECT id,pool,stage,created_at,last_follow_at,assigned_at,next_follow_at FROM customers", &[])?;
    let mut ch = 0;
    for c in &rows {
        let d = deadline_for(c, n1, n2);
        if !eq(&d, g(c, "next_follow_at")) && !(d.is_null() && g(c, "next_follow_at").is_null()) {
            db.run("UPDATE customers SET next_follow_at=? WHERE id=?", &p![d, g(c, "id")])?; ch += 1;
        }
    }
    Ok(ch)
}
/// quote_amount = amount of the newest quote version; customers without versions keep the old sum of quote rows
pub fn quote_total(db: &Db, cid: &V) -> R<V> {
    let v = db.one("SELECT amount FROM quote_versions WHERE customer_id=? ORDER BY version DESC, id DESC LIMIT 1", &p![cid])?;
    if truthy(&v) || g(&v, "amount").is_number() { return Ok(g(&v, "amount").clone()); }
    Ok(g(&db.one("SELECT COALESCE(SUM(amount),0) v FROM quotes WHERE customer_id=?", &p![cid])?, "v").clone())
}

/// one-off normalisation, safe to call on every start (guarded by settings.v25_init):
/// payment kinds, old quote rows -> V1, default rule values, deadlines for existing customers
pub fn init(db: &Db) -> R<()> {
    if !db.table_exists("quote_versions") || !db.table_exists("pool_claims") { return Ok(()); }
    if truthy(&db.one("SELECT v FROM settings WHERE k='v25_init'", &[])?) { return Ok(()); }
    db.begin()?;
    let r = (|| -> R<()> {
        for (from, to) in [("进度款", "中期款"), ("订金", "定金"), ("首款", "定金"), ("尾款", "全款")] {
            db.run("UPDATE payments SET kind=? WHERE kind=?", &p![to, from])?;
        }
        let olds = db.all("SELECT customer_id, COALESCE(SUM(amount),0) v, MAX(created_at) at FROM quotes WHERE customer_id NOT IN (SELECT customer_id FROM quote_versions) GROUP BY customer_id", &[])?;
        for q in &olds {
            db.run("INSERT INTO quote_versions(customer_id,version,amount,note,created_name,created_at) VALUES(?,?,?,?,?,?)",
                &p![g(q, "customer_id"), 1, g(q, "v"), "由升级前的报价明细合并", "系统", or(g(q, "at"), json!(now_cn()))])?;
        }
        db.run("INSERT OR IGNORE INTO settings(k,v) VALUES('follow_days_first','3')", &[])?;
        db.run("INSERT OR IGNORE INTO settings(k,v) VALUES('follow_days_next','7')", &[])?;
        recompute_all(db)?;
        db.run("INSERT INTO settings(k,v) VALUES('v25_init',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![now_cn()])?;
        Ok(())
    })();
    match r { Ok(()) => { db.commit()?; println!("[v2.5] 数据整理完成"); Ok(()) } Err(e) => { db.rollback(); Err(e) } }
}

/// active accounts whose roles carry a permission (locked roles carry everything)
pub fn users_with_perm(db: &Db, gl: &mut Glob, key: &str) -> R<Vec<V>> {
    let roles = load_roles(db, gl, false)?;
    let us = db.all("SELECT id,username,name,role FROM users WHERE active=1", &[])?;
    let mut out = vec![];
    for u in us {
        let primary = role_of(&u);
        let mut keys: Vec<String> = db.all("SELECT role_key FROM user_roles WHERE user_id=?", &p![g(&u, "id")]).map(|r| r.iter().map(|x| s(g(x, "role_key"))).collect()).unwrap_or_default();
        if !keys.contains(&primary) { keys.insert(0, primary); }
        if keys.iter().any(|k| PERM_LOCKED.contains(&k.as_str()) || truthy(g(g(g(&roles, k), "perms"), key)) || (crate::core::ADMIN_SAME_IMPLIES.contains(&key) && truthy(g(g(g(&roles, k), "perms"), crate::core::PERM_ADMIN_SAME)))) { out.push(u); }
    }
    Ok(out)
}
/// v2.6: someone's customers went into 公共池 or 蓄水池 (any way: nightly job, manual move, created into the pool)
/// -> one message per superior: 管理员 + 店长 + whoever holds「分配池客户 / 通过认领」; the person who did it is not told.
pub fn notify_pool_entry(db: &Db, gl: &mut Glob, actor: &V, names: &[String], ids: &[V], pool: &str, how: &str) {
    // v2.10: one customer -> the bell item carries its id so a click can land on that card
    let one_id = if ids.len() == 1 { ids[0].clone() } else { V::Null };
    if names.is_empty() { return; }
    let mut us = top_users(db, gl);
    // 提醒补丁二: 能分配的人才写「去分配」; 店长等没有分配权限的只是知道一下
    let assigners: Vec<String> = users_with_perm(db, gl, PERM_POOL_ASSIGN).unwrap_or_default().iter().map(|u| s(g(u, "id"))).collect();
    for u in users_with_perm(db, gl, PERM_POOL_ASSIGN).unwrap_or_default() { us.push(u); }
    let label = pool_label(pool);
    let shown: Vec<String> = names.iter().take(6).cloned().collect();
    let body = format!("{}{} {}", shown.join("、"), if names.len() > shown.len() { format!(" 等 {} 位", names.len()) } else { String::new() }, how);
    let stamp = now_cn();
    let mut seen: Vec<String> = vec![];
    for u in us {
        let uid = s(g(&u, "id"));
        if seen.contains(&uid) || eq(g(&u, "id"), g(actor, "id")) { continue; }
        seen.push(uid.clone());
        notify(db, &json!({"to_id": g(&u, "id"), "kind": "pool_in", "customer_id": one_id, "title": format!("{} 位客户进了{}", names.len(), label), "body": body, "next_step": if assigners.contains(&uid) { json!(format!("去{}分配", label)) } else { V::Null },
            "event_key": format!("pool_in:{}:{}:{}:{}", pool, stamp, shown.first().cloned().unwrap_or_default(), uid)}));
    }
}
/// manual move of one customer into a pool
pub fn notify_pool_move(db: &Db, gl: &mut Glob, actor: &V, id: &V, name: &str, pool: &str, created: bool) {
    if !is_pool(pool) { return; }
    let how = if created { format!("由 {} 录入时放进了{}", s(g(actor, "name")), pool_label(pool)) } else { format!("被 {} 移进了{}", s(g(actor, "name")), pool_label(pool)) };
    notify_pool_entry(db, gl, actor, &[name.to_string()], &[id.clone()], pool, &how);
}
/// 管理员 (the admin account / admin role; accounts still on the retired owner role count the same)
pub fn is_top(me: &V) -> bool { crate::core::is_top(me) }
/// v2.15 管理员才收到的通知发给谁：管理员（角色 admin/owner、内置 admin 账号）+ 持有「管理员同等权限」的人。店长不再默认在内（店长默认不开）。
pub fn top_users(db: &Db, gl: &mut Glob) -> Vec<V> {
    let mut us = crate::messaging::users_by_role(db, &["admin", "owner", "chairman"]).unwrap_or_default();
    let mut add = |us: &mut Vec<V>, u: V| { if !us.iter().any(|x| eq(g(x, "id"), g(&u, "id"))) { us.push(u); } };
    for u in db.all("SELECT id,name,role FROM users WHERE active=1 AND username='admin'", &[]).unwrap_or_default() { add(&mut us, u); }
    for u in users_with_perm(db, gl, crate::core::PERM_ADMIN_SAME).unwrap_or_default() { add(&mut us, u); }
    us
}

/// v2.6 one-off normalisation (guarded by settings.v26_init; also runs after importing an older .kfdata):
/// stage 方案下单 -> 深化下单 wherever it is stored, 公共池 days after the follow-up deadline,
/// 「分配池客户 / 通过认领」 off for every role but 管理员, the admin account on role admin (no 老板)
pub fn init26(db: &Db) -> R<()> {
    if !db.table_exists("pool_claims") { return Ok(()); }
    if truthy(&db.one("SELECT v FROM settings WHERE k='v26_init'", &[])?) { return Ok(()); }
    db.begin()?;
    let r = (|| -> R<()> {
        let (old, new) = ("方案下单", "深化下单");
        db.run("UPDATE customers SET stage=? WHERE stage=?", &p![new, old])?;
        if db.table_exists("customer_stage_logs") { db.run("UPDATE customer_stage_logs SET stage=? WHERE stage=?", &p![new, old])?; }
        db.run("UPDATE audit SET from_val=? WHERE from_val=?", &p![new, old])?;
        db.run("UPDATE audit SET to_val=? WHERE to_val=?", &p![new, old])?;
        db.run("UPDATE settings SET v=REPLACE(v,?,?) WHERE k='pool_stages'", &p![old, new])?;
        // 公共池天数必须晚于跟进期限
        let (n1, n2) = follow_days(db);
        let need = n1.max(n2) + 1;
        let cur = n0(&get_setting(db, "pool_days_warn", json!("6"))?) as i64;
        if cur < need { db.run("INSERT INTO settings(k,v) VALUES('pool_days_warn',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![need.to_string()])?; }
        // 权限：除管理员外都关掉，之后管理员可以在角色里打开
        for k in ["role_overrides", "roles"] {
            let row = db.one("SELECT v FROM settings WHERE k=?", &p![k])?;
            if !truthy(&row) { continue; }
            let mut v = match jparse(&s(g(&row, "v"))) { Ok(x) => x, Err(_) => continue };
            let off = |role: &mut V| { if let Some(pm) = role.get_mut("perms") { if pm.is_object() { set(pm, PERM_POOL_ASSIGN, json!(0)); } } };
            match &mut v {
                V::Object(m) => { for (_, pm) in m.iter_mut() { if pm.is_object() { set(pm, PERM_POOL_ASSIGN, json!(0)); } } }
                V::Array(a) => { for role in a.iter_mut() { off(role); } }
                _ => {}
            }
            db.run("UPDATE settings SET v=? WHERE k=?", &p![stringify(&v), k])?;
        }
        // 没有「老板」：admin 账号的角色就是管理员
        let adm = db.one("SELECT id FROM users WHERE username='admin'", &[])?;
        if truthy(&adm) {
            let id = g(&adm, "id");
            db.run("UPDATE users SET role='admin' WHERE id=?", &p![id])?;
            db.run("DELETE FROM user_roles WHERE user_id=? AND role_key='owner'", &p![id])?;
            db.run("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?, 'admin')", &p![id])?;
            if db.table_exists("employees") { db.run("UPDATE employees SET position='管理员' WHERE user_id=? AND position IN ('老板','管理员')", &p![id])?; }
        }
        db.run("INSERT INTO settings(k,v) VALUES('v26_init',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![now_cn()])?;
        Ok(())
    })();
    match r { Ok(()) => { db.commit()?; println!("[v2.6] 数据整理完成"); Ok(()) } Err(e) => { db.rollback(); Err(e) } }
}

fn claim_cap_hit(db: &Db, uid: &V) -> R<Option<String>> {
    let cap = n0(&get_setting(db, "claim_max", json!("0"))?);
    if cap > 0.0 {
        let mine = n(g(&db.one("SELECT COUNT(*) n FROM customers WHERE owner_id=? AND pool='正常' AND deleted_at IS NULL", &p![uid])?, "n"));
        if mine >= cap { return Ok(Some(fstr(cap))); }
    }
    Ok(None)
}
/// hand a pool customer to a user: owner, back to 正常, fresh N1-day deadline; other pending requests are closed
fn give(db: &Db, me: &V, c: &V, uid: &V, uname: &str, why: &str, keep_claim: Option<&V>) -> R<()> {
    let now = now_cn();
    db.run("UPDATE customers SET owner_id=?,pool='正常',assigned_at=?,updated_at=? WHERE id=?", &p![uid, now, now, g(c, "id")])?;
    set_deadline(db, g(c, "id"))?;
    audit(db, me, "customer", g(c, "id"), "assign", g(c, "owner_id"), uid, &json!(why))?;
    let others = db.all("SELECT id,user_id FROM pool_claims WHERE customer_id=? AND status='pending'", &p![g(c, "id")])?;
    for x in &others {
        if keep_claim.map(|k| eq(k, g(x, "id"))).unwrap_or(false) { continue; }
        db.run("UPDATE pool_claims SET status='rejected',decided_by=?,decided_name=?,decided_at=?,decide_note=? WHERE id=?",
            &p![g(me, "id"), g(me, "name"), now, format!("客户已分配给{}", uname), g(x, "id")])?;
        if !eq(g(x, "user_id"), uid) {
            notify(db, &json!({"to_id": g(x, "user_id"), "kind": "claim_rejected", "customer_id": g(c, "id"), "title": format!("认领未通过：{}", s(g(c, "name"))), "body": format!("客户已分配给{}", uname), "next_step": "知悉",
                "event_key": format!("claim_closed:{}:{}", s(g(x, "id")), s(g(x, "user_id")))}));
        }
    }
    Ok(())
}

/// GET extras for /reservoir
pub fn reservoir_extra(db: &Db, me: &V, now19: &str) -> R<V> {
    let reserve = db.all("SELECT c.*,NULL owner_name,CAST(julianday(?)-julianday(c.created_at) AS INTEGER) idle_days
      FROM customers c WHERE c.pool=? AND c.deleted_at IS NULL ORDER BY c.id DESC LIMIT 500", &p![now19, POOL_RESERVE])?;
    let reserve = crate::v29::pool_view(db, me, reserve)?;
    let can_approve = can(me, PERM_POOL_ASSIGN);
    let base = "SELECT k.id,k.customer_id,k.pool,k.user_id,k.user_name,k.note,k.status,k.requested_at,k.decided_name,k.decided_at,k.decide_note,c.name customer_name,c.community,c.stage
      FROM pool_claims k JOIN customers c ON c.id=k.customer_id";
    let claims = if can_approve { db.all(&format!("{} WHERE k.status='pending' AND c.deleted_at IS NULL ORDER BY k.id", base), &[])? }
        else { db.all(&format!("{} WHERE k.user_id=? AND (k.status='pending' OR k.requested_at>=?) ORDER BY k.id DESC LIMIT 30", base), &p![g(me, "id"), now_with_day(14.0)])? };
    let my_pending: Vec<V> = db.all("SELECT customer_id FROM pool_claims WHERE user_id=? AND status='pending'", &p![g(me, "id")])?.iter().map(|r| g(r, "customer_id").clone()).collect();
    Ok(json!({"reserve": reserve, "claims": claims, "canApprove": can_approve, "myPending": my_pending}))
}

/// POST /reservoir actions claim / cancel / approve / reject / assign
pub fn reservoir_post(cx: &mut Cx, b: &V) -> R<Option<Resp>> {
    let me = cx.me.clone();
    let db = cx.db;
    let action = s0(g(b, "action"));
    if action == "approve" || action == "reject" || action == "cancel" {
        let k = db.one("SELECT * FROM pool_claims WHERE id=?", &p![num(n0(g(b, "claim_id")))])?;
        if !truthy(&k) { return o(bad("认领申请不存在", 404)); }
        if st(g(&k, "status")) != "pending" { return o(bad400("这条申请已经处理过了")); }
        let now = now_cn();
        if action == "cancel" {
            if !eq(g(&k, "user_id"), g(&me, "id")) { return o(bad("只能撤回自己的申请", 403)); }
            db.run("UPDATE pool_claims SET status='cancelled',decided_at=? WHERE id=? AND status='pending'", &p![now, g(&k, "id")])?;
            return o(json(json!({"ok": true, "status": "cancelled"})));
        }
        if !can(&me, PERM_POOL_ASSIGN) { return o(bad("当前角色没有「分配池客户 / 通过认领」权限", 403)); }
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![g(&k, "customer_id")])?;
        let note = jslice(s0(g(b, "note")).trim(), 0, Some(100));
        if action == "reject" || !truthy(&c) || !is_pool(st(g(&c, "pool"))) {
            let gone = action == "approve";
            let why = if gone { "客户已不在池里".to_string() } else { note.clone() };
            db.run("UPDATE pool_claims SET status='rejected',decided_by=?,decided_name=?,decided_at=?,decide_note=? WHERE id=?", &p![g(&me, "id"), g(&me, "name"), now, why, g(&k, "id")])?;
            if gone { return o(bad400("客户已不在池里，这条申请已关闭")); }
            audit(db, &me, "customer", g(&k, "customer_id"), "claim_reject", g(&k, "user_name"), &json!(""), &json!(why))?;
            notify(db, &json!({"to_id": g(&k, "user_id"), "kind": "claim_rejected", "customer_id": g(&k, "customer_id"), "title": format!("认领未通过：{}", s(g(&c, "name"))), "body": why, "next_step": "知悉",
                "event_key": format!("claim_rejected:{}:{}", s(g(&k, "id")), s(g(&k, "user_id")))}));
            return o(json(json!({"ok": true, "status": "rejected"})));
        }
        let u = db.one("SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", &p![g(&k, "user_id")])?;
        if !truthy(&u) { return o(bad400("申请人已停用或离职，请驳回这条申请")); }
        if crate::core::is_admin_account(db, g(&u, "id"))? { return o(bad400("申请人是管理员，管理员名下不能有客户，请驳回这条申请")); }
        if let Some(cap) = claim_cap_hit(db, g(&u, "id"))? { return o(bad400(&format!("{} 手上已有 {} 个客户（每人上限），先驳回或让他释放客户", s(g(&u, "name")), cap))); }
        db.begin()?;
        let r = (|| -> R<()> {
            db.run("UPDATE pool_claims SET status='approved',decided_by=?,decided_name=?,decided_at=?,decide_note=? WHERE id=?", &p![g(&me, "id"), g(&me, "name"), now, note, g(&k, "id")])?;
            give(db, &me, &c, g(&u, "id"), &s(g(&u, "name")), &format!("通过认领申请（{}）", st(g(&c, "pool"))), Some(g(&k, "id")))
        })();
        if let Err(e) = r { db.rollback(); return Err(e); }
        db.commit()?;
        notify(db, &json!({"to_id": g(&u, "id"), "kind": "claim_approved", "customer_id": g(&c, "id"), "title": format!("认领已通过：{}", s(g(&c, "name"))), "body": format!("{} 通过了你的认领申请", s(g(&me, "name"))), "next_step": "去跟进",
            "event_key": format!("claim_approved:{}:{}", s(g(&k, "id")), s(g(&u, "id")))}));
        return o(json(json!({"ok": true, "status": "approved", "owner": g(&u, "name")})));
    }
    if action != "claim" && action != "assign" { return Ok(None); }
    let id = num(n0(g(b, "id")));
    let c = db.one("SELECT * FROM customers WHERE id=? AND pool IN (?,?) AND deleted_at IS NULL", &p![id, POOL_PUBLIC, POOL_RESERVE])?;
    if !truthy(&c) { return o(bad("这位客户不在池里（可能已经分配给别人）", 404)); }
    let plabel = pool_label(st(g(&c, "pool"))).to_string();
    if action == "claim" {
        if !(can(&me, "cust.claim") || can(&me, PERM_POOL_ASSIGN)) { return o(bad("当前角色没有「申请认领池客户」权限，请管理员在 设置 → 人员与权限 → 角色 里打开", 403)); }
        if crate::core::is_admin_account(db, g(&me, "id"))? { return o(bad400("管理员名下不能有客户，不用认领：直接点「分配给…」分给一位同事")); }
        if let Some(cap) = claim_cap_hit(db, g(&me, "id"))? { return o(bad400(&format!("每人最多持有 {} 个客户，你先把手上的客户推进或释放后再来申请", cap))); }
        let had = db.one("SELECT id FROM pool_claims WHERE customer_id=? AND user_id=? AND status='pending'", &p![id, g(&me, "id")])?;
        if truthy(&had) { return o(json(json!({"ok": true, "pending": true, "claim_id": g(&had, "id"), "twin": true}))); }
        let now = now_cn();
        let r = db.run("INSERT INTO pool_claims(customer_id,pool,user_id,user_name,note,status,requested_at) VALUES(?,?,?,?,?,?,?)",
            &p![id, g(&c, "pool"), g(&me, "id"), g(&me, "name"), jslice(s0(g(b, "note")).trim(), 0, Some(100)), "pending", now])?;
        let kid = rid(&r);
        audit(db, &me, "customer", &id, "claim_request", &json!(""), &json!(st(g(&c, "pool"))), &json!("申请认领"))?;
        let mut us = users_with_perm(db, cx.gl, PERM_POOL_ASSIGN)?;
        for u in top_users(db, cx.gl) { if !us.iter().any(|x| eq(g(x, "id"), g(&u, "id"))) { us.push(u); } }
        for u in us {
            if eq(g(&u, "id"), g(&me, "id")) { continue; }
            notify(db, &json!({"to_id": g(&u, "id"), "kind": "claim_request", "customer_id": id, "title": format!("认领申请：{}", s(g(&c, "name"))), "body": format!("{} 申请认领{}客户「{}」", s(g(&me, "name")), plabel, s(g(&c, "name"))), "next_step": "通过或驳回",
                "event_key": format!("claim_req:{}:{}", s(&kid), s(g(&u, "id")))}));
        }
        return o(json(json!({"ok": true, "pending": true, "claim_id": kid})));
    }
    // assign
    if !can(&me, PERM_POOL_ASSIGN) { return o(bad("当前角色没有「分配池客户 / 通过认领」权限", 403)); }
    let uid = num(n0(g(b, "owner_id")));
    let u = db.one("SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", &p![uid])?;
    if !truthy(&u) { return o(bad400("选的人不存在或已停用")); }
    if crate::core::is_admin_account(db, &uid)? { return o(bad400(crate::core::NO_ADMIN_OWNER)); }
    db.begin()?;
    if let Err(e) = give(db, &me, &c, &uid, &s(g(&u, "name")), &format!("从{}分配给{}", st(g(&c, "pool")), s(g(&u, "name"))), None) { db.rollback(); return Err(e); }
    db.commit()?;
    if !eq(&uid, g(&me, "id")) {
        notify(db, &json!({"to_id": uid, "kind": "pool_assigned", "customer_id": id, "title": format!("分给你一位客户：{}", s(g(&c, "name"))), "body": format!("{} 从{}分配给你", s(g(&me, "name")), plabel), "next_step": "去跟进",
            "event_key": format!("pool_assigned:{}:{}:{}", s(&id), s(&uid), now_cn())}));
    }
    o(json(json!({"ok": true, "owner": g(&u, "name")})))
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    /* 报价版本：每版 = 全款金额 + 时间 + 报价单文件 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/quote-versions$", &p), m == "POST") {
        if !can(&me, "deal.quote") { return o(bad("当前角色没有「录报价」权限", 403)); }
        let id = cap_n(&mm, 1);
        let c = load_customer(db, cx.gl, &me, &id)?;
        if !truthy(&c) { return o(bad("客户不存在或无权查看", 404)); }
        let b = cx.body();
        let amount = n(g(&b, "amount"));
        if !amount.is_finite() || amount <= 0.0 || amount > 1e11 { return o(bad400("全款金额要填大于 0 的数")); }
        let key = s0(g(&b, "file_key"));
        let mut fname = jslice(s0(g(&b, "file_name")).trim(), 0, Some(200));
        if !key.is_empty() {
            let ph = db.one("SELECT key,name FROM photos WHERE key=?", &p![key])?;
            if !truthy(&ph) { return o(bad400("报价单文件不存在，请重新上传")); }
            if fname.is_empty() { fname = s0(g(&ph, "name")); }
        }
        let note = jslice(s0(g(&b, "note")).trim(), 0, Some(200));
        // v2.6: 每位客户只有一份报价。已有就原地替换（时间更新、变更记审计），没有才新建；旧的历史行不删、不显示
        let cur = db.one("SELECT * FROM quote_versions WHERE customer_id=? ORDER BY version DESC, id DESC LIMIT 1", &p![id])?;
        if truthy(&cur) {
            let same_file = key.is_empty() || key == s0(g(&cur, "file_key"));
            if same_file && n(g(&cur, "amount")) == amount && note == s0(g(&cur, "note")) {
                return o(json(json!({"ok": true, "id": g(&cur, "id"), "version": g(&cur, "version"), "twin": true})));
            }
            let (nk, nf) = if key.is_empty() { (g(&cur, "file_key").clone(), g(&cur, "file_name").clone()) } else { (sn(&key), sn(&fname)) };
            db.run("UPDATE quote_versions SET amount=?, file_key=?, file_name=?, note=?, created_by=?, created_name=?, created_at=? WHERE id=?",
                &p![num(amount), nk, nf, note, g(&me, "id"), g(&me, "name"), now_cn(), g(&cur, "id")])?;
            let rc = recalc(db, &id)?;
            let what = if same_file { "改报价".to_string() } else { format!("改报价，换了报价单：{}", fname) };
            audit(db, &me, "customer", &id, "quote", &json!(fstr(n(g(&cur, "amount")))), &json!(fstr(amount)), &json!(what))?;
            return o(json(merge(&json!({"ok": true, "id": g(&cur, "id"), "version": g(&cur, "version"), "replaced": true}), rc)));
        }
        let ver = 1.0;
        let r = db.run("INSERT INTO quote_versions(customer_id,version,amount,file_key,file_name,note,created_by,created_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            &p![id, num(ver), num(amount), sn(&key), sn(&fname), note, g(&me, "id"), g(&me, "name"), now_cn()])?;
        let rc = recalc(db, &id)?;
        audit(db, &me, "customer", &id, "quote", &json!(""), &json!(fstr(amount)), &json!("录报价"))?;
        return o(json(merge(&json!({"ok": true, "id": rid(&r), "version": num(ver)}), rc)));
    }
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/quote-versions/(\d+)$", &p), m == "DELETE") {
        if !can(&me, "deal.quote") { return o(bad("当前角色没有「录报价」权限", 403)); }
        let id = cap_n(&mm, 1); let vid = cap_n(&mm, 2);
        let c = load_customer(db, cx.gl, &me, &id)?;
        if !truthy(&c) { return o(bad("客户不存在或无权查看", 404)); }
        let b = cx.body();
        let reason = jslice(s0(g(&b, "reason")).trim(), 0, Some(60));
        if reason.is_empty() { return o(bad400("请填写删除原因")); }
        let row = db.one("SELECT * FROM quote_versions WHERE id=? AND customer_id=?", &p![vid, id])?;
        if !truthy(&row) { return o(bad("这一版报价不存在", 404)); }
        db.run("DELETE FROM quote_versions WHERE id=?", &p![vid])?;
        if truthy(g(&row, "file_key")) { let _ = db.run("DELETE FROM photos WHERE key=? AND key NOT IN (SELECT file_key FROM quote_versions WHERE file_key IS NOT NULL)", &p![g(&row, "file_key")]); }
        let rc = recalc(db, &id)?;
        audit_s(db, &me, "customer", &id, "quote_del", &format!("¥{}", s(g(&row, "amount"))), &reason, "")?;
        return o(json(merge(&json!({"ok": true}), rc)));
    }
    Ok(None)
}
