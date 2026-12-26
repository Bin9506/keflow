# Porting guide (Node → Rust), keflow backend

Goal: a **line-by-line, behaviour-identical** port of the Node backend in `node-ref/src/*.js` to Rust.
Same paths, methods, status codes, JSON shapes (keys AND their order where practical), error texts (Chinese strings copied
character for character), permission checks, audit writes, SQL text (copy SQL verbatim, keep column order).
**Do not invent or "improve" business rules. When the Node behaviour looks odd, copy it and write it down in your NOTES.**

## How the Rust side is built
- `src/rt.rs` — JS-compat runtime. READ IT FIRST (it is short). Everything is a dynamic `V` (= `serde_json::Value`, key order preserved).
  JS `undefined` and `null` are both `V::Null`; use `has(obj,"k")` when the Node code tests `!== undefined`.
- `src/core.rs` — shared things ported from `index.js`/`scope.js`: constants (STAGES, POOLS, PERM_DEF()…), `load_roles/save_roles`, `audit`, `audit_s`,
  `scope`, `scope_x`, `scope_sql_for`, `scope_user_ids`, `data_scope_of`, `mask_customer`, `load_customer`, `recalc`, `log_stage_change`, `open_stage_log`,
  `run_pools`, `make_backup`, `purge_customer_ids`, `is_admin`, `is_sales`, `is_boss`, `is_sys_admin`, `has_role`, `rank_of`, `rank_of_v`, `user_rank`, `me_rank`,
  `can_touch`, `boss_id`, `get_setting`, `load_channels`, `brand_of`, `range_of`, `prev_range`, `yoy_range`, `trash_cut`, `is_active_employee`, `fin_see`, `role_of`, `parse_alias`, `norm_perms`, `all_perms`, `perm_count`.
  READ IT before writing; reuse instead of re-porting. If you need a helper from index.js that is NOT in core.rs, port it as a private fn **inside your own file** (do not edit core.rs / rt.rs / other modules; list what you added in NOTES so it can be merged).
- `src/channels.rs` — **finished example port** of `node-ref/src/channels.js`. Compare the two files side by side before you start; follow the same style.
- Every route module exposes `pub fn routes(cx: &mut Cx) -> R<Option<Resp>>` (`Ok(None)` = "not mine", same as the Node module returning `null`).
  `cx.p` = path without `/api`, `cx.m` = method, `cx.me` = authenticated user object (`id,name,role,roles,rank,perms,scope_ids,…`), `cx.db`, `cx.gl` (process caches), `cx.req` (query via `cx.req.q("k") -> Option<String>`, `cx.req.qv("k") -> V`, `cx.req.qs("k") -> String`), `cx.body()` (= `await body()`, `{}` on bad JSON).
- Errors: `R<T> = Result<T,String>`; an `Err` becomes HTTP 500 `{"error":"服务器错误: <msg>"}` exactly like an uncaught JS exception. Use `?` on DB calls.
  Where Node wraps something in `try { } catch { }`, do the same explicitly (`match` / `let _ =` / `.unwrap_or`).
- Handlers are synchronous and run one at a time (Node is single-threaded) — `Promise.all([...])` becomes sequential calls **in the same order**.

## JS → Rust cheat sheet (rt.rs)
| JS | Rust |
|---|---|
| `obj.k` | `g(&obj,"k")` (missing → null) |
| `obj.k !== undefined` | `has(&obj,"k")` |
| `!!x`, `if (x)` | `truthy(&x)` |
| `a \|\| d` / `a ?? d` | `or(&a, d)` / `nn(&a, d)` |
| `{...a, k: v}` | `merge(&a, json!({"k": v}))` (existing keys keep their position, new keys append — same as JS) |
| `String(x)` / template `${x}` | `s(&x)` (null → "null"); `String(x \|\| "")` → `s0(&x)`; string view `st(&x)` |
| `String(v ?? "").trim().slice(0,n)` (the usual `str(v,n)`) | `strn(&v, n)`; `… \|\| null` → `sn(&strn(..))` |
| `Number(x)` | `n(&x)`; for `Number(obj.k)` where k may be missing (undefined → NaN) use `nk(&obj,"k")`; `Number(x) \|\| 0` → `n0(&x)` |
| number → JSON | `num(f64)` (NaN/∞ → null, integral → integer). `json!(1.0)` would print `1.0` — always go through `num()` for f64 |
| `a === b` (primitives) | `eq(&a,&b)` |
| `Math.round` | `jround` (JS rounding, .5 up); `r2(f)` = round to 2 decimals |
| `parseInt` / `parseFloat` | `parse_int(&str)` / `parse_float(&str)` → f64 (NaN possible) |
| `str.length`, `.slice(a,b)`, `.padStart` | `jlen`, `jslice(&x, a, Some(b))`, `pad_start` (UTF-16 semantics) |
| `p.match(/^\/x\/(\d+)$/)` | `rmatch(r"^/x/(\d+)$", &p)` → `Option<Vec<String>>`; `Number(mm[1])` → `cap_n(&mm,1)` |
| `/re/.test(x)` | `rtest(r"re", &x)` |
| `JSON.parse` / `JSON.stringify` | `jparse(&str) -> R<V>` / `stringify(&v)` |
| `arr.map(()=>"?").join(",")` | `qmarks(n)` |
| SQL params `...a` | `&p![a, b, c]` (anything `json!` accepts); concat `cat(&a,&b)` |
| `DB.prepare(sql).bind(..).all()).results` / `.first()` / `.run()` | `cx.all(sql,&p![..])? -> Vec<V>` / `cx.one(..)? -> V (null if none)` / `cx.run(..)? -> RunMeta{changes,last_row_id}`; `rid(&r)` = `Number(r.meta.last_row_id)` |
| `DB.batch([...])` | `cx.db.batch(&[(sql.to_string(), params), …])` (atomic) |
| `nowCN()` | `now_cn()` — `2026-12-24T23:10:00+08:00`; `dayCN(d)` → `day_cn(d)`; `new Date().toISOString()` → `iso(now_ms())` |
| `json(x)`, `json(x, 201)`, `bad("msg")`, `bad("msg", 403)` | `json(v)`, `json_s(v,201)`, `bad400("msg")`, `bad("msg",403)` — wrap as `return Ok(Some(...))` |
| `can(me,"k")` | `can(&me,"k")` / `cx.can("k")` |
| `audit(env, me, entity, id, action, from, to, reason)` | `audit(cx.db,&me,"entity",&id,"action",&from,&to,&reason)?` (V args; omitted arg → `&V::Null`) or `audit_s(.., "from","to","reason")?` for &str |

Pitfalls that have already bitten:
- JS numbers print without `.0`; use `num()`/`fstr()`. `s(&V)` already does this.
- `x || null` on an empty string gives null → `sn(..)`.
- `Object.keys/values/entries` order = insertion order → iterate `as_object()` (order is preserved); do not use HashMap where the order reaches the JSON.
- `arr.includes(x)` on ids → `.iter().any(|y| eq(y,&x))` (numbers by value; `"3"` ≠ `3`).
- `undefined` fields are **dropped** by JSON.stringify; `null` fields are kept. If Node builds `{a: maybeUndefined}`, omit the key when undefined.
- `Number(null)` = 0 but `Number(undefined)` = NaN → choose `n` vs `nk` by reading the JS carefully.
- Node binds every JS number to SQLite as a double; rt's `Db` does the same on purpose. Do not "fix" it.
- Borrowing: clone `cx.p`, `cx.m`, `cx.me` into locals at the top (`let (p,m) = (cx.p.clone(), cx.m.clone()); let me = cx.me.clone();`), call `cx.db`/`cx.all` freely; `cx.gl` is needed only for `load_roles(cx.db, cx.gl, false)` and stage-log helpers.
- Closures that capture `cx` mutably fight the borrow checker → write small private `fn`s taking `&Db`.

## Working rules
- Work ONLY in your own sandbox copy (path given in your task). Edit only the file(s) assigned to you.
- Build check: `cd <your sandbox> && source ../../env.sh && flock /tmp/kf-cargo.lock cargo check 2>&1 | grep -E "^(error|warning: unused var)" -A12 | head -80` (the flock keeps RAM use sane — the machine is small; never run cargo without it; never use `-j` above 2).
- Re-read each chunk of the Node file right before you port it; do not port from memory. Port EVERY route branch and every exported helper.
- Keep the Node source order of the route branches (first match wins).
- No network, no git push, no NAS/Cloudflare/GitHub, no messaging anyone. Never `pkill -f`; stop anything you start with `kill <pid>`.
- When done, your final message must list: file(s) written (absolute path), number of route branches ported (method + path list), exported helper fns with signatures, helpers you had to add privately, every place you were unsure or deviated, anything NOT ported. Must pass `cargo check` with zero errors.
