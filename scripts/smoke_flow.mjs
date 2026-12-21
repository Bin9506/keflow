// 完整交付流程串联冒烟：销售建单 → 方案 → 深化下单(自动派管家+后端) → 后端到货 → 管家提售后给后端
// → 后端回执 → 管家复核 → 登记验收 → 管家结案。验证双推、消息到人、结案校验。
// 用法：node scripts/smoke_flow.mjs  （端口 18797）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18797, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-flow-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = u => acc.split("\n").find(l => l.startsWith(u + "\t"))?.split("\t")[1];
// 造岗位账号：方案(72)、深化(73)、后端(74)、管家(71)
const P = { scheme: "pw123456", detail: "pw123456", hw: "pw123456", butler: "pw123456" };
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = b => b.toString("base64");
  const add = (id, un, name, role, p) => { const s = crypto.randomBytes(16); db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync(p, s, 100000, 32, "sha256")), b64(s)); db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,?,datetime('now'),datetime('now'))").run('E'+String(id).padStart(4,'0'), name, id, role, 'active'); };
  add(71, "butler1", "管家", "butler", P.butler);
  add(72, "scheme1", "方案", "scheme", P.scheme);
  add(73, "detail1", "深化", "detail", P.detail);
  add(74, "hw1", "后端", "hw", P.hw);
  // 给方案/深化 project.advance，管家 project.close + advance，后端 issue.handle
  db.prepare("INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({
    scheme: { "cust.view_all": 0, "project.create": 1, "project.edit": 1, "project.assign": 1, "project.advance": 1, "project.correct": 1, "project.view_all": 1, "issue.handle": 1 },
    detail: { "cust.view_all": 0, "project.create": 1, "project.edit": 1, "project.assign": 1, "project.advance": 1, "project.correct": 1, "project.drawing": 1, "project.view_all": 1, "issue.handle": 1 },
    hw:     { "cust.view_all": 0, "project.view_all": 1, "issue.handle": 1, "issue.review": 1 },
    butler: { "cust.view_all": 0, "project.edit": 1, "project.advance": 1, "project.correct": 1, "project.close": 1, "project.view_all": 1, "issue.handle": 1, "issue.review": 1, "issue.assign": 1 },
  }));
  db.close();
}

const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", d => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise(r => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未就绪"); process.exit(1); }

let cookie = "";
const call = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, p) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: p }))[0] === 200; };
const login = u => loginAs(u, pw(u));

let s, j;
// 1. 销售建单
check("销售登录", await login("zhangsan"));
check("方案/深化/后端/管家登录", (await loginAs("scheme1", P.scheme)) && (await loginAs("detail1", P.detail)) && (await loginAs("hw1", P.hw)) && (await loginAs("butler1", P.butler)));
await login("zhangsan");
const [, wf] = await call("GET", "/api/workflow");
const st = wf.workflow.stages; const kOf = name => st.find(x => x.name === name)?.key;
[s, j] = await call("POST", "/api/customers/1/projects", { name: "全流程单", install_address: "路1", owner_id: 72 });
check("销售建单给方案", s === 200, `${s} ${j?.error || ""}`); const pid = j.id;

// 2. 销售建单即属于方案（assignee=方案）；由方案接手推进
await loginAs("scheme1", P.scheme);
// 方案从「待交接」逐级推进到「深化中」之前，最后交给深化
let cur = (await call("GET", `/api/projects/${pid}`))[1].project.stage;
const idxOf = k => st.findIndex(x => x.key === k);
// 方案推进到「深化中」的前一阶段
for (;;) {
  cur = (await call("GET", `/api/projects/${pid}`))[1].project.stage;
  const ni = idxOf(cur) + 1; if (ni >= st.length) break;
  if (st[ni].name === "深化中") break;
  const rr = await call("POST", `/api/projects/${pid}/stage`, { to: st[ni].key, assignee_id: 73, note: "方案推进给深化", reason: "测试跳交接" });
  if (rr[0] !== 200) { check("方案推进失败", false, rr[1]?.error); break; }
}
// 深化登录
await loginAs("detail1", P.detail);
// 深化推进到「深化中」
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("深化中"), assignee_id: 73, note: "开始深化", reason: "测试跳交接" });
check("进深化中", s === 200, `${s} ${j?.error || ""}`);
// 深化中阶段需图纸才能推进：先传图纸
const [, up] = await call("POST", "/api/upload", { data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQAY3Y2wAAAAAElFTkSuQmCC" });
[s, j] = await call("POST", `/api/projects/${pid}/drawings`, { key: up.key, note: "首版" });
check("深化上传确认图", s === 200, `${s} ${j?.error || ""}`);
// 深化推进到"图纸已确认"
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("图纸已确认"), assignee_id: 73, note: "图纸已确认", reason: "测试跳交接" });
check("深化确认图纸", s === 200, `${s} ${j?.error || ""}`);
// 深化推进到"已下单"
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("已下单"), assignee_id: 73, note: "下单", reason: "测试跳交接" });
check("深化到已下单", s === 200, `${s} ${j?.error || ""}`);
// 关键：深化下单完成 → 推进到"待到货"(hw阶段)，带 hw_assignee_id=74 + 主负责人管家71 → 双推
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("待到货"), assignee_id: 71, hw_assignee_id: 74, note: "下单完成，交管家+后端", reason: "测试跳交接" });
check("深化下单完成自动双推", s === 200 && j.auto_issue_id, `${s} auto=${j?.auto_issue_id} ${j?.error || ""}`);
const autoIssue = j.auto_issue_id;

// 后端应收到"到货/五金"工单 + 消息
await loginAs("hw1", P.hw);
[s, j] = await call("GET", "/api/workbench");
check("后端工作台有到货/五金工单", s === 200 && (j.issues || []).some(i => i.id === autoIssue), `${j?.issues?.length}`);
[s, j] = await call("GET", "/api/messages/unread");
check("后端收到到货消息", j.unread >= 1, `unread=${j?.unread}`);

// 管家应收到项目推进待办 + 消息
await loginAs("butler1", P.butler);
[s, j] = await call("GET", "/api/workbench");
check("管家工作台有待送装项目", s === 200 && (j.projects || []).some(p => p.id === pid), `${j?.projects?.length}`);

// 后端回执到货（接单→提交复核）
[s, j] = await call("POST", `/api/issues/${autoIssue}/accept`, {});
check("后端接到货工单", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/issues/${autoIssue}/submit`, { result: "已到货" });
check("后端提交到货回执", s === 200, `${s} ${j?.error || ""}`);

// 管家提售后给后端：建一条"补件"工单并派给后端
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "缺两个铰链", assignee_id: 74 });
check("管家提售后给后端", s === 200, `${s} ${j?.error || ""}`); const afterSale = j.id;

// 后端处理售后 → 提交复核
await loginAs("hw1", P.hw);
[s, j] = await call("POST", `/api/issues/${afterSale}/accept`, {});
check("后端接售后", s === 200, `${s}`);
[s, j] = await call("POST", `/api/issues/${afterSale}/submit`, { result: "已补铰链" });
check("后端提交售后回执", s === 200, `${s}`);

// 管家复核关闭售后 + 到货工单
await loginAs("butler1", P.butler);
[s, j] = await call("POST", `/api/issues/${afterSale}/review`, { pass: true, note: "确认补齐" });
check("管家复核关闭售后", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/issues/${autoIssue}/review`, { pass: true, note: "到货确认" });
check("管家复核关闭到货工单", s === 200, `${s} ${j?.error || ""}`);

// 结案校验：无验收记录 → 拒绝（直接跳结案阶段验证）
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("已结案"), assignee_id: 0, note: "", reason: "测试跳阶" });
check("未验收不能结案", s === 400 && /验收/.test(j?.error || ""), `${s} ${j?.error || ""}`);

// 登记验收（带遗留问题）→ 记录存在
[s, j] = await call("POST", `/api/projects/${pid}/acceptance`, { at: "2026-12-20", confirmed_by: "王先生", result: "验收通过", has_legacy: true, legacy_note: "一处踢脚线待补" });
check("登记验收（带遗留）", s === 200, `${s} ${j?.error || ""}`);

// 推进到已验收（跳阶，带原因）
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("已验收"), assignee_id: 0, note: "验收完成", reason: "测试跳阶" });
check("推进到已验收", s === 200, `${s} ${j?.error || ""}`);

// 结案准备：标记归档已确认（本单适用资料以验收/图纸为准）
[s, j] = await call("POST", `/api/projects/${pid}/close-prep`, { archive_items: [{key:"contract",status:"done"},{key:"drawing",status:"done"},{key:"handover",status:"na",reason:"本单跳交接推进"},{key:"acceptance",status:"done"},{key:"payment",status:"done"}] });
check("标记归档已确认", s === 200, `${s} ${j?.error || ""}`);
// 管家结案
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: kOf("已结案"), assignee_id: 0, note: "结案", reason: "测试跳阶" });
check("管家结案成功", s === 200, `${s} ${j?.error || ""}`);

// 老板应能看到全流程动态
await login("laoban");
[s, j] = await call("GET", "/api/events?since=0");
const acts = (j.rows || []).map(e => e.action);
check("老板动态覆盖多环节", ["issue_create", "issue_close", "acceptance", "stage", "drawing"].every(a => acts.includes(a)), acts.join(","));

srv.kill(); await new Promise(r => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
