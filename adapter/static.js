// 静态资源服务：承接 Cloudflare 的 [assets] 绑定和 public/_headers 的缓存规则
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

// 缓存规则（与 public/_headers 对应）：
// - 入口 HTML 每次使用前都要协商（no-cache），升级后立刻拿到新的脚本引用
// - 只有 URL 带版本参数（?v=xxx）的 JS/CSS 才给一年强缓存，版本号一变 URL 就变
// - 不带版本号的 JS/CSS 一律 no-cache，靠 ETag/304 协商，避免升级后浏览器继续用旧脚本
// - 图片等其余静态资源保持 1 天
const HTML_RE = /^\/(index\.html)?$/;
const CODE_RE = /\.(?:js|css)$/i;

function cacheFor(pathname, search) {
  if (HTML_RE.test(pathname)) return "no-cache";
  if (CODE_RE.test(pathname)) {
    const versioned = Boolean((new URLSearchParams(search || "").get("v") || "").trim());
    return versioned ? "public, max-age=31536000, immutable" : "no-cache";
  }
  return "public, max-age=86400";
}

function etagFor(stat) {
  return `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function matchesEtag(header, etag) {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((x) => x.trim() === etag);
}

export function createStatic(rootDir) {
  const ROOT = path.resolve(rootDir);

  return async function serveStatic(req) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    let url, pathname;
    try {
      url = new URL(req.url);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    const rel = pathname === "/" ? "/index.html" : pathname;
    const file = path.resolve(ROOT, "." + rel);
    // 防目录穿越：解析后的绝对路径必须仍在 public/ 内
    if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return new Response("Not Found", { status: 404 });
    }
    if (!stat.isFile()) return new Response("Not Found", { status: 404 });

    const ext = path.extname(file).toLowerCase();
    const etag = etagFor(stat);
    const headers = {
      "content-type": MIME[ext] || "application/octet-stream",
      "cache-control": cacheFor(pathname, url.search),
      "content-length": String(stat.size),
      "etag": etag,
    };
    // 协商缓存命中：no-cache 的资源未变化时返回 304，不再重复传文件内容
    if (matchesEtag(req.headers.get("if-none-match"), etag)) {
      delete headers["content-length"];
      return new Response(null, { status: 304, headers });
    }
    if (req.method === "HEAD") return new Response(null, { headers });

    return new Response(Readable.toWeb(fs.createReadStream(file)), { headers });
  };
}
