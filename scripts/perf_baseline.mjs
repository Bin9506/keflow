// 第八阶段：接口与静态资源耗时基线（本机 Node 直连，不含网络）；结果记录到 docs/TEST_REPORT.md
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { fileURLToPath } from "node:url";
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18863, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-perf-"));
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp }, stdio: "ignore" });
const acc = fs.readFileSync(path.join(tmp, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR: tmp, BACKUP_DIR: path.join(tmp, "bk"), PORT: String(PORT), INIT_MODE: "seed" }, stdio: "ignore" });
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) { await new Promise((r) => setTimeout(r, 500)); try { healthy = (await fetch(B + "/api/health")).ok; } catch {} }
if (!healthy) { srv.kill(); process.exit(1); }
let cookie = "";
const r0 = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "laoban", password: pw("laoban") }) });
cookie = r0.headers.getSetCookie()[0].split(";")[0];
const timeIt = async (p) => { const t = []; for (let i = 0; i < 6; i++) { const a = performance.now(); const r = await fetch(B + p, { headers: { cookie } }); await r.arrayBuffer(); if (i) t.push(performance.now() - a); } t.sort((a, b) => a - b); return Math.round(t[Math.floor(t.length / 2)] * 10) / 10; };
const rows = [["GET /api/me?dash=1", await timeIt("/api/me?dash=1")], ["GET /api/dashboard", await timeIt("/api/dashboard")], ["GET /api/customers", await timeIt("/api/customers")], ["GET /api/stats?range=all", await timeIt("/api/stats?range=all")], ["GET /api/projects?scope=mine", await timeIt("/api/projects?scope=mine")], ["GET / (HTML)", await timeIt("/")], ["GET /app.js", await timeIt("/app.js")]];
console.log("| 请求 | 中位耗时 ms |\n|---|---|"); for (const [n, ms] of rows) console.log(`| ${n} | ${ms} |`);
const slow = rows.filter(([, ms]) => ms > 2000);
srv.kill("SIGKILL"); await new Promise((r) => setTimeout(r, 500));
console.log(slow.length ? `超过 2s 目标：${slow.map(x => x[0]).join(", ")}` : "全部请求在 2s 目标内"); process.exit(slow.length ? 1 : 0);
