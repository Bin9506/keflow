//! Database init: port of adapter/init.js (schema, migrations by PRAGMA user_version, seed, initial accounts).
use crate::p;
use crate::rt::*;

const ACCOUNTS: [(i64, &str, &str, &str); 5] = [(2, "dianzhang", "店长", "manager"), (3, "zhangsan", "张三", "sales"), (4, "lisi", "李四", "sales"), (5, "wangwu", "王五", "sales"), (6, "admin", "管理员", "admin")];
const DEMO_ACCOUNTS: [(i64, &str, &str, &str); 6] = [(7, "chenxi", "陈曦", "sales"), (8, "linyue", "林悦", "sales"), (9, "zhouhang", "周航", "sales"), (10, "suqi", "苏琪", "scheme"), (11, "guyan", "顾岩", "detail"), (12, "hejing", "何静", "finance")];
const CHARS: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
/// init.js nowCN keeps no milliseconds: 2026-12-24T23:10:00+08:00
fn now_cn_init() -> String { now_cn() }

fn create_accounts(db: &Db, mode: &str, data_dir: &str) -> R<()> {
    let seed = mode == "seed";
    let mut lines = vec![if seed { "# 演示账号（口令都是 123456，仅用于演示，不要用于正式环境）".to_string() } else { "# 初始账号（管理员 admin 初始口令为 password，其余账号为随机口令；登录后立即修改，改完删除本文件；开放公网端口前先改完）".to_string() }, String::new()];
    let mut list: Vec<(i64, &str, &str, &str)> = ACCOUNTS.to_vec();
    if seed { list.extend(DEMO_ACCOUNTS.iter().cloned()); }
    for (id, username, name, role) in &list {
        let pw: String = if seed { "123456".into() } else if *username == "admin" { "password".into() } else {
            use rand::Rng;
            (0..12).map(|_| CHARS[rand::rngs::OsRng.gen_range(0..CHARS.len())] as char).collect()
        };
        let salt = new_salt();
        db.run("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES (?,?,?,?,?,?,?,1,?)",
            &p![id, username, name, role, hash_pw(&pw, &salt), salt, if seed { 0 } else { 1 }, now_cn_init()])?;
        lines.push(format!("{}\t{}\t{}\t{}", username, pw, name, role));
    }
    let file = format!("{}/初始账号.txt", data_dir);
    std::fs::write(&file, lines.join("\n") + "\n").map_err(|e| e.to_string())?;
    println!("[init] 已生成 {} 个初始账号，口令见 {}", list.len(), file);
    Ok(())
}

pub fn migrate(db: &Db, base_dir: &str) -> R<()> {
    let dir = format!("{}/migrations", base_dir);
    let rd = match std::fs::read_dir(&dir) { Ok(r) => r, Err(_) => return Ok(()) };
    let mut files: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|f| rtest(r"^\d+.*\.sql$", f)).collect();
    files.sort();
    let mut v = n(g(&db.one("PRAGMA user_version", &[])?, "user_version")) as i64;
    let splitter = re(r";\s*(?:\r?\n|$)");
    let comment = re(r"(?m)^[ \t]*--.*$");
    for f in &files {
        let nn: i64 = rmatch(r"^(\d+)", f).and_then(|c| c[1].parse().ok()).unwrap_or(0);
        if nn <= v { continue; }
        let sql = std::fs::read_to_string(format!("{}/{}", dir, f)).map_err(|e| e.to_string())?;
        for part in splitter.split(&sql) {
            let stmt = comment.replace_all(part, "").trim().to_string();
            if stmt.is_empty() { continue; }
            if let Err(e) = db.exec(&stmt) {
                if !rtest("(?i)duplicate column name|already exists", &e) { return Err(format!("{}: {}", f, e)); }
            }
        }
        db.exec(&format!("PRAGMA user_version={}", nn))?;
        v = nn;
        println!("[migrate] {}", f);
    }
    Ok(())
}

pub fn ensure_database(db: &Db, mode: &str, base_dir: &str, data_dir: &str) -> R<()> {
    let read = |pth: &str| -> R<String> { std::fs::read_to_string(format!("{}/{}", base_dir, pth)).map_err(|e| format!("{}: {}", pth, e)) };
    if !db.table_exists("users") { db.exec(&read("schema.sql")?)?; }
    migrate(db, base_dir)?;
    if mode == "seed" && db.count("customers") == 0 { db.exec(&read("seed.sql")?)?; }
    if db.count("users") == 0 { create_accounts(db, mode, data_dir)?; }
    if db.table_exists("employees") {
        let _ = db.exec("INSERT OR IGNORE INTO user_roles(user_id, role_key)
        SELECT id, role FROM users WHERE role IS NOT NULL AND role <> ''");
        let _ = db.exec("INSERT OR IGNORE INTO employees(employee_no, name, user_id, position, status, created_at, updated_at)
        SELECT 'E' || printf('%04d', u.id), u.name, u.id,
          CASE u.role
            WHEN 'owner' THEN '管理员' WHEN 'manager' THEN '店长' WHEN 'sales' THEN '销售'
            WHEN 'scheme' THEN '方案' WHEN 'detail' THEN '深化' WHEN 'hw' THEN '后端'
            WHEN 'butler' THEN '交付' WHEN 'gm' THEN '总经理' WHEN 'admin' THEN '管理员'
            ELSE COALESCE(NULLIF(u.role, ''), '') END,
          CASE WHEN u.active = 1 THEN 'active' ELSE 'leave' END,
          u.created_at, u.created_at
        FROM users u
        WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id)");
    }
    crate::v25::init(db)?;
    crate::v25::init26(db)?;
    crate::v28::init28(db)?;
    crate::v210::init210(db)?;
    crate::link::init31(db)?;
    crate::core::deal_sync_all(db)?;
    Ok(())
}
