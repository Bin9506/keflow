// 财务冒烟：财务角色最小可见 + 合同金额 + 订单收款 + 退款申请/审批/执行 + 未归属收款归属 + 不能删收款
// 用法：node scripts/smoke_finance.mjs （端口 18792）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18792, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-fin-"));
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
const uid = (await call("GET", "/api/me?dash=1"))[1].user.id;
// 内置财务角色模板存在
[s, j] = await call("GET", "/api/roles");
const finRole = (j.rows || []).find(r => r.key === "finance");
check("内置财务角色模板存在", !!finRole && finRole.name === "财务", JSON.stringify(finRole && { k: finRole.key, n: finRole.name }));
// 建财务员工并开通账号（finance 角色）
[s, j] = await call("POST", "/api/employees", { name: "财务甲", department: "财务部", position: "财务" });
const finUid = j.user_id;
[s, j] = await call("GET", "/api/employees");
const finEmp = j.rows.find(r => r.user_id === finUid);
[s, j] = await call("POST", `/api/employees/${finEmp.id}/account`, { username: "fin1", password: "pass1234", roles: ["finance"] });
check("开通财务账号", s === 200, `${s} ${j?.error || ""}`);
// 建客户/订单并设合同金额
[s, j] = await call("POST", "/api/customers", { name: "财务客户", owner_id: uid });
const cid = j.id;
[s, j] = await call("POST", `/api/customers/${cid}/projects`, { name: "财务订单", install_address: "路1", owner_id: uid });
const pid = j.id;

check("财务登录", await loginAs("fin1", "pass1234"));
// 仅 view 的财务不能改合同额（先验证权限隔离）
[s, j] = await call("POST", "/api/finance/contract", { project_id: pid, contract_amount: 50000 });
check("仅有 finance.view 不能改合同额", s === 403, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: -100 });
check("财务默认无登记收款权限", s === 403, `${s}`);
// 老板给 finance 角色授予写权限
check("老板登录(授权)", await login("laoban"));
[s, j] = await call("GET", "/api/roles/finance");
const finPerms = (s === 200 && j.perms) ? { ...j.perms } : {};
finPerms["finance.write_contract"] = 1; finPerms["finance.write_payment"] = 1; finPerms["finance.assign_payment"] = 1;
[s, j] = await call("PATCH", "/api/roles/finance", { perms: finPerms });
check("老板授予财务写权限", s === 200, `${s} ${j?.error || ""}`);
check("财务重新登录", await loginAs("fin1", "pass1234"));
[s, j] = await call("GET", "/api/finance/overview");
check("财务可看总览", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/customers/${cid}`);
check("财务默认不能看客户详情", s === 404, `${s}`);
[s, j] = await call("GET", "/api/employees");
check("财务没有人员管理权限", s === 403, `${s}`);
[s, j] = await call("POST", "/api/finance/contract", { project_id: pid, contract_amount: 50000 });
check("财务设置合同金额", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: 20000, kind: "定金" });
check("财务登记收款", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: -5 });
check("负数收款被拒", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/finance/overview");
let pr = (j.projects || []).find(x => x.id === pid);
check("总览显示合同/已收/欠款按订单", pr && pr.contract_amount === 50000 && pr.paid === 20000 && pr.balance === 30000, JSON.stringify(pr && { c: pr.contract_amount, p: pr.paid, b: pr.balance }));
check("财务工作台有待收款", (await call("GET", "/api/workbench"))[1].finance.some(x => x.id === pid));
[s, j] = await call("GET", `/api/finance/payments?project_id=${pid}`);
const payId = (j.rows || [])[0]?.id;
[s, j] = await call("DELETE", `/api/customers/${cid}/payments/${payId}`);
check("财务不能删除收款", s === 403, `${s} ${j?.error || ""}`);

// 退款申请 → 财务不能自批 → 老板批准 → 财务执行冲销
const payRow = (await call("GET", "/api/finance/payments?project_id=" + pid))[1].rows.find(x => x.amount > 0);
[s, j] = await call("POST", "/api/finance/refund-request", { project_id: pid, amount: 5000, reason: "多收部分" });
check("退款必须关联原收款", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/refund-request", { project_id: pid, payment_id: payRow.id, amount: 5000, reason: "多收部分" });
const rfId = j.id;
check("财务发起退款申请", s === 200 && rfId, `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/approve`, {});
check("财务不能自行批准退款", s === 403, `${s}`);
check("老板登录", await login("laoban"));
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/approve`, { note: "同意" });
check("老板批准退款", s === 200, `${s} ${j?.error || ""}`);
check("财务登录2", await loginAs("fin1", "pass1234"));
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/execute`, {});
check("财务执行退款", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/finance/overview");
pr = (j.projects || []).find(x => x.id === pid);
check("退款执行后已收冲减", pr && pr.paid === 15000 && pr.balance === 35000, `${pr?.paid}/${pr?.balance}`);

// 未归属收款：客户级登记后，财务归属到订单
check("老板登录2", await login("laoban"));
[s, j] = await call("POST", `/api/customers/${cid}/payments`, { amount: 3000, kind: "尾款" });
const unId = (await call("GET", "/api/finance/payments?customer_id=" + cid))[1].rows.find(x => !x.project_id)?.id;
check("老板登记客户级收款(未归属)", s === 200 && unId, `${s} un=${unId}`);
check("财务登录3", await loginAs("fin1", "pass1234"));
[s, j] = await call("POST", `/api/finance/payments/${unId}/assign`, { project_id: pid });
check("财务把未归属收款归属到订单", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", "/api/finance/overview");
pr = (j.projects || []).find(x => x.id === pid);
check("归属后按订单已收=18000", pr && pr.paid === 18000 && pr.balance === 32000, `${pr?.paid}/${pr?.balance}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
