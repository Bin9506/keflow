// 把 Node 内置的 node:sqlite 包装成 Cloudflare D1 的调用形状：
//   env.DB.prepare(sql).bind(...args).all() / .first() / .run() / env.DB.batch([...])
// 业务代码 src/index.js 一行都不用改。
// 用 node:sqlite 而不是 better-sqlite3：没有原生模块，镜像里不需要编译链，
// NAS 上装不了 apt 包也能构建。
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const ZERO = { duration: 0, rows_read: 0, rows_written: 0 };
const READ_SQL = /^\s*(SELECT|WITH|PRAGMA|EXPLAIN|VALUES)\b/i;

function meta(extra) {
  return { served_by: "local", served_by_region: "local", ...ZERO, ...extra };
}

class BoundStatement {
  constructor(stmt, isRead, args) {
    this.stmt = stmt;
    this.isRead = isRead;
    this.args = args;
  }
  bind(...args) {
    return new BoundStatement(this.stmt, this.isRead, args.map((v) => (v === undefined ? null : v)));
  }
  async all() {
    const t0 = Date.now();
    const rows = this.stmt.all(...this.args);
    return { results: rows, success: true, meta: meta({ duration: Date.now() - t0, rows_read: rows.length }) };
  }
  async first() {
    return this.stmt.get(...this.args) ?? null;
  }
  async run() {
    const t0 = Date.now();
    const r = this.stmt.run(...this.args);
    return {
      results: [],
      success: true,
      meta: meta({
        duration: Date.now() - t0,
        rows_written: Number(r.changes),
        changes: Number(r.changes),
        last_row_id: Number(r.lastInsertRowid),
      }),
    };
  }
  /** batch 里用：读语句出结果数组，写语句出 changes */
  exec() {
    return this.isRead ? this.stmt.all(...this.args) : this.stmt.run(...this.args);
  }
}

export class D1Database {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.raw = new DatabaseSync(file);
    this.raw.exec("PRAGMA journal_mode = WAL");
    this.raw.exec("PRAGMA foreign_keys = ON");
    this.raw.exec("PRAGMA busy_timeout = 5000");
  }

  prepare(sql) {
    return new BoundStatement(this.raw.prepare(sql), READ_SQL.test(sql), []);
  }

  /** D1 batch 是原子的：整批要么都成功，要么都不生效 */
  async batch(stmts) {
    this.raw.exec("BEGIN");
    let out;
    try {
      out = stmts.map((s) => s.exec());
      this.raw.exec("COMMIT");
    } catch (e) {
      try { this.raw.exec("ROLLBACK"); } catch { /* 忽略 */ }
      throw e;
    }
    return out.map((r) =>
      Array.isArray(r)
        ? { results: r, success: true, meta: meta({ rows_read: r.length }) }
        : {
            results: [],
            success: true,
            meta: meta({ rows_written: Number(r.changes), changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) }),
          }
    );
  }

  exec(sql) {
    this.raw.exec(sql);
  }

  tableExists(name) {
    return !!this.raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  }

  count(table) {
    return Number(this.raw.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
  }

  hasUser(username) {
    return !!this.raw.prepare("SELECT 1 FROM users WHERE username=?").get(username);
  }

  /** VACUUM INTO 生成一致性快照（目标文件不能已存在） */
  backup(dest) {
    this.raw.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return fs.statSync(dest).size;
  }

  close() {
    this.raw.close();
  }
}