//! Port of /stats and /dashboard (+ /me?dash=1) from node-ref/src/index.js.
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;
use std::collections::HashMap;

const WIN: &str = "('成交','下单','生产','交付','验收')";
/// pct(a,b) = b ? Math.round(a / b * 1000) / 10 : 0
fn pct(a: f64, b: f64) -> V { if b != 0.0 && !b.is_nan() { num(jround(a / b * 1000.0) / 10.0) } else { json!(0) } }
/* ---------- v2.12 成交额：一个口径（按签约月份算，三处统一） ----------
   成交额 = 客户已到「成交客户」及之后阶段、合同没取消的合同金额，按合同签订日期落在哪天/哪月算。
   看板成交额、本月目标环、成交额排行、渠道成交额、环比/同比都从这里取，所以是同一个数。
   合同没填签订日期的，用合同建立那天。老数据里只有成交金额、一份合同都没有的客户（演示库就是这样），按客户录入那天算一笔。 */
const DEALS: &str = "(SELECT k.customer_id cid, k.amount amt, COALESCE(NULLIF(k.sign_date,''), substr(k.created_at,1,10)) d FROM contracts k WHERE k.status IN ('active','changed','done') \
UNION ALL SELECT c2.id, c2.deal_amount, substr(c2.created_at,1,10) FROM customers c2 WHERE COALESCE(c2.deal_amount,0)>0 AND NOT EXISTS(SELECT 1 FROM contracts k2 WHERE k2.customer_id=c2.id))";
/// " FROM deals x JOIN customers c ... WHERE ..." for a scope (" AND owner_id..." as `scope()` gives it) and a date range (YYYY-MM-DD, either end may be empty)
pub fn deal_from(sc_sql: &str, sc_args: &[V], from: &str, to: &str) -> (String, Vec<V>) {
    let mut w = format!(" FROM {} x JOIN customers c ON c.id=x.cid WHERE c.deleted_at IS NULL AND c.stage IN {}{}", DEALS, WIN, sc_sql.replace("owner_id", "c.owner_id"));
    let mut a: Vec<V> = sc_args.to_vec();
    if !from.is_empty() { w += " AND x.d>=?"; a.push(json!(from[..from.len().min(10)].to_string())); }
    if !to.is_empty() { w += " AND x.d<=?"; a.push(json!(to[..to.len().min(10)].to_string())); }
    (w, a)
}
/// (成交额, 成交户数) in a range
pub fn deal_sum(db: &Db, sc_sql: &str, sc_args: &[V], from: &str, to: &str) -> R<(f64, f64)> {
    let (w, a) = deal_from(sc_sql, sc_args, from, to);
    let r = db.one(&format!("SELECT COALESCE(SUM(x.amt),0) deal, COUNT(DISTINCT x.cid) n{}", w), &a)?;
    Ok((n0(&or0(g(&r, "deal"))), n0(&or0(g(&r, "n")))))
}
fn okey(v: &V) -> String { if v.is_null() { "null".into() } else { s(v) } }
/// x || 0 on a value
fn or0(v: &V) -> V { or(v, json!(0)) }
fn first<'a>(rows: &'a [V], k: &str) -> &'a V { rows.first().map(|r| g(r, k)).unwrap_or(&V::Null) }

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    if p == "/stats" && m == "GET" {
        if !can(&me, "stats.view") { return o(bad("当前角色没有「看统计」权限", 403)); }
        let me = stat_me(&me, cx.req.q("mine").as_deref() == Some("1"));   // v2.13 view_lite：全店汇总（这个接口只出汇总数，没有客户明细）
        let (sc_sql, sc_args) = scope(&me);
        let range = range_of(cx.req.q("range").as_deref());
        let from = if truthy(&range) { s(g(&range, "from")) } else { cx.req.qs("from") };
        let to = if truthy(&range) { s(g(&range, "to")) } else { cx.req.qs("to") };
        let mk = |f: &str, t: &str| -> (String, Vec<V>) {
            let mut w = format!(" WHERE 1=1 AND deleted_at IS NULL{}", sc_sql); let mut a = sc_args.clone();
            if !f.is_empty() { w += " AND created_at>=?"; a.push(json!(f)); }
            if !t.is_empty() { w += " AND created_at<=?"; a.push(json!(format!("{}T23:59:59+08:00", t))); }
            (w, a)
        };
        let (Ww, Wa) = mk(&from, &to);
        let Wcw = Ww.replace("owner_id", "c.owner_id").replace("created_at", "c.created_at").replace("deleted_at", "c.deleted_at");
        let prev = if truthy(&range) { prev_range(&from, &to) } else { None };
        let P = prev.as_ref().map(|(a, b)| mk(a, b));
        let yr = yoy_range(&from, &to);
        let Y = yr.as_ref().map(|(a, b)| mk(a, b));

        let days = if !from.is_empty() && !to.is_empty() {
            match (date_parse(&to), date_parse(&from)) { (Some(b), Some(a)) => jround((b - a) as f64 / 86400e3) + 1.0, _ => f64::NAN }
        } else { 365.0 };
        let gk = if days <= 62.0 { "substr(created_at,1,10)" } else { "substr(created_at,1,7)" };

        // env.DB.batch: one transaction of reads
        db.begin()?;
        let res: R<HashMap<&str, Vec<V>>> = (|| {
            let mut st_: HashMap<&str, Vec<V>> = HashMap::new();
            st_.insert("stage", db.all(&format!("SELECT stage,COUNT(*) n FROM customers{} AND pool!='无效' GROUP BY stage", Ww), &Wa)?);
            st_.insert("pool", db.all(&format!("SELECT pool,COUNT(*) n FROM customers{} GROUP BY pool", Ww), &Wa)?);
            st_.insert("amount", db.all(&format!("SELECT COALESCE(SUM(quote_amount),0) quote,COALESCE(SUM(deal_amount),0) deal,COALESCE(SUM(paid_amount),0) paid,COUNT(*) n,
      SUM(CASE WHEN grade IN ('A','B','C') THEN 1 ELSE 0 END) intent FROM customers{}", Ww), &Wa)?);
            st_.insert("byOwner", db.all(&format!("SELECT c.owner_id,u.name,COUNT(c.id) n,COALESCE(SUM(c.quote_amount),0) quote,COALESCE(SUM(c.deal_amount),0) deal,COALESCE(SUM(c.paid_amount),0) paid
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id{} GROUP BY c.owner_id ORDER BY deal DESC", Wcw), &Wa)?);
            st_.insert("cohort", db.all(&format!("SELECT substr(created_at,1,7) ym,COUNT(*) n,
      SUM(CASE WHEN max_rank>=2 THEN 1 ELSE 0 END) r2, SUM(CASE WHEN max_rank>=4 THEN 1 ELSE 0 END) r3,
      SUM(CASE WHEN max_rank>=5 THEN 1 ELSE 0 END) r4, SUM(CASE WHEN stage IN {} THEN 1 ELSE 0 END) r6
      FROM customers{} AND pool!='无效' GROUP BY ym ORDER BY ym", WIN, Ww), &Wa)?);
            st_.insert("channels", db.all(&format!("SELECT COALESCE(NULLIF(channel,''),'未填') ch,COUNT(*) n,
      SUM(CASE WHEN max_rank>=4 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN max_rank>=5 THEN 1 ELSE 0 END) dep,
      SUM(CASE WHEN stage IN {} THEN 1 ELSE 0 END) win, COALESCE(SUM(deal_amount),0) deal
      FROM customers{} AND pool!='无效' GROUP BY ch ORDER BY n DESC", WIN, Ww), &Wa)?);
            st_.insert("people", db.all(&format!("SELECT c.owner_id,u.name,COUNT(c.id) n,
      SUM(CASE WHEN c.grade IN ('A','B','C') THEN 1 ELSE 0 END) intent,
      SUM(CASE WHEN c.stage!='新增' THEN 1 ELSE 0 END) touch,
      SUM(CASE WHEN c.max_rank>=4 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN c.max_rank>=5 THEN 1 ELSE 0 END) dep,
      SUM(CASE WHEN c.stage IN {} THEN 1 ELSE 0 END) win, COALESCE(SUM(c.deal_amount),0) deal,
      SUM(CASE WHEN c.pool='无效' THEN 1 ELSE 0 END) void, MAX(u.deleted_at) owner_deleted_at
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id{} GROUP BY c.owner_id ORDER BY win DESC, n DESC", WIN, Wcw), &Wa)?);
            st_.insert("trend", db.all(&format!("SELECT {} k,COUNT(*) n,SUM(CASE WHEN stage IN {} THEN 1 ELSE 0 END) win FROM customers{} GROUP BY k ORDER BY k", gk, WIN, Ww), &Wa)?);
            st_.insert("prev", match &P {
                Some((w, a)) => db.all(&format!("SELECT COALESCE(SUM(deal_amount),0) deal,COUNT(*) n,SUM(CASE WHEN stage IN {} THEN 1 ELSE 0 END) win FROM customers{}", WIN, w), a)?,
                None => db.all("SELECT 0 deal,0 n", &[])? });
            st_.insert("yoy", match &Y {
                Some((w, a)) => db.all(&format!("SELECT COALESCE(SUM(deal_amount),0) deal,COUNT(*) n,SUM(CASE WHEN stage IN {} THEN 1 ELSE 0 END) win FROM customers{}", WIN, w), a)?,
                None => db.all("SELECT 0 deal,0 n", &[])? });
            st_.insert("funnelByOwner", db.all(&format!("SELECT c.owner_id, c.stage, COUNT(*) n FROM customers c{} AND c.pool!='无效' GROUP BY c.owner_id, c.stage", Wcw), &Wa)?);
            Ok(st_)
        })();
        let stats = match res { Ok(x) => { db.commit()?; x } Err(e) => { db.rollback(); return Err(e); } };
        let mut stats = stats;
        // v2.12 成交额统一口径：总数、按负责人、按渠道、按天/月、上一期、去年同期
        let (dw, da) = deal_from(&sc_sql, &sc_args, &from, &to);
        let (deal_tot, deal_cust_n) = deal_sum(db, &sc_sql, &sc_args, &from, &to)?;
        let deal_owner = db.all(&format!("SELECT c.owner_id, (SELECT name FROM users WHERE id=c.owner_id) name, (SELECT deleted_at FROM users WHERE id=c.owner_id) owner_deleted_at, COALESCE(SUM(x.amt),0) deal, COUNT(DISTINCT x.cid) n{} GROUP BY c.owner_id", dw), &da)?;
        let deal_chan = db.all(&format!("SELECT COALESCE(NULLIF(c.channel,''),'未填') ch, COALESCE(SUM(x.amt),0) deal, COUNT(DISTINCT x.cid) n{} GROUP BY ch", dw), &da)?;
        let deal_trend = db.all(&format!("SELECT {} k, COUNT(DISTINCT x.cid) n, COALESCE(SUM(x.amt),0) deal{} GROUP BY k ORDER BY k", if days <= 62.0 { "x.d" } else { "substr(x.d,1,7)" }, dw), &da)?;
        let deal_prev = match &prev { Some((a, b)) => deal_sum(db, &sc_sql, &sc_args, a, b)?.0, None => 0.0 };
        let deal_yoy = match &yr { Some((a, b)) => deal_sum(db, &sc_sql, &sc_args, a, b)?.0, None => 0.0 };
        let d_owner = |key: &str, k: &str| -> V { deal_owner.iter().find(|x| okey(g(x, "owner_id")) == key).map(|x| or0(g(x, k))).unwrap_or(json!(0)) };
        // someone who signed in this period but entered no customer in it still has to be in the lists
        {
            let ppl = stats.get_mut("people").unwrap();
            for x in &deal_owner {
                if !ppl.iter().any(|r| okey(g(r, "owner_id")) == okey(g(x, "owner_id"))) {
                    ppl.push(json!({"owner_id": g(x, "owner_id"), "name": g(x, "name"), "n": 0, "intent": 0, "touch": 0, "quote": 0, "dep": 0, "win": 0, "deal": 0, "void": 0, "owner_deleted_at": g(x, "owner_deleted_at")}));
                }
            }
            let bo = stats.get_mut("byOwner").unwrap();
            for x in &deal_owner {
                if !bo.iter().any(|r| okey(g(r, "owner_id")) == okey(g(x, "owner_id"))) { bo.push(json!({"owner_id": g(x, "owner_id"), "name": g(x, "name"), "n": 0, "quote": 0, "deal": 0, "paid": 0})); }
            }
            for r in bo.iter_mut() { let k = okey(g(r, "owner_id")); set(r, "deal", d_owner(&k, "deal")); }
            bo.sort_by(|a, b| n(g(b, "deal")).partial_cmp(&n(g(a, "deal"))).unwrap_or(std::cmp::Ordering::Equal));
            let ch = stats.get_mut("channels").unwrap();
            for x in &deal_chan {
                if !ch.iter().any(|r| g(r, "ch") == g(x, "ch")) { ch.push(json!({"ch": g(x, "ch"), "n": 0, "quote": 0, "dep": 0, "win": 0, "deal": 0})); }
            }
            for r in ch.iter_mut() { let d = deal_chan.iter().find(|x| g(x, "ch") == g(r, "ch")).map(|x| or0(g(x, "deal"))).unwrap_or(json!(0)); set(r, "deal", d); }
        }
        let prods = crate::v213::stats(db, &Wcw, &Wa, WIN)?;   // v2.13 产品占比：和渠道占比同一批客户
        let R_ = |k: &str| -> &Vec<V> { &stats[k] };

        let find_n = |rows: &Vec<V>, key: &str, x: &str| -> V { rows.iter().find(|y| g(y, key).as_str() == Some(x)).map(|y| g(y, "n").clone()).unwrap_or(json!(0)) };
        let funnel_raw: Vec<f64> = STAGES.iter().map(|x| n(&find_n(R_("stage"), "stage", x))).collect();
        let funnel_raw_v: Vec<V> = STAGES.iter().map(|x| find_n(R_("stage"), "stage", x)).collect();
        let _ = funnel_raw_v;
        let mut funnel_n = vec![0.0; STAGES.len()];
        { let mut acc = 0.0; for i in (0..STAGES.len()).rev() { acc += funnel_raw[i]; funnel_n[i] = acc; } }
        let funnel: Vec<V> = STAGES.iter().enumerate().map(|(i, x)| json!({"stage": x, "n": num(funnel_n[i])})).collect();

        let funnel_by_owner: Vec<V> = {
            // Object.keys order: integer-like keys ascending, then "null" (insertion)
            let mut keys: Vec<String> = vec![]; let mut groups: HashMap<String, HashMap<String, V>> = HashMap::new();
            for r in R_("funnelByOwner") {
                let key = okey(g(r, "owner_id"));
                if !keys.contains(&key) { keys.push(key.clone()); }
                groups.entry(key).or_default().insert(s(g(r, "stage")), g(r, "n").clone());
            }
            let mut ints: Vec<String> = keys.iter().filter(|k| *k != "null").cloned().collect();
            ints.sort_by(|a, b| str_num(a).partial_cmp(&str_num(b)).unwrap_or(std::cmp::Ordering::Equal));
            if keys.iter().any(|k| k == "null") { ints.push("null".into()); }
            let mut out: Vec<(f64, V)> = ints.iter().map(|key| {
                let gr = &groups[key];
                let raw: Vec<f64> = STAGES.iter().map(|x| gr.get(*x).map(|v| if truthy(v) { n(v) } else { 0.0 }).unwrap_or(0.0)).collect();
                let mut acc = vec![V::Null; STAGES.len()]; let mut a = 0.0;
                for i in (0..STAGES.len()).rev() { a += raw[i]; acc[i] = json!({"stage": STAGES[i], "n": num(a)}); }
                let pp = R_("people").iter().find(|x| okey(g(x, "owner_id")) == *key);
                let name = pp.map(|x| or(g(x, "name"), json!("未分配"))).unwrap_or(json!("未分配"));
                (raw[STAGES.len() - 1], json!({"owner_id": if key == "null" { V::Null } else { num(str_num(key)) }, "name": name, "funnel": acc}))
            }).collect();
            out.sort_by(|x, y| y.0.partial_cmp(&x.0).unwrap_or(std::cmp::Ordering::Equal));
            out.into_iter().map(|x| x.1).collect()
        };
        let stage_now = crate::v210::stage_now(db, &me)?;
        let invalid_now = crate::v210::invalid_now(db, &me)?;
        let pools: Vec<V> = POOLS.iter().map(|x| json!({"pool": x, "n": find_n(R_("pool"), "pool", x)})).collect();
        let amt = R_("amount").first().cloned().unwrap_or(json!({"quote": 0, "deal": 0, "paid": 0, "n": 0}));
        // `deal` = 统一口径的成交额; `dealCohort` = 这段时间录入的客户的合同合计（只给「收款进度」当分母用，已收款口径没动）
        let amt = { let old = or0(g(&amt, "deal")); merge(&amt, json!({"deal": num(deal_tot), "dealN": num(deal_cust_n), "dealCohort": old})) };
        let wd_row = db.one("SELECT v FROM settings WHERE k='pool_days_warn'", &[])?;
        let warn_days = n(&or(g(&wd_row, "v"), json!(8)));
        let warn = db.one(&format!("SELECT
      SUM(CASE WHEN pool='待跟进' THEN 1 ELSE 0 END) pending,
      SUM(CASE WHEN pool='蓄水池' THEN 1 ELSE 0 END) reservoir,
      SUM(CASE WHEN pool='正常' AND stage IN ('新增','意向','提案','报价','定金','方案','深化') AND COALESCE(last_follow_at,created_at)<=? THEN 1 ELSE 0 END) due
      FROM customers{}", Ww), &cat(&[json!(trash_cut((warn_days - 2.0).max(0.0)))], &Wa))?;
        let see_amt = can(&me, "cust.see_amount");
        let no_money = |ob: V, keys: &[&str]| -> V { if see_amt || !truthy(&ob) { return ob; } let mut r = ob; for k in keys { set(&mut r, k, V::Null); } r };
        let mut chans: Vec<V> = R_("channels").iter().map(|r| merge(r, json!({"winRate": pct(n(g(r, "win")), n(g(r, "n"))), "quoteRate": pct(n(g(r, "quote")), n(g(r, "n")))}))).collect();

        let mut dlv_by_owner: HashMap<String, f64> = HashMap::new();
        let mut inst_w: Vec<String> = vec!["n.kind='install'".into()]; let mut inst_a: Vec<V> = vec![];
        if !from.is_empty() { inst_w.push("n.created_at>=?".into()); inst_a.push(json!(from)); }
        if !to.is_empty() { inst_w.push("n.created_at<=?".into()); inst_a.push(json!(format!("{}T23:59:59+08:00", to))); }
        if !sc_sql.is_empty() { inst_w.push(strip_and(&sc_sql).replacen("owner_id", "p.owner_id", 1)); inst_a.extend(sc_args.iter().cloned()); }
        for r in db.all(&format!("SELECT p.owner_id, COUNT(*) n FROM project_nodes n JOIN projects p ON p.id=n.project_id
      WHERE {} GROUP BY p.owner_id", inst_w.join(" AND ")), &inst_a)? {
            *dlv_by_owner.entry(okey(g(&r, "owner_id"))).or_insert(0.0) += n0(&or0(g(&r, "n")));
        }
        let mut cW: Vec<String> = vec!["status IN ('active','changed','done')".into()]; let mut cA: Vec<V> = vec![];
        if !from.is_empty() { cW.push("sign_date>=?".into()); cA.push(json!(from)); }
        if !to.is_empty() { cW.push("sign_date<=?".into()); cA.push(json!(to)); }
        let c_sql = cW.join(" AND ");
        let contract_deal = db.one(&format!("SELECT COALESCE(SUM(amount),0) deal, COUNT(*) n FROM contracts WHERE {}", c_sql), &cA).unwrap_or(json!({"deal": 0, "n": 0}));
        let contract_month = db.all(&format!("SELECT substr(sign_date,1,7) ym, COUNT(*) n, COALESCE(SUM(amount),0) deal FROM contracts WHERE {} GROUP BY ym ORDER BY ym", c_sql), &cA).unwrap_or_default();
        let contract_sales = db.all(&format!("SELECT sales_id, COUNT(*) n, COALESCE(SUM(amount),0) deal FROM contracts WHERE {} GROUP BY sales_id", c_sql), &cA).unwrap_or_default();
        let mut contract_by_sales: HashMap<String, V> = HashMap::new();
        for r in &contract_sales { contract_by_sales.insert(okey(g(r, "sales_id")), r.clone()); }

        let today = day_cn(0.0);
        let rng = |col: &str| -> (String, Vec<V>) {
            let mut w: Vec<String> = vec![]; let mut a: Vec<V> = vec![];
            if !from.is_empty() { w.push(format!("{}>=?", col)); a.push(json!(from)); }
            if !to.is_empty() { w.push(format!("{}<=?", col)); a.push(json!(format!("{}T23:59:59+08:00", to))); }
            (if w.is_empty() { String::new() } else { format!(" AND {}", w.join(" AND ")) }, a)
        };
        let sc_cust = sc_sql.replacen("owner_id", "c.owner_id", 1);
        let sc_proj = sc_sql.replacen("owner_id", "p.owner_id", 1);
        let (r_task, r_node, r_acc, r_iss) = (rng("t.created_at"), rng("n.created_at"), rng("a.created_at"), rng("i.created_at"));
        let qa = |sql: String, a: Vec<V>| -> Vec<V> { db.all(&sql, &a).unwrap_or_default() };
        let today_v = vec![json!(today)];
        let task_by_status = qa(format!("SELECT t.status, COUNT(*) n FROM design_tasks t JOIN customers c ON c.id=t.customer_id WHERE 1=1{}{} GROUP BY t.status", sc_cust, r_task.0), cat(&sc_args, &r_task.1));
        let task_overdue = qa(format!("SELECT COUNT(*) n FROM design_tasks t JOIN customers c ON c.id=t.customer_id WHERE t.status<>'done' AND t.due_at<?{}", sc_cust), cat(&today_v, &sc_args));
        let task_avg_days = qa(format!("SELECT AVG(julianday(t.finished_at)-julianday(t.created_at)) d FROM design_tasks t JOIN customers c ON c.id=t.customer_id WHERE t.finished_at IS NOT NULL{}", sc_cust), sc_args.clone());
        let visits_done = qa(format!("SELECT COUNT(*) n FROM measure_visits v JOIN customers c ON c.id=v.customer_id WHERE v.status='done'{}{}", sc_cust, r_node.0.replace("n.created_at", "v.done_at")), cat(&sc_args, &r_node.1));
        let install_month = qa(format!("SELECT substr(n.created_at,1,7) ym, COUNT(*) n FROM project_nodes n JOIN projects p ON p.id=n.project_id WHERE n.kind='install'{}{} GROUP BY ym ORDER BY ym", sc_proj, r_node.0), cat(&sc_args, &r_node.1));
        let proj_by_stage = qa(format!("SELECT p.stage, COUNT(*) n FROM projects p WHERE p.status='active'{} GROUP BY p.stage ORDER BY n DESC", sc_proj), sc_args.clone());
        let proj_overdue = qa(format!("SELECT COUNT(*) n FROM projects p WHERE p.status='active' AND p.stage_due_at<?{}", sc_proj), cat(&today_v, &sc_args));
        let accept_month = qa(format!("SELECT substr(a.created_at,1,7) ym, COUNT(*) n FROM acceptances a JOIN projects p ON p.id=a.project_id WHERE 1=1{}{} GROUP BY ym ORDER BY ym", sc_proj, r_acc.0), cat(&sc_args, &r_acc.1));
        let iss_by_status = qa(format!("SELECT i.status, COUNT(*) n FROM issues i JOIN projects p ON p.id=i.project_id WHERE 1=1{}{} GROUP BY i.status ORDER BY n DESC", sc_proj, r_iss.0), cat(&sc_args, &r_iss.1));
        let iss_by_type = qa(format!("SELECT i.type, COUNT(*) n FROM issues i JOIN projects p ON p.id=i.project_id WHERE 1=1{}{} GROUP BY i.type ORDER BY n DESC LIMIT 6", sc_proj, r_iss.0), cat(&sc_args, &r_iss.1));
        let iss_avg_days = qa(format!("SELECT AVG(julianday(i.closed_at)-julianday(i.created_at)) d FROM issues i JOIN projects p ON p.id=i.project_id WHERE i.closed_at IS NOT NULL{}", sc_proj), sc_args.clone());
        let chan_contract = qa(format!("SELECT COALESCE(NULLIF(c.channel,''),'未填') ch, COUNT(*) n, COALESCE(SUM(k.amount),0) deal FROM contracts k JOIN customers c ON c.id=k.customer_id WHERE {}{} GROUP BY ch", c_sql, sc_cust), cat(&cA, &sc_args));
        let mut chan_contract_map: HashMap<String, V> = HashMap::new();
        for r in &chan_contract { chan_contract_map.insert(s(g(r, "ch")), r.clone()); }
        for r in chans.iter_mut() { let d = chan_contract_map.get(&s(g(r, "ch"))).map(|x| or0(g(x, "deal"))).unwrap_or(json!(0)); set(r, "dealContract", d); }
        let avg1 = |rows: &Vec<V>| -> V { let d = first(rows, "d"); if d.is_null() { V::Null } else { num(jround(n(d) * 10.0) / 10.0) } };
        let design = json!({"by_status": task_by_status, "overdue": or0(first(&task_overdue, "n")), "avg_days": avg1(&task_avg_days), "visits_done": or0(first(&visits_done, "n"))});
        let delivery = json!({"install_month": install_month, "by_stage": proj_by_stage, "overdue": or0(first(&proj_overdue, "n")), "accept_month": accept_month});
        let (r_pay, r_ref) = (rng("pay_date"), rng("executed_at"));
        let paid_in = n0(&or0(g(&db.one(&format!("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE 1=1{}", r_pay.0), &r_pay.1).unwrap_or(json!({"v": 0})), "v")));
        let refund_in = n0(&or0(g(&db.one(&format!("SELECT COALESCE(SUM(amount),0) v FROM refund_requests WHERE status='executed'{}", r_ref.0), &r_ref.1).unwrap_or(json!({"v": 0})), "v")));
        let rr = |f: f64| num(jround(f * 100.0) / 100.0);
        let cash = json!({"paid_in_range": rr(paid_in), "refund_in_range": rr(refund_in), "net": rr(paid_in - refund_in)});
        let iss_open: f64 = iss_by_status.iter().filter(|r| g(r, "status").as_str() != Some("closed")).map(|r| n0(&or0(g(r, "n")))).sum();
        let issues = json!({"by_status": iss_by_status, "open": num(iss_open), "by_type": iss_by_type, "avg_days": avg1(&iss_avg_days)});
        let mut money_by_owner: HashMap<String, V> = HashMap::new();
        for r in db.all(&format!("SELECT COALESCE(owner_id,-1) oid, COALESCE(SUM(deal_amount),0) deal,
        COALESCE(SUM(paid_amount),0) paid,
        COALESCE(SUM(CASE WHEN deal_amount>paid_amount THEN deal_amount-paid_amount ELSE 0 END),0) unpaid
      FROM customers{} GROUP BY owner_id", Ww), &Wa)? {
            let k = if n(g(&r, "oid")) == -1.0 { "null".to_string() } else { s(g(&r, "oid")) };
            money_by_owner.insert(k, r);
        }
        let people: Vec<V> = R_("people").iter().map(|r| {
            let key = okey(g(r, "owner_id"));
            let rn = n(g(r, "n")); let void = n0(&or0(g(r, "void")));
            let valid = (rn - void).max(0.0);
            let mo = |k: &str| money_by_owner.get(&key).map(|x| or0(g(x, k))).unwrap_or(json!(0));
            let cs = |k: &str| contract_by_sales.get(&key).map(|x| or0(g(x, k))).unwrap_or(json!(0));
            merge(r, json!({"valid": num(valid), "deleted": truthy(g(r, "owner_deleted_at")),
                "winRate": pct(n(g(r, "win")), rn), "winRateValid": pct(n(g(r, "win")), valid),
                "quoteRate": pct(n(g(r, "quote")), rn), "depRate": pct(n(g(r, "dep")), rn), "voidRate": pct(n(g(r, "void")), rn),
                "paid": mo("paid"), "unpaid": mo("unpaid"), "deal": d_owner(&key, "deal"), "dealN": d_owner(&key, "n"), "deliv": num(*dlv_by_owner.get(&key).unwrap_or(&0.0)),
                "dealContract": cs("deal"), "contractN": cs("n"),
                "collectRate": pct(n0(&or0(g(r, "paid"))), n0(&or0(g(r, "deal"))))}))
        }).collect();
        let prev_amt = R_("prev").first().cloned().unwrap_or(json!({}));
        let yoy_amt = R_("yoy").first().cloned().unwrap_or(json!({}));
        let fnn = |k: &str| STAGES.iter().position(|x| *x == k).map(|i| funnel_n[i]).unwrap_or(0.0);
        let fn_raw = |k: &str| STAGES.iter().position(|x| *x == k).map(|i| funnel_raw[i]).unwrap_or(0.0);
        let tot_n: f64 = funnel_raw.iter().sum();
        let (tot_win, tot_dep, tot_quote) = (fnn("成交"), fnn("定金"), fnn("报价"));
        let tot_touch = tot_n - fn_raw("新增");
        let tot_intent = fnn("提案");
        // tot_n 来自 stage 汇总（已排除无效池），所以有效客户就是 tot_n；成交率 / 净成交率的分母都用它，不再二次扣无效
        let conv = json!({"n": num(tot_n), "valid": num(tot_n),
            "touch": num(tot_touch), "quote": num(tot_quote), "dep": num(tot_dep), "win": num(tot_win), "intent": num(tot_intent),
            "touchRate": pct(tot_touch, tot_n), "quoteRate": pct(tot_quote, tot_n), "depRate": pct(tot_dep, tot_n),
            "winRate": pct(tot_win, tot_n), "winRateValid": pct(tot_win, tot_n),
            "intentRate": pct(tot_intent, tot_n), "depRateIntent": pct(tot_dep, tot_intent), "winRateDep": pct(tot_win, tot_dep), "quoteRateIntent": pct(tot_quote, tot_intent)});
        let label = if truthy(&range) { g(&range, "label").clone() } else if !from.is_empty() || !to.is_empty() { json!("自定义") } else { json!("全部") };
        let by_month: Vec<V> = contract_month.into_iter().map(|r| no_money(r, &["deal"])).collect();
        let cd = |k: &str| if truthy(&contract_deal) { or0(g(&contract_deal, k)) } else { json!(0) };
        return o(json(json!({"range": {"from": from, "to": to, "label": label}, "funnel": funnel, "pools": pools, "amt": no_money(amt, &["quote", "deal", "paid", "dealCohort"]), "dealTrend": deal_trend.into_iter().map(|r| no_money(r, &["deal"])).collect::<Vec<V>>(),
            "contracts": no_money(json!({"deal": cd("deal"), "n": cd("n"), "by_month": by_month}), &["deal"]),
            "design": design, "delivery": delivery, "issues": issues, "cash": no_money(cash, &["paid_in_range", "refund_in_range", "net"]),
            "byOwner": R_("byOwner").iter().map(|r| no_money(r.clone(), &["quote", "deal", "paid"])).collect::<Vec<V>>(), "cohort": R_("cohort"), "warn": if truthy(&warn) { warn } else { json!({}) },
            "chans": chans.into_iter().map(|r| no_money(r, &["deal", "dealContract"])).collect::<Vec<V>>(),
            "people": people.into_iter().map(|r| no_money(r, &["paid", "unpaid", "deal", "dealContract", "collectRate"])).collect::<Vec<V>>(), "trend": R_("trend"), "conv": conv,
            "prev": no_money(json!({"deal": num(deal_prev), "n": or0(g(&prev_amt, "n")), "win": or0(g(&prev_amt, "win"))}), &["deal"]),
            "yoy": no_money(json!({"deal": num(deal_yoy), "n": or0(g(&yoy_amt, "n")), "win": or0(g(&yoy_amt, "win")),
                "from": yr.as_ref().map(|x| x.0.clone()).unwrap_or_default(), "to": yr.as_ref().map(|x| x.1.clone()).unwrap_or_default()}), &["deal"]),
            "stages": STAGES, "monthNewByOwner": crate::v210::month_new_by_owner(db, &me)?, "stageNow": stage_now.0, "invalidNow": invalid_now.0, "invalidNowByOwner": invalid_now.1, "stageNowByOwner": stage_now.1, "funnelByOwner": funnel_by_owner, "channels": load_channels(db)?, "prods": prods, "products": crate::v213::load_products(db)?})));
    }

    /* 工作台 */
    if (p == "/dashboard" || p == "/me") && m == "GET" && (p == "/dashboard" || cx.req.q("dash").as_deref() == Some("1")) {
        // v2.13 view_lite：汇总数按全店；带客户明细的四张待办名单（今日 / 逾期 / 报价未签 / 应收）和铃铛计数仍只含本人范围
        let lite_all = is_lite(&me) && cx.req.q("mine").as_deref() != Some("1");
        let (sc_sql, a) = scope(&stat_me(&me, !lite_all));
        let (sc_me, a_me) = scope(&me);
        let today = day_cn(0.0); let ym = today[..7].to_string();
        let w = format!(" WHERE 1=1 AND c.deleted_at IS NULL{}", sc_sql.replace("owner_id", "c.owner_id"));
        let w_me = format!(" WHERE 1=1 AND c.deleted_at IS NULL{}", sc_me.replace("owner_id", "c.owner_id"));
        const COLS: &str = "c.id,c.name,c.phone,c.stage,c.pool,c.community,c.next_follow_at,c.deal_amount,c.paid_amount,u.name owner_name";
        // 提醒补丁二 应收未收: only customers at 成交客户 or later, and only contracts that
        // have taken effect (生效 / 已变更 / 已完成; 草稿 and 已取消 do not count). `due` = those contracts - 已收.
        // A customer with no contract row at all (entered before contracts carried the amount) keeps the old 成交金额 - 已收.
        const DUE: &str = "((CASE WHEN EXISTS(SELECT 1 FROM contracts k WHERE k.customer_id=c.id) THEN (SELECT COALESCE(SUM(k.amount),0) FROM contracts k WHERE k.customer_id=c.id AND k.status IN ('active','changed','done')) ELSE COALESCE(c.deal_amount,0) END)-COALESCE(c.paid_amount,0))";
        const DUE_ST: &str = "c.stage IN ('成交','生产','交付','验收')";
        let ym01 = format!("{}-01", ym);
        db.begin()?;
        let res: R<Vec<Vec<V>>> = (|| {
            let B = |sql: String, x: Vec<V>| -> R<Vec<V>> { db.all(&sql, &cat(&a, &x)) };
            let Bm = |sql: String, x: Vec<V>| -> R<Vec<V>> { db.all(&sql, &cat(&a_me, &x)) };
            Ok(vec![
                Bm(format!("SELECT {} FROM customers c LEFT JOIN users u ON u.id=c.owner_id{} AND c.pool='正常' AND c.stage NOT IN {} AND substr(c.next_follow_at,1,10)=? ORDER BY c.next_follow_at LIMIT 30", COLS, w_me, WIN), p![today])?,
                Bm(format!("SELECT {} FROM customers c LEFT JOIN users u ON u.id=c.owner_id{} AND c.pool='正常' AND c.stage NOT IN {} AND substr(c.next_follow_at,1,10)<? ORDER BY c.next_follow_at LIMIT 30", COLS, w_me, WIN), p![today])?,
                Bm(format!("SELECT {},c.quote_amount,c.updated_at FROM customers c LEFT JOIN users u ON u.id=c.owner_id{} AND c.pool='正常' AND c.stage=? AND c.updated_at<=? ORDER BY c.updated_at LIMIT 30", COLS, w_me), p!["报价", format!("{}T00:00:00+08:00", day_cn(7.0))])?,
                Bm(format!("SELECT {},{due} due FROM customers c LEFT JOIN users u ON u.id=c.owner_id{} AND {st} AND {due}>0.5 ORDER BY {due} DESC LIMIT 30", COLS, w_me, due = DUE, st = DUE_ST), vec![])?,
                B(format!("SELECT COUNT(*) n FROM customers c{} AND c.created_at>=?", w), p![ym01])?,
                db.all("SELECT v FROM settings WHERE k=?", &p![format!("goal:{}", ym)])?,
                B(format!("SELECT substr(c.created_at,1,7) ym, COUNT(*) n, SUM(CASE WHEN c.max_rank>=5 THEN 1 ELSE 0 END) r4 FROM customers c{} GROUP BY ym ORDER BY ym DESC LIMIT 12", w), vec![])?,
                { let (dw, da) = deal_from(&sc_sql, &a, "", "");
                  db.all(&format!("SELECT (SELECT name FROM users WHERE id=c.owner_id) name, COUNT(DISTINCT x.cid) n, COALESCE(SUM(x.amt),0) deal{} GROUP BY c.owner_id ORDER BY deal DESC LIMIT 8", dw), &da)? },
                B(format!("SELECT c.stage, COUNT(*) n FROM customers c{} GROUP BY c.stage", w), vec![])?,
                B(format!("SELECT c.pool, COUNT(*) n FROM customers c{} GROUP BY c.pool", w), vec![])?,
                B(format!("SELECT substr(f.at,1,10) d, COUNT(*) n FROM followups f JOIN customers c ON c.id=f.customer_id{} AND f.at>=? GROUP BY d", w), p![day_cn(13.0)])?,
                B(format!("SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN c.stage IN {} THEN 1 ELSE 0 END),0) win,
          COALESCE(SUM(CASE WHEN c.stage IN {} THEN c.deal_amount ELSE 0 END),0) deal
         FROM customers c{} AND c.created_at>=?", WIN, WIN, w), p![ym01])?,
                B(format!("SELECT COALESCE(SUM(c.deal_amount),0) deal, COALESCE(SUM(c.paid_amount),0) paid FROM customers c{} AND c.deal_amount>0", w), vec![])?,
                B(format!("SELECT COUNT(*) n FROM deliveries d JOIN customers c ON c.id=d.customer_id{} AND substr(d.at,1,10)>=?", w), p![day_cn(6.0)])?,
                db.all("SELECT v FROM settings WHERE k=?", &p![format!("goal_new:{}", ym)])?,
                // 提醒补丁: how many there really are behind each 铃铛 group (the lists above stop at 30)
                db.all(&format!("SELECT COALESCE(SUM(CASE WHEN c.pool='正常' AND c.stage NOT IN {win} AND substr(c.next_follow_at,1,10)=? THEN 1 ELSE 0 END),0) today,
          COALESCE(SUM(CASE WHEN c.pool='正常' AND c.stage NOT IN {win} AND substr(c.next_follow_at,1,10)<? THEN 1 ELSE 0 END),0) overdue,
          COALESCE(SUM(CASE WHEN c.pool='正常' AND c.stage='报价' AND c.updated_at<=? THEN 1 ELSE 0 END),0) stale,
          COALESCE(SUM(CASE WHEN {st} AND {due}>0.5 THEN 1 ELSE 0 END),0) recv FROM customers c{w}", win = WIN, w = w_me, due = DUE, st = DUE_ST), &cat(&p![today, today, format!("{}T00:00:00+08:00", day_cn(7.0))], &a_me))?,
            ])
        })();
        let mut rs = match res { Ok(x) => { db.commit()?; x } Err(e) => { db.rollback(); return Err(e); } };
        rs[6].reverse();
        let f0_ = |k: usize| rs[k].first().cloned().unwrap_or(json!({}));
        // v2.12 本月成交额（本月目标环用）：和看板「成交额」同一个口径，固定算本月
        let (m_deal, m_deal_n) = deal_sum(db, &sc_sql, &a, &ym01, &format!("{}-31", ym))?;
        let month = merge(&f0_(11), json!({"deal": num(m_deal), "dealN": num(m_deal_n)}));
        // v2.18：方案 / 深化 / 各岗位首页工作台的真实数据源（此前 workbench.js 读的 myDesign/myVisits/myTasks 从未返回，永远是 0）
        let uid = g(&me, "id").clone();
        let my_design = db.all("SELECT t.id,t.code,t.customer_id,t.project_id,t.designer_id,t.title,t.status,t.due_at,t.updated_at,
            c.name customer_name,c.community,
            CASE WHEN COALESCE(t.due_at,'')<>'' AND t.due_at<? AND t.status<>'done' THEN 1 ELSE 0 END overdue
          FROM design_tasks t JOIN customers c ON c.id=t.customer_id
          WHERE t.designer_id=? AND t.status<>'done' AND c.deleted_at IS NULL
          ORDER BY CASE WHEN COALESCE(t.due_at,'')='' THEN 1 ELSE 0 END, t.due_at, t.id DESC LIMIT 200", &p![today, uid.clone()])?;
        let my_visits = db.all("SELECT v.id,v.customer_id,v.visit_at,v.address,v.status,c.name customer_name,c.address customer_address
          FROM measure_visits v JOIN customers c ON c.id=v.customer_id
          WHERE v.measurer_id=? AND v.status='planned' AND c.deleted_at IS NULL
          ORDER BY CASE WHEN COALESCE(v.visit_at,'')='' THEN 1 ELSE 0 END, v.visit_at, v.id LIMIT 200", &p![uid.clone()])?;
        let my_tasks = db.all("SELECT t.id,t.title,t.customer_id,t.project_id,t.status,t.due_at,t.priority,c.name customer_name,
            CASE WHEN COALESCE(t.due_at,'')<>'' AND t.due_at<? AND t.status NOT IN ('done','cancelled') THEN 1 ELSE 0 END overdue
          FROM tasks t LEFT JOIN customers c ON c.id=t.customer_id
          WHERE (t.owner_id=? OR EXISTS(SELECT 1 FROM json_each(t.collaborators) j WHERE j.value=?)) AND t.status NOT IN ('done','cancelled')
          ORDER BY CASE WHEN COALESCE(t.due_at,'')='' THEN 1 ELSE 0 END, t.due_at, t.id DESC LIMIT 200", &p![today, uid.clone(), uid.clone()])?;
        let dash = json!({"today": today, "ym": ym, "stage_meta": stage_meta_json(), "mine": or0(first(&rs[4], "n")), "goal": num(n(&or0(first(&rs[5], "v")))), "goalNew": num(n(&or0(first(&rs[14], "v")))),
            "myDesign": my_design, "myVisits": my_visits, "myTasks": my_tasks,
            "todoDue": rs[0], "overdue": rs[1], "staleQuote": rs[2], "receivable": rs[3],
            "trend": rs[6], "rank": rs[7], "stages": STAGES,
            "stageDist": rs[8], "poolDist": rs[9], "flow": rs[10], "month": month,
            "cash": f0_(12), "installs": or0(first(&rs[13], "n")), "bellN": f0_(15), "liteAll": lite_all});
        if p == "/dashboard" { return o(json(dash)); }
        let roles = load_roles(db, cx.gl, false)?;
        let empty = Map::new();
        let ro = roles.as_object().unwrap_or(&empty);
        let mut names = json!({});
        for r in ro.values() { set(&mut names, &s(g(r, "key")), g(r, "name").clone()); }
        let channels = load_channels(db)?;
        let brand = brand_of(db)?;
        let roles_meta: Vec<V> = ro.values().filter(|r| st(g(r, "key")) != "admin" && st(g(r, "key")) != "owner").map(|r| {
            let k = st(g(r, "key"));
            merge(r, json!({"nperm": perm_count(r), "locked": PERM_LOCKED.contains(&k), "builtin": BUILTIN_ROLES.contains(&k)}))
        }).collect();
        let my_rank = if !g(&me, "rank").is_null() { g(&me, "rank").clone() } else { json!(rank_of_v(g(&me, "role"))) };
        let my_template = or(g(g(&roles, st(g(&me, "role"))), "template"), V::Null);
        return o(json(json!({"user": me, "stages": STAGES, "stage_meta": stage_meta_json(), "channels": channels, "products": crate::v213::load_products(db)?, "brand": brand, "pools": POOLS, "roles": names,
            "roles_meta": roles_meta, "perm_def": PERM_DEF(), "my_perms": g(&me, "perms"), "my_rank": my_rank, "my_template": my_template, "builtin": BUILTIN_ROLES, "dash": dash})));
    }
    Ok(None)
}
