//! 交付问题单（v3.1：扩分类 / 照片 / 房间柜体 / 处理方式 / 原因 / 责任方 / 费用 / 离线幂等 / 统计）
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

/* ---------- v3.1 新分类 / 责任方 / 处理方式 ---------- */
/// (key, 显示名, 默认岗位, 默认时限天数)
pub(crate) const TYPES: [(&str, &str, &str, f64); 11] = [
    ("replenish", "补单补件", "hw", 7.0), ("remake", "做错重做", "detail", 15.0), ("transit_damage", "运输磕碰", "hw", 5.0),
    ("beauty", "现场美容", "butler", 3.0), ("missing_hw", "漏发五金", "hw", 3.0), ("size_mismatch", "尺寸不符", "detail", 7.0),
    ("color_diff", "色差", "hw", 10.0), ("factory_delay", "工厂延期", "hw", 5.0), ("install_damage", "安装损坏", "butler", 5.0),
    ("design_change", "设计变更", "scheme", 0.0), ("other", "其他", "manager", 5.0),
];
pub(crate) const RESP_TYPES: [(&str, &str); 10] = [
    ("factory", "工厂"), ("scheme", "方案设计"), ("detail", "深化设计"), ("measure", "量尺"), ("install", "安装"),
    ("store", "自己店"), ("customer", "客户"), ("logistics", "物流 / 外人"), ("beauty", "外部美容"), ("unknown", "待定"),
];
const HANDLE_MODES: [(&str, &str); 8] = [
    ("replenish", "补件补发"), ("remake", "重做"), ("beauty", "美容修复"), ("replace", "换货"),
    ("adjust", "现场调整"), ("refund", "折价减免"), ("return", "退货退款"), ("other", "其他"),
];
const SOURCE_STAGES: [(&str, &str); 7] = [
    ("scheme", "方案"), ("detail", "深化"), ("production", "生产"), ("arrival", "到货"),
    ("install", "安装"), ("accept", "验收"), ("after_sale", "售后"),
];
pub(crate) fn type_info(t: &str) -> Option<(&'static str, &'static str, f64)> {
    TYPES.iter().find(|x| x.0 == t).map(|x| (x.1, x.2, x.3))
}
pub(crate) fn type_label(t: &str) -> String { match type_info(t) { Some(x) => x.0.to_string(), None => t.to_string() } }
pub(crate) fn resp_label(r: &str) -> String { RESP_TYPES.iter().find(|x| x.0 == r).map(|x| x.1.to_string()).unwrap_or_else(|| r.to_string()) }
fn handle_label(h: &str) -> String { HANDLE_MODES.iter().find(|x| x.0 == h).map(|x| x.1.to_string()).unwrap_or_else(|| h.to_string()) }
fn opt_in(v: &str, list: &[&str]) -> bool { list.contains(&v) }
fn resp_keys() -> Vec<&'static str> { RESP_TYPES.iter().map(|x| x.0).collect() }
fn handle_keys() -> Vec<&'static str> { HANDLE_MODES.iter().map(|x| x.0).collect() }
fn source_keys() -> Vec<&'static str> { SOURCE_STAGES.iter().map(|x| x.0).collect() }
fn add_days(base: &str, d: f64) -> String {
    chrono::NaiveDate::parse_from_str(&jslice(base, 0, Some(10)), "%Y-%m-%d")
        .map(|x| (x + chrono::Duration::days(d as i64)).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|_| day_cn(-d))
}
/// 按岗位 key 找一位在职员工（优先主岗位，其次兼任角色）
pub(crate) fn default_assignee(db: &Db, role: &str) -> V {
    if role.is_empty() { return V::Null; }
    let r = db.one("SELECT u.id FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.active=1 AND (u.role=? OR EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role_key=?)) ORDER BY u.id LIMIT 1", &p![role, role]).unwrap_or(V::Null);
    if truthy(g(&r, "id")) { g(&r, "id").clone() } else { V::Null }
}
/// 费用字段在不具 issue.cost 权限时一律打码
fn mask_cost(i: &V, allowed: bool) -> V {
    if allowed { return i.clone(); }
    let mut m = i.clone();
    for k in ["cost_estimate", "cost_final", "cost_bearer", "cost_bearer_user_id", "cost_settled", "cost_settled_at", "cost_note", "to_factory_account", "in_project_cost"] { set(&mut m, k, V::Null); }
    m
}
fn num_or_null(v: &V) -> V {
    if v.is_null() || v.as_str() == Some("") { return V::Null; }
    let f = n(v);
    if f.is_finite() { num(f) } else { V::Null }
}
fn cost_of(i: &V) -> f64 { if g(i, "cost_final").is_null() { 0.0 } else { n0(g(i, "cost_final")) } }
fn next_part_code(db: &Db, now: &str) -> R<String> {
    let ym = jslice(now, 0, Some(7)).replacen('-', "", 1);
    let mx = db.one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM parts WHERE code LIKE ?", &p![format!("BJ{}%", ym)])?;
    Ok(format!("BJ{}{}", ym, pad_start(&fstr(n0(g(&mx, "n")) + 1.0), 3, '0')))
}
fn next_design_code(db: &Db, now: &str) -> R<String> {
    let prefix = format!("SJ{}", jslice(now, 0, Some(7)).replacen('-', "", 1));
    let last = db.one("SELECT code FROM design_tasks WHERE code LIKE ? ORDER BY length(code) DESC, code DESC LIMIT 1", &p![format!("{}%", prefix)])?;
    let mut seqn = 1.0;
    if truthy(g(&last, "code")) { let k = n(&json!(jslice(&s(g(&last, "code")), jlen(&prefix) as i64, None))); if k > 0.0 { seqn = k + 1.0; } }
    Ok(format!("{}{}", prefix, pad_start(&fstr(seqn), 3, '0')))
}
/// 根据责任方自动带出具体人 / 设计任务（方案→scheme_user_id、深化→detail_user_id、量尺→jc_user_id、安装→dv_installer）
fn infer_resp(db: &Db, cid: &V, resp_type: &str, cur_uid: &V, cur_party: &str, cur_task: &V) -> R<(V, String, V)> {
    let mut uid = cur_uid.clone();
    let mut party = cur_party.to_string();
    let mut task = cur_task.clone();
    let c = if truthy(cid) { db.one("SELECT * FROM customers WHERE id=?", &p![cid]).unwrap_or(V::Null) } else { V::Null };
    if ["scheme", "detail", "measure"].contains(&resp_type) && !truthy(&uid) && truthy(&c) {
        let v = match resp_type { "scheme" => g(&c, "scheme_user_id").clone(), "detail" => g(&c, "detail_user_id").clone(), _ => g(&c, "jc_user_id").clone() };
        if truthy(&v) { uid = v; }
    }
    if resp_type == "install" && party.is_empty() && truthy(&c) && truthy(g(&c, "dv_installer")) { party = s0(g(&c, "dv_installer")); }
    if (resp_type == "scheme" || resp_type == "detail") && !truthy(&task) && truthy(cid) {
        let t = db.one("SELECT id FROM design_tasks WHERE customer_id=? AND (kind=? OR kind IS NULL) ORDER BY id DESC LIMIT 1", &p![cid, resp_type])?;
        if truthy(g(&t, "id")) { task = g(&t, "id").clone(); }
    }
    if uid.is_null() && !truthy(cur_uid) { uid = V::Null; }
    Ok((uid, party, task))
}
/// 把 body 里带的定责字段与当前值合并（没带的沿用原值）
fn judge_fields(i: &V, b: &V) -> (String, String, V, String, V) {
    // 没传 / 传空 = 沿用原来的值（不清空已有的定责）
    let pick = |k: &str, cur: &V| -> String { if has(b, k) { let x = jslice(s0(g(b, k)).trim(), 0, Some(60)); if x.is_empty() { s0(cur) } else { x } } else { s0(cur) } };
    let rt_raw = pick("resp_type", g(i, "resp_type"));
    let rt_cur = s0(g(i, "resp_type"));
    let resp_type = if resp_keys().contains(&rt_raw.as_str()) { rt_raw } else { rt_cur };
    let cause = pick("cause", g(i, "cause"));
    let resp_uid = if has(b, "resp_user_id") { let v = n0(g(b, "resp_user_id")); if v > 0.0 { num(v) } else { g(i, "resp_user_id").clone() } } else { g(i, "resp_user_id").clone() };
    let resp_party = pick("resp_party", g(i, "resp_party"));
    let dtask = if has(b, "design_task_id") { let v = n0(g(b, "design_task_id")); if v > 0.0 { num(v) } else { V::Null } } else { g(i, "design_task_id").clone() };
    (resp_type, cause, resp_uid, resp_party, dtask)
}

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
        // 手机离线补传幂等：同一个 client_key 只建一条
        let ck = jslice(s0(g(&b, "client_key")).trim(), 0, Some(80));
        if !ck.is_empty() {
            let prev = db.one("SELECT id,status,project_id FROM issues WHERE client_key=?", &p![ck])?;
            if truthy(&prev) { return o(json(json!({"ok": true, "id": g(&prev, "id"), "status": g(&prev, "status"), "dup": true}))); }
        }
        let ti = type_info(&ty);
        let mut assignee = 0.0;
        if truthy(g(&b, "assignee_id")) {
            assignee = n(g(&b, "assignee_id"));
            if !truthy(&db.one(EMP_USER, &p![nn(assignee)])?) { return o(bad400("责任人不存在或已停用")); }
        } else if let Some((_, role, _)) = ti {
            // v3.1：没指定人时按分类默认岗位自动派给该岗位第一位在职员工
            let d = default_assignee(db, role);
            if truthy(&d) { assignee = n(&d); }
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
        let duev = if truthy(g(&b, "due_at")) { json!(jslice(&s(g(&b, "due_at")), 0, Some(10))) }
            else if let Some((_, _, days)) = ti { if days > 0.0 { json!(add_days(&day_cn(0.0), days)) } else { V::Null } } else { V::Null };
        // v3.1 新字段
        let room = jslice(s0(g(&b, "room")).trim(), 0, Some(40));
        let cabinet = jslice(s0(g(&b, "cabinet")).trim(), 0, Some(60));
        let src_raw = jslice(s0(g(&b, "source_stage")).trim(), 0, Some(20));
        let source_stage = if opt_in(&src_raw, &source_keys()) { src_raw } else { String::new() };
        let cause = jslice(s0(g(&b, "cause")).trim(), 0, Some(60));
        let hm_raw = jslice(s0(g(&b, "handle_mode")).trim(), 0, Some(20));
        let handle_mode = if opt_in(&hm_raw, &handle_keys()) { hm_raw } else { String::new() };
        let rt_raw = jslice(s0(g(&b, "resp_type")).trim(), 0, Some(20));
        let resp_type = if opt_in(&rt_raw, &resp_keys()) { rt_raw } else { String::new() };
        let mut resp_uid = if n0(g(&b, "resp_user_id")) > 0.0 { num(n0(g(&b, "resp_user_id"))) } else { V::Null };
        let mut resp_party = jslice(s0(g(&b, "resp_party")).trim(), 0, Some(60));
        let mut dtask = if n0(g(&b, "design_task_id")) > 0.0 { num(n0(g(&b, "design_task_id"))) } else { V::Null };
        if !resp_type.is_empty() {
            let (u2, p2, t2) = infer_resp(db, g(&pr, "customer_id"), &resp_type, &resp_uid, &resp_party, &dtask)?;
            resp_uid = u2; resp_party = p2; dtask = t2;
        }
        let can_cost = can(&me, "issue.cost");
        let (ce, cf, cb, cbu, cn, tfa, ipc) = if can_cost {
            let cb_s = { let x = jslice(s0(g(&b, "cost_bearer")).trim(), 0, Some(20)); if x.is_empty() { resp_type.clone() } else { x } };
            let ipc_v = if has(&b, "in_project_cost") { if truthy(g(&b, "in_project_cost")) { 1 } else { 0 } } else if cb_s == "customer" { 0 } else { 1 };
            (num_or_null(g(&b, "cost_estimate")), num_or_null(g(&b, "cost_final")), sn(&cb_s),
             if n0(g(&b, "cost_bearer_user_id")) > 0.0 { num(n0(g(&b, "cost_bearer_user_id"))) } else { V::Null },
             sn(&jslice(s0(g(&b, "cost_note")).trim(), 0, Some(500))), if truthy(g(&b, "to_factory_account")) { 1 } else { 0 }, ipc_v)
        } else { (V::Null, V::Null, V::Null, V::Null, V::Null, 0, 0) };
        let foid = if n0(g(&b, "factory_order_id")) > 0.0 { num(n0(g(&b, "factory_order_id"))) } else { V::Null };
        let cid = g(&pr, "customer_id").clone();
        let r = db.run("INSERT INTO issues(project_id,type,descr,part,qty,assignee_id,helper_id,status,due_at,created_by,created_at,updated_at,
          customer_id,room,cabinet,source_stage,cause,handle_mode,resp_type,resp_user_id,resp_party,cost_estimate,cost_final,cost_bearer,cost_bearer_user_id,
          cost_settled,cost_note,to_factory_account,in_project_cost,factory_order_id,design_task_id,client_key)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)",
            &p![g(&pr, "id"), ty, descr, sn(&jslice(s0(g(&b, "part")).trim(), 0, Some(100))), if qty == 0.0 { V::Null } else { num(qty) }, if assignee == 0.0 { V::Null } else { num(assignee) },
                if helper == 0.0 { V::Null } else { num(helper) }, status, duev, mid, now, now,
                or(&cid, V::Null), sn(&room), sn(&cabinet), sn(&source_stage), sn(&cause), sn(&handle_mode), sn(&resp_type), resp_uid, sn(&resp_party),
                ce, cf, cb, cbu, cn, tfa, ipc, foid, dtask, sn(&ck)])?;
        let id = rid(&r);
        // 照片（最多 6 张）写 attachments(entity='issue', kind='photo')
        for k in arr(g(&b, "photos")).iter().take(6) {
            let ks = jslice(&s0(k), 0, Some(200)); if ks.is_empty() { continue; }
            let ph = db.one("SELECT key,mime,size,name FROM photos WHERE key=?", &p![ks]).unwrap_or(V::Null);
            if !truthy(&ph) { continue; }
            db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('issue',?,'photo',?,?,?,?,?,?,?,?)",
                &p![id, V::Null, ks, or(g(&ph, "mime"), json!("image/jpeg")), or(g(&ph, "size"), json!(0)), sn(""), mid, or(g(&ph, "name"), json!("")), now])?;
            db.run("UPDATE photos SET cid=COALESCE(cid,?) WHERE key=?", &p![cid, ks])?;
        }
        log(db, &id, "create", &me, "", status, &json!(note), &now)?;
        audit_s(db, &me, "issue", &id, "create", "", status_cn(&json!(status)), &note)?;
        let mut msgs: Vec<V> = vec![];
        let pname = s(g(&pr, "name"));
        let label = type_label(&ty);
        if status == "pending" {
            if let Ok(mgrs) = users_by_role(db, &["admin", "owner", "manager"]) {
                for u in mgrs {
                    msgs.push(json!({"to_id": g(&u, "id"), "kind": "issue_pending", "project_id": g(&pr, "id"), "issue_id": id, "title": format!("待派单：{} · {}", pname, label),
                        "body": format!("{} 提报：{}", mn, descr), "next_step": "派单", "event_key": format!("issue_pending:{}:{}", s(&id), s(g(&u, "id")))}));
                }
            }
        } else {
            msgs.push(json!({"to_id": num(assignee), "kind": "issue_assign", "project_id": g(&pr, "id"), "issue_id": id, "title": format!("{} · {}", pname, label),
                "body": format!("{} 把问题派给你：{}", mn, descr), "next_step": "接单", "event_key": format!("issue_create_assign:{}:{}", s(&id), fstr(assignee))}));
        }
        fire(db, Some(ev(&id, &pr, "issue_create", &now, json!({"summary": format!("提报问题：{} · {}", label, descr), "to_val": status_cn(&json!(status)),
            "next_step": if status == "pending" { "派单" } else { "接单" }, "assignee_id": if assignee == 0.0 { V::Null } else { num(assignee) }}))), &msgs);
        return o(json(json!({"ok": true, "id": id, "status": status})));
    }

    if p == "/issues/list" && m == "GET" {
        let qs = |k: &str| cx.req.q(k).unwrap_or_default();
        let qn = |k: &str| n0(&json!(qs(k)));
        let view_all = can(&me, "issue.view_all");
        let can_cost = can(&me, "issue.cost");
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        let ids: Vec<V> = match g(&me, "scope_ids").as_array() { Some(a) if !a.is_empty() => a.clone(), _ => vec![mid.clone()] };
        if !view_all {
            let ph = qmarks(ids.len());
            wh.push(format!("(i.assignee_id=? OR i.helper_id=? OR i.created_by=? OR i.resp_user_id=? OR i.project_id IN (SELECT id FROM projects WHERE owner_id IN ({ph}) OR customer_id IN (SELECT id FROM customers WHERE owner_id IN ({ph}))))", ph = ph));
            for _ in 0..4 { args.push(mid.clone()); }
            args.extend(ids.iter().cloned()); args.extend(ids.iter().cloned());
        }
        if qs("scope") == "mine" { wh.push("(i.assignee_id=? OR i.helper_id=? OR i.created_by=?)".into()); for _ in 0..3 { args.push(mid.clone()); } }
        let status = qs("status");
        if status == "open" { wh.push("i.status<>'closed'".into()); }
        else if !status.is_empty() && status_cn(&json!(status)) != "undefined" { wh.push("i.status=?".into()); args.push(json!(status)); }
        let ty = qs("type"); if !ty.is_empty() { wh.push("i.type=?".into()); args.push(json!(ty)); }
        let resp = qs("resp"); if !resp.is_empty() { wh.push("i.resp_type=?".into()); args.push(json!(resp)); }
        let month = qs("month"); if month.len() == 7 { wh.push("substr(i.created_at,1,7)=?".into()); args.push(json!(month)); }
        let a = qn("assignee"); if a != 0.0 { wh.push("i.assignee_id=?".into()); args.push(num(a)); }
        let h = qn("helper"); if h != 0.0 { wh.push("i.helper_id=?".into()); args.push(num(h)); }
        let pid = qn("project_id"); if pid != 0.0 { wh.push("i.project_id=?".into()); args.push(num(pid)); }
        let cidq = qn("customer_id"); if cidq != 0.0 { wh.push("COALESCE(i.customer_id, c.id)=?".into()); args.push(num(cidq)); }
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
        i.room,i.cabinet,i.source_stage,i.cause,i.handle_mode,i.resp_type,i.resp_user_id,i.resp_party,i.cost_estimate,i.cost_final,i.cost_bearer,i.cost_settled,i.to_factory_account,i.in_project_cost,i.part_id,i.design_task_id,i.nudge_at,
        p.name project_name, c.name cname, c.id customer_id,
        ua.name assignee_name, uh.name helper_name, uc.name created_name, ur.name resp_user_name,
        (SELECT COUNT(*) FROM attachments at WHERE at.entity='issue' AND at.entity_id=i.id AND at.kind='photo') photo_count,
        (SELECT e.position FROM employees e WHERE e.user_id=i.assignee_id LIMIT 1) assignee_position
      FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users ua ON ua.id=i.assignee_id LEFT JOIN users uh ON uh.id=i.helper_id LEFT JOIN users uc ON uc.id=i.created_by LEFT JOIN users ur ON ur.id=i.resp_user_id
      WHERE {} ORDER BY CASE WHEN i.status='closed' THEN 1 ELSE 0 END, i.due_at IS NULL, i.due_at, i.id DESC LIMIT ? OFFSET ?", w), &a2)?;
        let rows: Vec<V> = rows.into_iter().map(|r| mask_cost(&r, can_cost)).collect();
        return o(json(json!({"rows": rows, "total": total, "page": num(page), "limit": num(limit), "today": today, "can_view_all": view_all, "can_cost": can_cost})));
    }

    if p == "/issues/stats" && m == "GET" {
        if !can(&me, "issue.view_all") { return o(bad("当前角色没有查看全部售后的权限", 403)); }
        let (from, to) = (cx.req.q("from").unwrap_or_default(), cx.req.q("to").unwrap_or_default());
        let mut wh = vec!["1=1"]; let mut args: Vec<V> = vec![];
        if !from.is_empty() { wh.push("substr(i.created_at,1,10)>=?"); args.push(json!(from)); }
        if !to.is_empty() { wh.push("substr(i.created_at,1,10)<=?"); args.push(json!(to)); }
        let today = day_cn(0.0);
        let all = db.all(&format!("SELECT i.id,i.type,i.status,i.due_at,i.assignee_id,i.helper_id,i.created_at,i.closed_at,
        i.resp_type,i.resp_user_id,i.resp_party,i.handle_mode,i.cost_final,i.cost_estimate,i.cost_settled,i.to_factory_account,i.in_project_cost,i.cost_bearer,
        ua.name assignee_name, uh.name helper_name, ur.name resp_user_name
      FROM issues i LEFT JOIN users ua ON ua.id=i.assignee_id LEFT JOIN users uh ON uh.id=i.helper_id LEFT JOIN users ur ON ur.id=i.resp_user_id WHERE {}", wh.join(" AND ")), &args)?;
        let keys = ["pending", "assigned", "working", "review", "closed"];
        let mut by_status = [0i64; 5];
        let (mut overdue, mut closed, mut hsum, mut hn) = (0i64, 0i64, 0.0f64, 0i64);
        // [n, open, closed, overdue]
        let mut by_type: Vec<(V, [i64; 4])> = vec![];
        let mut by_as: std::collections::BTreeMap<i64, (V, [i64; 4])> = Default::default();
        let mut by_h: std::collections::BTreeMap<i64, (V, [i64; 4])> = Default::default();
        let bump = |c: &mut [i64; 4], cl: bool, od: bool| { c[0] += 1; if !cl { c[1] += 1 } else { c[2] += 1 }; if od { c[3] += 1 } };
        // v3.1 新汇总
        // byResp: [n, open, overdue, 未关], cost/settled 累加
        let mut by_resp: Vec<(String, [i64; 3], f64, f64)> = vec![];
        let mut by_resp_user: std::collections::BTreeMap<i64, (V, String, i64, f64, f64)> = Default::default();
        let mut by_factory: Vec<(String, i64, f64, f64)> = vec![];
        let mut by_month: std::collections::BTreeMap<String, (i64, i64, f64)> = Default::default();
        let mut by_handle: Vec<(String, i64)> = vec![];
        let (mut cost_all, mut cost_settled, mut cost_factory) = (0.0f64, 0.0f64, 0.0f64);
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
            let cost = cost_of(r);
            let settled = truthy(g(r, "cost_settled"));
            cost_all += cost; if settled { cost_settled += cost; }
            let rk = s0(g(r, "resp_type"));
            let ri = match by_resp.iter().position(|(k, _, _, _)| *k == rk) { Some(i) => i, None => { by_resp.push((rk.clone(), [0; 3], 0.0, 0.0)); by_resp.len() - 1 } };
            by_resp[ri].1[0] += 1; if !cl { by_resp[ri].1[1] += 1; } if od { by_resp[ri].1[2] += 1; }
            by_resp[ri].2 += cost; if settled { by_resp[ri].3 += cost; }
            if truthy(g(r, "resp_user_id")) {
                let uk = n0(g(r, "resp_user_id")) as i64;
                let e = by_resp_user.entry(uk).or_insert((or(g(r, "resp_user_name"), json!(format!("#{}", uk))), rk.clone(), 0, 0.0, 0.0));
                e.2 += 1; e.3 += cost; if settled { e.4 += cost; }
            }
            if rk == "factory" || truthy(g(r, "to_factory_account")) {
                let fk = { let x = s0(g(r, "resp_party")); if x.is_empty() { "未填工厂".to_string() } else { x } };
                let fi = match by_factory.iter().position(|x| x.0 == fk) { Some(i) => i, None => { by_factory.push((fk.clone(), 0, 0.0, 0.0)); by_factory.len() - 1 } };
                by_factory[fi].1 += 1; by_factory[fi].2 += cost; if settled { by_factory[fi].3 += cost; }
                if truthy(g(r, "to_factory_account")) { cost_factory += cost; }
            }
            let mk = jslice(&s(g(r, "created_at")), 0, Some(7)).to_string();
            let e = by_month.entry(mk).or_insert((0, 0, 0.0));
            e.0 += 1; if cl { e.1 += 1; } e.2 += cost;
            let hm = { let x = s0(g(r, "handle_mode")); if x.is_empty() { "未填".to_string() } else { x } };
            match by_handle.iter().position(|x| x.0 == hm) { Some(i) => by_handle[i].1 += 1, None => by_handle.push((hm, 1)) }
        }
        let mut bt: Vec<&(V, [i64; 4])> = by_type.iter().collect(); bt.sort_by(|a, b| b.1[0].cmp(&a.1[0]));
        let mut ba: Vec<(&i64, &(V, [i64; 4]))> = by_as.iter().collect(); ba.sort_by(|a, b| b.1 .1[1].cmp(&a.1 .1[1]).then(b.1 .1[0].cmp(&a.1 .1[0])));
        let mut bh: Vec<(&i64, &(V, [i64; 4]))> = by_h.iter().collect(); bh.sort_by(|a, b| b.1 .1[0].cmp(&a.1 .1[0]));
        let len = all.len() as f64;
        let per = |k: &i64, v: &(V, [i64; 4])| json!({"id": k, "name": v.0, "n": v.1[0], "open": v.1[1], "closed": v.1[2], "overdue": v.1[3]});
        let can_cost = can(&me, "issue.cost");
        let money = |f: f64| if can_cost { num(r2(f)) } else { V::Null };
        let mut br = by_resp.clone(); br.sort_by(|a, b| b.1[0].cmp(&a.1[0]));
        let by_resp_out: Vec<V> = br.iter().map(|(k, c, cost, settled)| json!({"resp_type": k, "name": if k.is_empty() { "未定责".to_string() } else { resp_label(k) },
            "n": c[0], "open": c[1], "overdue": c[2], "cost": money(*cost), "settled": money(*settled)})).collect();
        let mut bru: Vec<(&i64, &(V, String, i64, f64, f64))> = by_resp_user.iter().collect(); bru.sort_by(|a, b| b.1 .2.cmp(&a.1 .2));
        let by_resp_user_out: Vec<V> = bru.iter().map(|(k, v)| json!({"id": k, "name": v.0, "resp_type": v.1, "n": v.2, "cost": money(v.3), "settled": money(v.4)})).collect();
        let mut bf = by_factory.clone(); bf.sort_by(|a, b| b.1.cmp(&a.1));
        let by_factory_out: Vec<V> = bf.iter().map(|(k, n, cost, settled)| json!({"factory": k, "n": n, "cost": money(*cost), "settled": money(*settled), "open_cost": money(*cost - *settled)})).collect();
        let by_month_out: Vec<V> = by_month.iter().map(|(k, v)| json!({"month": k, "n": v.0, "closed": v.1, "cost": money(v.2)})).collect();
        let mut bhd = by_handle.clone(); bhd.sort_by(|a, b| b.1.cmp(&a.1));
        let by_handle_out: Vec<V> = bhd.iter().map(|(k, n)| json!({"mode": k, "name": if k == "未填" { k.clone() } else { handle_label(k) }, "n": n})).collect();
        return o(json(json!({"total": all.len(), "open": all.len() as i64 - closed, "closed": closed, "overdue": overdue,
            "byStatus": {"pending": by_status[0], "assigned": by_status[1], "working": by_status[2], "review": by_status[3], "closed": by_status[4]},
            "closedRate": num(if len > 0.0 { (closed as f64 / len * 1000.0 + 0.5).floor() / 10.0 } else { 0.0 }),
            "avgCloseHours": num(if hn > 0 { (hsum / hn as f64 * 10.0 + 0.5).floor() / 10.0 } else { 0.0 }),
            "byType": bt.iter().map(|v| json!({"type": v.0, "name": type_label(&s(&v.0)), "n": v.1[0], "open": v.1[1], "closed": v.1[2], "overdue": v.1[3]})).collect::<Vec<V>>(),
            "byAssignee": ba.iter().map(|(k, v)| per(k, v)).collect::<Vec<V>>(),
            "byHelper": bh.iter().map(|(k, v)| per(k, v)).collect::<Vec<V>>(),
            "byResp": by_resp_out, "byRespUser": by_resp_user_out, "byFactory": by_factory_out, "byMonth": by_month_out, "byHandleMode": by_handle_out,
            "cost": {"total": money(cost_all), "settled": money(cost_settled), "open": money(cost_all - cost_settled), "factory": money(cost_factory), "hidden": if can_cost { 0 } else { 1 }}
        })));
    }

    if p == "/issues/cost-summary" && m == "GET" {
        if !can(&me, "issue.cost") { return o(bad("当前角色没有「问题单金额」权限", 403)); }
        let (from, to) = (cx.req.qs("from"), cx.req.qs("to"));
        let factory = cx.req.qs("factory").trim().to_string();
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        if !from.is_empty() { wh.push("substr(i.created_at,1,10)>=?".into()); args.push(json!(from)); }
        if !to.is_empty() { wh.push("substr(i.created_at,1,10)<=?".into()); args.push(json!(to)); }
        if !factory.is_empty() { wh.push("(i.resp_party=? OR (i.resp_type='factory' AND COALESCE(i.resp_party,'')=''))".into()); args.push(json!(factory)); }
        let rows = db.all(&format!("SELECT i.id,i.type,i.status,i.resp_type,i.resp_party,i.created_at,i.cost_final,i.cost_settled,i.to_factory_account,i.in_project_cost,i.cost_bearer,i.cost_note,c.name cname,p.name project_name
          FROM issues i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=p.customer_id WHERE {} ORDER BY i.created_at DESC", wh.join(" AND ")), &args)?;
        let (mut tot, mut settled, mut fac, mut proj_cost) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
        let mut by_m: std::collections::BTreeMap<String, (i64, f64, f64)> = Default::default();
        let mut by_f: std::collections::BTreeMap<String, (i64, f64, f64)> = Default::default();
        for r in &rows {
            let c = cost_of(r); let s1 = truthy(g(r, "cost_settled"));
            tot += c; if s1 { settled += c; }
            if truthy(g(r, "to_factory_account")) { fac += c; }
            if truthy(g(r, "in_project_cost")) { proj_cost += c; }
            let m1 = jslice(&s(g(r, "created_at")), 0, Some(7)).to_string();
            let e = by_m.entry(m1).or_insert((0, 0.0, 0.0)); e.0 += 1; e.1 += c; if s1 { e.2 += c; }
            if st(g(r, "resp_type")) == "factory" || truthy(g(r, "to_factory_account")) {
                let f = { let x = s0(g(r, "resp_party")); if x.is_empty() { "未填工厂".to_string() } else { x } };
                let e = by_f.entry(f).or_insert((0, 0.0, 0.0)); e.0 += 1; e.1 += c; if s1 { e.2 += c; }
            }
        }
        if cx.req.q("format").as_deref() == Some("csv") {
            let mut lines = vec!["月份,工厂,条数,问题金额,已结清,待结清".to_string()];
            for (k, v) in by_m.iter() {
                for (fk, fv) in by_f.iter() { let _ = fk; let _ = fv; }
                lines.push(format!("{},{},{},{:.2},{:.2},{:.2}", k, "", v.0, v.1, v.2, v.1 - v.2));
            }
            for (fk, fv) in by_f.iter() {
                lines.push(format!("{},{},{},{:.2},{:.2},{:.2}", if from.len() >= 7 { &from[..7] } else { "" }, fk, fv.0, fv.1, fv.2, fv.1 - fv.2));
            }
            lines.push(format!("合计,,{},{:.2},{:.2},{:.2}", rows.len(), tot, settled, tot - settled));
            return o(Resp { status: 200, headers: vec![("content-type".into(), "text/csv; charset=utf-8".into()),
                ("content-disposition".into(), format!("attachment; filename=\"issue-cost-{}.csv\"", day_cn(0.0))), ("cache-control".into(), "no-store".into())],
                body: format!("\u{feff}{}", lines.join("\r\n")).into_bytes() });
        }
        return o(json(json!({"rows": rows, "total": num(r2(tot)), "settled": num(r2(settled)), "open": num(r2(tot - settled)), "factory_account": num(r2(fac)), "project_cost": num(r2(proj_cost)),
            "byMonth": by_m.iter().map(|(k, v)| json!({"month": k, "n": v.0, "cost": num(r2(v.1)), "settled": num(r2(v.2))})).collect::<Vec<V>>(),
            "byFactory": by_f.iter().map(|(k, v)| json!({"factory": k, "n": v.0, "cost": num(r2(v.1)), "settled": num(r2(v.2))})).collect::<Vec<V>>()})));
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

    let mm = match rmatch(r"^/issues/(\d+)(/[a-z-]+)?$", &p) { Some(x) => x, None => return Ok(None) };
    let id = cap_n(&mm, 1); let act = mm.get(2).cloned().unwrap_or_default();
    let i = db.one("SELECT * FROM issues WHERE id=?", &p![id])?;
    if !truthy(&i) { return o(bad("问题单不存在", 404)); }
    let pr = load_project(db, &me, g(&i, "project_id"))?;
    if !truthy(&pr) { return o(bad("问题单不存在，或你没有权限查看", 404)); }
    let name_of = |uid: &V| -> R<V> { if truthy(uid) { Ok(or(g(&db.one("SELECT name FROM users WHERE id=?", &p![uid])?, "name"), V::Null)) } else { Ok(V::Null) } };
    let can_cost = can(&me, "issue.cost");

    if act.is_empty() && m == "GET" {
        let u = name_of(g(&i, "assignee_id"))?;
        let cb = or(g(&db.one("SELECT name FROM users WHERE id=?", &p![g(&i, "created_by")])?, "name"), V::Null);
        let hb = name_of(g(&i, "helper_id"))?;
        let rn = name_of(g(&i, "resp_user_id"))?;
        let bn = name_of(g(&i, "cost_bearer_user_id"))?;
        let aps = if truthy(g(&i, "assignee_id")) { or(g(&db.one("SELECT position FROM employees WHERE user_id=? LIMIT 1", &p![g(&i, "assignee_id")])?, "position"), V::Null) } else { V::Null };
        let logs = db.all("SELECT * FROM issue_logs WHERE issue_id=? ORDER BY id", &p![id])?;
        let photos = db.all("SELECT id,key,mime,size,uploaded_name,created_at FROM attachments WHERE entity='issue' AND entity_id=? AND kind='photo' ORDER BY id", &p![id])?;
        let issue = mask_cost(&merge(&i, json!({"assignee_name": u, "assignee_position": aps, "created_name": cb, "helper_name": hb, "resp_user_name": rn, "cost_bearer_user_name": bn,
            "project_name": g(&pr, "name"), "cname": g(&pr, "cname"), "photos": photos, "type_name": type_label(&s0(g(&i, "type"))),
            "resp_label": resp_label(&s0(g(&i, "resp_type")))})), can_cost);
        return o(json(json!({"issue": issue, "logs": logs, "can_cost": can_cost})));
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
        let mut msgs = vec![json!({"to_id": aid, "kind": "issue_assign", "project_id": pid, "issue_id": id, "title": format!("{} · {}", pname, type_label(&ity)), "body": format!("{} 把问题派给你：{}", mn, idescr), "next_step": "接单",
            "event_key": format!("issue_assign:{}:{}:{}", s(&id), s(&aid), now)})];
        if transfer {
            msgs.push(json!({"to_id": ia, "kind": "issue_transfer_out", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已转派", pname, type_label(&ity)), "body": format!("问题已转派给 {}，你不再负责", s(g(&u, "name"))), "next_step": "知悉",
                "event_key": format!("issue_transfer_out:{}:{}:{}", s(&id), s(&aid), now)}));
        }
        if has(&b, "helper_id") {
            let hid = n0(g(&b, "helper_id"));
            if hid != 0.0 && !truthy(&db.one(EMP_USER, &p![num(hid)])?) { return o(bad400("协同人不存在或已停用")); }
            db.run("UPDATE issues SET helper_id=?, updated_at=? WHERE id=?", &p![if hid == 0.0 { V::Null } else { num(hid) }, now, id])?;
            if hid != 0.0 && hid != n(&aid) {
                msgs.push(json!({"to_id": num(hid), "kind": "issue_helper", "project_id": pid, "issue_id": id, "title": format!("协同处理：{} · {}", pname, type_label(&ity)), "body": format!("{} 请你协同处理：{}", mn, idescr), "next_step": "协同处理",
                    "event_key": format!("issue_helper:{}:{}:{}", s(&id), fstr(hid), now)}));
            }
        }
        fire(db, Some(ev(&id, &pr, if transfer { "issue_transfer" } else { "issue_assign" }, &now, json!({
            "summary": format!("派单：{}{}", type_label(&ity), if truthy(&text) { format!("（{}）", s(&text)) } else { String::new() }), "to_val": g(&u, "name"), "next_step": "接单", "assignee_id": aid}))), &msgs);
        return o(json(json!({"ok": true, "status": "assigned", "assignee_id": aid})));
    }

    if act == "/judge" && m == "POST" {
        if !can(&me, "issue.assign") && !can(&me, "issue.review") { return o(bad("当前角色没有定责权限（派单 / 复核）", 403)); }
        let (mut rt, cause, mut ruid, mut rparty, mut dtask) = judge_fields(&i, &b);
        if rt.is_empty() { return o(bad400("请选择责任方")); }
        if cause.is_empty() { return o(bad400("请填写原因")); }
        let cid = g(&pr, "customer_id");
        let (u2, p2, t2) = infer_resp(db, cid, &rt, &ruid, &rparty, &dtask)?;
        ruid = u2; rparty = p2; dtask = t2;
        db.run("UPDATE issues SET resp_type=?,resp_user_id=?,resp_party=?,cause=?,design_task_id=?,updated_at=? WHERE id=?",
            &p![rt, ruid, sn(&rparty), sn(&cause), dtask, now, id])?;
        let txt = format!("定责：{} · {}", resp_label(&rt), cause);
        log(db, &id, "judge", &me, &ists, &ists, &json!(txt), &now)?;
        audit_s(db, &me, "issue", &id, "judge", "", &resp_label(&rt), &cause)?;
        return o(json(json!({"ok": true, "resp_type": rt, "cause": cause, "resp_user_id": ruid, "resp_party": rparty, "design_task_id": dtask})));
    }

    if act == "/cost" && m == "POST" {
        if !can_cost { return o(bad("当前角色没有「问题单金额」权限", 403)); }
        // v2.18：已关闭的问题单不再直接改金额（先重开，或由管理员修改）；负数金额一律 400
        if ists == "closed" && !crate::core::is_top(&me) { return o(bad400("问题单已关闭，请先重开后（或由管理员）再修改金额")); }
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        for k in ["cost_estimate", "cost_final"] {
            if has(&b, k) {
                let raw = g(&b, k);
                if !raw.is_null() && raw.as_str() != Some("") {
                    let f = n(raw);
                    if !f.is_finite() || f < 0.0 { return o(bad400("金额不能小于 0")); }
                }
                sets.push(format!("{}=?", k)); args.push(num_or_null(raw));
            }
        }
        if has(&b, "cost_bearer") { sets.push("cost_bearer=?".into()); args.push(sn(&jslice(s0(g(&b, "cost_bearer")).trim(), 0, Some(20)))); }
        if has(&b, "cost_bearer_user_id") { let v = n0(g(&b, "cost_bearer_user_id")); sets.push("cost_bearer_user_id=?".into()); args.push(if v > 0.0 { num(v) } else { V::Null }); }
        if has(&b, "cost_note") { sets.push("cost_note=?".into()); args.push(sn(&jslice(s0(g(&b, "cost_note")).trim(), 0, Some(500)))); }
        if has(&b, "to_factory_account") { sets.push("to_factory_account=?".into()); args.push(json!(if truthy(g(&b, "to_factory_account")) { 1 } else { 0 })); }
        if has(&b, "in_project_cost") { sets.push("in_project_cost=?".into()); args.push(json!(if truthy(g(&b, "in_project_cost")) { 1 } else { 0 })); }
        let was_settled = truthy(g(&i, "cost_settled"));
        let mut now_settled = was_settled;
        if has(&b, "cost_settled") {
            now_settled = truthy(g(&b, "cost_settled"));
            sets.push("cost_settled=?".into()); args.push(json!(if now_settled { 1 } else { 0 }));
            if now_settled && !was_settled { sets.push("cost_settled_at=?".into()); args.push(json!(now)); }
            if !now_settled { sets.push("cost_settled_at=NULL".into()); }
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        sets.push("updated_at=?".into()); args.push(json!(now)); args.push(id.clone());
        db.run(&format!("UPDATE issues SET {} WHERE id=?", sets.join(",")), &args)?;
        let act_name = if now_settled && !was_settled { "cost_settled" } else { "cost" };
        let txt = format!("费用：实际 ¥{} · {} · {}{}", fstr(n0(g(&b, "cost_final"))), if now_settled { "已结清" } else { "未结清" },
            if truthy(g(&b, "to_factory_account")) { "计入工厂对账 " } else { "" }, jslice(s0(g(&b, "cost_note")).trim(), 0, Some(80)));
        log(db, &id, act_name, &me, &ists, &ists, &json!(txt), &now)?;
        audit_s(db, &me, "issue", &id, act_name, "", "", &txt)?;
        let fresh = db.one("SELECT * FROM issues WHERE id=?", &p![id])?;
        return o(json(json!({"ok": true, "issue": mask_cost(&fresh, true)})));
    }

    if act == "/part" && m == "POST" {
        if !can(&me, "issue.handle") && !can(&me, "issue.assign") && !can(&me, "project.edit") { return o(bad("当前角色没有「生成补件单」权限", 403)); }
        if ists == "closed" { return o(bad400("问题单已关闭，重开后再生成补件单")); }
        if truthy(g(&i, "part_id")) { return o(bad400("这条问题单已经生成过补件单")); }
        let name = { let x = note("name", 60); if x.is_empty() { let y = s0(g(&i, "cabinet")); if y.is_empty() { jslice(&idescr, 0, Some(60)) } else { y } } else { x } };
        if name.is_empty() { return o(bad400("请填写补件名称")); }
        let qty = { let q = n0(g(&b, "qty")); if q > 0.0 { q } else { 1.0 } };
        let oid = n0(g(&b, "order_id"));
        if oid != 0.0 {
            let od = db.one("SELECT id,project_id FROM factory_orders WHERE id=?", &p![num(oid)])?;
            if !truthy(&od) || n(g(&od, "project_id")) != n(&pid) { return o(bad400("关联的工厂订单不存在，或不属于该项目")); }
        }
        let factory = { let x = note("factory", 60); if x.is_empty() { s0(g(&i, "resp_party")) } else { x } };
        let expected = if truthy(g(&b, "expected_at")) { json!(jslice(&s(g(&b, "expected_at")), 0, Some(10))) } else { V::Null };
        let code = next_part_code(db, &now)?;
        let r = db.run("INSERT INTO parts(code,project_id,order_id,name,qty,reason,status,factory,ordered_at,expected_at,arrived_at,installed_at,note,created_by,created_at,updated_at,issue_id)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            &p![code, g(&pr, "id"), if oid == 0.0 { V::Null } else { num(oid) }, name, num(qty), sn(&jslice(&format!("{} · {}", type_label(&ity), idescr), 0, Some(300))), "requested",
                sn(&factory), V::Null, expected, V::Null, V::Null, sn(&note("note", 500)), mid, now, now, id])?;
        let part_id = rid(&r);
        db.run("UPDATE issues SET part_id=?, updated_at=? WHERE id=?", &p![part_id, now, id])?;
        log(db, &id, "link_part", &me, &ists, &ists, &json!(format!("生成补件单 {}（{} × {}）", code, name, fstr(qty))), &now)?;
        audit_s(db, &me, "issue", &id, "link_part", "", &code, &name)?;
        return o(json(json!({"ok": true, "id": part_id, "part_id": part_id, "code": code})));
    }

    if act == "/nudge" && m == "POST" {
        let allowed = can(&me, "issue.assign") || seq(g(&i, "created_by"), &mid) || can(&me, "project.edit") || crate::v25::is_top(&me);
        if !allowed { return o(bad("只有提报人或店长 / 管理员可以催办", 403)); }
        if ists == "closed" { return o(bad400("问题单已关闭，无需催办")); }
        let today = day_cn(0.0);
        if jslice(&s0(g(&i, "nudge_at")), 0, Some(10)) == today { return o(bad400("今天已经催过了，明天再催")); }
        db.run("UPDATE issues SET nudge_at=?, nudge_by=?, updated_at=? WHERE id=?", &p![now, mid, now, id])?;
        log(db, &id, "nudge", &me, &ists, &ists, &json!("催办"), &now)?;
        if truthy(&ia) {
            notify(db, &json!({"to_id": ia, "kind": "issue_nudge", "project_id": pid, "issue_id": id, "title": format!("催办：{} · {}", pname, type_label(&ity)),
                "body": format!("{} 催了一下：{}", mn, idescr), "next_step": "尽快处理", "event_key": format!("issue_nudge:{}:{}:{}", s(&id), s(&ia), now)}));
        }
        return o(json(json!({"ok": true})));
    }

    if act == "/rework" && m == "POST" {
        if !can(&me, "issue.assign") && !can(&me, "issue.review") { return o(bad("当前角色没有「退回设计师返工」权限", 403)); }
        let rt = s0(g(&i, "resp_type"));
        if rt != "scheme" && rt != "detail" { return o(bad400("只有责任方是「方案设计 / 深化设计」的问题单可以退回返工")); }
        let cid = g(&pr, "customer_id");
        let rtext = { let x = note("note", 500); if x.is_empty() { format!("返工：{}", idescr) } else { x } };
        let (mut ruid, _, mut dtask) = infer_resp(db, cid, &rt, g(&i, "resp_user_id"), &s0(g(&i, "resp_party")), g(&i, "design_task_id"))?;
        let mut orig = if truthy(&dtask) { db.one("SELECT * FROM design_tasks WHERE id=?", &p![dtask]).unwrap_or(V::Null) } else { V::Null };
        if !truthy(&orig) {
            orig = db.one("SELECT * FROM design_tasks WHERE customer_id=? AND (kind=? OR kind IS NULL) ORDER BY id DESC LIMIT 1", &p![cid, rt]).unwrap_or(V::Null);
        }
        let designer = if truthy(&ruid) { ruid.clone() } else if truthy(g(&orig, "designer_id")) { g(&orig, "designer_id").clone() } else { V::Null };
        if !truthy(&designer) { return o(bad400("这位客户还没有可退回的设计任务或设计师")); }
        ruid = designer.clone();
        let code = next_design_code(db, &now)?;
        let title = { let t = if truthy(g(&orig, "title")) { s(g(&orig, "title")) } else { type_label(&ity) }; jslice(&format!("返工 · {}", t), 0, Some(100)) };
        let due = add_days(&day_cn(0.0), 5.0);
        if truthy(&orig) {
            db.run("UPDATE design_tasks SET status='revision', note=?, updated_at=? WHERE id=?", &p![jslice(&rtext, 0, Some(500)), now, g(&orig, "id")])?;
        }
        let r = db.run("INSERT INTO design_tasks(code,customer_id,project_id,designer_id,title,status,due_at,accepted_at,finished_at,note,created_by,created_at,updated_at,kind,source_task_id,issue_id,handoff_id)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            &p![code, cid, g(&pr, "id"), designer, title, "todo", due, V::Null, V::Null, sn(&jslice(&rtext, 0, Some(500))), mid, now, now,
                rt, if truthy(g(&orig, "id")) { g(&orig, "id").clone() } else { V::Null }, id, V::Null])?;
        let tid = rid(&r);
        db.run("UPDATE issues SET design_task_id=?, resp_user_id=?, updated_at=? WHERE id=?", &p![tid, designer, now, id])?;
        log(db, &id, "rework", &me, &ists, &ists, &json!(format!("退回设计师返工 · 新任务 {}", code)), &now)?;
        audit_s(db, &me, "issue", &id, "rework", &resp_label(&rt), &code, &rtext)?;
        notify(db, &json!({"to_id": designer, "kind": "design_assign", "customer_id": cid, "project_id": pid, "issue_id": id,
            "title": format!("返工任务：{}", title), "body": format!("{} 退回返工：{}", mn, rtext), "next_step": "去改方案",
            "event_key": format!("design_assign:{}:{}:{}:{}", rt, s(&cid), s(&designer), now)}));
        return o(json(json!({"ok": true, "task_id": tid, "code": code})));
    }

    if act == "/accept" && m == "POST" {
        if !can_handle { return o(bad("只有当前责任人或有「接单 / 处理」权限的人才能接单", 403)); }
        if ists != "assigned" { return o(wrong("assigned")); }
        db.run("UPDATE issues SET status='working', updated_at=? WHERE id=?", &p![now, id])?;
        log(db, &id, "accept", &me, "assigned", "working", &V::Null, &now)?;
        audit_s(db, &me, "issue", &id, "accept", "待接单", "处理中", "")?;
        fire(db, Some(ev(&id, &pr, "issue_accept", &now, json!({"summary": format!("接单处理：{}", type_label(&ity)), "from_val": "待接单", "to_val": "处理中"}))), &[]);
        return o(json(json!({"ok": true, "status": "working"})));
    }

    if act == "/submit" && m == "POST" {
        if !can_handle { return o(bad("只有当前责任人或有「接单 / 处理」权限的人才能提交复核", 403)); }
        if ists != "working" { return o(wrong("working")); }
        let result = note("result", 500);
        let nr = if note("note", 500).is_empty() { result.clone() } else { note("note", 500) };
        db.run("UPDATE issues SET status='review', result=?, updated_at=? WHERE id=?", &p![if result.is_empty() { g(&i, "result").clone() } else { json!(result) }, now, id])?;
        let hm = note("handle_mode", 20);
        if opt_in(&hm, &handle_keys()) { db.run("UPDATE issues SET handle_mode=? WHERE id=?", &p![hm, id])?; }
        if can_cost && truthy(g(&b, "cost_estimate")) {
            let f = n(g(&b, "cost_estimate"));
            if !f.is_finite() || f < 0.0 { return o(bad400("金额不能小于 0")); }
            let v = num_or_null(g(&b, "cost_estimate")); if !v.is_null() { db.run("UPDATE issues SET cost_estimate=? WHERE id=?", &p![v, id])?; }
        }
        // 处理前后照片
        for k in arr(g(&b, "photos")).iter().take(6) {
            let ks = jslice(&s0(k), 0, Some(200)); if ks.is_empty() { continue; }
            let ph = db.one("SELECT key,mime,size,name FROM photos WHERE key=?", &p![ks]).unwrap_or(V::Null);
            if !truthy(&ph) { continue; }
            db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('issue',?,'photo',?,?,?,?,?,?,?,?)",
                &p![id, V::Null, ks, or(g(&ph, "mime"), json!("image/jpeg")), or(g(&ph, "size"), json!(0)), sn("处理后"), mid, or(g(&ph, "name"), json!("")), now])?;
        }
        log(db, &id, "submit", &me, "working", "review", &json!(nr), &now)?;
        audit_s(db, &me, "issue", &id, "submit", "处理中", "待复核", &nr)?;
        if let Ok(rv) = users_by_role(db, &["butler"]) {
            for u in rv {
                if !seq(g(&u, "id"), &mid) {
                    notify(db, &json!({"to_id": g(&u, "id"), "kind": "issue_review", "project_id": pid, "issue_id": id, "title": format!("待复核：{} · {}", pname, type_label(&ity)), "body": format!("{} 提交回执：{}", mn, nr), "next_step": "复核",
                        "event_key": format!("issue_submit_review:{}:{}:{}", s(&id), s(g(&u, "id")), now)}));
                }
            }
        }
        return o(json(json!({"ok": true, "status": "review"})));
    }

    if act == "/review" && m == "POST" {
        if !can(&me, "issue.review") { return o(bad("当前角色没有「复核」权限", 403)); }
        if ists != "review" { return o(wrong("review")); }
        // 复核时可以直接带上定责
        let any_judge = ["resp_type", "cause", "resp_user_id", "resp_party", "design_task_id"].iter().any(|k| has(&b, k));
        let (rt, cause, mut ruid, mut rparty, mut dtask) = judge_fields(&i, &b);
        if any_judge {
            let cid = g(&pr, "customer_id");
            let (u2, p2, t2) = infer_resp(db, cid, &rt, &ruid, &rparty, &dtask)?;
            ruid = u2; rparty = p2; dtask = t2;
        }
        let pv = g(&b, "pass");
        let pass = pv == &json!(true) || (pv.is_number() && n(pv) == 1.0) || pv.as_str() == Some("true");
        let nt = note("note", 500);
        // v2.18：先把全部校验做完，再写库；校验失败 400 时不留下定责脏写或日志
        if pass {
            if rt.is_empty() || cause.is_empty() { return o(bad400("复核通过前请先定责：选择责任方并填写原因")); }
        } else if nt.is_empty() {
            return o(bad400("退回请写明原因"));
        }
        if any_judge {
            db.run("UPDATE issues SET resp_type=?,resp_user_id=?,resp_party=?,cause=?,design_task_id=?,updated_at=? WHERE id=?",
                &p![rt, ruid, sn(&rparty), sn(&cause), dtask, now, id])?;
            let txt = format!("定责：{} · {}", if rt.is_empty() { "未定".to_string() } else { resp_label(&rt) }, cause);
            log(db, &id, "judge", &me, &ists, &ists, &json!(txt), &now)?;
        }
        if pass {
            db.run("UPDATE issues SET status='closed', result=?, closed_by=?, closed_at=?, updated_at=? WHERE id=?", &p![or(g(&i, "result"), json!(nt)), mid, now, now, id])?;
            log(db, &id, "review_pass", &me, "review", "closed", &json!(nt), &now)?;
            audit_s(db, &me, "issue", &id, "review_pass", "待复核", "已关闭", &nt)?;
            let mut msgs = vec![];
            if truthy(g(&i, "created_by")) { msgs.push(json!({"to_id": g(&i, "created_by"), "kind": "issue_close", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已关闭", pname, type_label(&ity)), "body": "复核通过，问题已关闭", "next_step": "知悉", "event_key": format!("issue_close:{}:{}", s(&id), now)})); }
            fire(db, Some(ev(&id, &pr, "issue_close", &now, json!({"summary": format!("复核通过并关闭：{}", type_label(&ity)), "from_val": "待复核", "to_val": "已关闭"}))), &msgs);
            return o(json(json!({"ok": true, "status": "closed"})));
        }
        db.run("UPDATE issues SET status='working', updated_at=? WHERE id=?", &p![now, id])?;
        log(db, &id, "review_return", &me, "review", "working", &json!(nt), &now)?;
        audit_s(db, &me, "issue", &id, "review_return", "待复核", "处理中", &nt)?;
        let mut msgs = vec![];
        if truthy(&ia) { msgs.push(json!({"to_id": ia, "kind": "issue_return", "project_id": pid, "issue_id": id, "title": format!("{} · {} 复核退回", pname, type_label(&ity)), "body": format!("退回原因：{}", nt), "next_step": "处理", "event_key": format!("issue_return:{}:{}", s(&id), now)})); }
        fire(db, Some(ev(&id, &pr, "issue_return", &now, json!({"risk": 1, "summary": format!("复核退回：{}（{}）", type_label(&ity), nt), "from_val": "待复核", "to_val": "处理中"}))), &msgs);
        return o(json(json!({"ok": true, "status": "working"})));
    }

    if act == "/close" && m == "POST" {
        if !can(&me, "issue.close") { return o(bad("当前角色没有「关闭问题单」权限", 403)); }
        if ists == "closed" { return o(bad400("问题单已经是关闭状态")); }
        let result = note("result", 500);
        if result.is_empty() { return o(bad400("关闭问题单必须填写处理结果")); }
        let any_judge = ["resp_type", "cause", "resp_user_id", "resp_party", "design_task_id"].iter().any(|k| has(&b, k));
        let mut rt = s0(g(&i, "resp_type")); let mut cause = s0(g(&i, "cause"));
        if any_judge {
            let (r2, c2, u2, p2, t2) = judge_fields(&i, &b);
            let (u3, p3, t3) = infer_resp(db, g(&pr, "customer_id"), &r2, &u2, &p2, &t2)?;
            rt = r2; cause = c2;
            db.run("UPDATE issues SET resp_type=?,resp_user_id=?,resp_party=?,cause=?,design_task_id=?,updated_at=? WHERE id=?",
                &p![rt, u3, sn(&p3), sn(&cause), t3, now, id])?;
            let txt = format!("定责：{} · {}", if rt.is_empty() { "未定".to_string() } else { resp_label(&rt) }, cause);
            log(db, &id, "judge", &me, &ists, &ists, &json!(txt), &now)?;
        }
        if rt.is_empty() || cause.is_empty() { return o(bad400("关闭前请先定责：选择责任方并填写原因")); }
        db.run("UPDATE issues SET status='closed', result=?, closed_by=?, closed_at=?, updated_at=? WHERE id=?", &p![result, mid, now, now, id])?;
        let hm = note("handle_mode", 20);
        if opt_in(&hm, &handle_keys()) { db.run("UPDATE issues SET handle_mode=? WHERE id=?", &p![hm, id])?; }
        log(db, &id, "close", &me, &ists, "closed", &json!(result), &now)?;
        audit_s(db, &me, "issue", &id, "close", status_cn(&ist), "已关闭", &result)?;
        let mut msgs = vec![];
        if truthy(g(&i, "created_by")) { msgs.push(json!({"to_id": g(&i, "created_by"), "kind": "issue_close", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已关闭", pname, type_label(&ity)), "body": format!("处理结果：{}", result), "next_step": "知悉", "event_key": format!("issue_close:{}:{}", s(&id), now)})); }
        fire(db, Some(ev(&id, &pr, "issue_close", &now, json!({"summary": format!("关闭问题：{}（{}）", type_label(&ity), result), "from_val": status_cn(&ist), "to_val": "已关闭"}))), &msgs);
        return o(json(json!({"ok": true, "status": "closed"})));
    }

    if act == "/follow" && m == "POST" {
        if !can(&me, "project.edit") && !can(&me, "project.close") { return o(bad("当前角色没有安排遗留问题的权限", 403)); }
        if ists == "closed" { return o(bad400("已关闭的问题无需安排后续，如需跟进请重开")); }
        let oid = n0(g(&b, "follow_owner_id"));
        if oid != 0.0 && !truthy(&db.one("SELECT 1 x FROM employees WHERE user_id=? AND status='active'", &p![num(oid)])?) { return o(bad400("后续负责人须为在职员工")); }
        let due = jslice(&s0(g(&b, "follow_due_at")), 0, Some(10));
        // 处理记录 / 审计里写负责人的真实姓名，不再写用户 ID（如「安排后续：顾岩 / 2027-01-07」）
        let fname = if oid == 0.0 { String::new() } else {
            let nm = s0(g(&db.one("SELECT name FROM users WHERE id=?", &p![num(oid)])?, "name"));
            if nm.is_empty() { format!("员工#{}", fstr(oid)) } else { nm }
        };
        let due_txt = if due.is_empty() { "未定".to_string() } else { due.clone() };
        let who_txt = if fname.is_empty() { "未指定".to_string() } else { fname.clone() };
        db.run("UPDATE issues SET follow_owner_id=?, follow_due_at=?, follow_note=?, updated_at=? WHERE id=?", &p![if oid == 0.0 { V::Null } else { num(oid) }, sn(&due), sn(&jslice(&s0(g(&b, "follow_note")), 0, Some(200))), now, id])?;
        log(db, &id, "follow", &me, &ists, &ists, &json!(format!("安排后续：{} / {}", who_txt, due_txt)), &now)?;
        audit_s(db, &me, "issue", &id, "follow", "", &format!("{} {}", who_txt, due_txt), &s0(g(&b, "follow_note")))?;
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
        if truthy(&ia) { msgs.push(json!({"to_id": ia, "kind": "issue_reopen", "project_id": pid, "issue_id": id, "title": format!("{} · {} 已重开", pname, type_label(&ity)), "body": format!("重开原因：{}", reason), "next_step": "处理", "event_key": format!("issue_reopen:{}:{}", s(&id), now)})); }
        fire(db, Some(ev(&id, &pr, "issue_reopen", &now, json!({"risk": 1, "summary": format!("重开问题：{}（{}）", type_label(&ity), reason), "from_val": "已关闭", "to_val": "处理中"}))), &msgs);
        return o(json(json!({"ok": true, "status": "working"})));
    }
    Ok(None)
}
