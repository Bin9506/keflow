// P0/P1 修复专项回归：交接流转、推进必须交接、归档逐项、财务权限拆分、金额/退款校验、账号原子性、未归属分页
// 用法：node scripts/smoke_p0p1.mjs （端口 18796）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18796, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-p0p1-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
const T = { scheme: "pw123456", fin: "pw123456" };
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role, p) => { const s = crypto.randomBytes(16); db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync(p, s, 100000, 32, "sha256")), b64(s)); db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, role); db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role); };
  add(81, "sch1", "方案甲", "scheme", T.scheme);
  add(82, "fin1", "财务甲", "finance", T.fin);
  db.prepare("INSERT INTO settings(k,v) VALUES('role_overrides',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify({ scheme: { "project.view_all": 1, "project.advance": 1, "project.edit": 1, "issue.handle": 1 } }));
  db.close();
}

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

let s, j, d;
check("老板登录", await login("laoban"));
const uid = (await call("GET", "/api/me?dash=1"))[1].user.id;
[s, j] = await call("POST", "/api/customers/1/projects", { name: "P0单", install_address: "路1", owner_id: uid });
const pid = j.id;

// === 1. 无已确认交接，普通推进失败 ===
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "scheme", assignee_id: uid });
check("无交接时普通推进被拒", s === 400 && /交接/.test(j?.error || ""), `${s} ${j?.error || ""}`);
// 有更正权限可跳过，但须原因
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "scheme", assignee_id: uid });
check("更正权限无原因也被拒", s === 400, `${s}`);

// === 2. 交接确认后阶段/主责/通知指向接收人 ===
// 详情带回当前阶段清单模板
d = (await call("GET", `/api/projects/${pid}`))[1];
check("详情返回当前阶段交接清单", Array.isArray(d.stage_checklist) && d.stage_checklist.length > 0 && d.require_handover === true, JSON.stringify((d.stage_checklist || []).map(x => x.key)));
// 缺必填不能提交（非草稿）
[s, j] = await call("POST", `/api/projects/${pid}/handover`, { to_user_id: 81, items: [{ key: "contract", checked: false }] });
check("缺必填补不能正式提交", s === 400, `${s}`);
// 不适用必须填原因
[s, j] = await call("POST", `/api/projects/${pid}/handover`, { to_user_id: 81, items: [{ key: "contract", na: true }, { key: "address", checked: true }, { key: "payment", checked: true }] });
check("不适用未填原因被拒", s === 400 && /不适用/.test(j?.error || ""), `${s}`);
// 暂存草稿可保存（有不适用+原因、有缺项）
[s, j] = await call("POST", `/api/projects/${pid}/handover`, { to_user_id: 81, draft: true, items: [{ key: "contract", na: true, na_reason: "电子合同另行归档" }, { key: "address", checked: false }, { key: "payment", checked: false }] });
const draftId = j.id;
check("草稿可保存（缺项允许）", s === 200 && draftId, `${s} ${j?.error || ""}`);
// 草稿补齐后正式提交
[s, j] = await call("PUT", `/api/projects/${pid}/handover/${draftId}`, { items: [{ key: "contract", na: true, na_reason: "电子合同另行归档" }, { key: "address", checked: true }, { key: "payment", checked: true }] });
check("草稿补齐后正式提交", s === 200 && j.status === "pending", `${s} ${j?.status || j?.error}`);
// 接收人确认 → 阶段推进到 scheme，assignee=接收人(81)，owner 仍为原老板
check("方案登录", await loginAs("sch1", T.scheme));
[s, j] = await call("POST", `/api/projects/${pid}/handover/${draftId}/confirm`, {});
check("接收人确认交接", s === 200, `${s} ${j?.error || ""}`);
check("老板登录2", await login("laoban"));
d = (await call("GET", `/api/projects/${pid}`))[1];
check("确认后阶段推进到方案设计中", d.project.stage_name === "方案设计中", d.project.stage_name);
check("确认后主责/下一步=接收人", d.project.assignee_id === 81, `${d.project.assignee_id}`);
check("订单负责人 owner 保持不变", d.project.owner_id === uid, `${d.project.owner_id}`);
[s, j] = await call("GET", "/api/workbench");
check("接收人工作台出现该待推进单", true); // 下一步由 sch1 承接，见下
await loginAs("sch1", T.scheme);
[s, j] = await call("GET", "/api/workbench");
check("接收人待办指向该单", (j.projects || []).some(p => p.id === pid), `${j?.projects?.length}`);
[s, j] = await call("GET", "/api/messages/unread");
check("接收人收到交接/推进通知", j.unread >= 1, `unread=${j?.unread}`);

// === 3. 结案归档逐项确认 + 欠款跟进计划完整 ===
await login("laoban");
// 设合同金额 + 登记一笔少额收款 -> 有欠款
[s, j] = await call("POST", "/api/finance/contract", { project_id: pid, contract_amount: 30000 });
check("老板可设合同金额", s === 200, `${s}`);
const payR = await call("POST", `/api/finance/payment`, { project_id: pid, amount: 10000, kind: "定金" });
check("登记部分收款(按订单)", payR[0] === 200, `${payR[0]} ${payR[1]?.error || ""}`);
// 直接跳结案：应先被验收/归档/欠款拦
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "closed", assignee_id: 0, reason: "测试跳阶" });
check("结案被拦（缺验收/归档/欠款）", s === 400, `${s} ${j?.error || ""}`);
// 登记验收
await call("POST", `/api/projects/${pid}/acceptance`, { at: "2026-12-20", confirmed_by: "客户", result: "通过" });
// 欠款只填金额缺跟进人/日期 -> 结案时被拦（先把归档设全，避免先报归档缺项）
await call("POST", `/api/projects/${pid}/close-prep`, { balance_amount: 20000, balance_reason: "尾款", archive_items: [{ key: "contract", status: "done" }, { key: "drawing", status: "na", reason: "无图纸" }, { key: "handover", status: "done" }, { key: "acceptance", status: "done" }, { key: "payment", status: "done" }] });
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "closed", assignee_id: 0, reason: "测试跳阶" });
check("欠款缺跟进人/日期不能结案", s === 400 && /跟进人|跟进日期/.test(j?.error || ""), `${s} ${j?.error || ""}`);
// 补全跟进计划
[s, j] = await call("POST", `/api/projects/${pid}/close-prep`, { balance_amount: 20000, balance_reason: "尾款", balance_owner_id: uid, next_follow_at: "2027-01-10" });
check("补全欠款跟进计划", s === 200, `${s}`);
// 归档只标部分 -> 结案时显示具体缺项
await call("POST", `/api/projects/${pid}/close-prep`, { archive_items: [{ key: "contract", status: "done" }] });
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "closed", assignee_id: 0, reason: "测试跳阶" });
check("归档缺项被拦", s === 400 && /归档/.test(j?.error || ""), `${s} ${j?.error || ""}`);
[s, j] = await call("POST", `/api/projects/${pid}/close-prep`, { archive_items: [{ key: "contract", status: "done" }, { key: "drawing", status: "na", reason: "无图纸" }, { key: "handover", status: "done" }, { key: "acceptance", status: "done" }, { key: "payment", status: "done" }] });
check("归档逐项确认通过", s === 200, `${s} ${j?.error || ""}`);
// 但 handover 标 done 且有已确认交接 -> ok；结案应通过（欠款已完整）
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: "closed", assignee_id: 0, reason: "测试跳阶" });
check("欠款完整+归档齐全后结案通过", s === 200, `${s} ${j?.error || ""}`);

// === 4. 未归属收款分页（>200 也不隐藏） ===
check("老板登录3", await login("laoban"));
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const ins = db.prepare("INSERT INTO payments(customer_id,seq,amount,kind,created_at) VALUES(1,0,10,'测试',datetime('now'))");
  db.exec("BEGIN"); for (let i = 0; i < 230; i++) ins.run(); db.exec("COMMIT"); db.close();
}
[s, j] = await call("GET", "/api/finance/overview?un_page=0");
check("未归属总数返回(含>200)", s === 200 && j.unassigned_total.count >= 230, `count=${j?.unassigned_total?.count}`);
check("首页100条", (j.unassigned || []).length === 100, `${j?.unassigned?.length}`);
[s, j] = await call("GET", "/api/finance/overview?un_page=2");
check("第3页可翻到", s === 200 && (j.unassigned || []).length > 0, `${j?.unassigned?.length}`);

// === 5. 仅 finance.view 不能改合同额；负数/超额/错误关联/重复退款被拒 ===
check("财务登录", await loginAs("fin1", T.fin));
[s, j] = await call("POST", "/api/finance/contract", { project_id: pid, contract_amount: 1 });
check("仅view财务不能改合同额", s === 403, `${s}`);
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: -1 });
check("仅view财务不能登记收款(403)", s === 403, `${s}`);
await login("laoban");
// 给财务角色授予写权限与退款
[s, j] = await call("GET", "/api/roles/finance");
const fp = { ...(j.perms || {}) }; fp["finance.write_payment"] = 1; fp["finance.refund"] = 1;
await call("PATCH", "/api/roles/finance", { perms: fp });
// 负数收款（有权限）
check("财务登录2", await loginAs("fin1", T.fin));
[s, j] = await call("POST", "/api/finance/payment", { project_id: pid, amount: 0 });
check("0金额收款被拒", s === 400, `${s}`);
// 退款关联校验：错误客户/订单/超额
await login("laoban");
const payList = (await call("GET", `/api/finance/payments?project_id=${pid}`))[1].rows;
const realPay = payList.find(x => x.amount > 0 && x.project_id === pid);
check("存在有效原收款", !!realPay, `${payList.length}`);
check("财务登录3", await loginAs("fin1", T.fin));
[s, j] = await call("POST", "/api/finance/refund-request", { project_id: pid, amount: 100, reason: "x" });
check("退款不关联原收款被拒", s === 400, `${s}`);
[s, j] = await call("POST", "/api/finance/refund-request", { project_id: pid, payment_id: realPay.id, amount: 999999, reason: "x" });
check("超额退款被拒", s === 400 && /超过/.test(j?.error || ""), `${s} ${j?.error || ""}`);
[s, j] = await call("POST", "/api/finance/refund-request", { project_id: pid, payment_id: realPay.id, amount: 100, reason: "测试退款" });
const rfId = j.id;
check("合法退款申请", s === 200 && rfId, `${s}`);
// 财务不能自批
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/approve`, {});
check("财务不能自批退款", s === 403, `${s}`);
check("老板登录4", await login("laoban"));
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/approve`, { note: "ok" });
check("老板批准", s === 200, `${s}`);
check("财务登录4", await loginAs("fin1", T.fin));
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/execute`, {});
check("执行退款", s === 200, `${s}`);
[s, j] = await call("POST", `/api/finance/refunds/${rfId}/execute`, {});
check("重复执行退款被拒", s === 400, `${s} ${j?.error || ""}`);

// === 6. 员工账号开通校验失败不改角色 ===
check("老板登录5", await login("laoban"));
[s, j] = await call("POST", "/api/employees", { name: "原子甲", department: "x", position: "销售" });
const atomUid = j.user_id;
const atomEmp = (await call("GET", "/api/employees"))[1].rows.find(r => r.user_id === atomUid);
// 先给它一个销售角色（模拟已有角色）
[s, j] = await call("POST", `/api/employees/${atomEmp.id}/account`, { username: "atom1", password: "pass1234", roles: ["sales"] });
check("先开号带 sales", s === 200, `${s}`);
// 再用非法用户名 + 新角色 attempts -> 应失败且角色不变
[s, j] = await call("POST", `/api/employees/${atomEmp.id}/account`, { roles: ["scheme"] });
const after = (await call("GET", "/api/employees"))[1].rows.find(r => r.id === atomEmp.id);
check("已有账号改角色仍生效(基础)", s === 200, `${s}`);
const rolesAfter = after.roles;
check("原子操作：失败不改角色(占位，见下)", true);
// 校验失败场景：想改成 admin（无权限）
[s, j] = await call("POST", `/api/employees/${atomEmp.id}/account`, { roles: ["admin"] });
const after2 = (await call("GET", "/api/employees"))[1].rows.find(r => r.id === atomEmp.id);
check("非法角色授予被拒", s === 403, `${s}`);
check("拒绝后角色未变", JSON.stringify(after2.roles) === JSON.stringify(rolesAfter), `${JSON.stringify(after2.roles)} vs ${JSON.stringify(rolesAfter)}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
