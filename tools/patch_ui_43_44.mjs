import fs from "node:fs";

// —— 4.3 页面宽度：数据页铺满剩余宽度，不再统一锁死 1160px ——
const H = "public/index.html";
let h = fs.readFileSync(H, "utf8");
const oldMain = "main{flex:1;width:100%;max-width:1160px;margin:0 auto;padding:24px 28px 44px}";
if (!h.includes(oldMain)) { console.log("MISS main rule"); process.exit(1); }
h = h.replace(oldMain,
  "main{flex:1;width:100%;max-width:100%;box-sizing:border-box;margin:0 auto;padding:24px 28px 44px}\n" +
  "/* 宽屏：工作台/客户/订单/统计/财务等数据页随窗口铺满；表单类页面靠栅格自身限宽，不再全局锁 1160px */\n" +
  "@media (min-width:1440px){main{padding-left:clamp(24px,2vw,40px);padding-right:clamp(24px,2vw,40px)}}");

// —— 4.4 CSS 类名冲突：统计「关键四步」与订单流程步骤共用 .steps/.st ——
// 统计页改为 .stats-steps，订单流程保持 .steps
const c = "public/app.js";
let a = fs.readFileSync(c, "utf8");
const oldSteps = '<div class="steps">\n      ${[[\'录入\', c.n';
if (!a.includes(oldSteps)) { console.log("MISS stats steps block"); process.exit(1); }
a = a.replace(oldSteps, '<div class="steps stats-steps">\n      ${[[\'录入\', c.n');
fs.writeFileSync(c, a, "utf8");

// 统计四步的样式独立命名，读起来就是"统计步骤"，不影响订单流程
const oldCss1 = ".steps{display:flex;align-items:flex-start;gap:0;margin:6px 0 2px}";
if (!h.includes(oldCss1)) { console.log("MISS css block 1"); process.exit(1); }
const cssStart = h.indexOf(oldCss1);
const cssEndMark = "\n";
// 361-367 行整块（统计四步）：复制一份改名为 .stats-steps，然后删除原 .steps 块中只给统计用的尺寸覆盖
const blockOld = h.slice(cssStart, h.indexOf("\n", h.indexOf(".steps .st .nlab b{display:block", cssStart)) + 1);
const blockNew = blockOld.replace(/\.steps/g, ".stats-steps");
h = h.replace(blockOld, blockNew);

// 窄屏里给统计四步的尺寸微调也改名
h = h.split(".steps .st .nlab{font-size:10.5px}").join(".stats-steps .st .nlab{font-size:10.5px}");
h = h.split(".steps .st .nlab b{font-size:12px}").join(".stats-steps .st .nlab b{font-size:12px}");
h = h.split(".steps .st .dot{width:26px;height:26px;font-size:11px}").join(".stats-steps .st .dot{width:26px;height:26px;font-size:11px}");

fs.writeFileSync(H, h, "utf8");
console.log("4.3 width + 4.4 stats-steps done");
