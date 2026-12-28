//! Port of node-ref/src/design.js (measure visits, design tasks, design versions).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

const VISIT_STATUS: [&str; 3] = ["planned", "done", "cancelled"];
const TASK_STATUS: [&str; 7] = ["todo", "accepted", "in_progress", "revision", "confirm_pending", "confirmed", "done"];
fn see_all(me: &V) -> bool { can(me, "project.view_all") || can(me, "cust.view_all") }
fn can_edit(me: &V) -> bool { can(me, "cust.edit") || can(me, "project.create") }
fn scope_frag(a: &str, who: &str, own: &str) -> String {
    format!("({a}.{who}=? OR {a}.created_by=? OR {own} OR p.owner_id=? OR p.assignee_id=? OR p.created_by=?
  OR EXISTS(SELECT 1 FROM issues i WHERE i.project_id={a}.project_id AND (i.assignee_id=? OR i.helper_id=? OR i.created_by=?))
  OR EXISTS(SELECT 1 FROM project_handovers h WHERE h.project_id={a}.project_id AND h.to_user_id=?))")
}
fn scope_args(me: &V) -> (String, Vec<V>) {
    let (sql, args) = scope_sql_for(me, "c.owner_id");
    let id = g(me, "id").clone();
    let mut v = vec![id.clone(), id.clone()]; v.extend(args); for _ in 0..7 { v.push(id.clone()); }
    (sql, v)
}
fn is_me(v: &V, me: &V) -> bool { v.is_number() && eq(v, g(me, "id")) }
/// String(x || "").trim().slice(0, n) || null
fn tsn(v: &V, max: i64) -> V { sn(&jslice(s0(v).trim(), 0, Some(max))) }
fn load(db: &Db, me: &V, table: &str, who: &str, id: &V) -> R<V> {
    let t = db.one(&format!("SELECT t.*, c.owner_id cowner, p.owner_id powner, p.assignee_id passignee, p.created_by pcreated
    FROM {} t JOIN customers c ON c.id=t.customer_id LEFT JOIN projects p ON p.id=t.project_id
    WHERE t.id=?", table), &p![id])?;
    if !truthy(&t) { return Ok(V::Null); }
    if see_all(me) { return Ok(t); }
    let ids = scope_user_ids(me).unwrap_or_else(|| vec![g(me, "id").clone()]);
    let co = n(g(&t, "cowner"));
    let own = is_me(g(&t, who), me) || is_me(g(&t, "created_by"), me) || ids.iter().any(|x| x.is_number() && n(x) == co)
        || is_me(g(&t, "powner"), me) || is_me(g(&t, "passignee"), me) || is_me(g(&t, "pcreated"), me);
    if own { return Ok(t); }
    let pid = g(&t, "project_id"); let mid = g(me, "id");
    if truthy(pid) && (truthy(&db.one("SELECT 1 x FROM issues WHERE project_id=? AND (assignee_id=? OR helper_id=? OR created_by=?) LIMIT 1", &p![pid, mid, mid, mid])?)
        || truthy(&db.one("SELECT 1 x FROM project_handovers WHERE project_id=? AND to_user_id=? LIMIT 1", &p![pid, mid])?)) { return Ok(t); }
    Ok(V::Null)
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    if !p.starts_with("/measure-visits") && !p.starts_with("/design-tasks") { return Ok(None); }
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let qn = |k: &str| n0(&json!(cx.req.q(k).unwrap_or_default()));
    let note_v = |b: &V| or(g(b, "note"), json!(""));

    if p == "/measure-visits" && m == "GET" {
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        if !see_all(&me) { let (own, a) = scope_args(&me); wh.push(scope_frag("v", "measurer_id", &own)); args.extend(a); }
        let (cid, pid) = (qn("customer_id"), qn("project_id"));
        let stv = cx.req.q("status").unwrap_or_default().trim().to_string();
        if cid != 0.0 { wh.push("v.customer_id=?".into()); args.push(num(cid)); }
        if pid != 0.0 { wh.push("v.project_id=?".into()); args.push(num(pid)); }
        if !stv.is_empty() { if !VISIT_STATUS.contains(&stv.as_str()) { return o(bad400("量房状态不合法")); } wh.push("v.status=?".into()); args.push(json!(stv)); }
        let rows = db.all(&format!("SELECT v.*, c.name customer_name, u.name measurer_name, p.name project_name
      FROM measure_visits v JOIN customers c ON c.id=v.customer_id
      LEFT JOIN users u ON u.id=v.measurer_id LEFT JOIN projects p ON p.id=v.project_id
      WHERE {} ORDER BY v.visit_at DESC, v.id DESC LIMIT 500", wh.join(" AND ")), &args)?;
        return o(json(json!({"rows": rows})));
    }

    if (p == "/measure-visits" || p == "/design-tasks") && m == "POST" {
        let visit = p == "/measure-visits";
        if !can_edit(&me) { return o(bad(if visit { "当前角色没有预约量房的权限" } else { "当前角色没有创建设计任务的权限" }, 403)); }
        let b = cx.body();
        let cid = n0(g(&b, "customer_id"));
        let c = db.one("SELECT id,name FROM customers WHERE id=? AND deleted_at IS NULL", &p![num(cid)])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let pid = n0(g(&b, "project_id"));
        if pid != 0.0 {
            let pr = db.one("SELECT id,customer_id FROM projects WHERE id=?", &p![num(pid)])?;
            if !truthy(&pr) { return o(bad("项目不存在", 404)); }
            if !(g(&pr, "customer_id").is_number() && n(g(&pr, "customer_id")) == cid) { return o(bad400("项目不属于该客户")); }
        }
        let pidv = if pid == 0.0 { V::Null } else { num(pid) };
        let now = now_cn();
        if visit {
            let status = if truthy(g(&b, "status")) { s(g(&b, "status")) } else { "planned".to_string() };
            if !VISIT_STATUS.contains(&status.as_str()) { return o(bad400("量房状态不合法")); }
            let ms = n0(g(&b, "measurer_id"));
            if ms != 0.0 && !is_active_employee(db, &num(ms))? { return o(bad400("量房人员不存在或已离职")); }
            let r = db.run("INSERT INTO measure_visits(customer_id,project_id,visit_at,address,measurer_id,contact,note,status,done_at,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)", &p![num(cid), pidv, tsn(g(&b, "visit_at"), 20), tsn(g(&b, "address"), 200), if ms == 0.0 { V::Null } else { num(ms) },
                tsn(g(&b, "contact"), 60), tsn(g(&b, "note"), 500), status, if status == "done" { json!(now) } else { V::Null }, mid, now])?;
            let id = rid(&r);
            audit(db, &me, "measure_visit", &id, "create", &json!(""), &json!(status), &note_v(&b))?;
            // Node oddity: the auto-task block references an undeclared `one`, throws inside try/catch → no task is ever created here.
            return o(json(json!({"ok": true, "id": id})));
        }
        let did = n0(g(&b, "designer_id"));
        if did == 0.0 { return o(bad400("请选择设计师")); }
        if !is_active_employee(db, &num(did))? { return o(bad400("设计师必须是在职员工")); }
        let title = jslice(s0(g(&b, "title")).trim(), 0, Some(100));
        if title.is_empty() { return o(bad400("请填写任务标题")); }
        let prefix = format!("SJ{}", jslice(&now, 0, Some(7)).replacen('-', "", 1));
        let last = db.one("SELECT code FROM design_tasks WHERE code LIKE ? ORDER BY length(code) DESC, code DESC LIMIT 1", &p![format!("{}%", prefix)])?;
        let mut seq = 1.0;
        if truthy(g(&last, "code")) { let k = n(&json!(jslice(&s(g(&last, "code")), jlen(&prefix) as i64, None))); if k > 0.0 { seq = k + 1.0; } }
        let code = format!("{}{}", prefix, pad_start(&fstr(seq), 3, '0'));
        let r = db.run("INSERT INTO design_tasks(code,customer_id,project_id,designer_id,title,status,due_at,accepted_at,finished_at,note,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", &p![code, num(cid), pidv, num(did), title, "todo", tsn(g(&b, "due_at"), 10), V::Null, V::Null, tsn(g(&b, "note"), 500), mid, now, now])?;
        let id = rid(&r);
        audit_s(db, &me, "design_task", &id, "create", "", "todo", &title)?;
        return o(json(json!({"ok": true, "id": id, "code": code})));
    }

    if let (Some(mm), true) = (rmatch(r"^/measure-visits/(\d+)$", &p), m == "PATCH") {
        let v = load(db, &me, "measure_visits", "measurer_id", &cap_n(&mm, 1))?;
        if !truthy(&v) { return o(bad("量房记录不存在，或你没有权限查看", 404)); }
        if !can_edit(&me) && !is_me(g(&v, "measurer_id"), &me) && !is_me(g(&v, "created_by"), &me) { return o(bad("没有修改量房记录的权限", 403)); }
        let b = cx.body();
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        if has(&b, "visit_at") { sets.push("visit_at=?".into()); args.push(tsn(g(&b, "visit_at"), 20)); }
        if has(&b, "address") { sets.push("address=?".into()); args.push(tsn(g(&b, "address"), 200)); }
        if has(&b, "measurer_id") {
            let ms = n0(g(&b, "measurer_id"));
            if ms != 0.0 && !is_active_employee(db, &num(ms))? { return o(bad400("量房人员不存在或已离职")); }
            sets.push("measurer_id=?".into()); args.push(if ms == 0.0 { V::Null } else { num(ms) });
        }
        if has(&b, "contact") { sets.push("contact=?".into()); args.push(tsn(g(&b, "contact"), 60)); }
        if has(&b, "note") { sets.push("note=?".into()); args.push(tsn(g(&b, "note"), 500)); }
        let old = g(&v, "status").clone();
        let mut new_status = old.clone();
        if has(&b, "status") {
            let stv = s(g(&b, "status"));
            if !VISIT_STATUS.contains(&stv.as_str()) { return o(bad400("量房状态不合法")); }
            sets.push("status=?".into()); args.push(json!(stv));
            sets.push("done_at=?".into()); args.push(if stv == "done" { or(g(&v, "done_at"), json!(now_cn())) } else { V::Null });
            new_status = json!(stv);
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        args.push(g(&v, "id").clone());
        db.run(&format!("UPDATE measure_visits SET {} WHERE id=?", sets.join(",")), &args)?;
        audit(db, &me, "measure_visit", g(&v, "id"), if new_status != old { "status" } else { "edit" }, &old, &new_status, &note_v(&b))?;
        return o(json(json!({"ok": true})));
    }

    if p == "/design-tasks" && m == "GET" {
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        if !see_all(&me) { let (own, a) = scope_args(&me); wh.push(scope_frag("t", "designer_id", &own)); args.extend(a); }
        let (cid, pid, did) = (qn("customer_id"), qn("project_id"), qn("designer_id"));
        let stv = cx.req.q("status").unwrap_or_default().trim().to_string();
        if cid != 0.0 { wh.push("t.customer_id=?".into()); args.push(num(cid)); }
        if pid != 0.0 { wh.push("t.project_id=?".into()); args.push(num(pid)); }
        if did != 0.0 { wh.push("t.designer_id=?".into()); args.push(num(did)); }
        if !stv.is_empty() { if !TASK_STATUS.contains(&stv.as_str()) { return o(bad400("任务状态不合法")); } wh.push("t.status=?".into()); args.push(json!(stv)); }
        let rows = db.all(&format!("SELECT t.*, c.name customer_name, p.name project_name, u.name designer_name, cu.name created_name,
        (SELECT COUNT(*) FROM design_versions dv WHERE dv.task_id=t.id) version_count
      FROM design_tasks t JOIN customers c ON c.id=t.customer_id
      LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN users u ON u.id=t.designer_id LEFT JOIN users cu ON cu.id=t.created_by
      WHERE {} ORDER BY t.id DESC LIMIT 500", wh.join(" AND ")), &args)?;
        return o(json(json!({"rows": rows})));
    }

    const NF: &str = "设计任务不存在，或你没有权限查看";
    if let Some(mm) = rmatch(r"^/design-tasks/(\d+)/versions$", &p) {
        if m == "GET" {
            let t = load(db, &me, "design_tasks", "designer_id", &cap_n(&mm, 1))?;
            if !truthy(&t) { return o(bad(NF, 404)); }
            let rows = db.all("SELECT dv.*, u.name creator_name FROM design_versions dv
      LEFT JOIN users u ON u.id=dv.created_by WHERE dv.task_id=? ORDER BY dv.version DESC, dv.id DESC", &p![g(&t, "id")])?;
            return o(json(json!({"rows": rows})));
        }
        if m == "POST" {
            let t = load(db, &me, "design_tasks", "designer_id", &cap_n(&mm, 1))?;
            if !truthy(&t) { return o(bad(NF, 404)); }
            if !is_me(g(&t, "designer_id"), &me) && !can(&me, "project.assign") && !can_edit(&me) { return o(bad("没有上传方案版本的权限", 403)); }
            let b = cx.body();
            let fk = s0(g(&b, "file_key")).trim().to_string();
            if fk.is_empty() { return o(bad400("请先上传方案文件")); }
            if jlen(&fk) > 200 { return o(bad400("文件标识过长")); }
            let last = db.one("SELECT MAX(version) v FROM design_versions WHERE task_id=?", &p![g(&t, "id")])?;
            let version = n0(g(&last, "v")) + 1.0;
            let r = db.run("INSERT INTO design_versions(task_id,version,file_key,note,created_by,created_at) VALUES(?,?,?,?,?,?)", &p![g(&t, "id"), num(version), fk, tsn(g(&b, "note"), 500), mid, now_cn()])?;
            audit(db, &me, "design_task", g(&t, "id"), "version", &json!(""), &json!(format!("V{}", fstr(version))), &note_v(&b))?;
            return o(json(json!({"ok": true, "id": rid(&r), "version": num(version)})));
        }
    }

    if let (Some(mm), true) = (rmatch(r"^/design-tasks/(\d+)$", &p), m == "PATCH") {
        let t = load(db, &me, "design_tasks", "designer_id", &cap_n(&mm, 1))?;
        if !truthy(&t) { return o(bad(NF, 404)); }
        let privileged = can_edit(&me);
        if !privileged && !is_me(g(&t, "designer_id"), &me) { return o(bad("没有修改该设计任务的权限", 403)); }
        let b = cx.body();
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        if has(&b, "due_at") { sets.push("due_at=?".into()); args.push(tsn(g(&b, "due_at"), 10)); }
        if has(&b, "note") { sets.push("note=?".into()); args.push(tsn(g(&b, "note"), 500)); }
        if has(&b, "designer_id") {
            if !privileged { return o(bad("只有管理员能更换负责人", 403)); }
            let did = n0(g(&b, "designer_id"));
            if did == 0.0 { return o(bad400("请选择设计师")); }
            if !is_active_employee(db, &num(did))? { return o(bad400("设计师必须是在职员工")); }
            sets.push("designer_id=?".into()); args.push(num(did));
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        sets.push("updated_at=?".into()); args.push(json!(now_cn())); args.push(g(&t, "id").clone());
        db.run(&format!("UPDATE design_tasks SET {} WHERE id=?", sets.join(",")), &args)?;
        let mut j = serde_json::Map::new();
        for k in ["due_at", "designer_id", "note"] { if has(&b, k) { j.insert(k.to_string(), g(&b, k).clone()); } }
        audit(db, &me, "design_task", g(&t, "id"), "edit", &json!(""), &json!(jslice(&stringify(&V::Object(j)), 0, Some(150))), &note_v(&b))?;
        return o(json(json!({"ok": true})));
    }

    if let (Some(mm), true) = (rmatch(r"^/design-tasks/(\d+)/(accept|start|submit|request-revision|confirm|finish)$", &p), m == "POST") {
        let t = load(db, &me, "design_tasks", "designer_id", &cap_n(&mm, 1))?;
        if !truthy(&t) { return o(bad(NF, 404)); }
        let act = mm[2].as_str();
        let mine = is_me(g(&t, "designer_id"), &me);
        let (from, to, at, need_note, allow): (&[&str], &str, Option<&str>, bool, bool) = match act {
            "accept" => (&["todo"], "accepted", Some("accepted_at"), false, mine || can(&me, "project.assign")),
            "start" => (&["accepted", "revision"], "in_progress", None, false, mine || can(&me, "project.assign")),
            "submit" => (&["in_progress"], "confirm_pending", None, false, mine || can(&me, "project.assign")),
            "request-revision" => (&["confirm_pending"], "revision", None, true, mine || can(&me, "project.assign") || can(&me, "cust.edit") || can(&me, "project.advance")),
            "confirm" => (&["confirm_pending"], "confirmed", None, false, can(&me, "project.advance") || can(&me, "cust.edit")),
            _ => (&["confirmed"], "done", Some("finished_at"), false, mine || can(&me, "project.assign") || can(&me, "project.advance") || can(&me, "cust.edit")),
        };
        if !allow { return o(bad("没有操作该设计任务的权限", 403)); }
        let cur = s(g(&t, "status"));
        if !from.contains(&cur.as_str()) { return o(bad400(&format!("当前状态「{}」不能执行该操作", cur))); }
        let b = cx.body();
        if need_note && s0(g(&b, "note")).trim().is_empty() { return o(bad400("请填写修改意见")); }
        let now = now_cn();
        let mut sets = vec!["status=?".to_string(), "updated_at=?".to_string()]; let mut args: Vec<V> = vec![json!(to), json!(now)];
        if let Some(a) = at { sets.push(format!("{}=?", a)); args.push(json!(now)); }
        if need_note { sets.push("note=?".into()); args.push(json!(jslice(s0(g(&b, "note")).trim(), 0, Some(500)))); }
        args.push(g(&t, "id").clone());
        db.run(&format!("UPDATE design_tasks SET {} WHERE id=?", sets.join(",")), &args)?;
        audit(db, &me, "design_task", g(&t, "id"), &act.replace('-', "_"), &json!(cur), &json!(to), &note_v(&b))?;
        // Node oddity: the `finish` auto-task block also references an undeclared `one` → swallowed ReferenceError, no task.
        return o(json(json!({"ok": true, "status": to})));
    }
    Ok(None)
}
