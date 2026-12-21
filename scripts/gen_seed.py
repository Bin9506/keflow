"""生成演示用 seed.sql —— 全部是随机编出来的假数据，不来自任何真实客户。
用法: python3 scripts/gen_seed.py      （固定随机种子，重复运行结果一致）
账号不在这里建：由 adapter/init.js 在首次启动时创建（演示模式多建 6 个岗位账号）。
"""
import os, random
from datetime import date, timedelta

OUT = os.path.join(os.path.dirname(__file__), "..", "seed.sql")
R = random.Random(20261221)
TODAY = date(2026, 12, 21)
N = 128

STAGES = ["新增客户", "意向客户", "方案报价", "定金客户", "方案深化", "成交客户", "方案下单", "落地交付安装", "已结案"]
# 账号 id 与 adapter/init.js 保持一致
SALES = [3, 4, 5, 7, 8, 9]          # 销售
SALES_W = [22, 20, 16, 18, 14, 10]  # 各人客户量不一样，对比图才有看头
MANAGER, SCHEME, DETAIL = 2, 10, 11
NAMES = {2: "店长", 3: "张三", 4: "李四", 5: "王五", 7: "陈曦", 8: "林悦", 9: "周航", 10: "苏琪", 11: "顾岩"}
# 每个销售各阶段的"留存率"略有差别
SKILL = {3: 1.00, 4: 1.12, 5: 0.92, 7: 1.05, 8: 0.85, 9: 0.95, 2: 1.0}
KEEP = [0.84, 0.72, 0.66, 0.86, 0.80, 0.78, 0.74, 0.55]   # 走到下一阶段的基础概率

SUR = "林苏顾沈陆叶程方宋唐许韩冯曹彭邓萧田董潘袁蔡余杜戴夏钟汪任姜范石姚谭廖邹熊金郝孔白崔康毛邱秦江史"
GIVEN = ["晓晨", "一鸣", "思远", "雨桐", "子涵", "嘉怡", "浩然", "梓萱", "明轩", "诗琪", "宇航", "欣妍", "俊熙", "可馨", "文博",
         "若溪", "天佑", "静怡", "博文", "语嫣", "志远", "婉清", "睿", "楠", "悦", "航", "岚", "澜", "宁", "舟", "禾", "乔", "安然", "景行", "知夏"]
COMM = ["星河湾", "云栖里", "梧桐苑", "锦绣华庭", "观澜府", "青枫园", "半岛壹号", "溪山悦", "紫宸台", "和风雅居", "望江名邸", "听澜小筑",
        "东湖春晓", "翡翠天境", "松鹤园", "银杏里", "海棠公馆", "朗月轩"]
AREA_OF = ["城东", "城西", "城南", "城北", "高新区", "滨江"]
CH = [("小区渠道", 26), ("设计师渠道", 18), ("自然客流", 16), ("线上渠道", 16), ("异业渠道", 12), ("老带新", 12)]
HOUSE = [("两室一厅", 78, 96), ("三室一厅", 98, 118), ("三室两厅", 115, 142), ("四室两厅", 140, 176), ("复式", 165, 230), ("别墅", 240, 380)]
STYLE = ["现代简约", "奶油风", "新中式", "轻奢", "原木风", "北欧"]
DECO = ["毛坯", "水电阶段", "泥木阶段", "油漆阶段", "精装房改造", "旧房翻新"]
TAGS = ["全屋定制", "预算敏感", "老房翻新", "改善型", "婚房", "学区房", "高端客户", "复式", "对比过别家", "急单", "看重环保", "设计师带单"]
ROOMS = ["主卧", "次卧", "儿童房", "书房", "客厅", "餐厅", "玄关", "阳台", "衣帽间"]
ITEMS = [("柜体", "衣柜", "2400*600*2700", 1180), ("柜体", "定制柜", "3000*400*2400", 1080), ("柜体", "书柜", "1800*350*2400", 980),
         ("柜体", "鞋柜", "1200*400*2400", 1050), ("柜体", "餐边柜", "2000*450*2400", 1120), ("柜体", "榻榻米", "2000*1500*450", 1380)]
FU_BY_RANK = {
    1: ["首次电话沟通，了解到房子刚交付，约周末到店", "加了微信，发了案例图册，客户说先看看", "电话未接，微信留言介绍了门店活动"],
    2: ["到店看了样柜，对奶油风比较感兴趣，问了板材环保等级", "聊了预算和工期，客户想先量房再定", "发了同小区案例，客户反馈风格合适"],
    3: ["上门量房完成，方案和报价已发，客户说要和家人商量", "讲解了报价明细，客户觉得偏高，在对比另一家", "修改了一版方案，去掉了阳台柜，报价已更新"],
    4: ["客户到店交了定金，约了下周深化图纸", "定金已收，确认了板材颜色和五金品牌", "沟通定金后的流程，客户希望春节前进场"],
    5: ["深化图纸第一版已出，客户提了三处修改", "和客户逐个房间过了一遍尺寸，确认拉手款式", "深化图已确认签字，准备签合同"],
    6: ["合同已签，首款已到账，安排下单排期", "和客户确认了进场时间和物业手续", "回访客户，对签约流程满意"],
    7: ["已下单到工厂，预计三周后到货", "工厂反馈排产正常，跟客户同步了进度", "到货时间确定，提前约了安装师傅"],
    8: ["首批柜体已进场安装，现场拍照发给客户", "安装进度过半，客户提出一处收口要调整", "补件已到，约了二次上门"],
    9: ["安装验收完成，客户签了验收单，尾款已结清", "回访客户使用情况，反馈良好，愿意帮忙介绍", "已结案归档，售后保修卡已交付"],
}
NEXT_BY_RANK = {1: "约到店", 2: "约量房", 3: "跟进报价反馈", 4: "安排深化", 5: "确认图纸签合同", 6: "安排下单", 7: "跟进到货", 8: "跟进安装验收", 9: ""}
METHODS = ["微信", "电话", "到店", "到家/量房"]
INVALID = ["已在别家签约", "房子暂不装修", "预算差距太大", "联系不上，号码停机", "只是随便问问"]


def q(v):
    if v is None:
        return "NULL"
    if isinstance(v, float):
        return repr(round(v, 2))
    if isinstance(v, int):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def ts(d, h=None):
    if d is None:
        return None
    h = R.randint(9, 19) if h is None else h
    return f"{d.isoformat()}T{h:02d}:{R.randint(0, 59):02d}:00+08:00"


def wpick(pairs):
    return R.choices([p[0] for p in pairs], weights=[p[1] for p in pairs])[0]


def main():
    L = ["-- 自动生成（scripts/gen_seed.py），全部为随机演示数据，勿手改",
         "DELETE FROM followups; DELETE FROM deliveries; DELETE FROM payments; DELETE FROM quotes; DELETE FROM customers; DELETE FROM audit; DELETE FROM sessions;"]
    used, fu_id, q_id, p_id, d_id = set(), 0, 0, 0, 0
    # 录入日期：近 8 个月，越近越多一点
    months = [(2026, m) for m in range(5, 13)]
    mw = [9, 11, 13, 14, 16, 19, 23, 23]
    rows = []
    for i in range(1, N + 1):
        y, m = R.choices(months, weights=mw)[0]
        last = 21 if m == 12 else 28
        created = date(y, m, R.randint(1, last))
        rows.append(created)
    rows.sort()
    for i, created in enumerate(rows, start=1):
        while True:
            name = R.choice(SUR) + R.choice(GIVEN)
            if name not in used:
                used.add(name); break
        owner = MANAGER if R.random() < 0.05 else R.choices(SALES, weights=SALES_W)[0]
        age = (TODAY - created).days
        # 走到哪一步：时间越久越可能走得远
        rank = 1
        for k, p in enumerate(KEEP, start=1):
            need = [2, 6, 12, 20, 28, 36, 50, 75][k - 1]
            if age < need:
                break
            if R.random() < min(0.97, p * SKILL[owner]):
                rank = k + 1
            else:
                break
        stage = STAGES[rank - 1]
        ch = wpick(CH)
        house, a0, a1 = R.choice(HOUSE)
        area = R.randint(a0, a1)
        comm = R.choice(COMM)
        addr = f"{R.choice(AREA_OF)}·{comm} {R.randint(1, 28)}-{R.randint(1, 4)}-{R.randint(2, 32)}0{R.randint(1, 4)}"
        phone = R.choice(["130", "131", "155", "166", "177", "186", "199"]) + f"0000{i:04d}"   # 0000 段，明显是假号
        grade = "" if rank >= 6 else R.choices(["A", "B", "C", ""], weights=[3, 4, 3, 1])[0]
        if rank in (4, 5):
            grade = R.choice(["A", "A", "B"])
        budget = round(area * R.uniform(650, 1150), -3)
        # 金额
        quote = deal = paid = 0.0
        qlines = []
        if rank >= 3:
            rooms = R.sample(ROOMS, R.randint(3, 6))
            for seq, rm in enumerate(rooms, start=1):
                cat, nm, spec, price = R.choice(ITEMS)
                qty = round(R.uniform(4.5, 16.0), 1)
                qlines.append((seq, cat, rm + nm, spec, qty, float(price), round(qty * price, 2)))
            top = round(R.uniform(2.4, 5.2), 1)
            qlines.append((len(qlines) + 1, "台面", "石英石台面", f"{top}m", top, 880.0, round(top * 880, 2)))
            sub = sum(x[6] for x in qlines)
            fee = round(sub * 0.08, 0)
            qlines.append((len(qlines) + 1, "安装", "安装服务费(含五金)", "全屋", 1.0, fee, fee))
            quote = round(sum(x[6] for x in qlines), 2)
        pays = []
        if rank >= 4:
            dep = float(R.choice([3000, 5000, 5000, 8000, 10000]))
            pays.append(("定金", dep, created + timedelta(days=R.randint(14, 24))))
        if rank >= 6:
            deal = round(quote * R.uniform(0.92, 1.0), -2)
            ratio = {6: R.choice([0.3, 0.5, 0.5]), 7: R.choice([0.5, 0.6]), 8: R.choice([0.6, 0.8, 0.95]), 9: 1.0}[rank]
            target = round(deal * ratio, -2)
            rest = max(0.0, target - pays[0][1])
            d0 = created + timedelta(days=R.randint(30, 40))
            if rank >= 8 and rest > 20000:
                a = round(rest * 0.6, -2)
                pays.append(("进度款", a, d0)); pays.append(("尾款" if rank == 9 else "进度款", rest - a, d0 + timedelta(days=R.randint(25, 45))))
            elif rest > 0:
                pays.append(("进度款", rest, d0))
        pays = [(k, a, min(d, TODAY)) for k, a, d in pays]
        paid = round(sum(a for _, a, _ in pays), 2)
        # 池状态
        pool, inv = "正常", None
        if rank <= 3 and age > 45:
            x = R.random()
            if x < 0.22: pool, inv = "无效", R.choice(INVALID)
            elif x < 0.50: pool = "蓄水池"
        elif rank <= 2 and age > 10 and R.random() < 0.12:
            pool = "待跟进"
        # 跟进记录
        nfu = min(rank + R.randint(0, 2), 7) if age > 0 else 1
        span = max(1, age)
        days = sorted({min(age, int(span * (k + R.random() * 0.8) / nfu)) for k in range(nfu)})
        if pool in ("蓄水池", "无效"):
            days = [d for d in days if d < age - 12] or [0]
        fus = []
        for k, off in enumerate(days):
            r_at = max(1, min(rank, round((k + 1) / len(days) * rank)))
            fus.append((created + timedelta(days=off), R.choice(METHODS[:2]) if r_at == 1 else R.choice(METHODS),
                        R.choice(FU_BY_RANK[r_at]), NEXT_BY_RANK[r_at]))
        last_f = fus[-1][0]
        # 下次跟进：成交前的客户才排；一部分已逾期、一部分就是今天
        nxt = None
        if rank < 6 and pool == "正常":
            x = R.random()
            if x < 0.16: nxt = TODAY - timedelta(days=R.randint(1, 12))
            elif x < 0.30: nxt = TODAY
            else: nxt = TODAY + timedelta(days=R.randint(1, 9))
        elif rank in (6, 7, 8):
            nxt = TODAY + timedelta(days=R.randint(2, 14))
        if rank == 3 and pool == "正常" and R.random() < 0.3:      # 报价很久没签的
            last_f = min(last_f, TODAY - timedelta(days=R.randint(8, 15)))
            fus[-1] = (last_f,) + fus[-1][1:]
        tags = ",".join(R.sample(TAGS, R.randint(1, 2)))
        note = fus[-1][2][:40]
        su = SCHEME if rank >= 3 else None
        du = DETAIL if rank >= 5 else None
        L.append(
            "INSERT INTO customers(id,code,name,phone,phone_norm,address,channel,stage,stage_rank,max_rank,pool,owner_id,created_at,last_follow_at,"
            "next_follow_at,quote_amount,deal_amount,paid_amount,tags,note,invalid_reason,updated_at,community,house_type,area,style,grade,decorate_stage,"
            "wechat,budget,scheme_user_id,detail_user_id) VALUES ("
            + ",".join(q(v) for v in [i, f"C{i:04d}", name, phone, phone, addr, ch, stage, rank, rank, pool, owner, ts(created), ts(last_f),
                                      ts(nxt, 10), quote, deal, paid, tags, note, inv, ts(max(last_f, created)), comm, house, area, R.choice(STYLE),
                                      grade, R.choice(DECO), "", budget, su, du]) + ");")
        for (at, mth, content, nx) in fus:
            fu_id += 1
            t = ts(at)
            L.append("INSERT INTO followups(id,customer_id,at,method,content,next_action,user_id,effective,created_at) VALUES ("
                     + ",".join(q(v) for v in [fu_id, i, t, mth, content, nx, owner, 1, t]) + ");")
        for (seq, cat, nm, spec, qty, price, amt) in qlines:
            q_id += 1
            L.append("INSERT INTO quotes(id,customer_id,seq,category,name,spec,qty,price,amount,note,created_at) VALUES ("
                     + ",".join(q(v) for v in [q_id, i, seq, cat, nm, spec, qty, price, amt, None, ts(created + timedelta(days=min(age, 10)))]) + ");")
        for seq, (kind, amt, d) in enumerate(pays, start=1):
            p_id += 1
            L.append("INSERT INTO payments(id,customer_id,seq,pay_date,amount,method,kind,note,created_at) VALUES ("
                     + ",".join(q(v) for v in [p_id, i, seq, d.isoformat(), float(amt), R.choice(["银行转账", "微信/支付宝", "POS刷卡"]), kind, None, ts(d)]) + ");")
        if rank >= 8:
            d1 = min(TODAY, created + timedelta(days=R.randint(70, 85)))
            vis = [("首次进场", "柜体进场安装，现场已保护")] + ([("二次进场", "补件安装、收口调整")] if rank == 9 or R.random() < 0.5 else [])
            for t_, (kind, nt) in enumerate(vis, start=1):
                d_id += 1
                dd = min(TODAY, d1 + timedelta(days=(t_ - 1) * R.randint(6, 12)))
                L.append("INSERT INTO deliveries(id,customer_id,at,times,kind,note,checker,created_at) VALUES ("
                         + ",".join(q(v) for v in [d_id, i, ts(dd, 9), t_, kind, nt, None, ts(dd)]) + ");")
    L.append("INSERT INTO audit(at,actor_id,actor_name,entity,entity_id,action,from_val,to_val,reason) VALUES "
             "('2026-12-21T00:00:00+08:00',1,'系统','system',0,'seed','','','演示数据初始化');")
    open(OUT, "w", encoding="utf-8").write("\n".join(L) + "\n")
    print(f"seed.sql: 客户 {N} / 跟进 {fu_id} / 报价行 {q_id} / 收款 {p_id} / 交付 {d_id}")


if __name__ == "__main__":
    main()
