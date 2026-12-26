//! Port of node-ref/src/schedule.js (GET /schedule, GET /schedule/conflicts — read-only install calendar).
use crate::core::{mask_addr, mask_phone};
use crate::customers::o;
use crate::rt::*;

const ENTERED_SQL: &str = "(p.stage IN ('installed','accepted','closed') OR EXISTS(SELECT 1 FROM deliveries d WHERE d.customer_id=p.customer_id AND d.at IS NOT NULL AND substr(d.at,1,10)>=substr(p.install_at,1,10)))";

/// ms of `new Date(s + "T00:00:00Z")` for YYYY-MM-DD (V8: month 1-12, day 1-31, overflow days roll into next month)
fn day_ms(x: &str) -> Option<i64> {
    if !rtest(r"^\d{4}-\d{2}-\d{2}$", x) { return None; }
    let (y, m, d): (i32, u32, i64) = (x[0..4].parse().ok()?, x[5..7].parse().ok()?, x[8..10].parse().ok()?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) { return None; }
    let first = chrono::NaiveDate::from_ymd_opt(y, m, 1)?;
    Some(first.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis() + (d - 1) * 86_400_000)
}
fn day_of(v: &V) -> String { jslice(&if truthy(v) { s(v) } else { String::new() }, 0, Some(10)) }

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    if cx.m != "GET" || (cx.p != "/schedule" && cx.p != "/schedule/conflicts") { return Ok(None); }
    let from = cx.req.q("from").unwrap_or_default().trim().to_string();
    let to = cx.req.q("to").unwrap_or_default().trim().to_string();
    if day_ms(&from).is_none() || day_ms(&to).is_none() { return o(bad400("请提供合法的日期区间 from / to（格式 YYYY-MM-DD）")); }
    if from > to { return o(bad400("开始日期不能晚于结束日期")); }
    let me = cx.me.clone();
    let db = cx.db;
    let (sc_sql, sc_args): (String, Vec<V>) = if can(&me, "project.view_all") { (String::new(), vec![]) } else {
        let ids = match g(&me, "scope_ids").as_array() { Some(a) if !a.is_empty() => a.clone(), _ => vec![g(&me, "id").clone()] };
        let ph = qmarks(ids.len());
        (format!(" AND (p.owner_id IN ({0}) OR p.assignee_id IN ({0}) OR p.created_by IN ({0}) OR c.owner_id IN ({0}))", ph), cat(&cat(&ids, &ids), &cat(&ids, &ids)))
    };
    let (see_phone, see_addr) = (can(&me, "cust.see_phone"), can(&me, "cust.see_address"));
    let wf = crate::projects::workflow(db)?;
    let publ = |r: &V| -> V {
        let own = jparse(&s(g(r, "workflow"))).ok().filter(|w| g(w, "stages").as_array().map(|a| !a.is_empty()).unwrap_or(false));
        let w = own.as_ref().unwrap_or(&wf);
        let key = g(r, "stage");
        let nm = arr(g(w, "stages")).iter().find(|x| g(x, "key") == key).map(|x| g(x, "name").clone()).filter(truthy).unwrap_or_else(|| key.clone());
        json!({
            "id": g(r, "id"), "name": g(r, "name"), "customer_id": g(r, "customer_id"), "customer_name": g(r, "customer_name"),
            "stage": key, "stage_name": nm, "status": g(r, "status"),
            "install_at": g(r, "install_at"), "install_date": day_of(g(r, "install_at")),
            "installer_name": g(r, "installer_name"), "installer_phone": if see_phone { g(r, "installer_phone").clone() } else { mask_phone(g(r, "installer_phone")) },
            "install_address": if see_addr { g(r, "install_address").clone() } else { mask_addr(g(r, "install_address")) },
            "entered": truthy(g(r, "entered")),
        })
    };
    let cols = format!("p.id,p.name,p.stage,p.status,p.install_at,p.installer_name,p.installer_phone,p.install_address,p.customer_id,p.workflow,\n    c.name customer_name, {} entered", ENTERED_SQL);
    let base = format!("FROM projects p JOIN customers c ON c.id=p.customer_id\n    WHERE p.status='active' AND p.install_at IS NOT NULL{}", sc_sql);
    let today = day_cn(0.0);

    if cx.p == "/schedule" {
        let view = cx.req.q("view").unwrap_or_default().trim().to_string();
        if !view.is_empty() && !["day", "week", "month"].contains(&view.as_str()) { return o(bad400("view 只能是 day / week / month")); }
        let rows = db.all(&format!("SELECT {} {} AND substr(p.install_at,1,10) BETWEEN ? AND ? ORDER BY p.install_at,p.id", cols, base), &cat(&sc_args, &[json!(from), json!(to)]))?;
        let list: Vec<V> = rows.iter().map(&publ).collect();
        let mut days: Vec<(String, i64)> = vec![];
        for r in &list {
            let d = s(g(r, "install_date"));
            match days.iter_mut().find(|x| x.0 == d) { Some(x) => x.1 += 1, None => days.push((d, 1)) }
        }
        let days: Vec<V> = days.into_iter().map(|(d, c)| json!({"date": d, "count": c})).collect();
        return o(json(json!({"from": from, "to": to, "view": if view.is_empty() { "week".to_string() } else { view }, "today": today, "total": list.len(), "rows": list, "days": days})));
    }

    let in_range = db.all(&format!("SELECT {} {} AND substr(p.install_at,1,10) BETWEEN ? AND ? AND p.installer_name IS NOT NULL AND p.installer_name<>''\n    ORDER BY p.install_at,p.id", cols, base), &cat(&sc_args, &[json!(from), json!(to)]))?;
    let mut groups: Vec<(String, String, V, Vec<V>)> = vec![];
    for r in &in_range {
        let d = day_of(g(r, "install_at"));
        let k = format!("{}\u{0}{}", s(g(r, "installer_name")), d);
        if !groups.iter().any(|x| x.0 == k) { groups.push((k.clone(), d, g(r, "installer_name").clone(), vec![])); }
        groups.iter_mut().find(|x| x.0 == k).unwrap().3.push(publ(r));
    }
    let conflicts: Vec<V> = groups.into_iter().filter(|x| x.3.len() >= 2).map(|x| json!({"date": x.1, "installer_name": x.2, "count": x.3.len(), "projects": x.3})).collect();
    let od_rows = db.all(&format!("SELECT {} {} AND substr(p.install_at,1,10)<? AND NOT {} ORDER BY p.install_at,p.id", cols, base, ENTERED_SQL), &cat(&sc_args, &[json!(today)]))?;
    let t_ms = day_ms(&today).unwrap_or(0);
    let overdue: Vec<V> = od_rows.iter().map(|r| {
        let mut x = publ(r);
        // new Date(install_date): non YYYY-MM-DD strings -> NaN -> Math.max(1, NaN) = NaN -> JSON null (legacy date formats not emulated)
        let over = match day_ms(st(g(&x, "install_date"))) { Some(ms) => json!((jround((t_ms - ms) as f64 / 86400e3)).max(1.0) as i64), None => V::Null };
        set(&mut x, "days_over", over);
        x
    }).collect();
    o(json(json!({"from": from, "to": to, "today": today, "conflicts": conflicts, "conflict_count": conflicts.len(), "overdue": overdue, "overdue_count": overdue.len()})))
}
