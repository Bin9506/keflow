# keflow CRM（Rust 版）

当前版本：**v2.15**（2026-12-27）

门店客户全流程管理：客户池 → 跟进 → 报价 → 收款 → 合同 → 精尺 → 交付 → 统计，自带角色权限、公共池/蓄水池认领、全量导出导入、每日自动备份。一个容器跑起来就能用，数据是单个 SQLite 文件，不依赖外部数据库或云服务。

后端从 v2.4 之后由 Node 改写为 Rust（接口、数据库、前端不变）。

## 快速开始

### 直接拉镜像（不用编译）

```bash
mkdir -p keflow/data keflow/backups && cd keflow
docker run -d --name keflow --restart unless-stopped -p 8788:8787 -v "$PWD/data:/data" -v "$PWD/backups:/backups" ghcr.io/bin9506/keflow:latest
cat data/初始账号.txt        # 首次启动自动生成的登录账号
```

镜像是 x86_64（amd64）的，每次 main 更新由 GitHub Actions 自动构建；要固定版本把 `latest` 换成版本号，例如 `ghcr.io/bin9506/keflow:v2.15`。首次启动要初始化数据库，等二十秒左右再打开。更多写法（compose、升级、拉取慢怎么办）见 [DEPLOY.md](DEPLOY.md)。

### 从源码构建

```bash
git clone https://github.com/Bin9506/keflow.git
cd keflow
docker compose up -d --build
cat data/初始账号.txt        # 首次启动自动生成的登录账号
```

浏览器打开 `http://<服务器IP>:8788`（管理员 `admin` 初始口令为 `password`，其他账号为 `123456`，均写在 `data/初始账号.txt`）。登录后立即改掉初始口令并删除 `data/初始账号.txt`，开放公网之前先改完。

想先看演示数据：`INIT_MODE=seed docker compose up -d --build`（数据全部是脚本随机编的，不含真实客户；演示账号口令见 seed 说明，仅供本地试看）。

部署、升级、备份恢复见 [DEPLOY.md](DEPLOY.md)。

## 目录

```
├─ Cargo.toml / Cargo.lock   Rust 工程
├─ src/                      后端（Rust）
├─ public/                   前端单页（原生 HTML/JS）
├─ schema.sql                表结构
├─ seed.sql                  演示数据（INIT_MODE=seed 时使用）
├─ migrations/               增量数据库迁移（启动时自动执行）
├─ Dockerfile                两段式构建：容器内编译
├─ Dockerfile.prebuilt       直接用已编译好的二进制（dist/keflow）
├─ docker-compose.yml        端口、卷、初始化模式
├─ .github/workflows/        自动构建并发布镜像到 ghcr.io
├─ precompress.py            改完前端后可选执行：给 public/ 生成 .br/.gz 预压缩件（需要 python3 + brotli）
├─ DESIGN.md                 界面设计数值
├─ PORTING.md / PROGRESS.md  改写笔记与版本记录（文中 node-ref/ 指原 Node 版源码，work/ 下的测试脚本不在本仓库）
```

## 技术栈

Rust（单个约 7 MB 的二进制，内存约 15 MB）+ SQLite、原生 HTML/JS 前端、docker-compose。
