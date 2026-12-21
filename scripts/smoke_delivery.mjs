// 交付模块接口冒烟测试：临时目录初始化 seed → 起 server.js → 逐项调用接口。
// 用法：node scripts/smoke_delivery.mjs   （CI 中由 .github/workflows/docker.yml 的 smoke-api job 调用）
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18799;
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-smoke-"));
const DATA_DIR = tmp;
const BACKUP_DIR = path.join(tmp, "bk");

let fails = 0, passes = 0;
const check = (name, cond, detail = "") => {
  if (cond) passes++; else fails++;
  console.log(`${cond ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
};
const cleanup = () => { for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); return; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); } } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));

// 1. 初始化
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 2. 启动服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", () => {}); srv.stderr.on("data", (d) => process.stderr.write(d));
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try { healthy = (await fetch(B + "/api/health")).ok; } catch {}
}
if (!healthy) { srv.kill(); console.error("服务未能就绪"); process.exit(1); }

let cookie = "";
const call = async (mth, p, body, headers = {}) => {
  const r = await fetch(B + p, { method: mth, headers: { "content-type": "application/json", cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const login = async (u) => { cookie = ""; const [s] = await call("POST", "/api/login", { username: u, password: pw(u) }); return s === 200; };

let s, j;
check("老板登录", await login("laoban"));
[s, j] = await call("GET", "/api/workflow"); check("读取流程配置", s === 200 && j.workflow.stages.length >= 2, `${s} ${j?.workflow?.stages?.length} 阶段`);
[s, j] = await call("POST", "/api/workflow/template"); check("载入推荐模板（建岗位）", s === 200, JSON.stringify(j?.created));

// 项目
const idem = "smoke-" + Date.now();
[s, j] = await call("POST", "/api/customers/1/projects", { name: "厨房订单", install_address: "梧桐苑 3-501", owner_id: 1 }, { "idem-key": idem });
check("创建项目", s === 200 && j.ok, `${s} ${j?.error || ""}`); const pid = j.id;
[s, j] = await call("POST", "/api/customers/1/projects", { name: "厨房订单", install_address: "梧桐苑 3-501", owner_id: 1 }, { "idem-key": idem });
check("重复提交不生成第二单", s === 200 && j.duplicate === true && j.id === pid);
[s, j] = await call("POST", "/api/customers/1/projects", { name: "", install_address: "x", owner_id: 1 }); check("缺名称被拒", s === 400);
[s, j] = await call("POST", "/api/customers/1/projects", { name: "第二单", install_address: "x", owner_id: 1 }); check("同一客户第二单", s === 200 && j.id !== pid);

[s, j] = await call("GET", `/api/projects/${pid}`); check("项目详情", s === 200 && !!j.project && !!j.workflow, `${s}`);
const firstStage = j.workflow.stages[0].key, secondStage = j.workflow.stages[1].key;
[s, j] = await call("GET", "/api/projects?scope=mine"); check("我的进行中列表", s === 200 && j.rows.length === 2, `${s} ${j.rows?.length} 行`);
[s, j] = await call("GET", "/api/projects?scope=mine&q=厨房"); check("搜索", s === 200 && j.rows.length === 1);
[s, j] = await call("GET", "/api/customers/1"); check("客户详情带交付项目", s === 200 && j.customer.projects.length === 2, `${j.customer?.projects?.length} 个`);

// 阶段
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: secondStage, reason: "测试推进（跳交接）" }); check("阶段推进（带原因，老板更正权限）", s === 200, j?.error);
[s, j] = await call("GET", `/api/projects/${pid}`); check("负责人默认=项目负责人", j.project.stage === secondStage && j.project.assignee_id === 1, `assignee=${j.project?.assignee_id}`);
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: firstStage }); check("回退缺原因被拒", s === 400, j?.error);
[s, j] = await call("POST", `/api/projects/${pid}/stage`, { to: firstStage, reason: "点错了" }); check("有原因回退成功", s === 200, j?.error);

// 图纸
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
[s, j] = await call("POST", "/api/upload", { data: "data:image/png;base64," + png, cid: 1 }); check("上传 1x1 png", s === 200 && !!j.key, `${s} ${j?.error || ""}`); const key = j.key;
[s, j] = await call("POST", `/api/projects/${pid}/drawings`, { key }); check("发布图纸 V1", s === 200 && j.version === 1, j?.error);
[s, j] = await call("POST", `/api/projects/${pid}/drawings`, { key }); check("V2 缺原因被拒", s === 400, j?.error);
[s, j] = await call("POST", `/api/projects/${pid}/drawings`, { key, note: "改了柜体深度" }); check("发布图纸 V2", s === 200 && j.version === 2, j?.error);
[s, j] = await call("GET", `/api/projects/${pid}`); check("两个图纸版本都保留", Array.isArray(j.attachments) && j.attachments.length === 2 && j.attachments[0].version === 2 && j.attachments[1].version === 1);

// 节点与资料
[s, j] = await call("POST", `/api/projects/${pid}/nodes`, { kind: "install", planned_at: "2026-12-20", note: "长板走楼梯" }); check("登记安装计划", s === 200, j?.error);
[s, j] = await call("POST", `/api/projects/${pid}/nodes`, { kind: "shipping" }); check("计划/实际都空被拒", s === 400);
[s, j] = await call("PATCH", `/api/projects/${pid}`, { due_date: "2026-12-30", handover_note: "业主周末在家" }); check("编辑资料", s === 200, j?.error);

// 销售权限
let salesU = null;
for (const u of ["zhangsan", "lisi", "wangwu"]) { if (!pw(u)) continue; await login(u); const [, r] = await call("GET", "/api/projects?scope=mine"); if (r.rows.length === 0) { salesU = u; break; } }
check("找到不拥有该客户的销售", !!salesU, salesU || "");
[s, j] = await call("GET", "/api/projects?scope=all"); check("销售 scope=all 被拒 403", s === 403, `${s}`);
[s, j] = await call("GET", `/api/projects/${pid}`); check("销售直接访问他人项目 404", s === 404, `${s}`);
[s, j] = await call("PATCH", `/api/projects/${pid}`, { name: "x" }); check("销售 PATCH 他人项目 404", s === 404, `${s}`);
[s, j] = await call("PUT", "/api/workflow", { stages: [{ name: "A" }, { name: "B" }] }); check("销售改流程 403", s === 403, `${s}`);

srv.kill();
await new Promise((r) => srv.once("exit", r));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);

