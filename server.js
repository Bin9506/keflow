// Node 入口：把 Cloudflare Worker 的 fetch() 接到 HTTP 服务上
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import cron from "node-cron";
import worker from "./src/index.js";
import { D1Database } from "./adapter/db.js";
import { createStatic } from "./adapter/static.js";
import { ensureDatabase } from "./adapter/init.js";
import { scanOverdue } from "./src/messaging.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = process.env.DATA_DIR || path.join(HERE, "data");
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(HERE, "backups");
const INIT_MODE = process.env.INIT_MODE || "clean";
const MAX_BODY = 16 * 1024 * 1024;   // 上传接口单文件上限 12MB，base64 膨胀后需留余量

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const db = new D1Database(path.join(DATA_DIR, "crm.db"));
ensureDatabase(db, { mode: INIT_MODE, baseDir: HERE });

const env = {
  DB: db,
  APP_NAME: "keflow",
  ASSETS: { fetch: createStatic(path.join(HERE, "public")) },
};

/* ---- 定时任务（对应 wrangler.toml 的 triggers.crons）---- */
async function backup() {
  const stamp = new Date(Date.now() + 8 * 3600e3).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const dest = path.join(BACKUP_DIR, `crm-${stamp}.db`);
  await db.backup(dest);
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith(".db")).sort();
  for (const old of files.slice(0, Math.max(0, files.length - 30))) {
    fs.rmSync(path.join(BACKUP_DIR, old), { force: true });
  }
  console.log(`[backup] ${dest} (${fs.statSync(dest).size} bytes)`);
}

cron.schedule("10 1 * * *", async () => {
  try { await worker.scheduled({}, env); console.log("[cron] 池子流转完成"); }
  catch (e) { console.error("[cron] 池子流转失败:", e); }
}, { timezone: "Asia/Shanghai" });

cron.schedule("15 3 * * *", async () => {
  try { await backup(); } catch (e) { console.error("[cron] 备份失败:", e); }
}, { timezone: "Asia/Shanghai" });

/* 逾期提醒：每小时整点扫一遍逾期工单/节点，给负责人发消息、给主管发汇总 */
cron.schedule("0 * * * *", async () => {
  try { const r = await scanOverdue(env); if (r.issues || r.projects) console.log(`[cron] 逾期扫描 工单 ${r.issues} 项目 ${r.projects}`); }
  catch (e) { console.error("[cron] 逾期扫描失败:", e); }
}, { timezone: "Asia/Shanghai" });

/* ---- Node req -> Fetch Request ---- */
async function toRequest(req) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v == null) continue;
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else headers.set(k, v);
  }
  const url = `http://${req.headers.host || "localhost"}${req.url}`;
  const init = { method: req.method, headers };
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) { const e = new Error("请求体过大"); e.statusCode = 413; throw e; }
      chunks.push(c);
    }
    init.body = Buffer.concat(chunks);
  }
  return new Request(url, init);
}

/* ---- Fetch Response -> Node res ---- */
async function send(res, response) {
  const headers = {};
  response.headers.forEach((v, k) => { headers[k] = v; });
  const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(response.status, headers);
  if (!response.body) { res.end(); return; }
  Readable.fromWeb(response.body).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const request = await toRequest(req);
    const response = await worker.fetch(request, env, { waitUntil() {} });
    await send(res, response);
  } catch (e) {
    const status = e.statusCode || 500;
    if (status === 413) { res.writeHead(413, { "content-type": "application/json; charset=utf-8" }); return res.end(JSON.stringify({ error: "请求体过大" })); }
    console.error("[http]", e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "服务器错误: " + (e.message || e) }));
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[crm] listening on 0.0.0.0:${PORT}  db=${db.file}  mode=${INIT_MODE}`);
});

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => { console.log(`[crm] ${sig} 关闭`); server.close(() => { db.close(); process.exit(0); }); });
}
