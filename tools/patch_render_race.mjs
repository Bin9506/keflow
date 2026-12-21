import fs from "node:fs";
const F = "public/app.js";
let s = fs.readFileSync(F, "utf8");
const log = (...a) => console.log(...a);
const fail = (m) => { log("FAIL", m); process.exit(1); };

// 1) 全局渲染戳：每次切页/渲染都 +1，异步返回的旧页面不得覆盖新页面
if (!s.includes("S.renderSeq")) {
  s = s.replace("function go(t){ S.tab=t; buildNav(); render(); window.scrollTo(0,0); }",
    "function go(t){ S.tab=t; S.renderSeq=(S.renderSeq||0)+1; buildNav(); render(); window.scrollTo(0,0); }");
  if (!s.includes("S.renderSeq=(S.renderSeq||0)+1")) fail("go()");
}

// 2) viewHome：先等数据、再落盘；落盘前确认用户仍停在工作台，否则丢弃
const homeStart = "async function viewHome(v){\n  let d = S.dash;";
if (!s.includes(homeStart)) fail("viewHome start");
s = s.replace(homeStart, "async function viewHome(v){\n  const mySeq = S.renderSeq;\n  let d = S.dash;");
const homeEnd = "  v.innerHTML=h;\n}";
if (!s.includes(homeEnd)) fail("viewHome end");
s = s.replace(homeEnd, "  if (mySeq !== S.renderSeq || S.tab !== 'home') return;\n  v.innerHTML=h;\n}");

// 3) 工作台里的异步子块（工作台模板）同样加戳
const rw = "  renderWorkbench().then(html=>{ if(html && S.tab==='home'){";
if (s.includes(rw)) s = s.replace(rw, "  const wbSeq = S.renderSeq;\n  renderWorkbench().then(html=>{ if(html && S.tab==='home' && wbSeq===S.renderSeq){");

// 4) viewWarn：先渲染"加载中"，回来后确认仍是待办页再落盘
const warnStart = "async function viewWarn(v){\n  v.innerHTML='<p class=\"hint\">加载中…</p>';";
if (!s.includes(warnStart)) fail("viewWarn start");
s = s.replace(warnStart, "async function viewWarn(v){\n  const mySeq = S.renderSeq;\n  v.innerHTML='<p class=\"hint\">加载中…</p>';");
const warnEnd = "  v.innerHTML = h;\n}";
if (!s.includes(warnEnd)) fail("viewWarn end");
s = s.replace(warnEnd, "  if (mySeq !== S.renderSeq || S.tab !== 'warn') return;\n  v.innerHTML = h;\n}");

fs.writeFileSync(F, s, "utf8");
log("render race guard added: go(), viewHome, viewWarn, workbench");
