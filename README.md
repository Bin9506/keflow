# keflow CRM（容器版）

当前版本：**v2.4**（2026-12-21）

门店客户全流程管理：客户池 → 跟进 → 报价 → 收款 → 交付 → 统计，自带角色权限、公海池自动流转、每日自动备份。手机优先的单页前端，一个容器跑起来就能用，不依赖任何外部数据库或云服务。

## 快速开始

```bash
git clone https://github.com/Bin9506/keflow.git
cd keflow
docker compose up -d --build
cat data/初始账号.txt        # 首次启动自动生成的 6 个登录账号
```

浏览器打开 `http://<服务器IP>:8787`，用上面的账号登录（正式模式每账号随机口令），登录后立即改掉并删除 `data/初始账号.txt`；开放公网端口前先改完。

详细步骤、配置项、备份与恢复见 [DEPLOY.md](DEPLOY.md)。

## 演示数据

想先看效果，用演示模式启动（`.env` 里写 `INIT_MODE=seed`，或 `INIT_MODE=seed docker compose up -d --build`）：

- 128 位客户、约 8 个月的跟进 / 报价 / 收款 / 交付记录，**全部是脚本随机编的**（`scripts/gen_seed.py`，固定随机种子），不含任何真实客户。
- 12 个账号，口令都是 `123456`：`admin`（管理员）、`dianzhang`（店长）、销售 `zhangsan` `lisi` `wangwu` `chenxi` `linyue` `zhouhang`、方案 `suqi`、深化 `guyan`、财务 `hejing`，另有旧的 `laoban`。
- 正式使用请用 `INIT_MODE=clean`（空库，初始账号为随机口令），登录后马上改掉。

完整更新记录见页面右上角头像 →「更新日志」。

## 功能

- 客户：录入 / 导入 / 公海池 / 回收站，按阶段、渠道、意向、标签筛选
- 跟进：跟进记录、下次跟进提醒、超期未跟进自动掉入公海
- 报价 → 收款 → 交付：金额、欠款、交付进度一条线
- 统计：客户漏斗、成交与回款、员工业绩
- 交付项目：客户签约后创建，阶段流程可配置，节点记录、确认图纸版本、送货安装计划与实际
- 权限：老板 / 店长 / 销售 / 自定义角色，操作有审计日志
- 备份：每天 03:15 自动快照到 `backups/`，保留 30 份；也可在管理页手动备份

## 目录

```
├─ docker-compose.yml   端口、卷、初始化模式
├─ Dockerfile           Node 24 单阶段构建，无原生模块
├─ server.js            HTTP 入口：/api/* → Worker，其余 → 静态文件
├─ src/index.js         后端业务逻辑（与 Cloudflare Worker 版共用）
├─ src/projects.js       交付项目、阶段、图纸、节点接口
├─ adapter/             把 node:sqlite 包装成 D1 调用形状；静态资源；初始化
├─ public/              前端单页
├─ public/admin_workflow.js  交付流程管理页脚本
├─ schema.sql           表结构
├─ seed.sql             演示数据（INIT_MODE=seed 时使用）
├─ migrations/          增量数据库迁移
└─ scripts/             生成演示数据、本地验收脚本、smoke_delivery.mjs（接口冒烟）
```

## 技术栈

Node 24 + 内置 `node:sqlite`（镜像里没有编译链，任何平台都能构建）、原生 HTML/JS 前端、docker-compose。

每次推送 GitHub Actions 都会构建镜像并运行接口冒烟测试（`scripts/smoke_delivery.mjs`）。

同一套后端也可以部署到 Cloudflare Workers + D1：`wrangler.toml` 是模板，把 `database_id` 换成你自己的 D1 即可（见 `wrangler.dev.toml` 的本地开发配置）。
