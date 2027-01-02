//! v2.8 additions: 精尺 = person + date; 交付 = four dated steps; 方案/深化 assigned -> done time nodes
//! with bell reminders; per-user reminder-sound switch.
use crate::core::*;
use crate::customers::{o, es};
use crate::messaging::notify;
use crate::p;
use crate::rt::*;

fn is_date(x: &str) -> bool { rtest(r"^\d{4}-\d{2}-\d{2}$", x) && date_parse(x).is_some() }
/// same rule as PATCH /customers/:id
fn edit_ok(me: &V, c: &V) -> Option<Resp> {
    if !can(me, "cust.edit") { return Some(bad("当前角色没有「修改客户资料」权限", 403)); }
    if !eq(g(c, "owner_id"), g(me, "id")) && !can(me, "cust.edit_other") { return Some(bad("只能改自己的客户", 403)); }
    None
}
fn days_between(a: &str, b: &str) -> i64 {
    let d = |x: &str| date_parse(&jslice(x, 0, Some(10))).unwrap_or(0);
    ((d(b) - d(a)) / 86_400_000).max(0)
}
pub fn kind_label(kind: &str) -> &'static str { if kind == "detail" { "深化" } else { "方案" } }

/// called by assign-design after the person changed: stamp / clear the time nodes and tell the new person
pub fn on_assign(db: &Db, me: &V, c: &V, kind: &str, new_uid: &V) -> R<()> {
    let id = g(c, "id");
    if truthy(new_uid) {
        db.run(&format!("UPDATE customers SET {k}_assigned_at=?,{k}_done_at=NULL,{k}_done_by=NULL WHERE id=?", k = kind), &p![now_cn(), id])?;
        if !eq(new_uid, g(me, "id")) {
            notify(db, &json!({"to_id": new_uid, "kind": "design_assign", "customer_id": id,
                "title": format!("{} 指派给你做{}", s(g(c, "name")), kind_label(kind)),
                "body": format!("{} 指派", s(g(me, "name"))), "next_step": format!("做完点「{}已完成」", kind_label(kind)),
                "event_key": format!("design_assign:{}:{}:{}:{}", kind, s(id), s(new_uid), now_cn())}));
        }
    } else {
        db.run(&format!("UPDATE customers SET {k}_assigned_at=NULL,{k}_done_at=NULL,{k}_done_by=NULL WHERE id=?", k = kind), &p![id])?;
    }
    Ok(())
}

/// one-off tidy (settings.v28_init; runs again after an import / restore of older data, only filling blanks):
/// - 方案/深化 already assigned and the customer is still before that work's end -> assigned-at from the last
///   assignment record (else the customer's last update); later-stage customers are left blank (no made-up dates)
/// - existing 送货/安装 plan nodes, installer and acceptance of the customer's latest project -> the new 交付 fields
pub fn init28(db: &Db) -> R<()> {
    if !db.table_exists("customers") { return Ok(()); }
    if truthy(&db.one("SELECT v FROM settings WHERE k='v28_init'", &[])?) { return Ok(()); }
    db.begin()?;
    let r = (|| -> R<()> {
        for (kind, label, stages) in [("scheme", "方案负责人", vec!["新增", "意向", "提案", "报价"]), ("detail", "深化负责人", vec!["新增", "意向", "提案", "报价", "定金", "方案", "深化", "成交"])] {
            let rows = db.all(&format!("SELECT id,stage,updated_at,created_at FROM customers WHERE {k}_user_id IS NOT NULL AND {k}_assigned_at IS NULL AND {k}_done_at IS NULL", k = kind), &[])?;
            for c in rows {
                if !stages.contains(&st(g(&c, "stage"))) { continue; }
                let a = db.one("SELECT at FROM audit WHERE entity='customer' AND entity_id=? AND action='assign_design' AND reason LIKE ? ORDER BY id DESC LIMIT 1", &p![g(&c, "id"), format!("%{}%", label)])?;
                let at = if truthy(g(&a, "at")) { g(&a, "at").clone() } else { or(g(&c, "updated_at"), g(&c, "created_at").clone()) };
                db.run(&format!("UPDATE customers SET {}_assigned_at=? WHERE id=?", kind), &p![at, g(&c, "id")])?;
            }
        }
        if db.table_exists("projects") && db.table_exists("project_nodes") {
            let prs = db.all("SELECT p.id,p.customer_id,p.installer_name,p.install_at FROM projects p WHERE p.id=(SELECT MAX(id) FROM projects p2 WHERE p2.customer_id=p.customer_id AND p2.status<>'cancelled')", &[])?;
            for pr in prs {
                let (pid, cid) = (g(&pr, "id"), g(&pr, "customer_id"));
                let node = |kind: &str| -> R<V> {
                    let r = db.one("SELECT COALESCE(NULLIF(done_at,''),NULLIF(planned_at,'')) d FROM project_nodes WHERE project_id=? AND kind=? AND COALESCE(NULLIF(done_at,''),NULLIF(planned_at,'')) IS NOT NULL ORDER BY id DESC LIMIT 1", &p![pid, kind])?;
                    let d = jslice(&s0(g(&r, "d")), 0, Some(10));
                    Ok(if is_date(&d) { json!(d) } else { V::Null })
                };
                let ship = node("shipping")?;
                let mut inst = node("install")?;
                if inst.is_null() { let d = jslice(&s0(g(&pr, "install_at")), 0, Some(10)); if is_date(&d) { inst = json!(d); } }
                let installer = if truthy(g(&pr, "installer_name")) { json!(jslice(&s(g(&pr, "installer_name")), 0, Some(40))) } else { V::Null };
                let acc = if db.table_exists("acceptances") { db.one("SELECT at,photo_key,legacy_note FROM acceptances WHERE project_id=? ORDER BY id DESC LIMIT 1", &p![pid])? } else { V::Null };
                let ad = jslice(&s0(g(&acc, "at")), 0, Some(10));
                db.run("UPDATE customers SET dv_ship_date=COALESCE(dv_ship_date,?),dv_install_date=COALESCE(dv_install_date,?),dv_installer=COALESCE(dv_installer,?),
                    dv_accept_date=COALESCE(dv_accept_date,?),dv_accept_photo=COALESCE(dv_accept_photo,?),dv_issue=COALESCE(dv_issue,?) WHERE id=?",
                    &p![ship, inst, installer, if is_date(&ad) { json!(ad) } else { V::Null }, or(g(&acc, "photo_key"), V::Null), or(g(&acc, "legacy_note"), V::Null), cid])?;
            }
        }
        db.run("INSERT INTO settings(k,v) VALUES('v28_init','1') ON CONFLICT(k) DO UPDATE SET v=excluded.v", &[])?;
        Ok(())
    })();
    match r { Ok(()) => db.commit(), Err(e) => { db.rollback(); Err(e) } }
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    /* 提示音开关（每人一份，存在账号上） */
    if p == "/me/prefs" && m == "GET" {
        let r = db.one("SELECT notify_sound FROM users WHERE id=?", &p![g(&me, "id")])?;
        return o(json(json!({"notify_sound": if g(&r, "notify_sound").is_null() || truthy(g(&r, "notify_sound")) { 1 } else { 0 }})));
    }
    if p == "/me/prefs" && m == "POST" {
        let b = cx.body();
        if !has(&b, "notify_sound") { return o(bad400("没有要改的设置")); }
        let on = if truthy(g(&b, "notify_sound")) { 1 } else { 0 };
        db.run("UPDATE users SET notify_sound=? WHERE id=?", &p![on, g(&me, "id")])?;
        return o(json(json!({"ok": true, "notify_sound": on})));
    }

    /* 精尺：只有人和日期 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/jingchi$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if let Some(r) = edit_ok(&me, &c) { return o(r); }
        let b = cx.body();
        let raw = g(&b, "user_id");
        let uid = if raw.is_null() || raw.as_str() == Some("") || n0(raw) == 0.0 { V::Null } else { num(n(raw)) };
        let mut uname = String::new();
        if truthy(&uid) {
            let u = db.one("SELECT id,name FROM users WHERE id=? AND active=1", &p![uid])?;
            if !truthy(&u) { return o(bad400("精尺人不存在或已停用")); }
            uname = s(g(&u, "name"));
        }
        let date = s0(g(&b, "date")).trim().to_string();
        if !date.is_empty() && !is_date(&date) { return o(bad400("精尺日期格式不对")); }
        let same_u = (g(&c, "jc_user_id").is_null() && uid.is_null()) || eq(g(&c, "jc_user_id"), &uid);
        if same_u && s0(g(&c, "jc_date")) == date { return o(json(json!({"ok": true, "changed": 0}))); }
        db.run("UPDATE customers SET jc_user_id=?,jc_date=?,updated_at=? WHERE id=?", &p![uid, sn(&date), now_cn(), id])?;
        let txt = if uname.is_empty() && date.is_empty() { "已清空".to_string() } else { format!("精尺人 {} · 精尺日期 {}", if uname.is_empty() { "未定" } else { &uname }, if date.is_empty() { "未定" } else { &date }) };
        audit(db, &me, "customer", &id, "measure", &es(), &es(), &json!(txt))?;
        return o(json(json!({"ok": true, "changed": 1})));
    }

    /* 交付四步：下单 / 送货 / 安装 / 验收，填了日期就算走完这一步 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/delivery-steps$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if let Some(r) = edit_ok(&me, &c) { return o(r); }
        let b = cx.body();
        const F: [(&str, &str, &str, bool, usize); 9] = [
            ("dv_order_date", "下单", "下单日期", true, 10), ("dv_arrive_date", "下单", "预计到货", true, 10),
            ("dv_ship_date", "送货", "送货日期", true, 10),
            ("dv_install_date", "安装", "安装日期", true, 10), ("dv_installer", "安装", "安装师傅", false, 40),
            ("dv_accept_date", "验收", "验收日期", true, 10), ("dv_accept_photo", "验收", "验收单照片", false, 120),
            ("dv_accept_photo_name", "", "", false, 200), ("dv_issue", "验收", "遗留问题/补件", false, 1000)];
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![]; let mut log: Vec<(String, String)> = vec![];
        for (col, step, label, is_d, max) in F {
            if !has(&b, col) { continue; }
            let v = jslice(s0(g(&b, col)).trim(), 0, Some(max as i64));
            if is_d && !v.is_empty() && !is_date(&v) { return o(bad400(&format!("{}格式不对", label))); }
            if col == "dv_accept_photo" && !v.is_empty() && !truthy(&db.one("SELECT key FROM photos WHERE key=?", &p![v])?) { return o(bad400("验收单照片不存在，请重新上传")); }
            if s0(g(&c, col)) == v { continue; }
            sets.push(format!("{}=?", col)); args.push(sn(&v));
            if step.is_empty() { continue; }
            let shown = if v.is_empty() { "清空".to_string() } else if col == "dv_accept_photo" { "已上传".to_string() } else if col == "dv_issue" { jslice(&v, 0, Some(60)) } else { v.clone() };
            log.push((step.to_string(), format!("{} {}", label, shown)));
        }
        if sets.is_empty() { return o(json(json!({"ok": true, "changed": 0}))); }
        sets.push("updated_at=?".into()); args.push(json!(now_cn())); args.push(id.clone());
        db.run(&format!("UPDATE customers SET {} WHERE id=?", sets.join(",")), &args)?;
        let mut steps: Vec<String> = vec![];
        for (stp, _) in &log { if !steps.contains(stp) { steps.push(stp.clone()); } }
        let txt: Vec<String> = steps.iter().map(|stp| format!("{}：{}", stp, log.iter().filter(|x| &x.0 == stp).map(|x| x.1.clone()).collect::<Vec<_>>().join("、"))).collect();
        if !txt.is_empty() { audit(db, &me, "customer", &id, "deliver_step", &es(), &es(), &json!(txt.join("；")))?; }
        return o(json(json!({"ok": true, "changed": sets.len() - 1})));
    }

    /* 方案 / 深化 已完成（不传图纸，只记谁、什么时候）；undo=1 撤回 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/design-done$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let b = cx.body();
        let kind = s0(g(&b, "kind"));
        if kind != "scheme" && kind != "detail" { return o(bad400("要说明是方案还是深化")); }
        let label = kind_label(&kind);
        let uid = g(&c, &format!("{}_user_id", kind)).clone();
        if !truthy(&uid) { return o(bad400(&format!("这位客户还没指派{}负责人", label))); }
        if !eq(&uid, g(&me, "id")) && !crate::v25::is_top(&me) { return o(bad(&format!("只有被指派的{}负责人本人能点", label), 403)); }
        let done_at = s0(g(&c, &format!("{}_done_at", kind)));
        let undo = truthy(g(&b, "undo"));
        if undo {
            if done_at.is_empty() { return o(json(json!({"ok": true, "changed": 0}))); }
            db.run(&format!("UPDATE customers SET {k}_done_at=NULL,{k}_done_by=NULL,updated_at=? WHERE id=?", k = kind), &p![now_cn(), id])?;
            audit(db, &me, "customer", &id, "design_undo", &es(), &es(), &json!(format!("{}改回未完成", label)))?;
            return o(json(json!({"ok": true, "changed": 1})));
        }
        if !done_at.is_empty() { return o(json(json!({"ok": true, "changed": 0, "done_at": done_at}))); }
        let now = now_cn();
        let asg = s0(g(&c, &format!("{}_assigned_at", kind)));
        db.run(&format!("UPDATE customers SET {k}_done_at=?,{k}_done_by=?,{k}_assigned_at=COALESCE({k}_assigned_at,?),updated_at=? WHERE id=?", k = kind), &p![now, g(&me, "id"), now, now, id])?;
        let days = if asg.is_empty() { 0 } else { days_between(&asg, &now) };
        let used = if asg.is_empty() { String::new() } else if days == 0 { "（当天完成）".to_string() } else { format!("（用了 {} 天）", days) };
        audit(db, &me, "customer", &id, "design_done", &es(), &es(), &json!(format!("{}已完成{}", label, used)))?;
        let owner = g(&c, "owner_id");
        if truthy(owner) && !eq(owner, g(&me, "id")) {
            notify(db, &json!({"to_id": owner, "kind": "design_done", "customer_id": id,
                "title": format!("{} 的{}已完成", s(g(&c, "name")), label), "body": format!("{} 完成{}", s(g(&me, "name")), used),
                "event_key": format!("design_done:{}:{}:{}", kind, s(&id), now)}));
        }
        return o(json(json!({"ok": true, "changed": 1, "done_at": now, "days": days})));
    }

    /* 看板：每位方案 / 深化手上还没完成的有几单、最久等了几天 */
    if p == "/design-load" && m == "GET" {
        if !can(&me, "cust.view_all") { return o(json(json!({"rows": []}))); }
        let today = day_cn(0.0);
        let mut out: Vec<V> = vec![];
        for kind in ["scheme", "detail"] {
            let rows = db.all(&format!("SELECT c.{k}_user_id uid,u.name,COUNT(*) n,MIN(c.{k}_assigned_at) oldest,
                SUM(CASE WHEN date(c.{k}_assigned_at,'+5 day') < ? THEN 1 ELSE 0 END) overdue
                FROM customers c JOIN users u ON u.id=c.{k}_user_id
                WHERE c.deleted_at IS NULL AND c.pool<>'无效' AND c.{k}_assigned_at IS NOT NULL AND c.{k}_done_at IS NULL GROUP BY c.{k}_user_id,u.name", k = kind), &p![today])?;
            for r in rows {
                out.push(json!({"kind": kind, "user_id": g(&r, "uid"), "name": g(&r, "name"), "open": g(&r, "n"), "days": days_between(&s0(g(&r, "oldest")), &today), "overdue": n0(g(&r, "overdue"))}));
            }
        }
        out.sort_by(|a, b| n0(g(b, "days")).partial_cmp(&n0(g(a, "days"))).unwrap_or(std::cmp::Ordering::Equal));
        return o(json(json!({"rows": out})));
    }
    Ok(None)
}
