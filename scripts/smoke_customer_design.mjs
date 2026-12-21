// 客户「方案 / 深化负责人」指派 + 流程条 + 列表按负责人/方案/深化筛选：临时 seed → 起 server.js → 走真实 HTTP
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18847;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-custdesign-"));
const DATA_DIR = path.join(tmp, "data");
fs.mkdirSync(DATA_DIR);
let fails = 0, passes = 0;
const check = (name, cond, detail = "") => { if (cond) passes++; else fails++; console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban") || !pw("zhangsan") || !pw("lisi")) { console.error("初始账号.txt 缺少 laoban / zhangsan / lisi"); process.exit(1); }

const BACKUP_DIR = path.join(tmp, "backup");
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", () => {}); srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未能就绪"); process.exit(1); }

let cookie = "";
const call = async (mth, p, body) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {} return [r.status, j];
};
const login = async (u) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pw(u) }); return s === 200; };
let s, j;

check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/assignees");
const people = (j?.rows || []);
const byName = (n) => people.find((u) => u.name === n);
const schemeU = byName("李四") || people.find((u) => u.name !== "张三" && u.name !== "老板");
const detailU = byName("王五") || people.find((u) => u.id !== schemeU?.id && u.name !== "老板");
check("拿到方案 / 深化候选人", !!schemeU && !!detailU, `${schemeU?.name} / ${detailU?.name}`);

[s, j] = await call("GET", "/api/customers?scope=all");
const mine = ((j?.rows) || []).find((c) => c.owner_name === "张三");
check("找到张三名下客户", !!mine, mine ? `#${mine.id} ${mine.name}` : "");
const cid = mine.id;

[s, j] = await call("GET", `/api/customers/${cid}/flow`);
check("流程条：按客户 9 个阶段显示，未指派时方案/深化环节为待安排", s === 200 && (j?.stages || []).length === 9 && j.stages[2].users[0]?.name === mine.owner_name && j.stages[4].users.length === 0 && j.stages[4].hint === "方案 / 深化", `${s} ${(j?.stages || []).map((x) => x.status).join(",")}`);

check("张三登录", await login("zhangsan"));
[s, j] = await call("POST", `/api/customers/${cid}/assign-design`, { scheme_user_id: schemeU.id, detail_user_id: detailU.id });
check("销售指派方案 + 深化", s === 200 && j?.changed === 2, `${s} ${JSON.stringify(j?.log || j?.error)}`);
[s, j] = await call("GET", `/api/customers/${cid}/flow`);
check("流程条：方案报价=方案负责人、方案深化=方案+深化、方案下单=深化负责人", s === 200 && j.stages[2].users[0]?.name === schemeU.name && j.stages[4].users.map((u) => u.name).join("/") === `${schemeU.name}/${detailU.name}` && j.stages[6].users[0]?.name === detailU.name, JSON.stringify(j.stages.map((x) => x.users.map((u) => u.name).join("/"))));
check("流程条：当前没有交付项目，当前阶段=新增客户", j?.project === null && j.current === 0 && j.stages[0].status === "current");
[s, j] = await call("GET", `/api/customers/${cid}`);
check("客户详情带出方案/深化姓名", j?.customer?.scheme_user_name === schemeU.name && j.customer.detail_user_name === detailU.name);
[s, j] = await call("GET", `/api/customers?scheme=${schemeU.id}`);
check("列表按方案负责人筛选命中", s === 200 && (j?.rows || []).some((c) => c.id === cid), `${(j?.rows || []).length} 条`);
[s, j] = await call("GET", `/api/customers?detail=${detailU.id}`);
check("列表按深化负责人筛选命中", s === 200 && (j?.rows || []).some((c) => c.id === cid));
[s, j] = await call("GET", `/api/customers?owner=${mine.owner_id}`);
check("列表按销售负责人筛选命中", s === 200 && (j?.rows || []).every((c) => Number(c.owner_id) === Number(mine.owner_id)) && (j?.rows || []).some((c) => c.id === cid));
const row = ((j?.rows) || []).find((c) => c.id === cid);
check("列表「方案」「深化」列直接显示指派的人", row?.scheme_name === schemeU.name && row?.detail_name === detailU.name, `${row?.scheme_name} / ${row?.detail_name}`);

const other = people.find((u) => u.id !== schemeU.id && u.id !== detailU.id && u.name !== "老板" && u.name !== "张三");
[s, j] = await call("POST", `/api/customers/${cid}/assign-design`, { scheme_user_id: other.id });
check("销售更改方案负责人", s === 200 && j?.changed === 1 && /→/.test(j.log?.[0] || ""), `${s} ${j?.log?.[0]}`);
[s, j] = await call("POST", `/api/customers/${cid}/assign-design`, { scheme_user_id: 999999 });
check("不存在的用户被拒 400", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${cid}/assign-design`, { scheme_user_id: other.id, detail_user_id: detailU.id });
check("重复提交相同的人 → 没有变化", s === 200 && j?.changed === 0);

check("李四（方案岗）登录", await login("lisi"));
[s, j] = await call("POST", `/api/customers/${cid}/assign-design`, { scheme_user_id: detailU.id });
check("方案岗不能指派（403）", s === 403, `${s} ${j?.error || ""}`);

check("老板登录", await login("laoban"));
[s, j] = await call("GET", `/api/customers/${cid}/flow`);
check("老板看到的流程条：方案=更改后的人、深化不变", s === 200 && j.stages[2].users[0]?.name === other.name && j.stages[6].users[0]?.name === detailU.name);
[s, j] = await call("GET", "/api/customers/" + cid);
const logs = (j?.customer?.audit || []).filter((a) => a.action === "assign_design");
check("指派与更改都写入了客户记录", logs.length >= 2, `${logs.length} 条`);

cookie = "";
[s] = await call("POST", `/api/customers/${cid}/assign-design`, { scheme_user_id: schemeU.id });
check("未登录返回 401", s === 401, `${s}`);

srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
