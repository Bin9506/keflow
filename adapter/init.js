// 数据库初始化：
//   clean -> 建表 + 6 个登录账号（5 员工 + 系统管理员 admin），业务数据为空
//   seed  -> 建表 + 演示数据（128 位虚构客户、12 个账号，scripts/gen_seed.py 生成），仅用于演示/验收
// 首次启动（users 表为空）时生成初始账号，口令写入 data/初始账号.txt。
// clean（正式）：每账号随机口令 + must_change=1（登录后提示改密）；seed（演示）：统一 123456。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ACCOUNTS = [
  [1, "laoban", "老板", "owner"],
  [2, "dianzhang", "店长", "manager"],
  [3, "zhangsan", "张三", "sales"],
  [4, "lisi", "李四", "sales"],
  [5, "wangwu", "王五", "sales"],
  [6, "admin", "系统管理员", "owner"],
];
// 演示模式（INIT_MODE=seed）额外建的岗位账号，名字都是编的；id 与 scripts/gen_seed.py 对应
const DEMO_ACCOUNTS = [
  [7, "chenxi", "陈曦", "sales"],
  [8, "linyue", "林悦", "sales"],
  [9, "zhouhang", "周航", "sales"],
  [10, "suqi", "苏琪", "scheme"],
  [11, "guyan", "顾岩", "detail"],
  [12, "hejing", "何静", "finance"],
];
const CHARS = "abcdefghjkmnpqrstuvwxyz23456789"; // 去掉易混的 0/o/1/l/i
const b64 = (b) => b.toString("base64");
const hashPw = (pw, salt) => b64(crypto.pbkdf2Sync(pw, salt, 100000, 32, "sha256"));
const nowCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().replace(/\.\d+Z$/, "+08:00");

/** 与 src/index.js 的 hashPw 同算法（PBKDF2-SHA256, 100000 次, 32 字节） */
function createAccounts(db, mode) {
  const stmt = db.raw.prepare(
    "INSERT INTO users(id,username,name,role,pass_hash,salt,must_change,active,created_at) VALUES (?,?,?,?,?,?,?,1,?)");
  const seed = mode === "seed";
  const lines = [seed
    ? "# 演示账号（口令都是 123456，仅用于演示，不要用于正式环境）"
    : "# 初始账号（随机口令，登录后立即修改，改完删除本文件；开放公网端口前先改完）", ""];
  const list = seed ? [...ACCOUNTS, ...DEMO_ACCOUNTS] : ACCOUNTS;
  for (const [id, username, name, role] of list) {
    // 正式模式随机口令，避免公开仓库里人人知道的默认口令被扫端口登录
    const pw = seed ? "123456"
      : Array.from({ length: 12 }, () => CHARS[crypto.randomInt(CHARS.length)]).join("");
    const salt = crypto.randomBytes(16);
    stmt.run(id, username, name, role, hashPw(pw, salt), b64(salt), seed ? 0 : 1, nowCN());
    lines.push(`${username}\t${pw}\t${name}\t${role}`);
  }
  const file = path.join(path.dirname(db.file), "初始账号.txt");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  console.log(`[init] 已生成 ${list.length} 个初始账号，口令见 ${file}`);
}

export function ensureDatabase(db, { mode = "clean", baseDir }) {

  const read = (p) => fs.readFileSync(path.resolve(baseDir, p), "utf8");

  if (!db.tableExists("users")) db.exec(read("schema.sql"));

  migrate(db, baseDir);

  if (mode === "seed" && db.count("customers") === 0) db.exec(read("seed.sql"));

  if (db.count("users") === 0) createAccounts(db, mode);

  // 人事：确保每个账号都有员工档案 + 主角色（默认账号创建晚于迁移 004 时补回填）
  if (db.tableExists("employees")) {
    try {
      db.raw.exec(`INSERT OR IGNORE INTO user_roles(user_id, role_key)
        SELECT id, role FROM users WHERE role IS NOT NULL AND role <> ''`);
      db.raw.exec(`INSERT OR IGNORE INTO employees(employee_no, name, user_id, position, status, created_at, updated_at)
        SELECT 'E' || printf('%04d', u.id), u.name, u.id,
          CASE u.role
            WHEN 'owner' THEN '老板' WHEN 'manager' THEN '店长' WHEN 'sales' THEN '销售'
            WHEN 'scheme' THEN '方案' WHEN 'detail' THEN '深化' WHEN 'hw' THEN '后端'
            WHEN 'butler' THEN '交付' WHEN 'gm' THEN '总经理' WHEN 'admin' THEN '系统管理员'
            ELSE COALESCE(NULLIF(u.role, ''), '') END,
          CASE WHEN u.active = 1 THEN 'active' ELSE 'leave' END,
          u.created_at, u.created_at
        FROM users u
        WHERE NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id)`);
    } catch { /* 回填失败不影响启动 */ }
  }
}

/**
 * 增量迁移：按文件名序号执行 migrations/NNN_xxx.sql，用 PRAGMA user_version 记录已执行到的序号。
 * 新库也会跑一遍（schema.sql 建完表之后），所以迁移脚本必须可重复执行：
 * 建表用 IF NOT EXISTS；加列的 "duplicate column name" 错误会忽略，其它错误照常抛出。
 * Cloudflare 版没有本文件，用 wrangler d1 execute --file=migrations/NNN_xxx.sql 手动按序执行。
 */
export function migrate(db, baseDir) {
  const dir = path.join(baseDir, "migrations");
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => /^\d+.*\.sql$/.test(f)).sort();
  const done = [];
  let v = Number(db.raw.prepare("PRAGMA user_version").get().user_version);
  for (const f of files) {
    const n = Number(f.match(/^(\d+)/)[1]);
    if (n <= v) continue;
    const sql = fs.readFileSync(path.join(dir, f), "utf8");
    for (const stmt of sql.split(/;\s*(?:\r?\n|$)/).map((s) => s.replace(/^[ \t]*--.*$/gm, "").trim()).filter(Boolean)) {
      try { db.raw.exec(stmt); }
      catch (e) { if (!/duplicate column name|already exists/i.test(e.message)) throw new Error(`${f}: ${e.message}`); }
    }
    db.raw.exec(`PRAGMA user_version=${n}`);
    v = n;
    done.push(f);
    console.log(`[migrate] ${f}`);
  }
  return done;
}
