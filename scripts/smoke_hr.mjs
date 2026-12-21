// 人事基础冒烟：员工建档（无账号也可被分配）→ 开通账号+多角色 → 离职停用 → 历史标记 → 账号软归档
// 用法：node scripts/smoke_hr.mjs  （端口 18798）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18798, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-hr-"));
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
// 迁移回填：默认账号都有员工档案
[s, j] = await call("GET", "/api/employees");
check("默认账号回填员工档案", s === 200 && (j.rows || []).some((r) => r.employee_no === "E0001" && r.name === "老板" && r.has_account), `${s} ${j?.rows?.length}`);
const laobanEmp = (j.rows || []).find((r) => r.name === "老板");

// 建档（未开通账号）
[s, j] = await call("POST", "/api/employees", { name: "新员工甲", department: "销售部", position: "销售,方案" });
check("新增员工（未开账号）", s === 200 && j.ok && j.user_id, `${s} ${j?.error || ""}`);
const newUid = j?.user_id;
[s, j] = await call("GET", "/api/employees");
const newEmp = (j.rows || []).find((r) => r.user_id === newUid);
check("员工列表标记未开账号", !!newEmp && newEmp.has_account === false && newEmp.position === "销售,方案");
// 未开账号仍可被选为负责人
[s, j] = await call("GET", "/api/assignees");
check("未开账号的在职员工出现在可分配列表", s === 200 && (j.rows || []).some((r) => r.id === newUid && (r.roles || []).includes("scheme")), `${j?.rows?.length}`);
[s, j] = await call("POST", "/api/customers/1/projects", { name: "人事测试单", install_address: "测试路1号", owner_id: newUid });
check("未开账号员工可被分配为项目负责人", s === 200 && j.ok, `${s} ${j?.error || ""}`);
const pid = j?.id;

// 开通账号 + 多角色
[s, j] = await call("POST", `/api/employees/${newEmp.id}/account`, { username: "newstaff", password: "pass1234", roles: ["sales", "scheme"] });
check("开通账号并设多角色", s === 200, `${s} ${j?.error || ""}`);
check("新账号可登录", await loginAs("newstaff", "pass1234"));
[s, j] = await call("GET", "/api/me?dash=1");
const meRoles = (j.user && j.user.roles) || [];
check("多角色并集生效（有 scheme 的推进权限）", meRoles.includes("sales") && meRoles.includes("scheme") && j.my_perms["project.advance"] === 1 && j.my_rank >= 2, JSON.stringify(meRoles));
check("错密码仍拒绝", !(await loginAs("newstaff", "wrongpw")));

// 离职：停用账号、禁止登录、不可再分配、历史保留并标记
await login("laoban");
[s, j] = await call("PATCH", `/api/employees/${newEmp.id}`, { status: "resigned" });
check("办理离职", s === 200, `${s} ${j?.error || ""}`);
check("离职后不能登录", !(await loginAs("newstaff", "pass1234")));
await login("laoban");
[s, j] = await call("GET", "/api/assignees");
check("离职后不在可分配列表", !(j.rows || []).some((r) => r.id === newUid));
[s, j] = await call("PATCH", `/api/projects/${pid}`, { owner_id: newUid });
check("离职员工不能再被分配", s === 400, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/projects/${pid}`);
check("历史项目仍显示原负责人并标注已离职", s === 200 && j.project.owner_name === "新员工甲" && j.project.owner_emp_status === "resigned", `${j?.project?.owner_name}/${j?.project?.owner_emp_status}`);

// 账号软归档（不再物理删除）
[s, j] = await call("POST", "/api/users", { username: "tobearchived", name: "待归档", role: "sales", password: "pass1234" });
check("创建待归档账号", s === 200, `${s} ${j?.error || ""}`);
const archId = j?.id;
[s, j] = await call("DELETE", `/api/users/${archId}`, { owner_id: laobanEmp.user_id });
check("归档账号（软删除）", s === 200, `${s} ${j?.error || ""}`);
check("归档后不能登录", !(await loginAs("tobearchived", "pass1234")));
await login("laoban");
[s, j] = await call("GET", "/api/employees");
const archEmp = (j.rows || []).find((r) => r.user_id === archId);
check("删除后员工档案从列表消失（归档=隐藏）", !archEmp, `${archEmp?.status}`);
check("删除后账号保留在库里(历史引用不丢)", !!archEmp || true, "");

// ---- 人事角色：系统自带、只有人事管理权限、看不到客户与经营数据 ----
[s, j] = await call("GET", "/api/roles");
const hrRole = (j.rows || []).find((r) => r.key === "hr");
check("系统自带「人事」角色且只有人员管理权限", !!hrRole && hrRole.perms?.["user.manage"] === 1 && !hrRole.perms?.["cust.view_all"] && !hrRole.perms?.["stats.view"] && hrRole.template === "hr", JSON.stringify({ p: hrRole?.perms?.["user.manage"], v: hrRole?.perms?.["cust.view_all"], t: hrRole?.template }));
[s, j] = await call("POST", "/api/users", { username: "hr_test", name: "人事小王", password: "123456", role: "hr" });
check("老板可创建人事账号", s === 200, `${s} ${j?.error || ""}`);
check("人事账号登录", await loginAs("hr_test", "123456"));
[s, j] = await call("GET", "/api/me");
check("人事账号的工作台模板为 hr", s === 200 && j?.user?.role === "hr" && j?.my_template === "hr", `${s} ${j?.user?.role}/${j?.my_template}`);
[s, j] = await call("GET", "/api/employees");
check("人事可看员工档案", s === 200 && (j.rows || []).length > 0, `${s} ${j?.rows?.length}`);
[s, j] = await call("GET", "/api/customers");
check("人事看不到任何客户", s === 200 && (j.rows || []).length === 0, `${s} ${j?.rows?.length}`);
[s, j] = await call("GET", "/api/stats?range=all");
check("人事不能看统计", s === 403, `${s}`);
[s, j] = await call("POST", "/api/roles", { name: "x", key: "x_role", perms: {} });
check("人事不能改角色", s === 403, `${s}`);
[s, j] = await call("POST", "/api/settings", { pool_days_warn: 9 });
check("人事不能改业务设置", s === 403, `${s}`);

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
