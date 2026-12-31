//! Port of the shared part of src/index.js: constants, permission model, roles, auth, audit,
//! scope, masking, customer loading, stage logs, pool job, backups.
#![allow(dead_code, non_snake_case)]
use crate::p;
use crate::rt::*;
use once_cell::sync::Lazy;

pub const STAGES: [&str; 9] = ["新增客户", "意向客户", "方案报价", "定金客户", "方案深化", "成交客户", "深化下单", "落地交付安装", "已结案"];
pub fn rank_of_stage(st: &str) -> Option<i64> { STAGES.iter().position(|x| *x == st).map(|i| i as i64 + 1) }
pub const POOLS: [&str; 5] = ["正常", "待跟进", "蓄水池", "储备池", "无效"];
pub const CHANNELS: [&str; 7] = ["验房渠道", "小区渠道", "设计师渠道", "异业渠道", "自然客流", "线上渠道", "老带新"];
pub const BRAND_COLORS: [&str; 5] = ["blue", "green", "purple", "red", "black"];
pub const TRASH_DAYS: f64 = 30.0;
pub const CUSTOM_PREFIX: &str = "r:";

static CONSTS: Lazy<V> = Lazy::new(|| serde_json::from_str(include_str!("consts.json")).expect("consts.json"));
pub fn PERM_DEF() -> &'static V { g(&CONSTS, "PERM_DEF") }
pub fn DEFAULT_PERMS() -> &'static V { g(&CONSTS, "DEFAULT_PERMS") }
pub fn ROLE_PRESETS() -> &'static V { g(&CONSTS, "ROLE_PRESETS") }
pub fn DEFAULT_WORKFLOW() -> &'static V { g(&CONSTS, "DEFAULT_WORKFLOW") }
pub static PERM_KEYS: Lazy<Vec<String>> = Lazy::new(|| arr(PERM_DEF()).iter().map(|x| st(g(x, "k")).to_string()).collect());
pub fn all_perms() -> V { let mut o = Map::new(); for k in PERM_KEYS.iter() { o.insert(k.clone(), json!(1)); } V::Object(o) }
pub const PERM_LOCKED: [&str; 2] = ["owner", "admin"];
pub const ADMINS: [&str; 2] = ["owner", "admin"];
pub const BUILTIN_ROLES: [&str; 4] = ["owner", "manager", "sales", "admin"];
pub fn role_name(k: &str) -> &'static str { match k { "owner" => "管理员", "manager" => "店长", "sales" => "销售", "admin" => "管理员", _ => "" } }
pub fn role_rank(k: &str) -> i64 { match k { "sales" => 1, "manager" => 2, "owner" => 3, "admin" => 4, _ => 0 } }
pub const ROLE_TEMPLATES: [&str; 8] = ["sales", "scheme", "detail", "hw", "butler", "finance", "manager", "hr"];
pub const STAGE_ROLE_KEYS: [&str; 6] = ["sales", "scheme", "detail", "hw", "butler", "owner"];
/// rankOf(roles, key)
pub fn rank_of(key: &str) -> i64 { if BUILTIN_ROLES.contains(&key) { role_rank(key) } else { 2 } }
/// rankOf for a value (target?.role may be null/undefined -> not builtin -> 2)
pub fn rank_of_v(key: &V) -> i64 { match key { V::String(k) => rank_of(k), _ => 2 } }

/* ---------- time helpers used across modules ---------- */
/// rangeOf(k) -> {from,to,label} or null
pub fn range_of(k: Option<&str>) -> V {
    let t = day_cn(0.0);
    let d = chrono::NaiveDate::parse_from_str(&t, "%Y-%m-%d").unwrap();
    use chrono::Datelike;
    let y = d.year(); let m0 = d.month0() as i32; // 0-based month
    // Date.UTC(y, m, day) with overflow handling
    let ymd = |yy: i32, mm: i32, dd: i32| -> String {
        let total = yy * 12 + mm;
        let (ny, nm) = (total.div_euclid(12), total.rem_euclid(12));
        let first = chrono::NaiveDate::from_ymd_opt(ny, nm as u32 + 1, 1).unwrap();
        (first + chrono::Duration::days((dd - 1) as i64)).format("%Y-%m-%d").to_string()
    };
    match k.unwrap_or("") {
        "7d" => json!({"from": day_cn(6.0), "to": t, "label": "近 7 天"}),
        "30d" => json!({"from": day_cn(29.0), "to": t, "label": "近 30 天"}),
        "90d" => json!({"from": day_cn(89.0), "to": t, "label": "近 90 天"}),
        "this_month" => json!({"from": ymd(y, m0, 1), "to": t, "label": "本月"}),
        "last_month" => json!({"from": ymd(y, m0 - 1, 1), "to": ymd(y, m0, 0), "label": "上月"}),
        "this_quarter" => { let q = (m0 / 3) * 3; json!({"from": ymd(y, q, 1), "to": t, "label": "本季度"}) }
        "this_year" => json!({"from": format!("{}-01-01", y), "to": t, "label": "今年"}),
        _ => V::Null,
    }
}
fn day_ms(x: &str) -> Option<i64> { chrono::NaiveDate::parse_from_str(x, "%Y-%m-%d").ok().map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis()) }
/// prevRange(from,to) -> Some((from,to))
pub fn prev_range(from: &str, to: &str) -> Option<(String, String)> {
    if from.is_empty() || to.is_empty() { return None; }
    let a = day_ms(from)?; let b = day_ms(to)?;
    let nn = jround((b - a) as f64 / 86400e3) as i64 + 1;
    let pb = a - 86400_000; let pa = a - nn * 86400_000;
    Some((iso(pa)[..10].to_string(), iso(pb)[..10].to_string()))
}
/// yoyRange(from,to)
pub fn yoy_range(from: &str, to: &str) -> Option<(String, String)> {
    if from.is_empty() || to.is_empty() { return None; }
    let sft = |d: &str| -> String {
        let pp: Vec<&str> = d.split('-').collect();
        format!("{}-{}-{}", fstr(str_num(pp.get(0).copied().unwrap_or("")) - 1.0), pp.get(1).copied().unwrap_or("undefined"), pp.get(2).copied().unwrap_or("undefined"))
    };
    Some((sft(from), sft(to)))
}
/// trashCut(days)
pub fn trash_cut(days: f64) -> String { let nw = now_cn(); format!("{}{}", day_cn(days), &nw[10..]) }
/// nowCN().replace(/^(\d{4}-\d{2}-\d{2})/, dayCN(d))
pub fn now_with_day(d: f64) -> String { trash_cut(d) }

/* ---------- settings / brand / channels ---------- */
pub fn get_setting(db: &Db, k: &str, d: V) -> R<V> {
    let r = db.one("SELECT v FROM settings WHERE k=?", &p![k])?;
    Ok(if !r.is_null() && !g(&r, "v").is_null() { g(&r, "v").clone() } else { d })
}
pub fn load_channels(db: &Db) -> R<Vec<String>> {
    let raw = get_setting(db, "channels", json!("[]"))?;
    if let Ok(a) = jparse(&s(&raw)) {
        if let V::Array(a) = a { if !a.is_empty() { return Ok(a.iter().map(|x| s(x).trim().to_string()).filter(|x| !x.is_empty()).collect()); } }
    }
    Ok(CHANNELS.iter().map(|x| x.to_string()).collect())
}
pub fn brand_of(db: &Db) -> R<V> {
    let rows = db.all("SELECT k,v FROM settings WHERE k IN ('brand_name','brand_sub','login_sub','brand_color','brand_logo')", &[])?;
    let mut m = json!({});
    for r in &rows { set(&mut m, &s(g(r, "k")), g(r, "v").clone()); }
    let color = st(g(&m, "brand_color"));
    Ok(json!({
        "name": or(g(&m, "brand_name"), json!("keflow")),
        "sub": or(g(&m, "brand_sub"), json!("客户全流程")),
        "login_sub": or(g(&m, "login_sub"), json!("客户全流程管理 · 从进店到交付，一户一档")),
        "color": if BRAND_COLORS.contains(&color) { color } else { "blue" },
        "logo": or(g(&m, "brand_logo"), json!("")),
    }))
}

/* ---------- purge ---------- */
fn del_in(db: &Db, table: &str, col: &str, ids: &[V]) -> R<()> {
    if ids.is_empty() { return Ok(()); }
    db.run(&format!("DELETE FROM {} WHERE {} IN ({})", table, col, qmarks(ids.len())), ids)?;
    Ok(())
}
fn del_cust_or_proj(db: &Db, table: &str, id: &V, pids: &[V]) -> R<()> {
    if pids.is_empty() {
        db.run(&format!("DELETE FROM {} WHERE customer_id=?", table), &p![id])?;
    } else {
        let mut a = vec![id.clone()]; a.extend_from_slice(pids);
        db.run(&format!("DELETE FROM {} WHERE customer_id=? OR project_id IN ({})", table, qmarks(pids.len())), &a)?;
    }
    Ok(())
}
fn ids_of(db: &Db, sql: &str, args: &[V]) -> Vec<V> {
    db.all(sql, args).unwrap_or_default().iter().map(|r| g(r, "id").clone()).collect()
}
/// 彻底删除客户：按 migrations 里所有挂客户 / 项目的业务表逐层级联清理（项目 → 问题单 / 工厂订单 / 设计任务 / 报价单 → 它们的下级表 → 客户自身）
pub fn purge_customer_ids(db: &Db, ids: &[V]) -> R<usize> {
    for id in ids {
        let pids = ids_of(db, "SELECT id FROM projects WHERE customer_id=?", &p![id]);
        let iids = if pids.is_empty() {
            ids_of(db, "SELECT id FROM issues WHERE customer_id=?", &p![id])
        } else {
            let mut a = vec![id.clone()]; a.extend_from_slice(&pids);
            ids_of(db, &format!("SELECT id FROM issues WHERE customer_id=? OR project_id IN ({})", qmarks(pids.len())), &a)
        };
        let foids = if pids.is_empty() {
            ids_of(db, "SELECT id FROM factory_orders WHERE customer_id=?", &p![id])
        } else {
            let mut a = vec![id.clone()]; a.extend_from_slice(&pids);
            ids_of(db, &format!("SELECT id FROM factory_orders WHERE customer_id=? OR project_id IN ({})", qmarks(pids.len())), &a)
        };
        let dtids = if pids.is_empty() {
            ids_of(db, "SELECT id FROM design_tasks WHERE customer_id=?", &p![id])
        } else {
            let mut a = vec![id.clone()]; a.extend_from_slice(&pids);
            ids_of(db, &format!("SELECT id FROM design_tasks WHERE customer_id=? OR project_id IN ({})", qmarks(pids.len())), &a)
        };
        let dhids = if pids.is_empty() {
            ids_of(db, "SELECT id FROM design_handoffs WHERE customer_id=?", &p![id])
        } else {
            let mut a = vec![id.clone()]; a.extend_from_slice(&pids);
            ids_of(db, &format!("SELECT id FROM design_handoffs WHERE customer_id=? OR project_id IN ({})", qmarks(pids.len())), &a)
        };
        let qsids = if pids.is_empty() {
            ids_of(db, "SELECT id FROM quote_sheets WHERE customer_id=?", &p![id])
        } else {
            let mut a = vec![id.clone()]; a.extend_from_slice(&pids);
            ids_of(db, &format!("SELECT id FROM quote_sheets WHERE customer_id=? OR project_id IN ({})", qmarks(pids.len())), &a)
        };
        let mut tids = if pids.is_empty() {
            ids_of(db, "SELECT id FROM tasks WHERE customer_id=?", &p![id])
        } else {
            let mut a = vec![id.clone()]; a.extend_from_slice(&pids);
            ids_of(db, &format!("SELECT id FROM tasks WHERE customer_id=? OR project_id IN ({})", qmarks(pids.len())), &a)
        };
        if !foids.is_empty() {
            let extra = ids_of(db, &format!("SELECT id FROM tasks WHERE factory_order_id IN ({})", qmarks(foids.len())), &foids);
            for x in extra { if !tids.iter().any(|y| eq(y, &x)) { tids.push(x); } }
        }
        // 上传文件：把这位客户 / 项目 / 问题单 / 订单 / 交接卡引用到的所有 photo key 收集起来一起清掉
        let mut pkeys: Vec<V> = vec![];
        let mut addk = |sql: &str, a: &[V]| { for r in db.all(sql, a).unwrap_or_default() { let k = g(&r, "k").clone(); if truthy(&k) && !pkeys.iter().any(|x| eq(x, &k)) { pkeys.push(k); } } };
        addk("SELECT photo_key k FROM deliveries WHERE customer_id=? AND photo_key IS NOT NULL", &p![id]);
        addk("SELECT proof_key k FROM payments WHERE customer_id=? AND proof_key IS NOT NULL", &p![id]);
        addk("SELECT file_key k FROM quote_versions WHERE customer_id=? AND file_key IS NOT NULL", &p![id]);
        addk("SELECT dv_accept_photo k FROM customers WHERE id=? AND dv_accept_photo IS NOT NULL", &p![id]);
        if !pids.is_empty() { addk(&format!("SELECT drawing_key k FROM projects WHERE id IN ({}) AND drawing_key IS NOT NULL", qmarks(pids.len())), &pids); }
        if !pids.is_empty() { addk(&format!("SELECT photo_key k FROM acceptances WHERE project_id IN ({}) AND photo_key IS NOT NULL", qmarks(pids.len())), &pids); }
        if !dtids.is_empty() { addk(&format!("SELECT file_key k FROM design_versions WHERE task_id IN ({}) AND file_key IS NOT NULL", qmarks(dtids.len())), &dtids); }
        addk("SELECT key k FROM attachments WHERE entity='customer' AND entity_id=? AND key IS NOT NULL", &p![id]);
        if !pids.is_empty() { addk(&format!("SELECT key k FROM attachments WHERE entity='project' AND entity_id IN ({}) AND key IS NOT NULL", qmarks(pids.len())), &pids); }
        if !iids.is_empty() { addk(&format!("SELECT key k FROM attachments WHERE entity='issue' AND entity_id IN ({}) AND key IS NOT NULL", qmarks(iids.len())), &iids); }
        if !foids.is_empty() { addk(&format!("SELECT key k FROM attachments WHERE entity='factory_order' AND entity_id IN ({}) AND key IS NOT NULL", qmarks(foids.len())), &foids); }
        if !dhids.is_empty() { addk(&format!("SELECT key k FROM attachments WHERE entity='design_handoff' AND entity_id IN ({}) AND key IS NOT NULL", qmarks(dhids.len())), &dhids); }

        // 1) 最下级（挂在任务 / 订单 / 问题单 / 报价单下的）
        del_in(db, "task_logs", "task_id", &tids)?;
        if !iids.is_empty() { del_in(db, "issue_logs", "issue_id", &iids)?; }
        del_in(db, "design_versions", "task_id", &dtids)?;
        del_in(db, "quote_sheet_items", "sheet_id", &qsids)?;
        if !foids.is_empty() { del_in(db, "arrivals", "order_id", &foids)?; }
        if !pids.is_empty() {
            let sq = format!("DELETE FROM arrivals WHERE project_id IN ({})", qmarks(pids.len()));
            db.run(&sq, &pids)?;
        }
        {
            let mut conds: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
            if !pids.is_empty() { conds.push(format!("project_id IN ({})", qmarks(pids.len()))); args.extend_from_slice(&pids); }
            if !foids.is_empty() { conds.push(format!("order_id IN ({})", qmarks(foids.len()))); args.extend_from_slice(&foids); }
            if !iids.is_empty() { conds.push(format!("issue_id IN ({})", qmarks(iids.len()))); args.extend_from_slice(&iids); }
            if !conds.is_empty() { db.run(&format!("DELETE FROM parts WHERE {}", conds.join(" OR ")), &args)?; }
        }
        {
            let mut conds: Vec<String> = vec!["entity='customer' AND entity_id=?".to_string()]; let mut args: Vec<V> = vec![id.clone()];
            if !pids.is_empty() { conds.push(format!("entity='project' AND entity_id IN ({})", qmarks(pids.len()))); args.extend_from_slice(&pids); }
            if !iids.is_empty() { conds.push(format!("entity='issue' AND entity_id IN ({})", qmarks(iids.len()))); args.extend_from_slice(&iids); }
            if !foids.is_empty() { conds.push(format!("entity='factory_order' AND entity_id IN ({})", qmarks(foids.len()))); args.extend_from_slice(&foids); }
            if !dhids.is_empty() { conds.push(format!("entity='design_handoff' AND entity_id IN ({})", qmarks(dhids.len()))); args.extend_from_slice(&dhids); }
            db.run(&format!("DELETE FROM attachments WHERE {}", conds.join(" OR ")), &args)?;
        }

        // 2) 中间层
        del_in(db, "issues", "id", &iids)?;
        del_in(db, "factory_orders", "id", &foids)?;
        del_in(db, "design_tasks", "id", &dtids)?;
        del_in(db, "design_handoffs", "id", &dhids)?;
        del_in(db, "quote_sheets", "id", &qsids)?;
        del_in(db, "tasks", "id", &tids)?;
        del_cust_or_proj(db, "quote_addons", id, &pids)?;
        db.run("DELETE FROM quote_versions WHERE customer_id=?", &p![id])?;
        del_cust_or_proj(db, "refund_requests", id, &pids)?;
        del_cust_or_proj(db, "contracts", id, &pids)?;
        del_cust_or_proj(db, "measure_visits", id, &pids)?;

        // 3) 项目下级 + 项目
        del_in(db, "project_nodes", "project_id", &pids)?;
        del_in(db, "project_handovers", "project_id", &pids)?;
        del_in(db, "acceptances", "project_id", &pids)?;
        del_in(db, "projects", "id", &pids)?;

        // 4) 客户自身的表
        for t in ["quotes", "payments", "followups", "deliveries", "customer_stage_logs", "pool_claims"] {
            db.run(&format!("DELETE FROM {} WHERE customer_id=?", t), &p![id])?;
        }
        {
            let mut conds: Vec<String> = vec!["customer_id=?".to_string()]; let mut args: Vec<V> = vec![id.clone()];
            if !pids.is_empty() { conds.push(format!("project_id IN ({})", qmarks(pids.len()))); args.extend_from_slice(&pids); }
            if !iids.is_empty() { conds.push(format!("issue_id IN ({})", qmarks(iids.len()))); args.extend_from_slice(&iids); }
            db.run(&format!("DELETE FROM messages WHERE {}", conds.join(" OR ")), &args)?;
            let mut conds2: Vec<String> = vec!["customer_id=?".to_string()]; let mut args2: Vec<V> = vec![id.clone()];
            if !pids.is_empty() { conds2.push(format!("project_id IN ({})", qmarks(pids.len()))); args2.extend_from_slice(&pids); }
            db.run(&format!("DELETE FROM events WHERE {}", conds2.join(" OR ")), &args2)?;
        }
        // 5) 上传的文件记录 + 客户本身
        if !pkeys.is_empty() { db.run(&format!("DELETE FROM photos WHERE key IN ({})", qmarks(pkeys.len())), &pkeys)?; }
        db.run("DELETE FROM photos WHERE cid=?", &p![id])?;
        db.run("DELETE FROM customers WHERE id=?", &p![id])?;
    }
    Ok(ids.len())
}

/* ---------- roles & permissions ---------- */
pub fn has_role(me: &V, k: &str) -> bool {
    truthy(me) && (st(g(me, "role")) == k || arr(g(me, "roles")).iter().any(|x| st(x) == k))
}
pub fn is_boss(me: &V) -> bool { has_role(me, "owner") }
pub fn is_sys_admin(me: &V) -> bool { has_role(me, "admin") }
/* ---------- v2.15 「管理员同等权限」 admin.same：把管理员独有的权限合成一个可以给到角色的权限 ----------
   管理员独有的事（意向金退款审批、替方案/深化点已完成、门店外观、管理员才收到的通知）对持有这个权限的角色同样放开。
   仍只认内置管理员的：导入/恢复/备份/清空数据、管理员账号本身的保护、「管理员名下不能有客户」、授予管理员角色、开关这个权限本身。
   默认只有总经理（角色 key gm 或名字含「总经理」）开；老库里角色没有这个键时按这个默认继承，其他角色 = 关。 */
pub const PERM_ADMIN_SAME: &str = "admin.same";
pub const ADMIN_SAME_IMPLIES: [&str; 2] = ["cust.pool_assign", "finance.approve"];
pub fn admin_same_default(key: &str, name: &str) -> bool { key == "gm" || name.contains("总经理") }
/// 管理员，或持有「管理员同等权限」的人
pub fn is_top(me: &V) -> bool { has_role(me, "admin") || has_role(me, "owner") || st(g(me, "username")) == "admin" || can(me, PERM_ADMIN_SAME) }
/// parseAlias(username) -> Some((role, login))
pub fn parse_alias(un: &V) -> Option<(String, String)> {
    let x = s0(un);
    if !x.starts_with(CUSTOM_PREFIX) { return None; }
    let body = &x[2..];
    match body.find('|') { None => Some((body.to_string(), body.to_string())), Some(i) => Some((body[..i].to_string(), body[i + 1..].to_string())) }
}
/// roleOf(u)
pub fn role_of(u: &V) -> String {
    if !truthy(u) { return "sales".into(); }
    if st(g(u, "username")) == "admin" && g(u, "username").is_string() { return "admin".into(); }
    if let Some((r, _)) = parse_alias(g(u, "username")) { return r; }
    let r = g(u, "role");
    if truthy(r) { s(r) } else { "sales".into() }
}
/// normPerms(p, base)
pub fn norm_perms(pm: &V, base: &V) -> V {
    let mut out = Map::new();
    for k in PERM_KEYS.iter() {
        let v = if has(pm, k) { if truthy(g(pm, k)) { 1 } else { 0 } } else if truthy(g(base, k)) { 1 } else { 0 };
        out.insert(k.clone(), json!(v));
    }
    let ad = "cust.assign_design";
    if !has(pm, ad) && !has(base, ad) {
        let gg = |x: &str| -> bool { if has(pm, x) { truthy(g(pm, x)) } else { truthy(g(base, x)) } };
        out.insert(ad.to_string(), json!(if gg("cust.edit") || gg("cust.assign") { 1 } else { 0 }));
    }
    // v2.6: 池分配/通过认领 默认只有管理员有；别的角色没有这个键 = 没有，要管理员在角色里打开
    V::Object(out)
}
pub fn is_admin(me: &V) -> bool { ADMINS.contains(&st(g(me, "role"))) || can(me, "user.manage") }
pub fn is_sales(me: &V) -> bool { !can(me, "cust.view_all") }
pub fn perm_count(r: &V) -> i64 { PERM_KEYS.iter().filter(|k| truthy(g(g(r, "perms"), k))).count() as i64 }

/* scope.js */
pub fn parse_scope_user_ids(raw: &V) -> Vec<V> {
    let txt = if truthy(raw) { s(raw) } else { "[]".to_string() };
    match jparse(&txt) {
        Ok(V::Array(a)) => {
            let mut out: Vec<V> = Vec::new();
            for x in &a {
                let f = n(x);
                if f.is_finite() && f.fract() == 0.0 && f > 0.0 { let v = num(f); if !out.iter().any(|y| eq(y, &v)) { out.push(v); } }
            }
            out
        }
        _ => vec![],
    }
}
/// scopeUserIds(me) -> None = null
pub fn scope_user_ids(me: &V) -> Option<Vec<V>> {
    if !truthy(me) { return None; }
    let sui = g(me, "scope_user_ids");
    if sui.is_array() && !arr(sui).is_empty() {
        let mut out: Vec<V> = Vec::new();
        let mut push = |f: f64| { if f.is_finite() && f.fract() == 0.0 && f > 0.0 { let v = num(f); if !out.iter().any(|y| eq(y, &v)) { out.push(v); } } };
        push(n(g(me, "id")));
        for x in arr(sui) { push(n(x)); }
        return Some(out);
    }
    let mut ids: Vec<V> = Vec::new();
    for (pk, key) in [("data.view_team", "team_ids"), ("data.view_dept", "dept_ids")] {
        if can(me, pk) && g(me, key).is_array() {
            for id in arr(g(me, key)) { if truthy(id) && !ids.iter().any(|y| eq(y, id)) { ids.push(id.clone()); } }
        }
    }
    if ids.is_empty() { None } else { Some(ids) }
}
/// scopeSqlFor(me, {col}) -> (sql, args); sql "" = unrestricted
pub fn scope_sql_for(me: &V, col: &str) -> (String, Vec<V>) {
    if can(me, "cust.view_all") { return (String::new(), vec![]); }
    let ids = scope_user_ids(me).unwrap_or_else(|| vec![g(me, "id").clone()]);
    if ids.len() == 1 { return (format!("{}=?", col), vec![ids[0].clone()]); }
    (format!("{} IN ({})", col, qmarks(ids.len())), ids)
}
pub fn data_scope_of(me: &V) -> &'static str {
    if can(me, "cust.view_all") { return "all"; }
    if g(me, "scope_user_ids").is_array() && !arr(g(me, "scope_user_ids")).is_empty() { return "users"; }
    if can(me, "data.view_team") { return "team"; }
    if can(me, "data.view_dept") { return "dept"; }
    "self"
}
/// scope(me): fragment with leading " AND " (customers.owner_id); ("", []) when unrestricted
pub fn scope(me: &V) -> (String, Vec<V>) {
    let (sql, args) = scope_sql_for(me, "owner_id");
    if sql.is_empty() { (sql, args) } else { (format!(" AND {}", sql), args) }
}
pub fn fin_role(me: &V) -> bool {
    if truthy(g(me, "roles")) { arr(g(me, "roles")).iter().any(|x| st(x) == "finance") } else { st(g(me, "role")) == "finance" }
}
pub fn fin_see(me: &V, c: &V) -> bool {
    fin_role(me) && (n(g(c, "quote_amount")) > 0.0 || n(g(c, "deal_amount")) > 0.0 || n(g(c, "paid_amount")) > 0.0)
}
/// strip a leading "AND " (sql.replace(/^\s*AND\s+/i, ""))
pub fn strip_and(sql: &str) -> String { re(r"(?i)^\s*AND\s+").replace(sql, "").to_string() }
/// scopeX(me): customers aliased c, incl. scheme/detail assignee and finance visibility
pub fn scope_x(me: &V) -> (String, Vec<V>) {
    let (sql, mut args) = scope(me);
    if sql.is_empty() { return (sql, args); }
    let fin = if fin_role(me) { " OR COALESCE(c.quote_amount,0)>0 OR COALESCE(c.deal_amount,0)>0 OR COALESCE(c.paid_amount,0)>0" } else { "" };
    let inner = strip_and(&sql).replace("owner_id", "c.owner_id");
    args.push(g(me, "id").clone()); args.push(g(me, "id").clone());
    (format!(" AND ({} OR c.scheme_user_id=? OR c.detail_user_id=?{})", inner, fin), args)
}
/* ---------- 「看全店客户进度（隐藏客户信息）」 cust.view_lite ---------- */
/// 这个权限下，别人名下的客户能不能看到金额（报价 / 成交 / 已收 / 收款金额）。规则：金额可以看。
/// 本人没有「查看客户金额」权限的，照样看不到。
pub const LITE_SHOW_AMOUNT: bool = true;
/// 只在没有「看全店客户」时才起作用；管理员 / 店长本来就全看
/// v2.13（规则：有这个权限的人能看到全店进度，只是没有客户信息）：有 view_lite 的人，看板 / 统计按全店算。
/// 只用于算汇总数和列「名字 + 进度」；写权限、联系方式一概不因此放开。mine=true（页面切到「我的」）时照旧只算本人。
pub fn stat_me(me: &V, mine: bool) -> V {
    if mine || !is_lite(me) { return me.clone(); }
    let mut m = me.clone();
    if let Some(p) = m.get_mut("perms").and_then(|x| x.as_object_mut()) { p.insert("cust.view_all".into(), json!(1)); }
    m
}
pub fn is_lite(me: &V) -> bool { can(me, "cust.view_lite") && !can(me, "cust.view_all") }
/// 和 load_customer 同一条规则：这位客户本来就归我看（本人 / 数据范围内负责、被指派方案或深化、财务可见）
pub fn cust_mine(me: &V, c: &V) -> bool {
    if !is_sales(me) { return true; }
    let ids = scope_user_ids(me).unwrap_or_else(|| vec![g(me, "id").clone()]);
    ids.iter().any(|x| eq(x, g(c, "owner_id"))) || eq(g(c, "scheme_user_id"), g(me, "id")) || eq(g(c, "detail_user_id"), g(me, "id")) || fin_see(me, c)
}
/* ---------- v2.11 归属校验：写客户名下的东西、下载客户的文件，都要先「够得着这位客户」 ---------- */
const REACH_COLS: &str = "id,owner_id,scheme_user_id,detail_user_id,pool,quote_amount,deal_amount,paid_amount";
/// 够得着 = 这位客户本来就归我看（cust_mine，和打开客户详情同一条规则；管理员 / 店长恒真），
/// 或者我看得到这位客户名下的某个交付项目（项目负责人 / 执行人 / 创建人 / 工单经手人，和打开项目同一条规则）。
/// 「看全店客户进度」(cust.view_lite) 的只读范围不算。
pub fn cust_reach(db: &Db, me: &V, c: &V) -> bool {
    if cust_mine(me, c) { return true; }
    let prs = db.all("SELECT id FROM projects WHERE customer_id=? ORDER BY id DESC LIMIT 50", &p![g(c, "id")]).unwrap_or_default();
    prs.iter().any(|r| crate::projects::load_project(db, me, g(r, "id")).map(|x| truthy(&x)).unwrap_or(false))
}
/// None = 客户不存在或已删（交给各接口自己报 404）
pub fn cust_reach_id(db: &Db, me: &V, id: &V) -> R<Option<bool>> {
    if !is_sales(me) { return Ok(Some(true)); }
    let c = db.one(&format!("SELECT {} FROM customers WHERE id=? AND deleted_at IS NULL", REACH_COLS), &p![id])?;
    if !truthy(&c) { return Ok(None); }
    Ok(Some(cust_reach(db, me, &c)))
}
/// 文件下载：上传人本人、管理员 / 店长（看全店客户）、够得着文件所属客户或项目的人能看；
/// 文件归属 = 上传时带的客户 + 所有引用它的地方（收款凭证、报价单、验收单、进场照片、方案版本、项目图纸 / 附件、验收记录）。
/// 找不到归属的（传了还没挂到任何客户上的）只有上传人和看全店的人能看。店标存在设置里，不走这个接口。
pub fn file_allowed(db: &Db, me: &V, key: &str) -> bool {
    if !is_sales(me) { return true; }
    let ph = db.one("SELECT cid,by_id FROM photos WHERE key=?", &p![key]).unwrap_or(V::Null);
    if !truthy(&ph) { return true; } // 不存在：交给接口报 404
    if truthy(g(&ph, "by_id")) && eq(g(&ph, "by_id"), g(me, "id")) { return true; }
    let mut cids: Vec<V> = vec![]; let mut pids: Vec<V> = vec![];
    if truthy(g(&ph, "cid")) { cids.push(g(&ph, "cid").clone()); }
    for sql in ["SELECT customer_id x FROM deliveries WHERE photo_key=?", "SELECT customer_id x FROM payments WHERE proof_key=?",
        "SELECT customer_id x FROM quote_versions WHERE file_key=?", "SELECT id x FROM customers WHERE dv_accept_photo=?",
        "SELECT t.customer_id x FROM design_versions dv JOIN design_tasks t ON t.id=dv.task_id WHERE dv.file_key=?"] {
        for r in db.all(sql, &p![key]).unwrap_or_default() { cids.push(g(&r, "x").clone()); }
    }
    for sql in ["SELECT entity_id x FROM attachments WHERE entity='project' AND key=?", "SELECT id x FROM projects WHERE drawing_key=?", "SELECT project_id x FROM acceptances WHERE photo_key=?",
        "SELECT i.project_id x FROM attachments a JOIN issues i ON i.id=a.entity_id WHERE a.entity='issue' AND a.key=?",
        "SELECT entity_id x FROM attachments WHERE entity='factory_order' AND key=?"] {
        for r in db.all(sql, &p![key]).unwrap_or_default() { pids.push(g(&r, "x").clone()); }
    }
    // 量房包 / 交接卡 / 增项等挂在客户身上的附件
    for sql in ["SELECT entity_id x FROM attachments WHERE entity='customer' AND key=?", "SELECT entity_id x FROM attachments WHERE entity='design_handoff' AND key=?"] {
        for r in db.all(sql, &p![key]).unwrap_or_default() { cids.push(g(&r, "x").clone()); }
    }
    for pid in &pids { if crate::projects::load_project(db, me, pid).map(|x| truthy(&x)).unwrap_or(false) { return true; } }
    for cid in &cids {
        let c = db.one(&format!("SELECT {} FROM customers WHERE id=?", REACH_COLS), &p![cid]).unwrap_or(V::Null);
        if truthy(&c) && cust_reach(db, me, &c) { return true; }
    }
    false
}
/// 白名单：名字 + 进度。没列在这里的字段（电话、微信、地址、小区、户型、面积、备注、标签、预算、验收照片、遗留问题…）一律不出
pub const LITE_FIELDS: [&str; 34] = ["id", "name", "stage", "stage_rank", "max_rank", "pool", "grade", "channel", "products", "owner_id", "owner_name", "prev_owner_name",
    "created_at", "updated_at", "last_follow_at", "next_follow_at", "assigned_at",
    "scheme_user_id", "detail_user_id", "scheme_user_name", "detail_user_name", "scheme_name", "detail_name", "design_name",
    "scheme_assigned_at", "scheme_done_at", "detail_assigned_at", "detail_done_at",
    "jc_user_id", "jc_user_name", "jc_date", "dv_order_date", "dv_arrive_date", "dv_ship_date"];
pub const LITE_FIELDS2: [&str; 3] = ["dv_install_date", "dv_installer", "dv_accept_date"];
pub const LITE_AMOUNTS: [&str; 3] = ["quote_amount", "deal_amount", "paid_amount"];
pub fn lite_customer(me: &V, c: &V) -> V {
    let mut o = json!({"lite": 1});
    for k in LITE_FIELDS.iter().chain(LITE_FIELDS2.iter()) { if has(c, k) { set(&mut o, k, g(c, k).clone()); } }
    let amt = LITE_SHOW_AMOUNT && can(me, "cust.see_amount");
    for k in LITE_AMOUNTS { set(&mut o, k, if amt { g(c, k).clone() } else { V::Null }); }
    o
}
/// 只读详情：进度 + 金额 + 「什么时候、谁、哪一类」；正文、文件、联系方式都不带
pub fn load_customer_lite(db: &Db, gl: &mut Glob, me: &V, id: &V) -> R<V> {
    if !is_lite(me) { return Ok(V::Null); }
    let c = db.one("SELECT c.*,u.name owner_name,pu.name prev_owner_name,su.name scheme_user_name,du.name detail_user_name,ju.name jc_user_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id LEFT JOIN users pu ON pu.id=c.pool_from_owner_id LEFT JOIN users su ON su.id=c.scheme_user_id LEFT JOIN users du ON du.id=c.detail_user_id LEFT JOIN users ju ON ju.id=c.jc_user_id WHERE c.id=? AND c.deleted_at IS NULL", &p![id])?;
    if !truthy(&c) { return Ok(V::Null); }
    let amt = LITE_SHOW_AMOUNT && can(me, "cust.see_amount");
    let mut o = lite_customer(me, &c);
    let fus = db.all("SELECT f.id,f.at,f.method,u.name uname FROM followups f LEFT JOIN users u ON u.id=f.user_id WHERE f.customer_id=? ORDER BY f.at DESC,f.id DESC", &p![id])?;
    let pays = if amt { db.all("SELECT id,pay_date,amount,kind FROM payments WHERE customer_id=? ORDER BY pay_date,id", &p![id])? } else { vec![] };
    let cts = if amt { db.all("SELECT id,amount,sign_date,status FROM contracts WHERE customer_id=? ORDER BY id", &p![id]).unwrap_or_default() } else { vec![] };
    let qv = if amt { db.one("SELECT amount,created_at FROM quote_versions WHERE customer_id=? ORDER BY version DESC,id DESC LIMIT 1", &p![id]).unwrap_or(V::Null) } else { V::Null };
    let logs = if stage_log_ready(db, gl) { db.all("SELECT stage,started_at,ended_at FROM customer_stage_logs WHERE customer_id=? ORDER BY id", &p![id])? } else { vec![] };
    set(&mut o, "followups", V::Array(fus)); set(&mut o, "payments", V::Array(pays)); set(&mut o, "contracts", V::Array(cts));
    set(&mut o, "quote", if truthy(&qv) { qv } else { V::Null }); set(&mut o, "stage_logs", V::Array(logs)); set(&mut o, "see_amount", json!(if amt { 1 } else { 0 }));
    Ok(o)
}
pub fn mask_phone(pv: &V) -> V {
    let d = digits(&s0(pv));
    if d.len() >= 7 { json!(format!("{}****{}", &d[..3], &d[d.len() - 4..])) } else if truthy(pv) { json!("****") } else { pv.clone() }
}
pub fn mask_addr(a: &V) -> V {
    let x = s0(a);
    if jlen(&x) > 6 { json!(format!("{}…", jslice(&x, 0, Some(6)))) } else if !x.is_empty() { json!("…") } else { json!(x) }
}
pub fn mask_customer(me: &V, c: &V) -> V {
    let (see_phone, see_addr, see_amt, see_budget) = (can(me, "cust.see_phone"), can(me, "cust.see_address"), can(me, "cust.see_amount"), can(me, "cust.see_budget"));
    if see_phone && see_addr && see_amt && see_budget { return c.clone(); }
    let mut o = c.clone();
    if !see_phone { set(&mut o, "phone", mask_phone(g(c, "phone"))); set(&mut o, "phone_norm", json!("")); if truthy(g(&o, "wechat")) { set(&mut o, "wechat", json!("****")); } }
    if !see_addr { set(&mut o, "address", mask_addr(g(c, "address"))); }
    if !see_amt { for k in ["quote_amount", "deal_amount", "paid_amount"] { set(&mut o, k, V::Null); } }
    if !see_budget { set(&mut o, "budget", V::Null); }
    o
}

const DEFAULT_CUSTOM_ROLES: [(&str, &str, &str); 7] = [("gm", "总经理", "manager"), ("scheme", "方案", "sales"), ("detail", "深化", "sales"), ("hw", "后端", "sales"), ("butler", "交付", "sales"), ("finance", "财务", "finance"), ("hr", "人事", "hr")];
fn default_custom_meta(k: &str) -> V {
    match k {
        "gm" => json!({"template": "manager"}),
        "scheme" => json!({"template": "scheme", "workflow_role": "scheme"}),
        "detail" => json!({"template": "detail", "workflow_role": "detail"}),
        "hw" => json!({"template": "hw", "workflow_role": "hw"}),
        "butler" => json!({"template": "butler", "workflow_role": "butler"}),
        "finance" => json!({"template": "finance"}),
        "hr" => json!({"template": "hr"}),
        _ => json!({}),
    }
}
pub fn drop_role_cache(gl: &mut Glob) { gl.roles_cache = None; }
/// loadRoles(env, fresh) -> object keyed by role key
pub fn load_roles(db: &Db, gl: &mut Glob, fresh: bool) -> R<V> {
    let now = now_ms();
    if !fresh { if let Some((at, val)) = &gl.roles_cache { if now - *at < 30000 { return Ok(val.clone()); } } }
    let mut m = json!({});
    for k in BUILTIN_ROLES { set(&mut m, k, json!({"key": k, "name": role_name(k), "builtin": 1, "perms": norm_perms(g(DEFAULT_PERMS(), k), &NULL)})); }
    let mut custom: Vec<V> = vec![];
    let mut first_run = false;
    {
        // try { raw = one(...)?.v; if (raw == null) firstRun = true; custom = JSON.parse(raw || "[]") } catch { custom = [] }
        match db.one("SELECT v FROM settings WHERE k='roles'", &[]) {
            Ok(r) => {
                let raw = g(&r, "v");
                if raw.is_null() { first_run = true; }
                let txt = if truthy(raw) { s(raw) } else { "[]".into() };
                match jparse(&txt) { Ok(V::Array(a)) => custom = a, Ok(_) => custom = vec![], Err(_) => custom = vec![] }
            }
            Err(_) => custom = vec![],
        }
    }
    if first_run {
        custom = DEFAULT_CUSTOM_ROLES.iter().map(|(key, name, base)| {
            let perms = merge(g(DEFAULT_PERMS(), base), or(g(ROLE_PRESETS(), key), json!({})));
            merge(&json!({"key": key, "name": name, "perms": perms}), default_custom_meta(key))
        }).collect();
    }
    for r in &custom {
        if !truthy(r) || !truthy(g(r, "key")) { continue; }
        let key = s(g(r, "key"));
        if has(&m, &key) { continue; }
        let pii = if key == "finance" || key == "hr" { 0 } else { 1 };
        let rp = g(r, "perms");
        let mut base_p = json!({"cust.view_all": if truthy(g(r, "see_all")) { 1 } else { 0 }, "cust.del": if truthy(g(r, "dele")) { 1 } else { 0 }});
        if !has(rp, "cust.see_phone") { set(&mut base_p, "cust.see_phone", json!(pii)); }
        if !has(rp, "cust.see_address") { set(&mut base_p, "cust.see_address", json!(pii)); }
        if !has(rp, PERM_ADMIN_SAME) && admin_same_default(&key, s0(g(r, "name")).as_str()) { set(&mut base_p, PERM_ADMIN_SAME, json!(1)); }
        if !has(rp, "cust.see_amount") { set(&mut base_p, "cust.see_amount", json!(if key == "hr" { 0 } else { 1 })); }
        // v3.1：预算从「查看客户金额」里拆出来；问题单金额默认不给方案 / 深化 / 销售 / 人事
        if !has(rp, "cust.see_budget") { set(&mut base_p, "cust.see_budget", json!(if key == "hr" { 0 } else { 1 })); }
        if !has(rp, "issue.cost") { set(&mut base_p, "issue.cost", json!(if ["scheme", "detail", "sales", "hr"].contains(&key.as_str()) { 0 } else { 1 })); }
        // note: JS baseP always *has* these keys (value undefined) but normPerms only looks at truthiness for them
        set(&mut m, &key, json!({"key": g(r, "key"), "name": or(g(r, "name"), g(r, "key").clone()), "builtin": 0, "perms": norm_perms(rp, &base_p),
            "template": or(g(r, "template"), V::Null), "workflow_role": or(g(r, "workflow_role"), V::Null)}));
    }
    if let Ok(r) = db.one("SELECT v FROM settings WHERE k='role_overrides'", &[]) {
        let raw = g(&r, "v");
        let txt = if truthy(raw) { s(raw) } else { "{}".into() };
        if let Ok(V::Object(ov)) = jparse(&txt) {
            for (k, v) in ov.iter() {
                if has(&m, k) && !PERM_LOCKED.contains(&k.as_str()) {
                    let np = norm_perms(v, g(DEFAULT_PERMS(), k));
                    if let Some(role) = m.get_mut(k) { set(role, "perms", np); }
                }
            }
        }
    }
    for k in PERM_LOCKED { if let Some(role) = m.get_mut(k) { set(role, "perms", all_perms()); } }
    if let Some(b) = m.get_mut("butler") { if let Some(pm) = b.get_mut("perms") { set(pm, "project.close", json!(1)); set(pm, "issue.view_all", json!(1)); } }
    if !truthy(g(&m, "finance")) { set(&mut m, "finance", json!({"key": "finance", "name": "财务", "builtin": 0, "perms": norm_perms(&NULL, g(DEFAULT_PERMS(), "finance")), "template": "finance"})); save_roles(db, gl, &m)?; }
    if !truthy(g(&m, "hr")) { set(&mut m, "hr", json!({"key": "hr", "name": "人事", "builtin": 0, "perms": norm_perms(&NULL, g(DEFAULT_PERMS(), "hr")), "template": "hr"})); save_roles(db, gl, &m)?; }
    if first_run { save_roles(db, gl, &m)?; }
    gl.roles_cache = Some((now, m.clone()));
    Ok(m)
}
pub fn save_roles(db: &Db, gl: &mut Glob, roles: &V) -> R<()> {
    drop_role_cache(gl);
    let empty = Map::new();
    let ro = roles.as_object().unwrap_or(&empty);
    let custom: Vec<V> = ro.values().filter(|r| !truthy(g(r, "builtin"))).map(|r| {
        let mut o = json!({"key": g(r, "key"), "name": g(r, "name"), "perms": g(r, "perms")});
        // JSON.stringify drops undefined: name/perms missing -> omit
        if !has(r, "name") { o.as_object_mut().unwrap().shift_remove("name"); }
        if !has(r, "perms") { o.as_object_mut().unwrap().shift_remove("perms"); }
        if truthy(g(r, "template")) { set(&mut o, "template", g(r, "template").clone()); }
        if truthy(g(r, "workflow_role")) { set(&mut o, "workflow_role", g(r, "workflow_role").clone()); }
        o
    }).collect();
    db.run("INSERT INTO settings(k,v) VALUES('roles',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![stringify(&V::Array(custom))])?;
    let mut ov = json!({});
    for r in ro.values() { if truthy(g(r, "builtin")) && !PERM_LOCKED.contains(&st(g(r, "key"))) { set(&mut ov, &s(g(r, "key")), g(r, "perms").clone()); } }
    db.run("INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![stringify(&ov)])?;
    Ok(())
}
/// canTouch(me, target)
pub fn can_touch(me: &V, target: &V) -> bool { rank_of_v(g(target, "role")) < rank_of_v(g(me, "role")) }
/// userRank(env, uid, fallbackRole)
pub fn user_rank(db: &Db, uid: &V, fallback_role: &V) -> i64 {
    match db.all("SELECT role_key FROM user_roles WHERE user_id=?", &p![uid]) {
        Ok(rows) => {
            let ks: Vec<V> = rows.iter().map(|r| g(r, "role_key").clone()).collect();
            let list = if !ks.is_empty() { ks } else { vec![fallback_role.clone()] };
            list.iter().map(rank_of_v).fold(0, i64::max)
        }
        Err(_) => rank_of_v(fallback_role),
    }
}
/// meRank(me)
pub fn me_rank(me: &V) -> i64 {
    let roles = g(me, "roles");
    let list: Vec<V> = if truthy(roles) && !arr(roles).is_empty() { arr(roles).to_vec() } else { vec![g(me, "role").clone()] };
    list.iter().map(rank_of_v).fold(0, i64::max)
}
/* ---------- v2.12 管理员名下不能有客户 ----------
   带「管理员」角色的账号（主角色是管理员，或兼任里有管理员）不能当客户负责人。
   新建、导入、改负责人、池里分配、认领、转交、交接、删人时的接收人，都过这一道；页面上的下拉只是省事，这里才算数。 */
pub const NO_ADMIN_OWNER: &str = "管理员名下不能有客户，请换一位负责人";
pub fn is_admin_account(db: &Db, uid: &V) -> R<bool> {
    if !truthy(uid) { return Ok(false); }
    Ok(truthy(&db.one("SELECT 1 x FROM users u WHERE u.id=? AND (u.role='admin' OR EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role_key='admin'))", &p![num(n(uid))])?))
}
pub fn owned_customers(db: &Db, uid: &V) -> R<f64> {
    Ok(n(g(&db.one("SELECT COUNT(*) n FROM customers WHERE owner_id=? AND deleted_at IS NULL", &p![num(n(uid))])?, "n")))
}
pub fn is_active_employee(db: &Db, uid: &V) -> R<bool> {
    if !truthy(uid) { return Ok(false); }
    Ok(truthy(&db.one("SELECT 1 x FROM employees WHERE user_id=? AND status='active'", &p![uid])?))
}

/* ---------- auth ---------- */
/// 登录保持：一次登录管 SESSION_DAYS 天；还在用的话，剩余不足 SESSION_RENEW_BELOW_DAYS 天就自动续满
pub const SESSION_DAYS: i64 = 30;
pub const SESSION_RENEW_BELOW_DAYS: i64 = 23;
/// 会话 cookie。HTTPS（反代 / Cloudflare 转发，或 COOKIE_SECURE=1）时加 Secure。
pub fn sid_cookie(token: &str, secure: bool) -> String {
    format!("sid={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}{}", token, SESSION_DAYS * 86400, if secure { "; Secure" } else { "" })
}
/// 这次请求是不是走的 HTTPS：环境变量 COOKIE_SECURE=1 强制，或反代传了 X-Forwarded-Proto: https
pub fn req_is_https(req: &Req) -> bool {
    if std::env::var("COOKIE_SECURE").ok().as_deref() == Some("1") { return true; }
    req.header("x-forwarded-proto").map(|v| v.split(',').next().unwrap_or("").trim().eq_ignore_ascii_case("https")).unwrap_or(false)
        || req.header("cf-visitor").map(|v| v.contains("\"scheme\":\"https\"")).unwrap_or(false)
}
pub fn auth(db: &Db, gl: &mut Glob, req: &Req) -> R<V> {
    let t = match req.cookie("sid") { Some(t) if !t.is_empty() => t, _ => return Ok(V::Null) };
    // sessions.expires_at 统一按 UTC ISO（iso()，...Z）写；这里也用同一个格式比较，避免和 +08:00 混比提前失效
    let mut u = db.one("SELECT u.id,u.username,u.name,u.role,u.must_change,u.scope_user_ids,s.expires_at sess_exp FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.active=1", &p![t, iso(now_ms())])?;
    if !truthy(&u) { return Ok(V::Null); }
    // 登录保持（滑动续期）：会话剩余不足 SESSION_RENEW_BELOW_DAYS 天时续回 SESSION_DAYS 天；一天内最多写一次库
    gl.renew_sid = None;
    {
        let exp = s0(g(&u, "sess_exp"));
        if !exp.is_empty() && exp < iso(now_ms() + SESSION_RENEW_BELOW_DAYS * 86400_000) {
            if db.run("UPDATE sessions SET expires_at=? WHERE token=?", &p![iso(now_ms() + SESSION_DAYS * 86400_000), t]).is_ok() { gl.renew_sid = Some(t.clone()); }
        }
        if let Some(o) = u.as_object_mut() { o.shift_remove("sess_exp"); }
    }
    let primary = role_of(&u);
    let mut keys: Vec<String> = match db.all("SELECT role_key FROM user_roles WHERE user_id=?", &p![g(&u, "id")]) {
        Ok(rows) => rows.iter().map(|r| s(g(r, "role_key"))).collect(),
        Err(_) => vec![],
    };
    if keys.is_empty() { keys = vec![primary.clone()]; }
    if !keys.contains(&primary) { keys.insert(0, primary.clone()); }
    let roles_map = load_roles(db, gl, false)?;
    let mut perms = Map::new();
    for k in PERM_KEYS.iter() { perms.insert(k.clone(), json!(0)); }
    for k in &keys {
        let d = g(&roles_map, k);
        if truthy(d) && truthy(g(d, "perms")) { for pk in PERM_KEYS.iter() { if truthy(g(g(d, "perms"), pk)) { perms.insert(pk.clone(), json!(1)); } } }
    }
    if keys.iter().any(|k| PERM_LOCKED.contains(&k.as_str())) { for pk in PERM_KEYS.iter() { perms.insert(pk.clone(), json!(1)); } }
    // v2.15: 「管理员同等权限」自带两项默认只有管理员有的办理权限，消息才能真的点了就办
    if truthy(perms.get(PERM_ADMIN_SAME).unwrap_or(&NULL)) { for pk in ADMIN_SAME_IMPLIES { perms.insert(pk.to_string(), json!(1)); } }
    let perms = V::Object(perms);
    let rank = keys.iter().map(|k| rank_of(k)).fold(0, i64::max);
    let uid = g(&u, "id").clone();
    let dedup = |first: &V, rows: Vec<V>| -> V {
        let mut out = vec![first.clone()];
        for r in rows { let x = g(&r, "user_id").clone(); if truthy(&x) && !out.iter().any(|y| eq(y, &x)) { out.push(x); } }
        V::Array(out)
    };
    let mut team_ids = V::Null;
    if truthy(g(&perms, "data.view_team")) {
        team_ids = match db.all("SELECT e.user_id FROM employees e JOIN employees m ON m.id=e.manager_id WHERE m.user_id=? AND e.status='active' AND e.user_id IS NOT NULL", &p![uid]) {
            Ok(rows) => dedup(&uid, rows), Err(_) => json!([uid]),
        };
    }
    let mut dept_ids = V::Null;
    if truthy(g(&perms, "data.view_dept")) {
        dept_ids = match db.all("SELECT e.user_id FROM employees e WHERE e.department IS NOT NULL AND e.department<>'' AND e.department=(SELECT department FROM employees WHERE user_id=? AND department IS NOT NULL AND department<>'' LIMIT 1) AND e.status='active' AND e.user_id IS NOT NULL", &p![uid]) {
            Ok(rows) => dedup(&uid, rows), Err(_) => json!([uid]),
        };
    }
    let sui = V::Array(parse_scope_user_ids(g(&u, "scope_user_ids")));
    let tmp = json!({"id": uid, "perms": perms, "team_ids": team_ids, "dept_ids": dept_ids, "scope_user_ids": sui});
    let scope_ids = V::Array(scope_user_ids(&tmp).unwrap_or_default());
    let ds = data_scope_of(&tmp);
    let see_all = if truthy(g(&perms, "cust.view_all")) { 1 } else { 0 };
    let dele = if truthy(g(&perms, "cust.del")) { 1 } else { 0 };
    Ok(merge(&u, json!({"role": primary, "roles": keys, "rank": rank, "perms": perms, "team_ids": team_ids, "dept_ids": dept_ids,
        "scope_ids": scope_ids, "scope_user_ids": sui, "data_scope": ds, "see_all": see_all, "dele": dele})))
}

/// audit(env, actor, entity, entityId, action, from, to, reason)
pub fn audit(db: &Db, actor: &V, entity: &str, entity_id: &V, action: &str, from: &V, to: &V, reason: &V) -> R<()> {
    db.run("INSERT INTO audit(at,actor_id,actor_name,entity,entity_id,action,from_val,to_val,reason) VALUES(?,?,?,?,?,?,?,?,?)",
        &p![now_cn(), or(g(actor, "id"), V::Null), or(g(actor, "name"), json!("系统")), entity, entity_id, action,
            if from.is_null() { String::new() } else { s(from) }, if to.is_null() { String::new() } else { s(to) }, or(reason, json!(""))])?;
    Ok(())
}
/// shorthand with &str from/to/reason
pub fn audit_s(db: &Db, actor: &V, entity: &str, entity_id: &V, action: &str, from: &str, to: &str, reason: &str) -> R<()> {
    audit(db, actor, entity, entity_id, action, &json!(from), &json!(to), &json!(reason))
}

/// v2.7：成交金额 = 这位客户没取消的合同金额合计（草稿、生效、变更、完成都算；cancelled 不算）
pub fn deal_recalc(db: &Db, cid: &V) -> R<()> {
    db.run("UPDATE customers SET deal_amount=(SELECT COALESCE(SUM(amount),0) FROM contracts WHERE customer_id=? AND status<>'cancelled') WHERE id=?", &p![cid, cid])?;
    Ok(())
}
/// 启动、导入、恢复之后对一遍：有合同的客户按合同合计；一份合同都没有的客户保持原值（老数据 / 演示数据）
pub fn deal_sync_all(db: &Db) -> R<()> {
    if !db.table_exists("contracts") { return Ok(()); }
    db.run("UPDATE customers SET deal_amount=(SELECT COALESCE(SUM(ct.amount),0) FROM contracts ct WHERE ct.customer_id=customers.id AND ct.status<>'cancelled') WHERE id IN (SELECT customer_id FROM contracts)", &[])?;
    Ok(())
}
pub fn recalc(db: &Db, cid: &V) -> R<V> {
    let q = json!({"v": crate::v25::quote_total(db, cid)?});
    let pp = db.one("SELECT COALESCE(SUM(amount),0) v, COUNT(*) n FROM payments WHERE customer_id=?", &p![cid])?;
    db.run("UPDATE customers SET quote_amount=?, paid_amount=?, updated_at=? WHERE id=?", &p![g(&q, "v"), g(&pp, "v"), now_cn(), cid])?;
    Ok(json!({"quote": g(&q, "v"), "paid": g(&pp, "v"), "payCount": g(&pp, "n")}))
}

/* ---------- stage logs ---------- */
pub fn stage_log_ready(db: &Db, gl: &mut Glob) -> bool {
    if let Some(v) = gl.stage_log_ok { return v; }
    let ok = match db.one("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'", &[]) { Ok(r) => n(g(&r, "n")) > 0.0, Err(_) => false };
    gl.stage_log_ok = Some(ok);
    ok
}
pub fn open_stage_log(db: &Db, gl: &mut Glob, customer_id: &V, stage: &V, actor: &V, at: Option<&str>) -> R<()> {
    if !stage_log_ready(db, gl) { return Ok(()); }
    let now = match at { Some(a) if !a.is_empty() => a.to_string(), _ => now_cn() };
    db.run("INSERT INTO customer_stage_logs(customer_id,stage,started_at,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)",
        &p![customer_id, stage, now, or(g(actor, "id"), V::Null), or(g(actor, "name"), json!("系统")), now])?;
    Ok(())
}
pub fn log_stage_change(db: &Db, gl: &mut Glob, customer_id: &V, to_stage: &V, actor: &V, at: Option<&str>) -> R<()> {
    if !stage_log_ready(db, gl) { return Ok(()); }
    let now = match at { Some(a) if !a.is_empty() => a.to_string(), _ => now_cn() };
    db.run("UPDATE customer_stage_logs SET ended_at=? WHERE customer_id=? AND ended_at IS NULL", &p![now, customer_id])?;
    open_stage_log(db, gl, customer_id, to_stage, actor, Some(&now))
}

/* ---------- loadCustomer ---------- */
pub fn load_customer(db: &Db, gl: &mut Glob, me: &V, id: &V) -> R<V> {
    let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
    if !truthy(&c) { return Ok(V::Null); }
    let ids = scope_user_ids(me).unwrap_or_else(|| vec![g(me, "id").clone()]);
    if is_sales(me) && !ids.iter().any(|x| eq(x, g(&c, "owner_id"))) && !eq(g(&c, "scheme_user_id"), g(me, "id")) && !eq(g(&c, "detail_user_id"), g(me, "id")) && !fin_see(me, &c) { return Ok(V::Null); }
    let owner = if truthy(g(&c, "owner_id")) { db.one("SELECT id,name FROM users WHERE id=?", &p![g(&c, "owner_id")])? } else { V::Null };
    let quotes = db.all("SELECT * FROM quotes WHERE customer_id=? ORDER BY seq,id", &p![id])?;
    let payments = db.all("SELECT * FROM payments WHERE customer_id=? ORDER BY pay_date,id", &p![id])?;
    let followups = db.all("SELECT f.*,u.name uname FROM followups f LEFT JOIN users u ON u.id=f.user_id WHERE f.customer_id=? ORDER BY f.at DESC,f.id DESC", &p![id])?;
    let deliveries = db.all("SELECT * FROM deliveries WHERE customer_id=? ORDER BY at DESC,id DESC", &p![id])?;
    let logs = db.all("SELECT * FROM audit WHERE entity='customer' AND entity_id=? ORDER BY id DESC LIMIT 30", &p![id])?;
    let projects = db.all("SELECT p.id,p.name,p.stage,p.status,p.owner_id,p.assignee_id,p.workflow,o.name owner_name,a.name assignee_name,p.next_step,p.due_date
      FROM projects p LEFT JOIN users o ON o.id=p.owner_id LEFT JOIN users a ON a.id=p.assignee_id WHERE p.customer_id=? ORDER BY p.id DESC", &p![id])?;
    let stage_logs = if stage_log_ready(db, gl) { db.all("SELECT * FROM customer_stage_logs WHERE customer_id=? ORDER BY id", &p![id])? } else { vec![] };
    let wf: V = match db.one("SELECT v FROM settings WHERE k='workflow'", &[]) {
        Ok(w) if truthy(&w) => jparse(&s(g(&w, "v"))).unwrap_or(V::Null),
        _ => V::Null,
    };
    let stage_role_name = |project: &V, key: &V| -> V {
        let mut stages: Vec<V> = vec![];
        if truthy(g(project, "workflow")) { if let Ok(pw) = jparse(&s(g(project, "workflow"))) { if g(&pw, "stages").is_array() { stages = arr(g(&pw, "stages")).to_vec(); } } }
        if stages.is_empty() && g(&wf, "stages").is_array() { stages = arr(g(&wf, "stages")).to_vec(); }
        match stages.iter().find(|x| eq(g(x, "key"), key)) { Some(x) => g(x, "name").clone(), None => key.clone() }
    };
    let projects_out: Vec<V> = projects.iter().map(|pr| merge(pr, json!({
        "stage_name": stage_role_name(pr, g(pr, "stage")),
        "current_name": or(g(pr, "assignee_name"), or(g(pr, "owner_name"), V::Null)),
    }))).collect();
    let quote_versions = db.all("SELECT * FROM quote_versions WHERE customer_id=? ORDER BY version DESC,id DESC", &p![id]).unwrap_or_default();
    let refunds = db.all("SELECT * FROM refund_requests WHERE customer_id=? ORDER BY id DESC", &p![id]).unwrap_or_default();
    let prev_owner = if truthy(g(&c, "pool_from_owner_id")) { db.one("SELECT name FROM users WHERE id=?", &p![g(&c, "pool_from_owner_id")]).unwrap_or(V::Null) } else { V::Null };
    Ok(merge(&c, json!({"owner_name": or(g(&owner, "name"), V::Null), "prev_owner_name": or(g(&prev_owner, "name"), V::Null), "quote_versions": quote_versions, "refunds": refunds, "quotes": quotes, "payments": payments, "followups": followups,
        "deliveries": deliveries, "audit": logs, "projects": projects_out, "stage_logs": stage_logs})))
}

/* ---------- pool job ---------- */
pub fn run_pools(db: &Db, gl: &mut Glob, actor: &V) -> R<V> {
    let get = |k: &str, d: V| -> R<V> { let r = db.one("SELECT v FROM settings WHERE k=?", &p![k])?; Ok(nn(g(&r, "v"), d)) };
    let warn_days = n(&get("pool_days_warn", json!(8))?);
    let stages_raw = get("pool_stages", json!("新增客户,意向客户,方案报价,定金客户,方案深化"))?;
    let stages: Vec<V> = s(&stages_raw).split(',').map(|x| json!(x)).collect();
    let post_wins: Vec<V> = STAGES[5..].iter().map(|x| json!(x)).collect();
    let stage_log_on = stage_log_ready(db, gl);
    let post_cut = if stage_log_on { format!(" AND c.id NOT IN (SELECT customer_id FROM customer_stage_logs WHERE stage IN ({}))", qmarks(post_wins.len())) } else { String::new() };
    let not_post = format!(" AND c.stage NOT IN ({})", qmarks(post_wins.len()));
    let warn_cut = now_with_day(warn_days);
    let (mut warned, mut reclaimed) = (0, 0);
    let wd = fstr(warn_days);
    let mut a: Vec<V> = stages.clone(); a.extend(post_wins.clone()); a.extend(post_wins.clone()); a.push(json!(warn_cut));
    let to_pool = db.all(&format!("SELECT c.id,c.name,c.owner_id FROM customers c
     WHERE c.pool='正常' AND c.stage IN ({})
       AND c.deleted_at IS NULL{}{}
       AND COALESCE(c.last_follow_at,c.created_at) <= ? AND COALESCE(c.assigned_at,'') <= ?", qmarks(stages.len()), not_post, post_cut), &{ let mut x = a.clone(); x.push(json!(warn_cut)); x })?;
    let mut pooled: Vec<String> = vec![]; let mut pooled_ids: Vec<V> = vec![];
    for c in &to_pool {
        pooled.push(s(g(c, "name"))); pooled_ids.push(g(c, "id").clone());
        db.run("UPDATE customers SET pool='蓄水池',next_follow_at=NULL,updated_at=? WHERE id=?", &p![now_cn(), g(c, "id")])?;
        crate::v210::pool_release(db, g(c, "id"))?;
        audit_s(db, actor, "customer", g(c, "id"), "pool", "正常", "蓄水池", &format!("{}天未跟进自动进公共池", wd))?;
        warned += 1;
    }
    let mut a2: Vec<V> = post_wins.clone(); a2.extend(post_wins.clone()); a2.push(json!(warn_cut));
    a2.push(json!(warn_cut));
    let to_pool2 = db.all(&format!("SELECT c.id,c.name FROM customers c WHERE c.pool='待跟进' AND c.deleted_at IS NULL{}{} AND COALESCE(c.last_follow_at,c.created_at) <= ? AND COALESCE(c.assigned_at,'') <= ?", not_post, post_cut), &a2)?;
    for c in &to_pool2 {
        pooled.push(s(g(c, "name"))); pooled_ids.push(g(c, "id").clone());
        db.run("UPDATE customers SET pool='蓄水池',next_follow_at=NULL,updated_at=? WHERE id=?", &p![now_cn(), g(c, "id")])?;
        crate::v210::pool_release(db, g(c, "id"))?;
        audit_s(db, actor, "customer", g(c, "id"), "pool", "待跟进", "蓄水池", &format!("{}天未跟进自动进公共池", wd))?;
        reclaimed += 1;
    }
    crate::v25::notify_pool_entry(db, gl, &V::Null, &pooled, &pooled_ids, crate::v25::POOL_PUBLIC, &format!("超过 {} 天没跟进，自动进了公共池", wd));
    Ok(json!({"warned": warned, "reclaimed": reclaimed, "warnDays": num(warn_days)}))
}

/* ---------- in-DB backups ---------- */
/// every column that points at an uploaded file; a file referenced from any of them is never cleaned up
pub const PHOTO_REFS: &str = "SELECT photo_key FROM deliveries WHERE photo_key IS NOT NULL UNION SELECT proof_key FROM payments WHERE proof_key IS NOT NULL
 UNION SELECT file_key FROM quote_versions WHERE file_key IS NOT NULL UNION SELECT file_key FROM design_versions WHERE file_key IS NOT NULL
 UNION SELECT key FROM attachments WHERE key IS NOT NULL UNION SELECT drawing_key FROM projects WHERE drawing_key IS NOT NULL UNION SELECT photo_key FROM acceptances WHERE photo_key IS NOT NULL UNION SELECT dv_accept_photo FROM customers WHERE dv_accept_photo IS NOT NULL";
pub const BACKUP_TABLES: [&str; 31] = ["quote_versions", "pool_claims", "users", "employees", "user_roles", "customers", "customer_stage_logs", "quotes", "payments", "followups", "deliveries", "settings", "audit", "photos", "projects", "project_nodes", "attachments", "project_handovers", "acceptances", "contracts", "measure_visits", "design_tasks", "design_versions", "design_handoffs", "quote_addons", "issues", "issue_logs", "transfer_requests", "refund_requests", "messages", "events"];
pub fn make_backup(db: &Db, kind: &str) -> R<V> {
    let mut tables = json!({});
    for t in BACKUP_TABLES {
        let r = if t == "photos" { db.all("SELECT key,cid,mime,size,by_id,created_at FROM photos", &[]) }
            else if t == "audit" { db.all("SELECT * FROM audit ORDER BY id DESC LIMIT 20000", &[]) }
            else { db.all(&format!("SELECT * FROM {}", t), &[]) };
        if let Ok(rows) = r { set(&mut tables, t, V::Array(rows)); }
    }
    let dump = json!({"app": "keflow", "at": now_cn(), "kind": kind, "tables": tables});
    let text = stringify(&dump);
    let mut at = now_cn();
    let payload = b64(&gzip(text.as_bytes()));
    let enc = "gzip";
    let mut attempt = 0;
    loop {
        match db.run("INSERT INTO backups(at,kind,bytes,json,enc,raw) VALUES(?,?,?,?,?,?)", &p![at, kind, payload.len(), payload, enc, jlen(&text)]) {
            Ok(_) => break,
            Err(e) => {
                if attempt >= 2 || !rtest("(?i)UNIQUE|constraint", &e) { return Err(e); }
                std::thread::sleep(std::time::Duration::from_millis(1100));
                at = now_cn();
            }
        }
        attempt += 1;
    }
    db.run("DELETE FROM backups WHERE at NOT IN (SELECT at FROM backups ORDER BY at DESC LIMIT 14)", &[])?;
    Ok(json!({"at": at, "bytes": payload.len(), "raw": jlen(&text), "enc": enc}))
}

/// scheduled(): pool job + trash purge + in-DB backup + orphan photo cleanup
pub fn scheduled(db: &Db, gl: &mut Glob) -> R<()> {
    run_pools(db, gl, &json!({"id": null, "name": "系统"}))?;
    if let Ok(old) = db.all("SELECT id FROM customers WHERE deleted_at IS NOT NULL AND deleted_at < ?", &p![trash_cut(TRASH_DAYS)]) {
        if !old.is_empty() { let ids: Vec<V> = old.iter().map(|r| g(r, "id").clone()).collect(); let _ = purge_customer_ids(db, &ids); }
    }
    let _ = make_backup(db, "auto");
    // photos.created_at 存的是 now_cn()（+08:00），比较也用 +08:00 格式
    let cut_cn = format!("{}+08:00", &iso(now_ms() - 2 * 86400_000 + 8 * 3600_000)[..19]);
    let _ = db.run(&format!("DELETE FROM photos WHERE created_at < ? AND key NOT IN ({})", PHOTO_REFS), &p![cut_cn]);
    Ok(())
}

#[cfg(test)]
mod purge_tests {
    use super::*;
    use std::io::Write;

    fn test_db(tag: &str) -> (Db, String) {
        let path = std::env::temp_dir().join(format!("keflow-purge-{}-{}.db", tag, now_ms()));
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
    fn one(db: &Db, sql: &str) -> i64 {
        db.one(sql, &[]).unwrap().get("n").and_then(|v| v.as_i64()).unwrap_or(0)
    }

    #[test]
    fn purge_cascade_removes_all_customer_rows() {
        let (db, path) = test_db("a");
        let now = now_cn();
        db.run("INSERT INTO customers(id,name,created_at,updated_at) VALUES(1,'测试客户',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO projects(id,customer_id,name,stage,created_at,updated_at,drawing_key) VALUES(10,1,'P','安装','','','pk-draw')", &[]).unwrap();
        db.run("INSERT INTO issues(id,project_id,customer_id,type,descr,created_at,updated_at) VALUES(20,10,1,'missing_hw','d','','')", &[]).unwrap();
        db.run("INSERT INTO issue_logs(issue_id,action,created_at) VALUES(20,'create','')", &[]).unwrap();
        db.run("INSERT INTO attachments(entity,entity_id,kind,key,created_at) VALUES('issue',20,'photo','pk-issue','')", &[]).unwrap();
        db.run("INSERT INTO attachments(entity,entity_id,kind,key,created_at) VALUES('project',10,'photo','pk-projatt','')", &[]).unwrap();
        db.run("INSERT INTO attachments(entity,entity_id,kind,key,created_at) VALUES('customer',1,'photo','pk-custatt','')", &[]).unwrap();
        db.run("INSERT INTO factory_orders(id,project_id,customer_id,created_at,updated_at) VALUES(30,10,1,'','')", &[]).unwrap();
        db.run("INSERT INTO arrivals(order_id,project_id,created_at) VALUES(30,10,'')", &[]).unwrap();
        db.run("INSERT INTO attachments(entity,entity_id,kind,key,created_at) VALUES('factory_order',30,'photo','pk-fo','')", &[]).unwrap();
        db.run("INSERT INTO parts(project_id,order_id,issue_id,name,created_at,updated_at) VALUES(10,30,20,'n','','')", &[]).unwrap();
        db.run("INSERT INTO design_tasks(id,customer_id,project_id,title,created_at,updated_at) VALUES(40,1,10,'t','','')", &[]).unwrap();
        db.run("INSERT INTO design_versions(task_id,version,file_key,created_at) VALUES(40,1,'pk-dv','')", &[]).unwrap();
        db.run("INSERT INTO design_handoffs(id,customer_id,project_id,kind,created_at) VALUES(50,1,10,'sale_to_scheme','')", &[]).unwrap();
        db.run("INSERT INTO attachments(entity,entity_id,kind,key,created_at) VALUES('design_handoff',50,'photo','pk-dh','')", &[]).unwrap();
        db.run("INSERT INTO quote_sheets(id,customer_id,project_id,created_at,updated_at) VALUES(60,1,10,'','')", &[]).unwrap();
        db.run("INSERT INTO quote_sheet_items(sheet_id,space,name,created_at) VALUES(60,'s','n','')", &[]).unwrap();
        db.run("INSERT INTO quote_addons(customer_id,project_id,title,requested_at,created_at) VALUES(1,10,'a','','')", &[]).unwrap();
        db.run("INSERT INTO quote_versions(customer_id,version,created_at,file_key) VALUES(1,1,'','pk-qv')", &[]).unwrap();
        db.run("INSERT INTO quotes(customer_id,created_at) VALUES(1,'')", &[]).unwrap();
        db.run("INSERT INTO payments(customer_id,created_at,proof_key) VALUES(1,'','pk-pay')", &[]).unwrap();
        db.run("INSERT INTO refund_requests(customer_id,project_id,amount,requested_at,created_at) VALUES(1,10,1,'','')", &[]).unwrap();
        db.run("INSERT INTO contracts(customer_id,project_id,created_at,updated_at) VALUES(1,10,'','')", &[]).unwrap();
        db.run("INSERT INTO measure_visits(customer_id,project_id,created_at) VALUES(1,10,'')", &[]).unwrap();
        db.run("INSERT INTO tasks(id,customer_id,project_id,factory_order_id,title,created_at,updated_at) VALUES(70,1,10,30,'t','','')", &[]).unwrap();
        db.run("INSERT INTO tasks(id,customer_id,title,created_at,updated_at) VALUES(71,1,'t2','','')", &[]).unwrap();
        db.run("INSERT INTO task_logs(task_id,at,action) VALUES(70,'','a')", &[]).unwrap();
        db.run("INSERT INTO task_logs(task_id,at,action) VALUES(71,'','a')", &[]).unwrap();
        db.run("INSERT INTO messages(to_id,kind,title,event_key,created_at,customer_id,project_id,issue_id) VALUES(1,'k','t','e','',1,10,20)", &[]).unwrap();
        db.run("INSERT INTO events(entity,action,created_at,customer_id,project_id) VALUES('issue','a','',1,10)", &[]).unwrap();
        db.run("INSERT INTO deliveries(customer_id,created_at,photo_key) VALUES(1,'','pk-del')", &[]).unwrap();
        db.run("INSERT INTO followups(customer_id,at,created_at) VALUES(1,'','')", &[]).unwrap();
        db.run("INSERT INTO customer_stage_logs(customer_id,stage,started_at,created_at) VALUES(1,'新增客户','','')", &[]).unwrap();
        db.run("INSERT INTO pool_claims(customer_id,pool,user_id,requested_at) VALUES(1,'蓄水池',1,'')", &[]).unwrap();
        db.run("INSERT INTO project_nodes(project_id,kind,created_at) VALUES(10,'k','')", &[]).unwrap();
        db.run("INSERT INTO project_handovers(project_id,checklist_json,created_at) VALUES(10,'{}','')", &[]).unwrap();
        db.run("INSERT INTO acceptances(project_id,result,created_at,photo_key) VALUES(10,'ok','','pk-acc')", &[]).unwrap();
        for k in ["pk-draw", "pk-issue", "pk-projatt", "pk-custatt", "pk-fo", "pk-dv", "pk-dh", "pk-qv", "pk-pay", "pk-del", "pk-acc", "pk-cust"] {
            db.run("INSERT INTO photos(key,b64,created_at,cid) VALUES(?,?,?,1)", &p![k, "x", ""]).unwrap();
        }
        // 另一个客户的数据不能受影响
        db.run("INSERT INTO customers(id,name,created_at,updated_at) VALUES(2,'别的客户',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO projects(id,customer_id,name,stage,created_at,updated_at) VALUES(11,2,'P2','安装','','')", &[]).unwrap();
        db.run("INSERT INTO tasks(id,customer_id,project_id,title,created_at,updated_at) VALUES(72,2,11,'t3','','')", &[]).unwrap();

        purge_customer_ids(&db, &[json!(1)]).unwrap();

        for t in ["issues", "issue_logs", "factory_orders", "arrivals", "parts", "design_tasks", "design_versions", "design_handoffs",
            "quote_sheets", "quote_sheet_items", "quote_addons", "quote_versions", "quotes", "payments", "refund_requests", "contracts",
            "measure_visits", "tasks", "task_logs", "messages", "events", "deliveries", "followups", "customer_stage_logs", "pool_claims",
            "project_nodes", "project_handovers", "acceptances", "projects"] {
            let n = if t == "tasks" { one(&db, "SELECT COUNT(*) n FROM tasks WHERE customer_id=1") } else if t == "projects" { one(&db, "SELECT COUNT(*) n FROM projects WHERE customer_id=1") } else { one(&db, &format!("SELECT COUNT(*) n FROM {}", t)) };
            assert_eq!(n, 0, "表 {} 还有残留", t);
        }
        assert_eq!(one(&db, "SELECT COUNT(*) n FROM attachments"), 0, "attachments 还有残留");
        assert_eq!(one(&db, "SELECT COUNT(*) n FROM photos WHERE cid=1 OR key LIKE 'pk-%'"), 0, "photos 还有残留");
        assert_eq!(one(&db, "SELECT COUNT(*) n FROM customers WHERE id=1"), 0);
        // 别的客户还在
        assert_eq!(one(&db, "SELECT COUNT(*) n FROM customers WHERE id=2"), 1);
        assert_eq!(one(&db, "SELECT COUNT(*) n FROM projects WHERE id=11"), 1);
        assert_eq!(one(&db, "SELECT COUNT(*) n FROM tasks WHERE id=72"), 1);
        let _ = std::fs::remove_file(path);
        let _ = std::io::stdout().flush();
    }
}
