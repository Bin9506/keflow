//! Customer routes, continued: deliveries + single-row deletes (index.js "交付" / "单条明细删除").
#![allow(non_snake_case)]
use crate::api::auto_task;
use crate::core::*;
use crate::customers::{es, o};
use crate::p;
use crate::rt::*;

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    /* 交付 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/deliveries$", &p), m == "POST") {
        if !can(&me, "deal.deliver") { return o(bad("当前角色没有「登记交付」权限", 403)); }
        let id = cap_n(&mm, 1);
        if !truthy(&db.one("SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?) { return o(bad("客户已在回收站或不存在", 404)); }
        let b = cx.body();
        let cnt = db.one("SELECT COUNT(*) n FROM deliveries WHERE customer_id=?", &p![id])?;
        let maxi = db.one("SELECT COALESCE(MAX(times),0) mx FROM deliveries WHERE customer_id=?", &p![id])?;
        let times = n(g(&cnt, "n")).max(n(g(&maxi, "mx"))) + 1.0;
        if times >= 2.0 && !truthy(g(&b, "note")) { return o(bad400("第二次及以后进场必须填情况说明")); }
        if !truthy(g(&b, "photo_key")) { return o(bad400("现场照片必须上传")); }
        db.run("INSERT INTO deliveries(customer_id,at,times,kind,note,photo_key,checker,created_at) VALUES(?,?,?,?,?,?,?,?)",
            &p![id, if truthy(g(&b, "at")) { format!("{}T00:00:00+08:00", s(g(&b, "at"))) } else { now_cn() }, num(times), if times == 1.0 { "首次进场" } else { "二次进场" },
                or(g(&b, "note"), es()), g(&b, "photo_key"), or(g(&b, "checker"), g(&me, "name").clone()), now_cn()])?;
        audit(db, &me, "customer", &id, "delivery", &es(), &num(times), &or(g(&b, "note"), es()))?;
        {
            let cu = db.one("SELECT owner_id,name FROM customers WHERE id=?", &p![id])?;
            let pr = db.one("SELECT id,owner_id,assignee_id FROM projects WHERE customer_id=? AND status='active' ORDER BY id DESC LIMIT 1", &p![id])?;
            let a = if truthy(&pr) { or(g(&pr, "assignee_id"), g(&pr, "owner_id").clone()) } else { V::Null };
            let owner = if truthy(&a) { a } else if truthy(&cu) && truthy(g(&cu, "owner_id")) { g(&cu, "owner_id").clone() } else { g(&me, "id").clone() };
            auto_task(cx, "install_done", json!({"owner_id": owner, "customer_id": id, "project_id": if truthy(&pr) { g(&pr, "id").clone() } else { json!(0) },
                "note": format!("客户「{}」第 {} 次进场已登记，请安排客户验收", if truthy(&cu) { s(g(&cu, "name")) } else { String::new() }, fstr(times))}));
        }
        return o(json(json!({"ok": true, "times": num(times)})));
    }

    /* 单条明细删除 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/(quotes|payments|followups|deliveries)/(\d+)$", &p), m == "DELETE") {
        let id = cap_n(&mm, 1); let tbl = mm[2].clone(); let sub_id = cap_n(&mm, 3);
        if !truthy(&db.one("SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?) { return o(bad("客户已在回收站或不存在", 404)); }
        let perm = match tbl.as_str() { "quotes" => Some("deal.quote"), "payments" => Some("finance.approve"), "deliveries" => Some("deal.deliver"), _ => None };
        if let Some(pk) = perm {
            if !can(&me, pk) {
                let d = arr(PERM_DEF()).iter().find(|d| st(g(d, "k")) == pk).ok_or_else(|| "Cannot read properties of undefined (reading 'n')".to_string())?;
                return o(bad(&format!("当前角色没有「{}」权限", s(g(d, "n"))), 403));
            }
        }
        let b = cx.body();
        let reason = s0(g(&b, "reason")).trim().to_string();
        if reason.is_empty() { return o(bad400("请填写删除原因")); }
        let row = db.one(&format!("SELECT * FROM {} WHERE id=? AND customer_id=?", tbl), &p![sub_id, id])?;
        if !truthy(&row) { return o(bad("记录不存在", 404)); }
        db.run(&format!("DELETE FROM {} WHERE id=? AND customer_id=?", tbl), &p![sub_id, id])?;
        if tbl == "deliveries" || tbl == "payments" {
            db.run(&format!("DELETE FROM photos WHERE cid=? AND key NOT IN ({})", PHOTO_REFS), &p![id])?;
        }
        if tbl == "followups" {
            db.run("UPDATE customers SET last_follow_at=(SELECT MAX(at) FROM followups WHERE customer_id=?) WHERE id=?", &p![id, id])?;
            crate::v25::set_deadline(db, &id)?;
        }
        let r = if tbl == "followups" { json!({}) } else { recalc(db, &id)? };
        audit_s(db, &me, "customer", &id, &format!("{}_del", &tbl[..tbl.len() - 1]), &jslice(&stringify(&row), 0, Some(300)), &jslice(&reason, 0, Some(60)), "")?;
        return o(json(merge(&json!({"ok": true}), r)));
    }
    Ok(None)
}
