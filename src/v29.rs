//! v2.9: what a person sees of a pool customer (公共池 / 蓄水池) before claiming it.
//! GET /reservoir rows now carry a summary (who entered it, follow-up count, last follow-up) and are cut down
//! for people who could not open the customer anyway; GET /reservoir/:id is a read-only card for one pool customer.
use crate::core::*;
use crate::customers::o;
use crate::p;
use crate::rt::*;
use crate::v25::{PERM_POOL_ASSIGN, POOL_PUBLIC, POOL_RESERVE};

/// Pool customers' phone numbers stay masked (138****1234) until the claim is approved, for everyone who is
/// neither the admin nor a holder of 「分配池客户 / 通过认领」 and who could not already open the customer.
/// Set to false to show the number in the pool to people whose role has 「看手机号」.
pub const POOL_MASK_PHONE_UNTIL_CLAIMED: bool = true;

/// fields of a pool customer that someone who cannot open it may see (phone / note / amounts are added by rule below)
const CARD_FIELDS: [&str; 17] = ["id", "name", "pool", "stage", "grade", "channel", "products", "community", "address", "house_type", "area",
    "style", "decorate_stage", "created_at", "last_follow_at", "owner_name", "idle_days"];

/// admin (every permission) or a holder of 「分配池客户 / 通过认领」
fn privileged(me: &V) -> bool { can(me, PERM_POOL_ASSIGN) }
/// may read the pool card (note + follow-ups): people who can ask for the customer or hand it out
fn can_peek(me: &V) -> bool { can(me, "cust.claim") || can(me, PERM_POOL_ASSIGN) }
/// same rule as load_customer: would GET /customers/:id answer for this person
pub(crate) fn can_open(me: &V, c: &V) -> bool {
    if !is_sales(me) { return true; }
    let ids = scope_user_ids(me).unwrap_or_else(|| vec![g(me, "id").clone()]);
    ids.iter().any(|x| eq(x, g(c, "owner_id"))) || eq(g(c, "scheme_user_id"), g(me, "id")) || eq(g(c, "detail_user_id"), g(me, "id")) || fin_see(me, c)
}

const IN_POOL: &str = "SELECT id FROM customers WHERE pool IN (?,?) AND deleted_at IS NULL";

struct Extra { by: std::collections::HashMap<String, V>, cnt: std::collections::HashMap<String, V>, last: std::collections::HashMap<String, V> }
fn extras(db: &Db, only: Option<&V>) -> R<Extra> {
    let (wh, args): (String, Vec<V>) = match only {
        Some(id) => ("=?".into(), p![id]),
        None => (format!(" IN ({})", IN_POOL), p![POOL_PUBLIC, POOL_RESERVE]),
    };
    let mut e = Extra { by: Default::default(), cnt: Default::default(), last: Default::default() };
    for r in db.all(&format!("SELECT entity_id,actor_name FROM audit WHERE entity='customer' AND action='create' AND entity_id{} ORDER BY id", wh), &args)? {
        e.by.entry(s(g(&r, "entity_id"))).or_insert_with(|| g(&r, "actor_name").clone());
    }
    for r in db.all(&format!("SELECT customer_id,COUNT(*) n FROM followups WHERE customer_id{} GROUP BY customer_id", wh), &args)? {
        e.cnt.insert(s(g(&r, "customer_id")), g(&r, "n").clone());
    }
    for r in db.all(&format!("SELECT f.customer_id,f.at,f.method,f.content,u.name uname FROM followups f LEFT JOIN users u ON u.id=f.user_id
      WHERE f.customer_id{} AND f.id=(SELECT f2.id FROM followups f2 WHERE f2.customer_id=f.customer_id ORDER BY f2.at DESC,f2.id DESC LIMIT 1)", wh), &args)? {
        e.last.insert(s(g(&r, "customer_id")), json!({"at": g(&r, "at"), "method": g(&r, "method"), "uname": g(&r, "uname"), "content": jslice(&s0(g(&r, "content")), 0, Some(60))}));
    }
    Ok(e)
}

/// one pool row as this person may see it
fn card(me: &V, c: &V, e: &Extra) -> V {
    let key = s(g(c, "id"));
    let (full, open, peek) = (privileged(me), can_open(me, c), can_peek(me));
    let mut out = if full { c.clone() } else if open { mask_customer(me, c) } else {
        let mut x = json!({});
        for k in CARD_FIELDS { set(&mut x, k, g(c, k).clone()); }
        if !can(me, "cust.see_address") { set(&mut x, "address", mask_addr(g(c, "address"))); }
        if can(me, "cust.see_amount") { set(&mut x, "quote_amount", g(c, "quote_amount").clone()); set(&mut x, "budget", g(c, "budget").clone()); }
        let show_phone = !POOL_MASK_PHONE_UNTIL_CLAIMED && can(me, "cust.see_phone");
        set(&mut x, "phone", if show_phone { g(c, "phone").clone() } else { mask_phone(g(c, "phone")) });
        if peek { set(&mut x, "note", g(c, "note").clone()); set(&mut x, "tags", g(c, "tags").clone()); }
        x
    };
    let masked = truthy(g(c, "phone")) && !full && (if open { !can(me, "cust.see_phone") } else { POOL_MASK_PHONE_UNTIL_CLAIMED || !can(me, "cust.see_phone") });
    set(&mut out, "phone_masked", json!(masked));
    set(&mut out, "can_open", json!(full || open));
    set(&mut out, "created_by_name", e.by.get(&key).cloned().unwrap_or(V::Null));
    if full || open || peek {
        set(&mut out, "fu_count", e.cnt.get(&key).cloned().unwrap_or(json!(0)));
        set(&mut out, "last_fu", e.last.get(&key).cloned().unwrap_or(V::Null));
    }
    out
}

/// GET /reservoir: both pool lists go through here
pub fn pool_view(db: &Db, me: &V, rows: Vec<V>) -> R<Vec<V>> {
    if rows.is_empty() { return Ok(rows); }
    let e = extras(db, None)?;
    Ok(rows.iter().map(|c| card(me, c, &e)).collect())
}
/// the `q` search of GET /reservoir may match phone numbers only for people who see them unmasked in the pool
pub fn search_phone(me: &V) -> bool { privileged(me) }

pub fn routes(cx: &mut Cx) -> R<Option<Resp>> {
    let (p, m) = (cx.p.clone(), cx.m.clone());
    let me = cx.me.clone();
    let db = cx.db;
    /* 池客户卡片：只读。只认当前在公共池 / 蓄水池里的客户，不走 /customers/:id，不放宽平时的客户查看范围 */
    if let (Some(mm), true) = (rmatch(r"^/reservoir/(\d+)$", &p), m == "GET") {
        let id = cap_n(&mm, 1);
        let now19 = now_cn()[..19].to_string();
        let c = db.one("SELECT c.*,u.name owner_name,
          CAST(julianday(?)-julianday(CASE WHEN c.pool=? THEN c.created_at ELSE COALESCE(c.last_follow_at,c.created_at) END) AS INTEGER) idle_days
          FROM customers c LEFT JOIN users u ON u.id=COALESCE(c.owner_id,c.pool_from_owner_id) WHERE c.id=? AND c.pool IN (?,?) AND c.deleted_at IS NULL",
            &p![now19, POOL_RESERVE, id, POOL_PUBLIC, POOL_RESERVE])?;
        if !truthy(&c) { return o(bad("这位客户不在池里（可能已经分配给别人）", 404)); }
        if !(can_peek(&me) || can_open(&me, &c)) { return o(bad("当前角色没有「申请认领池客户」权限", 403)); }
        let e = extras(db, Some(&id))?;
        let fus = db.all("SELECT f.id,f.at,f.method,f.content,f.next_action,u.name uname FROM followups f LEFT JOIN users u ON u.id=f.user_id
          WHERE f.customer_id=? ORDER BY f.at DESC,f.id DESC LIMIT 5", &p![id])?;
        return o(json(json!({"customer": card(&me, &c, &e), "followups": fus})));
    }
    Ok(None)
}
