//! v2.17：关键节点「客户确认留底」（报价定稿 / 深化图确认 / 安装验收，每个节点 1–4 张图片，复用 photos + attachments）
//! 以及「交付」顶栏入口用的交付进度总览（工厂下单 / 分批到货 / 安装验收）。
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

pub const CONF_NODES: [(&str, &str); 3] = [("quote", "报价定稿"), ("design", "深化图确认"), ("accept", "安装验收")];
pub const CONF_MAX: usize = 4;
fn node_label(k: &str) -> Option<&'static str> { CONF_NODES.iter().find(|x| x.0 == k).map(|x| x.1) }
fn nodes_of(db: &Db, cid: &V) -> R<V> {
    let rows = db.all("SELECT id,kind,key,mime,size,note,uploaded_by,uploaded_name,created_at FROM attachments WHERE entity='customer' AND entity_id=? AND kind IN ('confirm_quote','confirm_design','confirm_accept') ORDER BY id", &p![cid])?;
    let mut m = json!({});
    for (k, _) in CONF_NODES { set(&mut m, k, V::Array(vec![])); }
    for r in rows {
        let kd = s(g(&r, "kind"));
        if let Some(node) = kd.strip_prefix("confirm_") {
            if let Some(V::Array(a)) = m.get_mut(node) {
                a.push(json!({"id": g(&r, "id"), "key": g(&r, "key"), "mime": g(&r, "mime"), "size": g(&r, "size"), "note": g(&r, "note"),
                    "uploaded_by": g(&r, "uploaded_by"), "uploaded_name": g(&r, "uploaded_name"), "created_at": g(&r, "created_at")}));
            }
        }
    }
    Ok(m)
}
fn conf_resp(db: &Db, cid: &V) -> R<V> {
    let nodes = nodes_of(db, cid)?;
    let mut counts = json!({});
    for (k, _) in CONF_NODES { set(&mut counts, k, json!(arr(g(&nodes, k)).len())); }
    Ok(json!({"customer_id": cid, "nodes": nodes, "counts": counts, "max": CONF_MAX,
        "labels": {"quote": "报价定稿", "design": "深化图确认", "accept": "安装验收"},
        "order": ["quote", "design", "accept"]}))
}
fn can_write_conf(db: &Db, me: &V, c: &V) -> bool {
    if !crate::core::cust_reach(db, me, c) { return false; }
    crate::core::is_top(me) || can(me, "cust.edit") || can(me, "project.edit") || can(me, "project.create")
        || can(me, "cust.assign_design") || can(me, "issue.handle") || can(me, "deal.deliver")
}
fn stage_name(db: &Db, pr_wf: &V, stage: &str) -> String {
    let wf: V = match db.one("SELECT v FROM settings WHERE k='workflow'", &[]) { Ok(w) if truthy(g(&w, "v")) => jparse(&s(g(&w, "v"))).unwrap_or(V::Null), _ => V::Null };
    let mut stages: Vec<V> = vec![];
    if truthy(pr_wf) { if let Ok(pw) = jparse(&s(pr_wf)) { if g(&pw, "stages").is_array() { stages = arr(g(&pw, "stages")).to_vec(); } } }
    if stages.is_empty() && g(&wf, "stages").is_array() { stages = arr(g(&wf, "stages")).to_vec(); }
    match stages.iter().find(|x| eq(g(x, "key"), &json!(stage))) { Some(x) => s0(g(x, "name")), None => stage.to_string() }
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();

    /* ============ 关键节点客户确认留底 ============ */
    if let Some(mm) = rmatch(r"^/customers/(\d+)/confirmations$", &p) {
        let cid = cap_n(&mm, 1);
        let c = db.one("SELECT id,owner_id,scheme_user_id,detail_user_id,pool,quote_amount,deal_amount,paid_amount,deleted_at FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if m == "GET" {
            // 能打开这位客户、或本来就够得着他（项目 / 工单）的人可以看留底
            let can_open = truthy(&crate::core::load_customer(db, cx.gl, &me, &cid)?);
            if !can_open && !crate::core::cust_reach(db, &me, &c) { return o(bad("客户不存在或无权查看", 404)); }
            let mut r = conf_resp(db, &cid)?;
            set(&mut r, "can_edit", json!(can_write_conf(db, &me, &c)));
            return o(json(r));
        }
        if m == "POST" {
            if !can_write_conf(db, &me, &c) { return o(bad("没有给这位客户上传确认留底的权限", 403)); }
            let b = cx.body();
            let node = s0(g(&b, "node")).trim().to_string();
            let label = match node_label(&node) { Some(x) => x, None => return o(bad400("留底节点只能是 报价定稿 / 深化图确认 / 安装验收")) };
            let kind = format!("confirm_{}", node);
            let existing = arr(g(&nodes_of(db, &cid)?, &node)).len();
            let mut keys: Vec<String> = vec![];
            for k in arr(g(&b, "keys")).iter() { let x = jslice(&s0(k).trim(), 0, Some(200)); if !x.is_empty() && !keys.contains(&x) { keys.push(x); } }
            if keys.is_empty() { let one = jslice(&s0(g(&b, "key")).trim(), 0, Some(200)); if !one.is_empty() { keys.push(one); } }
            if keys.is_empty() { return o(bad400("请先选择要留底的图片")); }
            if existing + keys.len() > CONF_MAX { return o(bad400(&format!("「{}」最多留底 {} 张，现在已有 {} 张，最多再传 {} 张", label, CONF_MAX, existing, CONF_MAX - existing))); }
            let now = now_cn();
            let mut added = 0usize;
            for ks in &keys {
                let ph = db.one("SELECT key,mime,size,name,cid,by_id FROM photos WHERE key=?", &p![ks])?;
                if !truthy(&ph) { return o(bad400("图片不存在，请重新上传")); }
                let mimel = s0(g(&ph, "mime")).to_lowercase();
                let nm = s0(g(&ph, "name"));
                // S2：只收位图图片，SVG 一律拒绝（老数据里带 svg 的 key 也不收）
                if !mimel.starts_with("image/") || mimel.contains("svg") || rtest(r"(?i)\.svgz?$", &nm) || rtest(r"(?i)\.svgz?$", ks) {
                    return o(bad400("确认留底只支持 PNG / JPG 等图片，不支持 SVG"));
                }
                if mimel == "image/gif" || mimel == "image/heic" || mimel == "image/heif" { return o(bad400("确认留底只支持 PNG / JPG 等图片，请换一张图片")); }
                let by = g(&ph, "by_id");
                let pcid = g(&ph, "cid");
                let own_upload = by.is_number() && eq(by, &mid);
                let same_cust = pcid.is_number() && eq(pcid, &cid);
                if !own_upload && !same_cust { return o(bad400("图片不存在，请重新上传")); }
                if truthy(pcid) && !same_cust { return o(bad400("图片属于别的客户，请重新上传")); }
                let dup_here = truthy(&db.one("SELECT 1 x FROM attachments WHERE entity='customer' AND entity_id=? AND kind=? AND key=?", &p![cid, kind, ks])?);
                if dup_here { continue; }
                let dup_any = truthy(&db.one("SELECT 1 x FROM attachments WHERE key=? LIMIT 1", &p![ks])?);
                if dup_any { return o(bad400("这张图片已经用在别的地方了，请重新上传")); }
                if existing + added >= CONF_MAX { return o(bad400(&format!("「{}」最多留底 {} 张", label, CONF_MAX))); }
                db.run("INSERT INTO attachments(entity,entity_id,kind,version,key,mime,size,note,uploaded_by,uploaded_name,created_at) VALUES('customer',?,?,?,?,?,?,?,?,?,?)",
                    &p![cid, kind, V::Null, ks, or(g(&ph, "mime"), json!("image/jpeg")), or(g(&ph, "size"), json!(0)), sn(""), mid, or(g(&ph, "name"), json!("")), now])?;
                db.run("UPDATE photos SET cid=COALESCE(cid,?) WHERE key=?", &p![cid, ks])?;
                added += 1;
            }
            if added > 0 {
                let added_i = added as i64; audit_s(db, &me, "customer", &cid, "confirm_evidence", label, &format!("留底 {} 张", added_i), "")?;
            }
            let mut r = conf_resp(db, &cid)?;
            set(&mut r, "ok", json!(true));
            set(&mut r, "added", json!(added as i64));
            set(&mut r, "can_edit", json!(true));
            return o(json(r));
        }
        return o(bad("接口不存在", 404));
    }
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/confirmations/(\d+)$", &p), m == "DELETE") {
        let cid = cap_n(&mm, 1); let aid = cap_n(&mm, 2);
        let c = db.one("SELECT id,owner_id,scheme_user_id,detail_user_id,pool,quote_amount,deal_amount,paid_amount FROM customers WHERE id=? AND deleted_at IS NULL", &p![cid])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !can_write_conf(db, &me, &c) { return o(bad("没有删除这位客户确认留底的权限", 403)); }
        let att = db.one("SELECT id,kind,key FROM attachments WHERE id=? AND entity='customer' AND entity_id=? AND kind IN ('confirm_quote','confirm_design','confirm_accept')", &p![aid, cid])?;
        if !truthy(&att) { return o(bad("留底记录不存在", 404)); }
        db.run("DELETE FROM attachments WHERE id=?", &p![aid])?;
        let node = s(g(&att, "kind")).strip_prefix("confirm_").unwrap_or("").to_string();
        audit_s(db, &me, "customer", &cid, "confirm_evidence_del", node_label(&node).unwrap_or("留底"), "删除 1 张", "")?;
        let mut r = conf_resp(db, &cid)?;
        set(&mut r, "ok", json!(true));
        set(&mut r, "can_edit", json!(true));
        return o(json(r));
    }

    /* ============ 交付进度总览 ============ */
    if p == "/delivery/overview" && m == "GET" {
        let allowed = crate::core::is_top(&me) || ["project.view_all", "project.create", "project.edit", "project.advance", "project.assign",
            "project.close", "issue.handle", "issue.assign", "issue.review", "issue.close", "deal.deliver", "cust.view_all"].iter().any(|k| can(&me, k));
        if !allowed { return o(bad("当前角色没有查看看板交付进度的权限", 403)); }
        let view_all = can(&me, "project.view_all") || can(&me, "issue.view_all");
        let mut wh = vec!["p.status<>'cancelled'".to_string()];
        let mut args: Vec<V> = vec![];
        if !view_all {
            let ids = scope_user_ids(&me).unwrap_or_else(|| vec![mid.clone()]);
            let ph = qmarks(ids.len());
            wh.push(format!("(p.owner_id=? OR p.assignee_id=? OR p.created_by=? OR p.owner_id IN ({ph}) OR c.owner_id IN ({ph}) OR p.id IN (SELECT project_id FROM issues WHERE assignee_id=? OR created_by=?) OR p.id IN (SELECT project_id FROM project_handovers WHERE to_user_id=? AND status='pending'))"));
            args.push(mid.clone()); args.push(mid.clone()); args.push(mid.clone());
            args.extend(ids.clone()); args.extend(ids.clone());
            args.push(mid.clone()); args.push(mid.clone()); args.push(mid.clone());
        }
        let raw = db.all(&format!("SELECT p.id project_id,p.name project_name,p.stage,p.status,p.next_step,p.due_date,p.workflow,
          c.id customer_id,c.name customer_name,c.code customer_code,c.owner_id cowner,
          c.dv_order_date,c.dv_arrive_date,c.dv_ship_date,c.dv_install_date,c.dv_installer,c.dv_accept_date,c.dv_accept_photo,c.dv_issue,
          uo.name owner_name, ua.name assignee_name,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status<>'exception') fo_total,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status='pending') fo_pending,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status IN ('ordered','producing')) fo_making,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status='shipped') fo_shipped,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status='partial') fo_partial,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status IN ('arrived','done')) fo_arrived,
          (SELECT COUNT(*) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status='exception') fo_exception,
          (SELECT MIN(fo.expected_at) FROM factory_orders fo WHERE fo.project_id=p.id AND fo.status NOT IN ('arrived','done','exception') AND fo.expected_at IS NOT NULL AND fo.expected_at<>'') fo_expected,
          (SELECT COUNT(*) FROM arrivals a WHERE a.project_id=p.id) arr_batches,
          (SELECT MAX(a.arrived_at) FROM arrivals a WHERE a.project_id=p.id) arr_last,
          (SELECT COUNT(*) FROM parts pt WHERE pt.project_id=p.id AND pt.status NOT IN ('installed','cancelled')) open_parts,
          (SELECT COUNT(*) FROM issues i WHERE i.project_id=p.id AND i.status<>'closed') open_issues,
          (SELECT COUNT(*) FROM acceptances ac WHERE ac.project_id=p.id) acc_count,
          (SELECT MAX(ac.at) FROM acceptances ac WHERE ac.project_id=p.id) acc_last,
          (SELECT COUNT(*) FROM attachments at WHERE at.entity='customer' AND at.entity_id=c.id AND at.kind='confirm_accept') conf_accept
        FROM projects p JOIN customers c ON c.id=p.customer_id
        LEFT JOIN users uo ON uo.id=p.owner_id LEFT JOIN users ua ON ua.id=p.assignee_id
        WHERE {} ORDER BY CASE WHEN p.status='active' THEN 0 ELSE 1 END, p.id DESC LIMIT 500", wh.join(" AND ")), &args)?;
        let today = day_cn(0.0);
        let mut counts = json!({"factory": 0, "arrival": 0, "install": 0, "accept": 0, "done": 0});
        let mut rows: Vec<V> = vec![];
        for r in raw {
            let fo_total = n(g(&r, "fo_total")); let fo_arrived = n(g(&r, "fo_arrived"));
            let accepted = truthy(g(&r, "dv_accept_date")) || n(g(&r, "acc_count")) > 0.0;
            let installed = truthy(g(&r, "dv_install_date"));
            let ordered = truthy(g(&r, "dv_order_date")) || fo_total > 0.0;
            let phase = if accepted { "done" }
                else if !ordered { "factory" }
                else if fo_total > 0.0 && fo_arrived < fo_total { "arrival" }
                else if !installed { "install" }
                else { "accept" };
            if let Some(V::Number(_)) = counts.get(phase) { let cur = n(g(&counts, phase)); set(&mut counts, phase, num(cur + 1.0)); }
            let due = s0(g(&r, "due_date"));
            let overdue = !accepted && !due.is_empty() && due < today;
            let f_exp = s0(g(&r, "fo_expected"));
            let fo_overdue = !f_exp.is_empty() && f_exp < today && fo_total > 0.0 && fo_arrived < fo_total;
            let ac_expected = s0(g(&r, "dv_arrive_date"));
            let mut row = merge(&r, json!({
                "stage_name": stage_name(db, g(&r, "workflow"), &s0(g(&r, "stage"))),
                "phase": phase, "accepted": accepted, "installed": installed, "ordered": ordered,
                "overdue": overdue, "fo_overdue": fo_overdue,
                "dv_done": json!([truthy(g(&r, "dv_order_date")), truthy(g(&r, "dv_ship_date")), truthy(g(&r, "dv_install_date")), truthy(g(&r, "dv_accept_date"))].iter().filter(|x| **x).count()),
            }));
            // v2.19：订单节点超期也算整笔超期（整行标红）
            {
                let mut tmp = vec![json!({"id": g(&row, "customer_id")})];
                crate::deadlines::attach_overdue(db, &mut tmp);
                let dl_od = truthy(g(&tmp[0], "overdue"));
                set(&mut row, "deadline_overdue", json!(dl_od));
                set(&mut row, "deadline_overdue_days", g(&tmp[0], "overdue_days").clone());
                set(&mut row, "dl_due_date", g(&tmp[0], "due_date").clone());
                set(&mut row, "deadline_state", g(&tmp[0], "deadline_state").clone());
                set(&mut row, "dl_deadlines", g(&tmp[0], "deadlines").clone());
                if dl_od { set(&mut row, "overdue", json!(true)); }
            }
            // 前端用不到的内部列
            if let Some(mo) = row.as_object_mut() { mo.remove("workflow"); }
            rows.push(row);
            let _ = ac_expected;
        }
        return o(json(json!({"rows": rows, "counts": counts, "total": rows.len(), "today": today,
            "can_view_all": view_all, "can_edit_cost": can(&me, "project.edit") || crate::core::is_top(&me)})));
    }
    Ok(None)
}
