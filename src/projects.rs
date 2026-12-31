//! Port of node-ref/src/projects.js (delivery projects, nodes, drawings, handovers, close-prep).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::messaging::{emit_event, notify};
use crate::p;
use crate::rt::*;
use once_cell::sync::Lazy;

static HANDOVER_CHECKLISTS: Lazy<V> = Lazy::new(|| json!({
  "handover": [
    { "key": "contract", "label": "合同资料", "required": true },
    { "key": "address", "label": "地址与交期已确认", "required": true },
    { "key": "payment", "label": "收款/定金状态已登记", "required": true },
    { "key": "legacy", "label": "遗留问题已说明", "required": false }
  ],
  "scheme_ok": [
    { "key": "plan", "label": "方案已确认", "required": true },
    { "key": "quote", "label": "报价/预算已确认", "required": true },
    { "key": "address", "label": "尺寸与交期已核对", "required": true }
  ],
  "accepted": [
    { "key": "install", "label": "安装已完成", "required": true },
    { "key": "issues", "label": "现场问题已提报", "required": true }
  ]
}));
const ARCHIVE_ITEMS: [(&str, &str); 5] = [("contract", "合同资料"), ("drawing", "确认图纸"), ("handover", "交接记录"), ("acceptance", "验收记录"), ("payment", "收款/欠款记录")];
const TEMPLATE_ROLES: [(&str, &str); 6] = [("gm", "总经理"), ("scheme", "方案"), ("detail", "深化"), ("hw", "后端"), ("butler", "交付"), ("finance", "财务")];

fn checklist_for(stage: &V) -> Vec<V> {
    let k = match stage.as_str() { Some(k) => k, None => return vec![] };
    arr(g(&HANDOVER_CHECKLISTS, k)).iter().map(|c| merge(c, json!({"checked": false}))).collect()
}
/// dueAfter(days): today (Beijing) + default days of the stage
fn due_after(days: &V) -> String { day_cn(-(n0(days).trunc())) }
pub(crate) fn parse_wf(x: &V) -> Option<V> {
    let w = jparse(&s(x)).ok()?;
    if !w.is_object() && !w.is_array() { return None; }
    if g(&w, "stages").as_array().map(|a| !a.is_empty()).unwrap_or(false) { Some(w) } else { None }
}
pub fn workflow(_db: &Db) -> R<V> { Ok(DEFAULT_WORKFLOW().clone()) }
pub fn is_active_employee(db: &Db, uid: &V) -> R<bool> { crate::core::is_active_employee(db, uid) }
pub(crate) fn stage_name(wf: &V, key: &V) -> V {
    let f = arr(g(wf, "stages")).iter().find(|x| eq(g(x, "key"), key) && key.is_string());
    match f { Some(x) if truthy(g(x, "name")) => g(x, "name").clone(), _ => key.clone() }
}
fn sname(wf: &V, key: &V) -> String { s(&stage_name(wf, key)) }
pub(crate) fn idx_of(wf: &V, key: &V) -> i64 { arr(g(wf, "stages")).iter().position(|x| key.is_string() && eq(g(x, "key"), key)).map(|i| i as i64).unwrap_or(-1) }
fn stage_at(wf: &V, i: i64) -> V { if i < 0 { V::Null } else { arr(g(wf, "stages")).get(i as usize).cloned().unwrap_or(V::Null) } }
fn nstages(wf: &V) -> i64 { arr(g(wf, "stages")).len() as i64 }
/// String(v || "").trim().slice(0, max)
fn tr(v: &V, max: i64) -> String { jslice(s0(v).trim(), 0, Some(max)) }
/// String(v || "").slice(0, max)
fn sl(v: &V, max: i64) -> String { jslice(&s0(v), 0, Some(max)) }
/// Number(v) || 0
fn nz(v: &V) -> V { num(n0(v)) }
fn seq(a: &V, b: &V) -> bool { !a.is_null() && a.is_number() == b.is_number() && eq(a, b) }

pub fn load_project(db: &Db, me: &V, id: &V) -> R<V> {
    let pr = db.one("SELECT p.*, c.name cname, c.phone cphone, c.owner_id cowner,
      o.name owner_name, eo.status owner_emp_status, a.name assignee_name, ea.status assignee_status, cb.name created_name
    FROM projects p JOIN customers c ON c.id=p.customer_id
    LEFT JOIN users o ON o.id=p.owner_id LEFT JOIN employees eo ON eo.user_id=p.owner_id
    LEFT JOIN users a ON a.id=p.assignee_id LEFT JOIN employees ea ON ea.user_id=p.assignee_id
    LEFT JOIN users cb ON cb.id=p.created_by
    WHERE p.id=?", &p![id])?;
    if !truthy(&pr) { return Ok(V::Null); }
    let mid = g(me, "id");
    let ids: Vec<V> = match g(me, "scope_ids").as_array() { Some(a) if !a.is_empty() => a.clone(), _ => vec![mid.clone()] };
    let inc = |v: &V| ids.iter().any(|x| seq(x, v));
    let mut visible = can(me, "project.view_all") || can(me, "issue.view_all") || seq(g(&pr, "owner_id"), mid) || seq(g(&pr, "assignee_id"), mid) || seq(g(&pr, "cowner"), mid)
        || seq(g(&pr, "created_by"), mid) || inc(g(&pr, "owner_id")) || inc(g(&pr, "cowner"));
    if !visible && truthy(&db.one("SELECT 1 FROM issues WHERE project_id=? AND (assignee_id=? OR created_by=?) LIMIT 1", &p![id, mid, mid])?) { visible = true; }
    if !visible && truthy(&db.one("SELECT 1 FROM project_handovers WHERE project_id=? AND to_user_id=? AND status='pending' LIMIT 1", &p![id, mid])?) { visible = true; }
    Ok(if visible { pr } else { V::Null })
}

fn validate_close(db: &Db, pr: &V) -> R<Option<String>> {
    let pid = g(pr, "id");
    let open = db.all("SELECT id,type,descr,follow_owner_id,follow_due_at FROM issues WHERE project_id=? AND status<>'closed'", &p![pid])?;
    let nf = open.iter().filter(|i| !truthy(g(i, "follow_owner_id")) || !truthy(g(i, "follow_due_at"))).count();
    if nf > 0 { return Ok(Some(format!("还有 {} 个遗留问题未安排后续（请为每个未关闭问题指定后续负责人和截止日期，或关闭它）", nf))); }
    let ac = db.one("SELECT COUNT(*) n FROM acceptances WHERE project_id=?", &p![pid])?;
    if !truthy(g(&ac, "n")) { return Ok(Some("结案前请先登记验收记录（验收时间、确认人、结果）".into())); }
    let ai = jparse(&s(&or(g(pr, "archive_items"), json!("{}")))).unwrap_or(json!({}));
    let mut missed: Vec<String> = vec![];
    for (k, label) in ARCHIVE_ITEMS {
        let stt = g(&ai, k);
        let sv = g(stt, "status").as_str().unwrap_or("");
        if !truthy(stt) || (sv != "done" && sv != "na") { missed.push(label.to_string()); continue; }
        if sv == "na" && s0(g(stt, "reason")).trim().is_empty() { missed.push(format!("{}（不适用未填原因）", label)); }
    }
    if !missed.is_empty() { return Ok(Some(format!("结案前请逐项确认归档：{}", missed.join("、")))); }
    if g(g(&ai, "drawing"), "status").as_str() == Some("done") && !truthy(&db.one("SELECT id FROM attachments WHERE entity='project' AND entity_id=? AND kind='drawing'", &p![pid])?) {
        return Ok(Some("图纸归档标记为已完成，但系统里没有确认图纸".into()));
    }
    if g(g(&ai, "handover"), "status").as_str() == Some("done") && !truthy(&db.one("SELECT id FROM project_handovers WHERE project_id=? AND status='confirmed'", &p![pid])?) {
        return Ok(Some("交接归档标记为已完成，但系统里没有已确认的交接".into()));
    }
    let contract = n(&or(g(pr, "contract_amount"), json!(0)));
    let outstanding = if contract > 0.0 {
        let paid = db.one("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE project_id=?", &p![pid])?;
        (contract - n(&or(g(&paid, "v"), json!(0)))).max(0.0)
    } else {
        let cu = db.one("SELECT deal_amount,paid_amount FROM customers WHERE id=?", &p![g(pr, "customer_id")])?;
        (n(&or(g(&cu, "deal_amount"), json!(0))) - n(&or(g(&cu, "paid_amount"), json!(0)))).max(0.0)
    };
    if outstanding > 0.5 {
        let bal = n(&or(g(pr, "close_balance_amount"), json!(0)));
        if !(bal > 0.0) { return Ok(Some(format!("还有欠款 ¥{:.2} 未收清，结案前请登记未收金额", outstanding))); }
        if s0(g(pr, "close_balance_reason")).trim().is_empty() { return Ok(Some("结案前请填写欠款原因".into())); }
        if !truthy(g(pr, "close_balance_owner_id")) || !is_active_employee(db, g(pr, "close_balance_owner_id"))? { return Ok(Some("结案前请指定在职的欠款跟进人".into())); }
        if !truthy(g(pr, "close_next_follow_at")) { return Ok(Some("结案前请填写欠款下次跟进日期".into())); }
    }
    Ok(None)
}

const AUTO_SQL: &str = "SELECT u.id FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.active=1 AND (u.role=? OR u.id IN (SELECT user_id FROM user_roles WHERE role_key=?)) ORDER BY u.id LIMIT 1";
const NF: &str = "项目不存在，或你没有权限查看";

fn ho_items(b: &V, base: Vec<V>) -> Vec<V> {
    match g(b, "items").as_array() {
        Some(list) => base.iter().map(|x| {
            let f = list.iter().find(|y| g(y, "key").is_string() && eq(g(y, "key"), g(x, "key"))).cloned().unwrap_or(json!({}));
            merge(x, json!({"checked": truthy(g(&f, "checked")), "na": truthy(g(&f, "na")), "na_reason": sl(g(&f, "na_reason"), 120)}))
        }).collect(),
        None => base,
    }
}
fn labels(v: &[&V]) -> String { v.iter().map(|x| s(g(x, "label"))).collect::<Vec<_>>().join("、") }
fn is_draft(b: &V) -> bool { let d = g(b, "draft"); d == &json!(true) || (d.is_number() && n(d) == 1.0) || d.as_str() == Some("true") }

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let mname = g(&me, "name").clone();
    let mn = s(&mname);
    let ev_base = |pr_id: &V, cust: &V, action: &str, now: &str| json!({"entity": "project", "entity_id": pr_id, "project_id": pr_id, "customer_id": cust,
        "actor_id": mid, "actor_name": mname, "actor_role": g(&me, "role"), "action": action, "created_at": now});

    if p == "/workflow" && m == "GET" { return o(json(json!({"workflow": workflow(db)?, "template": DEFAULT_WORKFLOW()}))); }
    if p == "/workflow" && m == "PUT" { return o(bad("交付流程已固定，不支持修改", 403)); }
    if p == "/workflow/template" && m == "POST" {
        if !can(&me, "role.manage") { return o(bad("只有管理员或有「系统设置」权限的角色能修改交付流程", 403)); }
        let mut roles = load_roles(db, cx.gl, true)?;
        let mut created: Vec<String> = vec![];
        for (key, name) in TEMPLATE_ROLES {
            if truthy(g(&roles, key)) { continue; }
            let bk = match key { "gm" => "manager", "finance" => "finance", _ => "sales" };
            let base = if truthy(g(DEFAULT_PERMS(), bk)) { g(DEFAULT_PERMS(), bk).clone() } else { or(g(DEFAULT_PERMS(), "sales"), json!({})) };
            let perms = merge(&base, or(g(ROLE_PRESETS(), key), json!({})));
            set(&mut roles, key, json!({"key": key, "name": name, "builtin": 0, "perms": perms}));
            created.push(name.to_string());
        }
        if !created.is_empty() { save_roles(db, cx.gl, &roles)?; }
        db.run("INSERT INTO settings(k,v) VALUES('workflow',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![stringify(DEFAULT_WORKFLOW())])?;
        audit_s(db, &me, "workflow", &json!(0), "template", "", &format!("载入推荐模板{}", if created.is_empty() { String::new() } else { format!("，新建岗位：{}", created.join("、")) }), "")?;
        return o(json(json!({"ok": true, "created": created, "workflow": DEFAULT_WORKFLOW()})));
    }

    if p == "/projects" && m == "GET" {
        let scope = cx.req.q("scope").filter(|x| !x.is_empty()).unwrap_or("mine".into());
        let stage = cx.req.q("stage").unwrap_or_default();
        let owner = cx.req.q("owner").map(|x| n0(&json!(x))).unwrap_or(0.0);
        let kw = cx.req.q("q").unwrap_or_default().trim().to_string();
        let wf = workflow(db)?;
        let mut wh = vec!["p.status='active'".to_string()];
        let mut args: Vec<V> = vec![json!(day_cn(0.0))];
        let ids: Vec<V> = match g(&me, "scope_ids").as_array() { Some(a) if !a.is_empty() => a.clone(), _ => vec![mid.clone()] };
        if scope == "mine" {
            let ph = qmarks(ids.len());
            wh.push(format!("(p.owner_id IN ({ph}) OR p.assignee_id IN ({ph}) OR p.created_by IN ({ph}) OR c.owner_id IN ({ph}))", ph = ph));
            for _ in 0..4 { args.extend(ids.iter().cloned()); }
        } else if !can(&me, "project.view_all") { return o(bad("当前角色不能查看全部交付项目", 403)); }
        if !stage.is_empty() { wh.push("p.stage=?".into()); args.push(json!(stage)); }
        if owner != 0.0 { wh.push("p.owner_id=?".into()); args.push(num(owner)); }
        if !kw.is_empty() { wh.push("(p.name LIKE ? OR c.name LIKE ? OR p.ref_no LIKE ?)".into()); for _ in 0..3 { args.push(json!(format!("%{}%", kw))); } }
        let rows = db.all(&format!("SELECT p.id,p.name,p.stage,p.status,p.due_date,p.next_step,p.updated_at,p.customer_id,p.owner_id,p.assignee_id,
        p.workflow,
        c.name cname, o.name owner_name, a.name assignee_name,
        (SELECT COUNT(*) FROM issues i WHERE i.project_id=p.id AND i.status<>'closed') open_issues,
        (SELECT COUNT(*) FROM issues i WHERE i.project_id=p.id AND i.status<>'closed' AND i.type LIKE '%补件%') open_parts,
        (SELECT MAX(planned_at) FROM project_nodes n WHERE n.project_id=p.id AND n.done_at IS NULL AND n.planned_at IS NOT NULL) next_plan,
        (SELECT COUNT(*) FROM project_nodes n WHERE n.project_id=p.id AND n.done_at IS NULL AND n.planned_at IS NOT NULL AND substr(n.planned_at,1,10)<?) overdue
      FROM projects p JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users o ON o.id=p.owner_id LEFT JOIN users a ON a.id=p.assignee_id
      WHERE {} ORDER BY p.updated_at DESC, p.id DESC LIMIT 300", wh.join(" AND ")), &args)?;
        let out: Vec<V> = rows.iter().map(|r| {
            let rwf = parse_wf(g(r, "workflow")).unwrap_or(wf.clone());
            let stg = stage_at(&rwf, idx_of(&rwf, g(r, "stage")));
            let cur = if truthy(g(r, "assignee_name")) { g(r, "assignee_name").clone() } else { or(g(r, "owner_name"), json!("")) };
            merge(r, json!({"stage_name": stage_name(&rwf, g(r, "stage")), "stage_role": or(g(&stg, "role"), json!("")), "current_assignee_name": cur}))
        }).collect();
        return o(json(json!({"rows": out, "workflow": wf})));
    }

    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/projects$", &p), m == "POST") {
        if !can(&me, "project.create") { return o(bad("当前角色没有「创建交付项目」权限", 403)); }
        let cid = cap_n(&mm, 1);
        let c = db.one("SELECT id,name,phone,owner_id FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let b = cx.body();
        let name = tr(g(&b, "name"), 40); let addr = tr(g(&b, "install_address"), 120);
        let owner_id = nz(g(&b, "owner_id"));
        if name.is_empty() { return o(bad400("请填项目名称")); }
        if addr.is_empty() { return o(bad400("请填安装地址")); }
        if !truthy(&owner_id) { return o(bad400("请选择交付负责人")); }
        if !is_active_employee(db, &owner_id)? { return o(bad400("交付负责人不存在或已离职")); }
        let idem = jslice(cx.req.header("idem-key").unwrap_or(""), 0, Some(64));
        if !idem.is_empty() {
            let ex = db.one("SELECT id FROM projects WHERE idem_key=?", &p![idem])?;
            if truthy(&ex) { return o(json(json!({"ok": true, "duplicate": true, "id": g(&ex, "id")}))); }
        }
        let wf = workflow(db)?;
        let st0 = stage_at(&wf, 0);
        let now = now_cn();
        let due = if truthy(g(&b, "due_date")) { json!(jslice(&s(g(&b, "due_date")), 0, Some(10))) } else { V::Null };
        let r = db.run("INSERT INTO projects(customer_id,name,install_address,ref_no,owner_id,stage,due_date,handover_note,assignee_id,workflow,idem_key,created_by,created_at,updated_at,stage_due_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            &p![cid, name, addr, sn(&tr(g(&b, "ref_no"), 40)), owner_id, g(&st0, "key"), due, sn(&tr(g(&b, "handover_note"), 500)), owner_id, stringify(&wf), sn(&idem), mid, now, now, due_after(g(&st0, "days"))])?;
        let id = rid(&r);
        db.run("UPDATE projects SET next_step=? WHERE id=?", &p![g(&st0, "name"), id])?;
        if truthy(g(&b, "drawing_key")) {
            let dk = s(g(&b, "drawing_key"));
            db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('project',?,'drawing',1,?,?,?,?,?,?,?)",
                &p![id, dk, or(g(&b, "drawing_mime"), json!("image/jpeg")), nz(g(&b, "drawing_size")), "创建时上传", mid, mname, now])?;
            db.run("UPDATE projects SET drawing_version=1, drawing_key=? WHERE id=?", &p![dk, id])?;
        }
        let hn = if truthy(g(&b, "handover_note")) { format!("：{}", jslice(&s(g(&b, "handover_note")), 0, Some(200))) } else { String::new() };
        db.run("INSERT INTO project_nodes(project_id,kind,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)", &p![id, "create", format!("创建交付项目{}", hn), mid, mname, now])?;
        audit(db, &me, "project", &id, "create", g(&c, "name"), &json!(name), &json!(""))?;
        emit_event(db, &merge(&ev_base(&id, &cid, "create", &now), json!({"summary": format!("创建交付项目：{}", name), "to_val": g(&st0, "name"), "next_step": g(&st0, "name")})));
        return o(json(json!({"ok": true, "id": id})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)$", &p), m == "GET") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        let pid = g(&pr, "id");
        let wf = match parse_wf(g(&pr, "workflow")) { Some(w) => w, None => workflow(db)? };
        let pays = db.all("SELECT id,pay_date,amount,method,kind,note,created_at FROM payments WHERE project_id=? ORDER BY pay_date, id", &p![pid])?;
        let order_paid: f64 = pays.iter().fold(0.0, |a, r| a + n(&or(g(r, "amount"), json!(0))));
        let nodes = db.all("SELECT * FROM project_nodes WHERE project_id=? ORDER BY id DESC", &p![pid])?;
        let atts = db.all("SELECT id,kind,version,key,mime,size,note,uploaded_name,created_at FROM attachments WHERE entity='project' AND entity_id=? ORDER BY id DESC", &p![pid])?;
        let can_cost = can(&me, "issue.cost");
        let issues_raw = db.all("SELECT i.id,i.type,i.descr,i.status,i.assignee_id,i.helper_id,i.due_at,i.part,i.qty,i.follow_owner_id,i.follow_due_at,i.follow_note,
        i.room,i.cabinet,i.source_stage,i.cause,i.handle_mode,i.resp_type,i.resp_user_id,i.resp_party,i.cost_estimate,i.cost_final,i.cost_bearer,i.cost_settled,i.to_factory_account,i.in_project_cost,i.part_id,i.design_task_id,i.created_at,
        u.name assignee_name,uh.name helper_name,ur.name resp_user_name,
        (SELECT COUNT(*) FROM attachments at WHERE at.entity='issue' AND at.entity_id=i.id AND at.kind='photo') photo_count
        FROM issues i LEFT JOIN users u ON u.id=i.assignee_id LEFT JOIN users uh ON uh.id=i.helper_id LEFT JOIN users ur ON ur.id=i.resp_user_id WHERE i.project_id=? ORDER BY i.id DESC", &p![pid])?;
        let issues: Vec<V> = issues_raw.into_iter().map(|r| {
            if can_cost { r } else {
                let mut m = r;
                for k in ["cost_estimate", "cost_final", "cost_bearer", "cost_settled", "to_factory_account", "in_project_cost"] { set(&mut m, k, V::Null); }
                m
            }
        }).collect();
        let icost = db.one("SELECT COALESCE(SUM(CASE WHEN in_project_cost=1 THEN COALESCE(cost_final,0) ELSE 0 END),0) v, COUNT(*) n FROM issues WHERE project_id=?", &p![pid])?; 
        let accepts = db.all("SELECT * FROM acceptances WHERE project_id=? ORDER BY id DESC", &p![pid])?;
        let handovers = db.all("SELECT * FROM project_handovers WHERE project_id=? ORDER BY id DESC", &p![pid])?;
        let mut cur_key = g(&stage_at(&wf, 0), "key").clone(); let mut cur_start = g(&pr, "created_at").clone(); let mut cur_actor = V::Null;
        let mut times: Vec<V> = vec![];
        for nd in nodes.iter().rev() {
            let k = g(nd, "kind").as_str().unwrap_or("");
            if (k == "stage" || k == "correct") && truthy(g(nd, "to_stage")) {
                if truthy(&cur_key) { times.push(json!({"stage_key": cur_key, "started_at": cur_start, "ended_at": g(nd, "created_at"), "actor_name": cur_actor})); }
                cur_key = g(nd, "to_stage").clone(); cur_start = g(nd, "created_at").clone(); cur_actor = or(g(nd, "actor_name"), V::Null);
            }
        }
        if truthy(&cur_key) { times.push(json!({"stage_key": cur_key, "started_at": cur_start, "ended_at": null, "actor_name": cur_actor})); }
        for t in times.iter_mut() { let nm = stage_name(&wf, g(t, "stage_key")); set(t, "stage_name", nm); }
        let cl = checklist_for(g(&pr, "stage"));
        let ix = idx_of(&wf, g(&pr, "stage"));
        let next = stage_at(&wf, ix + 1);
        let hos: Vec<V> = handovers.iter().map(|h| merge(h, json!({"checklist": jparse(&s(g(h, "checklist_json"))).unwrap_or(V::Null)}))).collect();
        let project = merge(&pr, json!({"stage_name": stage_name(&wf, g(&pr, "stage")), "stage_index": ix}));
        let req_ho = !cl.is_empty() && truthy(&next);
        return o(json(json!({"project": project, "workflow": wf, "stage_checklist": cl, "require_handover": req_ho, "stage_times": times,
            "nodes": nodes, "attachments": atts, "issues": issues, "acceptances": accepts, "payments": pays, "order_paid": num(order_paid), "handovers": hos,
            "issue_cost": if can_cost { json!({"total": num(n0(g(&icost, "v"))), "n": or(g(&icost, "n"), json!(0))}) } else { V::Null }})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/acceptance$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.edit") && !can(&me, "project.close") { return o(bad("当前角色没有登记验收的权限", 403)); }
        let b = cx.body();
        let result = tr(g(&b, "result"), 500);
        if result.is_empty() { return o(bad400("请填写验收结果")); }
        let has_legacy = truthy(g(&b, "has_legacy"));
        let legacy = tr(g(&b, "legacy_note"), 300);
        if has_legacy && legacy.is_empty() { return o(bad400("带遗留问题请写明遗留说明")); }
        let now = now_cn();
        let at = sl(g(&b, "at"), 10);
        let pid = g(&pr, "id").clone();
        let r = db.run("INSERT INTO acceptances(project_id,at,confirmed_by,result,has_legacy,legacy_note,photo_key,by_id,by_name,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)", &p![pid, if at.is_empty() { jslice(&now, 0, Some(10)) } else { at }, sn(&tr(g(&b, "confirmed_by"), 40)), result, if has_legacy { 1 } else { 0 }, sn(&legacy),
            sn(s0(g(&b, "photo_key")).trim()), mid, mname, now])?;
        audit_s(db, &me, "project", &pid, "acceptance", "", &result, &legacy)?;
        let _ = (|| -> R<()> {
            let cu = db.one("SELECT owner_id,name FROM customers WHERE id=?", &p![g(&pr, "customer_id")])?;
            let owner = if truthy(g(&cu, "owner_id")) { g(&cu, "owner_id").clone() } else { mid.clone() };
            crate::tasks::spawn_auto_tasks(db, "acceptance_done", &json!({"owner_id": owner, "customer_id": g(&pr, "customer_id"), "project_id": pid, "created_by": mid,
                "note": format!("客户「{}」已验收（{}），请检查尾款", if truthy(&cu) { s(g(&cu, "name")) } else { String::new() }, result)}), &now)?;
            Ok(())
        })();
        emit_event(db, &merge(&ev_base(&pid, g(&pr, "customer_id"), "acceptance", &now), json!({
            "summary": format!("登记验收：{}{}", result, if has_legacy { format!("（遗留：{}）", legacy) } else { String::new() }), "risk": if has_legacy { 1 } else { 0 }})));
        return o(json(json!({"ok": true, "id": rid(&r)})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)$", &p), m == "PATCH") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        let b = cx.body();
        // v2.18：改 contract_amount 单独查 finance.write_contract || is_top，防止方案 / 深化（有 project.edit）越权改合同金额
        let has_ca = has(&b, "contract_amount");
        if has_ca && !(can(&me, "finance.write_contract") || crate::core::is_top(&me)) { return o(bad("当前角色没有「设置合同金额」权限", 403)); }
        let can_edit = can(&me, "project.edit");
        let other_fields = has(&b, "name") || has(&b, "install_address") || has(&b, "ref_no") || has(&b, "due_date") || has(&b, "handover_note") || has(&b, "stage_due_at") || has(&b, "stage_due_reason") || has(&b, "installer_name") || has(&b, "installer_phone") || has(&b, "install_at") || has(&b, "owner_id");
        if !can_edit && (!has_ca || other_fields) { return o(bad("当前角色没有「编辑交付项目」权限", 403)); }
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        for (k, max) in [("name", 40), ("install_address", 120), ("ref_no", 40), ("due_date", 10), ("handover_note", 500), ("stage_due_at", 10), ("stage_due_reason", 200), ("installer_name", 40), ("installer_phone", 30), ("install_at", 20)] {
            if has(&b, k) { sets.push(format!("{}=?", k)); args.push(sn(&jslice(s(g(&b, k)).trim(), 0, Some(max)))); }
        }
        if has(&b, "owner_id") {
            let oid = n(g(&b, "owner_id"));
            if oid.is_nan() || !is_active_employee(db, &num(oid))? { return o(bad400("负责人不存在或已离职")); }
            sets.push("owner_id=?".into()); args.push(num(oid));
        }
        if has_ca {
            let ca = n(g(&b, "contract_amount"));
            if !ca.is_finite() || ca < 0.0 { return o(bad400("合同金额不合法")); }
            sets.push("contract_amount=?".into()); args.push(num(ca));
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        sets.push("updated_at=?".into()); args.push(json!(now_cn())); args.push(g(&pr, "id").clone());
        db.run(&format!("UPDATE projects SET {} WHERE id=?", sets.join(",")), &args)?;
        let to = if g(&b, "name").is_null() { g(&pr, "name").clone() } else { g(&b, "name").clone() };
        audit(db, &me, "project", g(&pr, "id"), "edit", g(&pr, "name"), &to, &json!(""))?;
        return o(json(json!({"ok": true})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/cancel$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.cancel") { return o(bad("当前角色没有「取消项目」权限", 403)); }
        let b = cx.body(); let reason = s0(g(&b, "reason")).trim().to_string();
        if reason.is_empty() { return o(bad400("取消项目必须填写原因")); }
        let now = now_cn(); let r200 = jslice(&reason, 0, Some(200));
        db.run("UPDATE projects SET status='cancelled', cancel_reason=?, updated_at=? WHERE id=?", &p![r200, now, g(&pr, "id")])?;
        db.run("INSERT INTO project_nodes(project_id,kind,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)", &p![g(&pr, "id"), "note", format!("取消项目：{}", r200), mid, mname, now])?;
        audit(db, &me, "project", g(&pr, "id"), "cancel", g(&pr, "name"), &json!(""), &json!(reason))?;
        return o(json(json!({"ok": true})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/stage$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if g(&pr, "status").as_str() != Some("active") { return o(bad400("项目已取消，不能再推进")); }
        let wf = match parse_wf(g(&pr, "workflow")) { Some(w) => w, None => workflow(db)? };
        let b = cx.body();
        let pid = g(&pr, "id").clone(); let pstage = g(&pr, "stage").clone();
        let to = json!(s0(g(&b, "to"))); let from = idx_of(&wf, &pstage); let ti = idx_of(&wf, &to);
        if ti < 0 { return o(bad400("目标阶段不存在")); }
        if ti == from { return o(bad400("项目已经在这个阶段")); }
        let forward = ti == from + 1;
        let breason = s0(g(&b, "reason")).trim().to_string();
        if forward && pstage.as_str().map(|k| truthy(g(&HANDOVER_CHECKLISTS, k))).unwrap_or(false) {
            let ok = db.one("SELECT 1 x FROM project_handovers WHERE project_id=? AND from_stage=? AND to_stage=? AND status='confirmed' LIMIT 1", &p![pid, pstage, to])?;
            if !truthy(&ok) {
                if !can(&me, "project.correct") { return o(bad400("该阶段需要先发起并完成交接（接收人确认）后才能推进；或由有「更正」权限的人填写原因直接推进")); }
                if breason.is_empty() { return o(bad400("跳过交接直接推进必须填写原因")); }
            }
        }
        if !forward && !can(&me, "project.correct") { return o(bad("只有有「更正阶段」权限的人才能跳阶或回退", 403)); }
        if !forward && breason.is_empty() { return o(bad400("跳阶或回退必须填写原因")); }
        if !can(&me, "project.advance") { return o(bad("当前角色没有「推进阶段」权限", 403)); }
        let last = ti == nstages(&wf) - 1;
        if forward && last && !can(&me, "project.close") && !can(&me, "project.correct") { return o(bad("当前角色没有「结案」权限（交付/店长/管理员具备）", 403)); }
        if last { if let Some(e) = validate_close(db, &pr)? { return o(bad400(&e)); } }
        let need = g(&stage_at(&wf, from), "require").clone();
        if forward && need.as_str() == Some("drawing") && !truthy(&db.one("SELECT id FROM attachments WHERE entity='project' AND entity_id=? AND kind='drawing'", &p![pid])?) {
            return o(bad400(&format!("「{}」阶段必须先上传确认图纸及版本，才能推进", sname(&wf, &pstage))));
        }
        let tstage = stage_at(&wf, ti);
        let mut assignee = if can(&me, "project.assign") { nz(g(&b, "assignee_id")) } else { json!(0) };
        if !truthy(&assignee) && !last {
            let nr = g(&tstage, "role");
            if truthy(nr) { let auto = db.one(AUTO_SQL, &p![nr, nr])?; if truthy(&auto) { assignee = num(n(g(&auto, "id"))); } }
            if !truthy(&assignee) { assignee = or(g(&pr, "owner_id"), json!(0)); }
        }
        if !last && !truthy(&assignee) { return o(bad400("请选择下一步负责人")); }
        if truthy(&assignee) && !is_active_employee(db, &assignee)? { return o(bad400("下一步负责人不存在或已离职")); }
        let now = now_cn(); let note = tr(g(&b, "note"), 500); let reason = jslice(&breason, 0, Some(200));
        let to_name = sname(&wf, &to); let from_name = sname(&wf, &pstage);
        let mut next_step = tr(g(&b, "next_step"), 60); if next_step.is_empty() { next_step = to_name.clone(); }
        let stage_due = if truthy(g(&b, "stage_due_at")) { json!(jslice(&s(g(&b, "stage_due_at")), 0, Some(10))) } else if last { V::Null } else { json!(due_after(g(&tstage, "days"))) };
        let sdr = if truthy(g(&b, "stage_due_reason")) { json!(jslice(s(g(&b, "stage_due_reason")).trim(), 0, Some(200))) } else { V::Null };
        db.run("UPDATE projects SET stage=?, assignee_id=?, next_step=?, updated_at=?, stage_due_at=?, stage_due_reason=? WHERE id=?",
            &p![to, if last { V::Null } else { assignee.clone() }, if last { V::Null } else { json!(next_step) }, now, if last { V::Null } else { stage_due }, sdr, pid])?;
        let kind = if forward { "stage" } else { "correct" };
        db.run("INSERT INTO project_nodes(project_id,kind,note,from_stage,to_stage,reason,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            &p![pid, kind, sn(&note), pstage, to, sn(&reason), mid, mname, now])?;
        audit_s(db, &me, "project", &pid, kind, &from_name, &to_name, if reason.is_empty() { &note } else { &reason })?;
        let hw = nz(g(&b, "hw_assignee_id"));
        let mut auto_issue = V::Null;
        let _ = (|| -> R<()> {
            if forward && g(&tstage, "role").as_str() == Some("hw") && truthy(&hw) && is_active_employee(db, &hw)? {
                let ir = db.run("INSERT INTO issues(project_id,type,descr,status,assignee_id,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?)", &p![pid, "到货/五金", format!("待跟进到货/五金（{}）", to_name), "assigned", hw, mid, now, now])?;
                auto_issue = rid(&ir);
                db.run("INSERT INTO issue_logs(issue_id,action,actor_id,actor_name,note,from_status,to_status,created_at) VALUES(?,?,?,?,?,?,?,?)",
                    &p![auto_issue, "create", mid, mname, "下单完成自动派给后端", V::Null, "assigned", now])?;
            }
            Ok(())
        })();
        emit_event(db, &merge(&ev_base(&pid, g(&pr, "customer_id"), kind, &now), json!({
            "summary": format!("{}{} → {}{}", if forward { "推进：" } else { "更正：" }, from_name, to_name, if note.is_empty() { String::new() } else { format!("（{}）", note) }),
            "from_val": from_name, "to_val": to_name, "next_step": if last { V::Null } else { json!(next_step) }, "assignee_id": if last { V::Null } else { assignee.clone() },
            "risk": if !forward && !reason.is_empty() { 1 } else { 0 }})));
        let pname = s(g(&pr, "name"));
        if !last && truthy(&assignee) {
            notify(db, &json!({"to_id": assignee, "kind": "project_advance", "project_id": pid, "title": format!("{} → {}", pname, to_name),
                "body": format!("{} 把「{}」推进到「{}」，下一步：{}", mn, pname, to_name, next_step), "next_step": "推进 / 处理",
                "event_key": format!("project_advance:{}:{}:{}:{}", s(&pid), s(&to), s(&assignee), now)}));
        }
        if truthy(&auto_issue) && truthy(&hw) {
            notify(db, &json!({"to_id": hw, "kind": "issue_pending", "project_id": pid, "issue_id": auto_issue, "title": format!("{} · 到货/五金", pname),
                "body": format!("{} 下单完成，请跟到货/补件", mn), "next_step": "接单", "event_key": format!("auto_hw:{}:{}", s(&auto_issue), s(&hw))}));
        }
        return o(json(json!({"ok": true, "stage": to, "auto_issue_id": auto_issue})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/nodes$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.edit") { return o(bad("当前角色没有「编辑交付项目」权限", 403)); }
        let b = cx.body();
        let kind = s0(g(&b, "kind"));
        if !["shipping", "install", "note"].contains(&kind.as_str()) { return o(bad400("节点类型不对")); }
        let d10 = |k: &str| -> String { if truthy(g(&b, k)) { jslice(&s(g(&b, k)), 0, Some(10)) } else { String::new() } };
        let planned = d10("planned_at"); let done = d10("done_at");
        let (hp, hd) = (truthy(g(&b, "planned_at")), truthy(g(&b, "done_at")));
        if kind != "note" && !hp && !hd { return o(bad400("计划日期和实际完成时间至少填一个")); }
        let note = tr(g(&b, "note"), 500);
        if kind == "note" && note.is_empty() { return o(bad400("备注不能为空")); }
        let now = now_cn();
        let pv = if hp { json!(planned) } else { V::Null }; let dv = if hd { json!(done) } else { V::Null };
        let r = db.run("INSERT INTO project_nodes(project_id,kind,planned_at,done_at,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)",
            &p![g(&pr, "id"), kind, pv, dv, sn(&note), mid, mname, now])?;
        db.run("UPDATE projects SET updated_at=? WHERE id=?", &p![now, g(&pr, "id")])?;
        audit_s(db, &me, "project", g(&pr, "id"), &kind, "", &format!("{}{}", planned, if !done.is_empty() { format!(" 完成 {}", done) } else { String::new() }), &note)?;
        let label = match kind.as_str() { "shipping" => "送货", "install" => "安装", _ => "备注" };
        let summary = if kind == "note" { format!("现场备注：{}", note) } else {
            format!("{}{}{}{}", label, if !done.is_empty() { format!("已完成 {}", done) } else { String::new() },
                if !planned.is_empty() { if !done.is_empty() { format!("（计划 {}）", planned) } else { format!("计划 {}", planned) } } else { String::new() },
                if note.is_empty() { String::new() } else { format!("：{}", note) })
        };
        emit_event(db, &merge(&ev_base(g(&pr, "id"), g(&pr, "customer_id"), &format!("node_{}", kind), &now), json!({"summary": summary, "to_val": if !done.is_empty() { "完成".to_string() } else { planned.clone() }})));
        return o(json(json!({"ok": true, "id": rid(&r)})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/drawings$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.drawing") { return o(bad("当前角色没有「发布确认图纸」权限", 403)); }
        let b = cx.body();
        let key = s0(g(&b, "key"));
        if key.is_empty() { return o(bad400("请先上传图纸")); }
        if !truthy(&db.one("SELECT key FROM photos WHERE key=? UNION SELECT photo_key FROM deliveries WHERE photo_key=?", &p![key, key])?) { return o(bad400("图纸文件不存在，请重新上传")); }
        let reason = tr(g(&b, "note"), 200);
        let dv = n0(g(&pr, "drawing_version"));
        if dv > 0.0 && reason.is_empty() { return o(bad400("更新图纸必须写明变更原因")); }
        let now = now_cn(); let ver = dv + 1.0; let pid = g(&pr, "id");
        db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('project',?,'drawing',?,?,?,?,?,?,?,?)",
            &p![pid, num(ver), key, or(g(&b, "mime"), json!("image/jpeg")), nz(g(&b, "size")), if reason.is_empty() { "首版".to_string() } else { reason.clone() }, mid, mname, now])?;
        db.run("UPDATE projects SET drawing_version=?, drawing_key=?, updated_at=? WHERE id=?", &p![num(ver), key, now, pid])?;
        db.run("INSERT INTO project_nodes(project_id,kind,note,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)",
            &p![pid, "drawing", format!("确认图纸 V{}{}", fstr(ver), if reason.is_empty() { String::new() } else { format!("：{}", reason) }), mid, mname, now])?;
        let fromv = if dv != 0.0 { format!("V{}", fstr(dv)) } else { String::new() };
        audit_s(db, &me, "project", pid, "drawing", &fromv, &format!("V{}", fstr(ver)), &reason)?;
        emit_event(db, &merge(&ev_base(pid, g(&pr, "customer_id"), "drawing", &now), json!({
            "summary": format!("确认图纸更新为 V{}{}", fstr(ver), if reason.is_empty() { String::new() } else { format!("（{}）", reason) }), "from_val": fromv, "to_val": format!("V{}", fstr(ver))})));
        return o(json(json!({"ok": true, "version": num(ver)})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/handover$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if g(&pr, "status").as_str() != Some("active") { return o(bad400("项目已取消")); }
        if !can(&me, "project.advance") && !can(&me, "project.edit") { return o(bad("当前角色没有发起交接的权限", 403)); }
        let b = cx.body();
        let wf = match parse_wf(g(&pr, "workflow")) { Some(w) => w, None => workflow(db)? };
        let pid = g(&pr, "id").clone(); let pstage = g(&pr, "stage").clone();
        let ti = idx_of(&wf, &pstage) + 1;
        if ti >= nstages(&wf) { return o(bad400("已是最后阶段，无需交接")); }
        let tstage = stage_at(&wf, ti);
        let mut to_uid = if can(&me, "project.assign") { nz(g(&b, "to_user_id")) } else { json!(0) };
        if !truthy(&to_uid) {
            let nr = g(&tstage, "role");
            if truthy(nr) { let auto = db.one(AUTO_SQL, &p![nr, nr])?; if truthy(&auto) { to_uid = num(n(g(&auto, "id"))); } }
        }
        if !truthy(&to_uid) { return o(bad400("请选择接收人（未匹配到下一岗位的在职员工）")); }
        if !is_active_employee(db, &to_uid)? { return o(bad400("接收人须为在职员工")); }
        let to_user = db.one("SELECT name FROM users WHERE id=?", &p![to_uid])?;
        let tname = s0(g(&to_user, "name"));
        let base = checklist_for(&pstage);
        if base.is_empty() { return o(bad400("当前阶段没有配置交接清单")); }
        let items = ho_items(&b, base);
        let nnr: Vec<&V> = items.iter().filter(|x| truthy(g(x, "na")) && s0(g(x, "na_reason")).trim().is_empty()).collect();
        if !nnr.is_empty() { return o(bad400(&format!("标记「不适用」请填写原因：{}", labels(&nnr)))); }
        let draft = is_draft(&b);
        let missing: Vec<&V> = items.iter().filter(|x| truthy(g(x, "required")) && !truthy(g(x, "checked")) && !truthy(g(x, "na"))).collect();
        if !draft && !missing.is_empty() { return o(bad400(&format!("还有必填资料未核对：{}（可先暂存草稿）", labels(&missing)))); }
        let now = now_cn();
        let note = tr(g(&b, "note"), 300);
        let r = db.run("INSERT INTO project_handovers(project_id,from_user_id,from_name,to_user_id,to_name,from_stage,to_stage,checklist_json,status,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            &p![pid, mid, mname, to_uid, tname, pstage, g(&tstage, "key"), stringify(&json!(items)), if draft { "draft" } else { "pending" }, sn(&note), now])?;
        let hid = rid(&r);
        db.run("INSERT INTO project_nodes(project_id,kind,note,from_stage,to_stage,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)",
            &p![pid, "note", format!("发起交接 → {}", tname), pstage, g(&tstage, "key"), mid, mname, now])?;
        audit_s(db, &me, "project", &pid, "handover_request", &sname(&wf, &pstage), &tname, &note)?;
        if !draft {
            notify(db, &json!({"to_id": to_uid, "kind": "handover_pending", "project_id": pid, "title": format!("待接收交接：{}", s(g(&pr, "name"))),
                "body": format!("{} 向你发起交接（{} → {}），请核对资料后确认", mn, sname(&wf, &pstage), sname(&wf, g(&tstage, "key"))), "next_step": "确认交接", "event_key": format!("handover:{}:{}", s(&hid), s(&to_uid))}));
        }
        return o(json(json!({"ok": true, "id": hid})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/handover/(\d+)$", &p), m == "PUT") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        let hid = cap_n(&mm, 2);
        let h = db.one("SELECT * FROM project_handovers WHERE id=? AND project_id=?", &p![hid, g(&pr, "id")])?;
        if !truthy(&h) { return o(bad("交接记录不存在", 404)); }
        if g(&h, "status").as_str() != Some("draft") { return o(bad400("只有草稿可以修改")); }
        if !seq(g(&h, "from_user_id"), &mid) && !can(&me, "project.correct") { return o(bad("只能修改自己发起的交接草稿", 403)); }
        let b = cx.body();
        let items = ho_items(&b, checklist_for(g(&h, "from_stage")));
        let nnr: Vec<&V> = items.iter().filter(|x| truthy(g(x, "na")) && s0(g(x, "na_reason")).trim().is_empty()).collect();
        if !nnr.is_empty() { return o(bad400(&format!("标记「不适用」请填写原因：{}", labels(&nnr)))); }
        let draft = is_draft(&b);
        if !draft {
            let missing: Vec<&V> = items.iter().filter(|x| truthy(g(x, "required")) && !truthy(g(x, "checked")) && !truthy(g(x, "na"))).collect();
            if !missing.is_empty() { return o(bad400(&format!("还有必填资料未核对：{}", labels(&missing)))); }
        }
        let note = if truthy(g(&b, "note")) { s(g(&b, "note")) } else { s0(g(&h, "note")) };
        db.run("UPDATE project_handovers SET checklist_json=?, status=?, note=? WHERE id=?", &p![stringify(&json!(items)), if draft { "draft" } else { "pending" }, jslice(&note, 0, Some(300)), hid])?;
        if !draft && truthy(g(&h, "to_user_id")) {
            notify(db, &json!({"to_id": g(&h, "to_user_id"), "kind": "handover_pending", "project_id": g(&pr, "id"), "title": format!("待接收交接：{}", s(g(&pr, "name"))),
                "body": format!("{} 已提交交接，请核对资料后确认", mn), "next_step": "确认交接", "event_key": format!("handover:{}:{}", s(&hid), s(g(&h, "to_user_id")))}));
        }
        return o(json(json!({"ok": true, "status": if draft { "draft" } else { "pending" }})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/handover/(\d+)/(confirm|reject)$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        let hid = cap_n(&mm, 2); let act = mm[3].as_str();
        let pid = g(&pr, "id").clone();
        let h = db.one("SELECT * FROM project_handovers WHERE id=? AND project_id=?", &p![hid, pid])?;
        if !truthy(&h) { return o(bad("交接记录不存在", 404)); }
        if !seq(g(&h, "to_user_id"), &mid) && !can(&me, "project.correct") { return o(bad("只有接收人可以确认/退回交接", 403)); }
        if g(&h, "status").as_str() != Some("pending") { return o(bad400(&format!("该交接已是「{}」状态", s(g(&h, "status"))))); }
        let now = now_cn();
        let wf = match parse_wf(g(&pr, "workflow")) { Some(w) => w, None => workflow(db)? };
        let (fs, ts) = (g(&h, "from_stage").clone(), g(&h, "to_stage").clone());
        let (fname, tname) = (sname(&wf, &fs), sname(&wf, &ts));
        let pname = s(g(&pr, "name"));
        if act == "confirm" {
            if !seq(g(&pr, "stage"), &fs) && !(g(&pr, "stage").is_string() && eq(g(&pr, "stage"), &fs)) { return o(bad400("项目阶段已变化，该交接已失效，请重新发起")); }
            let tdi = idx_of(&wf, &ts);
            if tdi == nstages(&wf) - 1 { if let Some(e) = validate_close(db, &pr)? { return o(bad400(&e)); } }
            let b = cx.body();
            let assignee = mid.clone();
            let stage_due = if truthy(g(&b, "stage_due_at")) { jslice(&s(g(&b, "stage_due_at")), 0, Some(10)) } else { due_after(&if tdi >= 0 { g(&stage_at(&wf, tdi), "days").clone() } else { json!(3) }) };
            db.run("UPDATE project_handovers SET status='confirmed', decided_at=?, decided_by=? WHERE id=?", &p![now, mid, hid])?;
            db.run("UPDATE projects SET stage=?, assignee_id=?, next_step=?, stage_due_at=?, updated_at=? WHERE id=?", &p![ts, or(&assignee, V::Null), tname, stage_due, now, pid])?;
            db.run("INSERT INTO project_nodes(project_id,kind,note,from_stage,to_stage,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?,?)",
                &p![pid, "stage", format!("交接确认：{} → {}", s(g(&h, "from_name")), mn), fs, ts, mid, mname, now])?;
            audit_s(db, &me, "project", &pid, "handover_confirm", &fname, &tname, "交接清单确认")?;
            emit_event(db, &merge(&ev_base(&pid, g(&pr, "customer_id"), "handover", &now), json!({"summary": format!("交接确认：{} → {}", fname, tname), "from_val": fname, "to_val": tname, "next_step": tname, "assignee_id": or(&assignee, V::Null)})));
            if truthy(&assignee) {
                notify(db, &json!({"to_id": assignee, "kind": "project_advance", "project_id": pid, "title": format!("{} → {}", pname, tname), "body": "交接已确认，轮到你推进", "next_step": "推进 / 处理",
                    "event_key": format!("project_advance:{}:{}:{}:{}", s(&pid), s(&ts), s(&assignee), now)}));
            }
            if truthy(g(&h, "from_user_id")) {
                notify(db, &json!({"to_id": g(&h, "from_user_id"), "kind": "handover_confirmed", "project_id": pid, "title": format!("交接已被确认：{}", pname), "body": format!("{} 已确认接收，交接完成", mn), "next_step": "知悉",
                    "event_key": format!("handover_ok:{}:{}", s(&hid), s(g(&h, "from_user_id")))}));
            }
            return o(json(json!({"ok": true, "stage": ts})));
        }
        let reason = tr(g(&cx.body(), "reject_note"), 300);
        if reason.is_empty() { return o(bad400("退回请写明缺项或原因")); }
        db.run("UPDATE project_handovers SET status='rejected', reject_note=?, decided_at=?, decided_by=? WHERE id=?", &p![reason, now, mid, hid])?;
        audit_s(db, &me, "project", &pid, "handover_reject", &fname, &tname, &reason)?;
        if truthy(g(&h, "from_user_id")) {
            notify(db, &json!({"to_id": g(&h, "from_user_id"), "kind": "handover_rejected", "project_id": pid, "title": format!("交接被退回：{}", pname), "body": format!("{} 退回交接：{}", mn, reason), "next_step": "补齐资料后重新交接",
                "event_key": format!("handover_rej:{}:{}", s(&hid), s(g(&h, "from_user_id")))}));
        }
        return o(json(json!({"ok": true, "status": "rejected"})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/install-plan$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.advance") && !can(&me, "project.edit") && !can(&me, "project.close") { return o(bad("当前角色没有安排安装的权限", 403)); }
        let b = cx.body();
        let name = if has(&b, "installer_name") { json!(tr(g(&b, "installer_name"), 40)) } else { g(&pr, "installer_name").clone() };
        let phone = if has(&b, "installer_phone") { json!(tr(g(&b, "installer_phone"), 30)) } else { g(&pr, "installer_phone").clone() };
        let at = if has(&b, "install_at") { sn(&tr(g(&b, "install_at"), 20)) } else { g(&pr, "install_at").clone() };
        let (nn, pp) = (or(&name, V::Null), or(&phone, V::Null));
        db.run("UPDATE projects SET installer_name=?, installer_phone=?, install_at=?, updated_at=? WHERE id=?", &p![nn, pp, at, now_cn(), g(&pr, "id")])?;
        db.run("INSERT INTO project_nodes(project_id,kind,note,planned_at,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?,?)",
            &p![g(&pr, "id"), "install", format!("安装安排：{}{}{}", if truthy(&name) { s(&name) } else { "未指定师傅".into() }, if truthy(&phone) { format!(" {}", s(&phone)) } else { String::new() }, if truthy(&at) { format!(" · 进场 {}", s(&at)) } else { String::new() }),
                if truthy(&at) { json!(jslice(&s(&at), 0, Some(10))) } else { V::Null }, mid, mname, now_cn()])?;
        audit_s(db, &me, "project", g(&pr, "id"), "install_plan", "", &format!("{} {}", s0(&name), s0(&at)), "")?;
        return o(json(json!({"ok": true, "installer_name": nn, "installer_phone": pp, "install_at": at})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/close-prep$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.close") && !can(&me, "project.edit") { return o(bad("当前角色没有结案准备的权限", 403)); }
        let b = cx.body();
        let mut sets: Vec<&str> = vec![]; let mut args: Vec<V> = vec![];
        if has(&b, "balance_amount") { sets.push("close_balance_amount=?"); args.push(nz(g(&b, "balance_amount"))); }
        if has(&b, "balance_reason") { sets.push("close_balance_reason=?"); args.push(sn(&tr(g(&b, "balance_reason"), 300))); }
        if has(&b, "balance_owner_id") {
            let oid = nz(g(&b, "balance_owner_id"));
            if truthy(&oid) && !is_active_employee(db, &oid)? { return o(bad400("跟进人须为在职员工")); }
            sets.push("close_balance_owner_id=?"); args.push(or(&oid, V::Null));
        }
        if has(&b, "next_follow_at") { sets.push("close_next_follow_at=?"); args.push(sn(&sl(g(&b, "next_follow_at"), 10))); }
        if has(&b, "archive_ok") { sets.push("archive_ok=?"); args.push(json!(if truthy(g(&b, "archive_ok")) { 1 } else { 0 })); }
        if has(&b, "archive_items") {
            let list = arr(g(&b, "archive_items"));
            let mut m2 = serde_json::Map::new();
            for (k, _) in ARCHIVE_ITEMS {
                if let Some(f) = list.iter().find(|x| g(x, "key").as_str() == Some(k)) {
                    let sv = match g(f, "status").as_str() { Some("na") => "na", Some("done") => "done", _ => "" };
                    m2.insert(k.to_string(), json!({"status": sv, "reason": sl(g(f, "reason"), 120)}));
                }
            }
            sets.push("archive_items=?"); args.push(json!(stringify(&V::Object(m2))));
        }
        if sets.is_empty() { return o(bad400("没有要更新的内容")); }
        sets.push("updated_at=?"); args.push(json!(now_cn())); args.push(g(&pr, "id").clone());
        db.run(&format!("UPDATE projects SET {} WHERE id=?", sets.join(",")), &args)?;
        audit_s(db, &me, "project", g(&pr, "id"), "close_prep", "", &jslice(&stringify(&b), 0, Some(150)), "")?;
        return o(json(json!({"ok": true})));
    }

    if let (Some(mm), true) = (rmatch(r"^/projects/(\d+)/attach$", &p), m == "POST") {
        let pr = load_project(db, &me, &cap_n(&mm, 1))?;
        if !truthy(&pr) { return o(bad(NF, 404)); }
        if !can(&me, "project.edit") && !can(&me, "project.drawing") { return o(bad("当前角色没有上传资料的权限", 403)); }
        let b = cx.body();
        let kind = s0(g(&b, "kind")); if !["contract", "acceptance", "other"].contains(&kind.as_str()) { return o(bad400("资料类型不对")); }
        let key = s0(g(&b, "key")); if key.is_empty() { return o(bad400("请先上传文件")); }
        if !truthy(&db.one("SELECT key FROM photos WHERE key=? UNION SELECT photo_key FROM deliveries WHERE photo_key=?", &p![key, key])?) { return o(bad400("文件不存在，请重新上传")); }
        let now = now_cn();
        db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('project',?,?,?,?,?,?,?,?,?,?)",
            &p![g(&pr, "id"), kind, V::Null, key, or(g(&b, "mime"), json!("image/jpeg")), nz(g(&b, "size")), sn(&tr(g(&b, "note"), 200)), mid, mname, now])?;
        audit(db, &me, "project", g(&pr, "id"), "attach", &json!(""), &json!(kind), &or(g(&b, "note"), json!("")))?;
        return o(json(json!({"ok": true})));
    }
    Ok(None)
}
