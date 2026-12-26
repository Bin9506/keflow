//! Port of node-ref/src/quote_sheets.js (multi-version quotes with per-space items).
#![allow(non_snake_case)]
use crate::contracts::strn;
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;

const STATUS: [&str; 3] = ["draft", "confirmed", "archived"];
fn rr(v: &V) -> f64 { r2(n(&or(v, json!(0)))) }
fn numd(v: &V, d: f64) -> f64 { let f = n(v); if f.is_finite() { f } else { d } }
fn subtotal(it: &V) -> f64 { r2(numd(g(it, "qty"), 0.0) * numd(g(it, "unit_price"), 0.0) - numd(g(it, "discount"), 0.0)) }
fn total_of(items: &[V], discount: f64) -> f64 { r2(items.iter().fold(0.0, |a, it| a + subtotal(it)) - discount) }
fn item_pub(it: &V) -> V { merge(it, json!({"subtotal": num(subtotal(it))})) }
fn blank(v: &V) -> bool { v.is_null() || v.as_str() == Some("") }

fn norm_items(raw: &V) -> Result<Vec<V>, String> {
    let a = match raw.as_array() { Some(a) => a, None => return Err("明细 items 必须是数组".into()) };
    let mut items = vec![];
    for (i, it0) in a.iter().enumerate() {
        let empty = json!({});
        let it = if truthy(it0) { it0 } else { &empty };
        let (space, name) = (strn(g(it, "space"), 50), strn(g(it, "name"), 100));
        if space.is_empty() { return Err(format!("第 {} 行空间不能为空", i + 1)); }
        if name.is_empty() { return Err(format!("第 {} 行产品名称不能为空", i + 1)); }
        let qty = if blank(g(it, "qty")) { 1.0 } else { numd(g(it, "qty"), f64::NAN) };
        if !qty.is_finite() || qty <= 0.0 { return Err(format!("第 {} 行数量必须大于 0", i + 1)); }
        let up = if blank(g(it, "unit_price")) { 0.0 } else { numd(g(it, "unit_price"), f64::NAN) };
        if !up.is_finite() || up < 0.0 { return Err(format!("第 {} 行单价不能为负数", i + 1)); }
        let disc = if blank(g(it, "discount")) { 0.0 } else { numd(g(it, "discount"), f64::NAN) };
        if !disc.is_finite() || disc < 0.0 { return Err(format!("第 {} 行优惠不能为负数", i + 1)); }
        let mut dims = vec![];
        for (label, k) in [("长", "length"), ("宽", "width"), ("高", "height")] {
            if blank(g(it, k)) { dims.push(V::Null); continue; }
            let v = numd(g(it, k), f64::NAN);
            if !v.is_finite() || v < 0.0 { return Err(format!("第 {} 行{}不能为负数", i + 1, label)); }
            dims.push(num(v));
        }
        let sort = if has(it, "sort") { n(g(it, "sort")) } else { f64::NAN };
        let unit = strn(g(it, "unit"), 10);
        items.push(json!({"space": space, "sort": num(if sort.is_finite() { sort.trunc() } else { i as f64 }), "name": name,
            "category": sn(&strn(g(it, "category"), 50)), "material": sn(&strn(g(it, "material"), 50)), "color": sn(&strn(g(it, "color"), 30)),
            "length": dims[0], "width": dims[1], "height": dims[2], "qty": num(qty), "unit": if unit.is_empty() { "件".to_string() } else { unit },
            "unit_price": num(up), "discount": num(disc), "note": sn(&strn(g(it, "note"), 200))}));
    }
    Ok(items)
}
const INSERT_ITEM: &str = "INSERT INTO quote_sheet_items(sheet_id,space,sort,name,category,material,color,length,width,height,qty,unit,unit_price,discount,note,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
fn item_stmt(sid: &V, it: &V, now: &str) -> (String, Vec<V>) {
    let mut a = vec![sid.clone()];
    for k in ["space", "sort", "name", "category", "material", "color", "length", "width", "height", "qty", "unit", "unit_price", "discount", "note"] { a.push(g(it, k).clone()); }
    a.push(json!(now));
    (INSERT_ITEM.to_string(), a)
}
fn csv_cell(v: &V) -> String {
    let x = if v.is_null() { String::new() } else { s(v) };
    if x.contains('"') || x.contains(',') || x.contains('\n') || x.contains('\r') { format!("\"{}\"", x.replace('"', "\"\"")) } else { x }
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    if !p.starts_with("/quote-sheets") { return Ok(None); }
    let me = cx.me.clone();
    let db = cx.db;
    let mid = g(&me, "id").clone();
    let deny = || o(bad("当前角色没有「录报价」权限", 403));
    let see = can(&me, "cust.see_amount");
    let mask_item = |it: V| if see { it } else { merge(&it, json!({"unit_price": null, "discount": null, "subtotal": null})) };
    let mask_sheet = |x: V| if see { x } else { merge(&x, json!({"discount": null, "total_amount": null})) };
    let (sc_where, sc_args) = scope_sql_for(&me, "c.owner_id");
    let load_sheet = |id: &V| -> R<V> {
        db.one(&format!("SELECT s.*, c.name customer_name, c.owner_id customer_owner_id
      FROM quote_sheets s JOIN customers c ON c.id=s.customer_id
      WHERE s.id=? AND c.deleted_at IS NULL{}", if sc_where.is_empty() { String::new() } else { format!(" AND {}", sc_where) }), &cat(&[id.clone()], &sc_args))
    };
    let items_of = |sid: &V| db.all("SELECT * FROM quote_sheet_items WHERE sheet_id=? ORDER BY sort,id", &p![sid]);
    let next_code = |yyyymm: &str| -> R<String> {
        let mx = db.one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM quote_sheets WHERE code LIKE ?", &p![format!("BJ{}%", yyyymm)])?;
        Ok(format!("BJ{}{}", yyyymm, pad_start(&fstr(n0(g(&mx, "n")) + 1.0), 3, '0')))
    };
    let insert_items = |sid: &V, items: &[V], now: &str| -> R<()> {
        if items.is_empty() { return Ok(()); }
        let stmts: Vec<(String, Vec<V>)> = items.iter().map(|it| item_stmt(sid, it, now)).collect();
        if let Err(e) = db.batch(&stmts) { db.run("DELETE FROM quote_sheets WHERE id=?", &p![sid])?; return Err(e); }
        Ok(())
    };
    const INS: &str = "INSERT INTO quote_sheets(code,customer_id,project_id,version,title,status,discount,note,total_amount,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)";
    const NF: &str = "报价单不存在，或你没有权限查看";

    if p == "/quote-sheets" && m == "GET" {
        if !can(&me, "deal.quote") { return deny(); }
        let mut wh = vec!["c.deleted_at IS NULL".to_string()]; let mut args: Vec<V> = vec![];
        if !sc_where.is_empty() { wh.push(sc_where.clone()); args.extend(sc_args.clone()); }
        let cid = n0(&json!(cx.req.q("customer_id").unwrap_or_default()));
        if cid != 0.0 { wh.push("s.customer_id=?".into()); args.push(num(cid)); }
        let stv = jslice(cx.req.q("status").unwrap_or_default().trim(), 0, Some(20));
        if !stv.is_empty() {
            if !STATUS.contains(&stv.as_str()) { return o(bad400("状态取值不对")); }
            wh.push("s.status=?".into()); args.push(json!(stv));
        }
        let rows = db.all(&format!("SELECT s.id,s.code,s.customer_id,s.project_id,s.version,s.title,s.status,s.discount,s.note,
        s.total_amount,s.created_by,s.created_at,s.updated_at,c.name customer_name,
        (SELECT COUNT(*) FROM quote_sheet_items i WHERE i.sheet_id=s.id) item_count
      FROM quote_sheets s JOIN customers c ON c.id=s.customer_id
      WHERE {} ORDER BY s.id DESC LIMIT 500", wh.join(" AND ")), &args)?;
        return o(json(json!({"rows": rows.into_iter().map(mask_sheet).collect::<Vec<V>>()})));
    }

    if p == "/quote-sheets" && m == "POST" {
        if !can(&me, "deal.quote") { return deny(); }
        let b = cx.body();
        let cid = n0(g(&b, "customer_id"));
        if cid == 0.0 { return o(bad400("请选择客户")); }
        let c = db.one("SELECT id,name,owner_id FROM customers WHERE id=? AND deleted_at IS NULL", &p![num(cid)])?;
        if !truthy(&c) { return o(bad("客户不存在或已在回收站", 404)); }
        if !sc_where.is_empty() && !truthy(&db.one(&format!("SELECT 1 x FROM customers c WHERE c.id=? AND {}", sc_where), &cat(&[num(cid)], &sc_args))?) { return o(bad("只能为自己名下客户创建报价单", 403)); }
        let mut project = V::Null;
        if !blank(g(&b, "project_id")) {
            let pid = n0(g(&b, "project_id"));
            if pid != 0.0 { project = db.one("SELECT id,customer_id FROM projects WHERE id=?", &p![num(pid)])?; }
            if !truthy(&project) { return o(bad("关联项目不存在", 404)); }
            if n(g(&project, "customer_id")) != cid { return o(bad400("关联项目不属于该客户")); }
        }
        let discount = if blank(g(&b, "discount")) { 0.0 } else { numd(g(&b, "discount"), f64::NAN) };
        if !discount.is_finite() || discount < 0.0 { return o(bad400("整单优惠不能为负数")); }
        let items = match norm_items(&if has(&b, "items") { g(&b, "items").clone() } else { json!([]) }) { Ok(x) => x, Err(e) => return o(bad400(&e)) };
        let total = total_of(&items, discount);
        if total < 0.0 { return o(bad400("优惠金额不能超过报价合计")); }
        let title = strn(g(&b, "title"), 100); let note = sn(&strn(g(&b, "note"), 500));
        let now = now_cn(); let yyyymm = jslice(&now, 0, Some(7)).replacen('-', "", 1);
        let (mut id, mut code, mut version) = (V::Null, String::new(), 0.0);
        for _ in 0..5 {
            let mx = db.one("SELECT COALESCE(MAX(version),0) v FROM quote_sheets WHERE customer_id=?", &p![num(cid)])?;
            version = n0(g(&mx, "v")) + 1.0;
            code = next_code(&yyyymm)?;
            match db.run(INS, &p![code, num(cid), g(&project, "id"), num(version), if title.is_empty() { format!("报价单 V{}", fstr(version)) } else { title.clone() }, "draft", num(discount), note, num(total), mid, now, now]) {
                Ok(r) => { id = rid(&r); break; }
                Err(e) => { if !e.contains("UNIQUE") { return Err(e); } }
            }
        }
        if !truthy(&id) { return o(bad("报价单编号生成失败，请重试", 500)); }
        insert_items(&id, &items, &now)?;
        audit(db, &me, "quote_sheet", &id, "create", g(&c, "name"), &json!(code), &json!(format!("V{} {}", fstr(version), title)))?;
        return o(json(json!({"ok": true, "id": id, "code": code, "version": num(version), "status": "draft", "total_amount": if see { num(total) } else { V::Null }})));
    }

    if let Some(mm) = rmatch(r"^/quote-sheets/(\d+)/(copy|confirm|compare|export)$", &p) {
        let act = mm[2].as_str();
        let post = act == "copy" || act == "confirm";
        if (post && m == "POST") || (!post && m == "GET") {
            if !can(&me, "deal.quote") { return deny(); }
            let sh = load_sheet(&cap_n(&mm, 1))?;
            if !truthy(&sh) { return o(bad(NF, 404)); }
            let sid = g(&sh, "id").clone();
            if act == "copy" {
                let src_items = items_of(&sid)?;
                let now = now_cn(); let yyyymm = jslice(&now, 0, Some(7)).replacen('-', "", 1);
                let title = format!("{}副本", if truthy(g(&sh, "title")) { s(g(&sh, "title")) } else { "报价单".to_string() });
                let (mut id, mut code, mut version) = (V::Null, String::new(), 0.0);
                for _ in 0..5 {
                    let mx = db.one("SELECT COALESCE(MAX(version),0) v FROM quote_sheets WHERE customer_id=?", &p![g(&sh, "customer_id")])?;
                    version = n0(g(&mx, "v")).max(n0(g(&sh, "version"))) + 1.0;
                    code = next_code(&yyyymm)?;
                    match db.run(INS, &p![code, g(&sh, "customer_id"), g(&sh, "project_id"), num(version), title, "draft", num(numd(g(&sh, "discount"), 0.0)), g(&sh, "note"), num(numd(g(&sh, "total_amount"), 0.0)), mid, now, now]) {
                        Ok(r) => { id = rid(&r); break; }
                        Err(e) => { if !e.contains("UNIQUE") { return Err(e); } }
                    }
                }
                if !truthy(&id) { return o(bad("报价单编号生成失败，请重试", 500)); }
                insert_items(&id, &src_items, &now)?;
                audit(db, &me, "quote_sheet", &id, "copy", g(&sh, "code"), &json!(code), &json!(format!("从 V{} 复制为 V{}", s(g(&sh, "version")), fstr(version))))?;
                return o(json(json!({"ok": true, "id": id, "code": code, "version": num(version), "status": "draft", "total_amount": if see { num(numd(g(&sh, "total_amount"), 0.0)) } else { V::Null }})));
            }
            if act == "confirm" {
                if st(g(&sh, "status")) == "confirmed" { return o(bad400("报价单已确认")); }
                if st(g(&sh, "status")) == "archived" { return o(bad400("报价单已归档，不能再确认")); }
                db.run("UPDATE quote_sheets SET status='confirmed',updated_at=? WHERE id=?", &p![now_cn(), sid])?;
                audit(db, &me, "quote_sheet", &sid, "confirm", &json!("draft"), &json!("confirmed"), g(&sh, "code"))?;
                return o(json(json!({"ok": true, "id": sid, "status": "confirmed"})));
            }
            if act == "compare" {
                let to = n0(&json!(cx.req.q("to").unwrap_or_default()));
                if to == 0.0 { return o(bad400("请指定要对比的版本 to")); }
                let bsh = load_sheet(&num(to))?;
                if !truthy(&bsh) { return o(bad("对比版本不存在，或你没有权限查看", 404)); }
                if n(g(&sh, "customer_id")) != n(g(&bsh, "customer_id")) { return o(bad400("只能对比同一客户的报价版本")); }
                let key = |it: &V| format!("{}\u{1}{}", s(g(it, "space")), s(g(it, "name")));
                let mk = |v: Vec<V>| { let mut mp: Vec<(String, V)> = vec![]; for it in v { let k = key(&it); match mp.iter_mut().find(|x| x.0 == k) { Some(e) => e.1 = it, None => mp.push((k, it)) } } mp };
                let (am, bm) = (mk(items_of(&sid)?), mk(items_of(g(&bsh, "id"))?));
                let (mut only_a, mut only_b, mut changed) = (vec![], vec![], vec![]);
                for (k, it) in &am {
                    let ot = match bm.iter().find(|x| &x.0 == k) { Some(x) => &x.1, None => { only_a.push(mask_item(item_pub(it))); continue; } };
                    let (qa, qb) = (numd(g(it, "qty"), 0.0), numd(g(ot, "qty"), 0.0));
                    if qa != qb || rr(g(it, "unit_price")) != rr(g(ot, "unit_price")) {
                        changed.push(json!({"space": g(it, "space"), "name": g(it, "name"),
                            "a": {"qty": num(qa), "unit_price": if see { num(rr(g(it, "unit_price"))) } else { V::Null }}, "b": {"qty": num(qb), "unit_price": if see { num(rr(g(ot, "unit_price"))) } else { V::Null }}}));
                    }
                }
                for (k, it) in &bm { if !am.iter().any(|x| &x.0 == k) { only_b.push(mask_item(item_pub(it))); } }
                return o(json(json!({"a": {"id": sid, "code": g(&sh, "code"), "version": g(&sh, "version")}, "b": {"id": g(&bsh, "id"), "code": g(&bsh, "code"), "version": g(&bsh, "version")}, "only_a": only_a, "only_b": only_b, "changed": changed})));
            }
            // export
            let items: Vec<V> = items_of(&sid)?.into_iter().filter(|it| !strn(g(it, "space"), 50).is_empty() && !strn(g(it, "name"), 100).is_empty()).collect();
            let amt = |v: f64| if see { num(v) } else { json!("") };
            let mut lines = vec![["空间", "产品", "分类", "材质", "颜色", "长", "宽", "高", "数量", "单位", "单价", "小计", "优惠", "备注"].join(",")];
            let (mut sum, mut dsum) = (0.0, 0.0);
            for it in &items {
                let stt = subtotal(it); sum += stt; dsum += numd(g(it, "discount"), 0.0);
                let mut cells: Vec<V> = ["space", "name", "category", "material", "color", "length", "width", "height", "qty", "unit"].iter().map(|k| g(it, k).clone()).collect();
                cells.extend([amt(rr(g(it, "unit_price"))), amt(stt), amt(rr(g(it, "discount"))), g(it, "note").clone()]);
                lines.push(cells.iter().map(csv_cell).collect::<Vec<_>>().join(","));
            }
            let (sum, dsum) = (r2(sum), r2(dsum));
            let sd = numd(g(&sh, "discount"), 0.0);
            let total = r2(sum - sd);
            let mut cells: Vec<V> = vec![json!("合计")]; for _ in 0..10 { cells.push(json!("")); }
            cells.extend([amt(sum), amt(dsum), json!(if see && sd != 0.0 { format!("整单优惠 {}，应付 {}", fstr(rr(g(&sh, "discount"))), fstr(total)) } else { String::new() })]);
            lines.push(cells.iter().map(csv_cell).collect::<Vec<_>>().join(","));
            audit(db, &me, "quote_sheet", &sid, "export", g(&sh, "code"), &json!(""), &json!(format!("导出 {} 行", items.len())))?;
            return o(Resp { status: 200, headers: vec![("content-type".into(), "text/csv; charset=utf-8".into()),
                ("content-disposition".into(), format!("attachment; filename=\"{}.csv\"", s(g(&sh, "code")))), ("cache-control".into(), "no-store".into())],
                body: format!("\u{feff}{}", lines.join("\r\n")).into_bytes() });
        }
    }

    if let Some(mm) = rmatch(r"^/quote-sheets/(\d+)$", &p) {
        if m == "PATCH" || m == "DELETE" || m == "GET" {
            if !can(&me, "deal.quote") { return deny(); }
            let sh = load_sheet(&cap_n(&mm, 1))?;
            if !truthy(&sh) { return o(bad(NF, 404)); }
            let sid = g(&sh, "id").clone();
            if m == "PATCH" {
                if st(g(&sh, "status")) != "draft" { return o(bad400("只有草稿可以修改")); }
                let b = cx.body();
                let mut sets: Vec<String> = vec![]; let mut args: Vec<V> = vec![]; let mut changed: Vec<String> = vec![];
                if has(&b, "title") {
                    let v = strn(g(&b, "title"), 100);
                    if v.is_empty() { return o(bad400("标题不能为空")); }
                    if g(&sh, "title").as_str() != Some(&v) { sets.push("title=?".into()); args.push(json!(v)); changed.push(format!("标题 {}→{}", s(g(&sh, "title")), v)); }
                }
                let mut discount = numd(g(&sh, "discount"), 0.0);
                if has(&b, "discount") {
                    let v = if blank(g(&b, "discount")) { 0.0 } else { numd(g(&b, "discount"), f64::NAN) };
                    if !v.is_finite() || v < 0.0 { return o(bad400("整单优惠不能为负数")); }
                    if v != discount { discount = v; sets.push("discount=?".into()); args.push(num(v)); changed.push(format!("整单优惠 {}→{}", s(g(&sh, "discount")), fstr(v))); }
                }
                if has(&b, "note") {
                    let v = sn(&strn(g(&b, "note"), 500));
                    let old = if truthy(g(&sh, "note")) { g(&sh, "note").clone() } else { V::Null };
                    if v != old { sets.push("note=?".into()); args.push(v); changed.push("备注".into()); }
                }
                let mut items: Option<Vec<V>> = None;
                if has(&b, "items") {
                    let ni = match norm_items(g(&b, "items")) { Ok(x) => x, Err(e) => return o(bad400(&e)) };
                    changed.push(format!("明细 {} 行", ni.len()));
                    items = Some(ni);
                }
                let cur = match &items { Some(x) => x.clone(), None => items_of(&sid)? };
                let total = total_of(&cur, discount);
                if total < 0.0 { return o(bad400("优惠金额不能超过报价合计")); }
                sets.push("total_amount=?".into()); sets.push("updated_at=?".into()); args.push(num(total)); args.push(json!(now_cn())); args.push(sid.clone());
                let mut stmts = vec![(format!("UPDATE quote_sheets SET {} WHERE id=?", sets.join(",")), args)];
                if let Some(its) = &items {
                    stmts.push(("DELETE FROM quote_sheet_items WHERE sheet_id=?".into(), vec![sid.clone()]));
                    for it in its { stmts.push(item_stmt(&sid, it, &now_cn())); }
                }
                db.batch(&stmts)?;
                audit(db, &me, "quote_sheet", &sid, "update", g(&sh, "code"), &json!(""), &json!(jslice(&changed.join("；"), 0, Some(200))))?;
                return o(json(json!({"ok": true, "id": sid, "total_amount": if see { num(total) } else { V::Null }, "item_count": cur.len()})));
            }
            if m == "DELETE" {
                if st(g(&sh, "status")) != "draft" { return o(bad400("只有草稿可以删除")); }
                db.batch(&[("DELETE FROM quote_sheet_items WHERE sheet_id=?".into(), vec![sid.clone()]), ("DELETE FROM quote_sheets WHERE id=?".into(), vec![sid.clone()])])?;
                audit(db, &me, "quote_sheet", &sid, "delete", g(&sh, "code"), &json!(""), g(&sh, "title"))?;
                return o(json(json!({"ok": true})));
            }
            let items: Vec<V> = items_of(&sid)?.iter().map(|it| mask_item(item_pub(it))).collect();
            return o(json(mask_sheet(merge(&sh, json!({"total_amount": num(rr(g(&sh, "total_amount"))), "items": items})))));
        }
    }
    Ok(None)
}
