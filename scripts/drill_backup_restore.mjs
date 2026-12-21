// 第八阶段：备份 → 改数据 → 从库内快照恢复 → 校验（规划 18 / 25：备份可恢复必须验证）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18862, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-drill-"));
let fails = 0, passes = 0;
const check = (n, c, d = "") => { if (c) passes++; else fails++; console.log(`${c ? "✓" : "✗"} ${n}${d ? " — " + d : ""}`); };
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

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
  let j = null; try { j = await r.json(); } catch {} return [r.status, j];
};
const login = async (u) => { cookie = ""; return (await call("POST", "/api/login", { username: u, password: pw(u) }))[0] === 200; };

check("系统管理员登录", await login("admin"));
let [s, j] = await call("GET", "/api/backups");
check("管理员能看备份列表", s === 200 && Array.isArray(j?.rows), `${s}`);
[s, j] = await call("POST", "/api/backups");
const at = j?.at; check("手动备份成功并返回时间戳", s === 200 && !!at, `${s} ${at}`);
const [s1, c1] = await call("GET", "/api/customers?limit=500");
const before = c1?.total ?? (c1?.rows || []).length;
check("备份后读取客户数", s1 === 200 && before > 0, `${before}`);
[s, j] = await call("POST", "/api/customers", { name: "恢复演练客户", phone: "13600009999" });
check("备份后新增一个客户", s === 200 && j?.id, `${s}`);
const [, c2] = await call("GET", "/api/customers?limit=500");
check("新增后客户数 +1", (c2?.total ?? (c2?.rows || []).length) === before + 1, `${c2?.total ?? c2?.rows?.length}`);
[s, j] = await call("POST", "/api/backups/restore", { at });
check("不带 confirm 的恢复被拒绝", s === 400, `${s}`);
cookie = ""; await login("laoban");
[s, j] = await call("POST", "/api/backups/restore", { at, confirm: "RESTORE" });
check("老板不能恢复数据（仅系统管理员）", s === 403, `${s}`);
cookie = ""; await login("admin");
[s, j] = await call("POST", "/api/backups/restore", { at, confirm: "RESTORE" });
check("管理员从快照恢复成功", s === 200 && j?.ok && j?.restored_at === at, `${s} ${j?.error || JSON.stringify(j?.tables || {}).slice(0, 80)}`);
const [, c3] = await call("GET", "/api/customers?limit=500");
check("恢复后客户数回到备份时的数量", (c3?.total ?? (c3?.rows || []).length) === before, `${c3?.total ?? c3?.rows?.length}`);
check("恢复后新增的客户已消失", !((c3?.rows || []).some(r => r.name === "恢复演练客户")));
const [, bl] = await call("GET", "/api/backups");
check("恢复前自动留了一份当前状态（auto）", (bl?.rows || []).some(r => r.kind === "auto"), (bl?.rows || []).map(r => r.kind).join(","));
[s, j] = await call("GET", "/api/me");
check("恢复后管理员会话仍有效", s === 200 && j?.user?.role === "admin", `${s}`);
srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 800));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`); process.exit(fails ? 1 : 0);
