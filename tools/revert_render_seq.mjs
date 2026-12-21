import fs from "node:fs";
const F = "public/app.js";
let s = fs.readFileSync(F, "utf8");
const fail = (m) => { console.log("FAIL", m); process.exit(1); };

// 删除已失效的实例：页面切走后不得覆盖新页面
s = s.replace("  if (mySeq !== S.renderSeq || S.tab !== 'home') return;\n", "");
s = s.replace("  if (mySeq !== S.renderSeq || S.tab !== 'warn') return;\n", "");
s = s.replace("function go(t){ S.tab=t; S.renderSeq=(S.renderSeq||0)+1; buildNav(); render(); window.scrollTo(0,0); }",
  "function go(t){ S.tab=t; buildNav(); render(); window.scrollTo(0,0); }");
s = s.replace("  const mySeq = S.renderSeq;\n  v.innerHTML='<p class=\"hint\">加载中…</p>';", "  v.innerHTML='<p class=\"hint\">加载中…</p>';");
s = s.replace("async function viewWarn(v){\n  const mySeq = S.renderSeq;\n", "async function viewWarn(v){\n");
s = s.replace("async function viewHome(v){\n  const mySeq = S.renderSeq;\n  let d = S.dash;", "async function viewHome(v){\n  let d = S.dash;");
s = s.replace("  const wbSeq = S.renderSeq;\n  renderWorkbench().then(html=>{ if(html && S.tab==='home' && wbSeq===S.renderSeq){", "  renderWorkbench().then(html=>{ if(html && S.tab==='home'){");
if (s.includes("renderSeq")) fail("renderSeq leftovers: " + (s.match(/renderSeq/g) || []).length);
fs.writeFileSync(F, s, "utf8");
console.log("render seq experiment reverted");
