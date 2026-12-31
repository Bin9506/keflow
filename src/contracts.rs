//! Port of node-ref/src/contracts.js (contract ledger).
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

const STATUS: [&str; 5] = ["draft", "active", "changed", "done", "cancelled"];
fn next_status(x: &str) -> &'static [&'static str] {
    match x { "draft" => &["active", "cancelled"], "active" => &["changed", "done", "cancelled"], "changed" => &["done", "cancelled"], "done" => &["cancelled"], _ => &[] }
}
fn fnum(v: &V) -> f64 { let f = n(v); if f.is_finite() { f } else { 0.0 } }
/// String(v ?? "").trim().slice(0, n)
pub fn strn(v: &V, max: i64) -> String { if v.is_null() { String::new() } else { jslice(s(v).trim(), 0, Some(max)) } }
fn date_ok(x: &str) -> bool { rtest(r"^\d{4}-\d{2}-\d{2}$", x) }
fn und(b: &V, k: &str) -> bool { !has(b, k) }
fn nz(v: &V) -> f64 { n0(v) } // Number(x) || 0

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    if !p.starts_with("/contracts") { return Ok(None); }
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let see_all = can(&me, "cust.view_all") || can(&me, "project.view_all");
    let scope_sql = || -> (String, Vec<V>) {
        if see_all { return (String::new(), vec![]); }
        let (sql, args) = scope_sql_for(&me, "c.owner_id");
        (format!("(p.owner_id=? OR p.assignee_id=? OR {})", sql), cat(&[mid.clone(), mid.clone()], &args))
    };
    let can_write = can(&me, "cust.edit") || can(&me, "project.create");
    // Number(null)=0, Number(undefined)=NaN: callers pass V::Null only for DB nulls; `und` marks undefined
    let can_act = |cowner: f64, project_id: &V, powner: f64, pasg: f64| -> bool {
        let me_n = n(&mid);
        let customer_ok = can(&me, "cust.view_all") || can(&me, "cust.edit_other") || cowner == me_n;
        let project_ok = truthy(project_id) && can(&me, "project.create") && (can(&me, "project.view_all") || powner == me_n || pasg == me_n);
        customer_ok || project_ok
    };
    let load_visible = |id: &V| -> R<V> {
        let (sql, args) = scope_sql();
        db.one(&format!("SELECT ct.*, c.owner_id cowner, p.owner_id powner, p.assignee_id pasignee
      FROM contracts ct JOIN customers c ON c.id=ct.customer_id LEFT JOIN projects p ON p.id=ct.project_id
      WHERE ct.id=? {}", if sql.is_empty() { String::new() } else { format!("AND {}", sql) }), &cat(&[id.clone()], &args))
    };
    let user_exists = |uid: f64| -> R<bool> { Ok(truthy(&db.one("SELECT id FROM users WHERE id=?", &p![num(uid)])?)) };
    let qv = |k: &str| match cx.req.q(k) { Some(x) => json!(x), None => V::Null };

    if (p == "/contracts" || p == "/contracts/summary") && m == "GET" {
        let list = p == "/contracts";
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        let (sql, a) = scope_sql();
        if !sql.is_empty() { wh.push(sql); args.extend(a); }
        if list {
            let cid = nz(&qv("customer_id"));
            if cid != 0.0 { wh.push("ct.customer_id=?".into()); args.push(num(cid)); }
            let pid = nz(&qv("project_id"));
            if pid != 0.0 { wh.push("ct.project_id=?".into()); args.push(num(pid)); }
            let stv = strn(&qv("status"), 20);
            if !stv.is_empty() {
                if !STATUS.contains(&stv.as_str()) { return o(bad400("状态取值不对")); }
                wh.push("ct.status=?".into()); args.push(json!(stv));
            }
        }
        let (from, to) = (strn(&qv("from"), 10), strn(&qv("to"), 10));
        if !from.is_empty() {
            if !date_ok(&from) { return o(bad400("起始日期格式应为 YYYY-MM-DD")); }
            wh.push("ct.sign_date>=?".into()); args.push(json!(from));
        }
        if !to.is_empty() {
            if !date_ok(&to) { return o(bad400("截止日期格式应为 YYYY-MM-DD")); }
            wh.push("ct.sign_date<=?".into()); args.push(json!(to));
        }
        if list {
            let kw = strn(&qv("q"), 40);
            if !kw.is_empty() { wh.push("(ct.code LIKE ? OR c.name LIKE ?)".into()); let l = json!(format!("%{}%", kw)); args.push(l.clone()); args.push(l); }
            let rows = db.all(&format!("SELECT ct.id,ct.code,ct.customer_id,ct.project_id,ct.amount,ct.sign_date,ct.status,
        ct.sales_id,ct.design_id,ct.address,ct.delivery_date,ct.payment_plan,ct.note,
        ct.created_by,ct.created_at,ct.updated_at,ct.cancel_reason,ct.cancelled_at,
        c.name customer_name, c.owner_id customer_owner_id,
        p.name project_name, p.owner_id project_owner_id, p.assignee_id project_assignee_id,
        s.name sales_name, d.name design_name
      FROM contracts ct
      JOIN customers c ON c.id=ct.customer_id
      LEFT JOIN projects p ON p.id=ct.project_id
      LEFT JOIN users s ON s.id=ct.sales_id
      LEFT JOIN users d ON d.id=ct.design_id
      WHERE {}
      ORDER BY ct.sign_date DESC, ct.id DESC LIMIT 300", wh.join(" AND ")), &args)?;
            return o(json(json!({"rows": rows})));
        }
        let base = format!("FROM contracts ct
      JOIN customers c ON c.id=ct.customer_id
      LEFT JOIN projects p ON p.id=ct.project_id
      WHERE {}", wh.join(" AND "));
        let by_st = db.all(&format!("SELECT ct.status, COUNT(*) n, COALESCE(SUM(ct.amount),0) amt {} GROUP BY ct.status", base), &args)?;
        let by_mo = db.all(&format!("SELECT substr(ct.sign_date,1,7) ym, COUNT(*) n, COALESCE(SUM(ct.amount),0) amt {}
        AND ct.status IN ('active','changed','done') AND ct.sign_date IS NOT NULL
        GROUP BY substr(ct.sign_date,1,7) ORDER BY ym", base), &args)?;
        let mut cnt = [(0.0f64, 0.0f64); 5];
        for r in &by_st { if let Some(i) = STATUS.iter().position(|x| Some(*x) == g(r, "status").as_str()) { cnt[i] = (n0(g(r, "n")), n0(g(r, "amt"))); } }
        let mut by = serde_json::Map::new();
        for (i, k) in STATUS.iter().enumerate() { by.insert(k.to_string(), json!({"count": num(cnt[i].0), "amount": num(cnt[i].1)})); }
        return o(json(json!({
            "total_active_amount": num(0.0 + cnt[1].1 + cnt[2].1 + cnt[3].1), "draft_amount": num(cnt[0].1), "cancelled_amount": num(cnt[4].1), "by_status": by,
            "by_month": by_mo.iter().map(|r| json!({"month": g(r, "ym"), "count": num(n0(g(r, "n"))), "amount": num(n0(g(r, "amt")))})).collect::<Vec<V>>(),
        })));
    }

    if p == "/contracts" && m == "POST" {
        if !can_write { return o(bad("当前角色没有登记合同的权限", 403)); }
        let b = cx.body();
        let cid = nz(g(&b, "customer_id"));
        if cid == 0.0 { return o(bad400("请选择客户")); }
        let c = db.one("SELECT id,name,owner_id,address FROM customers WHERE id=? AND deleted_at IS NULL", &p![num(cid)])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let amount = if und(&b, "amount") { 0.0 } else { fnum(g(&b, "amount")) };
        if !(amount > 0.0) { return o(bad400("合同金额必须大于 0")); }
        let sign = strn(g(&b, "sign_date"), 10);
        if sign.is_empty() { return o(bad400("请填写签订日期")); }
        if !date_ok(&sign) { return o(bad400("签订日期格式应为 YYYY-MM-DD")); }
        let mut project = V::Null;
        let bp = g(&b, "project_id");
        if !bp.is_null() && bp.as_str() != Some("") {
            let pid = nz(bp);
            if pid != 0.0 { project = db.one("SELECT id,name,customer_id,owner_id,assignee_id FROM projects WHERE id=?", &p![num(pid)])?; }
            if !truthy(&project) { return o(bad("关联项目不存在", 404)); }
            if n(g(&project, "customer_id")) != cid { return o(bad400("关联项目不属于该客户")); }
        } else {
            // v2.18：未传 project_id 时，客户恰好只有 1 个未结案 / 活跃项目就自动兜底关联（多项目不猜）
            if let Some(pr) = unique_active_project(db, &num(cid))? { project = pr; }
        }
        let pn = |k: &str| if truthy(&project) { n(g(&project, k)) } else { f64::NAN };
        if !can_act(n(g(&c, "owner_id")), g(&project, "id"), pn("owner_id"), pn("assignee_id")) { return o(bad("只能为自己名下客户或自己参与的项目登记合同", 403)); }
        let bs = g(&b, "status");
        let status = if bs.is_null() || bs.as_str() == Some("") { "draft".to_string() } else { s(bs) };
        if status != "draft" && status != "active" { return o(bad400("新建合同状态只能是 draft 或 active")); }
        let mut sales = nz(g(&b, "sales_id"));
        if sales != 0.0 && !user_exists(sales)? { return o(bad400("销售不存在")); }
        if sales == 0.0 { sales = nz(g(&c, "owner_id")); if sales == 0.0 { sales = n(&mid); } }
        let design = nz(g(&b, "design_id"));
        if design != 0.0 && !user_exists(design)? { return o(bad400("设计不存在")); }
        let deliv = strn(g(&b, "delivery_date"), 10);
        if !deliv.is_empty() && !date_ok(&deliv) { return o(bad400("交期格式应为 YYYY-MM-DD")); }
        let bpp = g(&b, "payment_plan");
        let plan = if bpp.is_null() || bpp.as_str() == Some("") { V::Null } else { sn(&match bpp.as_str() { Some(x) => x.trim().to_string(), None => stringify(bpp) }) };
        let now = now_cn();
        let yyyymm = jslice(&sign, 0, Some(7)).replacen('-', "", 1);
        let mut id = V::Null; let mut code = String::new();
        for _ in 0..5 {
            let mx = db.one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM contracts WHERE code LIKE ?", &p![format!("HT{}%", yyyymm)])?;
            code = format!("HT{}{}", yyyymm, pad_start(&fstr(n0(g(&mx, "n")) + 1.0), 3, '0'));
            let addr = { let a = strn(g(&b, "address"), 200); if a.is_empty() { strn(g(&c, "address"), 200) } else { a } };
            match db.run("INSERT INTO contracts(code,customer_id,project_id,amount,sign_date,status,sales_id,design_id,
            address,delivery_date,payment_plan,note,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                &p![code, num(cid), g(&project, "id"), num(amount), sign, status, num(sales), if design == 0.0 { V::Null } else { num(design) },
                    sn(&addr), sn(&deliv), plan, sn(&strn(g(&b, "note"), 500)), mid, now, now]) {
                Ok(r) => { id = rid(&r); break; }
                Err(e) => { if !format!("{}", e).contains("UNIQUE") { return Err(e); } }
            }
        }
        if !truthy(&id) { return o(bad("合同编号生成失败，请重试", 500)); }
        deal_recalc(db, &num(cid))?;
        audit(db, &me, "contract", &id, "create", g(&c, "name"), &json!(code), &json!(""))?;
        return o(json(json!({"ok": true, "id": id, "code": code, "status": status})));
    }

    if let Some(mm) = rmatch(r"^/contracts/(\d+)$", &p) {
        let id = cap_n(&mm, 1);
        if m == "PATCH" {
            if !can_write { return o(bad("当前角色没有编辑合同的权限", 403)); }
            let ct = load_visible(&id)?;
            if !truthy(&ct) { return o(bad("合同不存在，或你没有权限查看", 404)); }
            if !can_act(n(g(&ct, "cowner")), g(&ct, "project_id"), n(g(&ct, "powner")), n(g(&ct, "pasignee"))) { return o(bad("只能编辑自己名下客户或自己参与项目的合同", 403)); }
            let cst = s(g(&ct, "status"));
            if cst == "cancelled" { return o(bad400("合同已取消，不能再修改")); }
            let b = cx.body();
            if has(&b, "customer_id") && n(g(&b, "customer_id")) != n(g(&ct, "customer_id")) { return o(bad400("合同不能更换客户")); }
            let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![]; let mut changed: Vec<(&str, V, V)> = vec![];
            let now = now_cn();
            let onull = |v: &V| if truthy(v) { v.clone() } else { V::Null };
            if has(&b, "amount") {
                let amount = fnum(g(&b, "amount"));
                if !(amount > 0.0) { return o(bad400("合同金额必须大于 0")); }
                if amount != n(g(&ct, "amount")) {
                    if cst != "draft" { return o(bad400("合同已生效，不能再修改金额")); }
                    sets.push("amount=?".into()); args.push(num(amount)); changed.push(("amount", g(&ct, "amount").clone(), num(amount)));
                }
            }
            if has(&b, "sign_date") {
                let sd = strn(g(&b, "sign_date"), 10);
                if !date_ok(&sd) { return o(bad400("签订日期格式应为 YYYY-MM-DD")); }
                if g(&ct, "sign_date").as_str() != Some(&sd) { sets.push("sign_date=?".into()); args.push(json!(sd)); changed.push(("sign_date", g(&ct, "sign_date").clone(), json!(sd))); }
            }
            if has(&b, "project_id") {
                let bp = g(&b, "project_id");
                if bp.is_null() || bp.as_str() == Some("") {
                    if !g(&ct, "project_id").is_null() { sets.push("project_id=?".into()); args.push(V::Null); changed.push(("project_id", g(&ct, "project_id").clone(), V::Null)); }
                } else {
                    let pid = nz(bp);
                    let project = if pid != 0.0 { db.one("SELECT id,name,customer_id,owner_id,assignee_id FROM projects WHERE id=?", &p![num(pid)])? } else { V::Null };
                    if !truthy(&project) { return o(bad("关联项目不存在", 404)); }
                    if n(g(&project, "customer_id")) != n(g(&ct, "customer_id")) { return o(bad400("关联项目不属于该客户")); }
                    if pid != n(g(&ct, "project_id")) { sets.push("project_id=?".into()); args.push(num(pid)); changed.push(("project_id", g(&ct, "project_id").clone(), num(pid))); }
                }
            }
            for (k, col, msg) in [("sales_id", "sales_id=?", "销售不存在"), ("design_id", "design_id=?", "设计不存在")] {
                if has(&b, k) {
                    let x = nz(g(&b, k));
                    if x != 0.0 && !user_exists(x)? { return o(bad400(msg)); }
                    if x != n(g(&ct, k)) { let v = if x == 0.0 { V::Null } else { num(x) }; sets.push(col.into()); args.push(v.clone()); changed.push((k, g(&ct, k).clone(), v)); }
                }
            }
            if has(&b, "address") {
                let v = sn(&strn(g(&b, "address"), 200));
                if v != onull(g(&ct, "address")) { sets.push("address=?".into()); args.push(v.clone()); changed.push(("address", g(&ct, "address").clone(), v)); }
            }
            if has(&b, "delivery_date") {
                let x = strn(g(&b, "delivery_date"), 10);
                if !x.is_empty() && !date_ok(&x) { return o(bad400("交期格式应为 YYYY-MM-DD")); }
                let v = sn(&x);
                if v != onull(g(&ct, "delivery_date")) { sets.push("delivery_date=?".into()); args.push(v.clone()); changed.push(("delivery_date", g(&ct, "delivery_date").clone(), v)); }
            }
            if has(&b, "payment_plan") {
                let bpp = g(&b, "payment_plan");
                let v = if bpp.is_null() || bpp.as_str() == Some("") { V::Null } else { json!(match bpp.as_str() { Some(x) => x.trim().to_string(), None => stringify(bpp) }) };
                if v != onull(g(&ct, "payment_plan")) { sets.push("payment_plan=?".into()); args.push(v.clone()); changed.push(("payment_plan", g(&ct, "payment_plan").clone(), v)); }
            }
            if has(&b, "note") {
                let v = sn(&strn(g(&b, "note"), 500));
                if v != onull(g(&ct, "note")) { sets.push("note=?".into()); args.push(v.clone()); changed.push(("note", g(&ct, "note").clone(), v)); }
            }
            let mut new_status = cst.clone(); let mut cancel_reason = String::new();
            if has(&b, "status") {
                let target = s0(g(&b, "status"));
                if !STATUS.contains(&target.as_str()) { return o(bad400("状态取值不对")); }
                if target != cst {
                    if !next_status(&cst).contains(&target.as_str()) { return o(bad400(&format!("合同状态不能从 {} 改为 {}", cst, target))); }
                    if target == "active" || target == "changed" || target == "done" {
                        let amount = if has(&b, "amount") { fnum(g(&b, "amount")) } else { n(g(&ct, "amount")) };
                        let sd_ok = if has(&b, "sign_date") { !strn(g(&b, "sign_date"), 10).is_empty() } else { truthy(g(&ct, "sign_date")) };
                        if !(amount > 0.0) || !sd_ok { return o(bad400("生效前请填写合同金额和签订日期")); }
                    }
                    if target == "cancelled" {
                        cancel_reason = strn(g(&b, "cancel_reason"), 200);
                        if cancel_reason.is_empty() { return o(bad400("取消合同必须填写原因")); }
                        sets.push("cancel_reason=?".into()); sets.push("cancelled_at=?".into()); args.push(json!(cancel_reason)); args.push(json!(now));
                    }
                    new_status = target.clone();
                    sets.push("status=?".into()); args.push(json!(target));
                }
            }
            if sets.is_empty() { return o(bad400("没有要更新的内容")); }
            sets.push("updated_at=?".into()); args.push(json!(now)); args.push(id.clone());
            db.run(&format!("UPDATE contracts SET {} WHERE id=?", sets.join(",")), &args)?;
            deal_recalc(db, g(&ct, "customer_id"))?;
            if new_status == "active" {
                let _ = (|| -> R<()> {
                    let cu = db.one("SELECT owner_id,name FROM customers WHERE id=?", &p![g(&ct, "customer_id")])?;
                    let prj = if truthy(g(&ct, "project_id")) { db.one("SELECT owner_id,assignee_id FROM projects WHERE id=?", &p![g(&ct, "project_id")])? } else { V::Null };
                    let owner = if truthy(g(&prj, "assignee_id")) { g(&prj, "assignee_id").clone() } else if truthy(g(&prj, "owner_id")) { g(&prj, "owner_id").clone() } else if truthy(g(&cu, "owner_id")) { g(&cu, "owner_id").clone() } else { mid.clone() };
                    crate::tasks::spawn_auto_tasks(db, "contract_active", &json!({"owner_id": owner, "customer_id": g(&ct, "customer_id"), "project_id": or(g(&ct, "project_id"), json!(0)), "created_by": mid,
                        "note": format!("客户「{}」合同 {} 已生效，请审核下单资料", if truthy(&cu) { s(g(&cu, "name")) } else { String::new() }, s(g(&ct, "code")))}), &now)?;
                    Ok(())
                })();
            }
            let reason = strn(g(&b, "reason"), 200);
            if !changed.is_empty() {
                let (mut f, mut t) = (serde_json::Map::new(), serde_json::Map::new());
                for (k, a, z) in &changed { f.insert(k.to_string(), a.clone()); t.insert(k.to_string(), z.clone()); }
                audit_s(db, &me, "contract", &id, "edit", &jslice(&stringify(&V::Object(f)), 0, Some(300)), &jslice(&stringify(&V::Object(t)), 0, Some(300)), &reason)?;
            }
            if new_status != cst {
                audit_s(db, &me, "contract", &id, if new_status == "cancelled" { "cancel" } else { "status" }, &cst, &new_status, if new_status == "cancelled" { &cancel_reason } else { &reason })?;
            }
            let row = db.one("SELECT * FROM contracts WHERE id=?", &p![id])?;
            return o(json(json!({"ok": true, "contract": row})));
        }
        if m == "DELETE" {
            if !can_write { return o(bad("当前角色没有删除合同的权限", 403)); }
            let ct = load_visible(&id)?;
            if !truthy(&ct) { return o(bad("合同不存在，或你没有权限查看", 404)); }
            if !can_act(n(g(&ct, "cowner")), g(&ct, "project_id"), n(g(&ct, "powner")), n(g(&ct, "pasignee"))) { return o(bad("只能删除自己名下客户或自己参与项目的合同", 403)); }
            if st(g(&ct, "status")) != "draft" { return o(bad400("只有草稿合同可以删除")); }
            db.run("DELETE FROM contracts WHERE id=?", &p![id])?;
            deal_recalc(db, g(&ct, "customer_id"))?;
            audit(db, &me, "contract", &id, "delete", g(&ct, "code"), &json!(""), &json!(""))?;
            return o(json(json!({"ok": true})));
        }
    }
    Ok(None)
}
