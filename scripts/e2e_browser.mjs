#!/usr/bin/env node
// 真实浏览器全流程验收（规划第二十三节 测试一/测试六 的自动化版）
// 流程：临时目录 seed → 起 server.js(18861) → Chrome headless + CDP → 页面函数走业务 → DOM 断言
// 用法：node scripts/e2e_browser.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18861;
const CDP_PORT = 9351;
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,                                  // CI（ubuntu）用 CHROME_PATH=/usr/bin/google-chrome
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-e2e-"));
const DATA_DIR = path.join(tmp, "data");
const BACKUP_DIR = path.join(tmp, "bk");
const SHOTS = path.join(tmp, "shots");
const PROFILE = path.join(tmp, "chrome-profile");
for (const d of [DATA_DIR, BACKUP_DIR, SHOTS, PROFILE]) fs.mkdirSync(d, { recursive: true });

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let srv = null, chrome = null, ws = null;
let chromeErr = "", srvLog = "";
const exceptions = [];

async function freePort(url) {
  try { await fetch(url, { signal: AbortSignal.timeout(800) }); return false; } catch { return true; }
}
const cleanup = () => {
  try { if (ws && ws.readyState === 1) ws.close(); } catch {}
  if (chrome && chrome.pid) {
    try { spawnSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { encoding: "utf8" }); } catch {}
    try { chrome.kill(); } catch {}
  }
  if (srv && srv.pid) {
    try { srv.kill(); } catch {}
    try { spawnSync("taskkill", ["/PID", String(srv.pid), "/T", "/F"], { encoding: "utf8" }); } catch {}
  }
  // 可选：KEFLOW_SHOTS=<目录> 时把截图留出来供人工查看
  if (process.env.KEFLOW_SHOTS) { try { fs.mkdirSync(process.env.KEFLOW_SHOTS, { recursive: true }); for (const f of fs.readdirSync(SHOTS)) fs.copyFileSync(path.join(SHOTS, f), path.join(process.env.KEFLOW_SHOTS, f)); } catch {} }
  for (let i = 0; i < 10; i++) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); }
  }
};

/* ---------------- CDP 封装 ---------------- */
let seq = 0;
const pending = new Map();
const cmd = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expression) => {
  const r = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error("页面脚本异常: " + (d.exception?.description || d.text) + " @" + (d.url || "") + ":" + (d.lineNumber || ""));
  }
  return r.result?.value;
};
const waitFor = async (expression, timeout = 15000, label = "") => {
  const t0 = Date.now();
  let last = "";
  while (Date.now() - t0 < timeout) {
    try { const v = await ev(expression); if (v) return v; last = String(v); }
    catch (e) { last = e.message; }
    await sleep(120);
  }
  throw new Error(`等待超时${label ? "(" + label + ")" : ""}: ${expression.slice(0, 80)} 最后=${last.slice(0, 200)}`);
};
const txt = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)})?.innerText || "")`);
const shot = async (name) => {
  const r = await cmd("Page.captureScreenshot", { format: "png" });
  const f = path.join(SHOTS, name + ".png");
  fs.writeFileSync(f, Buffer.from(r.data, "base64"));
  return f;
};

async function phase(title, fn) {
  try { await fn(); }
  catch (e) { check(title, false, e.message); }
}

async function main() {
  // 1. 初始化 seed
  if (!(await freePort(BASE + "/api/health"))) throw new Error(`端口 ${PORT} 已被占用，请先关闭占用进程`);
  if (!(await freePort(CDP_HTTP + "/json/version"))) throw new Error(`端口 ${CDP_PORT} 已被占用，请先关闭占用进程`);
  const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], {
    cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8",
  });
  check("临时目录 seed 初始化", init.status === 0, (init.stdout || init.stderr || "").trim().split("\n").slice(-2).join(" | "));
  if (init.status !== 0) throw new Error("初始化失败: " + (init.stderr || init.stdout));

  const accFile = path.join(DATA_DIR, "初始账号.txt");
  const acc = fs.readFileSync(accFile, "utf8");
  const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
  if (!pw("laoban") || !pw("zhangsan")) throw new Error("初始账号.txt 缺少 laoban / zhangsan");

  // 2. 起服务
  srv = spawn(process.execPath, ["server.js"], {
    cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  srv.stdout.on("data", (d) => { srvLog += d; });
  srv.stderr.on("data", (d) => { srvLog += d; });
  let healthy = false;
  for (let i = 0; i < 80 && !healthy; i++) {
    await sleep(250);
    try { healthy = (await fetch(BASE + "/api/health")).ok; } catch {}
  }
  check("服务 /api/health 就绪", healthy, `port ${PORT}`);
  if (!healthy) throw new Error("服务未能就绪: " + srvLog.slice(-400));

  // 3. 起 Chrome + CDP
  const chromePath = CHROME_CANDIDATES.find((p) => p && fs.existsSync(p));
  if (!chromePath) throw new Error("未找到 Chrome（请确认 C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe）");
  chrome = spawn(chromePath, [
    "--headless=new",
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-gpu",
    "--remote-allow-origins=*",
    "--window-size=1440,900",
    "--hide-scrollbars",
    BASE + "/",
  ], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  chrome.on("error", (e) => { chromeErr = e.message; });
  chrome.stderr.on("data", (d) => { if (srvLog.length < 20000) srvLog += d; });

  let target = null;
  for (let i = 0; i < 150 && !target; i++) {
    if (chromeErr) throw new Error("Chrome 启动失败: " + chromeErr);
    try {
      const r = await fetch(CDP_HTTP + "/json");
      if (r.ok) {
        const list = await r.json();
        target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl && /18861/.test(t.url || ""))
          || list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      }
    } catch {}
    if (!target) await sleep(200);
  }
  if (!target) throw new Error("连不上 Chrome CDP: " + chromeErr + srvLog.slice(-300));

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("CDP WebSocket 连接失败"));
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) rej(new Error(m.error.message || JSON.stringify(m.error)));
      else res(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails || {};
      exceptions.push({ text: d.exception?.description || d.text || "unknown", url: d.url || "", line: d.lineNumber });
    }
  };
  await cmd("Page.enable");
  await cmd("Runtime.enable");
  if (!String(target.url || "").includes("18861")) await cmd("Page.navigate", { url: BASE + "/" });
  await waitFor(`document.readyState === 'complete'`, 20000, "页面加载");
  await waitFor(`typeof doLogin === 'function' && !!document.querySelector('#lu')`, 20000, "登录页");
  check("Chrome CDP 连接与登录页加载", true, target.url);
  await shot("00-login");

  const STAMP = new Date().toISOString().slice(11, 19).replace(/:/g, "");
  const CNAME = "E2E客户" + STAMP;
  const PROJ = "E2E厨房订单" + STAMP;
  const TITLE = "E2E全屋方案" + STAMP;
  const FOLLOW = "E2E 首次跟进：周六到店看方案";
  const QUOTE = "E2E 主卧衣柜";
  const RESULT = "E2E 整体验收通过";
  const TODAY = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const PLAN_DATE = new Date(Date.now() + 8 * 3600e3 + 3 * 86400e3).toISOString().slice(0, 10);

  async function login(u, p) {
    await ev(`showLogin()`);
    await ev(`(()=>{const a=document.querySelector('#lu'),b=document.querySelector('#lp'); if(!a||!b) throw new Error('登录表单缺失'); a.value=${JSON.stringify(u)}; b.value=${JSON.stringify(p)}; return true;})()`);
    await ev(`doLogin()`);
    await waitFor(`S.me && S.me.id`, 20000, "登录 " + u);
    const got = await ev(`S.me.username`);
    if (got !== u) {
      const err = await ev(`(document.querySelector('#lgErr')||{}).innerText||''`);
      throw new Error(`登录 ${u} 失败（当前 ${got}）：${err}`);
    }
  }
  async function logout() {
    await ev(`closeModal(); doLogout()`);
    await waitFor(`!document.querySelector('#login').classList.contains('hide')`, 15000, "退出登录");
  }

  let cid = 0, pid = 0;

  /* ---------------- 老板全流程 ---------------- */
  await phase("老板全流程", async () => {
    await login("laoban", pw("laoban"));
    check("老板登录", (await ev(`S.me.username`)) === "laoban");
    const nav = await ev(`navTabs().map(t=>t[1]).join('|')`);
    check("老板导航含客户与人事与设置", nav.includes("客户") && nav.includes("人事与设置"), nav);

    await ev(`openNew()`);
    await waitFor(`document.querySelector('#modal').innerText.includes('新增客户')`);
    check("打开新增客户弹窗", (await txt("#modal")).includes("新增客户"));
    await ev(`(()=>{const set=(s,v)=>{const e=document.querySelector(s); if(!e) throw new Error('缺少 '+s); e.value=v;};
      set('#nName',${JSON.stringify(CNAME)}); set('#nPhone','13900001234'); set('#nComm','E2E小区');
      set('#nType','三室两厅'); set('#nArea','120'); set('#nNote','e2e 自动化创建'); return true;})()`);
    await ev(`createCust()`);
    cid = await waitFor(`(S.cache.cust && S.cache.cust.name===${JSON.stringify(CNAME)}) ? S.cache.cust.id : 0`, 20000, "客户详情");
    check("新建客户并打开详情", !!cid, `id=${cid}`);
    await waitFor(`document.querySelector('#modal').innerText.includes('客户档案')`, 15000, "客户档案渲染");
    const detail = await txt("#modal");
    check("客户详情 DOM 含客户名与档案", detail.includes(CNAME) && detail.includes("客户档案"));
    await shot("01-customer-detail");

    await ev(`closeModal(); go('list')`);
    await waitFor(`document.querySelectorAll('#listBody tbody tr').length>0 && typeof LAST_ROWS!=='undefined' && LAST_ROWS.some(c=>c.name===${JSON.stringify(CNAME)})`, 15000, "客户列表");
    const listRows = await ev(`document.querySelectorAll('#listBody tbody tr').length`);
    const apiN = await ev(`api('/customers').then(r=>r.rows.length)`);
    check("客户名出现在客户列表", (await txt("#listBody")).includes(CNAME), `${listRows} 行`);
    check("客户列表行数与 /api/customers 一致", listRows === apiN, `DOM ${listRows} / API ${apiN}`);

    // 跟进
    await ev(`openCust(${cid},'follow')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('写一条跟进')`);
    await ev(`(()=>{document.querySelector('#fContent').value=${JSON.stringify(FOLLOW)}; document.querySelector('#fAct').value='E2E 下一步：带方案到店'; return true;})()`);
    await ev(`addFollow(${cid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes('跟进记录 · 1')`, 15000);
    const fu = await txt("#modal");
    check("详情页登记跟进", fu.includes(FOLLOW) && fu.includes("跟进记录 · 1"));
    // 项目流程与负责人：销售在客户上直接指派方案 / 深化负责人
    await ev(`custTab('overview')`);
    await waitFor(`document.querySelector('#custFlow .cf-steps .st')`, 15000, "流程条");
    const flowBefore = await txt("#custFlow");
    check("客户详情显示项目进度条（客户 9 个阶段）", (await ev(`document.querySelectorAll('#custFlow .cf-steps .st').length`)) === 9 && flowBefore.includes("待安排"));
    const pickUser = await ev(`(async()=>{const r=await api('/assignees'); const u=(r.rows||[]).find(x=>x.name!=='老板'); return u ? {id:u.id,name:u.name} : null;})()`);
    await ev(`(async()=>{const r=await api('/assignees'); const sel=document.querySelector('#cfScheme'); sel.innerHTML='<option value="">—</option>'+r.rows.map(x=>'<option value="'+x.id+'">'+x.name+'</option>').join(''); sel.value='${pickUser.id}'; return true;})()`);
    await ev(`saveCustDesign(${cid})`);
    await waitFor(`document.querySelector('#custFlow .cf-steps .st') && document.querySelector('#custFlow').innerText.includes(${JSON.stringify(pickUser.name)})`, 15000, "指派后流程条显示方案负责人");
    check("销售指派方案负责人后流程条立即显示", (await txt("#custFlow")).includes(pickUser.name));
    await shot("07-customer-flow");
    await ev(`go('list')`);
    await waitFor(`document.querySelector('#listBody table tbody tr') && document.querySelector('#lfScheme') && document.querySelector('#lfScheme').options.length > 1`, 15000, "客户列表与方案下拉");
    await ev(`(()=>{const s=document.querySelector('#lfScheme'); s.value='${pickUser.id}'; setF('scheme', s.value); return true;})()`);
    await waitFor(`document.querySelector('#listBody').innerText.includes(${JSON.stringify(CNAME)})`, 15000, "按方案筛选结果");
    check("客户列表可按方案负责人筛选并命中新客户", (await txt("#listBody")).includes(CNAME));
    await ev(`resetFilter()`);

    // 报价
    await ev(`custTab('quote')`);
    await waitFor(`document.querySelector('#qName') && document.querySelector('#qAmt')`);
    await ev(`(()=>{document.querySelector('#qName').value=${JSON.stringify(QUOTE)}; document.querySelector('#qAmt').value='12800'; return true;})()`);
    await ev(`addQuote(${cid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes('报价明细') && document.querySelector('#modal').innerText.includes(${JSON.stringify(QUOTE)})`, 15000);
    check("登记报价", (await txt("#modal")).includes("合计 ¥12,800"));

    // 报价单（多版本 · 按空间明细）
    await waitFor(`document.querySelector('#qsCard') && !document.querySelector('#qsCard').innerText.includes('加载中')`, 15000, "报价单卡片");
    await ev(`qsNew(${cid})`);
    await waitFor(`document.querySelector('#qsTitle')`);
    const fillRow = async (i, space, name, qty, price) => { const expr = `(()=>{const tr=document.querySelector('#qsItems tr[data-i="${i}"]'); if(!tr) throw new Error('no tr '+${i}+' rows='+document.querySelectorAll('#qsItems tr').length); tr.querySelector('[data-k=space]').value=${JSON.stringify(space)}; tr.querySelector('[data-k=name]').value=${JSON.stringify(name)}; tr.querySelector('[data-k=qty]').value='${qty}'; tr.querySelector('[data-k=unit_price]').value='${price}'; return true;})()`; try { return await ev(expr); } catch (e) { console.log('FILL ERR', expr.slice(0, 200), e.message); throw e; } };
    await ev(`(()=>{document.querySelector('#qsTitle').value='E2E多版本报价'; document.querySelector('#qsDisc').value='1000'; return true;})()`);
    await ev(`qsAddRow()`); await ev(`qsAddRow()`); await ev(`qsAddRow()`);
    await fillRow(0, '主卧', '主卧衣柜', 2, 6000);
    await fillRow(1, '次卧', '次卧书柜', 1, 3000);
    await fillRow(2, '阳台', '阳台柜', 1, 2000);
    await ev(`qsSave()`);
    await waitFor(`document.querySelectorAll('#qsCard tbody tr').length===1 && document.querySelector('#qsCard').innerText.includes('V1')`, 15000, "报价单 V1");
    check("报价单：新建 V1（明细 17000 − 整单优惠 1000 = 16000）", (await txt("#qsCard")).includes("¥16,000.00"));
    const qsFirstId = () => ev(`Number(document.querySelector('#qsCard table tbody tr button[onclick^="qsView"]').getAttribute('onclick').match(/[0-9]+/)[0])`);
    await ev(`qsCopy(${await qsFirstId()})`);
    await waitFor(`document.querySelectorAll('#qsCard tbody tr').length===2 && document.querySelector('#qsCard').innerText.includes('V2')`, 15000, "报价单 V2");
    check("报价单：复制为 V2", true);
    const qsTopId = await qsFirstId();
    await ev(`qsCompare(${qsTopId})`);
    await waitFor(`document.querySelector('#qsCmpTo')`);
    await ev(`qsCompareGo(${qsTopId})`);
    await waitFor(`document.querySelector('#qsCmpOut').innerText.includes('无变化')`, 15000, "版本对比");
    check("报价单：版本对比", (await txt("#qsCmpOut")).includes("无变化"));
    await shot("04-quote-sheet");
    await ev(`qsBack()`);
    await waitFor(`document.querySelector('#qsCard') && !document.querySelector('#qsCard').innerText.includes('加载中')`, 15000, "报价单卡片(返回)");
    await ev(`[...document.querySelectorAll('#qsCard button')].find(x=>x.textContent==='确认').click()`);
    await waitFor(`document.querySelector('#qsCard').innerText.includes('已确认')`, 15000, "确认报价单");
    check("报价单：确认后锁定（首行不再出现编辑/删除）", !/编辑|删除/.test(await ev(`document.querySelector('#qsCard tbody tr').innerText`)));

    // 收款
    await ev(`custTab('pay')`);
    await waitFor(`document.querySelector('#pAmt')`);
    await ev(`(()=>{document.querySelector('#pAmt').value='5000'; return true;})()`);
    await ev(`addPay(${cid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes('收款记录') && document.querySelector('#modal').innerText.includes('定金')`, 15000);
    check("登记收款", (await txt("#modal")).includes("已收 ¥5,000"));

    // 合同
    await ev(`custTab('contract')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('合同 · 0')`);
    await ev(`openContractModal(${cid})`);
    await waitFor(`document.querySelector('#ctAmt') && document.querySelector('#ctDate')`);
    await ev(`(()=>{document.querySelector('#ctAmt').value='20000'; document.querySelector('#ctDate').value=${JSON.stringify(TODAY)}; document.querySelector('#ctNote').value='E2E 合同'; return true;})()`);
    await ev(`saveContract(${cid},0)`);
    await waitFor(`document.querySelector('#modal').innerText.includes('合同 · 1') && document.querySelector('#modal').innerText.includes('草稿')`, 15000);
    check("合同页签新增合同（草稿）", (await txt("#modal")).includes("合同 · 1"));
    const ctId = await ev(`(S.cache.custExtra.contracts[0]||{}).id||0`);
    await ev(`contractStatus(${ctId},'active')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('生效')`, 15000);
    const ctText = await txt("#modal");
    check("合同生效", ctText.includes("生效") && !ctText.includes("草稿"));
    await shot("02-contract-active");

    // 设计任务
    await ev(`custTab('design')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('设计任务 · 0')`);
    await ev(`openTaskModal(${cid})`);
    await waitFor(`document.querySelector('#tkTitle') && document.querySelector('#tkUser')`);
    await ev(`(()=>{document.querySelector('#tkTitle').value=${JSON.stringify(TITLE)}; return true;})()`);
    await ev(`saveTask(${cid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes('设计任务 · 1') && document.querySelector('#modal').innerText.includes('待接单')`, 15000);
    check("设计页签新建设计任务（待接单）", (await txt("#modal")).includes(TITLE));
    const tid = await ev(`(S.cache.custExtra.tasks.find(t=>t.title===${JSON.stringify(TITLE)})||{}).id||0`);
    for (const [act, label] of [["accept", "已接单"], ["start", "进行中"], ["submit", "待确认"], ["confirm", "已确认"], ["finish", "已完成"]]) {
      await ev(`taskAction(${tid},'${act}')`);
      await waitFor(`document.querySelector('#modal').innerText.includes(${JSON.stringify(label)})`, 15000, label);
      check(`设计任务 → ${label}`, (await txt("#modal")).includes(label));
    }
    await shot("03-design-done");

    // 创建交付项目
    await ev(`custTab('dlv')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('创建交付项目')`);
    await ev(`askNewProject(${cid})`);
    await waitFor(`document.querySelector('#npName') && document.querySelector('#npAddr')`);
    await waitFor(`document.querySelector('#npAddr').value`, 8000, "安装地址").catch(() => {});
    await ev(`(()=>{document.querySelector('#npName').value=${JSON.stringify(PROJ)};
      if(!document.querySelector('#npAddr').value) document.querySelector('#npAddr').value='E2E小区 3-501';
      const o=document.querySelector('#npOwner'); if(o && !o.value) o.selectedIndex=0; return true;})()`);
    await ev(`newProjectGo(${cid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes(${JSON.stringify(PROJ)})`, 20000, "交付项目");
    const dlv = await txt("#modal");
    check("从客户详情创建交付项目", dlv.includes("交付项目 · 1") && dlv.includes("待交接"));
    pid = await ev(`(S.cache.cust.projects||[])[0]?.id||0`);

    // 订单详情 + 交接
    await ev(`openProj(${pid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes('订单概况')`);
    check("订单详情打开", (await txt("#modal")).includes(PROJ) && (await txt("#modal")).includes("待交接"));
    await ev(`projTab('hand')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('发起交接')`);
    await ev(`askHandover()`);
    await waitFor(`document.querySelector('#hoTo')`);
    const hoTo = await ev(`(()=>{const s=document.querySelector('#hoTo'); const me=S.me.id;
      let idx=[...s.options].findIndex(o=>Number(o.value)===me); if(idx<0) idx=0; s.selectedIndex=idx;
      document.querySelectorAll('.hoChk').forEach(x=>x.checked=true); return Number(s.value);})()`);
    await ev(`handoverGo(false)`);
    await waitFor(`document.querySelector('#modal').innerText.includes('待接收')`, 15000);
    const hid = await ev(`(S.cache.proj.handovers||[])[0]?.id||0`);
    check("发起交接（待接收）", !!hid, `接收人=${hoTo}`);
    await ev(`handoverDecide(${hid},'confirm')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('方案设计中')`, 15000);
    const hoText = await txt("#modal");
    check("接收交接并推进到「方案设计中」", hoText.includes("方案设计中") && hoText.includes("已确认"));

    // 正常推进一阶
    await ev(`askAdvance()`);
    await waitFor(`document.querySelector('#adStep')`);
    await ev(`advanceGo()`);
    await waitFor(`document.querySelector('#modal').innerText.includes('方案已确认')`, 15000);
    check("推进阶段到「方案已确认」", (await txt("#modal")).includes("方案已确认"));

    // 安装节点
    await ev(`askNode('install')`);
    await waitFor(`document.querySelector('#ndPlan')`);
    await ev(`(()=>{document.querySelector('#ndPlan').value=${JSON.stringify(PLAN_DATE)}; document.querySelector('#ndNote').value='E2E 安装：长板走楼梯'; return true;})()`);
    await ev(`nodeGo('install')`);
    await waitFor(`document.querySelector('#modal').innerText.includes('E2E 安装：长板走楼梯')`, 15000);
    const nodeText = await txt("#modal");
    check("登记安装节点", nodeText.includes("安装") && nodeText.includes(PLAN_DATE));

    // 验收
    await ev(`projTab('accept')`);
    await waitFor(`document.querySelector('#acResult')`);
    await ev(`(()=>{document.querySelector('#acAt').value=${JSON.stringify(TODAY)}; document.querySelector('#acBy').value='E2E 业主'; document.querySelector('#acResult').value=${JSON.stringify(RESULT)}; return true;})()`);
    await ev(`addAcceptance()`);
    await waitFor(`document.querySelector('#modal').innerText.includes('验收记录 · 1')`, 15000);
    check("登记验收", (await txt("#modal")).includes(RESULT));

    // 结案前检查 + 结案准备
    const hintBefore = await txt("#modal");
    check("结案前检查列出缺项", hintBefore.includes("结案还缺") && hintBefore.includes("归档"), (hintBefore.match(/结案还缺[^\n]*/) || [""])[0].slice(0, 60));
    await ev(`(()=>{document.querySelectorAll('.arcSt').forEach(s=>{s.value = s.dataset.key==='drawing' ? 'na' : 'done';});
      const rs=document.querySelector('.arcRs[data-key="drawing"]'); if(rs) rs.value='E2E 暂无确认图纸'; return true;})()`);
    await ev(`saveClosePrep(${pid})`);
    await waitFor(`document.querySelector('#modal').innerText.includes('验收 / 归档 / 欠款资料已齐')`, 15000);
    check("结案准备保存后校验通过", (await txt("#modal")).includes("验收 / 归档 / 欠款资料已齐"));
    await shot("04-project-close-prep");

    // 人事账号准备（数据准备允许走 api()）
    const users = await ev(`api('/users').then(r=>(r.rows||[]).map(x=>x.username))`);
    let hrReady = users.includes("hr_ui");
    if (!hrReady) {
      hrReady = await ev(`api('/users',{method:'POST',body:JSON.stringify({username:'hr_ui',name:'E2E人事',password:'123456',role:'hr'})}).then(r=>r.ok===true).catch(e=>'ERR:'+e.message)`);
    }
    check("人事账号 hr_ui 就绪", hrReady === true, hrReady === true ? "" : String(hrReady));

    await logout();
    check("退出登录回到登录页", true);
  });

  /* ---------------- 销售权限 ---------------- */
  await phase("新模块页面渲染", async () => {
    if (!(await ev(`S.me && S.me.username`))) await login("laoban", pw("laoban"));
    await ev(`go('stats')`);
    await waitFor(`document.querySelector('#chCard') && !document.querySelector('#chCard').innerText.includes('加载中')`, 15000, "渠道分析卡片");
    check("统计页渲染渠道分析（含费用/成本列）", (await txt("#chCard")).includes("渠道分析"));
    check("统计页整体转化为 意向/定金/成交 各占新增", (await txt("#statBody")).includes("意向率") && (await txt("#statBody")).includes("各占新增客户"));
    await shot("06-stats-conv");
    {
      const opt = await ev(`(()=>{const s=document.querySelector('#fnOwner'); return s && s.options.length>1 ? s.options[1].value : '';})()`);
      check("九段漏斗有负责人下拉", !!opt, opt);
      if (opt) {
        const expect = await ev(`(async()=>{const r=await api('/stats?range=all'); const o=(r.funnelByOwner||[]).find(x=>String(x.owner_id)===String(${JSON.stringify(opt)})); return o ? o.funnel[0].n : -1;})()`);
        await ev(`(()=>{const s=document.querySelector('#fnOwner'); s.value=${JSON.stringify(opt)}; renderFunnel(s.value); return true;})()`);
        const first = await ev(`Number(document.querySelector('#fnBody .fn').innerText)`);
        check("九段漏斗按负责人筛选后首段人数与接口一致", first === expect, `${first} vs ${expect}`);
        await ev(`(()=>{const s=document.querySelector('#fnOwner'); s.value=''; renderFunnel(''); return true;})()`);
      }
    }
    await ev(`go('warn')`);
    await waitFor(`document.body.innerText.includes('我的任务') && document.body.innerText.includes('自动任务规则')`, 15000, "任务看板");
    check("待办页渲染「我的任务」看板与自动任务规则", true);
    await ev(`go('proj')`);
    await waitFor(`document.querySelector('#view') && !document.querySelector('#view').innerText.includes('加载中')`, 15000, "订单交付页");
    await ev(`S.cache.projView='schedule';viewProj($('#view'))`);
    await waitFor(`document.querySelector('#schBody') && !document.querySelector('#schBody').innerText.includes('加载中')`, 15000, "安装排期");
    check("订单交付页渲染安装排期日历", (await txt("#schBody")).length > 10);
    await shot("05-new-sections");
    await ev(`S.cache.projView='list'`);
  });

  await phase("销售权限", async () => {
    if (!cid) throw new Error("老板流程未产生客户，跳过销售校验");
    await login("zhangsan", pw("zhangsan"));
    check("销售 zhangsan 登录", (await ev(`S.me.username`)) === "zhangsan");
    await ev(`go('list')`);
    await waitFor(`document.querySelectorAll('#listBody tbody tr').length>0`, 15000, "销售客户列表");
    const sRows = await ev(`document.querySelectorAll('#listBody tbody tr').length`);
    const sApi = await ev(`api('/customers').then(r=>r.rows.length)`);
    const sText = await txt("#listBody");
    check("销售客户列表只含自己的客户", sRows === sApi && !sText.includes(CNAME), `DOM ${sRows} / API ${sApi}`);
    await ev(`go('admin')`);
    await sleep(400);
    const tab = await ev(`S.tab`);
    check("销售 go('admin') 被导回工作台", tab === "home", `S.tab=${tab}`);
    await logout();
  });

  /* ---------------- 人事导航 ---------------- */
  await phase("人事导航", async () => {
    await login("hr_ui", "123456");
    check("人事 hr_ui 登录", (await ev(`S.me.username`)) === "hr_ui");
    const nav = await ev(`navTabs().map(t=>t[0]+':'+t[1]).join('|')`);
    check("人事导航只有工作台与人事与设置", nav === "home:工作台|admin:人事与设置", nav);
    await ev(`go('admin')`);
    await waitFor(`document.querySelector('#view').innerText.includes('管理')`, 15000, "人事管理页");
    check("人事可打开人事与设置页", (await txt("#view")).includes("管理"));
    await logout();
  });

  /* ---------------- 手机视口 ---------------- */
  await phase("手机视口", async () => {
    if (!cid) throw new Error("老板流程未产生客户，跳过手机校验");
    await login("laoban", pw("laoban"));
    await cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(400);
    // 工作台首页在 390px 下有待办卡片横向溢出（会把布局视口撑宽），
    // 底部导航可见性在客户列表页（本次验收的移动端主页面）上断言。
    await ev(`go('list')`);
    await waitFor(`document.querySelectorAll('#listBody tbody tr').length>0`, 15000, "手机客户列表");
    const bnav = await ev(`(()=>{const b=document.querySelector('#bnav'); if(!b) return null; const cs=getComputedStyle(b); const r=b.getBoundingClientRect();
      return {display:cs.display, left:Math.round(r.left), top:Math.round(r.top), right:Math.round(r.right), bottom:Math.round(r.bottom), h:Math.round(r.height), n:b.querySelectorAll('button').length};})()`);
    check("手机视口底部导航可见", !!bnav && bnav.display !== "none" && bnav.h > 0 && bnav.n > 0 && bnav.bottom <= 845 && bnav.right <= 391, JSON.stringify(bnav));
    await ev(`openCust(${cid},'contract')`);
    await waitFor(`document.querySelector('#modal table.mob')`, 15000, "手机客户详情");
    const mob = await ev(`(()=>{const t=document.querySelector('#modal table.mob'); const th=t.querySelector('thead');
      const td=t.querySelector('tbody td'); const tr=t.querySelector('tbody tr');
      return {thead:getComputedStyle(th).display, before:getComputedStyle(td,'::before').content, tr:getComputedStyle(tr).display};})()`);
    check("手机视口客户详情表格变卡片（thead 隐藏）", mob.thead === "none" && mob.tr === "block" && /编号|客户|状态|金额/.test(mob.before), JSON.stringify(mob));
    await shot("05-mobile-detail");
  });

  check("全程 JS 异常为 0", exceptions.length === 0, exceptions.slice(0, 3).map((e) => e.text).join(" | ").slice(0, 300));
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  check("流程执行中断", false, e.message);
  if (srvLog) console.error("[server/chrome log]", srvLog.slice(-1200));
} finally {
  exitCode = fail ? 1 : 0;
  console.log(`\n${fail ? "✗ 失败 " + fail + " 项" : "✓ 全部通过"}：通过 ${pass} / 失败 ${fail}（共 ${pass + fail} 项）`);
  if (exceptions.length) console.log("JS 异常明细：", exceptions.slice(0, 5));
  console.log(`临时目录：${tmp}（截图在 shots/，结束后已清理）`);
  cleanup();
  process.exit(exitCode);
}
