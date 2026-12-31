//! v2.17：单户毛利视图（合同额含增项减退款 − 已录成本 = 毛利）+ 外部美容师傅按月结算清单。
//! 路由挂在 /finance/* 下，由 api.rs 在 finance.rs 之前调用。
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

fn can_write_cost(me: &V) -> bool {
    crate::core::is_top(me) || can(me, "finance.write_contract") || can(me, "finance.write_payment")
}
/// CSV 防公式注入：以 = + - @ 制表符 回车 开头的单元格前面加一个单引号；含逗号/引号/换行时按 CSV 规则加双引号
fn csv_safe(x: &str) -> String {
    let mut t = x.to_string();
    if let Some(c) = t.chars().next() {
        if matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r' | '\n') { t = format!("'{}", t); }
    }
    if t.contains('"') || t.contains(',') || t.contains('\n') || t.contains('\r') { format!("\"{}\"", t.replace('"', "\"\"")) } else { t }
}
fn opt2(v: Option<f64>) -> V { match v { Some(f) => num(r2(f)), None => V::Null } }
fn handle_cn(k: &str) -> String {
    match k {
        "replenish" => "补件补发", "remake" => "重做", "beauty" => "美容修复", "replace" => "换货",
        "adjust" => "现场调整", "refund" => "折价减免", "return" => "退货退款", "other" => "其他", x => x,
    }.to_string()
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let qp = |k: &str| cx.req.q(k).unwrap_or_default();
    let see = can(&me, "cust.see_amount");
    let can_view = can(&me, "finance.view") || can(&me, "finance.approve") || can(&me, "finance.refund");
    const NOVIEW: &str = "当前角色没有财务查看权限";

    /* ============ 单户毛利 ============ */
    if p == "/finance/gross-profit" && m == "GET" {
        if !can_view { return o(bad(NOVIEW, 403)); }
        let kw = jslice(qp("q").trim(), 0, Some(40));
        let mut wh = vec!["c.deleted_at IS NULL".to_string()];
        let mut args: Vec<V> = vec![];
        if !kw.is_empty() {
            wh.push("(c.name LIKE ? OR c.code LIKE ? OR c.community LIKE ? OR c.phone LIKE ?)".into());
            let l = json!(format!("%{}%", kw));
            for _ in 0..4 { args.push(l.clone()); }
        }
        let custs = db.all(&format!("SELECT c.id,c.code,c.name,c.community,c.stage,c.owner_id,c.deal_amount,c.paid_amount,u.name owner_name
          FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE {} AND (COALESCE(c.deal_amount,0)>0 OR COALESCE(c.paid_amount,0)>0
          OR EXISTS(SELECT 1 FROM contracts ct WHERE ct.customer_id=c.id AND ct.status IN ('active','changed','done'))
          OR EXISTS(SELECT 1 FROM projects pj WHERE pj.customer_id=c.id AND pj.status<>'cancelled'))
          ORDER BY c.id DESC LIMIT 500", wh.join(" AND ")), &args)?;
        use std::collections::HashMap;
        fn by_cid(rows: Vec<V>) -> HashMap<i64, V> { let mut m: HashMap<i64, V> = HashMap::new(); for r in rows { let k = n(g(&r, "cid")) as i64; if k != 0 { m.insert(k, r); } } m }
        // v2.18 口径统一：只算已生效/已变更/已完成的合同（草稿、已取消不算），与看板应收 / 财务应收一致
        let m_ct = by_cid(db.all("SELECT customer_id cid, COUNT(*) n, COALESCE(SUM(amount),0) amt FROM contracts WHERE status IN ('active','changed','done') GROUP BY customer_id", &[])?);
        let m_ad = by_cid(db.all("SELECT customer_id cid, COUNT(*) n, COALESCE(SUM(amount),0) amt FROM quote_addons WHERE status='approved' GROUP BY customer_id", &[])?);
        let m_rf = by_cid(db.all("SELECT customer_id cid, COUNT(*) n, COALESCE(SUM(amount),0) amt FROM refund_requests WHERE status='executed' GROUP BY customer_id", &[])?);
        let m_fo = by_cid(db.all("SELECT customer_id cid, COUNT(*) n, SUM(CASE WHEN cost_amount IS NOT NULL THEN 1 ELSE 0 END) entered,
          COALESCE(SUM(CASE WHEN cost_amount IS NOT NULL THEN cost_amount ELSE 0 END),0) cost FROM factory_orders WHERE status<>'exception' AND customer_id IS NOT NULL GROUP BY customer_id", &[])?);
        let m_ins = by_cid(db.all("SELECT customer_id cid, COUNT(*) n, SUM(CASE WHEN install_cost IS NOT NULL THEN 1 ELSE 0 END) entered,
          COALESCE(SUM(CASE WHEN install_cost IS NOT NULL THEN install_cost ELSE 0 END),0) cost FROM projects WHERE status<>'cancelled' GROUP BY customer_id", &[])?);
        // v2.18 防补件双计：如果补件单关联的问题单已把 cost_final 计入项目成本（in_project_cost=1），补件成本不再重复累加
        let m_pt = by_cid(db.all("SELECT pj.customer_id cid, COUNT(*) n, SUM(CASE WHEN pt.cost_amount IS NOT NULL THEN 1 ELSE 0 END) entered,
          COALESCE(SUM(CASE WHEN pt.cost_amount IS NOT NULL THEN pt.cost_amount ELSE 0 END),0) cost FROM parts pt JOIN projects pj ON pj.id=pt.project_id
          WHERE pt.status<>'cancelled'
            AND NOT EXISTS (SELECT 1 FROM issues i WHERE i.id=pt.issue_id AND i.cost_final IS NOT NULL AND COALESCE(i.in_project_cost,1)=1)
          GROUP BY pj.customer_id", &[])?);
        let m_is = by_cid(db.all("SELECT COALESCE(i.customer_id, pj.customer_id) cid, COUNT(*) n,
          SUM(CASE WHEN i.cost_final IS NOT NULL AND COALESCE(i.in_project_cost,1)=1 THEN 1 ELSE 0 END) entered,
          COALESCE(SUM(CASE WHEN i.cost_final IS NOT NULL AND COALESCE(i.in_project_cost,1)=1 THEN i.cost_final ELSE 0 END),0) cost,
          COALESCE(SUM(CASE WHEN i.cost_final IS NOT NULL AND COALESCE(i.in_project_cost,1)=1 AND (i.type='beauty' OR i.handle_mode='beauty' OR i.resp_type='beauty') THEN i.cost_final ELSE 0 END),0) beauty
          FROM issues i LEFT JOIN projects pj ON pj.id=i.project_id GROUP BY COALESCE(i.customer_id, pj.customer_id)", &[])?);
        let empty = V::Null;
        let mut rows: Vec<V> = vec![];
        let (mut s_contract, mut s_cost, mut s_gross, mut n_complete, mut n_missing) = (0.0f64, 0.0f64, 0.0f64, 0i64, 0i64);
        for c in &custs {
            let id = n(g(c, "id")) as i64;
            let ctv = m_ct.get(&id).unwrap_or(&empty); let ad = m_ad.get(&id).unwrap_or(&empty); let rf = m_rf.get(&id).unwrap_or(&empty);
            let fo = m_fo.get(&id).unwrap_or(&empty); let ins = m_ins.get(&id).unwrap_or(&empty); let pt = m_pt.get(&id).unwrap_or(&empty); let iss = m_is.get(&id).unwrap_or(&empty);
            let ct_n = n0(g(ctv, "n")); let ct_amt = n0(g(ctv, "amt")); let deal = n0(g(c, "deal_amount"));
            let contract_base: Option<f64> = if ct_n > 0.0 { Some(ct_amt) } else if deal > 0.0 { Some(deal) } else { None };
            let addons = r2(n0(g(ad, "amt"))); let refunds = r2(n0(g(rf, "amt")));
            let contract_net: Option<f64> = contract_base.map(|b| r2(b + addons - refunds));
            let (fo_n, fo_e, fo_cost) = (n0(g(fo, "n")), n0(g(fo, "entered")), n0(g(fo, "cost")));
            let (ins_n, ins_e, ins_cost) = (n0(g(ins, "n")), n0(g(ins, "entered")), n0(g(ins, "cost")));
            let (pt_n, pt_e, pt_cost) = (n0(g(pt, "n")), n0(g(pt, "entered")), n0(g(pt, "cost")));
            let (is_n, is_e, is_cost, beauty) = (n0(g(iss, "n")), n0(g(iss, "entered")), n0(g(iss, "cost")), n0(g(iss, "beauty")));
            let factory_cost = if fo_e > 0.0 { Some(fo_cost) } else { None };
            let install_cost = if ins_e > 0.0 { Some(ins_cost) } else { None };
            let parts_cost = if pt_e > 0.0 { Some(pt_cost) } else { None };
            let issue_cost = if is_e > 0.0 { Some(is_cost) } else { None };
            let beauty_cost = if is_e > 0.0 { Some(beauty) } else { None };
            let known: Vec<f64> = [factory_cost, install_cost, parts_cost, issue_cost].iter().filter_map(|x| *x).collect();
            let cost_total: Option<f64> = if known.is_empty() { None } else { Some(r2(known.iter().sum())) };
            let gross = match (contract_net, cost_total) { (Some(c), Some(t)) => Some(r2(c - t)), _ => None };
            let margin = match (gross, contract_net) { (Some(g), Some(c)) if c > 0.0 => Some((g / c * 1000.0).round() / 10.0), _ => None };
            let mut missing: Vec<V> = vec![];
            if factory_cost.is_none() { missing.push(json!("工厂成本")); }
            if install_cost.is_none() { missing.push(json!("安装成本")); }
            if parts_cost.is_none() { missing.push(json!("补件成本")); }
            if issue_cost.is_none() { missing.push(json!("问题单费用")); }
            let complete = missing.is_empty();
            if complete { n_complete += 1; } else { n_missing += 1; }
            if let Some(v) = contract_net { s_contract += v; }
            if let Some(v) = cost_total { s_cost += v; }
            if let Some(v) = gross { s_gross += v; }
            rows.push(json!({"customer_id": g(c, "id"), "customer_code": g(c, "code"), "customer_name": g(c, "name"), "community": g(c, "community"),
                "stage": g(c, "stage"), "owner_name": g(c, "owner_name"),
                "contract_base": opt2(contract_base), "contracts_count": num(ct_n), "addons": num(addons), "addons_count": g(ad, "n").clone(), "refunds": num(refunds),
                "contract_net": opt2(contract_net),
                "factory_cost": opt2(factory_cost), "factory_orders": num(fo_n), "factory_entered": num(fo_e),
                "install_cost": opt2(install_cost), "projects_count": num(ins_n), "install_entered": num(ins_e),
                "parts_cost": opt2(parts_cost), "parts_count": num(pt_n), "parts_entered": num(pt_e),
                "issue_cost": opt2(issue_cost), "issue_count": num(is_n), "issue_entered": num(is_e), "beauty_cost": opt2(beauty_cost),
                "cost_total": opt2(cost_total), "gross": opt2(gross), "margin": opt2(margin), "complete": complete, "missing": V::Array(missing)}));
        }
        rows.sort_by(|a, b| {
            let ka = if g(a, "contract_net").is_null() { f64::NEG_INFINITY } else { n(g(a, "contract_net")) };
            let kb = if g(b, "contract_net").is_null() { f64::NEG_INFINITY } else { n(g(b, "contract_net")) };
            kb.partial_cmp(&ka).unwrap_or(std::cmp::Ordering::Equal).then_with(|| n(g(b, "customer_id")).partial_cmp(&n(g(a, "customer_id"))).unwrap_or(std::cmp::Ordering::Equal))
        });
        if !see {
            for r in rows.iter_mut() { for k in ["contract_base", "addons", "refunds", "contract_net", "factory_cost", "install_cost", "parts_cost", "issue_cost", "beauty_cost", "cost_total", "gross", "margin"] { set(r, k, V::Null); } }
        }
        let summary = if see {
            json!({"count": num(rows.len() as f64), "contract_total": num(r2(s_contract)), "cost_total": num(r2(s_cost)), "gross_total": num(r2(s_gross)),
                "complete_count": num(n_complete as f64), "incomplete_count": num(n_missing as f64)})
        } else {
            json!({"count": num(rows.len() as f64), "contract_total": V::Null, "cost_total": V::Null, "gross_total": V::Null,
                "complete_count": num(n_complete as f64), "incomplete_count": num(n_missing as f64)})
        };
        return o(json(json!({"rows": rows, "summary": summary, "can_write": can_write_cost(&me), "see_amount": see})));
    }

    /* 成本录入：某位客户名下的工厂订单 / 项目安装 / 补件单成本 */
    if p == "/finance/costs" && m == "GET" {
        if !can_view && !can_write_cost(&me) { return o(bad(NOVIEW, 403)); }
        let cid = n0(&json!(qp("customer_id")));
        if cid == 0.0 { return o(bad400("缺少客户编号")); }
        let c = db.one("SELECT id,name,code FROM customers WHERE id=? AND deleted_at IS NULL", &p![num(cid)])?;
        if !truthy(&c) { return o(bad("客户不存在", 404)); }
        let mut fo = db.all("SELECT fo.id,fo.code,fo.factory_name,fo.category,fo.order_date,fo.expected_at,fo.status,fo.cost_amount,pj.name project_name
          FROM factory_orders fo JOIN projects pj ON pj.id=fo.project_id WHERE pj.customer_id=? AND fo.status<>'exception' ORDER BY fo.id DESC", &p![num(cid)])?;
        let mut prj = db.all("SELECT id,name,status,install_at,installer_name,install_cost FROM projects WHERE customer_id=? AND status<>'cancelled' ORDER BY id DESC", &p![num(cid)])?;
        let mut pt = db.all("SELECT pt.id,pt.code,pt.name,pt.status,pt.qty,pt.factory,pt.cost_amount,pj.name project_name
          FROM parts pt JOIN projects pj ON pj.id=pt.project_id WHERE pj.customer_id=? AND pt.status<>'cancelled' ORDER BY pt.id DESC", &p![num(cid)])?;
        if !see {
            for r in fo.iter_mut() { set(r, "cost_amount", V::Null); }
            for r in prj.iter_mut() { set(r, "install_cost", V::Null); }
            for r in pt.iter_mut() { set(r, "cost_amount", V::Null); }
        }
        return o(json(json!({"customer": {"id": g(&c, "id"), "name": g(&c, "name"), "code": g(&c, "code")},
            "factory_orders": fo, "projects": prj, "parts": pt, "can_write": can_write_cost(&me), "see_amount": see})));
    }
    if p == "/finance/costs" && m == "POST" {
        if !can_write_cost(&me) { return o(bad("当前角色没有录入成本金额的权限", 403)); }
        let b = cx.body();
        let kind = s0(g(&b, "kind"));
        let id = n0(g(&b, "id"));
        if id == 0.0 { return o(bad400("缺少单据编号")); }
        let raw = g(&b, "cost_amount");
        let val: V = if raw.is_null() || raw.as_str() == Some("") { V::Null } else {
            let f = n(raw);
            if !f.is_finite() || f < 0.0 { return o(bad400("成本金额不能小于 0；留空表示还没录")); }
            num(r2(f))
        };
        let (table, col, ent, label) = match kind.as_str() {
            "factory" => ("factory_orders", "cost_amount", "factory_order", "工厂订单成本"),
            "install" => ("projects", "install_cost", "project", "安装成本"),
            "part" => ("parts", "cost_amount", "part", "补件成本"),
            _ => return o(bad400("成本类型只能是 factory / install / part")),
        };
        let row = db.one(&format!("SELECT id,{} v FROM {} WHERE id=?", col, table), &p![num(id)])?;
        if !truthy(&row) { return o(bad("单据不存在", 404)); }
        let old = g(&row, "v");
        let now = now_cn();
        db.run(&format!("UPDATE {} SET {}=? WHERE id=?", table, col), &p![val.clone(), num(id)])?;
        db.run(&format!("UPDATE {} SET updated_at=? WHERE id=?", table), &p![json!(now), num(id)])?;
        let from = if old.is_null() { "未录".to_string() } else { fstr(r2(n(old))) };
        let to = if val.is_null() { "未录".to_string() } else { fstr(r2(n(&val))) };
        audit_s(db, &me, ent, &num(id), "cost", &from, &to, label)?;
        return o(json(json!({"ok": true, "kind": kind, "id": num(id), "cost_amount": val})));
    }

    /* ============ 外部美容师傅按月结算清单 ============ */
    if p == "/finance/beauty-settlement" && m == "GET" {
        if !can_view { return o(bad(NOVIEW, 403)); }
        let month = { let x = qp("month").trim().to_string(); if x.is_empty() { jslice(&now_cn(), 0, Some(7)) } else { x } };
        if !rtest(r"^\d{4}-(0[1-9]|1[0-2])$", &month) { return o(bad400("月份格式应为 YYYY-MM")); }
        let can_cost = can(&me, "issue.cost") || can(&me, "finance.approve") || crate::core::is_top(&me);
        let raw = db.all("SELECT i.id,i.project_id,i.type,i.descr,i.room,i.cabinet,i.status,i.handle_mode,i.resp_type,i.resp_party,i.resp_user_id,
            i.cost_final,i.cost_settled,i.cost_settled_at,i.cost_note,i.created_at,i.closed_at,
            c.id customer_id,c.name customer_name,c.code customer_code,pj.name project_name,u.name resp_user_name
          FROM issues i JOIN projects pj ON pj.id=i.project_id JOIN customers c ON c.id=pj.customer_id LEFT JOIN users u ON u.id=i.resp_user_id
          WHERE substr(i.created_at,1,7)=? AND (i.type='beauty' OR i.handle_mode='beauty' OR i.resp_type='beauty' OR i.resp_party LIKE '%美容%')
          ORDER BY i.id DESC LIMIT 500", &p![json!(month)])?;
        let (mut tot, mut settled_amt, mut unsettled_amt, mut n_settled, mut n_unsettled, mut n_missing) = (0.0f64, 0.0f64, 0.0f64, 0i64, 0i64, 0i64);
        let mut rows: Vec<V> = vec![];
        for r in &raw {
            let has_amt = !g(r, "cost_final").is_null();
            let amt = if has_amt { r2(n(g(r, "cost_final"))) } else { 0.0 };
            let settled = truthy(g(r, "cost_settled"));
            if can_cost {
                if has_amt { tot += amt; if settled { settled_amt += amt; n_settled += 1; } else { unsettled_amt += amt; n_unsettled += 1; } } else { n_missing += 1; }
            }
            let master = { let rp = s0(g(r, "resp_party")); if !rp.is_empty() { rp } else { s0(g(r, "resp_user_name")) } };
            let mut v = json!({"id": g(r, "id"), "project_id": g(r, "project_id"), "customer_id": g(r, "customer_id"), "customer_name": g(r, "customer_name"), "customer_code": g(r, "customer_code"),
                "project_name": g(r, "project_name"), "type": g(r, "type"), "type_name": crate::issues::type_label(&s0(g(r, "type"))),
                "handle_mode": g(r, "handle_mode"), "handle_name": handle_cn(&s0(g(r, "handle_mode"))),
                "resp_type": g(r, "resp_type"), "resp_label": crate::issues::resp_label(&s0(g(r, "resp_type"))),
                "resp_party": g(r, "resp_party"), "resp_user_name": g(r, "resp_user_name"), "master": master,
                "descr": g(r, "descr"), "room": g(r, "room"), "cabinet": g(r, "cabinet"), "issue_status": g(r, "status"),
                "created_at": g(r, "created_at"), "closed_at": g(r, "closed_at"), "settled": settled,
                "cost_final": if can_cost { g(r, "cost_final").clone() } else { V::Null },
                "cost_settled": if can_cost { g(r, "cost_settled").clone() } else { V::Null },
                "cost_settled_at": if can_cost { g(r, "cost_settled_at").clone() } else { V::Null },
                "cost_note": if can_cost { g(r, "cost_note").clone() } else { V::Null }});
            if !can_cost { set(&mut v, "settled", V::Null); }
            rows.push(v);
        }
        if qp("format") == "csv" {
            if !can_cost { return o(bad("当前角色没有「问题单金额」权限，不能导出", 403)); }
            let head = ["月份", "工单号", "客户", "项目", "问题类型", "处理方式", "责任方", "外部师傅/单位", "处理说明", "金额", "结算状态", "结算时间"];
            let mut lines = vec![head.join(",")];
            for r in &rows {
                let amt_s = if g(r, "cost_final").is_null() { "未录".to_string() } else { format!("{:.2}", n(g(r, "cost_final"))) };
                let cells = [month.clone(), format!("#{}", s(g(r, "id"))), s0(g(r, "customer_name")), s0(g(r, "project_name")),
                    s0(g(r, "type_name")), s0(g(r, "handle_name")), s0(g(r, "resp_label")), s0(g(r, "master")), s0(g(r, "descr")),
                    amt_s, if truthy(g(r, "settled")) { "已结算".to_string() } else { "未结算".to_string() }, s0(g(r, "cost_settled_at"))];
                lines.push(cells.iter().map(|x| csv_safe(x)).collect::<Vec<_>>().join(","));
            }
            lines.push(["合计".to_string(), format!("共 {} 单", rows.len()), String::new(), String::new(), String::new(), String::new(), String::new(), String::new(),
                format!("已结算 {} 单；未结算 {} 单；金额未录 {} 单", n_settled, n_unsettled, n_missing), format!("{:.2}", r2(tot)),
                format!("已结算 {:.2}；未结算 {:.2}", r2(settled_amt), r2(unsettled_amt)), String::new()]
                .iter().map(|x| csv_safe(x)).collect::<Vec<_>>().join(","));
            audit_s(db, &me, "export", &json!(rows.len()), "export", "", "美容师傅结算", &format!("导出 {} 行（{}）", rows.len(), month))?;
            let fnm = format!("beauty-settlement-{}.csv", month);
            return o(Resp { status: 200, headers: vec![("content-type".into(), "text/csv; charset=utf-8".into()),
                ("content-disposition".into(), format!("attachment; filename=\"{}\"; filename*=UTF-8''{}", fnm, enc_uri(&format!("美容师傅结算-{}.csv", month)))),
                ("cache-control".into(), "no-store".into())], body: format!("\u{feff}{}", lines.join("\r\n")).into_bytes() });
        }
        let summary = json!({"month": month, "count": num(raw.len() as f64), "settled_count": num(n_settled as f64), "unsettled_count": num(n_unsettled as f64), "missing_count": num(n_missing as f64),
            "total": if can_cost { num(r2(tot)) } else { V::Null }, "settled_amount": if can_cost { num(r2(settled_amt)) } else { V::Null }, "unsettled_amount": if can_cost { num(r2(unsettled_amt)) } else { V::Null }});
        let can_settle = can(&me, "issue.cost") || can(&me, "finance.approve") || crate::core::is_top(&me);
        return o(json(json!({"rows": rows, "summary": summary, "can_cost": can_cost, "can_settle": can_settle, "month": month})));
    }
    if let (Some(mm), true) = (rmatch(r"^/finance/beauty-settlement/(\d+)/settle$", &p), m == "POST") {
        if !(can(&me, "issue.cost") || can(&me, "finance.approve") || crate::core::is_top(&me)) { return o(bad("当前角色没有标记美容结算的权限", 403)); }
        let id = cap_n(&mm, 1);
        let i = db.one("SELECT * FROM issues WHERE id=?", &p![id])?;
        if !truthy(&i) { return o(bad("问题单不存在", 404)); }
        let is_beauty = st(g(&i, "type")) == "beauty" || st(g(&i, "handle_mode")) == "beauty" || st(g(&i, "resp_type")) == "beauty" || s0(g(&i, "resp_party")).contains("美容");
        if !is_beauty { return o(bad400("这条问题单不是美容工单")); }
        let b = cx.body();
        let now = now_cn();
        let was = truthy(g(&i, "cost_settled"));
        let mut now_settled = was;
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        if has(&b, "amount") {
            let raw = g(&b, "amount");
            if raw.is_null() || raw.as_str() == Some("") { sets.push("cost_final=NULL".into()); }
            else { let f = n(raw); if !f.is_finite() || f < 0.0 { return o(bad400("金额不能小于 0")); } sets.push("cost_final=?".into()); args.push(num(r2(f))); }
        }
        if has(&b, "settled") {
            let sv = g(&b, "settled");
            let on = sv == &json!(true) || sv.as_str() == Some("1") || sv.as_str() == Some("true") || (sv.is_number() && n(sv) == 1.0);
            now_settled = on;
            sets.push("cost_settled=?".into()); args.push(json!(if on { 1 } else { 0 }));
            if on { sets.push("cost_settled_at=COALESCE(cost_settled_at,?)".into()); args.push(json!(now)); }
            else { sets.push("cost_settled_at=NULL".into()); }
        }
        if sets.is_empty() { return o(bad400("没有要修改的内容")); }
        sets.push("updated_at=?".into()); args.push(json!(now)); args.push(id.clone());
        db.run(&format!("UPDATE issues SET {} WHERE id=?", sets.join(",")), &args)?;
        let fresh = db.one("SELECT cost_final,cost_settled,cost_settled_at,status FROM issues WHERE id=?", &p![id])?;
        let amt_txt = if g(&fresh, "cost_final").is_null() { "未录".to_string() } else { format!("¥{}", fstr(r2(n(g(&fresh, "cost_final"))))) };
        let txt = format!("美容结算：{} · 金额 {}", if now_settled { "已结算" } else { "未结算" }, amt_txt);
        let act_name = if now_settled && !was { "cost_settled" } else { "cost" };
        let stt = s0(g(&i, "status"));
        db.run("INSERT INTO issue_logs(issue_id,action,actor_id,actor_name,note,from_status,to_status,created_at) VALUES(?,?,?,?,?,?,?,?)",
            &p![id, act_name, g(&me, "id"), g(&me, "name"), json!(txt), sn(&stt), sn(&stt), json!(now)])?;
        audit_s(db, &me, "issue", &id, act_name, "", "", &txt)?;
        return o(json(json!({"ok": true, "id": id, "settled": if now_settled { 1 } else { 0 }, "cost_final": g(&fresh, "cost_final"), "cost_settled_at": g(&fresh, "cost_settled_at")})));
    }
    Ok(None)
}
