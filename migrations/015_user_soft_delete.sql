-- 015 账号软删除标记：点「删除」后从人员列表移除（保留行以维持历史引用），与「停用」区分
ALTER TABLE users ADD COLUMN deleted_at TEXT;
