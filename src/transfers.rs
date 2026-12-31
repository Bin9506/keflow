//! Port of node-ref/src/transfers.js (responsibility transfer requests).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::messaging::notify;
use crate::p;
use crate::rt::*;

/// v2.18：交接范围补齐 — 客户方案 / 深化 / 精尺负责人、设计任务、售后责任 / 协同 / 后续负责人、待确认项目交接、工厂订单负责人
const SCOPE_KEYS: [(&str, &str); 13] = [
    ("customers", "客户"), ("customer_scheme", "客户方案负责人"), ("customer_detail", "客户深化负责人"), ("customer_jc", "客户精尺负责人"),
    ("project_owners", "项目负责人"), ("project_assignees", "项目下一步责任人"), ("project_handovers", "待确认交接"),
    ("design_tasks", "设计任务"), ("issues", "未关闭工单"), ("issue_resps", "售后责任方"), ("issue_helpers", "售后协同人"), ("issue_follows", "售后后续负责人"),
    ("factory_orders", "工厂订单负责人"),
];
fn scope_total(sc: &V) -> usize { SCOPE_KEYS.iter().map(|k| arr(g(sc, k.0)).len()).sum() }
fn summarize(sc: &V) -> String {
    let mut parts: Vec<String> = vec![];
    let l = |k: &str| arr(g(sc, k)).len();
    if l("customers") > 0 { parts.push(format!("客户 {} 户", l("customers"))); }
    let cd = l("customer_scheme") + l("customer_detail") + l("customer_jc");
    if cd > 0 { parts.push(format!("客户方案 / 深化 / 精尺 {} 户", cd)); }
    if l("project_owners") > 0 { parts.push(format!("项目负责人 {} 单", l("project_owners"))); }
    if l("project_assignees") > 0 { parts.push(format!("项目下一步责任人 {} 单", l("project_assignees"))); }
    if l("project_handovers") > 0 { parts.push(format!("待确认交接 {} 条", l("project_handovers"))); }
    if l("design_tasks") > 0 { parts.push(format!("设计任务 {} 条", l("design_tasks"))); }
    if l("issues") > 0 { parts.push(format!("未关闭工单 {} 条", l("issues"))); }
    let ia = l("issue_resps") + l("issue_helpers") + l("issue_follows");
    if ia > 0 { parts.push(format!("售后责任 / 协同 / 后续 {} 条", ia)); }
    if l("factory_orders") > 0 { parts.push(format!("工厂订单 {} 张", l("factory_orders"))); }
    if parts.is_empty() { "无可转交项".into() } else { parts.join("、") }
}
pub fn build_transfer_scope(db: &Db, from: &V) -> R<V> {
    let customers = db.all("SELECT id,name FROM customers WHERE owner_id=? AND deleted_at IS NULL LIMIT 200", &p![from])?;
    let c_scheme = db.all("SELECT id,name FROM customers WHERE scheme_user_id=? AND deleted_at IS NULL LIMIT 200", &p![from])?;
    let c_detail = db.all("SELECT id,name FROM customers WHERE detail_user_id=? AND deleted_at IS NULL LIMIT 200", &p![from])?;
    let c_jc = db.all("SELECT id,name FROM customers WHERE jc_user_id=? AND deleted_at IS NULL LIMIT 200", &p![from])?;
    let p_own = db.all("SELECT id,name FROM projects WHERE owner_id=? AND status='active' LIMIT 200", &p![from])?;
    let p_asg = db.all("SELECT id,name FROM projects WHERE assignee_id=? AND status='active' LIMIT 200", &p![from])?;
    let p_hand = db.all("SELECT ph.id,ph.project_id,p.name project_name,c.name customer_name,ph.from_stage,ph.to_stage FROM project_handovers ph JOIN projects p ON p.id=ph.project_id LEFT JOIN customers c ON c.id=p.customer_id WHERE ph.to_user_id=? AND ph.status='pending' LIMIT 200", &p![from])?;
    let d_tasks = db.all("SELECT id,customer_id,project_id,title,status FROM design_tasks WHERE designer_id=? AND status<>'done' LIMIT 200", &p![from])?;
    let issues = db.all("SELECT id,project_id,type,descr FROM issues WHERE assignee_id=? AND status<>'closed' LIMIT 200", &p![from])?;
    let i_resp = db.all("SELECT id,project_id,type,descr FROM issues WHERE resp_user_id=? AND status<>'closed' LIMIT 200", &p![from])?;
    let i_help = db.all("SELECT id,project_id,type,descr FROM issues WHERE helper_id=? AND status<>'closed' LIMIT 200", &p![from])?;
    let i_follow = db.all("SELECT id,project_id,type,descr FROM issues WHERE follow_owner_id=? AND status<>'closed' LIMIT 200", &p![from])?;
    let f_orders = db.all("SELECT id,project_id,code,factory_name,status FROM factory_orders WHERE owner_id=? AND status NOT IN ('done','cancelled') LIMIT 200", &p![from])?;
    let unresolved = db.all("SELECT id,name FROM projects WHERE created_by=? AND status='active'
      AND (owner_id IS NULL OR owner_id<>?) AND (assignee_id IS NULL OR assignee_id<>?) LIMIT 100", &p![from, from, from])?;
    let sub = db.one("SELECT COUNT(*) n FROM issues WHERE created_by=? AND status<>'closed'", &p![from])?;
    let ids = |v: &[V]| v.iter().map(|r| g(r, "id").clone()).collect::<Vec<V>>();
    Ok(json!({
        "customers": ids(&customers), "customers_detail": customers,
        "customer_scheme": ids(&c_scheme), "customer_scheme_detail": c_scheme,
        "customer_detail": ids(&c_detail), "customer_detail_detail": c_detail,
        "customer_jc": ids(&c_jc), "customer_jc_detail": c_jc,
        "project_owners": ids(&p_own), "project_owners_detail": p_own,
        "project_assignees": ids(&p_asg), "project_assignees_detail": p_asg,
        "project_handovers": ids(&p_hand), "project_handovers_detail": p_hand,
        "design_tasks": ids(&d_tasks), "design_tasks_detail": d_tasks,
        "issues": ids(&issues), "issues_detail": issues,
        "issue_resps": ids(&i_resp), "issue_resps_detail": i_resp,
        "issue_helpers": ids(&i_help), "issue_helpers_detail": i_help,
        "issue_follows": ids(&i_follow), "issue_follows_detail": i_follow,
        "factory_orders": ids(&f_orders), "factory_orders_detail": f_orders,
        "unresolved": unresolved,
        "derived_note": if truthy(g(&sub, "n")) { format!("另有 {} 条由该员工提报且未关闭的工单属于「我提交的」推导待办，不批量转交", s(g(&sub, "n"))) } else { String::new() },
    }))
}
/// 按交接范围把 from 名下的所有挂靠一次性改到 to 名下，返回每类改动条数（json 对象）
pub fn apply_scope(db: &Db, sc: &V, from: &V, to: &V, now: &str) -> R<V> {
    let mut out = json!({});
    let rules: [(&str, &str); 13] = [
        ("customers", "UPDATE customers SET owner_id=?, updated_at=? WHERE id=? AND owner_id=? AND deleted_at IS NULL"),
        ("customer_scheme", "UPDATE customers SET scheme_user_id=?, updated_at=? WHERE id=? AND scheme_user_id=?"),
        ("customer_detail", "UPDATE customers SET detail_user_id=?, updated_at=? WHERE id=? AND detail_user_id=?"),
        ("customer_jc", "UPDATE customers SET jc_user_id=?, updated_at=? WHERE id=? AND jc_user_id=?"),
        ("project_owners", "UPDATE projects SET owner_id=?, updated_at=? WHERE id=? AND owner_id=? AND status='active'"),
        ("project_assignees", "UPDATE projects SET assignee_id=?, updated_at=? WHERE id=? AND assignee_id=? AND status='active'"),
        ("project_handovers", "UPDATE project_handovers SET to_user_id=?, to_name=COALESCE((SELECT name FROM users WHERE id=?),'') WHERE id=? AND to_user_id=? AND status='pending'"),
        ("design_tasks", "UPDATE design_tasks SET designer_id=?, updated_at=? WHERE id=? AND designer_id=? AND status<>'done'"),
        ("issues", "UPDATE issues SET assignee_id=?, updated_at=? WHERE id=? AND assignee_id=? AND status<>'closed'"),
        ("issue_resps", "UPDATE issues SET resp_user_id=?, updated_at=? WHERE id=? AND resp_user_id=? AND status<>'closed'"),
        ("issue_helpers", "UPDATE issues SET helper_id=?, updated_at=? WHERE id=? AND helper_id=? AND status<>'closed'"),
        ("issue_follows", "UPDATE issues SET follow_owner_id=?, updated_at=? WHERE id=? AND follow_owner_id=? AND status<>'closed'"),
        ("factory_orders", "UPDATE factory_orders SET owner_id=?, updated_at=? WHERE id=? AND owner_id=? AND status NOT IN ('done','cancelled')"),
    ];
    for (key, sql) in rules {
        let mut n = 0i64;
        for x in arr(g(sc, key)) {
            // project_handovers 没有 updated_at 列，占位符是 to / to(名字) / id / from
            let args = if key == "project_handovers" { p![to, to, x, from] } else { p![to, now, x, from] };
            let r = db.run(sql, &args)?;
            n += r.changes as i64;
        }
        set(&mut out, key, json!(n));
    }
    Ok(out)
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let mn = s(g(&me, "name"));
    const FE: &str = "SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id WHERE u.id=?";

    if p == "/transfers/preview" && m == "GET" {
        if !can(&me, "user.manage") { return o(bad("当前角色没有「人员管理」权限", 403)); }
        let from = n0(&json!(cx.req.q("from").unwrap_or_default()));
        if from == 0.0 { return o(bad400("缺少原负责人")); }
        let fe = db.one(FE, &p![num(from)])?;
        if !truthy(&fe) { return o(bad("原员工不存在", 404)); }
        let scope = build_transfer_scope(db, &num(from))?;
        let sm = summarize(&scope);
        return o(json(json!({"from": fe, "scope": scope, "summary": sm})));
    }
    if p == "/transfers" && m == "POST" {
        if !can(&me, "user.manage") { return o(bad("当前角色没有「人员管理」权限", 403)); }
        let b = cx.body();
        let (from, to) = (n0(g(&b, "from_user_id")), n0(g(&b, "to_user_id")));
        if from == 0.0 || to == 0.0 { return o(bad400("请选择原负责人和接收人")); }
        if from == to { return o(bad400("接收人不能是原负责人")); }
        let fe = db.one(FE, &p![num(from)])?;
        if !truthy(&fe) { return o(bad("原员工不存在", 404)); }
        if !is_active_employee(db, &num(to))? { return o(bad400("接收人须为在职员工")); }
        let scope = build_transfer_scope(db, &num(from))?;
        let total = scope_total(&scope);
        if total == 0 { return o(bad400("该员工名下没有可转交的客户/项目/工单")); }
        if !arr(g(&scope, "customers")).is_empty() && is_admin_account(db, &num(to))? { return o(bad400(NO_ADMIN_OWNER)); }
        let reason = jslice(s0(g(&b, "reason")).trim(), 0, Some(200));
        let summary = summarize(&scope);
        let now = now_cn();
        let tu = db.one("SELECT name FROM users WHERE id=?", &p![num(to)])?;
        let tname = s0(g(&tu, "name"));
        let r = db.run("INSERT INTO transfer_requests(from_user_id,from_name,to_user_id,to_name,reason,scope_json,summary,status,created_by,created_by_name,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)", &p![num(from), g(&fe, "name"), num(to), tname, reason, stringify(&scope), summary, "pending", mid, g(&me, "name"), now])?;
        let id = rid(&r);
        notify(db, &json!({"to_id": num(to), "kind": "transfer_request", "title": format!("待确认的责任转交：{} → 你", s(g(&fe, "name"))),
            "body": format!("{} 发起责任转交：{}{}，请确认是否接收", mn, summary, if reason.is_empty() { String::new() } else { format!("（{}）", reason) }), "next_step": "确认转交",
            "event_key": format!("transfer_request:{}:{}", s(&id), fstr(to))}));
        audit(db, &me, "transfer", &id, "create", g(&fe, "name"), &json!(tname), &json!(if reason.is_empty() { summary.clone() } else { reason }))?;
        return o(json(json!({"ok": true, "id": id, "summary": summary})));
    }
    if p == "/transfers" && m == "GET" {
        let all = cx.req.q("scope").as_deref() == Some("all") && can(&me, "user.manage");
        let rows = if all { db.all("SELECT * FROM transfer_requests ORDER BY id DESC LIMIT 100", &[])? }
            else { db.all("SELECT * FROM transfer_requests WHERE to_user_id=? OR created_by=? ORDER BY id DESC LIMIT 100", &p![mid, mid])? };
        return o(json(json!({"rows": rows.iter().map(|r| merge(r, json!({"scope": jparse(&s(g(r, "scope_json"))).unwrap_or(V::Null)}))).collect::<Vec<V>>()})));
    }
    if let Some(tm) = rmatch(r"^/transfers/(\d+)(?:/(confirm|reject|cancel))?$", &p) {
        let id = cap_n(&tm, 1); let act = tm.get(2).cloned().unwrap_or_default();
        let tr = db.one("SELECT * FROM transfer_requests WHERE id=?", &p![id])?;
        if !truthy(&tr) { return o(bad("转交申请不存在", 404)); }
        let is_to = g(&tr, "to_user_id").is_number() && eq(g(&tr, "to_user_id"), &mid);
        let cb = g(&tr, "created_by");
        let tell = truthy(cb) && !(cb.is_number() && eq(cb, &mid));
        let (fname, tname) = (s(g(&tr, "from_name")), s(g(&tr, "to_name")));
        if act == "confirm" && m == "POST" {
            if !is_to { return o(bad("只有接收人可以确认转交", 403)); }
            if g(&tr, "status").as_str() != Some("pending") { return o(bad400(&format!("该转交申请已是「{}」状态", s(g(&tr, "status"))))); }
            if !is_active_employee(db, g(&tr, "to_user_id"))? { return o(bad400("接收人已不在职，无法接收转交")); }
            let sc = jparse(&s(g(&tr, "scope_json"))).unwrap_or(json!({}));
            if !arr(g(&sc, "customers")).is_empty() && is_admin_account(db, g(&tr, "to_user_id"))? { return o(bad400("管理员名下不能有客户，这份转交里有客户，不能由管理员接收")); }
            let now = now_cn(); let (from, to) = (g(&tr, "from_user_id"), g(&tr, "to_user_id"));
            let applied = apply_scope(db, &sc, from, to, &now)?;
            let c = |k: &str| n0(g(&applied, k)) as i64;
            db.run("UPDATE transfer_requests SET status='confirmed', decided_at=?, decided_by=?, decide_note=? WHERE id=?", &p![now, mid, jslice(&s0(g(&cx.body(), "note")), 0, Some(200)), id])?;
            audit_s(db, &me, "transfer", &id, "confirm", &fname, &tname, &format!("客户{}/方案深化精尺{}/项目负责人{}/下一步{}/交接{}/设计任务{}/工单{}/售后责任协同{}/工厂订单{}",
                c("customers"), c("customer_scheme") + c("customer_detail") + c("customer_jc"), c("project_owners"), c("project_assignees"), c("project_handovers"),
                c("design_tasks"), c("issues"), c("issue_resps") + c("issue_helpers") + c("issue_follows"), c("factory_orders")))?;
            if tell {
                notify(db, &json!({"to_id": cb, "kind": "transfer_confirmed", "title": format!("转交已确认：{} → {}", fname, tname),
                    "body": format!("{} 已确认接收（客户{}户/项目负责人{}单/下一步{}单/工单{}条）", mn, c("customers"), c("project_owners"), c("project_assignees"), c("issues")), "next_step": "知悉", "event_key": format!("transfer_confirmed:{}", s(&id))}));
            }
            return o(json(json!({"ok": true, "applied": applied})));
        }
        if act == "reject" && m == "POST" {
            if !is_to { return o(bad("只有接收人可以拒绝转交", 403)); }
            if g(&tr, "status").as_str() != Some("pending") { return o(bad400(&format!("该转交申请已是「{}」状态", s(g(&tr, "status"))))); }
            let note = jslice(s0(g(&cx.body(), "note")).trim(), 0, Some(200));
            let now = now_cn();
            db.run("UPDATE transfer_requests SET status='rejected', decided_at=?, decided_by=?, decide_note=? WHERE id=?", &p![now, mid, note, id])?;
            audit_s(db, &me, "transfer", &id, "reject", &fname, &tname, &note)?;
            if tell {
                notify(db, &json!({"to_id": cb, "kind": "transfer_rejected", "title": format!("转交被拒绝：{} → {}", fname, tname),
                    "body": format!("{} 拒绝了转交{}", mn, if note.is_empty() { String::new() } else { format!("：{}", note) }), "next_step": "重新选择接收人", "event_key": format!("transfer_rejected:{}", s(&id))}));
            }
            return o(json(json!({"ok": true, "status": "rejected"})));
        }
        if act == "cancel" && m == "POST" {
            let is_creator = cb.is_number() && eq(cb, &mid);
            if !is_creator && !can(&me, "user.manage") { return o(bad("只有发起人或管理员可以取消转交申请", 403)); }
            if g(&tr, "status").as_str() != Some("pending") { return o(bad400("只能取消待确认的转交申请")); }
            let now = now_cn();
            db.run("UPDATE transfer_requests SET status='cancelled', decided_at=?, decided_by=?, decide_note=? WHERE id=? AND status='pending'", &p![now, mid, V::Null, id])?;
            audit_s(db, &me, "transfer", &id, "cancel", &fname, &tname, "")?;
            return o(json(json!({"ok": true, "status": "cancelled"})));
        }
    }
    Ok(None)
}
