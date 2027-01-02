//! v2.20 设计师团队看板：按设计师个人看各阶段在手单数、停留时长、节点截止日与超期；以及可选设计师列表。
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;
use std::collections::HashMap;

/// 设计师看板列（固定 6 列；「下单」是虚拟列 = 成交且尚未写下单时间）
pub const BOARD_COLS: [&str; 6] = ["提案", "报价", "定金", "方案", "深化", "下单"];
fn col_node_key(col: &str) -> &'static str { if col == "下单" { "order" } else { node_key_of_stage(col) } }
fn col_of_stage(stage: &str, _order_placed_at: &str) -> Option<&'static str> {
    // v2.20：「下单」成为真实阶段；成交（合同已生效、还没下单）与下单（已下单待生产）都归「下单」卡口列
    if stage == "成交" || stage == "下单" { return Some("下单"); }
    if BOARD_COLS[..5].contains(&stage) { return Some(BOARD_COLS[..5].iter().find(|x| **x == stage).copied().unwrap()); }
    None
}
fn round1(x: f64) -> V { if x.is_finite() { num((x * 10.0).round() / 10.0) } else { V::Null } }

struct Designer { id: V, name: String, role_label: String, position: String, active: bool }

fn load_people(db: &Db) -> Vec<Designer> {
    let rows = db.all("SELECT u.id,u.name,u.active,u.role, COALESCE(e.position,'') position FROM users u LEFT JOIN employees e ON e.user_id=u.id WHERE u.deleted_at IS NULL ORDER BY u.id", &[]).unwrap_or_default();
    let mut out = vec![];
    for r in &rows {
        let role = s0(g(r, "role"));
        let pos = s0(g(r, "position"));
        let is_designer = ["scheme", "detail"].contains(&role.as_str()) || pos.contains("方案") || pos.contains("深化") || pos.contains("设计");
        let name = s0(g(r, "name"));
        let role_label = if !pos.is_empty() { pos.clone() } else { role_name(if role == "scheme" { "scheme" } else if role == "detail" { "detail" } else { "" }).to_string() };
        out.push(Designer { id: g(r, "id").clone(), name, role_label: if role_label.is_empty() { "设计师".into() } else { role_label },
            position: pos, active: truthy(g(r, "active")) || role == "scheme" || role == "detail" || is_designer });
    }
    out
}

struct OrderCtx {
    customer_id: V, name: String, community: String, stage: String, col: &'static str,
    entered: String, entered_estimated: bool, dwell_days: i64,
    due_date: Option<String>, deadline_state: String, overdue: bool, overdue_days: i64,
    designer_id: V, designer_name: String,
    scheme_user_id: V, scheme_user_name: String, detail_user_id: V, detail_user_name: String,
    project_id: V, project_name: String,
    quote_amount: Option<V>, deal_amount: Option<V>,
    nodes: Vec<V>,
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    if !p.starts_with("/design/board") && !p.starts_with("/design/designers") { return Ok(None); }
    if m != "GET" { return Ok(None); }
    let me = cx.me.clone();
    let db = cx.db;
    if !can(&me, "design.board") { return o(bad("当前角色没有「查看设计师团队看板」权限", 403)); }

    let today = day_cn(0.0);
    let people = load_people(db);
    let pname = |id: &V| -> String { if !truthy(id) { return String::new(); } people.iter().find(|x| eq(&x.id, id)).map(|x| x.name.clone()).unwrap_or_default() };

    // 客户（未删除、非无效、在设计看板关注的阶段里）
    let rows = db.all("SELECT id,name,community,stage,updated_at,order_placed_at,scheme_user_id,detail_user_id,quote_amount,deal_amount,pool FROM customers WHERE deleted_at IS NULL AND pool<>'无效' ORDER BY id DESC", &[])?;
    // 设计任务里最新的方案 / 深化设计师（兜底归属）
    let mut task_scheme: HashMap<String, V> = HashMap::new();
    let mut task_detail: HashMap<String, V> = HashMap::new();
    for t in db.all("SELECT customer_id,kind,designer_id FROM design_tasks ORDER BY id", &[])? {
        let k = s0(g(&t, "kind"));
        let key = s(g(&t, "customer_id"));
        if k == "detail" { task_detail.insert(key, g(&t, "designer_id").clone()); }
        else if k == "scheme" || k.is_empty() { task_scheme.insert(key, g(&t, "designer_id").clone()); }
    }
    // 当前阶段进入时间（最近一条未结束的阶段日志）
    let mut open_log: HashMap<String, String> = HashMap::new();
    if db.table_exists("customer_stage_logs") {
        for l in db.all("SELECT customer_id,started_at FROM customer_stage_logs WHERE ended_at IS NULL ORDER BY id", &[])? {
            open_log.insert(s(g(&l, "customer_id")), s0(g(&l, "started_at")));
        }
    }
    // 有效节点
    let mut dl_map: HashMap<String, Vec<V>> = HashMap::new();
    if db.table_exists("order_deadlines") {
        for d in db.all("SELECT * FROM order_deadlines WHERE status='active' ORDER BY substr(due_date,1,10), id", &[])? {
            dl_map.entry(s(g(&d, "customer_id"))).or_default().push(d);
        }
    }
    // 活跃项目
    let mut proj_map: HashMap<String, (V, String)> = HashMap::new();
    for pr in db.all("SELECT id,customer_id,name FROM projects WHERE status='active' ORDER BY id", &[])? {
        proj_map.insert(s(g(&pr, "customer_id")), (g(&pr, "id").clone(), s0(g(&pr, "name"))));
    }
    let see_amt = can(&me, "cust.see_amount");
    let mut all: Vec<OrderCtx> = vec![];
    for r in &rows {
        let stage = s0(g(r, "stage"));
        let opa = s0(g(r, "order_placed_at"));
        let Some(col) = col_of_stage(&stage, &opa) else { continue };
        let cid_s = s(g(r, "id"));
        let scheme_id = g(r, "scheme_user_id").clone();
        let detail_id = g(r, "detail_user_id").clone();
        let designer_id = if col == "深化" || col == "下单" {
            if truthy(&detail_id) { detail_id.clone() } else { task_detail.get(&cid_s).cloned().unwrap_or(V::Null) }
        } else if truthy(&scheme_id) { scheme_id.clone() } else { task_scheme.get(&cid_s).cloned().unwrap_or(V::Null) };
        let entered_raw = open_log.get(&cid_s).cloned().filter(|x| !x.is_empty());
        let entered_estimated = entered_raw.is_none();
        let entered = entered_raw.unwrap_or_else(|| s0(g(r, "updated_at")));
        let dwell_days = crate::deadlines::days_between(&entered, &today);
        // 本列对应节点的截止日
        let nk = col_node_key(col);
        let dls = dl_map.get(&cid_s).cloned().unwrap_or_default();
        let mut focus: Option<V> = None; let mut any_od = false; let mut max_od = 0i64;
        let mut nodes: Vec<V> = vec![];
        for d in &dls {
            let due = jslice(&s0(g(d, "due_date")), 0, Some(10));
            let od = !due.is_empty() && due.as_str() < today.as_str();
            let od_days = if od { crate::deadlines::days_between(&due, &today) } else { 0 };
            if od { any_od = true; if od_days > max_od { max_od = od_days; } }
            let stv = if od { "overdue" } else if !due.is_empty() && crate::deadlines::days_between(&today, &due) <= 3 { "soon" } else { "normal" };
            if s0(g(d, "node_key")) == nk { focus = Some(d.clone()); }
            nodes.push(json!({"id": g(d, "id"), "node_key": g(d, "node_key"), "label": node_label(&s0(g(d, "node_key"))), "due_date": due, "state": stv, "overdue": od, "overdue_days": od_days}));
        }
        let (due_date, deadline_state, overdue, overdue_days) = match &focus {
            Some(d) => {
                let due = jslice(&s0(g(d, "due_date")), 0, Some(10));
                let od = !due.is_empty() && due.as_str() < today.as_str();
                let od_days = if od { crate::deadlines::days_between(&due, &today) } else { 0 };
                let stv = if od { "overdue" } else if !due.is_empty() && crate::deadlines::days_between(&today, &due) <= 3 { "soon" } else { "normal" };
                (Some(due), stv.to_string(), od, od_days)
            }
            None => (None, if any_od { "overdue".to_string() } else { "unset".to_string() }, any_od, max_od),
        };
        let (project_id, project_name) = proj_map.get(&cid_s).cloned().unwrap_or((V::Null, String::new()));
        all.push(OrderCtx {
            customer_id: g(r, "id").clone(), name: s0(g(r, "name")), community: s0(g(r, "community")), stage,
            col, entered: jslice(&entered, 0, Some(10)), entered_estimated, dwell_days,
            due_date, deadline_state, overdue, overdue_days,
            designer_name: pname(&designer_id), designer_id,
            scheme_user_name: pname(&scheme_id), scheme_user_id: scheme_id, detail_user_name: pname(&detail_id), detail_user_id: detail_id,
            project_id, project_name,
            quote_amount: if see_amt { Some(g(r, "quote_amount").clone()) } else { None },
            deal_amount: if see_amt { Some(g(r, "deal_amount").clone()) } else { None },
            nodes,
        });
    }

    // 可选设计师：设计任务/客户里出现过的，或岗位含方案/深化/设计的
    let mut designer_ids: Vec<V> = vec![];
    for od in &all { if truthy(&od.designer_id) && !designer_ids.iter().any(|x| eq(x, &od.designer_id)) { designer_ids.push(od.designer_id.clone()); } }
    for x in &people {
        let role = people_role(db, &x.id);
        let pos = &x.position;
        if ["scheme", "detail"].contains(&role.as_str()) || pos.contains("方案") || pos.contains("深化") || pos.contains("设计") {
            if !designer_ids.iter().any(|y| eq(y, &x.id)) { designer_ids.push(x.id.clone()); }
        }
    }
    let stat_of = |id: &V| -> (i64, i64, i64, i64) {
        let mine_: Vec<&OrderCtx> = all.iter().filter(|o| eq(&o.designer_id, id)).collect();
        let open_n = mine_.len() as i64;
        let overdue_n = mine_.iter().filter(|o| o.overdue).count() as i64;
        let scheme_n = mine_.iter().filter(|o| !["深化", "下单"].contains(&o.col)).count() as i64;
        let detail_n = mine_.iter().filter(|o| ["深化", "下单"].contains(&o.col)).count() as i64;
        (scheme_n, detail_n, open_n, overdue_n)
    };
    let mut designers_rows: Vec<V> = vec![];
    for id in &designer_ids {
        let Some(per) = people.iter().find(|x| eq(&x.id, id)) else { continue };
        let (sn, dn, on, odn) = stat_of(id);
        designers_rows.push(json!({"id": id, "name": per.name, "role_label": per.role_label, "position": per.position, "active": per.active,
            "scheme_n": sn, "detail_n": dn, "open_n": on, "overdue_n": odn}));
    }
    designers_rows.sort_by(|a, b| n0(g(b, "open_n")).partial_cmp(&n0(g(a, "open_n"))).unwrap_or(std::cmp::Ordering::Equal).then_with(|| n0(g(a, "id")).partial_cmp(&n0(g(b, "id"))).unwrap_or(std::cmp::Ordering::Equal)));
    if p == "/design/designers" { return o(json(json!({"rows": designers_rows}))); }

    let q = cx.req.q("q").unwrap_or_default().trim().to_string();
    let mut designer_id = cx.req.q("designer_id").map(|x| x.trim().to_string()).unwrap_or_default();
    if designer_id.is_empty() && !q.is_empty() {
        let hit: Vec<&V> = designers_rows.iter().filter(|d| s0(g(d, "name")).contains(&q)).map(|d| g(d, "id")).collect();
        if hit.len() == 1 { designer_id = s(hit[0]); }
    }
    let sel_designer = if designer_id.is_empty() { None } else { designers_rows.iter().find(|d| s0(g(d, "id")) == designer_id).cloned() };
    let stage_filter = cx.req.q("stage").unwrap_or_default().trim().to_string();

    // 订单过滤：所选设计师 + 搜索（客户名 / 小区 / 项目名）
    let mut filtered: Vec<&OrderCtx> = all.iter().filter(|o| {
        if !designer_id.is_empty() && s0(&o.designer_id) != designer_id { return false; }
        true
    }).collect();
    if !q.is_empty() {
        let direct = !designer_id.is_empty() && sel_designer.as_ref().map(|d| s0(g(d, "name")).contains(&q)).unwrap_or(false);
        if !direct { filtered.retain(|o| o.name.contains(&q) || o.community.contains(&q) || o.project_name.contains(&q)); }
    }
    // 阶段卡片（阶段筛选前，反映所选设计师全貌）
    let mut stages_out: Vec<V> = vec![];
    for col in BOARD_COLS {
        let list: Vec<&&OrderCtx> = filtered.iter().filter(|o| o.col == col).collect();
        let cnt = list.len() as f64;
        let avg = if cnt > 0.0 { list.iter().map(|o| o.dwell_days as f64).sum::<f64>() / cnt } else { f64::NAN };
        let maxd = list.iter().map(|o| o.dwell_days).max().unwrap_or(0);
        let od = list.iter().filter(|o| o.overdue).count() as i64;
        stages_out.push(json!({"key": col, "name": col, "count": cnt, "avg_dwell_days": round1(avg), "max_dwell_days": maxd, "overdue": od, "virtual": col == "下单"}));
    }
    // 订单列表（阶段筛选 + 排序：超期在前，其次临近截止，停留久的在前）
    let mut list: Vec<&OrderCtx> = if stage_filter.is_empty() { filtered.clone() } else { filtered.iter().filter(|o| o.col == stage_filter).cloned().collect() };
    let rank_of = |o: &OrderCtx| -> (i64, i64, i64) { (if o.overdue { 0 } else if o.deadline_state == "soon" { 1 } else { 2 }, if o.overdue { -o.overdue_days } else { 0 }, -o.dwell_days) };
    list.sort_by_key(|o| rank_of(o));
    let orders_out: Vec<V> = list.iter().map(|o| {
        let mut j = json!({
            "customer_id": o.customer_id, "name": o.name, "community": o.community,
            "project_id": o.project_id, "project_name": o.project_name,
            "stage": o.col, "actual_stage": o.stage,
            "stage_entered_at": o.entered, "entered_estimated": o.entered_estimated, "dwell_days": o.dwell_days,
            "due_date": o.due_date, "deadline_state": o.deadline_state, "overdue": o.overdue, "overdue_days": o.overdue_days,
            "scheme_user_id": o.scheme_user_id, "scheme_user_name": o.scheme_user_name,
            "detail_user_id": o.detail_user_id, "detail_user_name": o.detail_user_name,
            "designer_id": o.designer_id, "designer_name": o.designer_name, "nodes": o.nodes,
        });
        if let Some(qa) = &o.quote_amount { set(&mut j, "quote_amount", qa.clone()); }
        if let Some(da) = &o.deal_amount { set(&mut j, "deal_amount", da.clone()); }
        j
    }).collect();
    let sel_all = {
        let cnt = filtered.len() as f64;
        let avg = if cnt > 0.0 { round1(filtered.iter().map(|o| o.dwell_days as f64).sum::<f64>() / cnt) } else { V::Null };
        let uniq: std::collections::HashSet<String> = filtered.iter().map(|o| s(&o.customer_id)).collect();
        json!({ "id": V::Null, "name": "全部设计师", "role_label": "", "totals": { "orders": uniq.len() as i64,
            "overdue_orders": filtered.iter().filter(|o| o.overdue).count() as i64,
            "overdue_nodes": filtered.iter().filter(|o| o.nodes.iter().any(|n| truthy(g(n, "overdue")))).count() as i64,
            "avg_dwell_days": avg } })
    };
    let selected = match &sel_designer {
        Some(d) => {
            let mine_orders: Vec<&OrderCtx> = all.iter().filter(|o| eq(&o.designer_id, g(d, "id"))).collect();
            let cnt = mine_orders.len() as f64;
            let avg = if cnt > 0.0 { mine_orders.iter().map(|o| o.dwell_days as f64).sum::<f64>() / cnt } else { f64::NAN };
            json!({"id": g(d, "id"), "name": g(d, "name"), "role_label": g(d, "role_label"),
                "totals": {"orders": cnt, "overdue_orders": mine_orders.iter().filter(|o| o.overdue).count() as i64,
                    "overdue_nodes": mine_orders.iter().filter(|o| o.nodes.iter().any(|n| truthy(g(n, "overdue")))).count() as i64,
                    "avg_dwell_days": round1(avg)}})
        }
        None => sel_all,
    };
    let _ = &me;
    o(json(json!({"today": today, "stages": stages_out, "designers": designers_rows, "selected": selected, "orders": orders_out,
        "q": q, "designer_id": if designer_id.is_empty() { V::Null } else { json!(designer_id) }, "stage_filter": stage_filter, "can_place_order": true})))
}

fn people_role(db: &Db, uid: &V) -> String {
    db.one("SELECT role FROM users WHERE id=?", &p![uid]).ok().map(|r| s0(g(&r, "role"))).unwrap_or_default()
}
