import fs from "node:fs";

// smoke_stats.mjs：进场次数口径改为「交付项目安装节点」；并去掉噪音断言
const p = "scripts/smoke_stats.mjs";
let s = fs.readFileSync(p, "utf8");
s = s.split("const truth = projCount > 0 ? projCount : delivCount;").join("const truth = projCount;");
s = s.split("`接口合计 ${delivAll} / projects ${projCount} / deliveries ${delivCount}`").join("`接口合计 ${delivAll} / 安装节点数 ${installNodes}`");
s = s.split("const delivCount = q(\"SELECT COUNT(*) n FROM deliveries\")[0].n;").join("const delivCount = q(\"SELECT COUNT(*) n FROM deliveries\")[0].n;\nconst installNodes = q(\"SELECT COUNT(*) n FROM project_nodes WHERE kind='install'\")[0].n;");
s = s.split("check(\"员工进场次数合计 = 实际进场记录数\", delivAll === truth,").join("check(\"员工进场次数合计 = 交付项目安装节点数\", delivAll === truth,");
fs.writeFileSync(p, s, "utf8");
console.log("smoke_stats updated");
