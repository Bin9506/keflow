import fs from "node:fs";

// —— 4.6 待办页/工作台互相覆盖：给每个异步页面函数加"渲染戳"，回来时已切页就丢弃 ——
const F = "public/app.js";
let s = fs.readFileSync(F, "utf8");
const fail = (m) => { console.log("FAIL", m); process.exit(1); };
let applied = [];

function guard(fnHeader, writeLine, tag) {
  if (!s.includes(fnHeader)) return fail("header " + tag);
  if (!s.includes(writeLine)) return fail("write " + tag);
  const at = s.indexOf(fnHeader);
  // 在函数体开头插入取号
  s = s.slice(0, at) + fnHeader + "\n  const __stamp = window.__run;" + s.slice(at + fnHeader.length);
  // 在落盘前校验
  const w = s.indexOf(writeLine);
  s = s.slice(0, w) + "  if (__stamp !== window.__run) return;\n" + s.slice(w);
  applied.push(tag);
}

guard("async function viewHome(v){", "  v.innerHTML=h;\n}", "viewHome");
guard("async function viewWarn(v){\n  v.innerHTML='<p class=\"hint\">加载中…</p>';", "  v.innerHTML = h;\n}", "viewWarn");

// 工作台模板异步注入
const rw = "  renderWorkbench().then(html=>{ if(html && S.tab==='home'){";
if (s.includes(rw)) {
  s = s.replace(rw, "  const __wb = window.__run;\n  renderWorkbench().then(html=>{ if(html && S.tab==='home' && __wb===window.__run){");
  applied.push("workbench");
}

fs.writeFileSync(F, s, "utf8");
console.log("guarded:", applied.join(","));
