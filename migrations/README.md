# 数据库迁移

- 文件名 `NNN_说明.sql`，序号递增；容器启动时自动执行未跑过的（`PRAGMA user_version` 记录进度）
- 必须可重复执行：建表用 `IF NOT EXISTS`；"duplicate column name" 会被忽略，其它错误会中止启动
- 新库也会执行一遍（在 `schema.sql` 之后），所以新表也可以只写在这里，`schema.sql` 不必同步
- Cloudflare Worker 版：手动按序执行 `wrangler d1 execute <db> --remote --file=migrations/NNN_xxx.sql`
