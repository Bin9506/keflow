import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);
let done = [];
const must = (cond, name) => { (cond ? done : (done.push("MISS:" + name))); if (!cond) log("MISSING", name); };

// ---- helpers: 阶段日志（表存在才写，兼容旧库） ----
const helperAnchor = "/* ---------------- 池子流转 ---------------- */";
must(s.includes(helperAnchor), "pool section anchor");
const helper = `/* 客户阶段起止（customer_stage_logs）：进入阶段记开始时间，离开时补结束时间。表不存在则静默跳过 */
let STAGE_LOG_OK = null;
async function stageLogReady(env) {
  if (STAGE_LOG_OK !== null) return STAGE_LOG_OK;
  try { STAGE_LOG_OK = (await one(env, "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'"))?.n > 0; }
  catch { STAGE_LOG_OK = false; }
  return STAGE_LOG_OK;
}
async function openStageLog(env, customerId, stage, actor, at) {
  if (!(await stageLogReady(env))) return;
  const now = at || nowCN();
  await run(env, "INSERT INTO customer_stage_logs(customer_id,stage,started_at,actor_id,actor_name,created_at) VALUES(?,?,?,?,?,?)",
    customerId, stage, now, actor?.id || null, actor?.name || "系统", now);
}
async function logStageChange(env, customerId, toStage, actor, at) {
  if (!(await stageLogReady(env))) return;
  const now = at || nowCN();
  await run(env, "UPDATE customer_stage_logs SET ended_at=? WHERE customer_id=? AND ended_at IS NULL", now, customerId);
  await openStageLog(env, customerId, toStage, actor, now);
}

`;
s = s.replace(helperAnchor, helper + helperAnchor);

// ---- 客户详情：返回 stage_logs ----
must(s.includes("const [quotes, payments, followups, deliveries, logs, projects] = await Promise.all(["), "loadCustomer promise list");
s = s.replace("const [quotes, payments, followups, deliveries, logs, projects] = await Promise.all([",
  "const [quotes, payments, followups, deliveries, logs, projects, stageLogs] = await Promise.all([");
const pjTail = "ORDER BY p.id DESC`, id),\r\n  ]);";
const pjTail2 = "ORDER BY p.id DESC`, id),\n  ]);";
const stageQuery = (t) => t.replace(/  \]\);\s*$/, "    (await stageLogReady(env)) ? all(env, \"SELECT * FROM customer_stage_logs WHERE customer_id=? ORDER BY id\", id) : [],\n  ]);");
if (s.includes(pjTail)) s = s.replace(pjTail, stageQuery(pjTail));
else if (s.includes(pjTail2)) s = s.replace(pjTail2, stageQuery(pjTail2));
else log("MISSING loadCustomer promise tail");
must(s.includes("projects: projectsOut };"), "loadCustomer return");
s = s.replace("projects: projectsOut };", "projects: projectsOut, stage_logs: stageLogs };");

// ---- /owners ----
const ownersAnchor = '  /* 客户列表 */\r\n  if (p === "/customers" && m === "GET") {';
const ownersAnchor2 = '  /* 客户列表 */\n  if (p === "/customers" && m === "GET") {';
const ownersCode = `  /* 负责人列表（在职员工，排除系统 admin），供客户页按负责人筛选、统计个人转化下拉 */
  if (p === "/owners" && m === "GET") {
    const rows = await all(env, \`SELECT u.id,u.name FROM users u
      LEFT JOIN employees e ON e.user_id=u.id
      WHERE COALESCE(e.status,'active')='active' AND u.active=1 AND u.username<>'admin' AND u.deleted_at IS NULL
      ORDER BY u.id\`);
    return json({ rows });
  }

`;
if (s.includes(ownersAnchor)) s = s.replace(ownersAnchor, ownersCode.replace(/\n/g, "\r\n") + ownersAnchor);
else if (s.includes(ownersAnchor2)) s = s.replace(ownersAnchor2, ownersCode + ownersAnchor2);
else log("MISSING owners anchor");
must(s.includes('"/owners"'), "owners route");

// ---- 新建客户 / 导入 / 改阶段 写阶段日志 ----
const createLine = '    await audit(env, me, "customer", id, "create", "", stage, "");';
must(s.includes(createLine), "create audit");
s = s.replace(createLine, '    await openStageLog(env, id, stage, me);\n' + createLine);
const importLine = "        if (pn) seen.add(pn);";
must(s.includes(importLine), "import anchor");
s = s.replace(importLine, '        await openStageLog(env, id, stage, me);\n' + importLine);
const stageAudit = '      await audit(env, me, "customer", id, "stage", c.stage, b.stage, b.reason || "");';
must(s.includes(stageAudit), "stage audit");
s = s.replace(stageAudit, stageAudit + "\n      await logStageChange(env, id, b.stage, me);");

// ---- 彻底删除客户时连带阶段日志 ----
const purge = 'for (const t of ["quotes", "payments", "followups", "deliveries"]) await run(env, `DELETE FROM ${t} WHERE customer_id=?`, id);';
must(s.includes(purge), "purge tables");
s = s.replace(purge,
  'const stageLogOn = (await one(env, "SELECT COUNT(*) n FROM sqlite_master WHERE type=\'table\' AND name=\'customer_stage_logs\'"))?.n > 0;\n    for (const t of ["quotes", "payments", "followups", "deliveries", ...(stageLogOn ? ["customer_stage_logs"] : [])]) await run(env, `DELETE FROM ${t} WHERE customer_id=?`, id);');

// ---- 池子流转：签约后客户不自动收回（交付流程中） ----
const poolStages = 'const stages = (await get("pool_stages", "新增客户,意向客户,方案报价,定金客户,方案深化")).split(",");';
must(s.includes(poolStages), "pool stages config");
s = s.replace(poolStages, poolStages + `
  const winIdx = STAGES.indexOf("成交客户");
  const postWins = STAGES.slice(winIdx);
  const stageLogOn = await stageLogReady(env);
  const postCut = stageLogOn ? \` AND c.id NOT IN (SELECT customer_id FROM customer_stage_logs WHERE stage IN (\${postWins.map(() => "?").join(",")}))\` : "";
  const notPostWins = \` AND c.stage NOT IN (\${postWins.map(() => "?").join(",")})\`;`);
const toPoolQ = 'WHERE c.pool=\'正常\' AND c.stage IN (${stages.map(() => "?").join(",")})';
must(s.includes(toPoolQ), "toPool sql");
s = s.replace("       AND c.deleted_at IS NULL\r\n       AND COALESCE(c.last_follow_at,c.created_at) <= ?`, ...stages, warnCut);",
  "       AND c.deleted_at IS NULL${notPostWins}${postCut}\r\n       AND COALESCE(c.last_follow_at,c.created_at) <= ?`, ...stages, ...postWins, ...postWins, warnCut);");
s = s.replace("       AND c.deleted_at IS NULL\n       AND COALESCE(c.last_follow_at,c.created_at) <= ?`, ...stages, warnCut);",
  "       AND c.deleted_at IS NULL${notPostWins}${postCut}\n       AND COALESCE(c.last_follow_at,c.created_at) <= ?`, ...stages, ...postWins, ...postWins, warnCut);");
must(s.includes("...postWins, ...postWins, warnCut"), "toPool filters");
const toPool2 = '    "SELECT id FROM customers WHERE pool=\'待跟进\' AND deleted_at IS NULL AND COALESCE(last_follow_at,created_at) <= ?", warnCut);';
must(s.includes(toPool2), "toPool2 query");
s = s.replace(toPool2, '    `SELECT c.id FROM customers c WHERE c.pool=\'待跟进\' AND c.deleted_at IS NULL${notPostWins}${postCut} AND COALESCE(c.last_follow_at,c.created_at) <= ?`,\r\n    ...postWins, ...postWins, warnCut);');

fs.writeFileSync(F, s, "utf8");
log("patched:", done.filter(x => !x.startsWith("MISS")).join(", "));
const miss = done.filter(x => x.startsWith("MISS"));
log(miss.length ? "MISSING: " + miss.join(", ") : "all anchors ok");
