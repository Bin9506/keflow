import fs from "node:fs";
const F = "public/app.js";
let s = fs.readFileSync(F, "utf8");
const fail = (m) => { console.log("FAIL", m); process.exit(1); };

// go()：切页时清掉上一次的页面渲染定时器（防抖搜索等），并把渲染推迟到下一帧，
// 保证上一次点击/渲染（含异步回来还没画的页面）先在它那一帧落盘，新页面随后覆盖。
const oldGo = "function go(t){ S.tab=t; buildNav(); render(); window.scrollTo(0,0); }";
if (!s.includes(oldGo)) fail("go()");
s = s.replace(oldGo, `function go(t){
  if (S.tab === t) { buildNav(); return; }
  S.tab = t;
  if (window.__ft) { clearTimeout(window.__ft); window.__ft = null; }
  if (window.__renRaf) cancelAnimationFrame(window.__renRaf);
  buildNav();
  window.__renRaf = requestAnimationFrame(() => { window.__renRaf = null; render(); });
  window.scrollTo(0, 0);
}`);

fs.writeFileSync(F, s, "utf8");
console.log("go() defers render to next frame and clears pending ft");
