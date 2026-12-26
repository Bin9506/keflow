# keflow-rs PROGRESS
Task: Rust rewrite of keflow backend (bin 2026-12-24 23:10). Local only; no NAS/CF/GitHub.
- [x] 1. node-ref/ fetched from GitHub main (v2.4, app.js?v=86)
- [ ] 2. rustup into .rustup/.cargo (env: RUSTUP_HOME, CARGO_HOME under this dir)
- [ ] 3. read index.js / adapters, route inventory -> ROUTES.md
- [ ] 4. Rust project skeleton (axum+tokio+rusqlite bundled)
- [ ] 5. port routes
- [ ] 6. parity script vs Node
- [ ] 7. Playwright frontend check
- [ ] 8. Dockerfile/compose, sizes, timings, report

## State 2026-12-24 ~23:40 CST — BLOCKED, partial
Done (compiles, smoke-tested locally in seed mode): rt.rs, core.rs, main.rs (HTTP shell, crons 01:10 / 03:15 / hourly), init.rs (schema, migrations, seed, accounts),
statics.rs (cache headers, ETag/304), api.rs (dispatcher, /health, /login, /public/brand, /logout, /me, /me/password, /owners), channels.rs (5 routes).
NOT ported (still stubs returning "not mine" -> 404): customers.rs, stats.rs, admin.rs, files.rs, projects, issues, messaging, hr, transfers, finance,
contracts, design, quote_sheets, production, timeline, schedule, tasks.
Parallel port by helper agents was started (sandboxes in work/<name>/, briefs in work/<name>/TASK.md, guide PORTING.md); 7 of 10 helper answers were
withheld by the safety filter and that delegated work may not be continued by this agent; remaining 2 helpers were stopped. work/*/src may hold
unreviewed partial files — treat as untrusted drafts. No parity harness, Playwright run, Dockerfile, compose or release build yet.

## Run 2 (subagent, started 2026-12-24 23:35 CST) — sequential port, no helpers
Rules: write fresh from node-ref/src; work/<name>/src are untrusted drafts (unused). Build: `source env.sh && flock /tmp/kf-cargo.lock cargo build`.
Parity: `python3 work/parity/run.py [group…]` (steps in work/parity/steps.py; node-ref/node_modules copied from ~/workspace/keflow-live/repo/node_modules).
It seeds a DB with Node (INIT_MODE=seed), copies it, runs Node :18801 and Rust :18802, compares status+JSON as admin/zhangsan/suqi/hejing,
then compares every table of both DB files (timestamps masked). KF_V=1 prints each step.
- [x] customers.rs + customers2.rs — 15 customer routes (list, create, import, delete, get, assign-design, flow, patch, pool|assign, followups, quotes, payments, deliveries, sub-row delete). Parity OK.
- [x] stats.rs — /stats, /dashboard, /me?dash=1. Parity OK (11 range variants x 4 users, before and after writes).
- [x] api.rs /me fixed (no longer 500 while projects is a stub).
- [x] rt.rs dberr(): SQLite error text matches node:sqlite (no " in <sql> at offset").
Open diff at this point: tables `tasks` + `messages` (autoTask → tasks.js spawnAutoTasks is still a stub).
- [x] admin.rs — settings GET/POST, reservoir GET/POST, pools/run, activity, audit, audit/export, roles (list/get/create/patch/delete), users (list/create/password/patch/archive). Parity OK (236 calls).
- [x] files.rs — upload (JSON + multipart), file, export (4 kinds), backups GET/POST/restore/latest, trash (list, restore-batch, purge, :id restore, :id delete), wipe. Parity OK except the tasks/messages gap.
- [x] tasks.rs — 7/7 routes + spawn_auto_tasks; messaging emit_event/notify real. Parity 837/837, all 38 tables identical.
- [x] messaging.rs — /messages/unread, /messages, /messages/read, /events, /workbench + scan_overdue, users_by_role (5/5 routes). Parity OK. scan_overdue (cron) has no HTTP entry → untested.
- [x] projects.rs — 16/16 routes (workflow GET/PUT/template, list, create, get, acceptance, patch, cancel, stage, nodes, drawings, handover POST/PUT/confirm|reject, install-plan, close-prep, attach). Parity 1090/1090, 38/38 tables.
- [x] issues.rs — 12/12 routes (create, list, stats, mine, detail, assign, accept, submit, review, close, follow, reopen). Parity 1227 calls identical, 38/38 tables. Next: hr, transfers, finance, contracts, design, quote_sheets, production, timeline, schedule.
- [x] hr.rs 5/5 routes (assignees, employees GET/POST/PATCH, employees/:id/account) + transfers.rs 6/6 (preview, create, list, confirm, reject, cancel). Parity 1345/1345, 38/38 tables. Next: finance, contracts, design, quote_sheets, production, timeline, schedule.
- [x] finance.rs 12/12 routes (overview, payments, receivables, reconciliation, refunds report, contract, payments/:id/assign, payment, refund-request, refunds/:id approve|reject|execute). Parity group finance added. Note: wipe-group GET /customers ordering is timing-flaky (1 run in 3 differed, tables identical). Next: contracts, design, quote_sheets, production, timeline, schedule.
- [x] contracts.rs 5/5 routes (GET /contracts, /contracts/summary, POST, PATCH /contracts/:id, DELETE). Parity 1616/1616, tables 38/38. Next: design, quote_sheets, production, timeline, schedule.
- [x] design.rs 9/9 route patterns (measure-visits GET/POST/PATCH, design-tasks GET/POST/PATCH, versions GET/POST, 6 transitions). Oddity: auto-task blocks reference undeclared `one` -> never create tasks (copied = omitted). Parity 1767/1767. Next: quote_sheets, production, timeline, schedule.
- [x] quote_sheets.rs 9/9 routes (list, create, copy, confirm, compare, export CSV, PATCH, DELETE, detail). Parity 1897/1897. Next: production, timeline, schedule.
- [x] production.rs 9/9 route patterns (orders GET/POST, orders/:id GET+PATCH, arrivals, parts GET/POST/PATCH, 4 part actions, summary). Oddity copied: summary by_factory binds args before the date although the date placeholder is first. Parity group production added. Harness note: GET /customers ordered by updated_at flakes when the two servers cross a second boundary differently (tables stay identical). Next: timeline, schedule.
- [x] timeline.rs 1/1 (GET /customers/:id/timeline) and schedule.rs 2/2 (GET /schedule, /schedule/conflicts). Parity groups schedule + timeline added; full run 2453/2453 responses, 38/38 tables identical. ALL modules ported. Next: release build, Playwright 1440/390, Dockerfile+compose, final report.
- [x] Release build ok (2m56s at -j 2, binary 7.4 MB stripped, needs glibc >= 2.34); parity with release binary 2453/2453, node 7.35s vs rust 6.22s. Dockerfile, Dockerfile.prebuilt, docker-compose.yml, dist/keflow written (Docker NOT available in this VM -> image build untested). Playwright walk in progress: work/pw/ui.js + cmp.py, servers under work/pw/run (pids in run/*.pid, ports 18811 node / 18812 rust), log run/ui.log.
- [x] Playwright walk (admin/zhangsan/suqi/hejing x 1440/390, 202 screens each server): 200 identical text, 2 differ only by the home count-up animation being caught mid-flight; 0 page errors; same 8 404s on both (timeline of 2 customers for roles out of scope). Screenshots work/pw/out-rust. Servers stopped. DONE except Docker image build (no Docker in VM).

## v2.5 (2026-12-26) — built and deployed to NAS keflow-prod
- Backend: new `src/v25.rs` (pools/claims/deadlines/quote versions/one-time init), `src/data_io.rs` (full export/import, admin only), migration `node-ref/migrations/026_v25.sql` (tables pool_claims, quote_versions; customers.assigned_at). Touched core/customers/customers2/admin/finance/files/main/api. Cargo 2.5.0.
- DB values: pool `蓄水池` = UI「公共池」; pool `储备池` = UI「蓄水池」(no owner, no deadline). Deadline lives in customers.next_follow_at; settings follow_days_first (3) / follow_days_next (7). Permission `cust.pool_assign`.
- Payment kinds only 意向金/定金/中期款/全款; init maps 进度款→中期款, 订金/首款→定金, 尾款→全款.
- Frontend app.js v2.5, index.html ?v=87.
- Tests: API script + Playwright (admin, zhangsan, lisi, dianzhang, suqi, hejing × 1440/390, 0 page errors); export A(42 MB, 5×8MB files)→fresh B: 39 tables identical except audit (login/import rows), file bytes identical; 10 corrupted/forged files rejected with no change; pre-import snapshot restores. Export 42 MB: 3.9 s, ~186 MB peak RSS; import 1.4 s, ~168 MB.
- Parity suite must be run with KF_BIN=target/release/keflow (default points at stale target/debug). v2.5 vs Node: 2039/2453 identical; all 414 diffs trace to v2.5 design (deadlines, pool labels/claims, payment kinds, new perm, new settings); schedule group 107/107.
- Deploy 12:38: backup `backups/pre-v2.5-20261226.db`; previous image tagged `keflow-prod:rust-v2.4`, previous context `rs/x-v2.4`. Rollback: `docker tag keflow-prod:rust-v2.4 keflow-prod:rust && docker compose up -d --no-build` (DB stays at schema 26; the v2.4 binary was not tested against it — for a clean return also restore pre-v2.5-20261226.db with the container stopped).
- Snapshot of pre-v2.5 source: `snap-v2.4/`.

## v2.6 (2026-12-26) — built and deployed to NAS keflow-prod 13:52
- bin's asks 12:57–13:15: pool auto-entry 8 days (must exceed follow interval, validated front+back); `cust.pool_assign` admin-only by default (no inheritance, manager override cleared); reminder on every pool entry (admin + 店长 + permission holders, minus actor); 意向金 refund approved by admin only; stage 方案下单 → 深化下单 (migration 027 + `init26`, also run after import/restore); no 老板 concept (admin owns his own new customers — the bug was `boss_id()` picking the archived `laoban`; admin row role owner→admin; `laoban` removed from init accounts); ONE quote per customer (POST quote-versions replaces latest row, audit 改报价); customer detail is one page, no tabs: header, tiles, 进度 + 修改, 写跟进 + merged stream (timeline API, 8 + 展开, 只看跟进), then foldable 报价/收款/合同/精尺/交付/客户档案. Timeline API now readable by anyone who can open the customer.
- Hidden in the detail (code and data kept): 报价单（多版本） builder, older quote_versions rows, role-based default tab (TEAM_TAB).
- Frontend app.js v2.6, index.html ?v=88. Cargo 2.6.0.
- Checks: `work/v26/api_test.py` (34 checks, all pass, seed data); `work/v26/walk.js` Playwright 5 roles × 1440/390 (no JS errors, no 4xx, no old words); new binary on a copy of the live DB (14 users/12 customers unchanged, password-column hash unchanged); v2.5 seed `.kfdata` import → 5 customers end as 深化下单.
- Deploy: backup `backups/pre-v2.6-20261226.db`; previous image `keflow-prod:rust-v2.5`, previous context `rs/x-v2.5`. Package `dist-pkg/keflow-rs-v2.6.tgz` + app.js/index.html patched after (context on NAS `rs/x` is authoritative). Upload was slow (23 chunks ≈ 16 min).
- Rollback: `docker tag keflow-prod:rust-v2.5 keflow-prod:rust && docker compose up -d --no-build`, and for a clean return stop the container and restore `backups/pre-v2.6-20261226.db` over `data/crm.db` (v2.5 binary does not know 深化下单 / schema 27).
- Not tested: logged-in live site, real phone, nightly pool job inside the container, WPS, large imports, hidden modules via UI.
- Snapshot of pre-v2.6 source: `snap-v2.5/`.

## v2.7 — live 2026-12-26 14:33 (same container `keflow-prod`, image `keflow-prod:rust`, `app.js?v=89`, no schema change)
- Admin login kept: `admin_save`/`admin_keep` (data_io.rs, files.rs). Account = username `admin`. `.kfdata` import, pre-import snapshot restore and `/backups/restore` put the live admin's pass_hash/salt back (must_change=0, active=1, role admin; row inserted if the file has none); other admin-role accounts come from the file; importer's session kept.
- Deal from contracts: `core::deal_recalc` / `deal_sync_all` — customers.deal_amount = sum of non-cancelled contracts (draft/active/changed/done count); after contract create/PATCH/DELETE, at startup, after import/restore; customers without contracts keep their old value; `deal_amount` removed from customers PATCH. Detail tiles: 报价 / 已收 / 跟进.
- Desktop customer detail: wide right drawer (clamp 920–1040px, 70vw), two columns ≥1100px, dock mode off (`custDockOn()` false), outside click / Esc close. Phone unchanged.
- Hidden (code kept): 关联项目 in contract / design-task dialogs; 看板「我的工作台 →」; 团队「工具」+ #tmMore (saved filters, 显示列, CSV, 批量导入); `hiddenCols()` returns [].
- 看板: `kbTodoHtml` in 客户动态 — pending refunds (admin only, 通过并退款 / 驳回 via `kbRefundAct`) and 待我确认的转交; `/workbench` refundsPending now carries customer_id + pay_kind. Tooltip (`.kf-tip`) anchored under the chart box (above if no room), hidden on `go()`.
- 团队: columns 客户/地址/户型/阶段/…; `custAddr` = 小区 + 详细地址 (address alone when it already contains the 小区); phone line `.tm-m3`.
- Checks: `work/v27/t.py` (46) + `work/v27/deal.py` (19) all pass on final binary; `work/v27/kb.js` (hover, refunds, list) ; `work/v27/proj.js` (project_id kept); new binary on live-DB copy: counts + credential hash unchanged.
- Deploy: backup `backups/pre-v2.7-20261226.db`; previous image `keflow-prod:rust-v2.6`, previous context `rs/x-v2.6`; package `dist-pkg/keflow-rs-v2.7.tgz` (24 chunks, sha256 a7f55530…). Pre/post: 14 users, 13 customers (incl. 1 in 回收站), 1 contract, 1 payment, credential hash equal; deal_amount of the one customer with a contract became 500000.
- Rollback: `cd <部署目录> && docker tag keflow-prod:rust-v2.6 keflow-prod:rust && docker compose up -d --no-build` (no DB restore needed; deal_amount values just stay).

## v2.8 — live 2026-12-26 15:18 (same container `keflow-prod`, image `keflow-prod:rust`, `app.js?v=90`, schema 28)
- 精尺 = 精尺人 + 精尺日期 only (`jc_user_id/jc_date`, `POST /customers/:id/jingchi`); 预约量房/设计任务 UI hidden, tables/API kept.
- 交付 = four steps 下单/送货/安装/验收 (`dv_*` columns, `POST /customers/:id/delivery-steps`), a date marks the step done; strip in detail; old project card hidden from the section.
- 方案/深化 time nodes: `<kind>_assigned_at/_done_at/_done_by`, `POST /customers/:id/design-done` {kind, undo}; assignee gets a bell, sales owner gets a bell on completion; reassign resets; 待我处理/已完成 from these; 看板 block from `GET /design-load` (admin/店长).
- 提示音: WebAudio two notes when bell unread rises on a poll; switch in avatar menu, stored in `users.notify_sound` via `GET/POST /me/prefs`.
- Bell items for 指派/完成 open the customer (`messages.customer_id`).
- New code: `src/v28.rs`, migration `028_v28.sql` (adds columns only), one-off `init28` (settings key `v28_init`).
- Tests: `work/v28/api.py` 54/54; `work/v28/walk.js` 6 roles × 1440/1280/390 no JS errors/4xx/overflow; `work/v28/snd.js` sound + list buttons + bell click; live-DB copy: all old columns of customers/users/contracts/payments/quotes/messages identical, only settings +1 row, 12/12 customer details render at 1440 and 390.
- Deploy: backup `backups/pre-v2.8-20261226.db`; previous image `keflow-prod:rust-v2.7`, previous context `rs/x-v2.7`; package `dist-pkg/keflow-rs-v2.8.tgz` (24 chunks, sha256 5b93638c…). Pre/post: 14 users, 17 customers, 1 contract, 1 payment, credential hash equal (550b2191…). init28 backfilled nothing on live (no assignments, no projects).
- Rollback: `cd <部署目录> && docker tag keflow-prod:rust-v2.7 keflow-prod:rust && docker compose up -d --no-build`. The v2.7 binary was run locally against the migrated live copy: starts, list and detail answer 200 — no DB restore needed (restoring pre-v2.8 DB would drop anything entered after 15:17).
- Not tested: live site logged in, real phone, sound on real devices, photo upload through the UI, nightly jobs.

## v2.9 — live 2026-12-26 16:30 (same container `keflow-prod`, image `keflow-prod:rust`, `app.js?v=91`, schema 28 unchanged, no migration)
- Finding before the change: a sales account opening 客户池 saw name / days / 原负责人 / quote only; clicking the name called `openCust` → 404 「客户不存在或无权查看」 (also for a 蓄水池 customer he entered himself). Meanwhile `GET /reservoir` returned full `c.*` rows (unmasked phone, wechat, amounts) to ANY logged-in user and its `q` searched phone numbers.
- Pool cards (`src/v29.rs`): `GET /reservoir` rows go through `pool_view`: admin / holder of `cust.pool_assign` → full row; someone who can already open the customer (same rule as `load_customer`) → `mask_customer`; everyone else → whitelist `CARD_FIELDS` + masked phone + amounts only with `cust.see_amount` + address per `cust.see_address`; note/tags/last follow-up/follow-up count only with `cust.claim` or pool-assign. Extras: `created_by_name` (audit create row), `fu_count`, `last_fu`, `can_open`, `phone_masked`.
- Constant `POOL_MASK_PHONE_UNTIL_CLAIMED` (src/v29.rs, true): pool phones masked until claim approved; false = people with 「看手机号」 see it in the pool.
- New `GET /reservoir/:id` read-only: only customers currently in 蓄水池/储备池 and not deleted (else 404); needs `cust.claim` / pool-assign / can-open (else 403); returns card + last 5 follow-ups. No write route added. `/customers/:id` access unchanged.
- `q` of `GET /reservoir`: matches phone only for pool-assign holders; address added.
- Frontend: wide modal 「客户池」 (`poolOpen`, `plCard`, `plDetHtml`, `plPaint`; body class `plw`): 公共池/蓄水池 tabs, search 姓名/地址, sort, two-column cards (one column ≤900), 「看详情」 expands full note + 5 follow-ups; approver sees pending claims as the same cards with 通过/驳回; sales sees 我的认领申请. Claim/cancel/approve repaint in place (`poolRefresh`), board refreshes on close. Boss right column rows enriched (`kbPoolRows`, `plClaimsCompact`) + 「展开客户池 →」.
- Tablet (bin 15:40): 700–900 wide: 客户动态/客户池 card moves directly under 经营数字 (above funnel); 901–1199: two columns, 客户动态/客户池 sticky on the right beside 经营数字+funnel; sales 700–1199: pool line moves to the top of 「今天先跟谁」. 761–900 团队 list is a real table again (was the old card layout showing only address+stage, address cut). ≥1200 and <700 untouched.
- Funnel click: `fnGo` — bar or stage label → 团队 with `listFilter = {stage}` (+ `owner` when the funnel select is one sales and viewer is boss mode); other filters cleared; no time range (list has none); 销售对比 mode unchanged; touch: tap navigates, no tooltip.
- Tests: `work/v29/api.py --flow` 48/48 (+ manual see_amount/see_address/claim-off checks); `work/v29/walk.js` sales/店长/admin × 1440/1280/390 clean; `work/v29/tab.js` 3 roles × 768x1024/820x1180/1024x768/1180x820 no overflow/errors; `work/v29/fn.js` admin+sales × 1440/1024/390 by real click/tap. Live-DB copy: starts, counts + credential hash same before/after, pool endpoints answer for each role (session rows inserted in the local copy only).
- Deploy: backup `backups/pre-v2.9-20261226.db` (sqlite .backup at 16:30, sha256 e9fc0477…); previous image `keflow-prod:rust-v2.8`, previous context `rs/x-v2.8`; package `dist-pkg/keflow-rs-v2.9.tgz`. Last write before restart 16:23:16, restart 16:30. Pre/post identical: 15 users, 23 customers, 2 follow-ups, 1 contract, 1 payment, credential hash 90ebf8f0292fd883, integrity ok. (Users went 14→15 and the hash changed between 15:18 and 16:30 by the shop's own use, not by the deploy.)
- Rollback: `cd <部署目录> && docker tag keflow-prod:rust-v2.8 keflow-prod:rust && docker compose up -d --no-build` (no DB restore; no schema change).
- Not tested: live site logged in, real tablet/phone, 销售对比 funnel click (not clickable by design), widths between the tested ones.
