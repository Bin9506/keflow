// 上传接口冒烟测试：临时目录 seed → 起 server.js → 登录 → 图片 / PDF / DWG / DXF 上传与下载。
// 用法：node scripts/smoke_upload.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const freePort = () => new Promise((resolve, reject) => {
  const sock = net.createServer();
  sock.once("error", reject);
  sock.listen(0, "127.0.0.1", () => { const port = sock.address().port; sock.close(() => resolve(port)); });
});
const PORT = await freePort();
const B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "keflow-smoke-upload-"));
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

// 1. 初始化 seed 库
const init = spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR }, encoding: "utf8" });
if (init.status !== 0) { console.error(init.stderr || init.stdout); process.exit(1); }
const acc = fs.readFileSync(path.join(DATA_DIR, "初始账号.txt"), "utf8");
const pw = (u) => acc.split("\n").find((l) => l.startsWith(u + "\t"))?.split("\t")[1];
if (!pw("laoban")) { console.error("初始账号.txt 缺少 laoban"); process.exit(1); }

// 2. 启动服务，等 /api/health
const srv = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, DATA_DIR, BACKUP_DIR, PORT: String(PORT), INIT_MODE: "seed" }, stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", () => {}); srv.stderr.on("data", (d) => process.stderr.write(d));
srv.on("error", (e) => { console.error("服务启动失败: " + e.message); process.exit(1); });
let healthy = false;
for (let i = 0; i < 60 && !healthy; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try { healthy = (await fetch(B + "/api/health")).ok; } catch {}
}
if (!healthy) { srv.kill(); console.error("服务未能就绪"); process.exit(1); }

let cookie = "";
const login = async (u, pass) => {
  const r = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: u, password: pass }) });
  const sc = r.headers.getSetCookie?.();
  if (sc?.length) cookie = sc[0].split(";")[0];
  return r.status;
};
const uploadJson = async (data, name) => {
  const r = await fetch(B + "/api/upload", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ data, name, cid: 2 }) });
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const uploadForm = async (bytes, filename, type) => {
  const fd = new FormData();
  fd.append("file", new File([bytes], filename, { type }));
  fd.append("cid", "2");
  const r = await fetch(B + "/api/upload", { method: "POST", headers: { cookie }, body: fd });
  let j = null; try { j = await r.json(); } catch {}
  return [r.status, j];
};
const get = (p) => fetch(B + p, { headers: { cookie } });
const fnameOf = (cd) => {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd || "");
  if (star) { try { return decodeURIComponent(star[1]); } catch {} }
  return /filename="([^"]*)"/i.exec(cd || "")?.[1] || "";
};

check("老板登录", (await login("laoban", pw("laoban"))) === 200);

/* ---------- 图片（JSON base64，前端 upPhoto 走法） ---------- */
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
let [s, j] = await uploadJson("data:image/png;base64," + png, "pixel.png");
check("上传 1×1 PNG 返回 200 与 key", s === 200 && !!j?.key, `${s} ${j?.error || ""}`); const pngKey = j?.key;
let r = await get("/api/file?key=" + encodeURIComponent(pngKey));
check("PNG 下载 content-type 为 image/png", r.status === 200 && (r.headers.get("content-type") || "").startsWith("image/png"), `${r.status} ${r.headers.get("content-type")}`);
check("PNG 为 inline", (r.headers.get("content-disposition") || "").startsWith("inline"), r.headers.get("content-disposition") || "");
check("PNG 带 nosniff", (r.headers.get("x-content-type-options") || "") === "nosniff", r.headers.get("x-content-type-options") || "");
const pngBytes = Buffer.from(await r.arrayBuffer());
check("PNG 内容非空", pngBytes.length > 0, `${pngBytes.length} bytes`);

/* ---------- PDF（FormData，前端方案版本走法） ---------- */
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n", "binary");
[s, j] = await uploadForm(pdf, "方案.pdf", "application/pdf");
check("上传最小 PDF 返回 200 与 key", s === 200 && !!j?.key, `${s} ${j?.error || ""}`); const pdfKey = j?.key;
r = await get("/api/file?key=" + encodeURIComponent(pdfKey));
check("PDF 下载 content-type 为 application/pdf", r.status === 200 && (r.headers.get("content-type") || "").startsWith("application/pdf"), `${r.status} ${r.headers.get("content-type")}`);
check("PDF 为 inline（可新标签预览）", (r.headers.get("content-disposition") || "").startsWith("inline"), r.headers.get("content-disposition") || "");

/* ---------- DWG（octet-stream + 中文名） ---------- */
const dwg = Buffer.from("AC1027 smoke dwg payload", "binary");
[s, j] = await uploadForm(dwg, "平面图.dwg", "application/octet-stream");
check("上传 DWG（octet-stream + 文件名）返回 200", s === 200 && !!j?.key, `${s} ${j?.error || ""}`); const dwgKey = j?.key;
r = await get("/api/file?key=" + encodeURIComponent(dwgKey));
const cd = r.headers.get("content-disposition") || "";
check("DWG 下载为 attachment", cd.startsWith("attachment"), cd);
check("DWG 下载文件名正确", fnameOf(cd) === "平面图.dwg", cd);
check("DWG 下载 content-type 为 application/octet-stream", (r.headers.get("content-type") || "").startsWith("application/octet-stream"), r.headers.get("content-type") || "");
const mr = await get("/api/file?key=" + encodeURIComponent(dwgKey) + "&meta=1");
const mj = await mr.json().catch(() => null);
check("文件 meta 返回 mime 与原名", mr.status === 200 && mj?.mime === "application/octet-stream" && mj?.name === "平面图.dwg", `${mr.status} ${JSON.stringify(mj)}`);

/* ---------- DXF ---------- */
const dxf = Buffer.from("0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n", "binary");
[s, j] = await uploadForm(dxf, "平面图.dxf", "application/dxf");
check("上传 DXF（application/dxf）返回 200", s === 200 && !!j?.key, `${s} ${j?.error || ""}`); const dxfKey = j?.key;
r = await get("/api/file?key=" + encodeURIComponent(dxfKey));
check("DXF 下载为 attachment", (r.headers.get("content-disposition") || "").startsWith("attachment"), r.headers.get("content-disposition") || "");

/* ---------- 非法类型 ---------- */
[s, j] = await uploadForm(Buffer.from("hello", "binary"), "note.txt", "text/plain");
check("上传 .txt 返回 400「不支持的文件类型」", s === 400 && /不支持的文件类型/.test(j?.error || ""), `${s} ${j?.error || ""}`);

/* ---------- 超限 ---------- */
const big = "A".repeat(16 * 1024 * 1024 + 64); // 解码约 12MB + 48B
[s, j] = await uploadJson(big, "big.png");
check("超大 base64 返回 413", s === 413, `${s} ${j?.error || ""}`);

srv.kill();
await new Promise((r2) => srv.once("exit", r2));
console.log(fails ? `\n失败 ${fails} 项` : `\n全部通过 ${passes} 项`);
process.exit(fails ? 1 : 0);