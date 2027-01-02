//! Port of node-ref/src/production.js (factory orders, arrivals, missing/replacement parts).
#![allow(non_snake_case)]
use crate::contracts::strn;
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::projects::load_project;
use crate::rt::*;
use crate::tasks::spawn_auto_tasks;

const ORDER_STATUS: [&str; 8] = ["pending", "ordered", "producing", "shipped", "partial", "arrived", "exception", "done"];
fn order_name(x: &str) -> &'static str {
    match x { "pending" => "待下单", "ordered" => "已下单", "producing" => "生产中", "shipped" => "已发货", "partial" => "部分到货", "arrived" => "已到货", "exception" => "异常", "done" => "已完成", _ => "undefined" }
}
fn order_next(x: &str) -> &'static [&'static str] {
    match x { "pending" => &["ordered", "exception"], "ordered" => &["producing", "exception"], "producing" => &["shipped"], "partial" | "arrived" => &["done"], _ => &[] }
}
const PART_STATUS: [&str; 5] = ["requested", "ordered", "arrived", "installed", "cancelled"];
fn part_name(x: &str) -> &'static str { match x { "requested" => "待下单", "ordered" => "已下单", "arrived" => "已到货", "installed" => "已安装", "cancelled" => "已取消", _ => "undefined" } }
fn fnum(v: &V) -> f64 { let f = n(v); if f.is_finite() { f } else { 0.0 } }
fn date_ok_v(v: &V) -> bool { rtest(r"^\d{4}-\d{2}-\d{2}$", &s0(v)) }
fn today_cn() -> String { day_cn(0.0) }
fn upd_set(u: &mut Vec<(String, V)>, k: &str, v: V) { match u.iter_mut().find(|x| x.0 == k) { Some(e) => e.1 = v, None => u.push((k.to_string(), v)) } }
fn upd_sql(table: &str, u: &[(String, V)], id: &V) -> (String, Vec<V>) {
    let mut a: Vec<V> = u.iter().map(|x| x.1.clone()).collect(); a.push(id.clone());
    (format!("UPDATE {} SET {} WHERE id=?", table, u.iter().map(|x| format!("{}=?", x.0)).collect::<Vec<_>>().join(",")), a)
}
/// b.note || b.reason
fn note_or_reason(b: &V) -> &V { if truthy(g(b, "note")) { g(b, "note") } else { g(b, "reason") } }
fn fresh_order_date(db: &Db, id: &V) -> R<V> { db.one("SELECT order_date FROM factory_orders WHERE id=?", &p![id]) }

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    if !p.starts_with("/production/") { return Ok(None); }
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let apply_scope = |wh: &mut Vec<String>, args: &mut Vec<V>| {
        if can(&me, "project.view_all") || can(&me, "issue.view_all") { return; }
        let ids = scope_user_ids(&me).unwrap_or_else(|| vec![mid.clone()]);
        let ph = qmarks(ids.len());
        wh.push(format!("(p.owner_id=? OR p.assignee_id=? OR p.created_by=? OR c.owner_id=? OR p.owner_id IN ({ph}) OR c.owner_id IN ({ph}))"));
        for _ in 0..4 { args.push(mid.clone()); }
        args.extend(ids.clone()); args.extend(ids);
    };
    let next_code = |prefix: &str, table: &str| -> R<String> {
        let ym = jslice(&today_cn(), 0, Some(7)).replacen('-', "", 1);
        let mx = db.one(&format!("SELECT COALESCE(MAX(CAST(substr(code,?) AS INTEGER)),0) n FROM {} WHERE code LIKE ?", table), &p![(prefix.len() + 7) as i64, format!("{}{}%", prefix, ym)])?;
        Ok(format!("{}{}{}", prefix, ym, pad_start(&fstr(n0(g(&mx, "n")) + 1.0), 3, '0')))
    };
    let load_order = |id: &V| -> R<V> {
        let od = db.one("SELECT o.*, p.name project_name, c.name cname
      FROM factory_orders o JOIN projects p ON p.id=o.project_id
      LEFT JOIN customers c ON c.id=o.customer_id WHERE o.id=?", &p![id])?;
        if !truthy(&od) { return Ok(V::Null); }
        Ok(if truthy(&load_project(db, &me, g(&od, "project_id"))?) { od } else { V::Null })
    };
    let load_part = |id: &V| -> R<V> {
        let pt = db.one("SELECT pt.*, p.name project_name, c.name cname
      FROM parts pt JOIN projects p ON p.id=pt.project_id
      LEFT JOIN customers c ON c.id=p.customer_id WHERE pt.id=?", &p![id])?;
        if !truthy(&pt) { return Ok(V::Null); }
        Ok(if truthy(&load_project(db, &me, g(&pt, "project_id"))?) { pt } else { V::Null })
    };
    let touch_order = |oid: &V, now: &str| -> R<()> { if truthy(oid) { db.run("UPDATE factory_orders SET updated_at=? WHERE id=?", &p![now, oid])?; } Ok(()) };
    let qs = |k: &str, max: i64| jslice(cx.req.q(k).unwrap_or_default().trim(), 0, Some(max));
    let qn = |k: &str| n0(&json!(cx.req.q(k).unwrap_or_default()));
    let emp_ok = |uid: &V| -> R<bool> { Ok(truthy(&db.one("SELECT 1 x FROM employees WHERE user_id=? AND status='active'", &p![uid])?)) };
    let proj_owner = |pr: &V| if truthy(g(pr, "assignee_id")) { g(pr, "assignee_id").clone() } else if truthy(g(pr, "owner_id")) { g(pr, "owner_id").clone() } else { mid.clone() };
    const ONF: &str = "工厂订单不存在，或你没有权限查看";
    const PNF: &str = "补件不存在，或你没有权限查看";

    if p == "/production/orders" && m == "GET" {
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        apply_scope(&mut wh, &mut args);
        let pid = qn("project_id");
        if pid != 0.0 { wh.push("o.project_id=?".into()); args.push(num(pid)); }
        let stv = qs("status", 20);
        if !stv.is_empty() {
            if !ORDER_STATUS.contains(&stv.as_str()) { return o(bad400("订单状态取值不对")); }
            wh.push("o.status=?".into()); args.push(json!(stv));
        }
        let kw = qs("q", 40);
        if !kw.is_empty() { wh.push("(o.code LIKE ? OR o.factory_name LIKE ? OR o.category LIKE ? OR o.note LIKE ?)".into()); for _ in 0..4 { args.push(json!(format!("%{}%", kw))); } }
        let rows = db.all(&format!("SELECT o.*, p.name project_name, c.name cname,
        (SELECT COALESCE(SUM(a.qty),0) FROM arrivals a WHERE a.order_id=o.id) received_qty,
        (SELECT a.expected_qty FROM arrivals a WHERE a.order_id=o.id ORDER BY a.id DESC LIMIT 1) expected_qty
      FROM factory_orders o JOIN projects p ON p.id=o.project_id
      LEFT JOIN customers c ON c.id=o.customer_id
      WHERE {} ORDER BY o.order_date DESC, o.id DESC LIMIT 300", wh.join(" AND ")), &args)?;
        return o(json(json!({"rows": rows})));
    }

    if p == "/production/orders" && m == "POST" {
        if !can(&me, "project.edit") && !can(&me, "project.create") { return o(bad("当前角色没有「创建工厂订单」权限", 403)); }
        let b = cx.body();
        let pid = n0(g(&b, "project_id"));
        if pid == 0.0 { return o(bad400("请选择交付项目")); }
        let pr = load_project(db, &me, &num(pid))?;
        if !truthy(&pr) { return o(bad("项目不存在，或你没有权限查看", 404)); }
        let factory = strn(g(&b, "factory_name"), 60);
        if factory.is_empty() { return o(bad400("请填写工厂名称")); }
        if truthy(g(&b, "order_date")) && !date_ok_v(g(&b, "order_date")) { return o(bad400("下单日期格式应为 YYYY-MM-DD")); }
        if truthy(g(&b, "expected_at")) && !date_ok_v(g(&b, "expected_at")) { return o(bad400("预计到货日期格式应为 YYYY-MM-DD")); }
        let on = n0(g(&b, "owner_id"));
        let owner = if on != 0.0 { num(on) } else { mid.clone() };
        if truthy(g(&b, "owner_id")) && !emp_ok(&owner)? { return o(bad400("订单负责人不存在或已离职")); }
        let now = now_cn();
        let code = next_code("GD", "factory_orders")?;
        // v2.19：新建时直接选「已下单 / 生产中」也算完成下单
        let cst = { let x = strn(g(&b, "status"), 20); if x == "ordered" || x == "producing" { "ordered" } else { "pending" } };
        let r = db.run("INSERT INTO factory_orders(code,project_id,customer_id,factory_name,category,order_date,expected_at,status,note,owner_id,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", &p![code, num(pid), g(&pr, "customer_id"), factory, sn(&strn(g(&b, "category"), 40)),
            if truthy(g(&b, "order_date")) { strn(g(&b, "order_date"), 10) } else { today_cn() }, if truthy(g(&b, "expected_at")) { json!(strn(g(&b, "expected_at"), 10)) } else { V::Null },
            cst, sn(&strn(g(&b, "note"), 500)), owner, mid, now, now])?;
        let id = rid(&r);
        if cst != "pending" { crate::stage_flow::mark_order_placed_by_project(db, cx.gl, &me, &num(pid), &if truthy(g(&b, "order_date")) { strn(g(&b, "order_date"), 10) } else { today_cn() })?; }
        audit_s(db, &me, "factory_order", &id, "create", "", &code, &strn(g(&b, "note"), 500))?;
        let _ = spawn_auto_tasks(db, "factory_ordered", &json!({"owner_id": if truthy(&owner) { owner.clone() } else { mid.clone() }, "customer_id": g(&pr, "customer_id"), "project_id": num(pid), "factory_order_id": id, "created_by": mid,
            "note": format!("工厂订单 {} 已下单（{}），请跟踪生产与到货", code, factory)}), &now_cn());
        return o(json(json!({"ok": true, "id": id, "code": code})));
    }

    if let Some(mm) = rmatch(r"^/production/orders/(\d+)$", &p) {
        if m == "GET" || m == "PATCH" {
            let id = cap_n(&mm, 1);
            let od = load_order(&id)?;
            if !truthy(&od) { return o(bad(ONF, 404)); }
            if m == "GET" {
                let arrivals = db.all("SELECT * FROM arrivals WHERE order_id=? ORDER BY id", &p![id])?;
                let parts = db.all("SELECT * FROM parts WHERE order_id=? ORDER BY id", &p![id])?;
                let agg = db.one("SELECT COALESCE(SUM(qty),0) received_qty, MAX(expected_qty) expected_qty FROM arrivals WHERE order_id=?", &p![id])?;
                let ex = g(&agg, "expected_qty");
                return o(json(json!({"order": merge(&od, json!({"received_qty": num(n0(g(&agg, "received_qty"))), "expected_qty": if ex.is_null() { V::Null } else { num(n(ex)) }})), "arrivals": arrivals, "parts": parts})));
            }
            if !can(&me, "project.edit") && !can(&me, "project.create") { return o(bad("当前角色没有「编辑工厂订单」权限", 403)); }
            let b = cx.body();
            let mut upd: Vec<(String, V)> = vec![];
            if has(&b, "factory_name") {
                let v = strn(g(&b, "factory_name"), 60);
                if v.is_empty() { return o(bad400("工厂名称不能为空")); }
                upd_set(&mut upd, "factory_name", json!(v));
            }
            if has(&b, "category") { upd_set(&mut upd, "category", sn(&strn(g(&b, "category"), 40))); }
            if has(&b, "note") { upd_set(&mut upd, "note", sn(&strn(g(&b, "note"), 500))); }
            if has(&b, "order_date") {
                let v = strn(g(&b, "order_date"), 10);
                if !v.is_empty() && !rtest(r"^\d{4}-\d{2}-\d{2}$", &v) { return o(bad400("下单日期格式应为 YYYY-MM-DD")); }
                upd_set(&mut upd, "order_date", sn(&v));
            }
            if has(&b, "expected_at") {
                let v = strn(g(&b, "expected_at"), 10);
                if !v.is_empty() && !rtest(r"^\d{4}-\d{2}-\d{2}$", &v) { return o(bad400("预计到货日期格式应为 YYYY-MM-DD")); }
                upd_set(&mut upd, "expected_at", sn(&v));
            }
            if has(&b, "owner_id") {
                let v = n0(g(&b, "owner_id"));
                if v != 0.0 && !emp_ok(&num(v))? { return o(bad400("订单负责人不存在或已离职")); }
                upd_set(&mut upd, "owner_id", if v == 0.0 { V::Null } else { num(v) });
            }
            let from = s(g(&od, "status")); let mut to = from.clone();
            let mut status_changed = false;
            let reason = strn(note_or_reason(&b), 500);
            if has(&b, "status") && strn(g(&b, "status"), 20) != from {
                to = strn(g(&b, "status"), 20);
                if !ORDER_STATUS.contains(&to.as_str()) { return o(bad400("订单状态取值不对")); }
                if !order_next(&from).contains(&to.as_str()) { return o(bad400(&format!("订单当前是「{}」，不能改为「{}」", order_name(&from), order_name(&to)))); }
                if to == "exception" {
                    if reason.is_empty() { return o(bad400("取消订单请填写原因")); }
                    upd_set(&mut upd, "note", json!(reason));
                }
                if to == "done" && !truthy(g(&od, "arrived_at")) { return o(bad400("订单还有未到货数量，完成前请先登记到货")); }
                upd_set(&mut upd, "status", json!(to));
                status_changed = true;
            }
            if upd.is_empty() { return o(bad400("没有要修改的内容")); }
            upd_set(&mut upd, "updated_at", json!(now_cn()));
            let (sql, args) = upd_sql("factory_orders", &upd, &id);
            db.run(&sql, &args)?;
            audit_s(db, &me, "factory_order", &id, if to != from { if to == "exception" { "cancel" } else { "advance" } } else { "edit" }, &from, &to, &reason)?;
            // v2.19：工厂订单推进到「已下单」及之后 = 完成下单，写入客户下单时间（进入生产的硬闸门）
            if status_changed && ["ordered", "producing", "shipped", "partial", "arrived", "done"].contains(&to.as_str()) {
                if s0(g(&od, "status")) == "pending" {
                    let when = { let x = s0(g(&fresh_order_date(db, &id)?, "order_date")); if x.is_empty() { today_cn() } else { jslice(&x, 0, Some(10)) } };
                    crate::stage_flow::mark_order_placed_by_project(db, cx.gl, &me, g(&od, "project_id"), &when)?;
                }
            }
            let fresh = db.one("SELECT * FROM factory_orders WHERE id=?", &p![id])?;
            return o(json(json!({"ok": true, "order": fresh})));
        }
    }

    if let (Some(mm), true) = (rmatch(r"^/production/orders/(\d+)/arrivals$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let od = load_order(&id)?;
        if !truthy(&od) { return o(bad(ONF, 404)); }
        if !can(&me, "project.edit") && !can(&me, "project.create") && !can(&me, "issue.handle") { return o(bad("当前角色没有「登记到货」权限", 403)); }
        let ost = s(g(&od, "status"));
        if !["shipped", "partial", "arrived"].contains(&ost.as_str()) { return o(bad400(&format!("订单当前是「{}」，发货后才能登记到货", order_name(&ost)))); }
        let b = cx.body();
        let qty = fnum(g(&b, "qty"));
        if qty <= 0.0 { return o(bad400("本次到货数量必须大于 0")); }
        let mut expected = fnum(g(&b, "expected_qty"));
        if expected <= 0.0 {
            let last = db.one("SELECT expected_qty FROM arrivals WHERE order_id=? ORDER BY id DESC LIMIT 1", &p![id])?;
            expected = if truthy(&last) { fnum(g(&last, "expected_qty")) } else { 0.0 };
            if expected == 0.0 { expected = qty; }
        }
        let at = if truthy(g(&b, "arrived_at")) { strn(g(&b, "arrived_at"), 19) } else { now_cn() };
        let now = now_cn();
        db.run("INSERT INTO arrivals(order_id,project_id,arrived_at,qty,expected_qty,note,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?)", &p![id, g(&od, "project_id"), at, num(qty), num(expected), sn(&strn(g(&b, "note"), 500)), mid, now])?;
        let agg = db.one("SELECT COALESCE(SUM(qty),0) received_qty FROM arrivals WHERE order_id=?", &p![id])?;
        let received = n0(g(&agg, "received_qty"));
        let full = received >= expected;
        let status = if full { "arrived" } else { "partial" };
        let mut upd: Vec<(String, V)> = vec![("status".into(), json!(status)), ("updated_at".into(), json!(now))];
        if full && !truthy(g(&od, "arrived_at")) { upd.push(("arrived_at".into(), json!(at))); }
        let (sql, args) = upd_sql("factory_orders", &upd, &id);
        db.run(&sql, &args)?;
        audit_s(db, &me, "factory_order", &id, "arrive", &ost, status, &format!("到货 {}，累计 {}/{}", fstr(qty), fstr(received), fstr(expected)))?;
        if full {
            let _ = (|| -> R<()> {
                let pr = db.one("SELECT owner_id,assignee_id FROM projects WHERE id=?", &p![g(&od, "project_id")])?;
                spawn_auto_tasks(db, "order_arrived", &json!({"owner_id": proj_owner(&pr), "customer_id": g(&od, "customer_id"), "project_id": g(&od, "project_id"), "factory_order_id": id, "created_by": mid,
                    "note": format!("工厂订单 {} 已全部到货（{}），请安排安装", s(g(&od, "code")), fstr(received))}), &now)?;
                Ok(())
            })();
        }
        return o(json(json!({"ok": true, "status": status, "received_qty": num(received), "expected_qty": num(expected)})));
    }

    if p == "/production/parts" && m == "GET" {
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        apply_scope(&mut wh, &mut args);
        let pid = qn("project_id");
        if pid != 0.0 { wh.push("pt.project_id=?".into()); args.push(num(pid)); }
        let stv = qs("status", 20);
        if !stv.is_empty() {
            if !PART_STATUS.contains(&stv.as_str()) { return o(bad400("补件状态取值不对")); }
            wh.push("pt.status=?".into()); args.push(json!(stv));
        }
        let rows = db.all(&format!("SELECT pt.*, p.name project_name, c.name cname, o.code order_code
      FROM parts pt JOIN projects p ON p.id=pt.project_id
      LEFT JOIN customers c ON c.id=p.customer_id
      LEFT JOIN factory_orders o ON o.id=pt.order_id
      WHERE {} ORDER BY pt.updated_at DESC, pt.id DESC LIMIT 300", wh.join(" AND ")), &args)?;
        return o(json(json!({"rows": rows})));
    }

    if p == "/production/parts" && m == "POST" {
        if !can(&me, "issue.handle") && !can(&me, "project.edit") { return o(bad("当前角色没有「登记缺件 / 补件」权限", 403)); }
        let b = cx.body();
        let pid = n0(g(&b, "project_id"));
        if pid == 0.0 { return o(bad400("请选择交付项目")); }
        let pr = load_project(db, &me, &num(pid))?;
        if !truthy(&pr) { return o(bad("项目不存在，或你没有权限查看", 404)); }
        let name = strn(g(&b, "name"), 60);
        if name.is_empty() { return o(bad400("请填写补件名称")); }
        let qty = fnum(g(&b, "qty"));
        if qty <= 0.0 { return o(bad400("补件数量必须大于 0")); }
        let oid = n0(g(&b, "order_id"));
        if oid != 0.0 {
            let od = db.one("SELECT id,project_id FROM factory_orders WHERE id=?", &p![num(oid)])?;
            if !truthy(&od) || n(g(&od, "project_id")) != pid { return o(bad400("关联的工厂订单不存在，或不属于该项目")); }
        }
        if truthy(g(&b, "expected_at")) && !date_ok_v(g(&b, "expected_at")) { return o(bad400("预计到货日期格式应为 YYYY-MM-DD")); }
        let now = now_cn();
        let code = next_code("BJ", "parts")?;
        let oidv = if oid == 0.0 { V::Null } else { num(oid) };
        let r = db.run("INSERT INTO parts(code,project_id,order_id,name,qty,reason,status,factory,ordered_at,expected_at,arrived_at,installed_at,note,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", &p![code, num(pid), oidv, name, num(qty), sn(&strn(g(&b, "reason"), 300)), "requested",
            sn(&strn(g(&b, "factory"), 60)), V::Null, if truthy(g(&b, "expected_at")) { json!(strn(g(&b, "expected_at"), 10)) } else { V::Null }, V::Null, V::Null,
            sn(&strn(g(&b, "note"), 500)), mid, now, now])?;
        let id = rid(&r);
        touch_order(&oidv, &now)?;
        audit_s(db, &me, "part", &id, "create", "", "requested", &strn(g(&b, "reason"), 300))?;
        return o(json(json!({"ok": true, "id": id, "code": code})));
    }

    if let (Some(mm), true) = (rmatch(r"^/production/parts/(\d+)$", &p), m == "PATCH") {
        let id = cap_n(&mm, 1);
        let pt = load_part(&id)?;
        if !truthy(&pt) { return o(bad(PNF, 404)); }
        if !can(&me, "issue.handle") && !can(&me, "project.edit") { return o(bad("当前角色没有「编辑补件」权限", 403)); }
        let b = cx.body();
        let mut upd: Vec<(String, V)> = vec![];
        if has(&b, "name") {
            let v = strn(g(&b, "name"), 60);
            if v.is_empty() { return o(bad400("补件名称不能为空")); }
            upd_set(&mut upd, "name", json!(v));
        }
        if has(&b, "qty") {
            let v = fnum(g(&b, "qty"));
            if v <= 0.0 { return o(bad400("补件数量必须大于 0")); }
            upd_set(&mut upd, "qty", num(v));
        }
        if has(&b, "reason") { upd_set(&mut upd, "reason", sn(&strn(g(&b, "reason"), 300))); }
        if has(&b, "factory") { upd_set(&mut upd, "factory", sn(&strn(g(&b, "factory"), 60))); }
        if has(&b, "note") { upd_set(&mut upd, "note", sn(&strn(g(&b, "note"), 500))); }
        if has(&b, "expected_at") {
            let v = strn(g(&b, "expected_at"), 10);
            if !v.is_empty() && !rtest(r"^\d{4}-\d{2}-\d{2}$", &v) { return o(bad400("预计到货日期格式应为 YYYY-MM-DD")); }
            upd_set(&mut upd, "expected_at", sn(&v));
        }
        if upd.is_empty() { return o(bad400("没有要修改的内容")); }
        let now = now_cn();
        upd_set(&mut upd, "updated_at", json!(now));
        let (sql, args) = upd_sql("parts", &upd, &id);
        db.run(&sql, &args)?;
        touch_order(g(&pt, "order_id"), &now)?;
        audit_s(db, &me, "part", &id, "edit", "", "", &strn(g(&b, "reason"), 300))?;
        return o(json(json!({"ok": true, "part": db.one("SELECT * FROM parts WHERE id=?", &p![id])?})));
    }

    if let (Some(mm), true) = (rmatch(r"^/production/parts/(\d+)/(order|arrive|install|cancel)$", &p), m == "POST") {
        let id = cap_n(&mm, 1); let act = mm[2].as_str();
        let pt = load_part(&id)?;
        if !truthy(&pt) { return o(bad(PNF, 404)); }
        if !can(&me, "issue.handle") && !can(&me, "project.edit") { return o(bad("当前角色没有「处理补件」权限", 403)); }
        let (from, to, at, label): (&[&str], &str, Option<&str>, &str) = match act {
            "order" => (&["requested"], "ordered", Some("ordered_at"), "下单"),
            "arrive" => (&["ordered"], "arrived", Some("arrived_at"), "到货"),
            "install" => (&["arrived"], "installed", Some("installed_at"), "安装"),
            _ => (&["requested", "ordered"], "cancelled", None, "取消"),
        };
        let cur = s(g(&pt, "status"));
        if !from.contains(&cur.as_str()) { return o(bad400(&format!("补件当前是「{}」，不能执行「{}」", part_name(&cur), label))); }
        let b = cx.body();
        let now = now_cn();
        let mut upd: Vec<(String, V)> = vec![("status".into(), json!(to)), ("updated_at".into(), json!(now))];
        if let Some(a) = at { upd.push((a.to_string(), json!(now))); }
        let reason = strn(note_or_reason(&b), 300);
        if act == "cancel" && !reason.is_empty() { upd.push(("note".into(), json!(reason))); }
        let (sql, args) = upd_sql("parts", &upd, &id);
        db.run(&sql, &args)?;
        touch_order(g(&pt, "order_id"), &now)?;
        audit_s(db, &me, "part", &id, act, &cur, to, &reason)?;
        // v3.1：问题单自动生成的补件单，状态变化回写问题单日志
        if truthy(g(&pt, "issue_id")) {
            let _ = db.run("INSERT INTO issue_logs(issue_id,action,actor_id,actor_name,note,from_status,to_status,created_at) VALUES(?,?,?,?,?,?,?,?)",
                &p![g(&pt, "issue_id"), format!("part_{}", act), mid, g(&me, "name"), format!("补件 {} {}", s0(g(&pt, "code")), label), V::Null, V::Null, now]);
        }
        if act == "arrive" {
            let _ = (|| -> R<()> {
                let pr = db.one("SELECT owner_id,assignee_id,customer_id FROM projects WHERE id=?", &p![g(&pt, "project_id")])?;
                spawn_auto_tasks(db, "part_arrived", &json!({"owner_id": proj_owner(&pr), "customer_id": if truthy(&pr) { g(&pr, "customer_id").clone() } else { json!(0) }, "project_id": g(&pt, "project_id"),
                    "factory_order_id": or(g(&pt, "order_id"), json!(0)), "created_by": mid, "note": format!("补件 {}（{}）已到货，请重新安排安装", s0(g(&pt, "code")), s(g(&pt, "name")))}), &now)?;
                Ok(())
            })();
        }
        return o(json(json!({"ok": true, "part": db.one("SELECT * FROM parts WHERE id=?", &p![id])?})));
    }

    if p == "/production/summary" && m == "GET" {
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        apply_scope(&mut wh, &mut args);
        let (from, to) = (qs("from", 10), qs("to", 10));
        if !from.is_empty() {
            if !rtest(r"^\d{4}-\d{2}-\d{2}$", &from) { return o(bad400("起始日期格式应为 YYYY-MM-DD")); }
            wh.push("o.order_date>=?".into()); args.push(json!(from));
        }
        if !to.is_empty() {
            if !rtest(r"^\d{4}-\d{2}-\d{2}$", &to) { return o(bad400("截止日期格式应为 YYYY-MM-DD")); }
            wh.push("o.order_date<=?".into()); args.push(json!(to));
        }
        let base = format!("FROM factory_orders o JOIN projects p ON p.id=o.project_id
      LEFT JOIN customers c ON c.id=o.customer_id WHERE {}", wh.join(" AND "));
        let mut pwh = vec!["1=1".to_string()]; let mut pargs: Vec<V> = vec![];
        apply_scope(&mut pwh, &mut pargs);
        let today = json!(today_cn());
        let by_st = db.all(&format!("SELECT o.status, COUNT(*) n {} GROUP BY o.status", base), &args)?;
        let overdue = db.all(&format!("SELECT COUNT(*) n {} AND o.expected_at IS NOT NULL AND substr(o.expected_at,1,10)<? AND o.status NOT IN ('arrived','done')", base), &cat(&args, &[today.clone()]))?;
        let by_f = db.all(&format!("SELECT COALESCE(NULLIF(TRIM(o.factory_name),''),'未填工厂') factory, COUNT(*) n,
          SUM(CASE WHEN o.expected_at IS NOT NULL AND substr(o.expected_at,1,10)<? AND o.status NOT IN ('arrived','done') THEN 1 ELSE 0 END) overdue
          {} GROUP BY factory ORDER BY n DESC", base), &cat(&args, &[today]))?; // Node oddity kept: binds `...args, today` although the date placeholder comes first in the SQL
        let open = db.one(&format!("SELECT COUNT(*) n FROM parts pt JOIN projects p ON p.id=pt.project_id
          LEFT JOIN customers c ON c.id=p.customer_id
          WHERE {} AND pt.status NOT IN ('installed','cancelled')", pwh.join(" AND ")), &pargs)?;
        let mut cnt = [0.0f64; 8];
        for r in &by_st { if let Some(i) = ORDER_STATUS.iter().position(|x| Some(*x) == g(r, "status").as_str()) { cnt[i] = n0(g(r, "n")); } }
        let mut by = serde_json::Map::new();
        for (i, k) in ORDER_STATUS.iter().enumerate() { by.insert(k.to_string(), num(cnt[i])); }
        return o(json(json!({"total": num(cnt.iter().sum()), "by_status": by, "overdue": num(overdue.first().map(|r| n0(g(r, "n"))).unwrap_or(0.0)), "open_parts": num(n0(g(&open, "n"))),
            "by_factory": by_f.iter().map(|r| json!({"factory": g(r, "factory"), "count": num(n0(g(r, "n"))), "overdue": num(n0(g(r, "overdue")))})).collect::<Vec<V>>()})));
    }
    Ok(None)
}
