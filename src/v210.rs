//! v2.10: where a bell message should take the reader when it is clicked.
//! `msg_go` is computed per row in GET /messages from the message kind, its customer_id (new messages) or the ids
//! inside its event_key (messages sent before v2.10), the customer's state right now and what the reader may open.
//! Result (`go`): null = keep the old behaviour (project / issue / task messages of the hidden modules), or
//!   {to:"cust", id, sec?}          open the customer (sec "pay" = scroll to 收款)
//!   {to:"pool", tab:"pub"|"rsv", id?, claim?, tip?}  open 客户池 on that tab, focus the customer / the pending claim card
//!   {to:"refund", rid, id, open}   a refund still waiting: admin goes to the 看板 block with 通过/驳回, others to the customer
//!   {to:"transfer", id}            the transfer dialog (confirm / reject when still pending)
//!   {to:"tip", tip}                nothing to open any more; say why
//!   {to:"team", owner}             提醒补丁二: the 团队 list narrowed to one person's customers (离职交接)
//! 提醒补丁二: a `cust` result may carry `hit` = the element to scroll to and flash ("dz-scheme" / "dz-detail" = the
//! 已完成 line, "rf-<refund id>" = that refund's row with its buttons). `msg_act` (below) gives the action word.
use crate::p;
use crate::rt::*;
use crate::v25::{is_pool, PERM_POOL_ASSIGN, POOL_RESERVE};

fn tab_of(pool: &str) -> &'static str { if pool == POOL_RESERVE { "rsv" } else { "pub" } }
fn key_parts(r: &V) -> Vec<String> { s0(g(r, "event_key")).split(':').map(|x| x.to_string()).collect() }
fn key_num(parts: &[String], i: usize) -> V { parts.get(i).and_then(|x| x.parse::<f64>().ok()).map(num).unwrap_or(V::Null) }
fn live_customer(db: &Db, id: &V) -> V {
    if !truthy(id) { return V::Null; }
    db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id]).unwrap_or(V::Null)
}
/// open the customer when the reader may; a pool customer he cannot open -> its pool card; else a sentence
fn cust_or(me: &V, c: &V, sec: &str) -> V {
    if !truthy(c) { return json!({"to": "tip", "tip": "这位客户已经删除或找不到了"}); }
    if crate::v29::can_open(me, c) { return if sec.is_empty() { json!({"to": "cust", "id": g(c, "id")}) } else { json!({"to": "cust", "id": g(c, "id"), "sec": sec}) }; }
    if is_pool(st(g(c, "pool"))) { return json!({"to": "pool", "tab": tab_of(st(g(c, "pool"))), "id": g(c, "id")}); }
    json!({"to": "tip", "tip": "这位客户现在不在你名下，打不开了"})
}

pub fn msg_go(db: &Db, me: &V, r: &V) -> V {
    let kind = s0(g(r, "kind"));
    let kind = kind.as_str();
    let parts = key_parts(r);
    let mut cid = g(r, "customer_id").clone();
    match kind {
        "deadline_overdue" => {
            let mut v = cust_or(me, &live_customer(db, &cid), "deadline");
            if st(g(&v, "to")) == "cust" { set(&mut v, "hit", json!(format!("dl-{}", s(&key_num(&parts, 1))))); }
            v
        }
        "design_done" => cust_or(me, &live_customer(db, &cid), ""),
        "design_task" | "design_handoff" | "design_handoff_result" | "design_confirmed" | "quote_addon" | "quote_addon_result" => cust_or(me, &live_customer(db, &cid), ""),
        "design_assign" => {
            // 提醒补丁二: land on the 「方案已完成 / 深化已完成」 line of that customer, not just the top of the page
            let which = parts.get(1).cloned().unwrap_or_default();
            if !truthy(&cid) { cid = key_num(&parts, 2); }
            let mut v = cust_or(me, &live_customer(db, &cid), "");
            if st(g(&v, "to")) == "cust" && (which == "scheme" || which == "detail") { set(&mut v, "hit", json!(format!("dz-{}", which))); }
            v
        }
        "cust_moved" => {
            // 提醒补丁二 「某客户 已转给 某某」: the old owner usually cannot open the customer any more -> one sentence instead
            if !truthy(&cid) { cid = key_num(&parts, 1); }
            let c = live_customer(db, &cid);
            if truthy(&c) && crate::v29::can_open(me, &c) { json!({"to": "cust", "id": cid}) }
            else if truthy(&c) { json!({"to": "tip", "tip": "这位客户已经不在你名下，打不开了"}) }
            else { json!({"to": "tip", "tip": "这位客户已经删除或找不到了"}) }
        }
        // 提醒补丁二 「某某 名下 N 位客户转给你了」: the 团队 list, narrowed to the reader's own customers
        "cust_handover" => json!({"to": "team", "owner": g(me, "id")}),
        "refund_todo" => {
            // event_key: refund_todo:<refund>:<uid> -> the 「执行退款」 button in that customer's 收款
            let rf = db.one("SELECT id,customer_id,status FROM refund_requests WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            if !truthy(&cid) { cid = g(&rf, "customer_id").clone(); }
            let mut v = cust_or(me, &live_customer(db, &cid), "pay");
            if st(g(&v, "to")) == "cust" { set(&mut v, "hit", json!(format!("rf-{}", s(g(&rf, "id"))))); }
            v
        }
        "claim_request" | "claim_approved" | "claim_rejected" => {
            // event_key: claim_req:<claim>:<uid> / claim_approved:<claim>:<uid> / claim_rejected:<claim>:<uid> / claim_closed:<claim>:<uid>
            let k = db.one("SELECT id,customer_id,pool,status FROM pool_claims WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            if !truthy(&cid) { cid = g(&k, "customer_id").clone(); }
            let c = live_customer(db, &cid);
            let in_pool = truthy(&c) && is_pool(st(g(&c, "pool")));
            let ktab = tab_of(if in_pool { st(g(&c, "pool")) } else { st(g(&k, "pool")) });
            match kind {
                "claim_approved" => cust_or(me, &c, ""),
                "claim_request" => {
                    if in_pool && st(g(&k, "status")) == "pending" && can(me, PERM_POOL_ASSIGN) { json!({"to": "pool", "tab": ktab, "id": cid, "claim": g(&k, "id")}) }
                    else if in_pool { json!({"to": "pool", "tab": ktab, "id": cid, "tip": "这条认领申请已经处理过了"}) }
                    else if truthy(&c) && crate::v29::can_open(me, &c) { json!({"to": "cust", "id": cid}) }
                    else { json!({"to": "pool", "tab": ktab, "tip": "这条认领申请已经处理过了"}) }
                }
                _ => {
                    if in_pool { json!({"to": "pool", "tab": ktab, "id": cid}) }
                    else { json!({"to": "pool", "tab": ktab, "tip": if truthy(&c) { "这位客户已经分给别人了" } else { "这位客户已经不在池里了" }}) }
                }
            }
        }
        "pool_assigned" | "cust_assigned" => {
            // event_key: pool_assigned:<customer>:<uid>:<time> / cust_assigned:<customer>:<uid>:<time> (改负责人)
            if !truthy(&cid) { cid = key_num(&parts, 1); }
            cust_or(me, &live_customer(db, &cid), "")
        }
        "pool_in" => {
            // event_key: pool_in:<pool>:<time>:<first name>:<uid>
            let pool = parts.get(1).cloned().unwrap_or_default();
            let mut c = live_customer(db, &cid);
            if !truthy(&c) && s0(g(r, "title")).starts_with("1 位") {
                // sent before v2.10: one customer, known only by name -> use it when exactly one pool customer has that name
                let nm = if parts.len() >= 5 { parts[parts.len() - 2].clone() } else { String::new() };   // the time in the key has colons too: count from the end
                let hit = db.all("SELECT * FROM customers WHERE name=? AND pool=? AND deleted_at IS NULL LIMIT 2", &p![nm, pool]).unwrap_or_default();
                if hit.len() == 1 { c = hit[0].clone(); }
            }
            if truthy(&c) && is_pool(st(g(&c, "pool"))) { json!({"to": "pool", "tab": tab_of(st(g(&c, "pool"))), "id": g(&c, "id")}) }
            else if truthy(&c) && truthy(&cid) { let mut v = cust_or(me, &c, ""); if st(g(&v, "to")) == "tip" { v = json!({"to": "pool", "tab": tab_of(&pool), "tip": "这位客户已经被领走了"}); } v }
            else { json!({"to": "pool", "tab": tab_of(&pool)}) }
        }
        "refund_request" | "refund_approve" | "refund_reject" | "refund_executed" => {
            // event_key: refund_req:<refund>:<uid> / refund_approve:<refund>:<uid> / refund_reject:<refund>:<uid> / refund_exec:<refund>:<uid>
            let rf = db.one("SELECT id,customer_id,status FROM refund_requests WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            if !truthy(&cid) { cid = g(&rf, "customer_id").clone(); }
            let c = live_customer(db, &cid);
            let mut to_c = cust_or(me, &c, "pay");
            if kind == "refund_request" && st(g(&rf, "status")) == "pending" {
                return json!({"to": "refund", "rid": g(&rf, "id"), "id": cid, "open": st(g(&to_c, "to")) == "cust"});
            }
            if st(g(&to_c, "to")) == "cust" && truthy(&rf) { set(&mut to_c, "hit", json!(format!("rf-{}", s(g(&rf, "id"))))); }
            to_c
        }
        "transfer_request" | "transfer_confirmed" | "transfer_rejected" => {
            // event_key: transfer_request:<id>:<uid> / transfer_confirmed:<id> / transfer_rejected:<id>
            let id = key_num(&parts, 1);
            let t = db.one("SELECT id FROM transfer_requests WHERE id=? AND (to_user_id=? OR created_by=?)", &p![id, g(me, "id"), g(me, "id")]).unwrap_or(V::Null);
            if truthy(&t) { json!({"to": "transfer", "id": g(&t, "id")}) } else { json!({"to": "home"}) }
        }
        "task" if !truthy(g(r, "project_id")) => {
            // 提醒补丁 「新任务：首次跟进 / 方案深化 / 审核下单」 comes from the hidden 待办 module, so there was nowhere to go.
            // It is always about one customer: open that customer. event_key: task_spawn:<task id>
            if !truthy(&cid) && parts.first().map(|x| x == "task_spawn").unwrap_or(false) {
                cid = g(&db.one("SELECT customer_id FROM tasks WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null), "customer_id").clone();
            }
            if truthy(&cid) { cust_or(me, &live_customer(db, &cid), "") } else { V::Null }
        }
        _ => {
            // hidden modules (project / issue / task): unchanged. A stray customer-only message still opens the customer.
            if truthy(&cid) && !truthy(g(r, "project_id")) { cust_or(me, &live_customer(db, &cid), "") } else { V::Null }
        }
    }
}

/// 提醒补丁二 (需要处理的消息可以点击并直达办事处): the word on the button of a message that still needs THIS
/// reader to do something - 去通过 / 去审批 / 去退款 / 去分配 / 去完成 / 去确认. Null = plain news, or already dealt with, or the
/// reader is not the one who can do it. Each rule is the same test the route that does the work applies, so a label is only
/// shown when the click really ends at a button the reader may press. `settle_done` in messaging.rs is the other half:
/// once the thing is done the message is marked read and, the label being gone, drops back among the ordinary ones.
pub fn msg_act(db: &Db, me: &V, r: &V) -> V {
    let kind = s0(g(r, "kind"));
    let parts = key_parts(r);
    let cid = g(r, "customer_id").clone();
    let mid = g(me, "id");
    let label = match kind.as_str() {
        "claim_request" => {
            let k = db.one("SELECT customer_id,status FROM pool_claims WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            let c = live_customer(db, &if truthy(&cid) { cid.clone() } else { g(&k, "customer_id").clone() });
            if st(g(&k, "status")) == "pending" && truthy(&c) && is_pool(st(g(&c, "pool"))) && can(me, PERM_POOL_ASSIGN) { "去通过" } else { "" }
        }
        "refund_request" => {
            // the visible 通过并退款 / 驳回 buttons (看板 and 客户 → 收款) are for 管理员 with the 审批退款 permission
            let rf = db.one("SELECT status FROM refund_requests WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            if st(g(&rf, "status")) == "pending" && crate::v25::is_top(me) { "去审批" } else { "" }
        }
        "refund_todo" => {
            let rf = db.one("SELECT status,customer_id FROM refund_requests WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            let c = live_customer(db, g(&rf, "customer_id"));
            if st(g(&rf, "status")) == "approved" && (can(me, "finance.approve") || can(me, "finance.refund") || crate::v25::is_top(me)) && truthy(&c) && crate::v29::can_open(me, &c) { "去退款" } else { "" }
        }
        "pool_in" => {
            // A pool is also a place where customers are meant to wait (sales claim from 公共池, 蓄水池 is parking), so this
            // one is "to do" only until the reader has looked at it: 去分配 while it is unread and there is still somebody
            // to assign; once opened it is ordinary news (the customer stays visible in 客户池 anyway).
            if !can(me, PERM_POOL_ASSIGN) || truthy(g(r, "read_at")) { "" }
            else {
                let go = msg_go(db, me, r);
                if st(g(&go, "to")) != "pool" || truthy(g(&go, "tip")) { "" }
                else if truthy(g(&go, "id")) { "去分配" }
                else {
                    // several customers in one message: something to do while that pool is not empty
                    let pool = parts.get(1).cloned().unwrap_or_default();
                    let left = db.one("SELECT COUNT(*) n FROM customers WHERE pool=? AND deleted_at IS NULL", &p![pool]).unwrap_or(V::Null);
                    if n0(g(&left, "n")) > 0.0 { "去分配" } else { "" }
                }
            }
        }
        "design_assign" => {
            let which = parts.get(1).cloned().unwrap_or_default();
            if which != "scheme" && which != "detail" { "" } else {
                let id = if truthy(&cid) { cid.clone() } else { key_num(&parts, 2) };
                let c = db.one(&format!("SELECT {k}_user_id uid,{k}_done_at done_at FROM customers WHERE id=? AND deleted_at IS NULL", k = which), &p![id]).unwrap_or(V::Null);
                if truthy(&c) && eq(g(&c, "uid"), mid) && !truthy(g(&c, "done_at")) { "去完成" } else { "" }
            }
        }
        "transfer_request" => {
            let t = db.one("SELECT status FROM transfer_requests WHERE id=? AND to_user_id=?", &p![key_num(&parts, 1), mid]).unwrap_or(V::Null);
            if st(g(&t, "status")) == "pending" { "去确认" } else { "" }
        }
        "deadline_overdue" => {
            let d = db.one("SELECT customer_id,node_key,status FROM order_deadlines WHERE id=?", &p![key_num(&parts, 1)]).unwrap_or(V::Null);
            if st(g(&d, "status")) != "active" { "" } else {
                let c = db.one("SELECT id,owner_id,scheme_user_id,detail_user_id FROM customers WHERE id=?", &p![g(&d, "customer_id")]).unwrap_or(V::Null);
                let resp = crate::deadlines::default_assignee(db, &c, &s0(g(&d, "node_key")));
                if eq(&resp, mid) { "去处理" } else { "" }
            }
        }
        _ => "",
    };
    if label.is_empty() { V::Null } else { json!(label) }
}

/// v2.10 阶段漏斗 = 现在停在每个阶段的客户数. Counted exactly like the 团队 list (same scope as GET /customers,
/// not deleted, 无效 left out, pool customers in, no time range) so a bar and the list it opens show the same number.
/// Returns (whole scope [{stage,n}], per owner [{owner_id,name,total,now:[{stage,n}]}] sorted by total desc).
pub fn stage_now(db: &Db, me: &V) -> R<(V, V)> {
    use crate::core::{scope_x, STAGES};
    let (sc, args) = scope_x(me);
    let rows = db.all(&format!("SELECT c.owner_id,u.name,c.stage,COUNT(*) n FROM customers c LEFT JOIN users u ON u.id=c.owner_id
      WHERE c.deleted_at IS NULL{} AND c.pool!='无效' GROUP BY c.owner_id,c.stage", sc), &args)?;
    let mut all = vec![0.0; STAGES.len()];
    let mut owners: Vec<(V, V, Vec<f64>)> = vec![];
    for r in &rows {
        let Some(i) = STAGES.iter().position(|x| *x == st(g(r, "stage"))) else { continue };
        let c = n0(g(r, "n"));
        all[i] += c;
        match owners.iter_mut().find(|o| eq(&o.0, g(r, "owner_id"))) {
            Some(o) => o.2[i] += c,
            None => { let mut v = vec![0.0; STAGES.len()]; v[i] = c; owners.push((g(r, "owner_id").clone(), if truthy(g(r, "name")) { g(r, "name").clone() } else { json!("未分配") }, v)); }
        }
    }
    let pack = |v: &Vec<f64>| -> Vec<V> { STAGES.iter().enumerate().map(|(i, x)| json!({"stage": x, "n": num(v[i])})).collect() };
    owners.sort_by(|a, b| b.2.iter().sum::<f64>().partial_cmp(&a.2.iter().sum::<f64>()).unwrap_or(std::cmp::Ordering::Equal));
    let by: Vec<V> = owners.iter().map(|o| json!({"owner_id": o.0, "name": o.1, "total": num(o.2.iter().sum::<f64>()), "now": pack(&o.2)})).collect();
    Ok((json!(pack(&all)), json!(by)))
}
/// v2.10 「无效」柱: customers marked 无效 right now, same scope as the 团队 list with 状态 = 无效. Returns (total, [{owner_id,n}]).
pub fn invalid_now(db: &Db, me: &V) -> R<(V, V)> {
    let (sc, args) = crate::core::scope_x(me);
    let rows = db.all(&format!("SELECT c.owner_id,COUNT(*) n FROM customers c WHERE c.deleted_at IS NULL{} AND c.pool='无效' GROUP BY c.owner_id", sc), &args)?;
    let tot: f64 = rows.iter().map(|r| n0(g(r, "n"))).sum();
    Ok((num(tot), json!(rows)))
}


/// v2.10 「整体转化」看个人: 本月新录入的客户数 per owner, counted exactly like /dashboard `mine` (scope, not deleted, created this month).
pub fn month_new_by_owner(db: &Db, me: &V) -> R<V> {
    let (sc, args) = crate::core::scope(me);
    let ym01 = format!("{}-01", &day_cn(0.0)[..7]);
    let mut a = args; a.push(json!(ym01));
    Ok(json!(db.all(&format!("SELECT c.owner_id,COUNT(*) n FROM customers c WHERE 1=1 AND c.deleted_at IS NULL{} AND c.created_at>=? GROUP BY c.owner_id", sc.replace("owner_id", "c.owner_id")), &a)?))
}

/* ---------- v2.10 公共池里的客户没有负责人 ---------- */
/// Customer `id` has just been put into 公共池: remember who had it (原负责人) and take it off that person.
pub fn pool_release(db: &Db, id: &V) -> R<()> {
    db.run("UPDATE customers SET pool_from_owner_id=COALESCE(owner_id,pool_from_owner_id), owner_id=NULL WHERE id=? AND pool=?", &p![id, crate::v25::POOL_PUBLIC])?;
    Ok(())
}
/// Customer `id` leaves 公共池 without a new owner being named (回正常 / 判无效): it goes back to the 原负责人.
/// Returns false when there is nobody to give it back to (no 原负责人, or that account is gone).
pub fn pool_restore_owner(db: &Db, id: &V) -> R<bool> {
    let c = db.one("SELECT c.owner_id, c.pool_from_owner_id, (SELECT 1 FROM users u WHERE u.id=c.pool_from_owner_id AND u.active=1 AND u.deleted_at IS NULL) ok FROM customers c WHERE c.id=?", &p![id])?;
    if truthy(g(&c, "owner_id")) { return Ok(true); }
    if !truthy(g(&c, "ok")) { return Ok(false); }
    db.run("UPDATE customers SET owner_id=pool_from_owner_id WHERE id=?", &p![id])?;
    Ok(true)
}
/// Startup / after import: customers already sitting in 公共池 that still hang on a salesperson. Safe to run any number of times.
pub fn init210(db: &Db) -> R<()> {
    let has = db.all("PRAGMA table_info(customers)", &[])?.iter().any(|r| st(g(r, "name")) == "pool_from_owner_id");
    if !has { return Ok(()); }
    let nfix = n0(g(&db.one("SELECT COUNT(*) n FROM customers WHERE pool=? AND owner_id IS NOT NULL", &p![crate::v25::POOL_PUBLIC])?, "n"));
    if nfix > 0.0 {
        db.run("UPDATE customers SET pool_from_owner_id=owner_id, owner_id=NULL WHERE pool=? AND owner_id IS NOT NULL", &p![crate::v25::POOL_PUBLIC])?;
        println!("[v2.10] 公共池里 {} 位客户的负责人已清空（原负责人已记下）", fstr(nfix));
    }
    let done = db.one("SELECT v FROM settings WHERE k='v210_pool_owner'", &[])?;
    if !truthy(&done) { db.run("INSERT OR REPLACE INTO settings(k,v) VALUES('v210_pool_owner',?)", &p![format!("{} @ {}", fstr(nfix), now_cn())])?; }
    Ok(())
}

/// A customer without a 负责人 (in a pool) is about to go to 正常 / 待跟进 by a plain pool change: only possible when the 原负责人 can take it back.
pub fn pool_leave_block(db: &Db, c: &V, to: &str) -> Option<&'static str> {
    if truthy(g(c, "owner_id")) || !(to == "正常" || to == "待跟进") { return None; }
    let ok = db.one("SELECT 1 x FROM users u WHERE u.id=? AND u.active=1 AND u.deleted_at IS NULL", &p![g(c, "pool_from_owner_id")]).map(|r| truthy(&r)).unwrap_or(false);
    if ok { None } else { Some("池里的这位客户没有负责人，请在客户池里分配给人") }
}
/// after a pool change has been written
pub fn pool_changed(db: &Db, id: &V, to: &str) -> R<()> {
    if to == crate::v25::POOL_PUBLIC { pool_release(db, id) } else if to == "正常" || to == "待跟进" || to == "无效" { pool_restore_owner(db, id).map(|_| ()) } else { Ok(()) }
}
