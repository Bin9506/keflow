//! Port of node-ref/src/messaging.js. emit_event / notify are complete; the rest is filled in by the messaging port.
#![allow(non_snake_case)]
use crate::p;
use crate::rt::*;

/// x != null ? Number(x) : null
pub(crate) fn num_or_null(v: &V) -> V { if v.is_null() { V::Null } else { let f = n(v); if f.is_nan() { V::Null } else { num(f) } } }
/// x ? String(x).slice(0, n) : null
pub(crate) fn str_or_null(v: &V, len: i64) -> V { if truthy(v) { json!(jslice(&s(v), 0, Some(len))) } else { V::Null } }

/// emitEvent(env, e): never throws
pub fn emit_event(db: &Db, e: &V) -> bool {
    let nnull = |k: &str, len: i64| -> V { if g(e, k).is_null() { V::Null } else { json!(jslice(&s(g(e, k)), 0, Some(len))) } };
    db.run("INSERT INTO events(entity,entity_id,project_id,customer_id,actor_id,actor_name,actor_role,action,summary,from_val,to_val,next_step,assignee_id,risk,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        &p![s(&or(g(e, "entity"), json!("project"))), num_or_null(g(e, "entity_id")), num_or_null(g(e, "project_id")), num_or_null(g(e, "customer_id")), num_or_null(g(e, "actor_id")),
            or(g(e, "actor_name"), V::Null), or(g(e, "actor_role"), V::Null), s0(g(e, "action")), str_or_null(g(e, "summary"), 300), nnull("from_val", 120), nnull("to_val", 120),
            str_or_null(g(e, "next_step"), 60), num_or_null(g(e, "assignee_id")), if truthy(g(e, "risk")) { 1 } else { 0 }, or(g(e, "created_at"), json!(now_cn()))]).is_ok()
}
/// notify(env, m): one message per (to_id, event_key); false when skipped or already sent
pub fn notify(db: &Db, m: &V) -> bool {
    if !truthy(m) || !truthy(g(m, "to_id")) { return false; }
    let und = |k: &str| -> String { if has(m, k) && !g(m, k).is_null() || has(m, k) { s(g(m, k)) } else { "undefined".into() } };
    let key = if truthy(g(m, "event_key")) { s(g(m, "event_key")) } else { format!("{}:{}:{}:{}", und("kind"), s0(g(m, "entity")), s0(g(m, "entity_id")), s(g(m, "to_id"))) };
    db.run("INSERT INTO messages(to_id,kind,project_id,issue_id,customer_id,title,body,next_step,event_key,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)",
        &p![num_or_null(g(m, "to_id")), jslice(&s(&or(g(m, "kind"), json!("info"))), 0, Some(30)), num_or_null(g(m, "project_id")), num_or_null(g(m, "issue_id")), num_or_null(g(m, "customer_id")),
            jslice(&s0(g(m, "title")), 0, Some(80)), str_or_null(g(m, "body"), 300), str_or_null(g(m, "next_step"), 40), jslice(&key, 0, Some(120)), or(g(m, "created_at"), json!(now_cn()))]).is_ok()
}
/// usersByRole(env, roleKeys): active accounts holding one of the roles (main role or user_roles)
pub fn users_by_role(db: &Db, role_keys: &[&str]) -> R<Vec<V>> {
    if role_keys.is_empty() { return Ok(vec![]); }
    let ph = qmarks(role_keys.len());
    let mut args: Vec<V> = role_keys.iter().map(|k| json!(k)).collect();
    args.extend(role_keys.iter().map(|k| json!(k)));
    db.all(&format!("SELECT DISTINCT u.id,u.name,u.role FROM users u WHERE u.active=1 AND (u.role IN ({}) OR u.id IN (SELECT user_id FROM user_roles WHERE role_key IN ({})))", ph, ph), &args)
}
/// 提醒补丁 办完的事不再挂着未读. A message that asks the reader to do something ("通过或驳回", "去池里分配", "做完点已完成")
/// is marked read for him once that thing has been dealt with, by him on another screen or by somebody else:
///   claim_request  -> the claim is no longer pending
///   refund_request -> the refund is no longer pending
///   pool_in (one customer) -> that customer has left the pool (assigned / claimed / deleted)
///   design_assign  -> he has marked it done, or the job was given to somebody else, or the customer is gone
/// Plain news (认领已通过, 分给你一位客户, 方案已完成 …) is left alone: only the reader clears those.
/// Called before the unread count and the list are read, for the reader's own unread rows only. Never fails the request.
pub fn settle_done(db: &Db, me: &V) {
    let mid = g(me, "id");
    let rows = match db.all("SELECT id,kind,customer_id,title,event_key FROM messages WHERE to_id=? AND read_at IS NULL
      AND (kind IN ('claim_request','refund_request','refund_todo','pool_in','design_assign','transfer_request','deadline_overdue') OR event_key LIKE 'task_spawn:%') ORDER BY id DESC LIMIT 400", &p![mid]) { Ok(r) => r, Err(_) => return };
    if rows.is_empty() { return; }
    let mut done: Vec<V> = vec![];
    let mut seen_old: Vec<String> = vec![];
    let mut seen_pool: Vec<V> = vec![];   // 提醒补丁二: the same customer entering a pool twice leaves one unread message (the newest)
    for r in &rows {
        let parts: Vec<String> = s0(g(r, "event_key")).split(':').map(|x| x.to_string()).collect();
        let key_num = |i: usize| -> V { parts.get(i).and_then(|x| x.parse::<f64>().ok()).map(num).unwrap_or(V::Null) };
        let settled = match st(g(r, "kind")) {
            "claim_request" => {
                let k = db.one("SELECT status FROM pool_claims WHERE id=?", &p![key_num(1)]).unwrap_or(V::Null);
                truthy(&k) && st(g(&k, "status")) != "pending"
            }
            "refund_request" => {
                let k = db.one("SELECT status FROM refund_requests WHERE id=?", &p![key_num(1)]).unwrap_or(V::Null);
                truthy(&k) && st(g(&k, "status")) != "pending"
            }
            // 提醒补丁二: 待退款 is over once the money went back (or the request is gone)
            "refund_todo" => {
                let k = db.one("SELECT status FROM refund_requests WHERE id=?", &p![key_num(1)]).unwrap_or(V::Null);
                !truthy(&k) || st(g(&k, "status")) != "approved"
            }
            "transfer_request" => {
                let k = db.one("SELECT status FROM transfer_requests WHERE id=?", &p![key_num(1)]).unwrap_or(V::Null);
                truthy(&k) && st(g(&k, "status")) != "pending"
            }
            // 提醒补丁二: the automatic 「新任务：…」 messages are no longer sent; the ones sent before could
            // never be finished (待办 is hidden), so they are simply marked read. Hand-made task messages keep their own key.
            "task" => parts.first().map(|x| x == "task_spawn").unwrap_or(false),
            "pool_in" => {
                // only a message about ONE customer can be settled; "N 位客户进了公共池" stays until it is read
                let cid = g(r, "customer_id");
                if truthy(cid) {
                    let c = db.one("SELECT pool,deleted_at FROM customers WHERE id=?", &p![cid]).unwrap_or(V::Null);
                    let dup = seen_pool.iter().any(|x| eq(x, cid));
                    if !dup { seen_pool.push(cid.clone()); }
                    dup || !truthy(&c) || truthy(g(&c, "deleted_at")) || !crate::v25::is_pool(st(g(&c, "pool")))
                } else if s0(g(r, "title")).starts_with("1 位") && parts.len() >= 5 {
                    // sent before v2.10 (no customer id): known only by name; settled when nobody of that name is left in that pool
                    let (pool, nm) = (parts[1].clone(), parts[parts.len() - 2].clone());
                    let left = db.one("SELECT COUNT(*) n FROM customers WHERE name=? AND pool=? AND deleted_at IS NULL", &p![nm, pool]).unwrap_or(V::Null);
                    // 提醒补丁二: the same person entered twice (old messages, name only) leaves one unread, unless two people of that name are in the pool
                    let key = format!("{}|{}", pool, nm);
                    let dup = seen_old.contains(&key);
                    if !dup { seen_old.push(key); }
                    truthy(&left) && (n0(g(&left, "n")) == 0.0 || (dup && n0(g(&left, "n")) == 1.0))
                } else if parts.len() >= 2 && !truthy(cid) {
                    // 提醒补丁二: a message about several customers is settled once that pool is empty
                    let left = db.one("SELECT COUNT(*) n FROM customers WHERE pool=? AND deleted_at IS NULL", &p![parts[1].clone()]).unwrap_or(V::Null);
                    truthy(&left) && n0(g(&left, "n")) == 0.0
                } else { false }
            }
            "deadline_overdue" => {
                // event_key: deadline_remind:<deadline id>:<uid>:<today>：节点已完成 / 取消 / 改期到未来后自动标已读
                let k = db.one("SELECT status,due_date FROM order_deadlines WHERE id=?", &p![key_num(1)]).unwrap_or(V::Null);
                !truthy(&k) || st(g(&k, "status")) != "active" || jslice(&s0(g(&k, "due_date")), 0, Some(10)).as_str() > crate::rt::day_cn(0.0).as_str()
            }
            "design_assign" => {
                // event_key: design_assign:<scheme|detail>:<customer>:<uid>:<time>
                let kind = parts.get(1).cloned().unwrap_or_default();
                if kind != "scheme" && kind != "detail" { false } else {
                    let cid = if truthy(g(r, "customer_id")) { g(r, "customer_id").clone() } else { key_num(2) };
                    let c = db.one(&format!("SELECT {k}_user_id uid,{k}_done_at done_at,deleted_at FROM customers WHERE id=?", k = kind), &p![cid]).unwrap_or(V::Null);
                    !truthy(&c) || truthy(g(&c, "deleted_at")) || truthy(g(&c, "done_at")) || !eq(g(&c, "uid"), mid)
                }
            }
            _ => false,
        };
        if settled { done.push(g(r, "id").clone()); }
    }
    let now = now_cn();
    for id in done { let _ = db.run("UPDATE messages SET read_at=COALESCE(read_at,?) WHERE id=? AND to_id=?", &p![now, id, mid]); }
}
fn see_all(me: &V) -> bool { can(me, "project.view_all") }
fn d10(v: &V) -> String { jslice(&s(v), 0, Some(10)) }

/// scanOverdue(env): hourly cron. Every failure is swallowed, as in Node.
pub fn scan_overdue(db: &Db) -> R<V> {
    let today = day_cn(0.0);
    let mut n_issue = 0i64; let mut n_stage = 0i64; let mut nodes_len = 0usize;
    let _ = (|| -> R<()> {
        let due = db.all("SELECT i.id,i.project_id,i.type,i.assignee_id,i.helper_id,i.due_at,p.name project_name,c.name cname
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      WHERE i.status<>'closed' AND i.due_at IS NOT NULL AND substr(i.due_at,1,10) < ?", &p![today])?;
        for it in &due {
            if !truthy(g(it, "assignee_id")) { continue; }
            let head = format!("{} · {}", s0(g(it, "cname")), s0(g(it, "project_name")));
            let ok = notify(db, &json!({"to_id": g(it, "assignee_id"), "kind": "issue_overdue", "project_id": g(it, "project_id"), "issue_id": g(it, "id"),
                "title": format!("逾期：{}", head), "body": format!("「{}」已过处理期限（{}），请尽快处理或转派", s(g(it, "type")), d10(g(it, "due_at"))),
                "next_step": "处理或转派", "event_key": format!("issue_overdue:{}:{}:{}", s(g(it, "id")), s(g(it, "assignee_id")), today)}));
            if ok { n_issue += 1; }
            if truthy(g(it, "helper_id")) {
                notify(db, &json!({"to_id": g(it, "helper_id"), "kind": "issue_overdue", "project_id": g(it, "project_id"), "issue_id": g(it, "id"),
                    "title": format!("协同逾期：{}", head), "body": format!("「{}」已过处理期限（{}），请配合主责处理", s(g(it, "type")), d10(g(it, "due_at"))),
                    "next_step": "协同处理", "event_key": format!("issue_overdue_helper:{}:{}:{}", s(g(it, "id")), s(g(it, "helper_id")), today)}));
            }
        }
        // v3.1 问题单：待派单超 4 小时 / 派了 24 小时不接 / 待复核压 24 小时 / 逾期满宽限天升级
        if let Ok(late) = db.all("SELECT i.id,i.project_id,i.created_by,i.assignee_id,i.type,p.name project_name,c.name cname FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id WHERE i.status='pending' AND (julianday('now','+8 hours') - julianday(substr(i.created_at,1,19))) * 24.0 >= 4", &[]) {
            for it in &late {
                let head = format!("{} · {}", s0(g(it, "cname")), s0(g(it, "project_name")));
                if let Ok(mgrs) = users_by_role(db, &["admin", "owner", "manager"]) {
                    for u in mgrs {
                        notify(db, &json!({"to_id": g(&u, "id"), "kind": "issue_unassigned", "project_id": g(it, "project_id"), "issue_id": g(it, "id"),
                            "title": format!("待派单超 4 小时：{}", head), "body": format!("「{}」提报后 4 小时没人派单，请安排", s(g(it, "type"))), "next_step": "派单",
                            "event_key": format!("issue_unassigned:{}:{}:{}", s(g(it, "id")), s(g(&u, "id")), today)}));
                    }
                }
            }
        }
        if let Ok(late) = db.all("SELECT i.id,i.project_id,i.created_by,i.assignee_id,i.type,p.name project_name,c.name cname FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id WHERE i.status='assigned' AND (julianday('now','+8 hours') - julianday(substr(i.updated_at,1,19))) >= 1", &[]) {
            for it in &late {
                let head = format!("{} · {}", s0(g(it, "cname")), s0(g(it, "project_name")));
                let mut targets: Vec<V> = vec![];
                if truthy(g(it, "assignee_id")) { targets.push(g(it, "assignee_id").clone()); }
                if truthy(g(it, "created_by")) && !targets.iter().any(|x| eq(x, g(it, "created_by"))) { targets.push(g(it, "created_by").clone()); }
                for tid in targets {
                    notify(db, &json!({"to_id": tid, "kind": "issue_unaccepted", "project_id": g(it, "project_id"), "issue_id": g(it, "id"),
                        "title": format!("派单 24 小时未接：{}", head), "body": format!("「{}」派出去 24 小时还没人接单", s(g(it, "type"))), "next_step": "接单",
                        "event_key": format!("issue_unaccepted:{}:{}:{}", s(g(it, "id")), s(&tid), today)}));
                }
            }
        }
        if let Ok(late) = db.all("SELECT i.id,i.project_id,i.type,p.name project_name,c.name cname FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id WHERE i.status='review' AND (julianday('now','+8 hours') - julianday(substr(i.updated_at,1,19))) >= 1", &[]) {
            for it in &late {
                let head = format!("{} · {}", s0(g(it, "cname")), s0(g(it, "project_name")));
                if let Ok(rv) = users_by_role(db, &["butler", "admin", "owner", "manager"]) {
                    for u in rv {
                        notify(db, &json!({"to_id": g(&u, "id"), "kind": "issue_review_stale", "project_id": g(it, "project_id"), "issue_id": g(it, "id"),
                            "title": format!("待复核压了 24 小时：{}", head), "body": format!("「{}」提交复核后 24 小时未复核", s(g(it, "type"))), "next_step": "复核",
                            "event_key": format!("issue_review_stale:{}:{}:{}", s(g(it, "id")), s(g(&u, "id")), today)}));
                    }
                }
            }
        }
        {
            let gv = db.one("SELECT v FROM settings WHERE k='overdue_grace_days'", &[])?;
            let grace = n(&or(g(&gv, "v"), json!(2))).max(0.0);
            let cut = day_cn(grace);
            if let Ok(late) = db.all("SELECT i.id,i.project_id,i.created_by,i.assignee_id,i.type,i.due_at,p.name project_name,c.name cname FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id WHERE i.status<>'closed' AND i.due_at IS NOT NULL AND substr(i.due_at,1,10)<=?", &p![cut]) {
                for it in &late {
                    let head = format!("{} · {}", s0(g(it, "cname")), s0(g(it, "project_name")));
                    let mut targets: Vec<V> = vec![];
                    if truthy(g(it, "created_by")) { targets.push(g(it, "created_by").clone()); }
                    if let Ok(mgrs) = users_by_role(db, &["admin", "owner", "manager"]) { for u in mgrs { if !targets.iter().any(|x| eq(x, g(&u, "id"))) { targets.push(g(&u, "id").clone()); } } }
                    for tid in targets {
                        notify(db, &json!({"to_id": tid, "kind": "issue_overdue_escalate", "project_id": g(it, "project_id"), "issue_id": g(it, "id"),
                            "title": format!("问题单逾期升级：{}", head), "body": format!("「{}」截止 {} 已逾期超过 {} 天", s(g(it, "type")), d10(g(it, "due_at")), fstr(grace)), "next_step": "关注 / 协调",
                            "event_key": format!("issue_esc:{}:{}:{}", s(g(it, "id")), s(&tid), today)}));
                    }
                }
            }
        }
        let nodes = db.all("SELECT n.project_id, MIN(substr(n.planned_at,1,10)) plan_at, p.name project_name, p.assignee_id, c.name cname
      FROM project_nodes n JOIN projects p ON p.id=n.project_id JOIN customers c ON c.id=p.customer_id
      WHERE n.done_at IS NULL AND n.planned_at IS NOT NULL AND substr(n.planned_at,1,10) < ? AND p.status='active'
      GROUP BY n.project_id", &p![today])?;
        nodes_len = nodes.len();
        for nd in &nodes {
            if !truthy(g(nd, "assignee_id")) { continue; }
            notify(db, &json!({"to_id": g(nd, "assignee_id"), "kind": "node_overdue", "project_id": g(nd, "project_id"),
                "title": format!("计划已过：{} · {}", s0(g(nd, "cname")), s0(g(nd, "project_name"))),
                "body": format!("有一项计划（{}）仍未登记完成", s(g(nd, "plan_at"))), "next_step": "登记完成或改期",
                "event_key": format!("node_overdue:{}:{}:{}", s(g(nd, "project_id")), s(g(nd, "assignee_id")), today)}));
        }
        let _ = (|| -> R<()> {
            let stage_due = db.all("SELECT p.id,p.name,p.assignee_id,p.stage_due_at,c.name cname
        FROM projects p JOIN customers c ON c.id=p.customer_id
        WHERE p.status='active' AND p.stage_due_at IS NOT NULL AND substr(p.stage_due_at,1,10)<?", &p![today])?;
            let gv = db.one("SELECT v FROM settings WHERE k='overdue_grace_days'", &[])?;
            let grace = n(&or(g(&gv, "v"), json!(2)));
            db.one("SELECT v FROM settings WHERE k='overdue_days'", &[])?;
            for pp in &stage_due {
                if !truthy(g(pp, "assignee_id")) { continue; }
                n_stage += 1;
                let head = format!("{} · {}", s0(g(pp, "cname")), s(g(pp, "name")));
                notify(db, &json!({"to_id": g(pp, "assignee_id"), "kind": "stage_overdue", "project_id": g(pp, "id"),
                    "title": format!("阶段逾期：{}", head), "body": format!("本阶段截止 {} 已过，请尽快推进或说明原因", d10(g(pp, "stage_due_at"))),
                    "next_step": "推进 / 说明", "event_key": format!("stage_overdue:{}:{}:{}", s(g(pp, "id")), s(g(pp, "assignee_id")), today)}));
                let dd = chrono::NaiveDate::parse_from_str(&d10(g(pp, "stage_due_at")), "%Y-%m-%d").ok();
                let td = chrono::NaiveDate::parse_from_str(&today, "%Y-%m-%d").ok();
                let days_over = match (dd, td) { (Some(a), Some(b)) => (b - a).num_days() as f64, _ => f64::NAN };
                if days_over >= grace {
                    let mgr = db.one("SELECT e.manager_id, mu.id mgr_uid FROM employees e JOIN employees m ON m.id=e.manager_id JOIN users mu ON mu.id=m.user_id WHERE e.user_id=? AND e.status='active'", &p![g(pp, "assignee_id")])?;
                    let mut targets: Vec<V> = vec![];
                    if truthy(g(&mgr, "mgr_uid")) { targets.push(g(&mgr, "mgr_uid").clone()); }
                    for u in users_by_role(db, &["admin", "owner", "manager"])? { if !targets.iter().any(|x| eq(x, g(&u, "id"))) { targets.push(g(&u, "id").clone()); } }
                    targets.retain(|x| !eq(x, g(pp, "assignee_id")));
                    for tid in targets {
                        notify(db, &json!({"to_id": tid, "kind": "stage_overdue_escalate", "project_id": g(pp, "id"),
                            "title": format!("阶段逾期升级：{}", head), "body": format!("负责人已逾期 {} 天（宽限 {} 天），请关注", fstr(days_over), fstr(grace)),
                            "next_step": "关注 / 协调", "event_key": format!("stage_esc:{}:{}:{}", s(g(pp, "id")), s(&tid), today)}));
                    }
                }
            }
            Ok(())
        })();
        if n_issue > 0 {
            for u in users_by_role(db, &["admin", "owner", "manager"])? {
                notify(db, &json!({"to_id": g(&u, "id"), "kind": "overdue_digest", "title": format!("今日逾期工单 {} 条", n_issue),
                    "body": format!("有 {} 条工单已过处理期限，请关注", n_issue), "next_step": "查看", "event_key": format!("overdue_digest:{}:{}", today, s(g(&u, "id")))}));
            }
        }
        Ok(())
    })();
    Ok(json!({"issues": n_issue, "projects": nodes_len as i64 + n_stage}))
}

const ISS: &str = "FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id";

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let o = |r: Resp| -> R<Option<Resp>> { Ok(Some(r)) };

    if p == "/messages/unread" && m == "GET" {
        settle_done(db, &me);
        let r = db.one("SELECT COUNT(*) n FROM messages WHERE to_id=? AND read_at IS NULL", &p![mid])?;
        return o(json(json!({"unread": or(g(&r, "n"), json!(0))})));
    }
    if p == "/messages" && m == "GET" {
        let only = cx.req.q("scope").as_deref() == Some("unread");
        settle_done(db, &me);
        let rows = db.all(&format!("SELECT m.id,m.kind,m.project_id,m.issue_id,m.title,m.body,m.next_step,m.read_at,m.created_at,m.customer_id,m.event_key,
        p.name project_name, COALESCE(c.name,c2.name) cname
      FROM messages m
      LEFT JOIN projects p ON p.id=m.project_id
      LEFT JOIN customers c ON c.id=p.customer_id
      LEFT JOIN customers c2 ON c2.id=m.customer_id
      WHERE m.to_id=?{}
      ORDER BY m.read_at IS NOT NULL, m.id DESC LIMIT 200", if only { " AND m.read_at IS NULL" } else { "" }), &p![mid])?;
        // v2.10: every row says where a click should land (`go`); event_key stays server-side
        // 提醒补丁二: `act` = the word on the button when the message still needs this reader to do something (去通过 / 去审批 /
        // 去退款 / 去分配 / 去完成 / 去确认), else null. Those rows come first, whether opened before or not, and stay there
        // until the thing is done; then unread news, then the rest. Old automatic 「新任务：…」 rows are not listed at all.
        let mut rows: Vec<V> = rows.into_iter().filter(|r| !s0(g(r, "event_key")).starts_with("task_spawn:")).map(|r| {
            let go = crate::v210::msg_go(db, &me, &r); let act = crate::v210::msg_act(db, &me, &r);
            let mut r = merge(&r, json!({"go": go, "act": act})); if let Some(o) = r.as_object_mut() { o.remove("event_key"); } r }).collect();
        rows.sort_by_key(|r| if truthy(g(r, "act")) { 0 } else { 1 });   // stable: keeps unread-first, newest-first inside each part
        rows.truncate(100);
        // the header number is the same count as the red badge (the list itself stops at 100 rows)
        let unread = or(g(&db.one("SELECT COUNT(*) n FROM messages WHERE to_id=? AND read_at IS NULL", &p![mid])?, "n"), json!(0));
        return o(json(json!({"rows": rows, "unread": unread})));
    }
    if p == "/messages/read" && m == "POST" {
        let b = cx.body();
        let now = now_cn();
        if truthy(&b) && truthy(g(&b, "all")) { db.run("UPDATE messages SET read_at=COALESCE(read_at,?) WHERE to_id=?", &p![now, mid])?; }
        else {
            let ids: Vec<f64> = if let Some(a) = g(&b, "ids").as_array() { a.iter().map(n).filter(|f| !f.is_nan() && *f != 0.0).collect() }
                else if truthy(g(&b, "id")) { vec![n(g(&b, "id"))] } else { vec![] };
            for id in ids { db.run("UPDATE messages SET read_at=COALESCE(read_at,?) WHERE id=? AND to_id=?", &p![now, if id.is_nan() { V::Null } else { num(id) }, mid])?; }
        }
        return o(json(json!({"ok": true})));
    }
    if p == "/events" && m == "GET" {
        let qn = |k: &str| -> f64 { match cx.req.q(k) { Some(x) => { let f = n(&json!(x)); if f.is_nan() { 0.0 } else { f } } None => 0.0 } };
        let (since, before) = (qn("since"), qn("before"));
        let lq = qn("limit");
        let limit = (if lq == 0.0 { 40.0 } else { lq }).max(10.0).min(100.0);
        let mut wh = vec![if before > 0.0 { "e.id<?".to_string() } else { "e.id>?".to_string() }];
        let mut args: Vec<V> = vec![num(if before > 0.0 { before } else { since })];
        if !see_all(&me) {
            wh.push("(e.project_id IS NULL OR e.project_id IN (
        SELECT id FROM projects WHERE owner_id=? OR assignee_id=? OR created_by=?
        UNION SELECT p2.id FROM projects p2 JOIN customers c2 ON c2.id=p2.customer_id WHERE c2.owner_id=?
      ))".into());
            for _ in 0..4 { args.push(mid.clone()); }
        }
        args.push(num(limit));
        let rows = db.all(&format!("SELECT e.id,e.entity,e.entity_id,e.project_id,e.customer_id,e.actor_name,e.actor_role,
        e.action,e.summary,e.from_val,e.to_val,e.next_step,e.assignee_id,e.risk,e.created_at,
        p.name project_name, c.name cname, a.name assignee_name
      FROM events e
      LEFT JOIN projects p ON p.id=e.project_id
      LEFT JOIN customers c ON c.id=COALESCE(e.customer_id, p.customer_id)
      LEFT JOIN users a ON a.id=e.assignee_id
      WHERE {} ORDER BY e.id DESC LIMIT ?", wh.join(" AND ")), &args)?;
        let latest = if rows.is_empty() { num(since) } else { g(&rows[0], "id").clone() };
        let oldest = if rows.is_empty() { num(before) } else { g(&rows[rows.len() - 1], "id").clone() };
        let more = rows.len() as f64 == limit;
        return o(json(json!({"rows": rows, "since": latest, "oldest": oldest, "has_more": more, "server_time": now_cn()})));
    }
    if p == "/workbench" && m == "GET" {
        let all = see_all(&me);
        let today = day_cn(0.0);
        let projects = db.all(&format!("SELECT p.id,p.name,p.stage,p.next_step,p.due_date,p.stage_due_at,c.name cname
      FROM projects p JOIN customers c ON c.id=p.customer_id
      WHERE {} ORDER BY p.due_date IS NULL, p.due_date, p.id DESC LIMIT 50", if all { "p.status='active' AND p.assignee_id=?" } else { "p.status='active' AND (p.assignee_id=? OR p.owner_id=?)" }),
            &if all { p![mid] } else { p![mid, mid] })?;
        let issues_mine = db.all(&format!("SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,p.name project_name,c.name cname
      {} WHERE i.assignee_id=? AND i.status<>'closed' ORDER BY i.due_at IS NULL, i.due_at, i.id DESC LIMIT 50", ISS), &p![mid])?;
        let overdue = db.all(&format!("SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,p.name project_name,c.name cname
      {} WHERE i.assignee_id=? AND i.status<>'closed' AND i.due_at IS NOT NULL AND substr(i.due_at,1,10)<? ORDER BY i.due_at, i.id DESC LIMIT 50", ISS), &p![mid, today])?;
        let overdue_projects = db.all("SELECT p.id,p.name,p.stage,p.next_step,p.due_date,c.name cname, MIN(substr(n.planned_at,1,10)) plan_at
      FROM projects p JOIN customers c ON c.id=p.customer_id JOIN project_nodes n ON n.project_id=p.id
      WHERE p.status='active' AND p.assignee_id=? AND n.done_at IS NULL AND n.planned_at IS NOT NULL AND substr(n.planned_at,1,10)<?
      GROUP BY p.id ORDER BY plan_at LIMIT 50", &p![mid, today])?;
        let submitted = db.all(&format!("SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,p.name project_name,c.name cname
      {} WHERE i.created_by=? AND i.status<>'closed' ORDER BY i.id DESC LIMIT 50", ISS), &p![mid])?;
        let review = if can(&me, "issue.review") { db.all(&format!("SELECT i.id,i.project_id,i.type,i.descr,i.status,p.name project_name,c.name cname
        {} WHERE i.status='review' ORDER BY i.id DESC LIMIT 50", ISS), &[])? } else { vec![] };
        let pending = if can(&me, "issue.assign") { db.all(&format!("SELECT i.id,i.project_id,i.type,i.descr,i.status,p.name project_name,c.name cname
        {} WHERE i.status='pending' ORDER BY i.id DESC LIMIT 50", ISS), &[])? } else { vec![] };
        let helper = db.all("SELECT i.id,i.project_id,i.type,i.descr,i.status,i.due_at,i.assignee_id,p.name project_name,c.name cname,ua.name assignee_name
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id LEFT JOIN users ua ON ua.id=i.assignee_id
      WHERE i.helper_id=? AND i.status<>'closed' ORDER BY i.due_at IS NULL, i.due_at, i.id DESC LIMIT 50", &p![mid])?;
        let handovers = db.all("SELECT h.id,h.project_id,h.from_name,h.from_stage,h.to_stage,h.created_at,p.name project_name,c.name cname
      FROM project_handovers h JOIN projects p ON p.id=h.project_id JOIN customers c ON c.id=p.customer_id
      WHERE h.to_user_id=? AND h.status='pending' ORDER BY h.id DESC LIMIT 30", &p![mid])?;
        let transfers = db.all("SELECT id,from_name,to_name,summary,reason,created_at FROM transfer_requests WHERE to_user_id=? AND status='pending' ORDER BY id DESC LIMIT 20", &p![mid])?;
        let finance = if can(&me, "finance.view") || can(&me, "finance.approve") { db.all("SELECT p.id,p.name,p.stage,p.contract_amount,c.name cname,
          COALESCE((SELECT SUM(amount) FROM payments WHERE project_id=p.id),0) paid
        FROM projects p JOIN customers c ON c.id=p.customer_id
        WHERE p.status='active' AND COALESCE(p.contract_amount,0)>0
          AND COALESCE((SELECT SUM(amount) FROM payments WHERE project_id=p.id),0) < p.contract_amount
        ORDER BY p.id DESC LIMIT 50", &[])? } else { vec![] };
        let refunds = if can(&me, "finance.approve") || crate::v25::is_top(&me) { db.all("SELECT r.id,r.amount,r.reason,r.requested_name,r.created_at,r.customer_id,(SELECT kind FROM payments WHERE id=r.payment_id) pay_kind,c.name customer_name,p.name project_name
        FROM refund_requests r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN projects p ON p.id=r.project_id
        WHERE r.status='pending' ORDER BY r.id DESC LIMIT 50", &[])? } else { vec![] };
        return o(json(json!({"projects": projects, "issues": issues_mine, "helperIssues": helper, "review": review, "pending": pending, "overdue": overdue, "overdueProjects": overdue_projects,
            "submitted": submitted, "transfers": transfers, "handoversPending": handovers, "finance": finance, "refundsPending": refunds,
            "can": {"review": can(&me, "issue.review"), "assign": can(&me, "issue.assign")}})));
    }
    Ok(None)
}
