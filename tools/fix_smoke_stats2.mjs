import fs from "node:fs";
const p = "scripts/smoke_stats.mjs";
let s = fs.readFileSync(p, "utf8");
const from = 'srv.kill(); await new Promise((r) => srv.once("exit", r));';
const to = 'srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));';
if (s.includes(from)) { s = s.replace(from, to); fs.writeFileSync(p, s, "utf8"); console.log("patched"); }
else console.log("anchor not found");
