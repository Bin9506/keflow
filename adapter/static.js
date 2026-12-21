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

// 对应 public/_headers 的三条规则
const CACHE_RULES = [
  [/^\/(index\.html)?$/, "public, max-age=0, s-maxage=300, stale-while-revalidate=86400, stale-if-error=86400"],
  [/^\/app\.js(\?.*)?$/, "public, max-age=31536000, immutable"],
];

function cacheFor(pathname) {
  for (const [re, v] of CACHE_RULES) if (re.test(pathname)) return v;
  return "public, max-age=86400";
}

export function createStatic(rootDir) {
  const ROOT = path.resolve(rootDir);

  return async function serveStatic(req) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url).pathname);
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
    const headers = {
      "content-type": MIME[ext] || "application/octet-stream",
      "cache-control": cacheFor(pathname),
      "content-length": String(stat.size),
    };
    if (req.method === "HEAD") return new Response(null, { headers });

    return new Response(Readable.toWeb(fs.createReadStream(file)), { headers });
  };
}
