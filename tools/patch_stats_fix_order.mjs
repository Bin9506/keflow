import fs from "node:fs";
const F = "src/index.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);
let fixed = 0;
const fix = (from, to, label) => { if (s.includes(from)) { s = s.split(from).join(to); fixed++; log("fixed:", label); } else log("NOT FOUND:", label); };

fix('const prevAmt = R("yoy")[0] || { deal: 0, n: 0, win: 0 };', 'const prevAmt = R("prev")[0] || { deal: 0, n: 0, win: 0 };', "prevAmt");
fix('const yoyAmt = R("funnelByOwner")[0] || { deal: 0, n: 0, win: 0 };', 'const yoyAmt = R("yoy")[0] || { deal: 0, n: 0, win: 0 };', "yoyAmt");
fix('trend: R("prev")', 'trend: R("trend")', "trend");
fs.writeFileSync(F, s, "utf8");
log("fixed count", fixed);
