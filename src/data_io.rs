//! v2.5: full data export / import (admin only). One file = every table (accounts, roles, settings, business data,
//! audit, uploaded files incl. their bytes). Sessions and the in-DB snapshot table are not part of it.
//! Import validates the whole file first, snapshots the current database to BACKUP_DIR, then replaces everything
//! in one transaction; any error rolls back.
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;
use rusqlite::types::{Value as SV, ValueRef};
use std::io::{Read, Write};

const FORMAT: &str = "keflow-full";
const FORMAT_VERSION: i64 = 1;
/// first schema version that can produce this file
const MIN_SCHEMA: i64 = 26;
const SKIP: [&str; 2] = ["sessions", "backups"];
const MAX_IMPORT: u64 = 2 * 1024 * 1024 * 1024;
/// 解压后的数据上限：防止压缩炸弹 / 超大备份一口气解到内存把容器撑爆（正常全量导出解压后远小于这个数）
const MAX_UNZIPPED: u64 = 512 * 1024 * 1024;

fn e2s<E: std::fmt::Display>(e: E) -> String { e.to_string() }
fn qi(name: &str) -> String { format!("\"{}\"", name.replace('"', "\"\"")) }
fn user_version(db: &Db) -> i64 { db.one("PRAGMA user_version", &[]).ok().map(|r| n0(g(&r, "user_version")) as i64).unwrap_or(0) }
/// data tables of the open database, in name order
fn tables(db: &Db, schema: &str) -> R<Vec<String>> {
    let rows = db.all(&format!("SELECT name FROM {}.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name", schema), &[])?;
    Ok(rows.iter().map(|r| s(g(r, "name"))).filter(|t| !SKIP.contains(&t.as_str())).collect())
}
fn columns(db: &Db, schema: &str, t: &str) -> R<Vec<String>> {
    Ok(db.all(&format!("PRAGMA {}.table_info({})", schema, qi(t)), &[])?.iter().map(|c| s(g(c, "name"))).collect())
}
fn tmp_dir(db: &Db) -> String {
    let d = std::path::Path::new(&db.file).parent().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| ".".into());
    format!("{}/import-tmp", d)
}
fn backup_dir() -> String { crate::BACKUP_DIR.get().cloned().unwrap_or_else(|| "./backups".into()) }
fn stamp() -> String { let x = iso(now_ms() + 8 * 3600_000).replace(['-', ':'], "").replace('T', "-"); x[..15].to_string() }

/* ---------- export ---------- */
pub fn export_bytes(db: &Db) -> R<(Vec<u8>, V)> {
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(4));
    let mut w = |x: &str| -> R<()> { gz.write_all(x.as_bytes()).map_err(e2s) };
    let ts = tables(db, "main")?;
    w(&format!("{{\"app\":\"keflow\",\"format\":\"{}\",\"format_version\":{},\"app_ver\":\"{}\",\"schema_version\":{},\"at\":{},\"tables\":{{",
        FORMAT, FORMAT_VERSION, env!("CARGO_PKG_VERSION"), user_version(db), stringify(&json!(now_cn()))))?;
    let mut counts = json!({});
    for (ti, t) in ts.iter().enumerate() {
        let cols = columns(db, "main", t)?;
        if ti > 0 { w(",")?; }
        w(&format!("{}:{{\"cols\":{},\"rows\":[", stringify(&json!(t)), stringify(&json!(cols))))?;
        let sql = format!("SELECT {} FROM {} ORDER BY rowid", cols.iter().map(|c| qi(c)).collect::<Vec<_>>().join(","), qi(t));
        let mut stmt = db.conn.prepare(&sql).map_err(dberr)?;
        let mut rows = stmt.query([]).map_err(dberr)?;
        let mut cnt = 0i64;
        let mut line = String::new();
        while let Some(row) = rows.next().map_err(dberr)? {
            line.clear();
            if cnt > 0 { line.push(','); }
            line.push('[');
            for i in 0..cols.len() {
                if i > 0 { line.push(','); }
                match row.get_ref(i).map_err(dberr)? {
                    ValueRef::Null => line.push_str("null"),
                    ValueRef::Integer(x) => line.push_str(&x.to_string()),
                    ValueRef::Real(x) => { if x.is_finite() { line.push_str(&serde_json::to_string(&x).map_err(e2s)?); } else { line.push_str("null"); } }
                    ValueRef::Text(x) => line.push_str(&serde_json::to_string(&String::from_utf8_lossy(x)).map_err(e2s)?),
                    ValueRef::Blob(x) => { line.push_str("{\"$b64\":\""); line.push_str(&b64(x)); line.push_str("\"}"); }
                }
            }
            line.push(']');
            w(&line)?;
            cnt += 1;
        }
        w("]}")?;
        set(&mut counts, t, json!(cnt));
    }
    let seq = db.all("SELECT name,seq FROM sqlite_sequence", &[]).unwrap_or_default();
    let mut sq = json!({});
    for r in &seq { set(&mut sq, &s(g(r, "name")), g(r, "seq").clone()); }
    w(&format!("}},\"seq\":{},\"counts\":{},\"end\":true}}", stringify(&sq), stringify(&counts)))?;
    drop(w);
    Ok((gz.finish().map_err(e2s)?, counts))
}

/* ---------- import: parse + validate (touches nothing) ---------- */
struct Parsed { data: V, summary: V }
fn fail(msg: &str) -> String { format!("{}。数据没有任何变化", msg) }
fn parse_file(db: &Db, path: &str) -> R<Parsed> {
    let f = std::fs::File::open(path).map_err(|_| fail("没有找到上传的文件，请重新选择文件"))?;
    let mut raw = Vec::new();
    {
        // 解压时最多读到上限 +1 字节：超过了就不继续解，避免 OOM
        let mut dec = flate2::read::GzDecoder::new(std::io::BufReader::new(f)).take(MAX_UNZIPPED + 1);
        dec.read_to_end(&mut raw).map_err(|_| fail("文件打不开：不是 keflow 导出的「全部数据」文件，或者文件已损坏"))?;
    }
    if raw.len() as u64 > MAX_UNZIPPED { return Err(fail(&format!("文件解压后太大（超过 {} MB），已停止导入", MAX_UNZIPPED / 1024 / 1024))); }
    let data: V = serde_json::from_slice(&raw).map_err(|_| fail("文件内容读不出来：文件已损坏或不完整"))?;
    drop(raw);
    if g(&data, "app").as_str() != Some("keflow") { return Err(fail("这不是 keflow 的数据文件")); }
    if g(&data, "format").as_str() != Some(FORMAT) { return Err(fail("这是旧的「库内备份」文件，不是「导出全部数据」生成的文件，不能在这里导入")); }
    if g(&data, "format_version").as_i64() != Some(FORMAT_VERSION) { return Err(fail(&format!("这个文件的格式版本（{}）本系统不认识", s(g(&data, "format_version"))))); }
    let cur = user_version(db);
    let sv = match g(&data, "schema_version").as_i64() { Some(x) => x, None => return Err(fail("文件缺少版本标记")) };
    if sv > cur { return Err(fail("这个文件来自更新的版本，请先把本系统升级后再导入")); }
    if sv < MIN_SCHEMA { return Err(fail("这个文件来自旧版本，无法导入")); }
    if g(&data, "end") != &json!(true) { return Err(fail("文件不完整（没有结尾标记）")); }
    let ft = match g(&data, "tables") { V::Object(m) => m, _ => return Err(fail("文件里没有数据表")) };
    let mine = tables(db, "main")?;
    let mut counts = json!({});
    for (t, body) in ft.iter() {
        if !mine.contains(t) { return Err(fail(&format!("文件里有本系统没有的表（{}）", jslice(t, 0, Some(40))))); }
        let have = columns(db, "main", t)?;
        let cols = match g(body, "cols") { V::Array(a) => a, _ => return Err(fail(&format!("表 {} 的格式不对", t))) };
        if cols.is_empty() { return Err(fail(&format!("表 {} 的格式不对", t))); }
        for c in cols { match c.as_str() { Some(x) if have.iter().any(|h| h == x) => {}, _ => return Err(fail(&format!("表 {} 里有本系统没有的字段", t))) } }
        let rows = match g(body, "rows") { V::Array(a) => a, _ => return Err(fail(&format!("表 {} 的格式不对", t))) };
        for r in rows {
            let ra = match r { V::Array(a) => a, _ => return Err(fail(&format!("表 {} 里有格式不对的行", t))) };
            if ra.len() != cols.len() { return Err(fail(&format!("表 {} 里有格式不对的行", t))); }
            for v in ra {
                let ok = match v { V::Null | V::Number(_) | V::String(_) => true, V::Object(m) => m.len() == 1 && m.get("$b64").map(|x| x.is_string()).unwrap_or(false), _ => false };
                if !ok { return Err(fail(&format!("表 {} 里有读不懂的值", t))); }
            }
        }
        if let Some(c) = g(g(&data, "counts"), t).as_i64() { if c != rows.len() as i64 { return Err(fail(&format!("表 {} 的行数和文件记录的不一致，文件不完整", t))); } }
        else { return Err(fail(&format!("表 {} 缺少行数记录，文件不完整", t))); }
        set(&mut counts, t, json!(rows.len()));
    }
    for need in ["users", "customers", "settings", "employees", "user_roles"] { if !ft.contains_key(need) { return Err(fail(&format!("文件里缺少必要的表（{}）", need))); } }
    // somebody must be able to log in and manage afterwards
    let ub = g(&data, "tables").get("users").unwrap();
    let ucols: Vec<&str> = arr(g(ub, "cols")).iter().map(|c| c.as_str().unwrap_or("")).collect();
    let ix = |k: &str| ucols.iter().position(|c| *c == k);
    let (iu, ir, ia, ih, isalt, inm) = (ix("username"), ix("role"), ix("active"), ix("pass_hash"), ix("salt"), ix("name"));
    let mut admins: Vec<String> = vec![]; let mut accounts: Vec<V> = vec![];
    if let (Some(iu), Some(ir), Some(ia), Some(ih), Some(isalt)) = (iu, ir, ia, ih, isalt) {
        for r in arr(g(ub, "rows")) {
            let un = s0(gi(r, iu)); let role = s0(gi(r, ir));
            let active = n0(gi(r, ia)) == 1.0;
            if active { accounts.push(json!({"username": un, "name": inm.map(|i| s0(gi(r, i))).unwrap_or_default()})); }
            if active && truthy(gi(r, ih)) && truthy(gi(r, isalt)) && (un == "admin" || role == "owner" || role == "admin") { admins.push(un); }
        }
    }
    let live_admin = truthy(&admin_save(db)?);
    if admins.is_empty() && !live_admin { return Err(fail("文件里没有能登录的管理员账号，导入后会没人能进系统")); }
    if live_admin && !accounts.iter().any(|a| s0(g(a, "username")) == "admin") { accounts.insert(0, json!({"username": "admin", "name": "管理员"})); }
    let summary = json!({"at": g(&data, "at"), "app_ver": g(&data, "app_ver"), "schema_version": sv, "counts": counts, "accounts": accounts, "admins": admins, "admin_kept": live_admin});
    Ok(Parsed { data, summary })
}
fn to_sql(v: &V) -> R<SV> {
    Ok(match v {
        V::Null => SV::Null,
        V::Number(x) => { if let Some(i) = x.as_i64() { SV::Integer(i) } else { SV::Real(x.as_f64().ok_or("bad number")?) } }
        V::String(x) => SV::Text(x.clone()),
        V::Object(m) => SV::Blob(crate::files::atob(m.get("$b64").and_then(|x| x.as_str()).ok_or("bad blob")?)?),
        _ => return Err("bad value".into()),
    })
}
/// VACUUM INTO BACKUP_DIR/pre-import-<stamp>.db (whole database incl. uploaded files); keeps the newest 5
fn snapshot(db: &Db) -> R<String> {
    let dir = backup_dir();
    std::fs::create_dir_all(&dir).map_err(e2s)?;
    let mut name = format!("pre-import-{}.db", stamp());
    if std::path::Path::new(&format!("{}/{}", dir, name)).exists() { std::thread::sleep(std::time::Duration::from_millis(1100)); name = format!("pre-import-{}.db", stamp()); }
    db.exec(&format!("VACUUM INTO '{}'", format!("{}/{}", dir, name).replace('\'', "''")))?;
    let mut files: Vec<String> = std::fs::read_dir(&dir).map_err(e2s)?.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|f| rtest(r"^pre-import-\d{8}-\d{6}\.db$", f)).collect();
    files.sort();
    let cut = files.len().saturating_sub(5);
    for old in &files[..cut] { let _ = std::fs::remove_file(format!("{}/{}", dir, old)); }
    Ok(name)
}
/// the live built-in administrator (username `admin`) keeps its login through any import / restore
pub fn admin_save(db: &Db) -> R<V> {
    let r = db.one("SELECT id,name,pass_hash,salt,created_at FROM users WHERE username='admin'", &[])?;
    Ok(if truthy(&r) && truthy(g(&r, "pass_hash")) && truthy(g(&r, "salt")) { r } else { V::Null })
}
/// put the saved credentials back on the `admin` row (file's row if it has one, else a new row); its sessions follow the row
pub fn admin_keep(db: &Db, saved: &V) -> R<()> {
    if !truthy(saved) { return Ok(()); }
    let cur = db.one("SELECT id FROM users WHERE username='admin'", &[])?;
    let id: V = if truthy(&cur) {
        db.run("UPDATE users SET pass_hash=?, salt=?, must_change=0, active=1, role='admin' WHERE username='admin'", &p![g(saved, "pass_hash"), g(saved, "salt")])?;
        g(&cur, "id").clone()
    } else {
        let free = !truthy(&db.one("SELECT 1 x FROM users WHERE id=?", &p![g(saved, "id")])?);
        if free {
            db.run("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,'admin',?,'admin',?,?,0,1,?)",
                &p![g(saved, "id"), g(saved, "name"), g(saved, "pass_hash"), g(saved, "salt"), g(saved, "created_at")])?;
            g(saved, "id").clone()
        } else {
            let m = db.run("INSERT INTO users(username,name,role,pass_hash,salt,must_change,active,created_at) VALUES('admin',?,'admin',?,?,0,1,?)",
                &p![g(saved, "name"), g(saved, "pass_hash"), g(saved, "salt"), g(saved, "created_at")])?;
            json!(m.last_row_id)
        }
    };
    db.run("DELETE FROM user_roles WHERE user_id=? AND role_key='owner'", &p![id])?;
    db.run("INSERT OR IGNORE INTO user_roles(user_id,role_key) VALUES(?, 'admin')", &p![id])?;
    if db.table_exists("employees") && !truthy(&db.one("SELECT 1 x FROM employees WHERE user_id=?", &p![id])?) {
        let _ = db.run("INSERT OR IGNORE INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            &p![format!("ADM{}", s(&id)), g(saved, "name"), id, "管理员", "在职", now_cn(), now_cn()]);
    }
    if !eq(&id, g(saved, "id")) { db.run("UPDATE sessions SET user_id=? WHERE user_id=?", &p![id, g(saved, "id")])?; }
    Ok(())
}
/// keep the importing admin's session only when the same account (id + username, active) exists in the new data
fn fix_sessions(db: &Db, me: &V, sid: &str) -> R<bool> {
    let same = db.one("SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND u.username=? AND u.active=1", &p![sid, g(me, "username")])?;
    if truthy(&same) && !sid.is_empty() { db.run("DELETE FROM sessions WHERE token<>?", &p![sid])?; Ok(false) }
    else { db.run("DELETE FROM sessions", &[])?; Ok(true) }
}
fn do_import(db: &Db, data: &V, me: &V, sid: &str) -> R<(V, bool)> {
    let ft = g(data, "tables").as_object().ok_or("no tables")?;
    let keep = admin_save(db)?;
    db.exec("BEGIN IMMEDIATE")?;
    let r = (|| -> R<(V, bool)> {
        let mut report = json!({});
        for t in tables(db, "main")? { db.conn.execute(&format!("DELETE FROM {}", qi(&t)), []).map_err(dberr)?; }
        let _ = db.conn.execute("DELETE FROM sqlite_sequence WHERE name NOT IN ('sessions','backups')", []);
        for t in tables(db, "main")? {
            let body = match ft.get(&t) { Some(b) => b, None => { set(&mut report, &t, json!(0)); continue; } };
            let have = columns(db, "main", &t)?;
            // column names come from our own schema (matched against the file), never straight from the file
            let cols: Vec<String> = arr(g(body, "cols")).iter().map(|c| have.iter().find(|h| Some(h.as_str()) == c.as_str()).cloned().ok_or_else(|| "bad column".to_string())).collect::<R<Vec<_>>>()?;
            let sql = format!("INSERT INTO {} ({}) VALUES ({})", qi(&t), cols.iter().map(|c| qi(c)).collect::<Vec<_>>().join(","), qmarks(cols.len()));
            let mut stmt = db.conn.prepare(&sql).map_err(dberr)?;
            let rows = arr(g(body, "rows"));
            for row in rows {
                let vals: Vec<SV> = arr(row).iter().map(to_sql).collect::<R<Vec<_>>>()?;
                stmt.execute(rusqlite::params_from_iter(vals.iter())).map_err(|e| format!("表 {} 写入失败：{}", t, e))?;
            }
            let got = db.count(&t);
            if got != rows.len() as i64 { return Err(format!("表 {} 写入后行数不对", t)); }
            set(&mut report, &t, json!(got));
        }
        if let V::Object(sq) = g(data, "seq") {
            for (name, v) in sq.iter() {
                if !ft.contains_key(name) { continue; }
                let val = v.as_i64().unwrap_or(0);
                let ch = db.conn.execute("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name=?", rusqlite::params![val, name]).map_err(dberr)?;
                if ch == 0 { db.conn.execute("INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)", rusqlite::params![name, val]).map_err(dberr)?; }
            }
        }
        // a file from an older version: bring its data up to this version (stage names, pool rule, role switch, admin role)
        db.run("DELETE FROM settings WHERE k='v26_init' AND ?<27", &p![g(data, "schema_version").as_i64().unwrap_or(26)])?;
        admin_keep(db, &keep)?;
        let relogin = fix_sessions(db, me, sid)?;
        Ok((report, relogin))
    })();
    match r { Ok(x) => { db.commit()?; crate::v25::init26(db)?; let _ = crate::stage_flow::init33(db); let _ = crate::stage_flow::init35(db); let _ = crate::stage_flow::init319(db); let _ = db.run("DELETE FROM settings WHERE k='v28_init'", &[]); crate::v28::init28(db)?; crate::v210::init210(db)?; let _ = db.run("DELETE FROM settings WHERE k='v31_init'", &[]); let _ = crate::link::init31(db); let _ = db.run("DELETE FROM settings WHERE k='v218_init'", &[]); let _ = crate::link::init218(db); let _ = crate::channels::init(db); deal_sync_all(db)?; Ok(x) } Err(e) => { db.rollback(); Err(e) } }
}
/// replace every data table with the content of a snapshot file (same engine as import, source = attached db)
fn restore_snapshot(db: &Db, file: &str, me: &V, sid: &str) -> R<bool> {
    db.conn.execute("ATTACH DATABASE ? AS snap", rusqlite::params![file]).map_err(dberr)?;
    let res = (|| -> R<bool> {
        let theirs = tables(db, "snap")?;
        for need in ["users", "customers", "settings"] { if !theirs.iter().any(|t| t == need) { return Err("这份快照不是 keflow 的数据库".into()); } }
        let keep = admin_save(db)?;
        if !truthy(&keep) && truthy(&db.one("SELECT 1 x FROM snap.users WHERE active=1 AND (username='admin' OR role IN ('owner','admin')) LIMIT 1", &[])?) == false { return Err("这份快照里没有能登录的管理员账号".into()); }
        db.exec("BEGIN IMMEDIATE")?;
        let r = (|| -> R<bool> {
            for t in tables(db, "main")? {
                db.conn.execute(&format!("DELETE FROM main.{}", qi(&t)), []).map_err(dberr)?;
                if !theirs.contains(&t) { continue; }
                let sc = columns(db, "snap", &t)?;
                let cols: Vec<String> = columns(db, "main", &t)?.into_iter().filter(|c| sc.contains(c)).collect();
                let cl = cols.iter().map(|c| qi(c)).collect::<Vec<_>>().join(",");
                db.conn.execute(&format!("INSERT INTO main.{} ({}) SELECT {} FROM snap.{}", qi(&t), cl, cl, qi(&t)), []).map_err(dberr)?;
            }
            let _ = db.conn.execute("DELETE FROM main.sqlite_sequence WHERE name NOT IN ('sessions','backups')", []);
            let _ = db.conn.execute("INSERT INTO main.sqlite_sequence(name,seq) SELECT name,seq FROM snap.sqlite_sequence WHERE name NOT IN ('sessions','backups')", []);
            admin_keep(db, &keep)?;
            fix_sessions(db, me, sid)
        })();
        match r { Ok(x) => { db.commit()?; Ok(x) } Err(e) => { db.rollback(); Err(e) } }
    })();
    let _ = db.conn.execute("DETACH DATABASE snap", []);
    if res.is_ok() { crate::v25::init26(db)?; let _ = crate::stage_flow::init33(db); let _ = crate::stage_flow::init35(db); let _ = crate::stage_flow::init319(db); let _ = db.run("DELETE FROM settings WHERE k='v28_init'", &[]); crate::v28::init28(db)?; crate::v210::init210(db)?; let _ = db.run("DELETE FROM settings WHERE k='v31_init'", &[]); let _ = crate::link::init31(db); let _ = db.run("DELETE FROM settings WHERE k='v218_init'", &[]); let _ = crate::link::init218(db); let _ = crate::channels::init(db); deal_sync_all(db)?; }
    res
}

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    if !p.starts_with("/data/") { return Ok(None); }
    let me = cx.me.clone();
    let db = cx.db;
    if !is_sys_admin(&me) { return o(bad("只有管理员能导出、导入全部数据", 403)); }
    let sid = cx.req.cookie("sid").unwrap_or_default();

    if p == "/data/export" && m == "GET" {
        let t0 = now_ms();
        let (bytes, counts) = export_bytes(db)?;
        audit_s(db, &me, "system", &json!(0), "export_all", "", &format!("{} 张表 / {} KB", counts.as_object().map(|x| x.len()).unwrap_or(0), bytes.len() / 1024), "导出全部数据")?;
        let st8 = stamp();
        let base = format!("{}-全部数据-{}.kfdata", s(g(&brand_of(db)?, "name")), &st8[..13]);
        return o(Resp { status: 200, headers: vec![("content-type".into(), "application/octet-stream".into()),
            ("content-disposition".into(), format!("attachment; filename=\"keflow-all-{}.kfdata\"; filename*=UTF-8''{}", &st8[..13], enc_uri(&base))),
            ("cache-control".into(), "no-store".into()), ("x-kf-ms".into(), (now_ms() - t0).to_string())], body: bytes });
    }
    let part = |id: &str| -> Option<String> { if rtest(r"^[a-f0-9]{16,40}$", id) { Some(format!("{}/{}.part", tmp_dir(db), id)) } else { None } };
    if p == "/data/import/chunk" && m == "POST" {
        let id = cx.req.qs("id"); let i = str_num(&cx.req.qs("i"));
        let path = match part(&id) { Some(x) => x, None => return o(bad400("上传编号不对")) };
        let dir = tmp_dir(db);
        std::fs::create_dir_all(&dir).map_err(e2s)?;
        if i == 0.0 {
            // a new upload: clear leftovers older than a day and any earlier attempt with this id
            if let Ok(rd) = std::fs::read_dir(&dir) { for e in rd.filter_map(|e| e.ok()) {
                let old = e.metadata().ok().and_then(|md| md.modified().ok()).and_then(|t| t.elapsed().ok()).map(|d| d.as_secs() > 86400).unwrap_or(false);
                if old { let _ = std::fs::remove_file(e.path()); }
            } }
            let _ = std::fs::remove_file(&path);
        } else if !std::path::Path::new(&path).exists() { return o(bad400("上传中断了，请重新选择文件")); }
        if cx.req.body.is_empty() { return o(bad400("这一段是空的")); }
        let size = std::fs::metadata(&path).map(|x| x.len()).unwrap_or(0);
        if size + cx.req.body.len() as u64 > MAX_IMPORT { let _ = std::fs::remove_file(&path); return o(bad("文件太大（超过 2GB）", 413)); }
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(e2s)?;
        f.write_all(&cx.req.body).map_err(e2s)?;
        return o(json(json!({"ok": true, "size": size + cx.req.body.len() as u64})));
    }
    if (p == "/data/import/check" || p == "/data/import") && m == "POST" {
        let b = cx.body();
        let path = match part(&s0(g(&b, "id"))) { Some(x) => x, None => return o(bad400("上传编号不对")) };
        let t0 = now_ms();
        let parsed = match parse_file(db, &path) { Ok(x) => x, Err(e) => { let _ = std::fs::remove_file(&path); return o(bad400(&e)); } };
        if p == "/data/import/check" {
            let mut cur = json!({});
            for t in tables(db, "main")? { set(&mut cur, &t, json!(db.count(&t))); }
            return o(json(json!({"ok": true, "file": parsed.summary, "current": cur, "me": g(&me, "username"),
                "admin_kept": g(&parsed.summary, "admin_kept"),
                "keep_login": arr(g(&parsed.summary, "accounts")).iter().any(|a| eq(g(a, "username"), g(&me, "username")))})));
        }
        if s0(g(&b, "confirm")) != "IMPORT" { return o(bad400("请确认覆盖当前数据")); }
        let snap = snapshot(db).map_err(|e| fail(&format!("导入前的自动快照没做成（{}），已停止", e)))?;
        let (report, relogin) = match do_import(db, &parsed.data, &me, &sid) {
            Ok(x) => x,
            Err(e) => { let _ = std::fs::remove_file(&path); return o(bad400(&fail(&format!("导入失败：{}", e)))); }
        };
        let _ = std::fs::remove_file(&path);
        *cx.gl = Glob::default();
        let _ = audit_s(db, &me, "system", &json!(0), "import_all", "", &format!("{} 张表", report.as_object().map(|x| x.len()).unwrap_or(0)), &format!("导入全部数据；导入前快照 {}", snap));
        return o(json(json!({"ok": true, "snapshot": snap, "relogin": relogin, "tables": report, "ms": now_ms() - t0})));
    }
    if p == "/data/snapshots" && m == "GET" {
        let dir = backup_dir();
        let mut rows: Vec<V> = std::fs::read_dir(&dir).map(|rd| rd.filter_map(|e| e.ok()).filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if !rtest(r"^pre-import-\d{8}-\d{6}\.db$", &name) { return None; }
            Some(json!({"name": name, "size": e.metadata().map(|x| x.len()).unwrap_or(0),
                "at": format!("{}-{}-{} {}:{}:{}", &name[11..15], &name[15..17], &name[17..19], &name[20..22], &name[22..24], &name[24..26])}))
        }).collect()).unwrap_or_default();
        rows.sort_by(|a, b| s(g(b, "name")).cmp(&s(g(a, "name"))));
        return o(json(json!({"rows": rows})));
    }
    if p == "/data/snapshots/restore" && m == "POST" {
        let b = cx.body();
        let name = s0(g(&b, "name"));
        if !rtest(r"^pre-import-\d{8}-\d{6}\.db$", &name) { return o(bad400("快照名不对")); }
        let file = format!("{}/{}", backup_dir(), name);
        if !std::path::Path::new(&file).is_file() { return o(bad("找不到这份快照", 404)); }
        if s0(g(&b, "confirm")) != "RESTORE" { return o(bad400("请确认覆盖当前数据")); }
        // the state being replaced is snapshotted too, so a restore can itself be undone (the chosen file is kept)
        let dir = backup_dir();
        let keep = format!("{}/keep-{}", dir, name);
        std::fs::copy(&file, &keep).map_err(e2s)?;
        let snap = snapshot(db);
        if !std::path::Path::new(&file).is_file() { let _ = std::fs::rename(&keep, &file); } else { let _ = std::fs::remove_file(&keep); }
        let snap = snap.map_err(|e| fail(&format!("恢复前的自动快照没做成（{}），已停止", e)))?;
        let relogin = match restore_snapshot(db, &file, &me, &sid) { Ok(x) => x, Err(e) => return o(bad400(&fail(&format!("恢复失败：{}", e)))) };
        *cx.gl = Glob::default();
        let _ = audit_s(db, &me, "system", &json!(0), "restore_snapshot", &name, "", &format!("恢复到导入前快照；恢复前快照 {}", snap));
        return o(json(json!({"ok": true, "restored": name, "snapshot": snap, "relogin": relogin})));
    }
    o(bad("接口不存在", 404))
}
