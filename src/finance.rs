//! Port of node-ref/src/finance.js (receivables, payments attribution, contract amount, refunds).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::messaging::{notify, users_by_role};
use crate::p;
use crate::rt::*;

const MONEY: [&str; 9] = ["amount", "contract_amount", "paid", "unpaid", "balance", "pay_sum", "paid_amount", "diff", "overdue_amount"];
fn mask(see: bool, v: V, extra: &[&str]) -> V {
    if see || !v.is_object() { return v; }
    let mut r = v;
    if let Some(m) = r.as_object_mut() { for k in MONEY.iter().chain(extra.iter()) { if m.contains_key(*k) { m.insert(k.to_string(), V::Null); } } }
    r
}
fn sor(v: &V, d: &str) -> String { if truthy(v) { s(v) } else { d.to_string() } }
fn date_ok(x: &str) -> bool { rtest(r"^\d{4}-\d{2}-\d{2}$", x) }
fn proj_scope(me: &V) -> Option<(String, Vec<V>)> {
    // v2.18：有任一财务查看权限（finance.view / approve / refund）的岗位看全店，不再按「自己名下客户」过滤成空表
    if can(me, "project.view_all") || can(me, "finance.view") || can(me, "finance.approve") || can(me, "finance.refund") { return None; }
    let (sql, args) = scope_sql_for(me, "c.owner_id");
    let id = g(me, "id").clone();
    Some((format!("(p.owner_id=? OR p.assignee_id=? OR p.created_by=?{})", if sql.is_empty() { String::new() } else { format!(" OR {}", sql) }), cat(&[id.clone(), id.clone(), id], &args)))
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let mn = s(g(&me, "name"));
    let see = can(&me, "cust.see_amount");
    let can_view = can(&me, "finance.view") || can(&me, "finance.approve") || can(&me, "finance.refund");
    let qp = |k: &str| cx.req.q(k).unwrap_or_default();
    const NOVIEW: &str = "当前角色没有财务查看权限";

    if p == "/finance/overview" && m == "GET" {
        if !can_view { return o(bad(NOVIEW, 403)); }
        let rows = db.all("SELECT p.id,p.name,p.status,p.stage,p.contract_amount,
        c.id customer_id,c.name customer_name,c.code customer_code,
        COALESCE((SELECT SUM(ct.amount) FROM contracts ct WHERE ct.project_id=p.id AND ct.status IN ('active','changed','done')),0) contract_sum,
        COALESCE((SELECT SUM(amount) FROM payments WHERE project_id=p.id),0) paid,
        (SELECT MAX(pay_date) FROM payments WHERE project_id=p.id) last_pay_date
      FROM projects p JOIN customers c ON c.id=p.customer_id
      ORDER BY CASE WHEN p.status='active' THEN 0 ELSE 1 END, p.id DESC LIMIT 300", &[])?;
        let projects: Vec<V> = rows.iter().map(|r| {
            // v2.18 合同口径：优先用挂到该项目的生效合同合计（active/changed/done），没有再用项目上的 contract_amount（老数据）
            let csum = n(&or(g(r, "contract_sum"), json!(0)));
            let contract = if csum > 0.0 { csum } else { n(&or(g(r, "contract_amount"), json!(0))) };
            let paid = n(&or(g(r, "paid"), json!(0)));
            merge(r, json!({"contract_amount": num(contract), "paid": num(paid), "balance": num(if contract > 0.0 { (contract - paid).max(0.0) } else { (-paid).max(0.0) })}))
        }).collect();
        // v2.18：老合同 project_id 为空（历史数据）仍可见、可补挂到该项目所属客户的订单
        let un_contracts = db.all("SELECT ct.id,ct.code,ct.customer_id,c.name customer_name,c.code customer_code,ct.amount,ct.sign_date,ct.status
      FROM contracts ct JOIN customers c ON c.id=ct.customer_id
      WHERE ct.project_id IS NULL AND ct.status<>'cancelled' AND c.deleted_at IS NULL
      ORDER BY ct.id DESC LIMIT 100", &[])?;
        let un_q = jslice(qp("un_q").trim(), 0, Some(40));
        let un_where = format!("pay.project_id IS NULL{}", if un_q.is_empty() { "" } else { " AND (c.name LIKE ? OR pay.kind LIKE ? OR pay.method LIKE ? OR pay.note LIKE ?)" });
        let like = json!(format!("%{}%", un_q));
        let un_args: Vec<V> = if un_q.is_empty() { vec![] } else { vec![like.clone(), like.clone(), like.clone(), like] };
        let un_count = db.one(&format!("SELECT COUNT(*) n, COALESCE(SUM(pay.amount),0) amt FROM payments pay JOIN customers c ON c.id=pay.customer_id WHERE {}", un_where), &un_args)?;
        let un_page = n0(&json!(qp("un_page"))).max(0.0);
        let unassigned = db.all(&format!("SELECT pay.id,pay.customer_id,c.name customer_name,c.code customer_code,pay.pay_date,pay.amount,pay.method,pay.kind,pay.note,pay.created_at
      FROM payments pay JOIN customers c ON c.id=pay.customer_id WHERE {} ORDER BY pay.id DESC LIMIT ? OFFSET ?", un_where), &cat(&un_args, &[json!(100), num(un_page * 100.0)]))?;
        let refunds = db.all("SELECT r.*,c.name customer_name,p.name project_name
      FROM refund_requests r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN projects p ON p.id=r.project_id
      ORDER BY r.id DESC LIMIT 100", &[])?;
        let active: Vec<&V> = projects.iter().filter(|r| st(g(r, "status")) == "active").collect();
        let sum = |k: &str| active.iter().fold(0.0, |a, r| a + n0(g(r, k)));
        let cnt = |x: &str| refunds.iter().filter(|r| st(g(r, "status")) == x).count();
        let summary = json!({"contracts": num(sum("contract_amount")), "paid": num(sum("paid")), "balance": num(sum("balance")), "pendingRefunds": cnt("pending"), "approvedRefunds": cnt("approved")});
        return o(json(json!({
            "projects": projects.into_iter().map(|r| mask(see, r, &[])).collect::<Vec<V>>(),
            "unassigned_contracts": un_contracts.into_iter().map(|r| mask(see, r, &[])).collect::<Vec<V>>(),
            "unassigned": unassigned.into_iter().map(|r| mask(see, r, &[])).collect::<Vec<V>>(),
            "unassigned_total": mask(see, json!({"count": num(n0(g(&un_count, "n"))), "amount": num(n0(g(&un_count, "amt")))}), &[]),
            "un_page": num(un_page), "un_limit": 100, "un_q": un_q,
            "refunds": refunds.into_iter().map(|r| mask(see, r, &[])).collect::<Vec<V>>(),
            "summary": mask(see, summary, &["contracts"]),
        })));
    }

    if p == "/finance/payments" && m == "GET" {
        if !can_view { return o(bad(NOVIEW, 403)); }
        let pid = n0(&json!(qp("project_id"))); let cid = n0(&json!(qp("customer_id")));
        let (w, args) = if pid != 0.0 { (" AND pay.project_id=?", vec![num(pid)]) } else if cid != 0.0 { (" AND pay.customer_id=?", vec![num(cid)]) } else { ("", vec![]) };
        let rows = db.all(&format!("SELECT pay.id,pay.customer_id,pay.project_id,pay.pay_date,pay.amount,pay.method,pay.kind,pay.note,pay.created_at,
        c.name customer_name, p.name project_name
      FROM payments pay JOIN customers c ON c.id=pay.customer_id LEFT JOIN projects p ON p.id=pay.project_id
      WHERE 1=1{} ORDER BY pay.id DESC LIMIT 300", w), &args)?;
        return o(json(json!({"rows": rows.into_iter().map(|r| mask(see, r, &[])).collect::<Vec<V>>()})));
    }

    if p == "/finance/receivables" && m == "GET" {
        if !can_view { return o(bad(NOVIEW, 403)); }
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        if let Some((sql, a)) = proj_scope(&me) { wh.push(sql); args.extend(a); }
        let owner = n0(&json!(qp("owner_id")));
        if owner != 0.0 { wh.push("p.owner_id=?".into()); args.push(num(owner)); }
        let raw = db.all(&format!("SELECT p.id project_id,p.name project_name,p.status,p.stage,
        c.id customer_id,c.name customer_name,c.code customer_code,
        COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.project_id=p.id),0) paid,
        (SELECT SUM(ct.amount) FROM contracts ct WHERE ct.project_id=p.id AND ct.status IN ('active','changed','done')) contract_sum,
        p.contract_amount,p.due_date,p.install_at,
        (SELECT MAX(substr(ac.at,1,10)) FROM acceptances ac WHERE ac.project_id=p.id AND ac.at IS NOT NULL AND substr(ac.at,1,10)<>'') accept_date,
        o.id owner_id,o.name owner_name
      FROM projects p JOIN customers c ON c.id=p.customer_id
      LEFT JOIN users o ON o.id=p.owner_id
      WHERE {}
      ORDER BY p.id DESC LIMIT 1000", wh.join(" AND ")), &args)?;
        let today = jslice(&now_cn(), 0, Some(10));
        let d10 = |v: &V| { let x = jslice(&s0(v), 0, Some(10)); if date_ok(&x) { Some(x) } else { None } };
        let dp = |d: &str| date_parse(&format!("{}T00:00:00+08:00", d)).map(|x| x as f64).unwrap_or(f64::NAN);
        let days = |d: &str| jround((dp(&today) - dp(d)) / 86400000.0);
        let rr = |v: &V| r2(n(&or(v, json!(0))));
        struct Row { v: V, oa: f64, od: f64, un: f64, pid: f64, c: f64, paid: f64 }
        let mut rows: Vec<Row> = raw.iter().map(|r| {
            let paid = rr(g(r, "paid")); let csum = rr(g(r, "contract_sum"));
            let contract = if csum > 0.0 { csum } else { rr(g(r, "contract_amount")) };
            let unpaid = r2((contract - paid).max(0.0));
            let (ad, idt, dd) = (d10(g(r, "accept_date")), d10(g(r, "install_at")), d10(g(r, "due_date")));
            let src = if ad.is_some() { json!("acceptance") } else if idt.is_some() { json!("install") } else if dd.is_some() { json!("due") } else { V::Null };
            let base = ad.or(idt).or(dd);
            let od = match &base { Some(b) if b.as_str() < today.as_str() && unpaid > 0.0 => days(b), _ => 0.0 };
            let oa = if od > 0.0 { unpaid } else { 0.0 };
            let aging = match &base { None => "未约定", Some(b) => { let d = days(b); if d <= 30.0 { "0-30" } else if d <= 60.0 { "31-60" } else if d <= 90.0 { "61-90" } else { "90+" } } };
            Row { v: json!({"project_id": g(r, "project_id"), "project_name": g(r, "project_name"), "status": g(r, "status"), "stage": g(r, "stage"),
                "customer_id": g(r, "customer_id"), "customer_name": g(r, "customer_name"), "customer_code": g(r, "customer_code"),
                "contract_amount": num(contract), "paid": num(paid), "unpaid": num(unpaid), "base_date": base, "base_source": src, "overdue_days": num(od), "overdue_amount": num(oa), "aging": aging,
                "owner_id": g(r, "owner_id"), "owner_name": g(r, "owner_name")}), oa, od, un: unpaid, pid: n(g(r, "project_id")), c: contract, paid }
        }).collect();
        if qp("overdue_only") == "1" { rows.retain(|r| r.oa > 0.0); }
        rows.sort_by(|a, b| { for d in [b.oa - a.oa, b.od - a.od, b.un - a.un, b.pid - a.pid] { if d < 0.0 { return std::cmp::Ordering::Less; } if d > 0.0 { return std::cmp::Ordering::Greater; } } std::cmp::Ordering::Equal });
        let mut t = [0.0f64; 4];
        for r in &rows { t[0] += r.c; t[1] += r.paid; t[2] += r.un; t[3] += r.oa; }
        let totals = json!({"contract_amount": num(r2(t[0])), "paid": num(r2(t[1])), "unpaid": num(r2(t[2])), "overdue_amount": num(r2(t[3]))});
        return o(json(json!({"rows": rows.into_iter().map(|r| mask(see, r.v, &[])).collect::<Vec<V>>(), "totals": mask(see, totals, &[])})));
    }

    if (p == "/finance/reconciliation" || p == "/finance/refunds") && m == "GET" {
        if !can_view { return o(bad(NOVIEW, 403)); }
        let from = jslice(qp("from").trim(), 0, Some(10)); let to = jslice(qp("to").trim(), 0, Some(10));
        if !from.is_empty() && !date_ok(&from) { return o(bad400("起始日期格式应为 YYYY-MM-DD")); }
        if !to.is_empty() && !date_ok(&to) { return o(bad400("截止日期格式应为 YYYY-MM-DD")); }
        let mut args: Vec<V> = vec![];
        if p == "/finance/reconciliation" {
            let mut wh = vec!["c.deleted_at IS NULL".to_string()];
            if !from.is_empty() || !to.is_empty() {
                wh.push(format!("c.id IN (SELECT customer_id FROM payments WHERE 1=1{}{})", if from.is_empty() { "" } else { " AND pay_date>=?" }, if to.is_empty() { "" } else { " AND pay_date<=?" }));
                if !from.is_empty() { args.push(json!(from)); } if !to.is_empty() { args.push(json!(to)); }
            }
            let raw = db.all(&format!("SELECT c.id customer_id,c.name customer_name,c.code customer_code,
        (SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=c.id) pay_sum,COALESCE(c.paid_amount,0) paid_amount
      FROM customers c
      WHERE {} AND ABS((SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=c.id)-COALESCE(c.paid_amount,0))>0.005
      ORDER BY ABS((SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=c.id)-COALESCE(c.paid_amount,0)) DESC,c.id DESC
      LIMIT 1000", wh.join(" AND ")), &args)?;
            let mut t = [0.0f64; 3];
            let rows: Vec<V> = raw.iter().map(|r| {
                let (a, b, d) = (r2(n(&or(g(r, "pay_sum"), json!(0)))), r2(n(&or(g(r, "paid_amount"), json!(0)))), r2(n(g(r, "pay_sum")) - n(g(r, "paid_amount"))));
                t[0] += a; t[1] += b; t[2] += d;
                mask(see, json!({"customer_id": g(r, "customer_id"), "customer_name": g(r, "customer_name"), "customer_code": g(r, "customer_code"), "pay_sum": num(a), "paid_amount": num(b), "diff": num(d)}), &[])
            }).collect();
            let totals = json!({"count": rows.len(), "pay_sum": num(r2(t[0])), "paid_amount": num(r2(t[1])), "diff": num(r2(t[2]))});
            return o(json(json!({"rows": rows, "totals": mask(see, totals, &[])})));
        }
        let mut wh = vec!["1=1".to_string()];
        if let Some((sql, a)) = proj_scope(&me) { wh.push(format!("(r.project_id IS NULL OR {})", sql)); args.extend(a); }
        if !from.is_empty() { wh.push("substr(r.created_at,1,10)>=?".into()); args.push(json!(from)); }
        if !to.is_empty() { wh.push("substr(r.created_at,1,10)<=?".into()); args.push(json!(to)); }
        let raw = db.all(&format!("SELECT r.id,r.customer_id,r.project_id,r.payment_id,r.amount,r.reason,r.status,
        r.requested_by,r.requested_name,r.requested_at,
        r.approved_by,r.approved_name,r.approved_at,r.approve_note,
        r.executed_by,r.executed_name,r.executed_at,r.created_at,
        c.name customer_name,p.name project_name
      FROM refund_requests r
      LEFT JOIN customers c ON c.id=r.customer_id
      LEFT JOIN projects p ON p.id=r.project_id
      WHERE {}
      ORDER BY r.created_at DESC,r.id DESC LIMIT 1000", wh.join(" AND ")), &args)?;
        let mut bs: Vec<(String, f64, f64)> = ["pending", "approved", "rejected", "executed", "cancelled"].iter().map(|x| (x.to_string(), 0.0, 0.0)).collect();
        let mut total = 0.0;
        let rows: Vec<V> = raw.iter().map(|r| {
            let a = r2(n(&or(g(r, "amount"), json!(0)))); total += a;
            let k = s(g(r, "status"));
            let ix = match bs.iter().position(|x| x.0 == k) { Some(i) => i, None => { bs.push((k, 0.0, 0.0)); bs.len() - 1 } };
            bs[ix].1 += 1.0; bs[ix].2 = r2(bs[ix].2 + a);
            mask(see, merge(r, json!({"amount": num(a)})), &[])
        }).collect();
        let mut by = serde_json::Map::new();
        for (k, c, a) in &bs { by.insert(k.clone(), mask(see, json!({"count": num(*c), "amount": num(*a)}), &[])); }
        let by = V::Object(by);
        return o(json(json!({"rows": rows, "by_status": by, "totals": mask(see, json!({"count": raw.len(), "amount": num(r2(total)), "by_status": by}), &[])})));
    }

    if p == "/finance/contract" && m == "POST" {
        if !can(&me, "finance.write_contract") { return o(bad("当前角色没有「设置合同金额」权限", 403)); }
        let b = cx.body();
        let pid = n0(g(&b, "project_id")); let amt = if has(&b, "contract_amount") { n(g(&b, "contract_amount")) } else { f64::NAN };
        if pid == 0.0 { return o(bad400("缺少订单")); }
        if amt.is_nan() || amt < 0.0 { return o(bad400("合同金额不合法")); }
        let pr = db.one("SELECT id,contract_amount FROM projects WHERE id=?", &p![num(pid)])?;
        if !truthy(&pr) { return o(bad("订单不存在", 404)); }
        db.run("UPDATE projects SET contract_amount=?, updated_at=? WHERE id=?", &p![num(amt), now_cn(), num(pid)])?;
        let old = g(&pr, "contract_amount");
        audit_s(db, &me, "project", &num(pid), "contract_amount", &if old.is_null() { String::new() } else { s(old) }, &fstr(amt), "")?;
        return o(json(json!({"ok": true})));
    }

    if let (Some(pm), true) = (rmatch(r"^/finance/payments/(\d+)/assign$", &p), m == "POST") {
        let pay_id = cap_n(&pm, 1);
        if !can(&me, "finance.assign_payment") { return o(bad("当前角色没有「收款归属」权限", 403)); }
        let b = cx.body();
        let pid = n0(g(&b, "project_id"));
        if pid == 0.0 { return o(bad400("请选择订单")); }
        let pay = db.one("SELECT * FROM payments WHERE id=?", &p![pay_id])?;
        if !truthy(&pay) { return o(bad("收款记录不存在", 404)); }
        let pr = db.one("SELECT id,customer_id,name FROM projects WHERE id=?", &p![num(pid)])?;
        if !truthy(&pr) { return o(bad("订单不存在", 404)); }
        if !eq(g(&pr, "customer_id"), g(&pay, "customer_id")) { return o(bad400("订单不属于该收款的客户")); }
        db.run("UPDATE payments SET project_id=?, assigned_by=?, assigned_at=? WHERE id=?", &p![num(pid), mid, now_cn(), pay_id])?;
        audit(db, &me, "payment", &pay_id, "assign", &json!(""), g(&pr, "name"), &json!("收款归属订单"))?;
        return o(json(json!({"ok": true})));
    }

    // v2.18：把未归属的老合同补挂到订单（同客户），财务 / 负责人可用
    if let (Some(cm), true) = (rmatch(r"^/finance/contracts/(\d+)/assign$", &p), m == "POST") {
        let ct_id = cap_n(&cm, 1);
        if !(can(&me, "finance.assign_payment") || can(&me, "finance.write_contract") || crate::core::is_top(&me)) { return o(bad("当前角色没有「合同归属」权限", 403)); }
        let b = cx.body();
        let pid = n0(g(&b, "project_id"));
        if pid == 0.0 { return o(bad400("请选择订单")); }
        let ct = db.one("SELECT * FROM contracts WHERE id=?", &p![ct_id])?;
        if !truthy(&ct) { return o(bad("合同不存在", 404)); }
        let pr = db.one("SELECT id,customer_id,name FROM projects WHERE id=?", &p![num(pid)])?;
        if !truthy(&pr) { return o(bad("订单不存在", 404)); }
        if !eq(g(&pr, "customer_id"), g(&ct, "customer_id")) { return o(bad400("订单不属于该合同的客户")); }
        db.run("UPDATE contracts SET project_id=?, updated_at=? WHERE id=?", &p![num(pid), now_cn(), ct_id])?;
        audit(db, &me, "contract", &ct_id, "assign", &json!(""), g(&pr, "name"), &json!("合同归属订单"))?;
        return o(json(json!({"ok": true})));
    }

    if p == "/finance/payment" && m == "POST" {
        if !can(&me, "finance.write_payment") { return o(bad("当前角色没有「登记收款」权限", 403)); }
        let b = cx.body();
        let pid = n0(g(&b, "project_id")); let amount = if has(&b, "amount") { n(g(&b, "amount")) } else { f64::NAN };
        if pid == 0.0 { return o(bad400("请选择订单")); }
        if !(amount > 0.0) { return o(bad400("收款金额必须大于 0")); }
        if !crate::v25::PAY_KINDS.contains(&sor(g(&b, "kind"), "定金").as_str()) { return o(bad400("收款类型只能选 意向金 / 定金 / 中期款 / 全款")); }
        let pr = db.one("SELECT id,customer_id,name FROM projects WHERE id=?", &p![num(pid)])?;
        if !truthy(&pr) { return o(bad("订单不存在", 404)); }
        let cid = g(&pr, "customer_id");
        let cnt = db.one("SELECT COUNT(*) n FROM payments WHERE customer_id=?", &p![cid])?;
        let pd = jslice(&s0(g(&b, "pay_date")), 0, Some(10));
        db.run("INSERT INTO payments(customer_id,project_id,seq,pay_date,amount,method,kind,proof_key,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            &p![cid, num(pid), num(n0(g(&cnt, "n")) + 1.0), if pd.is_empty() { jslice(&now_cn(), 0, Some(10)) } else { pd }, num(amount),
                jslice(&sor(g(&b, "method"), "银行转账"), 0, Some(20)), jslice(&sor(g(&b, "kind"), "定金"), 0, Some(20)), sn(&s0(g(&b, "proof_key"))), jslice(&s0(g(&b, "note")), 0, Some(200)), now_cn()])?;
        db.run("UPDATE customers SET paid_amount=(SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=?), updated_at=? WHERE id=?", &p![cid, now_cn(), cid])?;
        audit(db, &me, "payment", &num(pid), "finance_payment", &json!(""), &num(amount), &json!(sor(g(&b, "kind"), "定金")))?;
        return o(json(json!({"ok": true})));
    }

    if p == "/finance/refund-request" && m == "POST" {
        let b = cx.body();
        // v2.5: 意向金可退——能录收款、看得到这位客户的人都能对「意向金」发起退款申请；其他款项仍要「发起退款申请」权限
        let yx = {
            let pk = db.one("SELECT kind,customer_id FROM payments WHERE id=?", &p![num(n0(g(&b, "payment_id")))])?;
            truthy(&pk) && st(g(&pk, "kind")) == "意向金" && can(&me, "deal.pay") && truthy(&load_customer(db, cx.gl, &me, g(&pk, "customer_id"))?)
        };
        if !can(&me, "finance.refund") && !yx { return o(bad("当前角色没有「发起退款申请」权限", 403)); }
        let pid = n0(g(&b, "project_id")); let amount = if has(&b, "amount") { n(g(&b, "amount")) } else { f64::NAN };
        if !(amount > 0.0) { return o(bad400("退款金额必须大于 0")); }
        let reason = jslice(s0(g(&b, "reason")).trim(), 0, Some(300));
        if reason.is_empty() { return o(bad400("请填写退款原因")); }
        let mut pr = V::Null;
        if pid != 0.0 { pr = db.one("SELECT id,customer_id,name FROM projects WHERE id=?", &p![num(pid)])?; if !truthy(&pr) { return o(bad("订单不存在", 404)); } }
        let cid = if truthy(&pr) { g(&pr, "customer_id").clone() } else { num(n0(g(&b, "customer_id"))) };
        if !truthy(&cid) { return o(bad400("缺少客户/订单")); }
        if !truthy(&pr) && !truthy(&db.one("SELECT id FROM customers WHERE id=?", &p![cid])?) { return o(bad("客户不存在", 404)); }
        let pay_id = n0(g(&b, "payment_id"));
        if pay_id == 0.0 { return o(bad400("退款必须关联原收款")); }
        let pay = db.one("SELECT id,customer_id,project_id,amount,kind FROM payments WHERE id=?", &p![num(pay_id)])?;
        let yx_kind = st(g(&pay, "kind")) == "意向金";
        if !truthy(&pay) { return o(bad("原收款不存在", 404)); }
        if !(g(&pay, "customer_id").is_number() && n(g(&pay, "customer_id")) == n(&cid)) { return o(bad400("原收款不属于该客户")); }
        let ppid = g(&pay, "project_id");
        if pid != 0.0 && truthy(ppid) && !(ppid.is_number() && n(ppid) == pid) { return o(bad400("原收款不属于该订单")); }
        if n(g(&pay, "amount")) <= 0.0 { return o(bad400("原收款是退款冲销，不能再退款")); }
        let refunded = db.one("SELECT COALESCE(SUM(amount),0) v FROM refund_requests WHERE payment_id=? AND status IN ('pending','approved','executed')", &p![num(pay_id)])?;
        let remain = n(g(&pay, "amount")) - n0(g(&refunded, "v")).abs();
        if amount > remain + 0.001 { return o(bad400(&format!("退款金额超过原收款可退余额 ¥{:.2}", remain))); }
        let now = now_cn();
        let r = db.run("INSERT INTO refund_requests(customer_id,project_id,payment_id,amount,reason,status,requested_by,requested_name,requested_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            &p![cid, if pid != 0.0 { num(pid) } else { or(ppid, V::Null) }, num(pay_id), num(amount), reason, "pending", mid, g(&me, "name"), now, now])?;
        let id = rid(&r);
        audit(db, &me, "refund", &id, "request", &json!(""), &num(amount), &json!(reason))?;
        // v2.6: 意向金退款只有管理员能批 -> 只提醒管理员；其他退款照旧提醒店长和管理员
        // v2.15: 退款申请（意向金和其他都一样）发给管理员 + 持有「管理员同等权限」的人；店长不再默认收
        let us = crate::v25::top_users(db, cx.gl);
        {
            for u in us {
                if eq(g(&u, "id"), &mid) { continue; }
                notify(db, &json!({"to_id": g(&u, "id"), "kind": "refund_request", "customer_id": cid, "title": format!("待审批退款 ¥{}", fstr(amount)), "body": format!("{} 发起退款申请：{}", mn, reason), "next_step": "去审批", "event_key": format!("refund_req:{}:{}", s(&id), s(g(&u, "id")))}));
            }
        }
        return o(json(json!({"ok": true, "id": id})));
    }

    if let (Some(rm), true) = (rmatch(r"^/finance/refunds/(\d+)/(approve|reject|execute)$", &p), m == "POST") {
        let id = cap_n(&rm, 1); let act = rm[2].as_str();
        let rf = db.one("SELECT * FROM refund_requests WHERE id=?", &p![id])?;
        if !truthy(&rf) { return o(bad("退款申请不存在", 404)); }
        let b = cx.body();
        let now = now_cn();
        let rb = g(&rf, "requested_by");
        let tell = truthy(rb) && !(rb.is_number() && eq(rb, &mid));
        let amt_s = s(g(&rf, "amount"));
        if act == "approve" || act == "reject" {
            let yx_kind = st(g(&db.one("SELECT kind FROM payments WHERE id=?", &p![g(&rf, "payment_id")])?, "kind")) == "意向金";
            if yx_kind && !crate::v25::is_top(&me) { return o(bad("意向金退款只能由管理员审批", 403)); }
            if !can(&me, "finance.approve") && !crate::v25::is_top(&me) { return o(bad("当前角色没有「审批退款」权限", 403)); }
            if st(g(&rf, "status")) != "pending" { return o(bad400(&format!("该退款申请已是「{}」状态", s(g(&rf, "status"))))); }
            let note = jslice(s0(g(&b, "note")).trim(), 0, Some(200));
            if act == "reject" && note.is_empty() { return o(bad400("拒绝请填写原因")); }
            let ns = if act == "approve" { "approved" } else { "rejected" };
            db.run("UPDATE refund_requests SET status=?, approved_by=?, approved_name=?, approved_at=?, approve_note=? WHERE id=?", &p![ns, mid, g(&me, "name"), now, note, id])?;
            audit_s(db, &me, "refund", &id, act, "", ns, &note)?;
            if tell {
                notify(db, &json!({"to_id": rb, "kind": format!("refund_{}", act), "customer_id": g(&rf, "customer_id"), "title": if act == "approve" { format!("退款已批准 ¥{}", amt_s) } else { format!("退款被拒绝 ¥{}", amt_s) },
                    "body": note, "event_key": format!("refund_{}:{}:{}", act, s(&id), s(rb))}));
            }
            // 提醒补丁二: the applicant is only told 「退款已批准」. When the approval did not pay the money back in
            // the same step, the people who are allowed to do that (审批退款 or 发起退款 permission, same test as the execute
            // route below) each get one message that leads straight to the 「执行退款」 button. The approver himself is skipped.
            if act == "approve" && !truthy(g(&b, "execute")) {
                let mut us = crate::v25::users_with_perm(db, cx.gl, "finance.approve").unwrap_or_default();
                for u in crate::v25::users_with_perm(db, cx.gl, "finance.refund").unwrap_or_default() { if !us.iter().any(|x| eq(g(x, "id"), g(&u, "id"))) { us.push(u); } }
                for u in crate::v25::top_users(db, cx.gl) { if !us.iter().any(|x| eq(g(x, "id"), g(&u, "id"))) { us.push(u); } }
                let cname = s0(g(&db.one("SELECT name FROM customers WHERE id=?", &p![g(&rf, "customer_id")])?, "name"));
                for u in us {
                    if eq(g(&u, "id"), &mid) { continue; }
                    notify(db, &json!({"to_id": g(&u, "id"), "kind": "refund_todo", "customer_id": g(&rf, "customer_id"), "title": format!("待退款 ¥{}：{}", amt_s, cname),
                        "body": format!("{} 已批准", mn), "next_step": "去退款", "event_key": format!("refund_todo:{}:{}", s(&id), s(g(&u, "id")))}));
                }
            }
            // v2.5: 「通过并退款」一步做完（execute=true），留痕仍是 申请 → 通过 → 已退
            if !(act == "approve" && truthy(g(&b, "execute"))) { return o(json(json!({"ok": true, "status": ns}))); }
        }
        let chained = act == "approve";
        if act == "execute" || chained {
            if !can(&me, "finance.approve") && !can(&me, "finance.refund") && !crate::v25::is_top(&me) { return o(bad("当前角色没有执行退款的权限", 403)); }
            if !chained && st(g(&rf, "status")) != "approved" { return o(bad400(&format!("只有已批准的退款才能执行（当前：{}）", s(g(&rf, "status"))))); }
            db.begin()?;
            let res = (|| -> R<i64> {
                let c = db.run("UPDATE refund_requests SET status='executing', executed_by=?, executed_name=?, executed_at=? WHERE id=? AND status='approved'", &p![mid, g(&me, "name"), now, id])?.changes;
                db.run("INSERT INTO payments(customer_id,project_id,seq,pay_date,amount,method,kind,note,created_at) SELECT customer_id,project_id,0,?,?,?,?,?,? FROM refund_requests WHERE id=? AND status='executing'",
                    &p![jslice(&now, 0, Some(10)), num(-n(g(&rf, "amount")).abs()), "退款", "退款", format!("退款申请#{}：{}", s(&id), s0(g(&rf, "reason"))), now, id])?;
                db.run("UPDATE customers SET paid_amount=(SELECT COALESCE(SUM(amount),0) FROM payments WHERE customer_id=?), updated_at=? WHERE id=?", &p![g(&rf, "customer_id"), now, g(&rf, "customer_id")])?;
                db.run("UPDATE refund_requests SET status='executed' WHERE id=? AND status='executing'", &p![id])?;
                Ok(c)
            })();
            let claimed = match res { Ok(c) => { db.commit()?; c } Err(e) => { let _ = db.rollback(); return Err(e); } };
            if claimed == 0 { return o(bad400("退款已被执行或状态已变化（防止重复冲销）")); }
            audit_s(db, &me, "refund", &id, "execute", "approved", "executed", &format!("冲销收款 ¥{}", amt_s))?;
            if tell { notify(db, &json!({"to_id": rb, "kind": "refund_executed", "customer_id": g(&rf, "customer_id"), "title": format!("退款已执行 ¥{}", amt_s), "body": "已冲销对应收款", "event_key": format!("refund_exec:{}:{}", s(&id), s(rb))})); }
            return o(json(json!({"ok": true, "status": "executed"})));
        }
    }
    Ok(None)
}
