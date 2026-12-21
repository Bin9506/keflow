// 报价多版本 + 按空间明细（规划 10.3）
// 一张报价单（quote_sheets）代表一个版本：同一客户 version 从 1 自增；明细（quote_sheet_items）按空间分组。
// 金额：行小计 = 数量 × 单价 - 行优惠（不落库，读取时计算）；整单合计 = Σ行小计 - 整单优惠。
// 状态：draft 草稿（可改、可删）→ confirmed 已确认（锁定，只能复制出新版本）；archived 归档。
// 权限：deal.quote；数据范围与客户一致（cust.view_all / 指定人员 / 团队 / 部门 / 仅本人名下）。
// 金额：没有 cust.see_amount 时，列表 / 详情 / 对比 / 导出里的单价、小计、优惠、合计为 null（CSV 留空）。
import { scopeSqlFor } from "./scope.js";

const STATUS = ["draft", "confirmed", "archived"];
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const subtotal = (it) => r2(num(it.qty) * num(it.unit_price) - num(it.discount));
const totalOf = (items, discount) => r2(items.reduce((a, it) => a + subtotal(it), 0) - num(discount));
const itemPub = (it) => ({ ...it, subtotal: subtotal(it) });

/* 数据范围：与客户列表/详情同规则（全店 → 指定人员 → 团队 → 部门 → 仅本人），见 src/scope.js */
const scopeSql = (me) => { const sc = scopeSqlFor(me, { col: "c.owner_id" }); return { where: sc.sql, args: sc.args }; };

/* 明细校验：空间、产品名必填；数字字段非负；sort 缺省按传入顺序 */
function normItems(raw) {
  if (!Array.isArray(raw)) return { error: "明细 items 必须是数组" };
  const items = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i] || {};
    const space = str(it.space, 50), name = str(it.name, 100);
    if (!space) return { error: `第 ${i + 1} 行空间不能为空` };
    if (!name) return { error: `第 ${i + 1} 行产品名称不能为空` };
    const qty = it.qty === undefined || it.qty === null || it.qty === "" ? 1 : num(it.qty, NaN);
    if (!Number.isFinite(qty) || qty <= 0) return { error: `第 ${i + 1} 行数量必须大于 0` };
    const unitPrice = it.unit_price === undefined || it.unit_price === null || it.unit_price === "" ? 0 : num(it.unit_price, NaN);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) return { error: `第 ${i + 1} 行单价不能为负数` };
    const discount = it.discount === undefined || it.discount === null || it.discount === "" ? 0 : num(it.discount, NaN);
    if (!Number.isFinite(discount) || discount < 0) return { error: `第 ${i + 1} 行优惠不能为负数` };
    const dim = (v) => (v === undefined || v === null || v === "" ? null : num(v, NaN));
    const length = dim(it.length), width = dim(it.width), height = dim(it.height);
    for (const [label, v] of [["长", length], ["宽", width], ["高", height]]) {
      if (v !== null && (!Number.isFinite(v) || v < 0)) return { error: `第 ${i + 1} 行${label}不能为负数` };
    }
    const sort = Number(it.sort);
    items.push({
      space, sort: Number.isFinite(sort) ? Math.trunc(sort) : i, name,
      category: str(it.category, 50) || null, material: str(it.material, 50) || null, color: str(it.color, 30) || null,
      length, width, height, qty, unit: str(it.unit, 10) || "件", unit_price: unitPrice, discount,
      note: str(it.note, 200) || null,
    });
  }
  return { items };
}

const INSERT_ITEM = `INSERT INTO quote_sheet_items(sheet_id,space,sort,name,category,material,color,length,width,height,qty,unit,unit_price,discount,note,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

export async function quoteSheetRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, all, one, run } = ctx;
  const deny = () => bad("当前角色没有「录报价」权限", 403);
  /* 金额字段权限：没有 cust.see_amount 时，单价 / 小计 / 优惠 / 合计一律为 null（CSV 留空），数量与文字不受影响 */
  const seeAmt = () => can(me, "cust.see_amount");
  const maskItem = (it) => (seeAmt() ? it : { ...it, unit_price: null, discount: null, subtotal: null });
  const maskSheet = (s) => (seeAmt() ? s : { ...s, discount: null, total_amount: null });

  const loadSheet = async (id) => {
    const sc = scopeSql(me);
    return one(`SELECT s.*, c.name customer_name, c.owner_id customer_owner_id
      FROM quote_sheets s JOIN customers c ON c.id=s.customer_id
      WHERE s.id=? AND c.deleted_at IS NULL${sc.where ? " AND " + sc.where : ""}`, id, ...sc.args);
  };
  const itemsOf = (sid) => all("SELECT * FROM quote_sheet_items WHERE sheet_id=? ORDER BY sort,id", sid);
  // 编号：BJ + 年月 + 3 位序号；并发撞 UNIQUE 时重算
  const nextCode = async (yyyymm) => {
    const mx = await one("SELECT COALESCE(MAX(CAST(substr(code,9) AS INTEGER)),0) n FROM quote_sheets WHERE code LIKE ?", `BJ${yyyymm}%`);
    return `BJ${yyyymm}${String(Number(mx?.n || 0) + 1).padStart(3, "0")}`;
  };
  const insertItems = async (sid, items, now) => {
    if (!items.length) return;
    await env.DB.batch(items.map((it) => env.DB.prepare(INSERT_ITEM).bind(sid, it.space, it.sort, it.name, it.category,
      it.material, it.color, it.length, it.width, it.height, it.qty, it.unit, it.unit_price, it.discount, it.note, now)));
  };

  /* ---------- 列表 ---------- */
  if (p === "/quote-sheets" && m === "GET") {
    if (!can(me, "deal.quote")) return deny();
    const where = ["c.deleted_at IS NULL"], args = [];
    const sc = scopeSql(me);
    if (sc.where) { where.push(sc.where); args.push(...sc.args); }
    const cid = Number(url.searchParams.get("customer_id")) || 0;
    if (cid) { where.push("s.customer_id=?"); args.push(cid); }
    const st = str(url.searchParams.get("status"), 20);
    if (st) {
      if (!STATUS.includes(st)) return bad("状态取值不对");
      where.push("s.status=?"); args.push(st);
    }
    const rows = await all(`SELECT s.id,s.code,s.customer_id,s.project_id,s.version,s.title,s.status,s.discount,s.note,
        s.total_amount,s.created_by,s.created_at,s.updated_at,c.name customer_name,
        (SELECT COUNT(*) FROM quote_sheet_items i WHERE i.sheet_id=s.id) item_count
      FROM quote_sheets s JOIN customers c ON c.id=s.customer_id
      WHERE ${where.join(" AND ")} ORDER BY s.id DESC LIMIT 500`, ...args);
    return json({ rows: rows.map(maskSheet) });
  }

  /* ---------- 新建（V1） ---------- */
  if (p === "/quote-sheets" && m === "POST") {
    if (!can(me, "deal.quote")) return deny();
    const b = await body();
    const cid = Number(b.customer_id) || 0;
    if (!cid) return bad("请选择客户");
    const c = await one("SELECT id,name,owner_id FROM customers WHERE id=? AND deleted_at IS NULL", cid);
    if (!c) return bad("客户不存在或已在回收站", 404);
    const sc = scopeSql(me);
    if (sc.where) {
      const ok = await one(`SELECT 1 x FROM customers c WHERE c.id=? AND ${sc.where}`, cid, ...sc.args);
      if (!ok) return bad("只能为自己名下客户创建报价单", 403);
    }
    let project = null;
    if (b.project_id !== undefined && b.project_id !== null && b.project_id !== "") {
      const pid = Number(b.project_id) || 0;
      project = pid ? await one("SELECT id,customer_id FROM projects WHERE id=?", pid) : null;
      if (!project) return bad("关联项目不存在", 404);
      if (Number(project.customer_id) !== cid) return bad("关联项目不属于该客户");
    }
    const discount = b.discount === undefined || b.discount === null || b.discount === "" ? 0 : num(b.discount, NaN);
    if (!Number.isFinite(discount) || discount < 0) return bad("整单优惠不能为负数");
    const ni = normItems(b.items === undefined ? [] : b.items);
    if (ni.error) return bad(ni.error);
    const total = totalOf(ni.items, discount);
    if (total < 0) return bad("优惠金额不能超过报价合计");
    const title = str(b.title, 100), note = str(b.note, 500) || null;
    const now = nowCN(), yyyymm = now.slice(0, 7).replace("-", "");
    let id = 0, code = "", version = 0;
    for (let i = 0; i < 5 && !id; i++) {
      const mx = await one("SELECT COALESCE(MAX(version),0) v FROM quote_sheets WHERE customer_id=?", cid);
      version = Number(mx?.v || 0) + 1;
      code = await nextCode(yyyymm);
      try {
        const r = await run(`INSERT INTO quote_sheets(code,customer_id,project_id,version,title,status,discount,note,total_amount,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          code, cid, project ? project.id : null, version, title || `报价单 V${version}`, "draft", discount, note, total, me.id, now, now);
        id = Number(r.meta.last_row_id);
      } catch (e) {
        if (!/UNIQUE/.test(String(e.message || e))) throw e;
      }
    }
    if (!id) return bad("报价单编号生成失败，请重试", 500);
    try { await insertItems(id, ni.items, now); }
    catch (e) { await run("DELETE FROM quote_sheets WHERE id=?", id); throw e; }
    await audit(env, me, "quote_sheet", id, "create", c.name, code, `V${version} ${title}`);
    return json({ ok: true, id, code, version, status: "draft", total_amount: seeAmt() ? total : null });
  }

  let mm;
  /* ---------- 复制为新版本 ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)\/copy$/)) && m === "POST") {
    if (!can(me, "deal.quote")) return deny();
    const src = await loadSheet(Number(mm[1]));
    if (!src) return bad("报价单不存在，或你没有权限查看", 404);
    const srcItems = await itemsOf(src.id);
    const now = nowCN(), yyyymm = now.slice(0, 7).replace("-", "");
    const title = `${src.title || "报价单"}副本`;
    let id = 0, code = "", version = 0;
    for (let i = 0; i < 5 && !id; i++) {
      const mx = await one("SELECT COALESCE(MAX(version),0) v FROM quote_sheets WHERE customer_id=?", src.customer_id);
      version = Math.max(Number(mx?.v || 0), Number(src.version || 0)) + 1;
      code = await nextCode(yyyymm);
      try {
        const r = await run(`INSERT INTO quote_sheets(code,customer_id,project_id,version,title,status,discount,note,total_amount,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          code, src.customer_id, src.project_id, version, title, "draft", num(src.discount), src.note, num(src.total_amount), me.id, now, now);
        id = Number(r.meta.last_row_id);
      } catch (e) {
        if (!/UNIQUE/.test(String(e.message || e))) throw e;
      }
    }
    if (!id) return bad("报价单编号生成失败，请重试", 500);
    try { await insertItems(id, srcItems, now); }
    catch (e) { await run("DELETE FROM quote_sheets WHERE id=?", id); throw e; }
    await audit(env, me, "quote_sheet", id, "copy", src.code, code, `从 V${src.version} 复制为 V${version}`);
    return json({ ok: true, id, code, version, status: "draft", total_amount: seeAmt() ? num(src.total_amount) : null });
  }

  /* ---------- 确认 ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)\/confirm$/)) && m === "POST") {
    if (!can(me, "deal.quote")) return deny();
    const s = await loadSheet(Number(mm[1]));
    if (!s) return bad("报价单不存在，或你没有权限查看", 404);
    if (s.status === "confirmed") return bad("报价单已确认");
    if (s.status === "archived") return bad("报价单已归档，不能再确认");
    await run("UPDATE quote_sheets SET status='confirmed',updated_at=? WHERE id=?", nowCN(), s.id);
    await audit(env, me, "quote_sheet", s.id, "confirm", "draft", "confirmed", s.code);
    return json({ ok: true, id: s.id, status: "confirmed" });
  }

  /* ---------- 版本对比：按 空间+产品 对齐，数量或单价变化算 changed ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)\/compare$/)) && m === "GET") {
    if (!can(me, "deal.quote")) return deny();
    const a = await loadSheet(Number(mm[1]));
    if (!a) return bad("报价单不存在，或你没有权限查看", 404);
    const toId = Number(url.searchParams.get("to")) || 0;
    if (!toId) return bad("请指定要对比的版本 to");
    const b = await loadSheet(toId);
    if (!b) return bad("对比版本不存在，或你没有权限查看", 404);
    if (Number(a.customer_id) !== Number(b.customer_id)) return bad("只能对比同一客户的报价版本");
    const [ai, bi] = await Promise.all([itemsOf(a.id), itemsOf(b.id)]);
    const key = (it) => `${it.space}\u0001${it.name}`;
    const am = new Map(ai.map((it) => [key(it), it])), bm = new Map(bi.map((it) => [key(it), it]));
    const only_a = [], only_b = [], changed = [];
    for (const [k, it] of am) {
      const o = bm.get(k);
      if (!o) { only_a.push(maskItem(itemPub(it))); continue; }
      if (num(it.qty) !== num(o.qty) || r2(it.unit_price) !== r2(o.unit_price)) {
        changed.push({ space: it.space, name: it.name,
          a: { qty: num(it.qty), unit_price: seeAmt() ? r2(it.unit_price) : null }, b: { qty: num(o.qty), unit_price: seeAmt() ? r2(o.unit_price) : null } });
      }
    }
    for (const [k, it] of bm) if (!am.has(k)) only_b.push(maskItem(itemPub(it)));
    return json({ a: { id: a.id, code: a.code, version: a.version }, b: { id: b.id, code: b.code, version: b.version }, only_a, only_b, changed });
  }

  /* ---------- 导出 CSV（UTF-8 BOM；空明细行不输出） ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)\/export$/)) && m === "GET") {
    if (!can(me, "deal.quote")) return deny();
    const s = await loadSheet(Number(mm[1]));
    if (!s) return bad("报价单不存在，或你没有权限查看", 404);
    const items = (await itemsOf(s.id)).filter((it) => str(it.space, 50) && str(it.name, 100));
    const cell = (v) => { const x = v == null ? "" : String(v); return /[",\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
    const amt = (v) => (seeAmt() ? v : "");     // 无金额权限：单价 / 小计 / 优惠 / 合计留空
    const head = ["空间", "产品", "分类", "材质", "颜色", "长", "宽", "高", "数量", "单位", "单价", "小计", "优惠", "备注"];
    const lines = [head.map(cell).join(",")];
    let sum = 0, dsum = 0;
    for (const it of items) {
      const st = subtotal(it); sum += st; dsum += num(it.discount);
      lines.push([it.space, it.name, it.category, it.material, it.color, it.length, it.width, it.height,
        it.qty, it.unit, amt(r2(it.unit_price)), amt(st), amt(r2(it.discount)), it.note].map(cell).join(","));
    }
    sum = r2(sum); dsum = r2(dsum);
    const total = r2(sum - num(s.discount));
    lines.push(["合计", "", "", "", "", "", "", "", "", "", "", amt(sum), amt(dsum),
      seeAmt() && num(s.discount) ? `整单优惠 ${r2(s.discount)}，应付 ${total}` : ""].map(cell).join(","));
    await audit(env, me, "quote_sheet", s.id, "export", s.code, "", `导出 ${items.length} 行`);
    return new Response("\ufeff" + lines.join("\r\n"), { headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${s.code}.csv"`,
      "cache-control": "no-store" } });
  }

  /* ---------- 修改（仅草稿；items 为整体替换） ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)$/)) && m === "PATCH") {
    if (!can(me, "deal.quote")) return deny();
    const s = await loadSheet(Number(mm[1]));
    if (!s) return bad("报价单不存在，或你没有权限查看", 404);
    if (s.status !== "draft") return bad("只有草稿可以修改");
    const b = await body();
    const sets = [], args = [], changed = [];
    if (b.title !== undefined) {
      const v = str(b.title, 100);
      if (!v) return bad("标题不能为空");
      if (v !== s.title) { sets.push("title=?"); args.push(v); changed.push(`标题 ${s.title}→${v}`); }
    }
    let discount = num(s.discount);
    if (b.discount !== undefined) {
      const v = b.discount === null || b.discount === "" ? 0 : num(b.discount, NaN);
      if (!Number.isFinite(v) || v < 0) return bad("整单优惠不能为负数");
      if (v !== discount) { discount = v; sets.push("discount=?"); args.push(v); changed.push(`整单优惠 ${s.discount}→${v}`); }
    }
    if (b.note !== undefined) {
      const v = str(b.note, 500) || null;
      if (v !== (s.note || null)) { sets.push("note=?"); args.push(v); changed.push("备注"); }
    }
    let items = null;
    if (b.items !== undefined) {
      const ni = normItems(b.items);
      if (ni.error) return bad(ni.error);
      items = ni.items;
      changed.push(`明细 ${items.length} 行`);
    }
    const cur = items || await itemsOf(s.id);
    const total = totalOf(cur, discount);
    if (total < 0) return bad("优惠金额不能超过报价合计");
    sets.push("total_amount=?", "updated_at=?"); args.push(total, nowCN());
    const stmts = [env.DB.prepare(`UPDATE quote_sheets SET ${sets.join(",")} WHERE id=?`).bind(...args, s.id)];
    if (items) {
      stmts.push(env.DB.prepare("DELETE FROM quote_sheet_items WHERE sheet_id=?").bind(s.id));
      for (const it of items) stmts.push(env.DB.prepare(INSERT_ITEM).bind(s.id, it.space, it.sort, it.name, it.category,
        it.material, it.color, it.length, it.width, it.height, it.qty, it.unit, it.unit_price, it.discount, it.note, nowCN()));
    }
    await env.DB.batch(stmts);
    await audit(env, me, "quote_sheet", s.id, "update", s.code, "", changed.join("；").slice(0, 200));
    return json({ ok: true, id: s.id, total_amount: seeAmt() ? total : null, item_count: cur.length });
  }

  /* ---------- 删除（仅草稿） ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)$/)) && m === "DELETE") {
    if (!can(me, "deal.quote")) return deny();
    const s = await loadSheet(Number(mm[1]));
    if (!s) return bad("报价单不存在，或你没有权限查看", 404);
    if (s.status !== "draft") return bad("只有草稿可以删除");
    await env.DB.batch([
      env.DB.prepare("DELETE FROM quote_sheet_items WHERE sheet_id=?").bind(s.id),
      env.DB.prepare("DELETE FROM quote_sheets WHERE id=?").bind(s.id),
    ]);
    await audit(env, me, "quote_sheet", s.id, "delete", s.code, "", s.title);
    return json({ ok: true });
  }

  /* ---------- 详情 ---------- */
  if ((mm = p.match(/^\/quote-sheets\/(\d+)$/)) && m === "GET") {
    if (!can(me, "deal.quote")) return deny();
    const s = await loadSheet(Number(mm[1]));
    if (!s) return bad("报价单不存在，或你没有权限查看", 404);
    const items = (await itemsOf(s.id)).map(itemPub);
    return json(maskSheet({ ...s, total_amount: r2(s.total_amount), items: items.map(maskItem) }));
  }

  return null;
}

