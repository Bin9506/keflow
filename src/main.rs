//! keflow backend (Rust). HTTP shell: axum/hyper -> one synchronous handler behind a mutex
//! (the Node version is single-threaded too, so request ordering semantics stay the same).
mod rt;
mod core;
mod init;
mod statics;
mod api;
mod customers;
mod customers2;
mod stats;
mod admin;
mod files;
mod projects;
mod issues;
mod messaging;
mod hr;
mod transfers;
mod finance;
mod contracts;
mod design;
mod quote_sheets;
mod production;
mod timeline;
mod schedule;
mod tasks;
mod channels;
mod v25;
mod v28;
mod v29;
mod v210;
mod v213;
mod link;
mod data_io;
mod v217;
mod v217_fin;
mod stage_flow;
mod deadlines;
mod design_board;

use axum::{body::Body, extract::Request, response::Response};
use once_cell::sync::OnceCell;
use rt::*;
use std::sync::Mutex;

pub struct App { pub db: Db, pub gl: Glob }
static APP: OnceCell<Mutex<App>> = OnceCell::new();
static PUBLIC_DIR: OnceCell<String> = OnceCell::new();
static BACKUP_DIR: OnceCell<String> = OnceCell::new();
const MAX_BODY: usize = 32 * 1024 * 1024; // 量房包 zip 允许 20MB（base64 后约 27MB）

fn lock_app() -> std::sync::MutexGuard<'static, App> {
    match APP.get().expect("app").lock() { Ok(g) => g, Err(p) => p.into_inner() }
}

fn parse_query(search: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    for part in search.split('&') {
        if part.is_empty() { continue; }
        let mut it = part.splitn(2, '=');
        let k = it.next().unwrap_or("").replace('+', " ");
        let v = it.next().unwrap_or("").replace('+', " ");
        out.push((dec_uri(&k), dec_uri(&v)));
    }
    out
}

fn handle(req: Req) -> Resp {
    if !req.path.starts_with("/api/") {
        return statics::serve(PUBLIC_DIR.get().unwrap(), &req);
    }
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut app = lock_app();
        let App { db, gl } = &mut *app;
        api::api(db, gl, &req)
    }));
    match r {
        Ok(Ok(resp)) => resp,
        Ok(Err(e)) => bad(&format!("服务器错误: {}", e), 500),
        Err(pn) => {
            let msg = pn.downcast_ref::<String>().cloned().or_else(|| pn.downcast_ref::<&str>().map(|x| x.to_string())).unwrap_or_else(|| "panic".into());
            eprintln!("[http] panic: {}", msg);
            bad(&format!("服务器错误: {}", msg), 500)
        }
    }
}

/// gzip a JSON/text API answer on the wire (content itself untouched). Only 200 GET answers above 1 KB
/// that carry no encoding yet and whose client accepts gzip; anything else goes out as before.
fn gzip_api(resp: &mut Resp, accept_enc: &str) {
    if resp.status != 200 || resp.body.len() < 1024 || !statics::accepts(accept_enc, "gzip") { return; }
    let ct = resp.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-type")).map(|(_, v)| v.to_lowercase()).unwrap_or_default();
    if !(ct.starts_with("application/json") || ct.starts_with("text/")) { return; }
    if resp.headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("content-encoding") || k.eq_ignore_ascii_case("content-range")) { return; }
    use std::io::Write;
    let mut enc = flate2::write::GzEncoder::new(Vec::with_capacity(resp.body.len() / 4), flate2::Compression::new(5));
    if enc.write_all(&resp.body).is_err() { return; }
    let out = match enc.finish() { Ok(o) => o, Err(_) => return };
    if out.len() >= resp.body.len() { return; }
    resp.headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-length"));
    resp.headers.push(("content-encoding".into(), "gzip".into()));
    resp.headers.push(("vary".into(), "Accept-Encoding".into()));
    resp.body = out;
}

/// S2 全站基础安全响应头。CSP 按当前前端现状取保守可用的值：页面里有内联脚本、内联事件、
/// data:/blob: 图片与样式，不把现有页面打坏；frame-ancestors 只允许同源嵌入。
const SEC_CSP: &str = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; frame-ancestors 'self'; base-uri 'self'";

fn add_security_headers(resp: &mut Resp) {
    let has = |h: &Resp, k: &str| h.headers.iter().any(|(a, _)| a.eq_ignore_ascii_case(k));
    if !has(resp, "x-content-type-options") { resp.headers.push(("x-content-type-options".into(), "nosniff".into())); }
    if !has(resp, "x-frame-options") { resp.headers.push(("x-frame-options".into(), "SAMEORIGIN".into())); }
    if !has(resp, "referrer-policy") { resp.headers.push(("referrer-policy".into(), "same-origin".into())); }
    if !has(resp, "content-security-policy") {
        resp.headers.push(("content-security-policy".into(), SEC_CSP.into()));
    }
}

fn into_axum(mut resp: Resp, head_only: bool) -> Response {
    add_security_headers(&mut resp);
    let mut b = Response::builder().status(resp.status);
    for (k, v) in &resp.headers { b = b.header(k.as_str(), v.as_str()); }
    let body = if head_only { Body::empty() } else { Body::from(resp.body) };
    b.body(body).unwrap_or_else(|_| Response::builder().status(500).body(Body::empty()).unwrap())
}

async fn entry(request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let method = parts.method.as_str().to_string();
    let path = parts.uri.path().to_string();
    let search = parts.uri.query().unwrap_or("").to_string();
    let mut headers = vec![];
    for (k, v) in parts.headers.iter() { headers.push((k.as_str().to_lowercase(), String::from_utf8_lossy(v.as_bytes()).to_string())); }
    let host = parts.headers.get("host").and_then(|h| h.to_str().ok()).unwrap_or("localhost").to_string();
    let bytes = if method != "GET" && method != "HEAD" {
        match axum::body::to_bytes(body, MAX_BODY).await {
            Ok(b) => b.to_vec(),
            Err(_) => {
                return into_axum(Resp { status: 413, headers: vec![("content-type".into(), "application/json; charset=utf-8".into())],
                    body: "{\"error\":\"请求体过大\"}".as_bytes().to_vec() }, false);
            }
        }
    } else { vec![] };
    let is_api = path.starts_with("/api/");
    let accept_enc = parts.headers.get("accept-encoding").and_then(|h| h.to_str().ok()).unwrap_or("").to_lowercase();
    let req = Req { method: method.clone(), path, query: parse_query(&search), search, headers, host, body: bytes };
    let resp = match tokio::task::spawn_blocking(move || handle(req)).await {
        Ok(r) => r,
        Err(e) => bad(&format!("服务器错误: {}", e), 500),
    };
    let mut resp = resp;
    if is_api && method == "GET" { gzip_api(&mut resp, &accept_enc); }
    into_axum(resp, method == "HEAD")
}

/// file backup: VACUUM INTO backups/crm-YYYYMMDD-HHMMSS.db, keep the newest 30 (same as server.js)
fn file_backup() -> R<()> {
    let dir = BACKUP_DIR.get().unwrap().clone();
    let stamp = iso(now_ms() + 8 * 3600_000).replace(['-', ':'], "").replace('T', "-");
    let stamp = &stamp[..15];
    let dest = format!("{}/crm-{}.db", dir, stamp);
    {
        let app = lock_app();
        app.db.exec(&format!("VACUUM INTO '{}'", dest.replace('\'', "''")))?;
    }
    let mut files: Vec<String> = std::fs::read_dir(&dir).map_err(|e| e.to_string())?
        .filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|f| f.ends_with(".db") && f.starts_with("crm-")).collect();
    files.sort();
    let cut = files.len().saturating_sub(30);
    for old in &files[..cut] { let _ = std::fs::remove_file(format!("{}/{}", dir, old)); }
    let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    println!("[backup] {} ({} bytes)", dest, size);
    Ok(())
}

async fn cron_loop() {
    let mut last = String::new();
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let cn = now_cn(); // YYYY-MM-DDTHH:MM:SS+08:00
        let minute = cn[..16].to_string();
        if minute == last { continue; }
        last = minute.clone();
        let hm = cn[11..16].to_string();
        if hm == "01:10" {
            let _ = tokio::task::spawn_blocking(|| {
                let mut app = lock_app();
                let App { db, gl } = &mut *app;
                match core::scheduled(db, gl) { Ok(_) => println!("[cron] 池子流转完成"), Err(e) => eprintln!("[cron] 池子流转失败: {}", e) }
            }).await;
        }
        if hm == "03:15" {
            let _ = tokio::task::spawn_blocking(|| { if let Err(e) = file_backup() { eprintln!("[cron] 备份失败: {}", e); } }).await;
        }
        if &hm[3..] == "00" {
            let _ = tokio::task::spawn_blocking(|| {
                let mut app = lock_app();
                let App { db, gl } = &mut *app;
                match messaging::scan_overdue(db) {
                    Ok(r) => { if truthy(g(&r, "issues")) || truthy(g(&r, "projects")) { println!("[cron] 逾期扫描 工单 {} 项目 {}", s(g(&r, "issues")), s(g(&r, "projects"))); } }
                    Err(e) => eprintln!("[cron] 逾期扫描失败: {}", e),
                }
                match deadlines::remind_deadlines(db, gl) {
                    Ok(r) => { if truthy(g(&r, "sent")) { println!("[cron] 节点提醒 发送 {} 条 / 节点 {} 个", s(g(&r, "sent")), s(g(&r, "deadlines"))); } }
                    Err(e) => eprintln!("[cron] 节点提醒失败: {}", e),
                }
            }).await;
        }
    }
}

#[tokio::main]
async fn main() {
    let here = std::env::var("APP_DIR").unwrap_or_else(|_| ".".into());
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787);
    let data_dir = std::env::var("DATA_DIR").unwrap_or_else(|_| format!("{}/data", here));
    let backup_dir = std::env::var("BACKUP_DIR").unwrap_or_else(|_| format!("{}/backups", here));
    let init_mode = std::env::var("INIT_MODE").unwrap_or_else(|_| "clean".into());
    std::fs::create_dir_all(&data_dir).expect("data dir");
    std::fs::create_dir_all(&backup_dir).expect("backup dir");
    let file = format!("{}/crm.db", data_dir);
    let db = Db::open(&file).expect("open db");
    init::ensure_database(&db, &init_mode, &here, &data_dir).expect("init db");
    let _ = APP.set(Mutex::new(App { db, gl: Glob::default() }));
    let _ = PUBLIC_DIR.set(format!("{}/public", here));
    let _ = BACKUP_DIR.set(backup_dir);

    tokio::spawn(cron_loop());
    let app = axum::Router::new().fallback(entry);
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.expect("bind");
    println!("[crm] listening on 0.0.0.0:{}  db={}  mode={}", port, file, init_mode);
    let shutdown = async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("sig");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
        println!("[crm] 关闭");
    };
    axum::serve(listener, app).with_graceful_shutdown(shutdown).await.expect("serve");
}
