//! Port of node-ref/src/channels.js (渠道管理 + 渠道分析). Line-by-line; SQL text copied verbatim.
use crate::core::audit;
use crate::p;
use crate::rt::*;

const PERIOD_RE: &str = r"^\d{4}-(0[1-9]|1[0-2])$";
const DATE_RE: &str = r"^\d{4}-\d{2}-\d{2}$";
fn cost_pub(c: &V) -> V {
    json!({"id": g(c, "id"), "channel_id": g(c, "channel_id"), "period": g(c, "period"), "amount": num(r2(n(g(c, "amount")) / 100.0)),
        "amount_fen": num(n(g(c, "amount"))), "note": or(g(c, "note"), json!(""))})
}

/// 启动（或导入 / 恢复后）把渠道字典补进 channels 表：客户渠道下拉用的字典（设置 → 规则里的「渠道」，
/// 没设置就是内置 7 个）和渠道分析 / 费用用的 channels 表保持同一份名单。只增不改：已有行（含停用的）原样不动。
pub fn init(db: &Db) -> R<()> {
    if !db.table_exists("channels") { return Ok(()); }
    let now = now_cn();
    for name in crate::core::load_channels(db)? {
        db.run("INSERT OR IGNORE INTO channels(name,type,note,active,created_at) VALUES(?,?,?,1,?)", &p![name, "", "渠道字典", now])?;
    }
    Ok(())
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let can_manage = can(&me, "settings.manage") || can(&me, "role.manage");
    let deny = || Ok(Some(bad("当前角色没有「系统设置」权限", 403)));

    if p == "/channels" && m == "GET" {
        let see_amt = can(&me, "cust.see_amount");
        let chans = cx.all("SELECT id,name,type,note,active,created_at FROM channels ORDER BY active DESC,id", &[])?;
        let costs = if see_amt { cx.all("SELECT id,channel_id,period,amount,note FROM channel_costs ORDER BY period DESC,id DESC", &[])? } else { vec![] };
        let mut by_c: std::collections::HashMap<String, Vec<V>> = Default::default();
        for c in &costs { by_c.entry(s(g(c, "channel_id"))).or_default().push(cost_pub(c)); }
        let rows: Vec<V> = chans.iter().map(|c| merge(c, json!({"costs": if see_amt { V::Array(by_c.get(&s(g(c, "id"))).cloned().unwrap_or_default()) } else { V::Null }}))).collect();
        return Ok(Some(json(json!({"rows": rows, "can_manage": if can_manage { 1 } else { 0 }}))));
    }

    if p == "/channels" && m == "POST" {
        if !can_manage { return deny(); }
        let b = cx.body();
        let name = strn(g(&b, "name"), 50);
        if name.is_empty() { return Ok(Some(bad400("渠道名称不能为空"))); }
        if truthy(&cx.one("SELECT id FROM channels WHERE name=?", &p![name])?) { return Ok(Some(bad(&format!("渠道「{}」已存在", name), 409))); }
        let active = if eq(g(&b, "active"), &json!(0)) || eq(g(&b, "active"), &json!(false)) { 0 } else { 1 };
        let r = cx.run("INSERT INTO channels(name,type,note,active,created_at) VALUES(?,?,?,?,?)",
            &p![name, sn(&strn(g(&b, "type"), 30)), sn(&strn(g(&b, "note"), 200)), active, now_cn()])?;
        let id = rid(&r);
        audit(cx.db, &me, "channel", &id, "create", &json!(""), &json!(name), &V::Null)?;
        return Ok(Some(json(json!({"ok": true, "id": id}))));
    }

    if p == "/channels/stats" && m == "GET" {
        let from = strn(&cx.req.qv("from"), 10);
        let to = strn(&cx.req.qv("to"), 10);
        if !from.is_empty() && !rtest(DATE_RE, &from) { return Ok(Some(bad400("起始日期格式应为 YYYY-MM-DD"))); }
        if !to.is_empty() && !rtest(DATE_RE, &to) { return Ok(Some(bad400("结束日期格式应为 YYYY-MM-DD"))); }
        let see_amt = can(&me, "cust.see_amount");
        let rng = |col: &str| -> (String, Vec<V>) {
            let (mut w, mut a): (Vec<String>, Vec<V>) = (vec![], vec![]);
            if !from.is_empty() { w.push(format!("{}>=?", col)); a.push(json!(from)); }
            if !to.is_empty() { w.push(format!("{}<=?", col)); a.push(json!(format!("{}T23:59:59+08:00", to))); }
            (if w.is_empty() { String::new() } else { format!(" AND {}", w.join(" AND ")) }, a)
        };
        let (rc, rv, rq, rs, rqv, rp, rk) = (rng("c.created_at"), rng("COALESCE(v.done_at,v.visit_at)"), rng("q.created_at"), rng("s.created_at"), rng("v.created_at"), rng("py.pay_date"), rng("k.sign_date"));
        let cust = cx.all(&format!("SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(*) n, SUM(CASE WHEN c.pool<>'无效' THEN 1 ELSE 0 END) valid
        FROM customers c WHERE c.deleted_at IS NULL{} GROUP BY ch", rc.0), &rc.1)?;
        let visits = cx.all(&format!("SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(*) n FROM measure_visits v JOIN customers c ON c.id=v.customer_id
        WHERE v.status='done' AND c.deleted_at IS NULL{} GROUP BY ch", rv.0), &rv.1)?;
        // 报价过的客户：老报价 quotes + 报价单 quote_sheets + 按版本存的报价 quote_versions（同一客户只算一次）
        let quotes = cx.all(&format!("SELECT ch, COUNT(*) n FROM (
          SELECT COALESCE(NULLIF(c.channel,''),'') ch, q.customer_id FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE c.deleted_at IS NULL{}
          UNION SELECT COALESCE(NULLIF(c.channel,''),'') ch, s.customer_id FROM quote_sheets s JOIN customers c ON c.id=s.customer_id WHERE c.deleted_at IS NULL{}
          UNION SELECT COALESCE(NULLIF(c.channel,''),'') ch, v.customer_id FROM quote_versions v JOIN customers c ON c.id=v.customer_id WHERE c.deleted_at IS NULL{}
        ) GROUP BY ch", rq.0, rs.0, rqv.0), &cat(&cat(&rq.1, &rs.1), &rqv.1))?;
        let deposits = cx.all(&format!("SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(DISTINCT py.customer_id) n FROM payments py JOIN customers c ON c.id=py.customer_id
        WHERE py.kind='定金' AND c.deleted_at IS NULL{} GROUP BY ch", rp.0), &rp.1)?;
        let deals = cx.all(&format!("SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(*) n, COALESCE(SUM(k.amount),0) amt FROM contracts k JOIN customers c ON c.id=k.customer_id
        WHERE k.status IN ('active','changed','done') AND c.deleted_at IS NULL{} GROUP BY ch", rk.0), &rk.1)?;
        let cost_rows = if see_amt {
            cx.all("SELECT channel_id, SUM(amount) fen FROM channel_costs WHERE period>=? AND period<=? GROUP BY channel_id",
                &p![if !from.is_empty() { jslice(&from, 0, Some(7)) } else { "0000-00".into() }, if !to.is_empty() { jslice(&to, 0, Some(7)) } else { "9999-99".into() }])?
        } else { vec![] };
        // Object.fromEntries(rows.map(r => [r.ch, r])) — insertion-ordered maps keyed by channel name
        let by_ch = |rows: &[V]| -> V { let mut o = json!({}); for r in rows { set(&mut o, &s(g(r, "ch")), r.clone()); } o };
        let (c_, v_, q_, d_, k_) = (by_ch(&cust), by_ch(&visits), by_ch(&quotes), by_ch(&deposits), by_ch(&deals));
        let mut cost_of = json!({});
        for r in &cost_rows { set(&mut cost_of, &s(g(r, "channel_id")), num(n(g(r, "fen")))); }
        let chans = cx.all("SELECT id,name,type,note,active FROM channels ORDER BY active DESC,id", &[])?;
        // raw(ch) -> [n, valid, visits, quotes, deposits, deals, amt]
        let raw = |ch: &str| -> [f64; 7] {
            [n0(g(g(&c_, ch), "n")), n0(g(g(&c_, ch), "valid")), n0(g(g(&v_, ch), "n")), n0(g(g(&q_, ch), "n")), n0(g(g(&d_, ch), "n")), n0(g(g(&k_, ch), "n")), n0(g(g(&k_, ch), "amt"))]
        };
        let to_row = |base: V, r: &[f64; 7], cost_fen: Option<f64>| -> V {
            let cost: Option<f64> = cost_fen.map(|f| r2(f / 100.0));
            let amount: Option<f64> = if see_amt { Some(r2(r[6])) } else { None };
            let onum = |x: Option<f64>| x.map(num).unwrap_or(V::Null);
            let cost_t = cost.map(|c| c != 0.0 && !c.is_nan()).unwrap_or(false); // `cost ? … : null`
            merge(&base, json!({"new_customers": num(r[0]), "valid_customers": num(r[1]), "visits": num(r[2]), "quotes": num(r[3]), "deposits": num(r[4]),
                "deals": num(r[5]), "deal_amount": onum(amount),
                "win_rate": if r[1] != 0.0 { num(jround(r[5] / r[1] * 1000.0) / 10.0) } else { V::Null },
                "cost": onum(cost),
                "cac": if cost_t { if r[0] != 0.0 { num(r2(cost.unwrap() / r[0])) } else { V::Null } } else { V::Null },
                "cost_per_deal": if cost_t { if r[5] != 0.0 { num(r2(cost.unwrap() / r[5])) } else { V::Null } } else { V::Null },
                "roi": if cost_t && amount.is_some() { num(r2(amount.unwrap() / cost.unwrap())) } else { V::Null }}))
        };
        let mut rows: Vec<V> = chans.iter().map(|c| to_row(
            json!({"id": g(c, "id"), "name": g(c, "name"), "type": or(g(c, "type"), json!("")), "note": or(g(c, "note"), json!("")), "active": g(c, "active")}),
            &raw(&s(g(c, "name"))), if see_amt { Some(n0(g(&cost_of, &s(g(c, "id"))))) } else { None })).collect();
        let mut names: Vec<String> = chans.iter().map(|c| s(g(c, "name"))).collect();
        // 渠道字典（设置 → 规则里维护的渠道，没设置就是内置 7 个）里还没建进 channels 表的渠道：
        // 也按客户渠道名单独成行，不再全塞进「未匹配渠道」；这类行没有渠道表 id（id=0），不能登记费用
        for d in crate::core::load_channels(cx.db)? {
            if !names.contains(&d) {
                names.push(d.clone());
                rows.push(to_row(json!({"id": 0, "name": d, "type": "", "note": "渠道字典里的渠道，尚未在渠道表里建档", "active": 1}), &raw(&d), None));
            }
        }
        // 客户 / 量房 / 报价 / 收款 / 合同里出现、但渠道表和字典里都没有的渠道名：各自单独一行；
        // 只有完全没填渠道的（空字符串）才汇总进「未匹配渠道」
        let mut extra: Vec<String> = vec![];
        for o in [&c_, &v_, &q_, &d_, &k_] { if let V::Object(mp) = o { for k in mp.keys() { if !k.is_empty() && !names.contains(k) && !extra.contains(k) { extra.push(k.clone()); } } } }
        for k in &extra {
            rows.push(to_row(json!({"id": 0, "name": k, "type": "", "note": "客户渠道不在渠道字典中", "active": 1}), &raw(k), None));
        }
        let blank = raw("");
        if blank.iter().any(|x| *x != 0.0) {
            rows.push(to_row(json!({"id": 0, "name": "未匹配渠道", "type": "", "note": "客户未填写渠道", "active": 1}), &blank, None));
        }
        let mut t = [0.0f64; 7];
        for r in &rows {
            t[0] += n(g(r, "new_customers")); t[1] += n(g(r, "valid_customers")); t[2] += n(g(r, "visits")); t[3] += n(g(r, "quotes"));
            t[4] += n(g(r, "deposits")); t[5] += n(g(r, "deals")); t[6] += n0(g(r, "deal_amount"));
        }
        let total = to_row(json!({"id": -1, "name": "合计"}), &t, if see_amt { Some(cost_rows.iter().fold(0.0, |a, r| a + n(g(r, "fen")))) } else { None });
        return Ok(Some(json(json!({"from": from, "to": to, "see_amount": if see_amt { 1 } else { 0 }, "rows": rows, "total": total}))));
    }

    if let (Some(mm), "PATCH") = (rmatch(r"^/channels/(\d+)$", &p), m.as_str()) {
        if !can_manage { return deny(); }
        let id = cap_n(&mm, 1);
        let c = cx.one("SELECT * FROM channels WHERE id=?", &p![id])?;
        if !truthy(&c) { return Ok(Some(bad("渠道不存在", 404))); }
        let b = cx.body();
        let (mut sets, mut args, mut changed): (Vec<&str>, Vec<V>, Vec<&str>) = (vec![], vec![], vec![]);
        if has(&b, "name") {
            let name = strn(g(&b, "name"), 50);
            if name.is_empty() { return Ok(Some(bad400("渠道名称不能为空"))); }
            if truthy(&cx.one("SELECT id FROM channels WHERE name=? AND id<>?", &p![name, id])?) { return Ok(Some(bad(&format!("渠道「{}」已存在", name), 409))); }
            sets.push("name=?"); args.push(json!(name)); changed.push("名称");
        }
        if has(&b, "type") { sets.push("type=?"); args.push(sn(&strn(g(&b, "type"), 30))); changed.push("类型"); }
        if has(&b, "note") { sets.push("note=?"); args.push(sn(&strn(g(&b, "note"), 200))); changed.push("备注"); }
        if has(&b, "active") { sets.push("active=?"); args.push(json!(if truthy(g(&b, "active")) { 1 } else { 0 })); changed.push("状态"); }
        if sets.is_empty() { return Ok(Some(bad400("没有要修改的内容"))); }
        args.push(id.clone());
        cx.run(&format!("UPDATE channels SET {} WHERE id=?", sets.join(",")), &args)?;
        let to = if has(&b, "name") { json!(strn(g(&b, "name"), 50)) } else { g(&c, "name").clone() };
        audit(cx.db, &me, "channel", &id, "update", g(&c, "name"), &to, &json!(format!("修改：{}", changed.join("、"))))?;
        return Ok(Some(json(json!({"ok": true, "channel": cx.one("SELECT id,name,type,note,active,created_at FROM channels WHERE id=?", &p![id])?}))));
    }

    if let (Some(mc), "POST") = (rmatch(r"^/channels/(\d+)/costs$", &p), m.as_str()) {
        if !can_manage { return deny(); }
        let id = cap_n(&mc, 1);
        let c = cx.one("SELECT id,name FROM channels WHERE id=?", &p![id])?;
        if !truthy(&c) { return Ok(Some(bad("渠道不存在", 404))); }
        let b = cx.body();
        let period = strn(g(&b, "period"), 7);
        if !rtest(PERIOD_RE, &period) { return Ok(Some(bad400("月份格式应为 YYYY-MM"))); }
        let amount = nk(&b, "amount"); // Number(undefined) = NaN
        if !amount.is_finite() || amount < 0.0 { return Ok(Some(bad400("费用必须是不小于 0 的数字"))); }
        let fen = jround(amount * 100.0);
        let old = cx.one("SELECT amount FROM channel_costs WHERE channel_id=? AND period=?", &p![id, period])?;
        cx.run("INSERT INTO channel_costs(channel_id,period,amount,note) VALUES(?,?,?,?)
      ON CONFLICT(channel_id,period) DO UPDATE SET amount=excluded.amount, note=excluded.note",
            &p![id, period, num(fen), sn(&strn(g(&b, "note"), 200))])?;
        audit(cx.db, &me, "channel_cost", &id, if truthy(&old) { "update" } else { "create" },
            &if truthy(&old) { json!(fstr(r2(n(g(&old, "amount")) / 100.0))) } else { json!("") }, &json!(fstr(r2(fen / 100.0))), &json!(format!("{} {}", s(g(&c, "name")), period)))?;
        return Ok(Some(json(json!({"ok": true, "channel_id": id, "period": period, "amount": num(r2(fen / 100.0)), "amount_fen": num(fen)}))));
    }
    Ok(None)
}
