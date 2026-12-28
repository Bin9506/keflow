//! Port of node-ref/src/issues.js (issue tickets under delivery projects).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::messaging::{emit_event, notify, users_by_role};
use crate::projects::load_project;
use crate::p;
use crate::rt::*;

fn status_cn(k: &V) -> &'static str { match k.as_str() { Some("pending") => "待派单", Some("assigned") => "待接单", Some("working") => "处理中", Some("review") => "待复核", Some("closed") => "已关闭", _ => "undefined" } }
fn fire(db: &Db, ev: Option<V>, msgs: &[V]) {
    if let Some(e) = ev { emit_event(db, &e); }
    for m in msgs { if truthy(m) && truthy(g(m, "to_id")) { notify(db, m); } }
}
fn log(db: &Db, id: &V, action: &str, me: &V, from: &str, to: &str, note: &V, now: &str) -> R<()> {
    db.run("INSERT INTO issue_logs(issue_id,action,actor_id,actor_name,note,from_status,to_status,created_at) VALUES(?,?,?,?,?,?,?,?)",
        &p![id, action, g(me, "id"), g(me, "name"), or(note, V::Null), sn(from), sn(to), now])?;
    Ok(())
}
const EMP_USER: &str = "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1";
fn nn(f: f64) -> V { if f.is_nan() { V::Null } else { num(f) } }
fn seq(a: &V, b: &V) -> bool { a.is_number() && b.is_number() && eq(a, b) }

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let mn = s(g(&me, "name"));
    let ev = |id: &V, pr: &V, action: &str, now: &str, extra: V| merge(&json!({"entity": "issue", "entity_id": id, "project_id": g(pr, "id"), "customer_id": g(pr, "customer_id"),
        "actor_id": mid, "actor_name": g(&me, "name"), "actor_role": g(&me, "role"), "action": action, "created_at": now}), extra);

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/issues$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad("项目不存在，或你没有权限查看", 404)); }
        if !can(&me, "project.edit") && !can(&me, "issue.assign") && !can(&me, "issue.handle") { return o(bad("当前角色没有提报问题的权限", 403)); }
        let b = cx.body();
        let ty = jslice(s0(g(&b, "type")).trim(), 0, Some(20)); let descr = jslice(s0(g(&b, "descr")).trim(), 0, Some(500));
        if ty.is_empty() { return o(bad400("请选择问题单类型")); }
        if descr.is_empty() { return o(bad400("问题描述不能为空")); }
        let mut assignee = 0.0;
        if truthy(g(&b, "assignee_id")) {
            assignee = n(g(&b, "assignee_id"));
            if !truthy(&db.one(EMP_USER, &p![nn(assignee)])?) { return o(bad400("责任人不存在或已停用")); }
        }
        let mut helper = 0.0;
        if truthy(g(&b, "helper_id")) {
            helper = n(g(&b, "helper_id"));
            if !truthy(&db.one(EMP_USER, &p![nn(helper)])?) { return o(bad400("协同人不存在或已停用")); }
        }
        if helper == assignee { helper = 0.0; }
        let status = if assignee != 0.0 { "assigned" } else { "pending" };
        let now = now_cn();
        let note = jslice(s0(g(&b, "note")).trim(), 0, Some(500));
        let qty = n0(g(&b, "qty"));
        let r = db.run("INSERT INTO issues(project_id,type,descr,part,qty,assignee_id,helper_id,status,due_at,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            &p![g(&pr, "id"), ty, descr, sn(&jslice(s0(g(&b, "part")).trim(), 0, Some(100))), if qty == 0.0 { V::Null } else { num(qty) }, if assignee == 0.0 { V::Null } else { num(assignee) },
                if helper == 0.0 { V::Null } else { num(helper) }, status, if truthy(g(&b, "due_at")) { json!(jslice(&s(g(&b, "due_at")), 0, Some(10))) } else { V::Null }, mid, now, now])?;
        let id = rid(&r);
        log(db, &id, "create", &me, "", status, &json!(note), &now)?;
        audit_s(db, &me, "issue", &id, "create", "", status_cn(&json!(status)), &note)?;
        let mut msgs: Vec<V> = vec![];
        let pname = s(g(&pr, "name"));
        if status == "pending" {
            if let Ok(mgrs) = users_by_role(db, &["admin", "owner", "manager"]) {
                for u in mgrs {
                    msgs.push(json!({"to_id": g(&u, "id"), "kind": "issue_pending", "project_id": g(&pr, "id"), "issue_id": id, "title": format!("待派单：{} · {}", pname, ty),
                        "body": format!("{} 提报：{}", mn, descr), "next_step": "派单", "event_key": format!("issue_pending:{}:{}", s(&id), s(g(&u, "id")))}));
                }
            }
        } else {
            msgs.push(json!({"to_id": num(assignee), "kind": "issue_assign", "project_id": g(&pr, "id"), "issue_id": id, "title": format!("{} · {}", pname, ty),
                "body": format!("{} 把问题派给你：{}", mn, descr), "next_step": "接单", "event_key": format!("issue_create_assign:{}:{}", s(&id), fstr(assignee))}));
        }
        fire(db, Some(ev(&id, &pr, "issue_create", &now, json!({"summary": format!("提报问题：{} · {}", ty, descr), "to_val": status_cn(&json!(status)),
            "next_step": if status == "pending" { "派单" } else { "接单" }, "assignee_id": if assignee == 0.0 { V::Null } else { num(assignee) }}))), &msgs);
        return o(json(json!({"ok": true, "id": id, "status": status})));
    }

    if p == "/issues/list" && m == "GET" {
        let qs = |k: &str| cx.req.q(k).unwrap_or_default();
        let qn = |k: &str| n0(&json!(qs(k)));
        let view_all = can(&me, "issue.view_all");
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        let ids: Vec<V> = match g(&me, "scope_ids").as_array() { Some(a) if !a.is_empty() => a.clone(), _ => vec![mid.clone()] };
        if !view_all {
            let ph = qmarks(ids.len());
            wh.push(format!("(i.assignee_id=? OR i.helper_id=? OR i.created_by=? OR i.project_id IN (SELECT id FROM projects WHERE owner_id IN ({ph}) OR customer_id IN (SELECT id FROM customers WHERE owner_id IN ({ph}))))", ph = ph));
            for _ in 0..3 { args.push(mid.clone()); }
            args.extend(ids.iter().cloned()); args.extend(ids.iter().cloned());
        }
        if qs("scope") == "mine" { wh.push("(i.assignee_id=? OR i.helper_id=? OR i.created_by=?)".into()); for _ in 0..3 { args.push(mid.clone()); } }
        let status = qs("status");
        if status == "open" { wh.push("i.status<>'closed'".into()); }
        else if !status.is_empty() && status_cn(&json!(status)) != "undefined" { wh.push("i.status=?".into()); args.push(json!(status)); }
        let ty = qs("type"); if !ty.is_empty() { wh.push("i.type=?".into()); args.push(json!(ty)); }
        let a = qn("assignee"); if a != 0.0 { wh.push("i.assignee_id=?".into()); args.push(num(a)); }
        let h = qn("helper"); if h != 0.0 { wh.push("i.helper_id=?".into()); args.push(num(h)); }
        let pid = qn("project_id"); if pid != 0.0 { wh.push("i.project_id=?".into()); args.push(num(pid)); }
        let today = day_cn(0.0);
        if qs("overdue") == "1" { wh.push("i.status<>'closed' AND i.due_at IS NOT NULL AND substr(i.due_at,1,10)<?".into()); args.push(json!(today)); }
        let (from, to) = (qs("from"), qs("to"));
        if !from.is_empty() { wh.push("substr(i.created_at,1,10)>=?".into()); args.push(json!(from)); }
        if !to.is_empty() { wh.push("substr(i.created_at,1,10)<=?".into()); args.push(json!(to)); }
        let kw = qs("q").trim().to_string();
        if !kw.is_empty() { wh.push("(i.descr LIKE ? OR i.type LIKE ? OR p.name LIKE ? OR c.name LIKE ?)".into()); for _ in 0..4 { args.push(json!(format!("%{}%", kw))); } }
        let page = qn("page").max(0.0);
        let lq = qn("limit");
        let limit = (if lq == 0.0 { 50.0 } else { lq }).max(10.0).min(200.0);
        let w = wh.join(" AND ");
        let total = or(g(&db.one(&format!("SELECT COUNT(*) n FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id WHERE {}", w), &args)?, "n"), json!(0));
        let mut a2 = args.clone(); a2.push(num(limit)); a2.push(num(page * limit));
        let rows = db.all(&format!("SELECT i.id,i.project_id,i.type,i.descr,i.part,i.qty,i.status,i.due_at,i.assignee_id,i.helper_id,i.created_by,i.result,i.created_at,i.closed_at,
        p.name project_name, c.name cname, c.id customer_id,
        ua.name assignee_name, uh.name helper_name, uc.name created_name,
        (SELECT e.position FROM employees e WHERE e.user_id=i.assignee_id LIMIT 1) assignee_position
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users ua ON ua.id=i.assignee_id LEFT JOIN users uh ON uh.id=i.helper_id LEFT JOIN users uc ON uc.id=i.created_by
      WHERE {} ORDER BY CASE WHEN i.status='closed' THEN 1 ELSE 0 END, i.due_at IS NULL, i.due_at, i.id DESC LIMIT ? OFFSET ?", w), &a2)?;
        return o(json(json!({"rows": rows, "total": total, "page": num(page), "limit": num(limit), "today": today, "can_view_all": view_all})));
    }

    if p == "/issues/stats" && m == "GET" {
        if !can(&me, "issue.view_all") { return o(bad("当前角色没有查看全部售后的权限", 403)); }
        let (from, to) = (cx.req.q("from").unwrap_or_default(), cx.req.q("to").unwrap_or_default());
        let mut wh = vec!["1=1"]; let mut args: Vec<V> = vec![];
        if !from.is_empty() { wh.push("substr(i.created_at,1,10)>=?"); args.push(json!(from)); }
        if !to.is_empty() { wh.push("substr(i.created_at,1,10)<=?"); args.push(json!(to)); }
        let today = day_cn(0.0);
        let all = db.all(&format!("SELECT i.id,i.type,i.status,i.due_at,i.assignee_id,i.helper_id,i.created_at,i.closed_at,
        ua.name assignee_name, uh.name helper_name
      FROM issues i LEFT JOIN users ua ON ua.id=i.assignee_id LEFT JOIN users uh ON uh.id=i.helper_id WHERE {}", wh.join(" AND ")), &args)?;
        let keys = ["pending", "assigned", "working", "review", "closed"];
        let mut by_status = [0i64; 5];
        let (mut overdue, mut closed, mut hsum, mut hn) = (0i64, 0i64, 0.0f64, 0i64);
        // [n, open, closed, overdue]
        let mut by_type: Vec<(V, [i64; 4])> = vec![];
        let mut by_as: std::collections::BTreeMap<i64, (V, [i64; 4])> = Default::default();
        let mut by_h: std::collections::BTreeMap<i64, (V, [i64; 4])> = Default::default();
        let bump = |c: &mut [i64; 4], cl: bool, od: bool| { c[0] += 1; if !cl { c[1] += 1 } else { c[2] += 1 }; if od { c[3] += 1 } };
        for r in &all {
            let stt = g(r, "status").as_str().unwrap_or("");
            if let Some(ix) = keys.iter().position(|k| *k == stt) { by_status[ix] += 1; }
            let cl = stt == "closed";
            let od = !cl && truthy(g(r, "due_at")) && jslice(&s(g(r, "due_at")), 0, Some(10)) < today;
            if od { overdue += 1; }
            if cl {
                closed += 1;
                let a = g(r, "closed_at").as_str().and_then(date_parse); let b2 = g(r, "created_at").as_str().and_then(date_parse);
                if let (Some(a), Some(b2)) = (a, b2) { if a >= b2 { hsum += (a - b2) as f64 / 3600e3; hn += 1; } }
            }
            let tk = g(r, "type");
            let ti = match by_type.iter().position(|(k, _)| k == tk) { Some(i) => i, None => { by_type.push((tk.clone(), [0; 4])); by_type.len() - 1 } };
            bump(&mut by_type[ti].1, cl, od);
            let ak = n0(g(r, "assignee_id")) as i64;
            let e = by_as.entry(ak).or_insert((or(g(r, "assignee_name"), json!("未派单")), [0; 4]));
            bump(&mut e.1, cl, od);
            if truthy(g(r, "helper_id")) {
                let hk = n0(g(r, "helper_id")) as i64;
                let e = by_h.entry(hk).or_insert((or(g(r, "helper_name"), json!(format!("#{}", hk))), [0; 4]));
                bump(&mut e.1, cl, od);
            }
        }
        let mut bt: Vec<&(V, [i64; 4])> = by_type.iter().collect(); bt.sort_by(|a, b| b.1[0].cmp(&a.1[0]));
        let mut ba: Vec<(&i64, &(V, [i64; 4]))> = by_as.iter().collect(); ba.sort_by(|a, b| b.1 .1[1].cmp(&a.1 .1[1]).then(b.1 .1[0].cmp(&a.1 .1[0])));
        let mut bh: Vec<(&i64, &(V, [i64; 4]))> = by_h.iter().collect(); bh.sort_by(|a, b| b.1 .1[0].cmp(&a.1 .1[0]));
        let len = all.len() as f64;
        let per = |k: &i64, v: &(V, [i64; 4])| json!({"id": k, "name": v.0, "n": v.1[0], "open": v.1[1], "closed": v.1[2], "overdue": v.1[3]});
        return o(json(json!({"total": all.len(), "open": all.len() as i64 - closed, "closed": closed, "overdue": overdue,
            "byStatus": {"pending": by_status[0], "assigned": by_status[1], "working": by_status[2], "review": by_status[3], "closed": by_status[4]},
            "closedRate": num(if len > 0.0 { (closed as f64 / len * 1000.0 + 0.5).floor() / 10.0 } else { 0.0 }),
            "avgCloseHours": num(if hn > 0 { (hsum / hn as f64 * 10.0 + 0.5).floor() / 10.0 } else { 0.0 }),
            "byType": bt.iter().map(|v| json!({"type": v.0, "n": v.1[0], "open": v.1[1], "closed": v.1[2], "overdue": v.1[3]})).collect::<Vec<V>>(),
            "byAssignee": ba.iter().map(|(k, v)| per(k, v)).collect::<Vec<V>>(),
            "byHelper": bh.iter().map(|(k, v)| per(k, v)).collect::<Vec<V>>()})));
    }

    if p == "/issues" && m == "GET" {
        if cx.req.q("scope").as_deref() != Some("mine") { return Ok(None); }
        let rows = db.all("SELECT i.id,i.project_id,i.type,i.descr,i.part,i.qty,i.status,i.due_at,i.updated_at,
        p.name project_name, c.name cname, u.name assignee_name
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users u ON u.id=i.assignee_id
      WHERE i.assignee_id=? AND i.status<>'closed' ORDER BY i.due_at IS NULL, i.due_at, i.id DESC", &p![mid])?;
        return o(json(json!({"rows": rows})));
    }

    let mm = match rmatch(r"^/issues/(\d+)(/[a-z]+)?$", &p) { Some(x) => x, None => return Ok(None) };
    let id = cap_n(&mm, 1); let act = mm.get(2).cloned().unwrap_or_default();
    let i = db.one("SELECT * FROM issues WHERE id=?", &p![id])?;
    if !truthy(&i) { return o(bad("问题单不存在", 404)); }
    let pr = load_project(db, &me, g(&i, "project_id"))?;
    if !truthy(&pr) { return o(bad("问题单不存在，或你没有权限查看", 404)); }
    let name_of = |uid: &V| -> R<V> { if truthy(uid) { Ok(or(g(&db.one("SELECT name FROM users WHERE id=?", &p![uid])?, "name"), V::Null)) } else { Ok(V::Null) } };

    if act.is_empty() && m == "GET" {
        let u = name_of(g(&i, "assignee_id"))?;
        let cb = or(g(&db.one("SELECT name FROM users WHERE id=?", &p![g(&i, "created_by")])?, "name"), V::Null);
        let hb = name_of(g(&i, "helper_id"))?;
        let aps = if truthy(g(&i, "assignee_id")) { or(g(&db.one("SELECT position FROM employees WHERE user_id=? LIMIT 1", &p![g(&i, "assignee_id")])?, "position"), V::Null) } else { V::Null };
        let logs = db.all("SELECT * FROM issue_logs WHERE issue_id=? ORDER BY id", &p![id])?;
        return o(json(json!({"issue": merge(&i, json!({"assignee_name": u, "assignee_position": aps, "created_name": cb, "helper_name": hb, "project_name": g(&pr, "name"), "cname": g(&pr, "cname")})), "logs": logs})));
    }

    let b = cx.body();
    let note = |k: &str, len: i64| jslice(s0(g(&b, k)).trim(), 0, Some(len));
    let now = now_cn();
    let ist = g(&i, "status").clone(); let ists = s(&ist);
    let can_handle = seq(g(&i, "assignee_id"), &mid) || can(&me, "issue.handle");
    let wrong = |need: &str| bad400(&format!("当前状态是「{}」，只有「{}」状态才能执行此操作", status_cn(&ist), status_cn(&json!(need))));
    let (pid, pname, ity, idescr) = (g(&pr, "id").clone(), s(g(&pr, "name")), s(g(&i, "type")), s(g(&i, "descr")));
    let ia = g(&i, "assignee_id").clone();

    if act == "/assign" && m == "POST" {
        if !can(&me, "issue.assign") { return o(bad("当前角色没有「派单 / 转派」权限", 403)); }
        if ists == "closed" { return o(bad400("问题单已关闭，请先重开再转派")); }
        let aid = nn(n(g(&b, "assignee_id")));
        let u = db.one(EMP_USER, &p![aid])?;
        if !truthy(&u) { return o(bad400("责任人不存在或已停用")); }
        let transfer = truthy(&ia) && !seq(&ia, &aid);
        let mut parts: Vec<String> = vec![];
        if transfer { let old = name_of(&ia)?; parts.push(format!("由 {} 转派", if truthy(&old) { s(&old) } else { "原责任人".into() })); }
        if !note("note", 500).is_empty() { parts.push(note("note", 500)); }
        let text = sn(&parts.join("；"));
        db.run("UPDATE issues SET assignee_id=?, status='assigned', updated_at=? WHERE id=?", &p![aid, now, id])?;
        log(db, &id, "assign", &me, &ists, "assigned", &text, &now)?;
        audit(db, &me, "issue", &id, "assign", &json!(status_cn(&ist)), &json!("待接单"), &text)?;
        let mut msgs = vec![json!({"to_id": aid, "kind": "issue_assign", "project_id": pid, "issue_id": id, "title": format!("{} · {}", pname, ity), "body": format!("{} 把问题派给你：{}", mn, idescr), "next_step": "接单",
            "event_key": format!("issue_assign:{}:{}:{}", s(&id), s(&aid), now)})];
        if transfer {
            msgs.push(json!({"to_id": ia, "kind": "issue_transfer_out", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已转派", pname, ity), "body": format!("问题已转派给 {}，你不再负责", s(g(&u, "name"))), "next_step": "知悉",
                "event_key": format!("issue_transfer_out:{}:{}:{}", s(&id), s(&aid), now)}));
        }
        if has(&b, "helper_id") {
            let hid = n0(g(&b, "helper_id"));
            if hid != 0.0 && !truthy(&db.one(EMP_USER, &p![num(hid)])?) { return o(bad400("协同人不存在或已停用")); }
            db.run("UPDATE issues SET helper_id=?, updated_at=? WHERE id=?", &p![if hid == 0.0 { V::Null } else { num(hid) }, now, id])?;
            if hid != 0.0 && hid != n(&aid) {
                msgs.push(json!({"to_id": num(hid), "kind": "issue_helper", "project_id": pid, "issue_id": id, "title": format!("协同处理：{} · {}", pname, ity), "body": format!("{} 请你协同处理：{}", mn, idescr), "next_step": "协同处理",
                    "event_key": format!("issue_helper:{}:{}:{}", s(&id), fstr(hid), now)}));
            }
        }
        fire(db, Some(ev(&id, &pr, if transfer { "issue_transfer" } else { "issue_assign" }, &now, json!({
            "summary": format!("派单：{}{}", ity, if truthy(&text) { format!("（{}）", s(&text)) } else { String::new() }), "to_val": g(&u, "name"), "next_step": "接单", "assignee_id": aid}))), &msgs);
        return o(json(json!({"ok": true, "status": "assigned", "assignee_id": aid})));
    }

    if act == "/accept" && m == "POST" {
        if !can_handle { return o(bad("只有当前责任人或有「接单 / 处理」权限的人才能接单", 403)); }
        if ists != "assigned" { return o(wrong("assigned")); }
        db.run("UPDATE issues SET status='working', updated_at=? WHERE id=?", &p![now, id])?;
        log(db, &id, "accept", &me, "assigned", "working", &V::Null, &now)?;
        audit_s(db, &me, "issue", &id, "accept", "待接单", "处理中", "")?;
        fire(db, Some(ev(&id, &pr, "issue_accept", &now, json!({"summary": format!("接单处理：{}", ity), "from_val": "待接单", "to_val": "处理中"}))), &[]);
        return o(json(json!({"ok": true, "status": "working"})));
    }

    if act == "/submit" && m == "POST" {
        if !can_handle { return o(bad("只有当前责任人或有「接单 / 处理」权限的人才能提交复核", 403)); }
        if ists != "working" { return o(wrong("working")); }
        let result = note("result", 500);
        let nr = if note("note", 500).is_empty() { result.clone() } else { note("note", 500) };
        db.run("UPDATE issues SET status='review', result=?, updated_at=? WHERE id=?", &p![if result.is_empty() { g(&i, "result").clone() } else { json!(result) }, now, id])?;
        log(db, &id, "submit", &me, "working", "review", &json!(nr), &now)?;
        audit_s(db, &me, "issue", &id, "submit", "处理中", "待复核", &nr)?;
        if let Ok(rv) = users_by_role(db, &["butler"]) {
            for u in rv {
                if !seq(g(&u, "id"), &mid) {
                    notify(db, &json!({"to_id": g(&u, "id"), "kind": "issue_review", "project_id": pid, "issue_id": id, "title": format!("待复核：{} · {}", pname, ity), "body": format!("{} 提交回执：{}", mn, nr), "next_step": "复核",
                        "event_key": format!("issue_submit_review:{}:{}:{}", s(&id), s(g(&u, "id")), now)}));
                }
            }
        }
        return o(json(json!({"ok": true, "status": "review"})));
    }

    if act == "/review" && m == "POST" {
        if !can(&me, "issue.review") { return o(bad("当前角色没有「复核」权限", 403)); }
        if ists != "review" { return o(wrong("review")); }
        let pv = g(&b, "pass");
        let pass = pv == &json!(true) || (pv.is_number() && n(pv) == 1.0) || pv.as_str() == Some("true");
        let nt = note("note", 500);
        if pass {
            db.run("UPDATE issues SET status='closed', result=?, closed_by=?, closed_at=?, updated_at=? WHERE id=?", &p![or(g(&i, "result"), json!(nt)), mid, now, now, id])?;
            log(db, &id, "review_pass", &me, "review", "closed", &json!(nt), &now)?;
            audit_s(db, &me, "issue", &id, "review_pass", "待复核", "已关闭", &nt)?;
            let mut msgs = vec![];
            if truthy(g(&i, "created_by")) { msgs.push(json!({"to_id": g(&i, "created_by"), "kind": "issue_close", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已关闭", pname, ity), "body": "复核通过，问题已关闭", "next_step": "知悉", "event_key": format!("issue_close:{}:{}", s(&id), now)})); }
            fire(db, Some(ev(&id, &pr, "issue_close", &now, json!({"summary": format!("复核通过并关闭：{}", ity), "from_val": "待复核", "to_val": "已关闭"}))), &msgs);
            return o(json(json!({"ok": true, "status": "closed"})));
        }
        if nt.is_empty() { return o(bad400("退回请写明原因")); }
        db.run("UPDATE issues SET status='working', updated_at=? WHERE id=?", &p![now, id])?;
        log(db, &id, "review_return", &me, "review", "working", &json!(nt), &now)?;
        audit_s(db, &me, "issue", &id, "review_return", "待复核", "处理中", &nt)?;
        let mut msgs = vec![];
        if truthy(&ia) { msgs.push(json!({"to_id": ia, "kind": "issue_return", "project_id": pid, "issue_id": id, "title": format!("{} · {} 复核退回", pname, ity), "body": format!("退回原因：{}", nt), "next_step": "处理", "event_key": format!("issue_return:{}:{}", s(&id), now)})); }
        fire(db, Some(ev(&id, &pr, "issue_return", &now, json!({"risk": 1, "summary": format!("复核退回：{}（{}）", ity, nt), "from_val": "待复核", "to_val": "处理中"}))), &msgs);
        return o(json(json!({"ok": true, "status": "working"})));
    }

    if act == "/close" && m == "POST" {
        if !can(&me, "issue.close") { return o(bad("当前角色没有「关闭问题单」权限", 403)); }
        if ists == "closed" { return o(bad400("问题单已经是关闭状态")); }
        let result = note("result", 500);
        if result.is_empty() { return o(bad400("关闭问题单必须填写处理结果")); }
        db.run("UPDATE issues SET status='closed', result=?, closed_by=?, closed_at=?, updated_at=? WHERE id=?", &p![result, mid, now, now, id])?;
        log(db, &id, "close", &me, &ists, "closed", &json!(result), &now)?;
        audit_s(db, &me, "issue", &id, "close", status_cn(&ist), "已关闭", &result)?;
        let mut msgs = vec![];
        if truthy(g(&i, "created_by")) { msgs.push(json!({"to_id": g(&i, "created_by"), "kind": "issue_close", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已关闭", pname, ity), "body": format!("处理结果：{}", result), "next_step": "知悉", "event_key": format!("issue_close:{}:{}", s(&id), now)})); }
        fire(db, Some(ev(&id, &pr, "issue_close", &now, json!({"summary": format!("关闭问题：{}（{}）", ity, result), "from_val": status_cn(&ist), "to_val": "已关闭"}))), &msgs);
        return o(json(json!({"ok": true, "status": "closed"})));
    }

    if act == "/follow" && m == "POST" {
        if !can(&me, "project.edit") && !can(&me, "project.close") { return o(bad("当前角色没有安排遗留问题的权限", 403)); }
        if ists == "closed" { return o(bad400("已关闭的问题无需安排后续，如需跟进请重开")); }
        let oid = n0(g(&b, "follow_owner_id"));
        if oid != 0.0 && !truthy(&db.one("SELECT 1 x FROM employees WHERE user_id=? AND status='active'", &p![num(oid)])?) { return o(bad400("后续负责人须为在职员工")); }
        let due = jslice(&s0(g(&b, "follow_due_at")), 0, Some(10));
        let os = if oid == 0.0 { String::new() } else { fstr(oid) };
        db.run("UPDATE issues SET follow_owner_id=?, follow_due_at=?, follow_note=?, updated_at=? WHERE id=?", &p![if oid == 0.0 { V::Null } else { num(oid) }, sn(&due), sn(&jslice(&s0(g(&b, "follow_note")), 0, Some(200))), now, id])?;
        log(db, &id, "follow", &me, &ists, &ists, &json!(format!("安排后续：{} / {}", os, due)), &now)?;
        audit_s(db, &me, "issue", &id, "follow", "", &format!("{} {}", os, due), &s0(g(&b, "follow_note")))?;
        return o(json(json!({"ok": true})));
    }

    if act == "/reopen" && m == "POST" {
        if !can(&me, "issue.close") { return o(bad("当前角色没有「重开问题单」权限", 403)); }
        if ists != "closed" { return o(wrong("closed")); }
        let reason = note("reason", 200);
        if reason.is_empty() { return o(bad400("重开必须填写原因")); }
        db.run("UPDATE issues SET status='working', closed_by=NULL, closed_at=NULL, updated_at=? WHERE id=?", &p![now, id])?;
        log(db, &id, "reopen", &me, "closed", "working", &json!(reason), &now)?;
        audit_s(db, &me, "issue", &id, "reopen", "已关闭", "处理中", &reason)?;
        let mut msgs = vec![];
        if truthy(&ia) { msgs.push(json!({"to_id": ia, "kind": "issue_reopen", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已重开", pname, ity), "body": format!("重开原因：{}", reason), "next_step": "处理", "event_key": format!("issue_reopen:{}:{}", s(&id), now)})); }
        fire(db, Some(ev(&id, &pr, "issue_reopen", &now, json!({"risk": 1, "summary": format!("重开问题：{}（{}）", ity, reason), "from_val": "已关闭", "to_val": "处理中"}))), &msgs);
        return o(json(json!({"ok": true, "status": "working"})));
    }
    Ok(None)
}
