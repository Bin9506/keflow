//! Runtime helpers: a small JS-compatible dynamic layer over serde_json::Value so the
//! Node business logic can be ported line by line with identical observable behaviour.
#![allow(dead_code)]
pub use serde_json::{json, Map, Value as V};
use std::collections::HashMap;

pub type R<T> = Result<T, String>;
pub static NULL: V = V::Null;

/* ---------------- response ---------------- */
pub struct Resp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}
/// Convert integer-valued floats to integers so output matches JSON.stringify (5 not 5.0).
pub fn norm(v: &mut V) {
    match v {
        V::Number(n) => {
            if n.is_f64() {
                let f = n.as_f64().unwrap();
                if f.fract() == 0.0 && f.abs() < 9.0e15 {
                    *v = V::Number((f as i64).into());
                }
            }
        }
        V::Array(a) => a.iter_mut().for_each(norm),
        V::Object(o) => o.values_mut().for_each(norm),
        _ => {}
    }
}
/// JSON.stringify
pub fn stringify(v: &V) -> String {
    let mut c = v.clone();
    norm(&mut c);
    serde_json::to_string(&c).unwrap_or_else(|_| "null".into())
}
pub fn json_h(v: V, status: u16, headers: Vec<(String, String)>) -> Resp {
    let mut h = vec![("content-type".to_string(), "application/json; charset=utf-8".to_string())];
    h.extend(headers);
    Resp { status, headers: h, body: stringify(&v).into_bytes() }
}
pub fn json_s(v: V, status: u16) -> Resp { json_h(v, status, vec![]) }
pub fn json(v: V) -> Resp { json_h(v, 200, vec![]) }
/// bad(msg, status=400)
pub fn bad(msg: &str, status: u16) -> Resp { json_s(json!({ "error": msg }), status) }
pub fn bad400(msg: &str) -> Resp { bad(msg, 400) }
/// bad(msg, status, extra): {error: msg, ...extra}
pub fn bad_x(msg: &str, status: u16, extra: V) -> Resp { json_s(merge(&json!({ "error": msg }), extra), status) }

/* ---------------- JS value semantics ---------------- */
/// JS truthiness
pub fn truthy(v: &V) -> bool {
    match v {
        V::Null => false,
        V::Bool(b) => *b,
        V::Number(n) => { let f = n.as_f64().unwrap_or(0.0); f != 0.0 && !f.is_nan() }
        V::String(s) => !s.is_empty(),
        _ => true,
    }
}
/// obj[key]; missing / non-object -> null (JS undefined and null are both V::Null; use `has` to tell apart)
pub fn g<'a>(v: &'a V, k: &str) -> &'a V {
    match v { V::Object(o) => o.get(k).unwrap_or(&NULL), _ => &NULL }
}
/// arr[i]
pub fn gi(v: &V, i: usize) -> &V {
    match v { V::Array(a) => a.get(i).unwrap_or(&NULL), _ => &NULL }
}
/// obj[key] !== undefined
pub fn has(v: &V, k: &str) -> bool {
    match v { V::Object(o) => o.contains_key(k), _ => false }
}
/// obj[key] = val
pub fn set(v: &mut V, k: &str, val: V) {
    if let V::Object(o) = v { o.insert(k.to_string(), val); }
}
/// {...base, ...extra}
pub fn merge(base: &V, extra: V) -> V {
    let mut o = match base { V::Object(o) => o.clone(), _ => Map::new() };
    if let V::Object(e) = extra { for (k, v) in e { o.insert(k, v); } }
    V::Object(o)
}
/// a || d
pub fn or(a: &V, d: V) -> V { if truthy(a) { a.clone() } else { d } }
/// a ?? d
pub fn nn(a: &V, d: V) -> V { if a.is_null() { d } else { a.clone() } }
/// JS number -> string
pub fn fstr(f: f64) -> String {
    if f.is_nan() { return "NaN".into(); }
    if f.is_infinite() { return if f > 0.0 { "Infinity".into() } else { "-Infinity".into() }; }
    if f.fract() == 0.0 && f.abs() < 1e21 { return format!("{}", f as i128); }
    format!("{}", f)
}
/// String(v) / template-literal interpolation (null -> "null"; caller handles undefined if it matters)
pub fn s(v: &V) -> String {
    match v {
        V::Null => "null".into(),
        V::Bool(b) => b.to_string(),
        V::Number(n) => { if let Some(i) = n.as_i64() { i.to_string() } else { fstr(n.as_f64().unwrap_or(f64::NAN)) } }
        V::String(x) => x.clone(),
        V::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { s(x) }).collect::<Vec<_>>().join(","),
        V::Object(_) => "[object Object]".into(),
    }
}
/// String(v || "")
pub fn s0(v: &V) -> String { if truthy(v) { s(v) } else { String::new() } }
/// string view; non-strings -> ""
pub fn st(v: &V) -> &str { v.as_str().unwrap_or("") }
/// Number("...")
pub fn str_num(x: &str) -> f64 {
    let t = x.trim();
    if t.is_empty() { return 0.0; }
    if t == "Infinity" || t == "+Infinity" { return f64::INFINITY; }
    if t == "-Infinity" { return f64::NEG_INFINITY; }
    if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return i64::from_str_radix(h, 16).map(|v| v as f64).unwrap_or(f64::NAN);
    }
    if !t.bytes().all(|c| c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'E' | b'+' | b'-')) { return f64::NAN; }
    t.parse::<f64>().unwrap_or(f64::NAN)
}
/// Number(v) for a defined value (null -> 0). For possibly-undefined keys use `nk`.
pub fn n(v: &V) -> f64 {
    match v {
        V::Null => 0.0,
        V::Bool(b) => if *b { 1.0 } else { 0.0 },
        V::Number(x) => x.as_f64().unwrap_or(f64::NAN),
        V::String(x) => str_num(x),
        V::Array(a) => match a.len() { 0 => 0.0, 1 => n(&a[0]), _ => f64::NAN },
        V::Object(_) => f64::NAN,
    }
}
/// Number(obj[key]) where a missing key is undefined -> NaN
pub fn nk(o: &V, k: &str) -> f64 { if has(o, k) { n(g(o, k)) } else { f64::NAN } }
/// Number(v) || 0
pub fn n0(v: &V) -> f64 { let f = n(v); if f.is_nan() { 0.0 } else { f } }
/// f || 0 on a float
pub fn f0(f: f64) -> f64 { if f.is_nan() { 0.0 } else { f } }
/// number -> JSON value (NaN/Infinity -> null like JSON.stringify; integral -> integer)
pub fn num(f: f64) -> V {
    if !f.is_finite() { return V::Null; }
    if f.fract() == 0.0 && f.abs() < 9.0e15 { return V::Number((f as i64).into()); }
    serde_json::Number::from_f64(f).map(V::Number).unwrap_or(V::Null)
}
/// strict equality (===) for primitives; numbers by value
pub fn eq(a: &V, b: &V) -> bool {
    match (a, b) {
        (V::Number(x), V::Number(y)) => x.as_f64() == y.as_f64(),
        (V::Null, V::Null) => true,
        (V::Bool(x), V::Bool(y)) => x == y,
        (V::String(x), V::String(y)) => x == y,
        _ => false,
    }
}
/// Math.round
pub fn jround(f: f64) -> f64 { (f + 0.5).floor() }
/// parseInt(str, 10)
pub fn parse_int(x: &str) -> f64 {
    let t = x.trim_start();
    let mut end = 0;
    for (i, c) in t.char_indices() {
        if c.is_ascii_digit() || (i == 0 && (c == '-' || c == '+')) { end = i + 1; } else { break; }
    }
    t[..end].parse::<f64>().unwrap_or(f64::NAN)
}
/// parseFloat
pub fn parse_float(x: &str) -> f64 {
    let t = x.trim_start();
    let mut end = 0; let mut seen_dot = false; let mut seen_e = false;
    let b = t.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c.is_ascii_digit() { end = i + 1; }
        else if (c == b'-' || c == b'+') && (i == 0 || b[i - 1] == b'e' || b[i - 1] == b'E') {}
        else if c == b'.' && !seen_dot && !seen_e { seen_dot = true; }
        else if (c == b'e' || c == b'E') && !seen_e && end > 0 { seen_e = true; }
        else { break; }
        i += 1;
    }
    t[..end].parse::<f64>().unwrap_or(f64::NAN)
}

/* ---------------- JS string helpers (UTF-16 semantics) ---------------- */
pub fn jlen(x: &str) -> usize { x.encode_utf16().count() }
/// str.slice(start, end)
pub fn jslice(x: &str, start: i64, end: Option<i64>) -> String {
    let u: Vec<u16> = x.encode_utf16().collect();
    let len = u.len() as i64;
    let fix = |i: i64| -> usize { (if i < 0 { (len + i).max(0) } else { i.min(len) }) as usize };
    let a = fix(start);
    let b = fix(end.unwrap_or(len));
    if a >= b { return String::new(); }
    String::from_utf16_lossy(&u[a..b])
}
pub fn pad_start(x: &str, len: usize, c: char) -> String {
    let l = jlen(x);
    if l >= len { return x.to_string(); }
    let mut o: String = std::iter::repeat(c).take(len - l).collect();
    o.push_str(x);
    o
}
/// str.replace(/\D/g, "")
pub fn digits(x: &str) -> String { x.chars().filter(|c| c.is_ascii_digit()).collect() }
/// "?,?,?" placeholders
pub fn qmarks(nn: usize) -> String { vec!["?"; nn].join(",") }
/// JSON.parse; Err on failure
pub fn jparse(x: &str) -> R<V> { serde_json::from_str::<V>(x).map_err(|e| e.to_string()) }
/// array view (non-arrays -> empty)
pub fn arr(v: &V) -> &[V] { match v { V::Array(a) => a.as_slice(), _ => &[] } }
pub fn is_arr(v: &V) -> bool { v.is_array() }
pub fn is_obj(v: &V) -> bool { v.is_object() }
/// encodeURIComponent
pub fn enc_uri(x: &str) -> String {
    use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
    const SET: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');
    utf8_percent_encode(x, SET).to_string()
}
pub fn dec_uri(x: &str) -> String { percent_encoding::percent_decode_str(x).decode_utf8_lossy().to_string() }

/// params vector for SQL binding / generic value list: p![a, b, c]
#[macro_export]
macro_rules! p {
    ($($x:expr),* $(,)?) => { vec![$(serde_json::json!($x)),*] as Vec<serde_json::Value> };
}

/* ---------------- time (Beijing) ---------------- */
pub fn now_ms() -> i64 { chrono::Utc::now().timestamp_millis() }
/// new Date(ms).toISOString()
pub fn iso(ms: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms).map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()).unwrap_or_default()
}
/// nowCN(): 2026-12-24T23:10:00+08:00
pub fn now_cn() -> String { format!("{}+08:00", &iso(now_ms() + 8 * 3600_000)[..19]) }
/// dayCN(d): Beijing date d days ago, YYYY-MM-DD
pub fn day_cn(d: f64) -> String { iso(now_ms() + 8 * 3600_000 - (d * 86400e3) as i64)[..10].to_string() }
/// Date.parse for ISO-ish strings (date, datetime with Z or offset; bare datetime = local = UTC in container TZ-less JS? callers pass explicit zones)
pub fn date_parse(x: &str) -> Option<i64> {
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(x) { return Some(d.timestamp_millis()); }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(x, "%Y-%m-%d") { return Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis()); }
    for f in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S"] {
        if let Ok(d) = chrono::NaiveDateTime::parse_from_str(x, f) { return Some(d.and_utc().timestamp_millis()); }
    }
    None
}

/* ---------------- sqlite (node:sqlite / D1 shaped) ---------------- */
pub struct RunMeta { pub changes: i64, pub last_row_id: i64 }
pub struct Db { pub conn: rusqlite::Connection, pub file: String }

fn bind_val(v: &V) -> rusqlite::types::Value {
    use rusqlite::types::Value as S;
    match v {
        V::Null => S::Null,
        V::Bool(b) => S::Integer(*b as i64),
        // node:sqlite binds every JS number as a double; column affinity turns it back into INTEGER
        V::Number(x) => { let f = x.as_f64().unwrap_or(f64::NAN); if f.is_nan() { S::Null } else { S::Real(f) } }
        V::String(x) => S::Text(x.clone()),
        other => S::Text(s(other)),
    }
}
fn col_val(r: rusqlite::types::ValueRef) -> V {
    use rusqlite::types::ValueRef as S;
    match r {
        S::Null => V::Null,
        S::Integer(i) => V::Number(i.into()),
        S::Real(f) => num(f),
        S::Text(t) => V::String(String::from_utf8_lossy(t).to_string()),
        S::Blob(b) => V::String(String::from_utf8_lossy(b).to_string()),
    }
}
/// node:sqlite error text: just the SQLite message (rusqlite appends " in <sql> at offset N")
pub fn dberr(e: rusqlite::Error) -> String {
    match e {
        rusqlite::Error::SqlInputError { msg, .. } => msg,
        rusqlite::Error::SqliteFailure(_, Some(msg)) => msg,
        other => other.to_string(),
    }
}
impl Db {
    pub fn open(file: &str) -> R<Db> {
        let conn = rusqlite::Connection::open(file).map_err(dberr)?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;").map_err(dberr)?;
        Ok(Db { conn, file: file.to_string() })
    }
    pub fn all(&self, sql: &str, a: &[V]) -> R<Vec<V>> {
        let mut stmt = self.conn.prepare_cached(sql).map_err(dberr)?;
        let names: Vec<String> = stmt.column_names().iter().map(|x| x.to_string()).collect();
        let params: Vec<rusqlite::types::Value> = a.iter().map(bind_val).collect();
        let mut rows = stmt.query(rusqlite::params_from_iter(params.iter())).map_err(dberr)?;
        let mut out = Vec::new();
        loop {
            match rows.next() {
                Ok(Some(row)) => {
                    let mut o = Map::new();
                    for (i, nm) in names.iter().enumerate() { o.insert(nm.clone(), col_val(row.get_ref(i).map_err(dberr)?)); }
                    out.push(V::Object(o));
                }
                Ok(None) => break,
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(out)
    }
    /// first row or null
    pub fn one(&self, sql: &str, a: &[V]) -> R<V> {
        let mut stmt = self.conn.prepare_cached(sql).map_err(dberr)?;
        let names: Vec<String> = stmt.column_names().iter().map(|x| x.to_string()).collect();
        let params: Vec<rusqlite::types::Value> = a.iter().map(bind_val).collect();
        let mut rows = stmt.query(rusqlite::params_from_iter(params.iter())).map_err(dberr)?;
        match rows.next() {
            Ok(Some(row)) => {
                let mut o = Map::new();
                for (i, nm) in names.iter().enumerate() { o.insert(nm.clone(), col_val(row.get_ref(i).map_err(dberr)?)); }
                Ok(V::Object(o))
            }
            Ok(None) => Ok(V::Null),
            Err(e) => Err(e.to_string()),
        }
    }
    pub fn run(&self, sql: &str, a: &[V]) -> R<RunMeta> {
        let mut stmt = self.conn.prepare_cached(sql).map_err(dberr)?;
        let params: Vec<rusqlite::types::Value> = a.iter().map(bind_val).collect();
        if stmt.column_count() > 0 {
            // statement returns rows (e.g. PRAGMA / RETURNING): step through it
            let mut rows = stmt.query(rusqlite::params_from_iter(params.iter())).map_err(dberr)?;
            while let Some(_) = rows.next().map_err(dberr)? {}
            drop(rows);
            return Ok(RunMeta { changes: self.conn.changes() as i64, last_row_id: self.conn.last_insert_rowid() });
        }
        let ch = stmt.execute(rusqlite::params_from_iter(params.iter())).map_err(dberr)?;
        Ok(RunMeta { changes: ch as i64, last_row_id: self.conn.last_insert_rowid() })
    }
    pub fn exec(&self, sql: &str) -> R<()> { self.conn.execute_batch(sql).map_err(dberr) }
    pub fn begin(&self) -> R<()> { self.exec("BEGIN") }
    pub fn commit(&self) -> R<()> { self.exec("COMMIT") }
    pub fn rollback(&self) { let _ = self.exec("ROLLBACK"); }
    /// D1 batch of write statements: atomic
    pub fn batch(&self, stmts: &[(String, Vec<V>)]) -> R<()> {
        self.begin()?;
        for (sql, a) in stmts {
            if let Err(e) = self.run(sql, a) { self.rollback(); return Err(e); }
        }
        self.commit()
    }
    pub fn table_exists(&self, name: &str) -> bool {
        self.one("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?", &[V::String(name.into())]).map(|v| !v.is_null()).unwrap_or(false)
    }
    pub fn count(&self, table: &str) -> i64 {
        self.one(&format!("SELECT COUNT(*) AS c FROM {}", table), &[]).ok().and_then(|v| g(&v, "c").as_i64()).unwrap_or(0)
    }
}

/* ---------------- request / context ---------------- */
pub struct Req {
    pub method: String,
    pub path: String,                 // full pathname, e.g. /api/customers
    pub query: Vec<(String, String)>, // decoded, in order
    pub search: String,               // raw query string (without ?)
    pub headers: Vec<(String, String)>, // lower-case names
    pub host: String,
    pub body: Vec<u8>,
}
impl Req {
    /// url.searchParams.get(k) -> first value or None
    pub fn q(&self, k: &str) -> Option<String> { self.query.iter().find(|(a, _)| a == k).map(|(_, b)| b.clone()) }
    /// same as q() but as a value (null when absent)
    pub fn qv(&self, k: &str) -> V { self.q(k).map(V::String).unwrap_or(V::Null) }
    /// q(k) || ""
    pub fn qs(&self, k: &str) -> String { self.q(k).unwrap_or_default() }
    pub fn header(&self, k: &str) -> Option<&str> { self.headers.iter().find(|(a, _)| a == k).map(|(_, b)| b.as_str()) }
    /// 访问者 IP（优先 Cloudflare / 反向代理头），拿不到时为 local
    pub fn client_ip(&self) -> String {
        for h in ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"] {
            if let Some(v) = self.header(h) { let x = v.split(',').next().unwrap_or("").trim(); if !x.is_empty() { return x.to_string(); } }
        }
        "local".into()
    }
    pub fn cookie(&self, name: &str) -> Option<String> {
        let raw = self.header("cookie").unwrap_or("");
        for part in raw.split(';') {
            let t = part.trim();
            let mut it = t.splitn(2, '=');
            let k = it.next().unwrap_or("");
            if k == name { return Some(dec_uri(it.next().unwrap_or(""))); }
        }
        None
    }
    /// await req.json() with catch -> {}
    pub fn body_json(&self) -> V {
        if self.method == "GET" || self.method == "HEAD" { return json!({}); }
        serde_json::from_slice::<V>(&self.body).unwrap_or_else(|_| json!({}))
    }
}
/// process-wide mutable state (module-level `let` caches in the Node code)
#[derive(Default)]
pub struct Glob {
    pub roles_cache: Option<(i64, V)>,
    pub stage_log_ok: Option<bool>,
    pub misc: HashMap<String, (i64, V)>,
    /// 登录保持：这次请求需要把 sid cookie 续期（auth() 置位，api() 写回响应头后清掉）
    pub renew_sid: Option<String>,
    /// 登录失败限流：key -> (窗口开始毫秒, 次数)。只在内存里，重启清零
    pub login_fail: HashMap<String, (i64, u32)>,
}
pub struct Cx<'a> {
    pub db: &'a Db,
    pub gl: &'a mut Glob,
    pub req: &'a Req,
    /// path without /api prefix
    pub p: String,
    pub m: String,
    /// authenticated user object (null when not logged in)
    pub me: V,
}
impl<'a> Cx<'a> {
    pub fn body(&self) -> V { self.req.body_json() }
    pub fn all(&self, sql: &str, a: &[V]) -> R<Vec<V>> { self.db.all(sql, a) }
    pub fn one(&self, sql: &str, a: &[V]) -> R<V> { self.db.one(sql, a) }
    pub fn run(&self, sql: &str, a: &[V]) -> R<RunMeta> { self.db.run(sql, a) }
    /// can(me, key)
    pub fn can(&self, k: &str) -> bool { can(&self.me, k) }
    pub fn me_id(&self) -> &V { g(&self.me, "id") }
    pub fn me_name(&self) -> String { st(g(&self.me, "name")).to_string() }
}
/// can(me, k) = !!(me?.perms && me.perms[k])
pub fn can(me: &V, k: &str) -> bool { truthy(g(g(me, "perms"), k)) }

/// regex helper with a process-wide cache: re(r"^/customers/(\d+)$")
pub fn re(pat: &str) -> regex::Regex {
    use once_cell::sync::Lazy;
    use std::sync::Mutex;
    static CACHE: Lazy<Mutex<HashMap<String, regex::Regex>>> = Lazy::new(|| Mutex::new(HashMap::new()));
    let mut c = CACHE.lock().unwrap();
    if let Some(r) = c.get(pat) { return r.clone(); }
    let r = regex::Regex::new(pat).expect("bad regex");
    c.insert(pat.to_string(), r.clone());
    r
}
/// p.match(regex) -> capture groups as Strings (index 0 = whole match), None when no match
pub fn rmatch(pat: &str, x: &str) -> Option<Vec<String>> {
    re(pat).captures(x).map(|c| c.iter().map(|m| m.map(|m| m.as_str().to_string()).unwrap_or_default()).collect())
}
pub fn rtest(pat: &str, x: &str) -> bool { re(pat).is_match(x) }

/* ---------------- crypto ---------------- */
pub fn b64(b: &[u8]) -> String { use base64::Engine; base64::engine::general_purpose::STANDARD.encode(b) }
pub fn b64d(x: &str) -> Vec<u8> { use base64::Engine; base64::engine::general_purpose::STANDARD.decode(x).unwrap_or_default() }
/// PBKDF2-SHA256, 100000 iterations, 32 bytes, base64 salt in / base64 hash out
pub fn hash_pw(pw: &str, salt_b64: &str) -> String {
    let salt = b64d(salt_b64);
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2::<hmac::Hmac<sha2::Sha256>>(pw.as_bytes(), &salt, 100000, &mut out).expect("pbkdf2");
    b64(&out)
}
pub fn rand_bytes(nn: usize) -> Vec<u8> { use rand::RngCore; let mut b = vec![0u8; nn]; rand::rngs::OsRng.fill_bytes(&mut b); b }
pub fn new_salt() -> String { b64(&rand_bytes(16)) }
pub fn new_token() -> String { rand_bytes(24).iter().map(|b| format!("{:02x}", b)).collect() }
pub fn gzip(data: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    let _ = e.write_all(data);
    e.finish().unwrap_or_default()
}
pub fn gunzip(data: &[u8]) -> R<Vec<u8>> {
    use std::io::Read;
    let mut d = flate2::read::GzDecoder::new(data);
    let mut out = Vec::new();
    d.read_to_end(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

/* ---------------- small shared helpers used by the route modules ---------------- */
/// `String(v ?? "").trim().slice(0, n)` — the `str(v, n)` helper most Node modules define
pub fn strn(v: &V, nn: usize) -> String {
    let x = if v.is_null() { String::new() } else { s(v) };
    jslice(x.trim(), 0, Some(nn as i64))
}
/// `Math.round(Number(n || 0) * 100) / 100`
pub fn r2(f: f64) -> f64 { jround(f0(f) * 100.0) / 100.0 }
/// Some(string) -> V::String, None -> null  (`x || null` on strings: use `sn`)
pub fn sn(x: &str) -> V { if x.is_empty() { V::Null } else { V::String(x.to_string()) } }
/// Number(r.meta.last_row_id)
pub fn rid(m: &RunMeta) -> V { V::Number(m.last_row_id.into()) }
/// concat two param vectors: [...a, ...b]
pub fn cat(a: &[V], b: &[V]) -> Vec<V> { let mut o = a.to_vec(); o.extend_from_slice(b); o }
/// url path capture as number value: Number(mm[1])
pub fn cap_n(c: &[String], i: usize) -> V { num(str_num(c.get(i).map(|x| x.as_str()).unwrap_or(""))) }
