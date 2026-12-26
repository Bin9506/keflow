//! Port of node-ref/src/tasks.js (task centre + auto-task rules).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::messaging::notify;
use crate::p;
use crate::rt::*;

const STATUS: [&str; 6] = ["pending", "accepted", "doing", "confirm", "done", "cancelled"];
const OPEN: [&str; 4] = ["pending", "accepted", "doing", "confirm"];
const PRIORITY: [&str; 3] = ["low", "normal", "high"];
/// str(v, n) = String(v ?? "").trim().slice(0, n)
pub(crate) fn str_(v: &V, len: i64) -> String { if v.is_null() { String::new() } else { jslice(s(v).trim(), 0, Some(len)) } }
/// idOf(v): positive integer or null
pub(crate) fn id_of(v: &V) -> V { let f = n(v); if f.is_finite() && f.fract() == 0.0 && f > 0.0 { num(f) } else { V::Null } }
fn id_of_q(v: Option<String>) -> V { match v { Some(x) => id_of(&json!(x)), None => V::Null } }
fn day_of(v: &V) -> V { let x = str_(v, 10); if rtest(r"^\d{4}-\d{2}-\d{2}$", &x) { json!(x) } else { V::Null } }
fn collab_of(t: &V) -> Vec<V> {
    let txt = if truthy(g(t, "collaborators")) { s(g(t, "collaborators")) } else { "[]".into() };
    match jparse(&txt) { Ok(V::Array(a)) => a.iter().map(n).filter(|f| !f.is_nan() && *f != 0.0).map(num).collect(), _ => vec![] }
}
fn is_member(t: &V, uid: &V) -> bool { n(g(t, "owner_id")) == n(uid) || collab_of(t).iter().any(|x| n(x) == n(uid)) }
fn publ(t: &V, today: &str) -> V {
    let due = g(t, "due_at");
    let overdue = OPEN.contains(&st(g(t, "status"))) && g(t, "status").is_string() && truthy(due) && jslice(&s(due), 0, Some(10)).as_str() < today;
    merge(t, json!({"collaborators": collab_of(t), "overdue": overdue}))
}
fn next_code(db: &Db, now: &str) -> R<String> {
    let yyyymm = jslice(now, 0, Some(7)).replacen('-', "", 1);
    let mx = db.one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM tasks WHERE code LIKE ?", &p![format!("RW{}%", yyyymm)])?;
    Ok(format!("RW{}{}", yyyymm, pad_start(&fstr(n0(&or(g(&mx, "n"), json!(0))) + 1.0), 3, '0')))
}
/// addDays(d, n)
fn add_days(d: &str, nd: f64) -> R<String> {
    let base = chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| "Invalid time value".to_string())?.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis();
    Ok(iso(base + (nd * 86400e3) as i64)[..10].to_string())
}

/// spawnAutoTasks(db, event, payload, now) -> { created, id }
pub fn spawn_auto_tasks(db: &Db, event: &str, payload: &V, now: &str) -> R<V> {
    let ev = jslice(event.trim(), 0, Some(40));
    if ev.is_empty() { return Ok(json!({"created": false, "id": 0})); }
    let (cid, pid, foid) = (id_of(g(payload, "customer_id")), id_of(g(payload, "project_id")), id_of(g(payload, "factory_order_id")));
    let (owner_id, created_by) = (id_of(g(payload, "owner_id")), id_of(g(payload, "created_by")));
    let mut rule = db.one("SELECT title,due_days,enabled FROM task_rules WHERE event=?", &p![ev])?;
    if !truthy(&rule) { rule = json!({"enabled": 1, "due_days": 3}); }
    let en = n(g(&rule, "enabled"));
    if en == 0.0 || en.is_nan() { return Ok(json!({"created": false, "id": 0})); }
    let z = |v: &V| -> String { if truthy(v) { s(v) } else { "0".into() } };
    let key = format!("{}:{}:{}:{}", ev, z(&cid), z(&pid), z(&foid));
    let now_str = if now.is_empty() { now_cn() } else { now.to_string() };
    let due = add_days(&jslice(&now_str, 0, Some(10)), n0(g(&rule, "due_days")).max(0.0))?;
    let mut title = str_(g(payload, "title"), 100);
    if title.is_empty() { title = str_(g(&rule, "title"), 100); }
    if title.is_empty() { title = ev.clone(); }
    let note = str_(g(payload, "note"), 500);
    let mut id = V::Null;
    for _ in 0..5 {
        let code = next_code(db, &now_str)?;
        db.run("INSERT OR IGNORE INTO tasks(code,type,customer_id,project_id,factory_order_id,created_by,owner_id,collaborators,priority,title,note,status,event_key,due_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            &p![code, ev, cid, pid, foid, created_by, owner_id, "[]", "normal", title, sn(&note), "pending", key, due, now_str, now_str])?;
        let row = db.one("SELECT id,code FROM tasks WHERE event_key=?", &p![key])?;
        if !truthy(&row) { continue; }
        if g(&row, "code").as_str() != Some(code.as_str()) { return Ok(json!({"created": false, "id": num(n(g(&row, "id")))})); }
        id = num(n(g(&row, "id")));
        break;
    }
    if !truthy(&id) { return Ok(json!({"created": false, "id": 0})); }
    if truthy(&owner_id) && !eq(&created_by, &owner_id) {
        let body = str_(g(payload, "note"), 200);
        notify(db, &json!({"to_id": owner_id, "kind": "task", "project_id": pid, "title": format!("新任务：{}", title),
            "body": if body.is_empty() { "系统按规则自动生成，请及时处理".to_string() } else { body }, "next_step": "接收并处理", "event_key": format!("task_spawn:{}", s(&id))}));
    }
    Ok(json!({"created": true, "id": id}))
}

const SELECT: &str = "SELECT t.*, c.name customer_name, u.name owner_name, cu.name creator_name
    FROM tasks t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.owner_id LEFT JOIN users cu ON cu.id=t.created_by";

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let me_id = g(&me, "id").clone();
    let can_all = can(&me, "project.view_all") || can(&me, "issue.view_all");
    let can_assign = can(&me, "project.assign") || can(&me, "cust.assign");
    let can_confirm = |t: &V| n(g(t, "created_by")) == n(&me_id) && !me_id.is_null() || can_assign || can_all;
    let can_rules = can(&me, "settings.manage") || can(&me, "role.manage");
    let load = |id: &V| db.one(&format!("{} WHERE t.id=?", SELECT), &p![id]);
    let log = |id: &V, action: &str, note: &V| -> R<()> { db.run("INSERT INTO task_logs(task_id,at,user_id,action,note) VALUES(?,?,?,?,?)", &p![id, now_cn(), me_id, action, sn(&str_(note, 500))])?; Ok(()) };
    let msg = |t: &V, to_id: &V, title: String, text: String, key: String, next: &str| {
        if truthy(to_id) && n(to_id) != n(&me_id) {
            notify(db, &json!({"to_id": num(n(to_id)), "kind": "task", "project_id": g(t, "project_id"), "title": title, "body": text, "next_step": next, "event_key": key}));
        }
    };
    let me_name = s(g(&me, "name"));

    if p == "/tasks" && m == "GET" {
        let use_all = cx.req.q("scope").as_deref() == Some("all") && can_all;
        let mut wh: Vec<&str> = vec![]; let mut args: Vec<V> = vec![];
        if !use_all { wh.push("(t.owner_id=? OR EXISTS (SELECT 1 FROM json_each(t.collaborators) j WHERE j.value=?))"); args.push(me_id.clone()); args.push(me_id.clone()); }
        let stq = cx.req.q("status").map(|x| jslice(x.trim(), 0, Some(20))).unwrap_or_default();
        if !stq.is_empty() { if !STATUS.contains(&stq.as_str()) { return o(bad400("状态取值不对")); } wh.push("t.status=?"); args.push(json!(stq)); }
        let cid = id_of_q(cx.req.q("customer_id"));
        if truthy(&cid) { wh.push("t.customer_id=?"); args.push(cid); }
        let rows = db.all(&format!("{} {}
      ORDER BY CASE WHEN t.status IN ('done','cancelled') THEN 1 ELSE 0 END,
        CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
        CASE WHEN t.due_at IS NULL THEN 1 ELSE 0 END, t.due_at, t.id DESC
      LIMIT 500", SELECT, if wh.is_empty() { String::new() } else { format!("WHERE {}", wh.join(" AND ")) }), &args)?;
        let today = day_cn(0.0);
        return o(json(json!({"rows": rows.iter().map(|t| publ(t, &today)).collect::<Vec<V>>(), "scope": if use_all { "all" } else { "mine" }, "can_all": can_all, "today": today})));
    }

    if p == "/tasks" && m == "POST" {
        if !can(&me, "project.edit") && !can(&me, "cust.edit") { return o(bad("当前角色没有「新建任务」权限", 403)); }
        let b = cx.body();
        let title = str_(g(&b, "title"), 100);
        if title.is_empty() { return o(bad400("请填写任务标题")); }
        let (cid, pid, foid) = (id_of(g(&b, "customer_id")), id_of(g(&b, "project_id")), id_of(g(&b, "factory_order_id")));
        if truthy(&cid) { if !truthy(&db.one("SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?) { return o(bad("客户不存在或已在回收站", 404)); } }
        if truthy(&pid) {
            let pr = db.one("SELECT id,customer_id FROM projects WHERE id=?", &p![pid])?;
            if !truthy(&pr) { return o(bad("关联项目不存在", 404)); }
            if truthy(&cid) && n(g(&pr, "customer_id")) != n(&cid) { return o(bad400("关联项目不属于该客户")); }
        }
        let bo = g(&b, "owner_id");
        let owner_id = if bo.is_null() || bo.as_str() == Some("") { me_id.clone() } else { id_of(bo) };
        if !truthy(&owner_id) { return o(bad400("负责人不存在")); }
        if !eq(&owner_id, &me_id) && !crate::projects::is_active_employee(db, &owner_id)? { return o(bad400("负责人须为在职员工")); }
        let mut collab: Vec<V> = vec![];
        for x in arr(g(&b, "collaborators")) { let v = id_of(x); if truthy(&v) && !eq(&v, &owner_id) && !collab.iter().any(|y| eq(y, &v)) { collab.push(v); } }
        let priority = match g(&b, "priority").as_str() { Some(x) if PRIORITY.contains(&x) => x.to_string(), _ => "normal".into() };
        let due = day_of(g(&b, "due_at"));
        let now = now_cn();
        let mut id = V::Null; let mut code = String::new();
        for _ in 0..5 {
            code = next_code(db, &now)?;
            let ty = str_(g(&b, "type"), 30);
            match db.run("INSERT INTO tasks(code,type,customer_id,project_id,factory_order_id,created_by,owner_id,collaborators,priority,title,note,status,due_at,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                &p![code, if ty.is_empty() { "manual".to_string() } else { ty }, cid, pid, foid, me_id, owner_id, stringify(&json!(collab)), priority, title, sn(&str_(g(&b, "note"), 500)), "pending", due, now, now]) {
                Ok(r) => { id = rid(&r); break; }
                Err(e) => { if !e.contains("UNIQUE") { return Err(e); } }
            }
        }
        if !truthy(&id) { return o(bad("任务编号生成失败，请重试", 500)); }
        log(&id, "create", g(&b, "note"))?;
        audit_s(db, &me, "task", &id, "create", "", "pending", &title)?;
        if !eq(&owner_id, &me_id) { msg(&json!({"id": id, "project_id": pid}), &owner_id, format!("新任务：{}", title), format!("{} 把任务指派给你", me_name), format!("task:{}:assign", s(&id)), "接收并处理"); }
        return o(json(json!({"ok": true, "id": id, "code": code, "status": "pending"})));
    }

    if let (Some(mm), true) = (rmatch(r"^/tasks/(\d+)/(accept|start|complete|cancel)$", &p), m == "POST") {
        let t = load(&cap_n(&mm, 1))?;
        if !truthy(&t) { return o(bad("任务不存在", 404)); }
        let act = mm[2].as_str(); let mine = is_member(&t, &me_id); let creator = n(g(&t, "created_by")) == n(&me_id) && !me_id.is_null();
        let b = cx.body();
        let note = str_(g(&b, "note"), 500);
        let hint = "只有负责人、协同人、创建人或 有派单权限的人可以操作";
        let ts = s(g(&t, "status")); let tst = ts.as_str();
        let to: &str;
        if act == "accept" || act == "start" {
            if !(mine || can_assign) { return o(bad(hint, 403)); }
            let need = if act == "accept" { "pending" } else { "accepted" };
            if tst != need { return o(bad400(&format!("当前状态「{}」不能{}", ts, if act == "accept" { "接单" } else { "开始" }))); }
            to = if act == "accept" { "accepted" } else { "doing" };
        } else if act == "complete" {
            if tst == "doing" { if !(mine || can_assign) { return o(bad(hint, 403)); } to = "confirm"; }
            else if tst == "confirm" { if !can_confirm(&t) { return o(bad(hint, 403)); } to = "done"; }
            else { return o(bad400(&format!("当前状态「{}」不能完成", ts))); }
        } else {
            if tst == "done" || tst == "cancelled" { return o(bad400("任务已结束，不能再取消")); }
            if !(mine || creator || can_assign) { return o(bad(hint, 403)); }
            to = "cancelled";
        }
        let now = now_cn();
        let tid = g(&t, "id").clone();
        db.run("UPDATE tasks SET status=?,done_at=?,updated_at=? WHERE id=?", &p![to, if to == "done" { json!(now) } else { g(&t, "done_at").clone() }, now, tid])?;
        log(&tid, act, &json!(note))?;
        audit(db, &me, "task", &tid, act, g(&t, "status"), &json!(to), &if note.is_empty() { g(&t, "title").clone() } else { json!(note) })?;
        let tt = s(g(&t, "title"));
        let full = if truthy(g(&t, "customer_name")) { format!("{} · {}", s(g(&t, "customer_name")), tt) } else { tt.clone() };
        let tail = if note.is_empty() { String::new() } else { format!("：{}", note) };
        if to == "confirm" { msg(&t, g(&t, "created_by"), format!("任务待确认：{}", tt), format!("{} 已完成「{}」，请确认", me_name, full), format!("task:{}:confirm:{}", s(&tid), s(&me_id)), "确认完成"); }
        else if to == "done" { msg(&t, g(&t, "owner_id"), format!("任务已完成：{}", tt), format!("{} 已确认「{}」完成{}", me_name, full, tail), format!("task:{}:done", s(&tid)), "知悉"); }
        else if to == "cancelled" { msg(&t, g(&t, "owner_id"), format!("任务已取消：{}", tt), format!("{} 取消了任务{}", me_name, tail), format!("task:{}:cancel", s(&tid)), "知悉"); }
        return o(json(json!({"ok": true, "id": tid, "status": to})));
    }

    if let (Some(mm), true) = (rmatch(r"^/tasks/(\d+)/transfer$", &p), m == "POST") {
        let t = load(&cap_n(&mm, 1))?;
        if !truthy(&t) { return o(bad("任务不存在", 404)); }
        let tst = s(g(&t, "status"));
        if tst == "done" || tst == "cancelled" { return o(bad400("已结束的任务不能转交")); }
        if !is_member(&t, &me_id) && !can_assign { return o(bad("只有负责人、协同人或 有派单权限的人可以转交", 403)); }
        let b = cx.body();
        let to = id_of(g(&b, "owner_id")); let note = str_(g(&b, "note"), 500);
        if !truthy(&to) { return o(bad400("请选择新负责人")); }
        if note.is_empty() { return o(bad400("请填写转交说明")); }
        if n(&to) == n(g(&t, "owner_id")) { return o(bad400("新负责人与当前负责人相同")); }
        if !crate::projects::is_active_employee(db, &to)? { return o(bad400("新负责人须为在职员工")); }
        let nu = db.one("SELECT name FROM users WHERE id=?", &p![to])?;
        let collab = stringify(&json!(collab_of(&t).into_iter().filter(|x| n(x) != n(&to)).collect::<Vec<V>>()));
        let tid = g(&t, "id").clone();
        db.run("UPDATE tasks SET owner_id=?,collaborators=?,status='pending',updated_at=? WHERE id=?", &p![to, collab, now_cn(), tid])?;
        log(&tid, "transfer", &json!(format!("转交给 {}：{}", s(&or(g(&nu, "name"), to.clone())), note)))?;
        audit(db, &me, "task", &tid, "transfer", g(&t, "owner_id"), &to, &json!(note))?;
        msg(&t, &to, format!("任务转交给你：{}", s(g(&t, "title"))), format!("{} 把任务转交给你：{}", me_name, note), format!("task:{}:transfer:{}", s(&tid), s(&to)), "接收并处理");
        return o(json(json!({"ok": true, "id": tid, "status": "pending", "owner_id": to})));
    }

    if p == "/task-rules" && m == "GET" {
        return o(json(json!({"rows": db.all("SELECT * FROM task_rules ORDER BY id", &[])?, "can_manage": can_rules})));
    }
    if let (Some(mm), true) = (rmatch(r"^/task-rules/(\d+)$", &p), m == "PATCH") {
        if !can_rules { return o(bad("当前角色没有「规则管理」权限", 403)); }
        let r = db.one("SELECT * FROM task_rules WHERE id=?", &p![cap_n(&mm, 1)])?;
        if !truthy(&r) { return o(bad("规则不存在", 404)); }
        let b = cx.body();
        let mut sets: Vec<&str> = vec![]; let mut args: Vec<V> = vec![]; let mut changed: Vec<String> = vec![];
        if has(&b, "enabled") {
            let v = if truthy(g(&b, "enabled")) { 1.0 } else { 0.0 };
            if v != n(g(&r, "enabled")) { sets.push("enabled=?"); args.push(num(v)); changed.push(format!("启用 {}→{}", s(g(&r, "enabled")), fstr(v))); }
        }
        if has(&b, "due_days") {
            let v = n(g(&b, "due_days")).trunc();
            if !v.is_finite() || v < 0.0 || v > 365.0 { return o(bad400("天数须为 0~365 的整数")); }
            if v != n(g(&r, "due_days")) { sets.push("due_days=?"); args.push(num(v)); changed.push(format!("天数 {}→{}", s(g(&r, "due_days")), fstr(v))); }
        }
        if has(&b, "title") {
            let v = str_(g(&b, "title"), 100);
            if v.is_empty() { return o(bad400("规则标题不能为空")); }
            if g(&r, "title").as_str() != Some(v.as_str()) { sets.push("title=?"); args.push(json!(v)); changed.push(format!("标题 {}→{}", s(g(&r, "title")), v)); }
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        args.push(g(&r, "id").clone());
        db.run(&format!("UPDATE task_rules SET {} WHERE id=?", sets.join(",")), &args)?;
        audit(db, &me, "task_rule", g(&r, "id"), "update", g(&r, "event"), &json!(""), &json!(changed.join("；")))?;
        return o(json(json!({"ok": true, "rule": db.one("SELECT * FROM task_rules WHERE id=?", &p![g(&r, "id")])?})));
    }
    Ok(None)
}
