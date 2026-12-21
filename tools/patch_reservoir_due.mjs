import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);

const anchor = '  if (p === "/reservoir" && m === "GET") {\n    const qs = url.searchParams;';
if (!s.includes(anchor)) { log("MISS reservoir GET anchor"); process.exit(1); }

const block = `  if (p === "/reservoir" && m === "GET") {
    const qs = url.searchParams;
    // 已签约进入交付流程的客户不参与「未跟进自动收回」，快到期列表也不提示（与池子流转口径一致）
    const winIdx0 = STAGES.indexOf("成交客户");
    const postWins0 = STAGES.slice(winIdx0);
    const hasStageLog = (await one(env, "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='customer_stage_logs'"))?.n > 0;
    const postCut0 = hasStageLog ? \` AND c.id NOT IN (SELECT customer_id FROM customer_stage_logs WHERE stage IN (\${postWins0.map(() => "?").join(",")}))\` : "";
    const notPostWins0 = \` AND c.stage NOT IN (\${postWins0.map(() => "?").join(",")})\`;
`;
s = s.replace(anchor, block);

const dueWhere = "      WHERE c.pool='正常' AND c.deleted_at IS NULL AND c.stage IN (${pStages.map(() => \"?\").join(\",\")})\n        AND COALESCE(c.last_follow_at,c.created_at) <= ?\n      ORDER BY idle_days DESC`, nowCN().slice(0, 19), ...pStages, dueCut + \"T00:00:00+08:00\");";
if (!s.includes(dueWhere)) { log("MISS due sql"); process.exit(1); }
s = s.replace(dueWhere,
  "      WHERE c.pool='正常' AND c.deleted_at IS NULL AND c.stage IN (${pStages.map(() => \"?\").join(\",\")})${notPostWins0}${postCut0}\n        AND COALESCE(c.last_follow_at,c.created_at) <= ?\n      ORDER BY idle_days DESC`, nowCN().slice(0, 19), ...pStages, ...postWins0, ...postWins0, dueCut + \"T00:00:00+08:00\");");

fs.writeFileSync(F, s, "utf8");
log("reservoir due list excludes post-win customers");
