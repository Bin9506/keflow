# 部署指南（Docker）

## 环境要求

- Docker 24+ 与 docker compose v2（`docker compose version` 能执行）
- 1 核 / 1 GB 内存即可；数据存在宿主机目录，容器可以随时重建

## 首次部署

```bash
git clone https://github.com/Bin9506/keflow.git
cd keflow
docker compose up -d --build      # 首次要拉基础镜像，视网络 1～5 分钟
docker compose ps                 # STATUS 应为 Up (healthy)
cat data/初始账号.txt              # 首次启动自动生成的登录账号
```

浏览器打开 `http://<服务器IP>:8787`，用 `初始账号.txt` 里的账号登录，首次登录强制改密码。

> `data/初始账号.txt` 只在数据库为空时生成一次，之后不会再变。请改完密码后把它删掉或妥善保管。

## 配置

| 配置 | 默认 | 说明 |
|---|---|---|
| 端口 | `8787:8787` | 改 `docker-compose.yml` 的 `ports` 左边 |
| `INIT_MODE` | `clean` | `clean` 空业务库；`seed` 带 128 位虚构演示客户（仅验收用） |
| `BASE_IMAGE` | `docker.m.daocloud.io/library/node:24-bookworm-slim` | 国内镜像源；海外可设为 `node:24-bookworm-slim` |
| 卷 `./data` | | 主数据库 `crm.db`，**必须保留** |
| 卷 `./backups` | | 每日自动备份，保留 30 份 |

改 `INIT_MODE`：复制 `.env.example` 为 `.env` 修改，然后停容器、清空 `data/`、重新 `up -d --build`（清空 `data/` 会丢掉全部数据，仅首次部署时这么做）。

## 数据库迁移

带 `migrations/NNN_xxx.sql` 的版本启动时会自动执行还没跑过的迁移（`PRAGMA user_version` 记录进度），升级前照常备份 `data/crm.db` 即可。回退代码不会撤销已执行的迁移；需要回退数据库时用升级前的备份覆盖（见下节）。

照片以 base64 存在数据库里（单张 ≤ 1.2 MB），所以备份 `crm.db` 就等于备份了全部照片。

## 交付流程配置

交付项目按「阶段流程」推进，流程在管理页配置，不用改代码：

- **阶段**：可增删改阶段名称与顺序，并设置每个阶段的默认岗位（推进到该阶段时，未指定负责人就落到该岗位）。
- **确认图纸**：可设置某阶段推进前是否必须已有确认的图纸版本。
- **问题单类型**：售后 / 补件等问题单的类型及默认处理岗位。
- **载入推荐模板**：一键创建 方案 / 深化 / 五金 / 管家 四个岗位并套用推荐流程。

修改流程只影响之后新建的项目；进行中的项目保留它创建时的流程，不会被中途改动。
## 更新版本

```bash
cd keflow
git pull
docker compose up -d --build
```

数据在 `data/` 卷里，重建容器不影响。

## 备份与恢复

- 自动：每天 03:15 把数据库快照写到 `backups/crm-<时间>.db`，保留最近 30 份
- 手动：管理页「立即备份」，或直接复制 `data/crm.db`（建议先 `docker compose stop`）
- 恢复：`docker compose stop` → 用备份文件覆盖 `data/crm.db`，同时删掉 `data/crm.db-wal`、`data/crm.db-shm` → `docker compose start`

## 常用命令

```bash
docker compose logs -f --tail=100 crm      # 日志
curl -s http://127.0.0.1:8787/api/health   # 健康检查
docker compose down                        # 停止（数据保留）
```

## 常见问题

- **拉不到基础镜像**：compose 默认走国内镜像源；海外服务器可在 `.env` 里设 `BASE_IMAGE=node:24-bookworm-slim`
- **端口被占用**：改 `docker-compose.yml` 的 `ports`，例如 `"8080:8787"`
- **忘了密码**：让老板或系统管理员在「管理 → 账号」里重置；如果连管理员都登不进去，停容器后删除 `data/crm.db` 重新初始化（会清空数据，先备份）
- **放公网**：建议前面加一层 HTTPS 反向代理（Nginx / Caddy / Cloudflare Tunnel），并在登录后尽快改掉初始密码
