// 渠道管理 + 渠道分析（规划 5.2 / 14.5）
// channels：渠道字典；统计时按 customers.channel 文本 = channels.name 匹配（客户表的渠道列叫 channel，没有 source 列）。
// channel_costs：渠道月度费用，amount 为整数分；接口收发用元（amount），另给 amount_fen。
// 权限：GET 登录即可；新增 / 编辑渠道、登记费用需 settings.manage（该权限点尚未在 PERM_DEF 定义时回退 role.manage，与 /settings 写入口径一致）。
// 统计口径：
//   新增 / 有效客户 —— customers.created_at 落在区间（有效 = pool<>'无效'，均排除回收站）
//   量房数 —— measure_visits.status='done'，按 COALESCE(done_at,visit_at) 落在区间
//   报价数 —— 有报价记录（quotes 或 quote_sheets，按 created_at）的客户数（去重）
//   定金数 —— payments.kind='定金' 的客户数（按 pay_date，去重）
//   成交数 / 成交金额 —— 有效合同 status IN ('active','changed','done')，按 sign_date 落在区间
//   成交率 = 成交数 / 有效客户；渠道费用 = 区间覆盖月份（YYYY-MM）的 channel_costs 合计
//   获客成本 = 费用 / 新增客户；成交客户成本 = 费用 / 成交数；ROI = 成交金额 / 费用
//   分母为 0 或费用为 0 时相应指标返回 null，不编造；无 cust.see_amount 时金额类字段全部 null（后端置空）。
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const costPub = (c) => ({ id: c.id, channel_id: c.channel_id, period: c.period, amount: r2(c.amount / 100), amount_fen: Number(c.amount), note: c.note || "" });

export async function channelRoutes(ctx) {
  const { env, url, p, m, me, body, can, bad, json, audit, nowCN, all, one, run } = ctx;
  const canManage = () => can(me, "settings.manage") || can(me, "role.manage");
  const deny = () => bad("当前角色没有「系统设置」权限", 403);

  /* ---------- 渠道字典：列表（含月度费用） ---------- */
  if (p === "/channels" && m === "GET") {
    const seeAmt = can(me, "cust.see_amount");
    const [chans, costs] = await Promise.all([
      all("SELECT id,name,type,note,active,created_at FROM channels ORDER BY active DESC,id"),
      seeAmt ? all("SELECT id,channel_id,period,amount,note FROM channel_costs ORDER BY period DESC,id DESC") : Promise.resolve([]),
    ]);
    const byC = {};
    for (const c of costs) (byC[c.channel_id] ||= []).push(costPub(c));
    return json({ rows: chans.map((c) => ({ ...c, costs: seeAmt ? (byC[c.id] || []) : null })), can_manage: canManage() ? 1 : 0 });
  }

  /* ---------- 渠道字典：新增 ---------- */
  if (p === "/channels" && m === "POST") {
    if (!canManage()) return deny();
    const b = await body();
    const name = str(b.name, 50);
    if (!name) return bad("渠道名称不能为空");
    if (await one("SELECT id FROM channels WHERE name=?", name)) return bad(`渠道「${name}」已存在`, 409);
    const r = await run("INSERT INTO channels(name,type,note,active,created_at) VALUES(?,?,?,?,?)",
      name, str(b.type, 30) || null, str(b.note, 200) || null, b.active === 0 || b.active === false ? 0 : 1, nowCN());
    const id = Number(r.meta.last_row_id);
    await audit(env, me, "channel", id, "create", "", name);
    return json({ ok: true, id });
  }

  /* ---------- 渠道分析 ---------- */
  if (p === "/channels/stats" && m === "GET") {
    const from = str(url.searchParams.get("from"), 10), to = str(url.searchParams.get("to"), 10);
    if (from && !DATE_RE.test(from)) return bad("起始日期格式应为 YYYY-MM-DD");
    if (to && !DATE_RE.test(to)) return bad("结束日期格式应为 YYYY-MM-DD");
    const seeAmt = can(me, "cust.see_amount");
    // 各业务日期列的区间条件（与 /stats 一致：起止日全天，+08:00）
    const rng = (col) => {
      const w = [], a = [];
      if (from) { w.push(`${col}>=?`); a.push(from); }
      if (to) { w.push(`${col}<=?`); a.push(to + "T23:59:59+08:00"); }
      return { w: w.length ? " AND " + w.join(" AND ") : "", a };
    };
    const rC = rng("c.created_at"), rV = rng("COALESCE(v.done_at,v.visit_at)"), rQ = rng("q.created_at"), rS = rng("s.created_at"), rP = rng("py.pay_date"), rK = rng("k.sign_date");
    const [cust, visits, quotes, deposits, deals, costRows] = await Promise.all([
      all(`SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(*) n, SUM(CASE WHEN c.pool<>'无效' THEN 1 ELSE 0 END) valid
        FROM customers c WHERE c.deleted_at IS NULL${rC.w} GROUP BY ch`, ...rC.a),
      all(`SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(*) n FROM measure_visits v JOIN customers c ON c.id=v.customer_id
        WHERE v.status='done' AND c.deleted_at IS NULL${rV.w} GROUP BY ch`, ...rV.a),
      all(`SELECT ch, COUNT(*) n FROM (
          SELECT COALESCE(NULLIF(c.channel,''),'') ch, q.customer_id FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE c.deleted_at IS NULL${rQ.w}
          UNION SELECT COALESCE(NULLIF(c.channel,''),'') ch, s.customer_id FROM quote_sheets s JOIN customers c ON c.id=s.customer_id WHERE c.deleted_at IS NULL${rS.w}
        ) GROUP BY ch`, ...rQ.a, ...rS.a),
      all(`SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(DISTINCT py.customer_id) n FROM payments py JOIN customers c ON c.id=py.customer_id
        WHERE py.kind='定金' AND c.deleted_at IS NULL${rP.w} GROUP BY ch`, ...rP.a),
      all(`SELECT COALESCE(NULLIF(c.channel,''),'') ch, COUNT(*) n, COALESCE(SUM(k.amount),0) amt FROM contracts k JOIN customers c ON c.id=k.customer_id
        WHERE k.status IN ('active','changed','done') AND c.deleted_at IS NULL${rK.w} GROUP BY ch`, ...rK.a),
      seeAmt ? all("SELECT channel_id, SUM(amount) fen FROM channel_costs WHERE period>=? AND period<=? GROUP BY channel_id",
        from ? from.slice(0, 7) : "0000-00", to ? to.slice(0, 7) : "9999-99") : Promise.resolve([]),
    ]);
    const byCh = (rows) => Object.fromEntries(rows.map((r) => [r.ch, r]));
    const C = byCh(cust), V = byCh(visits), Q = byCh(quotes), D = byCh(deposits), K = byCh(deals);
    const costOf = Object.fromEntries(costRows.map((r) => [r.channel_id, Number(r.fen)]));
    const chans = await all("SELECT id,name,type,note,active FROM channels ORDER BY active DESC,id");
    const raw = (ch) => ({ n: C[ch]?.n || 0, valid: Number(C[ch]?.valid || 0), visits: V[ch]?.n || 0, quotes: Q[ch]?.n || 0, deposits: D[ch]?.n || 0, deals: K[ch]?.n || 0, amt: Number(K[ch]?.amt || 0) });
    const toRow = (base, r, costFen) => {
      const cost = costFen == null ? null : r2(costFen / 100);          // 费用（元）；无金额权限时为 null
      const amount = seeAmt ? r2(r.amt) : null;
      return { ...base, new_customers: r.n, valid_customers: r.valid, visits: r.visits, quotes: r.quotes, deposits: r.deposits,
        deals: r.deals, deal_amount: amount,
        win_rate: r.valid ? Math.round(r.deals / r.valid * 1000) / 10 : null,
        cost, cac: cost ? (r.n ? r2(cost / r.n) : null) : null,
        cost_per_deal: cost ? (r.deals ? r2(cost / r.deals) : null) : null,
        roi: cost && amount != null ? r2(amount / cost) : null };
    };
    const rows = chans.map((c) => toRow({ id: c.id, name: c.name, type: c.type || "", note: c.note || "", active: c.active },
      raw(c.name), seeAmt ? (costOf[c.id] || 0) : null));
    // 客户填了字典里没有的渠道名（或未填）：汇总成一行「未匹配渠道」，提醒补登记
    const names = new Set(chans.map((c) => c.name));
    const extra = [...new Set([...Object.keys(C), ...Object.keys(V), ...Object.keys(Q), ...Object.keys(D), ...Object.keys(K)])].filter((k) => !names.has(k));
    if (extra.length) {
      const sum = { n: 0, valid: 0, visits: 0, quotes: 0, deposits: 0, deals: 0, amt: 0 };
      for (const k of extra) { const r = raw(k); for (const f of Object.keys(sum)) sum[f] += r[f]; }
      rows.push(toRow({ id: 0, name: "未匹配渠道", type: "", note: "客户渠道未填写或不在渠道字典中", active: 1 }, sum, null));
    }
    const T = { n: 0, valid: 0, visits: 0, quotes: 0, deposits: 0, deals: 0, amt: 0 };
    for (const r of rows) { T.n += r.new_customers; T.valid += r.valid_customers; T.visits += r.visits; T.quotes += r.quotes; T.deposits += r.deposits; T.deals += r.deals; T.amt += r.deal_amount || 0; }
    const total = toRow({ id: -1, name: "合计" }, T, seeAmt ? costRows.reduce((a, r) => a + Number(r.fen), 0) : null);
    return json({ from, to, see_amount: seeAmt ? 1 : 0, rows, total });
  }

  /* ---------- 渠道字典：编辑 ---------- */
  const mm = p.match(/^\/channels\/(\d+)$/);
  if (mm && m === "PATCH") {
    if (!canManage()) return deny();
    const id = Number(mm[1]);
    const c = await one("SELECT * FROM channels WHERE id=?", id);
    if (!c) return bad("渠道不存在", 404);
    const b = await body();
    const sets = [], args = [], changed = [];
    if (b.name !== undefined) {
      const name = str(b.name, 50);
      if (!name) return bad("渠道名称不能为空");
      if (await one("SELECT id FROM channels WHERE name=? AND id<>?", name, id)) return bad(`渠道「${name}」已存在`, 409);
      sets.push("name=?"); args.push(name); changed.push("名称");
    }
    if (b.type !== undefined) { sets.push("type=?"); args.push(str(b.type, 30) || null); changed.push("类型"); }
    if (b.note !== undefined) { sets.push("note=?"); args.push(str(b.note, 200) || null); changed.push("备注"); }
    if (b.active !== undefined) { sets.push("active=?"); args.push(b.active ? 1 : 0); changed.push("状态"); }
    if (!sets.length) return bad("没有要修改的内容");
    await run(`UPDATE channels SET ${sets.join(",")} WHERE id=?`, ...args, id);
    await audit(env, me, "channel", id, "update", c.name, b.name !== undefined ? str(b.name, 50) : c.name, "修改：" + changed.join("、"));
    return json({ ok: true, channel: await one("SELECT id,name,type,note,active,created_at FROM channels WHERE id=?", id) });
  }

  /* ---------- 月度费用：登记 / 覆盖 ---------- */
  const mc = p.match(/^\/channels\/(\d+)\/costs$/);
  if (mc && m === "POST") {
    if (!canManage()) return deny();
    const id = Number(mc[1]);
    const c = await one("SELECT id,name FROM channels WHERE id=?", id);
    if (!c) return bad("渠道不存在", 404);
    const b = await body();
    const period = str(b.period, 7);
    if (!PERIOD_RE.test(period)) return bad("月份格式应为 YYYY-MM");
    const amount = Number(b.amount);                      // 元
    if (!Number.isFinite(amount) || amount < 0) return bad("费用必须是不小于 0 的数字");
    const fen = Math.round(amount * 100);
    const old = await one("SELECT amount FROM channel_costs WHERE channel_id=? AND period=?", id, period);
    await run(`INSERT INTO channel_costs(channel_id,period,amount,note) VALUES(?,?,?,?)
      ON CONFLICT(channel_id,period) DO UPDATE SET amount=excluded.amount, note=excluded.note`,
      id, period, fen, str(b.note, 200) || null);
    await audit(env, me, "channel_cost", id, old ? "update" : "create", old ? String(r2(old.amount / 100)) : "", String(r2(fen / 100)), `${c.name} ${period}`);
    return json({ ok: true, channel_id: id, period, amount: r2(fen / 100), amount_fen: fen });
  }

  return null;
}
