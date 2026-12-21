// 起一个隔离测试实例（独立数据目录 + 独立端口），供浏览器验收
import { spawn } from "node:child_process";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const PORT = Number(process.env.KV2_PORT || 18830);
const dataDir = process.env.KV2_DATA || path.join(os.tmpdir(), "kv2-ui-test");
fs.mkdirSync(dataDir, { recursive: true });
spawnSync(process.execPath, ["init/init.js", "--mode", "seed"], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir }, stdio: "ignore" });

const out = fs.openSync(path.join(dataDir, "server.log"), "a");
const srv = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: { ...process.env, DATA_DIR: dataDir, BACKUP_DIR: path.join(dataDir, "bk"), PORT: String(PORT), INIT_MODE: "seed" },
  stdio: ["ignore", out, out],
  detached: true,
});
srv.unref();
fs.writeFileSync(path.join(dataDir, "pid.txt"), String(srv.pid));
console.log(JSON.stringify({ pid: srv.pid, port: PORT, dataDir }));
