//! Port of settings / reservoir / pools-run / activity / audit / roles / users from node-ref/src/index.js.
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::{es, o};
use crate::p;
use crate::rt::*;

const UPSERT: &str = "INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v";
/// String(v) where the key may be missing (undefined)
fn sv(b: &V, k: &str) -> String { if has(b, k) { s(g(b, k)) } else { "undefined".into() } }
/// Date.now().toString(36)
fn base36(mut x: i64) -> String {
    if x == 0 { return "0".into(); }
    let mut out = vec![];
    while x > 0 { out.push(std::char::from_digit((x % 36) as u32, 36).unwrap()); x /= 36; }
    out.iter().rev().collect()
}
fn perm_label(k: &str) -> String {
    arr(PERM_DEF()).iter().find(|d| st(g(d, "k")) == k).map(|d| g(d, "n")).filter(|x| truthy(x)).map(s).unwrap_or_else(|| k.to_string())
}
/// Array.isArray(b.perms) ? {k: includes?1:0} : b.perms
fn perms_src(bp: &V) -> V {
    if let V::Array(a) = bp {
        let mut m = Map::new();
        for k in PERM_KEYS.iter() { m.insert(k.clone(), json!(if a.iter().any(|x| x.as_str() == Some(k.as_str())) { 1 } else { 0 })); }
        V::Object(m)
    } else { bp.clone() }
}
fn csv_cell(v: &V) -> String {
    let t = if v.is_null() { String::new() } else { s(v) };
    if t.contains('"') || t.contains(',') || t.contains('\n') { format!("\"{}\"", t.replace('"', "\"\"")) } else { t }
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let q = |k: &str| -> Option<String> { cx.req.q(k).filter(|x| !x.is_empty()) };

    /* 系统设置 */
    if p == "/settings" && m == "GET" {
        let rows = db.all("SELECT k,v FROM settings", &[])?;
        let mut mm = json!({});
        for r in &rows { set(&mut mm, &s(g(r, "k")), g(r, "v").clone()); }
        return o(json(json!({"rows": mm})));
    }
    if p == "/settings" && m == "POST" {
        if !can(&me, "role.manage") { return o(bad("当前角色没有「系统设置」权限", 403)); }
        let mut b = cx.body();
        if ["brand_name", "brand_sub", "login_sub", "brand_color", "brand_logo"].iter().any(|k| has(&b, k)) && !crate::core::is_top(&me) {
            return o(bad("门店外观只能由管理员修改", 403));
        }
        for (k, lo, hi, label) in [("follow_days_first", 1.0, 30.0, "新客户几天内要写第一条跟进"), ("follow_days_next", 1.0, 90.0, "每次跟进后几天内要再跟进"), ("pool_days_warn", 1.0, 60.0, "几天不跟进自动进公共池"), ("pool_days_reclaim", 1.0, 120.0, "公共池空闲多少天标红"), ("claim_max", 0.0, 999.0, "每人最多持有多少户"), ("goal", 0.0, 1e12, "本月销售目标"), ("goal_new", 0.0, 99999.0, "本月新增客户目标")] {
            if has(&b, k) {
                let raw = g(&b, k);
                let x = if raw.is_number() || raw.as_str().map(|t| !t.trim().is_empty()).unwrap_or(false) { n(raw) } else { f64::NAN };
                if !x.is_finite() || x < lo || x > hi || (k != "goal" && x.fract() != 0.0) {
                    return o(bad400(&format!("「{}」要填 {}{}", label, fstr(lo), if k == "goal" { " 以上的数".to_string() } else { format!("–{} 的整数", fstr(hi)) })));
                }
                set(&mut b, k, num(x));
            }
        }
        // v2.6: 进公共池的天数必须比两个跟进期限都大，不然客户还没逾期就先进池了
        if has(&b, "pool_days_warn") || has(&b, "follow_days_first") || has(&b, "follow_days_next") {
            let (c1, c2) = crate::v25::follow_days(db);
            let f1 = if has(&b, "follow_days_first") { n(g(&b, "follow_days_first")) } else { c1 as f64 };
            let f2 = if has(&b, "follow_days_next") { n(g(&b, "follow_days_next")) } else { c2 as f64 };
            let w = if has(&b, "pool_days_warn") { n(g(&b, "pool_days_warn")) } else { n0(&get_setting(db, "pool_days_warn", json!("8"))?) };
            let need = f1.max(f2);
            if !(w > need) { return o(bad400(&format!("「几天不跟进自动进公共池」要比跟进期限（{} 天）大，至少填 {}", fstr(need), fstr(need + 1.0)))); }
        }
        for (k, label) in [("deadline_remind_days", "节点提醒间隔天数")] {
            if has(&b, k) {
                let x = n(g(&b, k));
                if !x.is_finite() || x < 1.0 || x > 30.0 || x.fract() != 0.0 { return o(bad400(&format!("「{}」要填 1–30 的整数", label))); }
                set(&mut b, k, num(x));
            }
        }
        if has(&b, "deadline_remind_on") { let on = if truthy(g(&b, "deadline_remind_on")) || g(&b, "deadline_remind_on").as_str() == Some("1") { "1" } else { "0" }; set(&mut b, "deadline_remind_on", json!(on)); }
        if has(&b, "designer_board_stages") {
            let raw = s(g(&b, "designer_board_stages")).replace('，', ",");
            let list: Vec<String> = raw.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty() && (x == "下单" || stage_meta_of(x).map(|m| m.is_design).unwrap_or(false))).collect();
            if list.is_empty() { return o(bad400("设计师看板阶段至少保留一个（提案 / 报价 / 定金 / 方案 / 深化 / 下单）")); }
            let mut seen: Vec<String> = vec![]; for x in list { if !seen.contains(&x) { seen.push(x); } }
            set(&mut b, "designer_board_stages", json!(seen.join(",")));
        }
        let ym = day_cn(0.0)[..7].to_string();
        for k in ["pool_days_warn", "pool_days_reclaim", "pool_stages", "claim_max", "follow_days_first", "follow_days_next", "deadline_remind_on", "deadline_remind_days", "designer_board_stages"] {
            if has(&b, k) { db.run(UPSERT, &p![k, s(g(&b, k))])?; }
        }
        if has(&b, "follow_days_first") || has(&b, "follow_days_next") { crate::v25::recompute_all(db)?; }
        if has(&b, "brand_name") {
            let v = s(g(&b, "brand_name")).trim().to_string();
            if v.is_empty() { return o(bad400("店名不能为空")); }
            db.run(UPSERT, &p!["brand_name", jslice(&v, 0, Some(20))])?;
        }
        if has(&b, "brand_sub") { db.run(UPSERT, &p!["brand_sub", jslice(s(g(&b, "brand_sub")).trim(), 0, Some(20))])?; }
        if has(&b, "login_sub") { db.run(UPSERT, &p!["login_sub", jslice(s(g(&b, "login_sub")).trim(), 0, Some(60))])?; }
        if has(&b, "brand_color") {
            let c = s(g(&b, "brand_color"));
            if !BRAND_COLORS.contains(&c.as_str()) { return o(bad400("主题色只能是蓝/绿/紫/红/黑")); }
            db.run(UPSERT, &p!["brand_color", c])?;
        }
        if has(&b, "brand_logo") {
            let lg = s0(g(&b, "brand_logo"));
            if !lg.is_empty() && !rtest(r"^data:image/(png|jpeg|svg\+xml|webp);base64,[A-Za-z0-9+/=]+$", &lg) { return o(bad400("Logo 只能是 PNG/JPG/SVG 图片")); }
            if jlen(&lg) > 400000 { return o(bad400("Logo 太大了，请换一张小图（建议 100KB 以内）")); }
            db.run(UPSERT, &p!["brand_logo", lg])?;
        }
        if has(&b, "channels") {
            let ch = g(&b, "channels");
            let list: Vec<String> = if let V::Array(a) = ch { a.iter().map(s).collect() } else { s(ch).split(|c| c == ',' || c == '，' || c == '\n').map(|x| x.to_string()).collect() };
            let list: Vec<String> = list.iter().map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).take(30).collect();
            if list.is_empty() { return o(bad400("至少保留一个渠道")); }
            db.run(UPSERT, &p!["channels", stringify(&json!(list))])?;
        }
        // v2.13 产品字典（可以清空；改名时客户身上的老名字跟着改）
        if has(&b, "products") { if let Err(e) = crate::v213::save_settings(db, &b) { return o(bad400(&e)); } }
        if has(&b, "goal") { db.run(UPSERT, &p![format!("goal:{}", ym), fstr(n0(g(&b, "goal")))])?; }
        if has(&b, "goal_new") { db.run(UPSERT, &p![format!("goal_new:{}", ym), fstr(jround(n0(g(&b, "goal_new"))).max(0.0))])?; }
        audit_s(db, &me, "settings", &json!(0), "edit", "", &jslice(&stringify(&b), 0, Some(120)), "")?;
        return o(json(json!({"ok": true})));
    }

    /* 蓄水池 */
    if p == "/reservoir" && m == "GET" {
        let post_wins: Vec<V> = STAGES[STAGES.iter().position(|x| *x == "成交").unwrap()..].iter().map(|x| json!(x)).collect();
        let hsl = db.one("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'", &[])?;
        let has_stage_log = n(g(&hsl, "n")) > 0.0;
        let post_cut = if has_stage_log { format!(" AND c.id NOT IN (SELECT customer_id FROM customer_stage_logs WHERE stage IN ({}))", qmarks(post_wins.len())) } else { String::new() };
        let not_post = format!(" AND c.stage NOT IN ({})", qmarks(post_wins.len()));
        let cfg = db.all("SELECT k,v FROM settings WHERE k IN ('pool_days_warn','pool_stages')", &[])?;
        let mut cfg_m = json!({});
        for r in &cfg { set(&mut cfg_m, &s(g(r, "k")), g(r, "v").clone()); }
        let warn_days = n(&or(g(&cfg_m, "pool_days_warn"), json!(8)));
        let p_stages: Vec<V> = s(&or(g(&cfg_m, "pool_stages"), json!("新增,意向,提案,报价,定金,方案,深化"))).split(',').map(|x| json!(x)).collect();
        let mut sql = "SELECT c.*,u.name owner_name,CAST(julianday(?)-julianday(COALESCE(c.last_follow_at,c.created_at)) AS INTEGER) idle_days
      FROM customers c LEFT JOIN users u ON u.id=COALESCE(c.owner_id,c.pool_from_owner_id) WHERE c.pool='蓄水池' AND c.deleted_at IS NULL".to_string();
        let now19 = now_cn()[..19].to_string();
        let mut a: Vec<V> = p![now19];
        // v2.9: 池里的手机号对销售是打码的，按号码搜会把号码试出来，所以只有能看全号的人才按号码搜；另外加上按地址搜
        if let Some(x) = q("q") {
            let k = format!("%{}%", x);
            if crate::v29::search_phone(&me) { sql += " AND (c.name LIKE ? OR c.community LIKE ? OR c.address LIKE ? OR c.phone LIKE ?)"; for _ in 0..4 { a.push(json!(k)); } }
            else { sql += " AND (c.name LIKE ? OR c.community LIKE ? OR c.address LIKE ?)"; for _ in 0..3 { a.push(json!(k)); } }
        }
        if let Some(x) = q("grade") { sql += " AND c.grade=?"; a.push(json!(x)); }
        sql += " ORDER BY idle_days DESC, c.id DESC LIMIT 500";
        let mut raw_rows = db.all(&sql, &a)?;
        crate::deadlines::attach_overdue(db, &mut raw_rows);
        let rows = crate::v29::pool_view(db, &me, raw_rows)?;
        let can_claim = can(&me, "cust.claim") || can(&me, crate::v25::PERM_POOL_ASSIGN);
        let load = db.all("SELECT u.id,u.name,COUNT(c.id) n FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' LEFT JOIN customers c ON c.owner_id=u.id AND c.pool='正常' AND c.deleted_at IS NULL WHERE u.active=1 AND NOT (u.role IN ('admin','chairman') OR EXISTS(SELECT 1 FROM user_roles r9 WHERE r9.user_id=u.id AND r9.role_key IN ('admin','chairman'))) GROUP BY u.id ORDER BY n ASC", &[])?;
        let due_cut = day_cn((warn_days / 2.0).floor());
        let mut da: Vec<V> = p![now19];
        da.extend(p_stages.iter().cloned()); da.extend(post_wins.iter().cloned()); da.extend(post_wins.iter().cloned());
        da.push(json!(format!("{}T00:00:00+08:00", due_cut)));
        let due = db.all(&format!("SELECT c.id,c.name,c.community,c.stage,c.next_follow_at,c.last_follow_at,c.created_at,u.name owner_name,
      CAST(julianday(?)-julianday(COALESCE(c.last_follow_at,c.created_at)) AS INTEGER) idle_days
      FROM customers c LEFT JOIN users u ON u.id=c.owner_id
      WHERE c.pool='正常' AND c.deleted_at IS NULL AND c.stage IN ({}){}{}
        AND COALESCE(c.last_follow_at,c.created_at) <= ?
      ORDER BY idle_days DESC", qmarks(p_stages.len()), not_post, post_cut), &da)?;
        let total = rows.len();
        let extra = crate::v25::reservoir_extra(db, &me, &now19)?;
        return o(json(merge(&json!({"rows": rows, "total": total, "canClaim": can_claim, "load": load, "due": due, "warnDays": num(warn_days),
            "hotDays": num(n(&or(g(&cfg_m, "pool_days_reclaim"), json!(14)))), "pools": POOLS}), extra)));
    }
    if p == "/reservoir" && m == "POST" {
        let b = cx.body();
        // v2.5: 认领改为 申请 → 通过/驳回；分配要「分配池客户 / 通过认领」权限。两个池共用
        if let Some(r) = crate::v25::reservoir_post(cx, &b)? { return Ok(Some(r)); }
        let id = fv_id(nkf(&b, "id"));
        let target = s0(g(&b, "action"));
        let c = db.one("SELECT * FROM customers WHERE id=? AND pool='蓄水池' AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("这位客户不在公共池里（可能已经分配给别人）", 404)); }
        let why = s0(g(&b, "reason")).trim().to_string();
        if target == "invalid" || target == "normal" {
            if why.is_empty() { return o(bad400("请写明原因（会记入审计）")); }
            let to = if target == "invalid" { "无效" } else { "正常" };
            if to == "无效" { if let Some(msg) = crate::stage_flow::invalid_block(&c) { return o(bad400(msg)); } }
            if let Some(msg) = crate::v210::pool_leave_block(db, &c, to) { return o(bad400(msg)); }
            db.run("UPDATE customers SET pool=?,updated_at=? WHERE id=?", &p![to, now_cn(), id])?;
            crate::v210::pool_changed(db, &id, to)?;
            if to == "正常" { db.run("UPDATE customers SET assigned_at=? WHERE id=?", &p![now_cn(), id])?; }
            crate::v25::set_deadline(db, &id)?;
            db.run("UPDATE pool_claims SET status='rejected',decided_by=?,decided_name=?,decided_at=?,decide_note=? WHERE customer_id=? AND status='pending'", &p![g(&me, "id"), g(&me, "name"), now_cn(), format!("客户已转{}", to), id])?;
            audit_s(db, &me, "customer", &id, "pool", "蓄水池", to, &jslice(&why, 0, Some(60)))?;
            return o(json(json!({"ok": true, "pool": to})));
        }
        return o(bad400("未知操作"));
    }

    /* 池子立即跑一次 */
    if p == "/pools/run" && m == "POST" {
        if !can(&me, "cust.pool") { return o(bad("当前角色没有「转池/判无效」权限", 403)); }
        let r = run_pools(db, cx.gl, &me)?;
        return o(json(merge(&json!({"ok": true}), r)));
    }

    /* 客户动态 / 审计 */
    if p == "/activity" && m == "GET" {
        // v2.13 view_lite：动态放开到全店，别人客户的条目只留「谁 · 对哪位客户 · 哪一类 · 时间」（阶段 / 状态 / 负责人 / 金额照进度规则给），正文和备注不下发
        let lite_all = is_lite(&me) && q("mine").as_deref() != Some("1");
        let (sc_sql, sc_args) = scope_x(&stat_me(&me, !lite_all));
        let since = n0(&num(str_num(&q("since").unwrap_or_else(|| "0".into()))));
        let mut rows = db.all(&format!("SELECT a.id,a.at,a.actor_name,a.action,a.from_val,a.to_val,a.reason,c.id cid,c.name cname,c.owner_id _o,c.scheme_user_id _s,c.detail_user_id _d,c.quote_amount _q,c.deal_amount _dl,c.paid_amount _p FROM audit a JOIN customers c ON c.id=a.entity_id WHERE a.entity='customer' AND a.entity_id>0 AND a.id>? AND c.deleted_at IS NULL AND a.action IN ('create','stage','pool','assign','assign_design','followup','quote','payment','delivery','measure','deliver_step','design_done'){} ORDER BY a.id DESC LIMIT 30", sc_sql), &cat(&[num(since)], &sc_args))?;
        let see_amt = can(&me, "cust.see_amount");
        let mut un: std::collections::HashMap<String, V> = Default::default();
        if rows.iter().any(|r| st(g(r, "action")) == "assign") { for u in db.all("SELECT id,name FROM users", &[])? { un.insert(s(g(&u, "id")), g(&u, "name").clone()); } }
        for r in rows.iter_mut() {
            let act = st(g(r, "action")).to_string();
            if act == "assign" {
                let look = |v: &V| -> V { let k = s(v); un.get(&k).filter(|x| truthy(x)).cloned().unwrap_or(es()) };
                let (tv, fvv) = (look(g(r, "to_val")), look(g(r, "from_val")));
                set(r, "to_val", tv); set(r, "from_val", fvv);
            }
            if (act == "quote" || act == "payment") && !see_amt { set(r, "to_val", es()); }
            if lite_all {
                let c = json!({"owner_id": g(r, "_o"), "scheme_user_id": g(r, "_s"), "detail_user_id": g(r, "_d"), "quote_amount": g(r, "_q"), "deal_amount": g(r, "_dl"), "paid_amount": g(r, "_p")});
                if !cust_mine(&me, &c) {
                    set(r, "reason", es()); set(r, "lite", json!(1));
                    if !["create", "stage", "pool", "assign", "quote", "payment"].contains(&act.as_str()) { set(r, "to_val", es()); set(r, "from_val", es()); }
                    if (act == "quote" || act == "payment") && !LITE_SHOW_AMOUNT { set(r, "to_val", es()); }
                }
            }
            if let Some(m) = r.as_object_mut() { for k in ["_o", "_s", "_d", "_q", "_dl", "_p"] { m.remove(k); } }
        }
        let since_out = if !rows.is_empty() { g(&rows[0], "id").clone() } else { num(since) };
        return o(json(json!({"rows": rows, "since": since_out})));
    }
    if (p == "/audit" || p == "/audit/export") && m == "GET" {
        if !can(&me, "audit.view") { return o(bad("当前角色没有「看操作日志」权限", 403)); }
        let export = p == "/audit/export";
        let mut wh: Vec<&str> = vec![]; let mut args: Vec<V> = vec![];
        if let Some(x) = q("actor") { wh.push("actor_name=?"); args.push(json!(x)); }
        if let Some(x) = q("action") { wh.push("action=?"); args.push(json!(x)); }
        if !export { if let Some(x) = q("entity") { wh.push("entity=?"); args.push(json!(x)); } }
        if let Some(x) = q("from") { wh.push("at>=?"); args.push(json!(format!("{}T00:00:00+08:00", x))); }
        if let Some(x) = q("to") { wh.push("at<=?"); args.push(json!(format!("{}T23:59:59+08:00", x))); }
        if let Some(x) = q("q") { let k = format!("%{}%", x); wh.push("(COALESCE(from_val,'') LIKE ? OR COALESCE(to_val,'') LIKE ? OR COALESCE(reason,'') LIKE ? OR actor_name LIKE ?)"); for _ in 0..4 { args.push(json!(k)); } }
        let w = if wh.is_empty() { String::new() } else { format!(" WHERE {}", wh.join(" AND ")) };
        if !export {
            let l0 = str_num(&q("limit").unwrap_or_else(|| "200".into()));
            let l1 = if l0.is_nan() || l0 == 0.0 { 200.0 } else { l0 };
            let lim = 500f64.min(20f64.max(l1));
            let rows = db.all(&format!("SELECT * FROM audit{} ORDER BY id DESC LIMIT {}", w, fstr(lim)), &args)?;
            let total = g(&db.one(&format!("SELECT COUNT(*) n FROM audit{}", w), &args)?, "n").clone();
            let actions: Vec<V> = db.all("SELECT action,COUNT(*) n FROM audit GROUP BY action ORDER BY n DESC LIMIT 40", &[])?.iter().map(|r| g(r, "action").clone()).collect();
            let actors: Vec<V> = db.all("SELECT actor_name n,COUNT(*) c FROM audit GROUP BY actor_name ORDER BY c DESC LIMIT 40", &[])?.iter().map(|r| g(r, "n").clone()).collect();
            return o(json(json!({"rows": rows, "total": total, "actions": actions, "actors": actors})));
        }
        let rows = db.all(&format!("SELECT * FROM audit{} ORDER BY id DESC LIMIT 20000", w), &args)?;
        let mut lines: Vec<String> = vec!["时间,操作人,对象,对象ID,动作,原值,新值,备注".to_string()];
        for r in &rows { lines.push(["at", "actor_name", "entity", "entity_id", "action", "from_val", "to_val", "reason"].iter().map(|k| csv_cell(g(r, k))).collect::<Vec<_>>().join(",")); }
        let br = brand_of(db)?;
        let base = format!("{}-操作日志-{}.csv", s(g(&br, "name")), day_cn(0.0));
        return o(Resp { status: 200, headers: vec![("content-type".into(), "text/csv; charset=utf-8".into()),
            ("content-disposition".into(), format!("attachment; filename=\"audit-{}.csv\"; filename*=UTF-8''{}", day_cn(0.0), enc_uri(&base)))],
            body: format!("\u{feff}{}", lines.join("\n")).into_bytes() });
    }

    /* 角色管理 */
    if p == "/roles" && m == "GET" {
        let roles = load_roles(db, cx.gl, false)?;
        let empty = Map::new();
        let rows: Vec<V> = roles.as_object().unwrap_or(&empty).values().filter(|r| st(g(r, "key")) != "admin" && st(g(r, "key")) != "owner")
            .map(|r| merge(r, json!({"nperm": perm_count(r), "locked": PERM_LOCKED.contains(&st(g(r, "key")))}))).collect();
        return o(json(json!({"rows": rows, "perm_def": PERM_DEF()})));
    }
    let rg = rmatch(r"^/roles/([a-z0-9]+)$", &p);
    if let (Some(rg), true) = (&rg, m == "GET") {
        let roles = load_roles(db, cx.gl, false)?;
        let r = g(&roles, &rg[1]);
        if !truthy(r) { return o(bad("角色不存在", 404)); }
        return o(json(json!({"role": r, "perms": g(r, "perms"), "perm_def": PERM_DEF()})));
    }
    if p == "/roles" && m == "POST" {
        if !can(&me, "role.manage") { return o(bad("当前角色没有「角色管理」权限", 403)); }
        let b = cx.body();
        let name = s0(g(&b, "name")).trim().to_string();
        if name.is_empty() { return o(bad400("角色名称必填")); }
        if jlen(&name) > 8 { return o(bad400("角色名称最多 8 个字")); }
        let mut roles = load_roles(db, cx.gl, true)?;
        let empty = Map::new();
        if roles.as_object().unwrap_or(&empty).values().any(|r| g(r, "name").as_str() == Some(name.as_str())) { return o(bad400("同名角色已存在")); }
        let mut key: String = s0(g(&b, "key")).to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect();
        if key.is_empty() { key = format!("r{}", base36(now_ms())); }
        if truthy(g(&roles, &key)) { use rand::Rng; key = format!("{}{}", key, rand::thread_rng().gen_range(10..100)); }
        if BUILTIN_ROLES.contains(&key.as_str()) { key = format!("r{}", key); }
        let from_k = s(g(&b, "from"));
        let base = if truthy(g(&b, "from")) && truthy(g(&roles, &from_k)) { g(g(&roles, &from_k), "perms").clone() } else { g(DEFAULT_PERMS(), "sales").clone() };
        let next = norm_perms(&perms_src(g(&b, "perms")), &base);
        let mut next = next;
        if !is_sys_admin(&me) { set(&mut next, crate::core::PERM_ADMIN_SAME, json!(0)); }   // 只有管理员能开这个开关；别人照着总经理复制角色时不带过去
        for k in PERM_KEYS.iter() {
            if truthy(g(&next, k)) && !can(&me, k) { return o(bad(&format!("不能授予自己没有的权限：{}", perm_label(k)), 403)); }
        }
        let tpl = s0(g(&b, "template")); let wfr = s0(g(&b, "workflow_role"));
        let mut role = json!({"key": key, "name": name, "builtin": 0, "perms": next});
        if ROLE_TEMPLATES.contains(&tpl.as_str()) { set(&mut role, "template", json!(tpl)); }
        if STAGE_ROLE_KEYS.contains(&wfr.as_str()) { set(&mut role, "workflow_role", json!(wfr)); }
        set(&mut roles, &key, role);
        save_roles(db, cx.gl, &roles)?;
        audit_s(db, &me, "role", &json!(0), "create", "", &name, "")?;
        return o(json(json!({"ok": true, "key": key})));
    }
    if let (Some(rm), true) = (&rg, m == "PATCH" || m == "DELETE") {
        if !can(&me, "role.manage") { return o(bad("当前角色没有「角色管理」权限", 403)); }
        let key = rm[1].clone();
        let mut roles = load_roles(db, cx.gl, true)?;
        if !truthy(g(&roles, &key)) { return o(bad("角色不存在", 404)); }
        if PERM_LOCKED.contains(&key.as_str()) { return o(bad("管理员固定全部权限，不能改", 403)); }
        if m == "PATCH" {
            let b = cx.body();
            let mut role = g(&roles, &key).clone();
            if !g(&b, "name").is_null() {
                let name = s(g(&b, "name")).trim().to_string();
                if name.is_empty() { return o(bad400("角色名称不能为空")); }
                if jlen(&name) > 8 { return o(bad400("角色名称最多 8 个字")); }
                let empty = Map::new();
                if roles.as_object().unwrap_or(&empty).values().any(|r| st(g(r, "key")) != key && g(r, "name").as_str() == Some(name.as_str())) { return o(bad400("同名角色已存在")); }
                set(&mut role, "name", json!(name));
            }
            if !truthy(g(&role, "builtin")) {
                if has(&b, "template") { let t = s0(g(&b, "template")); set(&mut role, "template", if ROLE_TEMPLATES.contains(&t.as_str()) { json!(t) } else { V::Null }); }
                if has(&b, "workflow_role") { let w = s0(g(&b, "workflow_role")); set(&mut role, "workflow_role", if STAGE_ROLE_KEYS.contains(&w.as_str()) { json!(w) } else { V::Null }); }
            }
            if truthy(g(&b, "perms")) {
                let next = norm_perms(&perms_src(g(&b, "perms")), g(&role, "perms"));
                if truthy(g(&next, crate::core::PERM_ADMIN_SAME)) != truthy(g(g(&role, "perms"), crate::core::PERM_ADMIN_SAME)) && !is_sys_admin(&me) { return o(bad("「管理员同等权限」只能由管理员开关", 403)); }
                for k in PERM_KEYS.iter() {
                    if truthy(g(&next, k)) && !truthy(g(g(&role, "perms"), k)) && !can(&me, k) { return o(bad(&format!("不能授予自己没有的权限：{}", perm_label(k)), 403)); }
                }
                set(&mut role, "perms", next);
            }
            set(&mut roles, &key, role.clone());
            save_roles(db, cx.gl, &roles)?;
            audit(db, &me, "role", &json!(0), "edit", &es(), g(&role, "name"), &es())?;
            return o(json(json!({"ok": true, "role": role})));
        }
        if BUILTIN_ROLES.contains(&key.as_str()) { return o(bad("内置角色不能删除，可以改它的权限", 403)); }
        let used = db.one("SELECT COUNT(*) n FROM users WHERE role=? OR (role='manager' AND username LIKE ?) OR id IN (SELECT user_id FROM user_roles WHERE role_key=?)", &p![key, format!("{}{}|%", CUSTOM_PREFIX, key), key])?;
        if truthy(g(&used, "n")) { return o(bad(&format!("还有 {} 个账号在用这个角色，请先改掉他们的角色", s(g(&used, "n"))), 400)); }
        let nm = g(g(&roles, &key), "name").clone();
        if let V::Object(mo) = &mut roles { mo.shift_remove(&key); }
        save_roles(db, cx.gl, &roles)?;
        audit(db, &me, "role", &json!(0), "delete", &nm, &es(), &json!("删除角色"))?;
        return o(json(json!({"ok": true})));
    }

    /* 用户管理 */
    if p == "/users" && m == "GET" {
        let rows = db.all("SELECT u.id,u.username,u.name,u.role,u.active,u.must_change,u.last_login,u.created_at,
      (SELECT COUNT(*) FROM customers c WHERE c.owner_id=u.id AND c.deleted_at IS NULL) cust_n, (u.role IN ('admin','chairman') OR EXISTS(SELECT 1 FROM user_roles r9 WHERE r9.user_id=u.id AND r9.role_key IN ('admin','chairman'))) is_admin
      FROM users u WHERE u.username<>'admin' AND u.pass_hash IS NOT NULL AND u.deleted_at IS NULL ORDER BY u.id", &[])?;
        let full = can(&me, "user.manage");
        let out: Vec<V> = rows.iter().map(|r| {
            let a = parse_alias(g(r, "username"));
            let k = role_of(r);
            if !full { return json!({"id": g(r, "id"), "name": g(r, "name"), "role": k, "active": g(r, "active"), "is_admin": g(r, "is_admin")}); }
            merge(r, json!({"username": a.as_ref().map(|x| json!(x.1)).unwrap_or(g(r, "username").clone()), "db_username": g(r, "username"), "role": k, "role_key": k, "alias": a.is_some()}))
        }).collect();
        return o(json(json!({"rows": out})));
    }
    if p == "/users" && m == "POST" {
        if !can(&me, "user.manage") { return o(bad("当前角色没有「人员管理」权限", 403)); }
        let b = cx.body();
        if !truthy(g(&b, "username")) || !truthy(g(&b, "name")) || !truthy(g(&b, "password")) { return o(bad400("用户名/姓名/密码必填")); }
        if !rtest(r"(?i)^[a-z0-9_.-]{3,20}$", s(g(&b, "username")).trim()) { return o(bad400("账号 3-20 位字母/数字")); }
        let role_v = or(g(&b, "role"), json!("sales"));
        let role_k = s(&role_v);
        let roles = load_roles(db, cx.gl, false)?;
        if !truthy(g(&roles, &role_k)) { return o(bad400("角色不合法")); }
        if jlen(&s(g(&b, "password"))) < 6 { return o(bad400("密码至少 6 位")); }
        if role_v.as_str() == Some("admin") { return o(bad("管理员账号只能由运维创建", 403)); }
        if rank_of_v(&role_v) >= me_rank(&me) && !(is_sys_admin(&me) && role_k == "chairman") { return o(bad("不能创建权限不低于自己的账号", 403)); }
        let db_name = s(g(&b, "username")).trim().to_string();
        let salt = new_salt();
        if truthy(&db.one("SELECT 1 FROM users WHERE username=?", &p![db_name])?) { return o(bad400("该登录账号已存在")); }
        let uname = s(g(&b, "name")).trim().to_string();
        let new_id = match db.run("INSERT INTO users(username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,1,1,?)",
            &p![db_name, uname, role_v, hash_pw(&s(g(&b, "password")), &salt), salt, now_cn()]) {
            Ok(r) => rid(&r),
            Err(e) => { if rtest("(?i)UNIQUE|constraint", &e) { return o(bad400("该登录账号已存在")); } return Err(e); }
        };
        audit_s(db, &me, "user", &new_id, "create", "", &db_name, "")?;
        let _ = (|| -> R<()> {
            let mx = db.one("SELECT COALESCE(MAX(CAST(substr(employee_no,2) AS INTEGER)),0) m FROM employees WHERE employee_no LIKE 'E%'", &[])?;
            let mut nn = n0(g(&mx, "m")) + 1.0;
            let mut emp_no = format!("E{}", pad_start(&fstr(nn), 4, '0'));
            while truthy(&db.one("SELECT 1 x FROM employees WHERE employee_no=?", &p![emp_no])?) { nn += 1.0; emp_no = format!("E{}", pad_start(&fstr(nn), 4, '0')); }
            let pos = or(g(g(&roles, &role_k), "name"), role_v.clone());
            db.run("INSERT OR IGNORE INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                &p![emp_no, uname, new_id, pos, "active", now_cn(), now_cn()])?;
            Ok(())
        })();
        let _ = db.run("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)", &p![new_id, role_v]);
        return o(json(json!({"ok": true, "id": new_id})));
    }
    if let (Some(upw), true) = (rmatch(r"^/users/(\d+)/password$", &p), m == "POST") {
        if !can(&me, "user.manage") { return o(bad("当前角色没有「人员管理」权限", 403)); }
        let id = cap_n(&upw, 1);
        let u = db.one("SELECT id,username,name,role,active FROM users WHERE id=?", &p![id])?;
        if !truthy(&u) { return o(bad("账号不存在", 404)); }
        if eq(&id, g(&me, "id")) { return o(bad400("请用「改我的密码」修改自己的密码")); }
        if g(&u, "username").as_str() == Some("admin") { return o(bad("管理员账号只能在数据库里维护", 403)); }
        if !(user_rank(db, &id, g(&u, "role")) < me_rank(&me)) && !(is_sys_admin(&me) && role_of(&u) == "chairman") { return o(bad("不能重置权限不低于自己的账号密码", 403)); }
        let b = cx.body();
        let npw = s0(g(&b, "password"));
        if jlen(&npw) < 6 { return o(bad400("密码至少 6 位")); }
        let salt = new_salt();
        db.run("UPDATE users SET salt=?,pass_hash=?,must_change=0 WHERE id=?", &p![salt, hash_pw(&npw, &salt), id])?;
        db.run("DELETE FROM sessions WHERE user_id=?", &p![id])?;
        audit(db, &me, "user", &id, "reset_pw", g(&u, "name"), &es(), &json!("重置密码"))?;
        return o(json(json!({"ok": true})));
    }
    if let (Some(um), true) = (rmatch(r"^/users/(\d+)$", &p), m == "PATCH" || m == "DELETE") {
        let id = cap_n(&um, 1);
        let u = db.one("SELECT id,username,name,role,active FROM users WHERE id=?", &p![id])?;
        if !truthy(&u) { return o(bad("账号不存在", 404)); }
        if eq(&id, g(&me, "id")) { return o(bad400("不能改自己，请用「改我的密码」")); }
        if g(&u, "username").as_str() == Some("admin") { return o(bad("管理员账号只能在数据库里维护", 403)); }
        if !(user_rank(db, &id, g(&u, "role")) < me_rank(&me)) && !(is_sys_admin(&me) && role_of(&u) == "chairman") { return o(bad("不能修改权限不低于自己的账号", 403)); }
        if m == "PATCH" {
            if !can(&me, "user.manage") { return o(bad("无权修改该账号", 403)); }
            let b = cx.body();
            let mut moved = json!(0);
            if !g(&b, "owner_id").is_null() && n(g(&b, "owner_id")) != n(&id) {
                let rcv = n0(g(&b, "owner_id"));
                if rcv != 0.0 {
                    let to = db.one("SELECT id,name FROM users WHERE id=? AND active=1", &p![num(rcv)])?;
                    if !truthy(&to) || !is_active_employee(db, &num(rcv))? { return o(bad400("接收人不存在或已停用（须为在职员工）")); }
                    if is_admin_account(db, &num(rcv))? { return o(bad400(NO_ADMIN_OWNER)); }
                    // v2.18：交接走完整范围（客户 + 方案/深化/精尺负责人 + 设计任务 + 售后责任/协同/后续 + 待确认交接 + 工厂订单）
                    let sc = crate::transfers::build_transfer_scope(db, &id)?;
                    let applied = crate::transfers::apply_scope(db, &sc, &id, &num(rcv), &now_cn())?;
                    moved = g(&applied, "customers").clone();
                    let total_changes: i64 = applied.as_object().map(|mo| mo.values().map(|v| n0(v) as i64).sum()).unwrap_or(0);
                    if total_changes > 0 {
                        audit_s(db, &me, "customer", &json!(0), "assign", &s(g(&u, "name")), &s(g(&to, "name")), &format!("交接 {} 户（共 {} 项）", s(&moved), total_changes))?;
                        handover_notify(db, &me, &u, &to, &moved);
                    }
                }
            }
            let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
            let mut new_roles: Option<Vec<String>> = None;
            let name_ok = !g(&b, "name").is_null() && !s(g(&b, "name")).trim().is_empty();
            if name_ok { sets.push("name=?".into()); args.push(json!(s(g(&b, "name")).trim())); }
            let active_set = !g(&b, "active").is_null();
            let b_active = n(g(&b, "active"));
            if let V::Array(br) = g(&b, "roles") {
                let roles = load_roles(db, cx.gl, false)?;
                let mut keys: Vec<String> = vec![];
                for x in br { let k = if x.is_null() { "null".to_string() } else { s(x) }; if truthy(g(&roles, &k)) && !keys.contains(&k) { keys.push(k); } }
                for k in &keys {
                    if k == "admin" && !is_sys_admin(&me) { return o(bad("管理员只能由运维授予", 403)); }
                    if !is_sys_admin(&me) && rank_of(k) >= me_rank(&me) { return o(bad("不能授予权限不低于自己的角色", 403)); }
                }
                if keys.iter().any(|k| k == "admin") && owned_customers(db, &id)? > 0.0 { return o(bad400("这个人名下还有客户，管理员名下不能有客户：先把客户交接出去，再设成管理员")); }
                new_roles = Some(keys);
            } else if truthy(g(&b, "role")) && g(&b, "role").as_str() != Some(role_of(&u).as_str()) {
                let roles = load_roles(db, cx.gl, false)?;
                let rk = s(g(&b, "role"));
                if !truthy(g(&roles, &rk)) { return o(bad400("角色不合法")); }
                if rk == "admin" && g(&b, "role").is_string() { return o(bad("管理员只能由运维授予", 403)); }
                if rank_of_v(g(&b, "role")) >= me_rank(&me) && !(is_sys_admin(&me) && s(g(&b, "role")) == "chairman") { return o(bad("不能把账号改成权限不低于自己的角色", 403)); }
                sets.push("role=?".into()); args.push(g(&b, "role").clone());
                new_roles = Some(vec![rk]);
                if let Some((_, login)) = parse_alias(g(&u, "username")) { sets.push("username=?".into()); args.push(json!(login)); }
            }
            let active_changed = active_set && b_active != n(g(&u, "active"));
            if active_changed {
                if !can(&me, "user.manage") { return o(bad("当前角色没有「人员管理」权限", 403)); }
                sets.push("active=?".into()); args.push(json!(if b_active != 0.0 && !b_active.is_nan() { 1 } else { 0 }));
            }
            if truthy(g(&b, "password")) {
                if jlen(&s(g(&b, "password"))) < 6 { return o(bad400("密码至少 6 位")); }
                let salt = new_salt();
                sets.push("salt=?".into()); sets.push("pass_hash=?".into()); sets.push("must_change=0".into());
                args.push(json!(salt)); args.push(json!(hash_pw(&s(g(&b, "password")), &salt)));
            }
            if sets.is_empty() && !truthy(&moved) && new_roles.is_none() { return o(bad400("没有要修改的内容")); }
            let n_sets = sets.len();
            let b_on = b_active != 0.0 && !b_active.is_nan();
            if n_sets > 0 {
                args.push(id.clone());
                db.run(&format!("UPDATE users SET {} WHERE id=?", sets.join(",")), &args)?;
                if active_set && !b_on { db.run("DELETE FROM sessions WHERE user_id=?", &p![id])?; }
                if truthy(g(&b, "password")) { db.run("DELETE FROM sessions WHERE user_id=?", &p![id])?; }
            }
            if let Some(nr) = &new_roles {
                db.run("DELETE FROM user_roles WHERE user_id=?", &p![id])?;
                for k in nr { db.run("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?,?)", &p![id, k])?; }
                if g(&b, "roles").is_array() { db.run("UPDATE users SET role=? WHERE id=?", &p![nr.first().cloned().unwrap_or_default(), id])?; }
            }
            let _ = (|| -> R<()> {
                if name_ok { db.run("UPDATE employees SET name=?, updated_at=? WHERE user_id=?", &p![s(g(&b, "name")).trim(), now_cn(), id])?; }
                if active_changed { db.run("UPDATE employees SET status=?, updated_at=? WHERE user_id=? AND status<>'resigned'", &p![if b_on { "active" } else { "leave" }, now_cn(), id])?; }
                Ok(())
            })();
            if truthy(&moved) { audit(db, &me, "user", &id, "handover", g(&u, "name"), &json!(format!("转出 {} 户", s(&moved))), &json!("账号交接"))?; }
            if n_sets > 0 {
                let parts: Vec<String> = [g(&b, "name").clone(), g(&b, "role").clone(), json!(if !active_set { "" } else if b_on { "启用" } else { "停用" }), json!(if truthy(g(&b, "password")) { "重置密码" } else { "" })]
                    .iter().filter(|x| truthy(x)).map(s).collect();
                audit(db, &me, "user", &id, "edit", &json!(format!("{}/{}", s(g(&u, "role")), s(g(&u, "name")))), &json!(parts.join("/")), &es())?;
            }
            return o(json(json!({"ok": true, "moved": moved})));
        }
        if !can(&me, "user.manage") { return o(bad("当前角色没有「人员管理」权限", 403)); }
        let b = cx.body();
        let rcv = n0(&if truthy(&b) { or(g(&b, "owner_id"), json!(0)) } else { json!(0) });
        let mut to = json!({"id": g(&me, "id"), "name": g(&me, "name")});
        if rcv != 0.0 && rcv != n(&id) {
            let r2 = db.one("SELECT id,name FROM users WHERE id=? AND active=1", &p![num(rcv)])?;
            if !truthy(&r2) || !is_active_employee(db, &num(rcv))? { return o(bad400("接收人不存在或已停用（须为在职员工）")); }
            to = r2;
        }
        let cnt0 = g(&db.one("SELECT COUNT(*) n FROM customers WHERE owner_id=? AND deleted_at IS NULL", &p![id])?, "n").clone();
        // v2.12: 他名下的客户不能落到管理员头上。没选接收人时以前是记到操作人名下，操作人是管理员就得先选一位
        if n(&cnt0) > 0.0 && is_admin_account(db, g(&to, "id"))? { return o(bad400(&format!("这个人名下还有 {} 位客户，管理员名下不能有客户：请先选一位接收人", s(&cnt0)))); }
        // v2.18：离职归档执行完整交接（客户 + 方案/深化/精尺 + 设计任务 + 售后责任/协同/后续 + 待确认交接 + 工厂订单）
        let sc = crate::transfers::build_transfer_scope(db, &id)?;
        let applied = crate::transfers::apply_scope(db, &sc, &id, g(&to, "id"), &now_cn())?;
        let cnt = g(&applied, "customers").clone();
        let total_changes: i64 = applied.as_object().map(|mo| mo.values().map(|v| n0(v) as i64).sum()).unwrap_or(0);
        db.run("UPDATE users SET active=0, deleted_at=? WHERE id=?", &p![now_cn(), id])?;
        db.run("DELETE FROM sessions WHERE user_id=?", &p![id])?;
        let _ = db.run("UPDATE employees SET status='resigned', leave_date=COALESCE(leave_date,?), updated_at=? WHERE user_id=?", &p![now_cn()[..10].to_string(), now_cn(), id]);
        audit(db, &me, "user", &id, "archive", &json!(format!("{}/{}", s(g(&u, "username")), s(g(&u, "name")))),
            &json!(if total_changes > 0 { format!("名下 {} 户转给 {}（共 {} 项）", s(&cnt), s(g(&to, "name")), total_changes) } else { String::new() }), &json!("离职归档（保留账号与历史）"))?;
        handover_notify(db, &me, &u, &to, &cnt);
        return o(json(json!({"ok": true, "moved": cnt, "applied": applied, "to": g(&to, "name")})));
    }
    let _ = sv;
    Ok(None)
}
/// Number(b[k]) with missing key -> NaN
fn nkf(b: &V, k: &str) -> f64 { nk(b, k) }
/// number -> bind value (NaN -> NULL)
fn fv_id(f: f64) -> V { if f.is_nan() { V::Null } else { num(f) } }

/// 提醒补丁二: when an account's customers are handed over in one go, the person who receives them is told
/// how many arrived and from whom. Nothing is sent when no customer moved or when he did the handover to himself.
fn handover_notify(db: &Db, me: &V, from: &V, to: &V, moved: &V) {
    if !(n0(moved) > 0.0) || eq(g(to, "id"), g(me, "id")) { return; }
    crate::messaging::notify(db, &json!({"to_id": g(to, "id"), "kind": "cust_handover",
        "title": format!("{} 名下 {} 位客户转给你了", s(g(from, "name")), s(moved)), "body": format!("{} 做的交接", s(g(me, "name"))), "next_step": "去看看",
        "event_key": format!("cust_handover:{}:{}:{}", s(g(from, "id")), s(g(to, "id")), now_cn())}));
}
