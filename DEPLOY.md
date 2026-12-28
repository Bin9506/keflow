# 部署说明（Rust 版）

## 启动

```bash
docker compose up -d --build
```

- 端口：宿主机 `8788` → 容器 `8787`，在 `docker-compose.yml` 里改。
- 数据：`./data`（`crm.db` 和上传的文件）；备份：`./backups`（每天 03:15 自动快照）。
- `INIT_MODE=clean`（默认）空库启动，初始账号写在 `data/初始账号.txt`；`INIT_MODE=seed` 载入演示数据。
- 默认用国内镜像源拉基础镜像；其他地区可设置 `BUILD_IMAGE=rust:1-bookworm`、`BASE_IMAGE=debian:bookworm-slim`。

机器内存小、不想在上面编译：在别处编出 x86_64 二进制放到 `dist/keflow`（需要 glibc ≥ 2.34），然后 `DOCKERFILE=Dockerfile.prebuilt docker compose up -d --build`。

## 升级

1. 先备份：复制 `data/crm.db`（或在页面「设置」里手动备份 / 导出全部数据）。
2. 拉新代码，`docker compose up -d --build`。同一个容器名、端口、`data` 目录，原地升级。
3. 数据库迁移在启动时自动执行。

`data/` 和 `backups/` 不要删，账号和客户都在里面。

## 恢复

停容器，把备份文件覆盖回 `data/crm.db`（同时删掉 `crm.db-wal`、`crm.db-shm`），再启动。也可以在页面「设置」里从备份或导出的 `.kfdata` 恢复；管理员账号的登录不会被导入覆盖。
