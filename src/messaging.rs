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
        let r = db.one("SELECT COUNT(*) n FROM messages WHERE to_id=? AND read_at IS NULL", &p![mid])?;
        return o(json(json!({"unread": or(g(&r, "n"), json!(0))})));
    }
    if p == "/messages" && m == "GET" {
        let only = cx.req.q("scope").as_deref() == Some("unread");
        let rows = db.all(&format!("SELECT m.id,m.kind,m.project_id,m.issue_id,m.title,m.body,m.next_step,m.read_at,m.created_at,m.customer_id,
        p.name project_name, COALESCE(c.name,c2.name) cname
      FROM messages m
      LEFT JOIN projects p ON p.id=m.project_id
      LEFT JOIN customers c ON c.id=p.customer_id
      LEFT JOIN customers c2 ON c2.id=m.customer_id
      WHERE m.to_id=?{}
      ORDER BY m.read_at IS NOT NULL, m.id DESC LIMIT 100", if only { " AND m.read_at IS NULL" } else { "" }), &p![mid])?;
        let unread = rows.iter().filter(|r| !truthy(g(r, "read_at"))).count();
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
        let refunds = if can(&me, "finance.approve") { db.all("SELECT r.id,r.amount,r.reason,r.requested_name,r.created_at,r.customer_id,(SELECT kind FROM payments WHERE id=r.payment_id) pay_kind,c.name customer_name,p.name project_name
        FROM refund_requests r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN projects p ON p.id=r.project_id
        WHERE r.status='pending' ORDER BY r.id DESC LIMIT 50", &[])? } else { vec![] };
        return o(json(json!({"projects": projects, "issues": issues_mine, "helperIssues": helper, "review": review, "pending": pending, "overdue": overdue, "overdueProjects": overdue_projects,
            "submitted": submitted, "transfers": transfers, "handoversPending": handovers, "finance": finance, "refundsPending": refunds,
            "can": {"review": can(&me, "issue.review"), "assign": can(&me, "issue.assign")}})));
    }
    Ok(None)
}
