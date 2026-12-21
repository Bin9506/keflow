// 转交申请冒烟：发起→接收人确认前不生效→确认后生效；拒绝则不变
// 用法：node scripts/smoke_transfer.mjs （端口 18799）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18799, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-tr-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];

const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); console.error("服务未就绪"); process.exit(1); }

let cookie = "";
const call = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.(); if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const loginAs = async (u, p) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: p }))[0] === 200; };
const login = (u) => loginAs(u, pw(u));

let s, j;
check("老板登录", await login("laoban"));
// 员工甲（无账号）+ 员工乙（有账号，接收人）
[s, j] = await call("POST", "/api/employees", { name: "员工甲", department: "销售部", position: "销售" });
const jiaUid = j?.user_id;
check("建员工甲", s === 200 && jiaUid, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/employees", { name: "员工乙", department: "销售部", position: "销售" });
const yiUid = j?.user_id;
const jiaEmp = (await call("GET", "/api/employees"))[1].rows.find((r) => r.user_id === jiaUid);
const yiEmp = (await call("GET", "/api/employees"))[1].rows.find((r) => r.user_id === yiUid);
check("建员工乙", !!yiUid && !!yiEmp);
[s, j] = await call("POST", `/api/employees/${yiEmp.id}/account`, { username: "recv1", password: "pass1234", roles: ["sales"] });
check("给乙开账号", s === 200, `${s} ${j?.error || ""}`);

// 给甲造名下责任：客户、项目(负责人+下一步)、未关闭工单
[s, j] = await call("POST", "/api/customers", { name: "转交客户A", owner_id: jiaUid });
const cid = j?.id;
check("建客户归甲", s === 200 && cid, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/customers/${cid}/projects`, { name: "转交项目A", install_address: "路1", owner_id: jiaUid });
const pid = j?.id;
check("建项目归甲", s === 200 && pid, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "缺铰链", assignee_id: jiaUid });
const iid = j?.id;
check("建工单派甲", s === 200 && iid, `${s} ${j?.error || ""}`);

// 预览
[s, j] = await call("GET", `/api/transfers/preview?from=${jiaUid}&to=${yiUid}`);
check("转交预览统计正确", s === 200 && j.scope.customers.includes(cid) && j.scope.project_owners.includes(pid) && j.scope.project_assignees.includes(pid) && j.scope.issues.includes(iid), `${j?.summary}`);

// 发起转交：确认前不生效
[s, j] = await call("POST", "/api/transfers", { from_user_id: jiaUid, to_user_id: yiUid, reason: "离职交接" });
const trId = j?.id;
check("发起转交", s === 200 && trId, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/projects/${pid}`);
check("确认前负责人仍是甲", j.project.owner_id === jiaUid && j.project.assignee_id === jiaUid);
[s, j] = await call("GET", `/api/customers/${cid}`);
check("确认前客户仍归甲", j.customer.owner_id === jiaUid);

// 接收人乙：工作台看到待确认，确认后生效
check("乙登录", await loginAs("recv1", "pass1234"));
[s, j] = await call("GET", "/api/workbench");
check("乙工作台有待确认转交", s === 200 && (j.transfers || []).some((t) => t.id === trId), `${j?.transfers?.length}`);
[s, j] = await call("POST", `/api/transfers/${trId}/confirm`, {});
check("乙确认转交", s === 200 && j.ok, `${s} ${j?.error || ""}`);
check("老板登录", await login("laoban"));
[s, j] = await call("GET", `/api/projects/${pid}`);
check("确认后项目负责人/下一步改为乙", j.project.owner_id === yiUid && j.project.assignee_id === yiUid, `${j?.project?.owner_id}/${j?.project?.assignee_id}`);
[s, j] = await call("GET", `/api/customers/${cid}`);
check("确认后客户归乙", j.customer.owner_id === yiUid);
[s, j] = await call("GET", `/api/issues/${iid}`);
check("确认后工单责任人改为乙", j.issue.assignee_id === yiUid);

// 拒绝：不改任何责任
[s, j] = await call("POST", "/api/customers", { name: "转交客户B", owner_id: jiaUid });
const cid2 = j?.id;
[s, j] = await call("POST", "/api/transfers", { from_user_id: jiaUid, to_user_id: yiUid, reason: "测试拒绝" });
const tr2 = j?.id;
check("再发起转交", s === 200 && tr2, `${s} ${j?.error || ""}`);
check("乙登录2", await loginAs("recv1", "pass1234"));
[s, j] = await call("POST", `/api/transfers/${tr2}/reject`, { note: "工作量已满" });
check("乙拒绝转交", s === 200, `${s} ${j?.error || ""}`);
check("老板登录2", await login("laoban"));
[s, j] = await call("GET", `/api/customers/${cid2}`);
check("拒绝后客户仍归甲", j.customer.owner_id === jiaUid);

// 非本人不能确认
[s, j] = await call("POST", `/api/transfers/${tr2}/confirm`, {});
check("非接收人不能确认", s === 403, `${s}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
