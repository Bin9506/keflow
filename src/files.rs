//! Port of upload / file / export / backups / trash / wipe from node-ref/src/index.js.
#![allow(non_snake_case)]
use crate::core::*;
use crate::customers::{es, o};
use crate::p;
use crate::rt::*;

/// atob(): forgiving base64 (whitespace ignored, padding optional); Err like Node's DOMException text
pub fn atob(x: &str) -> R<Vec<u8>> {
    use base64::Engine;
    let cfg = base64::engine::GeneralPurposeConfig::new().with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent).with_decode_allow_trailing_bits(true);
    let eng = base64::engine::GeneralPurpose::new(&base64::alphabet::STANDARD, cfg);
    let clean: String = x.chars().filter(|c| !matches!(c, ' ' | '\t' | '\n' | '\x0c' | '\r')).collect();
    eng.decode(clean.as_bytes()).map_err(|_| "Invalid character".to_string())
}
fn uuid4() -> String {
    let mut b = rand_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{:02x}", x)).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}
/// minimal multipart/form-data reader: returns (filename, content-type, bytes) of the part named "file"
fn form_file(ct: &str, body: &[u8]) -> R<Option<(String, String, Vec<u8>)>> {
    let lower = ct.to_lowercase();
    if !lower.contains("multipart/form-data") {
        if lower.contains("application/x-www-form-urlencoded") { return Ok(None); }
        return Err("Content-Type was not one of \"multipart/form-data\" or \"application/x-www-form-urlencoded\".".into());
    }
    let bpos = lower.find("boundary=").ok_or_else(|| "Could not parse content as FormData.".to_string())?;
    let mut bd = ct[bpos + 9..].split(';').next().unwrap_or("").trim().to_string();
    if bd.starts_with('"') && bd.ends_with('"') && bd.len() >= 2 { bd = bd[1..bd.len() - 1].to_string(); }
    let delim = format!("--{}", bd).into_bytes();
    let find = |hay: &[u8], needle: &[u8], from: usize| -> Option<usize> { if needle.is_empty() || hay.len() < needle.len() { return None; } (from..=hay.len() - needle.len()).find(|&i| &hay[i..i + needle.len()] == needle) };
    let mut pos = match find(body, &delim, 0) { Some(i) => i + delim.len(), None => return Err("Could not parse content as FormData.".into()) };
    loop {
        if body[pos..].starts_with(b"--") { return Ok(None); }
        if body[pos..].starts_with(b"\r\n") { pos += 2; }
        let hend = match find(body, b"\r\n\r\n", pos) { Some(i) => i, None => return Ok(None) };
        let head = String::from_utf8_lossy(&body[pos..hend]).to_string();
        let dstart = hend + 4;
        let mut close = b"\r\n".to_vec(); close.extend_from_slice(&delim);
        let dend = match find(body, &close, dstart) { Some(i) => i, None => return Ok(None) };
        let (mut pname, mut fname, mut ptype) = (String::new(), None::<String>, String::new());
        for line in head.split("\r\n") {
            let ll = line.to_lowercase();
            if ll.starts_with("content-disposition:") {
                if let Some(c) = re(r#"(?i)[; ]name="([^"]*)""#).captures(line) { pname = c[1].to_string(); }
                if let Some(c) = re(r#"(?i)filename="([^"]*)""#).captures(line) { fname = Some(c[1].to_string()); }
            } else if ll.starts_with("content-type:") { ptype = line[13..].trim().to_string(); }
        }
        if pname == "file" {
            return Ok(match fname { Some(f) => Some((f, ptype, body[dstart..dend].to_vec())), None => None });
        }
        pos = dend + close.len();
    }
}
fn csv_cell(v: &V) -> String {
    let x = if v.is_null() { String::new() } else { s(v) };
    if x.contains('"') || x.contains(',') || x.contains('\n') || x.contains('\r') { format!("\"{}\"", x.replace('"', "\"\"")) } else { x }
}
fn gz_text(row: &V) -> R<String> {
    if g(row, "enc").as_str() == Some("gzip") {
        let raw = atob(&s(g(row, "json")))?;
        Ok(String::from_utf8_lossy(&gunzip(&raw)?).to_string())
    } else { Ok(s(g(row, "json"))) }
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;

    /* 上传 */
    if p == "/upload" && m == "POST" {
        let (mut b64s, mut mime, mut cid, name);
        mime = "image/jpeg".to_string(); cid = V::Null;
        let ct_raw = cx.req.header("content-type").unwrap_or("").to_string();
        if ct_raw.to_lowercase().contains("application/json") {
            let b = cx.body();
            let raw = s0(g(&b, "data"));
            b64s = raw.clone();
            if let Some(rest) = raw.strip_prefix("data:") {
                let ml = rest.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '/' | '+' | '.' | '-'))).unwrap_or(rest.len());
                if ml > 0 && rest[ml..].starts_with(";base64,") { mime = rest[..ml].to_string(); b64s = rest[ml + 8..].to_string(); }
            }
            if truthy(g(&b, "cid")) { let c = n(g(&b, "cid")); cid = if c.is_nan() || c == 0.0 { V::Null } else { num(c) }; }
            name = jslice(s0(g(&b, "name")).trim(), 0, Some(200));
        } else {
            match form_file(&ct_raw, &cx.req.body)? {
                Some((fname, ftype, bytes)) if !bytes.is_empty() => {
                    mime = if ftype.is_empty() { "application/octet-stream".to_string() } else { ftype.to_lowercase() };
                    name = jslice(fname.trim(), 0, Some(200));
                    b64s = b64(&bytes);
                }
                _ => return o(bad400("没有文件")),
            }
        }
        if b64s.is_empty() { return o(bad400("没有文件")); }
        let is_dwg_name = rtest(r"(?i)\.(dwg|dxf)$", &name);
        // v2.5: 报价单常见是 Excel / WPS / Word
        let is_doc_name = rtest(r"(?i)\.(xlsx|xls|et|csv|docx|doc|wps)$", &name);
        // v3.1：量房包（尺迹导出 .zip）原样存，不解压预览
        let is_zip_name = rtest(r"(?i)\.zip$", &name);
        mime = mime.to_lowercase();
        // S2 安全：上传的 SVG 会在同源 inline 执行脚本（存储型 XSS），不再接受 SVG
        if mime.contains("svg") || rtest(r"(?i)\.svgz?$", &name) { return o(bad400("不支持 SVG 文件，请上传 PNG/JPG 等图片")); }
        let allowed = mime.starts_with("image/") || mime == "application/pdf"
            || ["image/vnd.dwg", "application/dwg", "application/x-dwg", "application/dxf"].contains(&mime.as_str())
            || ((mime == "application/octet-stream" || mime.is_empty()) && is_dwg_name)
            || is_doc_name
            || is_zip_name || ["application/zip", "application/x-zip-compressed", "application/x-zip", "multipart/x-zip"].contains(&mime.as_str());
        if !allowed { return o(bad400("不支持的文件类型")); }
        b64s = b64s.chars().filter(|c| !(c.is_whitespace() || *c == '\u{feff}')).collect();
        let size = (jlen(&b64s) as f64 * 3.0 / 4.0).floor();
        let max_mb = if is_zip_name || mime.contains("zip") { 20.0 } else { 12.0 };
        if size > max_mb * 1024.0 * 1024.0 { return o(bad(&format!("文件太大（{}KB），请控制在 {}MB 以内", fstr(jround(size / 1024.0)), fstr(max_mb)), 413)); }
        let ext0 = re(r"(?i)\.([a-z0-9]{1,8})$").captures(&name).map(|c| c[1].to_string())
            .or_else(|| mime.split('/').nth(1).filter(|x| !x.is_empty()).map(|x| x.to_string())).unwrap_or_else(|| "bin".into());
        let mut ext: String = ext0.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).take(8).collect();
        if ext.is_empty() { ext = "bin".into(); }
        let key = format!("p/{}/{}.{}", day_cn(0.0), uuid4(), ext);
        let by = or(g(&me, "id"), V::Null);
        if db.run("INSERT INTO photos(key,cid,mime,b64,size,by_id,created_at,name) VALUES(?,?,?,?,?,?,?,?)",
            &p![key, cid, mime, b64s, num(size), by, now_cn(), sn(&name)]).is_err() {
            db.run("INSERT INTO photos(key,cid,mime,b64,size,by_id,created_at) VALUES(?,?,?,?,?,?,?)", &p![key, cid, mime, b64s, num(size), by, now_cn()])?;
        }
        return o(json(json!({"ok": true, "key": key, "size": num(size), "mime": mime, "name": name, "url": format!("/api/file?key={}", enc_uri(&key))})));
    }
    if p == "/file" && m == "GET" {
        let key = match cx.req.q("key") { Some(k) if !k.is_empty() => k, _ => return o(bad400("缺少 key")) };
        let meta_only = cx.req.q("meta").as_deref() == Some("1");
        // v2.11: 文件按所属客户 / 项目校验；不该看的人和「文件不存在」同一个回答，不透露有没有
        if !file_allowed(db, &me, &key) { return o(bad("文件不存在", 404)); }
        let row = match db.one("SELECT mime,b64,size,name FROM photos WHERE key=?", &p![key]) { Ok(r) => r, Err(_) => db.one("SELECT mime,b64,size FROM photos WHERE key=?", &p![key])? };
        if !truthy(&row) { return o(bad("文件不存在", 404)); }
        let mime = s(&or(g(&row, "mime"), json!("image/jpeg"))); let name = s0(g(&row, "name"));
        if meta_only { return o(json(json!({"ok": true, "key": key, "mime": mime, "name": name, "size": or(g(&row, "size"), json!(0))}))); }
        let body = match g(&row, "b64") { V::String(x) => atob(x)?, other => atob(&s(other))? };
        let mut nm = name.replace(['\r', '\n'], "").trim().to_string();
        if nm.is_empty() { nm = key.split('/').last().unwrap_or("").to_string(); }
        if nm.is_empty() { nm = "file".into(); }
        let mut ascii = String::new();
        for u in nm.encode_utf16() { if (0x20..=0x7e).contains(&u) { if u != 0x22 { ascii.push(u as u8 as char); } } else { ascii.push('_'); } }
        if ascii.is_empty() { ascii = "file".into(); }
        let encoded = enc_uri(&nm).replace('\'', "%27").replace('(', "%28").replace(')', "%29").replace('*', "%2A");
        // S2 安全：老数据里的 SVG 一律按附件 + 八位字节流下发，并加 CSP sandbox，绝不让它在同源里当页面/脚本跑
        let mime_l = mime.to_lowercase();
        let is_svg = mime_l.contains("svg") || rtest(r"(?i)\.svgz?$", &name) || rtest(r"(?i)\.svgz?$", &key);
        let typ = if is_svg || rtest("(?i)dwg|dxf", &mime_l) || rtest(r"(?i)\.(dwg|dxf)$", &name) || !(mime_l.starts_with("image/") || mime_l == "application/pdf") { "attachment" } else { "inline" };
        let ctype = if is_svg { "application/octet-stream".to_string() } else { mime.clone() };
        let mut hdrs: Vec<(String, String)> = vec![
            ("content-type".into(), ctype), ("cache-control".into(), "private,max-age=86400".into()),
            ("content-disposition".into(), format!("{}; filename=\"{}\"; filename*=UTF-8''{}", typ, ascii, encoded)),
            ("x-content-type-options".into(), "nosniff".into())];
        if is_svg { hdrs.push(("content-security-policy".into(), "sandbox".into())); }
        return o(Resp { status: 200, headers: hdrs, body });
    }

    /* 导出 CSV */
    if p == "/export" && m == "GET" {
        let t = cx.req.q("t").filter(|x| !x.is_empty()).unwrap_or_else(|| "customers".into());
        let (sc_sql, sc_args) = scope(&me);
        let scc = sc_sql.replacen("owner_id", "c.owner_id", 1);
        let nz = |v: &V| -> V { if v.is_null() { es() } else { v.clone() } };
        let orv = |v: &V, d: V| -> V { or(v, d) };
        let yes = |v: &V| -> V { json!(if truthy(v) { "是" } else { "否" }) };
        let (label, rows, head, cells): (&str, Vec<V>, Vec<&str>, Box<dyn Fn(&V) -> Vec<V>>) = match t.as_str() {
            "customers" => {
                let rows: Vec<V> = db.all(&format!("SELECT c.*, u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id WHERE 1=1{} AND c.deleted_at IS NULL ORDER BY c.id", sc_sql), &sc_args)?.iter().map(|r| mask_customer(&me, r)).collect();
                ("客户清单", rows, vec!["编号", "客户", "手机", "微信", "小区", "户型", "面积", "风格", "阶段", "池子", "渠道", "负责人", "报价合计", "成交额", "已收款", "未收款", "最高进度", "建档时间", "最后跟进", "备注", "无效原因", "产品"],
                 Box::new(move |r: &V| {
                    let mut c: Vec<V> = ["code", "name", "phone", "wechat", "community", "house_type", "area", "style", "stage", "pool", "channel", "owner_name"].iter().map(|k| g(r, k).clone()).collect();
                    c.push(nz(g(r, "quote_amount"))); c.push(nz(g(r, "deal_amount"))); c.push(nz(g(r, "paid_amount")));
                    c.push(if g(r, "deal_amount").is_null() || g(r, "paid_amount").is_null() { es() } else {
                        let d = n(&or(g(r, "deal_amount"), json!(0))) - n(&or(g(r, "paid_amount"), json!(0)));
                        if d.is_nan() { json!("NaN") } else { num(d.max(0.0)) } });
                    c.push(orv(g(r, "max_rank"), json!(0))); c.push(g(r, "created_at").clone()); c.push(orv(g(r, "last_follow_at"), es()));
                    c.push(orv(g(r, "note"), es())); c.push(orv(g(r, "invalid_reason"), es())); c.push(json!(crate::v213::parse_list(&s0(g(r, "products"))).join("、")));
                    c }))
            }
            "followups" => ("跟进记录",
                db.all(&format!("SELECT f.*, c.name cname, c.code ccode, u.name uname FROM followups f JOIN customers c ON c.id=f.customer_id LEFT JOIN users u ON u.id=f.user_id WHERE 1=1{} AND c.deleted_at IS NULL ORDER BY f.at DESC", scc), &sc_args)?,
                vec!["时间", "客户编号", "客户", "方式", "内容", "下一步", "有效", "记录人"],
                Box::new(move |r: &V| vec![g(r, "at").clone(), g(r, "ccode").clone(), g(r, "cname").clone(), g(r, "method").clone(), g(r, "content").clone(), g(r, "next_action").clone(), yes(g(r, "effective")), g(r, "uname").clone()])),
            "payments" => ("收款记录",
                db.all(&format!("SELECT p.*, c.name cname, c.code ccode FROM payments p JOIN customers c ON c.id=p.customer_id WHERE 1=1{} AND c.deleted_at IS NULL ORDER BY p.pay_date DESC, p.id DESC", scc), &sc_args)?,
                vec!["日期", "客户编号", "客户", "类型", "方式", "金额", "备注"],
                Box::new(move |r: &V| vec![g(r, "pay_date").clone(), g(r, "ccode").clone(), g(r, "cname").clone(), g(r, "kind").clone(), g(r, "method").clone(), orv(g(r, "amount"), json!(0)), orv(g(r, "note"), es())])),
            "deliveries" => ("交付进场",
                db.all(&format!("SELECT d.*, c.name cname, c.code ccode FROM deliveries d JOIN customers c ON c.id=d.customer_id WHERE 1=1{} AND c.deleted_at IS NULL ORDER BY d.at DESC, d.id DESC", scc), &sc_args)?,
                vec!["进场时间", "客户编号", "客户", "第几次", "类型", "说明", "有照片", "验收人"],
                Box::new(move |r: &V| vec![g(r, "at").clone(), g(r, "ccode").clone(), g(r, "cname").clone(), g(r, "times").clone(), g(r, "kind").clone(), orv(g(r, "note"), es()), yes(g(r, "photo_key")), orv(g(r, "checker"), es())])),
            _ => return o(bad400("不支持的导出类型")),
        };
        let mut lines: Vec<String> = vec![head.iter().map(|h| csv_cell(&json!(h))).collect::<Vec<_>>().join(",")];
        for r in &rows { lines.push(cells(r).iter().map(csv_cell).collect::<Vec<_>>().join(",")); }
        let csv = format!("\u{feff}{}", lines.join("\r\n"));
        audit_s(db, &me, "export", &json!(rows.len()), "export", "", label, &format!("导出 {} 行", rows.len()))?;
        let br = brand_of(db)?;
        let fnm = format!("crm-{}-{}.csv", t, day_cn(0.0)); let base = format!("{}-{}-{}.csv", s(g(&br, "name")), label, day_cn(0.0));
        return o(Resp { status: 200, headers: vec![("content-type".into(), "text/csv; charset=utf-8".into()),
            ("content-disposition".into(), format!("attachment; filename=\"{}\"; filename*=UTF-8''{}", fnm, enc_uri(&base))), ("cache-control".into(), "no-store".into())], body: csv.into_bytes() });
    }

    /* 备份 */
    if p == "/backups" && m == "GET" {
        if !is_sys_admin(&me) { return o(bad("只有管理员能操作备份", 403)); }
        return o(json(json!({"rows": db.all("SELECT at,kind,bytes,raw,enc FROM backups ORDER BY at DESC LIMIT 20", &[])?})));
    }
    if p == "/backups" && m == "POST" {
        if !is_sys_admin(&me) { return o(bad("只有管理员能操作备份", 403)); }
        let r = make_backup(db, "manual")?;
        return o(json(merge(&json!({"ok": true}), r)));
    }
    if p == "/backups/restore" && m == "POST" {
        if !is_sys_admin(&me) { return o(bad("只有管理员能恢复数据", 403)); }
        let b = cx.body();
        if s0(g(&b, "confirm")) != "RESTORE" { return o(bad("请传 confirm=\"RESTORE\" 确认覆盖当前数据", 400)); }
        let at = s0(g(&b, "at"));
        let row = if !at.is_empty() { db.one("SELECT * FROM backups WHERE at=?", &p![at])? } else { db.one("SELECT * FROM backups ORDER BY at DESC LIMIT 1", &[])? };
        if !truthy(&row) { return o(bad("找不到这份备份", 404)); }
        let dump = gz_text(&row)?;
        let data = match jparse(&dump) { Ok(d) => d, Err(_) => return o(bad("备份内容无法解析", 500)) };
        if !truthy(&data) || g(&data, "app").as_str() != Some("keflow") || !truthy(g(&data, "tables")) { return o(bad("不是 keflow 的备份文件", 400)); }
        // v2.19：先检查每张表行数（上限 500000 行），超过就整单拒绝，绝不写一半
        {
            let empty = Map::new();
            for (t, rows) in g(&data, "tables").as_object().unwrap_or(&empty) {
                if ["photos", "sessions", "backups"].contains(&t.as_str()) { continue; }
                if let V::Array(a) = rows { if a.len() > 500_000 { return o(bad(&format!("备份里的表 {} 有 {} 行，超过单表 50 万行上限，已中止恢复（当前数据未改动）", t, a.len()), 400)); } }
            }
        }
        make_backup(db, "auto")?;
        let keep_admin = crate::data_io::admin_save(db)?;
        let mut report = json!({});
        let empty = Map::new();
        for (t, rows) in g(&data, "tables").as_object().unwrap_or(&empty) {
            if t == "photos" { set(&mut report, t, json!("skipped(photos 照片字节独立存放，不随库内快照恢复)")); continue; }
            if t == "sessions" || t == "backups" { continue; }
            if !truthy(&db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", &p![t])?) { set(&mut report, t, json!("skipped(no table)")); continue; }
            let rows = match rows { V::Array(a) => a, _ => { set(&mut report, t, json!("skipped(bad)")); continue; } };
            let cols = db.all(&format!("PRAGMA table_info({})", t), &[])?;
            let names: Vec<String> = cols.iter().map(|c| s(g(c, "name"))).collect();
            let keys: Vec<String> = match rows.first() { Some(V::Object(r0)) => r0.keys().filter(|k| names.contains(k)).cloned().collect(), Some(V::Null) => return Err("Cannot convert undefined or null to object".into()), _ => vec![] };
            let mut stmts: Vec<(String, Vec<V>)> = vec![(format!("DELETE FROM {}", t), vec![])];
            let mut written = 0usize;
            for r in rows.iter() {
                if keys.is_empty() { break; }
                if r.is_null() { return Err("Cannot read properties of null (reading '".to_string() + &keys[0] + "')"); }
                stmts.push((format!("INSERT INTO {} ({}) VALUES ({})", t, keys.join(","), qmarks(keys.len())), keys.iter().map(|k| g(r, k).clone()).collect()));
                written += 1;
                if stmts.len() >= 400 { db.batch(&stmts)?; stmts.clear(); }
            }
            if !stmts.is_empty() { db.batch(&stmts)?; }
            // v2.19：不再静默截断，报告写实际写入行数（与源行数一致）
            set(&mut report, t, json!(written));
        }
        crate::data_io::admin_keep(db, &keep_admin)?;
        let _ = crate::stage_flow::init33(db); let _ = crate::stage_flow::init35(db); let _ = db.run("DELETE FROM settings WHERE k='v28_init'", &[]); crate::v28::init28(db)?; crate::v210::init210(db)?; let _ = db.run("DELETE FROM settings WHERE k='v31_init'", &[]); let _ = crate::link::init31(db); let _ = db.run("DELETE FROM settings WHERE k='v218_init'", &[]); let _ = crate::link::init218(db); let _ = crate::stage_flow::init319(db); let _ = crate::channels::init(db);
        deal_sync_all(db)?;
        let ntab = report.as_object().map(|x| x.len()).unwrap_or(0);
        audit(db, &me, "system", &json!(0), "restore", g(&row, "at"), &json!(now_cn()), &json!(format!("从库内快照恢复 {} 张表", ntab)))?;
        return o(json(json!({"ok": true, "restored_at": g(&row, "at"), "tables": report})));
    }
    if p == "/backups/latest" && m == "GET" {
        if !is_sys_admin(&me) { return o(bad("只有管理员能操作备份", 403)); }
        let row = match cx.req.q("at").filter(|x| !x.is_empty()) { Some(at) => db.one("SELECT * FROM backups WHERE at=?", &p![at])?, None => db.one("SELECT * FROM backups ORDER BY at DESC LIMIT 1", &[])? };
        if !truthy(&row) { return o(bad("还没有备份", 404)); }
        let out = gz_text(&row)?;
        let at = s(g(&row, "at"));
        let dg: String = digits(&at).chars().take(12).collect();
        let base = format!("{}-备份-{}.json", s(g(&brand_of(db)?, "name")), jslice(&at, 0, Some(10)));
        return o(Resp { status: 200, headers: vec![("content-type".into(), "application/json; charset=utf-8".into()),
            ("content-disposition".into(), format!("attachment; filename=\"{}-backup.json\"; filename*=UTF-8''{}", dg, enc_uri(&base))), ("cache-control".into(), "no-store".into())], body: out.into_bytes() });
    }

    /* 回收站 */
    let can_trash = can(&me, "cust.del") || can(&me, "cust.edit") || can(&me, "user.manage");
    if p == "/trash" && m == "GET" {
        if !can_trash { return o(bad("当前角色没有「回收站」权限", 403)); }
        let rows = db.all("SELECT c.id,c.code,c.name,c.phone,c.community,c.stage,c.pool,
        c.quote_amount,c.deal_amount,c.deleted_at,c.del_reason,c.del_batch,u.name del_by,
        CAST(julianday(?) - julianday(substr(c.deleted_at,1,19)) AS INTEGER) gone_days
      FROM customers c LEFT JOIN users u ON u.id=c.deleted_by
      WHERE c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC LIMIT 500", &p![now_cn()[..19].to_string()])?;
        let list: Vec<V> = rows.iter().map(|r| merge(r, json!({"days_left": num((TRASH_DAYS - n0(g(r, "gone_days"))).max(0.0))}))).collect();
        let mut bm: Vec<(String, V)> = vec![];
        for r in &list {
            if truthy(g(r, "del_batch")) {
                let k = s(g(r, "del_batch"));
                let i = match bm.iter().position(|x| x.0 == k) { Some(i) => i, None => { bm.push((k.clone(), json!({"batch": g(r, "del_batch"), "n": 0, "at": g(r, "deleted_at"), "by": g(r, "del_by")}))); bm.len() - 1 } };
                let c = n(g(&bm[i].1, "n")) + 1.0; set(&mut bm[i].1, "n", num(c));
            }
        }
        let cnt = |sql: &str| -> R<V> { Ok(g(&db.one(sql, &[])?, "n").clone()) };
        let live = json!({
            "customers": cnt("SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL")?,
            "followups": cnt("SELECT COUNT(*) n FROM followups f JOIN customers c ON c.id=f.customer_id WHERE c.deleted_at IS NULL")?,
            "payments": cnt("SELECT COUNT(*) n FROM payments p JOIN customers c ON c.id=p.customer_id WHERE c.deleted_at IS NULL")?,
            "quotes": cnt("SELECT COUNT(*) n FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE c.deleted_at IS NULL")?,
            "deliveries": cnt("SELECT COUNT(*) n FROM deliveries d JOIN customers c ON c.id=d.customer_id WHERE c.deleted_at IS NULL")?});
        let total = list.len();
        return o(json(json!({"rows": list, "total": total, "days": num(TRASH_DAYS), "batches": bm.into_iter().map(|x| x.1).collect::<Vec<V>>(), "live": live})));
    }
    if p == "/trash/restore-batch" && m == "POST" {
        if !can_trash { return o(bad("当前角色没有「回收站」权限", 403)); }
        let b = cx.body();
        let batch = s0(g(&b, "batch"));
        if batch.is_empty() { return o(bad400("缺少批次号")); }
        let nn = g(&db.one("SELECT COUNT(*) n FROM customers WHERE del_batch=? AND deleted_at IS NOT NULL", &p![batch])?, "n").clone();
        db.run("UPDATE customers SET deleted_at=NULL,deleted_by=NULL,del_reason='',del_batch=NULL WHERE del_batch=? AND deleted_at IS NOT NULL", &p![batch])?;
        audit_s(db, &me, "customer", &json!(0), "restore", &batch, &format!("恢复 {} 户", s(&nn)), "整批恢复")?;
        return o(json(json!({"ok": true, "n": nn})));
    }
    if p == "/trash/purge" && m == "POST" {
        if !can(&me, "cust.del") && !can(&me, "user.manage") { return o(bad("当前角色没有「彻底删除」权限", 403)); }
        let b = cx.body();
        let batch = s0(g(&b, "batch"));
        let ids: Vec<V> = if !batch.is_empty() { db.all("SELECT id FROM customers WHERE del_batch=? AND deleted_at IS NOT NULL", &p![batch])? } else { db.all("SELECT id FROM customers WHERE deleted_at IS NOT NULL", &[])? }
            .iter().map(|r| g(r, "id").clone()).collect();
        purge_customer_ids(db, &ids)?;
        audit_s(db, &me, "customer", &json!(0), "purge", if batch.is_empty() { "全部" } else { &batch }, &format!("彻底删除 {} 户", ids.len()), "")?;
        return o(json(json!({"ok": true, "n": ids.len()})));
    }
    if let Some(tm) = rmatch(r"^/trash/(\d+)(/restore)?$", &p) {
        if !can_trash { return o(bad("当前角色没有「回收站」权限", 403)); }
        let id = cap_n(&tm, 1);
        let c = db.one("SELECT id,name FROM customers WHERE id=? AND deleted_at IS NOT NULL", &p![id])?;
        if !truthy(&c) { return o(bad("回收站里没有这条客户", 404)); }
        if tm.get(2).map(|x| !x.is_empty()).unwrap_or(false) {
            db.run("UPDATE customers SET deleted_at=NULL,deleted_by=NULL,del_reason='',del_batch=NULL WHERE id=?", &p![id])?;
            audit(db, &me, "customer", &id, "restore", g(&c, "name"), &es(), &json!("从回收站恢复"))?;
            return o(json(json!({"ok": true})));
        }
        if m != "DELETE" { return o(bad("接口不存在", 404)); }
        if !can(&me, "cust.del") && !can(&me, "user.manage") { return o(bad("当前角色没有「彻底删除」权限", 403)); }
        purge_customer_ids(db, &[id.clone()])?;
        audit(db, &me, "customer", &id, "purge", g(&c, "name"), &es(), &json!("彻底删除"))?;
        return o(json(json!({"ok": true})));
    }

    /* 交店前清空 */
    if p == "/wipe" && m == "POST" {
        if !is_sys_admin(&me) { return o(bad("只有管理员能清空数据", 403)); }
        let b = cx.body();
        if s0(g(&b, "confirm")).trim() != "清空" { return o(bad400("请按提示输入「清空」两个字")); }
        let u = db.one("SELECT pass_hash,salt FROM users WHERE id=?", &p![g(&me, "id")])?;
        if !truthy(&u) || hash_pw(&s0(g(&b, "password")), &s(g(&u, "salt"))) != s(g(&u, "pass_hash")) { return o(bad400("登录密码不对")); }
        let nn = g(&db.one("SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL", &[])?, "n").clone();
        let nf = g(&db.one("SELECT COUNT(*) n FROM followups", &[])?, "n").clone();
        let batch = format!("W{}", base36(now_ms()).to_uppercase());
        db.run("UPDATE customers SET deleted_at=?,deleted_by=?,del_reason=?,del_batch=? WHERE deleted_at IS NULL", &p![now_cn(), g(&me, "id"), "交店前整批清空", batch])?;
        db.run("DELETE FROM backups", &[])?;
        db.run("DELETE FROM audit", &[])?;
        db.run("DELETE FROM sessions WHERE user_id<>?", &p![g(&me, "id")])?;
        audit_s(db, &me, "settings", &json!(0), "wipe", "", &format!("{} 户", s(&nn)), &format!("清空全部业务数据（含 {} 条跟进），可在回收站整批恢复", s(&nf)))?;
        return o(json(json!({"ok": true, "n": nn, "nf": nf, "batch": batch})));
    }
    Ok(None)
}
fn base36(mut x: i64) -> String {
    if x == 0 { return "0".into(); }
    let mut out = vec![];
    while x > 0 { out.push(std::char::from_digit((x % 36) as u32, 36).unwrap()); x /= 36; }
    out.iter().rev().collect()
}
