-- 019 上传文件元数据：photos 记录原始文件名（PDF/DWG/DXF 下载时用于 Content-Disposition）
-- 重复执行时的 "duplicate column name" 错误由迁移执行器忽略
ALTER TABLE photos ADD COLUMN name TEXT;