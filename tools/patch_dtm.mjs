import fs from "node:fs";
const p = "public/index.html";
const s = fs.readFileSync(p, "utf8");
const line = "const dt = t => (t||'').replace('T',' ').slice(0,10);";
if (!s.includes(line)) { console.log("FAIL dt line"); process.exit(1); }
if (s.includes("const dtm =")) { console.log("already has dtm"); process.exit(0); }
fs.writeFileSync(p, s.replace(line, line + "\nconst dtm = t => (t||'').replace('T',' ').slice(0,16);"), "utf8");
console.log("dtm added");
