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
    if rel.ends_with(".br") || rel.ends_with(".gz") { return plain(404, "Not Found"); }
    let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mtime_ms = mtime_of(&meta);
    let base = format!("{:x}-{:x}", meta.len(), mtime_ms);
    // Pre-compressed sibling (file.br / file.gz, written at package time). Used only when the client accepts it
    // and the sibling is not older than the original; otherwise the original file goes out unchanged.
    let compressible = matches!(ext.as_str(), "html" | "js" | "css" | "json" | "svg" | "txt" | "webmanifest");
    let mut enc: Option<(&'static str, PathBuf, u64)> = None;
    if compressible {
        let ae = req.header("accept-encoding").unwrap_or("").to_lowercase();
        for (name, suffix) in [("br", "br"), ("gzip", "gz")] {
            if !accepts(&ae, name) { continue; }
            let mut os = file.clone().into_os_string(); os.push("."); os.push(suffix);
            let side = PathBuf::from(os);
            if let Ok(m) = std::fs::metadata(&side) {
                if m.is_file() && m.len() > 0 && m.len() < meta.len() && mtime_of(&m) >= mtime_ms { enc = Some((name, side, m.len())); break; }
            }
        }
    }
    let etag = match &enc { Some((n, _, _)) => format!("\"{}-{}\"", base, n), None => format!("\"{}\"", base) };
    let mut headers = vec![
        ("content-type".to_string(), mime(&ext).to_string()),
        ("cache-control".to_string(), cache_for(&pathname, req).to_string()),
        ("etag".to_string(), etag.clone()),
    ];
    if compressible { headers.push(("vary".to_string(), "Accept-Encoding".to_string())); }
    if let Some((n, _, _)) = &enc { headers.push(("content-encoding".to_string(), n.to_string())); }
    if let Some(h) = req.header("if-none-match") {
        // any representation of the same file version counts (a proxy may weaken the tag or re-encode)
        let hit = h.trim() == "*" || h.split(',').any(|x| {
            let t = x.trim(); let t = t.strip_prefix("W/").unwrap_or(t); let t = t.trim_matches('"');
            t == base || t.strip_prefix(base.as_str()).map(|r| r == "-br" || r == "-gzip").unwrap_or(false)
        });
        if hit { return Resp { status: 304, headers, body: vec![] }; }
    }
    let (path, len) = match &enc { Some((_, p, l)) => (p.clone(), *l), None => (file.clone(), meta.len()) };
    headers.push(("content-length".to_string(), len.to_string()));
    if req.method == "HEAD" { return Resp { status: 200, headers, body: vec![] }; }
    match std::fs::read(&path) { Ok(b) => Resp { status: 200, headers, body: b }, Err(_) => plain(404, "Not Found") }
}
fn mtime_of(m: &std::fs::Metadata) -> u64 { m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0) }
/// Accept-Encoding contains `name` and not with q=0
pub fn accepts(ae_lower: &str, name: &str) -> bool {
    ae_lower.split(',').any(|part| {
        let mut it = part.split(';');
        if it.next().unwrap_or("").trim() != name { return false; }
        !it.any(|p| { let p = p.trim().replace(' ', ""); p == "q=0" || p == "q=0.0" || p == "q=0.00" || p == "q=0.000" })
    })
}
