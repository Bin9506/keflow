//! Port of the customer routes in node-ref/src/index.js (api(), "客户列表" … "交付/照片/撤销跟进" block).
//! Line-by-line; SQL text copied verbatim; branch order = Node source order.
#![allow(non_snake_case)]
use crate::api::auto_task;
use crate::core::*;
use crate::p;
use crate::rt::*;

pub(crate) fn o(v: Resp) -> R<Option<Resp>> { Ok(Some(v)) }
pub(crate) fn es() -> V { json!("") }
/// x.replace(/\D/g, "") on a JS value that must be a string (otherwise TypeError like Node)
fn digits_of(v: &V, expr: &str) -> R<String> {
    match v { V::String(x) => Ok(digits(x)), _ => Err(format!("{}.replace is not a function", expr)) }
}
/// Number(obj.k) as a value preserving "missing -> NaN" (so `Number(x) || 0` works through n0)
pub(crate) fn nkv(o: &V, k: &str) -> V { if has(o, k) { g(o, k).clone() } else { json!("NaN") } }
/// f64 -> bind value (NaN -> NULL in sqlite, like node:sqlite)
pub(crate) fn fv(f: f64) -> V { if f.is_finite() { num(f) } else { V::Null } }
/// JS number carried as a value for `a || b` fallbacks (0/NaN are falsy)
fn num_raw(f: f64) -> V { if f.is_nan() { json!("NaN") } else { num(f) } }
/// ownerId = isSales(me) ? me.id : (b.owner_id || (me.role === "admin" ? await bossId(env) : me.id))
fn owner_for_new(db: &Db, me: &V, b: &V) -> R<V> {
    if is_sales(me) { return Ok(g(me, "id").clone()); }
    if truthy(g(b, "owner_id")) { return Ok(g(b, "owner_id").clone()); }
    // v2.6: 没有「老板」了。管理员不选负责人 = 自己跟（以前记到老板账号上，老板账号停用后就建不了）
    Ok(g(me, "id").clone())
}
const INS_CUST: &str = "INSERT INTO customers(code,name,phone,phone_norm,address,channel,stage,stage_rank,max_rank,pool,owner_id,created_at,last_follow_at,next_follow_at,quote_amount,deal_amount,paid_amount,tags,note,updated_at,
        community,house_type,area,style,grade,measure_at,decorate_stage,wechat,budget)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    /* 客户列表 */
    if p == "/customers" && m == "GET" {
        let q = |k: &str| -> Option<String> { cx.req.q(k).filter(|x| !x.is_empty()) };
        // cust.view_lite：列表放开到全店，别人名下的行在下面裁成「名字 + 进度」
        let lite = is_lite(&me) && cx.req.q("mine").as_deref() != Some("1");   // mine=1：只要我自己本来能看的（看板待办、选客户下拉用）
        let (sc_sql, sc_args) = if lite { (String::new(), vec![]) } else { scope_x(&me) };
        let (mine_sql, mine_args) = if lite { let (a, b) = scope_x(&me); (strip_and(&a), b) } else { (String::new(), vec![]) };
        let mut sql = format!("SELECT c.*,u.name owner_name,pu.name prev_owner_name,su.name scheme_user_name,du.name detail_user_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id LEFT JOIN users pu ON pu.id=c.pool_from_owner_id LEFT JOIN users su ON su.id=c.scheme_user_id LEFT JOIN users du ON du.id=c.detail_user_id WHERE 1=1 AND c.deleted_at IS NULL{}", sc_sql);
        let mut args: Vec<V> = sc_args;
        if let Some(x) = q("stage") {
            // v2.10 「意向+报价」合并筛选：stage 可以是逗号隔开的几个阶段
            let parts: Vec<&str> = x.split(',').map(|p| p.trim()).filter(|p| !p.is_empty()).collect();
            if parts.len() > 1 { sql += &format!(" AND c.stage IN ({})", vec!["?"; parts.len()].join(",")); for p in parts { args.push(json!(p)); } }
            else { sql += " AND c.stage=?"; args.push(json!(x)); }
        }
        if let Some(x) = q("pool") { sql += " AND c.pool=?"; args.push(json!(x)); }
        if let Some(x) = q("owner") { sql += " AND c.owner_id=?"; args.push(fv(str_num(&x))); }
        if let Some(x) = q("scheme") { sql += " AND c.scheme_user_id=?"; args.push(fv(str_num(&x))); }
        if let Some(x) = q("detail") { sql += " AND c.detail_user_id=?"; args.push(fv(str_num(&x))); }
        if let Some(x) = q("channel") { sql += " AND c.channel=?"; args.push(json!(x)); }
        if let Some(x) = q("grade") { sql += " AND c.grade=?"; args.push(json!(x)); }
        if let Some(x) = q("product") { crate::v213::filter_sql(&x, &mut sql, &mut args); }
        if let Some(x) = q("q") {
            let k = format!("%{}%", x);
            if lite && !mine_sql.is_empty() {
                // 别人名下的客户只能按名字搜；电话 / 地址 / 小区只在自己本来能看的客户里搜（不然能靠搜索试出号码）
                sql += &format!(" AND (c.name LIKE ? OR ((c.phone LIKE ? OR c.address LIKE ? OR c.community LIKE ?) AND {}))", mine_sql);
                for _ in 0..4 { args.push(json!(k)); }
                args.extend(mine_args.clone());
            } else { sql += " AND (c.name LIKE ? OR c.phone LIKE ? OR c.address LIKE ? OR c.community LIKE ?)"; for _ in 0..4 { args.push(json!(k)); } }
        }
        if let Some(x) = q("from") { sql += " AND c.created_at>=?"; args.push(json!(x)); }
        if let Some(x) = q("to") { sql += " AND c.created_at<=?"; args.push(json!(format!("{}T23:59:59+08:00", x))); }
        let sort_stage = format!("CASE c.stage {} ELSE 99 END, c.updated_at DESC", STAGES.iter().enumerate().map(|(i, s)| format!("WHEN '{}' THEN {}", s, i + 1)).collect::<Vec<_>>().join(" "));
        let sort = match cx.req.q("sort").as_deref() {
            Some("updated") => "c.updated_at DESC".to_string(),
            Some("follow") => "COALESCE(c.last_follow_at,c.created_at) DESC".to_string(),
            Some("follow_asc") => "COALESCE(c.last_follow_at,c.created_at) ASC".to_string(),
            Some("grade") => "CASE c.grade WHEN 'A' THEN 1 WHEN 'B' THEN 2 WHEN 'C' THEN 3 ELSE 4 END, c.updated_at DESC".to_string(),
            Some("quote") => "c.quote_amount DESC".to_string(),
            Some("deal") => "c.deal_amount DESC".to_string(),
            Some("created") => "c.created_at DESC".to_string(),
            Some("name") => "c.name ASC".to_string(),
            // SORT[key] also hits Object.prototype members in JS -> function source text in SQL -> syntax error (500)
            Some(k) if ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"].contains(&k) =>
                format!("function {}() {{ [native code] }}", if k == "constructor" { "Object" } else { k }),
            Some("__proto__") => "[object Object]".to_string(),
            _ => sort_stage,
        };
        sql += &format!(" ORDER BY {}, c.id DESC LIMIT 1000", sort);
        let mut rows = db.all(&sql, &args)?;
        if !rows.is_empty() {
            let ids: Vec<V> = rows.iter().map(|r| g(r, "id").clone()).collect();
            let ps = db.all(&format!("SELECT p.customer_id, p.stage, a.name nm
        FROM projects p LEFT JOIN users a ON a.id = COALESCE(p.assignee_id, p.owner_id)
        WHERE p.customer_id IN ({}) AND p.status='active' ORDER BY p.customer_id, p.id DESC", qmarks(ids.len())), &ids)?;
            let mut by_cust: std::collections::HashMap<String, Vec<V>> = Default::default();
            for pr in ps { by_cust.entry(s(g(&pr, "customer_id"))).or_default().push(pr); }
            let empty: Vec<V> = vec![];
            for r in rows.iter_mut() {
                let list = by_cust.get(&s(g(r, "id"))).unwrap_or(&empty);
                let sp = list.iter().find(|x| rtest("scheme", &s(g(x, "stage"))));
                let dp = list.iter().find(|x| rtest("detail|drawing|ordered|图纸", &s(g(x, "stage"))));
                let sn_ = or(g(r, "scheme_user_name"), sp.map(|x| g(x, "nm").clone()).unwrap_or(V::Null));
                let dn_ = or(g(r, "detail_user_name"), dp.map(|x| g(x, "nm").clone()).unwrap_or(V::Null));
                let cur = dp.or(sp).map(|x| g(x, "nm").clone()).unwrap_or(V::Null);
                set(r, "scheme_name", sn_); set(r, "detail_name", dn_); set(r, "design_name", cur);
            }
        }
        crate::deadlines::attach_overdue(db, &mut rows);
        if cx.req.q("overdue").as_deref() == Some("1") { rows.retain(|r| truthy(g(r, "overdue"))); }
        if cx.req.q("sort").as_deref() == Some("overdue") {
            rows.sort_by(|a, b| {
                let oa = if truthy(g(a, "overdue")) { 0 } else { 1 }; let ob = if truthy(g(b, "overdue")) { 0 } else { 1 };
                oa.cmp(&ob).then_with(|| s0(g(a, "due_date")).cmp(&s0(g(b, "due_date")))).then_with(|| n0(g(b, "id")).partial_cmp(&n0(g(a, "id"))).unwrap_or(std::cmp::Ordering::Equal))
            });
        }
        let sum = if can(&me, "cust.see_amount") {
            let (mut a, mut b, mut c) = (0.0, 0.0, 0.0);
            for r in &rows { a += n(g(r, "quote_amount")); b += n(g(r, "deal_amount")); c += n(g(r, "paid_amount")); }
            json!({"quote": num(a), "deal": num(b), "paid": num(c)})
        } else { json!({"quote": 0, "deal": 0, "paid": 0}) };
        let total = rows.len();
        let out: Vec<V> = rows.iter().map(|r| if lite && !cust_mine(&me, r) { lite_customer(&me, r) } else { mask_customer(&me, r) }).collect();
        return o(json(json!({"rows": out, "total": total, "sum": sum})));
    }

    /* 新建客户 */
    if p == "/customers" && m == "POST" {
        if !can(&me, "cust.create") { return o(bad("当前角色没有「新增客户」权限", 403)); }
        let b = cx.body();
        if !truthy(g(&b, "name")) || s(g(&b, "name")).trim().is_empty() { return o(bad400("客户姓名必填")); }
        let name = s(g(&b, "name")).trim().to_string();
        let pn = if truthy(g(&b, "phone")) { digits_of(g(&b, "phone"), "(b.phone || \"\")")? } else { String::new() };
        if !pn.is_empty() {
            let dup = db.one("SELECT c.id,c.name,c.owner_id,u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE c.phone_norm=? AND c.pool!='无效' AND c.deleted_at IS NULL", &p![pn])?;
            if truthy(&dup) {
                return o(bad_x(&format!("撞单：{}（{}）已登记", s(g(&dup, "name")), s(&or(g(&dup, "owner_name"), json!("未分配")))), 409,
                    json!({"dup": {"id": g(&dup, "id"), "name": g(&dup, "name"), "owner": g(&dup, "owner_name")}})));
            }
        }
        // v2.5: 录入时选「蓄水池」（库里叫 储备池）＝没有负责人、没有跟进期限
        let to_reserve = truthy(g(&b, "to_pool")) || st(g(&b, "pool")) == crate::v25::POOL_RESERVE;
        let owner_id = if to_reserve { V::Null } else { owner_for_new(db, &me, &b)? };
        if is_admin_account(db, &owner_id)? { return o(bad400(if truthy(g(&b, "owner_id")) { NO_ADMIN_OWNER } else { "管理员名下不能有客户：请选一位负责人，或者放进蓄水池" })); }
        if truthy(&owner_id) && !eq(&num(n(&owner_id)), g(&me, "id")) && !is_active_employee(db, &num(n(&owner_id)))? { return o(bad400("负责人须为在职员工")); }
        {
            let cut = format!("{}+08:00", &iso(now_ms() + 8 * 3600_000 - 20_000)[..19]);
            let tw = db.one("SELECT id FROM customers WHERE name=? AND phone_norm=? AND COALESCE(community,'')=? AND COALESCE(owner_id,0)=? AND created_at>=? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
                &p![name, pn, or(g(&b, "community"), es()), num(n0(&owner_id)), cut])?;
            if truthy(&tw) { return o(json(json!({"ok": true, "id": g(&tw, "id"), "twin": true}))); }
        }
        if pn.is_empty() && !truthy(g(&b, "force")) {
            let sd = db.one("SELECT c.id,c.name,c.community,u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE c.name=? AND COALESCE(c.community,'')=? AND c.pool!='无效' AND c.deleted_at IS NULL ORDER BY c.id DESC LIMIT 1",
                &p![name, s0(g(&b, "community")).trim()])?;
            if truthy(&sd) { return o(json(json!({"ok": false, "soft": {"id": g(&sd, "id"), "name": g(&sd, "name"), "community": or(g(&sd, "community"), es()), "owner": or(g(&sd, "owner_name"), es())}}))); }
        }
        let stage = match g(&b, "stage") { V::String(x) if STAGES.contains(&x.as_str()) => x.clone(), _ => "新增".to_string() };
        let rank = rank_of_stage(&stage);
        let prods = match crate::v213::clean_for_customer(db, g(&b, "products"), &[]) { Ok(x) => x, Err(e) => return o(bad400(&e)) };
        let r = db.run(INS_CUST,
            &p![or(g(&b, "code"), V::Null), name, or(g(&b, "phone"), es()), pn, or(g(&b, "address"), es()), or(g(&b, "channel"), es()), stage, rank, rank,
                if to_reserve { crate::v25::POOL_RESERVE } else { "正常" }, owner_id, now_cn(), V::Null, V::Null, 0, 0, 0, or(g(&b, "tags"), es()), or(g(&b, "note"), es()), now_cn(),
                or(g(&b, "community"), es()), or(g(&b, "house_type"), es()), num(n0(&nkv(&b, "area"))), or(g(&b, "style"), es()), or(g(&b, "grade"), es()), or(g(&b, "measure_at"), es()), or(g(&b, "decorate_stage"), es()), or(g(&b, "wechat"), es()), num(n0(&nkv(&b, "budget")))])?;
        let id = rid(&r);
        db.run("UPDATE customers SET code=? WHERE id=? AND code IS NULL", &p![format!("C{}", pad_start(&s(&id), 4, '0')), id])?;
        if prods != "[]" { db.run("UPDATE customers SET products=? WHERE id=?", &p![prods, id])?; }
        open_stage_log(db, cx.gl, &id, &json!(stage), &me, None)?;
        crate::v25::set_deadline(db, &id)?;
        audit_s(db, &me, "customer", &id, "create", "", &stage, if to_reserve { "录入到储备池" } else { "" })?;
        if to_reserve { crate::v25::notify_pool_move(db, cx.gl, &me, &id, &name, crate::v25::POOL_RESERVE, true); }
        return o(json(json!({"ok": true, "id": id})));
    }

    /* 批量导入客户 */
    if p == "/customers/import" && m == "POST" {
        if !can(&me, "cust.create") { return o(bad("当前角色没有「新增客户」权限", 403)); }
        let b = cx.body();
        let list: Vec<V> = if g(&b, "rows").is_array() { arr(g(&b, "rows")).iter().take(500).cloned().collect() } else { vec![] };
        if list.is_empty() { return o(bad400("没有可导入的数据")); }
        let owner_id = owner_for_new(db, &me, &b)?;
        if truthy(&owner_id) && !eq(&num(n(&owner_id)), g(&me, "id")) && !is_active_employee(db, &num(n(&owner_id)))? { return o(bad400("负责人须为在职员工")); }
        if is_admin_account(db, &owner_id)? { return o(bad400(if truthy(g(&b, "owner_id")) { NO_ADMIN_OWNER } else { "管理员名下不能有客户：导入前请选一位负责人" })); }
        let mut seen: Vec<String> = vec![];
        let (mut ok, mut dupc, mut fail) = (0, 0, 0);
        let mut errors: Vec<V> = vec![];
        for (i, r0) in list.iter().enumerate() {
            let r = if truthy(r0) { r0.clone() } else { json!({}) };
            let row_no = i + 2;
            let name = jslice(s0(g(&r, "name")).trim(), 0, Some(40));
            if name.is_empty() { fail += 1; if errors.len() < 30 { errors.push(json!(format!("第 {} 行：缺客户姓名", row_no))); } continue; }
            let pn = digits(&s0(g(&r, "phone")));
            if !pn.is_empty() && (seen.contains(&pn) || truthy(&db.one("SELECT id FROM customers WHERE phone_norm=? AND pool!='无效' AND deleted_at IS NULL", &p![pn])?)) {
                dupc += 1; if errors.len() < 30 { errors.push(json!(format!("第 {} 行：{} 电话 {} 已存在，跳过", row_no, name, pn))); } continue;
            }
            let stage = match g(&r, "stage") { V::String(x) if STAGES.contains(&x.as_str()) => x.clone(), _ => "新增".to_string() };
            let gu = s0(g(&r, "grade")).to_uppercase();
            let grade = if ["A", "B", "C"].contains(&gu.as_str()) { gu.clone() } else { String::new() };
            let rank = rank_of_stage(&stage);
            let tr = |k: &str| -> String { s0(g(&r, k)).trim().to_string() };
            let gl = &mut *cx.gl;
            let res: R<()> = (|| {
                let res = db.run(INS_CUST,
                    &p![V::Null, name, tr("phone"), pn, tr("address"), tr("channel"), stage, rank, rank,
                        "正常", owner_id, now_cn(), V::Null, V::Null, 0, 0, 0, "", jslice(&s0(g(&r, "note")), 0, Some(500)), now_cn(),
                        tr("community"), tr("house_type"), num(n0(&nkv(&r, "area"))), tr("style"), grade, "", "", tr("wechat"), num(n0(&nkv(&r, "budget")))])?;
                let id = rid(&res);
                db.run("UPDATE customers SET code=? WHERE id=? AND code IS NULL", &p![format!("C{}", pad_start(&s(&id), 4, '0')), id])?;
                open_stage_log(db, gl, &id, &json!(stage), &me, None)?;
                crate::v25::set_deadline(db, &id)?;
                Ok(())
            })();
            match res {
                Ok(()) => { if !pn.is_empty() { seen.push(pn); } ok += 1; }
                Err(_) => { fail += 1; if errors.len() < 30 { errors.push(json!(format!("第 {} 行：{} 写入失败", row_no, name))); } }
            }
        }
        audit_s(db, &me, "customer", &json!(0), "import", "", &format!("成功 {} / 重复 {} / 失败 {}", ok, dupc, fail), "")?;
        return o(json(json!({"ok": ok, "dup": dupc, "fail": fail, "errors": errors})));
    }

    /* 删除客户（进回收站） */
    let mm = rmatch(r"^/customers/(\d+)$", &p);
    if mm.is_some() && m == "DELETE" {
        let id = cap_n(mm.as_ref().unwrap(), 1);
        let c = db.one("SELECT id,name,stage,pool FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !(can(&me, "cust.del") || (st(g(&c, "pool")) == "无效" && can(&me, "cust.pool"))) { return o(bad("当前角色没有「删除客户」权限", 403)); }
        let b = cx.body();
        let reason = if truthy(&b) { g(&b, "reason").clone() } else { V::Null };
        db.run("UPDATE customers SET deleted_at=?,deleted_by=?,del_reason=?,del_batch=NULL,updated_at=? WHERE id=?",
            &p![now_cn(), g(&me, "id"), jslice(&s(&or(&reason, json!("手动删除"))), 0, Some(60)), now_cn(), id])?;
        audit(db, &me, "customer", &id, "trash", &json!(format!("{}/{}", s(g(&c, "name")), s(g(&c, "stage")))), &es(), &or(&reason, json!("删除客户（进回收站）")))?;
        return o(json(json!({"ok": true, "trashed": 1})));
    }
    if mm.is_some() && m == "GET" {
        let mut c = load_customer(db, cx.gl, &me, &cap_n(mm.as_ref().unwrap(), 1))?;
        if !truthy(&c) {
            // cust.view_lite：别人名下的客户给只读的「名字 + 进度」版；写接口都还走 load_customer，照旧 404
            let lc = load_customer_lite(db, cx.gl, &me, &cap_n(mm.as_ref().unwrap(), 1))?;
            if truthy(&lc) { return o(json(json!({"customer": lc}))); }
            return o(bad("客户不存在或无权查看", 404));
        }
        let dn = db.all("SELECT id,name FROM users WHERE id IN (?,?)", &p![or(g(&c, "scheme_user_id"), json!(0)), or(g(&c, "detail_user_id"), json!(0))])?;
        let nm = |uid: &V| -> V { dn.iter().find(|x| eq(g(x, "id"), uid)).map(|x| or(g(x, "name"), V::Null)).unwrap_or(V::Null) };
        let (a, b2) = (nm(g(&c, "scheme_user_id")), nm(g(&c, "detail_user_id")));
        set(&mut c, "scheme_user_name", a); set(&mut c, "detail_user_name", b2);
        let jn_ = if truthy(g(&c, "jc_user_id")) { or(g(&db.one("SELECT name FROM users WHERE id=?", &p![g(&c, "jc_user_id")])?, "name"), V::Null) } else { V::Null };
        set(&mut c, "jc_user_name", jn_);
        crate::deadlines::attach_one(db, &mut c);
        return o(json(json!({"customer": mask_customer(&me, &c)})));
    }

    /* 指派 / 更改方案、深化负责人 */
    if let (Some(md), true) = (rmatch(r"^/customers/(\d+)/assign-design$", &p), m == "POST") {
        let id = cap_n(&md, 1);
        if !can(&me, "cust.assign_design") { return o(bad("当前角色没有「指派方案/深化负责人」权限", 403)); }
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let (sc_sql, sc_args) = scope(&me);
        if !sc_sql.is_empty() {
            let ok = db.one(&format!("SELECT 1 x FROM customers c WHERE c.id=? AND {}", strip_and(&sc_sql)), &cat(&[id.clone()], &sc_args))?;
            if !truthy(&ok) { return o(bad("只能为自己名下的客户指派", 403)); }
        }
        let b = cx.body();
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![]; let mut changed: Vec<String> = vec![]; let mut touched: Vec<(&str, V)> = vec![];
        for (key, label) in [("scheme_user_id", "方案负责人"), ("detail_user_id", "深化负责人")] {
            if !has(&b, key) { continue; }
            let raw = g(&b, key);
            let v: V;
            if raw.is_null() || raw.as_str() == Some("") || n(raw) == 0.0 { v = V::Null; }
            else {
                v = fv(n(raw));
                let u = db.one("SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", &p![v])?;
                if !truthy(&u) { return o(bad400(&format!("{}不存在或已离职", label))); }
            }
            let cs = if g(&c, key).is_null() { String::new() } else { s(g(&c, key)) };
            let vs = if v.is_null() { String::new() } else { s(&v) };
            if cs == vs { continue; }
            let name_of = |uid: &V| -> R<String> {
                if !truthy(uid) { return Ok("未指派".to_string()); }
                let u = db.one("SELECT name FROM users WHERE id=?", &p![uid])?;
                Ok(s(&or(g(&u, "name"), json!("未知"))))
            };
            let old_name = name_of(g(&c, key))?;
            let new_name = name_of(&v)?;
            sets.push(format!("{}=?", key)); args.push(v.clone()); changed.push(format!("{}：{} → {}", label, old_name, new_name));
            touched.push((if key == "scheme_user_id" { "scheme" } else { "detail" }, v));
        }
        if sets.is_empty() { return o(json(json!({"ok": true, "changed": 0}))); }
        sets.push("updated_at=?".into()); args.push(json!(now_cn())); args.push(id.clone());
        db.run(&format!("UPDATE customers SET {} WHERE id=?", sets.join(",")), &args)?;
        for (kind, v) in &touched { crate::v28::on_assign(db, &me, &c, kind, v)?; }
        audit(db, &me, "customer", &id, "assign_design", g(&c, "name"), &es(), &json!(changed.join("；")))?;
        return o(json(json!({"ok": true, "changed": changed.len(), "log": changed})));
    }

    /* 客户流程条 */
    if let (Some(md), true) = (rmatch(r"^/customers/(\d+)/flow$", &p), m == "GET") {
        let c = load_customer(db, cx.gl, &me, &cap_n(&md, 1))?;
        if !truthy(&c) { return o(bad("客户不存在或无权查看", 404)); }
        let pr = db.one("SELECT id,name,status,stage,assignee_id,owner_id,workflow FROM projects WHERE customer_id=? AND status='active' ORDER BY id DESC LIMIT 1", &p![g(&c, "id")])?;
        let uname = |uid: &V| -> R<V> {
            if !truthy(uid) { return Ok(V::Null); }
            let u = db.one("SELECT id,name FROM users WHERE id=?", &p![uid])?;
            Ok(if truthy(&u) { json!({"id": g(&u, "id"), "name": g(&u, "name")}) } else { V::Null })
        };
        let owner = uname(g(&c, "owner_id"))?; let scheme = uname(g(&c, "scheme_user_id"))?; let detail = uname(g(&c, "detail_user_id"))?;
        let deliver = if truthy(&pr) { let a = uname(g(&pr, "assignee_id"))?; if truthy(&a) { a } else { uname(g(&pr, "owner_id"))? } } else { V::Null };
        let cur: i64 = STAGES.iter().position(|x| Some(*x) == g(&c, "stage").as_str()).map(|i| i as i64).unwrap_or(-1);
        const ROLE: [&str; 12] = ["sales", "sales", "scheme", "scheme", "sales", "design", "detail", "sales", "detail", "detail", "deliver", "deliver"];
        let hint = |r: &str| match r { "sales" => "销售", "scheme" => "方案", "design" => "方案 / 深化", "detail" => "深化", _ => "后端 / 交付" };
        let mut proj_stage = json!("");
        if truthy(&pr) {
            proj_stage = g(&pr, "stage").clone();
            let txt = if truthy(g(&pr, "workflow")) { s(g(&pr, "workflow")) } else { "null".to_string() };
            if let Ok(w) = jparse(&txt) {
                if let V::Array(sts) = g(&w, "stages") {
                    // x.key on a null element throws in JS -> caught -> pr.stage
                    let mut found: Option<&V> = None;
                    for x in sts { if x.is_null() { found = None; break; } if eq(g(x, "key"), g(&pr, "stage")) { found = Some(x); break; } }
                    if let Some(x) = found { proj_stage = or(g(x, "name"), g(&pr, "stage").clone()); }
                }
            }
        }
        let rows: Vec<V> = STAGES.iter().enumerate().map(|(i, name)| {
            let role = ROLE[i];
            let users: Vec<&V> = match role { "design" => vec![&scheme, &detail], "scheme" => vec![if truthy(&scheme) { &scheme } else { &owner }], "detail" => vec![&detail], "deliver" => vec![&deliver], _ => vec![&owner] };
            let i = i as i64;
            json!({"name": name, "role": role, "status": if i < cur { "done" } else if i == cur { "current" } else { "todo" }, "hint": hint(role),
                "users": users.into_iter().filter(|u| truthy(u)).map(|u| json!({"id": g(u, "id"), "name": g(u, "name")})).collect::<Vec<V>>()})
        }).collect();
        let mut summ = c.clone();
        crate::deadlines::attach_one(db, &mut summ);
        return o(json(json!({"current": cur, "stages": rows,
            "project": if truthy(&pr) { json!({"id": g(&pr, "id"), "name": g(&pr, "name"), "stage": proj_stage, "user": deliver}) } else { V::Null },
            "overdue": g(&summ, "overdue"), "overdue_days": g(&summ, "overdue_days"), "overdue_nodes": g(&summ, "overdue_nodes"),
            "due_date": g(&summ, "due_date"), "deadline_state": g(&summ, "deadline_state"), "deadlines": g(&summ, "deadlines"),
            "order_placed_at": or(g(&c, "order_placed_at"), V::Null),
            "customer": {"scheme_user_id": or(g(&c, "scheme_user_id"), V::Null), "scheme_user": scheme, "detail_user_id": or(g(&c, "detail_user_id"), V::Null), "detail_user": detail, "owner": owner}})));
    }

    /* 改客户（阶段/池/负责人/备注/金额） */
    if mm.is_some() && m == "PATCH" {
        let id = cap_n(mm.as_ref().unwrap(), 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let b = cx.body();
        // v2.13（规则：渠道负责人本人可以改，不另设权限）：只改渠道时，负责人本人不看「修改客户资料」开关
        let chan_only = b.as_object().map(|m| !m.is_empty() && m.keys().all(|k| k == "channel")).unwrap_or(false) && eq(g(&c, "owner_id"), g(&me, "id"));
        if !chan_only {
            if !can(&me, "cust.edit") { return o(bad("当前角色没有「修改客户资料」权限", 403)); }
            if !eq(g(&c, "owner_id"), g(&me, "id")) && !can(&me, "cust.edit_other") { return o(bad("只能改自己的客户", 403)); }
        }
        let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![];
        let reason = or(g(&b, "reason"), es());

        let mut stage_change: Option<(String, bool)> = None;
        if truthy(g(&b, "stage")) && !eq(g(&b, "stage"), g(&c, "stage")) {
            let bs = g(&b, "stage");
            if !bs.as_str().map(|x| STAGES.contains(&x)).unwrap_or(false) { return o(bad400("阶段不合法")); }
            let to = st(bs).to_string();
            // v2.19：所有阶段改动统一走状态机（一格一格推进、守卫、下单 -> 生产强闸门），PATCH 不能旁路
            let jump = match crate::stage_flow::validate(db, &me, &c, &to, &s0(&reason))? { Ok(j) => j, Err(resp) => return o(resp) };
            stage_change = Some((to, jump));
        }
        if truthy(g(&b, "pool")) && !eq(g(&b, "pool"), g(&c, "pool")) {
            let bp = g(&b, "pool");
            if !bp.as_str().map(|x| POOLS.contains(&x)).unwrap_or(false) { return o(bad400("池状态不合法")); }
            if !can(&me, "cust.pool") { return o(bad("当前角色没有「转池/判无效」权限", 403)); }
            if st(bp) == "无效" {
                // v2.19：意向到生产阶段的客户都可以直接判无效，须填原因；交付 / 验收后不可判无效
                if let Some(msg) = crate::stage_flow::invalid_block(&c) { return o(bad400(msg)); }
                if s0(&reason).trim().is_empty() { return o(bad400("判定无效必须填写原因")); }
                sets.push("invalid_reason=?".into()); args.push(reason.clone());
            }
            if st(bp) == crate::v25::POOL_RESERVE { sets.push("owner_id=NULL".into()); }
            else if let Some(msg) = crate::v210::pool_leave_block(db, &c, st(bp)) { return o(bad400(msg)); }
            sets.push("pool=?".into()); args.push(bp.clone());
            audit(db, &me, "customer", &id, "pool", g(&c, "pool"), bp, &reason)?;
        }
        // v2.13 渠道可以后改：只能选字典里的（或保持原值 / 清空），改了写一条记录
        if has(&b, "channel") {
            let neu = s0(g(&b, "channel")).trim().to_string(); let old = s0(g(&c, "channel"));
            if neu != old {
                if !neu.is_empty() && !load_channels(db)?.contains(&neu) { return o(bad400("渠道不在渠道字典里，请先到 设置 → 规则 添加")); }
                sets.push("channel=?".into()); args.push(json!(neu));
                audit_s(db, &me, "customer", &id, "channel", &old, &neu, "")?;
            }
        }
        for k in ["address", "note", "tags", "community", "house_type", "area", "style", "grade", "measure_at", "decorate_stage", "wechat", "budget"] {
            if has(&b, k) { sets.push(format!("{}=?", k)); args.push(if k == "area" || k == "budget" { num(n0(g(&b, k))) } else { g(&b, k).clone() }); }
        }
        if has(&b, "products") {
            let keep = crate::v213::parse_list(&s0(g(&c, "products")));
            let neu = match crate::v213::clean_for_customer(db, g(&b, "products"), &keep) { Ok(x) => x, Err(e) => return o(bad400(&e)) };
            if crate::v213::parse_list(&neu) != keep {
                sets.push("products=?".into()); args.push(json!(neu));
                audit_s(db, &me, "customer", &id, "products", &keep.join("、"), &crate::v213::parse_list(&neu).join("、"), "")?;
            }
        }
        if truthy(g(&b, "name")) { sets.push("name=?".into()); args.push(g(&b, "name").clone()); }
        if truthy(g(&b, "phone")) {
            if !can(&me, "cust.phone") { return o(bad("当前角色没有「改手机号」权限", 403)); }
            let pn = digits_of(g(&b, "phone"), "b.phone")?;
            let dup = db.one("SELECT id,name FROM customers WHERE phone_norm=? AND id!=? AND deleted_at IS NULL", &p![pn, id])?;
            if truthy(&dup) { return o(bad(&format!("撞单：该手机号已属于 {}", s(g(&dup, "name"))), 409)); }
            sets.push("phone=?".into()); sets.push("phone_norm=?".into()); args.push(g(&b, "phone").clone()); args.push(json!(pn));
        }
        if sets.is_empty() { return o(json(json!({"ok": true, "changed": 0}))); }
        sets.push("updated_at=?".into()); args.push(json!(now_cn())); args.push(id.clone());
        db.run(&format!("UPDATE customers SET {} WHERE id=?", sets.join(",")), &args)?;
        if let Some((to, jump)) = &stage_change { crate::stage_flow::apply_transition(db, cx.gl, &me, &c, to, &s0(&reason), *jump)?; }
        if truthy(g(&b, "pool")) && !eq(g(&b, "pool"), g(&c, "pool")) { crate::v210::pool_changed(db, &id, st(g(&b, "pool")))?; }
        crate::v25::set_deadline(db, &id)?;
        if truthy(g(&b, "pool")) && !eq(g(&b, "pool"), g(&c, "pool")) { crate::v25::notify_pool_move(db, cx.gl, &me, g(&c, "id"), &s(g(&c, "name")), st(g(&b, "pool")), false); }
        return o(json(json!({"ok": true})));
    }

    /* 转池 / 改负责人 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/(pool|assign)$", &p), m == "POST") {
        let id = cap_n(&mm, 1); let kind = mm[2].clone();
        let b = cx.body();
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        let reason = or(g(&b, "reason"), es());
        if kind == "assign" {
            if !can(&me, "cust.assign") { return o(bad("当前角色没有「改负责人」权限", 403)); }
            let u = db.one("SELECT u.id,u.name FROM users u JOIN employees e ON e.user_id=u.id AND e.status='active' WHERE u.id=? AND u.active=1", &p![g(&b, "owner_id")])?;
            if !truthy(&u) { return o(bad400("负责人不存在")); }
            if is_admin_account(db, g(&u, "id"))? { return o(bad400(NO_ADMIN_OWNER)); }
            if crate::v25::is_pool(st(g(&c, "pool"))) { return o(bad400("客户在池里，请到池子里分配")); }
            if n(g(&c, "owner_id")) != n(g(&u, "id")) { db.run("UPDATE customers SET owner_id=?,assigned_at=?,updated_at=? WHERE id=?", &p![g(&u, "id"), now_cn(), now_cn(), id])?; }
            crate::v25::set_deadline(db, &id)?;
            audit(db, &me, "customer", &id, "assign", g(&c, "owner_id"), g(&u, "id"), &reason)?;
            if n(g(&c, "owner_id")) != n(g(&u, "id")) {
                // 提醒补丁: the 待办 record is still made (once per customer, as before) but it no longer sends its own
                // "新任务：首次跟进" - that one was sent only the first time a customer changed hands and led nowhere.
                auto_task(cx, "customer_assigned", json!({"owner_id": g(&u, "id"), "customer_id": id, "quiet": true, "note": format!("{} 把客户「{}」分配给 {}", s(g(&me, "name")), s(g(&c, "name")), s(g(&u, "name")))}));
                if !eq(g(&u, "id"), g(&me, "id")) {
                    crate::messaging::notify(db, &json!({"to_id": g(&u, "id"), "kind": "cust_assigned", "customer_id": id,
                        "title": format!("分给你一位客户：{}", s(g(&c, "name"))), "body": format!("{} 把这位客户转到了你名下", s(g(&me, "name"))), "next_step": "去跟进",
                        "event_key": format!("cust_assigned:{}:{}:{}", s(&id), s(g(&u, "id")), now_cn())}));
                }
                // 提醒补丁二: the person who used to own the customer is told where it went.
                // Not sent when there was no owner, when he moved it himself, or when his account is switched off.
                let prev = g(&c, "owner_id");
                if truthy(prev) && !eq(prev, g(&me, "id")) && truthy(&db.one("SELECT id FROM users WHERE id=? AND active=1", &p![prev])?) {
                    crate::messaging::notify(db, &json!({"to_id": prev, "kind": "cust_moved", "customer_id": id,
                        "title": format!("{} 已转给 {}", s(g(&c, "name")), s(g(&u, "name"))), "body": format!("{} 改了这位客户的负责人", s(g(&me, "name"))),
                        "event_key": format!("cust_moved:{}:{}:{}", s(&id), s(prev), now_cn())}));
                }
            }
            return o(json(json!({"ok": true})));
        }
        let bp = g(&b, "pool");
        if !bp.as_str().map(|x| POOLS.contains(&x)).unwrap_or(false) { return o(bad400("池状态不合法")); }
        if !can(&me, "cust.pool") { return o(bad("当前角色没有「转池/判无效」权限", 403)); }
        if st(bp) == "无效" {
            if let Some(msg) = crate::stage_flow::invalid_block(&c) { return o(bad400(msg)); }
            if s0(&reason).trim().is_empty() { return o(bad400("判定无效必须填写原因")); }
        }
        if let Some(msg) = crate::v210::pool_leave_block(db, &c, st(bp)) { return o(bad400(msg)); }
        db.run("UPDATE customers SET pool=?,invalid_reason=?,updated_at=? WHERE id=?",
            &p![bp, if st(bp) == "无效" { reason.clone() } else { g(&c, "invalid_reason").clone() }, now_cn(), id])?;
        if st(bp) == crate::v25::POOL_RESERVE { db.run("UPDATE customers SET owner_id=NULL WHERE id=?", &p![id])?; }
        crate::v210::pool_changed(db, &id, st(bp))?;
        crate::v25::set_deadline(db, &id)?;
        audit(db, &me, "customer", &id, "pool", g(&c, "pool"), bp, &reason)?;
        if !eq(bp, g(&c, "pool")) { crate::v25::notify_pool_move(db, cx.gl, &me, g(&c, "id"), &s(g(&c, "name")), st(bp), false); }
        return o(json(json!({"ok": true})));
    }

    /* 跟进 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/followups$", &p), m == "POST") {
        let id = cap_n(&mm, 1);
        let c = db.one("SELECT * FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !eq(g(&c, "owner_id"), g(&me, "id")) && !can(&me, "fu.other") { return o(bad("只能跟进自己的客户", 403)); }
        let b = cx.body();
        if !truthy(g(&b, "content")) { return o(bad400("跟进内容必填")); }
        let at = if truthy(g(&b, "at")) { format!("{}T00:00:00+08:00", s(g(&b, "at"))) } else { now_cn() };
        db.run("INSERT INTO followups(customer_id,at,method,content,next_action,user_id,effective,created_at) VALUES(?,?,?,?,?,?,?,?)",
            &p![id, at, or(g(&b, "method"), json!("微信")), g(&b, "content"), or(g(&b, "next_action"), es()), g(&me, "id"), if eq(g(&b, "effective"), &json!(false)) { 0 } else { 1 }, now_cn()])?;
        // v2.5: 不再手选下次跟进日期；期限 = 这次跟进之后 N2 天（成交及之后、在池里的没有期限）
        db.run("UPDATE customers SET last_follow_at=(SELECT MAX(at) FROM followups WHERE customer_id=?),pool=CASE WHEN pool='待跟进' THEN '正常' ELSE pool END,updated_at=? WHERE id=?", &p![id, now_cn(), id])?;
        crate::v25::set_deadline(db, &id)?;
        let content = match g(&b, "content") { V::String(x) => x.clone(), _ => return Err("b.content.slice is not a function".into()) };
        audit_s(db, &me, "customer", &id, "followup", "", &jslice(&content, 0, Some(60)), "")?;
        return o(json(json!({"ok": true})));
    }

    /* 报价 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/quotes$", &p), m == "POST") {
        if !can(&me, "deal.quote") { return o(bad("当前角色没有「录报价」权限", 403)); }
        let id = cap_n(&mm, 1);
        if !truthy(&db.one("SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?) { return o(bad("客户已在回收站或不存在", 404)); }
        let b = cx.body();
        let qty = n(&or(g(&b, "qty"), json!(1))); let price = n(&or(g(&b, "price"), json!(0)));
        let amount = n(&or(g(&b, "amount"), num_raw(qty * price)));
        db.run("INSERT INTO quotes(customer_id,seq,category,name,spec,qty,price,amount,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            &p![id, fv(n(&or(g(&b, "seq"), json!(0)))), or(g(&b, "category"), json!("柜体")), or(g(&b, "name"), json!("未命名项目")), or(g(&b, "spec"), es()), fv(qty), fv(price), fv(amount), or(g(&b, "note"), es()), now_cn()])?;
        let r = recalc(db, &id)?;
        audit(db, &me, "customer", &id, "quote", &es(), &json!(fstr(amount)), &or(g(&b, "name"), es()))?;
        return o(json(merge(&json!({"ok": true}), r)));
    }

    /* 收款 */
    if let (Some(mm), true) = (rmatch(r"^/customers/(\d+)/payments$", &p), m == "POST") {
        if !can(&me, "deal.pay") { return o(bad("当前角色没有「录收款」权限", 403)); }
        let id = cap_n(&mm, 1);
        if !truthy(&db.one("SELECT id FROM customers WHERE id=? AND deleted_at IS NULL", &p![id])?) { return o(bad("客户已在回收站或不存在", 404)); }
        let b = cx.body();
        if !truthy(g(&b, "amount")) { return o(bad400("金额必填")); }
        let mut proj_id = n0(&nkv(&b, "project_id"));
        let mut prj = if proj_id != 0.0 { db.one("SELECT id,customer_id FROM projects WHERE id=?", &p![num(proj_id)])? } else { V::Null };
        if proj_id != 0.0 && (!truthy(&prj) || !eq(g(&prj, "customer_id"), &id)) { return o(bad400("订单不属于该客户")); }
        // v2.18：未传 project_id 时，客户恰好只有 1 个未结案 / 活跃项目就自动兜底关联（多项目不猜）
        if proj_id == 0.0 {
            if let Some(pr) = unique_active_project(db, &id)? { proj_id = n(g(&pr, "id")); prj = pr; }
        }
        let cnt = db.one("SELECT COUNT(*) n FROM payments WHERE customer_id=?", &p![id])?;
        let kind = or(g(&b, "kind"), json!("定金"));
        if !crate::v25::PAY_KINDS.contains(&st(&kind)) { return o(bad400("收款类型只能选 意向金 / 定金 / 中期款 / 全款")); }
        if !(n(g(&b, "amount")) > 0.0) { return o(bad400("金额要填大于 0 的数")); }
        db.run("INSERT INTO payments(customer_id,project_id,seq,pay_date,amount,method,kind,proof_key,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            &p![id, if proj_id != 0.0 { num(proj_id) } else { V::Null }, num(n(g(&cnt, "n")) + 1.0), or(g(&b, "pay_date"), json!(day_cn(0.0))), fv(n(g(&b, "amount"))), or(g(&b, "method"), json!("银行转账")), kind, or(g(&b, "proof_key"), V::Null), or(g(&b, "note"), es()), now_cn()])?;
        let r = recalc(db, &id)?;
        audit(db, &me, "customer", &id, "payment", &json!(if truthy(&prj) { format!("订单#{}", fstr(proj_id)) } else { String::new() }), g(&b, "amount"), &or(g(&b, "kind"), es()))?;
        if st(&kind) == "定金" {
            let cu = db.one("SELECT owner_id,name FROM customers WHERE id=?", &p![id])?;
            let pr = if truthy(&prj) { db.one("SELECT owner_id,assignee_id FROM projects WHERE id=?", &p![num(proj_id)])? } else { V::Null };
            let designer = if truthy(&pr) { or(g(&pr, "assignee_id"), g(&pr, "owner_id").clone()) } else { V::Null };
            let owner = if truthy(&designer) { designer } else if truthy(&cu) && truthy(g(&cu, "owner_id")) { g(&cu, "owner_id").clone() } else { g(&me, "id").clone() };
            auto_task(cx, "deposit_paid", json!({"owner_id": owner, "customer_id": id, "project_id": num(proj_id),
                "note": format!("客户「{}」已交{} ¥{}，请安排方案深化", if truthy(&cu) { s(g(&cu, "name")) } else { String::new() }, s(&kind), s(g(&b, "amount")))}));
        }
        return o(json(merge(&json!({"ok": true}), r)));
    }

    crate::customers2::routes(cx)
}
