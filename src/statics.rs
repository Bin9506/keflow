//! Static files: port of adapter/static.js (cache rules, ETag/304, traversal guard).
use crate::rt::*;
use std::path::{Component, Path, PathBuf};

fn mime(ext: &str) -> &'static str {
    match ext {
        "html" => "text/html; charset=utf-8", "js" => "text/javascript; charset=utf-8", "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8", "svg" => "image/svg+xml", "png" => "image/png", "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp", "ico" => "image/x-icon", "woff2" => "font/woff2", "txt" => "text/plain; charset=utf-8",
        "webmanifest" => "application/manifest+json", _ => "application/octet-stream",
    }
}
fn cache_for(pathname: &str, req: &Req) -> &'static str {
    if pathname == "/" || pathname == "/index.html" { return "no-cache"; }
    let low = pathname.to_lowercase();
    if low.ends_with(".js") || low.ends_with(".css") {
        let versioned = !req.q("v").unwrap_or_default().trim().is_empty();
        return if versioned { "public, max-age=31536000, immutable" } else { "no-cache" };
    }
    "public, max-age=86400"
}
fn plain(status: u16, msg: &str) -> Resp { Resp { status, headers: vec![("content-type".into(), "text/plain;charset=UTF-8".into())], body: msg.as_bytes().to_vec() } }

pub fn serve(root: &str, req: &Req) -> Resp {
    if req.method != "GET" && req.method != "HEAD" { return plain(405, "Method Not Allowed"); }
    let pathname = match percent_encoding::percent_decode_str(&req.path).decode_utf8() { Ok(p) => p.to_string(), Err(_) => return plain(400, "Bad Request") };
    let rel = if pathname == "/" { "/index.html".to_string() } else { pathname.clone() };
    // path.resolve(ROOT, "." + rel) with traversal guard
    let rootp = std::fs::canonicalize(root).unwrap_or_else(|_| PathBuf::from(root));
    let mut file = rootp.clone();
    let mut depth: i32 = 0;
    for c in Path::new(&format!(".{}", rel)).components() {
        match c {
            Component::Normal(x) => { file.push(x); depth += 1; }
            Component::ParentDir => { depth -= 1; if depth < 0 { return plain(403, "Forbidden"); } file.pop(); }
            _ => {}
        }
    }
    let meta = match std::fs::metadata(&file) { Ok(m) => m, Err(_) => return plain(404, "Not Found") };
    if !meta.is_file() { return plain(404, "Not Found"); }
    let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mtime_ms = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
    let etag = format!("\"{:x}-{:x}\"", meta.len(), mtime_ms);
    let mut headers = vec![
        ("content-type".to_string(), mime(&ext).to_string()),
        ("cache-control".to_string(), cache_for(&pathname, req).to_string()),
        ("etag".to_string(), etag.clone()),
    ];
    if let Some(h) = req.header("if-none-match") {
        if h.trim() == "*" || h.split(',').any(|x| x.trim() == etag) { return Resp { status: 304, headers, body: vec![] }; }
    }
    headers.push(("content-length".to_string(), meta.len().to_string()));
    if req.method == "HEAD" { return Resp { status: 200, headers, body: vec![] }; }
    match std::fs::read(&file) { Ok(b) => Resp { status: 200, headers, body: b }, Err(_) => plain(404, "Not Found") }
}
