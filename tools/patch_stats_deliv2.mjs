import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);

const start = s.indexOf('const dlvByOwner = {}; R("deliveries")');
const endMark = "    // 每人自己的合同额 / 已收 / 待收";
const end = s.indexOf(endMark, start);
if (start < 0 || end < 0) { log("FAIL anchors", start, end); process.exit(1); }

const block = `const dlvByOwner = {};
    // 员工进场次数：新流程的进场都记在交付项目节点上（kind='install'）；旧 deliveries 表仅作兼容
    for (const r of await all(env, \`SELECT p.owner_id, COUNT(*) n FROM project_nodes n JOIN projects p ON p.id=n.project_id
      WHERE n.kind='install' GROUP BY p.owner_id\`)) {
      const k = r.owner_id == null ? "null" : String(r.owner_id);
      dlvByOwner[k] = (dlvByOwner[k] || 0) + (r.n || 0);
    }
`;
s = s.slice(0, start) + block + s.slice(end);
fs.writeFileSync(F, s, "utf8");
log("deliv mapping now: project install nodes only");
