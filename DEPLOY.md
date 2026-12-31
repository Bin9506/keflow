# 部署说明（Rust 版）

## 启动

```bash
docker compose up -d --build
```

- 端口：宿主机 `8788` → 容器 `8787`，在 `docker-compose.yml` 里改。
- 数据：`./data`（`crm.db` 和上传的文件）；备份：`./backups`（每天 03:15 自动快照）。
- `INIT_MODE=clean`（默认）空库启动，初始账号写在 `data/初始账号.txt`（管理员 `admin` 初始口令为 `password`，其他账号为 `123456`）；`INIT_MODE=seed` 载入演示数据。
- 默认用国内镜像源拉基础镜像；其他地区可设置 `BUILD_IMAGE=rust:1-bookworm`、`BASE_IMAGE=debian:bookworm-slim`。

机器内存小、不想在上面编译：在别处编出 x86_64 二进制放到 `dist/keflow`（需要 glibc ≥ 2.34），然后 `DOCKERFILE=Dockerfile.prebuilt docker compose up -d --build`。

## 直接用现成镜像

不想在机器上编译，可以直接拉 GitHub 上构建好的镜像（x86_64）：

```bash
mkdir -p keflow/data keflow/backups && cd keflow
docker run -d --name keflow --restart unless-stopped -p 8788:8787 -v "$PWD/data:/data" -v "$PWD/backups:/backups" ghcr.io/bin9506/keflow:latest
```

用 compose 的写法（在同一个目录里存成 `docker-compose.yml`，然后 `docker compose up -d`）：

```yaml
services:
  crm:
    image: ghcr.io/bin9506/keflow:latest
    container_name: keflow
    ports:
      - "8788:8787"
    environment:
      TZ: Asia/Shanghai
      INIT_MODE: clean
    volumes:
      - ./data:/data
      - ./backups:/backups
    restart: unless-stopped
```

- 首次启动是空系统，初始账号写在 `data/初始账号.txt`（管理员 `admin` 初始口令为 `password`，其他账号为 `123456`）。登录后立即改掉初始口令并删除这个文件，开放公网之前先改完。
- 升级：`docker pull ghcr.io/bin9506/keflow:latest`，删掉旧容器后用同一条命令重新启动（compose 则 `docker compose pull && docker compose up -d`）。`data/` 和 `backups/` 不动，数据库迁移在启动时自动执行。升级前先备份 `data/crm.db`。
- `data`、`backups` 两个目录要先建好：群晖等系统不会自动创建挂载目录，缺了容器起不来。
- 首次启动要初始化数据库，大约二十秒后 `http://<服务器IP>:8788` 才能打开。
- 拉取慢或拉不动时，可以给 Docker 配置代理，或者把镜像地址里的 `ghcr.io` 换成第三方加速地址，例如 `ghcr.nju.edu.cn/bin9506/keflow:latest`（南京大学镜像站，内容相同；第三方服务，不保证一直可用）。

## 升级

1. 先备份：复制 `data/crm.db`（或在页面「设置」里手动备份 / 导出全部数据）。
2. 拉新代码，`docker compose up -d --build`。同一个容器名、端口、`data` 目录，原地升级。
3. 数据库迁移在启动时自动执行。

`data/` 和 `backups/` 不要删，账号和客户都在里面。

## 恢复

停容器，把备份文件覆盖回 `data/crm.db`（同时删掉 `crm.db-wal`、`crm.db-shm`），再启动。也可以在页面「设置」里从备份或导出的 `.kfdata` 恢复；管理员账号的登录不会被导入覆盖。
