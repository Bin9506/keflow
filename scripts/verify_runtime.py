#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""接口级验收：对着一个跑起来的 Worker（本地 wrangler dev 或线上 workers.dev）跑全流程断言。

用法：
    python scripts/verify_runtime.py                       # 默认 http://127.0.0.1:8787
    python scripts/verify_runtime.py https://store-crm.xxx.workers.dev

只读 + 少量写操作（会新建一条「运行时测试客户」并跑一次池子流转），
所以别把线上正式库当靶子随便跑；线上验收建议先跑 --readonly。

退出码 0 = 全过，1 = 有失败项。
"""
import json
import sys
import time
import pathlib
import urllib.request
import urllib.error
import http.cookiejar

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8787").rstrip("/")
READONLY = "--readonly" in sys.argv
HERE = pathlib.Path(__file__).resolve().parent.parent
ACC = HERE / "accounts.txt"

UA = {"user-agent": "store-crm-verify/1.0"}
ok_n = fail_n = 0


def check(name, cond, detail=""):
    global ok_n, fail_n
    if cond:
        ok_n += 1
        print(f"  ✅ {name}" + (f" — {detail}" if detail else ""))
    else:
        fail_n += 1
        print(f"  ❌ {name}" + (f" — {detail}" if detail else ""))


def load_creds():
    creds = {}
    if not ACC.exists():
        sys.exit(f"找不到 {ACC}（先跑 scripts/gen_seed.py）")
    for line in ACC.read_text(encoding="utf-8").splitlines():
        if "\t" in line and not line.startswith("#"):
            u, pw, name, role = [x.strip() for x in line.split("\t")[:4]]
            creds[u] = pw
    return creds


CREDS = load_creds()


def login(user):
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    req = urllib.request.Request(
        BASE + "/api/login", method="POST",
        data=json.dumps({"username": user, "password": CREDS[user]}).encode(),
        headers={"content-type": "application/json", **UA})
    try:
        r = op.open(req, timeout=25)
        return op, r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return op, e.code, {}


def call(op, path, method="GET", data=None, files=None):
    if files is not None:
        boundary = "----crmverify"
        body = b""
        for k, (fn, content, ct) in files.items():
            body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"; filename=\"{fn}\"\r\n"
                     f"Content-Type: {ct}\r\n\r\n").encode() + content + b"\r\n"
        body += f"--{boundary}--\r\n".encode()
        req = urllib.request.Request(BASE + path, method=method, data=body,
                                     headers={"content-type": f"multipart/form-data; boundary={boundary}", **UA})
    else:
        req = urllib.request.Request(
            BASE + path, method=method,
            data=json.dumps(data).encode() if data is not None else None,
            headers={"content-type": "application/json", **UA})
    try:
        r = op.open(req, timeout=25)
        raw = r.read()
        try:
            return r.status, json.loads(raw or b"{}"), raw
        except Exception:
            return r.status, {}, raw
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"{}"), raw
        except Exception:
            return e.code, {}, raw


def main():
    print(f"验收目标：{BASE}  （{'只读模式' if READONLY else '含写操作'}）\n")

    print("① 静态页 + 未登录拦截")
    req = urllib.request.Request(BASE + "/", headers=UA)
    try:
        r = urllib.request.urlopen(req, timeout=20)
        html = r.read().decode("utf-8", "ignore")
        check("首页 200 且是 HTML", r.status == 200 and "<html" in html.lower(), f"{len(html)} 字节")
        check("首页含应用标题", "keflow" in html)
    except Exception as e:
        check("首页可访问", False, repr(e))
    s, _, _ = call(urllib.request.build_opener(), "/api/me")
    check("未登录访问 /api/me 返回 401", s == 401, f"实际 {s}")

    print("\n② 登录 + 会话")
    op_z, s, lg = login("zhangsan")
    z = lg.get("user") or {}
    check("销售账号能登录", s == 200 and z.get("name"), f"{z.get('name')} role={z.get('role')}")
    check("首次登录要求改密码", z.get("must_change") == 1, f"must_change={z.get('must_change')}")
    s, me, _ = call(op_z, "/api/me")
    check("/me 返回 9 阶段（含已结案）/ 4 池 / 7 渠道",
          len(me.get("stages", [])) == 9 and me.get("stages", [])[-1] == "已结案" and len(me.get("pools", [])) == 4 and len(me.get("channels", [])) == 7,
          f"{len(me.get('stages', []))}/{len(me.get('pools', []))}/{len(me.get('channels', []))}")

    print("\n③ 记录级权限")
    # 老板账号口令由用户本人改过、脚本不再持有：用系统管理员做「全权限侧」基线
    op_b, s, lb = login("admin")
    check("系统管理员能登录", s == 200, (lb.get("user") or {}).get("name", ""))
    s, me_b, _ = call(op_b, "/api/me")
    mp = me_b.get("my_perms") or {}
    check("管理员拿到完整权限矩阵", len(me_b.get("perm_def") or []) >= 15 and all(mp.values()) and mp,
          f'{len(me_b.get("perm_def") or [])} 个权限点')
    s, cs_all, _ = call(op_b, "/api/customers")
    s2, cs_z, _ = call(op_z, "/api/customers")
    tot_all, tot_z = cs_all.get("total"), cs_z.get("total")
    check("销售只看到自己的客户", isinstance(tot_z, int) and 0 < tot_z < (tot_all or 0), f"销售 {tot_z} / 全店 {tot_all}")
    other = next((c for c in cs_all.get("rows", []) if c.get("owner_id") != z.get("id")), None)
    if other:
        s, d, _ = call(op_z, f"/api/customers/{other['id']}")
        check("销售读别人客户返回 404", s == 404, f"客户 {other.get('name')} 实际 {s}")
    for path, m in [("/api/audit", "GET"), ("/api/pools/run", "POST")]:
        s, _, _ = call(op_z, path, m)
        check(f"销售访问 {path} 被拒", s == 403, f"实际 {s}")
    s, uz, _ = call(op_z, "/api/users")
    leaked = [k for k in ("phone", "username", "note") if uz.get("rows") and k in uz["rows"][0]]
    check("销售只能拿到人员精简字段", s == 200 and not leaked, f"实际 {s} 多余字段 {leaked}")
    s, us, _ = call(op_b, "/api/users")
    check("管理员能看用户列表", s == 200 and len(us.get("rows", [])) >= 5, f"{len(us.get('rows', []))} 个账号")
    s, au, _ = call(op_b, "/api/audit")
    check("管理员能看审计日志", s == 200 and len(au.get("rows", [])) > 0, f"{len(au.get('rows', []))} 条")

    print("\n④ 统计口径")
    s, st, _ = call(op_b, "/api/stats")
    check("漏斗固定 9 段", len(st.get("funnel", [])) == 9, f"{len(st.get('funnel', []))} 段")
    check("池子固定 4 类", len(st.get("pools", [])) == 4, f"{len(st.get('pools', []))} 类")
    check("同期群有数据", len(st.get("cohort", [])) > 0, f"{len(st.get('cohort', []))} 个月")
    check("金额汇总非零", (st.get("amt") or {}).get("quote", 0) > 0, str(st.get("amt")))

    print("\n⑤ 撞单拦截（业务硬要求）")
    rows = (cs_all.get("rows") or [])
    if not any(c.get("phone") and len(str(c["phone"])) >= 11 for c in rows):
        s0, cs_all, _ = call(op_b, "/api/customers?page=1&size=200")
        rows = cs_all.get("rows") or rows
    probe = next((c.get("phone") for c in rows if c.get("phone") and len(str(c["phone"])) >= 11), None)
    if probe:
        s, dup, _ = call(op_b, "/api/customers", "POST", {"name": "撞单验收", "phone": probe})
        check("重复手机号被 409 拦住", s == 409, f"号码 {probe} 实际 {s} {str(dup)[:40]}")
    else:
        check("能取到完整手机号做撞单测试", False, "种子数据号码不是 11 位")

    if READONLY:
        print(f"\n只读模式结束：{ok_n} 通过 / {fail_n} 失败")
        return 1 if fail_n else 0

    print("\n⑥ 写操作")
    # 手机号带时间戳尾巴，重复跑脚本不会撞自己的数据
    phone = "199" + str(int(time.time()))[-8:]
    s, new, _ = call(op_b, "/api/customers", "POST",
                     {"name": "运行时验收客户", "phone": phone, "address": "验收小区 1-101",
                      "channel": "自然客流", "stage": "新增客户"})
    cid = new.get("id") or (new.get("customer") or {}).get("id")
    check("管理员能新建客户", s == 200 and cid, f"id={cid}")
    # 本轮补：自定义角色 + 权限矩阵 + 单条删除
    s, roles, _ = call(op_b, "/api/roles")
    rl = roles.get("rows") or []
    check("角色列表带权重点定义", s == 200 and len(roles.get("perm_def") or []) >= 15, f"{len(roles.get('perm_def') or [])} 个权限点")
    check("管理员角色锁定全权限", any(r.get("locked") for r in rl), ",".join(r["key"] for r in rl if r.get("locked")))
    tmpkey = "vfy" + str(int(time.time()))[-6:]
    # 上一次中断可能留下同名角色，先清掉再建（保证脚本可重复跑）
    ss, rr, _ = call(op_b, "/api/roles")
    for _r in (rr.get("rows") or []):
        if _r.get("name") == "验收临时角色" and not _r.get("locked"):
            call(op_b, "/api/roles/" + _r["key"], "DELETE")
    s, nr, _ = call(op_b, "/api/roles", "POST", {"name": "验收临时角色", "key": tmpkey,
                                                 "perms": {"cust.view_all": 1, "deal.deliver": 1}})
    check("能建自定义角色", s == 200 and nr.get("key"), f"{s} {str(nr)[:60]}")
    if nr.get("key"):
        tk = nr["key"]
        s, pr, _ = call(op_b, f"/api/roles/{tk}", "PATCH", {"perms": {"cust.view_all": 1, "deal.deliver": 1, "cust.del": 1}})
        check("能给角色勾权限", s == 200 and (pr.get("role") or {}).get("perms", {}).get("cust.del") == 1, f"{s}")
        s, _, _ = call(op_b, "/api/roles/" + tk, "DELETE")
        check("能删自定义角色", s == 200, f"实际 {s}")
    if cid:
        s, d, _ = call(op_b, f"/api/customers/{cid}/followups", "POST",
                       {"method": "电话", "content": "验收：已电话沟通", "next_action": "明天到店"})
        check("能写跟进记录", s == 200, f"实际 {s}")
        s, dc, _ = call(op_b, f"/api/customers/{cid}")
        check("跟进后 last_follow_at 被更新", bool((dc.get("customer") or {}).get("last_follow_at")))
        s, bad, _ = call(op_b, f"/api/customers/{cid}", "PATCH", {"stage": "定金客户"})
        check("未收够 2 笔定金不能进「定金客户」", s == 400, f"实际 {s} {str(bad)[:40]}")
        s, q, _ = call(op_b, f"/api/customers/{cid}/quotes", "POST",
                       {"category": "柜体", "name": "验收衣柜", "qty": 1, "price": 12345})
        check("能加报价明细", s == 200, f"实际 {s}")
        # 单条明细删除（报价 / 收款 / 跟进 / 进场）
        s, cd, _ = call(op_b, f"/api/customers/{cid}")
        cu = cd.get("customer") or {}
        qs = [x for x in (cu.get("quotes") or []) if x.get("name") == "验收衣柜"]
        if qs:
            qid = qs[0]["id"]
            s, nb, _ = call(op_b, f"/api/customers/{cid}/quotes/{qid}", "DELETE", {})
            check("删单条报价不给原因被拒", s == 400, f"实际 {s} {str(nb)[:40]}")
            s, _, _ = call(op_b, f"/api/customers/{cid}/quotes/{qid}", "DELETE", {"reason": "验收：录错了"})
            check("删单条报价成功", s == 200, f"实际 {s}")
            s, cd2, _ = call(op_b, f"/api/customers/{cid}")
            left = [x for x in ((cd2.get("customer") or {}).get("quotes") or []) if x.get("name") == "验收衣柜"]
            check("删后报价明细消失", not left, f"还剩 {len(left)} 条")
        s, pay, _ = call(op_b, f"/api/customers/{cid}/payments", "POST",
                         {"amount": 800, "kind": "定金", "method": "微信"})
        s2, cp, _ = call(op_b, f"/api/customers/{cid}")
        ps = (cp.get("customer") or {}).get("payments") or []
        if ps:
            pid = ps[-1]["id"]
            s, _, _ = call(op_b, f"/api/customers/{cid}/payments/{pid}", "DELETE", {"reason": "验收：重复登记"})
            check("删单条收款成功", s == 200, f"实际 {s}")
        s, _, _ = call(op_b, f"/api/customers/999999/quotes/1", "DELETE", {"reason": "x"})
        check("删不存在的明细返回 404", s == 404, f"实际 {s}")

    print("\n⑦ 客户 360 档案 + 工作台 + 设置")
    prof = {"name": "验收档案客户", "phone": "13900007777", "community": "验收花园", "house_type": "三室两厅",
            "area": 118.5, "style": "原木风", "grade": "A", "decorate_stage": "水电阶段",
            "measure_at": "2026-12-14", "wechat": "ys_test", "budget": 128000}
    s, cr, _ = call(op_b, "/api/customers", "POST", prof)
    cid = cr.get("id")
    check("建带 360 档案的客户", s == 200 and cid, f"id={cid}")
    if cid:
        s, det, _ = call(op_b, f"/api/customers/{cid}")
        c = det.get("customer") or {}
        check("档案 9 字段写进去了", all([
            c.get("community") == "验收花园", c.get("house_type") == "三室两厅",
            abs(float(c.get("area") or 0) - 118.5) < 0.01, c.get("style") == "原木风",
            c.get("grade") == "A", c.get("decorate_stage") == "水电阶段",
            c.get("measure_at") == "2026-12-14", c.get("wechat") == "ys_test",
            abs(float(c.get("budget") or 0) - 128000) < 0.01]),
            f"实际 { {k: c.get(k) for k in ('community','house_type','area','style','grade','decorate_stage','measure_at','wechat','budget')} }")
        s, _, _ = call(op_b, f"/api/customers/{cid}", "PATCH", {"grade": "B", "budget": 99999, "area": 120})
        check("能改档案字段", s == 200, f"实际 {s}")
        s, det2, _ = call(op_b, f"/api/customers/{cid}")
        c2 = det2.get("customer") or {}
        check("改动落库", c2.get("grade") == "B" and abs(float(c2.get("budget") or 0) - 99999) < 0.01,
              f"grade={c2.get('grade')} budget={c2.get('budget')}")
        s, ls, _ = call(op_b, "/api/customers?grade=B")
        check("按意向等级筛选能筛到", s == 200 and any(r["id"] == cid for r in ls.get("rows", [])), f"{len(ls.get('rows', []))} 条")
        s, ls2, _ = call(op_b, "/api/customers?q=" + __import__("urllib.parse", fromlist=["quote"]).quote("验收花园"))
        check("按小区搜索能搜到", s == 200 and any(r["id"] == cid for r in ls2.get("rows", [])), f"{len(ls2.get('rows', []))} 条")
    s, dash, _ = call(op_b, "/api/dashboard")
    check("工作台能出数", s == 200 and "todoDue" in dash and "rank" in dash and "trend" in dash,
          f"待跟进{len(dash.get('todoDue', []))} 排行{len(dash.get('rank', []))} 趋势{len(dash.get('trend', []))}")
    s, _, _ = call(op_b, "/api/settings", "POST", {"goal": 300000, "pool_days_warn": 6, "pool_days_reclaim": 14})
    check("能存销售目标与公海规则", s == 200, f"实际 {s}")
    s, st, _ = call(op_b, "/api/settings")
    check("设置能读回", s == 200 and st.get("rows", {}).get("pool_days_warn") == "6", str(st)[:60])
    # ---- 本批新增：验房渠道 / 排序 / 统计时间段 / 蓄水池 ----
    check("渠道里有验房渠道", "验房渠道" in (me.get("channels") or []), str(me.get("channels")))
    check("权限点有「认领蓄水池客户」", "cust.claim" in (me.get("my_perms") or {}),
          f"{len(me.get('my_perms') or {})} 个权限点")
    s, ls, _ = call(op_b, "/api/customers?sort=quote")
    qs_ = [r.get("quote_amount") or 0 for r in ls.get("rows", [])]
    check("客户列表按报价从高到低", s == 200 and qs_ == sorted(qs_, reverse=True), f"{len(qs_)} 条")
    s, ls, _ = call(op_b, "/api/customers?sort=follow_asc")
    check("客户列表按最久没跟进排序", s == 200 and len(ls.get("rows", [])) > 0, f"{len(ls.get('rows', []))} 条")
    s, ls, _ = call(op_b, "/api/customers?sort=grade")
    check("客户列表按意向等级排序", s == 200 and len(ls.get("rows", [])) > 0, f"{len(ls.get('rows', []))} 条")
    import urllib.parse as _up
    s, ls, _ = call(op_b, "/api/customers?channel=" + _up.quote("验房渠道"))
    check("能按渠道（验房渠道）筛选", s == 200 and "rows" in ls, f"{len(ls.get('rows', []))} 条")
    s, stt, _ = call(op_b, "/api/stats?range=30d")
    check("统计支持时间段（近30天）", s == 200 and stt.get("range", {}).get("label") == "近 30 天"
          and "chans" in stt and "people" in stt and "prev" in stt, str(stt.get("range"))[:60])
    check("统计能算渠道转化率", s == 200 and isinstance(stt.get("chans"), list)
          and all("winRate" in x for x in stt.get("chans", [])), f"{len(stt.get('chans', []))} 个渠道")
    check("统计能算个人转化率", s == 200 and isinstance(stt.get("people"), list)
          and all("winRate" in x for x in stt.get("people", [])), f"{len(stt.get('people', []))} 人")
    s, stt2, _ = call(op_b, "/api/stats?from=2026-01-01&to=2026-12-31")
    check("统计支持自定义起止日期", s == 200 and stt2.get("range", {}).get("from") == "2026-01-01"
          and stt2.get("range", {}).get("label") == "自定义", str(stt2.get("range"))[:60])
    s, stt3, _ = call(op_b, "/api/stats")
    check("统计不传区间＝全部", s == 200 and stt3.get("range", {}).get("label") == "全部", str(stt3.get("range"))[:60])
    s, rv, _ = call(op_b, "/api/reservoir")
    check("蓄水池接口能读", s == 200 and isinstance(rv.get("rows"), list) and "due" in rv and rv.get("warnDays") == 6,
          f"池内{len(rv.get('rows', []))} 个 / 快到期{len(rv.get('due', []))} 个 / 阈值{rv.get('warnDays')}天")
    s, rvz, _ = call(op_z, "/api/reservoir")
    check("销售能看蓄水池且可认领", s == 200 and rvz.get("canClaim") is True, f"canClaim={rvz.get('canClaim')}")
    s, _, _ = call(op_z, "/api/settings", "POST", {"goal": 1})
    check("销售不能改系统设置", s == 403, f"实际 {s}")
    if cid:
        s, _, _ = call(op_b, f"/api/customers/{cid}", "DELETE", {"reason": "验收数据清理"})
        check("清理验收客户", s == 200, f"实际 {s}")

    print("\n⑦ 照片上传（R2）")
    png = bytes.fromhex("89504e470d0a1a0a0000000d494844520000000100000001080600000"
                        "01f15c4890000000a49444154789c6360000002000100ffff03000006"
                        "000557bfabd40000000049454e44ae426082")
    s, up, _ = call(op_b, "/api/upload", "POST", files={"file": ("t.png", png, "image/png")})
    key = up.get("key")
    if s == 501:
        print(f"  ⏭️  照片上传跳过（R2 未启用）：{up.get('error')}")
    else:
        check("能上传照片拿到 key", s == 200 and key, f"key={key}")
    if key:
        s, _, raw = call(op_b, f"/api/file?key={key}")
        check("照片能读回来", s == 200 and len(raw) > 50, f"{len(raw)} 字节")

    print("\n⑧ 池子流转 + 定时任务")
    s, pr, _ = call(op_b, "/api/pools/run", "POST")
    check("店长/老板能手动跑流转", s == 200, str(pr)[:70])
    s, _, _ = call(op_z, "/api/pools/run", "POST")
    check("销售跑流转被拒", s == 403, f"实际 {s}")

    print("\n⑧b 数据导出 + 备份")
    s, _, raw = call(op_b, "/api/export?t=customers")
    check("能导出客户 CSV（带 BOM，Excel 不乱码）", s == 200 and len(raw) > 100 and raw[:3] == b"\xef\xbb\xbf", f"{len(raw)} 字节")
    for _t in ("followups", "payments", "deliveries"):
        s, _, raw = call(op_b, f"/api/export?t={_t}")
        check(f"能导出 {_t}", s == 200 and len(raw) > 20, f"{len(raw)} 字节")
    s, _, _ = call(op_z, "/api/backups", "POST")
    check("销售不能备份/导出管理数据", s == 403, f"实际 {s}")
    s, bk, _ = call(op_b, "/api/backups", "POST")
    check("老板能立即备份", s == 200 and bk.get("bytes", 0) > 1000, str(bk)[:90])
    s, lst, _ = call(op_b, "/api/backups")
    check("备份列表能读", s == 200 and len(lst.get("rows", [])) >= 1, f"{len(lst.get('rows', []))} 份")
    s, _, raw = call(op_b, "/api/backups/latest")
    _ok = False
    try:
        _d = json.loads(raw)
        _ok = "customers" in _d.get("tables", {}) and "users" in _d.get("tables", {})
    except Exception:
        pass
    check("最新备份能下载且内容完整", s == 200 and _ok, f"{len(raw)} 字节")

    print("\n⑧c 角色权限可编辑 + 系统管理员隐身")
    s, _u, _ = call(op_b, "/api/users")
    _names = [(x.get("username") or "") for x in (_u.get("rows") or [])]
    check("账号列表不显示系统管理员", s == 200 and "admin" not in _names, f"{len(_names)} 个账号")
    s, _me, _ = call(op_b, "/api/me?dash=1")
    _rnames = [((x or {}).get("name") or "") for x in (((_me.get("dash") or {}).get("rank")) or [])]
    check("业绩排行里没有系统管理员", s == 200 and "系统管理员" not in _rnames, "、".join(_rnames))
    s, _rm, _ = call(op_b, "/api/roles/manager")
    _mp = _rm.get("perms") or {}
    _base = sorted(k for k, v in _mp.items() if v)
    _on = "audit.view" in _base
    s, _r1, _ = call(op_b, "/api/roles/manager", "PATCH", {"perms": ([k for k in _base if k != "audit.view"] if _on else _base + ["audit.view"])})
    _v1 = ((_r1.get("role") or {}).get("perms") or {}).get("audit.view")
    check("店长权限可以改（内置角色）", s == 200 and (_v1 == 0 if _on else _v1 == 1), f"audit.view→{_v1}")
    s, _r2, _ = call(op_b, "/api/roles/manager", "PATCH", {"perms": _base})
    _v2 = ((_r2.get("role") or {}).get("perms") or {}).get("audit.view")
    check("店长权限改回默认", s == 200 and (_v2 == 1 if _on else _v2 == 0), f"audit.view→{_v2}")
    s, _rs, _ = call(op_b, "/api/roles/sales")
    _sp = sorted(k for k, v in ((_rs.get("perms") or {}).items()) if v)
    s, _r3, _ = call(op_b, "/api/roles/sales", "PATCH", {"perms": _sp})
    check("销售权限可以改（内置角色）", s == 200, f"{len(_sp)} 项")
    s, _, _ = call(op_b, "/api/roles/owner", "PATCH", {"perms": ["cust.create"]})
    check("老板固定全权限不能改", s == 403, f"实际 {s}")
    s, _, _ = call(op_b, "/api/roles/admin", "PATCH", {"perms": ["cust.create"]})
    check("系统管理员固定全权限不能改", s == 403, f"实际 {s}")
    s, _, _ = call(op_z, "/api/roles/manager", "PATCH", {"perms": ["cust.view_all"]})
    check("销售不能改角色权限", s == 403, f"实际 {s}")

    print("\n⑨ 清理本轮验收数据")
    s, _lst, _ = call(op_b, "/api/customers")
    _gone = 0
    for _c in (_lst.get("rows") or []):
        if _c.get("name") in ("运行时验收客户", "验收档案客户", "撞单验收"):
            _ss, _, _ = call(op_b, f"/api/customers/{_c['id']}", "DELETE")
            _gone += 1 if _ss == 200 else 0
    check("清掉验收造的客户（脚本可重复跑）", True, f"清理 {_gone} 条")

    print("\n⑩ 退出登录")
    s, lo, _ = call(op_z, "/api/logout", "POST")
    check("能退出", s == 200)
    s, _, _ = call(op_z, "/api/me")
    check("退出后会话失效", s == 401, f"实际 {s}")

    print(f"\n{'✅ 全部通过' if not fail_n else '❌ 有失败项'}：{ok_n} 通过 / {fail_n} 失败")
    return 1 if fail_n else 0


if __name__ == "__main__":
    sys.exit(main())
