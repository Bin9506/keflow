//! Port of node-ref/src/timeline.js (GET /customers/:id/timeline — aggregated event stream).
#![allow(non_snake_case)]
use crate::contracts::strn;
use crate::customers::o;
use crate::p;
use crate::rt::*;

fn fnum(v: &V) -> f64 { let f = n(v); if f.is_finite() { f } else { 0.0 } }
/// num(n).toLocaleString("zh-CN", { maximumFractionDigits: 2 })
pub fn money(v: &V) -> String {
    let x = fnum(v);
    let mut a = x.abs();
    let h = a * 100.0;
    if (h * 2.0).fract() == 0.0 && h.fract() != 0.0 { a = h.round() / 100.0; } // exact tie: round half away from zero
    let f = format!("{:.2}", a);
    let (int, frac) = f.split_once('.').unwrap_or((&f, ""));
    let frac = frac.trim_end_matches('0');
    let mut g3 = String::new();
    for (i, ch) in int.chars().enumerate() { if i > 0 && (int.len() - i) % 3 == 0 { g3.push(','); } g3.push(ch); }
    let zero = int.chars().all(|c| c == '0') && frac.is_empty();
    format!("{}{}{}{}", if x < 0.0 && !zero { "-" } else { "" }, g3, if frac.is_empty() { "" } else { "." }, frac)
}
fn txt(v: &V, max: i64) -> String { strn(v, max) }
fn cut(v: &V, max: i64) -> String { txt(v, max).replacen('T', " ", 1) }
/// truthy value -> String(v), else ""
fn tv(v: &V) -> String { if truthy(v) { s(v) } else { String::new() } }
fn jn(parts: &[String], sep: &str) -> String { parts.iter().filter(|x| !x.is_empty()).cloned().collect::<Vec<_>>().join(sep) }
fn orx(v: &V, d: &str) -> String { if truthy(v) { s(v) } else { d.to_string() } }
fn map_name(tbl: &[(&str, &str)], v: &V) -> String { match tbl.iter().find(|x| Some(x.0) == v.as_str()) { Some(x) => x.1.to_string(), None => tv(v) } }
fn wf_name(wf: &V, key: &V) -> String {
    if !truthy(key) { return String::new(); }
    let w = match jparse(&if truthy(wf) { s(wf) } else { "null".to_string() }) { Ok(w) => w, Err(_) => return s(key) };
    if truthy(&w) { if let Some(stages) = g(&w, "stages").as_array() {
        for x in stages {
            if x.is_null() { return s(key); } // x.key on null throws -> catch -> key
            if g(x, "key") == key && has(x, "key") { return tv(g(x, "name")); }
        }
    } }
    s(key)
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let mm = match rmatch(r"^/customers/(\d+)/timeline$", &cx.p) { Some(x) if cx.m == "GET" => x, _ => return Ok(None) };
    let cidv = cap_n(&mm, 1);
    let cid = n(&cidv);
    if cid == 0.0 { return o(bad400("客户 ID 不合法")); }
    let me = cx.me.clone();
    let db = cx.db;
    let c = db.one("SELECT id,owner_id,deleted_at,created_at FROM customers WHERE id=?", &p![cidv])?;
    if !truthy(&c) || truthy(g(&c, "deleted_at")) { return o(bad("客户不存在或无权查看", 404)); }
    let co = n(g(&c, "owner_id"));
    let allowed = truthy(g(g(&me, "perms"), "cust.view_all")) || co == n(g(&me, "id")) || arr(g(&me, "scope_ids")).iter().any(|x| n(x) == co);
    // v2.6: 时间轴并进了客户详情，能打开这位客户的人（含被指派的方案/深化、财务）都能看这条流，口径和客户详情一致
    if !allowed && !truthy(&crate::core::load_customer(db, cx.gl, &me, &cidv)?) { return o(bad("客户不存在或无权查看", 404)); }
    let mut limit = 0usize;
    if let Some(lr) = cx.req.q("limit") { if !lr.is_empty() {
        let l = n(&json!(lr));
        if !(l.is_finite() && l.fract() == 0.0) || l < 1.0 || l > 500.0 { return o(bad400("limit 取值应为 1-500 的整数")); }
        limit = l as usize;
    } }
    let q = |sql: &str| db.all(sql, &p![cidv]);
    let stage_logs = q("SELECT id,stage,started_at,ended_at,actor_name FROM customer_stage_logs WHERE customer_id=? ORDER BY id")?;
    let fus = q("SELECT f.id,f.at,f.method,f.content,f.next_action,u.name actor FROM followups f LEFT JOIN users u ON u.id=f.user_id WHERE f.customer_id=? ORDER BY f.id")?;
    let quotes = q("SELECT id,category,name,qty,amount,note,created_at FROM quotes WHERE customer_id=? ORDER BY id")?;
    let pays = q("SELECT id,pay_date,amount,method,kind,note,created_at FROM payments WHERE customer_id=? ORDER BY id")?;
    let contracts = q("SELECT ct.id,ct.code,ct.amount,ct.sign_date,ct.status,ct.note,ct.created_at,u.name actor FROM contracts ct LEFT JOIN users u ON u.id=ct.created_by WHERE ct.customer_id=? ORDER BY ct.id")?;
    let visits = q("SELECT v.id,v.visit_at,v.address,v.status,v.note,v.created_at,u.name actor FROM measure_visits v LEFT JOIN users u ON u.id=v.measurer_id WHERE v.customer_id=? ORDER BY v.id")?;
    let tasks = q("SELECT t.id,t.code,t.title,t.status,t.due_at,t.finished_at,t.note,t.created_at,u.name actor FROM design_tasks t LEFT JOIN users u ON u.id=t.designer_id WHERE t.customer_id=? ORDER BY t.id")?;
    let versions = q("SELECT dv.id,dv.task_id,dv.version,dv.note,dv.created_at,u.name actor,t.title task_title FROM design_versions dv JOIN design_tasks t ON t.id=dv.task_id LEFT JOIN users u ON u.id=dv.created_by WHERE t.customer_id=? ORDER BY dv.id")?;
    let nodes = q("SELECT n.id,n.kind,n.note,n.planned_at,n.done_at,n.from_stage,n.to_stage,n.created_at,n.actor_name,p.name project_name,p.workflow FROM project_nodes n JOIN projects p ON p.id=n.project_id WHERE p.customer_id=? ORDER BY n.id")?;
    let accepts = q("SELECT a.id,a.at,a.confirmed_by,a.result,a.has_legacy,a.legacy_note,a.created_at,a.by_name,p.name project_name FROM acceptances a JOIN projects p ON p.id=a.project_id WHERE p.customer_id=? ORDER BY a.id")?;
    let issues = q("SELECT i.id,i.type,i.descr,i.status,i.result,i.created_at,i.closed_at,cu.name creator,cl.name closer,p.name project_name FROM issues i JOIN projects p ON p.id=i.project_id LEFT JOIN users cu ON cu.id=i.created_by LEFT JOIN users cl ON cl.id=i.closed_by WHERE p.customer_id=? ORDER BY i.id")?;
    let transfers = db.all("SELECT id,from_name,to_name,reason,summary,status,scope_json,created_at,decided_at,created_by_name FROM transfer_requests ORDER BY id DESC LIMIT 500", &[])?;
    let audits = q("SELECT id,at,actor_name,action,from_val,to_val,reason FROM audit WHERE entity='customer' AND entity_id=? ORDER BY id")?;
    let users = db.all("SELECT id,name FROM users", &[])?;
    let delivers = q("SELECT id,at,times,kind,note,checker,created_at FROM deliveries WHERE customer_id=? ORDER BY id")?;

    let user_name = |id: &V| -> String {
        if id.is_null() || id.as_str() == Some("") { return String::new(); }
        match users.iter().find(|x| s(g(x, "id")) == s(id)) { Some(u) => tv(g(u, "name")), None => format!("用户#{}", s(id)) }
    };
    let mut used = vec![false; audits.len()];
    let mut take_audit = |action: &str, pred: &dyn Fn(&V) -> bool| -> String {
        for (i, a) in audits.iter().enumerate() {
            if g(a, "action").as_str() == Some(action) && !used[i] && pred(a) { used[i] = true; return tv(g(a, "actor_name")); }
        }
        String::new()
    };
    let phone = re(r"1[3-9]\d{9}");
    let mut ev: Vec<(String, String, V)> = vec![];
    let mut push = |at: &V, typ: &str, title: String, desc: String, actor: &str, rf: String| {
        if !truthy(at) { return; }
        let at = s(at);
        ev.push((at.clone(), rf.clone(), json!({"at": at, "type": typ, "title": title, "desc": phone.replace_all(&desc, "***********").to_string(), "actor": actor, "ref": rf})));
    };
    let first = |a: &V, b: &V| if truthy(a) { a.clone() } else { b.clone() };

    if !audits.iter().any(|a| g(a, "action").as_str() == Some("create")) { push(g(&c, "created_at"), "system", "客户录入".into(), "客户档案建立".into(), "", "customer:create".into()); }
    for r in &stage_logs {
        push(g(r, "started_at"), "stage", format!("进入阶段「{}」", s(g(r, "stage"))), if truthy(g(r, "ended_at")) { format!("阶段结束于 {}", cut(g(r, "ended_at"), 16)) } else { "当前所在阶段".into() }, &tv(g(r, "actor_name")), format!("stage:{}", s(g(r, "id"))));
    }
    for r in &fus {
        let desc = jn(&[txt(g(r, "content"), 300), if truthy(g(r, "next_action")) { format!("下一步：{}", txt(g(r, "next_action"), 200)) } else { String::new() }], "\n");
        push(g(r, "at"), "followup", format!("跟进 · {}", orx(g(r, "method"), "记录")), desc, &tv(g(r, "actor")), format!("followup:{}", s(g(r, "id"))));
    }
    for r in &quotes {
        let a = take_audit("quote", &|x| fnum(g(x, "to_val")) == fnum(g(r, "amount")) && txt(g(x, "reason"), 100) == txt(g(r, "name"), 100));
        let desc = jn(&[format!("¥{}", money(g(r, "amount"))), if truthy(g(r, "qty")) { format!("数量 {}", s(g(r, "qty"))) } else { String::new() }, txt(g(r, "note"), 200)], " · ");
        let nm = jn(&[tv(g(r, "category")), tv(g(r, "name"))], " ");
        push(g(r, "created_at"), "quote", format!("报价 · {}", if nm.is_empty() { "明细".to_string() } else { nm }), desc, &a, format!("quote:{}", s(g(r, "id"))));
    }
    for r in &pays {
        let a = take_audit("payment", &|x| fnum(g(x, "to_val")) == fnum(g(r, "amount")) && txt(g(x, "reason"), 50) == txt(g(r, "kind"), 50));
        let desc = jn(&[format!("¥{}", money(g(r, "amount"))), tv(g(r, "method")), txt(g(r, "note"), 200)], " · ");
        push(&first(g(r, "pay_date"), g(r, "created_at")), "payment", format!("收款 · {}", orx(g(r, "kind"), "收款")), desc, &a, format!("payment:{}", s(g(r, "id"))));
    }
    for r in &contracts {
        let desc = jn(&[format!("¥{}", money(g(r, "amount"))), map_name(&[("draft", "草稿"), ("active", "生效"), ("changed", "变更"), ("done", "完成"), ("cancelled", "已取消")], g(r, "status")),
            if truthy(g(r, "sign_date")) { format!("签订 {}", s(g(r, "sign_date"))) } else { String::new() }, txt(g(r, "note"), 200)], " · ");
        push(&first(g(r, "sign_date"), g(r, "created_at")), "contract", format!("合同 {}", if truthy(g(r, "code")) { s(g(r, "code")) } else { format!("#{}", s(g(r, "id"))) }), desc, &tv(g(r, "actor")), format!("contract:{}", s(g(r, "id"))));
    }
    for r in &visits {
        let desc = jn(&[txt(g(r, "address"), 120), txt(g(r, "note"), 200)], " · ");
        let stn = match map_name(&[("planned", "待量房"), ("done", "已完成"), ("cancelled", "已取消")], g(r, "status")) { x if x.is_empty() => s(g(r, "status")), x => x };
        push(&first(g(r, "visit_at"), g(r, "created_at")), "measure", format!("量房 · {}", stn), desc, &tv(g(r, "actor")), format!("measure:{}", s(g(r, "id"))));
    }
    for r in &tasks {
        let desc = jn(&[tv(g(r, "code")), if truthy(g(r, "due_at")) { format!("截止 {}", cut(g(r, "due_at"), 10)) } else { String::new() }, txt(g(r, "note"), 200)], " · ");
        push(g(r, "created_at"), "design", format!("设计任务 · {}", s(g(r, "title"))), desc, &tv(g(r, "actor")), format!("task:{}", s(g(r, "id"))));
        if truthy(g(r, "finished_at")) { push(g(r, "finished_at"), "design", format!("设计任务完成 · {}", s(g(r, "title"))), txt(g(r, "note"), 200), &tv(g(r, "actor")), format!("task-done:{}", s(g(r, "id")))); }
    }
    for r in &versions {
        push(g(r, "created_at"), "design", format!("方案版本 V{} · {}", s(g(r, "version")), s(g(r, "task_title"))), txt(g(r, "note"), 200), &tv(g(r, "actor")), format!("version:{}", s(g(r, "id"))));
    }
    for nd in &nodes {
        let kind = st(g(nd, "kind"));
        let base = match kind { "create" => "创建交付项目", "stage" => "交付阶段推进", "correct" => "交付阶段更正", "handover" => "交付交接", "close" => "交付结案", "note" => "现场备注", "shipping" => "送货", "install" => "安装", "drawing" => "确认图纸", _ => continue };
        let mut title = base.to_string();
        let (done, planned) = (truthy(g(nd, "done_at")), truthy(g(nd, "planned_at")));
        if kind == "shipping" || kind == "install" { title.push_str(if done { "完成" } else if planned { "计划" } else { "" }); }
        let (from, to) = (wf_name(g(nd, "workflow"), g(nd, "from_stage")), wf_name(g(nd, "workflow"), g(nd, "to_stage")));
        let desc = jn(&[txt(g(nd, "note"), 200), if !from.is_empty() && !to.is_empty() { format!("{} → {}", from, to) } else if !to.is_empty() { to } else { from },
            if planned && !done { format!("计划 {}", cut(g(nd, "planned_at"), 10)) } else { String::new() }, if done { format!("完成 {}", cut(g(nd, "done_at"), 16)) } else { String::new() }], " · ");
        let at = if done { g(nd, "done_at") } else if planned { g(nd, "planned_at") } else { g(nd, "created_at") };
        push(at, if kind == "drawing" { "design" } else { "install" }, title, desc, &tv(g(nd, "actor_name")), format!("node:{}", s(g(nd, "id"))));
    }
    for r in &delivers {
        push(&first(g(r, "at"), g(r, "created_at")), "install", format!("第 {} 次进场 · {}", orx(g(r, "times"), "1"), orx(g(r, "kind"), "交付")), txt(g(r, "note"), 200), &tv(g(r, "checker")), format!("delivery:{}", s(g(r, "id"))));
    }
    for r in &accepts {
        let desc = jn(&[if truthy(g(r, "project_name")) { format!("订单 {}", s(g(r, "project_name"))) } else { String::new() }, if truthy(g(r, "confirmed_by")) { format!("确认人 {}", s(g(r, "confirmed_by"))) } else { String::new() },
            if truthy(g(r, "has_legacy")) { format!("带遗留问题{}", if truthy(g(r, "legacy_note")) { format!("：{}", txt(g(r, "legacy_note"), 200)) } else { String::new() }) } else { String::new() }], " · ");
        push(&first(g(r, "at"), g(r, "created_at")), "acceptance", format!("验收 · {}", orx(g(r, "result"), "验收记录")), desc, &tv(g(r, "by_name")), format!("acceptance:{}", s(g(r, "id"))));
    }
    for r in &issues {
        let desc = jn(&[if truthy(g(r, "project_name")) { format!("订单 {}", s(g(r, "project_name"))) } else { String::new() }, txt(g(r, "descr"), 300)], " · ");
        let ty = crate::issues::type_label(&s(g(r, "type")));
        push(g(r, "created_at"), "issue", format!("售后问题 · {}", ty), desc, &tv(g(r, "creator")), format!("issue:{}", s(g(r, "id"))));
        if truthy(g(r, "closed_at")) { push(g(r, "closed_at"), "issue", format!("售后问题处理完成 · {}", ty), jn(&["已关闭".to_string(), txt(g(r, "result"), 200)], " · "), &tv(g(r, "closer")), format!("issue-closed:{}", s(g(r, "id")))); }
    }
    for r in &transfers {
        let sc = g(r, "scope_json").as_str().and_then(|x| jparse(x).ok()).unwrap_or(V::Null);
        if !(truthy(&sc) && arr(g(&sc, "customers")).iter().any(|x| n(x) == cid)) { continue; }
        let stn = match map_name(&[("pending", "待确认"), ("confirmed", "已确认"), ("rejected", "已拒绝"), ("cancelled", "已取消")], g(r, "status")) { x if x.is_empty() => s(g(r, "status")), x => x };
        let desc = jn(&[txt(g(r, "summary"), 200), txt(g(r, "reason"), 200), format!("状态：{}", stn)], " · ");
        push(g(r, "created_at"), "transfer", format!("责任转交 · {} → {}", orx(g(r, "from_name"), "原负责人"), orx(g(r, "to_name"), "接收人")), desc, &tv(g(r, "created_by_name")), format!("transfer:{}", s(g(r, "id"))));
    }
    // v2.6: 报价只有一份，录/改报价的痕迹在审计里；没被旧报价明细认领的 quote 审计也进时间轴
    for (i, a) in audits.iter().enumerate() {
        if g(a, "action").as_str() != Some("quote") || used[i] { continue; }
        let (fv, tvv) = (g(a, "from_val"), g(a, "to_val"));
        let desc = if truthy(fv) { format!("¥{} → ¥{}", money(fv), money(tvv)) } else { format!("¥{}", money(tvv)) };
        let rs = txt(g(a, "reason"), 100);
        push(g(a, "at"), "quote", if rs.starts_with("改报价") { rs } else { "录报价".to_string() }, desc, &tv(g(a, "actor_name")), format!("audit:{}", s(g(a, "id"))));
    }
    for a in &audits {
        let action = st(g(a, "action"));
        if ["followup", "quote", "payment", "delivery", "stage"].contains(&action) && !(action == "stage" && stage_logs.is_empty()) { continue; }
        let del = action.ends_with("_del");
        let title = if del { "删除记录".to_string() } else { match action { "create" => "客户录入".into(), "pool" => "池状态变更".into(), "assign" => "负责人变更".into(), "stage" => "阶段变更".into(), "trash" => "移入回收站".into(), "restore" => "从回收站恢复".into(), "purge" => "彻底删除".into(), "measure" => "精尺".into(), "deliver_step" => "交付进度".into(), "design_done" => "设计完成".into(), "design_undo" => "设计改回未完成".into(), "assign_design" => "指派方案 / 深化".into(), "design_handoff" => "设计交接".into(), "quote_addon" => "增项申请".into(), "measure_file" => "量房包".into(), _ => format!("记录 · {}", s(g(a, "action"))) } };
        let (fv, tvv) = (g(a, "from_val"), g(a, "to_val"));
        let mut desc = if action == "create" { format!("初始阶段「{}」", orx(tvv, "—")) }
            else if action == "pool" { jn(&[tv(fv), tv(tvv)], " → ") }
            else if action == "assign" { let (x, y) = (user_name(fv), user_name(tvv)); format!("{} → {}", if x.is_empty() { "未分配".to_string() } else { x }, if y.is_empty() { "未分配".to_string() } else { y }) }
            else if del { txt(g(a, "reason"), 200) }
            else { jn(&[txt(fv, 80), if truthy(tvv) && tvv != fv { format!("→ {}", txt(tvv, 80)) } else { String::new() }], " ") };
        let plain = ["measure", "deliver_step", "design_done", "design_undo", "assign_design", "design_handoff", "quote_addon", "measure_file"].contains(&action);
        if plain { desc = txt(g(a, "reason"), 300); }
        if truthy(g(a, "reason")) && !del && !plain { desc = jn(&[desc, format!("原因：{}", txt(g(a, "reason"), 200))], " · "); }
        push(g(a, "at"), "system", title, desc, &tv(g(a, "actor_name")), format!("audit:{}", s(g(a, "id"))));
    }
    let utf16 = |x: &str| x.encode_utf16().collect::<Vec<u16>>();
    ev.sort_by(|a, b| if a.0 == b.0 { if utf16(&a.1) < utf16(&b.1) { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater } } else if utf16(&a.0) < utf16(&b.0) { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Less });
    let total = ev.len();
    let see_amt = truthy(g(g(&me, "perms"), "cust.see_amount"));
    let amt = re(r"¥-?[\d,]+(\.\d+)?");
    let out: Vec<V> = ev.into_iter().take(if limit > 0 { limit } else { usize::MAX }).map(|x| {
        let mut v = x.2;
        if !see_amt { let d = amt.replace_all(&s(g(&v, "desc")), "¥***").to_string(); set(&mut v, "desc", json!(d)); }
        v
    }).collect();
    o(json(json!({"rows": out, "total": total})))
}
