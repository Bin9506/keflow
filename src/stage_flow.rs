//! v2.20 客户阶段状态机：12 步流程（新增 / 意向 / 提案 / 报价 / 定金 / 方案 / 深化 / 成交 / 下单 / 生产 / 交付 / 验收 + 无效池状态）、
//! 进入前守卫、下单 -> 生产强闸门、阶段历史、一键标记已下单（自动从成交进入下单）、
//! 启动/导入后的一次性阶段数据整理 init33（旧版阶段名 -> v2.20）/ init35（v2.19 十个阶段 -> v2.20 十二个阶段）与董事长角色整理 init319。
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

pub fn idx(name: &str) -> i64 { rank_of_stage(name).unwrap_or(0) }

/// 进入某阶段前不满足的条件（中文提示数组）；空数组表示可以进入
pub fn blockers_for(db: &Db, _me: &V, c: &V, to: &str) -> R<Vec<String>> {
    let cid = g(c, "id");
    let mut b: Vec<String> = vec![];
    let pre = stage_meta_of(to).map(|m| m.precheck).unwrap_or("none");
    match pre {
        "quote" => {
            let ok = n(g(c, "quote_amount")) > 0.0
                || truthy(&db.one("SELECT 1 x FROM quote_versions WHERE customer_id=? LIMIT 1", &p![cid])?)
                || truthy(&db.one("SELECT 1 x FROM quotes WHERE customer_id=? LIMIT 1", &p![cid])?)
                || truthy(&db.one("SELECT 1 x FROM quote_sheets WHERE customer_id=? LIMIT 1", &p![cid])?);
            if !ok { b.push("请先录入报价（报价金额 / 报价单 / 报价版本）再进入报价阶段".into()); }
        }
        "deposit_paid" => {
            let pc = db.one("SELECT COUNT(*) n FROM payments p WHERE p.customer_id=? AND p.kind='定金' AND p.amount>0 AND p.amount > COALESCE((SELECT SUM(r.amount) FROM refund_requests r WHERE r.payment_id=p.id AND r.status='executed'),0)+0.001", &p![cid])?;
            if n(g(&pc, "n")) < 1.0 { b.push("先在收款里记一笔定金，才能进入定金阶段".into()); }
        }
        "scheme_confirmed" => {
            let done = !s0(g(c, "scheme_done_at")).is_empty()
                || truthy(&db.one("SELECT 1 x FROM design_tasks WHERE customer_id=? AND COALESCE(kind,'scheme') IN ('scheme','') AND status IN ('confirmed','done') LIMIT 1", &p![cid])?);
            if !done { b.push("方案还没定稿 / 客户确认，不能进入方案阶段".into()); }
        }
        "detail_started" => {
            let ok = truthy(g(c, "detail_user_id")) || !s0(g(c, "detail_assigned_at")).is_empty()
                || truthy(&db.one("SELECT 1 x FROM design_tasks WHERE customer_id=? AND kind='detail' LIMIT 1", &p![cid])?);
            if !ok { b.push("请先指派深化设计师或建深化任务，再进入深化阶段".into()); }
        }
        "contract_active" => {
            let ok = truthy(&db.one("SELECT 1 x FROM contracts WHERE customer_id=? AND status IN ('active','changed','done') LIMIT 1", &p![cid])?);
            if !ok { b.push("请先录合同并生效，再进入成交阶段".into()); }
        }
        "order_placed" => {
            if s0(g(c, "order_placed_at")).is_empty() {
                if to == "下单" {
                    b.push("必须先完成下单（点「标记已下单」、抛工厂或建工厂订单）才能进入下单阶段".into());
                } else {
                    b.push("必须先完成下单（工厂订单至少到「已下单」，或点「标记已下单」）才能进入生产".into());
                }
            }
        }
        "acceptance" => {
            let ok = !s0(g(c, "dv_accept_date")).is_empty()
                || truthy(&db.one("SELECT 1 x FROM acceptances a JOIN projects pr ON pr.id=a.project_id WHERE pr.customer_id=? LIMIT 1", &p![cid])?);
            if !ok { b.push("请先登记验收记录（验收日期或验收单），再进入验收阶段".into()); }
        }
        _ => {}
    }
    Ok(b)
}

/// 校验从当前阶段改到 to 是否允许：Ok(true)=跳阶/回退，Ok(false)=前进一格，Err(Resp)=拒绝
pub fn validate(db: &Db, me: &V, c: &V, to: &str, reason: &str) -> R<Result<bool, Resp>> {
    if !STAGES.contains(&to) { return Ok(Err(bad400("阶段不合法"))); }
    let cur = st(g(c, "stage")).to_string();
    if cur == to { return Ok(Ok(false)); }
    let ci = idx(&cur); let ti = idx(to);
    let jump = ti != ci + 1;
    if jump {
        if !can(me, "cust.stage_correct") { return Ok(Err(bad("跳过阶段或回退需要「客户阶段跳阶 / 回退」权限", 403))); }
        if reason.trim().is_empty() { return Ok(Err(bad400("跳阶 / 回退必须填写原因"))); }
    }
    // 下单 -> 生产强闸门：去生产或跳过生产往后走，必须先有下单时间（正常路径是成交 -> 下单 -> 生产，跳阶权限也不能绕过）
    let prod_i = idx("生产");
    if ti >= prod_i && ci < prod_i && s0(g(c, "order_placed_at")).is_empty() {
        let bl = vec!["必须先完成下单（工厂订单至少到「已下单」，或点「标记已下单」）才能进入生产".to_string()];
        return Ok(Err(bad_x("必须先完成下单（工厂订单至少到「已下单」，或点「标记已下单」）才能进入生产", 400, json!({"blockers": bl}))));
    }
    if ti > ci {
        let bl = blockers_for(db, me, c, to)?;
        if !bl.is_empty() {
            return Ok(Err(bad_x(&bl[0], 400, json!({"blockers": bl}))));
        }
    }
    Ok(Ok(jump))
}

/// 校验通过后统一写库：阶段、stage_rank、max_rank、阶段起止日志、审计、到期节点自动完成
pub fn apply_transition(db: &Db, gl: &mut Glob, me: &V, c: &V, to: &str, reason: &str, jump: bool) -> R<()> {
    let id = g(c, "id");
    let from = st(g(c, "stage")).to_string();
    let ti = idx(to) as f64;
    let mr = n(g(c, "max_rank")).max(ti);
    db.run("UPDATE customers SET stage=?,stage_rank=?,max_rank=?,updated_at=? WHERE id=?", &p![to, num(ti), num(mr), now_cn(), id])?;
    let rtxt = if jump { format!("跳阶/回退：{}", reason.trim()) } else { reason.to_string() };
    audit(db, me, "customer", id, "stage", &json!(from), &json!(to), &json!(rtxt))?;
    log_stage_change(db, gl, id, &json!(to), me, None)?;
    crate::deadlines::auto_done_deadlines(db, id, ti as i64)?;
    if to == "下单" {
        // 进入下单阶段说明「下单」这件事已经完成：v2.19 留在成交阶段的下单节点一并标完成
        let _ = crate::deadlines::auto_done_node(db, id, "order");
    }
    Ok(())
}

/// 无效（终态池状态）的判定规则：生产及之前、且当前池允许；交付/验收后不可判无效
pub fn invalid_block(c: &V) -> Option<&'static str> {
    let cur = idx(st(g(c, "stage")));
    if cur == 0 { return Some("客户阶段不合法，不能判无效"); }
    if cur >= idx("交付") { return Some("交付 / 验收阶段的客户不能再判无效"); }
    let pool = st(g(c, "pool"));
    if !["正常", "待跟进", "蓄水池", "储备池"].contains(&pool) { return Some("这位客户的池状态不能判无效"); }
    None
}

/* ---------- 一次性整理：阶段数据（用于导入 / 恢复旧备份与启动兜底） ---------- */
fn rebuild_stage_meta(db: &Db) {
    let _ = db.exec("CREATE TABLE IF NOT EXISTS stage_meta (name TEXT PRIMARY KEY, sort INTEGER NOT NULL UNIQUE, is_win INTEGER NOT NULL DEFAULT 0, is_design INTEGER NOT NULL DEFAULT 0, precheck TEXT NOT NULL DEFAULT 'none', default_days INTEGER, color TEXT)");
    let _ = db.exec("DELETE FROM stage_meta");
    for (i, m) in STAGE_META.iter().enumerate() {
        let _ = db.run("INSERT OR REPLACE INTO stage_meta(name,sort,is_win,is_design,precheck,default_days,color) VALUES(?,?,?,?,?,?,?)",
            &p![m.key, (i + 1) as f64, if m.is_win { 1 } else { 0 }, if m.is_design { 1 } else { 0 }, m.precheck, m.default_days as f64, m.color]);
    }
}
fn scheme_marked(db: &Db) -> bool {
    matches!(db.one("SELECT v FROM settings WHERE k='v220_stage_scheme'", &[]), Ok(r) if s0(g(&r, "v")) == "2")
}
fn mark_scheme(db: &Db) -> R<()> {
    db.run("INSERT INTO settings(k,v) VALUES('v220_stage_scheme','2') ON CONFLICT(k) DO UPDATE SET v=excluded.v", &[])?;
    Ok(())
}
/// 旧版（v2.18 及以前）阶段名 -> v2.20 十二步：新增客户 -> 新增（保留独立的新增阶段），意向客户 -> 意向，……
/// 同时处理旧 max_rank（1..9 老口径）到新口径的映射，并写入 scheme 标记；第二次执行自动跳过。
pub fn init33(db: &Db) -> R<()> {
    if !db.table_exists("customers") { return Ok(()); }
    rebuild_stage_meta(db);
    let has_col = db.all("PRAGMA table_info(customers)", &[])?.iter().any(|r| st(g(r, "name")) == "order_placed_at");
    if !has_col { let _ = db.exec("ALTER TABLE customers ADD COLUMN order_placed_at TEXT"); }
    let _ = db.exec("CREATE INDEX IF NOT EXISTS idx_cust_stage_sort ON customers(stage)");
    let has_fo = db.table_exists("factory_orders");
    let old_in = "'新增客户','意向客户','方案报价','定金客户','方案深化','成交客户','深化下单','落地交付安装','已结案'";
    let mut has_old = n0(g(&db.one(&format!("SELECT COUNT(*) n FROM customers WHERE stage IN ({})", old_in), &[])?, "n")) > 0.0;
    if !has_old && db.table_exists("customer_stage_logs") { has_old = n0(g(&db.one(&format!("SELECT COUNT(*) n FROM customer_stage_logs WHERE stage IN ({})", old_in), &[])?, "n")) > 0.0; }
    if !has_old { has_old = truthy(g(&db.one("SELECT v FROM settings WHERE k='pool_stages' AND v='新增客户,意向客户,方案报价,定金客户,方案深化'", &[])?, "v")); }
    if has_old {
        db.begin()?;
        let r = (|| -> R<()> {
            db.run("UPDATE customers SET stage='新增' WHERE stage='新增客户'", &[])?;
            db.run("UPDATE customers SET stage='意向' WHERE stage='意向客户'", &[])?;
            db.run("UPDATE customers SET stage='报价' WHERE stage='方案报价'", &[])?;
            db.run("UPDATE customers SET stage='定金' WHERE stage='定金客户'", &[])?;
            db.run("UPDATE customers SET stage='方案' WHERE stage='方案深化' AND COALESCE(detail_user_id,0)=0 AND COALESCE(detail_assigned_at,'')='' AND COALESCE(detail_done_at,'')=''", &[])?;
            db.run("UPDATE customers SET stage='深化' WHERE stage='方案深化'", &[])?;
            db.run("UPDATE customers SET stage='成交' WHERE stage='成交客户'", &[])?;
            if has_fo {
                db.run("UPDATE customers SET order_placed_at=COALESCE(order_placed_at,(SELECT MIN(COALESCE(NULLIF(order_date,''),substr(created_at,1,10))) FROM factory_orders fo WHERE fo.customer_id=customers.id AND fo.status<>'exception')) WHERE order_placed_at IS NULL AND EXISTS(SELECT 1 FROM factory_orders fo WHERE fo.customer_id=customers.id AND fo.status<>'exception')", &[])?;
            }
            db.run("UPDATE customers SET stage='生产' WHERE stage='深化下单' AND order_placed_at IS NOT NULL", &[])?;
            db.run("UPDATE customers SET stage='成交' WHERE stage='深化下单'", &[])?;
            db.run("UPDATE customers SET stage='交付' WHERE stage='落地交付安装'", &[])?;
            db.run("UPDATE customers SET stage='验收' WHERE stage='已结案'", &[])?;
            if db.table_exists("customer_stage_logs") {
                db.run("UPDATE customer_stage_logs SET stage='新增' WHERE stage='新增客户'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='意向' WHERE stage='意向客户'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='报价' WHERE stage='方案报价'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='定金' WHERE stage='定金客户'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='深化' WHERE stage='方案深化'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='成交' WHERE stage='成交客户'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='生产' WHERE stage='深化下单' AND customer_id IN (SELECT id FROM customers WHERE stage IN ('生产','交付','验收'))", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='成交' WHERE stage='深化下单'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='交付' WHERE stage='落地交付安装'", &[])?;
                db.run("UPDATE customer_stage_logs SET stage='验收' WHERE stage='已结案'", &[])?;
            }
            // 旧 max_rank（1 新增客户 .. 9 已结案）映射到 v2.20 口径，并与当前阶段取大
            let rows = db.all("SELECT id,stage,max_rank FROM customers", &[])?;
            for row in &rows {
                let stg = s0(g(row, "stage"));
                let cur = rank_of_stage(&stg).unwrap_or(1);
                let old_mr = n(g(row, "max_rank")) as i64;
                let mut m = match old_mr {
                    1 => 1, 2 => 2, 3 => 4, 4 => 5,
                    5 => if stg == "深化" { 7 } else { 6 },
                    6 => 8,
                    7 => if matches!(stg.as_str(), "生产" | "交付" | "验收") { 10 } else { 8 },
                    8 => 11, 9 => 12, _ => cur,
                };
                if m < cur { m = cur; }
                db.run("UPDATE customers SET stage_rank=?, max_rank=? WHERE id=?", &p![num(cur as f64), num(m as f64), g(row, "id")])?;
            }
            db.run("UPDATE settings SET v='新增,意向,提案,报价,定金,方案,深化' WHERE k='pool_stages' AND v IN ('新增客户,意向客户,方案报价,定金客户,方案深化','意向,提案,报价,定金,方案,深化')", &[])?;
            mark_scheme(db)?;
            Ok(())
        })();
        match r { Ok(()) => { db.commit()?; } Err(e) => { db.rollback(); return Err(e); } }
    }
    db.run("INSERT OR IGNORE INTO settings(k,v) VALUES ('designer_board_stages','提案,报价,定金,方案,深化,下单')", &[])?;
    db.run("INSERT OR IGNORE INTO settings(k,v) VALUES ('deadline_remind_on','1')", &[])?;
    db.run("INSERT OR IGNORE INTO settings(k,v) VALUES ('deadline_remind_days','2')", &[])?;
    Ok(())
}

/// v2.20 一次性整理：把 v2.19 的十步（意向..验收，rank 1..10）迁到十二步（新增 + 下单）：
/// - 成交且已写下单时间（order_placed_at）的客户 -> 下单，并把当前未结束的阶段记录同步改为下单
/// - stage_rank 按新阶段重算；max_rank 从 v2.19 口径映射到新口径（1->2,2->3,...,7->8,8->10,9->11,10->12）并与当前阶段取大
/// - pool_stages 默认值补上「新增」；stage_meta 重建为十二阶段
/// 幂等：靠 settings.v220_stage_scheme=2 标记，第二次执行只重建 stage_meta 不重复偏移。
pub fn init35(db: &Db) -> R<()> {
    if !db.table_exists("customers") { return Ok(()); }
    rebuild_stage_meta(db);
    let has_col = db.all("PRAGMA table_info(customers)", &[])?.iter().any(|r| st(g(r, "name")) == "order_placed_at");
    if !has_col { let _ = db.exec("ALTER TABLE customers ADD COLUMN order_placed_at TEXT"); }
    if scheme_marked(db) { return Ok(()); }
    // 若还有 v2.18 及以前的旧阶段名（init33 未跑过），交给 init33 直接迁到十二步
    let old_in = "('新增客户','意向客户','方案报价','定金客户','方案深化','成交客户','深化下单','落地交付安装','已结案')";
    let has_old = n0(g(&db.one(&format!("SELECT COUNT(*) n FROM customers WHERE stage IN {}", old_in), &[])?, "n")) > 0.0;
    if has_old { return init33(db); }
    db.begin()?;
    let r = (|| -> R<()> {
        db.run("UPDATE customers SET stage='下单' WHERE stage='成交' AND COALESCE(order_placed_at,'')<>''", &[])?;
        if db.table_exists("customer_stage_logs") {
            db.run("UPDATE customer_stage_logs SET stage='下单' WHERE ended_at IS NULL AND stage='成交' AND customer_id IN (SELECT id FROM customers WHERE stage='下单')", &[])?;
        }
        let rows = db.all("SELECT id,stage,max_rank FROM customers", &[])?;
        for row in &rows {
            let stg = s0(g(row, "stage"));
            let cur = rank_of_stage(&stg).unwrap_or(1);
            let old_mr = n(g(row, "max_rank")) as i64;
            let mut m = match old_mr {
                1 => 2, 2 => 3, 3 => 4, 4 => 5, 5 => 6, 6 => 7, 7 => 8, 8 => 10, 9 => 11, 10 => 12, _ => cur,
            };
            if m < cur { m = cur; }
            db.run("UPDATE customers SET stage_rank=?, max_rank=? WHERE id=?", &p![num(cur as f64), num(m as f64), g(row, "id")])?;
        }
        db.run("UPDATE settings SET v='新增,意向,提案,报价,定金,方案,深化' WHERE k='pool_stages' AND v='意向,提案,报价,定金,方案,深化'", &[])?;
        mark_scheme(db)?;
        Ok(())
    })();
    match r { Ok(()) => { db.commit()?; } Err(e) => { db.rollback(); return Err(e); } }
    Ok(())
}

/// 董事长角色：内置角色由 BUILTIN_ROLES + DEFAULT_PERMS.chairman 自动生成；这里把已有董事长账号的员工档案岗位补齐，并记一次整理完成
pub fn init319(db: &Db) -> R<()> {
    if !db.table_exists("users") { return Ok(()); }
    if truthy(&db.one("SELECT v FROM settings WHERE k='v319_init'", &[])?) { return Ok(()); }
    if db.table_exists("employees") {
        let _ = db.run("INSERT OR IGNORE INTO employees(employee_no, name, user_id, position, status, created_at, updated_at) SELECT 'E' || printf('%04d', u.id), u.name, u.id, '董事长', CASE WHEN u.active=1 THEN 'active' ELSE 'leave' END, COALESCE(u.created_at,''), COALESCE(u.created_at,'') FROM users u WHERE u.role='chairman' AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id=u.id)", &[]);
    }
    db.run("INSERT INTO settings(k,v) VALUES('v319_init',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![now_cn()])?;
    println!("[v2.20] 阶段 12 步与董事长角色整理完成");
    Ok(())
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();

    /* 阶段状态：当前下一步、每个候选阶段能否进入与阻断原因 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/stage-state$", &p), m == "GET") {
        let c = load_customer(db, cx.gl, &me, &cap_n(&mm, 1))?;
        if !truthy(&c) { return o(bad("客户不存在或无权查看", 404)); }
        let cur = st(g(&c, "stage")).to_string();
        let ci = idx(&cur);
        let can_correct = can(&me, "cust.stage_correct");
        let mut cands: Vec<V> = vec![];
        for (i, name) in STAGES.iter().enumerate() {
            let ti = (i + 1) as i64;
            let jump = ti != ci + 1;
            let mut bl: Vec<String> = vec![];
            let mut hard = false;
            if *name == cur.as_str() { bl.push("当前阶段".into()); hard = true; }
            if *name != cur.as_str() && jump {
                if !can_correct { bl.push("跳过阶段或回退需要「客户阶段跳阶 / 回退」权限".into()); hard = true; }
                else { bl.push("跳阶 / 回退需要填写原因".into()); }
            }
            if ti >= idx("生产") && ci < idx("生产") && s0(g(&c, "order_placed_at")).is_empty() {
                bl.push("必须先完成下单才能进入生产".into()); hard = true;
            } else if ti > ci {
                for x in blockers_for(db, &me, &c, name)? { bl.push(x); hard = true; }
            }
            let ok = !hard;
            cands.push(json!({"stage": name, "sort": ti, "jump": jump, "ok": ok, "blockers": bl}));
        }
        let next = STAGES.get((ci.max(0)) as usize).cloned().unwrap_or("");
        let next_ok = ci >= 1 && ci < STAGES.len() as i64 && blockers_for(db, &me, &c, next).map(|b| b.is_empty()).unwrap_or(false);
        return o(json(json!({"current": cur, "current_sort": ci, "next": next, "next_ok": next_ok, "candidates": cands,
            "order_placed_at": g(&c, "order_placed_at"), "can_correct": can(&me, "cust.stage_correct")})));
    }

    /* 统一阶段推进接口 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/stage$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !can(&me, "cust.edit") { return o(bad("当前角色没有「修改客户资料」权限", 403)); }
        if !eq(g(&c, "owner_id"), g(&me, "id")) && !can(&me, "cust.edit_other") { return o(bad("只能改自己的客户", 403)); }
        let b = cx.body();
        let to = s0(g(&b, "to")).trim().to_string();
        let reason = s0(g(&b, "reason")).trim().to_string();
        let jump = match validate(db, &me, &c, &to, &reason)? { Ok(j) => j, Err(r) => return o(r) };
        apply_transition(db, cx.gl, &me, &c, &to, &reason, jump)?;
        return o(json(json!({"ok": true, "stage": to, "from": st(g(&c, "stage")), "jump": jump})));
    }

    /* 阶段用时历史：每一段起止、天数、操作人 + 当前阶段实时停留天数 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/stage-history$", &p), m == "GET") {
        let cid = cap_n(&mm, 1);
        let c = db.one("SELECT id,owner_id,scheme_user_id,detail_user_id,pool,quote_amount,deal_amount,paid_amount,stage FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或无权查看", 404)); }
        let can_open = truthy(&load_customer(db, cx.gl, &me, &cid)?);
        if !can_open && !cust_reach(db, &me, &c) { return o(bad("客户不存在或无权查看", 404)); }
        let today = day_cn(0.0);
        let day_of = |x: &str| jslice(x, 0, Some(10));
        let days = |a: &str, b: &str| -> i64 {
            match (date_parse(&day_of(a)), date_parse(&day_of(b))) { (Some(x), Some(y)) => ((y - x) / 86_400_000).max(0), _ => 0 }
        };
        let logs = db.all("SELECT id,stage,started_at,ended_at,actor_name FROM customer_stage_logs WHERE customer_id=? ORDER BY id", &p![cid])?;
        let mut rows: Vec<V> = vec![];
        for r in &logs {
            let end = g(r, "ended_at");
            let ended = !end.is_null() && !s0(end).is_empty();
            let end_s = if ended { s0(end) } else { today.clone() };
            rows.push(json!({"id": g(r, "id"), "stage": g(r, "stage"), "short": stage_short(st(g(r, "stage"))), "started_at": g(r, "started_at"),
                "ended_at": if ended { end.clone() } else { V::Null }, "days": days(&s0(g(r, "started_at")), &end_s), "current": !ended, "actor_name": g(r, "actor_name")}));
        }
        let cur = st(g(&c, "stage")).to_string();
        let cur_days = rows.iter().rev().find(|r| truthy(g(r, "current"))).map(|r| n(g(r, "days"))).unwrap_or(0.0);
        return o(json(json!({"customer_id": cid, "current": cur, "current_dwell_days": cur_days, "rows": rows})));
    }

    /* 标记已下单：写入 order_placed_at（只增不减），之后才能推进「生产」 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/place-order$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let role_ok = (can(&me, "cust.edit") && (eq(g(&c, "owner_id"), g(&me, "id")) || can(&me, "cust.edit_other")))
            || can(&me, "project.edit") || can(&me, "project.create") || can(&me, "issue.handle") || can(&me, "cust.assign_design");
        if !role_ok { return o(bad("没有标记下单的权限", 403)); }
        if !cust_reach(db, &me, &c) { return o(bad("这位客户不在你名下，不能修改", 403)); }
        if idx(st(g(&c, "stage"))) < idx("成交") { return o(bad400("客户还没到成交阶段，不需要标记下单")); }
        if !s0(g(&c, "order_placed_at")).is_empty() { return o(json(json!({"ok": true, "already": true, "order_placed_at": g(&c, "order_placed_at"), "stage": g(&c, "stage")}))); }
        let now = now_cn();
        let b = cx.body();
        let when = { let x = jslice(s0(g(&b, "order_date")).trim(), 0, Some(10)); if rtest(r"^\d{4}-\d{2}-\d{2}$", &x) && date_parse(&x).is_some() { x } else { now.clone() } };
        mark_order_placed(db, cx.gl, &me, g(&c, "id"), &when)?;
        audit(db, &me, "customer", &id, "place_order", &json!(""), &json!(when), &json!(s0(g(&b, "note"))))?;
        let fresh = db.one("SELECT stage FROM customers WHERE id=?", &p![id])?;
        return o(json(json!({"ok": true, "order_placed_at": when, "stage": g(&fresh, "stage")})));
    }
    let _ = mid;
    Ok(None)
}

/// 写入下单时间：只增不减（已有值不覆盖）；客户还在「成交」阶段时自动进入「下单」阶段（写阶段日志 + 审计，标记下单节点完成）
pub fn mark_order_placed(db: &Db, gl: &mut Glob, actor: &V, customer_id: &V, when: &str) -> R<()> {
    let w = if when.trim().is_empty() { now_cn() } else { when.to_string() };
    let before = db.one("SELECT stage FROM customers WHERE id=?", &p![customer_id])?.clone();
    db.run("UPDATE customers SET order_placed_at=COALESCE(order_placed_at,?), updated_at=? WHERE id=?", &p![w, now_cn(), customer_id])?;
    crate::deadlines::auto_done_node(db, customer_id, "order")?;
    if st(g(&before, "stage")) == "成交" {
        let cur = db.one("SELECT * FROM customers WHERE id=?", &p![customer_id])?;
        if truthy(&cur) {
            apply_transition(db, gl, actor, &cur, "下单", "完成下单自动进入下单阶段", false)?;
        }
    }
    Ok(())
}
/// 由项目 id 找客户并写下单时间（抛工厂 / 工厂订单推进时用）
pub fn mark_order_placed_by_project(db: &Db, gl: &mut Glob, actor: &V, project_id: &V, when: &str) -> R<()> {
    let cid = g(&db.one("SELECT customer_id FROM projects WHERE id=?", &p![project_id]).unwrap_or(V::Null), "customer_id").clone();
    if truthy(&cid) { mark_order_placed(db, gl, actor, &cid, when)?; }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_db(tag: &str) -> (Db, String) {
        let path = std::env::temp_dir().join(format!("keflow-stageflow-{}-{}.db", tag, now_ms()));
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

    #[test]
    fn init33_maps_old_stages_without_losing_customers() {
        let (db, path) = test_db("m");
        let now = now_cn();
        let olds: [(i64, &str, i64, Option<i64>); 9] = [
            (1, "新增客户", 1, None), (2, "意向客户", 2, None), (3, "方案报价", 3, None), (4, "定金客户", 4, None),
            (5, "方案深化", 5, None), (6, "方案深化", 5, Some(4)), (7, "成交客户", 6, None), (8, "深化下单", 7, None), (9, "落地交付安装", 8, None),
        ];
        for (id, st, mr, du) in olds {
            db.run("INSERT INTO customers(id,name,stage,max_rank,detail_user_id,pool,created_at,updated_at) VALUES(?,?,?,?,?, '正常', ?, ?)",
                &p![id, format!("客户{}", id), st, mr, du.map(|x| json!(x)).unwrap_or(V::Null), now, now]).unwrap();
        }
        db.run("INSERT INTO customers(id,name,stage,max_rank,pool,created_at,updated_at) VALUES(10,'下单有单','深化下单',7,'正常',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO customers(id,name,stage,max_rank,pool,created_at,updated_at) VALUES(11,'已结案老','已结案',9,'正常',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO projects(id,customer_id,name,stage,status,created_at,updated_at) VALUES(1,10,'P','ordered','active',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO factory_orders(project_id,customer_id,status,order_date,created_at,updated_at) VALUES(1,10,'ordered','2026-12-20',?,?)", &p![now, now]).unwrap();
        // 迁移 033 已在建测试库时把空表跑过；此时旧值是新写进来的 → init33 模拟导入旧备份后的整理
        init33(&db).unwrap();
        let st_of = |id: i64| -> String { s0(g(&db.one("SELECT stage,order_placed_at,max_rank FROM customers WHERE id=?", &p![id]).unwrap(), "stage")) };
        let row = |id: i64| -> V { db.one("SELECT stage,order_placed_at,max_rank,stage_rank FROM customers WHERE id=?", &p![id]).unwrap() };
        assert_eq!(st_of(1), "新增", "旧新增客户 -> 新增（v2.20 恢复独立新增阶段）");
        assert_eq!(st_of(2), "意向");
        assert_eq!(st_of(3), "报价"); assert_eq!(st_of(4), "定金");
        assert_eq!(st_of(5), "方案", "未指派深化的方案深化 -> 方案");
        assert_eq!(st_of(6), "深化", "已指派深化的方案深化 -> 深化");
        assert_eq!(st_of(7), "成交");
        assert_eq!(st_of(8), "成交", "无工厂订单的深化下单 -> 成交");
        assert_eq!(st_of(9), "交付"); assert_eq!(st_of(11), "验收");
        let r10 = row(10);
        assert_eq!(s0(g(&r10, "stage")), "生产");
        assert_eq!(s0(g(&r10, "order_placed_at")), "2026-12-20");
        assert_eq!(n(g(&r10, "max_rank")), 10.0);
        assert_eq!(n(g(&r10, "stage_rank")), 10.0);
        assert!(g(&row(8), "order_placed_at").is_null());
        assert_eq!(n(g(&row(7), "max_rank")), 8.0);
        assert_eq!(n(g(&row(5), "max_rank")), 6.0);
        assert_eq!(n(g(&row(1), "stage_rank")), 1.0);
        assert_eq!(n(g(&row(11), "stage_rank")), 12.0);
        // init35 再跑一遍：已带 v220 标记，不得二次偏移
        init35(&db).unwrap();
        assert_eq!(n(g(&row(10), "max_rank")), 10.0);
        assert_eq!(n(g(&row(11), "stage_rank")), 12.0);
        // 第二遍幂等
        let before: Vec<String> = db.all("SELECT id,stage,COALESCE(order_placed_at,'') op,max_rank FROM customers ORDER BY id", &[]).unwrap().iter().map(|r| stringify(r)).collect();
        init33(&db).unwrap();
        let after: Vec<String> = db.all("SELECT id,stage,COALESCE(order_placed_at,'') op,max_rank FROM customers ORDER BY id", &[]).unwrap().iter().map(|r| stringify(r)).collect();
        assert_eq!(before, after);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn init35_migrates_v219_to_twelve_stages_and_keeps_data() {
        let (db, path) = test_db("v220m");
        let now = now_cn();
        // v2.19 十步口径（rank 1..10）写入各阶段客户
        let rows: [(i64, &str, i64, i64, Option<&str>); 6] = [
            (1, "意向", 1, 1, None),
            (2, "深化", 6, 7, None),
            (3, "成交", 7, 7, None),
            (4, "成交", 7, 7, Some("2027-01-01")),
            (5, "生产", 8, 8, Some("2026-12-20")),
            (6, "交付", 9, 9, Some("2026-12-01")),
        ];
        for (id, st, sr, mr, op) in rows {
            db.run("INSERT INTO customers(id,name,stage,stage_rank,max_rank,pool,order_placed_at,created_at,updated_at) VALUES(?,?,?,?,?,'正常',?,?,?)",
                &p![id, format!("客户{}", id), st, sr, mr, op.map(|x| json!(x)).unwrap_or(V::Null), now, now]).unwrap();
        }
        db.run("INSERT INTO customer_stage_logs(customer_id,stage,started_at,created_at) VALUES(4,'成交',?,?)", &p![now, now]).unwrap();
        db.run("INSERT INTO settings(k,v) VALUES('pool_stages','意向,提案,报价,定金,方案,深化') ON CONFLICT(k) DO UPDATE SET v=excluded.v", &[]).unwrap();
        init35(&db).unwrap();
        let st_of = |id: i64| -> String { s0(g(&db.one("SELECT stage,stage_rank,max_rank FROM customers WHERE id=?", &p![id]).unwrap(), "stage")) };
        let row = |id: i64| -> V { db.one("SELECT stage,stage_rank,max_rank FROM customers WHERE id=?", &p![id]).unwrap() };
        assert_eq!(st_of(1), "意向"); assert_eq!(n(g(&row(1), "stage_rank")), 2.0); assert_eq!(n(g(&row(1), "max_rank")), 2.0);
        assert_eq!(st_of(2), "深化"); assert_eq!(n(g(&row(2), "stage_rank")), 7.0); assert_eq!(n(g(&row(2), "max_rank")), 8.0, "旧 max_rank=7（到过成交）-> 8");
        assert_eq!(st_of(3), "成交", "成交未下单保持成交"); assert_eq!(n(g(&row(3), "stage_rank")), 8.0); assert_eq!(n(g(&row(3), "max_rank")), 8.0);
        assert_eq!(st_of(4), "下单", "成交且已下单 -> 下单"); assert_eq!(n(g(&row(4), "stage_rank")), 9.0); assert_eq!(n(g(&row(4), "max_rank")), 9.0);
        assert_eq!(st_of(5), "生产"); assert_eq!(n(g(&row(5), "stage_rank")), 10.0); assert_eq!(n(g(&row(5), "max_rank")), 10.0);
        assert_eq!(st_of(6), "交付"); assert_eq!(n(g(&row(6), "stage_rank")), 11.0); assert_eq!(n(g(&row(6), "max_rank")), 11.0);
        let open_log = db.one("SELECT stage FROM customer_stage_logs WHERE customer_id=4 AND ended_at IS NULL", &[]).unwrap();
        assert_eq!(s0(g(&open_log, "stage")), "下单");
        let ps = db.one("SELECT v FROM settings WHERE k='pool_stages'", &[]).unwrap();
        assert_eq!(s0(g(&ps, "v")), "新增,意向,提案,报价,定金,方案,深化");
        let metas = db.one("SELECT COUNT(*) n, MAX(sort) m FROM stage_meta", &[]).unwrap();
        assert_eq!(n(g(&metas, "n")), 12.0); assert_eq!(n(g(&metas, "m")), 12.0);
        // 幂等：第二次调用不变
        let before: Vec<String> = db.all("SELECT id,stage,stage_rank,max_rank FROM customers ORDER BY id", &[]).unwrap().iter().map(|r| stringify(r)).collect();
        init35(&db).unwrap();
        let after: Vec<String> = db.all("SELECT id,stage,stage_rank,max_rank FROM customers ORDER BY id", &[]).unwrap().iter().map(|r| stringify(r)).collect();
        assert_eq!(before, after);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn invalid_rules_and_order_gate() {
        let (db, path) = test_db("g");
        let now = now_cn();
        let admin = json!({"id": 1, "role": "admin", "name": "管理员", "perms": all_perms()});
        let sales = json!({"id": 3, "role": "sales", "name": "销售", "perms": norm_perms(&json!({}), g(DEFAULT_PERMS(), "sales"))});
        db.run("INSERT INTO customers(id,name,stage,pool,created_at,updated_at) VALUES(1,'甲','成交','正常',?,?)", &p![now, now]).unwrap();
        let c = db.one("SELECT * FROM customers WHERE id=1", &[]).unwrap();
        // 没写下单时间：管理员也进不了生产
        match validate(&db, &admin, &c, "生产", "").unwrap() { Ok(_) => panic!("应被下单闸门拦下"), Err(r) => assert_eq!(r.status, 400) }
        // 跳阶到交付也不能绕过下单闸门
        match validate(&db, &admin, &c, "交付", "跳过生产").unwrap() { Err(r) => assert_eq!(r.status, 400), Ok(_) => panic!("跳阶也不得绕过下单闸门") }
        // 没写下单时间，也进不了「下单」阶段
        match validate(&db, &admin, &c, "下单", "跳过").unwrap() { Err(r) => assert_eq!(r.status, 400), Ok(_) => panic!("没下单不得进下单阶段") }
        let mut gl = Glob::default();
        mark_order_placed(&db, &mut gl, &admin, &json!(1), "2027-01-01").unwrap();
        let c = db.one("SELECT * FROM customers WHERE id=1", &[]).unwrap();
        assert_eq!(s0(g(&c, "stage")), "下单", "标记已下单后自动从成交进入下单阶段");
        assert_eq!(s0(g(&c, "order_placed_at")), "2027-01-01");
        assert!(validate(&db, &admin, &c, "生产", "").unwrap().is_ok());
        // 下单 -> 生产 正常推进（一步），新增 -> 意向 正常推进
        let c_new = json!({"stage": "新增", "pool": "正常"});
        assert!(validate(&db, &admin, &c_new, "意向", "").unwrap().is_ok());
        // 销售不能跳阶
        match validate(&db, &sales, &c, "交付", "理由").unwrap() { Err(r) => assert_eq!(r.status, 403), Ok(_) => panic!("销售无跳阶权限") }
        // 无效：生产及之前可判，交付 / 验收不可
        let c_prod = json!({"stage": "生产", "pool": "正常"}); let c_deliv = json!({"stage": "交付", "pool": "正常"}); let c_acc = json!({"stage": "验收", "pool": "正常"});
        assert!(invalid_block(&c_prod).is_none()); assert!(invalid_block(&c_deliv).is_some()); assert!(invalid_block(&c_acc).is_some());
        let _ = std::fs::remove_file(path);
    }
}
