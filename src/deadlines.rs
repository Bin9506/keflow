//! v2.19 订单时间节点：领导（管理员 / 董事长 / 有 order.deadline 权限者）给客户当前阶段设定截止日，
//! 超期后整笔订单标红，整点任务按 last_reminded_at 每两天发一次站内提醒（event_key 唯一防刷屏）。
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;
use std::collections::HashMap;

const DATE_RE: &str = r"^\d{4}-\d{2}-\d{2}$";

fn is_date(x: &str) -> bool { rtest(DATE_RE, x) && date_parse(x).is_some() }
/// b 比 a 晚多少天（按北京日期）
pub fn days_between(a: &str, b: &str) -> i64 {
    let x = date_parse(&jslice(a, 0, Some(10))); let y = date_parse(&jslice(b, 0, Some(10)));
    match (x, y) { (Some(u), Some(v)) => ((v - u) / 86_400_000).max(0), _ => 0 }
}
fn label_of(key: &str) -> String { let l = node_label(key); if l.is_empty() { key.to_string() } else { l.to_string() } }

/// 节点默认责任人：按职责（销售 / 方案 / 深化 / 交付项目负责人）解析
pub fn default_assignee(db: &Db, c: &V, node_key: &str) -> V {
    let cid = g(c, "id");
    let owner = g(c, "owner_id").clone();
    let latest_designer = |kind: &str| -> V {
        db.one("SELECT designer_id FROM design_tasks WHERE customer_id=? AND kind=? ORDER BY id DESC LIMIT 1", &p![cid, kind])
            .ok().map(|r| g(&r, "designer_id").clone()).unwrap_or(V::Null)
    };
    let p_owner = || -> V {
        let pr = db.one("SELECT COALESCE(assignee_id, owner_id) uid FROM projects WHERE customer_id=? ORDER BY (status='active') DESC, id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
        let u = g(&pr, "uid").clone();
        if truthy(&u) { u } else { owner.clone() }
    };
    let pick = |a: V, b: V| -> V { if truthy(&a) { a } else { b } };
    match node_key {
        "new" | "intent" | "deposit" => owner.clone(),
        "proposal" | "quote" | "scheme" => pick(g(c, "scheme_user_id").clone(), pick(latest_designer("scheme"), owner.clone())),
        "detail" | "deal" | "order" => pick(g(c, "detail_user_id").clone(), pick(latest_designer("detail"), owner.clone())),
        "produce" | "deliver" | "accept" => p_owner(),
        _ => owner.clone(),
    }
}
fn uname(db: &Db, uid: &V) -> String {
    if !truthy(uid) { return String::new(); }
    db.one("SELECT name FROM users WHERE id=?", &p![uid]).ok().map(|r| s0(g(&r, "name"))).unwrap_or_default()
}

/// 给客户行附加超期汇总：overdue(bool) / overdue_days / overdue_nodes / due_date / deadline_state / deadlines
pub fn attach_overdue(db: &Db, rows: &mut [V]) {
    if rows.is_empty() { return; }
    let ids: Vec<V> = rows.iter().map(|r| g(r, "id").clone()).filter(|x| truthy(x)).collect();
    if ids.is_empty() { return; }
    let today = day_cn(0.0);
    let list = db.all(&format!("SELECT d.*, c.stage cstage, c.owner_id cowner FROM order_deadlines d JOIN customers c ON c.id=d.customer_id WHERE d.status='active' AND d.customer_id IN ({}) ORDER BY d.due_date, d.id", qmarks(ids.len())), &ids).unwrap_or_default();
    let mut by: HashMap<String, Vec<V>> = HashMap::new();
    for d in &list { by.entry(s(g(d, "customer_id"))).or_default().push(d.clone()); }
    for r in rows.iter_mut() {
        let cid = s(g(r, "id"));
        let st = st(g(r, "stage")).to_string();
        let cur_node = node_key_of_stage(&st);
        let empty: Vec<V> = vec![];
        let dl = by.get(&cid).unwrap_or(&empty);
        let mut out: Vec<V> = vec![];
        let mut od_nodes = 0i64; let mut max_od = 0i64;
        let mut focus: Option<(String, String)> = None;
        for d in dl {
            let due = jslice(&s0(g(d, "due_date")), 0, Some(10));
            let od = !due.is_empty() && due.as_str() < today.as_str();
            let od_days = if od { days_between(&due, &today) } else { 0 };
            if od { od_nodes += 1; if od_days > max_od { max_od = od_days; } }
            let state = if od { "overdue" } else if !due.is_empty() && days_between(&today, &due) <= 3 { "soon" } else { "normal" };
            let nk = s0(g(d, "node_key"));
            if nk == cur_node { focus = Some((due.clone(), state.to_string())); }
            out.push(json!({"id": g(d, "id"), "node_key": nk, "label": label_of(&nk), "due_date": due, "state": state, "overdue": od, "overdue_days": od_days,
                "note": g(d, "note"), "set_by_name": g(d, "set_by_name"), "set_at": g(d, "set_at"),
                "last_reminded_at": g(d, "last_reminded_at"), "remind_count": g(d, "remind_count"), "remind_every_days": g(d, "remind_every_days")}));
        }
        let (due_date, state) = match focus {
            Some((d, s)) => (json!(d), s),
            None => {
                if let Some(first) = out.first() { (g(first, "due_date").clone(), if od_nodes > 0 { "overdue".to_string() } else { s0(g(first, "state")) }) } else { (V::Null, "unset".to_string()) }
            }
        };
        set(r, "overdue", json!(od_nodes > 0));
        set(r, "overdue_days", json!(max_od));
        set(r, "overdue_nodes", json!(od_nodes));
        set(r, "due_date", due_date);
        set(r, "deadline_state", json!(state));
        set(r, "deadlines", V::Array(out));
    }
}
pub fn attach_one(db: &Db, row: &mut V) {
    let mut one = vec![row.clone()];
    attach_overdue(db, &mut one);
    if let Some(x) = one.pop() { *row = x; }
}

/// 阶段推进后，把已经越过对应阶段的 active 节点自动标完成
pub fn auto_done_deadlines(db: &Db, customer_id: &V, new_stage_sort: i64) -> R<()> {
    if !db.table_exists("order_deadlines") { return Ok(()); }
    let rows = db.all("SELECT id, node_key FROM order_deadlines WHERE customer_id=? AND status='active'", &p![customer_id])?;
    let now = now_cn();
    for r in &rows {
        let ns = node_stage_sort(&s0(g(r, "node_key")));
        if ns > 0 && ns < new_stage_sort {
            db.run("UPDATE order_deadlines SET status='done', done_at=?, done_by=NULL, done_note='阶段已推进自动完成' WHERE id=? AND status='active'", &p![now, g(r, "id")])?;
        }
    }
    Ok(())
}
/// 单个节点自动完成（如标记下单后「下单」节点自动完成）
pub fn auto_done_node(db: &Db, customer_id: &V, node_key: &str) -> R<()> {
    if !db.table_exists("order_deadlines") { return Ok(()); }
    db.run("UPDATE order_deadlines SET status='done', done_at=?, done_note='已完成' WHERE customer_id=? AND node_key=? AND status='active'", &p![now_cn(), customer_id, node_key])?;
    Ok(())
}

/* ---------- 每两天站内提醒（整点任务调用） ---------- */
pub fn remind_deadlines(db: &Db, gl: &mut Glob) -> R<V> {
    if !db.table_exists("order_deadlines") { return Ok(json!({"sent": 0, "deadlines": 0})); }
    let on = get_setting(db, "deadline_remind_on", json!("1"))?;
    if s0(&on) == "0" || on.as_str() == Some("false") { return Ok(json!({"sent": 0, "deadlines": 0, "off": true})); }
    let today = day_cn(0.0);
    let rows = db.all("SELECT d.*, c.name cname, c.owner_id cowner, c.scheme_user_id, c.detail_user_id, c.stage cstage\n      FROM order_deadlines d JOIN customers c ON c.id=d.customer_id\n      WHERE d.status='active' AND d.remind_enabled=1 AND c.deleted_at IS NULL AND substr(d.due_date,1,10) <= ?\n      ORDER BY substr(d.due_date,1,10), d.id", &p![today])?;
    let leaders = crate::v25::top_users(db, gl);
    let mut sent = 0i64; let mut done_dl = 0i64;
    for d in &rows {
        let last = s0(g(d, "last_reminded_at"));
        let every = n0(g(d, "remind_every_days")).max(1.0) as i64;
        if !last.is_empty() {
            let l10 = jslice(&last, 0, Some(10));
            if l10.as_str() == today.as_str() || days_between(&l10, &today) < every { continue; }
        }
        let c = json!({"id": g(d, "customer_id"), "owner_id": g(d, "cowner"), "scheme_user_id": g(d, "scheme_user_id"), "detail_user_id": g(d, "detail_user_id")});
        let nk = s0(g(d, "node_key"));
        let resp = default_assignee(db, &c, &nk);
        let resp_name = uname(db, &resp);
        let mut targets: Vec<V> = vec![];
        let mut add = |t: &V| { if truthy(t) && !targets.iter().any(|x| eq(x, t)) { targets.push(t.clone()); } };
        add(&resp);
        for u in &leaders { add(g(u, "id")); }
        let setter = g(d, "set_by").clone();
        targets.retain(|t| !eq(t, &setter));
        let due = jslice(&s0(g(d, "due_date")), 0, Some(10));
        let od_days = if due.as_str() < today.as_str() { days_between(&due, &today) } else { 0 };
        let cname = s0(g(d, "cname"));
        let label = label_of(&nk);
        let title = if od_days > 0 { format!("节点超期 {} 天：{} · {}", od_days, cname, label) } else { format!("今日到期：{} · {}", cname, label) };
        let body = format!("{}截止 {}，责任人 {}；每 {} 天提醒一次", label, due, if resp_name.is_empty() { "未分配".to_string() } else { resp_name.clone() }, every);
        let mut any = false;
        for t in &targets {
            let active = truthy(&db.one("SELECT 1 x FROM users WHERE id=? AND active=1", &p![t]).unwrap_or(V::Null));
            if !active { continue; }
            let ok = crate::messaging::notify(db, &json!({"to_id": t, "kind": "deadline_overdue", "customer_id": g(d, "customer_id"),
                "title": title, "body": body, "next_step": "去处理", "event_key": format!("deadline_remind:{}:{}:{}", s(g(d, "id")), s(t), today)}));
            if ok { sent += 1; any = true; }
        }
        let _ = any;
        db.run("UPDATE order_deadlines SET last_reminded_at=?, remind_count=remind_count+1 WHERE id=?", &p![now_cn(), g(d, "id")])?;
        done_dl += 1;
    }
    Ok(json!({"sent": sent, "deadlines": done_dl}))
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    /* 某位客户的节点列表（能打开客户即可读） */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/deadlines$", &p), m == "GET") {
        let cid = cap_n(&mm, 1);
        let raw = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&raw) { return o(bad("客户不存在或已在回收站", 404)); }
        let can_open = truthy(&load_customer(db, cx.gl, &me, &cid)?);
        if !can_open && !cust_reach(db, &me, &raw) { return o(bad("客户不存在或无权查看", 404)); }
        let today = day_cn(0.0);
        let rows = db.all("SELECT * FROM order_deadlines WHERE customer_id=? ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, id DESC", &p![cid])?;
        let cur = st(g(&raw, "stage")).to_string();
        let cur_node = node_key_of_stage(&cur);
        let mut out: Vec<V> = vec![];
        for d in &rows {
            let due = jslice(&s0(g(d, "due_date")), 0, Some(10));
            let active = st(g(d, "status")) == "active";
            let od = active && !due.is_empty() && due.as_str() < today.as_str();
            let od_days = if od { days_between(&due, &today) } else { 0 };
            let nk = s0(g(d, "node_key"));
            let resp = default_assignee(db, &raw, &nk);
            let state = if !active { s0(g(d, "status")) } else if od { "overdue".to_string() } else if !due.is_empty() && days_between(&today, &due) <= 3 { "soon".to_string() } else { "normal".to_string() };
            out.push(json!({"id": g(d, "id"), "customer_id": cid, "node_key": nk, "label": label_of(&nk), "stage_name": g(d, "stage_name"),
                "due_date": due, "note": g(d, "note"), "status": g(d, "status"), "state": state, "overdue": od, "overdue_days": od_days,
                "for_current_stage": nk == cur_node, "remind_every_days": g(d, "remind_every_days"), "remind_enabled": g(d, "remind_enabled"),
                "last_reminded_at": g(d, "last_reminded_at"), "remind_count": g(d, "remind_count"),
                "set_by_name": g(d, "set_by_name"), "set_at": g(d, "set_at"), "updated_by_name": g(d, "updated_by_name"), "updated_at": g(d, "updated_at"),
                "done_at": g(d, "done_at"), "done_note": g(d, "done_note"), "responsible_id": resp, "responsible_name": uname(db, &resp)}));
        }
        let mut raw_mut = raw.clone();
        attach_one(db, &mut raw_mut);
        return o(json(json!({"customer_id": cid, "current": cur, "current_node": cur_node, "today": today,
            "can_set": can(&me, "order.deadline"), "nodes": node_keys_json(), "rows": out,
            "overdue": g(&raw_mut, "overdue"), "overdue_days": g(&raw_mut, "overdue_days"), "overdue_nodes": g(&raw_mut, "overdue_nodes")})));
    }

    /* 领导设定 / 改期节点 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/deadlines$", &p), m == "POST") {
        if !can(&me, "order.deadline") { return o(bad("当前角色没有「设定订单时间节点」权限", 403)); }
        let cid = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let b = cx.body();
        let node_key = s0(g(&b, "node_key")).trim().to_string();
        if !node_key_valid(&node_key) { return o(bad400("节点不合法（可选：新增 new 意向 intent 提案 proposal 报价 quote 定金 deposit 方案 scheme 深化 detail 成交 deal 下单 order 生产 produce 交付 deliver 验收 accept）")); }
        let due = jslice(s0(g(&b, "due_date")).trim(), 0, Some(10));
        if !is_date(&due) { return o(bad400("截止日期格式应为 YYYY-MM-DD")); }
        let today = day_cn(0.0);
        if days_between(&today, &due) > 730 { return o(bad400("截止日期太远（最多设到两年内）")); }
        let def_days = n0(&get_setting(db, "deadline_remind_days", json!("2"))?).clamp(1.0, 30.0);
        let every = if has(&b, "remind_every_days") && !g(&b, "remind_every_days").is_null() && g(&b, "remind_every_days").as_str() != Some("") { n(g(&b, "remind_every_days")) } else { def_days };
        if !every.is_finite() || every < 1.0 || every > 30.0 || every.fract() != 0.0 { return o(bad400("提醒间隔要填 1–30 的整数天")); }
        let note = jslice(s0(g(&b, "note")).trim(), 0, Some(200));
        let now = now_cn();
        let cur = db.one("SELECT * FROM order_deadlines WHERE customer_id=? AND node_key=? AND status='active'", &p![cid, node_key])?;
        if truthy(&cur) {
            let old = s0(g(&cur, "due_date"));
            db.run("UPDATE order_deadlines SET due_date=?, note=?, remind_every_days=?, remind_enabled=1, updated_by=?, updated_by_name=?, updated_at=?, last_reminded_at=NULL WHERE id=?",
                &p![due, sn(&note), num(every), g(&me, "id"), g(&me, "name"), now, g(&cur, "id")])?;
            audit(db, &me, "customer", &cid, "deadline_change", &json!(old), &json!(due), &json!(format!("{}：{}", label_of(&node_key), note)))?;
            let row = db.one("SELECT * FROM order_deadlines WHERE id=?", &p![g(&cur, "id")])?;
            return o(json(json!({"ok": true, "id": g(&cur, "id"), "updated": true, "deadline": row})));
        }
        let stage = s0(g(&c, "stage"));
        let r = db.run("INSERT INTO order_deadlines(customer_id,node_key,stage_name,due_date,note,set_by,set_by_name,set_at,remind_every_days,remind_enabled,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,1,'active',?)",
            &p![cid, node_key, stage, due, sn(&note), g(&me, "id"), g(&me, "name"), now, num(every), now])?;
        let id = rid(&r);
        audit(db, &me, "customer", &cid, "deadline_set", &json!(""), &json!(due), &json!(format!("{}：{}", label_of(&node_key), note)))?;
        let row = db.one("SELECT * FROM order_deadlines WHERE id=?", &p![id])?;
        return o(json(json!({"ok": true, "id": id, "created": true, "deadline": row})));
    }

    /* 改期 / 标完成 / 取消 */
    if let (Some(mm), true) = (rmatch(r"^/deadlines/(\d+)$", &p), m == "PATCH") {
        let id = cap_n(&mm, 1);
        let d = db.one("SELECT * FROM order_deadlines WHERE id=?", &p![id])?;
        if !truthy(&d) { return o(bad("节点不存在", 404)); }
        let cid = g(&d, "customer_id").clone();
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let b = cx.body();
        let is_leader = can(&me, "order.deadline");
        if !is_leader {
            // 非领导：只能把自己负责的节点标完成，且要能打开客户
            let want_done = s0(g(&b, "status")) == "done";
            let resp = default_assignee(db, &c, &s0(g(&d, "node_key")));
            if !(want_done && eq(&resp, g(&me, "id"))) { return o(bad("当前角色没有「设定订单时间节点」权限", 403)); }
            if !cust_reach(db, &me, &c) { return o(bad("这位客户不在你名下，不能修改", 403)); }
        }
        let now = now_cn();
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        let mut log_action = "deadline_change"; let mut from_v = s0(g(&d, "due_date")); let mut to_v = from_v.clone(); let mut reason_txt = String::new();
        if has(&b, "due_date") {
            let due = jslice(s0(g(&b, "due_date")).trim(), 0, Some(10));
            if !is_date(&due) { return o(bad400("截止日期格式应为 YYYY-MM-DD")); }
            let today = day_cn(0.0);
            if days_between(&today, &due) > 730 { return o(bad400("截止日期太远（最多设到两年内）")); }
            if due != from_v {
                sets.push("due_date=?".into()); args.push(json!(due));
                sets.push("last_reminded_at=NULL".into());
                to_v = due;
            }
        }
        if has(&b, "note") { let note = jslice(s0(g(&b, "note")).trim(), 0, Some(200)); sets.push("note=?".into()); args.push(sn(&note)); reason_txt = note; }
        if has(&b, "remind_every_days") {
            let every = n(g(&b, "remind_every_days"));
            if !every.is_finite() || every < 1.0 || every > 30.0 || every.fract() != 0.0 { return o(bad400("提醒间隔要填 1–30 的整数天")); }
            sets.push("remind_every_days=?".into()); args.push(num(every));
        }
        if has(&b, "remind_enabled") {
            let en = if truthy(g(&b, "remind_enabled")) { 1 } else { 0 };
            sets.push("remind_enabled=?".into()); args.push(json!(en));
        }
        if has(&b, "status") {
            let stv = s0(g(&b, "status"));
            let cur_st = s0(g(&d, "status"));
            if cur_st != "active" && (stv == "done" || stv == "cancelled") { return o(bad400("这个节点已经结束（完成或取消），不能再改状态")); }
            match stv.as_str() {
                "done" => {
                    sets.push("status='done'".into()); sets.push("done_at=?".into()); args.push(json!(now));
                    sets.push("done_by=?".into()); args.push(g(&me, "id").clone());
                    let dn = jslice(s0(g(&b, "done_note")).trim(), 0, Some(200));
                    sets.push("done_note=?".into()); args.push(sn(&dn));
                    log_action = "deadline_done"; to_v = "done".into(); if reason_txt.is_empty() { reason_txt = dn; }
                }
                "cancelled" => {
                    if !is_leader { return o(bad("只有领导能取消节点", 403)); }
                    sets.push("status='cancelled'".into());
                    sets.push("done_at=?".into()); args.push(json!(now));
                    sets.push("done_note=?".into()); args.push(json!("取消节点"));
                    log_action = "deadline_cancel"; to_v = "cancelled".into();
                }
                _ => return o(bad400("status 只能是 done 或 cancelled")),
            }
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        sets.push("updated_by=?".into()); args.push(g(&me, "id").clone());
        sets.push("updated_by_name=?".into()); args.push(g(&me, "name").clone());
        sets.push("updated_at=?".into()); args.push(json!(now));
        args.push(id.clone());
        db.run(&format!("UPDATE order_deadlines SET {} WHERE id=?", sets.join(",")), &args)?;
        audit(db, &me, "customer", &cid, log_action, &json!(from_v), &json!(to_v), &json!(format!("{}：{}", label_of(&s0(g(&d, "node_key"))), reason_txt)))?;
        let row = db.one("SELECT * FROM order_deadlines WHERE id=?", &p![id])?;
        return o(json(json!({"ok": true, "deadline": row})));
    }

    /* 全店超期节点列表 */
    if p == "/deadlines/overdue" && m == "GET" {
        if !(can(&me, "design.board") || can(&me, "cust.view_all")) { return o(bad("当前角色没有查看看板超期节点的权限", 403)); }
        let today = day_cn(0.0);
        let (sc, args) = if can(&me, "cust.view_all") { (String::new(), vec![]) } else { scope_x(&me) };
        let mut wh = vec!["d.status='active'".to_string(), "c.deleted_at IS NULL".to_string(), "substr(d.due_date,1,10) < ?".to_string()];
        let mut a: Vec<V> = vec![json!(today)];
        if !sc.is_empty() {
            wh.push(format!("({})", strip_and(&sc).replace("owner_id", "c.owner_id")));
            a.extend(args);
        }
        let rows = db.all(&format!("SELECT d.*, c.name cname, c.stage cstage, c.owner_id cowner, c.scheme_user_id, c.detail_user_id FROM order_deadlines d JOIN customers c ON c.id=d.customer_id WHERE {} ORDER BY substr(d.due_date,1,10), d.id", wh.join(" AND ")), &a)?;
        let out: Vec<V> = rows.iter().map(|d| {
            let due = jslice(&s0(g(d, "due_date")), 0, Some(10));
            let nk = s0(g(d, "node_key"));
            let c = json!({"id": g(d, "customer_id"), "owner_id": g(d, "cowner"), "scheme_user_id": g(d, "scheme_user_id"), "detail_user_id": g(d, "detail_user_id")});
            let resp = default_assignee(db, &c, &nk);
            json!({"id": g(d, "id"), "customer_id": g(d, "customer_id"), "customer_name": g(d, "cname"), "stage": g(d, "cstage"), "node_key": nk, "label": label_of(&nk),
                "due_date": due, "overdue": true, "overdue_days": days_between(&due, &today), "note": g(d, "note"),
                "responsible_id": resp, "responsible_name": uname(db, &resp), "set_by_name": g(d, "set_by_name"), "remind_count": g(d, "remind_count")})
        }).collect();
        return o(json(json!({"rows": out, "total": out.len(), "today": today})));
    }
    Ok(None)
}

fn node_keys_json() -> V {
    V::Array(STAGE_META.iter().map(|m| json!({"key": m.node_key, "label": m.key, "stage": m.key, "sort": STAGE_META.iter().position(|x| x.node_key == m.node_key).unwrap_or(0) + 1})).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_db(tag: &str) -> (Db, String) {
        let path = std::env::temp_dir().join(format!("keflow-deadlines-{}-{}.db", tag, now_ms()));
        let p = path.to_string_lossy().to_string();
        let db = Db::open(&p).unwrap();
        let base = env!("CARGO_MANIFEST_DIR");
        db.exec(&std::fs::read_to_string(format!("{}/schema.sql", base)).unwrap()).unwrap();
        let mut files: Vec<String> = std::fs::read_dir(format!("{}/migrations", base)).unwrap()
            .filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|f| f.ends_with(".sql")).collect();
        files.sort();
        for f in files { db.exec(&std::fs::read_to_string(format!("{}/migrations/{}", base, f)).unwrap()).unwrap(); }
        (db, p)
    }
    fn add_user(db: &Db, id: i64, username: &str, name: &str, role: &str) {
        db.run("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,?)",
            &p![id, username, name, role, "x", "s", now_cn()]).unwrap();
        db.run("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)", &p![id, role]).unwrap();
    }

    #[test]
    fn remind_every_two_days_and_unique_event_key() {
        let (db, path) = test_db("r1");
        let now = now_cn();
        add_user(&db, 1, "admin", "管理员", "admin");
        add_user(&db, 2, "chair1", "董事长", "chairman");
        add_user(&db, 3, "sales1", "销售", "sales");
        add_user(&db, 4, "det1", "深化甲", "detail");
        db.run("INSERT INTO customers(id,name,owner_id,detail_user_id,stage,pool,created_at,updated_at) VALUES(1,'客户甲',3,4,'深化','正常',?,?)", &p![now, now]).unwrap();
        let yday = day_cn(1.0);
        db.run("INSERT INTO order_deadlines(id,customer_id,node_key,stage_name,due_date,set_by,set_by_name,set_at,remind_every_days,remind_enabled,status,created_at) VALUES(1,1,'detail','深化',?,1,'管理员',?,2,1,'active',?)", &p![yday, now, now]).unwrap();
        let mut gl = Glob::default();
        let r = remind_deadlines(&db, &mut gl).unwrap();
        assert_eq!(n(g(&r, "sent")), 2.0, "责任深化设计师 + 董事长各一条；设定人管理员不发");
        let msgs = db.all("SELECT * FROM messages WHERE kind='deadline_overdue' ORDER BY to_id", &[]).unwrap();
        assert_eq!(msgs.len(), 2);
        assert!(eq(g(&msgs[0], "to_id"), &json!(2)) && eq(g(&msgs[1], "to_id"), &json!(4)));
        assert!(s0(g(&msgs[0], "title")).contains("节点超期 1 天"), "{}", s0(g(&msgs[0], "title")));
        assert!(s0(g(&msgs[0], "event_key")).starts_with("deadline_remind:1:2:"), "{}", s0(g(&msgs[0], "event_key")));
        // 同一天再次运行：不重复发
        let r = remind_deadlines(&db, &mut gl).unwrap();
        assert_eq!(n(g(&r, "sent")), 0.0);
        // 上次提醒在 1 天前：间隔 < 2 天，不发
        db.run("UPDATE order_deadlines SET last_reminded_at=? WHERE id=1", &p![format!("{}T08:00:00+08:00", day_cn(1.0))]).unwrap();
        let r = remind_deadlines(&db, &mut gl).unwrap();
        assert_eq!(n(g(&r, "sent")), 0.0);
        // 上次提醒在 2 天前：条件满足，但当天 event_key 已发过 → 不刷屏，刷新 last_reminded_at 与次数
        db.run("UPDATE order_deadlines SET last_reminded_at=? WHERE id=1", &p![format!("{}T08:00:00+08:00", day_cn(2.0))]).unwrap();
        let r = remind_deadlines(&db, &mut gl).unwrap();
        assert_eq!(n(g(&r, "sent")), 0.0);
        assert_eq!(db.all("SELECT * FROM messages WHERE kind='deadline_overdue'", &[]).unwrap().len(), 2);
        let cnt = db.one("SELECT remind_count c, last_reminded_at l FROM order_deadlines WHERE id=1", &[]).unwrap();
        assert_eq!(n(g(&cnt, "c")), 2.0);
        assert!(!s0(g(&cnt, "l")).is_empty());
        // 节点标完成后不再提醒，settle_done 自动标已读
        db.run("UPDATE order_deadlines SET status='done', last_reminded_at=NULL WHERE id=1", &[]).unwrap();
        let r = remind_deadlines(&db, &mut gl).unwrap();
        assert_eq!(n(g(&r, "sent")), 0.0);
        crate::messaging::settle_done(&db, &json!({"id": 4}));
        let unread = db.one("SELECT COUNT(*) n FROM messages WHERE to_id=4 AND read_at IS NULL", &[]).unwrap();
        assert_eq!(n(g(&unread, "n")), 0.0);
        // 关闭提醒开关
        db.run("UPDATE order_deadlines SET status='active' WHERE id=1", &[]).unwrap();
        db.run("INSERT INTO settings(k,v) VALUES('deadline_remind_on','0') ON CONFLICT(k) DO UPDATE SET v='0'", &[]).unwrap();
        let r = remind_deadlines(&db, &mut gl).unwrap();
        assert_eq!(n(g(&r, "sent")), 0.0);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn overdue_summary_and_due_today_not_overdue() {
        let (db, path) = test_db("r2");
        let now = now_cn();
        add_user(&db, 1, "admin", "管理员", "admin");
        db.run("INSERT INTO customers(id,name,owner_id,stage,pool,created_at,updated_at) VALUES(1,'客户甲',1,'交付','正常',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO order_deadlines(customer_id,node_key,stage_name,due_date,set_by,set_by_name,set_at,status,created_at) VALUES(1,'deliver','交付',?,1,'管理员',?,'active',?)", &p![day_cn(0.0), now, now]).unwrap();
        let mut row = json!({"id": 1, "stage": "交付"});
        attach_one(&db, &mut row);
        assert_eq!(truthy(g(&row, "overdue")), false, "今天到期不算超期");
        assert_eq!(s0(g(&row, "deadline_state")), "soon");
        db.run("UPDATE order_deadlines SET due_date=? WHERE customer_id=1", &p![day_cn(2.0)]).unwrap();
        let mut row = json!({"id": 1, "stage": "交付"});
        attach_one(&db, &mut row);
        assert_eq!(truthy(g(&row, "overdue")), true);
        assert_eq!(n(g(&row, "overdue_days")), 2.0);
        assert_eq!(n(g(&row, "overdue_nodes")), 1.0);
        assert_eq!(s0(g(&row, "deadline_state")), "overdue");
        let _ = std::fs::remove_file(path);
    }
}
