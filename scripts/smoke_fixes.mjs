// 本轮修复冒烟：管家提报/完成售后、派给深化、安装安排、老板重置员工密码、个人改密码
// 用法：node scripts/smoke_fixes.mjs （端口 18793）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18793, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-fix-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);

spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
const T = { butler: "pw123456", detail: "pw123456" };
{
  const db = new DatabaseSync(path.join(tmp, "crm.db"));
  const b64 = (b) => b.toString("base64");
  const add = (id, un, name, role, p) => { const s = crypto.randomBytes(16); db.prepare("INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES(?,?,?,?,?,?,0,1,datetime('now'))").run(id, un, name, role, b64(crypto.pbkdf2Sync(p, s, 100000, 32, "sha256")), b64(s)); db.prepare("INSERT INTO employees(employee_no,name,user_id,position,status,created_at,updated_at) VALUES(?,?,?,?,'active',datetime('now'),datetime('now'))").run("E" + String(id).padStart(4, "0"), name, id, role); db.prepare("INSERT INTO user_roles(user_id,role_key) VALUES(?,?)").run(id, role); };
  add(90, "butl1", "管家戊", "butler", T.butler);
  add(91, "det1", "深化己", "detail", T.detail);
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

let s, j;
check("老板登录", await login("laoban"));
const uid = (await call("GET", "/api/me?dash=1"))[1].user.id;
// 建项目，主责/下一步给管家(90)
[s, j] = await call("POST", "/api/customers/1/projects", { name: "管家售后单", install_address: "路1", owner_id: 90 });
const pid = j.id;

// 管家：安排师傅+进场时间、提报售后、派给深化、复核关闭
check("管家登录", await loginAs("butl1", T.butler));
[s, j] = await call("POST", `/api/projects/${pid}/install-plan`, { installer_name: "王师傅", installer_phone: "13800002222", install_at: "2027-01-08T09:30" });
check("管家安排师傅和进场时间", s === 200, `${s} ${j?.error || ""}`);
[s, j] = await call("GET", `/api/projects/${pid}`);
check("项目详情带师傅/进场时间", s === 200 && j.project.installer_name === "王师傅" && j.project.installer_phone === "13800002222" && j.project.install_at === "2027-01-08T09:30", `${j?.project?.installer_name}/${j?.project?.install_at}`);
[s, j] = await call("POST", `/api/projects/${pid}/issues`, { type: "补件", descr: "柜门需要深化改图", assignee_id: 91 });
const iid = j?.id;
check("管家可提报售后并派给深化", s === 200 && iid, `${s} ${j?.error || ""}`);

// 深化接单提交，管家复核关闭（完成售后）
check("深化登录", await loginAs("det1", T.detail));
[s, j] = await call("POST", `/api/issues/${iid}/accept`, {});
check("深化接单", s === 200, `${s}`);
[s, j] = await call("POST", `/api/issues/${iid}/submit`, { result: "已重新出图" });
check("深化提交复核", s === 200, `${s}`);
check("管家登录2", await loginAs("butl1", T.butler));
[s, j] = await call("POST", `/api/issues/${iid}/review`, { pass: true, note: "确认完成" });
check("管家复核关闭售后", s === 200 && j.status === "closed", `${s} ${j?.error || ""}`);

// 老板重置员工密码（原报错点）
check("老板登录2", await login("laoban"));
[s, j] = await call("POST", "/api/users/3/password", { password: "newpass88" });
check("老板重置员工密码", s === 200, `${s} ${j?.error || ""}`);
check("旧密码失效", !(await login("zhangsan")));
check("新密码可登录", await loginAs("zhangsan", "newpass88"));

// 各角色改自己的密码
[s, j] = await call("POST", "/api/me/password", { old_password: "newpass88", new_password: "zhang123" });
check("员工自助改密码", s === 200, `${s} ${j?.error || ""}`);
check("改后新密码可登录", await loginAs("zhangsan", "zhang123"));

srv.kill(); await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);
