//! v2.13 产品（客户用的是哪个厂家 / 品牌的货）：字典在 settings.products（可以是空的），客户身上存 JSON 数组 customers.products。
use crate::core::*;
use crate::p;
use crate::rt::*;

pub const PROD_NONE: &str = "未填";
const DICT_MAX: usize = 50;
const NAME_MAX: usize = 20;
const PER_CUST_MAX: usize = 10;

/// 产品字典；没设过就是空的（不像渠道那样有默认值）
pub fn load_products(db: &Db) -> R<Vec<String>> {
    let raw = get_setting(db, "products", json!("[]"))?;
    Ok(parse_list(&s(&raw)))
}
/// customers.products 里的 JSON 数组 → 名字列表（坏数据当空）
pub fn parse_list(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    if let Ok(V::Array(a)) = jparse(raw) {
        for x in a { let t = s(&x).trim().to_string(); if !t.is_empty() && !out.contains(&t) { out.push(t); } }
    }
    out
}
fn input_list(v: &V) -> Result<Vec<String>, String> {
    let raw: Vec<String> = match v {
        V::Array(a) => { if a.iter().any(|x| !x.is_string()) { return Err("产品格式不对".into()); } a.iter().map(s).collect() }
        V::Null => vec![],
        V::String(x) => x.split(|c| c == ',' || c == '，' || c == '、' || c == '\n').map(|t| t.to_string()).collect(),
        _ => return Err("产品格式不对".into()),
    };
    let mut out: Vec<String> = vec![];
    for x in raw { let t = x.trim().to_string(); if !t.is_empty() && !out.contains(&t) { out.push(t); } }
    Ok(out)
}
/// 设置里保存字典：去空、去重、每个最多 20 个字、最多 50 个；可以清空
pub fn clean_dict(v: &V) -> Result<Vec<String>, String> {
    let list = input_list(v)?;
    if list.len() > DICT_MAX { return Err(format!("产品最多 {} 个", DICT_MAX)); }
    for x in &list {
        if jlen(x) > NAME_MAX { return Err(format!("产品名太长了（最多 {} 个字）：{}", NAME_MAX, jslice(x, 0, Some(12)))); }
        if x == PROD_NONE { return Err("「未填」不能当产品名".into()); }
    }
    Ok(list)
}
/// 客户身上的产品：只能选字典里有的；这位客户原来就有的（字典里已经删掉的老值）可以留着
pub fn clean_for_customer(db: &Db, v: &V, keep: &[String]) -> Result<String, String> {
    let list = input_list(v)?;
    if list.len() > PER_CUST_MAX { return Err(format!("一位客户最多选 {} 个产品", PER_CUST_MAX)); }
    let dict = load_products(db).map_err(|e| e.to_string())?;
    for x in &list { if !dict.contains(x) && !keep.contains(x) { return Err(format!("产品「{}」不在产品字典里，请先到 设置 → 规则 里添加", jslice(x, 0, Some(20)))); } }
    Ok(stringify(&json!(list)))
}
/// 字典里改名：客户身上的老名字跟着改（改名才算改名）。返回改了多少位客户
pub fn rename(db: &Db, from: &str, to: &str) -> R<usize> {
    if from.is_empty() || to.is_empty() || from == to { return Ok(0); }
    let rows = db.all("SELECT id,products FROM customers WHERE products LIKE ?", &p![format!("%{}%", from.replace('%', "").replace('_', ""))])?;
    let mut nn = 0;
    for r in rows {
        let old = parse_list(&s(g(&r, "products")));
        if !old.iter().any(|x| x == from) { continue; }
        let mut neu: Vec<String> = vec![];
        for x in old { let t = if x == from { to.to_string() } else { x }; if !neu.contains(&t) { neu.push(t); } }
        db.run("UPDATE customers SET products=? WHERE id=?", &p![stringify(&json!(neu)), g(&r, "id")])?;
        nn += 1;
    }
    Ok(nn)
}
/// POST /settings 里的 products（新字典，按顺序）和 products_rename（[[旧名, 新名], …]）
pub fn save_settings(db: &Db, b: &V) -> Result<(), String> {
    if !has(b, "products") { return Ok(()); }
    let list = clean_dict(g(b, "products"))?;
    let mut pairs: Vec<(String, String)> = vec![];
    for pr in arr(g(b, "products_rename")).iter().take(DICT_MAX) {
        let a = arr(pr);
        if a.len() != 2 { continue; }
        let (from, to) = (s(&a[0]).trim().to_string(), s(&a[1]).trim().to_string());
        // 只认：旧名原来在字典里、新名在新字典里、旧名不再留在新字典里
        if from.is_empty() || to.is_empty() || from == to || !list.contains(&to) || list.contains(&from) { continue; }
        pairs.push((from, to));
    }
    let old = load_products(db)?;
    db.begin()?;
    let res: R<()> = (|| {
        for (from, to) in &pairs { if old.contains(from) { rename(db, from, to)?; } }
        db.run("INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", &p!["products", stringify(&json!(list))])?;
        Ok(())
    })();
    match res { Ok(()) => { db.commit()?; Ok(()) } Err(e) => { db.rollback(); Err(e) } }
}
/// 名单筛选：product=某个产品 / 未填
pub fn filter_sql(x: &str, sql: &mut String, args: &mut Vec<V>) {
    if x == PROD_NONE { *sql += " AND (c.products IS NULL OR c.products IN ('','[]'))"; }
    else { *sql += " AND EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(c.products) THEN c.products ELSE '[]' END) pj WHERE pj.value=?)"; args.push(json!(x)); }
}
/// 看板产品占比：和渠道占比同一批客户（查看范围、录入时间、不含无效）。一位客户选了几个产品，每个产品各算一次；没选的归「未填」。
/// wcw = 带 c. 前缀的 WHERE（stats.rs 里的 Wcw）
pub fn stats(db: &Db, wcw: &str, wa: &[V], win_in: &str) -> R<Vec<V>> {
    let mut rows = db.all(&format!("SELECT pj.value p, COUNT(*) n, SUM(CASE WHEN c.max_rank>=3 THEN 1 ELSE 0 END) quote, SUM(CASE WHEN c.stage IN {} THEN 1 ELSE 0 END) win
      FROM customers c, json_each(CASE WHEN json_valid(c.products) THEN c.products ELSE '[]' END) pj{} AND c.pool!='无效' GROUP BY pj.value ORDER BY n DESC, pj.value", win_in, wcw), wa)?;
    let none = db.one(&format!("SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN c.max_rank>=3 THEN 1 ELSE 0 END),0) quote, COALESCE(SUM(CASE WHEN c.stage IN {} THEN 1 ELSE 0 END),0) win
      FROM customers c{} AND c.pool!='无效' AND (c.products IS NULL OR c.products IN ('','[]') OR NOT json_valid(c.products))", win_in, wcw), wa)?;
    if n(g(&none, "n")) > 0.0 { rows.push(json!({"p": PROD_NONE, "n": g(&none, "n"), "quote": g(&none, "quote"), "win": g(&none, "win"), "none": 1})); }
    Ok(rows)
}
