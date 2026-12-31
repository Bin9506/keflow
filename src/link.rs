//! v3.1 设计联动：设计交接卡 design_handoffs、报价增项 quote_addons、量房包、客户设计进度条、启动一次性整理 init31
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::messaging::{emit_event, notify, users_by_role};
use crate::p;
use crate::rt::*;

const HANDOFF_KINDS: [(&str, &str); 3] = [("sale_to_scheme", "销售 → 方案"), ("scheme_to_detail", "方案 → 深化"), ("detail_to_factory", "深化 → 工厂")];
fn hkind_label(k: &str) -> String { HANDOFF_KINDS.iter().find(|x| x.0 == k).map(|x| x.1.to_string()).unwrap_or_else(|| k.to_string()) }
fn reach_ok(db: &Db, me: &V, cid: &V) -> bool { !is_sales(me) || matches!(cust_reach_id(db, me, cid), Ok(Some(true))) }
fn add_days(base: &str, d: f64) -> String {
    chrono::NaiveDate::parse_from_str(&jslice(base, 0, Some(10)), "%Y-%m-%d")
        .map(|x| (x + chrono::Duration::days(d as i64)).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|_| day_cn(-d))
}
fn opt_num(v: &V) -> V { let f = n(v); if f.is_finite() && f > 0.0 { num(f.trunc()) } else { V::Null } }
fn next_code(db: &Db, table: &str, prefix: &str, now: &str) -> R<String> {
    let ym = jslice(now, 0, Some(7)).replacen('-', "", 1);
    let mx = db.one(&format!("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM {} WHERE code LIKE ?", table), &p![format!("{}{}%", prefix, ym)])?;
    Ok(format!("{}{}{}", prefix, ym, pad_start(&fstr(n0(g(&mx, "n")) + 1.0), 3, '0')))
}
fn next_design_code(db: &Db, now: &str) -> R<String> {
    let prefix = format!("SJ{}", jslice(now, 0, Some(7)).replacen('-', "", 1));
    let last = db.one("SELECT code FROM design_tasks WHERE code LIKE ? ORDER BY length(code) DESC, code DESC LIMIT 1", &p![format!("{}%", prefix)])?;
    let mut seqn = 1.0;
    if truthy(g(&last, "code")) { let k = n(&json!(jslice(&s(g(&last, "code")), jlen(&prefix) as i64, None))); if k > 0.0 { seqn = k + 1.0; } }
    Ok(format!("{}{}", prefix, pad_start(&fstr(seqn), 3, '0')))
}
fn mask_handoff(h: &V, see_amt: bool) -> V {
    let mut o_ = h.clone();
    let mut ch = jparse(&s0(g(h, "checklist_json"))).unwrap_or(json!({}));
    if !truthy(&ch) || !ch.is_object() { ch = json!({}); }
    if !see_amt {
        let qv = g(&ch, "quote_version").clone();
        if truthy(&qv) { set(&mut ch, "quote_version", json!({"version": g(&qv, "version"), "amount": V::Null})); }
        let qs = g(&ch, "quote_sheet").clone();
        if truthy(&qs) { set(&mut ch, "quote_sheet", json!({"version": g(&qs, "version"), "total_amount": V::Null})); }
        set(&mut ch, "addons_approved", V::Null);
    }
    set(&mut o_, "checklist", ch);
    if let Some(m) = o_.as_object_mut() { m.remove("checklist_json"); }
    o_
}
fn build_checklist(db: &Db, c: &V, kind: &str, proj_id: &V) -> R<V> {
    let cid = g(c, "id").clone();
    let mfiles = db.all("SELECT id,key,uploaded_name,mime,size,note FROM attachments WHERE entity='customer' AND kind='measure' AND entity_id=? ORDER BY id DESC LIMIT 30", &p![cid])?;
    let qv = db.one("SELECT version,amount,file_name,created_at FROM quote_versions WHERE customer_id=? ORDER BY version DESC,id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
    let qs = db.one("SELECT version,total_amount,status FROM quote_sheets WHERE customer_id=? ORDER BY id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
    let ad = db.one("SELECT COALESCE(SUM(amount),0) total, COUNT(*) n FROM quote_addons WHERE customer_id=? AND status='approved'", &p![cid])?;
    let finalv = db.one("SELECT dv.version,dv.file_key,t.confirmed_at,t.confirm_method FROM design_versions dv JOIN design_tasks t ON t.id=dv.task_id WHERE t.customer_id=? AND t.kind='scheme' AND dv.is_final=1 ORDER BY t.id DESC, dv.id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
    Ok(json!({
        "customer": {"name": g(c, "name"), "community": g(c, "community"), "house_type": g(c, "house_type"), "area": g(c, "area"), "style": g(c, "style"), "budget": g(c, "budget"), "note": g(c, "note"), "products": g(c, "products")},
        "jc_date": g(c, "jc_date"), "jc_user_id": g(c, "jc_user_id"),
        "measure_files": mfiles.iter().map(|f| json!({"id": g(f, "id"), "key": g(f, "key"), "name": g(f, "uploaded_name"), "note": g(f, "note"), "mime": g(f, "mime"), "size": g(f, "size")})).collect::<Vec<V>>(),
        "quote_version": if truthy(&qv) { json!({"version": g(&qv, "version"), "amount": g(&qv, "amount"), "file_name": g(&qv, "file_name")}) } else { V::Null },
        "quote_sheet": if truthy(&qs) { json!({"version": g(&qs, "version"), "total_amount": g(&qs, "total_amount"), "status": g(&qs, "status")}) } else { V::Null },
        "addons_approved": g(&ad, "total"), "addons_count": g(&ad, "n"),
        "final_version": if truthy(&finalv) { json!({"version": g(&finalv, "version"), "file_key": g(&finalv, "file_key"), "confirmed_at": g(&finalv, "confirmed_at"), "confirm_method": g(&finalv, "confirm_method")}) } else { V::Null },
        "kind": kind, "project_id": proj_id,
    }))
}

/// v2.18 一次性整理（settings.v218_init）：把已有「后端 hw」角色里不应有的销售权限清零（新增/编辑/删客户、报价、收款、建项目）。
/// 保留跟单、问题单、五金、看预算等跟单权限。只跑一次，之后管理员在角色里手动改的权限不再被覆盖。
pub fn init218(db: &Db) -> R<()> {
    if !db.table_exists("settings") { return Ok(()); }
    if let Some(row) = db.one("SELECT v FROM settings WHERE k='v218_init'", &[]).ok() {
        if truthy(g(&row, "v")) { return Ok(()); }
    }
    let row = db.one("SELECT v FROM settings WHERE k='roles'", &[]).unwrap_or(V::Null);
    let raw = s0(g(&row, "v"));
    if !raw.is_empty() {
        if let Ok(V::Array(mut arr)) = jparse(&raw) {
            let mut changed = false;
            for r in arr.iter_mut() {
                if s0(g(r, "key")) == "hw" {
                    if let Some(pm) = r.get_mut("perms").and_then(|x| x.as_object_mut()) {
                        for k in ["cust.create", "cust.edit", "cust.edit_other", "cust.del", "deal.quote", "deal.pay", "project.create", "cust.assign", "cust.pool"] {
                            pm.insert(k.to_string(), json!(0));
                        }
                        pm.insert("issue.handle".to_string(), json!(1));
                        pm.insert("issue.cost".to_string(), json!(1));
                        pm.insert("cust.see_budget".to_string(), json!(1));
                        changed = true;
                    }
                }
            }
            if changed {
                db.run("INSERT INTO settings(k,v) VALUES('roles',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![stringify(&V::Array(arr))])?;
            }
        }
    }
    db.run("INSERT INTO settings(k,v) VALUES('v218_init',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![now_cn()])?;
    Ok(())
}

/// 启动一次性整理（settings.v31_init）：只把「方案」「深化」两个已有角色的默认权限收紧
/// （不看客户金额、不改客户、不录报价收款、看预算、不看问题单金额），不改任何业务数据；管理员之后仍可在界面里改。
pub fn init31(db: &Db) -> R<()> {
    if !db.table_exists("settings") { return Ok(()); }
    if let Some(row) = db.one("SELECT v FROM settings WHERE k='v31_init'", &[]).ok() {
        if truthy(g(&row, "v")) { return Ok(()); }
    }
    let row = db.one("SELECT v FROM settings WHERE k='roles'", &[]).unwrap_or(V::Null);
    let raw = s0(g(&row, "v"));
    if !raw.is_empty() {
        if let Ok(V::Array(mut arr)) = jparse(&raw) {
            let mut changed = false;
            for r in arr.iter_mut() {
                let key = s0(g(r, "key"));
                if key == "scheme" || key == "detail" {
                    if let Some(pm) = r.get_mut("perms").and_then(|x| x.as_object_mut()) {
                        for (k, v) in [("cust.see_amount", 0), ("cust.edit", 0), ("cust.edit_other", 0), ("cust.create", 0), ("cust.phone", 0),
                            ("deal.quote", 0), ("deal.pay", 0), ("cust.pool", 0), ("cust.claim", 0), ("cust.del", 0),
                            ("project.advance", 0), ("project.correct", 0), ("project.drawing", 0), ("project.create", 0), ("issue.cost", 0)] {
                            pm.insert(k.to_string(), json!(v));
                        }
                        pm.insert("cust.see_budget".to_string(), json!(1));
                        changed = true;
                    }
                }
            }
            if changed {
                db.run("INSERT INTO settings(k,v) VALUES('roles',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![stringify(&V::Array(arr))])?;
            }
        }
    }
    db.run("INSERT INTO settings(k,v) VALUES('v31_init',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p![now_cn()])?;
    Ok(())
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let mname = s(g(&me, "name"));
    let see_amt = can(&me, "cust.see_amount");
    let qn = |k: &str| n0(&json!(cx.req.q(k).unwrap_or_default()));

    /* ============ 量房包（附件挂客户 entity='customer' kind='measure'） ============ */
    if let Some(mm) = rmatch(r"^/customers/(\d+)/measure-files$", &p) {
        let cid = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if m == "GET" {
            if !reach_ok(db, &me, &cid) { return o(bad("客户不存在或无权查看", 404)); }
            let rows = db.all("SELECT id,key,uploaded_name,mime,size,note,created_at FROM attachments WHERE entity='customer' AND kind='measure' AND entity_id=? ORDER BY id DESC", &p![cid])?;
            return o(json(json!({"rows": rows})));
        }
        if m == "POST" {
            if !reach_ok(db, &me, &cid) || !(can(&me, "cust.edit") || can(&me, "project.edit") || can(&me, "cust.assign_design") || can(&me, "issue.handle")) { return o(bad("没有给这位客户传量房包的权限", 403)); }
            let b = cx.body();
            let list: Vec<V> = if g(&b, "files").is_array() { arr(g(&b, "files")).iter().take(10).cloned().collect() }
                else if truthy(g(&b, "key")) { vec![b.clone()] } else { vec![] };
            if list.is_empty() { return o(bad400("请先上传量房包文件")); }
            let now = now_cn();
            let mut out: Vec<V> = vec![];
            for f in &list {
                let key = jslice(s0(g(f, "key")).trim(), 0, Some(200)); if key.is_empty() { continue; }
                let ph = db.one("SELECT key,mime,size,name FROM photos WHERE key=?", &p![key])?;
                if !truthy(&ph) { return o(bad400("文件不存在，请重新上传")); }
                let nm = { let x = s0(g(f, "name")); if x.is_empty() { s0(g(&ph, "name")) } else { x } };
                let note = jslice(s0(g(f, "note")).trim(), 0, Some(200));
                let r = db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('customer',?,'measure',?,?,?,?,?,?,?,?)",
                    &p![cid, V::Null, key, or(g(&ph, "mime"), json!("application/octet-stream")), or(g(&ph, "size"), json!(0)), sn(&note), mid, jslice(&nm, 0, Some(200)), now])?;
                out.push(json!({"id": rid(&r), "key": key, "name": nm}));
            }
            if out.is_empty() { return o(bad400("请先上传量房包文件")); }
            audit_s(db, &me, "customer", &cid, "measure_file", "", &format!("{} 份", out.len()), "")?;
            return o(json(json!({"ok": true, "rows": out})));
        }
    }
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/measure-files/(\d+)$", &p), m == "DELETE") {
        let cid = cap_n(&mm, 1); let aid = cap_n(&mm, 2);
        let c = db.one("SELECT id,owner_id FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !reach_ok(db, &me, &cid) || !(can(&me, "cust.edit") || can(&me, "project.edit") || can(&me, "cust.assign_design")) { return o(bad("没有删除量房包的权限", 403)); }
        db.run("DELETE FROM attachments WHERE id=? AND entity='customer' AND kind='measure' AND entity_id=?", &p![aid, cid])?;
        return o(json(json!({"ok": true})));
    }

    /* ============ 设计交接卡 ============ */
    if p == "/design-handoffs" && m == "GET" {
        let cidq = qn("customer_id");
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        if cidq != 0.0 {
            if !reach_ok(db, &me, &num(cidq)) { return o(bad("客户不存在或无权查看", 404)); }
            wh.push("h.customer_id=?".into()); args.push(num(cidq));
        } else if !can(&me, "cust.view_all") {
            wh.push("(h.to_user_id=? OR h.from_user_id=?)".into()); args.push(mid.clone()); args.push(mid.clone());
        }
        let kind = cx.req.qs("kind"); if !kind.is_empty() { wh.push("h.kind=?".into()); args.push(json!(kind)); }
        let rows = db.all(&format!("SELECT h.*, c.name customer_name FROM design_handoffs h LEFT JOIN customers c ON c.id=h.customer_id WHERE {} ORDER BY h.id DESC LIMIT 200", wh.join(" AND ")), &args)?;
        let out: Vec<V> = rows.into_iter().map(|h| mask_handoff(&h, see_amt)).collect();
        return o(json(json!({"rows": out})));
    }

    if p == "/design-handoffs" && m == "POST" {
        let b = cx.body();
        let cid = num(n0(g(&b, "customer_id")));
        let kind = s0(g(&b, "kind")).trim().to_string();
        if !HANDOFF_KINDS.iter().any(|x| x.0 == kind) { return o(bad400("交接类型不对")); }
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if is_sales(&me) && !cust_reach(db, &me, &c) { return o(bad("这位客户不在你名下，不能交接", 403)); }
        let is_scheme_designer = eq(g(&c, "scheme_user_id"), &mid);
        let allowed = match kind.as_str() {
            "sale_to_scheme" => can(&me, "cust.assign_design") || crate::v25::is_top(&me),
            "scheme_to_detail" => can(&me, "cust.assign_design") || is_scheme_designer || crate::v25::is_top(&me),
            _ => can(&me, "project.edit") || can(&me, "issue.handle") || crate::v25::is_top(&me) || is_scheme_designer,
        };
        if !allowed { return o(bad("当前角色没有发起这类交接的权限", 403)); }
        let to_uid = if n0(g(&b, "to_user_id")) > 0.0 { num(n0(g(&b, "to_user_id"))) } else { V::Null };
        let mut to_name = jslice(s0(g(&b, "to_name")).trim(), 0, Some(60));
        if kind != "detail_to_factory" {
            if !truthy(&to_uid) { return o(bad400("请选择接手的负责人")); }
            let u = db.one("SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", &p![to_uid])?;
            if !truthy(&u) { return o(bad400("接手的负责人不存在或已离职")); }
            to_name = s(g(&u, "name"));
        }
        let project_id = opt_num(g(&b, "project_id"));
        let note = jslice(s0(g(&b, "note")).trim(), 0, Some(500));
        let now = now_cn();
        let code = next_code(db, "design_handoffs", "JD", &now)?;
        let checklist = build_checklist(db, &c, &kind, &project_id)?;
        // 先建任务（拿到 task_id），再把 handoff 的 task_id 补上
        let mut task_id: V = V::Null;
        if kind != "detail_to_factory" && truthy(&to_uid) {
            let tkind = if kind == "sale_to_scheme" { "scheme" } else { "detail" };
            let src = if kind == "scheme_to_detail" { opt_num(g(&db.one("SELECT id FROM design_tasks WHERE customer_id=? AND (kind='scheme' OR kind IS NULL) ORDER BY id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null), "id")) } else { V::Null };
            let tcode = next_design_code(db, &now)?;
            let label = if tkind == "scheme" { "方案" } else { "深化" };
            let title = jslice(&format!("{} 的{}设计", s0(g(&c, "name")), label), 0, Some(100));
            let due = add_days(&day_cn(0.0), 5.0);
            let r = db.run("INSERT INTO design_tasks(code,customer_id,project_id,designer_id,title,status,due_at,accepted_at,finished_at,note,created_by,created_at,updated_at,kind,source_task_id,handoff_id,issue_id)\n              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                &p![tcode, cid, project_id, to_uid.clone(), title, "todo", due, V::Null, V::Null, sn(&note), mid.clone(), now, now,
                    tkind, src, V::Null, V::Null])?;
            task_id = rid(&r);
        }
        let r = db.run("INSERT INTO design_handoffs(code,customer_id,project_id,kind,from_user_id,from_name,to_user_id,to_name,task_id,checklist_json,note,status,created_at)\n              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            &p![code, cid, project_id, kind, mid.clone(), mname, to_uid.clone(), sn(&to_name), task_id.clone(), stringify(&checklist), sn(&note), "pending", now])?;
        let hid = rid(&r);
        if truthy(&task_id) { db.run("UPDATE design_tasks SET handoff_id=? WHERE id=?", &p![hid, task_id])?; }
        // 指派负责人（沿用 v2.8 的时间节点 + 铃铛 design_assign）
        if truthy(&to_uid) && kind == "sale_to_scheme" {
            db.run("UPDATE customers SET scheme_user_id=?,updated_at=? WHERE id=?", &p![to_uid, now, cid])?;
            let mut c2 = c.clone(); set(&mut c2, "scheme_user_id", to_uid.clone());
            let _ = crate::v28::on_assign(db, &me, &c2, "scheme", &to_uid);
        } else if truthy(&to_uid) && kind == "scheme_to_detail" {
            db.run("UPDATE customers SET detail_user_id=?,updated_at=? WHERE id=?", &p![to_uid, now, cid])?;
            let mut c2 = c.clone(); set(&mut c2, "detail_user_id", to_uid.clone());
            let _ = crate::v28::on_assign(db, &me, &c2, "detail", &to_uid);
        }
        if kind == "detail_to_factory" {
            let t = db.one("SELECT id FROM design_tasks WHERE customer_id=? AND kind='detail' ORDER BY id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
            if truthy(g(&t, "id")) { db.run("UPDATE design_handoffs SET task_id=? WHERE id=?", &p![g(&t, "id"), hid])?; }
        }
        if truthy(&to_uid) && !eq(&to_uid, &mid) {
            notify(db, &json!({"to_id": to_uid, "kind": "design_handoff", "customer_id": cid, "project_id": project_id, "title": format!("交接：{} · {}", s0(g(&c, "name")), hkind_label(&kind)),
                "body": format!("{} 发起交接{}", mname, if note.is_empty() { String::new() } else { format!("：{}", note) }), "next_step": "看交接卡", "event_key": format!("design_handoff:{}:{}:{}", s(&hid), s(&to_uid), now)}));
        }
        audit_s(db, &me, "customer", &cid, "design_handoff", "", &format!("{} → {}", hkind_label(&kind), to_name), &note)?;
        emit_event(db, &json!({"entity": "customer", "entity_id": cid, "customer_id": cid, "actor_id": mid, "actor_name": g(&me, "name"), "actor_role": g(&me, "role"),
            "action": "design_handoff", "summary": format!("设计交接：{} → {}", hkind_label(&kind), to_name), "to_val": to_name, "created_at": now}));
        return o(json(json!({"ok": true, "id": hid, "code": code, "task_id": task_id})));
    }

    if let (Some(mm), true) = (rmatch(r"^/design-handoffs/(\d+)/decision$", &p), m == "POST") {
        let hid = cap_n(&mm, 1);
        let h = db.one("SELECT * FROM design_handoffs WHERE id=?", &p![hid])?;
        if !truthy(&h) { return o(bad("交接卡不存在", 404)); }
        let is_to = eq(g(&h, "to_user_id"), &mid);
        if !is_to && !crate::v25::is_top(&me) { return o(bad("只有接收人（或管理员）可以处理这张交接卡", 403)); }
        if s0(g(&h, "status")) != "pending" { return o(bad400("这张交接卡已经处理过了")); }
        let b = cx.body();
        let accept = truthy(g(&b, "accept")) || s0(g(&b, "accept")) == "1";
        let note = jslice(s0(g(&b, "note")).trim(), 0, Some(300));
        if !accept && note.is_empty() { return o(bad400("退回请写明缺什么资料")); }
        let now = now_cn();
        let status = if accept { "accepted" } else { "rejected" };
        db.run("UPDATE design_handoffs SET status=?, reject_note=?, decided_at=?, decided_by=? WHERE id=?", &p![status, if accept { V::Null } else { json!(note) }, now, mid, hid])?;
        audit_s(db, &me, "design_handoff", &hid, if accept { "accept" } else { "reject" }, "pending", status, &note)?;
        if truthy(g(&h, "from_user_id")) && !eq(g(&h, "from_user_id"), &mid) {
            notify(db, &json!({"to_id": g(&h, "from_user_id"), "kind": "design_handoff_result", "customer_id": g(&h, "customer_id"),
                "title": format!("交接卡{}：{}", if accept { "已收到" } else { "被退回" }, s0(g(&h, "code"))),
                "body": if accept { format!("{} 已收到", mname) } else { format!("{} 退回：{}", mname, note) }, "next_step": "知悉",
                "event_key": format!("design_handoff_result:{}:{}", s(&hid), now)}));
        }
        return o(json(json!({"ok": true, "status": status})));
    }

    /* ============ 报价增项（变更单） ============ */
    if p == "/quote-addons" && m == "GET" {
        let cidq = qn("customer_id");
        let mut wh = vec!["1=1".to_string()]; let mut args: Vec<V> = vec![];
        if cidq != 0.0 {
            if !reach_ok(db, &me, &num(cidq)) { return o(bad("客户不存在或无权查看", 404)); }
            wh.push("a.customer_id=?".into()); args.push(num(cidq));
        } else if is_sales(&me) {
            wh.push("a.customer_id IN (SELECT id FROM customers WHERE owner_id=? OR scheme_user_id=? OR detail_user_id=?)".into());
            args.push(mid.clone()); args.push(mid.clone()); args.push(mid.clone());
        }
        let status = cx.req.qs("status"); if !status.is_empty() { wh.push("a.status=?".into()); args.push(json!(status)); }
        let rows = db.all(&format!("SELECT a.*, c.name customer_name FROM quote_addons a LEFT JOIN customers c ON c.id=a.customer_id WHERE {} ORDER BY a.id DESC LIMIT 300", wh.join(" AND ")), &args)?;
        let out: Vec<V> = rows.into_iter().map(|mut r| { if !see_amt { set(&mut r, "amount", V::Null); } r }).collect();
        return o(json(json!({"rows": out})));
    }

    if p == "/quote-addons" && m == "POST" {
        let b = cx.body();
        let cid = num(n0(g(&b, "customer_id")));
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !reach_ok(db, &me, &cid) { return o(bad("这位客户不在你名下，不能发增项申请", 403)); }
        let title = jslice(s0(g(&b, "title")).trim(), 0, Some(100));
        if title.is_empty() { return o(bad400("请填写增项项目")); }
        let amount = n(g(&b, "amount"));
        if !amount.is_finite() { return o(bad400("金额格式不对")); }
        let reason = jslice(s0(g(&b, "reason")).trim(), 0, Some(500));
        let src_raw = jslice(s0(g(&b, "source")).trim(), 0, Some(20));
        let source = if ["scheme", "detail", "customer", "sales"].contains(&src_raw.as_str()) { src_raw } else { s0(g(&me, "role")) };
        let now = now_cn();
        let code = next_code(db, "quote_addons", "ZJ", &now)?;
        let r = db.run("INSERT INTO quote_addons(code,customer_id,project_id,title,reason,amount,source,status,requested_by,requested_name,requested_at,task_id,created_at)\n              VALUES(?,?,?,?,?,?,?,'pending',?,?,?,?,?)",
            &p![code, cid, opt_num(g(&b, "project_id")), title, sn(&reason), num(r2(amount)), sn(&source), mid.clone(), mname, now, opt_num(g(&b, "task_id")), now])?;
        let id = rid(&r);
        audit_s(db, &me, "customer", &cid, "quote_addon", "", &title, &reason)?;
        if let Ok(mgrs) = users_by_role(db, &["admin", "owner", "manager"]) {
            for u in mgrs {
                notify(db, &json!({"to_id": g(&u, "id"), "kind": "quote_addon", "customer_id": cid, "title": format!("增项待审批：{} · {}", s0(g(&c, "name")), title),
                    "body": format!("{} 申请增项 ¥{}：{}", mname, fstr(r2(amount)), reason), "next_step": "审批",
                    "event_key": format!("quote_addon:{}:{}", s(&id), s(g(&u, "id")))}));
            }
        }
        return o(json(json!({"ok": true, "id": id, "code": code, "amount": if see_amt { num(r2(amount)) } else { V::Null }})));
    }

    if let (Some(mm), true) = (rmatch(r"^/quote-addons/(\d+)/approve$", &p), m == "POST") {
        let aid = cap_n(&mm, 1);
        let a = db.one("SELECT * FROM quote_addons WHERE id=?", &p![aid])?;
        if !truthy(&a) { return o(bad("增项单不存在", 404)); }
        let can_app = crate::v25::is_top(&me) || can(&me, "finance.approve") || has_role(&me, "manager") || has_role(&me, "owner") || has_role(&me, "admin");
        if !can_app { return o(bad("只有店长 / 管理员可以审批增项", 403)); }
        if s0(g(&a, "status")) != "pending" { return o(bad400("这条增项申请已经处理过了")); }
        let b = cx.body();
        let pv = g(&b, "approve");
        let approve = pv == &json!(true) || (pv.is_number() && n(pv) == 1.0) || pv.as_str() == Some("true") || pv.as_str() == Some("1");
        let note = jslice(s0(g(&b, "note")).trim(), 0, Some(300));
        if !approve && note.is_empty() { return o(bad400("驳回请写明原因")); }
        let now = now_cn();
        let status = if approve { "approved" } else { "rejected" };
        db.run("UPDATE quote_addons SET status=?, approved_by=?, approved_name=?, approved_at=?, approve_note=? WHERE id=?", &p![status, mid.clone(), mname, now, sn(&note), aid])?;
        audit_s(db, &me, "quote_addon", &aid, if approve { "approve" } else { "reject" }, "pending", status, &note)?;
        if truthy(g(&a, "requested_by")) {
            notify(db, &json!({"to_id": g(&a, "requested_by"), "kind": "quote_addon_result", "customer_id": g(&a, "customer_id"),
                "title": format!("增项{}：{}", if approve { "已批准" } else { "被驳回" }, s0(g(&a, "title"))),
                "body": if approve { format!("{} 批准了增项 ¥{}", mname, fstr(r2(n0(g(&a, "amount"))))) } else { format!("{} 驳回：{}", mname, note) },
                "next_step": "知悉", "event_key": format!("quote_addon_result:{}:{}", s(&aid), now)}));
        }
        return o(json(json!({"ok": true, "status": status})));
    }

    /* ============ 客户页「设计进度条」 ============ */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/design-progress$", &p), m == "GET") {
        let cid = cap_n(&mm, 1);
        let c = match load_customer(db, cx.gl, &me, &cid)? { x if truthy(&x) => x, _ => return o(bad("客户不存在或无权查看", 404)) };
        let today = day_cn(0.0);
        let now = now_cn();
        let un = |uid: &V| -> V { if truthy(uid) { or(g(&db.one("SELECT name FROM users WHERE id=?", &p![uid]).unwrap_or(V::Null), "name"), V::Null) } else { V::Null } };
        let day_between = |a: &str, b: &str| -> i64 { let d = |x: &str| date_parse(&jslice(x, 0, Some(10))).unwrap_or(0); ((d(b) - d(a)) / 86_400_000).max(0) };
        let mk = |key: &str, name: &str, status: &str, owner: V, started: String, due: String, note: String| -> V {
            let late = status != "done" && !due.is_empty() && jslice(&due, 0, Some(10)) < today;
            let days = if !started.is_empty() { day_between(&started, &today) } else { 0 };
            json!({"key": key, "name": name, "status": if late { "late" } else { status }, "owner": owner, "started_at": sn(&started), "due_at": sn(&due), "days": days, "overdue": late, "note": note})
        };
        let mut steps: Vec<V> = vec![];
        // 精尺
        let jc_done = truthy(g(&c, "jc_date"));
        steps.push(mk("measure", "精尺", if jc_done { "done" } else { "wait" }, un(g(&c, "jc_user_id")), String::new(), s0(g(&c, "jc_date")), s0(g(&c, "jc_date"))));
        // 方案任务（最新一条 kind='scheme' 或未分类）
        let stask = db.one("SELECT * FROM design_tasks WHERE customer_id=? AND (kind='scheme' OR kind IS NULL) ORDER BY id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
        let sst = s0(g(&stask, "status"));
        {
            let done = sst == "done" || sst == "confirmed";
            let doing = ["accepted", "in_progress", "confirm_pending", "revision"].contains(&sst.as_str()) || truthy(g(&c, "scheme_user_id"));
            let owner = if truthy(g(&stask, "designer_id")) { un(g(&stask, "designer_id")) } else { un(g(&c, "scheme_user_id")) };
            let started = { let a = s0(g(&c, "scheme_assigned_at")); if a.is_empty() { s0(g(&stask, "created_at")) } else { a } };
            let due = { let d = s0(g(&stask, "due_at")); if d.is_empty() && !started.is_empty() { add_days(&started, 5.0) } else { d } };
            steps.push(mk("scheme", "方案", if done { "done" } else if doing { "doing" } else { "wait" }, owner, started, due, sst.clone()));
        }
        // 客户确认
        {
            let stt = s0(g(&stask, "status"));
            let confirmed = stt == "confirmed" || stt == "done";
            let waiting = stt == "confirm_pending";
            let started = if waiting { s0(g(&stask, "updated_at")) } else { String::new() };
            let due = if waiting { add_days(&jslice(&now, 0, Some(10)), 2.0) } else { String::new() };
            let owner = un(g(&c, "owner_id"));
            let note = if confirmed { format!("{} · {}", s0(g(&stask, "confirmed_at")), s0(g(&stask, "confirm_method"))) } else if waiting { "等销售点客户已确认".into() } else { String::new() };
            steps.push(mk("confirm", "客户确认", if confirmed { "done" } else if waiting { "doing" } else { "wait" }, owner, started, due, note));
        }
        // 深化
        let dtask = db.one("SELECT * FROM design_tasks WHERE customer_id=? AND kind='detail' ORDER BY id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
        let dst = s0(g(&dtask, "status"));
        {
            let done = dst == "done";
            let doing = ["accepted", "in_progress", "confirm_pending", "confirmed", "revision"].contains(&dst.as_str()) || truthy(g(&c, "detail_user_id"));
            let owner = if truthy(g(&dtask, "designer_id")) { un(g(&dtask, "designer_id")) } else { un(g(&c, "detail_user_id")) };
            let started = { let a = s0(g(&c, "detail_assigned_at")); if a.is_empty() { s0(g(&dtask, "created_at")) } else { a } };
            let due = { let d = s0(g(&dtask, "due_at")); if d.is_empty() && !started.is_empty() { add_days(&started, 5.0) } else { d } };
            steps.push(mk("detail", "深化", if done { "done" } else if doing { "doing" } else { "wait" }, owner, started, due, dst.clone()));
        }
        // 下单 / 到货 / 安装 / 验收（客户交付四步 + 工厂订单）
        let fo = db.one("SELECT o.id,o.code,o.status,o.expected_at,o.order_date FROM factory_orders o JOIN projects p ON p.id=o.project_id WHERE p.customer_id=? AND o.status<>'exception' ORDER BY o.id DESC LIMIT 1", &p![cid]).unwrap_or(V::Null);
        {
            let done = truthy(g(&c, "dv_order_date")) || !g(&fo, "id").is_null();
            let started = { let x = s0(g(&c, "dv_order_date")); if x.is_empty() { s0(g(&fo, "order_date")) } else { x } };
            steps.push(mk("order", "下单", if done { "done" } else { "wait" }, V::Null, started, s0(g(&fo, "expected_at")), s0(g(&fo, "code"))));
        }
        let ship_done = truthy(g(&c, "dv_install_date")) || truthy(g(&c, "dv_ship_date"));
        steps.push(mk("ship", "到货 / 送货", if ship_done { "done" } else if truthy(g(&c, "dv_arrive_date")) { "doing" } else { "wait" }, V::Null, s0(g(&c, "dv_ship_date")), s0(g(&c, "dv_arrive_date")), String::new()));
        steps.push(mk("install", "安装", if truthy(g(&c, "dv_install_date")) { "done" } else { "wait" }, { let x = s0(g(&c, "dv_installer")); if x.is_empty() { V::Null } else { json!(x) } }, s0(g(&c, "dv_install_date")), s0(g(&c, "dv_install_date")), String::new()));
        steps.push(mk("accept", "验收", if truthy(g(&c, "dv_accept_date")) { "done" } else { "wait" }, V::Null, s0(g(&c, "dv_accept_date")), s0(g(&c, "dv_accept_date")), String::new()));
        return o(json(json!({"customer_id": cid, "steps": steps, "today": today})));
    }
    Ok(None)
}
