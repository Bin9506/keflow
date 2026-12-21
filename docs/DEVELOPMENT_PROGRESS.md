# 道未 Keflow V2.0 开发进度

> 每个阶段结束后更新本文件；其他开发窗口接手前先读这里，避免重复开发。

## 当前阶段
第三阶段权限（团队/部门/指定人员范围、手机号/地址/金额字段权限）、第四阶段客户详情（时间轴、报价多版本、合同、设计）、第五阶段设计中心、第六阶段工厂订单与安装排期、第七阶段财务三张报表、任务中心与自动任务均已落地在分支 `feat/v3-perms`；26 个冒烟脚本 875 项 + 浏览器 e2e 48 项全部通过。**2026-12-17 21:55 已发布到正式站 crm.example.com**：main@b1dc7ce → Worker `store-crm` 版本 d1955c0a，D1 已按序执行迁移 017–024（发布前 D1 导出备份 `backups/d1-pre-v3-20261217-215139.sql`；用户 15 / 客户 17 与发布前一致）。本机 Docker 容器 keflow（8787）保留为停止状态。

## 分支与协作
- 开发分支：`fix/v2-phase1`（基于 `fix/v2-foundation@f0c6bc9`，独立 worktree `<项目目录>\keflow-v2-phase1`）
- 线上版本：`main@9b20202`（crm.example.com 前端哈希已核对）
- `fix/v2-foundation` 上的 `9caf251`（baseline）相对 main 少了 4 项已上线功能（总经理/董事长老板级角色、客户列表方案/深化进度列、意向·定金·成交三环图、九段漏斗按负责人筛选）。**2026-12-17 决定：暂不恢复**，后续阶段再定。
- 另有开发窗口在 `<项目目录>\keflow-v2` 目录工作（16:08 提交 f0c6bc9），本阶段全部在独立 worktree 完成，未改该目录。

## 第二阶段第一轮已完成（分支 feat/v2-ui，2026-12-17）
| 规划条目 | 处理 | 修改文件 |
|---|---|---|
| 统一设计变量 | `:root` 建立规范色板（主色 #2563EB / 文字 #172033 / 辅助 #64748B / 背景 #F5F7FA / 卡片 #FFF / 边框 #E5E7EB / 成功 #16A34A / 警告 #F59E0B / 异常 #DC2626 / 信息 #0284C7）与尺寸变量（导航 224/64、顶栏 60、间距 16、圆角 12/8、标题 23、模块 15、正文 14、辅助 12.5、指标 28、行高 46）；旧变量名映射到新变量，其余 CSS 不用改 | public/index.html |
| 布局硬编码色 | 侧栏/顶栏/卡片/看板列/折叠按钮等布局级硬编码色全部改为变量（图表系列色暂保留） | public/index.html |
| 响应式网格 | 指标卡 `auto-fit minmax(232px)`：2560 宽 7 列、1920 宽 6 列、1440/1280 宽 4 列、1024 宽 3 列、平板/手机 2 列；分析区 ≤1100 单列；待办区 ≥2200 三列 | public/index.html |
| 统一卡片 | 卡片圆角/边框/阴影/间距统一走变量；标题 15px | public/index.html |
| 统一表格 | 正文 14px、单元格 12px 内边距（行高约 48px） | public/index.html |
| 弹窗/抽屉 | ≤900px 弹窗改为贴底抽屉（上圆角 16、最高 88vh、上滑动画） | public/index.html |
| 空/加载状态 | 新增 `loadingBox()`（旋转指示 + 主色），替换全部 12 处「加载中…」占位；空状态颜色走变量 | public/index.html、public/app.js |
| 顶部导航 | 高度/内边距走变量；≥2200 搜索框加宽 | public/index.html |

## 第三个多 agent 并行轮（2026-12-17，主线 feat/v3-perms，4 个子 agent）
| 模块 | 内容 | 来源 | 验证 |
|---|---|---|---|
| 报价单多版本 | 021 迁移（quote_sheets / quote_sheet_items）、`/quote-sheets` 列表 / 新建 / 复制为新版本 / 确认锁定 / 版本对比 / CSV 导出 / 草稿修改与删除；客户详情「报价」页签新增报价单卡片（新建、编辑、复制、对比、确认、CSV） | feat/v5-quotes + 主线前端 | smoke_quote_sheets 33 项、e2e 4 项 |
| 工厂订单 | 020 迁移、`/production/orders`（下单、pending→ordered→producing→shipped→partial→arrived、分批到货）、`/production/parts` 缺件 / 补件（下单 / 到货 / 安装 / 取消）、`/production/summary`；订单详情新增「工厂订单」页签 | feat/v6-production | smoke_production 60 项 |
| 全流程时间轴 | `/customers/:id/timeline`（阶段 / 跟进 / 报价 / 收款 / 合同 / 量房 / 设计 / 交付 / 验收 / 售后 / 转交）+ 客户详情「时间轴」页签 | feat/v4-timeline | smoke_timeline 22 项 |
| 财务页面 | 财务页新增应收账款 / 收款对账 / 退款报表三个页签 | feat/v7-fin-ui | 子 agent 浏览器 18 项 |
| 渠道管理 | 022 迁移（channels / channel_costs）、渠道 CRUD、月度费用、渠道分析（获客 / 有效 / 量房 / 报价 / 定金 / 成交 / 费用 / 获客成本 / ROI，无费用不计算）；统计页新增渠道分析卡 | feat/v9-channels | smoke_channels 46 项 |
| 安装排期 | `/schedule` 日 / 周 / 月视图与按日聚合、`/schedule/conflicts` 同师傅同日冲突 + 超期未进场；订单交付页新增「安装排期」视图 | feat/v9-schedule | smoke_schedule 30 项 |
| 任务中心 | 023 迁移（tasks / task_logs / task_rules，预置 12 条规则）、`/tasks` 看板与流转（接单 / 开始 / 完成 / 创建人确认 / 转交 + 站内消息）、`/task-rules`；`spawnAutoTasks` 按 event_key 幂等生成；待办页新增「我的任务」看板与规则表 | feat/v9-tasks | smoke_tasks 90 项 |
| 自动任务钩子 | 客户分配→首次跟进、定金→方案深化、预约 / 完成量房、方案完成→邀约、合同生效→审核下单、工厂下单→生产跟踪、到货→安排安装、补件到货→重新安装、进场→客户验收、验收→检查尾款 | 主线 | smoke_tasks 钩子 6 项 |
| 指定人员范围 | 024 迁移（users.scope_user_ids）；共用 `src/scope.js`；客户 / 统计 / 合同 / 报价 / 设计 / 生产 / 财务统一使用；人事账号弹窗可选「指定人员」并多选 | feat/v9-scope | smoke_scope_users 64 项 |
| 金额权限扩展 | `cust.see_amount` 覆盖报价单（列表 / 详情 / 对比 / CSV）、财务总览 / 流水 / 应收 / 对账 / 退款、`/stats` | feat/v9-scope | 同上 |
| 缓存 | 新增脚本带 `?v=1`，app.js 升到 `?v=44` | 主线 | — |

全套 26 个冒烟脚本 875 项 + 浏览器 e2e 48 项（含报价单、渠道分析、任务看板、安装排期渲染）全部通过；CI 已接入新脚本。

## 线上小改（2026-12-17 晚，仅 crm.example.com）
| 改动 | 说明 | 验证 |
|---|---|---|
| 统计·整体转化 | 三个环改为 意向率 / 定金率 / 成交率 = 各环节客户数 ÷ 新增客户数（分母 0 显示 —） | smoke_stats 31、e2e |
| 统计·九段漏斗 | 恢复按负责人筛选（后端 funnelByOwner + 前端下拉，切换不重复请求） | smoke_stats、e2e |
| 客户·方案/深化负责人 | 025 迁移：客户档案新增 scheme_user_id / detail_user_id；销售及管理岗可在客户详情直接指派、随时更改，每次记审计；列表「方案」「深化」列直接显示指派的人 | smoke_customer_design 22、e2e |
| 客户·流程条 | 客户详情顶部「项目流程与负责人」：12 个环节，已走过取交接记录、当前取项目处理人、未走到取客户上指派的方案/深化；没有交付项目也能先看指派 | 同上 |
| 客户列表筛选 | 新增 按负责人 / 方案 / 深化 筛选（接口参数 owner / scheme / detail） | 同上 |

尚未做：工作台 `/dashboard`、`/me?dash=1` 的金额字段按 `cust.see_amount` 遮蔽；渠道销售工作台；报价 Excel / PDF 导出（现为 CSV）；任务消息点击跳转；安装排期与项目详情「安装安排」录入的合并 UI；合同「变更」操作；迁移 022 / 023 / 024 在已跑过 024 的测试库上需按序补跑。

## 第二个多 agent 并行轮（2026-12-17，主线 feat/v3-perms）
| 模块 | 内容 | 来源 | 验证 |
|---|---|---|---|
| 经营分析 | `/stats` 新增设计分析（任务状态 / 超期 / 平均出图周期 / 量房完成）、交付分析（安装按月 / 进行中阶段 / 逾期 / 验收）、售后分析（状态 / 未关闭 / 原因 / 平均处理）、渠道按合同成交；统计页新增三张分析卡 | 主线 | smoke_stats 21 项 |
| 上传 | `/upload` 放行 PDF / DWG / DXF（12MB 上限，保存原名），`/file` 按类型 inline / attachment + nosniff，版本列表支持预览与下载；server.js 请求体上限提到 16MB | feat/v7-upload | smoke_upload 18 项 |
| 数据范围 | 新权限「看部门数据」：本人 + 同部门在职员工，与团队范围合并；新权限「查看客户金额」：无权限时金额字段为空、合计为 0、导出金额列留空 | feat/v7-scope | smoke_perms3 43 项 |
| 财务报表 | 应收账款（合同额 / 已收 / 未收 / 基准日 / 逾期天数 / 账龄分段）、收款对账（区间收款 vs 客户累计已收）、退款报表 | feat/v7-finance | smoke_finance2 40 项 |
| 浏览器全流程 | `scripts/e2e_browser.mjs`：真实 Chrome 走 新增客户→跟进→报价→收款→合同→设计任务→交付项目→交接→推进→安装→验收→结案准备；销售 / 人事权限隔离；390px 卡片模式 | feat/v8-e2e | 41 项，已接入 CI |
| 移动端修复 | 工作台待办卡片长名称把页面撑到 552px 的问题（grid 最小宽度 + min-width:0） | 主线 | 390px 下 scrollWidth=390 |

全套 20 个接口冒烟 540 项 + 浏览器全流程 41 项全部通过。

尚未做：应收 / 对账 / 退款的页面（目前只有接口）、对账口径（区间收款 vs 累计已收）需按门店习惯确认、数据范围「指定人员」、金额字段权限扩展到报价 / 收款明细。

## 多 agent 并行轮（2026-12-17，主线 feat/v3-perms）
| 模块 | 内容 | 来源 | 验证 |
|---|---|---|---|
| 数据范围 | 新权限「看团队数据」：本人 + 直属下属（员工档案上级）；客户列表/详情、项目列表/详情、售后列表、统计、导出同步生效 | 主线 | smoke_perms2 22 项 |
| 字段权限 | 新权限「查看客户手机号 / 详细地址」：无权限时列表、详情、CSV 导出由后端打码；老角色默认保持可看（财务、人事除外） | 主线 | 同上 |
| 客户列表 | 保存常用筛选（按账号存 localStorage，可应用/删除）；自定义显示列（9 列可隐藏，持久化，不删 DOM） | feat/v4-customers-ui | 子 agent 浏览器验证 + 合并后复查 |
| 合同管理 | 017 迁移 + `/contracts` 列表/汇总/新建/编辑/删除，状态 draft→active→changed/done / cancelled（须填原因），编号 HT+yyyymm+序号，数据范围与审计 | feat/v6-contracts | smoke_contracts 32 项（经真实 index.js 路由） |
| 设计中心数据 | 018 迁移（量房记录、设计任务、方案版本）+ `/measure-visits`、`/design-tasks`（接单/开始/提交/退回修改/确认/完成）、`/design-tasks/:id/versions` | feat/v5-design | smoke_design 36 项 |

全套冒烟：17 个脚本 430 项全部通过；CI 已接入 smoke_perms2 / smoke_contracts / smoke_design。

| 客户详情页签 | 新增「合同」「设计」页签：合同新增/编辑/生效/完成/取消（填原因）/删除；量房预约与标记完成；设计任务接单→开始→提交→确认→完成，方案版本列表与上传（图片）；设计师/量房人本人可操作自己的任务，其余只读 | feat/v5-ui-tabs | 子 agent 浏览器全流程验证 + 合并后复查 |
| 成交口径（合同） | `/stats` 新增按合同签订日期的成交：区间汇总、分月、按销售；统计页有生效合同时显示「成交（按合同签订）」卡与分月 | 主线 | smoke_stats 17 项 |

尚未做：上传接口目前只收图片（PDF/DWG 需扩展）、合同「变更」按钮、数据范围的「部门」维度、字段权限扩展到金额、合同/设计的独立列表页（现在只在客户详情里）。

## 第三阶段第一轮已完成（feat/v3-perms，2026-12-17）
| 规划条目 | 处理 | 修改文件 |
|---|---|---|
| 人事角色 | 新增默认角色 `hr`「人事」：只有 `user.manage`（人员管理），无客户/统计/财务/交付权限；老库启动时自动补齐（同财务角色做法）；可作工作台模板选项 | src/index.js、public/app.js |
| 人事工作台 | 模板 `hr`：不显示客户概况/业绩/跟进提醒，显示「人事概览」（在职 / 离职停用 / 未开通账号，来自员工档案）+ 人员管理入口；顶栏隐藏「新客户」与客户搜索 | public/app.js |
| 权限收紧 | 业务设置（池子天数、目标等）改为只有 `role.manage` 可改，人事（仅 user.manage）不能改 | src/index.js |
| 回归测试 | smoke_hr +9（角色自带、建账号、登录、模板、员工档案、看不到客户、不能看统计/改角色/改设置），共 340 项 | scripts/smoke_hr.mjs |
| 修复第二阶段回归 | 图表渐变/折线的 `stop-color`/`stroke` 曾被写成 `C.pri` 字面属性，改为 `${C.pri}`；浏览器断言全页无此类属性 | public/app.js |

线上库（容器已停）：已直接在 `keflow\data\crm.db` 的 `settings.roles` 加入「人事」角色（只给 user.manage），操作后做了 checkpoint，无 -wal/-shm 残留，12 个用户与完整性不变。旧代码启动也能读到该角色并创建人事账号；人事工作台需部署本分支代码后生效。

验证：真实浏览器 14 项通过（人事导航仅工作台+人事与设置、人事概览三卡与档案一致、无经营组件、顶栏隐藏新客户/搜索、go('list') 导回、管理页可开、老板首页正常、趋势图主色、无 C.xxx 属性、无 JS 异常）。截图 `docs/phase3/`。

第三阶段剩余：数据范围（团队/部门）、字段权限、其余八种工作台按岗位细化（依赖第四～六阶段的数据）、岗位与角色彻底分离。

## 第二阶段第二轮已完成（feat/v2-ui，2026-12-17）
| 规划条目 | 处理 | 修改文件 |
|---|---|---|
| 平板横屏侧栏 | 901–1180px 自动收成 64px 图标栏（主区多出 160px），导航按钮加 `title` 可悬停看名称；≥1181 恢复 224 并可折叠 | public/index.html、public/app.js |
| 手机顶部搜索 | ≤640 顶栏间距 4px、图标 32px；≤480 隐藏品牌图标；390 宽搜索框从约 70px 增到 201px，占位文字完整 | public/index.html |
| 图表配色改变量 | app.js 82 处写死色值改为 `C.*` 调色板（从 CSS 变量实时读取），门店换主题色时图表/状态色同步变化 | public/app.js、public/index.html |
| 状态标签语义化 | 成功/警告/异常/主色文字色分别用 `--c-ok-text / --c-warn-text / --c-bad-text / --c-primary-h`，紫色保留为分类色 `--cat-violet` | public/index.html |
| 筛选工具栏 | 筛选区间距统一 8px，日期选中态用主色变量 | public/index.html |

验证：真实浏览器 11 项全部通过（1024 图标栏、1280 恢复、390 搜索框 201px、调色板随主题色切换、标签语义色、统计图表主色、全程无 JS 异常）；接口冒烟 331 项全过。截图 `docs/phase2/tablet_l_home.png`、`phone_top.png`、`stats_palette.png`。

第二阶段剩余：无（按规划第二阶段任务清单已全部覆盖；抽屉式侧边详情、分页组件在对应业务页重构时统一）。

## 第一阶段第一轮已完成（fix/v2-phase1）
| 规划条目 | 处理 | 修改文件 |
|---|---|---|
| 4.2 待办跳转停在工作台 | `render()` 增加 `warn` 分支 | public/index.html |
| 4.3 全局 1160px 最大宽 | `main.wide`：工作台/客户/看板/订单/售后/待办/统计/财务用满屏，管理与表单页保留 1160 | public/index.html |
| 4.4 `.steps/.st` 冲突 | 统计「关键四步」改用 `.stats-steps`，不再被交付流程横向样式覆盖 | public/index.html、public/app.js |
| 4.5 查看全部 = 老板 | `isBoss` 拆为 `seeAll`（数据范围按 `cust.view_all`），模板仍由 `HOME_RECIPE` 角色/模板决定 | public/app.js |
| 4.6 退出/切换账号残留 | 新增 `resetAppState()`：退出、切换账号、会话过期时清空 `S.me/perms/tab/cache/视图` 并停止 4s 动态轮询与 30s 消息轮询；登录后页签不在权限内自动回工作台；`go()` 对无权限页签兜底 | public/index.html、public/app.js |
| 4.6 登录后一直「正在加载」 | `boot()` 返回成败；失败时清掉「登录成功，正在加载…」并给出重试提示 | public/index.html |
| 4.6 成交全零仍显示排名 | `hasDeal` 为假时渲染空状态「所选区间内还没有成交金额」 | public/app.js |
| 4.6 无权限也提示「去系统设置」 | 仅 `role.manage`/`user.manage` 持有者看到该提示 | public/app.js |
| 4.6 手机端退出不明显 | 「更多」菜单增加「退出登录」 | public/app.js |
| 4.6 售后责任人岗位 | 列表与详情返回并显示 `assignee_position`（取员工档案岗位） | src/issues.js、public/app.js、public/issues.js |
| 4.6 已删除员工统计混淆 | `/stats` 员工行增加 `deleted` 标记，前端标注「已离职」 | src/index.js、public/app.js |
| 4.1 遗留：已收/未收、进场次数不随筛选 | `moneyByOwner` 应用页面日期区间与负责人范围；进场次数按实际进场日期 + 负责人范围统计；删除无引用的 `deliveries` 死查询 | src/index.js |
| 测试基线 | `smoke_stats` +3（区间过滤、进场过滤、deleted 标记）、`smoke_aftersales` +2（岗位字段）；CI 接入 `smoke_regress`、`smoke_stats` | scripts/*.mjs、.github/workflows/docker.yml |

## 测试结果（2026-12-17）
- 第二阶段：7 个视口（2560/1920/1440/1280/1024/768/390）× 8 个页面真实浏览器检查 58 项全部通过（无横向溢出、指标卡列数、标题/指标字号、卡片圆角、表格行高、侧栏 224/折叠 64、手机底部导航、弹窗抽屉、加载态、设计变量生效）；截图在 `docs/phase2/`；接口冒烟 331 项仍全过
- 接口冒烟：14 个脚本全部通过，共 331 项断言（aftersales 20、delivery 28、finance 31、fixes 16、flow 24、hr 20、issues 41、messaging 24、orderflow 17、p0p1 51、regress 11、stats 12、transfer 24、verify_perms 12）
- 真实浏览器（Chrome 158 headless，隔离测试库，20 项全部通过）：待办跳转、宽屏 2560 用满/管理页 1160、关键四步铺满、售后岗位显示、已离职标注、零成交不排名、退出清理、切换账号回工作台、销售导航无管理入口、无权限无设置提示、手机「更多」含退出登录
- 截图：`docs/phase1/`（02 宽屏工作台、03 统计关键四步、08 手机更多菜单）
- 未做：登录后性能耗时测量（需要真实账号与网络环境，放到第八阶段）

## 已知问题 / 留到后续阶段
- 离职归档接口会把名下客户转给操作人，历史业绩按「当前负责人」归属会随之转移——「历史归属 vs 当前归属」口径属于第七阶段（统一统计口径）
- 岗位 `position` 与角色仍半耦合（建账号时把角色名写入岗位），彻底分离在第三阶段
- `funnelByOwner` 查询已计算但前端未使用（main 上的漏斗按负责人筛选未恢复）
- 人事账号没有独立角色（默认角色表里无 hr），线上「人事」是自定义角色，其菜单取决于是否授予 `user.manage`
- 9caf251 回退的 4 项功能暂不恢复（见上）

## 下一步
- 第一阶段剩余：登录后性能基线测量；人事/交付线上角色配置核对（需线上库只读查询授权）
- 第二阶段已覆盖规划任务清单；进入第三阶段（权限体系与九种工作台）前需先定：人事角色与账号、各岗位工作台模板的组件清单

## 修改文件（第二阶段第一轮）
public/index.html、public/app.js、docs/DEVELOPMENT_PROGRESS.md、docs/TEST_REPORT.md、docs/phase2/*.png

## 修改文件（第一阶段第一轮）
public/index.html、public/app.js、public/issues.js、src/index.js、src/issues.js、scripts/smoke_stats.mjs、scripts/smoke_aftersales.mjs、.github/workflows/docker.yml、docs/DEVELOPMENT_PROGRESS.md、docs/TEST_REPORT.md、docs/phase1/*.png
