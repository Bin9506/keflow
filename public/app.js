/* 看板统计区隐藏的卡片（2026-12-19）：改成 false 即恢复，代码都还在 */
const STAT_HIDE = {steps:true, ownerRate:true, channels:true, trend:true, ownerAmount:true, recvKpi:true, myTasks:true, receivable:true, funnel:false, dds:true};
/* 漏斗里不显示的阶段（只影响看板漏斗这一处；阶段本身、客户数据、其它页面都不变） */
const FUNNEL_HIDE_STAGES = [];
/* 菜单（2026-12-19 精简；后把「问题单」放回顶栏）：看板 = 原「工作台」+「统计」合并；团队 = 原「客户」；问题单 = 原「售后」；设置 = 原「人事与设置」。
   订单交付 / 待办 / 财务 只是不在菜单里显示，页面、数据、接口都还在：
   想放回来，把 HIDDEN_TABS 里对应的一项挪回 TABS，并把它的 key 加进 NAV 即可（问题单是否显示看 navTabs 里的权限判断）。 */
const TABS = [['home','看板'],['list','团队'],['issues','问题单'],['pool','客户池'],['dlv','交付'],['finance','财务'],['admin','设置']];
const HIDDEN_TABS = [['proj','订单交付'],['warn','待办']];
const NAV = [['',['home','list','issues','pool','dlv','finance','admin']]];
const tabOn = k => TABS.some(t => t[0] === k);   // 这个菜单项当前是否启用（被隐藏的模块不再给入口）
const NAV_ICON = {
  me:'<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c.7-4 3.6-6 7.5-6s6.8 2 7.5 6"/>',
  home:'<rect x="3.5" y="3.5" width="7" height="8" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="5" rx="1.6"/><rect x="13.5" y="11.5" width="7" height="9" rx="1.6"/><rect x="3.5" y="14.5" width="7" height="6" rx="1.6"/>',
  list:'<circle cx="9" cy="8" r="3.4"/><path d="M2.8 20c.5-3.6 3-5.6 6.2-5.6s5.7 2 6.2 5.6"/><path d="M15.6 4.9a3.4 3.4 0 010 6.2M18 14.9c1.8.8 2.9 2.5 3.2 5.1"/>',
  pool:'<path d="M4 7h16M6 7l1.2 12h9.6L18 7"/><path d="M9 7V5a1.5 1.5 0 011.5-1.5h3A1.5 1.5 0 0115 5v2"/><path d="M10 11v4M14 11v4"/>',
  dlv:'<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/>',
  finance:'<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
};
const POOLTAG = {'正常':'','待跟进':'s2','蓄水池':'s1','储备池':'s3','无效':'s4'};
/* v2.5：库里的「蓄水池」界面叫「公共池」（没人跟进自动进），库里的「储备池」界面叫「蓄水池」（录入时放进去、没有负责人） */
const POOL_LABEL = {'蓄水池':'公共池','储备池':'蓄水池'};
const poolName = p => POOL_LABEL[p] || p || '';
/* v2.10 进了公共池 / 蓄水池的客户没有负责人：负责人一栏写「无」，原负责人另外写 */
const inPool = c => !!c && (c.pool === '蓄水池' || c.pool === '储备池');
const ownTxt = c => c.owner_name || (inPool(c) ? '无' : '未分配');
const poolTxt = t => String(t == null ? '' : t).replace(/蓄水池/g,'\u0001').replace(/储备池/g,'蓄水池').replace(/\u0001/g,'公共池');
const poolSysTxt = t => /储备池|自动进蓄水池|通过认领申请|从蓄水池分配|蓄水池认领|认领蓄水池/.test(String(t||'')) ? poolTxt(t) : String(t||'');
const PAY_KINDS = ['意向金','定金','中期款','全款'];
/* 问题单类型英文原码 → 中文（与后端 src/issues.rs TYPES / consts.json issueTypes 一一对应） */
const IS_TYPE_CN = { replenish:'补单补件', remake:'做错重做', transit_damage:'运输磕碰', beauty:'现场美容', missing_hw:'漏发五金', size_mismatch:'尺寸不符', color_diff:'色差', factory_delay:'工厂延期', install_damage:'安装损坏', design_change:'设计变更', other:'其他' };
const isTypeLabel = t => { const k = String(t == null ? '' : t); return IS_TYPE_CN[k] || k; };
const PAY_METHODS = ['现金','对公账户','银行转账','微信','支付宝','POS刷卡'];
const cnToday = () => new Date(Date.now() + 8*3600e3).toISOString().slice(0,10);
const poolTag = p => POOLTAG[p] || '';
/* 图表/状态色统一从设计变量取（门店换主题色时图表跟着变）；JS 里不再散落写死的色值 */
const cssVar = (k, fb) => (getComputedStyle(document.body).getPropertyValue(k).trim() || fb);
const C = {
  get pri(){ return cssVar('--acc', '#2563EB'); }, get ok(){ return cssVar('--ok', '#16A34A'); }, get warn(){ return cssVar('--warn', '#F59E0B'); }, get bad(){ return cssVar('--bad', '#DC2626'); },
  get violet(){ return cssVar('--cat-violet', '#7A2FD6'); },
  get priSoft(){ return cssVar('--acc-soft', '#EAF1FE'); }, get okSoft(){ return cssVar('--ok-soft', '#EAF7EE'); }, get warnSoft(){ return cssVar('--warn-soft', '#FFF6E5'); },
  get badSoft(){ return cssVar('--bad-soft', '#FEEEEE'); }, get violetSoft(){ return cssVar('--cat-violet-soft', '#F3E9FF'); },
};

const phead = (t, sub, right) => `<div class="phead"><div><h1>${t}</h1>${sub?`<p>${sub}</p>`:''}</div>${right?`<div class="pact">${right}</div>`:''}</div>`;
const viewSwitch = (cur)=>`<div class="seg"><button class="${cur==='list'?'pri':''}" onclick="go('list')">列表</button><button class="${cur==='board'?'pri':''}" onclick="go('board')">阶段</button></div>`;

function buildNav(){
  const tabs = navTabs();
  const act = S.tab==='board' ? 'list' : S.tab;
  dashNoFollow(S.dash);
  const od = (S.dash && S.dash.overdue) ? S.dash.overdue.length : 0;
  const badge = k => (k==='warn' && od) ? `<span class="nbd">${od}</span>` : '';
  const ico = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${NAV_ICON[k]||ICON[k]||ICON.list}</svg>`;
  const nav = $('#nav');
  if(nav) nav.innerHTML = NAV.map(([sec, ks])=>{
    const items = tabs.filter(([k])=>ks.includes(k));
    if(!items.length) return '';
    return (sec ? `<div class="navsec">${sec}</div>` : '') + items.map(([k,n])=>
      `<button class="${act===k?'on':''}" onclick="go('${k}')" title="${n}">${ico(k)}<span>${n}</span>${badge(k)}</button>`).join('');
  }).join('');
  /* v69：电脑端顶部一条导航（设置收进头像菜单）；手机底部栏 = 业务页签 + 「我的」 */
  const biz = tabs.filter(([k]) => k !== 'admin');
  const tn = $('#tnav'); if(tn) tn.innerHTML = biz.map(([k,n])=>`<button class="${act===k?'on':''}" onclick="go('${k}')">${n}${badge(k)}</button>`).join('');
  const bn = $('#bnav');
  if(bn){
    const primary = biz.slice(0, 4);
    bn.innerHTML = primary.map(([k,n])=>`<button class="${act===k?'on':''}" onclick="go('${k}')" title="${n}">${ico(k)}<span>${n}</span>${badge(k)}</button>`).join('')
      + `<button class="${act==='admin' || biz.slice(4).some(([k])=>k===act)?'on':''}" onclick="openMoreNav()">${ico('me')}<span>我的</span></button>`;
  }
  const fab = $('#fab'); if(fab) fab.style.display = (hasPerm('cust.create') && (act==='list' || (act==='home' && (!kbIsBoss() || kbLite())))) ? '' : 'none';   // 手机右下角「＋」：只在团队页和销售的看板出现，设置页和老板看板不放录入入口
  // 顶栏「新客户」与客户搜索只对能进客户列表的岗位显示（人事等非业务岗位隐藏）
  const nb = $('#btnNew'); if(nb) nb.style.display = hasPerm('cust.create') ? '' : 'none';
  const ts = document.querySelector('.tsearch'); if(ts) ts.style.display = navTabs().some(t=>t[0]==='list') ? '' : 'none';
}
function go(t){ const ok=[...navTabs().map(x=>x[0]),'board']; if(!ok.includes(t)) t='home'; if(document.body.classList.contains('dock')) closeModal(); S.cache.autoDock = (t==='list'); S.tab=t; if(window.kfTipHide) kfTipHide(); buildNav(); render(); window.scrollTo(0,0); }

/* ================= 看板 v61（2026-12-19）：老板「看」、销售「用」，同一个看板两种布局 =================
   老板视图（admin，或有「看全店客户」权限且能看统计的角色）：先看全店经营结论，录入类操作不放在这里。
   销售视图（其余岗位）：先看今天要干的活，自己的转化数字放最后、从简。
   数据全部来自原有接口（/me?dash=1、/stats、/reservoir），没有新增后端接口。 */
const KB_HIDE = { feed: true, stagePie: true, cohort: true };   /* stagePie：阶段分布饼图，2026-12-20 起隐藏，改 false 恢复；cohort：同期群转化 2027-01-02 起隐藏（后端 /stats 的 cohort 数据与这段代码都保留，改 false 即恢复） */ //   // 订单实时动态：讲的是交付模块的事，模块入口已隐藏；改成 false 即恢复（renderFeedCard 等代码都还在）
/* v2.13「看全店客户进度」(cust.view_lite) 的人：看板默认看全店（和老板同一套，只是别人客户不露联系方式），右上角可切回「我的」 */
const kbLite = () => S.me.role !== 'admin' && hasPerm('cust.view_lite') && !hasPerm('cust.view_all') && hasPerm('stats.view');
const KB_MINE_LS = () => 'kf_kb_mine_' + ((S.me && S.me.id) || 0);
const kbMine = () => { if(!kbLite()) return false; try{ return localStorage.getItem(KB_MINE_LS()) === '1'; }catch(e){ return !!S.cache.kbMineOn; } };
const kbMineQ = pre => (kbMine() ? pre + 'mine=1' : '');
function kbMineSet(on){ S.cache.kbMineOn = !!on; try{ localStorage.setItem(KB_MINE_LS(), on ? '1' : '0'); }catch(e){} S.dash = null; S.cache.kbDash = null; S.cache.actRows = null; ACT_SINCE = 0; render(); }
const kbIsBoss = () => (S.me.role === 'admin' || hasPerm('cust.view_all') || (kbLite() && !kbMine())) && hasPerm('stats.view');
const KB_RANGES = [['', '全部'], ['this_month', '本月'], ['last_month', '上月'], ['30d', '近30天'], ['90d', '近90天'], ['this_year', '今年']];
const kbMoney = x => (x == null ? '—' : '¥' + money(x));
const kbPct = (a, b) => (b ? Math.round(a / b * 1000) / 10 : 0);
const kbLive = '<span class="kb-live" title="实时数字，不随时间范围变化">实时</span>';
const kbKpi = (label, val, sub, cls) => `<div class="kpi kb-kpi${cls ? ' ' + cls : ''}"><div class="l">${label}</div><div class="v cu">${val}</div>${sub ? `<div class="ks">${sub}</div>` : ''}</div>`;
function kbFold(key, title, hint, body){
  const open = !!(S.cache.kbFold && S.cache.kbFold[key]);
  return `<div class="card kb-fold${open ? ' open' : ''}" data-k="${key}"><h3 onclick="kbFoldToggle(this)"><span>${title}</span><span class="hint" style="font-weight:400">${hint || ''}</span><span class="kb-fx">${open ? '收起' : '展开'}</span></h3><div class="kb-fb">${body}</div></div>`;
}
function kbFoldToggle(h){
  const c = h.closest('.kb-fold'); if(!c) return;
  const on = c.classList.toggle('open'); (S.cache.kbFold = S.cache.kbFold || {})[c.dataset.k] = on;
  const x = c.querySelector('.kb-fx'); if(x) x.textContent = on ? '收起' : '展开';
}
function kbGoRules(){ S.cache.adminTab = 'rules'; go('admin'); }
const kbMobile = () => window.matchMedia('(max-width:900px)').matches;
const kbDays = (a, b) => { const x = new Date(String(a).slice(0, 10)), y = new Date(String(b).slice(0, 10)); return (isNaN(x) || isNaN(y)) ? 0 : Math.max(0, Math.round((x - y) / 864e5)); };

/* ================= 看板 v69（2026-12-20）=================
   老板（admin 或能看全店+能看统计）：三栏驾驶舱，一屏放完——左：经营数字 + 整体转化；中：阶段漏斗（一排圆环）+ 渠道 + 排行；右：要盯的事 + 同期群转化。
   销售等其它岗位：收件箱——左边今天先跟谁，右边直接写跟进。
   数据仍然全部来自原有接口（/me?dash=1、/stats、/reservoir、/customers/:id、/customers/:id/followups），没有新增后端接口。 */

/* 时间范围：下拉（顶栏右侧 / 手机在页面里），自定义日期走弹窗 */
function kbRangeHtml(){
  const f = S.cache.statFilter || (S.cache.statFilter = { range: 'this_month' });
  const custom = !!(f.from || f.to), act = custom ? '__c' : (f.range || '');
  return `${kbLite() ? `<span class="seg kb-sw" role="group" aria-label="看全店还是看我的"><button type="button" class="${kbMine() ? '' : 'pri'}" onclick="kbMineSet(0)">全店</button><button type="button" class="${kbMine() ? 'pri' : ''}" onclick="kbMineSet(1)">我的</button></span>` : ''}<select class="kb-rsel" aria-label="统计时间范围" onchange="kbRangeSet(this.value)">${KB_RANGES.map(([k, t]) => `<option value="${k}"${act === k ? ' selected' : ''}>${k ? t : '全部时间'}</option>`).join('')}<option value="__c"${custom ? ' selected' : ''}>${custom ? esc((f.from || '…') + ' ~ ' + (f.to || '…')) : '自定义…'}</option></select>`;
}
function kbRangePaint(){ document.querySelectorAll('.kb-rslot').forEach(e => { e.innerHTML = (S.tab === 'home' && document.getElementById('kbBody')) ? kbRangeHtml() : ''; }); }
function kbRangeSet(v){
  if(v !== '__c'){ setRange(v); return; }
  const f = S.cache.statFilter || {};
  openModal(`<div class="mhead"><h3>自定义统计时间</h3></div>
    <div class="row"><div><label>从</label><input type="date" id="kbFrom" value="${esc(f.from || '')}"></div><div><label>到</label><input type="date" id="kbTo" value="${esc(f.to || '')}"></div></div>
    
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="kbRangeApply()">确定</button><button class="ghost" onclick="closeModal();kbRangePaint()">取消</button></div>`);
}
function kbRangeApply(){
  const a = $('#kbFrom').value || '', b = $('#kbTo').value || '';
  if(!a && !b){ toast('至少选一个日期', 'bad'); return; }
  S.cache.statFilter = { range: '', from: a, to: b }; closeModal(); kbStatsRender();
}

/* 阶段漏斗：一句大白话结论 + 一排粗柱子（每阶段一根，高度=户数，上面写户数和占新增的比例，下面写这一步掉几户） */
/* v2.10 阶段漏斗 = 现在停在每个阶段的客户数（不是「走到过」）。数法和团队名单完全一样：不分录入时间、不含无效、池里的也算，
   所以柱子上的数 = 点过去名单里的条数。一根实心粗柱 = 这个阶段现在几位；下面写占全部的百分之几；不再有虚线框和「掉了几户」。 */
/* 看板改版 B 竖柱：细高的柱子分三组——成交前（蓝）、成交后（绿，从「成交客户」起）、无效（灰）。每组下面一条组色线 +「成交前 N 位 / 成交后 N 位」；
   柱下不再写百分比（百分比只在悬停提示里）；0 位的阶段留一条浅灰底线；窄屏阶段名用两个字的简称、不换行。数法没变：柱子上的数 = 点过去名单里的条数。 */
/* 手机上整体转化的五个环：false = 3 + 2 两行（现在用的）；true = 缩小成一行五个（备选） */
const CV5_PHONE_ROW1 = true;
const FN_PRE = '#2563EB', FN_POST = '#0E9F6E', FN_INV = '#9CA3AF';
const FN_SHORT = { '新增': '新增', '意向': '意向', '提案': '提案', '报价': '报价', '定金': '定金', '方案': '方案', '深化': '深化', '成交': '成交', '下单': '下单', '生产': '生产', '交付': '交付', '验收': '验收' };
const fnShort = st => FN_SHORT[st] || String(st).replace(/客户$/, '').slice(0, 2);
function kbFunnel(stages, fn, who){
  const g = st => ((fn || []).find(y => y.stage === st) || {}).n || 0;
  if(!stages.length) return emptyBox('还没有阶段数据');
  const rows = stages.map(st => ({ st, n: g(st) })), tot = rows.reduce((a, r) => a + r.n, 0), mx = Math.max(1, ...rows.map(r => r.n));
  rows.forEach(r => { r.p = tot ? Math.round(r.n / tot * 100) : 0; });
  const top = tot ? rows.filter(r => r.n === mx) : [];
  const pre = who ? esc(who) : '';
  const sum = !tot ? `${pre}现在还没有客户` : `${pre}现在共 <b>${tot}</b> 位客户，` + (top.length > 2 ? `最多的阶段各有 <b>${mx}</b> 位` : `停在<b>${top.map(r => esc(r.st)).join('、')}</b>的最多，<b>${mx}</b> 位`);
  /* 漏斗只聚焦「成交前 → 成交后」：无效客户已移到「客户池」模块里单独计数 */
  const bar = (n, i) => `<div class="fnv-b"><b class="cu">${n}</b><i style="height:calc((100% - 28px) * ${(n / mx).toFixed(4)});animation-delay:${(i * 0.06).toFixed(2)}s"></i></div>`;
  const col = (r, i) => `<div class="fnv-c fn-go${r.n ? '' : ' z'}" onclick="fnGo(this,'${esc(r.st)}')" data-tip="${esc(r.st)}|现在 ${r.n} 位${tot ? ' · 占 ' + r.p + '%' : ''}|点一下看这些客户">${bar(r.n, i)}<span class="fnv-n"><span class="f">${esc(r.st)}</span><span class="s">${esc(fnShort(r.st))}</span></span></div>`;
  const wi = stages.indexOf('成交'), cut = wi < 0 ? rows.length : wi;
  const grp = (cls, name, list, off) => list.length ? `<div class="fnv-g ${cls}" style="flex:${list.length} 1 0"><div class="fnv-p">${list.map((r, i) => col(r, off + i)).join('')}</div><div class="fnv-t">${name} <b>${list.reduce((a, r) => a + r.n, 0)}</b> 位</div></div>` : '';
  return `<div class="fn1-sum">${sum}</div><div class="fnv">${grp('pre', '成交前', rows.slice(0, cut), 0)}${grp('post', '成交后', rows.slice(cut), cut)}</div>`;
}

/* v2.9 点漏斗的柱子或下面的阶段名 → 去团队页，只按这个阶段筛（原来的筛选条件清掉）；看板漏斗右上角选的是某个销售时，团队页也只看这个人。
   v2.10 起漏斗数的也是「现在停在这个阶段」、不分时间，和团队页同一个数法，两边数字一致。 */
function fnGo(el, st, pool){
  if(!navTabs().some(x => x[0] === 'list')) return;
  const f = pool ? { pool } : { stage: st };   // v2.10 「无效」那根柱子：按状态 = 无效 筛
  if(el && el.closest && el.closest('#fnBody')){ const v = S.cache.fnVal || ''; if(v && v !== 'cmp' && teamMode() === 'boss') f.owner = String(v); }
  S.cache.listFilter = f; S.cache.listFilterName = '';
  if($('#mask').classList.contains('on')) closeModal();
  if(window.kfTipHide) kfTipHide();
  go('list'); S.cache.autoDock = false;
  if(f.owner){ let n = 0; const iv = setInterval(() => { const e = document.querySelector('.tm-people .tm-pc.on'), bx = e && e.parentElement; if(e && bx){ bx.scrollLeft = Math.max(0, e.offsetLeft - bx.offsetLeft - (bx.clientWidth - e.offsetWidth) / 2); clearInterval(iv); } else if(++n > 20) clearInterval(iv); }, 150); }   // 选中的那位销售卡片滚到看得见的地方
}
/* 要盯的事（老板右栏）：四个数字块 + 下面名单，点数字块切换名单 */
/* v2.14 有「看全店客户进度」权限的销售看全店时：客户动态卡里的「我的逾期 / 我的未签 / 我的今日」合成一个「今天先跟谁」页签（默认就开在这一页），
   列的是他自己名下要跟的客户，点一位直接写跟进；「最新动态」仍是全店动态。老板 / 店长的卡片不变。 */
function kbWCur(){ let c = S.cache.kbWatch || (kbLite() ? 'mine' : 'act');
  if(c === 'pool') c = kbLite() ? 'mine' : 'act';
  if(kbLite()){ if(c === 'od' || c === 'sq' || c === 'td'){ S.cache.kbMineTab = c; c = 'mine'; } } else if(c === 'mine') c = 'act';
  return c; }
function kbMineTab(k){ S.cache.kbMineTab = k; S.cache.kbWatch = 'mine'; kbWatchPaint(); }
function kbWatch(k, scroll){ if(k === 'mine') S.cache.kbMineTab = 'all'; S.cache.kbWatch = k; kbWatchPaint(); if(scroll){ const el = document.getElementById('kbW'); if(el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
function kbWatchPaint(){
  const el = document.getElementById('kbW'); if(!el) return;
  const d = S.cache.kbDash || {}, today = d.today || '';
  const od = d.overdue || [], td = d.todoDue || [], sq = d.staleQuote || [];
  const res = S.cache.resRows, resN = res ? res.length + (((S.cache.resRes || {}).reserve) || []).length : ((d._pdm || {})['蓄水池'] || 0) + ((d._pdm || {})['储备池'] || 0);
  const cur = kbWCur(), lite = kbLite();
  const n = { od: d._odN || od.length, sq: sq.length, td: td.length, pool: resN };
  const mAll = lite ? ibItems() : [], mReal = mAll.filter(x => x.kind !== 'nx'), mExtra = Math.max(0, (d._odN || 0) - od.length);   // 逾期名单接口有上限，角标按真实人数补上
  n.mine = mReal.length + mExtra;
  const chip = (k, label, tone) => `<button class="kbw-c${cur === k ? ' on' : ''}${n[k] && tone ? ' ' + tone : ''}" onclick="kbWatch('${k}')"><b>${n[k]}</b><span>${label}</span></button>`;
  const row = (c, sub, right, cls, tab) => `<div class="kbw-i" onclick="openCust(${c.id}${tab ? ",'" + tab + "'" : ''})"><i class="dot ${cls}"></i><div class="kbw-t"><b>${esc(c.name)}</b><span>${sub}</span></div>${right ? `<em class="${cls}">${right}</em>` : ''}</div>`;
  const own = c => esc(c.owner_name || '未分配');
  let title, body, foot = '';
  actStart();
  if(cur === 'act'){ title = ''; const ar = S.cache.actRows;
    body = !ar ? loadingBox() : (ar.length ? ar.map(a => actRow(a, today)).join('') : emptyBox('还没有动态'));
  } else if(cur === 'od'){ title = '已逾期未跟进';
    body = od.length ? od.map(c => row(c, esc(c.stage || '') + ' · ' + own(c), '逾期 ' + kbDays(today, c.next_follow_at) + ' 天', 'bad', 'follow')).join('') : emptyBox('没有逾期的客户');
    if(n.od > od.length) foot = `只列出最久的 ${od.length} 位，共 ${n.od} 位 · `;
  } else if(cur === 'sq'){ title = '报价超 7 天未签';
    body = sq.length ? sq.map(c => row(c, esc(c.stage || '') + ' · ' + own(c), c.quote_amount ? '¥' + money(c.quote_amount) : '', 'warn')).join('') : emptyBox('没有拖着没签的报价');
  } else if(cur === 'td'){ title = '今日待跟进';
    body = td.length ? td.map(c => row(c, esc(c.stage || '') + ' · ' + own(c), '今天', 'info', 'follow')).join('') : emptyBox('今天没有到期的跟进');
  } else if(cur === 'mine'){ title = '';
    const sub = S.cache.kbMineTab || 'all', cnt = k => mReal.filter(x => k === 'all' || x.kind === k).length + (k === 'all' || k === 'od' ? mExtra : 0);
    const items = mAll.filter(x => sub === 'all' || x.kind === sub), nxOn = items.length > 0 && items.every(x => x.kind === 'nx');
    S.cache.ibCur = items.map(x => x.c.id);
    body = `<div class="seg ib-seg kbw-seg">${[['all', '全部'], ['od', '逾期'], ['td', '今日'], ['sq', '报价未签']].map(([k, t]) => `<button class="${sub === k ? 'pri' : ''}" onclick="kbMineTab('${k}')">${t} ${cnt(k)}</button>`).join('')}</div>`
      + (items.length ? (nxOn ? `<div class="ib-nxh">今天没有要跟的 · ${S.cache.ibNextDue ? '接下来要跟' : '最近更新'}</div>` : '')
          + items.map(x => `<div class="kbw-i kbw-m" data-id="${x.c.id}" onclick="ibOpen(${x.c.id})"><i class="dot ${x.cls}"></i><div class="kbw-t"><b>${esc(x.c.name)}</b><span>${esc(x.c.stage || '')}${x.c.quote_amount ? ' · ¥' + money(x.c.quote_amount) : ''} · <em class="${x.cls}">${x.txt}</em></span></div><button class="sm kbw-w" onclick="event.stopPropagation();ibOpen(${x.c.id})">写跟进</button></div>`).join('')
        : emptyBox(sub === 'all' ? (S.cache.ibNext ? '今天的跟进都做完了' : '正在看接下来要跟谁…') : '这一类现在是空的'));
    if(mExtra && (sub === 'all' || sub === 'od')) foot = `逾期只列出最久的 ${od.length} 位，共 ${d._odN} 位 · `;
  } else { title = ''; body = emptyBox('还没有动态');
  }
  const wb = '';   // v2.7 「我的工作台 →」入口去掉（kbWbOpen 代码保留）；里面还用得上的两样（待审批退款、待我确认的转交）直接列在下面
  el.classList.toggle('kbw-lite', lite);
  el.innerHTML = `<h3>客户动态 ${kbLive}</h3>
    <div class="kbw-cs ${lite ? 'k2' : 'k4'}"><button class="kbw-c kbw-a${cur === 'act' ? ' on' : ''}" onclick="kbWatch('act')"><b><i></i></b><span>最新动态</span></button>${lite ? chip('mine', '今天先跟谁', mReal.some(x => x.kind === 'od') ? 'bad' : '') : chip('od', '已逾期', 'bad') + chip('sq', '报价未签', 'warn') + chip('td', '今日待跟', '')}</div>
    ${title ? `<div class="kbw-h">${title}</div>` : ''}<div class="kbw-l">${kbTodoHtml()}${body}</div>
    <div class="kbw-f">${foot}${cur !== 'act' ? `<a href="javascript:void 0" onclick="${GO_LIST_FOLLOW}">去团队页看全部 →</a>` : ''}${wb ? ' ' + wb : ''}</div>`;
  const st = document.getElementById('kbStrip');
  if(st) st.innerHTML = lite ? `<button onclick="kbWatch('mine',1)"><b class="${mReal.some(x => x.kind === 'od') ? 'bad' : ''}">${n.mine}</b> 今天先跟谁</button>`
    : `<button onclick="kbWatch('od',1)"><b class="${n.od ? 'bad' : ''}">${n.od}</b> 逾期</button><button onclick="kbWatch('sq',1)"><b>${n.sq}</b> 报价未签</button><button onclick="kbWatch('td',1)"><b>${n.td}</b> 今日</button>`;
  kbPoolPaint();
}
/* v2.0 客户动态：谁刚对哪位客户做了什么（新录入、改阶段、写跟进、换负责人、进出公共池、报价、收款…），每 15 秒自动拉新的 */
let ACT_TIMER = null, ACT_SINCE = 0, ACT_BUSY = false;
const ACT_TONE = { create: '#2f6bff', stage: '#7a2fd6', followup: '#9aa1ad', assign: '#d97706', assign_design: '#d97706', pool: '#d97706', quote: '#0ea5e9', payment: '#0c9d3f', delivery: '#0d9488', measure: '#0d9488', deliver_step: '#0d9488', design_done: '#0c9d3f' };
function actText(a){ const st = x => String(x || '').replace('客户', ''), t = a.to_val || '', f = a.from_val || '';
  switch(a.action){
    case 'create': return '新录入' + (t ? ' · ' + st(t) : '');
    case 'stage': return st(f) + ' → ' + st(t);
    case 'followup': return t ? '跟进：' + t : '写了跟进';
    case 'claim_request': return '申请认领（' + poolName(t) + '）';
    case 'claim_reject': return '认领申请被驳回';
    case 'assign': return a.reason && /蓄水池|储备池|公共池/.test(a.reason) ? poolSysTxt(a.reason) : '负责人' + (f ? ' ' + f + ' →' : '改为') + ' ' + (t || '—');
    case 'assign_design': return a.reason || '指派了方案/深化负责人';
    case 'pool': return poolName(f || '正常') + ' → ' + poolName(t || '正常');
    case 'channel': return '渠道 ' + (f || '—') + ' → ' + (t || '—');
    case 'products': return '产品 ' + (f || '—') + ' → ' + (t || '—');
    case 'quote': return '报价' + (t ? ' ¥' + money(t) : '');
    case 'payment': return '收款' + (t ? ' ¥' + money(t) : '');
    case 'delivery': return '交付有更新';
    case 'measure': return a.reason ? '精尺：' + a.reason : '精尺有更新';
    case 'deliver_step': return a.reason ? '交付 · ' + a.reason : '交付有更新';
    case 'design_done': return a.reason || '设计已完成';
    default: return a.action; } }
function actRow(a, today){ const d = (a.at || '').slice(0, 10), tm = d === today ? (a.at || '').slice(11, 16) : (a.at || '').slice(5, 10);
  return `<div class="kbw-i${a._new ? ' act-new' : ''}" onclick="openCust(${a.cid})"><i class="dot" style="background:${ACT_TONE[a.action] || '#9aa1ad'}"></i><div class="kbw-t"><b>${esc(a.cname)}</b><span>${esc(actText(a))} · ${esc(a.actor_name || '')}</span></div><em>${tm}</em></div>`; }
async function actPoll(){
  if(!document.getElementById('kbW')){ actStop(); return; }
  if(ACT_BUSY) return; ACT_BUSY = true;
  try{ const r = await api('/activity?since=' + ACT_SINCE + kbMineQ('&')); const first = !S.cache.actRows;
    if(first || (r.rows && r.rows.length)){ (S.cache.actRows || []).forEach(x => { x._new = 0; });
      if(!first) r.rows.forEach(x => { x._new = 1; });
      S.cache.actRows = (r.rows || []).concat(S.cache.actRows || []).slice(0, 30); ACT_SINCE = r.since || ACT_SINCE;
      if(kbWCur() === 'act') kbWatchPaint(); }
  }catch(e){}
  ACT_BUSY = false;
}
function actStart(){ if(!ACT_TIMER) ACT_TIMER = setInterval(actPoll, 15000); if(!S.cache.actRows) actPoll(); }
function actStop(){ if(ACT_TIMER){ clearInterval(ACT_TIMER); ACT_TIMER = null; } }
/* 公共池名单的一行（老板右栏和销售的认领弹层共用）：认领 / 分配 / 回正常 / 判无效，按钮按权限出 */
function poolMine(cid){ const r = S.cache.resRes || {}; return (r.claims || []).find(k => Number(k.customer_id) === Number(cid) && Number(k.user_id) === Number(S.me.id) && k.status === 'pending'); }
function poolBtns(c){
  const r = S.cache.resRes || {}, mine = poolMine(c.id);
  let h = '';
  if(r.canApprove) h += `<button class="sm pri" onclick="askPoolAssign(${c.id})">分配给…</button>`;
  else if(mine) h += `<span class="tag s2">待通过</span><button class="sm" onclick="poolClaimAct(${mine.id},'cancel')">撤回</button>`;
  else if(hasPerm('cust.claim')) h += `<button class="sm pri" onclick="poolAct(${c.id},'claim')">申请认领</button>`;
  if(c.pool === '蓄水池' && hasPerm('cust.pool')) h += `<button class="sm" onclick="askPoolTag(${c.id},'normal')">回正常</button><button class="sm danger" onclick="askPoolTag(${c.id},'invalid')">判无效</button>`;
  return h;
}
function kbPoolRows(res){ return res.map(c => `<div class="plr"><i class="dot info"></i><div class="plr-t"><div class="plr-1"><b onclick="${c.can_open ? `openCust(${c.id})` : `poolOpen('${c.pool === '储备池' ? 'rsv' : 'pub'}',${c.id})`}">${esc(c.name)}</b>${plTags(c)}</div>
        <span>${esc([custAddr(c) || '地址未填', plHouse(c)].filter(Boolean).join(' · '))}</span>
        <span>${[plDays(c), c.pool === '储备池' ? '' : '原负责人 ' + esc(c.owner_name || '无'), esc(c.channel || ''), moneyOr(c.quote_amount)].filter(Boolean).join(' · ')}</span>
        ${c.last_fu ? `<span>${plFuLine(c, 22)}</span>` : ''}
        <div class="kbw-b">${poolBtns(c)}</div></div></div>`).join(''); }
const CLAIM_ST = { pending: '待通过', approved: '已通过', rejected: '已驳回', cancelled: '已撤回' };
function poolClaimsHtml(){
  const r = S.cache.resRes || {}, ks = r.claims || []; if(!ks.length) return '';
  return `<div class="kbw-h">${r.canApprove ? '待通过的认领 · ' + ks.length : '我的认领申请'}</div>` + ks.map(k => `<div class="kbw-i kbw-p"><i class="dot ${k.status === 'pending' ? 'warn' : k.status === 'approved' ? 'info' : ''}"></i><div class="kbw-t"><b onclick="openCust(${k.customer_id})">${esc(k.customer_name || '')}</b><span>${r.canApprove ? esc(k.user_name || '') + ' 申请 · ' : ''}${poolName(k.pool)} · ${esc(String(k.requested_at || '').slice(5, 16).replace('T', ' '))}${r.canApprove ? '' : ' · ' + (CLAIM_ST[k.status] || k.status) + (k.decide_note ? '：' + esc(k.decide_note) : '')}</span>
        <div class="kbw-b">${r.canApprove ? `<button class="sm pri" onclick="poolClaimAct(${k.id},'approve')">通过</button><button class="sm" onclick="poolClaimAct(${k.id},'reject')">驳回</button>` : (k.status === 'pending' ? `<button class="sm" onclick="poolClaimAct(${k.id},'cancel')">撤回</button>` : '')}</div></div></div>`).join('');
}
function poolPanelHtml(){
  const r = S.cache.resRes || {}, pub = r.rows || [], rsv = r.reserve || [];
  return `<div class="pl-kopen"><a href="javascript:void 0" onclick="poolOpen()">展开客户池 →</a></div>` + plClaimsCompact() + `<div class="kbw-h">公共池 · ${pub.length}</div>` + (pub.length ? kbPoolRows(pub) : emptyBox('公共池是空的'))
    + `<div class="kbw-h">蓄水池 · ${rsv.length}</div>` + (rsv.length ? kbPoolRows(rsv) : emptyBox('蓄水池是空的'));
}
/* ================= v2.9 客户池：认领之前先看清楚是什么客户 =================
   两个池的客户都做成信息卡：姓名 / 阶段 / 意向、地址、户型面积、渠道、录入日期和录入人、原负责人和空闲天数、报价（有看金额权限才有）、备注、最近一条跟进。
   点卡片展开看完整备注和最近 5 条跟进（只读，取自 /reservoir/:id，只认当前在池里的客户）。手机号在认领通过前是打码的（后端 POOL_MASK_PHONE_UNTIL_CLAIMED）。 */
const plCut = (x, n) => { const s = String(x || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const plHouse = c => [c.house_type, c.area ? c.area + '㎡' : ''].filter(Boolean).join(' · ');
const plDays = c => (c.pool === '储备池' ? '放了 ' : '空闲 ') + (c.idle_days || 0) + ' 天';
const plTags = c => (c.grade ? `<span class="grade ${esc(c.grade)}">${esc(c.grade)}</span>` : '') + (c.stage ? `<span class="tag ${stageCls(c.stage)}">${esc(c.stage)}</span>` : '');
const plFuLine = (c, n) => { const f = c.last_fu; return f ? `最近跟进 ${esc(String(f.at || '').slice(5, 10))} ${esc(f.uname || '')}：${esc(plCut(f.content, n))}` : ''; };
function plFind(id){ const r = S.cache.resRes || {}; return (r.rows || []).concat(r.reserve || []).find(c => Number(c.id) === Number(id)); }
function plSetRes(res){ S.cache.resRows = res.rows || []; S.cache.resLoad = res.load || []; S.cache.resHot = res.hotDays || 14; S.cache.resCanClaim = !!res.canClaim; S.cache.resRes = res; }
/* 老板右栏里的「待通过的认领 / 我的认领申请」：每条带上客户的摘要，批的人也知道认领的是什么客户 */
function plClaimsCompact(){
  const r = S.cache.resRes || {}, ks = r.claims || []; if(!ks.length) return '';
  return `<div class="kbw-h">${r.canApprove ? '待通过的认领 · ' + ks.length : '我的认领申请'}</div>` + ks.map(k => { const c = plFind(k.customer_id) || { id: k.customer_id, name: k.customer_name, community: k.community, stage: k.stage, pool: k.pool, can_open: r.canApprove || k.status === 'approved' };
    const go = c.can_open ? `openCust(${k.customer_id})` : (plFind(k.customer_id) ? `poolOpen('${k.pool === '储备池' ? 'rsv' : 'pub'}',${k.customer_id})` : '');
    return `<div class="plr"><i class="dot ${k.status === 'pending' ? 'warn' : k.status === 'approved' ? 'info' : ''}"></i><div class="plr-t"><div class="plr-1"><b ${go ? `onclick="${go}"` : 'style="cursor:default"'}>${esc(k.customer_name || '')}</b>${plTags(c)}</div>
        <span>${r.canApprove ? esc(k.user_name || '') + ' 申请 · ' : ''}${poolName(k.pool)} · ${esc(String(k.requested_at || '').slice(5, 16).replace('T', ' '))}${r.canApprove ? '' : ' · ' + (CLAIM_ST[k.status] || k.status) + (k.decide_note ? '：' + esc(k.decide_note) : '')}</span>
        ${r.canApprove ? `<span>${esc([custAddr(c) || '地址未填', plHouse(c), c.channel || ''].filter(Boolean).join(' · '))}</span>${c.last_fu ? `<span>${plFuLine(c, 22)}</span>` : ''}` : ''}
        <div class="kbw-b">${r.canApprove ? `<button class="sm pri" onclick="poolClaimAct(${k.id},'approve')">通过</button><button class="sm" onclick="poolClaimAct(${k.id},'reject')">驳回</button>` : (k.status === 'pending' ? `<button class="sm" onclick="poolClaimAct(${k.id},'cancel')">撤回</button>` : '')}</div></div></div>`; }).join('');
}
const PL_SORTS = [['', '默认排序'], ['new', '最新录入'], ['old', '放得最久'], ['grade', '意向高的在前'], ['fu', '最近跟进过的在前']];
/* 打开客户池弹层；tab = 'pub' 公共池 / 'rsv' 蓄水池，focus = 直接展开这位客户 */
function poolOpen(tab, focus){
  const r = S.cache.resRes; if(!r) return;
  const old = S.cache.pl || {};
  const st = S.cache.pl = { tab: tab || old.tab || ((r.rows || []).length || !(r.reserve || []).length ? 'pub' : 'rsv'), q: tab ? '' : (old.q || ''), sort: old.sort || '', open: focus ? 'c' + focus : null, det: {} };
  openModal(`<div class="mhead pl-head"><div class="pl-top"><h3>客户池</h3><button class="ghost" onclick="closeModal()" aria-label="关闭">✕</button></div>
    <div class="pl-bar"><div class="seg" id="plSeg"></div>
      <label class="tm-q pl-q"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><input id="plQ" placeholder="搜姓名 / 地址" value="${esc(st.q)}" oninput="plSearch(this.value)"></label>
      <select class="tm-sel" id="plSort" onchange="plSortSet(this.value)" aria-label="排序">${PL_SORTS.map(([k, n]) => `<option value="${k}" ${st.sort === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
    <div class="pl-body" id="plBody"></div>`);
  document.body.classList.add('plw');
  plPaint();
  if(focus) plDetLoad(focus);
}
function plTab(k){ const st = S.cache.pl; if(!st) return; st.tab = k; st.open = null; plPaint(); }
function plSearch(v){ const st = S.cache.pl; if(!st) return; st.q = v.trim(); plPaint(); }
function plSortSet(v){ const st = S.cache.pl; if(!st) return; st.sort = v; plPaint(); }
function plList(){
  const r = S.cache.resRes || {}, st = S.cache.pl || {}; let rows = ((st.tab === 'rsv' ? r.reserve : r.rows) || []).slice();
  const q = (st.q || '').toLowerCase();
  if(q) rows = rows.filter(c => [c.name, c.community, c.address].some(x => String(x || '').toLowerCase().includes(q)));
  const G = { A: 0, B: 1, C: 2 };
  if(st.sort === 'new') rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  else if(st.sort === 'old') rows.sort((a, b) => (b.idle_days || 0) - (a.idle_days || 0));
  else if(st.sort === 'grade') rows.sort((a, b) => (G[a.grade] ?? 9) - (G[b.grade] ?? 9));
  else if(st.sort === 'fu') rows.sort((a, b) => String((b.last_fu || {}).at || '').localeCompare(String((a.last_fu || {}).at || '')));
  return rows;
}
/* 一张客户卡。k = 认领申请（管理员审批时带上：谁申请的、通过 / 驳回） */
function plCard(c, k){
  const st = S.cache.pl || {}, key = (k ? 'k' + k.id : 'c' + c.id), open = st.open === key, rsv = c.pool === '储备池';
  const hot = !rsv && (c.idle_days || 0) >= (S.cache.resHot || 14), addr = custAddr(c), ht = plHouse(c);
  const btns = k ? `<button class="sm pri" onclick="poolClaimAct(${k.id},'approve')">通过</button><button class="sm" onclick="poolClaimAct(${k.id},'reject')">驳回</button>` : poolBtns(c);
  const fu = c.last_fu ? `<div class="pl-n"><i>最近跟进</i>${esc(String(c.last_fu.at || '').slice(2, 10))} ${esc(c.last_fu.uname || '')}：${esc(plCut(c.last_fu.content, 40))}<em>共 ${c.fu_count || 1} 条</em></div>` : (c.fu_count === 0 ? `<div class="pl-n"><i>跟进</i>还没有跟进记录</div>` : '');
  return `<div class="pl-c${open ? ' open' : ''}${c.overdue ? ' od-red' : ''}" id="pl-${key}"><div class="pl-in"><div class="pl-s" onclick="plToggle('${key}',${c.id})">
      ${k ? `<div class="pl-k"><b>${esc(k.user_name || '')}</b> 申请认领 · ${poolName(k.pool)} · ${esc(String(k.requested_at || '').slice(5, 16).replace('T', ' '))}${k.note ? ' · ' + esc(k.note) : ''}</div>` : ''}
      <div class="pl-c1"><b>${esc(c.name || '')}</b>${plTags(c)}${c.overdue?`<span class="od-tag">已超期 ${c.overdue_days||''} 天</span>`:''}<span class="pl-d${hot ? ' hot' : ''}">${plDays(c)}</span></div>
      <div class="pl-c2">${addr ? esc(addr) : '<span class="hint">地址未填</span>'}</div>
      <div class="pl-c3">${ht ? `<span>${esc(ht)}</span>` : ''}${c.channel ? chanTag(c.channel) : ''}${prodTxt(c) ? `<span><i>产品</i>${esc(prodTxt(c))}</span>` : ''}${moneyOr(c.quote_amount) ? `<span><i>报价</i><b>${moneyOr(c.quote_amount)}</b></span>` : ''}${c.phone ? `<span><i>电话</i>${telLink(c.phone)}</span>` : ''}</div>
      <div class="pl-c4">${['录入 ' + dt(c.created_at) + (c.created_by_name ? ' ' + esc(c.created_by_name) : ''), rsv ? '' : '原负责人 ' + esc(c.owner_name || '无')].filter(Boolean).join(' · ')}</div>
      ${!open && c.note ? `<div class="pl-n"><i>备注</i>${esc(plCut(c.note, 40))}</div>` : ''}${open ? '' : fu}
    </div>${open ? `<div class="pl-x">${plDetHtml(c)}</div>` : ''}</div>
    <div class="pl-f">${btns}<button class="pl-tg" onclick="plToggle('${key}',${c.id})">${open ? '收起' : '看详情'}</button></div></div>`;
}
/* 展开后的只读详情：完整备注 + 最近 5 条跟进 */
function plDetHtml(c){
  const st = S.cache.pl || {}, d = st.det[c.id];
  if(!d) return loadingBox();
  if(d.err) return `<div class="err">${esc(d.err)}</div>`;
  const x = d.customer || c, fs = d.followups || [], n = x.fu_count || fs.length;
  const more = [['风格', x.style], ['装修阶段', x.decorate_stage], ['预算', x.budget ? (isNaN(Number(x.budget)) ? x.budget : '¥' + money(x.budget)) : ''], ['标签', x.tags]].filter(r => r[1]);
  return `${more.length ? `<div class="pl-kv">${more.map(([l, v]) => `<span><i>${l}</i>${esc(String(v))}</span>`).join('')}</div>` : ''}
    <div class="pl-xh">备注</div><div class="pl-note">${x.note ? esc(String(x.note)) : '<span class="hint">没有备注</span>'}</div>
    <div class="pl-xh">跟进记录${n ? ' · ' + n : ''}</div>
    ${fs.length ? `<div class="pl-fus">${fs.map(f => `<div class="pl-fu"><div class="pl-fu1"><b>${esc(String(f.at || '').slice(2, 16).replace('T', ' '))}</b>${f.method ? `<span class="tag s1">${esc(f.method)}</span>` : ''}<span>${esc(f.uname || '')}</span></div><div class="pl-fu2">${esc(f.content || '')}</div>${f.next_action ? `<div class="pl-fu3">下一步：${esc(f.next_action)}</div>` : ''}</div>`).join('')}</div>${n > fs.length ? `<div class="pl-fum">只列最近 ${fs.length} 条，更早的 ${n - fs.length} 条认领通过后在客户里看</div>` : ''}` : '<div class="pl-note"><span class="hint">还没有跟进记录</span></div>'}
    ${x.can_open ? `<div class="pl-go"><button class="sm" onclick="openCust(${c.id})">打开客户</button></div>` : ''}`;
}
async function plDetLoad(id){
  const st = S.cache.pl; if(!st || st.det[id]) return;
  try{ st.det[id] = await api('/reservoir/' + id); }catch(e){ st.det[id] = { err: e.message }; }
  if(S.cache.pl === st && document.getElementById('plBody')) plPaint();
}
function plToggle(key, id){
  const st = S.cache.pl; if(!st) return;
  st.open = st.open === key ? null : key; plPaint();
  if(st.open){ plDetLoad(id); const el = document.getElementById('pl-' + key); if(el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); }
}
function plPaint(){
  const body = document.getElementById('plBody'); if(!body) return;
  const r = S.cache.resRes || {}, st = S.cache.pl || {}, pub = r.rows || [], rsv = r.reserve || [], ks = r.claims || [];
  const seg = document.getElementById('plSeg');
  if(seg) seg.innerHTML = [['pub', '公共池', pub.length], ['rsv', '蓄水池', rsv.length]].map(([k, n, c]) => `<button class="${st.tab === k ? 'pri' : ''}" onclick="plTab('${k}')">${n} ${c}</button>`).join('');
  let h = '';
  if(ks.length && r.canApprove) h += `<div class="pl-h">待通过的认领 · ${ks.length}</div><div class="pl-g">${ks.map(k => plCard(plFind(k.customer_id) || { id: k.customer_id, name: k.customer_name, community: k.community, stage: k.stage, pool: k.pool }, k)).join('')}</div>`;
  else if(ks.length) h += `<div class="pl-h">我的认领申请</div><div class="pl-my">${ks.map(k => { const inp = plFind(k.customer_id);
      return `<div class="pl-myr"><i class="dot ${k.status === 'pending' ? 'warn' : k.status === 'approved' ? 'info' : ''}"></i><b ${k.status === 'approved' ? `onclick="openCust(${k.customer_id})"` : inp ? `onclick="plFocus(${k.customer_id})"` : 'style="cursor:default"'}>${esc(k.customer_name || '')}</b><span>${poolName(k.pool)} · ${esc(String(k.requested_at || '').slice(5, 16).replace('T', ' '))} · ${CLAIM_ST[k.status] || k.status}${k.decide_note ? '：' + esc(k.decide_note) : ''}</span>${k.status === 'pending' ? `<button class="sm" onclick="poolClaimAct(${k.id},'cancel')">撤回</button>` : ''}</div>`; }).join('')}</div>`;
  const rows = plList(), all = st.tab === 'rsv' ? rsv : pub;
  if(h) h += `<div class="pl-h">${st.tab === 'rsv' ? '蓄水池' : '公共池'} · ${rows.length}</div>`;
  h += rows.length ? `<div class="pl-g">${rows.map(c => plCard(c)).join('')}</div>` : emptyBox(all.length ? '没有符合的客户' : (st.tab === 'rsv' ? '蓄水池是空的' : '公共池是空的'));
  body.innerHTML = h;
}
function plFocus(id){ const c = plFind(id), st = S.cache.pl; if(!c || !st) return; st.tab = c.pool === '储备池' ? 'rsv' : 'pub'; st.q = ''; const q = document.getElementById('plQ'); if(q) q.value = ''; st.open = 'c' + id; plPaint(); plDetLoad(id); const el = document.getElementById('pl-c' + id); if(el && el.scrollIntoView) el.scrollIntoView({ block: 'center' }); }
/* v2.7 看板上直接列出要管理员点头的事：待审批的退款（只有管理员能批）、待我确认的转交；没有就不显示 */
function kbTodoHtml(){
  const w = S.cache.kbWbData || {}; let h = '';
  const rf = meTop() ? (w.refundsPending || []) : [];
  if(rf.length) h += `<div class="kbw-h">待审批的退款 · ${rf.length}</div>` + rf.map(r => `<div class="kbw-i kbw-p" id="kbrf-${r.id}"><i class="dot bad"></i><div class="kbw-t"><b ${r.customer_id ? `onclick="openCust(${r.customer_id})"` : ''}>${esc(r.customer_name || '')}</b><span>${esc(r.requested_name || '')} 申请退${esc(r.pay_kind || '款')} ¥${money(r.amount)}${r.reason ? ' · ' + esc(r.reason) : ''}</span>
        <div class="kbw-b"><button class="sm pri" onclick="kbRefundAct(${r.id},'approve')">通过并退款</button><button class="sm" onclick="kbRefundAct(${r.id},'reject')">驳回</button></div></div></div>`).join('');
  h += kbDzHtml();
  const tr = w.transfers || [];
  if(tr.length) h += `<div class="kbw-h">待我确认的转交 · ${tr.length}</div>` + tr.map(t => `<div class="kbw-i kbw-p"><i class="dot warn"></i><div class="kbw-t"><b>${esc(t.from_name || '')} → ${esc(t.to_name || '')}</b><span>${esc(t.summary || '')}${t.reason ? ' · ' + esc(t.reason) : ''}</span>
        <div class="kbw-b"><button class="sm pri" onclick="openTransfer(${t.id})">查看并确认</button></div></div></div>`).join('');
  return h;
}
async function kbRefundAct(rid, act){
  const body = {};
  if(act === 'approve'){ if(!confirm('通过并退款？会记一笔冲销，已收金额相应减少。')) return; body.execute = true; }
  if(act === 'reject'){ const v = prompt('驳回原因'); if(v === null) return; if(!v.trim()){ toast('驳回要填原因', 'bad'); return; } body.note = v.trim(); }
  if(window.__kbrf) return; window.__kbrf = 1;
  try{ await api('/finance/refunds/' + rid + '/' + act, { method: 'POST', body: JSON.stringify(body) }); toast(act === 'reject' ? '已驳回' : '已退款', 'ok'); }
  catch(e){ toast(e.message, 'bad'); }
  finally{ window.__kbrf = 0; }
  S.dash = null; if(S.tab === 'home') render();
}
function kbWbOpen(){ openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="margin:0">我的工作台</h3><button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button></div>${S.cache.kbWbHtml || ''}`); }
async function kbResLoad(){
  let res; try{ res = await api('/reservoir'); }catch(e){ return; }
  if(S.tab !== 'home') return;
  S.cache.resRows = res.rows || []; S.cache.resLoad = res.load || []; S.cache.resHot = res.hotDays || 14; S.cache.resCanClaim = !!res.canClaim; S.cache.resRes = res;
  kbWatchPaint(); ibPoolPaint();
  const kp = document.getElementById('kbPool'); if(kp && kp.innerHTML) kp.innerHTML = poolCardHtml(res, 6);
}
/* 手机：图表卡片左右滑，下面的圆点跟着走 */
function kbDots(){
  const box = document.getElementById('kbBody'), dots = document.getElementById('kbDots'); if(!box || !dots) return;
  const cards = [...box.querySelectorAll('.card')].filter(c => c.offsetParent !== null);
  const paint = () => { let best = 0, bd = 1e9; cards.forEach((c, i) => { const dx = Math.abs(c.getBoundingClientRect().left - box.getBoundingClientRect().left); if(dx < bd){ bd = dx; best = i; } });
    dots.innerHTML = cards.map((c, i) => `<i class="${i === best ? 'on' : ''}"></i>`).join(''); };
  paint(); box.onscroll = () => { clearTimeout(box._dt); box._dt = setTimeout(paint, 60); };
}

async function viewHome(v){
  let d = S.dash;
  if(!d) v.innerHTML = loadingBox();
  if(d && kbLite() && !!d.liteAll === kbMine()) d = null;   // 「全店 / 我的」和手上这份数据对不上，重新取
  try{ if(!d){ const md = await api('/me?dash=1' + kbMineQ('&')); d = md.dash || md; } }
  catch(e){
    d = await api('/customers').then(()=>({today:'',mine:0,goal:0,goalNew:0,todoDue:[],overdue:[],staleQuote:[],receivable:[],trend:[],rank:[],stageDist:[],poolDist:[],flow:[],month:{},cash:{},installs:0}))
      .catch(()=>null);
    if(!d){ v.innerHTML = `<div class="err">看板加载失败：${esc(e.message)}</div>`; return; }
  }
  if(d && !Array.isArray(d.myDesign) && !Array.isArray(d.myVisits) && !Array.isArray(d.myTasks)){
    try{ const md = await api('/me?dash=1' + kbMineQ('&')); if(md && md.dash) d = Object.assign({}, d, md.dash); }catch(e){}
  }
  if(S.tab !== 'home') return;
  const boss = kbIsBoss();
  const today = d.today || '';
  const week = ['日','一','二','三','四','五','六'][new Date().getDay()];
  dashNoFollow(d);
  const od = d.overdue || [], td = d.todoDue || [];
  const pdm = {}; (d.poolDist || []).forEach(r => { pdm[r.pool] = r.n; });
  // 逾期名单接口最多给 30 位；满 30 时再数一次准确人数（只在老板视图用）
  let odN = od.length;
  if(od.length >= 30 || d._odFull || d._tdFull){
    // 接口名单满 30 位（含已成交的）时，按完整客户表重算逾期 / 今日名单，已成交的不算
    try{ const r = await api('/customers?mine=1&pool=' + encodeURIComponent('正常')); const live = (r.rows || []).filter(c => c.next_follow_at && !noFollowStage(c.stage));
      const full = live.filter(c => dt(c.next_follow_at) < today).sort((a, b) => String(a.next_follow_at).localeCompare(String(b.next_follow_at)));
      if(full.length){ odN = full.length; od.length = 0; full.slice(0, 60).forEach(c => od.push(c)); }
      if(d._tdFull){ const t2 = live.filter(c => dt(c.next_follow_at) === today); td.length = 0; t2.forEach(c => td.push(c)); }
    }catch(e){}
    if(S.tab !== 'home') return;
  }
  S.cache.kbDash = Object.assign({}, d, { _odN: odN, _pdm: pdm });
  S.cache.resRows = null;
  const custVisible = navTabs().some(t => t[0] === 'list');
  const showCust = ['cust.view_all','cust.create','cust.edit','fu.other','cust.assign','cust.pool','cust.phone','cust.claim'].some(k => hasPerm(k));
  v.dataset.kb = boss ? 'boss' : (custVisible && showCust ? 'inbox' : 'plain');

  if(boss){
    /* v2.20.1：去掉看板顶部「经营看板 | 设计师团队」双 Tab 切换栏，进入看板就是总览；完整设计师看板挪到顶部「团队」页里的「设计师团队」子视图 */
    v.innerHTML = `<div class="kb3">
      <div class="card kb3-l" id="kbL">${loadingBox()}</div>
      <div class="card kb3-cvc" id="kbCv"></div>
      <div class="card kb3-pool" id="kbPoolMod">${loadingBox()}</div>
      <div class="kb3-mw"><div class="kb3-m" id="kbBody">${loadingBox()}</div><div class="kb3-dots" id="kbDots"></div></div>
      <div class="kb3-r"><div class="kb3-fnw" id="kbFn"></div><div class="card kbw" id="kbW"></div><div class="card kb3-coh" id="kbCoh"${KB_HIDE.cohort ? ' style="display:none"' : ''}></div></div>
    </div>`;
    if(kbLite()) S.cache.ibNext = null;
    kbWatchPaint();
    if(kbLite()) ibNextLoad();
    api('/design-load').then(r => { S.cache.kbDz = r.rows || []; if(S.tab === 'home') kbWatchPaint(); }).catch(() => {});
    if(typeof kbDsgLoad === 'function') kbDsgLoad();   // v2.20.1 看板里的「设计师团队」摘要卡数据
  } else if(custVisible && showCust){
    const sbStat = hasPerm('stats.view');
    v.innerHTML = `${sbStat ? `<div class="card sb-k" id="kbBody">${loadingBox()}</div>` : `<div class="ib-strip" id="kbBody"><span class="ib-hi">${greet()}，${esc(S.me.name)}</span><span class="hint">${esc(today)} 星期${week}</span></div>`}
    <div class="ib">
      <div class="card ib-l"><h3>今天先跟谁</h3><div class="seg ib-seg" id="ibSeg"></div><div class="ib-list" id="ibList"></div><div class="ib-pool" id="ibPool"></div></div>
      <div class="card ib-d" id="ibDetail"></div>
    </div>
    ${sbStat ? `<div class="sb-two"><div class="card kb-fn sb-fn"><h3>我的漏斗</h3><div id="fnBody"></div></div><div class="card sb-cv" id="sbCv"></div>${KB_SALES_PROD ? `<div class="card" id="sbProd"></div>` : ''}</div>` : ''}
    <div id="kbWb"></div>`;
    S.cache.ibNext = null; ibPaint(); ibNextLoad();
  } else {
    v.innerHTML = `<div class="hello kb-hello"><div><h1>${greet()}，${esc(S.me.name)}</h1>
      <p>${esc(today)} 星期${week} · 员工档案、账号与权限的变动会在这里提醒</p></div></div>
    <div id="kbWb"></div>`;
  }

  // 订单实时动态：默认隐藏（KB_HIDE.feed），代码保留
  if(!KB_HIDE.feed && hasPerm('cust.view_all')){
    const feedWrap = document.createElement('div'); feedWrap.innerHTML = renderFeedCard();
    const slot = v.querySelector('#kbWb'); if(slot) slot.parentNode.insertBefore(feedWrap, slot);
    FEED_SINCE = 0; startFeed();
  } else stopFeed();
  if((S.template || S.me.role) === 'hr') renderHrHome(v);
  if((S.template || S.me.role) === 'finance') renderFinHome(v);
  const wbHtml = (typeof renderDesignWorkbench === 'function') ? renderDesignWorkbench(d) : '';
  renderWorkbench(wbHtml).then(html => { if(S.tab !== 'home') return;
    const slot = document.getElementById('kbWb'); if(slot){ if(html) slot.innerHTML = html; return; }
    S.cache.kbWbHtml = html || ''; kbWatchPaint(); }).catch(()=>{});
  if(kbPoolOn() && (boss || document.getElementById('ibPool'))) kbResLoad();
  if(document.getElementById('kbBody') && (boss || hasPerm('stats.view'))) kbStatsRender(); else kbRangePaint();
}

function kbChanCard(s, mini, headHtml){
  let list = (s.chans || []).map(x => ({ name: x.ch || '未填渠道', n: x.n || 0, quote: x.quote || 0, win: x.win || 0, deal: x.deal })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
  if(list.length > 8){ const rest = list.slice(7); list = list.slice(0, 7).concat([{ name: '其他', n: rest.reduce((t, x) => t + x.n, 0), quote: rest.reduce((t, x) => t + x.quote, 0), win: rest.reduce((t, x) => t + x.win, 0), deal: rest.some(x => x.deal == null) ? null : rest.reduce((t, x) => t + (x.deal || 0), 0), color: '#98a2b3' }]); }
  const total = list.reduce((t, x) => t + x.n, 0);
  const head = headHtml || `<h3>渠道占比与成交率 </h3>`;
  if(!total) return `<div class="card kb-chan">${head}${emptyBox('所选时间内还没有客户')}</div>`;
  const R = 44, CC = 2 * Math.PI * R, gap = list.length > 1 ? 1.6 : 0; let off = 0;
  const segs = list.map((x, i) => { const full = CC * x.n / total, len = Math.max(0.8, full - gap); x._c = x.color || PIE_COLORS[i % PIE_COLORS.length]; x._p = Math.round(x.n / total * 1000) / 10;
    const h = `<circle class="pseg" data-i="${i}" cx="60" cy="60" r="${R}" stroke="${x._c}" stroke-dasharray="${len.toFixed(2)} ${(CC - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" style="animation-delay:${(i * 0.07).toFixed(2)}s" onmouseenter="pieHi(this)" onmouseleave="pieHi(this,1)" onclick="pieHi(this,2)"></circle>`;
    off += full; return h; }).join('');
  const best = Math.max(0, ...list.map(x => kbPct(x.win, x.n)));
  return `<div class="card kb-chan">${head}<div class="pie pie-wide" data-total="${total}" data-tl="有效客户" data-unit=" 户">
    <div class="pw"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="${R}" fill="none" stroke="#eef1f6" stroke-width="18"></circle>${segs}</svg>
      <div class="pc"><b>${total}</b><span>有效客户</span></div></div>
    <div class="pl ct${mini ? ' ctm' : ''}"><div class="ct-h"><i></i><span>渠道</span><span>客户</span><span>占比</span><span class="cx">到报价</span><span class="cx">成交</span><span class="cx2">成交额</span><span>成交率</span></div>
    ${list.map((x, i) => { const wr = kbPct(x.win, x.n);
      return `<div class="pr" data-i="${i}" data-n="${x.n}" data-p="${x._p}" data-name="${esc(x.name)}" data-c="${x._c}" onmouseenter="pieHi(this)" onmouseleave="pieHi(this,1)" onclick="pieHi(this,2)"><i style="background:${x._c}"></i><span class="pn">${esc(x.name)}</span><span class="cn">${x.n} 户</span><b>${x._p}%</b><span class="cn cx">${x.quote}</span><span class="cn cx">${x.win}</span><span class="cn cx2">${kbMoney(x.deal)}</span><span class="cr"><svg class="mr" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="#e8ebf0" stroke-width="4"></circle>${wr > 0 ? `<circle cx="10" cy="10" r="7" fill="none" stroke="#2563eb" stroke-width="4" pathLength="100" stroke-dasharray="${Math.min(100, wr)} 100" transform="rotate(-90 10 10)"></circle>` : ''}</svg><em class="${wr && wr === best ? 'top' : ''}">${wr}%</em></span></div>`; }).join('')}</div>
  </div></div>`;
}


async function kbStatsRender(){
  const box = document.getElementById('kbBody'); if(!box) return;
  const boss = kbIsBoss(), d = S.cache.kbDash || {};
  const f = S.cache.statFilter || (S.cache.statFilter = { range: 'this_month' });
  kbRangePaint();
  const qs = new URLSearchParams(Object.entries(f).filter(([, x]) => x)).toString() + kbMineQ('&');
  if(!box.dataset.init){ if(boss) box.innerHTML = loadingBox(); } else box.classList.add('kb-busy');
  let s;
  try{ s = await api('/stats?' + qs); }catch(e){ box.classList.remove('kb-busy'); box.innerHTML = `<div class="err">统计加载失败：${esc(e.message)}</div>`; return; }
  if(S.tab !== 'home' || !document.getElementById('kbBody')) return;
  box.dataset.init = '1'; box.classList.remove('kb-busy');
  const c = s.conv || { n: 0, valid: 0, quote: 0, dep: 0, win: 0, intent: 0, winRate: 0, winRateValid: 0, intentRate: 0, depRate: 0 };
  const allTime = !s.range.from && !s.range.to;
  const pctTxt = (a, b) => b ? `${Math.round(a / b * 1000) / 10}%` : '—';
  const up = (cur, prev) => { if(!prev) return ''; const x = Math.round((cur - prev) / prev * 1000) / 10; return `<span class="delta ${x >= 0 ? 'up' : 'down'}">${x >= 0 ? '▲' : '▼'} ${Math.abs(x)}%</span>`; };
  const scopeTxt = boss ? '全店' : '我名下';
  const cap = allTime ? `统计${scopeTxt}全部客户` : `只统计 ${esc(s.range.from)} ~ ${esc(s.range.to)} 录入的${scopeTxt}客户`;

  /* 有效客户 = 客户数 − 无效池；渠道、阶段、漏斗、成交率都只算有效客户（后端口径） */
  const invalidN = ((s.pools || []).find(x => x.pool === '无效') || {}).n || 0, validN = Math.max(0, (s.amt.n || 0) - invalidN);
  /* v2.10 漏斗用「现在停在各阶段」的数（s.stageNow，不分时间）；深化下单、落地交付安装平时不占位，有客户停在那儿时才显示，合计才对得上 */
  const fnNow = s.stageNow || [], fnStages = (s.stages || []).filter(x => !FUNNEL_HIDE_STAGES.includes(x) || ((fnNow.find(y => y.stage === x) || {}).n || 0) > 0), fnByOwner = (s.stageNowByOwner || []).map(o => ({ owner_id: o.owner_id, name: o.name, total: o.total, funnel: o.now }));
  const g = (fn, st) => ((fn || []).find(y => y.stage === st) || {}).n || 0;
  const invOf = o => ((s.invalidNowByOwner || []).find(x => String(x.owner_id) === String(o.owner_id)) || {}).n || 0;

  if(!boss) S.cache.myFnHtml = STAT_HIDE.funnel ? '' : kbFunnel(fnStages, fnNow, '我名下');

  /* 左栏：四个关键数字 + 本月目标 + 整体转化（原「更多分析」里的三个环） */
  const dealSub = `${s.amt.dealN != null ? s.amt.dealN : c.win} 户成交 · 成交率 ${c.winRate}%${(!allTime && s.prev && s.prev.deal) ? ' ' + up(s.amt.deal, s.prev.deal) : ''}`;
  const k = (label, val, sub, gfx) => `<div class="kb-kpi kb3-k${gfx ? ' kb3-kg' : ''}"><div class="kb3-kt"><div class="l">${label}</div><div class="v cu">${val}</div><div class="ks">${sub}</div></div>${gfx || ''}</div>`;
  /* v1.6 经营数字配图：近几个月的小粗柱（最后一根是最近一个月，亮色）、收款进度环 */
  const tr6 = (s.trend || []).slice(-6), tr6_ = tr6;
  /* v2.12 成交额卡的小柱：按签约日期的成交户数（和上面的成交额同一个口径），桶和 tr6 一样 */
  const dt6 = (() => { const m = {}; (s.trend || []).forEach(x => { m[x.k] = 0; }); (s.dealTrend || []).forEach(x => { m[x.k] = Number(x.n) || 0; }); return Object.keys(m).sort().slice(-6).map(k => ({ k, win: m[k] })); })();
  const kCols = (key, color, unit, src) => { const tr6 = src || tr6_; if(tr6.length < 2 || tr6.filter(x => Number(x[key]) > 0).length < 2) return ''; /* 只有一根有数的时候画出来是一排小横线，不画 */ const mxv = Math.max(1, ...tr6.map(x => Number(x[key]) || 0));
    return `<div class="kgx kgx-c" style="--c:${color}">${tr6.map((x, i) => `<i class="${i === tr6.length - 1 ? 'on' : ''}" data-tip="${esc(String(x.k).slice(2).replace('-', '年') + '月')}|${Number(x[key]) || 0}${unit}" style="height:${Math.max(6, Math.round((Number(x[key]) || 0) / mxv * 100))}%;animation-delay:${(i * 0.06).toFixed(2)}s"></i>`).join('')}</div>`; };
  const kRing = (pct, color) => { const raw = Math.max(0, Number(pct) || 0), p = Math.min(100, raw), R = 19, L = 2 * Math.PI * R;
    return `<div class="kgx kgx-r"><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="${R}" fill="none" stroke="#eef0f3" stroke-width="7"></circle>${p > 0 ? `<circle class="fn1-v" cx="24" cy="24" r="${R}" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(L * p / 100).toFixed(2)} ${L.toFixed(2)}" transform="rotate(-90 24 24)"></circle>` : ''}<text x="24" y="28" text-anchor="middle" font-size="${raw >= 100 ? 10 : 11.5}" font-weight="700" fill="#111827">${Math.round(raw)}%</text></svg></div>`; };
  const payBase = s.amt.dealCohort != null ? s.amt.dealCohort : s.amt.deal;   /* 已收款口径没动：收款进度的分母还是这段时间录入的客户的合同合计 */
  const goal = Number(d.goal) || 0, mDeal = Number((d.month || {}).deal) || 0;
  const notes = [];
  /* v2.12 成交额本身就按合同签订日期算了，这里不再另给一个「按合同签订日期成交」的数 */
  if(false) notes.push(`区间内实际回款 <b>${kbMoney(s.cash.paid_in_range)}</b> · 退款 ${kbMoney(s.cash.refund_in_range)} · 净回款 <b>${kbMoney(s.cash.net)}</b>`);
  /* 看板改版：整体转化单独一行，五个同尺寸的环——本月目标 / 新增 / 意向 / 定金 / 成交。环里写百分比，环下一行名字、一行数字，不加说明文字。
     本月目标 = 本月录入客户成交额 ÷ 设置里的「本月销售目标」：没设是空环「—」（能改设置的人点一下去 设置→规则）；达到或超过目标，环满、变绿，照实写百分之几（不封顶）。 */
  const ring = (pct, color, label, sub, go, tip) => { const has = pct != null && isFinite(pct), p = has ? Math.max(0, Math.min(100, pct)) : 0, R = 42, L = 2 * Math.PI * R;
    return `<div class="cv5-c${go ? ' go' : ''}"${go ? ` onclick="kbGoRules()" role="button" tabindex="0" onkeydown="if(event.key==='Enter')kbGoRules()" aria-label="${label}还没设，去设置"` : ''}${tip ? ` title="${tip}"` : ''}><div class="cv5-w"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${R}" fill="none" stroke="#f1f2f4" stroke-width="11"></circle>${p > 0 ? `<circle class="cv5-v" cx="50" cy="50" r="${R}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${(L * p / 100).toFixed(2)} ${L.toFixed(2)}" transform="rotate(-90 50 50)"></circle>` : ''}</svg><b${has ? '' : ' class="no"'}>${has ? `<span class="cu">${Math.round(pct)}</span><i>%</i>` : '—'}</b></div><strong>${label}</strong><span>${sub || '&nbsp;'}</span></div>`; };
  const wan = x => { x = Number(x) || 0; return x >= 10000 ? (Math.round(x / 1000) / 10) + '万' : money(x); };
  const rat = (a, b, color, label) => ring(b ? a / b * 100 : null, color, label, `${a} / ${b} 户`);
  /* 整体转化：意向 / 新增、定金 / 意向、成交 / 定金（走到过这一步就算） */
  const fN = g(s.funnel, (S.stages || [])[0] || '新增') || 0, gN = Math.max(0, Number(d.goalNew) || 0), mN = Number(d.mine) || 0;
  const canSet = hasPerm('role.manage');
  const gPct = goal ? mDeal / goal * 100 : null;
  const goalRing5 = goal ? ring(gPct, gPct >= 100 ? '#16A34A' : C.pri, '本月目标', `${wan(mDeal)} / ${wan(goal)}`, false, `本月录入客户已成交 ¥${money(mDeal)} / 目标 ¥${money(goal)}`)
    : ring(null, '', '本月目标', '', canSet || hasPerm('user.manage'));
  const newRing5 = gN ? ring(mN / gN * 100, mN >= gN ? '#16A34A' : '#6B7280', '新增 / 目标', `${mN} / ${gN} 户`) : ring(null, '', '新增', `本月 ${mN} 户`, canSet);
  const noGoals = !goal && !gN;   // 本月目标 / 新增目标都没设：两个空灰圈收成一条紧凑提示，只突出三个转化率实心环
  /* v2.10 整体转化也能看个人：和阶段漏斗共用一个「看谁」，在哪边选都两块一起变。数法不变（走到过这一步就算、沿用所选时间），
     看个人时没有个人目标，第一个环只写这个人本月新增几户 */
  if(!boss){
    /* v2.13 销售看板：和老板看板同一套数字格；我的漏斗、我的整体转化直接摆在页面上（原来要点「看我的漏斗」才看得到） */
    S.cache.kbS = s;
    box.innerHTML = `<div class="kb3-ks">${k(allTime ? '我的客户' : '新增客户', s.amt.n, `有效 ${validN} 户${invalidN > 0 ? ` · 无效 ${invalidN} 户` : ''}`, kCols('n', '#2f6bff', ' 户新增'))}
      ${k('成交额', kbMoney(s.amt.deal), dealSub, kCols('win', '#0c9d3f', ' 户成交', dt6))}
      ${k('已收款', kbMoney(s.amt.paid), payBase ? `收款进度 ${kbPct(s.amt.paid || 0, payBase)}%` : '还没有成交金额', payBase ? kRing(Number(kbPct(s.amt.paid || 0, payBase)), '#0ea5e9') : '')}</div><span class="kb-rslot ib-rs"></span>`;
    const fb = document.getElementById('fnBody'); if(fb){ fb.innerHTML = S.cache.myFnHtml || ''; fb.classList.remove('fx-in'); void fb.offsetWidth; fb.classList.add('fx-in'); kfCount(fb); }
    const cv = document.getElementById('sbCv');
    if(cv){ cv.innerHTML = `<div class="cv5 compact${CV5_PHONE_ROW1 ? ' row1' : ''}"><div class="cv5-h"><h3>我的整体转化</h3></div>${canSet ? `<button type="button" class="cv5-set" onclick="kbGoRules()">看本月目标 · 去设置 →</button>` : `<span class="cv5-note">本月新增 ${mN} 户</span>`}<div class="cv-body"><div class="cv5-r r3">${rat(c.intent, fN, C.pri, '意向 / 新增')}${rat(c.dep, c.intent, '#D97706', '定金 / 意向')}${rat(c.win, c.dep, '#0C9D3F', '成交 / 定金')}</div></div></div>`; kfCount(cv); }
    const pc = document.getElementById('sbProd'); if(pc) pc.outerHTML = kbProdCard(s).replace('class="card kb-chan', 'id="sbProd" class="card kb-chan');
    kfCount(box); kbRangePaint(); return;
  }
  const cvK = o => o.owner_id == null ? 'null' : String(o.owner_id);
  const cvPeople = fnByOwner.filter(o => o.owner_id != null);
  const cvR3 = (pi, pn, pd, pw) => `${rat(pi, pn, C.pri, '意向 / 新增')}${rat(pd, pi, '#D97706', '定金 / 意向')}${rat(pw, pd, '#0C9D3F', '成交 / 定金')}`;
  const cvRings = val => { const o = val && val !== 'cmp' && val !== 'null' ? cvPeople.find(x => cvK(x) === String(val)) : null;
    if(!o) return noGoals ? { three: true, html: cvR3(c.intent, fN, c.dep, c.win) }
      : { three: false, html: `${goalRing5}${newRing5}${cvR3(c.intent, fN, c.dep, c.win)}` };
    const pf = ((s.funnelByOwner || []).find(x => cvK(x) === cvK(o)) || {}).funnel || [], P = st => g(pf, st) || 0;
    const pn = P('新增'), pi = P('意向'), pd = P('定金'), pw = P('成交');
    /* 看个人：没有个人目标，只显示三个转化率环 */
    return { three: true, html: cvR3(pi, pn, pd, pw) }; };
  const cvVal = v => (v && cvPeople.some(x => cvK(x) === String(v))) ? String(v) : '';
  S.cvPaint = val => { const v = cvVal(val), rr = cvRings(v); document.querySelectorAll('.cv-body').forEach(b => { b.innerHTML = `<div class="cv5-r${rr.three ? ' r3' : ''}">${rr.html}</div>`; kfCount(b); }); document.querySelectorAll('.cv-sel').forEach(sel => { if(sel.value !== v) sel.value = v; }); };
  window.cvPick = v => { if(S.renderFunnel && document.getElementById('fnBody')) S.renderFunnel(v); else { S.cache.fnVal = v; S.cvPaint(v); } };
  const cvR0 = cvRings(cvVal(S.cache.fnVal));
  const convHtml = `<div class="cv5${CV5_PHONE_ROW1 ? ' row1' : ''}${noGoals ? ' compact' : ''}"><div class="cv5-h"><h3>整体转化</h3>${cvPeople.length ? `<select class="kb-fnsel cv-sel" aria-label="看谁的整体转化" onchange="cvPick(this.value)"><option value="">整个团队</option>${cvPeople.map(o => `<option value="${cvK(o)}">${esc(o.name)}</option>`).join('')}</select>` : ''}</div>${noGoals ? `<button type="button" class="cv5-set" onclick="kbGoRules()">未设本月目标 · 去设置 →</button>` : ''}
    <div class="cv-body"><div class="cv5-r${cvR0.three ? ' r3' : ''}">${cvR0.html}</div></div></div>`;
  const CV = document.getElementById('kbCv'); if(CV) CV.innerHTML = convHtml;
  const L = document.getElementById('kbL');
  if(L) L.innerHTML = `<h3>经营数字</h3>
    <div class="kb3-ks">${k(allTime ? '客户数' : '新增客户', s.amt.n, `有效 ${validN} 户${invalidN > 0 ? ` · 无效 ${invalidN} 户` : ''}`, kCols('n', '#2f6bff', ' 户新增'))}
    ${k('成交额', kbMoney(s.amt.deal), dealSub, kCols('win', '#0c9d3f', ' 户成交', dt6))}
    ${k('已收款', kbMoney(s.amt.paid), payBase ? `收款进度 ${kbPct(s.amt.paid || 0, payBase)}%` : '还没有成交金额', payBase ? kRing(Number(kbPct(s.amt.paid || 0, payBase)), '#0ea5e9') : '')}</div>
    <span class="kb-rslot kb3-rm"></span><div class="kbw-strip" id="kbStrip"></div>
    ${notes.length ? `<div class="kb3-notes">${notes.join('<br>')}</div>` : ''}`;

  /* 成交额排行 */
  const people = (s.people || []).slice().sort((a, b) => ((b.deal || 0) - (a.deal || 0)) || (b.win - a.win) || (b.n - a.n));
  const hasDeal = people.some(p => (p.deal || 0) > 0);
  const dealSum = people.reduce((t, p) => t + (p.deal || 0), 0);
  /* 只有一个人有成交额时不画圆环（一整圈 100% 没有意义），直接写名字、金额、几单 */
  const rkList = people.filter(p => (p.deal || 0) > 0);
  const rankCard = rkList.length === 1 ? `<div class="card rk1c" style="margin:0"><h3>成交额排行</h3><div class="rk1"><strong><i></i>${esc(rkList[0].name || '未分配')}</strong><b class="cu">${kbMoney(rkList[0].deal)}</b><span>${rkList[0].dealN != null ? rkList[0].dealN : rkList[0].win} 户</span></div></div>`
    : hasDeal ? pieCard('成交额排行', '', people.filter(p => (p.deal || 0) > 0).map(p => ({ name: p.name || '未分配', n: p.deal || 0, txt: kbMoney(p.deal) + ' · ' + (p.dealN != null ? p.dealN : p.win) + ' 户' })), '', '成交额', false, kbMoney(dealSum))
    : `<div class="card" style="margin:0"><h3>成交额排行</h3>${emptyBox('所选时间内还没有成交金额')}</div>`;

  /* 阶段漏斗：下拉——整个团队 / 销售对比 / 每个销售 */
  const fnKey = o => o.owner_id == null ? 'null' : String(o.owner_id);
  const fnMerged = fnByOwner.length > 0;
  const fnTg = (f.range === 'this_month' && gN) ? { goal: gN } : null;
  S.renderFunnel = (val) => { val = val || ''; const cmp = val === 'cmp'; const b = $('#fnBody'), cb = $('#fnCmp'); if(!b) return;
    if(!cmp){ const o = val ? fnByOwner.find(x => fnKey(x) === String(val)) : null; b.innerHTML = kbFunnel(fnStages, o ? o.funnel : fnNow, o ? (o.owner_id == null ? '没有负责人的' : o.name + '名下') : ''); }
    b.style.display = cmp ? 'none' : ''; if(cb) cb.style.display = cmp ? '' : 'none';
    if(cmp) fnCmpPaint(); else { b.classList.remove('fx-in'); void b.offsetWidth; b.classList.add('fx-in'); kfCount(b); }
    const sel = $('#fnSel'); if(sel && sel.value !== val) sel.value = val; S.cache.fnVal = val; if(S.cvPaint) S.cvPaint(val); };
  window.renderFunnel = S.renderFunnel;
  const cmpBody = fnMerged ? (() => {
    const first = fnStages[0], winSt = fnStages.includes('成交') ? '成交' : fnStages[fnStages.length - 1], wi = fnStages.indexOf(winSt);
    const short = st => st.replace('客户', '');
    /* v1.6 销售对比：每个阶段一格，格里每个销售一根柱子，从高到低排，第一名用阶段色，其余灰；最后一格比成交率 */
    const sh2 = st => short(st);
    const people = fnByOwner.filter(o => o.owner_id != null).map(o => ({ key: fnKey(o), name: o.name || '未分配', fn: o.funnel }));   // v2.10 没有负责人的（池里的客户）不参加销售对比
    const mk = (title, color, vals, fmt) => { const a = vals.slice().sort((x, y) => (y.v - x.v) || (y.t - x.t)); const top = a.length ? a[0].v : 0; const win = top > 0 ? a.filter(x => x.v === top) : [];
      return { title, color, top, mxv: Math.max(1, top), rows: a.map(x => ({ key: x.key, name: x.name, v: x.v, txt: fmt(x), w: top > 0 && x.v === top })),
        topTxt: !win.length ? '还没有' : win.length > 2 ? win.length + ' 人并列' : win.map(x => esc(x.name)).join('、') }; };
    /* v2.10 也按「现在停在哪」：成交之前的阶段各一格（现在停在这个阶段几位）；「成交」一格 = 成交及之后各阶段合计（已经成交的都算）；
       成交率 = 成交及之后 ÷ 这位销售名下全部客户（不含无效） */
    const stg = fnStages.slice(0, wi), after = fnStages.slice(wi);
    const won = fn => after.reduce((a, st) => a + g(fn, st), 0), totOf = fn => fnStages.reduce((a, st) => a + g(fn, st), 0);
    const ps = stg.map(st => mk(sh2(st), FN_PRE, people.map(p => ({ key: p.key, name: p.name, v: g(p.fn, st), t: totOf(p.fn) })), x => String(x.v)));
    ps.push(mk('成交', FN_POST, people.map(p => ({ key: p.key, name: p.name, v: won(p.fn), t: totOf(p.fn) })), x => String(x.v)));
    ps.push(mk('成交率', '#111827', people.map(p => { const t = totOf(p.fn), w = won(p.fn); return { key: p.key, name: p.name, v: t ? Math.round(w / t * 100) : 0, t: w }; }), x => x.v + '%'));
    S.cache.fnCmp = { ps, n: people.length };
    return `<div id="fnCmp" style="display:none"></div>`; })() : '';
  const funnelCard = STAT_HIDE.funnel ? '' : `<div class="card kb-fn" style="margin:0"><h3>阶段漏斗
      ${fnMerged ? `<select id="fnSel" class="kb-fnsel" aria-label="看谁的漏斗" onchange="renderFunnel(this.value)"><option value="">整个团队</option>${fnByOwner.filter(o => o.owner_id != null).length > 1 ? `<option value="cmp">销售对比</option>` : ''}${fnByOwner.map(o => `<option value="${fnKey(o)}">${o.owner_id == null ? '没有负责人' : esc(o.name)} · ${o.total} 户</option>`).join('')}</select>` : ''}</h3>
      <div id="fnBody">${kbFunnel(fnStages, fnNow, '')}</div>${cmpBody}</div>`;

  /* 同期群转化（原「更多分析」）：紧凑表，行多了在卡里滚 */
  /* v1.6 同期群：每个录入月份一组五根粗柱（新增/意向/报价/定金/成交），柱上写户数，月份多了左右滑，默认停在最近的月份 */
  const COHK = [['n', '新增', '#8a919e'], ['r2', '意向', '#2f6bff'], ['r3', '报价', '#0ea5e9'], ['r4', '定金', '#7a2fd6'], ['r6', '成交', '#0c9d3f']];
  const cohMx = Math.max(1, ...(s.cohort || []).map(x => Number(x.n) || 0));
  const cohortInner = (s.cohort || []).length ? `<div class="cog-lg">${COHK.map(k => `<span><i style="background:${k[2]}"></i>${k[1]}</span>`).join('')}</div>
    <div class="cog-w" id="cogW"><div class="cog">${s.cohort.map((x, m) => `<div class="cog-m" data-tip="${esc(x.ym)} 录入 ${x.n} 户|${COHK.slice(1).map(k => k[1] + ' ' + (x[k[0]] || 0) + ' 户（' + (x.n ? Math.round((x[k[0]] || 0) / x.n * 100) : 0) + '%）').join('|')}">
      <div class="cog-b">${COHK.map((k, j) => { const v = Number(x[k[0]]) || 0; return `<div><em style="color:${k[2]}">${v}</em><i style="background:${k[2]};height:calc((100% - 16px) * ${(v / cohMx).toFixed(4)});animation-delay:${(m * 0.08 + j * 0.04).toFixed(2)}s"></i></div>`; }).join('')}</div>
      <b>${esc(String(x.ym).slice(2).replace('-', '年') + '月')}</b><span>成交 ${x.n ? Math.round((x.r6 || 0) / x.n * 100) : 0}%</span></div>`).join('')}</div></div>` : emptyBox('所选时间内还没有数据');
  const cohHead = `<h3>同期群转化</h3>`;
  /* v2.20：同期群转化前端隐藏（KB_HIDE.cohort），代码与后端 /stats cohort 接口保留，改 false 即恢复 */
  const coh = document.getElementById('kbCoh'); if(coh) coh.innerHTML = KB_HIDE.cohort ? '' : (cohHead + cohortInner);

  S.cache.kbS = s;
  { const tri = kbProdLayout() === 'A', k3 = box.closest('.kb3'), mn = box.closest('main') || document.querySelector('main'); if(k3) k3.classList.toggle('tri', tri); if(mn) mn.dataset.kbp = tri ? 'A' : 'B'; }
  /* v2.20.1：阶段漏斗回到整行拉宽的排布（#kbFn 槽，桌面占满 12 列），客户动态被挤到漏斗下方的右栏；看板左侧下方多一张「设计师团队」摘要卡（仅老板视图、有 design.board 权限时） */
  const fnSlot = document.getElementById('kbFn'); if(fnSlot) fnSlot.innerHTML = funnelCard;
  const dsgSlot = (boss && box.closest('.kb3') && typeof kbDsgCard === 'function') ? kbDsgCard() : '';
  box.innerHTML = `<div class="kb3-two${kbProdLayout() === 'A' ? ' kb3-tri' : ''}">${kbProdLayout() === 'A' ? kbChanCard(s, true) + kbProdCard(s) : kbShareCard(s)}${rankCard}</div>${dsgSlot}${KB_HIDE.cohort ? '' : `<div class="card kb3-mo">${cohHead}${cohortInner}</div>`}`;
  S.cvPaint(S.cache.fnVal);
  if(S.cache.fnVal && $('#fnSel') && [...$('#fnSel').options].some(o => o.value === S.cache.fnVal)) S.renderFunnel(S.cache.fnVal);
  document.querySelectorAll('.cog-w').forEach(w => { w.scrollLeft = w.scrollWidth; });
  kfCount(document.getElementById('kbL')); kfCount(document.getElementById('kbCv')); kfCount(document.getElementById('fnBody'));
  if(S.cache.fnVal === 'cmp' && S.renderFunnel) S.renderFunnel('cmp');
  kbRangePaint(); kbWatchPaint(); kbDots();
}

/* ===== v1.7 图表交互：销售对比全员显示（总览/单阶段放大）、悬停提示、同一个人联动高亮、数字滚动 ===== */
function fnCmpPaint(z){
  const box = document.getElementById('fnCmp'), d = S.cache.fnCmp; if(!box || !d) return;
  /* 平板横屏（≤1199）漏斗只占左边一栏，五六个人挤在一张总览里数字会互相压住：超过 4 人就一次只看一个阶段 */
  const lim = window.matchMedia('(max-width:1199px)').matches ? 4 : 6, canAll = d.n <= lim;
  if(z === undefined) z = S.cache.fnCmpZ; if(z === undefined || z === null) z = canAll ? -1 : 0; if(z < 0 && !canAll) z = 0;
  S.cache.fnCmpZ = z;
  const col = (P, x, j, k) => `<div class="fnp-c${x.w ? ' w' : ''}" data-p="${esc(x.key)}" data-tip="${esc(x.name)}|${esc(P.title)} ${x.txt}${P.title === '成交率' ? '' : ' 户'}|点一下看 TA 的完整漏斗" onclick="renderFunnel('${x.key}')"><em class="cu">${x.txt}</em><u style="height:calc((100% - var(--off)) * ${(x.v / P.mxv).toFixed(4)});animation-delay:${(k * 0.05 + j * 0.04).toFixed(2)}s"></u><span>${esc(x.name)}</span></div>`;
  if(z < 0){
    box.innerHTML = `<div class="fnp fx-in" style="--fn-n:${d.ps.length}">${d.ps.map((P, k) => `<div class="fnp-g${P.rows.length > 4 ? ' many' : ''}" style="--c:${P.color}"><h4 onclick="fnCmpPaint(${k})" data-tip="${esc(P.title)}|点一下放大看这个阶段"><i></i>${esc(P.title)}<s></s></h4><div class="fnp-t">第一 <b>${P.topTxt}</b></div><div class="fnp-b">${P.rows.map((x, j) => col(P, x, j, k)).join('')}</div></div>`).join('')}</div>`;
  } else {
    const P = d.ps[z];
    box.innerHTML = `<div class="fnz" style="--c:${P.color}"><div class="fnz-t">${canAll ? `<button onclick="fnCmpPaint(-1)">全部阶段</button>` : ''}${d.ps.map((Q, k) => `<button class="${k === z ? 'on' : ''}" style="--c:${Q.color}" onclick="fnCmpPaint(${k})"><i></i>${esc(Q.title)}</button>`).join('')}<span>第一 <b>${P.topTxt}</b> · 共 ${P.rows.length} 人</span></div>
      <div class="fnz-w"><div class="fnp-b fnz-b fx-in${P.rows.length > 12 ? ' many' : ''}">${P.rows.map((x, j) => col(P, x, j, 0)).join('')}</div></div></div>`;
  }
  kfCount(box);
}
function kfCount(root){
  if(!root || window.matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  root.querySelectorAll('.cu').forEach(el => { const txt = el.textContent, m = txt.match(/^([^\d]*)([\d,]+(?:\.\d+)?)(.*)$/); if(!m) return;
    const end = parseFloat(m[2].replace(/,/g, '')); if(!(end > 0)) return; const dec = (m[2].split('.')[1] || '').length, comma = m[2].includes(','), t0 = performance.now(), D = 700;
    if(el._cu) cancelAnimationFrame(el._cu);
    const step = now => { const t = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - t, 3), v = end * e;
      if(t >= 1){ el.textContent = txt; el._cu = 0; return; }
      const sv = dec ? v.toFixed(dec) : String(Math.round(v)); el.textContent = m[1] + (comma ? Number(sv).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : sv) + m[3];
      el._cu = requestAnimationFrame(step); };
    el._cu = requestAnimationFrame(step); });
}
(function(){
  let tip, hideT;
  let anc = null;
  const show = (el, x, y) => { anc = el; if(!tip){ tip = document.createElement('div'); tip.className = 'kf-tip'; document.body.appendChild(tip); }
    const parts = String(el.getAttribute('data-tip') || '').split('|').filter(Boolean); if(!parts.length) return;
    tip.innerHTML = parts.map((t, i) => i ? `<span>${esc(t)}</span>` : `<b>${esc(t)}</b>`).join(''); tip.classList.add('on'); place(x, y); };
  /* v2.7 提示框不再跟着鼠标压在柱子上：横向对着这根柱子，放在整张图的下面（下面放不下才放到图的上面），柱子上的数字和下面的标签始终看得见 */
  const place = (x, y) => { if(!tip) return; const w = tip.offsetWidth, h = tip.offsetHeight;
    if(anc && anc.isConnected){ const box = anc.closest('.fnv, .fnb, .fnp-b, .cog-w, .kgx') || anc, r = anc.getBoundingClientRect(), R = box.getBoundingClientRect();
      let l = r.left + r.width / 2 - w / 2, t = R.bottom + 8;
      /* 竖柱漏斗：提示只放在图的下面；下面放不下就贴着屏幕底边（最多压住阶段名那一行），不往上放——不遮柱子上的数字，也不盖标题和结论句 */
      if(box.classList.contains('fnv')){ if(t + h > window.innerHeight - 8){ const pb = anc.querySelector('.fnv-b'), floor = pb ? pb.getBoundingClientRect().bottom + 4 : R.top; t = Math.max(floor, window.innerHeight - h - 8); } }
      else { if(t + h > window.innerHeight - 8) t = R.top - h - 8; if(t < 8) t = Math.min(window.innerHeight - h - 8, R.bottom + 8); }
      l = Math.max(8, Math.min(window.innerWidth - w - 8, l)); tip.style.left = l + 'px'; tip.style.top = t + 'px'; return; }
    let l = x - w / 2, t = y - h - 14;
    l = Math.max(8, Math.min(window.innerWidth - w - 8, l)); if(t < 8) t = y + 18; tip.style.left = l + 'px'; tip.style.top = t + 'px'; };
  const hide = () => { if(tip) tip.classList.remove('on'); anc = null; };
  window.kfTipHide = hide;
  const hl = (el, on) => { const box = el.closest('#fnCmp'); if(!box) return; box.querySelectorAll('.fnp-c.on').forEach(e => e.classList.remove('on')); box.classList.toggle('hl', !!on);
    if(on) box.querySelectorAll('.fnp-c').forEach(e => { if(e.getAttribute('data-p') === el.getAttribute('data-p')) e.classList.add('on'); }); };
  document.addEventListener('pointerover', e => { const el = e.target.closest && e.target.closest('[data-tip]'); if(!el) return;
    if(e.pointerType === 'touch' && el.classList.contains('fn-go')) return;   // v2.9 漏斗柱子能点了：手指点一下直接跳转，不弹提示框（提示框只在鼠标悬停时出）
    clearTimeout(hideT); show(el, e.clientX, e.clientY);
    if(el.classList.contains('fnp-c')) hl(el, true); if(e.pointerType === 'touch') hideT = setTimeout(() => { hide(); hl(el, false); }, 2200); });
  document.addEventListener('pointermove', e => { if(tip && tip.classList.contains('on') && e.pointerType !== 'touch') place(e.clientX, e.clientY); });
  document.addEventListener('pointerout', e => { const el = e.target.closest && e.target.closest('[data-tip]'); if(!el || (e.relatedTarget && el.contains(e.relatedTarget))) return; if(e.pointerType === 'touch') return; hide(); if(el.classList.contains('fnp-c')) hl(el, false); });
  window.addEventListener('scroll', hide, true);
})();

/* ================= 销售收件箱（v69）================= */
function ibItems(){
  const d = S.cache.kbDash || {}, today = d.today || '', seen = new Set(), out = [];
  const add = (c, kind, txt, cls) => { if(seen.has(c.id)) return; seen.add(c.id); out.push({ c, kind, txt, cls }); };
  (d.overdue || []).forEach(c => add(c, 'od', '逾期 ' + kbDays(today, c.next_follow_at) + ' 天', 'bad'));
  (d.staleQuote || []).forEach(c => add(c, 'sq', '报价超 7 天未签', 'warn'));
  (d.todoDue || []).forEach(c => add(c, 'td', '今日跟进', 'info'));
  /* v2.13 今天没有要跟的：不留一大块空白，改列「接下来要跟的几位」（按跟进期限由近到远）；都没有期限时列最近更新的几位 */
  if(!out.length) (S.cache.ibNext || []).forEach(x => add(x.c, 'nx', x.txt, 'nx'));
  return out;
}
async function ibNextLoad(){
  const d = S.cache.kbDash || {}, today = d.today || cnToday();
  if((d.overdue || []).length || (d.staleQuote || []).length || (d.todoDue || []).length){ S.cache.ibNext = []; return; }
  let rows; try{ rows = (await api('/customers?mine=1&pool=' + encodeURIComponent('正常'))).rows || []; }catch(e){ return; }
  rows = rows.filter(c => !c.lite);
  const due = rows.filter(c => c.next_follow_at && !noFollowStage(c.stage) && dt(c.next_follow_at) > today).sort((a, b) => String(a.next_follow_at).localeCompare(String(b.next_follow_at)));
  const days = c => Math.max(1, Math.round((new Date(dt(c.next_follow_at)) - new Date(today)) / 864e5));
  let list = due.slice(0, 8).map(c => ({ c, txt: '还有 ' + days(c) + ' 天' }));
  if(!list.length) list = rows.slice().sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''))).slice(0, 8).map(c => ({ c, txt: '更新 ' + dt(c.updated_at).slice(5) }));
  S.cache.ibNext = list; S.cache.ibNextDue = due.length > 0;
  if(S.tab === 'home' && document.getElementById('ibList') && list.length) ibPaint();
  if(S.tab === 'home' && document.getElementById('kbW') && kbLite()) kbWatchPaint();   // v2.14 全店看板的「今天先跟谁」页签也用这份名单
}
function ibTab(k){ S.cache.ibTab = k; S.cache.ibSel = null; ibPaint(); }
function ibPaint(){
  const seg = document.getElementById('ibSeg'), list = document.getElementById('ibList'); if(!seg || !list) return;
  const all = ibItems(), cur = S.cache.ibTab || 'all';
  const cnt = k => all.filter(x => x.kind !== 'nx' && (k === 'all' || x.kind === k)).length;
  const nxOn = all.length > 0 && all.every(x => x.kind === 'nx');
  { const ibx = seg.closest('.ib'); if(ibx) ibx.classList.toggle('ib-idle', !all.some(x => x.kind !== 'nx')); }
  seg.innerHTML = [['all', '全部'], ['od', '逾期'], ['td', '今日'], ['sq', '报价未签']].map(([k, t]) => `<button class="${cur === k ? 'pri' : ''}" onclick="ibTab('${k}')">${t} ${cnt(k)}</button>`).join('');
  const items = all.filter(x => cur === 'all' || x.kind === cur); S.cache.ibCur = items.map(x => x.c.id);
  const mob = kbMobile();
  if(!mob && !items.some(x => x.c.id === S.cache.ibSel)) S.cache.ibSel = items.length ? items[0].c.id : null;
  list.innerHTML = items.length ? (nxOn ? `<div class="ib-nxh">今天没有要跟的 · ${S.cache.ibNextDue ? '接下来要跟' : '最近更新'}</div>` : '') + items.map(x => `<div class="ib-i${!mob && x.c.id === S.cache.ibSel ? ' on' : ''}" data-id="${x.c.id}" onclick="ibOpen(${x.c.id})"><i class="dot ${x.cls}"></i><div class="ib-t"><b>${esc(x.c.name)}</b><span>${esc(x.c.stage || '')}${x.c.quote_amount ? ' · ¥' + money(x.c.quote_amount) : ''}<em class="${x.cls} ib-m"> · ${x.txt}</em></span></div><em class="${x.cls} ib-x">${x.txt}</em><button class="sm ib-w" onclick="event.stopPropagation();ibOpen(${x.c.id})">写跟进</button></div>`).join('')
    : emptyBox(cur === 'all' ? '今天的跟进都做完了' : '这一类现在是空的');
  const det = document.getElementById('ibDetail');
  if(det && !mob){ if(S.cache.ibSel) ibLoad(S.cache.ibSel, det); else det.innerHTML = `<div class="ib-none">${emptyBox('今天的跟进都做完了')}<p class="hint">可以去「团队」翻一翻自己的客户${kbPoolOn() ? '，或者看看公共池、蓄水池里有没有值得认领的' : ''}</p></div>`; }
}
function ibPoolPaint(){
  const el = document.getElementById('ibPool'); if(!el) return; const r = S.cache.resRes || {}, a = (r.rows || []).length, b = (r.reserve || []).length;
  el.innerHTML = `<span>公共池 <b>${a}</b> 位 · 蓄水池 <b>${b}</b> 位</span>${a + b || (r.claims || []).length ? `<button class="sm" onclick="ibPool()">去看看</button>` : ''}`;
}
function ibPool(){ poolOpen(); }   // v2.9 销售点「去看看」打开客户池弹层（信息卡）
function ibFunnel(){ openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="margin:0">我的漏斗</h3><button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button></div><div class="ib-fnm">${S.cache.myFnHtml || ''}</div>`); }
/* v2.14 弹层关掉后内容还留在页面里：电脑上先在全店看板用弹层写过跟进、再切到「我的」用右边详情写，会有两个输入框，取到旧的那个。这里只认正开着的弹层，关着的顺手清掉 */
function ibSheetEl(){ const e = document.getElementById('ibSheet'); if(!e) return null; if($('#mask').classList.contains('on')) return e; e.remove(); return null; }
function ibOpen(id){
  ibSheetEl();
  if(kbMobile() || !document.getElementById('ibDetail')){ openModal(`<div id="ibSheet">${loadingBox()}</div>`);   // v2.14 全店看板里没有右边那块详情，电脑上也用弹层写跟进
    ibLoad(id, document.getElementById('ibSheet'), true); return; }
  S.cache.ibSel = id; document.querySelectorAll('#ibList .ib-i').forEach(e => e.classList.toggle('on', Number(e.dataset.id) === id));
  ibLoad(id, document.getElementById('ibDetail'));
}
async function ibLoad(id, box, sheet){
  if(!box) return; if(!box.dataset.id || Number(box.dataset.id) !== id) box.innerHTML = loadingBox(); box.dataset.id = id;
  let c; try{ c = (await api('/customers/' + id)).customer; }catch(e){ box.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if(Number(box.dataset.id) !== id || !document.body.contains(box)) return;
  const it = ibItems().find(x => x.c.id === id);
  const canFu = hasPerm('fu.other') || hasPerm('cust.edit_other') || c.owner_id === (S.me && S.me.id);
  const si = S.stages.indexOf(c.stage), short = st => ((S.stageMeta || []).find(function(m){return m.key===st}) || {}).short || st;
  const tel = telOk(c.phone) ? String(c.phone).trim().replace(/[\s-]/g, '') : '';
  const last = (c.followups || [])[0];
  const info = (l, val) => `<div><span>${l}</span><b>${val}</b></div>`;
  box.innerHTML = `<div class="ibd-h"><h2>${esc(c.name)}</h2>${it ? `<span class="tag ${it.cls === 'bad' ? 'risk' : ''} ibd-tag ${it.cls}">${it.txt}</span>` : ''}<span class="sp"></span>
      ${tel ? `<a class="ibd-btn" href="tel:${esc(tel)}">打电话</a>` : ''}<button class="sm" onclick="${sheet ? 'closeModal();' : ''}openCust(${c.id})">完整详情</button>${sheet ? `<button class="ghost ibd-x" aria-label="关闭" onclick="closeModal()">✕</button>` : ''}</div>
    <div class="ibd-steps">${S.stages.map((st, i) => `<i class="${i <= si ? 'd' : ''}" style="${i <= si ? 'background:' + stageHex(st) : ''}"></i>`).join('')}</div>
    <div class="ibd-stl">${S.stages.map((st, i) => `<span class="${i === si ? 'now' : ''}">${esc(short(st))}</span>`).join('')}</div>
    <div class="ibd-info">${info('报价金额', c.quote_amount ? '¥' + money(c.quote_amount) : '—')}${info('来源渠道', esc(c.channel || '未填'))}${info('上次跟进', c.last_follow_at ? esc(dt(c.last_follow_at).slice(5)) : '还没跟过')}${info('小区 / 地址', esc(c.community || c.address || '未填'))}</div>
    ${canFu ? `<div class="ibd-s">写跟进</div>
    <textarea id="ibContent" rows="3" placeholder="这次聊了什么、客户卡在哪…"></textarea>
    <div class="ibd-f"><label>方式<select id="ibMethod"><option>微信</option><option>电话</option><option>到店</option><option>到家量房</option></select></label>
      <label class="grow">下一步动作<input id="ibAct" placeholder="例：周六 10 点带方案到店"></label></div>
    <div class="ibd-a"><button class="sm" onclick="ibSave(${c.id},0)">保存</button><button class="sm pri" onclick="ibSave(${c.id},1)">保存并看下一位</button></div>`
      : `<p class="hint" style="margin:14px 0">这位客户不归你负责，不能代写跟进</p>`}
    <div class="ibd-s">最近记录</div>
    <div class="ibd-tl">${(c.followups || []).length ? c.followups.slice(0, 5).map(x => `<div><b>${esc(dt(x.at).slice(5))} · ${esc(x.method || '')}</b>${x.uname ? `<em>${esc(x.uname)}</em>` : ''}<p>${esc(x.content || '')}${x.next_action ? `<span>下一步：${esc(x.next_action)}</span>` : ''}</p></div>`).join('') : '<p class="hint">还没有跟进记录</p>'}</div>`;
}
async function ibSave(id, next){
  ibSheetEl();
  const content = ($('#ibContent').value || '').trim();
  if(!content){ toast('跟进内容必填', 'bad'); return; }
  const ids = S.cache.ibCur || [], i = ids.indexOf(id);
  const nextId = next ? (ids[i + 1] != null ? ids[i + 1] : (i > 0 ? ids[0] : null)) : id;
  try{
    await api('/customers/' + id + '/followups', { method: 'POST', body: JSON.stringify({ method: $('#ibMethod').value, content, next_action: ($('#ibAct').value || '').trim() }) });
    toast('已记录', 'ok');
  }catch(e){ toast(e.message, 'bad'); return; }
  const sheet = !!ibSheetEl(); if(sheet){ closeModal(); ibSheetEl(); }
  S.dash = null; S.cache.ibSel = nextId;
  if(S.tab === 'home') await viewHome($('#view'));
  if(sheet && next && nextId && nextId !== id && (S.cache.ibCur || []).includes(nextId)) ibOpen(nextId);
  else if(next && (nextId == null || nextId === id) ) toast('这一类已经是最后一位了', 'ok');
}

/* 顶部导航里的头像菜单：设置 / 改密码 / 更新日志 / 退出（手机走弹窗） */
function userMenuItems(){
  const canAdmin = navTabs().some(t => t[0] === 'admin');
  return `${canAdmin ? `<button onclick="closeUserMenu();closeModal();go('admin')">设置</button>` : ''}<button onclick="sndToggle(this)">提示音 <span class="hint">${SND.on ? '已开' : '已关'}</span></button><button onclick="closeUserMenu();askPassword(false)">改我的密码</button><button onclick="closeUserMenu();openChangelog()">更新日志 <span class="hint">当前 ${APP_VER}</span></button><button class="out" onclick="closeUserMenu();closeModal();doLogout()">退出登录</button>`;
}
function closeUserMenu(){ const m = document.getElementById('umenu'); if(m) m.remove(); document.removeEventListener('click', closeUserMenu); }
function openUserMenu(ev){
  if(ev) ev.stopPropagation();
  if(document.getElementById('umenu')){ closeUserMenu(); return; }
  if(kbMobile()){ openMoreNav(); return; }
  const m = document.createElement('div'); m.id = 'umenu';
  m.innerHTML = `<div class="um-h"><b>${esc(S.me.name || '')}</b><span>${esc(S.roles[S.me.role] && S.roles[S.me.role] !== S.me.name ? S.roles[S.me.role] : '已登录')}</span></div>${userMenuItems()}`;
  m.onclick = e => e.stopPropagation(); document.body.appendChild(m);
  setTimeout(() => document.addEventListener('click', closeUserMenu), 0);
}

async function viewHomeLegacy(v){
  let d = S.dash;
  if(!d) v.innerHTML=loadingBox();
  try{ if(!d){ const md = await api('/me?dash=1'); d = md.dash || md; } }
  catch(e){
    d = await api('/customers').then(()=>({today:'',mine:0,goal:0,goalNew:0,todoDue:[],overdue:[],staleQuote:[],receivable:[],trend:[],rank:[],stageDist:[],poolDist:[],flow:[],month:{},cash:{},installs:0}))
      .catch(()=>null);
    if(!d){ v.innerHTML = `<div class="err">看板加载失败：${esc(e.message)}</div>`; return; }
  }
  // S.dash 可能来自 /dashboard 或 /customers 兜底（不含设计任务数据），补一次 /me?dash=1
  if(d && !Array.isArray(d.myDesign) && !Array.isArray(d.myVisits) && !Array.isArray(d.myTasks)){
    try{ const md = await api('/me?dash=1'); if(md && md.dash) d = Object.assign({}, d, md.dash); }catch(e){}
  }
  const today = d.today || '';
  const week = ['日','一','二','三','四','五','六'][new Date().getDay()];
  const mine = d.mine || 0, goal = d.goal || 0;
  // 数据范围由权限决定（能否看全店）；工作台模板由角色/模板决定（HOME_RECIPE），两者不再混用
  const seeAll = hasPerm('cust.view_all');
  // 看全店的角色才显示客户大图表；岗位员工（销售/方案/深化/后端/交付等）只看自己的待办
  const showCharts = seeAll && S.cache.chartsOpen === true;

  const od = d.overdue || [], td = d.todoDue || [];
  const STG = S.stages || [];

  /* ---------- 图形工具：环形 / 比例 ---------- */
  const R1 = 46, C1 = 2*Math.PI*R1;
  const pc = (a,b)=> b ? Math.round(a/b*1000)/10 : 0;
  const ring = (p, color, big, sub) => {
    const q = Math.max(0, Math.min(100, Number(p)||0));
    const len = Math.round(C1*q/100*100)/100;
    return `<div class="dwrap"><svg viewBox="0 0 112 112" aria-hidden="true">
      <circle class="dtrack" cx="56" cy="56" r="${R1}"></circle>
      <circle class="dval" cx="56" cy="56" r="${R1}" stroke="${color}" stroke-dasharray="${len} ${Math.round((C1-len)*100)/100}"></circle>
    </svg><div class="dc"><b style="color:${color}">${big}</b><span>${sub}</span></div></div>`;
  };
  const donut = (p,color,label,sub) => `<div class="donut">${ring(p,color,pc(p,100)+'%',label)}<div class="ds">${sub}</div></div>`;

  /* 本月 / 收款 / 阶段 / 池子 */
  const mo = d.month || {}, cash = d.cash || {};
  const mWin = mo.win || 0;
  const myDeal = Number(mo.deal||0);   /* v2.12 本月目标：和看板成交额同一个口径（本月签约） */
  const goalPct = goal ? Math.min(100, Math.round(myDeal/goal*100)) : 0;
  const sd = {}, pdm = {};
  (d.stageDist||[]).forEach(r=>{ sd[r.stage] = r.n; });
  (d.poolDist||[]).forEach(r=>{ pdm[r.pool] = r.n; });
  const totalC = (d.stageDist||[]).reduce((a,r)=>a+r.n,0);
  const wonC = STG.slice(5).reduce((a,x)=>a+(sd[x]||0),0);
  const validC = Math.max(0, totalC - (pdm['无效']||0));
  const recv = d.receivable.reduce((a,r)=>a+(r.due != null ? r.due : r.deal_amount-r.paid_amount),0);

  const sbar = STG.map((s,i)=>{ const n = sd[s]||0;
    return n ? `<i style="flex:${n} 1 0;background:${STAGEHEX[i]||'#cbd5e1'}" title="${esc(s)} ${n} 户"></i>` : '';
  }).join('') || '<i style="flex:1;background:#eef0f4"></i>';
  const slegend = STG.map((s,i)=>{ const n = sd[s]||0;
    return `<div class="sl"><i style="background:${STAGEHEX[i]||'#cbd5e1'}"></i><span>${esc(s)}</span><b>${n}</b><em>${pc(n,totalC)}%</em></div>`;
  }).join('');
  const poolDonuts = ['正常','待跟进','蓄水池','储备池','无效'].map(k=>
    donut(pc(pdm[k]||0,totalC), POOLC[k]||'#c9cdd4', poolName(k), `<em>${pdm[k]||0}</em> 户 · ${pc(pdm[k]||0,totalC)}%`)).join('');

  /* 近 14 天跟进量 */
  const fmap = {}; (d.flow||[]).forEach(r=>{ fmap[r.d] = r.n; });
  const dd = [];
  if(today){ const b0 = new Date(today + 'T00:00:00Z');
    for(let k=13;k>=0;k--) dd.push(new Date(b0.getTime() - k*86400e3).toISOString().slice(0,10));
  }
  const fv = dd.map(x=>fmap[x]||0);
  const fMax = Math.max(1, ...fv);
  const fTotal = fv.reduce((a,b)=>a+b,0);
  const last7 = fv.slice(7).reduce((a,b)=>a+b,0), prev7 = fv.slice(0,7).reduce((a,b)=>a+b,0);
  const fDelta = prev7>=3 ? `${last7>=prev7?'+':''}${Math.round((last7-prev7)/prev7*100)}%` : '';
  const spark = dd.length ? `<div class="spk">${dd.map((x,k)=>{ const n = fv[k];
      return `<div class="sb${x===today?' today':''}${n?'':' z'}" title="${x} 跟进 ${n} 条"><i style="height:${n?Math.max(6,Math.round(n/fMax*74)):3}px"></i><u>${(k%2===0||x===today)? x.slice(8) : ''}</u></div>`;
    }).join('')}</div>` : '<p class="hint">暂无跟进记录</p>';

  /* 近 12 个月新增：面积折线 */
  const tr = d.trend || [];
  const TW = 480, TH = 148, PL = 30, PR = 14, PT = 18, PB = 26;
  const trMax = Math.max(1, ...tr.map(t=>t.n));
  const iw = TW - PL - PR, ih = TH - PT - PB;
  const stepX = tr.length > 1 ? iw/(tr.length-1) : 0;
  const P = tr.map((t,k)=>[PL + k*stepX, PT + ih - (t.n/trMax)*ih]);
  const line = P.map(p=>`${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const areaD = P.length ? `M${P[0][0].toFixed(1)},${(PT+ih).toFixed(1)} ` + P.map(p=>`L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') + ` L${P[P.length-1][0].toFixed(1)},${(PT+ih).toFixed(1)} Z` : '';
  const gx = tr.length>1 ? Math.ceil(tr.length/6) : 1;
  const trSvg = tr.length ? `<svg class="tsvg" viewBox="0 0 ${TW} ${TH}" role="img">
    <defs><linearGradient id="hg1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.pri}" stop-opacity=".26"/><stop offset="1" stop-color="${C.pri}" stop-opacity="0"/></linearGradient></defs>
    ${[0,.5,1].map(f=>{ const y = PT + ih*f; return `<line class="gl" x1="${PL}" y1="${y}" x2="${TW-PR}" y2="${y}"></line><text class="ax" x="${PL-6}" y="${y+3.5}" text-anchor="end">${Math.round(trMax*(1-f))}</text>`; }).join('')}
    <path d="${areaD}" fill="url(#hg1)"></path>
    <polyline points="${line}" fill="none" stroke="${C.pri}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"></polyline>
    ${P.map((p,k)=>`<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${k===P.length-1?4.2:2.6}" fill="${k===P.length-1?C.ok:'#fff'}" stroke="${k===P.length-1?C.ok:C.pri}" stroke-width="2"><title>${esc(tr[k].ym||'')}：${tr[k].n} 户</title></circle>`).join('')}
    ${P.map((p,k)=> (k%gx===0||k===P.length-1) ? `<text class="ax" x="${p[0].toFixed(1)}" y="${TH-8}" text-anchor="middle">${esc((tr[k].ym||'').slice(5))}月</text>` : '').join('')}
    <text class="vl" x="${(P[P.length-1][0]-2).toFixed(1)}" y="${(P[P.length-1][1]-10).toFixed(1)}" text-anchor="end">${tr[tr.length-1].n}</text>
  </svg>` : '<p class="hint">暂无趋势数据</p>';
  const trN = tr.map(t=>t.n), curN = trN.length?trN[trN.length-1]:0, preN = trN.length>1?trN[trN.length-2]:0;
  const mom = preN ? `${curN>=preN?'+':''}${Math.round((curN-preN)/preN*100)}%` : '';

  /* 业绩排行：横条 + 奖牌 */
  const rk = (d.rank||[]).slice();
  const rMax = Math.max(1, ...rk.map(r=>Number(r.deal)||0));
  const rankHtml = rk.length ? rk.map((r,i)=>`<div class="prank"><span class="rk">${i+1}</span>
      <span class="nm">${esc(r.name||'未分配')}</span>
      <div class="pb"><div style="width:${Math.max(2, Math.round((Number(r.deal)||0)/rMax*100))}%;background:${i===0?'linear-gradient(90deg,#0c9d3f,#34c759)':'linear-gradient(90deg,#2f6bff,#6b97ff)'}"></div></div>
      <span class="pv">¥${money(r.deal)}</span><span class="pc">${r.n} 户</span></div>`).join('')
    : '<p class="hint">暂无成交数据</p>';

  let nx;
  if(od.length){
    const c = od[0];
    nx = `<div class="next"><div class="nt"><b>先把 ${od.length} 个逾期的客户跟掉</b>
      <span>拖得最久的是 ${esc(c.name)}（${esc(dt(c.next_follow_at).slice(5))} 就到期了）。再不理，系统会自动把他放进公共池。</span></div>
      <button class="pri sm" onclick="openCust(${c.id},'follow')">跟进 ${esc(c.name)}</button></div>`;
  } else if(td.length){
    const c = td[0];
    nx = `<div class="next"><div class="nt"><b>今天还有 ${td.length} 位客户要跟进</b>
      <span>第一位：${esc(c.name)} · ${esc(c.stage)} · ${esc(c.owner_name||'未分配')}</span></div>
      <button class="pri sm" onclick="openCust(${c.id},'follow')">开始跟进</button></div>`;
  } else {
    nx = `<div class="next"><div class="nt"><b>今天的跟进都做完了</b>
      <span>${(tabOn('warn') || kbPoolOn()) ? '可以去公共池看看有没有值得认领的老客户，或者翻一翻「报价超 7 天未签」。' : '可以翻一翻下面的「报价超 7 天未签」，或者看看还有哪些欠款没收。'}</span></div>
      ${tabOn('warn') ? `<button class="sm" onclick="go('warn')">看公共池</button>` : (kbPoolOn() ? `<button class="sm" onclick="kbPoolFocus()">看公共池</button>` : '')}</div>`;
  }

  const custVisible = navTabs().some(t=>t[0]==='list');   // 人事等非业务岗位不显示客户跟进提醒
  v.innerHTML = `
  <div class="hello">
    <div><h1>${greet()}，${esc(S.me.name)}</h1>
      <p>${custVisible ? `${esc(today)} 星期${week} · 今天有 <b style="color:var(--acc)">${td.length}</b> 位客户要跟进${od.length?`，<b style="color:var(--bad)">${od.length}</b> 位已逾期`:''}` : `${esc(today)} 星期${week} · 员工档案、账号与权限的变动会在这里提醒`}</p></div>
  </div>
  ${custVisible ? nx : ''}

  <div class="kpis${STAT_HIDE.recvKpi?' k3':''}">
    ${kpiCard(td.length, '今日待跟进', KIC.users, C.pri, C.priSoft)}
    ${kpiCard(od.length, '已逾期未跟进', KIC.warn, C.bad, C.badSoft)}
    ${kpiCard(mine, '本月新增客户', KIC.quote, C.violet, C.violetSoft)}
    ${STAT_HIDE.recvKpi?'':kpiCard('¥'+money(recv), '待收款', KIC.cash, C.warn, C.warnSoft)}
  </div>

  <div class="card hm-ov">
    <h3>客户概况</h3>
    <div class="hm-ovg">
      <div class="donut hm-goal">${ring(goalPct, goal?C.pri:'#c9cdd4', goalPct+'%', '目标达成')}
        <div class="ds">${goal ? `已成交 <em>¥${money(myDeal)}</em><br>目标 ¥${money(goal)}${goalPct>=100?' · 已达成':''}` : ((hasPerm('role.manage')||hasPerm('user.manage')) ? '还没设目标，去 设置 → 系统设置 填' : '还没设目标')}</div></div>
      <div class="donuts hm-3">
        ${donut(pc(cash.paid||0, cash.deal||0), C.ok, '收款进度', `已收 <em>¥${money(cash.paid||0)}</em><br>合同 ¥${money(cash.deal||0)}`)}
        ${donut(pc(wonC, totalC), C.violet, '成交转化率', `成交 <em>${wonC}</em> / 全部 ${totalC} 户`)}
        ${donut(pc(validC, totalC), C.warn, '有效客户', `有效 <em>${validC}</em> / 全部 ${totalC} 户`)}
      </div>
    </div>
    <div class="chips">
      <span class="chip">近 7 天进场 <b>${d.installs||0}</b> 次</span>
      <span class="chip">近 14 天跟进 <b>${fTotal}</b> 条${fDelta?` <em style="font-style:normal;font-weight:700;color:${last7>=prev7?C.ok:C.bad}">${fDelta}</em>`:''}</span>
      <span class="chip">本月成交 <b>${mWin}</b> 户</span>
      <span class="chip">公共池 <b>${pdm['蓄水池']||0}</b> 户</span>
      <span class="chip">已逾期 <b style="color:#dc3227">${od.length}</b> 位</span>
      <span class="chip">报价超 7 天 <b>${(d.staleQuote||[]).length}</b> 户</span>
    </div>
  </div>

  <div class="todo-grid${STAT_HIDE.receivable?' tg3':''}" style="margin-top:14px">
    <div class="todo"><h4><i style="background:#2f6bff"></i>今日待跟进<b>${td.length}</b></h4>
      ${todoList(td, c=>`<div class="ti" onclick="openCust(${c.id},'follow')"><b>${esc(c.name)}</b>
        <span>${esc(c.stage)} · ${esc(c.owner_name||'未分配')}</span></div>`, GO_LIST_FOLLOW)}</div>
    <div class="todo"><h4><i style="background:#dc3227"></i>逾期未跟进<b>${od.length}</b></h4>
      ${todoList(od, c=>`<div class="ti" onclick="openCust(${c.id},'follow')"><b>${esc(c.name)}</b>
        <span><em>${esc(dt(c.next_follow_at).slice(5))}</em> 该跟了</span></div>`, GO_LIST_FOLLOW)}</div>
    <div class="todo"><h4><i style="background:#d97706"></i>报价超 7 天未签<b>${d.staleQuote.length}</b></h4>
      ${todoList(d.staleQuote, c=>`<div class="ti" onclick="openCust(${c.id})"><b>${esc(c.name)}</b>
        <span>¥${money(c.quote_amount)} · ${esc(c.owner_name||'')}</span></div>`, GO_LIST_FOLLOW)}</div>
    ${STAT_HIDE.receivable?'':`<div class="todo"><h4><i style="background:#7a2fd6"></i>应收未收<b>${d.receivable.length}</b></h4>
      ${todoList(d.receivable, c=>`<div class="ti" onclick="openCust(${c.id})"><b>${esc(c.name)}</b>
        <span>还差 <em>¥${money(c.due != null ? c.due : c.deal_amount-c.paid_amount)}</em></span></div>`, GO_LIST_FOLLOW)}</div>`}
  </div>

  ${seeAll ? `<div style="margin-top:12px;display:flex;justify-content:flex-end"><button class="sm ghost" onclick="S.cache.chartsOpen=S.cache.chartsOpen!==true;viewHome(\$('#view'))">${S.cache.chartsOpen?'收起数据图表':'展开数据图表'}</button></div>` : ''}
  ${showCharts ? `<div class="two" style="margin-top:12px">
    <div class="card"><h3>客户阶段分布 <span class="hint" style="font-weight:400">共 ${totalC} 户</span></h3>
      <div class="sbar">${sbar}</div>
      <div class="slegend">${slegend}</div></div>
    <div class="card"><h3>近 14 天跟进量 <span class="hint" style="font-weight:400">共 ${fTotal} 条 · 日均 ${(fTotal/14).toFixed(1)} 条</span></h3>${spark}</div>
  </div>

  <div class="two" style="margin-top:12px">
    <div class="card"><h3>客户池分布</h3>
      <div class="donuts p4">${poolDonuts}</div></div>
    <div class="card"><h3>近 12 个月新增客户${preN?` <span class="hint" style="font-weight:400">本月 ${curN} 位 · 环比 ${mom}</span>`:''}</h3>${trSvg}</div>
  </div>

  <div class="card" style="margin-top:12px"><h3>业绩排行</h3>${rankHtml}</div>` : ''}`;
  const showCust = ['cust.view_all','cust.create','cust.edit','fu.other','cust.assign','cust.pool','cust.phone','cust.claim'].some(k=>hasPerm(k));
  if(!showCust){ v.querySelectorAll('.kpis,.hm-ov,.todo-grid').forEach(e=>e.remove()); }
  // 老板首页：订单实时动态（有本店视图权限者可见），12 秒轮询增量
  if(seeAll){
    const feedWrap=document.createElement('div'); feedWrap.innerHTML=renderFeedCard();
    const kp=v.querySelector('.kpis'); if(kp&&kp.nextSibling) v.insertBefore(feedWrap,kp.nextSibling); else v.appendChild(feedWrap);
    FEED_SINCE=0; startFeed();
  } else stopFeed();
  // 我的待办（异步补充，所有角色可见）
  if((S.template || S.me.role) === 'hr') renderHrHome(v);
  const w = d;
  const wbHtml = (typeof renderDesignWorkbench === 'function') ? renderDesignWorkbench(w) : '';
  renderWorkbench(wbHtml).then(html=>{ if(html && S.tab==='home'){ const wrap=document.createElement('div'); wrap.innerHTML=html; const kp=v.querySelector('.kpis'); if(kp&&kp.nextSibling) v.insertBefore(wrap,kp.nextSibling); else v.appendChild(wrap); } }).catch(()=>{});
  if(kbPoolOn()){ const pw = document.createElement('div'); pw.id = 'kbPool'; v.appendChild(pw); kbPoolMount(); }   // 公共池认领
  // v2.18：旧「经营统计」整块不再挂到看板下面（新驾驶舱已含同一套数字，旧统计会造成两套漏斗 / 两个 fnBody）
}

async function viewBoard(v){
  v.innerHTML=loadingBox();
  const mode = teamMode(), f = S.cache.listFilter || {};
  const canDsg = mode === 'boss' && hasPerm('design.board') && typeof teamDsgFetch === 'function';   // v2.20.2：顶部人头卡片也要设计师数据
  const [r, as] = await Promise.all([api('/customers'), S.cache.assignees ? { rows: S.cache.assignees } : api('/assignees').catch(() => ({ rows: [] })), canDsg ? teamDsgFetch() : Promise.resolve(null)]);
  S.cache.assignees = as.rows || [];
  const own = mode === 'boss' ? String(f.owner || '') : '';
  const rows = r.rows.filter(x=>x.pool!=='无效' && teamInView(x, f, mode));
  S.cache.boardRows = rows;
  const today = new Date().toISOString().slice(0,10);
  const NUM = '零一二三四五六七八九十'.split('');
  let h = phead('团队', null, viewSwitch('board')) + (mode === 'boss' ? teamPeopleHtml(r.rows, own) : '') + `
  <div class="card"><h3>${NUM[S.stages.length] || S.stages.length}段流程 · ${rows.length} 户</h3><div class="kanban kb-row" style="--kn:${S.stages.length}">`;
  for(const st of S.stages){
    const cs = rows.filter(x=>x.stage===st);
    const hex = stageHex(st);
    const sum = cs.reduce((a,x)=>a+(Number(x.quote_amount)||0),0);
    h += `<div class="col" style="--c:${hex}" ondragover="dragOver(event,'${st}')" ondrop="dropStage(event,'${st}')" ondragleave="this.classList.remove('over')">
      <h4><span><i class="dot"></i>${esc(st)}</span><span>${cs.length}</span></h4>
      ${sum?`<div class="csum">报价 ¥${money(sum)}</div>`:''}`;
    for(const c of cs.slice(0,15)){
      const od = c.next_follow_at && dt(c.next_follow_at) < today && !noFollowStage(c.stage);
      const ovo = !!c.overdue;
      h += `<div class="mini${ovo ? ' od-red' : ''}" ${c.lite ? '' : `draggable="true" ondragstart="dragStart(event,${c.id})" ondragend="dragEnd(event)"
        ontouchstart="pressStart(event,${c.id})" ontouchend="pressEnd()" ontouchmove="pressEnd()"`}
        onclick="if(!window.__pressed){openCust(${c.id})} window.__pressed=false">
        <div class="mh"><b>${esc(c.name)}</b>${c.grade?`<span class="grade ${esc(c.grade)}">${esc(c.grade)}</span>`:''}</div>
        ${ovo?`<div style="margin:2px 0 3px"><span class="od-tag">已超期 ${c.overdue_days||''} 天</span></div>`:''}
        ${c.lite?`<span class="m">${LITE_LOCK}</span>`:c.community||c.address?`<span class="m">${esc(c.community||c.address)}</span>`:''}
        <div class="mf"><span class="mfo">${esc(c.owner_name||'未分配')}${moneyOr(c.quote_amount)?' · ¥'+money(c.quote_amount):''}</span>
          ${c.next_follow_at && !noFollowStage(c.stage)?`<span class="due ${od?'od':''}">${od?'逾期 ':''}${esc(dt(c.next_follow_at).slice(5))}</span>`:''}</div>
      </div>`;
    }
    if(cs.length>15) h += `<div class="hint">还有 ${cs.length-15} 个…</div>`;
    if(!cs.length) h += `<div class="hint" style="padding:4px 0 6px">拖到这里</div>`;
    h += `</div>`;
  }
  h += `</div></div>`;
  const watch = rows.filter(x=>x.pool==='待跟进'||x.pool==='蓄水池');
  if(watch.length){
    h += `<div class="card"><h3>需要关注 · ${watch.length}</h3><div class="watch">` + watch.slice(0,10).map(c=>
      `<button class="wchip" onclick="openCust(${c.id})"><i style="background:${POOLC[c.pool]}"></i>${esc(c.name)}
        <span>${esc(poolName(c.pool))} · ${esc(c.owner_name||'未分配')}</span></button>`).join('') + `</div></div>`;
  }
  v.innerHTML=h;
}

/* ---------- 客户列表：常用筛选 / 自定义列（localStorage 按账号隔离） ---------- */
const custAddr = c => { const m = String(c.community || '').trim(), d = String(c.address || '').trim(); return (m && d) ? (d.includes(m) ? d : m + ' ' + d) : (m || d); };   // v2.7 地址 = 小区 + 详细地址，只填了一个就显示那个
const LIST_COLS = ['地址','户型','阶段','渠道','意向','方案','深化','负责人','报价','跟进期限'];
const LS_FILTERS = () => 'kf_filters_' + ((S.me && S.me.id) || '');
const LS_COLS = () => 'kf_cols_' + ((S.me && S.me.id) || '');
function savedFilters(){
  try{ const a = JSON.parse(localStorage.getItem(LS_FILTERS()) || '[]'); return Array.isArray(a) ? a.filter(x => x && x.name) : []; }
  catch(e){ return []; }
}
function writeSavedFilters(list){ try{ localStorage.setItem(LS_FILTERS(), JSON.stringify(list)); }catch(e){} }
function savedFilterOptions(cur){
  return '<option value="">常用筛选…</option>' + savedFilters().map((x,i)=>
    `<option value="${i}" ${x.name===cur?'selected':''}>${esc(x.name)}</option>`).join('');
}
function syncSavedFilterBar(){
  const s = $('#lfSaved'), b = $('#lfDelBtn');
  if(s) s.innerHTML = savedFilterOptions(S.cache.listFilterName || '');
  if(b) b.disabled = !s || !s.value;
}
function openSaveFilter(){
  const d = new Date(), p = n => String(n).padStart(2,'0');
  const def = `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  openModal(`<div class="mhead"><h3>保存常用筛选</h3></div>
  <label>名称</label><input id="sfName" value="${esc(def)}" onkeydown="if(event.key==='Enter')saveFilterGo()">
  <p class="hint" style="margin:6px 0 0">保存当前的筛选与排序条件，之后可从「常用筛选」下拉一键套用。</p>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveFilterGo()">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
  const el = $('#sfName'); if(el){ el.focus(); el.select(); }
}
function saveFilterGo(){
  const el = $('#sfName'), name = ((el && el.value) || '').trim();
  if(!name){ toast('请填写筛选名称', 'warn'); return; }
  const list = savedFilters();
  const i = list.findIndex(x => x.name === name);
  const item = { name, filter: JSON.parse(JSON.stringify(S.cache.listFilter || {})) };
  if(i >= 0) list[i] = item; else list.push(item);
  writeSavedFilters(list);
  S.cache.listFilterName = name;
  closeModal();
  toast(i >= 0 ? '已覆盖「'+name+'」' : '已保存「'+name+'」', 'ok');
  syncSavedFilterBar();
}
function applySavedFilter(v){
  const it = v === '' ? null : savedFilters()[Number(v)];
  if(!it){ syncSavedFilterBar(); return; }
  S.cache.listFilter = JSON.parse(JSON.stringify(it.filter || {}));
  S.cache.listFilterName = it.name;
  if(S.tab === 'list') viewList($('#view'));
}
function delSavedFilter(){
  const s = $('#lfSaved'), v = s ? s.value : '';
  const list = savedFilters(), it = list[Number(v)];
  if(!v || !it){ toast('请先选择要删除的常用筛选', 'warn'); return; }
  const name = it.name;
  list.splice(Number(v), 1);
  writeSavedFilters(list);
  if(S.cache.listFilterName === name) S.cache.listFilterName = '';
  syncSavedFilterBar();
  toast('已删除「'+name+'」', 'ok');
}
function hiddenCols(){
  return [];   // v2.7 「显示列」入口去掉了：以前存过的隐藏列一律不认，免得有列被藏起来找不回
  try{
    const a = JSON.parse(localStorage.getItem(LS_COLS()) || '[]');
    return Array.isArray(a) ? a.filter(x => LIST_COLS.includes(x)) : [];
  }catch(e){ return []; }
}
function writeHiddenCols(list){ try{ localStorage.setItem(LS_COLS(), JSON.stringify(list)); }catch(e){} }
function applyColVis(){
  const t = document.querySelector('#listBody table'); if(!t) return;
  const h = hiddenCols();
  t.querySelectorAll('th[data-l],td[data-l]').forEach(el=>{
    el.style.display = h.includes(el.getAttribute('data-l')) ? 'none' : '';
  });
}
function openColPicker(){
  const h = hiddenCols();
  openModal(`<div class="mhead"><h3>自定义显示列</h3></div>
  <div class="colpick">${LIST_COLS.map((c,i)=>`<label class="ck"><input type="checkbox" ${h.includes(c)?'':'checked'} onchange="toggleCol(${i},this.checked)"><span>${esc(c)}</span></label>`).join('')}</div>
  <p class="hint" style="margin:8px 0 0">取消勾选即隐藏该列，改动立即生效并自动保存；「客户」列始终显示。</p>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="closeModal()">完成</button></div>`);
}
function toggleCol(i,on){
  const c = LIST_COLS[i]; if(!c) return;
  let h = hiddenCols();
  if(on) h = h.filter(x => x !== c);
  else if(!h.includes(c)) h.push(c);
  writeHiddenCols(h);
  applyColVis();
}

/* ===== 团队页（v1.3）：一个页面，按登录的人变 =====
 * boss   看全店（cust.view_all）：顶上每个销售一张卡，点谁看谁
 * sales  销售：只看自己的，没有销售卡片
 * scheme / detail  方案 / 深化：看指派给自己的客户，点开直接落在「设计」
 * finance 财务：点开直接落在「收款」 */
/* 一个人可以有好几个角色（v1.4）：teamMode 只决定默认落点，快捷筛选按全部角色取并集 */
function teamRoles(){
  const me = S.me || {}, rs = me.roles || [me.role];
  const has = (role, label) => rs.includes(role) || rs.some(k => String(S.roles[k] || '').includes(label)) || String(me.position || '').includes(label);
  return { boss: hasPerm('cust.view_all'), sales: has('sales', '销售'), scheme: has('scheme', '方案'), detail: has('detail', '深化'), finance: has('finance', '财务') };
}
function teamMode(){
  const r = teamRoles();
  if(r.boss) return 'boss';
  if(r.sales) return 'sales';
  if(r.scheme) return 'scheme';
  if(r.detail) return 'detail';
  if(r.finance) return 'finance';
  return 'sales';
}
function teamChips(){
  const r = teamRoles();
  if(r.boss) return TEAM_Q.boss;
  const qs = [['', '全部']];
  if(hasPerm('cust.view_lite')) qs.push(['mine', '我的']);
  if(r.sales || (!r.scheme && !r.detail && !r.finance)) qs.push(['od', '逾期'], ['ov', '已超期'], ['today', '今日要跟'], ['quote', '报价未签']);
  if(r.scheme || r.detail) qs.push(['todo', '待我处理'], ['done', '已完成']);
  if(r.finance) qs.push(['due', '未收齐'], ['paid', '已收齐']);
  return qs;
}
const TEAM_Q = {
  boss: [['', '全部'], ['od', '逾期'], ['ov', '已超期'], ['today', '今日要跟'], ['quote', '报价未签'], ['pool', '客户池']],
  sales: [['', '全部'], ['od', '逾期'], ['ov', '已超期'], ['today', '今日要跟'], ['quote', '报价未签']],
  scheme: [['', '全部'], ['todo', '待我处理'], ['done', '已完成']],
  detail: [['', '全部'], ['todo', '待我处理'], ['done', '已完成']],
  finance: [['', '全部'], ['due', '未收齐'], ['paid', '已收齐']] };
const TEAM_SUB = { scheme: '指派给你做方案的客户，做完点「方案已完成」', detail: '指派给你做深化的客户，做完点「深化已完成」', finance: '点开客户直接进「收款」' };
const TEAM_TAB = { scheme: 'overview', detail: 'overview', finance: 'pay' };
function teamOd(c){ return !!c.next_follow_at && dt(c.next_follow_at) < new Date().toISOString().slice(0,10) && !noFollowStage(c.stage); }
function teamHit(c, q){
  if(!q) return true;
  const today = new Date().toISOString().slice(0,10), deal = Number(c.deal_amount) || 0, paid = Number(c.paid_amount) || 0;
  // 销售那几个筛选只算自己名下的：兼任多个角色的人列表里还有指派给他做方案/深化的客户，跟进是原销售的事
  const mine = hasPerm('cust.view_all') || Number(c.owner_id) === Number(S.me && S.me.id);
  if(q === 'od') return mine && teamOd(c);
  if(q === 'today') return mine && !!c.next_follow_at && dt(c.next_follow_at) === today && !noFollowStage(c.stage);
  if(q === 'quote') return mine && c.stage === '报价' && c.pool !== '无效';
  if(q === 'ov') return !!c.overdue;
  if(q === 'mine') return !c.lite;
  if(q === 'pool') return c.pool === '蓄水池' || c.pool === '储备池';
  if(q === 'todo' || q === 'done') return (S.cache.teamTask || {})[c.id] === q;
  if(q === 'due') return deal > 0 && paid < deal;
  if(q === 'paid') return deal > 0 && paid >= deal;
  return true;
}
function teamRing(rate, color, size){ const r = size / 2 - 5, len = 2 * Math.PI * r;
  return `<span class="tm-ring" style="width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="#eef0f3" stroke-width="5"></circle>${rate > 0 ? `<circle class="fn1-v" cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${(len * Math.min(100, rate) / 100).toFixed(2)} ${len.toFixed(2)}" transform="rotate(-90 ${size/2} ${size/2})"></circle>` : ''}</svg><em>${rate}%</em></span>`; }
/* v2.20.2 顶部统一人头卡片：第 1 张「全部」，接着销售卡片，再接着设计师卡片（有 design.board 权限才出设计师）。
   销售卡片：负责客户数、逾期数、成交额（cust.see_amount）；设计师卡片：在手单数、超期数（来自 /design/board）、均停天数。 */
function teamRoleTags(u){
  if(!u) return [];
  const rs = (u.roles && u.roles.length) ? u.roles : [u.role];
  const kw = (k, w) => rs.includes(k) || [u.role, u.position, S.roles[u.role] || '', ...rs.map(x => S.roles[x] || '')].some(t => String(t || '').includes(w));
  const t = [];
  if(kw('sales', '销售')) t.push(['sales', '销售']);
  if(kw('scheme', '方案')) t.push(['scheme', '方案']);
  if(kw('detail', '深化')) t.push(['detail', '深化']);
  return t;
}
function teamRoleTagHtml(tags){
  return (tags || []).map(([k, t]) => `<em class="tm-role rt-${k}">${esc(t)}</em>`).join('');
}
function teamDsgAvgDwell(id){
  const ord = (S.cache.teamDsg && S.cache.teamDsg.orders) || [];
  const mine = ord.filter(o => String(o.designer_id) === String(id));
  if(!mine.length) return null;
  return Math.round(mine.reduce((a, o) => a + (Number(o.dwell_days) || 0), 0) / mine.length * 10) / 10;
}
/* 统一名单筛选：老板视图里按 负责人（销售卡片）/ 角色（全部 / 销售 / 设计师）/ 设计师筛选；其余角色不改旧逻辑 */
function teamInView(c, f, mode){
  if(mode !== 'boss') return true;
  const own = String(f.owner || '');
  if(own) return String(c.owner_id) === own;
  const canDsg = hasPerm('design.board');
  const role = canDsg ? String(f.role || '') : '';
  if(role === 'design'){
    const dsg = String(f.dsg || '');
    if(dsg) return String(c.scheme_user_id) === dsg || String(c.detail_user_id) === dsg;
    const ids = (typeof teamDsgIds === 'function') ? teamDsgIds() : new Set();
    return (c.scheme_user_id && ids.has(String(c.scheme_user_id))) || (c.detail_user_id && ids.has(String(c.detail_user_id)));
  }
  if(role === 'sales'){
    const sids = new Set((S.cache.assignees || []).filter(isSalesUser).map(u => String(u.id)));
    return sids.has(String(c.owner_id));
  }
  return true;
}
/* 筛选条里的轻量角色小胶囊：全部 | 销售 | 设计师（仅管理员 / 老板且有 design.board 权限时显示） */
function teamRoleSeg(){
  if(teamMode() !== 'boss' || !hasPerm('design.board')) return '';
  const f = S.cache.listFilter || {};
  const r = f.owner ? 'sales' : String(f.role || '');
  const b = (k, t) => `<button type="button" class="${r === k ? 'pri' : ''}" onclick="teamRole('${k}')">${t}</button>`;
  return `<div class="seg tm-roleseg" role="group" aria-label="按角色筛选">${b('', '全部')}${b('sales', '销售')}${b('design', '设计师')}</div>`;
}
function teamPeopleHtml(all, cur){
  const f = S.cache.listFilter || {}, canDsg = hasPerm('design.board');
  const valid = all.filter(c => c.pool !== '无效');
  const stat = rows => { const n = rows.length, win = rows.filter(c => noFollowStage(c.stage)).length; return { n, od: rows.filter(teamOd).length, win, deal: rows.reduce((a, c) => a + (Number(c.deal_amount) || 0), 0), rate: n ? Math.round(win / n * 100) : 0 }; };
  const own = String(cur || '');
  const role = own ? 'sales' : (canDsg ? String(f.role || '') : '');
  const dsgId = role === 'design' ? String(f.dsg || '') : '';
  const seeAmt = hasPerm('cust.see_amount');
  const sales = (S.cache.assignees || []).filter(u => isSalesUser(u) || String(u.id) === own);
  const slist = sales.map(u => ({ u, s: stat(valid.filter(c => String(c.owner_id) === String(u.id))) })).sort((a, b) => b.s.n - a.s.n);
  const cards = [];
  { const s = stat(valid), on = !role && !own;
    cards.push(`<button class="tm-pc${on ? ' on' : ''}" onclick="teamOwner('')" title="看全部客户">${teamRing(s.rate, '#6b7280', 44)}<span class="tm-pt"><b>全部</b><span>${s.n} 户 · 逾期 <i class="${s.od ? 'bad' : ''}">${s.od}</i></span>${seeAmt ? `<span>成交额 <i>¥${money(s.deal)}</i></span>` : `<span>成交 <i>${s.win}</i> 户</span>`}</span></button>`); }
  slist.forEach(({ u, s }, i) => {
    const on = role === 'sales' && own === String(u.id);
    cards.push(`<button class="tm-pc${on ? ' on' : ''}" onclick="teamOwner('${u.id}')" title="只看 ${esc(u.name)} 名下的客户">${teamRing(s.rate, PIE_COLORS[(i + 1) % PIE_COLORS.length], 44)}<span class="tm-pt"><b>${esc(u.name)}${teamRoleTagHtml(teamRoleTags(u))}</b><span>${s.n} 户 · 逾期 <i class="${s.od ? 'bad' : ''}">${s.od}</i></span>${seeAmt ? `<span>成交额 <i>¥${money(s.deal)}</i></span>` : `<span>成交 <i>${s.win}</i> 户</span>`}</span></button>`);
  });
  if(canDsg){
    const b = S.cache.teamDsg || {};
    const dlist = (b.designers || []).slice().sort((a, b2) => (Number(b2.open_n) || 0) - (Number(a.open_n) || 0) || (Number(a.id) || 0) - (Number(b2.id) || 0));
    dlist.forEach(d => {
      const open = Number(d.open_n) || 0, od = Number(d.overdue_n) || 0;
      const rate = open ? Math.round((open - od) / open * 100) : 0;
      const on = role === 'design' && dsgId === String(d.id);
      const u = (S.cache.assignees || []).find(x => String(x.id) === String(d.id));
      let tags = teamRoleTags(u);
      if(!tags.length){ const t = []; if(Number(d.scheme_n)) t.push(['scheme', '方案']); if(Number(d.detail_n)) t.push(['detail', '深化']); tags = t.length ? t : [['scheme', '设计师']]; }
      const avg = teamDsgAvgDwell(d.id);
      cards.push(`<button class="tm-pc tm-pc-dsg${on ? ' on' : ''}" onclick="teamDesigner('${d.id}')" title="只看指派给 ${esc(d.name)} 做方案 / 深化的客户（在手 ${open} 单，超期 ${od} 单，正常率 ${rate}%）">${teamRing(rate, !open ? '#6b7280' : (od ? '#dc3227' : '#0c9d3f'), 44)}<span class="tm-pt"><b>${esc(d.name)}${teamRoleTagHtml(tags)}</b><span>在手 <i>${open}</i> 单 · 超期 <i class="${od ? 'bad' : ''}">${od}</i></span><span>${avg == null ? '暂无在手' : '均停 <i>' + avg + '</i> 天'}</span></span></button>`);
    });
  }
  return `<div class="tm-people">${cards.join('')}</div>`;
}
function teamOwner(id){ const f = S.cache.listFilter || (S.cache.listFilter = {});
  if(id){ f.owner = String(id); f.role = 'sales'; delete f.dsg; } else { delete f.owner; delete f.role; delete f.dsg; }
  S.cache.listFilterName = '';
  if(S.tab === 'board') viewBoard($('#view')); else teamRender(); }
function teamDesigner(id){ const f = S.cache.listFilter || (S.cache.listFilter = {});
  f.role = 'design'; if(id) f.dsg = String(id); else delete f.dsg; delete f.owner; S.cache.listFilterName = '';
  if(S.tab === 'board'){ S.cache.autoDock = false; S.tab = 'list'; buildNav(); render(); window.scrollTo(0, 0); } else teamRender(); }
function teamRole(r){ const f = S.cache.listFilter || (S.cache.listFilter = {});
  delete f.owner; delete f.dsg; if(r === 'sales' || r === 'design') f.role = r; else delete f.role;
  S.cache.listFilterName = '';
  if(S.tab === 'board'){ S.cache.autoDock = false; S.tab = 'list'; buildNav(); render(); window.scrollTo(0, 0); } else teamRender(); }
async function teamPlaceOrder(cid){
  try{
    await api('/customers/' + cid + '/place-order', { method: 'POST', body: JSON.stringify({}) });
    if(window.toast) toast('已标记下单', 'ok');
    S.dash = null; S.cache.kbDash = null; S.cache.kbDsg = null; S.cache.listFilterName = '';
    await teamLoad();
  }catch(e){ if(window.toast) toast(e.message, 'bad'); }
}
function teamQuick(q){ S.cache.teamQ = q; teamRender(); }
function teamMoreToggle(){ return;   /* v2.7 「工具」去掉，导出导入只在 设置 → 数据与备份 */ S.cache.fopen = !S.cache.fopen; const m = $('#tmMore'); if(m) m.style.display = S.cache.fopen ? '' : 'none'; const b = $('#tmMoreBtn'); if(b) b.classList.toggle('on', !!S.cache.fopen); }

async function viewList(v){
  const f = S.cache.listFilter || (S.cache.listFilter={});
  // 当前筛选与已套用的常用筛选不一致时（如全局搜索改了条件），下拉不再冒充该筛选
  if(S.cache.listFilterName){
    const it = savedFilters().find(x => x.name === S.cache.listFilterName);
    if(!it || JSON.stringify(it.filter||{}) !== JSON.stringify(f)) S.cache.listFilterName = '';
  }
  const mode = teamMode();
  const nx = ['q','stage','pool','sort','grade','channel','product','from','to','scheme','detail'].filter(k=>f[k]).length;
  const sel = (k, all, opts, extra) => `<select class="tm-sel${f[k]?' on':''}" ${extra||''} onchange="setF('${k}',this.value);this.classList.toggle('on',!!this.value)"><option value="">${all}</option>${opts.map(o=>{ const [val,txt] = Array.isArray(o) ? o : [o,o]; return `<option value="${esc(val)}" ${String(f[k]||'')===String(val)?'selected':''}>${esc(txt)}</option>`; }).join('')}</select>`;
  v.innerHTML = phead('团队', null, viewSwitch('list')) + `<div id="tmPeople"></div>
  <div class="card tm-card"><div class="tm-bar"><div id="tmRole" class="tm-rolewrap"></div><div id="tmChips" class="tm-chips"></div><span id="tmSum" class="tm-sum"></span></div>
    <div class="tm-fl">
      <label class="tm-q"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="lfq" placeholder="搜姓名 / 电话 / 地址" value="${esc(f.q||'')}" oninput="setF('q',this.value)"></label>
      ${sel('stage','全部阶段',[...new Set([...(S.stages||[]), ...(f.stage && !(S.stages||[]).includes(f.stage) ? [f.stage] : [])])].map(x => [x, String(x).includes(',') ? String(x).split(',').join(' + ') : x]))}${sel('channel','全部渠道',S.channels||[])}${((S.products||[]).length || f.product) ? sel('product','全部产品',[...new Set([...(S.products||[]), ...(f.product && f.product !== PROD_NONE ? [f.product] : []), PROD_NONE])].map(x => x === PROD_NONE ? [x, '未填产品'] : x)) : ''}${sel('grade','全部意向',[['A','A 意向'],['B','B 意向'],['C','C 意向']])}${sel('pool','全部状态',(S.pools||[]).map(x=>[x,poolName(x)]))}
      <select id="lfScheme" class="tm-sel${f.scheme?' on':''}" onchange="setF('scheme',this.value);this.classList.toggle('on',!!this.value)"><option value="">全部方案</option></select>
      <select id="lfDetail" class="tm-sel${f.detail?' on':''}" onchange="setF('detail',this.value);this.classList.toggle('on',!!this.value)"><option value="">全部深化</option></select>
      ${sel('sort','按阶段排序',[['updated','最近更新'],['follow','最近跟进'],['follow_asc','最久没跟进'],['grade','意向 A→C'],['quote','报价从高到低'],['deal','成交额从高到低'],['created','录入时间最新'],['name','姓名排序']])}
      ${(f.from || f.to) ? `<button class="tm-clr tm-rg" title="只看这段时间录入的客户，点一下取消" onclick="teamRangeClr()">录入 ${esc(String(f.from || '…').slice(5))} ~ ${esc(String(f.to || '…').slice(5))} ✕</button>` : ''}
      <button id="tmClr" class="tm-clr" style="display:${nx?'':'none'}" onclick="resetFilter()">清空</button>
      <button id="tmMoreBtn" hidden style="display:none" class="tm-clr tm-tool" onclick="teamMoreToggle()">工具</button>
    </div>
    <div id="tmMore" class="tm-more" hidden style="display:none!important">
      <div class="lf-tools tm-tools">
        <select id="lfSaved" class="lf-sel" title="常用筛选" onchange="applySavedFilter(this.value)">${savedFilterOptions(S.cache.listFilterName || '')}</select>
        ${savedFilters().some(x=>x.name===S.cache.listFilterName)?`<button class="sm ghost" id="lfDelBtn" title="删除选中的常用筛选" onclick="delSavedFilter()">✕</button>`:''}
        <button class="sm" onclick="openSaveFilter()">保存筛选</button>
        <span class="lf-sp"></span>
        <button class="sm ghost tm-dk" onclick="openColPicker()">显示列</button>
        <button class="sm ghost" onclick="exportCsv()">导出 CSV</button>
        ${hasPerm('cust.create')?`<button class="sm ghost" onclick="askImport()">批量导入</button>`:''}
      </div></div>
    <div id="listBody">${loadingBox()}</div></div>`;
  await teamLoad();
  // 电脑宽屏从菜单进入「团队」：默认把第一位客户放进右侧详情栏；关掉后不再自动打开
  if(S.cache.autoDock){ S.cache.autoDock = false; const rows = LAST_ROWS || []; if(custDockOn() && rows.length && !$('#mask').classList.contains('on')) openCust(rows[0].id); }
}
/* 取数：筛选条件变了只重取数据、重画名单，不重画整页（搜索框不丢焦点） */
async function teamLoad(){
  const f = S.cache.listFilter || {}, mode = teamMode(), seq = S.cache.teamSeq = (S.cache.teamSeq || 0) + 1;
  const canDsg = mode === 'boss' && hasPerm('design.board') && typeof teamDsgFetch === 'function';
  if(!canDsg && (f.role || f.dsg)){ delete f.role; delete f.dsg; }   // 没有设计师看板权限：不带角色 / 设计师筛选
  const qs = new URLSearchParams(Object.entries(f).filter(([k,x]) => x && !['owner','role','dsg'].includes(k))).toString();   // 看谁（销售 / 设计师 / 角色）在前端切，不重新取数
  let r, as;
  try{ [r, as] = await Promise.all([api('/customers?' + qs), S.cache.assignees ? { rows: S.cache.assignees } : api('/assignees').catch(() => ({ rows: [] })), canDsg ? teamDsgFetch() : Promise.resolve(null)]); }
  catch(e){ const b = $('#listBody'); if(b) b.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if(seq !== S.cache.teamSeq || !$('#listBody')) return;
  S.cache.assignees = as.rows || []; S.cache.teamRows = r.rows || [];
  // v2.8 「待我处理 / 已完成」只看指派和完成时间：指派给我、还没点完成 = 待我处理
  { const m = {}; S.cache.teamRows.forEach(c => { const ks = dzMine(c); if(!ks.length) return; m[c.id] = ks.some(k => !c[k + '_done_at']) ? 'todo' : 'done'; }); S.cache.teamTask = m; }
  // 「更多」里的方案 / 深化下拉：只列对应岗位的人；已选中的人即使岗位变了也保留一项
  const fill = (id, key, label, role) => { const el = $('#' + id); if(!el) return; const cur = String(f[key] || '');
    const hit = u => (u.roles || []).includes(role) || [u.position || '', S.roles[u.role] || '', ...(u.roles || []).map(k => S.roles[k] || '')].some(t => String(t).includes(label));
    el.innerHTML = `<option value="">全部${label}</option>` + S.cache.assignees.filter(u => hit(u) || String(u.id) === cur).map(u => `<option value="${u.id}" ${cur === String(u.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join(''); };
  fill('lfScheme', 'scheme', '方案', 'scheme'); fill('lfDetail', 'detail', '深化', 'detail');
  teamRender();
}
function teamRender(){
  const body = $('#listBody'); if(!body) return;
  const all = S.cache.teamRows || [], mode = teamMode(), f = S.cache.listFilter || {};
  const canDsg = mode === 'boss' && hasPerm('design.board');
  const own = mode === 'boss' ? String(f.owner || '') : '';
  const role = canDsg ? (own ? 'sales' : String(f.role || '')) : '';
  const dsgId = canDsg && role === 'design' ? String(f.dsg || '') : '';
  const qs = teamChips(); let q = S.cache.teamQ || ''; if(!qs.some(x => x[0] === q)) q = S.cache.teamQ = '';
  const pe = $('#tmPeople'); if(pe) pe.innerHTML = mode === 'boss' ? teamPeopleHtml(all, own) : '';
  const tr = $('#tmRole'); if(tr) tr.innerHTML = teamRoleSeg();
  const mine = all.filter(c => (f.pool || c.pool !== '无效') && teamInView(c, f, mode));   // 默认不列「无效」客户，要看到「更多 → 全部状态」里选
  const rows = mine.filter(c => teamHit(c, q)); LAST_ROWS = rows;
  $('#tmChips').innerHTML = qs.map(([k, t]) => { const n = mine.filter(c => teamHit(c, k)).length; return `<button class="tm-chip${k === q ? ' on' : ''}${(k === 'od' || k === 'todo' || k === 'due') && n ? ' bad' : ''}" onclick="teamQuick('${k}')">${t} <i>${n}</i></button>`; }).join('');
  const sum = k => rows.reduce((a, c) => a + (Number(c[k]) || 0), 0);
  const clr = $('#tmClr'); if(clr) clr.style.display = ['q','stage','pool','sort','grade','channel','product','from','to','scheme','detail'].some(k => f[k]) ? '' : 'none';
  $('#tmSum').innerHTML = `<b>${rows.length}</b> 个客户${hasPerm('cust.see_amount') ? ` · 报价 <b>¥${money(sum('quote_amount'))}</b> · 已收 <b class="acc">¥${money(sum('paid_amount'))}</b>` : ''}`;
  const TS = { todo: '<span class="tm-ts todo">待我处理</span>', done: '<span class="tm-ts">已完成</span>' };
  const emptyTxt = all.length ? '没有符合条件的客户' : mode === 'scheme' ? '还没有指派给你做方案的客户' : mode === 'detail' ? '还没有指派给你做深化的客户' : '没有符合条件的客户';
  const dv = mode === 'boss' && hasPerm('design.board') && role === 'design';   // 设计师视图：加 已停留 / 节点截止 / 标记已下单
  const bmap = {};
  if(dv) ((S.cache.teamDsg && S.cache.teamDsg.orders) || []).forEach(o => { bmap[String(o.customer_id)] = o; });
  const canPlace = ['cust.edit','cust.edit_other','project.edit','project.create','issue.handle','cust.assign_design'].some(k => hasPerm(k));
  const dInfo = c => {
    const bo = dv ? bmap[String(c.id)] : null;
    const ovd = dv ? (bo ? !!bo.overdue : !!c.overdue) : !!c.overdue;
    const odDays = dv ? (bo ? (Number(bo.overdue_days) || 0) : (Number(c.overdue_days) || 0)) : (Number(c.overdue_days) || 0);
    const dwell = bo ? (Number(bo.dwell_days) || 0) : null;
    const dueRaw = bo ? bo.due_date : c.due_date;
    const due = dueRaw ? String(dueRaw).slice(0, 10) : '';
    return { bo, ovd, odDays, dwell, due };
  };
  const ths = LIST_COLS.reduce((a, c) => { a.push(c); if(c === '阶段' && dv) a.push('已停留', '节点截止'); return a; }, []);
  body.innerHTML = `<table class="mob tm-tb"><thead><tr><th>客户</th>${ths.map(c=>`<th data-l="${c}">${c}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(c=>{ const od = teamOd(c), di = dInfo(c), canPo = dv && canPlace && c.stage === '成交';
    return `<tr onclick="openCust(${c.id})" data-cid="${c.id}" class="${di.ovd ? 'od-red' : ''}" style="--sc:${stageHex(c.stage)};cursor:pointer">
    <td class="t" data-l="客户"><b>${esc(c.name)}</b>${(S.cache.teamTask && TS[S.cache.teamTask[c.id]]) || ''}${dzRowBtns(c)}</td>
    <td class="tm-ad" data-l="地址" title="${c.lite ? '客户信息已隐藏' : esc(custAddr(c))}">${c.lite ? LITE_LOCK : esc(custAddr(c) || '—')}</td>
    <td class="hm tm-ht" data-l="户型">${c.lite ? LITE_LOCK : esc([c.house_type, c.area ? c.area + '㎡' : ''].filter(Boolean).join(' · ') || '—')}</td>
    <td data-l="阶段"><span class="tag ${stageCls(c.stage)}">${esc(c.stage)}</span>${di.ovd?` <span class="od-tag" title="节点截止 ${esc(di.due||'')}">超期 ${di.odDays||''} 天</span>`:''}${canPo?` <button class="sm pri tm-po" onclick="event.stopPropagation();teamPlaceOrder(${c.id})">标记已下单</button>`:''}</td>
    ${dv ? `<td data-l="已停留">${di.dwell == null ? '<span class="hint">—</span>' : di.dwell + ' 天'}</td><td data-l="节点截止">${di.due ? `<span${di.ovd ? ' style="color:var(--bad);font-weight:600"' : ''}>${esc(di.due)}</span>` : '<span class="hint">未设</span>'}</td>` : ''}
    <td class="hm" data-l="渠道">${chanTag(c.channel)}</td>
    <td class="hm" data-l="意向">${c.grade?`<span class="grade ${esc(c.grade)}">${esc(c.grade)}</span>`:'<span class="hint">—</span>'}</td>
    <td class="hm" data-l="方案">${c.scheme_name ? person(c.scheme_name, 22, c.scheme_avatar) : '<span class="hint">—</span>'}</td>
    <td class="hm" data-l="深化">${c.detail_name ? person(c.detail_name, 22, c.detail_avatar) : '<span class="hint">—</span>'}</td>
    <td class="hm" data-l="负责人">${c.owner_name || !inPool(c) ? person(c.owner_name||'未分配', 22, c.owner_avatar) : `<span class="hint" style="white-space:nowrap" title="${esc(poolName(c.pool))}${c.prev_owner_name ? '，原负责人 ' + esc(c.prev_owner_name) : ''}">无</span>`}</td>
    <td class="hm" data-l="报价">${moneyOr(c.quote_amount) ? '¥'+money(c.quote_amount) : '<span class="hint">—</span>'}</td>
    <td class="hm" data-l="跟进期限" ${od?'style="color:var(--bad);font-weight:600"':''}>${c.next_follow_at?(od?'逾期 ':'')+dt(c.next_follow_at):'—'}</td></tr>`;}).join('')}
  </tbody></table>
  <div class="tm-ml">${rows.map(c=>{ const od = teamOd(c), nf = noFollowStage(c.stage), di = dInfo(c), canPo = dv && canPlace && c.stage === '成交';
    return `<button class="tm-mr${di.ovd ? ' od-red' : ''}" data-cid="${c.id}" onclick="openCust(${c.id})"><span class="tm-m1"><b>${esc(c.name)}</b>${(S.cache.teamTask && TS[S.cache.teamTask[c.id]]) || ''}${c.grade?`<span class="grade ${esc(c.grade)}">${esc(c.grade)}</span>`:''}<span class="tag ${stageCls(c.stage)}">${esc(c.stage)}</span>${di.ovd?`<span class="od-tag">超期 ${di.odDays||''} 天</span>`:''}</span>
      ${c.lite ? `<span class="tm-m3">${LITE_LOCK}</span>` : custAddr(c) ? `<span class="tm-m3">${esc(custAddr(c))}</span>` : ''}${dv ? `<span class="tm-m3 tm-mdsg">${di.dwell == null ? '已停留 —' : '已停留 ' + di.dwell + ' 天'} · ${di.due ? '节点截止 ' + esc(di.due) : '节点截止 未设'}</span>` : ''}${dzRowBtns(c) ? `<span class="tm-m4">${dzRowBtns(c)}</span>` : ''}${canPo ? `<span class="tm-m4"><span class="tm-po tm-po-m" role="button" tabindex="0" onclick="event.stopPropagation();teamPlaceOrder(${c.id})">标记已下单</span></span>` : ''}<span class="tm-m2"><span>${[esc(c.owner_name || (inPool(c) ? poolName(c.pool) : '未分配')), c.channel ? `<em class="tm-ch" style="color:${chanHex(c.channel)}">${esc(c.channel)}</em>` : '', moneyOr(c.quote_amount) ? '¥'+money(c.quote_amount) : ''].filter(Boolean).join(' · ')}</span><span class="${od?'od':''}">${c.next_follow_at ? (od?'逾期 ':'') + dt(c.next_follow_at).slice(5) : nf ? '' : '未约下次跟进'}</span></span></button>`;}).join('')}</div>
  ${rows.length?'':emptyBox(emptyTxt)}`;
  applyColVis();
  if(S.cache.cust) custRowMark(S.cache.cust.id);
}
function resetFilter(){ S.cache.listFilter = {}; S.cache.listFilterName = ''; if(S.tab==='list') viewList($('#view')); }

/* 公共池卡片：待办页和看板页共用（看板页只先列 6 个，可展开） */
function poolCardHtml(res, limit){
  S.cache.resRes = res;
  const tbl = (all, lim, empty) => { const rows = (lim && !S.cache.poolAll) ? all.slice(0, lim) : all;
    return all.length ? `<table class="mob"><thead><tr><th>客户</th><th>天数</th><th>原负责人</th><th>报价</th><th>操作</th></tr></thead><tbody>
    ${rows.map(c=>{
      const hot = c.pool === '蓄水池' && (c.idle_days||0) >= (S.cache.resHot||14);
      return `<tr style="--sc:${c.pool === '储备池' ? '#7a2fd6' : '#2f6bff'}"><td class="t" data-l="客户"><b class="pool-name" onclick="openCust(${c.id})" style="cursor:pointer">${esc(c.name)}</b>
        <span class="sub hm">${[esc(c.community||''), esc(c.house_type||''), c.grade?'意向'+esc(c.grade):'', (c.pool === '储备池' ? '放了 ' : '空闲 ')+(c.idle_days||0)+' 天'].filter(Boolean).join(' · ')}</span>
        <span class="sub">${[esc(c.channel||'渠道未填'), esc(c.owner_name||'无负责人'), moneyOr(c.quote_amount)].filter(Boolean).join(' · ')}</span></td>
      <td class="hm" data-l="天数"><b style="${hot?'color:var(--bad)':''}">${c.idle_days||0}</b> 天</td>
      <td class="hm" data-l="原负责人">${esc(c.owner_name||'—')}</td><td class="hm" data-l="报价">${moneyOr(c.quote_amount) ? '¥'+money(c.quote_amount) : '<span class="hint">—</span>'}</td>
      <td class="hm" data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;align-items:center">${poolBtns(c)}</span></td></tr>`;}).join('')}</tbody></table>` : emptyBox(empty); };
  const pub = res.rows || [], rsv = res.reserve || [], ks = poolClaimsHtml();
  const more = (limit && pub.length > limit) ? `<div style="margin-top:10px"><button class="sm ghost" onclick="S.cache.poolAll=!S.cache.poolAll;kbPoolMount()">${S.cache.poolAll ? '收起' : '显示全部 ' + pub.length + ' 个'}</button></div>` : '';
  return `${ks ? `<div class="card pool-claims" style="margin-bottom:12px">${ks}</div>` : ''}
  <div class="card" id="poolCard" style="margin-bottom:12px"><h3>公共池 · ${pub.length}</h3>${tbl(pub, limit, '公共池是空的')}${more}</div>
  <div class="card" id="poolCard2"><h3>蓄水池 · ${rsv.length}</h3>${tbl(rsv, 0, '蓄水池是空的')}</div>`;
}
/* 看板页的「公共池认领」：原在「待办」页，待办隐藏后挂到看板（接口、权限判断都用原来的） */
const kbPoolOn = () => !tabOn('warn') && ['cust.view_all','cust.create','cust.edit','fu.other','cust.assign','cust.pool','cust.phone','cust.claim'].some(k=>hasPerm(k));   // 与原「待办」页的可见条件一致
async function kbPoolMount(){
  const el = document.getElementById('kbPool'); if(!el) return;
  let res; try{ res = await api('/reservoir'); }catch(e){ el.innerHTML = ''; return; }
  if(S.tab!=='home' || !document.getElementById('kbPool')) return;
  S.cache.resRows = res.rows; S.cache.resLoad = res.load || []; S.cache.resHot = res.hotDays || 14;
  el.innerHTML = poolCardHtml(res, 6);
}
function kbPoolFocus(){ const el = document.getElementById('kbPoolMod'); if(el){ el.scrollIntoView({ behavior: 'smooth', block: 'center' }); const c = el.querySelector('.kbp-lg') || el.querySelector('.kbp-col'); if(c) c.focus({ preventScroll: true }); } else if(document.getElementById('ibPool')) ibPool(); }
/* 看板「客户池」独立模块（v2.20.1 图形化）：环形图 + 紧凑图例 + 超期占比条；数字全部来自身上的 /reservoir 与看板 poolDist（不编造） */
function kbPoolPaint(){
  const el = document.getElementById('kbPoolMod'); if(!el) return;
  const r = S.cache.resRes, d = S.cache.kbDash || {}, pdm = d._pdm || {};
  const inv = Number(pdm['无效'] || 0);
  if(!r){ el.innerHTML = `<h3><span>客户池</span></h3>${loadingBox()}`; return; }
  const pub = r.rows || [], rsv = r.reserve || [], ks = r.claims || [], hot = Number(r.hotDays) || 14;
  const pend = p => ks.filter(k => String(k.status) === 'pending' && k.pool === p).length;
  const pubPend = pend('蓄水池'), rsvPend = pend('储备池');
  const pubHot = pub.filter(c => (Number(c.idle_days) || 0) >= hot).length, pubOk = Math.max(0, pub.length - pubHot);
  const maxRsv = rsv.reduce((m, c) => Math.max(m, Number(c.idle_days) || 0), 0);
  const maxPub = pub.reduce((m, c) => Math.max(m, Number(c.idle_days) || 0), 0);
  const total = rsv.length + pub.length + inv;
  const pcl = n => total ? Math.round(n / total * 1000) / 10 : 0;
  const parts = [
    { key: 'rsv', label: '蓄水池', n: rsv.length, color: '#2563EB', tip: '点一下打开蓄水池看客户' },
    { key: 'pubok', label: '公共池·正常', n: pubOk, color: '#0E9F6E', tip: '点一下打开公共池看客户' },
    { key: 'pubod', label: `公共池·超期 >${hot}天`, n: pubHot, color: '#F59E0B', tip: '点一下打开公共池看客户' },
    { key: 'inv', label: '无效客户', n: inv, color: '#9CA3AF', tip: '点一下去团队页看无效客户' }
  ];
  const R = 46, CC = 2 * Math.PI * R;
  let off = 0;
  const ring = `<circle cx="60" cy="60" r="${R}" fill="none" stroke="#EEF0F3" stroke-width="13"></circle>`;
  const segs = total ? parts.filter(x => x.n > 0).map(x => {
    const len = x.n / total * CC, draw = Math.max(0.6, len - (len > 8 ? 2 : 0));
    const s = `<circle class="kbp-seg" cx="60" cy="60" r="${R}" fill="none" stroke="${x.color}" stroke-width="13" stroke-dasharray="${draw.toFixed(2)} ${(CC - draw).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 60 60)" data-tip="${esc(x.label)}|${x.n} 户 · 占 ${pcl(x.n)}%|${esc(x.tip)}"></circle>`;
    off += len; return s;
  }).join('') : '';
  const donut = `<div class="kbp-donut" role="img" aria-label="客户池环形图，共 ${total} 户"><svg viewBox="0 0 120 120" aria-hidden="true">${ring}${segs}</svg>
    <div class="kbp-mid"><b class="cu">${total}<i>户</i></b><span>${total ? '池内客户' : '池内暂无客户'}</span></div></div>`;
  const leg = parts.map(x => {
    const act = x.key === 'rsv' ? `poolOpen('rsv')` : x.key === 'inv' ? `poolGoList('无效')` : `poolOpen('pub')`;
    return `<button type="button" class="kbp-lg${x.n ? '' : ' off'}" style="--c:${x.color}" onclick="${act}" data-tip="${esc(x.label)}|${x.n} 户 · 占 ${pcl(x.n)}%|${esc(x.tip)}"><i></i><span class="kbp-ln">${esc(x.label)}</span><b class="cu">${x.n}</b><em>${pcl(x.n)}%</em></button>`;
  }).join('');
  const odPct = pub.length ? Math.round(pubHot / pub.length * 100) : 0;
  const maxIdle = Math.max(maxPub, maxRsv);
  const pendN = rsvPend + pubPend;
  el.innerHTML = `<h3><span>客户池</span><span class="kbp-inv">无效客户 <b>${inv}</b> 户 · <a href="javascript:void 0" onclick="poolGoList('无效')">查看 →</a></span></h3>
    <div class="kbp-viz">${donut}
      <div class="kbp-side">
        <div class="kbp-leg">${leg}</div>
        <div class="kbp-foot">
          <span class="kbp-hw${odPct >= 50 ? ' bad' : ''}" data-tip="公共池超期占比|超期 ${pubHot} / 公共池 ${pub.length} 户（>${hot} 天）|超过 ${hot} 天没人认领就是超期"><span class="kbp-ln">超期占比</span><span class="kbp-hw-b"><i style="width:${odPct}%"></i></span><b>${odPct}%</b></span>
          <span class="kbp-idle">最久空闲 <b>${maxIdle}</b> 天</span>
          ${pendN ? `<span class="kbp-idle">待认领 <b>${pendN}</b> 户</span>` : ''}
        </div>
      </div>
    </div>`;
  kfCount(el);
}
function poolGoList(pool){ S.cache.listFilter = { pool }; S.cache.listFilterName = ''; if($('#mask').classList.contains('on')) closeModal(); if(window.kfTipHide) kfTipHide(); go('list'); }
/* 认领 / 分配 / 回正常 / 判无效之后刷新：在待办页刷待办页，在看板页刷整个看板（数字跟着变） */
/* v2.9 客户池弹层开着的时候不关它：重新取一次池子，原地重画（页签、搜索、排序都留着），关掉弹层时再刷新背后的看板 */
async function poolRefresh(){
  S.dash = null;
  const back = S.cache.plBack || !!document.getElementById('plBody'); S.cache.plBack = 0;
  if(back && S.tab === 'home' && S.cache.pl){
    try{ plSetRes(await api('/reservoir')); }catch(e){}
    S.cache.pl.det = {}; S.cache.plDirty = 1;
    if(document.getElementById('plBody')){ plPaint(); const st = S.cache.pl, m = st.open && /^c(\d+)$/.exec(st.open); if(m && plFind(m[1])) plDetLoad(Number(m[1])); else st.open = null; } else poolOpen();
    ibPoolPaint(); kbWatchPaint();
    return;
  }
  if(S.tab==='warn') viewWarn($('#view')); else if(S.tab==='pool') viewPool($('#view')); else if(S.tab==='home'){ const y = window.scrollY; viewHome($('#view')).then(()=>window.scrollTo(0, y)); }
}
/* 从客户池弹层里点「分配给… / 回正常 / 判无效」会换成小弹窗：取消时回到客户池 */
function plBackMark(){ S.cache.plBack = document.getElementById('plBody') ? 1 : 0; }
function plCancel(){ if(S.cache.plBack){ S.cache.plBack = 0; poolOpen(); } else closeModal(); }

async function viewWarn(v){
  v.innerHTML=loadingBox();
  let res;
  try{ res = await api('/reservoir'); }
  catch(e){ v.innerHTML=`<div class="err">加载失败：${esc(e.message)}</div>`; return; }
  S.cache.resRows = res.rows; S.cache.resRes = res;
  S.cache.resLoad = res.load || [];
  S.cache.resHot = res.hotDays || 14;
  const wd = res.warnDays || 6;
  const due = res.due || [];
  const h = phead('公共池 / 蓄水池', null,
    (hasPerm('cust.pool')||hasPerm('cust.assign'))?`<button class="sm" onclick="runPools()">立即跑一次流转规则</button>`:'') + `
  <div class="card"><h3>快进公共池 · ${due.length}</h3>
    ${due.length?`<table class="mob"><thead><tr><th>客户</th><th>负责人</th><th>已空闲</th><th>操作</th></tr></thead><tbody>
    ${due.map(c=>`<tr style="--sc:#d97706"><td class="t" data-l="客户"><b>${esc(c.name)}</b>
        <span class="sub">${[esc(c.community||''), esc(c.stage||''), esc(c.owner_name||'未分配')].filter(Boolean).join(' · ')}</span></td>
      <td class="hm" data-l="负责人">${person(c.owner_name||'未分配', 22, c.owner_avatar)}</td>
      <td class="hm" data-l="已空闲"><b style="${c.idle_days>=wd-1?'color:var(--bad)':''}">${c.idle_days||0}</b> 天 / ${wd} 天</td>
      <td class="hm" data-l="操作"><button class="sm pri" onclick="openCust(${c.id})">去跟进</button></td></tr>`).join('')}</tbody></table>`
    :emptyBox('没有快到期要进公共池的客户')}
  </div>
  ${poolCardHtml(res)}`;
  v.innerHTML = h;
  if (typeof renderTasksSection === 'function') { const taskBox = document.createElement('div'); v.appendChild(taskBox); renderTasksSection(taskBox); }
}

/* 动态饼图（2026-12-19）：多段环形，进场逐段画出；鼠标移上 / 手机点一下，圆心显示该项占比。items=[{name,n,color}] */
const PIE_COLORS = ['#2f6bff','#12b76a','#f79009','#7a5af8','#06aed4','#ee46bc','#f04438','#667085','#84cc16','#0e9384'];
function pieCard(title, hint, items, unit, totalLabel, keepOrder, totalTxt){
  let list = (items||[]).filter(x => (x.n||0) > 0); if(!keepOrder) list.sort((a,b) => b.n - a.n);
  if(list.length > 8){ const rest = list.slice(7); list = list.slice(0,7).concat([{name:'其他', n: rest.reduce((t,x)=>t+x.n,0), color:'#98a2b3'}]); }
  const total = list.reduce((t,x) => t + x.n, 0);
  const head = `<h3>${esc(title)} <span class="hint" style="font-weight:400">${esc(hint||'')}</span></h3>`;
  if(!total) return `<div class="card" style="margin:0">${head}${emptyBox('所选区间内还没有数据')}</div>`;
  const R = 44, CC = 2*Math.PI*R, gap = list.length > 1 ? 1.6 : 0;
  let off = 0;
  const segs = list.map((x,i) => { const full = CC*x.n/total, len = Math.max(0.8, full-gap); const col = x.color || PIE_COLORS[i % PIE_COLORS.length]; x._c = col; x._p = Math.round(x.n/total*1000)/10;
    const h = `<circle class="pseg" data-i="${i}" cx="60" cy="60" r="${R}" stroke="${col}" stroke-dasharray="${len.toFixed(2)} ${(CC-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" style="animation-delay:${(i*0.07).toFixed(2)}s" onmouseenter="pieHi(this)" onmouseleave="pieHi(this,1)" onclick="pieHi(this,2)"></circle>`;
    off += full; return h; }).join('');
  return `<div class="card" style="margin:0">${head}<div class="pie" data-total="${esc(totalTxt != null ? totalTxt : total)}" data-tl="${esc(totalLabel||'合计')}" data-unit="${esc(unit||'')}">
    <div class="pw"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="${R}" fill="none" stroke="#eef1f6" stroke-width="18"></circle>${segs}</svg>
      <div class="pc"><b${totalTxt != null && String(totalTxt).length > 6 ? ' style="font-size:15px;letter-spacing:-.4px"' : ''}>${esc(totalTxt != null ? totalTxt : total)}</b><span>${esc(totalLabel||'合计')}</span></div></div>
    <div class="pl">${list.map((x,i)=>`<div class="pr" data-i="${i}" data-n="${x.n}" data-p="${x._p}" data-name="${esc(x.name)}" data-c="${x._c}" onmouseenter="pieHi(this)" onmouseleave="pieHi(this,1)" onclick="pieHi(this,2)"><i style="background:${x._c}"></i><span class="pn">${esc(x.name)}</span><span class="pv">${x.txt != null ? esc(x.txt) : x.n + esc(unit||'')}</span><b>${x._p}%</b></div>`).join('')}</div>
  </div></div>`;
}
function pieHi(el, mode){
  const pie = el.closest('.pie'); if(!pie) return;
  const i = el.dataset.i, b = pie.querySelector('.pc b'), sp = pie.querySelector('.pc span');
  const clear = () => { pie.classList.remove('hi'); pie.querySelectorAll('.on').forEach(x => x.classList.remove('on')); b.textContent = pie.dataset.total; b.style.color = ''; sp.textContent = pie.dataset.tl; delete pie.dataset.pin; };
  if(mode === 1){ if(pie.dataset.pin == null) clear(); return; }
  if(mode === 2 && pie.dataset.pin === i){ clear(); return; }
  clear(); if(mode === 2) pie.dataset.pin = i;
  const row = pie.querySelector(`.pr[data-i="${i}"]`), seg = pie.querySelector(`.pseg[data-i="${i}"]`);
  pie.classList.add('hi'); if(row) row.classList.add('on'); if(seg) seg.classList.add('on');
  if(row){ b.textContent = row.dataset.p + '%'; b.style.color = row.dataset.c; sp.textContent = row.dataset.name; }
}

function donutPool(items, total){
  const R1 = 46, C1 = 2*Math.PI*R1;
  return `<div class="donuts">${items.map(([n,col,label,sub])=>{
    const p = total? Math.max(0, Math.min(100, Math.round(n/total*1000)/10)) : 0;
    const len = Math.round(C1*p/100*100)/100;
    return `<div class="donut"><div class="dwrap"><svg viewBox="0 0 112 112" aria-hidden="true">
      <circle class="dtrack" cx="56" cy="56" r="${R1}"></circle>
      ${len>0?`<circle class="dval" cx="56" cy="56" r="${R1}" stroke="${col}" stroke-dasharray="${len} ${Math.round((C1-len)*100)/100}"></circle>`:''}
    </svg><div class="dc"><b style="color:${col}">${n}</b><span>${p}%</span></div></div>
    <div class="ds"><b style="color:var(--fg)">${label}</b> · ${sub}</div></div>`;}).join('')}</div>`;
}

async function viewStats(v, embedded){
  const f = S.cache.statFilter || (S.cache.statFilter={range:'this_month'});
  const qs = new URLSearchParams(Object.entries(f).filter(([,x])=>x)).toString();
  const PRESETS = [['7d','近7天'],['30d','近30天'],['90d','近90天'],['this_month','本月'],['last_month','上月'],['this_quarter','本季度'],['this_year','今年'],['','全部']];
  const custom = !!(f.from || f.to);                 // 手填了起止日期 = 自定义区间，预设按钮一律不高亮
  const activeKey = custom ? '__custom' : (f.range || '');
  v.innerHTML=(embedded ? `<div class="kbsec"><h2>经营统计</h2></div>` : phead('统计')) + `<div class="card" style="padding-bottom:14px">
    <div class="seg">${PRESETS.map(([k,t])=>`<button class="${activeKey===k?'pri':''}" onclick="setRange('${k}')">${t}</button>`).join('')}</div>
    <div class="rangebar${custom?' on':''}"><span class="rb-k">自定义</span> <input type="date" value="${f.from||''}" onchange="setSF('from',this.value)"> 至
      <input type="date" value="${f.to||''}" onchange="setSF('to',this.value)"></div>
  </div><div id="statBody">${loadingBox()}</div>`;
  let s;
  try{ s = await api('/stats?'+qs); }catch(e){ $('#statBody').innerHTML=`<div class="err">加载失败：${esc(e.message)}</div>`; return; }

  const c = s.conv || {n:0,touch:0,quote:0,dep:0,win:0,touchRate:0,quoteRate:0,depRate:0,winRate:0,winRateValid:0,valid:0};
  const up = (cur,prev)=>{ if(prev===undefined||prev===null||!prev) return ''; const d=Math.round((cur-prev)/prev*1000)/10;
    return `<span class="delta ${d>=0?'up':'down'}">${d>=0?'▲':'▼'} ${Math.abs(d)}%</span>`; };
  const pctTxt = (a,b)=> b? `${Math.round(a/b*1000)/10}%` : '—';

  /* 环形比例：SVG 描边环形，百分比写在圆心 */
  const R1 = 46, C1 = 2*Math.PI*R1;
  const ring = (pct, color, big, sub) => {
    const p = Math.max(0, Math.min(100, Number(pct)||0));
    const len = Math.round(C1 * p / 100 * 100)/100;
    return `<div class="dwrap"><svg viewBox="0 0 112 112" aria-hidden="true">
      <circle class="dtrack" cx="56" cy="56" r="${R1}"></circle>
      <circle class="dval" cx="56" cy="56" r="${R1}" stroke="${color}" stroke-dasharray="${len} ${Math.round((C1-len)*100)/100}"></circle>
    </svg><div class="dc"><b style="color:${color}">${big}</b><span>${sub}</span></div></div>`;
  };
  const donut = (pct, color, label, sub, big) => `<div class="donut">${ring(pct, color, big, label)}<div class="ds">${sub}</div></div>`;

  /* 阶段漏斗（人工 + 比例）*/
  const maxN = Math.max(1, ...s.funnel.map(x=>x.n));
  const funnelRow = (label, n, prevN, color, mx = maxN) => `<div class="frow"><span class="fl"><i style="background:${color}"></i>${label}</span>
      <div class="fbar"><div style="width:${Math.round(n/mx*100)}%;background:${color}"></div></div>
      <span class="fn">${n}</span></div>
      ${prevN?`<div class="hint" style="margin:-4px 0 6px 94px;font-size:11.5px">本步转化 <b style="color:${color}">${pctTxt(n,prevN)}</b></div>`:''}`;
  /* 九段漏斗按负责人筛选：只在前端切数据，不重复请求 */
  const fnStages = (s.stages||[]).filter(x=>!FUNNEL_HIDE_STAGES.includes(x)), fnByOwner = s.funnelByOwner || [];
  // v2.18：旧统计页的漏斗容器改名 fnBodyOld，不再和新驾驶舱的 #fnBody 撞 id
  S.renderFunnel = (val) => {
    const box = $('#fnBodyOld'); if(!box) return;
    let f = s.funnel;
    if(val){ const o = fnByOwner.find(x=>(x.owner_id==null?'null':String(x.owner_id))===String(val)); if(o) f = o.funnel; }
    const mx = Math.max(1, ...f.map(x=>x.n));
    box.innerHTML = fnStages.map((st,i)=>{ const n=(f.find(x=>x.stage===st)||{}).n||0; const pv=i?((f.find(x=>x.stage===fnStages[i-1])||{}).n||0):0; return funnelRow(st, n, pv, stageHex(st), mx); }).join('');
  };
  window.renderFunnel = S.renderFunnel;

  const people = (s.people||[]).slice().sort((a,b)=> (b.win-a.win) || (b.n-a.n));
  const maxDeal = Math.max(1, ...people.map(p=>p.deal||0));
  const hasDeal = people.some(p => (p.deal||0) > 0);   // 全部成交金额为零时不渲染排名（避免出现 ¥0 的虚假排行）

  /* 设计 / 交付 / 售后分析：横向条 + 一行汇总（数据来自 /stats 的 design / delivery / issues） */
  const D = s.design || {}, DL = s.delivery || {}, IS = s.issues || {};
  const ST = { todo:'待接单', accepted:'已接单', in_progress:'进行中', revision:'修改中', confirm_pending:'待确认', confirmed:'已确认', done:'已完成', open:'处理中', pending:'待派单', review:'待复核', closed:'已关闭' };
  const bars = (rows, color, nameOf) => { const mx = Math.max(1, ...(rows||[]).map(r => r.n)); return (rows||[]).length ? rows.map(r => `<div class="frow"><span class="fl"><i style="background:${color}"></i>${esc(nameOf(r))}</span>
      <div class="fbar"><div style="width:${Math.round((r.n||0)/mx*100)}%;background:${color}"></div></div><span class="fn">${r.n||0}</span></div>`).join('') : '<p class="hint">区间内暂无数据</p>'; };
  const sumN = a => (a||[]).reduce((x, r) => x + (r.n||0), 0);
  const designHtml = bars(D.by_status, C.violet, r => ST[r.status]||r.status)
    + `<p class="hint" style="margin:10px 0 0">超期任务 <b style="color:${D.overdue?C.bad:'var(--mut)'}">${D.overdue||0}</b> · 平均出图周期 ${D.avg_days==null?'—':D.avg_days+' 天'} · 区间内完成量房 ${D.visits_done||0} 次</p>`;
  const deliveryHtml = bars(DL.by_stage, C.pri, r => r.stage)
    + `<p class="hint" style="margin:10px 0 0">逾期项目 <b style="color:${DL.overdue?C.bad:'var(--mut)'}">${DL.overdue||0}</b> · 区间内安装 ${sumN(DL.install_month)} 次 · 验收 ${sumN(DL.accept_month)} 次</p>`;
  const issueHtml = bars(IS.by_type, C.warn, r => isTypeLabel(r.type))
    + `<p class="hint" style="margin:10px 0 0">未关闭 <b>${IS.open||0}</b> · 平均处理 ${IS.avg_days==null?'—':IS.avg_days+' 天'}</p>`;
  $('#statBody').innerHTML = `
  <div class="rangebar" style="margin:0 0 12px">统计区间：<b>${esc(s.range.label)}</b>${s.range.from?` <span class="hint">${s.range.from} ~ ${s.range.to}</span>`:' <span class="hint">不限时间</span>'}
    <span class="hint">· 口径：新增、意向、定金、成交率按录入日期；成交额按合同签订日期</span>
    <span class="hint">· 上一周期成交 ¥${money(s.prev.deal)}／${s.prev.n} 户 · 去年同期 ¥${money(s.yoy.deal)}／${s.yoy.n} 户</span></div>

  <div class="kpis">
    ${kpiCard(s.amt.n, '客户数', KIC.users, C.pri, C.priSoft)}
    ${kpiCard('¥'+money(s.amt.quote), '报价', KIC.quote, C.violet, C.violetSoft)}
    ${kpiCard('¥'+money(s.amt.deal), '成交', KIC.deal, C.ok, C.okSoft)}
    ${kpiCard('¥'+money(s.amt.paid), '已收款', KIC.cash, C.warn, C.warnSoft)}
  </div>
  ${s.cash ? `<p class="hint" style="margin:-10px 0 16px">区间内实际回款 <b>¥${money(s.cash.paid_in_range)}</b> · 退款 ¥${money(s.cash.refund_in_range)} · 净回款 <b>¥${money(s.cash.net)}</b>（按收款 / 退款实际日期）</p>` : ''}
  <p class="hint" style="margin:-4px 0 16px">成交金额环比：${up(s.amt.deal, s.prev.deal)||'<span class="hint">上一周期没有成交，无法对比</span>'}
    ${s.yoy&&s.yoy.from?` · 同比（${s.yoy.from} ~ ${s.yoy.to}）：${up(s.amt.deal, s.yoy.deal)||'<span class="hint">去年同期没有成交</span>'}`:''}</p>

  <div class="pies">
    ${pieCard('渠道占比', '', (s.chans||[]).map(x=>({name:x.ch||'未填渠道', n:x.n||0})), ' 户', '客户')}
    ${pieCard('阶段分布', '', fnStages.map((st,i)=>{ const g=x=>(s.funnel.find(y=>y.stage===x)||{}).n||0; return {name:st, n:Math.max(0, g(st)-(i<fnStages.length-1?g(fnStages[i+1]):0)), color:stageHex(st)}; }), ' 户', '客户', true)}
    ${pieCard('客户状态', '', [
      {name:'正常在跟', n:Math.max(0,(c.n||0)-(s.warn.due||0)-(s.warn.pending||0)-(s.warn.reservoir||0)), color:C.ok},
      {name:'即将逾期', n:s.warn.due||0, color:C.warn}, {name:'待跟进', n:s.warn.pending||0, color:'#c2410c'}, {name:'公共池', n:s.warn.reservoir||0, color:C.violet}], ' 户', '客户')}
  </div>

  <div class="card"><h3>整体转化</h3>
    <div class="donuts d3">
      ${donut(c.intentRate, C.pri, '意向率', `意向客户 <em>${c.intent}</em> / ${c.n} 户新增`, pctTxt(c.intent, c.n))}
      ${donut(c.depRate, C.warn, '定金率', `已交定金 <em>${c.dep}</em> / ${c.n} 户新增`, pctTxt(c.dep, c.n))}
      ${donut(c.winRate, C.ok, '成交率', `成交 <em>${c.win}</em> / ${c.n} 户新增`, pctTxt(c.win, c.n))}
    </div>
    <p class="hint" style="margin:12px 0 0">净成交率（剔除无效客户）<b>${c.winRateValid}%</b> · 有效客户 ${c.valid} 户 · 无效 ${((s.pools||[]).find(x=>x.pool==='无效')||{}).n||0} 户 · 定金 → 成交 <b>${pctTxt(c.win,c.dep)}</b> · 报价 → 成交 <b>${pctTxt(c.win,c.quote)}</b></p>
  </div>

  ${STAT_HIDE.steps?'':`<div class="card"><h3>关键四步</h3>
    <div class="stats-steps">
      ${[['录入', c.n, C.pri], ['跟进', c.touch, C.pri], ['报价', c.quote, C.violet], ['成交', c.win, C.ok]].map(([t,n,col],i,arr)=>
        `<div class="st"><div class="dot" style="background:${col}">${n}</div><div class="nlab">${t}${i?`<b>${pctTxt(n, arr[i-1][1])}</b>`:'<b>&nbsp;</b>'}</div></div>`).join('')}
    </div>
  </div>`}

  ${STAT_HIDE.ownerRate?'':`<div class="card"><h3>每个负责人的转换率</h3>
  ${people.length?`<table class="mob"><thead><tr><th>负责人</th><th>录入</th><th>到报价</th><th>到定金</th><th>成交</th><th>成交率</th><th>净成交率</th><th>成交额</th><th>已收</th><th>收款进度</th><th>无效</th><th>进场</th></tr></thead><tbody>
    ${people.map(p=>`<tr style="--sc:#0c9d3f"><td class="t" data-l="负责人"><b>${esc(p.name||'未分配')}${p.deleted?' <span class="hint" style="color:var(--mut)">已离职</span>':''}</b><span class="sub hm">成交率 ${p.winRate}%</span></td>
      <td data-l="录入">${p.n}</td>
      <td data-l="到报价">${p.quote} <span class="hint">${p.quoteRate}%</span></td>
      <td data-l="到定金">${p.dep} <span class="hint">${p.depRate}%</span></td>
      <td data-l="成交">${p.win}</td>
      <td data-l="成交率" class="hm"><b style="color:#0c9d3f">${p.winRate}%</b> <span class="hint">${p.win}/${p.n}</span></td>
      <td data-l="净成交率">${p.winRateValid}%</td>
      <td data-l="成交额">¥${money(p.deal)}</td>
      <td data-l="已收">¥${money(p.paid)}</td>
      <td data-l="收款进度"><div style="display:flex;align-items:center;gap:6px"><div class="hbar" style="flex:1"><div style="width:${Math.min(100,p.collectRate)}%;background:${p.collectRate>=99?C.ok:'#f0a020'}"></div></div><span class="hint">${p.collectRate}%</span></div>
        ${p.unpaid?`<span class="sub">未收 ¥${money(p.unpaid)}</span>`:''}</td>
      <td data-l="无效">${p.void?`<span style="color:var(--bad)">${p.void}</span>`:'0'}</td>
      <td data-l="进场">${p.deliv||0} 次</td></tr>`).join('')}
  </tbody></table>
  <p class="hint" style="margin:10px 0 0">成交率＝成交 / 录入（含无效客户）；净成交率＝成交 / 剔除无效后的客户数，更能看出业务员真实水平。</p>`:emptyBox('这个时间段内还没有个人数据')}</div>`}

  ${STAT_HIDE.dds?'':`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin:0 0 16px">
    <div class="card" style="margin:0"><h3>设计分析</h3>${designHtml}</div>
    <div class="card" style="margin:0"><h3>交付分析</h3>${deliveryHtml}</div>
    <div class="card" style="margin:0"><h3>售后分析</h3>${issueHtml}</div>
  </div>`}

  <div class="${STAT_HIDE.funnel?'':'two'}">
    <div class="card"><h3>成交额排行</h3>
    ${hasDeal?people.map((p,i)=>`<div class="prank"><span class="rk">${i+1}</span><span class="nm">${esc(p.name||'未分配')}</span>
      <div class="pb"><div style="width:${Math.max(2,Math.round((p.deal||0)/maxDeal*100))}%;background:${i===0?C.ok:C.pri}"></div></div>
      <span class="pv">¥${money(p.deal)}</span><span class="pc">${p.dealN != null ? p.dealN : p.win} 户</span></div>`).join(''):emptyBox('所选区间内还没有成交金额')}</div>

    ${STAT_HIDE.funnel?'':`<div class="card"><h3>阶段漏斗</h3>
    ${(s.funnelByOwner||[]).length?`<div style="margin-bottom:12px;max-width:340px">
      <select id="fnOwner" onchange="renderFunnel(this.value)" style="width:100%">
        <option value="">全部负责人（团队）</option>
        ${s.funnelByOwner.map(o=>`<option value="${o.owner_id==null?'null':o.owner_id}">${esc(o.name)} · ${o.funnel[s.stages.length-1].n} 人</option>`).join('')}
      </select>
    </div>`:''}
    <div id="fnBodyOld">${fnStages.map((st,i)=>{const n=(s.funnel.find(x=>x.stage===st)||{}).n||0;
      const pv=i?((s.funnel.find(x=>x.stage===fnStages[i-1])||{}).n||0):0;
      return funnelRow(st, n, pv, stageHex(st));}).join('')}</div></div>`}
  </div>

  ${(!STAT_HIDE.funnel && fnByOwner.length) ? (()=>{
    const gv=(f,st)=>((f||[]).find(x=>x.stage===st)||{}).n||0;
    const first=fnStages[0], winSt=fnStages.includes('成交')?'成交':fnStages[fnStages.length-1];
    const rows=fnByOwner.map(o=>({name:o.name, f:o.funnel, tot:gv(o.funnel,first), win:gv(o.funnel,winSt)}))
      .map(r=>({...r, rate:r.tot?Math.round(r.win/r.tot*100):0}))
      .sort((x,y)=>(y.rate-x.rate)||(y.win-x.win)||(y.tot-x.tot));
    const best=rows.length>1&&rows[0].rate>0?rows[0].rate:-1;
    const line=(name,f,rate,win,tot,cls)=>`<tr class="${cls||''}"><td class="fc-n"><b>${esc(name)}</b></td>
      <td><b style="color:${rate===best?'#0c9d3f':'inherit'}">${tot?rate+'%':'—'}</b> <span class="hint">${win}/${tot}</span></td>
      ${fnStages.map((st,i)=>{const n=gv(f,st), pv=i?gv(f,fnStages[i-1]):0;
        return `<td>${n}${i?` <span class="hint">${pv?Math.round(n/pv*100)+'%':'—'}</span>`:''}</td>`;}).join('')}
</tr>`;
    const tt=gv(s.funnel,first), tw=gv(s.funnel,winSt);
    return `<div class="card" style="margin-top:16px"><h3>销售转化对比</h3>
    <div class="fc-wrap"><table class="fc-tbl"><thead><tr><th>销售</th><th>${esc(first.replace('客户',''))}→${esc(winSt.replace('客户',''))}</th>${fnStages.map(st=>`<th>${esc(st)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r=>line(r.name,r.f,r.rate,r.win,r.tot)).join('')}
      ${rows.length>1?line('合计',s.funnel,tt?Math.round(tw/tt*100):0,tw,tt,'fc-sum'):''}
    </tbody></table></div></div>`;})() : ''}

  <div class="card"><h3>渠道转化率</h3>
  ${s.chans.length?`<table class="mob"><thead><tr><th>渠道</th><th>录入</th><th>到报价</th><th>成交</th><th>成交额</th><th>成交率</th></tr></thead><tbody>
    ${s.chans.map(x=>`<tr style="--sc:#2f6bff"><td class="t" data-l="渠道"><b>${esc(x.ch)}</b><span class="sub hm">成交率 ${x.winRate}%</span></td>
      <td data-l="录入">${x.n}</td><td data-l="到报价">${x.quote} <span class="hint">${x.quoteRate}%</span></td>
      <td data-l="成交">${x.win}</td><td data-l="成交额">¥${money(x.deal)}</td>
      <td data-l="成交率" class="hm"><div style="display:flex;align-items:center;gap:6px"><div class="hbar" style="flex:1"><div style="width:${Math.min(100,x.winRate)}%;background:#0c9d3f"></div></div><b>${x.winRate}%</b></div></td></tr>`).join('')}
  </tbody></table>`:emptyBox('这个时间段内还没有渠道数据')}</div>
  ${(!STAT_HIDE.channels && typeof renderChannelsSection === 'function') ? renderChannelsSection() : ''}

  <div>
    ${STAT_HIDE.trend?'':`<div class="card"><h3>走势 <span class="hint" style="font-weight:400">${s.trend.length&&s.trend[0].k.length===10?'按天':'按月'} · 蓝=录入 绿=成交</span></h3>
    ${s.trend.length?`<div class="trend">${(()=>{const mx=Math.max(1,...s.trend.map(t=>t.n));
      return s.trend.slice(-24).map(t=>`<div class="tb" title="${t.k} 录入${t.n} 成交${t.win}">
        <div class="bars"><div class="bar" style="height:${Math.max(3,Math.round(t.n/mx*80))}px"></div>
        <div class="bar win" style="height:${Math.max(1,Math.round(t.win/mx*80))}px"></div></div>
        <i>${t.k.length===10?t.k.slice(5):t.k.slice(2)}</i></div>`).join('');})()}</div>`:emptyBox('这个时间段内没有数据')}</div>`}

  <div class="card"><h3>同期群转化</h3>
    ${s.cohort.length?`<div style="overflow-x:auto"><table><thead><tr><th>月份</th><th>新增</th><th>意向+</th><th>报价+</th><th>定金+</th><th>成交+</th></tr></thead><tbody>
    ${s.cohort.map(x=>`<tr><td>${x.ym}</td><td>${x.n}</td>
      ${[x.r2,x.r3,x.r4,x.r6].map(v=>`<td style="white-space:nowrap">${v}
        <span class="hint" style="margin-left:4px">${Math.round(v/x.n*100)}%</span></td>`).join('')}</tr>`).join('')}
    </tbody></table></div>`:emptyBox('这个时间段内还没有数据')}</div>
    ${STAT_HIDE.ownerAmount?'':`<div class="card"><h3>按负责人金额</h3>
    <table><thead><tr><th>负责人</th><th>客户</th><th>报价</th><th>成交</th><th>已收</th></tr></thead><tbody>
    ${s.byOwner.slice().sort((a,b)=>b.deal-a.deal).map((o,i)=>`<tr><td>${i+1} ${esc(o.name||'未分配')}</td><td>${o.n}</td><td>¥${money(o.quote)}</td><td>¥${money(o.deal)}</td><td>¥${money(o.paid)}</td></tr>`).join('')}
    </tbody></table></div>`}

  </div>`;
}

async function viewAdmin(v){
  if(!S.cache.assignees){ try{ S.cache.assignees = (await api('/assignees')).rows || []; }catch(e){} }   // 操作日志里把账号编号显示成姓名用
  v.innerHTML = loadingBox();
  const canUser = hasPerm('user.manage'), canRole = hasPerm('role.manage'), canLog = hasPerm('audit.view');
  const [u, a, tr, emp] = await Promise.all([
    canUser ? api('/users') : Promise.resolve({ rows: [] }),
    canLog ? api('/audit') : Promise.resolve({ rows: [], total: 0, actions: [], actors: [] }),
    api('/trash').catch(() => ({ rows: [], total: 0, batches: [], days: 30, live: {} })),
    canUser ? api('/employees') : Promise.resolve({ rows: [] })
  ]);
  S.cache.employees = emp.rows || [];
  let st = {};
  if (canUser || canRole) { try { st = (await api('/settings')).rows || {}; } catch (e) { } }
  S.cache.admUsers = u.rows || [];
  S.cache.trash = tr;
  S.logF = S.logF || {};
  const brand = S.brand || { name: 'keflow', sub: '客户全流程', login_sub: '', color: 'blue', logo: '' };
  S.cache.color = brand.color || 'blue'; S.cache.logo = undefined;
  const HEX = { blue: C.pri, green: C.ok, purple: '#7c3aed', red: '#d92d20', black: '#1f2937' };
  const CNAME = { blue: '蓝', green: '绿', purple: '紫', red: '红', black: '黑' };
  const logoMark = brand.logo ? `<img src="${brand.logo}" alt="">` : `<svg viewBox="0 0 24 24">${CUBE_SVG}</svg>`;
  const isBoss = S.me.role === 'owner' || S.me.role === 'admin';

  const brandCard = meTop() ? `<div class="card"><h3>门店外观</h3>
  <label>店名</label><input id="bdName" value="${esc(brand.name)}" maxlength="20">
  <div class="row"><div><label>侧栏小字</label><input id="bdSub" value="${esc(brand.sub || '')}" maxlength="20"></div>
  <div><label>登录页介绍</label><input id="bdLogin" value="${esc(brand.login_sub || '')}" maxlength="60"></div></div>
  <label>主题色</label>
  <div class="swatches">${Object.keys(HEX).map(k => `<button class="swatch ${brand.color === k ? 'on' : ''}" data-c="${k}" style="background:${HEX[k]}" title="${CNAME[k]}" onclick="pickColor('${k}')"></button>`).join('')}</div>
  <label>店铺 Logo</label>
  <div class="logoPick"><div class="pvw" id="bdPvw">${logoMark}</div>
  <button class="sm ghost" onclick="$('#bdLogo').click()">上传图片</button>
  <button class="sm ghost" onclick="clearLogo()">恢复默认图标</button>
  <input id="bdLogo" type="file" accept="image/*" style="display:none" onchange="pickLogo(this)"></div>
  <div style="margin-top:14px"><button class="sm pri" onclick="saveBrand()">保存门店外观</button></div></div>` : '';

  const people = canUser ? `<div class="card"><h3>人员 <span class="hint" style="font-weight:400">${(u.rows || []).length} 个账号</span></h3>
  <table class="mob"><thead><tr><th>账号</th><th>角色</th><th>名下</th><th>最近登录</th><th>状态</th><th>操作</th></tr></thead><tbody>
  ${(u.rows || []).filter(x => x.username !== 'admin').map(x => {
    const mine = x.id === S.me.id;
    const can = !mine && !x.is_admin && (((ROLE_RANK_FE[x.role] ?? 2)) < (S.myrank || 0));
    return `<tr style="--sc:${x.active ? 'var(--acc)' : '#c9cdd4'}">
    <td class="t" data-l="账号"><span class="psn">${avatar(x.name,26,x.avatar)}<span style="display:flex;flex-direction:column;line-height:1.25"><b>${esc(x.name)}</b><span class="sub">${esc(x.username)}</span></span></span></td>
    <td data-l="角色">${userRoleKeys(x).map(k => esc(S.roles[k] || k)).join('、')}</td>
    <td data-l="名下">${x.cust_n || 0} 户</td>
    <td data-l="最近登录" class="hint">${x.last_login ? esc(x.last_login.slice(5, 16).replace('T', ' ')) : '从未'}</td>
    <td data-l="状态">${x.active ? '正常' : '<span style="color:var(--bad)">已停用</span>'}${x.must_change ? ' · 待改密' : ''}${mine ? ' · 我' : ''}</td>
    <td data-l="操作">${can ? `<span style="display:flex;gap:6px;flex-wrap:wrap">
      <button class="sm" onclick="askEditUser(${x.id},'${esc(x.username)}','${esc(x.name)}','${esc(userRoleKeys(x).join(','))}')">编辑</button>
      <button class="sm" onclick="askResetPw(${x.id},'${esc(x.username)}')">改密码</button>
      <button class="sm" onclick="askToggleUser(${x.id},${x.active ? 1 : 0},'${esc(x.username)}',${x.cust_n || 0})">${x.active ? '停用' : '启用'}</button>
      <button class="sm danger" onclick="askDelUser(${x.id},'${esc(x.username)}',${x.cust_n || 0})">删除</button></span>` : '<span class="hint">—</span>'}</td></tr>`;
  }).join('')}</tbody></table>
  <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap"><button class="sm pri" onclick="askAddUser()">增加员工</button>
  <button class="sm" onclick="askPassword(false)">改我的密码</button></div></div>` : '';

  const roleCard = canRole ? `<div class="card"><h3>角色与权限</h3>
  <table class="mob"><thead><tr><th>角色</th><th>权限</th><th>类型</th><th>操作</th></tr></thead><tbody>
  ${(S.rolesMeta || []).map(r => `<tr><td data-l="角色"><b>${esc(r.name)}</b><span class="sub">${esc(r.key)}</span></td>
    <td data-l="权限">${r.nperm || 0}/${(S.permDef || []).length || 0} 项${r.locked ? ' <span class="hint">全开</span>' : ''}</td>
    <td data-l="类型">${r.builtin ? '内置' : '<span style="color:var(--acc)">自定义</span>'}</td>
    <td data-l="操作">${r.locked ? '<span class="hint">—</span>' : `<span style="display:flex;gap:6px;flex-wrap:wrap">
      <button class="sm" onclick="askPermRole('${r.key}')">分配权限</button>
      ${r.builtin ? '' : `<button class="sm danger" onclick="delRole('${r.key}','${esc(r.name)}')">删除</button>`}</span>`}</td></tr>`).join('')}
  </tbody></table>
  <div style="margin-top:14px"><button class="sm pri" onclick="askAddRole()">新增角色</button>
  <span class="hint" style="margin-left:8px">例如「交付交付」「设计师」「实习销售」</span></div></div>` : '';

  const rulesCard = (canUser || canRole) ? `<div class="card"><h3>规则</h3>
  <div class="row"><div><label>本月销售目标（元）</label><input id="setGoal" type="number" inputmode="decimal" placeholder="如 300000"></div>
  <div><label>本月新增客户目标（户）</label><input id="setGoalNew" type="number" inputmode="numeric" min="0" placeholder="如 60"></div>
  <div><label>新客户几天内要写第一条跟进</label><input id="setF1" type="number" min="1" max="30"></div>
  <div><label>每次跟进后几天内要再跟进</label><input id="setF2" type="number" min="1" max="90"></div>
  <div><label>几天不跟进自动进公共池</label><input id="setWarn" type="number" min="1" max="60"></div>
  <div><label>公共池空闲多少天标红</label><input id="setRec" type="number" min="1" max="120"></div>
  <div><label>每人最多持有多少户（0=不限）</label><input id="setCap" type="number" min="0" max="999"></div></div>
  <label>渠道字典（一行一个，新增客户和筛选都用它）</label>
  <textarea id="setCh" rows="4" placeholder="验房渠道&#10;小区渠道">${esc((S.channels || []).join('\n'))}</textarea>
  <label>产品字典（填厂家或品牌名，新增客户时从这里选，一位客户可以选几个）</label>${prodEdInit()}
  <div id="setProd" class="pd">${prodEdHtml()}</div>
  ${canRole ? `<div style="margin-top:8px"><button type="button" class="sm" onclick="prodEdAdd()">添加产品</button></div>` : ''}
  ${canRole ? `<div style="margin-top:14px"><button class="sm pri" onclick="saveSettings()">保存规则</button></div>` : ''}</div>` : '';

  const isAdminAcc = S.me.role === 'admin';
const dataCard = (canUser || isAdminAcc) ? `<div class="card"><h3>数据导出与备份</h3>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="sm" onclick="dlExport('customers')">导出客户清单</button>
    <button class="sm" onclick="dlExport('followups')">导出跟进记录</button>
    <button class="sm" onclick="dlExport('payments')">导出收款记录</button>
    <button class="sm" onclick="dlExport('deliveries')">导出交付进场</button>
  </div>
${isAdminAcc ? `<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <button class="sm pri" onclick="dlBackup()">下载最新备份</button>
    <button class="sm ghost" onclick="doBackup()">立即备份一份</button>
    <span class="hint" id="bkInfo"></span>
</div>
<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <button class="sm pri" onclick="dlAll()">导出全部数据</button>
    <button class="sm" onclick="document.getElementById('impFile').click()">导入数据</button>
    <input id="impFile" type="file" accept=".kfdata" style="display:none" onchange="impChosen(this)">
</div>
<div id="snapList"></div>` : ''}</div>` : '';
  const dangerCard = isAdminAcc ? `<div class="card" style="border-color:#f3c6c2"><h3 style="color:var(--bad)">危险操作</h3>
    <div class="danger-zone"><div><b>清空全部数据</b><span>交店前把演示/模拟数据清干净。账号、店名和规则保留；客户、跟进、收款、交付项目全部进回收站，30 天内可整批恢复；旧备份一并清掉。</span></div>
    <button class="sm danger" onclick="askWipe()">清空全部数据</button></div></div>` : '';

  const trashRows = (tr.rows || []).map(r => `<tr>
    <td class="t" data-l="客户"><b>${esc(r.name)}</b><span class="sub">${esc(r.community || '')}${r.code ? ' · ' + esc(r.code) : ''}</span></td>
    <td data-l="阶段">${esc(r.stage || '')}</td>
    <td data-l="谁删的" class="hint">${esc(r.del_by || '')}${r.del_batch ? ' · 整批' : ''}</td>
    <td data-l="删除时间" class="hint">${esc((r.deleted_at || '').slice(5, 16).replace('T', ' '))}</td>
    <td data-l="还能放">${r.days_left} 天</td>
    <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">
      <button class="sm" onclick="trashRestore(${r.id})">恢复</button>
      <button class="sm danger" onclick="trashPurge(${r.id})">彻底删除</button></span></td></tr>`).join('');
  const batchBar = (tr.batches || []).map(b => `<div style="display:flex;align-items:center;gap:10px;justify-content:space-between;flex-wrap:wrap;padding:8px 10px;border:1px dashed var(--line);border-radius:8px;margin-bottom:8px">
    <span style="font-size:12.5px">整批清空 · ${b.n} 户 · ${esc((b.at || '').slice(5, 16).replace('T', ' '))} · ${esc(b.by || '')}</span>
    <span style="display:flex;gap:6px"><button class="sm pri" onclick="trashRestoreBatch('${esc(b.batch)}')">整批恢复</button>
    <button class="sm danger" onclick="trashPurgeBatch('${esc(b.batch)}')">整批彻底删除</button></span></div>`).join('');
  const trashCard = `<div class="card"><h3>回收站 <span class="hint" style="font-weight:400">${tr.total || 0} 户</span></h3>
  ${batchBar}${trashRows ? `<div class="logwrap"><table class="mob"><thead><tr><th>客户</th><th>阶段</th><th>谁删的</th><th>删除时间</th><th>还能放</th><th>操作</th></tr></thead><tbody>${trashRows}</tbody></table></div>` : '<p class="hint" style="padding:6px 2px">回收站是空的</p>'}</div>`;

  const logCard = canLog ? `<div class="card"><h3>操作日志 <span class="hint" id="logMeta" style="font-weight:400">共 ${a.total || (a.rows || []).length} 条</span></h3>
  <div class="row"><div><label>谁</label><select id="lfActor" onchange="admLogSet('actor',this.value)"><option value="">全部</option>${(a.actors || []).map(x => `<option value="${esc(x)}"${S.logF.actor === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
  <div><label>动作</label><select id="lfAction" onchange="admLogSet('action',this.value)"><option value="">全部</option>${(a.actions || []).map(x => `<option value="${esc(x)}"${S.logF.action === x ? ' selected' : ''}>${esc(actLabel(x))}</option>`).join('')}</select></div>
  <div><label>关键词</label><input id="lfQ" value="${esc(S.logF.q || '')}" placeholder="客户名 / 备注" onkeydown="if(event.key==='Enter')admLogSet('q',this.value)"></div></div>
  <div class="row"><div><label>从</label><input id="lfFrom" type="date" value="${esc(S.logF.from || '')}" onchange="admLogSet('from',this.value)"></div>
  <div><label>到</label><input id="lfTo" type="date" value="${esc(S.logF.to || '')}" onchange="admLogSet('to',this.value)"></div></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button class="sm" onclick="admLogSet('q',$('#lfQ').value)">筛选</button>
  <button class="sm ghost" onclick="admLogClear()">清空筛选</button><button class="sm ghost" onclick="dlAudit()">导出 CSV</button></div>
  <div class="logwrap" id="logBox" style="margin-top:10px">${logRowsHtml(a.rows || [])}</div></div>` : '';

  const hrCard = canUser ? `<div class="card"><h3>员工档案 <span class="hint" style="font-weight:400">${(S.cache.employees||[]).length} 人</span></h3>
    <div style="margin-bottom:10px"><button class="sm pri" onclick="empEdit()">＋ 新增员工</button></div>
    <div class="logwrap"><table class="mob"><thead><tr><th>工号</th><th>姓名</th><th>部门</th><th>岗位</th><th>直属负责人</th><th>状态</th><th>账号</th><th>角色</th><th>操作</th></tr></thead><tbody>
    ${(S.cache.employees||[]).map(e=>`<tr>
      <td data-l="工号">${esc(e.employee_no)}</td>
      <td data-l="姓名"><span class="empname"><span class="psn">${avatar(e.name, 26, e.avatar)}<b>${esc(e.name)}</b></span>${(e.cust_n||e.proj_n||e.issue_n)?`<span class="sub">名下 客户${e.cust_n||0} · 项目${e.proj_n||0} · 工单${e.issue_n||0}</span>`:''}</span></td>
      <td data-l="部门">${esc(e.department||'—')}</td>
      <td data-l="岗位">${esc(e.position||'—')}</td>
      <td data-l="直属负责人">${esc(e.manager_name||'—')}</td>
      <td data-l="状态">${e.status==='active'?'在职':e.status==='leave'?'停用':'<span style="color:var(--bad)">离职</span>'}</td>
      <td data-l="账号">${e.has_account?esc(e.username):'<span class="hint">未开通</span>'}</td>
      <td data-l="角色"><span class="rolecell">${(e.roles||[]).map(k=>esc(S.roles[k]||k)).join('、')||'—'}${e.has_account?`<span class="sub">范围：${esc(SCOPE_NAME[e.data_scope]||'仅本人')}${e.data_scope==='users'?`（${(e.scope_user_ids||[]).length} 人）`:''}</span>`:''}</span></td>
      <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="sm" onclick="empEdit(${e.id})">编辑</button>
        <button class="sm" onclick="empAccount(${e.id})">${e.has_account?'账号/角色':'开通账号'}</button>
        ${(e.cust_n||e.proj_n||e.issue_n)?`<button class="sm" onclick="empTransfer(${e.user_id},'${esc(e.name)}')">转交</button>`:''}
        ${e.status==='active'?`<button class="sm danger" onclick="empSetStatus(${e.id},'resigned')">离职</button>`:`<button class="sm" onclick="empSetStatus(${e.id},'active')">复职</button>`}
      </span></td></tr>`).join('') || '<tr><td colspan="9" class="hint">还没有员工档案</td></tr>'}
    </tbody></table></div></div>` : '';

  const ADM_TABS = [
    ['shop', '门店设置', brandCard],
    ['hr', '人事档案', hrCard],
    ['people', '人员与权限', people + roleCard],
    ['rules', '业务规则', rulesCard],
    ['data', '数据与备份', dataCard + trashCard + dangerCard],
    ['log', '操作日志', logCard],
  ].filter(([, , html]) => html);
  if (!ADM_TABS.some(([k]) => k === S.cache.adminTab)) S.cache.adminTab = ADM_TABS.length ? ADM_TABS[0][0] : '';
  const activeTab = S.cache.adminTab;
  const tabsHtml = ADM_TABS.length > 1
    ? `<div class="ctabs" style="margin:0 0 12px;flex-wrap:wrap">${ADM_TABS.map(([k, n]) => `<button class="${activeTab === k ? 'on' : ''}" onclick="S.cache.adminTab='${k}';viewAdmin($('#view'))">${n}</button>`).join('')}</div>`
    : '';
  const activeHtml = (ADM_TABS.find(([k]) => k === activeTab) || [,'', ''])[2] || '';
  v.innerHTML = phead('设置', null, `<button class="sm ghost" onclick="openChangelog()">版本 ${APP_VER} · 更新日志</button><button class="sm ghost" onclick="doLogout()">退出登录</button>`)
    + tabsHtml + activeHtml;
  const g = $('#setGoal');
  if (g) {
    const ym = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    if (!canRole) ['#setGoal','#setGoalNew','#setF1','#setF2','#setWarn','#setRec','#setCap','#setCh'].forEach(q => { const e = $(q); if (e) e.disabled = true; });
    g.value = st['goal:' + ym] || ''; if ($('#setGoalNew')) $('#setGoalNew').value = st['goal_new:' + ym] || ''; if($('#setF1')) $('#setF1').value = st.follow_days_first || 3; if($('#setF2')) $('#setF2').value = st.follow_days_next || 7; $('#setWarn').value = st.pool_days_warn || 8; $('#setRec').value = st.pool_days_reclaim || 14;
    if ($('#setCap')) $('#setCap').value = st.claim_max || 0;
  }
  if (canUser && activeTab === 'data') loadBk();
  if (S.me.role === 'admin' && activeTab === 'data') loadSnaps();
}

/* A 亮色工作台：电脑宽屏下，在「团队」列表里点客户，详情停靠在右侧（左菜单 + 中间列表 + 右侧详情），不再弹居中窗口 */
function custDockOn(){ return false; }   // v2.7：电脑上客户详情改成右侧宽面板（盖在列表上），不再挤占列表
function custRowMark(id){
  document.querySelectorAll('#listBody tr.sel').forEach(e => e.classList.remove('sel'));
  if(!document.body.classList.contains('dock') || !id) return;
  const tr = document.querySelector(`#listBody tr[onclick="openCust(${Number(id)})"]`); if(tr) tr.classList.add('sel');
}
async function openCust(id, tab){
  document.body.classList.toggle('dock', custDockOn());
  openModal(loadingBox());
  document.body.classList.add('cdw');
  custRowMark(id);
  let c;
  try{ c = (await api('/customers/'+id)).customer; }catch(e){ $('#modal').innerHTML=`<div class="err">${esc(e.message)}</div>`; return; }
  if(c.lite){ S.cache.cust = null; S.cache.custLite = c; $('#modal').innerHTML = custLiteHtml(c); const mk = $('#mask'); if(mk) mk.scrollTop = 0; $('#modal').scrollTop = 0; return; }   // 只读的「名字 + 进度」版
  const prev = S.cache.cust;
  S.cache.cust = c;
  if(!prev || prev.id !== c.id) S.cache.designOpen = 0;
  S.cache.custTimeline = null;
  await Promise.all([loadCustExtra(c.id), loadCustConf(c.id)]);
  await custTab(tab || 'overview');   // v2.6：一页到底，不再按岗位跳到某个页签
}
/* 客户详情页的合同 / 量房 / 设计任务：打开客户时一起拉取，供页签角标和列表使用 */
async function loadCustExtra(cid){
  const get = p => api(p).then(r => (r && r.rows) || []).catch(() => []);
  const [contracts, visits, tasks] = await Promise.all([
    get('/contracts?customer_id=' + cid),
    get('/measure-visits?customer_id=' + cid),
    get('/design-tasks?customer_id=' + cid)
  ]);
  S.cache.custExtra = { cid: Number(cid), contracts, visits, tasks };
}

/* v2.6：客户详情不分页签，一页到底。custSec(key) 只负责拼出某一段的 HTML，custTab() 把各段叠起来 */
function custSec(t){
  const c = S.cache.cust; if(!c) return '';
  const wantProfile = t === 'profile'; if(wantProfile) t = 'overview';
  const isMgr = hasPerm('cust.assign') || hasPerm('user.manage');
  const canDel = hasPerm('cust.del');
  const canFu = hasPerm('fu.other') || hasPerm('cust.edit_other') || c.owner_id === (S.me && S.me.id);
  const canDeliver = hasPerm('deal.deliver');
  const canQuote = hasPerm('deal.quote'), canPay = hasPerm('deal.pay');
  const canEd = hasPerm('cust.edit') || hasPerm('project.create');
  const ex = (S.cache.custExtra && S.cache.custExtra.cid === c.id) ? S.cache.custExtra : { contracts: [], visits: [], tasks: [] };
  const openTasks = ex.tasks.filter(x => x.status !== 'done').length;
  const tlCache = S.cache.custTimeline && S.cache.custTimeline.cid === c.id ? S.cache.custTimeline : null;
  const qvs = c.quote_versions || [], qv = qvs[0] || null, dl = custDeadline(c);
  const head = `
  <div class="mhead cd-head">
    <div class="cd-top">
      <div class="avlg cd-av">${esc((c.name||'客').slice(0,1))}</div>
      <div class="cd-id">
        <h3>${esc(c.name)}${c.grade?`<span class="grade ${esc(c.grade)}">${esc(c.grade)}</span>`:''}<span class="tag ${stageCls(c.stage)}">${esc(c.stage)}</span>${c.overdue?`<span class="od-tag" title="节点截止 ${esc(c.due_date||'')}">已超期 ${c.overdue_days||''} 天</span>`:''}${c.pool && c.pool !== '正常' ? `<span class="tag ${poolTag(c.pool)}">${esc(poolName(c.pool))}</span>` : ''}</h3>
        <div class="cd-meta"><span>${telLink(c.phone, '未填电话')}</span><span>销售 ${esc(ownTxt(c))}</span>${prodTxt(c) ? `<span>产品 ${esc(prodTxt(c))}</span>` : ''}${!c.owner_name && c.pool === '蓄水池' && c.prev_owner_name ? `<span>原负责人 ${esc(c.prev_owner_name)}</span>` : ''}${dl.txt?`<b class="${dl.od?'od':''}">${dl.txt}</b>`:''}</div>
      </div>
      <button class="ghost cd-x" aria-label="关闭" onclick="closeModal()">✕</button>
    </div>
  </div>`;
  if(t === '__head') return head;
  const tiles = `<div class="kpis money cd-money">
      <div class="kpi"><div class="l">报价</div><div class="v">¥${money(c.quote_amount)}</div></div>
      <div class="kpi"><div class="l">已收</div><div class="v">¥${money(c.paid_amount)}</div></div>
      <div class="kpi"><div class="l">跟进</div><div class="v">${c.followups.length} 次</div></div>
    </div>`;

  let body = '';
  if(t==='overview'){
    const zone = canDel
      ? `<div class="danger-zone"><div><b>删除这个客户（项目）</b>
          <span>连同报价 ${c.quotes.length} 条、收款 ${c.payments.length} 笔、跟进 ${c.followups.length} 条一起删除，无法恢复。</span></div>
          <button class="sm danger" onclick="delCust(${c.id},'${esc(c.name)}')">删除</button></div>` : '';
    const kvs = [['电话', c.phone], ['微信', c.wechat], ['渠道', c.channel], ['产品', prodTxt(c)], ['地址', c.address], ['小区/楼盘', c.community], ['户型', c.house_type], ['面积', c.area ? c.area + ' ㎡' : ''],
      ['风格偏好', c.style], ['装修阶段', c.decorate_stage], ['预算', c.budget ? '¥' + money(c.budget) : ''], ['量尺日期', c.measure_at], ['标签', c.tags], ['录入', dt(c.created_at)],
      ['报价时间', qv ? String(qv.created_at||'').slice(0,16).replace('T',' ') : '']];
    const profile = `<div class="kv">${kvs.map(([k, v]) => `<div class="k"><label>${k}</label><b>${k === '电话' ? telLink(v, '—') : esc(v || '—')}</b></div>`).join('')}</div>
      ${c.note?`<p class="cd-note">备注：${esc(c.note)}</p>`:''}
      ${hasPerm('cust.edit')?`<div class="cd-foldact"><button class="sm" onclick='editProfile(${c.id}, ${JSON.stringify(c).replace(/'/g,"&#39;")})'>编辑档案</button></div>`:(c.owner_id === S.me.id ? `<div class="cd-foldact"><button class="sm" onclick='editChan(${c.id}, ${JSON.stringify(c.channel||'').replace(/'/g,"&#39;")})'>改渠道</button></div>` : '')}
      ${zone}`;
    body = wantProfile ? profile : `
    ${tiles}
    ${custFlowCard(c)}
    ${custDlCard(c)}
    ${confSummaryCard(c)}
    <div class="card cd-fu">
      ${canFu ? `<textarea id="fContent" rows="2" placeholder="写跟进：客户说了什么、下一步做什么"></textarea>
      <div class="cd-furow"><select id="fMethod" aria-label="方式"><option>微信</option><option>电话</option><option>到店</option><option>到家量房</option></select>
        <input id="fAct" placeholder="下一步（可不填）"><button class="pri" onclick="addFollow(${c.id})">提交跟进</button></div>` : ''}
      <div id="cdStream">${cdStreamHtml(c)}</div>
    </div>`;
  } else if(t==='quote'){
    body = `
    <div class="card">
      ${qv ? `<div class="qone"><div class="qone-amt"><label>项目全款金额</label><b>¥${money(qv.amount)}</b></div>
        <div class="qone-kv"><div><label>报价时间</label><span>${esc(String(qv.created_at||'').slice(0,16).replace('T',' '))} · ${esc(qv.created_name||'')}</span></div>
        <div><label>报价单</label>${qv.file_key?`<a href="/api/file?key=${encodeURIComponent(qv.file_key)}" target="_blank">${esc(qv.file_name||'查看')}</a>`:'<span>没传</span>'}</div>
        ${qv.note?`<div><label>备注</label><span>${esc(qv.note)}</span></div>`:''}</div></div>` : ''}
      ${canQuote && qv ? `<div class="cd-foldact" id="qvTog"><button class="sm" onclick="$('#qvForm').classList.remove('hide'); $('#qvTog').classList.add('hide')">修改报价</button></div>` : ''}
      ${canQuote?`<div id="qvForm" class="row${qv?' hide':''}"${qv?' style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line2)"':''}>
        <div><label>全款金额（元）*</label><input id="qvAmt" type="number" inputmode="decimal" value="${qv?esc(qv.amount):''}"></div>
        <div><label>${qv&&qv.file_key?'换一份报价单':'报价单文件'}</label><input id="qvFile" type="file" accept=".pdf,.xlsx,.xls,.et,.csv,.docx,.doc,.wps,image/*"></div>
        <div><label>备注</label><input id="qvNote" placeholder="如 加了阳台柜" value="${qv?esc(qv.note||''):''}"></div>
        <div class="btncell"><button class="sm pri" onclick="addQuoteVer(${c.id})">${qv?'保存修改':'保存报价'}</button></div>
      </div>`:''}
    </div>
    ${c.quotes.length?`<div class="card"><details class="cd-old"><summary>旧报价明细 · ${c.quotes.length} 项</summary>
      <table><thead><tr><th>项目</th><th>数量</th><th>单价</th><th>金额</th></tr></thead><tbody>
        ${c.quotes.map(q=>`<tr><td>${esc(q.category||'')} ${esc(q.name||'')}</td><td>${q.qty}</td><td>${money(q.price)}</td><td>¥${money(q.amount)}</td></tr>`).join('')}
      </tbody></table></details></div>`:''}`;   // v2.6：报价只有一份，「报价单（多版本）」入口不再显示（quote_sheets.js 代码和数据都还在）
    body += confBlockCard('quote', '报价定稿', c, 'quote');
  } else if(t==='pay'){
    const rf = c.refunds || [], isTop = meTop(), canAp = isTop;
    const canEx = hasPerm('finance.approve') || hasPerm('finance.refund') || isTop;   // 提醒补丁二：执行退款的按钮跟服务器同一个判断，「待退款」消息点过来的人能直接点
    const RST = { pending:'待管理员审批', approved:'已批准，待退款', rejected:'已驳回', executed:'已退款', executing:'退款中' };
    const refundCell = p => { if(p.kind !== '意向金' || !(p.amount > 0)) return '';
      const live = rf.filter(x => Number(x.payment_id) === Number(p.id) && x.status !== 'rejected');
      const back = live.filter(x => x.status === 'executed').reduce((a, x) => a + Math.abs(x.amount || 0), 0);
      const pend = live.find(x => x.status === 'pending' || x.status === 'approved' || x.status === 'executing');
      if(pend) return `<span class="tag s2">退款${pend.status === 'pending' ? '待管理员审批' : '待执行'}</span>`;
      if(back >= p.amount) return '<span class="tag">已退款</span>';
      return canPay ? `<button class="sm" onclick="askYxRefund(${c.id},${p.id},${p.amount - back})">申请退款</button>` : ''; };
    const tm = x => esc(String(x || '').slice(0, 16).replace('T', ' '));
    const ap = (c.projects || []).filter(p => p.status === 'active');
    const pjSel = ap.length ? `<div><label>关联项目</label><select id="pProj"><option value="">— 不关联 —</option>${ap.map(p=>`<option value="${p.id}" ${ap.length===1?'selected':''}>${esc(p.name)}</option>`).join('')}</select></div>` : '';
    body = `
    <div class="card">
      ${c.payments.length?`<div class="tscroll"><table class="nowrap"><thead><tr><th>日期</th><th>金额</th><th>类型</th><th>退款</th><th>方式</th><th>凭证</th>${canPay?'<th></th>':''}</tr></thead><tbody>
      ${c.payments.map(p=>`<tr><td>${dt(p.pay_date).slice(2)}</td><td>¥${money(p.amount)}</td><td>${esc(p.kind||'')}</td><td>${refundCell(p)}</td><td>${esc(p.method||'')}</td>
        <td>${p.proof_key?`<a href="/api/file?key=${encodeURIComponent(p.proof_key)}" target="_blank">查看</a>`:'<span class="hint">无</span>'}</td>${canPay?`<td style="text-align:right"><button class="sm danger" onclick="delSub(${c.id},'payments',${p.id},'${esc(p.kind||'收款')} ¥${money(p.amount)}')">删</button></td>`:''}</tr>`).join('')}
      </tbody></table></div>`:''}
      <div class="row"${c.payments.length?' style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line2)"':''}>
        <div><label>金额</label><input id="pAmt" type="number" inputmode="decimal"></div>
        <div><label>类型</label><select id="pKind">${PAY_KINDS.map(x=>`<option${x==='定金'?' selected':''}>${x}</option>`).join('')}</select></div>
        <div><label>方式</label><select id="pMethod">${PAY_METHODS.map(x=>`<option>${x}</option>`).join('')}</select></div>
        ${pjSel}
        <div><label>收款凭证</label><input id="pFile" type="file" accept="image/*"></div>
        <div class="btncell"><button class="sm pri" onclick="addPay(${c.id})"${canPay?'':' disabled'}>${canPay?'登记收款':'无收款权限'}</button></div>
      </div>
    </div>
    ${rf.length?`<div class="card" style="margin-top:12px"><h3>退款记录 · ${rf.length}</h3>
      ${rf.map(x=>`<div class="tl-item" id="rf-${x.id}">
        <div class="th"><b>¥${money(Math.abs(x.amount||0))}</b><span class="tag ${x.status==='executed'?'s3':x.status==='rejected'?'':'s2'}">${RST[x.status]||esc(x.status)}</span><span>${esc(x.requested_name||'')} 申请 · ${tm(x.requested_at)}</span></div>
        <p class="tc">${esc(x.reason||'')}</p>
        ${x.approved_name?`<div class="tn">${x.status==='rejected'?'驳回':'审批'}：${esc(x.approved_name)} · ${tm(x.approved_at)}${x.approve_note?' · '+esc(x.approve_note):''}</div>`:''}
        ${x.executed_name && x.status==='executed'?`<div class="tn">退款：${esc(x.executed_name)} · ${tm(x.executed_at)}</div>`:''}
        ${canAp && x.status==='pending'?`<div class="ta"><button class="sm pri" onclick="yxRefundAct(${c.id},${x.id},'approve')">通过并退款</button><button class="sm" onclick="yxRefundAct(${c.id},${x.id},'reject')">驳回</button></div>`:''}
        ${canEx && x.status==='approved'?`<div class="ta"><button class="sm pri" onclick="yxRefundAct(${c.id},${x.id},'execute')">执行退款</button></div>`:''}
      </div>`).join('')}</div>`:''}`;
  } else if(t==='dlv'){
    body = dvSecHtml(c, canDeliver);
  } else if(t==='contract'){
    const rows = ex.contracts;
    const stTag = s => s==='draft' ? '<span class="tag">草稿</span>'
      : s==='active' ? '<span class="tag acc">生效</span>'
      : s==='changed' ? '<span class="tag s2">变更</span>'
      : s==='done' ? '<span class="tag ok">完成</span>'
      : '<span class="tag risk">已取消</span>';
    const acts = r => {
      if(!canEd) return '';
      if(r.status==='draft') return `<button class="sm" onclick="openContractModal(${c.id},${r.id})">编辑</button>
        <button class="sm pri" onclick="contractStatus(${r.id},'active')">生效</button>
        <button class="sm danger" onclick="delContract(${c.id},${r.id},'${esc(r.code||'')}')">删除</button>`;
      if(r.status==='active'||r.status==='changed') return `<button class="sm pri" onclick="contractStatus(${r.id},'done')">完成</button>
        <button class="sm danger" onclick="openContractCancel(${c.id},${r.id},'${esc(r.code||'')}')">取消</button>`;
      return '';
    };
    body = `
    <div class="card"><h3 style="justify-content:space-between"><span>合同 · ${rows.length}</span>
      ${canEd?`<button class="sm pri" style="margin-left:auto" onclick="openContractModal(${c.id})">＋ 新增合同</button>`:''}</h3>
      ${rows.length?`<table class="mob"><thead><tr><th>编号</th><th>金额</th><th>签订日期</th><th>状态</th><th>备注</th>${canEd?'<th>操作</th>':''}</tr></thead><tbody>
        ${rows.map(r=>`<tr>
          <td data-l="编号"><b>${esc(r.code||'—')}</b></td>
          <td data-l="金额">¥${money(r.amount)}</td>
          <td data-l="签订日期">${esc(dt(r.sign_date)||'—')}</td>
          <td data-l="状态">${stTag(r.status)}</td>
          <td data-l="备注">${esc(r.note||'—')}${r.cancel_reason?`<span class="hint">（${esc(r.cancel_reason)}）</span>`:''}</td>
          ${canEd?`<td data-l="操作" style="text-align:right;white-space:nowrap">${acts(r)}</td>`:''}
        </tr>`).join('')}
      </tbody></table>`:emptyBox('暂无合同')}
    </div>`;
  } else if(t==='design'){
    body = jcSecHtml(c) + confBlockCard('design', '深化图确认', c, 'design');
  } else if(t==='timeline'){
    const tl = S.cache.custTimeline && S.cache.custTimeline.cid === c.id ? S.cache.custTimeline : null;
    if(!tl) body = `<div class="card"><h3>全流程时间轴</h3>${loadingBox('正在加载时间轴…')}</div>`;
    else if(tl.error) body = `<div class="card"><h3>全流程时间轴</h3><div class="err">${esc(tl.error)} <button class="sm" onclick="S.cache.custTimeline=null;custTab('timeline')">重试</button></div></div>`;
    else body = timelineHtml(tl.rows);
  } else {
    if(!S.cache.assignees && !S.cache.asgTried){ S.cache.asgTried = 1; api('/assignees').then(a => { S.cache.assignees = a.rows || []; if(S.cache.cust && S.cache.cust.id === c.id && S.cache.custTab === t) custTab(t); }).catch(()=>{}); }
    body = `<div class="card"><h3>变更记录 · ${c.audit.length}</h3>
      ${c.audit.map(a=>`<div class="tl-item" style="padding:9px 0">
        <div class="th"><b>${esc((a.at||'').slice(5,16).replace('T',' '))}</b><span>${esc(a.actor_name||'')}</span><span class="tag">${esc(actLabel(a.action))}</span></div>
        <p class="tc" style="font-size:12.5px">${actFromTo(a)}${a.reason?`<span class="hint">（${esc(poolSysTxt(a.reason))}）</span>`:''}</p>
      </div>`).join('')||'<p class="hint">无变更记录</p>'}</div>`;
  }

  return body;
}
function cdSecTog(k, open){ (S.cache.cdOpen = S.cache.cdOpen || {})[k] = open; }
async function custTab(t){
  const c = S.cache.cust; if(!c) return;
  if(t === 'follow' || t === 'log' || t === 'timeline' || !t) t = 'overview';
  S.cache.custTab = 'overview';
  const ex = (S.cache.custExtra && S.cache.custExtra.cid === c.id) ? S.cache.custExtra : { contracts: [], visits: [], tasks: [] };
  const mk = $('#mask'), md = $('#modal'), page = $('#cdPage');
  const same = page && page.dataset.cid === String(c.id);
  const keep = same ? [mk ? mk.scrollTop : 0, md ? md.scrollTop : 0] : null;
  if(!same) S.cache.cdOpen = {};
  const op = S.cache.cdOpen || {};
  const qv = (c.quote_versions || [])[0] || null;
  const m2 = n => '¥' + money(n || 0);
  const add = txt => `<u>${txt}</u>`;
  const ctSum = ex.contracts.filter(x => x.status !== 'cancelled').reduce((a, x) => a + (Number(x.amount) || 0), 0);
  const canQuote = hasPerm('deal.quote'), canPay = hasPerm('deal.pay'), canEd = hasPerm('cust.edit') || hasPerm('project.create');
  const SECS = [
    ['quote', '报价', qv ? `<b>${m2(qv.amount)}</b>${esc(String(qv.created_at || '').slice(0, 10))}` : '暂无' + (canQuote ? add('＋ 录报价') : ''), !!qv || (c.quotes || []).length > 0],
    ['pay', '收款', c.payments.length ? `<b>已收 ${m2(c.paid_amount)}</b>${c.payments.length} 笔` : '暂无' + (canPay ? add('＋ 记一笔') : ''), c.payments.length > 0],
    ['contract', '合同', ex.contracts.length ? `<b>${m2(ctSum)}</b>${ex.contracts.length} 份` : '暂无' + (canEd ? add('＋ 新增合同') : ''), ex.contracts.length > 0],
    ['design', '精尺', (c.jc_user_id || c.jc_date) ? `<b>${esc(c.jc_user_name || '未定人')}</b>${esc(c.jc_date || '未定日期')}` : '暂无' + (custCanEdit(c) ? add('＋ 填写') : ''), !!(c.jc_user_id || c.jc_date)],
    ['dlv', '交付', (dvSummary(c) || '') + ((c.projects || []).length ? (dvSummary(c) ? ' · ' : '') + `交付项目 <b>${(c.projects || []).length}</b> 个` : (dvSummary(c) ? '' : '暂无' + (custCanEdit(c) ? add('＋ 填写') : ''))), !!(dvSummary(c) || (c.projects || []).length)],
    ['profile', '客户档案', esc([c.community, c.house_type, c.area ? c.area + ' ㎡' : ''].filter(Boolean).join(' · ')), false],
  ];
  const secs = SECS.map(([k, name, line, has]) => `<details class="card cd-sec" id="cdsec-${k}"${(op[k] != null ? op[k] : has) ? ' open' : ''} ontoggle="cdSecTog('${k}', this.open)">
      <summary><span>${name}</span><em>${line}</em><i></i></summary><div class="cd-secb">${custSec(k)}</div></details>`).join('');
  md.innerHTML = `<div id="cdPage" data-cid="${c.id}">${custSec('__head')}<div class="cd-cols"><div class="cd-l">${custSec('overview')}</div><div class="cd-r">${secs}</div></div></div>`;
  loadCustTimeline(c.id);
  if(S.cache.designOpen) loadVersions(S.cache.designOpen);
  if(keep){ if(mk) mk.scrollTop = keep[0]; if(md) md.scrollTop = keep[1]; }
  else {
    if(mk) mk.scrollTop = 0; if(md) md.scrollTop = 0;
    const el = t !== 'overview' && $('#cdsec-' + t);
    if(el){ el.open = true; el.scrollIntoView({ block: 'start' }); }
  }
}

/* ---------- 客户详情：跟进 + 记录 + 时间轴 合成一条流（v2.6） ---------- */
function cdStreamHtml(c){
  const tl = S.cache.custTimeline && S.cache.custTimeline.cid === c.id && !S.cache.custTimeline.error ? S.cache.custTimeline : null;
  const canFu = hasPerm('fu.other') || hasPerm('cust.edit_other') || c.owner_id === (S.me && S.me.id);
  const tm = x => esc(String(x || '').slice(0, 16).replace('T', ' ').slice(2));
  let rows;
  if(tl) rows = tl.rows.map(e => {
    const ref = String(e.ref || '').split(':');
    if(ref[0] === 'audit' && e.type === 'system'){ const a = (c.audit || []).find(x => Number(x.id) === Number(ref[1]));
      if(a) return { at: e.at, type: 'system', title: actLabel(a.action), html: sysHtml(a), actor: a.actor_name || e.actor }; }
    return { at: e.at, type: e.type, title: e.title, html: esc(e.desc || ''), actor: e.actor, fid: ref[0] === 'followup' ? Number(ref[1]) : 0 };
  });
  else rows = c.followups.map(f => ({ at: f.at, type: 'followup', title: '跟进 · ' + (f.method || '记录'), html: esc(f.content || '') + (f.next_action ? '\n下一步：' + esc(f.next_action) : ''), actor: f.uname, fid: f.id }))
    .concat((c.audit || []).filter(a => a.action !== 'followup').map(a => ({ at: a.at, type: 'system', title: actLabel(a.action), html: sysHtml(a), actor: a.actor_name })))
    .sort((x, y) => String(y.at).localeCompare(String(x.at)));
  const nFu = rows.filter(r => r.type === 'followup').length;
  const only = !!S.cache.cdOnlyFu, all = S.cache.cdAll === c.id;
  const list = only ? rows.filter(r => r.type === 'followup') : rows;
  const show = all ? list : list.slice(0, 8);
  const item = r => r.type === 'followup'
    ? `<div class="tl-item cd-ev fu"><div class="th"><b>${tm(r.at)}</b><span class="tag acc">${esc(String(r.title).replace('跟进 · ', ''))}</span><span>${esc(r.actor || '')}</span>${canFu && r.fid ? `<button class="cd-del" onclick="delSub(${c.id},'followups',${r.fid},'${dt(r.at)} 的跟进')">删除</button>` : ''}</div><p class="tc">${r.html}</p></div>`
    : `<div class="cd-ev sys"><b>${tm(r.at)}</b><span class="tag">${esc(TL_NAME[r.type] || '记录')}</span><p>${esc(r.title || '')}${r.html ? `<i>${r.html}</i>` : ''}</p><span>${esc(r.actor || '')}</span></div>`;
  return `<div class="cd-sth"><h3>记录 · ${rows.length}</h3><div class="seg"><button class="${only ? '' : 'pri'}" onclick="cdStreamSet(0)">全部</button><button class="${only ? 'pri' : ''}" onclick="cdStreamSet(1)">只看跟进 ${nFu}</button></div></div>
    ${show.map(item).join('') || emptyBox(only ? '还没有跟进记录' : '还没有记录')}
    ${list.length > 8 ? `<button class="sm ghost cd-more" onclick="S.cache.cdAll = ${all ? 0 : c.id}; cdStreamSet()">${all ? '收起' : '展开全部 ' + list.length + ' 条'}</button>` : ''}`;
}
function cdStreamSet(only){ if(only != null) S.cache.cdOnlyFu = only; const el = $('#cdStream'); if(el && S.cache.cust) el.innerHTML = cdStreamHtml(S.cache.cust); }

/* ---------- 客户详情：全流程时间轴 ---------- */
const TL_NAME = { stage:'阶段', followup:'跟进', quote:'报价', payment:'收款', contract:'合同', measure:'量房', design:'设计', install:'交付', acceptance:'验收', issue:'售后', transfer:'转交', system:'系统' };
function timelineHtml(rows){
  const head = `<h3 style="justify-content:space-between"><span>全流程时间轴</span></h3>`;
  if(!rows || !rows.length) return `<div class="card">${head}${emptyBox('暂无记录')}</div>`;
  return `<div class="card">${head}<div class="ctl">${rows.map(e=>`
    <div class="ctl-row ${esc(e.type)}">
      <div class="ctl-head"><b>${esc(dt(e.at))}</b><span class="tag">${esc(TL_NAME[e.type]||e.type||'记录')}</span>${e.actor?`<span>${esc(e.actor)}</span>`:'<span>—</span>'}</div>
      <div class="ctl-title">${esc(e.title)}</div>
      ${e.desc?`<p class="ctl-desc">${esc(e.desc)}</p>`:''}
    </div>`).join('')}</div></div>`;
}
async function loadCustTimeline(cid){
  try{
    const r = await api('/customers/' + cid + '/timeline');
    S.cache.custTimeline = { cid: Number(cid), rows: (r && r.rows) || [] };
  }catch(e){
    S.cache.custTimeline = { cid: Number(cid), rows: [], error: e.message };
  }
  if(S.cache.cust && S.cache.cust.id === Number(cid)) cdStreamSet();
}

/* ---------- 客户详情：项目流程与负责人（销售可指派 / 更改方案、深化） ---------- */
function custFlowCard(c){
  if(!document.getElementById('cfStyle')){
    const st = document.createElement('style'); st.id = 'cfStyle';
    st.textContent = `.cf-steps .st{min-width:0;padding:0 2px;font-size:12px}.cf-steps .st .cf-p{display:block;margin-top:2px;font-size:10.5px;color:var(--fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}.cf-steps .st .cf-p em{color:var(--warn);font-style:normal}.cf-proj{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0 0;padding-top:10px;border-top:1px solid var(--line2);font-size:13px;color:var(--fg2)}.cf-proj b{color:var(--fg)}.cf-assign{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-top:10px}.cf-assign label{display:block;font-size:12px;color:var(--fg2);margin-bottom:3px}.cf-assign>div{flex:1 1 150px;min-width:0}.qv-total{font-size:13px;font-weight:400;color:var(--fg2)}.qv-total b{color:var(--fg);font-variant-numeric:tabular-nums}.qv-a{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.cf-assign select{width:100%;height:34px;padding:0 8px;border:1px solid var(--line);border-radius:7px;background:var(--c-card);color:var(--fg)}`;
    document.head.appendChild(st);
  }
  setTimeout(() => loadCustFlow(c.id), 30);
  return `<div class="card cd-flow" id="custFlow">${loadingBox()}</div>`;
}
async function loadCustFlow(cid){
  const el = $('#custFlow'); if(!el) return;
  try{
    const r = await api('/customers/' + cid + '/flow');
    const c = S.cache.cust || {};
    const st = r.stages || [];
    const who = x => x.users.length ? esc(x.users.map(u => u.name).join(' / ')) : '<em>待安排</em>';
    const canEd = hasPerm('cust.assign_design');   // 独立权限点（2026-12-19）；后端同样按它守卫
    const isMgr = hasPerm('cust.assign') || hasPerm('user.manage');
    if(!document.getElementById('custFlow')) return;
    el.dataset.sch = r.customer.scheme_user_id ? String(r.customer.scheme_user_id) : ''; el.dataset.det = r.customer.detail_user_id ? String(r.customer.detail_user_id) : '';
    const cur = Math.max(0, st.findIndex(x => x.status === 'current'));
    const nm = v => v ? esc(v) : '<em>待安排</em>';
    const open = S.cache.cfOpen === cid;
    el.innerHTML = `<div class="cf-now"><span>进度</span><b>${esc(c.stage || '')}</b><i>${cur + 1} / ${st.length}</i></div>
      ${c.stage === '成交' && !r.order_placed_at ? ((hasPerm('cust.edit')||hasPerm('project.edit')||hasPerm('issue.handle')||hasPerm('cust.assign_design')) ? `<div style="margin:6px 0"><button class="sm pri" onclick="markOrderPlaced(${cid})">标记已下单</button><span class="hint" style="margin-left:6px">下单完成之后才能进入「生产」</span></div>` : '<div class="hint" style="margin:4px 0">尚未下单，下单完成之后才能进入「生产」</div>') : (r.order_placed_at ? `<div class="hint" style="margin:4px 0">已下单：${esc(String(r.order_placed_at).slice(0,10))}</div>` : '')}
      <div class="cf-flow lite">${st.map(x => `<div class="${x.status === 'done' ? 'd' : x.status === 'current' ? 'c' : ''}"><i></i><b>${esc(x.name)}</b></div>`).join('')}</div>
      ${r.project ? `<p class="cf-projline">交付项目「${esc(r.project.name)}」在 <b>${esc(r.project.stage || '—')}</b>${r.project.user ? '，负责人 ' + esc(r.project.user.name) : ''}</p>` : ''}
      <div class="cf-line"><span>销售 <b>${esc(ownTxt(c))}</b></span><span>方案 <b>${nm(c.scheme_user_name)}</b></span><span>深化 <b>${nm(c.detail_user_name)}</b></span>
        <button class="sm" id="cfTog" onclick="cfToggle(${cid})">${open ? '收起' : '修改'}</button></div>${dzLines(c)}
      <div id="cfEdit" class="${open ? '' : 'hide'}">
      <div class="cf-assign">
        <div><label>主阶段</label><select id="sStage" onchange="custStateDirty()">${S.stages.map(s=>`<option ${c.stage===s?'selected':''}>${s}</option>`).join('')}</select></div>
        <div><label>池状态</label><select id="sPool" onchange="custStateDirty()">${S.pools.map(s=>`<option value="${esc(s)}" ${c.pool===s?'selected':''}>${esc(poolName(s))}</option>`).join('')}</select></div>
        ${isMgr ? `<div><label>销售负责人</label><select id="sOwner" onchange="custStateDirty()"><option value="">—</option></select></div>` : ''}
        ${canEd ? `<div><label>方案负责人</label><select id="cfScheme" onchange="custStateDirty()"></select></div>
        <div><label>深化负责人</label><select id="cfDetail" onchange="custStateDirty()"></select></div>` : ''}
      </div>
      <div class="cs-save"><span id="csHint" class="hint"></span><button id="csSave" class="pri" disabled onclick="saveCustState(${cid})">保存</button></div>
      </div>`;
    if(!canEd && !isMgr) return;
    const people = S.cache.assignees || (await api('/assignees').catch(() => ({ rows: [] }))).rows || [];
    S.cache.assignees = people;
    const so = $('#sOwner');
    if(so) so.innerHTML = '<option value="">—</option>' + people.filter(x => (isSalesUser(x) && !isAdminUser(x)) || x.id === c.owner_id).map(x => `<option value="${x.id}" ${x.id === c.owner_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
    if(!canEd) return;
    // 只列对应岗位的人（v1.1）：方案负责人=方案岗，深化负责人=深化岗；当前已指派的人即使不是该岗位也保留一项
    const hitRole = (u, role, label) => (u.roles || [u.role]).includes(role) || [u.position || '', S.roles[u.role] || '', ...(u.roles || []).map(k => S.roles[k] || '')].some(t => String(t).includes(label));
    const opt = (sel, curId, role, label) => { if(!sel) return; const list = people.filter(u => hitRole(u, role, label) || Number(curId) === Number(u.id));
      sel.innerHTML = '<option value="">— 未指派（按交接自动分配）</option>' + list.map(u => `<option value="${u.id}" ${Number(curId) === Number(u.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
      if(!list.length) sel.title = '还没有' + label + '岗位的人，先到 设置 → 人员与权限 里给人设上' + label + '角色'; };
    opt($('#cfScheme'), r.customer.scheme_user_id, 'scheme', '方案'); opt($('#cfDetail'), r.customer.detail_user_id, 'detail', '深化');
  }catch(e){
    el.innerHTML = `<h3>项目进度</h3><div class="err">${esc(e.message)} <button class="sm" onclick="loadCustFlow(${cid})">重试</button></div>`;
  }
}
function cfToggle(cid){ const e = $('#cfEdit'), b = $('#cfTog'); if(!e) return; const open = e.classList.toggle('hide') === false; S.cache.cfOpen = open ? cid : 0; if(b) b.textContent = open ? '收起' : '修改'; }
async function saveCustDesign(cid){
  const body = { scheme_user_id: $('#cfScheme').value, detail_user_id: $('#cfDetail').value };
  try{
    const r = await api(`/customers/${cid}/assign-design`, { method: 'POST', body: JSON.stringify(body) });
    toast(r.changed ? '已更新：' + (r.log || []).join('；') : '没有变化');
    const el = $('#custFlow'); if(el) delete el.dataset.loaded;
    try{ S.cache.cust = (await api('/customers/' + cid)).customer; }catch(e){}
    custTab('overview');
  }catch(e){ toast(e.message, 'bad'); }
}

/* ---------- 客户详情：合同 ---------- */
function openContractModal(cid, id){
  const c = S.cache.cust || {};
  const r = id ? ((S.cache.custExtra && S.cache.custExtra.contracts) || []).find(x => Number(x.id) === Number(id)) : null;
  // v2.18：合同默认关联客户的唯一活跃项目（多项目时下拉可选），不再藏着 project_id
  const ps = (c.projects || []).filter(p => p.status === 'active' || (r && r.project_id && Number(r.project_id) === Number(p.id)));
  const pid = r && r.project_id ? Number(r.project_id) : (ps.filter(p => p.status === 'active').length === 1 ? Number(ps.find(p => p.status === 'active').id) : 0);
  openModal(`<div class="mhead"><h3>${r?'编辑合同':'新增合同'}</h3></div>
  <div class="row"><div><label>合同金额（元）*</label><input id="ctAmt" type="number" inputmode="decimal" min="0" value="${r?esc(r.amount):''}"></div>
    <div><label>签订日期 *</label><input id="ctDate" type="date" value="${esc(r?dt(r.sign_date):'')}"></div></div>
  <div class="row"><div><label>关联项目（唯一活跃项目自动选中，多项目可下拉选）</label><select id="ctProj"><option value="">—</option>${ps.map(p=>`<option value="${p.id}" ${Number(p.id)===pid?'selected':''}>${esc(p.name)}</option>`).join('')}</select></div></div>
  <label>备注</label><textarea id="ctNote" rows="2" placeholder="付款方式、优惠、特殊约定…">${esc(r?r.note||'':'')}</textarea>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveContract(${cid},${r?r.id:0})">保存</button>
  <button class="ghost" onclick="custTab('contract')">取消</button></div>`);
}
async function saveContract(cid, id){
  const amount = Number($('#ctAmt').value)||0;
  if(!(amount>0)){ toast('合同金额必须大于 0','bad'); return; }
  const sign_date = $('#ctDate').value;
  if(!sign_date){ toast('请选择签订日期','bad'); return; }
  const b = { amount, sign_date, note: ($('#ctNote').value||'').trim() };
  const pid = Number($('#ctProj').value)||0;
  b.project_id = pid || null;
  try{
    if(id) await api('/contracts/'+id, {method:'PATCH', body:JSON.stringify(b)});
    else await api('/contracts', {method:'POST', body:JSON.stringify(Object.assign({customer_id:cid, status:'draft'}, b))});
    toast(id?'已保存':'已新增合同', 'ok');
    await openCust(cid, 'contract');
  }catch(e){ toast(e.message, 'bad'); }
}
async function contractStatus(id, st){
  try{
    await api('/contracts/'+id, {method:'PATCH', body:JSON.stringify({status:st})});
    toast(st==='active'?'合同已生效':st==='done'?'合同已完成':'已更新', 'ok');
    await openCust(S.cache.cust.id, 'contract');
  }catch(e){ toast(e.message, 'bad'); }
}
function openContractCancel(cid, id, code){
  openModal(`<div class="mhead"><h3>取消合同</h3></div>
  <p class="hint" style="margin:0 0 12px">取消「${esc(code)}」后合同为终态，不能再修改。</p>
  <label>取消原因 *</label><input id="ctCancelReason" placeholder="比如：客户放弃 / 重复签订">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" onclick="doCancelContract(${cid},${id})">确认取消</button>
  <button class="ghost" onclick="custTab('contract')">返回</button></div>`);
}
async function doCancelContract(cid, id){
  const reason = ($('#ctCancelReason').value||'').trim();
  if(!reason){ toast('必须填写取消原因','bad'); return; }
  try{
    await api('/contracts/'+id, {method:'PATCH', body:JSON.stringify({status:'cancelled', cancel_reason:reason})});
    toast('合同已取消','ok'); await openCust(cid, 'contract');
  }catch(e){ toast(e.message, 'bad'); }
}
function delContract(cid, id, code){
  openModal(`<div class="mhead"><h3>删除合同</h3></div>
  <p class="hint" style="margin:0 0 12px">即将删除草稿合同「${esc(code)}」，删除后无法恢复。</p>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" onclick="doDelContract(${cid},${id})">确认删除</button>
  <button class="ghost" onclick="custTab('contract')">返回</button></div>`);
}
async function doDelContract(cid, id){
  try{ await api('/contracts/'+id, {method:'DELETE'}); toast('已删除','ok'); await openCust(cid, 'contract'); }
  catch(e){ toast(e.message, 'bad'); }
}

/* ---------- 客户详情：设计中心 ---------- */
async function openVisitModal(cid){
  await projUsers();
  const c = S.cache.cust || {};
  const us = S.cache.projUsers || [];
  openModal(`<div class="mhead"><h3>预约量房</h3></div>
  <div class="row"><div><label>量房时间 *</label><input id="mvAt" type="datetime-local"></div>
    <div><label>量房人 *</label><select id="mvUser">${us.map(u=>`<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></div></div>
  <label>量房地址</label><input id="mvAddr" value="${esc(c.address||c.community||'')}">
  <label>备注</label><textarea id="mvNote" rows="2" placeholder="联系人、上门时间、特殊要求…"></textarea>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveVisit(${cid})">保存</button>
  <button class="ghost" onclick="custTab('design')">取消</button></div>`);
}
async function saveVisit(cid){
  const at = $('#mvAt').value;
  if(!at){ toast('请选择量房时间','bad'); return; }
  const uid = Number($('#mvUser').value)||0;
  if(!uid){ toast('请选择量房人','bad'); return; }
  try{
    await api('/measure-visits', {method:'POST', body:JSON.stringify({
      customer_id:cid, visit_at:at, address:($('#mvAddr').value||'').trim(), measurer_id:uid, note:($('#mvNote').value||'').trim()
    })});
    toast('已预约量房','ok'); await openCust(cid, 'design');
  }catch(e){ toast(e.message, 'bad'); }
}
async function visitDone(id){
  try{
    await api('/measure-visits/'+id, {method:'PATCH', body:JSON.stringify({status:'done'})});
    toast('已标记完成','ok'); await openCust(S.cache.cust.id, 'design');
  }catch(e){ toast(e.message, 'bad'); }
}
async function openTaskModal(cid){
  await projUsers();
  const c = S.cache.cust || {};
  const us = S.cache.projUsers || [];
  const ps = c.projects || [];
  openModal(`<div class="mhead"><h3>新建设计任务</h3></div>
  <div class="row"><div><label>任务标题 *</label><input id="tkTitle" placeholder="如：全屋方案 V1"></div>
    <div><label>设计师 *</label><select id="tkUser">${us.map(u=>`<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></div></div>
  <div class="row"><div><label>截止日</label><input id="tkDue" type="date"></div>
    <div style="display:none"><label>关联项目（可空）</label><select id="tkProj"><option value="">—</option>${ps.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div></div>
  <label>备注</label><textarea id="tkNote" rows="2" placeholder="设计要求、客户偏好…"></textarea>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveTask(${cid})">创建</button>
  <button class="ghost" onclick="custTab('design')">取消</button></div>`);
}
async function saveTask(cid){
  const title = ($('#tkTitle').value||'').trim();
  if(!title){ toast('请填写任务标题','bad'); return; }
  const did = Number($('#tkUser').value)||0;
  if(!did){ toast('请选择设计师','bad'); return; }
  const b = { customer_id:cid, designer_id:did, title, due_at:$('#tkDue').value||null, note:($('#tkNote').value||'').trim() };
  const pid = Number($('#tkProj').value)||0;
  if(pid) b.project_id = pid;
  try{
    await api('/design-tasks', {method:'POST', body:JSON.stringify(b)});
    toast('已创建设计任务','ok'); S.cache.designOpen = 0; await openCust(cid, 'design');
  }catch(e){ toast(e.message, 'bad'); }
}
async function taskAction(id, act){
  try{
    await api('/design-tasks/'+id+'/'+act, {method:'POST', body:'{}'});
    toast('已更新','ok'); await openCust(S.cache.cust.id, 'design');
  }catch(e){ toast(e.message, 'bad'); }
}
async function toggleVersions(id){
  const el = document.getElementById('vers-'+id);
  if(!el) return;
  const show = el.style.display === 'none';
  el.style.display = show ? '' : 'none';
  S.cache.designOpen = show ? id : 0;
  if(show) await loadVersions(id);
}
async function loadVersions(id){
  const el = document.getElementById('vers-'+id);
  const box = el && el.querySelector('.vlist');
  if(!box) return;
  box.innerHTML = '<p class="hint">加载中…</p>';
  try{
    const r = await api('/design-tasks/'+id+'/versions');
    const rows = r.rows || [];
    const metas = await Promise.all(rows.map(v => api('/file?key='+encodeURIComponent(v.file_key)+'&meta=1').catch(()=>null)));
    const kind = (m) => {
      const mime = (m && m.mime) || '', name = (m && m.name) || '';
      if(/dwg|dxf/i.test(mime) || /\.(dwg|dxf)$/i.test(name)) return 'dwg';
      if(mime === 'application/pdf') return 'pdf';
      if(/^image\//.test(mime)) return 'img';
      return 'other';
    };
    box.innerHTML = rows.length ? `<table><thead><tr><th>版本</th><th>文件</th><th>时间</th><th>备注</th></tr></thead><tbody>${
      rows.map((v,i)=>{
        const m = metas[i], href = '/api/file?key='+encodeURIComponent(v.file_key);
        const k = kind(m);
        const file = k==='dwg' ? `<span class="hint">${esc((m&&m.name)||'图纸文件')}</span> <a href="${href}" download>下载</a>`
          : k==='pdf' ? `<a href="${href}" target="_blank">预览</a>`
          : k==='img' ? `<a href="${href}" target="_blank"><img class="thumb" src="${href}" alt="方案 V${v.version}"></a>`
          : `<a href="${href}" target="_blank">查看</a>`;
        return `<tr><td>V${v.version}</td><td>${file}</td>
        <td>${esc(String(v.created_at||'').replace('T',' ').slice(0,16)||'—')}</td><td>${esc(v.note||'—')}</td></tr>`;
      }).join('')
    }</tbody></table>` : '<p class="hint">还没有方案版本</p>';
  }catch(e){ box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function uploadVersion(tid, cid){
  const inp = document.getElementById('vfile-'+tid);
  const file = inp && inp.files[0];
  if(!file){ toast('请选择方案文件','bad'); return; }
  try{
    toast('上传中…');
    const fd = new FormData();
    fd.append('file', file);
    if(cid) fd.append('cid', String(cid));
    const up = await api('/upload', {method:'POST', body:fd, headers:{'x-sid':S.sid||''}});
    const noteEl = document.getElementById('vnote-'+tid);
    await api('/design-tasks/'+tid+'/versions', {method:'POST', body:JSON.stringify({file_key:up.key, note:(noteEl?noteEl.value:'').trim()})});
    toast('新版本已上传','ok');
    S.cache.designOpen = tid;
    await openCust(cid, 'design');
  }catch(e){ toast(e.message, 'bad'); }
}

function setF(k, val){
  S.cache.listFilter = S.cache.listFilter || {};
  S.cache.listFilterName = '';
  S.cache.listFilter[k] = val;
  clearTimeout(window.__ft);
  window.__ft = setTimeout(()=>{ if(S.tab==='list'){ if($('#tmChips')) teamLoad(); else viewList($('#view')); } }, 250);
}
function setRange(k){ S.cache.statFilter = Object.assign({}, S.cache.statFilter||{}, {range:k, from:'', to:''}); if(S.tab==='stats') viewStats($('#view')); else if(S.tab==='home' && $('#kbBody')) kbStatsRender(); }
function setSF(k, val){ const f=Object.assign({}, S.cache.statFilter||{}); f[k]=val; if(k==='from'||k==='to') f.range=''; S.cache.statFilter=f; if(S.tab==='stats') viewStats($('#view')); else if(S.tab==='home' && $('#kbBody')) kbStatsRender(); }

async function openNew(){
  const adm = meIsAdmin();
  if(adm && !S.cache.assignees){ try{ S.cache.assignees = (await api('/assignees')).rows || []; }catch(e){} }
  openModal(`<div class="mhead"><h3>新增客户</h3></div>
  <div class="row"><div><label>姓名 *</label><input id="nName" autofocus></div>
    <div><label>手机号</label><input id="nPhone" inputmode="tel" maxlength="11"></div>
    <div><label>渠道</label><select id="nChan">${[''].concat((S.channels&&S.channels.length)?S.channels:['验房渠道','小区渠道','设计师渠道','异业渠道','自然客流','线上渠道','老带新']).map(c=>`<option value="${esc(c)}">${c?esc(c):'—'}</option>`).join('')}</select></div></div>
  <div class="row"><div><label>小区/楼盘</label><input id="nComm"></div>
    <div><label>户型</label><input id="nType" placeholder="如 三室两厅"></div>
    <div><label>面积（㎡）</label><input id="nArea" type="number" inputmode="decimal"></div></div>
  <div class="row"><div><label>阶段</label><select id="nStage">${S.stages.map(s=>`<option>${s}</option>`).join('')}</select></div>
    <div><label>意向</label><select id="nGrade"><option value="">—</option><option>A</option><option>B</option><option>C</option></select></div>
    <div><label>${adm ? '负责人 *' : '归属'}</label><select id="nPool">${adm ? `<option value="">请选负责人</option>${ownerPickOpts().replace(/value="/g, 'value="u')}` : '<option value="">我来跟进</option>'}<option value="1">放入蓄水池（无负责人）</option></select></div></div>
  <label>产品</label>${prodPick('nProd', [])}
  <label>备注</label><textarea id="nNote" rows="2" placeholder="客户关注点、预算、特殊情况…"></textarea>
  <div id="nDup" class="err" style="display:none"></div>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="createCust()">创建</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
  window.__force = '';
}
async function createCust(){
  const body = {
    name: ($('#nName').value||'').trim(), phone: ($('#nPhone').value||'').trim(),
    channel: $('#nChan').value, community: ($('#nComm').value||'').trim(),
    house_type: ($('#nType').value||'').trim(), area: Number($('#nArea').value)||null,
    stage: $('#nStage').value, grade: $('#nGrade').value||null, to_pool: $('#nPool').value === '1',
    note: ($('#nNote').value||'').trim(), products: prodPicked('nProd')
  };
  { const pv = $('#nPool').value; if(/^u\d+$/.test(pv)) body.owner_id = Number(pv.slice(1));
    else if(meIsAdmin() && pv !== '1'){ toast('请选一位负责人，或者放进蓄水池', 'bad'); return; } }
  if(!body.name){ toast('姓名必填', 'bad'); return; }
  const fkey = body.name + '|' + body.community; if(window.__force === fkey) body.force = 1;
  if(window.__creating) return; window.__creating = true;
  const cb = document.querySelector('button[onclick="createCust()"]'); if(cb){ cb.disabled = true; cb.textContent = '创建中…'; }
  try{
    const r = await api('/customers', {method:'POST', body:JSON.stringify(body)});
    if(r.soft){ const d = $('#nDup'); d.style.display = ''; d.textContent = '可能重复：' + r.soft.name + (r.soft.community ? '（' + r.soft.community + '）' : '') + ' 已经是' + (r.soft.owner || '未分配') + '的客户。确认不是同一个人，再点「仍然创建」';
      window.__force = fkey; if(cb){ cb.disabled = false; cb.textContent = '仍然创建'; } return; }
    closeModal(); toast(body.to_pool ? '已放入蓄水池' : '已创建', 'ok'); S.dash = null;
    if(S.tab==='list') viewList($('#view')); else go('list');
    if(r.id && (!body.to_pool || hasPerm('cust.view_all'))) setTimeout(()=>openCust(r.id), 400);
  }catch(e){ toast(e.message, 'bad'); if(cb){ cb.disabled = false; cb.textContent = '创建'; } }
  finally{ window.__creating = false; }
}

async function addFollow(id){
  const content = ($('#fContent').value||'').trim();
  if(!content){ toast('跟进内容必填', 'bad'); return; }
  try{
    await api('/customers/'+id+'/followups', {method:'POST', body:JSON.stringify({
      method: $('#fMethod').value, content, next_action: ($('#fAct').value||'').trim()
    })});
    toast('已记录', 'ok');
    S.dash = null;
    await openCust(id, 'overview');
    if(S.tab==='home') viewHome($('#view')); // 刷新待办数/逾期数
  }catch(e){ toast(e.message, 'bad'); }
}
async function addQuote(id){
  const name = ($('#qName').value||'').trim(), amount = Number($('#qAmt').value)||0;
  if(!name){ toast('项目名称必填', 'bad'); return; }
  try{
    await api('/customers/'+id+'/quotes', {method:'POST', body:JSON.stringify({name, amount, qty:1, price:amount})});
    toast('已添加', 'ok'); await openCust(id); custTab('quote');
  }catch(e){ toast(e.message, 'bad'); }
}
// 照片压缩：长边不超过 maxEdge，转 JPEG。手机 4000px 原图压到 200KB 左右才传得动
function shrinkImg(file, maxEdge, q){
  return new Promise((res, rej)=>{
    if(!file) return rej(new Error('未选择照片'));
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, (maxEdge||1400)/Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width*s)), h = Math.max(1, Math.round(img.height*s));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      res(cv.toDataURL('image/jpeg', q||0.78));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('照片读不出来，换一张试试')); };
    img.src = url;
  });
}
async function upPhoto(file, cid){
  if(!file) throw new Error('未选择照片');
  if(file.size > 25*1024*1024) throw new Error('照片太大（超过 25MB）');
  const data = await shrinkImg(file, 1400, 0.78);
  const r = await api('/upload', {method:'POST', body: JSON.stringify({data, cid: cid||null})});
  return r.key;
}
async function addPay(id){
  const amount = Number($('#pAmt').value)||0;
  if(!amount){ toast('金额必填', 'bad'); return; }
  const pf = $('#pFile') && $('#pFile').files[0];
  try{
    let proof_key = null;
    if(pf){ toast('凭证上传中…'); proof_key = await upPhoto(pf, id); }
    const pj = $('#pProj') ? (Number($('#pProj').value) || 0) : 0;
    await api('/customers/'+id+'/payments', {method:'POST', body:JSON.stringify({
      amount, kind: $('#pKind').value, method: $('#pMethod').value, pay_date: cnToday(), proof_key, project_id: pj || null
    })});
    toast('已登记', 'ok'); await openCust(id); custTab('pay');
  }catch(e){ toast(e.message, 'bad'); }
}
async function addDelivery(id){
  const at = $('#dAt').value;
  if(!at){ toast('请选进场日期', 'bad'); return; }
  const df = $('#dFile') && $('#dFile').files[0];
  if(!df){ toast('现场照片必须上传', 'bad'); return; }
  try{
    toast('照片上传中…');
    const photo_key = await upPhoto(df, id);
    await api('/customers/'+id+'/deliveries', {method:'POST', body:JSON.stringify({
      at, note: ($('#dNote').value||'').trim(), photo_key
    })});
    toast('已登记', 'ok'); await openCust(id); custTab('dlv');
  }catch(e){ toast(e.message, 'bad'); }
}

/* 阶段 / 池 / 负责人改完要点「保存」才提交；保存后详情和后面的列表、看板一起刷新 */
function custStateDiff(){
  const c = S.cache.cust || {}, d = {};
  const st = $('#sStage'), pl = $('#sPool'), ow = $('#sOwner');
  if(st && st.value !== c.stage) d.stage = st.value;
  if(pl && pl.value !== c.pool) d.pool = pl.value;
  if(ow && ow.value && Number(ow.value) !== Number(c.owner_id)) d.owner_id = Number(ow.value);
  const fl = $('#custFlow'), sc = $('#cfScheme'), de = $('#cfDetail');
  if(fl && sc && sc.options.length && sc.value !== (fl.dataset.sch || '')) d.scheme = sc.value;
  if(fl && de && de.options.length && de.value !== (fl.dataset.det || '')) d.detail = de.value;
  return d;
}
function custStateDirty(){
  const n = Object.keys(custStateDiff()).length, b = $('#csSave'), h = $('#csHint');
  if(b) b.disabled = !n;
  if(h){ h.textContent = n ? '有 ' + n + ' 处改动还没保存' : ''; h.classList.toggle('warn', !!n); }
}
async function saveCustState(id){
  const d = custStateDiff(); if(!Object.keys(d).length) return;
  const b = $('#csSave'); if(b){ b.disabled = true; b.textContent = '保存中…'; }
  const done = [];
  try{
    if(d.stage != null || d.pool != null){
      const body = { reason: '详情页修改' }; if(d.stage != null) body.stage = d.stage; if(d.pool != null) body.pool = d.pool;
      await api('/customers/' + id, { method: 'PATCH', body: JSON.stringify(body) });
      if(d.stage != null) done.push('阶段'); if(d.pool != null) done.push('池状态');
    }
    if(d.owner_id != null){
      await api('/customers/' + id + '/assign', { method: 'POST', body: JSON.stringify({ owner_id: d.owner_id, reason: '详情页改负责人' }) });
      done.push('负责人');
    }
    if(d.scheme != null || d.detail != null){
      await api('/customers/' + id + '/assign-design', { method: 'POST', body: JSON.stringify({ scheme_user_id: $('#cfScheme').value, detail_user_id: $('#cfDetail').value }) });
      done.push('方案/深化负责人');
    }
    toast('已保存：' + done.join('、'), 'ok');
  }catch(e){ toast((done.length ? '已保存' + done.join('、') + '，但后面没成功：' : '') + e.message, 'bad'); }
  if(done.includes('池状态') && (d.pool === '蓄水池' || d.pool === '储备池') && !hasPerm('cust.view_all')){ closeModal(); toast('已移进' + poolName(d.pool) + '，现在不在你名下了，要拿回来到客户池里申请认领', 'ok'); custGone(); return; }
  await openCust(id); custRefreshBehind(id);
}
/* v2.10 客户移进池子、已经不在自己名下：详情关掉后把当前这一页重新取一遍数，名单 / 看板里马上没有这位客户 */
async function custGone(){ S.dash = null; S.cache.stats = null; try{ if(S.tab === 'home') await viewHome($('#view')); else if(S.tab === 'list') await viewList($('#view')); else if(S.tab === 'board') await viewBoard($('#view')); }catch(e){} }
/* 客户详情里任何一次保存成功后：把后面那一页（看板 / 团队列表）重新拉一遍数据，详情保持打开 */
let _behindT = null;
function custRefreshBehind(id){
  S.dash = null; S.cache.stats = null;
  clearTimeout(_behindT);
  _behindT = setTimeout(async () => {
    const m = $('#mask'); if(!m || !m.classList.contains('on')) return;
    if(!['home', 'list', 'board'].includes(S.tab)) return;
    const sc = document.scrollingElement, y = sc ? sc.scrollTop : 0;
    const lw = document.querySelector('.tbl-wrap'), ly = lw ? lw.scrollTop : 0;
    try{
      if(S.tab === 'home') await viewHome($('#view')); else if(S.tab === 'list') await viewList($('#view')); else await viewBoard($('#view'));
    }catch(e){}
    if(sc) sc.scrollTop = y; const lw2 = document.querySelector('.tbl-wrap'); if(lw2) lw2.scrollTop = ly;
    const cid = id || (S.cache.cust && S.cache.cust.id); if(cid) custRowMark(cid);
  }, 250);
}
async function chStage(id, st){
  try{ await api('/customers/'+id+'/stage', {method:'POST', body:JSON.stringify({to:st})});
    toast('阶段已改为「'+st+'」', 'ok'); S.dash = null; await openCust(id); custRefreshBehind(id);
  }catch(e){
    if(String(e.message).includes('原因')){ const why = prompt('改到「'+st+'」需要填写原因（跳阶 / 回退）'); if(why){ try{ await api('/customers/'+id+'/stage', {method:'POST', body:JSON.stringify({to:st, reason:why})}); toast('阶段已改为「'+st+'」', 'ok'); S.dash = null; await openCust(id); custRefreshBehind(id); }catch(e3){ toast(e3.message, 'bad'); } } }
    else toast(e.message, 'bad');
  }
}
async function chPool(id, p){
  try{ await api('/customers/'+id, {method:'PATCH', body:JSON.stringify({pool:p, reason:'详情页改池'})});
    S.dash = null;
    if((p === '蓄水池' || p === '储备池') && !hasPerm('cust.view_all')){ closeModal(); toast('已移进' + poolName(p) + '，现在不在你名下了，要拿回来到客户池里申请认领', 'ok'); custGone(); return; }
    toast('已改为「'+poolName(p)+'」', 'ok'); await openCust(id);
  }catch(e){ toast(e.message, 'bad'); }
}
async function chOwner(id, uid){
  if(!uid) return;
  // 修复（2026-12-19）：原来走 PATCH /customers/:id，后端不认 owner_id，提示「已改」实际没改；改走专用的 /assign
  const old = S.cache.cust && S.cache.cust.owner_id;
  if(Number(uid) === Number(old)) return;
  try{ await api('/customers/'+id+'/assign', {method:'POST', body:JSON.stringify({owner_id:Number(uid), reason:'详情页改负责人'})});
    toast('负责人已改', 'ok'); S.dash = null; S.cache.stats = null; await openCust(id);
  }catch(e){ toast(e.message, 'bad'); const sel = $('#sOwner'); if(sel) sel.value = old == null ? '' : String(old); }
}

async function editProfile(id, c){
  openModal(`<div class="mhead"><h3>编辑档案</h3></div>
  <div class="row"><div><label>小区/楼盘</label><input id="eComm" value="${esc(c.community||'')}"></div>
    <div><label>户型</label><input id="eType" value="${esc(c.house_type||'')}"></div>
    <div><label>面积（㎡）</label><input id="eArea" type="number" value="${c.area||''}"></div></div>
  <div class="row"><div><label>风格偏好</label><input id="eStyle" value="${esc(c.style||'')}"></div>
    <div><label>装修阶段</label><input id="eDec" value="${esc(c.decorate_stage||'')}"></div>
    <div><label>预算（元）</label><input id="eBudget" type="number" value="${c.budget||''}"></div></div>
  <div class="row"><div><label>量尺日期</label><input id="eMeasure" type="date" value="${esc(c.measure_at||'')}"></div>
    <div><label>微信</label><input id="eWechat" value="${esc(c.wechat||'')}"></div>
    <div><label>标签</label><input id="eTags" value="${esc(c.tags||'')}"></div></div>
  <div class="row" style="align-items:flex-start"><div><label>渠道</label><select id="eChan" data-o="${esc(c.channel||'')}">${chanOpts(c.channel)}</select></div>
    <div style="flex:2"><label>产品</label>${prodPick('eProd', prodsOf(c))}</div></div>
  <label>备注</label><textarea id="eNote" rows="2">${esc(c.note||'')}</textarea>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveProfile(${id})">保存</button><button class="ghost" onclick="openCust(${id})">取消</button></div>`);
}
const chanOpts = cur => [...new Set([''].concat(S.channels||[], cur ? [cur] : []))].map(x=>`<option value="${esc(x)}"${x===(cur||'')?' selected':''}>${x?esc(x):'—'}</option>`).join('');
/* v2.13 没有「修改客户资料」权限的负责人，也能改自己客户的渠道 */
function editChan(id, cur){
  openModal(`<div class="mhead"><h3>改渠道</h3></div><label>渠道</label><select id="eChan1">${chanOpts(cur)}</select>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveChan(${id})">保存</button><button class="ghost" onclick="openCust(${id})">取消</button></div>`);
}
async function saveChan(id){
  try{ await api('/customers/'+id, {method:'PATCH', body:JSON.stringify({channel: $('#eChan1').value})}); toast('已保存', 'ok'); S.dash = null; await openCust(id); }
  catch(e){ toast(e.message, 'bad'); }
}
async function saveProfile(id){
  const body = {
    community: $('#eComm').value.trim(), house_type: $('#eType').value.trim(),
    area: Number($('#eArea').value)||null, style: $('#eStyle').value.trim(),
    decorate_stage: $('#eDec').value.trim(), budget: Number($('#eBudget').value)||null,
    measure_at: $('#eMeasure').value||null, wechat: $('#eWechat').value.trim(),
    tags: $('#eTags').value.trim(), note: $('#eNote').value.trim()
  };
  if($('#eProd') && !$('#eProd').classList.contains('pp-0')) body.products = prodPicked('eProd');
  { const ec = $('#eChan'); if(ec && ec.value !== ec.dataset.o) body.channel = ec.value; }
  try{ await api('/customers/'+id, {method:'PATCH', body:JSON.stringify(body)}); toast('已保存', 'ok'); await openCust(id); }
  catch(e){ toast(e.message, 'bad'); }
}

function delSub(cid, tbl, subId, label){
  openModal(`<div class="mhead"><h3>删除记录</h3></div>
  <p class="hint" style="margin:0 0 12px">即将删除「${esc(label)}」，删除后无法恢复。</p>
  <label>删除原因 *</label><input id="delReason" placeholder="比如：录错了 / 客户重复">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" onclick="doDelSub(${cid},'${tbl}',${subId})">确认删除</button>
    <button class="ghost" onclick="openCust(${cid})">取消</button></div>`);
}
async function doDelSub(cid, tbl, subId){
  const reason = ($('#delReason').value||'').trim();
  if(!reason){ toast('必须填写删除原因', 'bad'); return; }
  try{ await api('/customers/'+cid+'/'+tbl+'/'+subId+'?reason='+encodeURIComponent(reason), {method:'DELETE'});
    toast('已删除', 'ok'); await openCust(cid);
  }catch(e){ toast(e.message, 'bad'); }
}
function delCust(id, name){
  openModal(`<div class="mhead"><h3>删除客户</h3></div>
  <div class="err" style="margin-bottom:12px">即将删除「${esc(name)}」及其全部报价、收款、跟进、交付记录，无法恢复。</div>
  <label>删除原因 *</label><input id="delReason" placeholder="比如：客户放弃 / 重复录入">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" onclick="doDelCust(${id})">确认删除</button>
    <button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function doDelCust(id){
  const reason = ($('#delReason').value||'').trim();
  if(!reason){ toast('必须填写删除原因', 'bad'); return; }
  try{ await api('/customers/'+id+'?reason='+encodeURIComponent(reason), {method:'DELETE'});
    toast('已删除', 'ok'); closeModal(); S.dash = null; render();
  }catch(e){ toast(e.message, 'bad'); }
}

/* v2.5 两个池的操作都走 /reservoir：claim 申请认领（待通过）、cancel 撤回、approve / reject 通过或驳回、assign 直接分配、normal / invalid 公共池回正常或判无效 */
async function poolReq(b){ return await api('/reservoir', {method:'POST', body:JSON.stringify(b)}); }
async function poolAct(id, act){
  try{ await poolReq({id:Number(id), action:act});
    toast(act==='claim'?'已提交认领申请，通过后客户归你':'已处理', 'ok'); poolRefresh();
  }catch(e){ toast(e.message, 'bad'); }
}
async function poolClaimAct(kid, act){
  const b = {claim_id:Number(kid), action:act};
  if(act === 'reject'){ const v = prompt('驳回原因（可以不填）'); if(v === null) return; b.note = v.trim(); }
  try{ const r = await poolReq(b);
    toast(act==='approve' ? '已通过，客户归 ' + (r.owner || '申请人') : act==='reject' ? '已驳回' : '已撤回', 'ok'); poolRefresh();
  }catch(e){ toast(e.message, 'bad'); poolRefresh(); }
}
/* 销售岗判定（2026-12-20）：角色是 sales，或角色名/人事岗位里带「销售」（如 渠道销售）。改负责人、公共池分配只列这些人 */
// v2.12 管理员名下不能有客户：带管理员角色的账号不出现在「负责人」类下拉里（服务端也拦，这里只是不让选）
function isAdminUser(u){ return !!u && (u.admin === true || u.is_admin === 1 || u.is_admin === true || u.role === 'admin' || (u.roles || []).includes('admin') || u.username === 'admin'); }
const meIsAdmin = () => isAdminUser(S.me);
/* v2.15 「管理员同等权限」：管理员独有的事（批意向金退款、替方案/深化点已完成、门店外观）对持有这个权限的人同样放开；导入/备份/恢复仍只认管理员 */
const meTop = () => !!S.me && (S.me.role === 'admin' || S.me.role === 'owner' || (S.me.roles || []).includes('admin') || S.me.username === 'admin' || hasPerm('admin.same'));
function ownerPickOpts(){ return (S.cache.assignees || []).filter(x => !isAdminUser(x) && isSalesUser(x)).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join(''); }
function isSalesUser(u){ return (u.roles || [u.role]).includes('sales') || [u.position || '', S.roles[u.role] || '', ...(u.roles || []).map(k => S.roles[k] || '')].some(t => String(t).includes('销售')); }
async function askPoolAssign(id){
  plBackMark();
  if(!S.cache.assignees){ try{ S.cache.assignees = (await api('/assignees')).rows || []; }catch(e){} }
  const all = S.cache.resLoad || []; const us = S.cache.assignees || [];
  const sid = new Set(us.filter(u => isSalesUser(u) && !isAdminUser(u)).map(u => u.id));
  const load = (us.length && sid.size) ? all.filter(x => sid.has(x.id)) : all; // 拿不到人员名单时不过滤，避免弹窗空白
  openModal(`<div class="mhead"><h3>分配给谁</h3></div>
  <label>选一个负责人</label>
  <select id="asOwner">${load.map(x=>`<option value="${x.id}">${esc(x.name)}（在跟 ${x.n} 户）</option>`).join('')}</select>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="poolAssignGo(${id})">分配</button>
    <button class="ghost" onclick="plCancel()">取消</button></div>`);
}
async function poolAssignGo(id){
  const uid = $('#asOwner').value;
  try{ await poolReq({id:Number(id), action:'assign', owner_id:Number(uid)});
    toast('已分配', 'ok'); if(!S.cache.plBack) closeModal(); poolRefresh();
  }catch(e){ toast(e.message, 'bad'); }
}
function askPoolTag(id, tag){
  plBackMark();
  const lbl = tag==='normal'?'回正常':'判无效';
  openModal(`<div class="mhead"><h3>${lbl}</h3></div>
  <label>原因 *</label><input id="poolReason" placeholder="${tag==='normal'?'比如：客户又联系上了':'比如：电话空号 / 已在他家成交'}">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="${tag==='normal'?'pri':'danger'}" onclick="poolTagGo(${id},'${tag}')">确认</button>
    <button class="ghost" onclick="plCancel()">取消</button></div>`);
}
async function poolTagGo(id, tag){
  const reason = ($('#poolReason').value||'').trim();
  if(!reason){ toast('必须填写原因', 'bad'); return; }
  try{ await poolReq({id:Number(id), action:tag, reason});
    toast('已处理', 'ok'); if(!S.cache.plBack) closeModal(); poolRefresh();
  }catch(e){ toast(e.message, 'bad'); }
}
async function runPools(){
  try{ const r = await api('/pools/run', {method:'POST'});
    toast(`已执行：${r.warned} 个进公共池、${r.reclaimed||0} 个标记空闲`, 'ok'); S.dash = null; if(S.tab==='pool') viewPool($('#view')); else viewWarn($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}

/* ================= 头像库（管理员维护，供员工选择） ================= */
function askAddUser(){
  openModal(`<div class="mhead"><h3>增加员工</h3></div>
  <div class="row"><div><label>登录账号 *</label><input id="auName" autocapitalize="none" placeholder="拼音，如 zhaoliu"></div>
    <div><label>姓名 *</label><input id="auReal" placeholder="赵六"></div>
    </div>
  <label>角色（可多选）</label>${roleChecks([])}
  <label>初始密码（默认 123456，可改）</label><div style="display:flex;gap:8px"><input id="auPw" value="${genPw()}" style="flex:1"><button class="sm" onclick="regenPw()">随机</button><button class="sm" onclick="copyPw()">复制</button></div>
  
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="addUserGo()">创建</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
function genPw(){ return '123456'; }
function regenPw(){ const el=$('#auPw'); if(el) el.value=genPw(); }
function copyPw(){ const v=$('#auPw').value; (navigator.clipboard?navigator.clipboard.writeText(v):Promise.reject()).then(()=>toast('口令已复制','ok')).catch(()=>{ $('#auPw').select(); toast('请长按选中后复制','warn'); }); }
/* 可分配的角色：排除老板/管理员(锁定)，且只列出权限低于自己的（后端同规则，防止越权建号） */
const ROLE_RANK_FE = { sales: 1, manager: 2, owner: 3, admin: 4, hr: 3, gm: 3 };
function roleOptions(selected){
  const my = S.myrank || 0;
  return (S.rolesMeta||[]).filter(r => !r.locked && (ROLE_RANK_FE[r.key] ?? 2) < my)
    .map(r => `<option value="${r.key}"${r.key===selected?' selected':''}>${esc(r.name)}</option>`).join('');
}
/* 一个人可以有好几个角色：复选框；第一个勾选的是主角色 */
function userRoleKeys(x){ const e = (S.cache.employees || []).find(e => e.user_id === x.id); const ks = e && e.roles && e.roles.length ? e.roles : [x.role]; return [...new Set(ks)]; }
function roleChecks(cur){
  const my = S.myrank || 0, set = new Set(cur || []);
  return `<div class="rolechk">${(S.rolesMeta||[]).filter(r => !r.locked && (ROLE_RANK_FE[r.key] ?? 2) < my)
    .map(r => `<label><input type="checkbox" class="ukRole" value="${r.key}"${set.has(r.key) ? ' checked' : ''}>${esc(r.name)}</label>`).join('')}</div>`;
}
function pickedRoles(){ return [...document.querySelectorAll('.ukRole:checked')].map(x => x.value); }
/* 渠道颜色：按渠道在字典里的顺序固定取色 */
function chanHex(c){ const i = (S.channels || []).indexOf(c); return i < 0 ? '#667085' : PIE_COLORS[i % PIE_COLORS.length]; }
/* ===== v2.13 产品（客户用的是哪个厂家 / 品牌的货，可以选几个）=====
   看板上「渠道占比」和「产品占比」怎么摆：'A' = 两张卡并排（渠道 | 产品 一行，成交额排行 | 同期群转化 一行，看板多出一行）；'B' = 合成一张卡，卡片右上角点「渠道 / 产品」切换（看板高度不变）。
   选定以后改这一个字母即可；window.__kbp 只是出样张时临时切换用。 */
const KB_PROD_LAYOUT = 'A';
/* 销售自己的看板要不要也放一张「产品占比」（只算自己名下的客户）：默认不放——销售看板是干活用的，先跟谁、自己的漏斗和转化够了 */
const KB_SALES_PROD = false;
const kbProdLayout = () => (window.__kbp === 'A' || window.__kbp === 'B') ? window.__kbp : KB_PROD_LAYOUT;
const PROD_NONE = '未填';
function prodsOf(c){ if(!c) return []; let v = c.products; if(!Array.isArray(v)){ try{ v = JSON.parse(v || '[]'); }catch(e){ v = []; } } return Array.isArray(v) ? v.map(x => String(x || '').trim()).filter(Boolean) : []; }
const prodTxt = c => prodsOf(c).join('、');
/* 选产品：一排可以点亮的小按钮（多选）；字典是空的就写一句「先在设置里添加产品」。cur = 这位客户已经有的（字典里删掉的老值也留着能看到） */
function prodPick(id, cur){
  cur = cur || []; const dict = S.products || [], all = dict.concat(cur.filter(x => !dict.includes(x)));
  if(!all.length) return `<div class="pp pp-0" id="${id}">先在设置里添加产品</div>`;
  return `<div class="pp" id="${id}" role="group" aria-label="产品">${all.map(p => `<button type="button" class="pp-c${cur.includes(p) ? ' on' : ''}" data-v="${esc(p)}" aria-pressed="${cur.includes(p)}" onclick="this.classList.toggle('on');this.setAttribute('aria-pressed',this.classList.contains('on'))">${esc(p)}</button>`).join('')}</div>`;
}
const prodPicked = id => [...document.querySelectorAll('#' + id + ' .pp-c.on')].map(b => b.dataset.v);
/* 设置 → 规则 里的产品字典：一行一个，能改名、上移下移、删除、添加 */
function prodEdInit(){ S.cache.prodEd = (S.products || []).map(p => ({ o: p, v: p })); return ''; }
function prodEdHtml(){ const a = S.cache.prodEd || [];
  return a.length ? a.map((x, i) => `<div class="pd-r"><input value="${esc(x.v)}" maxlength="20" placeholder="厂家或品牌名" aria-label="第 ${i + 1} 个产品" oninput="S.cache.prodEd[${i}].v=this.value"><button type="button" class="sm ghost" ${i ? '' : 'disabled'} onclick="prodEdMove(${i},-1)" aria-label="上移">↑</button><button type="button" class="sm ghost" ${i < a.length - 1 ? '' : 'disabled'} onclick="prodEdMove(${i},1)" aria-label="下移">↓</button><button type="button" class="sm ghost pd-x" onclick="prodEdDel(${i})">删除</button></div>`).join('') : `<div class="pd-0">还没有产品，点下面「添加产品」</div>`; }
function prodEdPaint(){ const b = $('#setProd'); if(b) b.innerHTML = prodEdHtml(); }
function prodEdAdd(){ const a = S.cache.prodEd || (S.cache.prodEd = []); if(a.length >= 50){ toast('产品最多 50 个', 'bad'); return; } a.push({ o: null, v: '' }); prodEdPaint(); const ins = document.querySelectorAll('#setProd input'); if(ins.length) ins[ins.length - 1].focus(); }
function prodEdMove(i, d){ const a = S.cache.prodEd || [], j = i + d; if(j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; prodEdPaint(); }
function prodEdDel(i){ (S.cache.prodEd || []).splice(i, 1); prodEdPaint(); }
/* 看板：产品占比。和渠道占比是同一批客户（同样的查看范围、同样的时间、不算无效）；一位客户选了几个产品，每个产品各算一次；没选的归「未填」（灰色）。
   点一个产品 → 去团队页按这个产品筛（带上同样的录入时间），名单条数 = 图上的数。 */
function kbProdCard(s, headHtml){
  let list = (s.prods || []).map(x => ({ name: x.p, n: Number(x.n) || 0, win: Number(x.win) || 0, none: !!x.none || x.p === PROD_NONE })).filter(x => x.n > 0);
  list.sort((a, b) => (a.none - b.none) || (b.n - a.n));
  { const real = list.filter(x => !x.none), none = list.filter(x => x.none);
    if(real.length > 7){ const rest = real.slice(6); list = real.slice(0, 6).concat([{ name: '其他', n: rest.reduce((t, x) => t + x.n, 0), win: rest.reduce((t, x) => t + x.win, 0), other: 1 }], none); } }
  const total = list.reduce((t, x) => t + x.n, 0);
  const head = headHtml || `<h3>产品占比与成交率</h3>`;
  if(!total) return `<div class="card kb-chan kb-prod">${head}${emptyBox('所选时间内还没有客户')}</div>`;
  const R = 44, CC = 2 * Math.PI * R, gap = list.length > 1 ? 1.6 : 0; let off = 0, ci = 0;
  const go = x => x.other ? `pieHi(this,2)` : `prodGo(this.dataset.name || this.getAttribute('data-name'))`;
  list.forEach(x => { x._c = (x.none || x.other) ? '#98a2b3' : PIE_COLORS[ci++ % PIE_COLORS.length]; x._p = Math.round(x.n / total * 1000) / 10; });
  const segs = list.map((x, i) => { const full = CC * x.n / total, len = Math.max(0.8, full - gap);
    const hh = `<circle class="pseg" data-i="${i}" data-name="${esc(x.name)}" cx="60" cy="60" r="${R}" stroke="${x._c}" stroke-dasharray="${len.toFixed(2)} ${(CC - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" style="animation-delay:${(i * 0.07).toFixed(2)}s" onmouseenter="pieHi(this)" onmouseleave="pieHi(this,1)" onclick="${go(x)}"></circle>`;
    off += full; return hh; }).join('');
  const best = Math.max(0, ...list.filter(x => !x.none).map(x => kbPct(x.win, x.n)));
  const validN = Math.max(0, ((s.amt || {}).n || 0) - ((((s.pools || []).find(x => x.pool === '无效')) || {}).n || 0));
  return `<div class="card kb-chan kb-prod">${head}<div class="pie pie-wide" data-total="${validN}" data-tl="有效客户" data-unit=" 户">
    <div class="pw"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="${R}" fill="none" stroke="#eef1f6" stroke-width="18"></circle>${segs}</svg>
      <div class="pc"><b>${validN}</b><span>有效客户</span></div></div>
    <div class="pl ct ctm"><div class="ct-h"><i></i><span>产品</span><span>客户</span><span>占比</span><span class="cx"></span><span class="cx"></span><span class="cx2"></span><span>成交率</span></div>
    ${list.map((x, i) => { const wr = kbPct(x.win, x.n);
      return `<div class="pr${x.other ? '' : ' pr-go'}" data-i="${i}" data-n="${x.n}" data-p="${x._p}" data-name="${esc(x.name)}" data-c="${x._c}" onmouseenter="pieHi(this)" onmouseleave="pieHi(this,1)" onclick="${go(x)}"${x.other ? '' : ` role="button" tabindex="0" onkeydown="if(event.key==='Enter')prodGo(this.dataset.name)"`}><i style="background:${x._c}"></i><span class="pn">${esc(x.name)}</span><span class="cn">${x.n} 户</span><b>${x._p}%</b><span class="cn cx"></span><span class="cn cx"></span><span class="cn cx2"></span><span class="cr"><svg class="mr" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="#e8ebf0" stroke-width="4"></circle>${wr > 0 ? `<circle cx="10" cy="10" r="7" fill="none" stroke="#2563eb" stroke-width="4" pathLength="100" stroke-dasharray="${Math.min(100, wr)} 100" transform="rotate(-90 10 10)"></circle>` : ''}</svg><em class="${wr && wr === best && !x.none ? 'top' : ''}">${wr}%</em></span></div>`; }).join('')}</div>
  </div></div>`;
}
function prodGo(name){
  if(!name || !navTabs().some(x => x[0] === 'list')) return;
  const rg = ((S.cache.kbS || {}).range) || {}, f = { product: name };
  if(rg.from) f.from = rg.from; if(rg.to) f.to = rg.to;
  S.cache.listFilter = f; S.cache.listFilterName = ''; S.cache.teamQ = '';
  if(window.kfTipHide) kfTipHide();
  go('list'); S.cache.autoDock = false;
}
/* 排法 B：渠道 / 产品合成一张卡，右上角切换 */
function kbShareCard(s){
  const tab = S.cache.kbShareTab === 'prod' ? 'prod' : 'chan';
  const head = `<h3>${tab === 'prod' ? '产品' : '渠道'}占比与成交率<span class="kb-tabs" role="tablist"><button type="button" role="tab" aria-selected="${tab === 'chan'}" class="${tab === 'chan' ? 'on' : ''}" onclick="kbShareTab('chan')">渠道</button><button type="button" role="tab" aria-selected="${tab === 'prod'}" class="${tab === 'prod' ? 'on' : ''}" onclick="kbShareTab('prod')">产品</button></span></h3>`;
  return (tab === 'prod' ? kbProdCard(s, head) : kbChanCard(s, true, head)).replace('class="card kb-chan', 'id="kbShare" class="card kb-chan');
}
function kbShareTab(k){ S.cache.kbShareTab = k; const el = document.getElementById('kbShare'); if(el && S.cache.kbS) el.outerHTML = kbShareCard(S.cache.kbS); }
function teamRangeClr(){ const f = S.cache.listFilter || {}; delete f.from; delete f.to; S.cache.listFilterName = ''; if(S.tab === 'list') viewList($('#view')); }
function chanTag(c){ return c ? `<span class="chan ck" style="--ck:${chanHex(c)}">${esc(c)}</span>` : '<span class="hint">—</span>'; }
async function addUserGo(){
  const username = ($('#auName').value||'').trim().toLowerCase(), name = ($('#auReal').value||'').trim();
  const pw = ($('#auPw').value||'').trim();
  const roles = pickedRoles(), role = roles[0] || '';
  if(!username||!name){ toast('账号和姓名都要填', 'bad'); return; }
  if(pw.length<6){ toast('密码至少 6 位', 'bad'); return; }
  if(!role){ toast('请选择角色（当前账号可分配的角色为空，请先在角色权限里配置）', 'bad'); return; }
  const btn = [...document.querySelectorAll('#modal button')].find(b=>b.textContent.trim()==='创建');
  if(btn) btn.disabled = true;
  try{ const r = await api('/users', {method:'POST', body:JSON.stringify({username, name, role, password:pw})});
    if(roles.length > 1 && r && r.id) await api('/users/'+r.id, {method:'PATCH', body:JSON.stringify({roles})});
    S.cache.assignees = null;
    toast('已创建：' + username + '（初始密码 ' + pw + '）', 'ok'); closeModal();
    try{ await refreshMeta(); }catch(e){}
    viewAdmin($('#view'));
  }catch(e){
    toast(e.message === '请先登录' ? '登录已过期，请重新登录后再操作' : e.message, 'bad');
    if(btn) btn.disabled = false;
  }
}

function askEditUser(id, username, name, role){
  openModal(`<div class="mhead"><h3>编辑 ${esc(username)}</h3></div>
  <label>姓名</label><input id="euName" value="${esc(name)}">
  <label>角色（可多选）</label>${roleChecks(String(role||'').split(',').filter(Boolean))}
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="editUserGo(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function editUserGo(id){
  const roles = pickedRoles(); if(!roles.length){ toast('至少选一个角色', 'bad'); return; }
  try{ await api('/users/'+id, {method:'PATCH', body:JSON.stringify({name:$('#euName').value.trim(), roles})});
    S.cache.assignees = null;
    toast('已保存', 'ok'); closeModal(); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
function askResetPw(id, username){
  openModal(`<div class="mhead"><h3>修改 ${esc(username)} 的密码</h3></div>
  <label>新密码（至少 6 位）</label><input id="rpPw" value="${genPw()}">
  
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="resetPwGo(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function resetPwGo(id){
  const pw = ($('#rpPw').value||'').trim();
  if(pw.length < 6){ toast('密码至少 6 位', 'bad'); return; }
  try{ await api('/users/'+id+'/password', {method:'POST', body:JSON.stringify({password:pw})});
    toast('密码已修改', 'ok'); closeModal();
  }catch(e){ toast(e.message, 'bad'); }
}
function userOpts(exclude){
  return (S.cache.admUsers||[]).filter(x=>x.active && x.id!==exclude && !isAdminUser(x))
    .map(x=>`<option value="${x.id}">${esc(x.name)}（现有 ${x.cust_n||0} 户）</option>`).join('');
}
/* 停用/删除前先交接客户 */
function askToggleUser(id, active, username, n){
  if(active && n>0){
    openModal(`<div class="mhead"><h3>停用 ${esc(username)}</h3></div>
    <p class="hint" style="margin-top:4px">名下还有 ${n} 户正常客户，停用前先转给别人，不然会变成没人跟的单。</p>
    <label>转给谁</label><select id="hUser">${userOpts(id)}</select>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="toggleUser(${id},1,'${esc(username)}',${n})">停用并交接</button>
    <button class="ghost" onclick="closeModal()">取消</button></div>`);
    return;
  }
  toggleUser(id, active, username, n);
}
async function toggleUser(id, active, username, n){
  const body = {active: active?0:1};
  if(active && n>0){ const el=$('#hUser'); if(!el){ askToggleUser(id,active,username,n); return; } body.owner_id = Number(el.value)||0; }
  try{ const r = await api('/users/'+id, {method:'PATCH', body:JSON.stringify(body)});
    toast((active?'已停用 ':'已启用 ')+username+(r.moved?`，${r.moved} 户已交接`:''), 'ok'); closeModal(); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
function askDelUser(id, username, n){
  if(n>0){
    openModal(`<div class="mhead"><h3>删除 ${esc(username)}</h3></div>
    <p class="hint" style="margin-top:4px">名下还有 ${n} 户正常客户，删号前先转给别人。</p>
    <label>转给谁</label><select id="hUser">${userOpts(id)}</select>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" onclick="delUser(${id},'${esc(username)}',true)">删除并交接</button>
    <button class="ghost" onclick="closeModal()">取消</button></div>`);
    return;
  }
  delUser(id, username, false);
}
async function delUser(id, username, viaModal){
  if(!confirm('确定删除账号 '+username+'？')) return;
  const body = {};
  if(viaModal && $('#hUser')) body.owner_id = Number($('#hUser').value)||0;
  try{ const r = await api('/users/'+id, {method:'DELETE', body:JSON.stringify(body)});
    toast('已删除'+(r.moved?`，${r.moved} 户转给 ${r.to}`:''), 'ok'); closeModal(); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
function askPassword(mine, force){
  openModal(`<div class="mhead"><h3>${force ? '请先修改初始密码' : '改密码'}</h3></div>
  ${force ? '<p class="hint" style="margin:0 0 8px">现在用的还是初始密码，改完才能继续使用系统。</p>' : ''}
  <label for="opPw">原密码</label><input id="opPw" type="password" autocomplete="current-password">
  <label for="npPw">新密码</label><input id="npPw" type="password" autocomplete="new-password">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="changePw(${force ? 1 : 0})">确认修改</button>${force ? '' : '<button class="ghost" onclick="closeModal()">取消</button>'}</div>`);
  setTimeout(() => { const e = document.getElementById('opPw'); if(e) e.focus(); }, 30);
}
async function changePw(force){
  try{ await api('/me/password', {method:'POST', body:JSON.stringify({old_password:$('#opPw').value, new_password:$('#npPw').value})});
    toast('密码已修改', 'ok');
    if(force){ closeModal(); setTimeout(() => location.reload(), 300); return; }
    closeModal();
  }catch(e){ toast(e.message, 'bad'); }
}
async function saveSettings(){
  const ch = ($('#setCh').value||'').split(/[\n,，]+/).map(x=>x.trim()).filter(Boolean);
  if(!ch.length){ toast('渠道至少留一个', 'bad'); return; }
  const pe = (S.cache.prodEd || []).map(x => ({ o: x.o, v: String(x.v || '').trim() })).filter(x => x.v), pn = pe.map(x => x.v);
  { const dupName = pn.find((x, i) => pn.indexOf(x) !== i); if(dupName){ toast('产品名重复了：' + dupName, 'bad'); return; }
    if(pn.includes(PROD_NONE)){ toast('「未填」不能当产品名', 'bad'); return; } }
  const num = (q, name, lo, hi, def, int) => { const raw = String(($(q)||{}).value||'').trim(); if(raw==='') return def; const n = Number(raw);
    if(!Number.isFinite(n) || n < lo || n > hi || (int && !Number.isInteger(n))){ toast('「' + name + '」要填 ' + lo + (hi >= 1e12 ? ' 以上的数' : '–' + hi + ' 的整数'), 'bad'); const e = $(q); if(e) e.focus(); throw 0; } return n; };
  let v; try{ v = { goal: num('#setGoal','本月销售目标',0,1e12,0,false), goal_new: num('#setGoalNew','本月新增客户目标',0,99999,0,true), follow_days_first: num('#setF1','新客户几天内要写第一条跟进',1,30,3,true), follow_days_next: num('#setF2','每次跟进后几天内要再跟进',1,90,7,true), pool_days_warn: num('#setWarn','几天不跟进自动进公共池',1,60,8,true),
    pool_days_reclaim: num('#setRec','公共池空闲多少天标红',1,120,14,true), claim_max: num('#setCap','每人最多持有多少户',0,999,0,true) }; }catch(e){ return; }
  { const fmax = Math.max(v.follow_days_first, v.follow_days_next); if(v.pool_days_warn <= fmax){ toast('「几天不跟进自动进公共池」要比跟进期限（' + fmax + ' 天）大，至少填 ' + (fmax + 1), 'bad'); const e = $('#setWarn'); if(e) e.focus(); return; } }
  try{ await api('/settings', {method:'POST', body:JSON.stringify({
      ...v, channels: ch, products: pn, products_rename: pe.filter(x => x.o && x.o !== x.v).map(x => [x.o, x.v])
  })}); S.channels = ch; S.products = pn; toast('规则已保存', 'ok'); S.dash = null; viewAdmin($('#view')); }
  catch(e){ toast(e.message, 'bad'); }
}
/* 头像功能已移除：person 仅输出姓名（保留函数名以兼容调用点） */
function avatar(){ return ''; }
function person(name){
  if(!name) return '<span class="hint">—</span>';
  return '<span class="psn">'+esc(name)+'</span>';
}
const ROLE_TPL_OPTS = [['','默认(按角色标识)'],['sales','销售工作台'],['scheme','方案工作台'],['detail','深化工作台'],['hw','后端工作台'],['butler','交付工作台'],['finance','财务工作台'],['hr','人事工作台'],['manager','店长/管理台']];
const ROLE_STG_OPTS = [['','不指定'],['sales','销售（待交接）'],['scheme','方案（方案阶段）'],['detail','深化（深化/图纸/下单）'],['hw','后端（待到货/已到货）'],['butler','交付（安装/验收）']];
const roleOptHtml = (opts, cur) => opts.map(([v,t])=>'<option value="'+v+'" '+(v===(cur||'')?'selected':'')+'>'+esc(t)+'</option>').join('');
function askAddRole(){
  openModal(`<div class="mhead"><h3>新建角色</h3></div>
  <label>角色名称 *</label><input id="nrName" placeholder="如 项目经理">
  <label>英文标识 *</label><input id="nrKey" placeholder="如 butler" autocapitalize="none">
  <label style="margin-top:8px">工作台模板（首页待办按哪个岗位的模板显示）</label><select id="nrTpl">${roleOptHtml(ROLE_TPL_OPTS,'')}</select>
  <label>流程阶段默认岗位（可作为哪个流程阶段的默认匹配岗位）</label><select id="nrStg">${roleOptHtml(ROLE_STG_OPTS,'')}</select>
  <p class="hint" style="margin-top:8px">创建后去「分配权限」勾选该角色能用的功能。</p>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="addRoleGo()">创建</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function addRoleGo(){
  const name = ($('#nrName').value||'').trim(), key = ($('#nrKey').value||'').trim().toLowerCase();
  if(!name||!key){ toast('名称和标识都要填', 'bad'); return; }
  try{ await api('/roles', {method:'POST', body:JSON.stringify({name, key, template:$('#nrTpl').value||'', workflow_role:$('#nrStg').value||''})});
    toast('已创建', 'ok'); closeModal(); await refreshMeta(); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
async function askPermRole(key){
  let cur = [], r0 = null;
  try{ const r = await api('/roles/'+key); cur = Object.keys(r.perms||{}).filter(k=>(r.perms||{})[k]); r0 = r.role; }catch(e){}
  const groups = {};
  (S.permDef||[]).forEach(p=>{ (groups[p.group||'其他'] = groups[p.group||'其他']||[]).push(p); });
  const isCustom = r0 && !r0.builtin;
  openModal(`<div class="mhead"><h3>分配权限 · ${esc(S.roles[key]||key)}</h3></div>
  ${isCustom?`<div class="row"><div><label>工作台模板</label><select id="prTpl">${roleOptHtml(ROLE_TPL_OPTS, r0.template||'')}</select></div>
  <div><label>流程阶段默认岗位</label><select id="prStg">${roleOptHtml(ROLE_STG_OPTS, r0.workflow_role||'')}</select></div></div>`:''}
  <div class="perms">${Object.entries(groups).map(([g,ps])=>`<div class="pg"><div class="pgt">${esc(g)}</div>
    ${ps.map(p=>`<label class="pn"><input type="checkbox" value="${p.key}" ${cur.includes(p.key)?'checked':''} ${p.key==='admin.same' && !meIsAdmin()?'disabled':''}>
      <span><b>${esc(p.name)}</b>${p.desc?`<i>${esc(p.desc)}</i>`:''}</span></label>`).join('')}</div>`).join('')}</div>
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="savePerms('${key}')">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function savePerms(key){
  const perms = [...document.querySelectorAll('.perms input:checked')].map(x=>x.value);
  const body = { perms };
  if($('#prTpl')) body.template = $('#prTpl').value;
  if($('#prStg')) body.workflow_role = $('#prStg').value;
  try{ await api('/roles/'+key, {method:'PATCH', body:JSON.stringify(body)});
    toast('权限已保存', 'ok'); closeModal(); await refreshMeta(); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
async function delRole(key, name){
  if(!confirm('确定删除角色「'+name+'」？该角色下的员工需要重新分配。')) return;
  try{ await api('/roles/'+key, {method:'DELETE'}); toast('已删除', 'ok'); await refreshMeta(); viewAdmin($('#view')); }
  catch(e){ toast(e.message, 'bad'); }
}
async function refreshMeta(){
  try{ const me = await api('/me');
    S.roles = me.roles||S.roles;
    S.rolesMeta = (me.roles_meta||[]).map(r=>({key:r.key, name:r.name, builtin:!!r.builtin,
      locked:!!r.locked, nperm:Object.keys(r.perms||{}).filter(k=>(r.perms||{})[k]).length}));
    S.permDef = (me.perm_def||[]).map(p=>({key:p.k, name:p.n, group:p.g, desc:p.d||''}));
    S.perms = Object.keys(me.my_perms||{}).filter(k=>(me.my_perms||{})[k]);
    S.template = me.my_template || null;
    S.myrank = me.my_rank||S.myrank;
  }catch(e){}
}

function dragStart(e, id){ e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed='move'; }
function dragEnd(e){}
function dragOver(e, st){ e.preventDefault(); e.currentTarget.classList.add('over'); }
async function dropStage(e, st){
  e.preventDefault(); e.currentTarget.classList.remove('over');
  const id = Number(e.dataTransfer.getData('text/plain')); if(!id) return;
  try{ await api('/customers/'+id+'/stage', {method:'POST', body:JSON.stringify({to:st})});
    toast('已移到「'+st+'」', 'ok'); S.dash = null; viewBoard($('#view'));
  }catch(e2){
    if(String(e2.message).includes('原因')){ const why = prompt('从当前阶段改到「'+st+'」需要填写原因（跳阶 / 回退）'); if(why){ try{ await api('/customers/'+id+'/stage', {method:'POST', body:JSON.stringify({to:st, reason:why})}); toast('已移到「'+st+'」', 'ok'); S.dash = null; viewBoard($('#view')); }catch(e3){ toast(e3.message, 'bad'); } } }
    else toast(e2.message, 'bad');
  }
}
function pressStart(e, id){
  window.__pt = setTimeout(()=>{ window.__pressed = true; pickStage(id); }, 550);
}
function pressEnd(){ clearTimeout(window.__pt); }

function pickStage(id){
  openModal(`<div class="mhead"><h3>改阶段</h3></div>
  <div class="stagelist">${S.stages.map((s,i)=>`<button onclick="moveStage(${id},'${s}')">
    <i style="background:${STAGEHEX[i]||'#c9cdd4'}"></i>${esc(s)}</button>`).join('')}</div>
  <div style="margin-top:14px"><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function moveStage(id, st){
  try{ await api('/customers/'+id+'/stage', {method:'POST', body:JSON.stringify({to:st})});
    toast('已移到「'+st+'」', 'ok'); closeModal(); S.dash = null; viewBoard($('#view'));
  }catch(e){
    if(String(e.message).includes('原因')){ const why = prompt('改到「'+st+'」需要填写原因（跳阶 / 回退）'); if(why){ try{ await api('/customers/'+id+'/stage', {method:'POST', body:JSON.stringify({to:st, reason:why})}); toast('已移到「'+st+'」', 'ok'); closeModal(); S.dash = null; viewBoard($('#view')); }catch(e3){ toast(e3.message, 'bad'); } } }
    else toast(e.message, 'bad');
  }
}

function exportCsv(){
  const rows = LAST_ROWS || [];
  if(!rows.length){ toast('没有可导出的数据', 'warn'); return; }
  const cols = [['name','姓名'],['phone','电话'],['community','小区'],['house_type','户型'],['area','面积'],['style','风格'],
    ['decorate_stage','装修阶段'],['budget','预算'],['channel','渠道'],['stage','阶段'],['pool','池'],['grade','意向'],
    ['owner_name','负责人'],['quote_amount','报价'],['deal_amount','成交'],['paid_amount','已收'],['next_follow_at','跟进期限'],
    ['last_follow_at','最近跟进'],['created_at','录入时间'],['measure_at','量尺'],['wechat','微信'],['tags','标签'],['note','备注'],['products','产品']];
  const csv = '\ufeff' + [cols.map(c=>c[1]).join(','), ...rows.map(r=>cols.map(c=>{
    const v = c[0]==='products' ? prodTxt(r).replace(/"/g,'""') : r[c[0]]==null?'':String(r[c[0]]).replace(/"/g,'""');
    return /[",\n]/.test(v) ? `"${v}"` : v;
  }).join(','))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
  a.download = 'keflow-客户-'+new Date().toISOString().slice(0,10)+'.csv';
  a.click(); URL.revokeObjectURL(a.href);
  toast(`已导出 ${rows.length} 条`, 'ok');
}

/* 导出 / 备份 */
function dlExport(t){ window.location.href = '/api/export?t=' + encodeURIComponent(t); }
function dlBackup(){ window.location.href = '/api/backups/latest'; }
async function doBackup(){
  try{ const r = await api('/backups', {method:'POST'}); toast('已备份 ' + Math.round((r.bytes||0)/1024) + ' KB', 'ok'); loadBk(); }
  catch(e){ toast(e.message, 'bad'); }
}
async function loadBk(){
  const el = $('#bkInfo'); if(!el) return;
  try{
    const r = await api('/backups'); const b = (r.rows||[])[0];
    el.textContent = b ? `最近备份 ${(b.at||'').slice(5,16).replace('T',' ')} · ${Math.round((b.raw||b.bytes||0)/1024)} KB · 共 ${r.rows.length} 份` : '还没有备份，点「立即备份一份」';
  }catch(e){ el.textContent = ''; }
}


/* ================= 门店外观 ================= */
const BRAND_HEX = { blue:C.pri, green:C.ok, purple:'#7c3aed', red:'#d92d20', black:'#1f2937' };
function pickColor(k){
  S.cache.color = k;
  document.querySelectorAll('.swatch').forEach(b => b.classList.toggle('on', b.dataset.c === k));
  document.body.setAttribute('data-brand', k);
}
function pickLogo(inp){
  const f = inp.files && inp.files[0]; if(!f) return;
  if(!/^image\//.test(f.type)){ toast('请选一张图片', 'bad'); return; }
  const rd = new FileReader();
  rd.onload = () => {
    const img = new Image();
    img.onload = () => {
      const SZ = 256, cv = document.createElement('canvas'); cv.width = SZ; cv.height = SZ;
      const g = cv.getContext('2d'), side = Math.min(img.width, img.height);
      g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, SZ, SZ);
      const out = cv.toDataURL('image/png');
      if(out.length > 380000){ toast('这张图太大，换一张小一点的', 'bad'); return; }
      S.cache.logo = out;
      const pv = $('#bdPvw'); if(pv) pv.innerHTML = '<img src="' + out + '" alt="">';
      toast('Logo 已选好，点「保存门店外观」生效', 'ok');
    };
    img.onerror = () => toast('这张图片读不出来，换一张试试', 'bad');
    img.src = rd.result;
  };
  rd.readAsDataURL(f);
}
function clearLogo(){
  S.cache.logo = '';
  const pv = $('#bdPvw'); if(pv) pv.innerHTML = '<svg viewBox="0 0 24 24">' + CUBE_SVG + '</svg>';
}
async function saveBrand(){
  const name = ($('#bdName').value || '').trim();
  if(!name){ toast('店名不能空着', 'bad'); return; }
  const body = { brand_name: name, brand_sub: ($('#bdSub').value || '').trim(),
    login_sub: ($('#bdLogin').value || '').trim(), brand_color: S.cache.color || 'blue' };
  if(S.cache.logo !== undefined) body.brand_logo = S.cache.logo;
  try{
    await api('/settings', { method:'POST', body: JSON.stringify(body) });
    applyBrand({ name: body.brand_name, sub: body.brand_sub, login_sub: body.login_sub,
      color: body.brand_color, logo: body.brand_logo !== undefined ? body.brand_logo : ((S.brand && S.brand.logo) || '') });
    toast('门店外观已保存', 'ok');
  }catch(e){ toast(e.message, 'bad'); }
}

/* ================= 回收站 ================= */
async function trashRestore(id){
  try{ await api('/trash/' + id + '/restore', { method:'POST' }); toast('已恢复到客户池', 'ok'); viewAdmin($('#view')); }
  catch(e){ toast(e.message, 'bad'); }
}
async function trashPurge(id){
  if(!confirm('彻底删除这条客户？连同跟进、收款、照片一起删掉，不能恢复。')) return;
  try{ await api('/trash/' + id, { method:'DELETE' }); toast('已彻底删除', 'ok'); viewAdmin($('#view')); }
  catch(e){ toast(e.message, 'bad'); }
}
async function trashRestoreBatch(batch){
  try{ const r = await api('/trash/restore-batch', { method:'POST', body: JSON.stringify({ batch }) });
    toast(`已整批恢复 ${r.n} 户`, 'ok'); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
async function trashPurgeBatch(batch){
  if(!confirm('整批彻底删除？这批客户不能恢复。')) return;
  try{ const r = await api('/trash/purge', { method:'POST', body: JSON.stringify({ batch }) });
    toast(`已彻底删除 ${r.n} 户`, 'ok'); viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}

/* ================= 清空全部数据 ================= */
function askWipe(){
  const live = (S.cache.trash && S.cache.trash.live) || {};
  const items = [['客户', live.customers], ['跟进记录', live.followups], ['收款记录', live.payments],
    ['报价明细', live.quotes], ['交付进场', live.deliveries]].filter(r => r[1]);
  openModal(`<div class="mhead"><h3 style="color:var(--bad)">清空全部数据</h3>
    <span class="hint">交店前用 · 账号和门店设置不受影响</span></div>
  <div style="background:#fff0ee;border:1px solid #ffd5d0;border-radius:10px;padding:10px 12px;font-size:12.5px;color:#8f1710;line-height:1.8">
    将清空：${items.length ? items.map(r => `${r[0]} ${r[1]} 条`).join('、') : '当前没有业务数据'}。<br>
    数据全部进回收站，30 天内可以整批恢复；旧备份会一起清掉，建议先下载一份留档。</div>
  <label>输入「清空」两个字确认</label><input id="wipeOk" autocomplete="off" placeholder="清空">
  <label>你的登录密码</label><input id="wipePw" type="password" autocomplete="current-password">
  <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
    <button class="danger" id="wipeBtn" onclick="wipeGo()" disabled>确认清空</button>
    <button class="ghost" onclick="closeModal()">取消</button>
    <button class="ghost" onclick="dlBackup()">先下载备份</button></div>
  <p class="hint" style="margin-top:10px">清空后其他人会被踢下线，你自己保持登录。</p>`);
  const sync = () => { const b = $('#wipeBtn'); if(b) b.disabled = !($('#wipeOk').value.trim() === '清空' && $('#wipePw').value); };
  $('#wipeOk').addEventListener('input', sync);
  $('#wipePw').addEventListener('input', sync);
}
async function wipeGo(){
  const btn = $('#wipeBtn'); btn.disabled = true; btn.textContent = '正在清空…';
  try{
    const r = await api('/wipe', { method:'POST', body: JSON.stringify({ confirm:'清空', password:$('#wipePw').value }) });
    closeModal(); toast(`已清空 ${r.n} 户，可在回收站整批恢复`, 'ok');
    S.dash = null; S.cache.trash = null; viewAdmin($('#view'));
  }catch(e){ toast(e.message, 'bad'); btn.disabled = false; btn.textContent = '确认清空'; }
}

/* ================= 日志筛选 / 导出 ================= */
/* 操作记录里的动作名、账号编号翻成人话（v61）：以前直接露出 assign / login / handover 和「3 → 4」这样的编号 */
const ACT_PLAIN = ['measure', 'deliver_step', 'design_done', 'design_undo', 'assign_design'];
function sysHtml(a){ return ACT_PLAIN.includes(a.action) ? esc(a.reason || '') : actFromTo(a) + (a.reason ? '（' + esc(poolSysTxt(a.reason)) + '）' : ''); }
const ACT_LABEL = { measure:'精尺', deliver_step:'交付进度', design_done:'设计完成', design_undo:'改回未完成', claim_request:'申请认领', claim_reject:'驳回认领', quote_del:'删报价', import_all:'导入全部数据', export_all:'导出全部数据', restore_snapshot:'恢复快照', assign:'改负责人', assign_design:'指派方案/深化', pool:'改客户状态', stage:'改阶段', channel:'改渠道', products:'改产品', create:'新建', edit:'修改', followup:'写跟进', quote:'报价', payment:'收款', delivery:'交付进场',
  trash:'删除（进回收站）', restore:'恢复', purge:'彻底删除', import:'批量导入', export:'导出', login:'登录', password:'改自己的密码', reset_pw:'重置密码', handover:'转交客户', archive:'停用 / 离职', delete:'删除', wipe:'清空全部数据' };
const actLabel = a => ACT_LABEL[a] || a || '';
function actVal(x, v){
  if(v == null || v === '') return '';
  if((x.action === 'assign' || x.action === 'handover') && /^\d+$/.test(String(v))){
    const u = (S.cache.assignees || []).find(u => String(u.id) === String(v)); return u ? u.name : '账号 #' + v; }
  return String(v);
}
const actFromTo = x => { const pv = v => (x.action === 'pool' || x.action === 'claim_request') ? poolName(v) : v; const a = pv(actVal(x, x.from_val)), b = pv(actVal(x, x.to_val)); return esc(a) + (b ? (a ? ' → ' : '') + esc(b) : ''); };
function logRowsHtml(rows){
  if(!rows || !rows.length) return '<p class="hint" style="padding:10px 2px">没有符合条件的记录</p>';
  return `<table class="mob"><thead><tr><th>时间</th><th>谁</th><th>动作</th><th>从→到</th><th>原因</th></tr></thead><tbody>
  ${rows.map(x => `<tr><td data-l="时间" class="hint">${esc((x.at||'').slice(5,16).replace('T',' '))}</td>
    <td data-l="谁">${esc(x.actor_name||'')}</td><td data-l="动作">${esc(actLabel(x.action))}</td>
    <td data-l="从→到">${actFromTo(x)}</td>
    <td data-l="原因" class="hint">${esc(poolSysTxt(x.reason))}</td></tr>`).join('')}</tbody></table>`;
}
function logQS(){
  const f = S.logF || {}, q = new URLSearchParams();
  Object.keys(f).forEach(k => { if(f[k]) q.set(k, f[k]); });
  return q.toString();
}
function admLogSet(k, v){ S.logF = S.logF || {}; S.logF[k] = v || ''; admLogLoad(); }
function admLogClear(){
  S.logF = {};
  ['lfActor','lfAction','lfQ','lfFrom','lfTo'].forEach(i => { const el = $('#'+i); if(el) el.value = ''; });
  admLogLoad();
}
async function admLogLoad(){
  try{
    const a = await api('/audit' + (logQS() ? '?' + logQS() : ''));
    const box = $('#logBox'); if(box) box.innerHTML = logRowsHtml(a.rows);
    const m = $('#logMeta'); if(m) m.textContent = `共 ${a.total} 条`;
  }catch(e){ toast(e.message, 'bad'); }
}
function dlAudit(){ const q = logQS(); window.location.href = '/api/audit/export' + (q ? '?' + q : ''); }

/* 第三批：提醒铃铛 / 批量导入 */

/* ---------- 提醒铃铛 ---------- */
/* 提醒补丁：铃铛用自己的一份数据 S.bell。以前借用 S.dash，别的页面保存后一清 S.dash，红点就变成 0，
   要整页刷新才回来；现在 /dashboard 每取到一次就记一份，保存客户 / 池子 / 收款之后自己重取，另外每 5 分钟取一次。 */
function bellSrc(){ return S.bell || S.dash || {}; }
let _bellBusy = null, _bellT = null;
function bellRefresh(){
  if (_bellBusy) return _bellBusy;
  _bellBusy = (async () => { try { await api('/dashboard'); } catch (e) {} _bellBusy = null; paintBell(); })();
  return _bellBusy;
}
function bellSoon(ms){ clearTimeout(_bellT); _bellT = setTimeout(bellRefresh, ms == null ? 900 : ms); }
/* 每组真正有多少位（服务器给的 bellN）；名单本身最多列 30 位 */
function bellNums(d){
  const od = d.overdue || [], td = d.todoDue || [], sq = d.staleQuote || [], rc = d.receivable || [], bn = d.bellN || {};
  const num = (v, list) => Math.max(Number(v) || 0, list.length);
  return { od: num(bn.overdue, od), td: num(bn.today, td), sq: num(bn.stale, sq), rc: num(bn.recv, rc) };
}
function bellGroups(){
  const d = bellSrc();
  dashNoFollow(d);
  const od = d.overdue || [], td = d.todoDue || [], sq = d.staleQuote || [], rc = d.receivable || [], N = bellNums(d);
  const g = [];
  if (od.length) g.push({ t: '逾期未跟进', c: 'var(--bad)', tab: 'follow', n: N.od, items: od.map(x => ({ id: x.id, name: x.name,
    sub: `${dt(x.next_follow_at)} 到期 · ${x.stage || ''}${x.owner_name ? ' · ' + x.owner_name : ''}` })) });
  if (td.length) g.push({ t: '今天要跟进', c: 'var(--acc)', tab: 'follow', n: N.td, items: td.map(x => ({ id: x.id, name: x.name,
    sub: `${x.stage || ''}${x.owner_name ? ' · ' + x.owner_name : ''}` })) });
  if (sq.length) g.push({ t: '报价超 7 天未签', c: 'var(--warn)', n: N.sq, items: sq.map(x => ({ id: x.id, name: x.name,
    sub: `报价 ¥${money(x.quote_amount)}${x.owner_name ? ' · ' + x.owner_name : ''}` })) });
  if (rc.length) g.push({ t: '应收未收', c: C.violet, tab: 'pay', n: N.rc, items: rc.map(x => ({ id: x.id, name: x.name,
    sub: `还差 ¥${money(x.due != null ? x.due : (x.deal_amount || 0) - (x.paid_amount || 0))}` })) });
  return g;
}
function bellCount(){
  const d = bellSrc(); dashNoFollow(d);
  const N = bellNums(d);
  return N.od + N.sq + N.rc;
}
function paintBell(){
  const b = document.getElementById('bellN');
  if (!b) return;
  if (!S.bell && !S.dash) { bellRefresh(); return; }            // 还没有数据：先去取，别把红点抹成 0
  if (S.bell && Date.now() - (S.bellAt || 0) > 300000) { S.bellAt = Date.now(); bellSoon(0); }   // 页面一直开着：5 分钟取一次
  const n = bellCount();
  b.textContent = n > 99 ? '99+' : n;
  b.classList.toggle('zero', !n);
}
const MHEAD_X = `<button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()" aria-label="关闭">✕</button>`;
async function openBell(){
  await bellRefresh();                                            // 每次打开都取最新的
  const g = bellGroups();
  const n = bellCount();
  openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="display:flex;align-items:center;gap:8px;margin:0;min-width:0">提醒
      <span class="hint" style="font-weight:400">${n ? n + ' 项要处理' : '今天都清空了'}</span></h3>${MHEAD_X}</div>
    ${g.length ? g.map(x => `<div class="bsec"><h4><i style="background:${x.c}"></i>${x.t}<span class="hint" style="font-weight:400">${x.n > x.items.length ? `${x.n} 位，先列最急的 ${x.items.length} 位` : x.items.length}</span></h4>
      ${x.items.map(it => `<button class="blt" onclick="closeModal();openCust(${it.id},'${x.tab||""}')"><b>${esc(it.name)}</b><span>${esc(it.sub)}</span></button>`).join('')}</div>`).join('')
    : `<p class="hint" style="padding:14px 0 6px">没有逾期、没有拖着的报价、没有欠款，今天挺清爽。</p>`}
    <div style="margin-top:16px;display:flex;gap:8px">
      <button class="sm pri" onclick="closeModal();go('home')">去看板</button>
      ${tabOn('warn') ? `<button class="sm" onclick="closeModal();go('warn')">看公共池</button>` : (kbPoolOn() ? `<button class="sm" onclick="closeModal();go('home');setTimeout(kbPoolFocus,900)">看公共池</button>` : '')}
    </div>`);
}

/* ---------- 批量导入 ---------- */
let IMP_ROWS = null;
const IMP_MAP = {
  '姓名': 'name', '客户': 'name', '客户姓名': 'name', 'name': 'name',
  '电话': 'phone', '手机': 'phone', '手机号': 'phone', '联系电话': 'phone', '电话/微信': 'phone', 'phone': 'phone',
  '小区': 'community', '楼盘': 'community', '小区/楼盘': 'community', '小区名称': 'community', 'community': 'community',
  '地址': 'address', '详细地址': 'address', 'address': 'address',
  '渠道': 'channel', '来源': 'channel', 'channel': 'channel',
  '阶段': 'stage', '当前阶段': 'stage', 'stage': 'stage',
  '意向': 'grade', '意向等级': 'grade', '等级': 'grade', 'grade': 'grade',
  '户型': 'house_type', '面积': 'area', '风格': 'style', '预算': 'budget', '微信': 'wechat', '备注': 'note', 'note': 'note'
};
function parseCsvText(t) {
  t = String(t || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const first = (t.split('\n')[0] || '');
  const tabs = (first.match(/\t/g) || []).length, commas = (first.match(/,/g) || []).length;
  const delim = tabs > commas ? '\t' : (commas === 0 && first.includes(';') ? ';' : ',');
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); cur = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; }
    else cur += ch;
  }
  row.push(cur); if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}
function parseImp(t) {
  const raw = parseCsvText(t);
  if (raw.length < 2) return { rows: [], bad: 0, msg: '至少要有一行表头 + 一行数据' };
  const head = raw[0].map(h => String(h || '').trim().replace(/\s+/g, ''));
  const keys = head.map(h => IMP_MAP[h] || IMP_MAP[h.toLowerCase()] || '');
  if (!keys.includes('name')) return { rows: [], bad: 0, msg: '第一行（表头）里找不到「姓名」列' };
  const rows = [];
  for (let i = 1; i < raw.length; i++) {
    const o = {}; keys.forEach((k, j) => { if (k) o[k] = String(raw[i][j] || '').trim(); });
    rows.push(o);
  }
  return { rows, bad: rows.filter(r => !r.name).length, msg: '' };
}
async function askImport() {
  IMP_ROWS = null;
  if(meIsAdmin() && !S.cache.assignees){ try{ S.cache.assignees = (await api('/assignees')).rows || []; }catch(e){} }
  openModal(`<div class="mhead"><h3>批量导入客户</h3>
    <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button></div>
    <p class="hint" style="line-height:1.8;margin:0 0 12px">Excel 里「另存为 → CSV」后选文件；也可以直接在 Excel 里选中整块（含表头）复制，粘贴到下面的框里。第一行必须是表头，至少要有<b>「姓名」</b>列。</p>
    <div class="row"><div><label>选择 CSV 文件</label><input type="file" id="impFile" accept=".csv,.txt,text/csv" onchange="impFile(this)"></div>
      <div class="btncell"><button class="sm" onclick="dlImportTpl()">下载模板</button></div></div>
    ${meIsAdmin() ? `<label>这批客户归谁 *</label><select id="impOwner"><option value="">请选负责人</option>${ownerPickOpts()}</select>` : ''}
    <label>或粘贴表格内容</label>
    <textarea id="impText" placeholder="姓名,电话,小区,渠道,阶段,意向,备注" oninput="impPreview()" style="min-height:110px"></textarea>
    <p class="hint" style="margin-top:8px">可用列：姓名、电话、小区、地址、渠道、阶段、意向(A/B/C)、户型、面积、风格、预算、微信、备注。电话重复的会跳过并提示，不会覆盖已有客户。</p>
    <div id="impPrev" style="margin-top:12px"></div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" id="impGo" onclick="importGo()">确认导入</button>
      <button class="ghost" onclick="closeModal()">取消</button></div>`);
}
function dlImportTpl() {
  const csv = '\uFEFF姓名,电话,小区,渠道,阶段,意向,备注\r\n张三,13800001111,某某小区,自然客流,意向,A,朋友介绍\r\n李四,13800002222,另一小区,线上渠道,提案,B,\r\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'keflow-客户导入模板.csv'; a.click(); URL.revokeObjectURL(a.href);
}
function impFile(inp) {
  const f = inp.files && inp.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => { const el = document.getElementById('impText'); if (el) el.value = String(rd.result || ''); impPreview(); };
  rd.readAsText(f, 'utf-8');
}
function impPreview() {
  const box = document.getElementById('impPrev'); if (!box) return;
  const p = parseImp((document.getElementById('impText') || {}).value || '');
  IMP_ROWS = p.rows.length ? p.rows : null;
  if (p.msg) { box.innerHTML = `<div class="err">${esc(p.msg)}</div>`; return; }
  box.innerHTML = `<div class="hint" style="margin-bottom:8px">识别到 <b style="color:var(--fg)">${p.rows.length}</b> 行客户${p.bad ? `，其中 <b style="color:var(--bad)">${p.bad}</b> 行没有姓名（会被跳过）` : ''}</div>
    <table><thead><tr><th>姓名</th><th>电话</th><th>小区</th><th>渠道</th><th>阶段</th><th>意向</th></tr></thead><tbody>
    ${p.rows.slice(0, 6).map(r => `<tr><td><b>${esc(r.name || '—')}</b></td><td>${esc(r.phone || '')}</td><td>${esc(r.community || '')}</td>
      <td>${esc(r.channel || '')}</td><td>${esc(r.stage || '')}</td><td>${esc(r.grade || '')}</td></tr>`).join('')}
    </tbody></table>${p.rows.length > 6 ? `<p class="hint" style="margin-top:6px">…还有 ${p.rows.length - 6} 行</p>` : ''}`;
}
async function importGo() {
  if (!IMP_ROWS || !IMP_ROWS.length) { toast('先选文件或粘贴表格内容', 'bad'); return; }
  const io = document.getElementById('impOwner');
  if (io && !io.value) { toast('请先选这批客户归谁', 'bad'); return; }
  const btn = document.getElementById('impGo'); if (btn) { btn.disabled = true; btn.textContent = '导入中…'; }
  try {
    const r = await api('/customers/import', { method: 'POST', body: JSON.stringify(Object.assign({ rows: IMP_ROWS }, io ? { owner_id: Number(io.value) } : {})) });
    const box = document.getElementById('impPrev');
    if (box) box.innerHTML = `<div class="card" style="margin:0"><h3>导入完成</h3>
      <p style="margin:0 0 8px">成功 <b style="color:var(--ok)">${r.ok}</b> 条 · 重复跳过 <b>${r.dup}</b> 条 · 失败 <b style="color:var(--bad)">${r.fail}</b> 条</p>
      ${r.errors && r.errors.length ? `<div class="hint" style="white-space:pre-wrap;line-height:1.8">${esc(r.errors.join('\n'))}</div>` : ''}
      <div style="margin-top:12px"><button class="pri sm" onclick="closeModal();S.dash=null;go('list')">去看客户列表</button></div></div>`;
    toast(`导入完成：成功 ${r.ok} 条`, r.ok ? 'ok' : 'warn');
    IMP_ROWS = null; S.dash = null;
  } catch (e) {
    toast(e.message, 'bad');
    if (btn) { btn.disabled = false; btn.textContent = '确认导入'; }
  }
}

/* ================= 交付项目 ================= */
const projUsers = async () => { if(!S.cache.projUsers){ try{ S.cache.projUsers = (await api('/assignees')).rows; }catch(e){ S.cache.projUsers = []; } } return S.cache.projUsers; };
const userSel = (id, sel, roles) => { const us = S.cache.projUsers||[]; const fit = roles ? us.filter(u=>(u.roles||[]).some(r=>roles.includes(r))) : us; const list = fit.length ? fit : us;
  return `<select id="${id}">${list.map(u=>`<option value="${u.id}" ${u.id===sel?'selected':''}>${esc(u.name)}</option>`).join('')}</select>`; };
const projStage = (wf,k) => (wf&&wf.stages||[]).find(s=>s.key===k)?.name || k;

async function viewProj(v){
  const canAll = hasPerm('project.view_all');
  // 有「看全部项目」权限的角色默认看本店全部（避免老板/店长一进来看到 0 个）
  const f = S.cache.projF = S.cache.projF || { scope: canAll ? 'all' : 'mine', q: '', stage: '' };
  const qs = new URLSearchParams({ scope: f.scope }); if (f.q) qs.set('q', f.q); if (f.stage) qs.set('stage', f.stage);
  let d; try { d = await api('/projects?' + qs); } catch(e){ v.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  S.workflow = d.workflow;
  const wf = d.workflow, rows = d.rows || [];
  const pview = S.cache.projView || 'list';
  const viewSeg = `<div class="projseg">
    ${canAll ? `<div class="seg"><button class="${f.scope==='mine'?'pri':''}" onclick="S.cache.projF.scope='mine';viewProj($('#view'))">我的进行中</button><button class="${f.scope==='all'?'pri':''}" onclick="S.cache.projF.scope='all';viewProj($('#view'))">全店全部</button></div>` : ''}
    <div class="seg"><button class="${pview==='list'?'pri':''}" onclick="S.cache.projView='list';viewProj($('#view'))">列表</button><button class="${pview==='board'?'pri':''}" onclick="S.cache.projView='board';viewProj($('#view'))">阶段看板</button><button class="${pview==='schedule'?'pri':''}" onclick="S.cache.projView='schedule';viewProj($('#view'))">安装排期</button></div>
  </div>`;
  const boardHtml = `<div class="kboard">${wf.stages.map(st => {
    const list = rows.filter(r => r.stage === st.key);
    return `<div class="kcol"><h4><span>${esc(st.name)}</span><b>${list.length}</b></h4>${
      list.length ? list.map(r => {
        const overdue = r.overdue || (r.due_date && String(r.due_date).slice(0,10) < today);
        const plan = r.next_plan ? String(r.next_plan).slice(0,10) : '';
        return `<div class="kcard" onclick="openProj(${r.id})">
          <div class="kt">${esc(r.cname||'')} · ${esc(r.name)}</div>
          <div class="ks">${person(r.owner_name, 18, r.owner_avatar)}<span>→</span>${person(r.assignee_name, 18, r.assignee_avatar)}</div>
          <div class="ks">${r.due_date ? '<span' + (overdue?' class="risk"':'') + '>约定 ' + esc(r.due_date) + ' ' + (overdue?'· 逾期':'') + '</span>' : ''}${plan ? '<span' + (r.overdue?' class="risk"':'') + '>计划 ' + esc(plan) + '</span>' : ''}${r.open_issues ? '<span class="risk">问题 ' + r.open_issues + '</span>' : ''}</div>
        </div>`;
      }).join('') : '<div class="kempty">暂无订单</div>'
    }</div>`;
  }).join('')}</div>`;
  const today = new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
  const row = r => `<button class="prow" onclick="openProj(${r.id})">
    <div class="l1"><b>${esc(r.cname)} · ${esc(r.name)}</b><span class="tag acc">${esc(r.stage_name)}</span></div>
    <div class="l2"><span>阶段人 ${person(r.assignee_name||r.owner_name)}</span>${r.due_date?`<span>约定 ${esc(r.due_date)}</span>`:''}${r.next_plan?`<span class="${r.overdue?'tag risk':''}">计划 ${esc(String(r.next_plan).slice(0,10))}</span>`:''}${r.open_issues?`<span class="tag risk">${r.open_parts?'待补件 · ':''}${r.open_issues} 个未关闭问题</span>`:''}</div>
    <div class="nx">下一步：${esc(r.next_step||'—')}<span>${r.assignee_name?' · '+esc(r.assignee_name):''}</span></div>
  </button>`;
  const scopeTxt = f.scope === 'all' ? '本店全部' : '我的进行中';
  const emptyHtml = !rows.length
    ? (f.q || f.stage
        ? emptyBox('当前筛选条件下没有项目，试试清空搜索或阶段')
        : (canAll && f.scope === 'mine'
            ? `<div class="card"><p class="hint" style="margin:0 0 10px">当前范围「我的进行中」没有项目。可以切到本店全部看看。</p><button class="sm pri" onclick="S.cache.projF.scope='all';viewProj($('#view'))">查看本店全部</button></div>`
            : emptyBox(f.scope === 'all' ? '本店暂无进行中的交付项目' : '你名下暂无进行中的交付项目')))
    : rows.map(row).join('');
  v.innerHTML = phead('交付项目', `${rows.length} 个进行中 · 当前范围：${scopeTxt}`, hasPerm('project.create')?`<button class="sm pri" onclick="askNewProject()">＋ 新建项目</button>`:'')
    + viewSeg
    + `<div class="card" style="margin-bottom:12px"><div class="row">
        <div><label>搜索客户 / 项目 / 参考号</label><input id="pq" value="${esc(f.q)}" placeholder="输入后回车" onkeydown="if(event.key==='Enter'){S.cache.projF.q=this.value.trim();viewProj(\$('#view'))}" onchange="S.cache.projF.q=this.value.trim();viewProj(\$('#view'))"></div>
        <div><label>阶段</label><select onchange="S.cache.projF.stage=this.value;viewProj(\$('#view'))"><option value="">全部</option>${wf.stages.map(s=>`<option value="${s.key}" ${f.stage===s.key?'selected':''}>${esc(s.name)}</option>`).join('')}</select></div>
      </div></div>`
    + (pview === 'board' ? (rows.length ? boardHtml : emptyHtml) : pview === 'schedule' ? ((typeof renderScheduleSection === 'function') ? renderScheduleSection() : emptyHtml) : emptyHtml);
}

async function openProj(id){
  openModal(loadingBox());
  let d; try { d = await api('/projects/'+id); } catch(e){ $('#modal').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  S.cache.proj = d; await projTab(S.cache.projTab || 'info');
}
async function projTab(t){
  const d = S.cache.proj; if(!d) return; S.cache.projTab = t;
  const p = d.project, wf = d.workflow, st = wf.stages, ci = p.stage_index;
  const active = p.status === 'active';
  const head = `<div class="mhead">
    <div style="display:flex;align-items:flex-start;gap:12px">
      <div class="avlg">${esc((p.cname||'客').slice(0,1))}</div>
      <div style="flex:1;min-width:0"><h3>${esc(p.name)}</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><span class="tag">${esc(p.cname)}</span><span class="tag acc">${esc(p.stage_name)}</span>${active?'':'<span class="tag risk">已取消</span>'}${p.drawing_version?`<span class="tag ok">图纸 V${p.drawing_version}</span>`:''}${d.issues.filter(i=>i.status!=='closed').length?`<span class="tag risk">${d.issues.filter(i=>i.status!=='closed').some(i=>/补件/.test(isTypeLabel(i.type)))?'待补件 · ':''}${d.issues.filter(i=>i.status!=='closed').length} 个未关闭问题</span>`:''}</div></div>
      <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button>
    </div>
    <div class="steps">${st.map((s,i)=>`<div class="st ${i<ci?'done':i===ci?'cur':''}"><i>${i<ci?'✓':i+1}</i>${esc(s.name)}</div>`).join('')}</div>
    <p class="hint" style="margin:6px 0 0;line-height:1.7">负责人 ${esc(p.owner_name||'—')}${p.owner_emp_status==='resigned'?'（已离职）':p.owner_emp_status==='leave'?'（已停用）':''} · 下一步 ${esc(p.next_step||'—')}${p.assignee_name?' · '+esc(p.assignee_name)+(p.assignee_status==='resigned'?'（已离职）':p.assignee_status==='leave'?'（已停用）':''):''}${p.due_date?' · 约定交付 '+esc(p.due_date):''}</p>
    <div class="ctabs">${[['info','订单概况'],['log','进度记录',d.nodes.length],['draw','图纸与附件',d.attachments.length],['issue','问题单',d.issues.length],['accept','验收与结案',d.acceptances?d.acceptances.length:0],['hand','交接',d.handovers?d.handovers.length:0],['pay','收款',(d.payments||[]).length],['prod','工厂订单']].map(([k,n,c])=>`<button class="${t===k?'on':''}" onclick="projTab('${k}')">${n}${c?`<i>${c}</i>`:''}</button>`).join('')}</div>
  </div>`;
  let body = '';
  if (t === 'info') {
    const canEdit = hasPerm('project.edit') && active, canCancel = hasPerm('project.cancel') && active;
    body = `<div class="card" style="margin-bottom:12px"><div class="kv">
        <div class="k"><label>安装地址</label><b>${esc(p.install_address||'—')}</b></div>
        <div class="k"><label>安装师傅</label><b>${esc(p.installer_name||'—')}${p.installer_phone?' '+esc(p.installer_phone):''}</b></div>
        <div class="k"><label>进场时间</label><b>${p.install_at?esc(p.install_at):'待安排'}</b></div>
        <div class="k"><label>签约参考号</label><b>${esc(p.ref_no||'—')}</b></div>
        <div class="k"><label>约定交付日期</label><b>${esc(p.due_date||'待确认')}</b></div>
        <div class="k"><label>交付负责人</label><b>${esc(p.owner_name||'—')}</b></div>
        <div class="k"><label>当前确认图纸</label><b>${p.drawing_version?`V${p.drawing_version}`:'<span class="tag risk">尚无确认图纸</span>'}</b></div>
      </div>${p.handover_note?`<p class="hint" style="margin:12px 0 0;padding-top:10px;border-top:1px solid var(--line2)">交接备注：${esc(p.handover_note)}</p>`:''}
      ${p.cancel_reason?`<p class="hint" style="margin:10px 0 0;color:#b42318">取消原因：${esc(p.cancel_reason)}</p>`:''}
      <div class="ta" style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">${canEdit?`<button class="sm" onclick="editProj()">编辑资料</button>`:''}${canCancel?`<button class="sm danger" onclick="askCancelProj()">取消项目</button>`:''}</div>
    </div>`;
  } else if (t === 'log') {
    const canAdv = hasPerm('project.advance') && active, canCorr = hasPerm('project.correct') && active, canEdit = hasPerm('project.edit') && active;
    const next = st[ci+1];
    const KIND = { create: '创建', shipping: '送货', install: '安装', note: '备注', drawing: '图纸', stage: '阶段推进', correct: '阶段更正' };
    body = `<div class="card" style="margin-bottom:12px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${canAdv&&next?`<button class="sm pri" onclick="askAdvance()">推进到「${esc(next.name)}」</button>`:''}
        ${canCorr?`<button class="sm" onclick="askCorrect()">更正阶段</button>`:''}
        ${canEdit?`<button class="sm ghost" onclick="askNode('shipping')">登记送货</button><button class="sm ghost" onclick="askNode('install')">登记安装</button><button class="sm ghost" onclick="askNode('note')">写备注</button>`:''}
      </div>
      ${!canAdv&&!canEdit?'<p class="hint" style="margin:10px 0 0">当前角色没有推进或登记权限。</p>':''}
    </div>
    ${p.stage_due_at?`<div class="card" style="margin-bottom:12px"><h3>本阶段截止 <span class="hint" style="font-weight:400">${esc(p.stage_due_at)}</span></h3>${p.stage_due_reason?`<p class="hint">调整原因：${esc(p.stage_due_reason)}</p>`:''}${active&&hasPerm('project.advance')?`<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><input id="sdDue" type="date" value="${esc(p.stage_due_at)}" style="max-width:160px"><input id="sdReason" placeholder="调整截止的原因"><button class="sm" onclick="saveStageDue(${p.id})">调整截止</button></div>`:''}</div>`:''}
    <div class="card" style="margin-bottom:12px"><h3>安装安排</h3>
      ${p.installer_name||p.install_at ? `<p class="hint" style="margin:0 0 8px">当前：${esc(p.installer_name||'未指定师傅')} ${esc(p.installer_phone||'')}${p.install_at?' · 进场 '+esc(p.install_at):''}</p>` : '<p class="hint" style="margin:0 0 8px">尚未安排师傅和进场时间</p>'}
      ${active&&(hasPerm('project.advance')||hasPerm('project.edit')||hasPerm('project.close')) ? `<div class="row">
        <div><label>安装师傅</label><input id="ipName" value="${esc(p.installer_name||'')}" placeholder="师傅姓名"></div>
        <div><label>师傅电话</label><input id="ipPhone" value="${esc(p.installer_phone||'')}" placeholder="联系电话"></div>
        <div><label>进场时间</label><input id="ipAt" type="datetime-local" value="${esc((p.install_at||'').slice(0,16))}"></div>
        <div class="btncell"><button class="sm pri" onclick="saveInstallPlan(${p.id})">保存安装安排</button></div>
      </div>` : ''}
    </div>
    <div class="card"><h3>记录 · ${d.nodes.length}</h3>${d.nodes.map(n=>`<div class="tl-item">
        <div class="th"><b>${KIND[n.kind]||esc(n.kind)}</b><span>${dt(n.created_at)} · ${esc(n.actor_name||'')}</span></div>
        ${n.from_stage?`<p class="tc">${esc(projStage(wf,n.from_stage))} → ${esc(projStage(wf,n.to_stage))}${n.reason?` <span class="hint">（${esc(n.reason)}）</span>`:''}</p>`:''}
        ${(n.planned_at||n.done_at)?`<p class="tc">计划 ${esc(n.planned_at||'—')}${n.done_at?` · 实际完成 ${esc(n.done_at)}`:' · <span class="tag">未完成</span>'}</p>`:''}
        ${n.note?`<p class="tc">${esc(n.note)}</p>`:''}
      </div>`).join('')||emptyBox('还没有记录')}</div>`;
  } else if (t === 'draw') {
    const canDraw = hasPerm('project.drawing') && active;
    body = `<div class="card" style="margin-bottom:12px"><h3>确认图纸 · 当前 V${p.drawing_version||0}</h3>
      ${d.attachments.map(a=>`<div class="tl-item"><div class="th"><b>V${a.version}</b><span>${dt(a.created_at)} · ${esc(a.uploaded_name||'')}</span></div>
        <p class="tc">${esc(a.note||'')}</p><a href="/api/file?key=${encodeURIComponent(a.key)}" target="_blank"><img class="thumb" src="/api/file?key=${encodeURIComponent(a.key)}"></a></div>`).join('')||emptyBox('尚未上传确认图纸')}
      ${canDraw?`<div class="row" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line2)">
        <div><label>${p.drawing_version?'上传新版本（变更原因必填）':'上传确认图纸'}</label><input id="dwFile" type="file" accept="image/*"></div>
        <div><label>变更原因 / 说明</label><input id="dwNote" placeholder="${p.drawing_version?'如：柜体深度改为 550':'如：首版确认图'}"></div>
        <div class="btncell"><button class="sm pri" onclick="uploadDrawing()">发布</button></div>
      </div>`:''}
    </div>`;
  } else if (t === 'hand') {
    const hos = d.handovers || [];
    const canHo = (hasPerm('project.advance') || hasPerm('project.edit')) && active;
    const curChecklist = d.workflow && d.workflow.stages ? null : null;
    const nextStage = st[ci+1];
    body = `<div class="card" style="margin-bottom:12px"><h3>交接 ${nextStage?`· 下一阶段「${esc(nextStage.name)}」`:''}</h3>
      ${canHo&&nextStage?`<div style="margin-top:6px"><button class="sm pri" onclick="askHandover()">发起交接</button></div>`:''}
      ${!nextStage?'<p class="hint">已是最后阶段，无需交接。</p>':''}
    </div>
    <div class="card"><h3>交接记录 · ${hos.length}</h3>${hos.map(h=>`<div class="tl-item">
        <div class="th"><b>${esc(projStage(wf,h.from_stage))} → ${esc(projStage(wf,h.to_stage))}</b><span>${dt(h.created_at)} · ${esc(h.from_name||'')} → ${esc(h.to_name||'')}</span></div>
        <p class="tc">状态：${h.status==='confirmed'?'已确认':h.status==='rejected'?'已退回':'待接收'}${h.reject_note?'（'+esc(h.reject_note)+'）':''}${h.status==='pending'&&h.to_user_id===S.me.id?` · <button class="sm pri" onclick="handoverDecide(${h.id},'confirm')">确认接收</button> <button class="sm danger" onclick="handoverDecide(${h.id},'reject')">退回</button>`:''}</p>
        ${(h.checklist||[]).length?`<div class="hint">${(h.checklist||[]).map(i=>`${i.checked?'✓':(i.na?'○':'✗')}${esc(i.label)}${i.na&&i.na_reason?'（不适用：'+esc(i.na_reason)+'）':''}`).join(' · ')}</div>`:''}
      </div>`).join('')||emptyBox('还没有交接')}</div>`;
  } else if (t === 'pay') {
    const paid = Number(d.order_paid || 0), contract = Number(p.contract_amount || 0);
    const bal = contract > 0 ? Math.max(0, contract - paid) : 0;
    body = `<div class="card" style="margin-bottom:12px"><h3>订单收款</h3>
      <div class="kpis money">
        <div class="kpi"><div class="l">合同额</div><div class="v">${contract ? '¥' + money(contract) : '未设置'}</div></div>
        <div class="kpi"><div class="l">已收</div><div class="v">¥${money(paid)}</div></div>
        <div class="kpi"><div class="l">待收</div><div class="v" style="${bal > 0.5 ? 'color:var(--bad)' : ''}">¥${money(bal)}</div></div>
      </div>
      <p class="hint" style="margin:10px 0 0">仅统计已归属本订单的收款；历史未归属收款由财务在「财务」页归属后计入。</p>
      ${(d.payments || []).length ? (d.payments || []).map(x => `<div class="tl-item"><div class="th"><b>¥${money(x.amount)}</b><span>${esc(String(x.pay_date || '').slice(0,10))} · ${esc(x.method || '')} · ${esc(x.kind || '')}</span></div>${x.note ? '<p class="tc">' + esc(x.note) + '</p>' : ''}</div>`).join('') : emptyBox('本订单暂无收款')}
    </div>`;
  } else if (t === 'prod') {
    body = (typeof renderProductionSection === 'function') ? renderProductionSection(p) : '<div class="card"><h3>工厂订单</h3><p class="hint">生产模块未加载</p></div>';
  } else if (t === 'accept') {
    const acs = d.acceptances || [];
    const canAcc = (hasPerm('project.edit') || hasPerm('project.close')) && active;
    const canPrep = canAcc;
    // 归档逐项状态
    let ai = {}; try { ai = p.archive_items ? JSON.parse(p.archive_items) : {}; } catch (e) { ai = {}; }
    const ARCHIVE = [['contract','合同资料'],['drawing','确认图纸'],['handover','交接记录'],['acceptance','验收记录'],['payment','收款/欠款记录']];
    const archiveRows = ARCHIVE.map(([k,label])=>{
      const cur = ai[k] || {}; const st = cur.status || '';
      return `<div class="kv" style="border-bottom:1px solid var(--line2);padding:6px 0"><div class="k" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <b style="min-width:110px">${label}</b>
        <select class="arcSt" data-key="${k}"><option value="" ${st===''?'selected':''}>未确认</option><option value="done" ${st==='done'?'selected':''}>已完成</option><option value="na" ${st==='na'?'selected':''}>不适用</option></select>
        <input class="arcRs" data-key="${k}" placeholder="不适用原因（选不适用必填）" value="${esc(cur.reason||'')}" style="flex:1;min-width:160px">
      </div></div>`;
    }).join('');
    // 结案缺项提示（逐项告诉用户缺什么）
    const openIss = (d.issues || []).filter(i => i.status !== 'closed');
    const noFollow = openIss.filter(i => !i.follow_owner_id || !i.follow_due_at);
    const missingClose = [];
    if (!acs.length) missingClose.push('验收记录');
    if (noFollow.length) missingClose.push(noFollow.length + ' 个遗留问题未指定后续负责人/截止');
    for (const [k, label] of ARCHIVE) {
      const cur = ai[k] || {};
      if (!cur.status || (cur.status === 'na' && !String(cur.reason || '').trim())) missingClose.push('归档：' + label + (cur.status === 'na' ? '（不适用未填原因）' : ''));
    }
    const outstandingAmt = Math.max(0, Number(p.contract_amount || 0) - Number(d.order_paid || 0));
    if (outstandingAmt > 0.5) {
      if (!(Number(p.close_balance_amount || 0) > 0)) missingClose.push('欠款未收金额');
      if (!String(p.close_balance_reason || '').trim()) missingClose.push('欠款原因');
      if (!p.close_balance_owner_id) missingClose.push('欠款跟进人');
      if (!p.close_next_follow_at) missingClose.push('欠款下次跟进日期');
    }
    const closeHintHtml = `<div class="hint" style="margin-top:10px;line-height:1.7">` +
      (missingClose.length ? `<span style="color:var(--bad)">结案还缺：${esc(missingClose.join('、'))}</span>` : `<span style="color:var(--ok)">验收 / 归档 / 欠款资料已齐</span>`) +
      (openIss.length ? `<br><b>遗留问题（${openIss.length}）：</b>` + openIss.map(i => `<br>· ${esc(isTypeLabel(i.type))}：${esc(i.descr)} — ` + (i.follow_owner_id && i.follow_due_at ? `已安排后续（截止 ${esc(String(i.follow_due_at).slice(0,10))}）` : `<span style="color:var(--bad)">未安排后续（去「问题单」指定负责人和截止）</span>`)).join('') : '') +
      `</div>`;
    const prepCard = canPrep ? `<div class="card" style="margin-bottom:12px"><h3>结案准备</h3>
      <div class="row"><div><label>未收金额（元）</label><input id="cbAmt" type="number" value="${p.close_balance_amount||''}"></div>
      <div><label>欠款原因</label><input id="cbReason" value="${esc(p.close_balance_reason||'')}" placeholder="如：尾款约定验收后 30 天付"></div></div>
      <div class="row"><div><label>跟进人（欠款&gt;0时必填，须在职）</label><select id="cbOwner"><option value="">—</option></select></div>
      <div><label>下次跟进（欠款&gt;0时必填）</label><input id="cbNext" type="date" value="${esc(p.close_next_follow_at||'')}"></div></div>
      <label style="margin-top:12px;display:block"><b>归档逐项确认</b></label>${archiveRows}
      ${closeHintHtml}
      <div style="margin-top:10px"><button class="sm pri" onclick="saveClosePrep(${p.id})">保存结案准备</button></div>
    </div>` : '';
    body = prepCard + `<div class="card" style="margin-bottom:12px"><h3>验收记录 · ${acs.length}</h3>
      ${acs.map(a=>`<div class="tl-item"><div class="th"><b>${esc(a.result)}</b><span>${esc(a.at||'')} · ${esc(a.confirmed_by||'')}</span></div>
        ${a.has_legacy?`<p class="tc" style="color:#b42318">遗留问题：${esc(a.legacy_note||'')}</p>`:''}
        ${a.photo_key?`<a href="/api/file?key=${encodeURIComponent(a.photo_key)}" target="_blank"><img class="thumb" src="/api/file?key=${encodeURIComponent(a.photo_key)}"></a>`:''}
      </div>`).join('')||emptyBox('还没有验收记录')}
      ${(d.issues||[]).filter(i=>i.status!=='closed').length?`<p class="hint" style="margin-top:10px;color:var(--bad)">还有 ${(d.issues||[]).filter(i=>i.status!=='closed').length} 个未关闭问题：结案前需关闭，或在问题单里为其指定「后续负责人+截止」</p>`:''}
      ${canAcc?`<div class="row" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line2)">
        <div><label>验收时间</label><input id="acAt" type="date"></div>
        <div><label>确认人</label><input id="acBy" placeholder="客户/签字人"></div>
        <div><label>验收结果 *</label><input id="acResult" placeholder="如：整体验收通过"></div>
        <div><label>凭证照片</label><input id="acFile" type="file" accept="image/*"></div>
      </div>
      <label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="acLegacy" onchange="$('#acLegacyNote').style.display=this.checked?'':'none'"> 带遗留问题</label>
      <input id="acLegacyNote" placeholder="遗留问题说明（带遗留时必填）" style="display:none">
      <div style="margin-top:10px"><button class="sm pri" onclick="addAcceptance()">登记验收</button></div>`:''}
      ${!active?'<p class="hint" style="margin-top:8px">项目已取消，不能登记验收。</p>':''}
    </div>`;
  } else {
    body = (typeof issueListHtml === 'function') ? issueListHtml(d) : '<div class="card"><h3>问题单</h3><p class="hint">问题单组件未加载，请刷新页面。</p></div>';
  }
  $('#modal').innerHTML = head + body;
}

function custProjCard(c){
  const ps = c.projects || [];
  return `<div class="card" style="margin-bottom:12px"><h3 style="justify-content:space-between"><span>交付项目 · ${ps.length}</span>${hasPerm('project.create')?`<button class="sm pri" style="margin-left:auto" onclick="askNewProject(${c.id})">＋ 创建交付项目</button>`:''}</h3>
    ${ps.map(p=>`<button class="prow" onclick="openProj(${p.id})"><div class="l1"><b>${esc(p.name)}</b><span class="tag ${p.status==='active'?'acc':'risk'}">${p.status==='active'?esc(projStage(S.workflow,p.stage)):'已取消'}</span></div><div class="l2"><span class="tag acc">${esc(p.stage_name||'')}</span>${person(p.current_name||p.owner_name, 20, p.current_avatar||p.owner_avatar)}<span>下一步 ${esc(p.next_step||'—')}</span></div></button>`).join('')||'<p class="hint">签约后在这里创建交付项目，接手的人不用翻微信群。</p>'}
  </div>`;
}
async function askNewProject(cid){
  await projUsers();
  let custOpts = `<option value="${cid||''}">${cid?'当前客户':'请选择客户'}</option>`;
  if(!cid){ let rows=[]; try{ rows=(await api('/customers?mine=1&q=&sort=updated')).rows.filter(c=>c.stage!=='验收').slice(0,200); }catch(e){}
    custOpts = `<option value="">请选择客户</option>` + rows.map(c=>`<option value="${c.id}">${esc(c.name)}${c.community?' · '+esc(c.community):''}</option>`).join(''); }
  openModal(`<div class="mhead"><h3>创建交付项目</h3></div>
    <div class="row"><div><label>客户 *</label><select id="npCid" ${cid?'disabled':''}>${custOpts}</select></div>
      <div><label>项目名称 *</label><input id="npName" placeholder="如：厨房订单 / 全屋"></div>
      <div><label>交付负责人 *</label>${userSel('npOwner')}</div></div>
    <label>安装地址 *</label><input id="npAddr" placeholder="${cid?'默认带入客户地址，可改':''}">
    <div class="row"><div><label>签约参考号</label><input id="npRef"></div><div><label>约定交付日期（可留空待确认）</label><input id="npDue" type="date"></div></div>
    <label>交接备注</label><input id="npNote" placeholder="电梯、楼梯、超长板、卸货位置、现场条件等">
    <p class="hint" style="margin-top:8px">创建后进入「${esc((S.workflow&&S.workflow.stages[0]||{}).name||'待交接')}」，交付负责人会收到待办。</p>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" id="npGo" onclick="newProjectGo(${cid||0})">创建</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
  if(cid){ try{ const c=(await api('/customers/'+cid)).customer; const a=$('#npAddr'); a.value=c.address||c.community||''; const o=$('#npOwner'); if(c.owner_id&&o.querySelector(`option[value="${c.owner_id}"]`)) o.value=c.owner_id; }catch(e){} }
}
async function newProjectGo(cid){
  const body = { name:$('#npName').value.trim(), install_address:$('#npAddr').value.trim(), owner_id:Number($('#npOwner').value), ref_no:$('#npRef').value.trim(), due_date:$('#npDue').value, handover_note:$('#npNote').value.trim() };
  const id = cid || Number($('#npCid').value);
  if(!id){ toast('请选择客户','bad'); return; }
  const btn=$('#npGo'); btn.disabled=true;
  try{ const r=await api('/customers/'+id+'/projects',{method:'POST',body:JSON.stringify(body),headers:{'idem-key':'np-'+Date.now()+'-'+Math.random().toString(36).slice(2,8)}});
    toast(r.duplicate?'这个项目已经创建过了':'已创建，已交给交付负责人','ok'); closeModal(); if(S.tab==='dlv') viewDlv($('#view')); if(S.tab==='proj') viewProj($('#view')); if(S.cache.cust&&S.cache.cust.id===id){ await openCust(id); custTab('dlv'); }
  }catch(e){ toast(e.message,'bad'); btn.disabled=false; }
}
function editProj(){ const p=S.cache.proj.project; openModal(`<div class="mhead"><h3>编辑资料</h3></div>
  <div class="row"><div><label>项目名称</label><input id="epName" value="${esc(p.name)}"></div><div><label>交付负责人</label>${userSel('epOwner',p.owner_id)}</div></div>
  <label>安装地址</label><input id="epAddr" value="${esc(p.install_address||'')}">
  <div class="row"><div><label>签约参考号</label><input id="epRef" value="${esc(p.ref_no||'')}"></div><div><label>约定交付日期</label><input id="epDue" type="date" value="${esc(p.due_date||'')}"></div></div>
  <label>交接备注</label><input id="epNote" value="${esc(p.handover_note||'')}">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="saveProj()">保存</button><button class="ghost" onclick="projTab('info')">返回</button></div>`); }
async function saveProj(){ const p=S.cache.proj.project; try{ await api('/projects/'+p.id,{method:'PATCH',body:JSON.stringify({name:$('#epName').value,install_address:$('#epAddr').value,owner_id:Number($('#epOwner').value),ref_no:$('#epRef').value,due_date:$('#epDue').value,handover_note:$('#epNote').value})}); toast('已保存','ok'); await openProj(p.id); projTab('info'); }catch(e){ toast(e.message,'bad'); } }
function askCancelProj(){ const p=S.cache.proj.project; openModal(`<div class="mhead"><h3>取消项目</h3></div><p class="hint">取消后保留全部历史记录，不能再推进。</p><label>取消原因 *</label><input id="cpReason"><div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="cancelProjGo()">确认取消</button><button class="ghost" onclick="projTab('info')">返回</button></div>`); }
async function cancelProjGo(){ const p=S.cache.proj.project; try{ await api('/projects/'+p.id+'/cancel',{method:'POST',body:JSON.stringify({reason:$('#cpReason').value})}); toast('项目已取消','ok'); await openProj(p.id); }catch(e){ toast(e.message,'bad'); } }
function askAdvance(){ const d=S.cache.proj, p=d.project, next=d.workflow.stages[p.stage_index+1]; const isLast=p.stage_index+1===d.workflow.stages.length-1;
  const toArrival = next.role==='hw';  // 进入「到货类」阶段：自动双推（交付+后端）
  openModal(`<div class="mhead"><h3>推进到「${esc(next.name)}」</h3></div>
    ${isLast?'<p class="hint">这是最后一个阶段。结案前须验收完成且无未关闭问题。</p>':`<div class="row">${hasPerm('project.assign')?`<div><label>下一步责任人（可指定，也可留空按「${esc(next.name)}」岗位自动分配）</label>${userSel('adAssignee',0,toArrival?[]:[next.role].filter(Boolean))}</div>`:`<div><label>下一步责任人</label><input value="按「${esc(next.name)}」岗位自动分配" disabled></div>`}<div><label>下一步要做什么</label><input id="adStep" value="${esc(next.name)}"></div></div>`}
    ${toArrival?`<div class="row"><div><label>同时派给的「后端」（跟到货/五金）*</label>${userSel('adHw',0,['hw'])}</div></div><p class="hint" style="margin:-4px 0 8px">下单完成后，交付接送装、后端接「到货/五金」工单，两边同时亮起。</p>`:''}
    <label>备注</label><input id="adNote" placeholder="可填交接说明、现场情况">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="advanceGo()">确认推进</button><button class="ghost" onclick="projTab('log')">返回</button></div>`); }
async function advanceGo(){ const p=S.cache.proj.project, d=S.cache.proj, next=d.workflow.stages[p.stage_index+1]; const isLast=p.stage_index+1===d.workflow.stages.length-1; const toArrival=next.role==='hw';
  try{ const r=await api('/projects/'+p.id+'/stage',{method:'POST',body:JSON.stringify({to:next.key,assignee_id:(isLast||!hasPerm('project.assign'))?0:Number($('#adAssignee')?.value||0),hw_assignee_id:toArrival?Number($('#adHw')?.value||0):0,next_step:$('#adStep')?.value,note:$('#adNote').value})}); toast(r.auto_issue_id?'已推进，已同时派给后端跟到货':'已推进','ok'); await openProj(p.id); projTab('log'); }catch(e){ toast(e.message,'bad'); } }
function askCorrect(){ const d=S.cache.proj, p=d.project; openModal(`<div class="mhead"><h3>更正阶段</h3></div><p class="hint">跳阶或回退会记入记录，必须写原因。</p>
  <div class="row"><div><label>改为</label><select id="coTo">${d.workflow.stages.map(s=>`<option value="${s.key}" ${s.key===p.stage?'selected':''}>${esc(s.name)}</option>`).join('')}</select></div><div><label>下一步责任人</label>${userSel('coAssignee',p.assignee_id)}</div></div>
  <label>原因 *</label><input id="coReason"><div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="correctGo()">确认更正</button><button class="ghost" onclick="projTab('log')">返回</button></div>`); }
async function correctGo(){ const p=S.cache.proj.project; try{ await api('/projects/'+p.id+'/stage',{method:'POST',body:JSON.stringify({to:$('#coTo').value,assignee_id:Number($('#coAssignee').value),reason:$('#coReason').value,note:''})}); toast('已更正','ok'); await openProj(p.id); projTab('log'); }catch(e){ toast(e.message,'bad'); } }
function askNode(kind){ const N={shipping:['送货','计划送货日期'],install:['安装','计划安装日期'],note:['备注','']}; const [t,lab]=N[kind];
  openModal(`<div class="mhead"><h3>登记${t}</h3></div>${kind!=='note'?`<div class="row"><div><label>${lab}</label><input id="ndPlan" type="date"></div><div><label>实际完成日期</label><input id="ndDone" type="date"></div></div>`:''}<label>${kind==='note'?'备注 *':'说明'}</label><input id="ndNote" placeholder="${kind==='install'?'电梯、楼梯、超长板、卸货位置、现场是否具备施工条件':''}">
  <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="nodeGo('${kind}')">保存</button><button class="ghost" onclick="projTab('log')">返回</button></div>`); }
async function nodeGo(kind){ const p=S.cache.proj.project; try{ await api('/projects/'+p.id+'/nodes',{method:'POST',body:JSON.stringify({kind,planned_at:$('#ndPlan')?.value,done_at:$('#ndDone')?.value,note:$('#ndNote').value})}); toast('已登记','ok'); await openProj(p.id); projTab('log'); }catch(e){ toast(e.message,'bad'); } }
async function uploadDrawing(){ const p=S.cache.proj.project; const f=$('#dwFile').files[0]; if(!f){ toast('请选择图纸图片','bad'); return; }
  try{ toast('上传中…'); const key=await upPhoto(f,p.customer_id); await api('/projects/'+p.id+'/drawings',{method:'POST',body:JSON.stringify({key,note:$('#dwNote').value})}); toast('图纸已发布','ok'); await openProj(p.id); projTab('draw'); }catch(e){ toast(e.message,'bad'); } }
async function addAcceptance(){ const p=S.cache.proj.project; const result=($('#acResult').value||'').trim();
  if(!result){ toast('请填验收结果','bad'); return; }
  const has_legacy=$('#acLegacy').checked, legacy_note=has_legacy?($('#acLegacyNote').value||'').trim():'';
  if(has_legacy&&!legacy_note){ toast('带遗留问题请写明说明','bad'); return; }
  const f=$('#acFile').files[0];
  try{ let photo_key=null; if(f){ toast('上传凭证…'); photo_key=await upPhoto(f,p.customer_id); }
    await api('/projects/'+p.id+'/acceptance',{method:'POST',body:JSON.stringify({at:$('#acAt').value,confirmed_by:$('#acBy').value.trim(),result,has_legacy,legacy_note,photo_key})});
    toast('验收已登记','ok'); await openProj(p.id); projTab('accept');
  }catch(e){ toast(e.message,'bad'); } }

/* ================= 站内消息中心 ================= */
async function paintMsgBell(){
  const el=document.getElementById('msgBellN'); if(!el) return;
  try{ const r=await api('/messages/unread'); const n=r.unread||0; el.textContent=n>99?'99+':n; el.classList.toggle('zero',!n);
    // v2.8 提示音：页面开着、未读比上一次查的多了才响；刚打开页面那一次不响
    const key = S.me && S.me.id, p = window.__msgSeen;
    if(p && p.uid === key && n > p.n && msgRingOnce(key, n)) sndPlay();
    window.__msgSeen = { uid: key, n };
    if(typeof paintBell === 'function') paintBell();
    if(SND.uid !== key) sndLoad();
  }catch(e){}
}
/* 提醒补丁：同一个账号开着几个标签页时，同一批新消息只响一次（谁先查到谁响，记在 localStorage 里） */
function msgRingOnce(uid, n){
  try{ const k = 'kfRing:' + uid, v = JSON.parse(localStorage.getItem(k) || 'null'), now = Date.now();
    if(v && v.n >= n && now - v.at < 45000) return false;
    localStorage.setItem(k, JSON.stringify({ n, at: now })); }catch(e){}
  return true;
}
async function openMsgCenter(){
  let d; try{ d=await api('/messages'); }catch(e){ toast(e.message,'bad'); return; }
  const rows=d.rows||[]; S.cache.msgRows=rows;
  /* 提醒补丁二：要你动手的（服务器给了 m.act：去通过 / 去审批 / 去退款 / 去分配 / 去完成 / 去确认）排在最上面一组，右边带蓝色动作按钮，
     点了直接到办这件事的地方；办完自动已读并落回下面。其余是告知，点了打开对应客户。 */
  const dot='<i class="msg-dot"></i>';
  const sub=m=>[m.cname && !String(m.title||'').includes(m.cname) && !String(m.body||'').includes(m.cname) ? esc(m.cname) : '', esc(m.project_name||''), m.body ? esc(m.body) : '', (!m.go && m.next_step) ? '下一步：'+esc(m.next_step) : '', esc((m.created_at||'').slice(5,16).replace('T',' '))].filter(Boolean).join(' · ');
  const row=m=>`<button class="blt msg-r${m.act?' msg-do':''}${m.read_at?' msg-rd':''}" id="msg-${m.id}" onclick="msgOpen(${m.id})">
    <span class="msg-t"><b>${esc(m.title)}${m.read_at?'':' '+dot}</b><span>${sub(m)}</span></span>${m.act?`<em class="msg-act">${esc(m.act)}</em>`:''}</button>`;
  const todo=rows.filter(m=>m.act), rest=rows.filter(m=>!m.act);
  const nun = Math.max(Number(d.unread) || 0, rows.filter(m=>!m.read_at).length);
  const headTxt = [todo.length ? todo.length + ' 件等你处理' : '', nun ? nun + ' 条未读' : ''].filter(Boolean).join(' · ') || '都看过了';
  openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="display:flex;align-items:center;gap:8px;margin:0;min-width:0">消息
      <span class="hint" style="font-weight:400">${headTxt}</span></h3>
    <span style="display:flex;align-items:center;gap:8px;flex:0 0 auto">${nun ? '<button class="sm" onclick="msgReadAll()">全部标为已读</button>' : ''}${MHEAD_X}</span></div>
    ${todo.length?`<div class="bsec"><h4><i style="background:var(--acc)"></i>等你处理<span class="hint" style="font-weight:400">${todo.length}</span></h4>${todo.map(row).join('')}</div>`:''}
    ${rest.length?`<div class="bsec">${todo.length?`<h4><i style="background:#9CA3AF"></i>知道一下<span class="hint" style="font-weight:400">${rest.length}</span></h4>`:''}${rest.map(row).join('')}</div>`:''}
    ${rows.length?'':'<p class="hint" style="padding:14px 0 6px">现在没有消息。</p>'}`);
}
/* v2.10 点一条消息：标已读、关掉消息框、直接去该去的地方。去哪由服务器按这条消息现在的情况给（m.go）：
   cust 打开客户（sec='pay' 滚到收款）/ pool 打开客户池并停在那位客户或那条待通过的申请 / refund 管理员去看板上能直接批的那一条 /
   transfer 打开转交确认 / tip 已经没地方可去，说一句原因。隐藏模块（项目、工单、任务）的消息没有 go，照旧。 */
async function msgOpen(id){
  const m=(S.cache.msgRows||[]).find(x=>x.id===id); if(!m) return;
  try{ if(!m.read_at){ await api('/messages/read',{method:'POST',body:JSON.stringify({id})}); m.read_at='1'; } }catch(e){}
  paintMsgBell();
  const g=m.go, pid=m.project_id||0, kind=m.kind||'';
  if(!g){
    if(kind==='handover_pending' && pid){ closeModal(); await openProj(pid); projTab('hand'); return; }
    if(pid){ closeModal(); openProj(pid); } else { openMsgCenter(); }
    return;
  }
  if(g.to==='tip'){ toast(g.tip||'这条消息对应的内容已经不在了',''); openMsgCenter(); return; }
  closeModal();
  if(g.tip) toast(g.tip,'');
  if(g.to==='cust'){ await openCust(g.id, g.sec||''); if(g.hit) msgHitIn(g.hit); return; }
  if(g.to==='team') return msgGoTeam(g);
  if(g.to==='pool') return msgGoPool(g);
  if(g.to==='refund') return msgGoRefund(g);
  if(g.to==='transfer') return openTransfer(g.id);
  go('home');
}
function msgHit(el){ if(!el) return; if(el.scrollIntoView) el.scrollIntoView({ block: 'center' }); el.classList.remove('msg-hit'); void el.offsetWidth; el.classList.add('msg-hit'); setTimeout(() => el.classList.remove('msg-hit'), 2600); }
async function msgGoPool(g){
  if(S.tab!=='home') go('home');
  let res; try{ res=await api('/reservoir'); }catch(e){ toast(e.message,'bad'); return; }
  plSetRes(res);
  poolOpen(g.tab==='rsv'?'rsv':'pub');
  const st=S.cache.pl; if(!st) return;
  // 提醒补丁二：详情取回来会重画一次卡片，闪的那一下跟着没了，所以重画后再补一次
  const hit = id => { msgHit(document.getElementById(id)); setTimeout(() => { const el = document.getElementById(id); if(el && !el.classList.contains('msg-hit')) msgHit(el); }, 900); };
  if(g.claim && (res.claims||[]).some(k=>k.id===g.claim) && res.canApprove){ st.open='k'+g.claim; plPaint(); if(g.id) plDetLoad(g.id); hit('pl-k'+g.claim); }
  else if(g.id && plFind(g.id)){ plFocus(g.id); hit('pl-c'+g.id); }
}
/* 提醒补丁二：客户页里要点的那一行（「方案已完成」那行 dz-scheme / dz-detail，某笔退款 rf-<id>）：滚到眼前闪一下 */
function msgHitIn(id){ let n = 0; const t = setInterval(() => { const el = document.getElementById(id); if(el){ clearInterval(t); const d = el.closest('details'); if(d) d.open = true; msgHit(el); } else if(++n > 25) clearInterval(t); }, 120); }
/* 提醒补丁二：「某某 名下 N 位客户转给你了」→ 团队页，只看自己名下的（看全店的人按本人筛，销售本来就只看到自己的） */
function msgGoTeam(g){
  if(!navTabs().some(x => x[0] === 'list')){ go('home'); return; }
  S.cache.listFilter = (teamMode() === 'boss' && g.owner) ? { owner: String(g.owner) } : {}; S.cache.listFilterName = ''; S.cache.teamQ = '';
  go('list');
}
async function msgGoRefund(g){
  const boss = meTop();
  if(!boss){ if(g.open){ await openCust(g.id,'pay'); msgHitIn('rf-'+g.rid); return; } toast('这笔退款在等管理员审批',''); return; }
  S.dash=null; go('home');
  for(let i=0;i<30;i++){ const el=document.getElementById('kbrf-'+g.rid); if(el){ msgHit(el); setTimeout(() => { const e2 = document.getElementById('kbrf-'+g.rid); if(e2 && !e2.classList.contains('msg-hit')) msgHit(e2); }, 900); return; } await new Promise(r=>setTimeout(r,200)); }
  if(g.open){ await openCust(g.id,'pay'); msgHitIn('rf-'+g.rid); }
}
async function msgReadAll(){ try{ await api('/messages/read',{method:'POST',body:JSON.stringify({all:true})}); toast('已全部标为已读','ok'); paintMsgBell(); openMsgCenter(); }catch(e){ toast(e.message,'bad'); } }

/* ================= 老板首页：订单实时动态 ================= */
const EVT_ICON={create:'＋',stage:'→',correct:'⇄',drawing:'图',node_shipping:'车',node_install:'装',node_note:'注',issue_create:'!',issue_assign:'派',issue_transfer:'派',issue_accept:'接',issue_submit:'核',issue_review:'核',issue_return:'↩',issue_close:'✓',issue_reopen:'↻',issue_pending:'!'};
function evtLine(e){
  const risk=e.risk?' style="border-left-color:var(--bad)"':'';
  const who=e.actor_name?(e.actor_name+(e.actor_role?' · '+esc((S.roles&&S.roles[e.actor_role])||({owner:'管理员',admin:'管理员'})[e.actor_role]||e.actor_role):'')):'';
  const proj=e.project_name?(esc(e.cname||'')+' · '+esc(e.project_name)):(e.cname||'');
  const next=e.next_step?`<span class="nx">下一步：${esc(e.next_step)}${e.assignee_name?' · '+esc(e.assignee_name):''}</span>`:'';
  const pid=e.project_id?` onclick="openProj(${e.project_id})"`:'';
  return `<div class="evt${e.risk?' risk':''}"${risk}${pid}>
    <span class="ei">${EVT_ICON[e.action]||'·'}</span>
    <div style="flex:1;min-width:0"><div class="et"><b>${esc(proj)}</b><span>${esc((e.created_at||'').slice(11,16))}</span></div>
    <div class="ed">${esc(e.summary||e.action)}${who?' — '+esc(who):''}</div>${next}</div></div>`;
}
function renderFeedCard(){
  const open = S.cache.feedOpen !== false;
  return `<div class="card" id="feedCard"><h3><span>订单实时动态</span><span class="hint" id="feedSync" style="font-weight:400">同步中…</span>
    <span class="feed-act" style="margin-left:auto;display:flex;gap:6px">
      <button class="sm pri" onclick="openEventsAll()">查看全部</button>
      <button class="sm ghost" onclick="toggleFeed()">${open?'收起':'展开'}</button>
    </span></h3>
    <div class="feed" id="feed" style="${open?'':'display:none'}">${loadingBox()}</div></div>`;
}
function toggleFeed(){ S.cache.feedOpen = S.cache.feedOpen === false; const f=document.getElementById('feed'); const card=document.getElementById('feedCard'); if(f){ f.style.display = S.cache.feedOpen ? '' : 'none'; } const b=card&&card.querySelector('h3 button.ghost'); if(b) b.textContent = S.cache.feedOpen ? '收起' : '展开'; }
let FEED_TIMER=null, FEED_SINCE=0;
async function feedPoll(){
  try{
    const r=await api('/events?since='+FEED_SINCE);
    const feed=document.getElementById('feed'); if(!feed){ stopFeed(); return; }
    if(r.rows&&r.rows.length){
      FEED_SINCE=r.since||FEED_SINCE;
      const html=r.rows.map(evtLine).join('');
      // 首次有数据直接铺；后续追加到顶部不打断（记录滚动位置）
      if(feed.dataset.init!=='1'){ feed.innerHTML=html; feed.dataset.init='1'; }
      else { feed.querySelector('.feed-empty')?.remove(); feed.insertAdjacentHTML('afterbegin',html); }
      // 列表只保留最近 12 条，避免卡片过长
      const evts=feed.querySelectorAll('.evt'); if(evts.length>12) for(let i=12;i<evts.length;i++) evts[i].remove();
    } else if(feed.dataset.init!=='1'){ feed.innerHTML='<p class="hint feed-empty" style="padding:8px 2px">暂无动态。员工正常开展业务，这里会自动出现。</p>'; feed.dataset.init='1'; }
    const s=document.getElementById('feedSync'); if(s) s.textContent='最近同步 '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  }catch(e){ const s=document.getElementById('feedSync'); if(s) s.textContent='同步失败，稍后重试'; }
}
function startFeed(){ stopFeed(); feedPoll(); FEED_TIMER=setInterval(feedPoll,4000); }
function stopFeed(){ if(FEED_TIMER){ clearInterval(FEED_TIMER); FEED_TIMER=null; } }

/* ================= 我的待办（交付项目 + 问题单，按岗位差异化） ================= */
/* 岗位配方：每个角色决定看哪几段、标题文案、以及项目段按阶段关键词过滤（空=不过滤） */
const HOME_RECIPE = {
  owner:    { order:['overdue','proj','issue','review','pending'], projTitle:'待推进的交付（全店）', issueTitle:'待处理工单' },
  admin:    { order:['overdue','proj','issue','review','pending'], projTitle:'待推进的交付（全店）', issueTitle:'待处理工单' },
  manager:  { order:['overdue','proj','issue','review','pending'], projTitle:'待推进的交付（本店）', issueTitle:'待处理工单' },
  gm:       { order:['overdue','proj','issue','review','pending'], projTitle:'待推进的交付', issueTitle:'待处理工单' },
  sales:    { order:['overdue','proj','issue'],                    projTitle:'我要交接/跟进的单', issueTitle:'我的工单' },
  scheme:   { order:['overdue','proj','issue'], projKw:['方案'],    projTitle:'待我出/确认方案',  issueTitle:'设计类问题' },
  detail:   { order:['overdue','proj','issue'], projKw:['深化','图纸','下单'], projTitle:'待我深化/出图/下单', issueTitle:'工厂/木作问题' },
  hw:       { order:['overdue','issue','proj'], projKw:['到货','发货','下单'], projTitle:'待跟进的到货/下单', issueTitle:'五金/补件问题' },
  butler:   { order:['overdue','overdueProj','review','proj','issue','submitted'], projTitle:'待我送装/验收', issueTitle:'待我处理的售后', reviewTitle:'待我复核', submittedTitle:'我提交的售后' },
  finance:  { order:['overdue'] },
  hr:       { order:[] },
};
/* 人事工作台：只用员工档案数据（不碰客户/经营数据），组件随后续阶段补充 */
async function renderHrHome(v){
  let r; try{ r = await api('/employees'); }catch(e){ return; }
  if(S.tab!=='home') return;
  const rows = r.rows || [];
  const active = rows.filter(e=>e.status==='active').length, noAcc = rows.filter(e=>!e.has_account).length, other = rows.length - active;
  const kpi = (l, n) => `<div class="kpi"><div class="l">${l}</div><div class="v">${n}</div></div>`;
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="card" style="margin-top:12px"><h3>人事概览</h3>
    <div class="kpis" style="margin:0">${kpi('在职员工', active)}${kpi('离职 / 停用', other)}${kpi('未开通账号', noAcc)}</div>
    <div style="margin-top:14px"><button class="sm pri" onclick="go('admin')">人员管理</button></div></div>`;
  v.appendChild(wrap);
}
/* v2.18：财务岗位首页不再只有一行问候 — 待收款 / 待审核退款 / 未归属收款 / 本月美容结算摘要 */
async function renderFinHome(v){
  if(!finCanView()) return;
  let d; try{ d = await api('/finance/overview'); }catch(e){ return; }
  const ym = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
  let b = null; try{ b = await api('/finance/beauty-settlement?month=' + encodeURIComponent(ym)); }catch(e){}
  if(S.tab !== 'home') return;
  const sm = d.summary || {}, ut = d.unassigned_total || {}, bs = (b && b.summary) || {};
  const m2 = x => '¥' + money(x || 0);
  const kpi = (l, n, sub) => `<div class="kpi"><div class="l">${l}</div><div class="v">${n}</div>${sub ? `<div class="ks">${sub}</div>` : ''}</div>`;
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="card" style="margin-top:12px"><h3>财务概览 <span class="hint" style="font-weight:400">${esc(ym)}</span></h3>
    <div class="kpis" style="margin:0">
      ${kpi('待收款（合同欠款）', m2(sm.balance), '已收 ' + m2(sm.paid) + ' · 合同 ' + m2(sm.contracts))}
      ${kpi('待处理退款', ((sm.pendingRefunds || 0) + (sm.approvedRefunds || 0)) + ' 笔', '待审批 ' + (sm.pendingRefunds || 0) + ' · 待执行 ' + (sm.approvedRefunds || 0))}
      ${kpi('未归属收款', (ut.count || 0) + ' 笔', m2(ut.amount))}
      ${kpi('本月美容未结算', m2(bs.unsettled_amount), (bs.unsettled_count || 0) + ' 单' + (Number(bs.missing_count) ? ' · 未录金额 ' + bs.missing_count + ' 单' : ''))}
    </div>
    <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="sm pri" onclick="S.cache.finTab='overview';go('finance')">进入财务</button>
      <button class="sm" onclick="S.cache.finTab='receivables';go('finance')">应收账款</button>
      <button class="sm" onclick="S.cache.finTab='refunds';go('finance')">退款报表</button>
      <button class="sm" onclick="S.cache.finTab='beauty';go('finance')">美容结算</button>
    </div></div>`;
  v.appendChild(wrap);
}
async function renderWorkbench(designHtml){
  let w; try{ w=await api('/workbench'); }catch(e){ return designHtml || ''; }
  S.cache.kbWbData = w;
  const role = S.me.role || 'sales';
  const recipeKey = S.template || role;
  const rec = HOME_RECIPE[recipeKey] || HOME_RECIPE.sales;
  const projRows = rec.projKw ? (w.projects||[]).filter(p=> rec.projKw.some(kw=>String(p.stage||'').includes(kw))) : (w.projects||[]);
  const sec=(title,color,rows,fn)=> rows&&rows.length
    ? `<div class="todo"><h4><i style="background:${color}"></i>${title}<b>${rows.length}</b></h4>${rows.slice(0,6).map(fn).join('')}</div>` : '';
  const projFn=p=>{ const today=new Date(Date.now()+8*3600e3).toISOString().slice(0,10); const od=p.stage_due_at&&String(p.stage_due_at).slice(0,10)<today; return `<div class="ti" onclick="openProj(${p.id})"><b>${esc(p.cname||'')} · ${esc(p.name)}</b><span>${esc(p.stage)}${p.next_step?' · '+esc(p.next_step):''}${p.due_date?' · 约定 '+esc(p.due_date):''}${p.stage_due_at?' · 截止 <span style="'+(od?'color:var(--bad);font-weight:600':'')+'">'+esc(String(p.stage_due_at).slice(0,10))+(od?'（逾期）':'')+'</span>':''}${p.plan_at?' · 计划 '+esc(p.plan_at):''}</span></div>`; };
  const issueFn=i=>`<div class="ti" onclick="openProj(${i.project_id})"><b>${esc(i.cname||'')} · ${esc(i.project_name||'')}</b><span>${esc(isTypeLabel(i.type))}：${esc(i.descr||'')}${i.due_at?' · 期限 '+esc(i.due_at):''}</span></div>`;
  const handoverFn=h=>`<div class="ti" onclick="openProj(${h.project_id});projTab('hand')"><b>${esc(h.cname||'')} · ${esc(h.project_name||'')}</b><span>${esc(h.from_name||'')} 发起交接 → ${esc(projStage(S.workflow,h.from_stage))} → ${esc(projStage(S.workflow,h.to_stage))}</span></div>`;
  const transferFn=t=>`<div class="ti" onclick="openTransfer(${t.id})"><b>${esc(t.from_name||'')} → ${esc(t.to_name||'')}</b><span>${esc(t.summary||'')}${t.reason?' · '+esc(t.reason):''}</span></div>`;
  const finFn=f=>`<div class="ti" onclick="go('finance')"><b>${esc(f.cname||'')} · ${esc(f.name)}</b><span>合同 ¥${money(f.contract_amount)} · 已收 ¥${money(f.paid)} · 欠 ¥${money((f.contract_amount||0)-(f.paid||0))}</span></div>`;
  const refundFn=r=>`<div class="ti" onclick="go('finance')"><b>${esc(r.customer_name||'')}${r.project_name?' · '+esc(r.project_name):''}</b><span>退款 ¥${money(r.amount)} · ${esc(r.reason||'')} · ${esc(r.requested_name||'')}</span></div>`;
  // v2.18：proj 菜单被 HIDDEN_TABS 收起了，但交付/管理首页的「待我确认的交接 / 待推进的交付」待办块要照常显示（有交付页签权限即可）
  const projOn = navTabs().some(([k]) => k === 'dlv');
  const pool = {
    helper:      tabOn('issues') && sec('我协同的售后', C.violet, w.helperIssues, issueFn),
    handovers:   projOn && sec('待我确认的交接', C.pri, w.handoversPending, handoverFn),
    transfers:   sec('待我确认的转交', '#0d9488', w.transfers, transferFn),
    refunds:     tabOn('finance') && sec('待审批退款', C.bad, w.refundsPending, refundFn),
    finance:     tabOn('finance') && sec('待收款/对账', '#0d9488', w.finance, finFn),
    overdue:     tabOn('issues') && sec('逾期待处理', C.bad, w.overdue, issueFn),
    overdueProj: projOn && sec('逾期未完成的计划', C.bad, w.overdueProjects, projFn),
    proj:        projOn && sec(rec.projTitle||'待推进的交付', C.pri, projRows, projFn),
    issue:       tabOn('issues') && sec(rec.issueTitle||'待处理工单', C.warn, w.issues, issueFn),
    review:      tabOn('issues') && sec(rec.reviewTitle||'待我复核', C.violet, w.review, issueFn),
    pending:     tabOn('issues') && sec('待派单', C.bad, w.pending, issueFn),
    submitted:   tabOn('issues') && sec(rec.submittedTitle||'我提交的', '#0d9488', w.submitted, issueFn),
  };
  /* 待办类与交付类分两张卡：设计工作台（含我的任务）插在「待办之后、交付项目之前」 */
  const DELIVERY = ['proj','issue'];
  const todoBlocks = rec.order.filter(k=>!DELIVERY.includes(k)).map(k=>pool[k]).filter(Boolean).join('');
  const deliveryBlocks = rec.order.filter(k=>DELIVERY.includes(k)).map(k=>pool[k]).filter(Boolean).join('');
  const dh = designHtml || '';
  if(!todoBlocks && !dh && !deliveryBlocks) return '';
  const todoCard = todoBlocks ? `<div class="card" style="margin-top:12px"><h3>我的待办</h3><div class="todo-grid">${todoBlocks}</div></div>` : '';
  const deliveryCard = deliveryBlocks ? `<div class="card" style="margin-top:12px"><h3>交付项目 / 工单 <span class="hint" style="font-weight:400">${esc(rec.projTitle||'按岗位筛选')}</span></h3><div class="todo-grid">${deliveryBlocks}</div></div>` : '';
  return todoCard + dh + deliveryCard;
}

/* ================= 人事档案 ================= */
function empList(){ return S.cache.employees||[]; }
/* 数据范围（规划 17.3）：all 全店 / users 指定人员 / team 所属团队 / dept 所属部门 / self 仅本人 */
const SCOPE_NAME = { all: '全店', users: '指定人员', team: '所属团队', dept: '所属部门', self: '仅本人' };
function empScopePick(){ const el=$('#eaUsers'); if(el) el.style.display=$('#eaScope').value==='users'?'block':'none'; }
async function empEdit(id){
  const e = id ? empList().find(x=>x.id===id) : null;
  const mgrOpts = empList().filter(x=>!e||x.id!==e.id).map(x=>`<option value="${x.id}" ${e&&e.manager_id===x.id?'selected':''}>${esc(x.name)}（${esc(x.employee_no)}）</option>`).join('');
  openModal(`<div class="mhead"><h3>${e?'编辑员工':'新增员工'}</h3></div>
    <div class="row"><div><label>姓名 *</label><input id="emName" value="${e?esc(e.name):''}"></div>
    <div><label>工号（留空自动生成）</label><input id="emNo" value="${e?esc(e.employee_no):''}" ${e?'disabled':''}></div></div>
    <div class="row"><div><label>部门</label><input id="emDept" value="${e?esc(e.department||''):''}" placeholder="如 销售部"></div>
    <div><label>岗位（多个用逗号分隔）</label><input id="emPos" value="${e?esc(e.position||''):''}" placeholder="如 销售,方案"></div></div>
    <div class="row"><div><label>直属负责人</label><select id="emMgr"><option value="">无</option>${mgrOpts}</select></div>
    <div><label>入职日期</label><input id="emHire" type="date" value="${e?esc(e.hire_date||''):''}"></div>
    <div><label>电话</label><input id="emPhone" value="${e?esc(e.phone||''):''}"></div></div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="empSave(${id||0})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function empSave(id){
  const nm = $('#emName').value.trim();
  const body = { name: nm, department:$('#emDept').value.trim(), position:$('#emPos').value.trim(), manager_id:Number($('#emMgr').value)||0, hire_date:$('#emHire').value, phone:$('#emPhone').value.trim() };
  try{
    if(id) await api('/employees/'+id,{method:'PATCH',body:JSON.stringify(body)});
    else { const no=$('#emNo').value.trim(); if(no) body.employee_no=no; await api('/employees',{method:'POST',body:JSON.stringify(body)}); }
    toast('已保存','ok'); closeModal(); viewAdmin($('#view'));
  }catch(e){ toast(e.message,'bad'); }
}
async function empAccount(id){
  const e = empList().find(x=>x.id===id); if(!e) return;
  const roles = S.rolesMeta||[]; const cur = new Set(e.roles||[]);
  // 数据范围：指定人员时列出其它在职、已开通账号的人员（/assignees 已排除离职与 admin）
  const sc = e.data_scope||'self', fixedAll = sc==='all';
  let people=[]; if(!fixedAll){ try{ people=(await api('/assignees')).rows.filter(x=>x.id!==e.user_id); }catch(err){} }
  openModal(`<div class="mhead"><h3>${e.has_account?'账号与角色':'开通账号'} · ${esc(e.name)}</h3></div>
    ${e.has_account?'':`<label>登录账号 *</label><input id="eaUser" placeholder="拼音，如 zhaoliu" autocapitalize="none">`}
    <label>${e.has_account?'修改密码（留空不改）':'初始密码 *'}</label><input id="eaPw" placeholder="至少 6 位" value="${e.has_account?'':'123456'}">
    <label style="margin-top:10px">系统角色（可多选）</label>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${roles.map(r=>`<label class="tag" style="cursor:pointer"><input type="checkbox" class="eaRole" value="${r.key}" ${cur.has(r.key)?'checked':''} style="width:auto;margin-right:4px">${esc(r.name)}</label>`).join('')}</div>
    <label style="margin-top:10px">数据范围</label>
    <select id="eaScope" onchange="empScopePick()" ${fixedAll?'disabled':''}>${fixedAll?'<option>全店（由角色「看全店客户」权限决定）</option>':['self','team','dept','users'].map(k=>`<option value="${k}" ${sc===k?'selected':''}>${SCOPE_NAME[k]}</option>`).join('')}</select>
    <div class="hint" style="margin-top:4px;line-height:1.6">所属团队 / 部门由角色的「看团队数据」「看部门数据」权限决定；指定人员 = 本人 + 所选人员名下的客户，不再叠加团队 / 部门。</div>
    <div id="eaUsers" style="display:${sc==='users'?'block':'none'};margin-top:8px;max-height:220px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 8px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">${people.map(x=>`<label class="tag" style="cursor:pointer;max-width:100%"><input type="checkbox" class="eaUser" value="${x.id}" ${(e.scope_user_ids||[]).includes(x.id)?'checked':''} style="width:auto;margin-right:4px">${esc(x.name)}${x.department?` · ${esc(x.department)}`:''}</label>`).join('')||'<span class="hint">没有其它在职人员可选</span>'}</div>
    </div>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="empAccountSave(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function empAccountSave(id){
  const e = empList().find(x=>x.id===id); if(!e) return;
  const body = { roles: [...document.querySelectorAll('.eaRole:checked')].map(x=>x.value) };
  const sel = $('#eaScope');
  if(sel && !sel.disabled){
    body.data_scope = sel.value;
    if(body.data_scope==='users'){ body.scope_user_ids=[...document.querySelectorAll('.eaUser:checked')].map(x=>Number(x.value)); if(!body.scope_user_ids.length){ toast('指定人员范围至少选择一人','bad'); return; } }
  }
  const pw = $('#eaPw').value; if(pw) body.password = pw;
  if(!e.has_account){ body.username = $('#eaUser').value.trim(); }
  try{ await api('/employees/'+id+'/account',{method:'POST',body:JSON.stringify(body)}); toast('已保存','ok'); closeModal(); viewAdmin($('#view')); }
  catch(err){ toast(err.message,'bad'); }
}
async function empSetStatus(id, status){
  if(status==='resigned' && !confirm('确认办理离职？将停用账号并禁止新分配；历史记录保留。')) return;
  try{ await api('/employees/'+id,{method:'PATCH',body:JSON.stringify({status})}); toast('已更新','ok'); viewAdmin($('#view')); }
  catch(e){ toast(e.message,'bad'); }
}

/* ================= 责任转交 ================= */
async function empTransfer(uid, name){
  let as=[]; try{ as=(await api('/assignees')).rows.filter(x=>x.id!==uid && !isAdminUser(x)); }catch(e){}
  openModal(`<div class="mhead"><h3>发起转交 · ${esc(name)}</h3></div>
    <label>转交给（在职员工）*</label><select id="trTo"><option value="">请选择</option>${as.map(x=>`<option value="${x.id}">${esc(x.name)}（${esc(x.employee_no||'')}）</option>`).join('')}</select>
    <div id="trPreview" class="hint" style="margin-top:10px;line-height:1.7">选择接收人后显示将转交的内容</div>
    <label>转交原因</label><input id="trReason" placeholder="如：离职交接 / 调岗">
    <p class="hint">接收人确认后才生效；确认前原负责人仍是当前责任人。由角色/状态推导的待办不批量转交。</p>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" id="trGo" onclick="empTransferGo(${uid})">发起转交</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
  const sel=$('#trTo'); if(sel) sel.onchange=async()=>{ const to=sel.value; const box=$('#trPreview'); if(!box) return; if(!to){ box.textContent='选择接收人后显示将转交的内容'; return; }
    try{ const r=await api('/transfers/preview?from='+uid+'&to='+to); const sc=r.scope||{};
      box.innerHTML = '<b>'+esc(r.summary)+'</b>' + (sc.customers_detail?.length?'<br>客户：'+sc.customers_detail.map(x=>esc(x.name)).join('、'):'') + (sc.project_owners_detail?.length?'<br>项目负责人：'+sc.project_owners_detail.map(x=>esc(x.name)).join('、'):'') + (sc.project_assignees_detail?.length?'<br>项目下一步责任人：'+sc.project_assignees_detail.map(x=>esc(x.name)).join('、'):'') + (sc.issues_detail?.length?'<br>未关闭工单：'+sc.issues_detail.map(x=>esc(isTypeLabel(x.type)+' '+x.descr)).join('；'):'') + (sc.unresolved?.length?'<br><span style="color:var(--bad)">无法自动归属（需人工处理）：'+sc.unresolved.map(x=>esc(x.name)).join('、')+'</span>':'') + (sc.derived_note?'<br>'+esc(sc.derived_note):'');
    }catch(e){ box.textContent=e.message; }
  };
}
async function empTransferGo(uid){
  const to=Number($('#trTo').value)||0; if(!to){ toast('请选择接收人','bad'); return; }
  const btn=$('#trGo'); btn.disabled=true;
  try{ await api('/transfers',{method:'POST',body:JSON.stringify({from_user_id:uid,to_user_id:to,reason:$('#trReason').value.trim()})});
    toast('已发起转交，等待接收人确认','ok'); closeModal(); viewAdmin($('#view'));
  }catch(e){ toast(e.message,'bad'); btn.disabled=false; }
}
async function openTransfer(id){
  let d; try{ const r=await api('/transfers?scope=mine'); d=(r.rows||[]).find(x=>x.id===id); }catch(e){ toast(e.message,'bad'); return; }
  if(!d){ toast('转交申请不存在','bad'); return; }
  const sc=d.scope||{};
  const lists = [
    sc.customers_detail?.length?'客户：'+sc.customers_detail.map(x=>esc(x.name)).join('、'):'',
    sc.project_owners_detail?.length?'项目负责人：'+sc.project_owners_detail.map(x=>esc(x.name)).join('、'):'',
    sc.project_assignees_detail?.length?'项目下一步责任人：'+sc.project_assignees_detail.map(x=>esc(x.name)).join('、'):'',
    sc.issues_detail?.length?'未关闭工单：'+sc.issues_detail.map(x=>esc(isTypeLabel(x.type)+' '+x.descr)).join('；'):'',
    sc.unresolved?.length?'<span style="color:var(--bad)">无法自动归属（需管理员人工处理）：'+sc.unresolved.map(x=>esc(x.name)).join('、')+'</span>':'',
    sc.derived_note?esc(sc.derived_note):'',
  ].filter(Boolean).join('<br>');
  const pending = d.status==='pending';
  openModal(`<div class="mhead"><h3>责任转交确认</h3></div>
    <p class="hint" style="line-height:1.8">${esc(d.from_name)} 的责任转交给 <b>${esc(d.to_name)}</b>${d.reason?'（原因：'+esc(d.reason)+'）':''}<br>${lists}</p>
    ${pending?`<label>拒绝原因（拒绝时填）</label><input id="trRejectNote" placeholder="如：当前工作量已满">
      <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="transferDecide(${id},'confirm')">确认接收</button><button class="sm danger" onclick="transferDecide(${id},'reject')">拒绝</button><button class="ghost" onclick="closeModal()">稍后</button></div>`
    :`<p class="hint">该申请状态：${esc(d.status)}${d.decide_note?'（'+esc(d.decide_note)+'）':''}</p>`}`);
}
async function transferDecide(id, act){
  const note = act==='reject' ? (($('#trRejectNote')&&$('#trRejectNote').value)||'').trim() : '';
  if(act==='reject' && !note){ toast('拒绝请写明原因','bad'); return; }
  try{ await api('/transfers/'+id+'/'+act,{method:'POST',body:JSON.stringify(act==='reject'?{note}:{})});
    toast(act==='confirm'?'已确认接收，责任已转交':'已拒绝转交','ok'); closeModal();
    if(S.tab==='home'){ S.dash=null; viewHome($('#view')); } else if(S.tab==='admin') viewAdmin($('#view'));
  }catch(e){ toast(e.message,'bad'); }
}

async function saveStageDue(id){
  const due=$('#sdDue').value, reason=($('#sdReason').value||'').trim();
  if(!due){ toast('请选择截止日期','bad'); return; }
  try{ await api('/projects/'+id,{method:'PATCH',body:JSON.stringify({stage_due_at:due, stage_due_reason:reason})}); toast('已调整截止','ok'); await openProj(id); projTab('log'); }
  catch(e){ toast(e.message,'bad'); }
}
async function askHandover(){
  const d=S.cache.proj; if(!d) return;
  let as=[]; try{ as=(await api('/assignees')).rows; }catch(e){}
  const wf=d.workflow, next=wf.stages[d.project.stage_index+1]; if(!next){ toast('已是最后阶段','bad'); return; }
  const roleUsers = as.filter(x=>(x.roles||[]).includes(next.role));
  const list = roleUsers.length?roleUsers:as;
  // 用后端返回的当前阶段清单模板（不再写死第一阶段）
  const base = (d.stage_checklist||[]).length ? d.stage_checklist : [];
  if(!base.length){ toast('当前阶段没有配置交接清单','bad'); return; }
  openModal(`<div class="mhead"><h3>发起交接 · ${esc(wf.stages[d.project.stage_index].name)} → ${esc(next.name)}</h3></div>
    <label>接收人（下一岗位）*</label><select id="hoTo">${list.map(x=>`<option value="${x.id}">${esc(x.name)}（${esc(x.position||'')}）</option>`).join('')}</select>
    <label style="margin-top:10px">交接资料清单</label>
    <div>${base.map(c=>`<div style="display:flex;align-items:center;gap:8px;margin:5px 0;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:5px;cursor:pointer;min-width:150px"><input type="checkbox" class="hoChk" data-key="${c.key}" style="width:auto"> ${esc(c.label)}${c.required?' *':''}</label>
      <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--mut)"><input type="checkbox" class="hoNa" data-key="${c.key}" style="width:auto"> 不适用</label>
      <input class="hoNaReason" data-key="${c.key}" placeholder="不适用原因（选不适用必填）" style="flex:1;min-width:140px">
    </div>`).join('')}</div>
    <p class="hint">必填资料全部核对后才能完成交接；缺项可「暂存草稿」，接收人也可退回。</p>
    <label>备注</label><input id="hoNote" placeholder="交接说明">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="handoverGo(false)">发起交接</button><button class="sm" onclick="handoverGo(true)">暂存草稿</button><button class="ghost" onclick="projTab('hand')">取消</button></div>`);
}
function collectHandoverItems(){
  const chk = {}; document.querySelectorAll('.hoChk').forEach(x=>chk[x.dataset.key]=x.checked);
  const na = {}; document.querySelectorAll('.hoNa').forEach(x=>na[x.dataset.key]=x.checked);
  const rs = {}; document.querySelectorAll('.hoNaReason').forEach(x=>rs[x.dataset.key]=x.value.trim());
  return Object.keys({...chk,...na}).map(k=>({ key:k, checked:!!chk[k], na:!!na[k], na_reason:rs[k]||'' }));
}
async function handoverGo(draft){
  const d=S.cache.proj, p=d.project;
  const to=Number($('#hoTo').value)||0; if(!to){ toast('请选择接收人','bad'); return; }
  const items=collectHandoverItems();
  const naBad = items.filter(x=>x.na && !x.na_reason);
  if(naBad.length){ toast('标为「不适用」的项请填写原因','bad'); return; }
  try{ await api('/projects/'+p.id+'/handover',{method:'POST',body:JSON.stringify({to_user_id:to,items,note:($('#hoNote').value||'').trim(),draft:!!draft})});
    toast(draft?'已暂存草稿':'已发起交接，等待接收人确认','ok'); await openProj(p.id); projTab('hand');
  }catch(e){ toast(e.message,'bad'); }
}
async function handoverDecide(hid, act){
  const d=S.cache.proj, p=d.project;
  if(act==='reject'){
    openModal(`<div class="mhead"><h3>退回交接</h3></div><label>退回原因（缺项）*</label><input id="hoRej"><div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="handoverRejectGo(${hid})">确认退回</button><button class="ghost" onclick="projTab('hand')">取消</button></div>`);
    return;
  }
  try{ await api('/projects/'+p.id+'/handover/'+hid+'/confirm',{method:'POST',body:JSON.stringify({})}); toast('已确认接收，交接完成','ok'); await openProj(p.id); projTab('hand'); }
  catch(e){ toast(e.message,'bad'); }
}
async function handoverRejectGo(hid){
  const d=S.cache.proj, p=d.project; const note=($('#hoRej').value||'').trim();
  if(!note){ toast('请写明退回原因','bad'); return; }
  try{ await api('/projects/'+p.id+'/handover/'+hid+'/reject',{method:'POST',body:JSON.stringify({reject_note:note})}); toast('已退回','ok'); await openProj(p.id); projTab('hand'); }
  catch(e){ toast(e.message,'bad'); }
}
async function saveClosePrep(id){
  const items=[...document.querySelectorAll('.arcSt')].map(sel=>({ key:sel.dataset.key, status:sel.value, reason:((document.querySelector('.arcRs[data-key="'+sel.dataset.key+'"]')||{}).value||'').trim() }));
  const naBad = items.filter(x=>x.status==='na' && !x.reason);
  if(naBad.length){ toast('标为「不适用」的项请填写原因','bad'); return; }
  const body={ balance_amount:Number($('#cbAmt').value)||0, balance_reason:($('#cbReason').value||'').trim(), balance_owner_id:Number($('#cbOwner').value)||0, next_follow_at:$('#cbNext').value, archive_items:items };
  try{ await api('/projects/'+id+'/close-prep',{method:'POST',body:JSON.stringify(body)}); toast('已保存结案准备','ok'); await openProj(id); projTab('accept'); }
  catch(e){ toast(e.message,'bad'); }
}

/* ================= 财务 ================= */
// v2.18：财务页签按权限裁剪（有 finance.view / approve / refund 任一才显示财务页签与对应内容）
const FIN_PERMS = ['finance.view','finance.approve','finance.refund'];
const finCanView = () => FIN_PERMS.some(k => hasPerm(k));
const FIN_TABS = [['overview','总览'],['receivables','应收账款'],['recon','收款对账'],['refunds','退款报表'],['profit','单户毛利'],['beauty','美容结算']];
const finTabsAllowed = () => (finCanView() ? FIN_TABS : []);
function finTabsHtml(active){
  return `<div class="ctabs" style="margin:0 0 16px;flex-wrap:wrap">${finTabsAllowed().map(([k,n]) => `<button class="${active===k?'on':''}" onclick="S.cache.finTab='${k}';viewFinance($('#view'))">${n}</button>`).join('')}</div>`;
}
function finHead(active){ return phead('财务') + finTabsHtml(active); }
function finMonthRange(){
  const n = new Date(), p = x => String(x).padStart(2, '0');
  const y = n.getFullYear(), m = n.getMonth();
  return { from: `${y}-${p(m+1)}-01`, to: `${y}-${p(m+1)}-${p(new Date(y, m+1, 0).getDate())}` };
}
function finRangeBar(key){
  const f = S.cache[key] || {};
  return `<div class="rangebar${(f.from||f.to)?' on':''}" style="margin:0 0 12px">
    <span class="rb-k">区间</span>
    <input type="date" value="${esc(f.from||'')}" onchange="S.cache.${key}.from=this.value;viewFinance($('#view'))"> 至
    <input type="date" value="${esc(f.to||'')}" onchange="S.cache.${key}.to=this.value;viewFinance($('#view'))">
    ${(f.from||f.to)?`<button class="sm ghost" onclick="S.cache.${key}.from='';S.cache.${key}.to='';viewFinance($('#view'))">清除</button>`:''}
  </div>`;
}
async function viewFinance(v){
  const allowed = finTabsAllowed();
  if(!allowed.length){ v.innerHTML = phead('财务') + `<div class="card"><p class="hint" style="margin:0">当前角色没有财务查看权限</p></div>`; return; }
  const tab = allowed.some(([k]) => k === S.cache.finTab) ? S.cache.finTab : 'overview';
  if (tab === 'receivables') return viewFinReceivables(v);
  if (tab === 'recon') return viewFinRecon(v);
  if (tab === 'refunds') return viewFinRefunds(v);
  if (tab === 'profit') return viewFinProfit(v);
  if (tab === 'beauty') return viewFinBeauty(v);
  v.innerHTML = loadingBox();
  let d; try{ d = await api('/finance/overview' + (S.cache.finUnQ ? ('?un_q=' + encodeURIComponent(S.cache.finUnQ)) : '')); }catch(e){ v.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  S.cache.finUn = { rows: d.unassigned || [], total: d.unassigned_total || { count: (d.unassigned || []).length, amount: 0 } };
  S.cache.finUnC = d.unassigned_contracts || [];
  const canApprove = hasPerm('finance.approve'), canReq = hasPerm('finance.refund') || canApprove;
  const canPay = hasPerm('finance.write_payment'), canContract = hasPerm('finance.write_contract'), canAssign = hasPerm('finance.assign_payment');
  const sm = d.summary || {};
  const m2 = n => '¥' + money(n || 0);
  const projRow = p => `<tr style="--sc:#2f6bff"><td class="t" data-l="客户/订单"><b>${esc(p.customer_name)} · ${esc(p.name)}</b><span class="sub">${p.status==='active'?'进行中':'已取消'}</span></td>
    <td data-l="合同额">${p.contract_amount?m2(p.contract_amount):'<span class="hint">未设</span>'}</td>
    <td data-l="已收">${m2(p.paid)}</td>
    <td data-l="欠款">${p.balance?`<b style="color:var(--bad)">${m2(p.balance)}</b>`:'—'}</td>
    <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">
      ${canContract?`<button class="sm" onclick="finSetContract(${p.id},${p.contract_amount||0})">合同额</button>`:''}
      ${canPay?`<button class="sm pri" onclick="finPayment(${p.id},${p.customer_id})">登记收款</button>`:''}
      ${canReq?`<button class="sm" onclick="finRefund(${p.id},${p.customer_id})">退款申请</button>`:''}
      <button class="sm ghost" onclick="finPayments(${p.id})">流水</button></span></td></tr>`;
  const unRow = u => `<tr style="--sc:#d97706"><td class="t" data-l="客户"><b>${esc(u.customer_name)}</b><span class="sub">${esc(String(u.pay_date||'').slice(0,10))} · ${esc(u.kind||'')} · ${esc(u.method||'')}</span></td>
    <td data-l="金额">${m2(u.amount)}</td>
    <td data-l="操作">${canAssign?`<button class="sm" onclick="finAssign(${u.id},${u.customer_id})">归属到订单</button>`:'<span class="hint">无权限</span>'}</td></tr>`;
  const rfRow = r => `<tr style="--sc:#7a2fd6"><td class="t" data-l="客户/订单"><b>${esc(r.customer_name||'')}${r.project_name?' · '+esc(r.project_name):''}</b><span class="sub">${esc(r.requested_name||'')} · ${esc((r.created_at||'').slice(5,16).replace('T',' '))}</span></td>
    <td data-l="金额">${m2(r.amount)}</td>
    <td data-l="原因">${esc(r.reason||'')}</td>
    <td data-l="状态">${r.status==='pending'?'待审批':r.status==='approved'?'已批准':r.status==='rejected'?'已拒绝':r.status==='executed'?'已执行':esc(r.status)}</td>
    <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">
      ${r.status==='pending'&&canApprove?`<button class="sm pri" onclick="finRefundAct(${r.id},'approve')">批准</button><button class="sm danger" onclick="finRefundAct(${r.id},'reject')">拒绝</button>`:''}
      ${r.status==='approved'&&(canApprove||canReq)?`<button class="sm pri" onclick="finRefundAct(${r.id},'execute')">执行退款</button>`:''}
    </span></td></tr>`;
  v.innerHTML = finHead('overview')
    + `<div class="kpis">
      ${kpiCard(m2(sm.contracts), '合同总额', KIC.quote, C.pri, C.priSoft)}
      ${kpiCard(m2(sm.paid), '已收款', KIC.cash, C.ok, C.okSoft)}
      ${kpiCard(m2(sm.balance), '欠款', KIC.warn, C.bad, C.badSoft)}
      ${kpiCard((sm.pendingRefunds||0)+(sm.approvedRefunds||0), '待处理退款', KIC.deal, C.warn, C.warnSoft)}
    </div>
    ${(d.unassigned_contracts || []).length ? `<div class="card" style="margin-bottom:12px"><h3>未归属合同 <span class="hint" style="font-weight:400">共 ${(d.unassigned_contracts || []).length} 份 · 历史合同未关联订单，仍可见可补挂</span></h3>
      <div class="logwrap"><table class="mob"><thead><tr><th>客户 / 合同</th><th>金额</th><th>签订日期</th><th>状态</th><th>操作</th></tr></thead><tbody>
      ${(d.unassigned_contracts || []).map(ct => `<tr style="--sc:#d97706"><td class="t" data-l="客户/合同"><b>${esc(ct.customer_name)} · ${esc(ct.code || '')}</b></td><td data-l="金额">${m2(ct.amount)}</td><td data-l="签订日期">${esc(String(ct.sign_date || '').slice(0, 10))}</td><td data-l="状态">${ct.status === 'draft' ? '草稿' : ct.status === 'active' ? '生效' : ct.status === 'changed' ? '变更' : ct.status === 'done' ? '完成' : esc(ct.status)}</td><td data-l="操作">${(canAssign || canContract) ? `<button class="sm" onclick="finAssignContract(${ct.id},${ct.customer_id})">归属到订单</button>` : '<span class="hint">无权限</span>'}</td></tr>`).join('')}
      </tbody></table></div></div>` : ''}
    <div class="card" id="finUnCard" style="margin-bottom:12px"><h3>未归属收款 <span class="hint" style="font-weight:400">共 ${(S.cache.finUn.total.count||0)} 笔 · ¥${money(S.cache.finUn.total.amount||0)}，历史收款未关联订单，不自动猜测，请明确归属</span></h3>
      <div class="finbar"><input id="finUnQ" value="${esc(S.cache.finUnQ||'')}" placeholder="搜索客户 / 类别 / 方式 / 备注（回车）" onkeydown="if(event.key==='Enter'){S.cache.finUnQ=this.value.trim();viewFinance($('#view'))}">
        <button class="sm" onclick="S.cache.finUnQ=($('#finUnQ').value||'').trim();viewFinance($('#view'))">搜索</button>${S.cache.finUnQ?'<button class="sm ghost" onclick="S.cache.finUnQ=\'\';viewFinance($(\'#view\'))">清除</button>':''}</div>
      <div id="finUnBody">${finUnTableHtml()}</div>
      ${(S.cache.finUn.rows.length < S.cache.finUn.total.count)?`<div style="margin-top:10px"><button class="sm" id="finUnMoreBtn" onclick="finUnMore()">加载更多（已显示 ${S.cache.finUn.rows.length}/${S.cache.finUn.total.count}）</button></div>`:''}
    </div>
    ${(d.refunds||[]).length?`<div class="card" style="margin-bottom:12px"><h3>退款申请</h3>
      <div class="logwrap"><table class="mob"><thead><tr><th>客户/订单</th><th>金额</th><th>原因</th><th>状态</th><th>操作</th></tr></thead><tbody>${d.refunds.map(rfRow).join('')}</tbody></table></div></div>`:''}
    <div class="card"><h3>订单应收 <span class="hint" style="font-weight:400">${(d.projects||[]).length} 单</span></h3>
      ${(d.projects||[]).length?`<div class="logwrap"><table class="mob"><thead><tr><th>客户/订单</th><th>合同额</th><th>已收</th><th>欠款</th><th>操作</th></tr></thead><tbody>${d.projects.map(projRow).join('')}</tbody></table></div>`:emptyBox('还没有交付项目')}
    </div>`;
}
/* 应收账款：合同额 / 已收 / 未收 / 逾期额 + 账龄，支持只看逾期与负责人筛选 */
async function viewFinReceivables(v){
  v.innerHTML = loadingBox();
  const f = S.cache.finAr = S.cache.finAr || { overdue: 0, owner: 0 };
  const qs = new URLSearchParams();
  if (f.overdue) qs.set('overdue_only', '1');
  if (f.owner) qs.set('owner_id', f.owner);
  let d, owners = [];
  try {
    d = await api('/finance/receivables' + (qs.toString() ? '?' + qs.toString() : ''));
    owners = (await api('/owners').catch(() => ({ rows: [] }))).rows || [];
  } catch(e){ v.innerHTML = finHead('receivables') + `<div class="err">${esc(e.message)}</div>`; return; }
  const t = d.totals || { contract_amount: 0, paid: 0, unpaid: 0, overdue_amount: 0 };
  const rows = d.rows || [];
  const m2 = n => '¥' + money(n || 0);
  const AGING = { '未约定': 'p1', '0-30': 'p3', '31-60': 's2', '61-90': 'p4', '90+': 'risk' };
  const rowHtml = r => `<tr style="--sc:#2f6bff">
    <td class="t" data-l="客户 / 项目"><b>${esc(r.customer_name)} · ${esc(r.project_name)}</b><span class="sub">${esc(r.customer_code||'')}${r.stage?' · '+esc(r.stage):''}${r.base_date?' · 基准日 '+esc(r.base_date)+'（'+esc(r.base_source||'')+'）':''}</span></td>
    <td data-l="合同额">${m2(r.contract_amount)}</td>
    <td data-l="已收">${m2(r.paid)}</td>
    <td data-l="未收"><b style="${r.unpaid>0?'color:var(--bad)':''}">${m2(r.unpaid)}</b></td>
    <td data-l="账龄"><span class="tag ${AGING[r.aging]||'p1'}">${esc(r.aging||'未约定')}</span></td>
    <td data-l="逾期天数">${r.overdue_days>0?`<span style="color:var(--bad)"><b>${r.overdue_days}</b> 天</span>`:'—'}</td>
    <td data-l="负责人">${esc(r.owner_name||'—')}</td>
  </tr>`;
  v.innerHTML = finHead('receivables')
    + `<div class="finbar" style="margin-bottom:12px">
      <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12.5px;color:var(--fg2);white-space:nowrap"><input type="checkbox" ${f.overdue?'checked':''} onchange="S.cache.finAr.overdue=this.checked?1:0;viewFinance($('#view'))" style="flex:0 0 auto;width:16px;height:16px;min-width:0;margin:0;accent-color:var(--acc)">只看逾期</label>
      <select style="flex:0 1 200px;max-width:220px" onchange="S.cache.finAr.owner=Number(this.value)||0;viewFinance($('#view'))"><option value="0">全部负责人</option>${owners.map(o=>`<option value="${o.id}"${Number(f.owner)===Number(o.id)?' selected':''}>${esc(o.name)}</option>`).join('')}</select>
      <span class="hint" style="margin-left:auto">${rows.length} 个项目</span>
    </div>
    <div class="kpis">
      ${kpiCard(m2(t.contract_amount), '合同额', KIC.quote, C.pri, C.priSoft)}
      ${kpiCard(m2(t.paid), '已收', KIC.cash, C.ok, C.okSoft)}
      ${kpiCard(m2(t.unpaid), '未收', KIC.warn, C.warn, C.warnSoft)}
      ${kpiCard(m2(t.overdue_amount), '逾期额', KIC.warn, C.bad, C.badSoft)}
    </div>
    <div class="card"><h3>应收账款</h3>
      ${rows.length?`<div class="logwrap"><table class="mob"><thead><tr><th>客户 / 项目</th><th>合同额</th><th>已收</th><th>未收</th><th>账龄</th><th>逾期天数</th><th>负责人</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>`:emptyBox('当前筛选下没有应收记录')}
    </div>`;
}
/* 收款对账：区间收款合计 vs 客户累计已收，只列不一致客户 */
async function viewFinRecon(v){
  v.innerHTML = loadingBox();
  const f = S.cache.finRc = S.cache.finRc || finMonthRange();
  const qs = new URLSearchParams();
  if (f.from) qs.set('from', f.from);
  if (f.to) qs.set('to', f.to);
  let d; try{ d = await api('/finance/reconciliation' + (qs.toString() ? '?' + qs.toString() : '')); }catch(e){ v.innerHTML = finHead('recon') + `<div class="err">${esc(e.message)}</div>`; return; }
  const rows = d.rows || [], t = d.totals || { count: 0, pay_sum: 0, paid_amount: 0, diff: 0 };
  const m2 = n => '¥' + money(n || 0);
  const diffHtml = n => `<b style="color:${n>0?'var(--bad)':(n<0?'var(--ok)':'var(--fg)')}">${n>0?'+':''}${m2(n)}</b>`;
  const rowHtml = r => `<tr style="--sc:#0ea5e9">
    <td class="t" data-l="客户"><b>${esc(r.customer_name)}</b><span class="sub">${esc(r.customer_code||'')}</span></td>
    <td data-l="区间收款合计">${m2(r.pay_sum)}</td>
    <td data-l="客户累计已收">${m2(r.paid_amount)}</td>
    <td data-l="差额">${diffHtml(r.diff)}</td>
  </tr>`;
  v.innerHTML = finHead('recon') + finRangeBar('finRc')
    + `<div class="card"><h3>收款对账</h3>
      <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:12.5px;color:var(--mut);margin:0 0 10px">
        <span>客户 <b style="color:var(--fg)">${t.count||0}</b></span>
        <span>区间收款合计 <b style="color:var(--fg)">${m2(t.pay_sum)}</b></span>
        <span>累计已收 <b style="color:var(--fg)">${m2(t.paid_amount)}</b></span>
        <span>差额 ${diffHtml(t.diff)}</span>
      </div>
      ${rows.length?`<div class="logwrap"><table class="mob"><thead><tr><th>客户</th><th>区间收款合计</th><th>客户累计已收</th><th>差额</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>`:emptyBox('区间内全部一致')}
    </div>`;
}
/* 退款报表：状态合计小卡 + 区间退款明细 */
async function viewFinRefunds(v){
  v.innerHTML = loadingBox();
  const f = S.cache.finRf = S.cache.finRf || finMonthRange();
  const qs = new URLSearchParams();
  if (f.from) qs.set('from', f.from);
  if (f.to) qs.set('to', f.to);
  let d; try{ d = await api('/finance/refunds' + (qs.toString() ? '?' + qs.toString() : '')); }catch(e){ v.innerHTML = finHead('refunds') + `<div class="err">${esc(e.message)}</div>`; return; }
  const rows = d.rows || [], bs = d.by_status || {};
  const m2 = n => '¥' + money(n || 0);
  const stCard = (st, label, ic, color, bg) => { const b = bs[st] || { count: 0, amount: 0 }; return kpiCard(String(b.count||0), `${label} · ${m2(b.amount)}`, ic, color, bg); };
  const RF = { pending: ['待审批','s2'], approved: ['已批准','ok'], rejected: ['已驳回','risk'], executed: ['已执行','acc'], cancelled: ['已取消','p1'] };
  const rowHtml = r => {
    const st = RF[r.status] || [r.status||'—', 'p1'];
    return `<tr style="--sc:#7a2fd6">
    <td class="t" data-l="客户 / 订单"><b>${esc(r.customer_name||'')}${r.project_name?' · '+esc(r.project_name):''}</b></td>
    <td data-l="金额">${m2(r.amount)}</td>
    <td data-l="原因">${esc(r.reason||'—')}</td>
    <td data-l="状态"><span class="tag ${st[1]}">${esc(st[0])}</span></td>
    <td data-l="申请人 / 时间">${esc(r.requested_name||'—')}<span class="sub">${esc(dt(r.requested_at||r.created_at))}</span></td>
    <td data-l="审批人 / 备注">${r.approved_name?esc(r.approved_name):'—'}${r.approve_note?`<span class="sub">${esc(r.approve_note)}</span>`:''}</td>
  </tr>`; };
  v.innerHTML = finHead('refunds') + finRangeBar('finRf')
    + `<div class="kpis">
      ${stCard('pending', '待审批', KIC.warn, C.warn, C.warnSoft)}
      ${stCard('approved', '已批准', KIC.deal, C.ok, C.okSoft)}
      ${stCard('rejected', '已驳回', KIC.warn, C.bad, C.badSoft)}
      ${stCard('executed', '已执行', KIC.cash, C.pri, C.priSoft)}
    </div>
    <div class="card"><h3>退款记录 <span class="hint" style="font-weight:400">共 ${rows.length} 笔 · ¥${money((d.totals||{}).amount||0)}</span></h3>
      ${rows.length?`<div class="logwrap"><table class="mob"><thead><tr><th>客户 / 订单</th><th>金额</th><th>原因</th><th>状态</th><th>申请人 / 时间</th><th>审批人 / 备注</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>`:emptyBox('所选区间内没有退款记录')}
    </div>`;
}
function finUnTableHtml(){
  const st = S.cache.finUn || { rows: [], total: { count: 0, amount: 0 } };
  const rows = st.rows || [];
  const canAssign = hasPerm('finance.assign_payment');
  if (!rows.length) return '<p class="hint" style="padding:6px 2px">当前筛选下没有未归属收款</p>';
  const rowHtml = u => `<tr style="--sc:#d97706"><td class="t" data-l="客户"><b>${esc(u.customer_name)}</b><span class="sub">${esc(String(u.pay_date||'').slice(0,10))} · ${esc(u.kind||'')} · ${esc(u.method||'')}</span></td>
    <td data-l="金额">¥${money(u.amount)}</td>
    <td data-l="备注">${esc(u.note||'')}</td>
    <td data-l="操作">${canAssign ? `<button class="sm" onclick="finAssign(${u.id},${u.customer_id})">归属到订单</button>` : '<span class="hint">无权限</span>'}</td></tr>`;
  return `<div class="logwrap"><table class="mob"><thead><tr><th>客户</th><th>金额</th><th>备注</th><th>操作</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>`;
}
async function finUnMore(){
  const st = S.cache.finUn; if (!st) return;
  const page = Math.ceil(st.rows.length / 100);
  const qs = '?un_page=' + page + (S.cache.finUnQ ? ('&un_q=' + encodeURIComponent(S.cache.finUnQ)) : '');
  try {
    const d = await api('/finance/overview' + qs);
    st.rows = st.rows.concat(d.unassigned || []);
    if (d.unassigned_total) st.total = d.unassigned_total;
    const body = document.getElementById('finUnBody'); if (body) body.innerHTML = finUnTableHtml();
    const btn = document.getElementById('finUnMoreBtn');
    if (btn) { if (st.rows.length >= st.total.count) btn.remove(); else btn.textContent = '加载更多（已显示 ' + st.rows.length + '/' + st.total.count + '）'; }
  } catch (e) { toast(e.message, 'bad'); }
}
function finSetContract(id, cur){
  openModal(`<div class="mhead"><h3>设置合同金额</h3></div><label>合同金额（元）</label><input id="fcAmt" type="number" value="${cur||''}">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="finSetContractGo(${id})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function finSetContractGo(id){
  try{ await api('/finance/contract',{method:'POST',body:JSON.stringify({project_id:id, contract_amount:Number($('#fcAmt').value)||0})}); toast('已保存','ok'); closeModal(); viewFinance($('#view')); }
  catch(e){ toast(e.message,'bad'); }
}
function finPayment(pid, cid){
  openModal(`<div class="mhead"><h3>登记收款</h3></div>
    <div class="row"><div><label>金额（元）*</label><input id="fpAmt" type="number"></div>
    <div><label>日期</label><input id="fpDate" type="date" value="${new Date(Date.now()+8*3600e3).toISOString().slice(0,10)}"></div></div>
    <div class="row"><div><label>方式</label><select id="fpMethod">${PAY_METHODS.map(x=>`<option>${x}</option>`).join('')}</select></div>
    <div><label>类别</label><select id="fpKind">${PAY_KINDS.map(x=>`<option${x==='定金'?' selected':''}>${x}</option>`).join('')}</select></div></div>
    <label>备注</label><input id="fpNote">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="finPaymentGo(${pid},${cid})">保存</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function finPaymentGo(pid, cid){
  const amt = Number($('#fpAmt').value)||0; if(!amt){ toast('金额必填','bad'); return; }
  try{ await api('/finance/payment',{method:'POST',body:JSON.stringify({project_id:pid, amount:amt, pay_date:$('#fpDate').value, method:$('#fpMethod').value, kind:$('#fpKind').value, note:$('#fpNote').value.trim()})});
    toast('已登记','ok'); closeModal(); viewFinance($('#view'));
  }catch(e){ toast(e.message,'bad'); }
}
function finRefund(pid, cid){
  openModal(`<div class="mhead"><h3>发起退款申请</h3></div><label>退款金额（元）*</label><input id="frAmt" type="number">
    <label>退款原因 *</label><input id="frReason" placeholder="如：多收 / 客户取消部分项目">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="finRefundGo(${pid},${cid})">提交申请</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function finRefundGo(pid, cid){
  const amt=Number($('#frAmt').value)||0, reason=($('#frReason').value||'').trim();
  if(!(amt>0)){ toast('金额必须大于 0','bad'); return; } if(!reason){ toast('请填原因','bad'); return; }
  try{ await api('/finance/refund-request',{method:'POST',body:JSON.stringify({project_id:pid, customer_id:cid, amount:amt, reason})}); toast('已提交退款申请，等待审批','ok'); closeModal(); viewFinance($('#view')); }
  catch(e){ toast(e.message,'bad'); }
}
async function finRefundAct(id, act){
  const body = {};
  if(act==='reject'){ const n=(prompt('拒绝原因')||'').trim(); if(!n){ toast('拒绝请填原因','bad'); return; } body.note = n; }
  try{ await api('/finance/refunds/'+id+'/'+act,{method:'POST',body:JSON.stringify(body)}); toast('已'+(act==='approve'?'批准':act==='reject'?'拒绝':'执行'),'ok'); viewFinance($('#view')); }
  catch(e){ toast(e.message,'bad'); }
}
async function finPayments(pid){
  let r; try{ r = await api('/finance/payments?project_id='+pid); }catch(e){ toast(e.message,'bad'); return; }
  openModal(`<div class="mhead"><h3>收款流水</h3></div>${(r.rows||[]).length?r.rows.map(x=>`<div class="tl-item"><div class="th"><b>¥${money(x.amount)}</b><span>${esc(String(x.pay_date||'').slice(0,10))} · ${esc(x.method||'')} · ${esc(x.kind||'')}</span></div>${x.note?`<p class="tc">${esc(x.note)}</p>`:''}</div>`).join(''):'<p class="hint">暂无收款</p>'}
    <div style="margin-top:12px"><button class="sm ghost" onclick="closeModal()">关闭</button></div>`);
}
async function finAssign(payId, cid){
  let d; try{ d = await api('/finance/overview'); }catch(e){ toast(e.message,'bad'); return; }
  const list = (d.projects||[]).filter(p => p.customer_id === cid);
  if(!list.length){ toast('该客户还没有订单，无法归属','bad'); return; }
  openModal(`<div class="mhead"><h3>收款归属到订单</h3></div><label>选择订单</label><select id="faProj">${list.map(p=>`<option value="${p.id}">${esc(p.name)}（合同 ${p.contract_amount?'¥'+money(p.contract_amount):'未设'}）</option>`).join('')}</select>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="finAssignGo(${payId})">确定</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function finAssignContract(ctId, cid){
  let d; try{ d = await api('/finance/overview'); }catch(e){ toast(e.message, 'bad'); return; }
  const list = (d.projects || []).filter(p => p.customer_id === cid);
  if(!list.length){ toast('该客户还没有订单，无法归属','bad'); return; }
  openModal(`<div class="mhead"><h3>合同归属到订单</h3></div><label>选择订单</label><select id="facProj">${list.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="finAssignContractGo(${ctId})">确定</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
}
async function finAssignContractGo(ctId){
  const pid = Number($('#facProj').value)||0;
  try{ await api('/finance/contracts/'+ctId+'/assign',{method:'POST',body:JSON.stringify({project_id:pid})}); toast('已归属','ok'); closeModal(); viewFinance($('#view')); }
  catch(e){ toast(e.message,'bad'); }
}
async function finAssignGo(payId){
  const pid = Number($('#faProj').value)||0;
  try{ await api('/finance/payments/'+payId+'/assign',{method:'POST',body:JSON.stringify({project_id:pid})}); toast('已归属','ok'); closeModal(); viewFinance($('#view')); }
  catch(e){ toast(e.message,'bad'); }
}

async function saveInstallPlan(id){
  try{ await api('/projects/'+id+'/install-plan',{method:'POST',body:JSON.stringify({installer_name:($('#ipName').value||'').trim(), installer_phone:($('#ipPhone').value||'').trim(), install_at:$('#ipAt').value||null})});
    toast('已保存安装安排','ok'); await openProj(id); projTab('log');
  }catch(e){ toast(e.message,'bad'); }
}

function openMoreNav(){
  const rest = navTabs().filter(([k]) => k !== 'admin').slice(4);
  openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="margin:0">我的账号 <span class="hint" style="font-weight:400">${esc(S.me.name || '')}${S.roles[S.me.role] && S.roles[S.me.role] !== S.me.name ? ' · ' + esc(S.roles[S.me.role]) : ''}</span></h3><button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button></div>
    <div class="um-list">${rest.map(([k,n])=>`<button onclick="closeModal();go('${k}')">${esc(n)}</button>`).join('')}${userMenuItems()}</div>`);
}

/* ================= 全部动态 ================= */
let EV_ALL = { rows: [], oldest: 0, hasMore: true };
function resetAppCaches(){ EV_ALL = { rows: [], oldest: 0, hasMore: true }; ACT_SINCE = 0; actStop(); }
async function openEventsAll(){
  openModal(`<div class="mhead"><h3>订单实时动态</h3>
    <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button></div>
    <div id="evAllList" class="feed" style="max-height:60vh">${loadingBox()}</div>
    <div style="margin-top:10px" id="evAllMore"></div>`);
  await eventsAllMore(true);
}
async function eventsAllMore(reset){
  if (reset) EV_ALL = { rows: [], oldest: 0, hasMore: true };
  if (!EV_ALL.hasMore) return;
  const qs = EV_ALL.oldest ? ('?before=' + EV_ALL.oldest + '&limit=50') : '?since=0&limit=50';
  let r; try{ r = await api('/events' + qs); }catch(e){ toast(e.message, 'bad'); return; }
  const add = r.rows || [];
  EV_ALL.rows = EV_ALL.rows.concat(add);
  if (r.oldest) EV_ALL.oldest = r.oldest;
  EV_ALL.hasMore = !!r.has_more && add.length > 0;
  const box = document.getElementById('evAllList');
  if (box) box.innerHTML = EV_ALL.rows.length ? EV_ALL.rows.map(evtLine).join('') : '<p class="hint">暂无动态</p>';
  const more = document.getElementById('evAllMore');
  if (more) more.innerHTML = EV_ALL.hasMore ? '<button class="sm" onclick="eventsAllMore()">加载更多</button>' : '<span class="hint">已显示全部 ' + EV_ALL.rows.length + ' 条</span>';
}

/* ================= 售后（问题单）总览 ================= */
async function viewIssues(v){
  v.innerHTML = loadingBox();
  const f = S.cache.issF = S.cache.issF || { status: 'open', type: '', assignee: '', helper: '', overdue: '', q: '', from: '', to: '', page: 0, scope: 'all' };
  const canAll = hasPerm('issue.view_all');
  if (!canAll) f.scope = 'mine';
  const qs = new URLSearchParams();
  for (const k of ['status','type','assignee','helper','overdue','q','from','to','page','scope']) if (f[k] !== '' && f[k] != null) qs.set(k, f[k]);
  let list, stats = null, assignees = [];
  try{ list = await api('/issues/list?' + qs); }catch(e){ v.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if (canAll) { try{ const sq = new URLSearchParams(); if(f.from) sq.set('from', f.from); if(f.to) sq.set('to', f.to); stats = await api('/issues/stats?' + sq); }catch(e){} }
  try{ assignees = (await api('/assignees')).rows; }catch(e){}
  const rows = list.rows || [], total = list.total || 0, today = list.today || isToday();
  const opt = (items, cur) => items.map(([val, lab]) => `<option value="${val}" ${String(cur) === String(val) ? 'selected' : ''}>${esc(lab)}</option>`).join('');
  const statusOpts = [['open','未关闭'],['pending','待派单'],['assigned','待接单'],['working','处理中'],['review','待复核'],['closed','已关闭'],['','全部']];
  const typeSet = [...new Set((stats ? stats.byType.map(x=>x.type) : rows.map(r=>r.type)).filter(Boolean))];
  const userOpts = (extra) => extra.concat(assignees.map(u => [u.id, u.name + (u.position ? '（'+u.position+'）' : '')]));
  const kpi = (val, label, icon, color, bg) => kpiCard(val, label, icon, color, bg);
  const statsHtml = stats ? `<div class="kpis">
      ${kpi(stats.open, '未关闭', KIC.list, C.pri, C.priSoft)}
      ${kpi(stats.overdue, '逾期', KIC.warn, C.bad, C.badSoft)}
      ${kpi(stats.byStatus.review, '待复核', KIC.quote, C.violet, C.violetSoft)}
      ${kpi(stats.byStatus.pending, '待派单', KIC.proj, C.warn, C.warnSoft)}
      ${kpi(stats.closed, '已关闭', KIC.deal, C.ok, C.okSoft)}
      ${kpi(stats.closedRate + '%', '关闭率', KIC.stats, '#0d9488', '#e6fffb')}
      ${kpi(stats.avgCloseHours + 'h', '平均处理时长', KIC.clock, '#475467', '#f2f4f7')}
    </div>
    <div class="card is-panel" style="margin-top:12px">
      <div class="is-prow"><h3>按类型</h3><div class="is-flow">${(stats.byType||[]).map(t => `<span class="chip">${esc(isTypeLabel(t.type))} <b>${t.n}</b> · 未关 <b style="color:${t.open?C.bad:C.ok}">${t.open}</b>${t.overdue?' · 逾期 '+t.overdue:''}</span>`).join('') || '<span class="hint">暂无</span>'}</div></div>
      <div class="is-prow"><h3>按主责（交付）</h3><div class="is-flow">${(stats.byAssignee||[]).map(t => `<span class="chip">${esc(t.name)} <b>${t.n}</b> · 未关 <b style="color:${t.open?C.bad:C.ok}">${t.open}</b> · 已关 ${t.closed}${t.overdue?' · 逾期 '+t.overdue:''}</span>`).join('') || '<span class="hint">暂无</span>'}</div></div>
      ${(stats.byHelper||[]).length?`<div class="is-prow"><h3>按协同（后端/深化/方案）</h3><div class="is-flow">${stats.byHelper.map(t => `<span class="chip">${esc(t.name)} <b>${t.n}</b> · 未关 <b style="color:${t.open?C.bad:C.ok}">${t.open}</b>${t.overdue?' · 逾期 '+t.overdue:''}</span>`).join('')}</div></div>`:''}
    </div>
  ` : '';
  const rowsHtml = rows.length ? `<div class="logwrap"><table class="mob"><thead><tr><th>客户 / 订单</th><th>问题</th><th>类型</th><th>状态</th><th>主责</th><th>协同</th><th>截止</th><th>提报</th><th>操作</th></tr></thead><tbody>
    ${rows.map(r => {
      const late = r.status !== 'closed' && r.due_at && dt(r.due_at) < today;
      return `<tr style="--sc:${r.status==='closed'?'#c9cdd4':(late?C.bad:C.pri)}">
        <td class="t" data-l="客户/订单"><b>${esc(r.cname||'')} · ${esc(r.project_name||'')}</b></td>
        <td data-l="问题">${esc(r.descr||'')}</td>
        <td data-l="类型"><span class="tag acc">${esc(isTypeLabel(r.type))}</span></td>
        <td data-l="状态"><span class="tag ${isStCls(r.status)}">${IS_STATUS[r.status]||esc(r.status)}</span></td>
        <td data-l="主责">${esc(r.assignee_name||'未派单')}${r.assignee_position?` <span class="hint">${esc(r.assignee_position)}</span>`:''}</td>
        <td data-l="协同">${esc(r.helper_name||'—')}</td>
        <td data-l="截止">${r.due_at?`<span class="tag ${late?'risk':''}">${esc(dt(r.due_at))}${late?' 逾期':''}</span>`:'—'}</td>
        <td data-l="提报">${esc(r.created_name||'')}</td>
        <td data-l="操作"><button class="sm pri" onclick="isOpen(${r.id})">处理</button></td></tr>`;
    }).join('')}
  </tbody></table></div>` : emptyBox(f.q||f.type||f.assignee||f.overdue||f.from||f.to ? '当前筛选下没有问题单，试试清除筛选' : '没有问题单记录');
  const pages = Math.max(1, Math.ceil(total / (list.limit || 50)));
  const scopeSeg = canAll ? `<div class="seg"><button class="${f.scope==='all'?'pri':''}" onclick="S.cache.issF.scope='all';S.cache.issF.page=0;viewIssues($('#view'))">全部问题单</button><button class="${f.scope==='mine'?'pri':''}" onclick="S.cache.issF.scope='mine';S.cache.issF.page=0;viewIssues($('#view'))">只看我的</button></div>` : '';
  v.innerHTML = phead('问题单', `${total} 条${canAll ? ' · 全店' : ' · 我的相关'}`, scopeSeg)
    + statsHtml
    + `<div class="card" style="margin-top:12px"><div class="row">
        <div><label>搜索客户 / 订单 / 问题</label><input id="issQ" value="${esc(f.q)}" placeholder="回车搜索" onkeydown="if(event.key==='Enter'){S.cache.issF.q=this.value.trim();S.cache.issF.page=0;viewIssues($('#view'))}"></div>
        <div><label>状态</label><select onchange="S.cache.issF.status=this.value;S.cache.issF.page=0;viewIssues($('#view'))">${opt(statusOpts, f.status)}</select></div>
        <div><label>类型</label><select onchange="S.cache.issF.type=this.value;S.cache.issF.page=0;viewIssues($('#view'))">${opt([['','全部']].concat(typeSet.map(t=>[t,isTypeLabel(t)])), f.type)}</select></div>
        <div><label>主责人</label><select onchange="S.cache.issF.assignee=this.value;S.cache.issF.page=0;viewIssues($('#view'))">${opt([['','全部']].concat(userOpts([])), f.assignee)}</select></div>
        <div><label>协同人</label><select onchange="S.cache.issF.helper=this.value;S.cache.issF.page=0;viewIssues($('#view'))">${opt([['','全部']].concat(assignees.map(u=>[u.id,u.name])), f.helper)}</select></div>
        <div><label>时间从</label><input type="date" value="${esc(f.from)}" onchange="S.cache.issF.from=this.value;S.cache.issF.page=0;viewIssues($('#view'))"></div>
        <div><label>到</label><input type="date" value="${esc(f.to)}" onchange="S.cache.issF.to=this.value;S.cache.issF.page=0;viewIssues($('#view'))"></div>
        <div><label>&nbsp;</label><label class="tag" style="cursor:pointer"><input type="checkbox" ${f.overdue==='1'?'checked':''} onchange="S.cache.issF.overdue=this.checked?'1':'';S.cache.issF.page=0;viewIssues($('#view'))" style="width:auto;margin-right:4px">仅看逾期</label></div>
        <div><button class="sm ghost" onclick="S.cache.issF={status:'open',type:'',assignee:'',helper:'',overdue:'',q:'',from:'',to:'',page:0,scope:S.cache.issF.scope};viewIssues($('#view'))">清除筛选</button></div>
      </div></div>
      <div class="card">${rowsHtml}
        ${pages > 1 ? `<div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:10px"><button class="sm" ${f.page<=0?'disabled':''} onclick="S.cache.issF.page=Math.max(0,${f.page}-1);viewIssues($('#view'))">上一页</button><span class="hint">${f.page+1} / ${pages}</span><button class="sm" ${f.page+1>=pages?'disabled':''} onclick="S.cache.issF.page=${f.page}+1;viewIssues($('#view'))">下一页</button></div>` : ''}
      </div>`;
}


/* 顶栏按钮（提醒 / 消息 / 改密码 / 新客户）弹出的是普通弹窗，不占用右侧停靠栏 */
['openBell','openMsgCenter','askPassword','openNew','openMoreNav'].forEach(n => {
  const f = window[n];
  if(typeof f === 'function') window[n] = function(){ document.body.classList.remove('dock'); custRowMark(0); return f.apply(this, arguments); };
});


/* ================= 版本号与更新日志（v67 起）。v1.0 起重新计数（之前 v49–v69 的记录已清空）。每次发版：改 APP_VER，在 CHANGELOG 最前面加一条，并把 index.html 里 app.js?v= 的数字加一 ================= */
/* v2.11 电话可点：完整、可拨的号码做成 tel: 链接（手机 / 平板点了直接拨号）；打码的、隐藏的、不是号码的照旧是文字。
   列表行 / 卡片里点电话不触发外层的点击。电脑上样子和普通文字一样。 */
const TEL_RE = /^\+?\d[\d\- ]{6,}$/;
const TEL_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>';
function telOk(p){ return TEL_RE.test(String(p == null ? '' : p).trim()); }
function telLink(p, empty){
  const t = String(p == null ? '' : p).trim();
  if(!t) return esc(empty || '');
  if(!TEL_RE.test(t)) return esc(t);
  return `<a class="tel" href="tel:${esc(t.replace(/[\s-]/g, ''))}" aria-label="拨打 ${esc(t)}" onclick="event.stopPropagation()">${TEL_IC}<span>${esc(t)}</span></a>`;
}
const APP_VER = 'v2.20.2';
const CHANGELOG = [
  ['v2.20.2', '2027-01-02', ['顶部「团队」页合并为一页：去掉「销售团队 | 设计师团队」大切换，销售和设计师的人头卡片排在一起（带销售 / 方案 / 深化角色小标），点谁下面就筛谁，统一一张表',
    '销售卡片显示负责客户数、逾期数、成交额；设计师卡片显示在手单数、超期数与均停天数（来自设计师团队看板数据）；筛选条里多了轻量的「全部 | 销售 | 设计师」角色筛选（仅管理员 / 店长等有设计师看板权限的账号可见）',
    '点设计师卡片后，名单按指派给这位设计师做方案 / 深化的客户筛选，并多显示「已停留」「节点截止」两列，超期整行标红；处于「成交」阶段还没下单的客户，行内直接有「标记已下单」按钮（手机端也有）',
    '看板底部的「设计师团队」摘要卡保留：点卡片或某个阶段块直接跳到统一「团队」页并自动带上「设计师」角色筛选 / 对应阶段筛选；旧版入口（#design、#designers 等链接或旧的本地视图设置）也平滑跳到「设计师」筛选并清掉旧记录',
    '没有设计师看板权限的普通销售保持原来的视图，看不到设计师卡片，也不会去请求设计师看板数据']],
  ['v2.20.1', '2027-01-02', ['看板排版：阶段漏斗回到整行拉满全宽（十二根柱子宽敞显示），客户动态被挤到漏斗下方右侧；渠道占比 / 产品占比 / 成交额排行排在左侧',
    '客户池卡片图形化：环形图展示蓄水池 / 公共池正常 / 公共池超期 / 无效客户占比，中间是池内客户总数，旁边是图例和数字，下面有公共池超期占比条与最久空闲天数（蓄水池、公共池、无效客户都还能点进去）',
    '去掉看板顶部「经营看板 | 设计师团队」双 Tab：看板直接是总览，下方多一张「设计师团队」摘要卡（提案 / 报价 / 定金 / 方案 / 深化 / 下单各自单数与超期标红），点卡片或阶段去团队页的设计师视图',
    '顶部「团队」页新增「销售团队 | 设计师团队」切换，完整的交互式设计师团队看板（按设计师筛选、阶段卡片、超期标红、标记已下单）移到这里']],
  ['v2.20', '2027-01-02', ['阶段漏斗补回「新增」：新增恢复为第一个独立阶段（新录入的客户默认停在「新增」），漏斗柱子上的数与点过去团队名单一致，所有阶段合计就是有效客户总数',
    '「成交」后面新增「下单」阶段：流程变为 新增 → 意向 → 提案 → 报价 → 定金 → 方案 → 深化 → 成交 → 下单 → 生产 → 交付 → 验收 → 无效（12 步）；点「标记已下单」、抛工厂或工厂订单到已下单后，客户自动从「成交」进入「下单」，再由「下单」推进「生产」，「必须先下单才能生产」的闸门照旧任何人不能绕过',
    '已有数据无损迁移：v2.19 的十步客户按规则重算到十二步（成交且已下单的进「下单」），不丢客户',
    '看板布局调整：「阶段漏斗」移到原来「客户动态」的位置，「客户动态」往下移；「同期群转化」暂时隐藏（数据和代码保留）']],
  ['v2.19', '2027-01-02', ['客户流程改为 11 步：意向 → 提案 → 报价 → 定金 → 方案 → 深化 → 成交 → 生产 → 交付 → 验收 → 无效；原有客户与阶段记录按规则无损迁移（方案深化按是否已指派深化拆到方案 / 深化，深化下单有工厂订单的进生产并补上下单时间）',
    '客户阶段只能一格格往前推，进每一步前自动核对：报价要有报价、定金要有定金收款、方案要方案已确认、深化要有深化负责人、成交要合同生效、验收要有验收记录',
    '新增强制闸门：没有完成下单（抛工厂 / 工厂订单到已下单 / 点「标记已下单」）任何人都不能把客户推进到生产，管理员和董事长也一样',
    '新增内置角色「董事长」：与管理员同级，默认可看设计师团队看板、设定订单时间节点、跳阶 / 回退阶段；系统导入导出与账号管理仍归管理员',
    '看板新增「设计师团队」视图：按设计师个人看提案 / 报价 / 定金 / 方案 / 深化 / 下单各阶段单数、平均与最长停留天数、节点截止日与超期；可按设计师或客户 / 小区搜索',
    '领导（管理员 / 董事长）可在客户详情给当前阶段设定截止日期；到期超期后整笔订单标红（阶段看板卡片、团队列表、客户池卡片、交付总览、设计师看板、客户详情），团队页新增「已超期」筛选',
    '节点超期后整点任务每两天发一次站内提醒给责任人与领导（同一天不重复，节点完成 / 取消 / 改期后自动停止并已读）',
    '判定无效放宽到意向到生产阶段都能判（要填原因），交付 / 验收阶段不能再判无效',
    '安全：初始账号（含 admin）默认口令统一 123456、首次登录强制改密，不再生成明文口令文件 初始账号.txt',
    '数据安全：库内快照恢复不再静默截断 2 万行以上的表，超过上限整单拒绝并报告实际写入行数']],
  ['v2.18', '2026-12-31', ['补回「新建交付项目」入口：客户详情「交付」段直接列出该客户的交付项目并可点开项目弹窗（工厂单 / 到货 / 补件 / 验收 / 问题单），带「＋ 创建交付项目」按钮；交付总览页头也加了同一个按钮；看板待办里的「待我确认的交接 / 待推进的交付」不再被隐藏页签挡住', '合同 / 收款 / 应收统一一本账：客户详情新增合同时显示「关联项目」并默认选中唯一活跃项目；登记收款也能选关联项目；后端在客户只有 1 个未结案项目且没传 project_id 时自动兜底绑定；合同口径统一（只算已生效 / 已变更 / 已完成，草稿不算）；财务总览的合同额改用挂到项目的生效合同合计；新增「未归属合同」列表，老的 project_id 为空的合同仍可见、可一键补挂到订单', '每日自动备份 / 手动备份 / 恢复改为动态列出全部业务表（工厂订单、到货、补件、报价单明细、任务、渠道、费用等新表全部纳入），不再漏表', '财务权限与范围修正：店长 / 财务等有财务查看、审批、退款任一权限的岗位都能看应收 / 对账 / 退款报表，财务查看全店数据不再被过滤成空表；财务岗位首页新增「财务概览」（待收款、待处理退款、未归属收款、本月美容未结算）；财务页签按权限显示', '人事可以管理所有非管理员（非老板 / 管理员 / 总经理）的账号与角色，不再只能管纯销售账号；动管理员、老板、总经理账号仍然 403', '方案 / 深化首页工作台补回真实数据：我的设计任务（未完成）、我的量房（待完成）、我的任务都按本人真实记录计数，不再永远是 0', '客户详情「客户确认留底」总览卡改为轻量状态摘要（已留底 N 张 / 暂无 + 去上传 / 去查看跳转），上传 / 删除只在报价、深化、交付各自阶段区保留一份，同一屏不再出现两套上传框', '老板看板清理掉下方重复挂载的旧「经营统计」整块（不再重复 3 环 / 排行 / 漏斗 / 同期群），并消除重复的 DOM id="fnBody"（旧统计漏斗改名 fnBodyOld）', '问题单费用与补件成本保护：已关闭问题单不能直接改金额（先重开或由管理员改），负数金额前后端都拒绝；问题单关联的补件单若问题单费用已计入项目成本，单户毛利不再重复累加补件成本；问题单复核先做完定责 / 退回原因校验再写库，校验失败不会留下脏写', '员工离职 / 交接范围补齐：客户方案 / 深化 / 精尺负责人、设计任务设计师、售后责任方 / 协同人 / 后续负责人、待确认项目交接、工厂订单负责人全部随交接一起转出；离职归档和交接走同一套完整范围', '后端（hw）默认权限收紧：不再自带新增 / 编辑 / 删客户、报价、收款、建项目；保留跟单、问题单、五金、看预算；修改项目合同金额改为单独查「设置合同金额」权限（或管理员），方案 / 深化不能再越权改合同额']],
  ['v2.17.1', '2026-12-31', ['手机端看板「我的待办」里的长文字改成自动换行，不再把页面撑宽把底部导航挤出去', '手机端单户毛利卡片的「合同额」改短标签并允许换行，金额不再被挤成竖排乱码', '手机端交付总览「到货 / 异常」的日期保持一行显示，不再被挤成三行', '电脑端交付总览、单户毛利两张表调高可显示高度，行数少时不再被裁掉半行', '客户详情「记录」时间线里的售后类型统一显示中文（色差、安装损坏等），不再露出英文原码', '美容结算月份只保留一个中文月份选择器（如 2026 年 12 月），去掉重复的浏览器月份控件']],
  ['v2.17', '2026-12-31', ['顶栏补齐常用一级入口：「客户池」直接打开公共池 / 蓄水池 / 无效客户统一管理页（认领审批、分配、回正常、判无效、跑流转都在一处）；「交付」是全店交付项目的工厂下单、分批到货、安装验收进度总览，点一行直达对应项目；「财务」回到顶栏（总览 / 应收账款 / 收款对账 / 退款报表 / 单户毛利 / 美容结算）。手机上底部导航给前 4 个入口，其余收进「我的」', '报价定稿、深化图确认、安装验收三个关键节点可以上传 1–4 张确认留底（微信确认截图、纸质签字照等）：卡片上写清「已留底 N 张 / 暂无确认凭证」，点缩略图看大图，可补传、可删除；和收款凭证 / 问题单照片走同一套上传与鉴权（只收位图，SVG 一律拒绝，文件走 /api/file 鉴权 + nosniff）', '财务新增「单户毛利」：合同额（含已批增项减退款）− 已录工厂成本 − 安装成本 − 补件成本 − 问题单费用（计入项目成本的）。工厂成本、安装成本、补件成本是这一版新加的成本字段，可以在单户毛利里直接录入；某项还没录就显示「未录」而不是 0，毛利只按已录成本算并标出哪几项未录', '财务新增「外部美容师傅按月结算清单」：汇总每月现场美容 / 美容修复 / 责任方是外部美容的问题单（客户、项目、师傅/单位、金额、结算状态），可标记已结算 / 未结算、可填金额，支持一键导出 CSV（已做 CSV 公式注入转义：= + - @ 开头的单元格前加单引号）', '问题单定责的「责任方」新增「外部美容」选项，美容工单可以选它并填师傅 / 单位名', '手机端导航重新排过：底部 4 个一级入口 + 「我的」里收其余入口，≤480px 不溢出、不挤换行']],
  ['v2.16', '2026-12-31', ['看板多了一个独立的「客户池」模块：左边蓄水池、右边公共池，显示各自户数、待认领和公共池超期未认领户数（按现有字段真实计算），点一下就打开对应的客户池，「无效」客户数也放在这个模块里',
    '「客户动态」只保留跟进提醒（最新动态 / 已逾期 / 报价未签 / 今日待跟），不再混着客户池；阶段漏斗也只聚焦成交前 → 成交后，不再画「无效」那根灰柱',
    '「整体转化」在没设本月目标时不再白占两个空灰圈：缩成一条「去设置」的轻提示，只突出意向 / 定金 / 成交三个实心转化率圆环',
    '右栏「方案 / 深化在手」进度条右侧留出间距，不再让「最久 0 天」贴到框边',
    '问题单页的类型、主责、协同统计改成紧凑的横向流式芯片，筛选栏和问题单表格在 1920×1040 首屏就能看到；问题类型全部显示中文（漏发五金、安装损坏、尺寸不符等），不再露出英文原码；7 张 KPI 卡按语义用不同图标',
    '安全问题收口：未改初始密码前只放行改密 / 查看当前用户 / 退出，登录后直接弹改密窗口；登录连续失败会增加频次限制；HTTPS 访问时会话 cookie 带 Secure；会话过期时间统一用 UTC 比较，不再提前几小时失效',
    '删除客户（回收站彻底清理）时，会把它名下的项目、报价单、合同、收款、问题单、工厂订单与补件、设计任务与版本、交接卡、待办、消息、照片等一并清掉，不再留孤儿数据',
    '导入全部数据时给解压后的体积加了上限（512MB），遇到压缩炸弹或异常大文件会直接拒绝并提示，不会把服务撑爆']],
  ['v2.15', '2026-12-27', ['角色权限里多了一个开关「管理员同等权限」：以前只有管理员能做、能收到的事，勾上这个的角色也可以——审批意向金退款、替方案/深化点「已完成」、改门店外观，以及客户进池、退款申请、认领申请这些通知。默认只有总经理开着，只有管理员能开关它',
    '店长不再默认收到「客户进了池子」和「退款申请」的通知；要收，在店长角色里勾上这个开关',
    '导入数据、恢复备份、下载备份仍然只有管理员能做']],
  ['v2.14', '2026-12-27', ['有「看全店客户进度」权限的销售看全店看板时，「客户动态」里多了「今天先跟谁」：列出自己名下逾期、今天到期、报价没签的客户，点一位直接写跟进；今天没有要跟的，就列接下来要跟的几位。不用再切到「我的」']],
  ['v2.13', '2026-12-27', ['新增客户时可以选「产品」——这位客户用的是哪个厂家或品牌的货，可以选几个；产品名单在 设置 → 规则 →「产品字典」里自己加、改名、排顺序、删除',
    '客户详情、客户池的卡片上能看到产品，同样在「编辑档案」里改；团队页多了一个「全部产品」筛选',
    '渠道录错了可以后改：客户详情 →「编辑档案」里多了「渠道」，改完会记一条「改渠道 旧 → 新」，看板渠道占比和团队页跟着变',
    '有「看全店客户进度」权限的人，看板也能看全店了：漏斗、转化、经营数字、渠道和产品占比、排行、客户动态都和老板看到的一样，别人的客户照旧只露姓名和进度；右上角可以在「全店 / 我的」之间切换',
    '看板多了「产品占比」图：点某个产品，直接跳到团队页看这些客户，名单条数和图上的数一致',
    '销售自己的看板不再空着：最上面是和老板看板一样的大数字，「我的漏斗」「我的整体转化」直接摆出来；今天没有要跟的客户时，列出接下来要跟的几位，写着还有几天']],
  ['v2.12', '2026-12-26', ['看板的阶段漏斗换成细高的柱子：蓝色是成交前，绿色是成交后，灰色是无效，下面直接写成交前、成交后各几位；点柱子照旧跳到团队名单',
    '整体转化单独占一行，五个一样大的圆环：本月目标、新增、意向、定金、成交；本月目标超额了照实显示，不再卡在 100%',
    '消息分成两组：「等你处理」排前面，带一个按钮，点了直接到办事的地方（认领通过/驳回、退款审批、去分配、点已完成），事情办完这条自己消掉；「知道一下」点了打开对应客户。客户被转走会通知原负责人，交接会通知接手的人',
    '铃铛红点不会再自己变成 0：写完跟进、换个页面，数字都跟着最新的走；应收未收只算已成交、合同已生效的客户',
    '看板上的数字偶尔停在一个错的数上（比如新增客户明明 29 位却显示 6）的毛病修好了',
    '成交额只有一个算法了：客户到了「成交客户」及以后的阶段、合同没取消，按合同签订日期算在哪个月。看板的成交额、本月目标、成交额排行三处是同一个数。新增、意向、定金、成交率、已收款还是原来的算法',
    '管理员名下不能有客户：管理员新建或导入客户时要选一位负责人（或放蓄水池）；改负责人、池里分配、认领、转交、交接都不能选管理员']],
  ['v2.11', '2026-12-26', ['登录页换了新样子：深色锁屏，大时钟和日期，输入账号密码点箭头直接进；登录之前页面上不出现任何店里的数据',
    '打开更快：页面和数据都压缩后再传，第一次打开要下载的东西只有原来的四分之一左右，再次打开没变的部分不重复下载',
    '新权限「看全店客户进度（隐藏客户信息）」（设置 → 角色里勾，默认都不勾）：勾了以后能看到别人名下客户的名字、进度和金额，看不到电话、微信、地址、备注、跟进内容和文件，也不能改。顺带补了两个老漏洞：以前不是自己名下的客户，知道编号也能录报价 / 收款、打开文件，现在都不行了',
    '手机和平板上，客户详情和客户池里显示的完整电话可以直接点，点了就拨号（打了码的、看不到的号码不能点）',
    '登录不掉线：只要还在用，登录会自动往后续，不会用着用着突然要重新登录；连续 30 天没打开才需要重新登录',]],
  ['v2.10', '2026-12-26', ['「阶段漏斗」改成数现在停在每个阶段的客户有几位（以前是走到过这一步就算），不分录入时间，所以柱子上的数和点过去团队名单里的数对得上；深化下单、落地交付安装有客户停着时也会显示出来，销售在「看我的漏斗」里能看到自己名下全部阶段的客户（含成交、交付安装、已结案），点柱子就到名单；「销售对比」同样按现在算，「成交」一格是已经成交的全部客户，成交率 = 已成交 ÷ 名下全部客户', '团队页的阶段筛选里多了一项「意向+报价」，一次把意向客户和方案报价两个阶段的客户都筛出来', '「整体转化」四个环也能看个人了：和阶段漏斗用同一个选人，在哪一块选了谁，两块一起变成这个人的；看个人时第一个环只写他本月新增几户（目标是全店的，不拆到人）', '漏斗最右边多了一根灰色的「无效」，是现在被标成无效的客户数，点了能看到这些客户', '客户进了公共池以后就不在原来销售名下了：他的名单、今天先跟谁、漏斗、逾期这些都不再有这位客户，负责人写「无」，原负责人记在客户池的卡片上；要拿回来得在客户池里申请认领', '改成「定金客户」不用再凑够两笔收款了，收款里有一笔定金就能改；没有定金时会提示「先在收款里记一笔定金」', '右上角的消息点一下就直接去该去的地方，不再只是标成已读：客户进了公共池或蓄水池、有人申请认领，打开客户池并停在那位客户（管理员直接看到通过 / 驳回）；认领通过了、分给你一位客户，直接打开这位客户；认领没通过，回到客户池；退款待审批，管理员直接到看板上能批的那一条，批完或驳回的消息打开客户的收款；责任转交打开确认框', '消息对应的客户已经删除或不在你名下时，会说一句原因，不再弹出打不开的空白页', '以前收到的旧消息也按同样的规则跳', '看板「经营数字」标题旁的说明文字去掉了']],
  ['v2.9', '2026-12-26', ['客户池（公共池、蓄水池）认领之前能看清是什么客户了：每位客户一张卡，有阶段、意向、地址、户型面积、渠道、哪天谁录入的、原负责人、放了几天、备注和最近一条跟进', '点卡片上的「看详情」可以看完整备注和最近 5 条跟进，只能看不能改；认领通过后客户才归你、才能写跟进', '池里客户的手机号在认领通过前只显示打码的（138****1234），管理员看到的是完整号码', '客户池可以按姓名、地址搜，可以换排序；管理员批认领时也能看到同样的客户信息；认领、撤回后弹层不再自己关掉', '平板上客户池提到上面：竖着拿时「客户动态 / 客户池」紧跟在经营数字下面，横着拿时放在右边一栏、和漏斗并排；销售看板的「公共池 / 蓄水池」放到「今天先跟谁」最上面', '阶段漏斗能点了：点柱子或下面的阶段名，直接到团队页看这个阶段的客户；漏斗选的是某个销售时，只看这个人的', '平板竖着拿时团队名单改回表格，地址不再被截断'], ''],
  ['v2.8', '2026-12-26', ['精尺只填两样：谁去精尺、哪天精尺，填了会记进客户的记录里；原来的预约量房和设计任务不在这里显示了', '交付改成四步一条线：下单（下单日期、预计到货）→ 送货 → 安装（日期、师傅）→ 验收（日期、验收单照片、遗留问题或补件），填了日期这一步就算走完，走到哪一眼能看出来', '方案和深化不用传图纸，只记时间：指派给谁，那个人的铃铛会收到提醒；做完点一下「方案已完成」或「深化已完成」，系统记下是谁、哪天完成、用了几天，并提醒这位客户的销售；换人重新算', '方案、深化在团队页的「待我处理 / 已完成」按这个来：指派给我、还没点完成的就是待我处理，名单上可以直接点完成', '管理员和店长的看板多一块「方案 / 深化在手」：每个人手上还有几单没完成、最久的等了几天；都做完了这一块不显示', '铃铛有新提醒时会响一声（页面要开着；手机锁屏或切到别的 App 时不会响）；不想听可以在右上角头像菜单里关掉，每个人各管各的']],
  ['v2.7', '2026-12-26', ['电脑上点开客户，右边的详情面板加宽成两栏：左边是进度、写跟进和记录，右边是报价、收款、合同、精尺、交付、档案，不用再在窄条里一直往下拉；手机上不变', '成交金额不用单独填：客户的合同金额加起来就是成交金额（取消的合同不算），看板的成交额、收款进度、排行都跟着合同走；客户详情顶上只留 报价、已收、跟进次数，合同金额在「合同」那一段看', '新增合同、新建设计任务里不再显示「关联项目」这一格', '管理员账号 admin 的密码不会再被导入或恢复覆盖：导入数据、恢复快照、恢复备份之后，管理员还是用原来的密码登录；其他账号的密码以导入的文件为准', '团队名单里加了「地址」一列（小区 + 详细地址），手机上显示在姓名下面一行；搜索框也能搜地址', '团队页的「工具」按钮去掉了，导出导入只在 设置 → 数据与备份 里操作', '看板上的「我的工作台」入口去掉了；有待审批的意向金退款时，直接显示在看板右边的「客户动态」里，管理员点一下就能通过或驳回', '看板的柱状图鼠标移上去时，提示框改到图的下面，不再挡住柱子上的数字']],
  ['v2.6', '2026-12-26', ['管理员新建客户报错的问题修好了：之前管理员建的客户会自动挂到「老板」账号名下，老板账号归档后就建不了；现在管理员建的客户归管理员自己，随时可以再转给销售', '系统里不再有「老板」这个角色，管理员就是最高权限，所有功能都能用', '阶段「方案下单」改名「深化下单」，已有客户和记录一起改了', '客户详情页简化：上面一行看清姓名、阶段、电话、销售和跟进期限；进度条只突出当前阶段；改阶段、改负责人收进「修改」里；写跟进和跟进记录放在最前面；客户档案默认收起', '客户详情不再分页签：点开客户，进度、跟进、报价、收款、合同、精尺、交付、档案一页看完；没内容的那段缩成一行', '「记录」和「时间轴」合成一条，和跟进记录放在一起，可以切「只看跟进」', '客户详情里的「设计」改叫「精尺」', '自动进公共池的天数默认改成 8 天，并且必须比跟进期限大，填小了会提示', '「分配池客户 / 通过认领」默认只有管理员有，店长要用的话由管理员在 设置 → 角色与权限 里打开', '客户进公共池或蓄水池都会提醒：自动进的、手动移的、新建时直接放进蓄水池的，都提醒管理员和店长', '意向金退款只能由管理员审批，其他人看到的是「待管理员审批」', '报价不再分版本：每位客户只有一份报价（全款金额、报价时间、一份报价单），改金额或重新上传就是替换，改动记在「记录」里']],
  ['v2.5', '2026-12-26', ['跟进不用再选「下次跟进」日期了：新客户 3 天内要写第一条跟进，之后每次跟进完 7 天内要再跟一次，到期没写就算逾期；这两个天数在 设置 → 规则 里可以改', '原来的「蓄水池」改名叫「公共池」（没人跟进自动进去），客户进了公共池会给老板、店长发提醒', '新增「蓄水池」：录客户时可以直接放进去，没有负责人，也没有跟进期限', '两个池的客户都改成先申请认领、通过了才归你；谁能通过和分配，由角色里的新开关「分配池客户 / 通过认领」决定', '报价按版本存：每版填全款金额、可以传报价单文件，客户详情里直接看到项目全款金额和当前版本的时间', '收款类型改成 意向金、定金、中期款、全款 四种；收款方式多了 现金、对公账户', '意向金可以退：先申请，审批的人点「通过并退款」，谁申请、谁批、什么时候、退多少都留着记录', '客户详情把「概览」和「跟进」合成一页：最上面是项目进度，下面直接写跟进、看跟进记录，再下面是客户档案；阶段、负责人、方案、深化在一处改', '设置 → 数据与备份 里多了「导出全部数据」和「导入数据」：导出一个文件带走所有数据和上传的文件；导入前会自动存一份快照，导错了可以恢复']],
  ['v2.4', '2026-12-21', ['防止不同销售录同一个人：有手机号的，同号全店只能有一个；没填手机号的，姓名和小区跟已有客户一样时会提醒，确认不是同一个人才能建', '修了一个问题：新增客户连点两下「创建」会建出两个一样的客户，现在只会建一个', '业务规则里的天数、上限、目标不能再填负数或小数，填错会提示', '没有保存权限的账号打开业务规则只能看、不能改', '每月 1 号凌晨打开业务规则，目标框不再显示成上个月的', '出错提示以前是一行没底色的字、容易看漏，现在是带红框的提示条']],
  ['v2.3', '2026-12-21', ['修了一个问题：新增客户时的渠道下拉以前是写死的，现在跟着设置里的渠道字典走']],
  ['v2.2', '2026-12-21', ['整体转化第一个环的名字从「获客进度」改成「新增」']],
  ['v2.1', '2026-12-21', ['修了一个问题：同一台电脑不刷新页面换账号登录后，客户动态会显示成空的，现在换账号进来马上重新拉']],
  ['v2.0', '2026-12-21', ['「要盯的事」改名「客户动态」，多了一栏最新动态：谁刚录了新客户、改了阶段、写了跟进、换了负责人、收了款，自动刷出来，点一下进客户', '逾期、报价未签、今日待跟、蓄水池四个数字排成一排，点哪个看哪份名单']],
  ['v1.9', '2026-12-21', ['看板一打开默认看本月（以前默认是全部时间），想看别的时间段在右上角切换', '整体转化旁边那句「区间内实际回款…」去掉了']],
  ['v1.8', '2026-12-21', ['整体转化改成四个环：获客进度（本月新增占目标）、意向占新增、定金占意向、成交占定金', '本月新增客户目标可以自己填：设置 → 规则 →「本月新增客户目标（户）」', '阶段漏斗的柱子带上了影子：实心柱是这一步的户数，背后的虚线框是上一步的人数，空出来的就是没走到的，比例直接写在柱子里', '户数按「走到过这一步」算：已经成交的客户，也算进意向和定金里']],
  ['v1.7', '2026-12-21', ['阶段漏斗里的销售对比不再只列前 6 名，所有人都显示：人少时七个阶段一起看，人多时自动换成一次看一个阶段、上面一排按钮切换，每个人一根大柱子', '点某个阶段的标题可以放大看这个阶段', '所有图都能互动了：鼠标放上去（手机点一下）会弹出具体数字，当前这根变亮、其他变淡', '销售对比里指到某个人，他在每个阶段的柱子会一起亮起来', '数字打开时会从 0 滚到实际值，切换漏斗时有过渡动画']],
  ['v1.6', '2026-12-21', ['阶段漏斗从圆环换成粗柱子：每个阶段一根，柱子越高客户越多，上面写户数和占比，下面写这一步掉了几户，掉得最多的标红', '「销售对比」改成按阶段比：新增、意向、报价、定金、深化、成交各一格，每个销售一根柱子，第一名亮色、名字写在上面；最后一格比成交率', '点某个销售的柱子，直接看他个人的完整漏斗', '柱子打开时有长高的动画', '经营数字配了小图：客户数旁边是近几个月每月新增，成交额旁边是每月成交户数，已收款旁边是收款进度环']],
  ['v1.5', '2026-12-20', ['兼任多个角色的人（比如销售兼方案），团队页的筛选按他全部角色合并：除了逾期、今日要跟、报价未签，还有待我处理、已完成；兼财务的再加未收齐、已收齐', '逾期、今日要跟、报价未签只算自己名下的客户，指派给他做方案或深化的客户不再算进来', '手机上筛选按钮换行显示，不用横着滑']],
  ['v1.4', '2026-12-20', ['看板首页不再显示报价额', '团队页的筛选直接摆在列表上面，不用再点「更多」；每个渠道一个颜色；列表里加了「意向」', '一个人可以有好几个角色：设置 → 人员与权限里新增、编辑员工时角色可以多选', '客户详情的项目进度：九个阶段的名称和负责人直接排成一行', '各个模块标题旁边的灰色解释文字都去掉了']],
  ['v1.3', '2026-12-20', ['团队页重排：管理员顶上每个销售一张卡（手上几户、逾期几户、成交几户），点谁就只看谁的客户', '筛选换成一排快捷按钮：全部、逾期、今日要跟、报价未签、蓄水池；其余筛选、导出、导入都在「更多」里', '列表里加了「渠道」；手机上每个客户两行，一屏能看得更多，逾期标红', '阶段页九段排成一行；客户详情的进度改成一行圆点', '方案、深化登录后能看到指派给自己的客户，点开直接进「设计」；财务能看到有报价或收款的客户，点开直接进「收款」']],
  ['v1.2', '2026-12-20', ['阶段漏斗的「销售对比」改成每人一行圆环：每一步掉了几户直接写在圈里，掉得最多的那步是红圈；横着看一个人卡在哪，竖着比同一步谁掉得多；点名字能看他的完整漏斗']],
  ['v1.1', '2026-12-20', ['已成交的客户（成交、方案下单、交付安装、已结案）不再出现在逾期和今日待跟进的提醒里，客户列表里也不再标红「逾期」', '客户详情里的方案负责人只能选方案岗的人，深化负责人只能选深化岗的人']],
  ['v1.0', '2026-12-20', ['第一版正式上线', '顶上一条导航：看板、团队；设置、改密码、更新日志、退出都在右上角头像里', '管理员看板一屏看完：左边经营数字和整体转化，中间阶段漏斗、渠道、成交额排行，右边要盯的事和同期群转化', '阶段漏斗是一排彩色圆环，顶上一句话说清总转化和哪一步掉人最多，可切换整个团队、销售对比、单个销售', '销售的看板是「今天先跟谁」：左边名单，右边直接写跟进，保存后自动跳到下一位', '客户详情里改阶段、池状态、负责人要点「保存」才生效；任何信息保存后，看板和客户列表自动刷新', '手机上单独排过：底部 看板 / 团队 / 我的，图表卡片左右滑']],
];
function openChangelog(){
  openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="margin:0">更新日志 <span class="hint" style="font-weight:400">当前版本 ${APP_VER}</span></h3>
    <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal()">✕</button></div>
    <div class="clog">${CHANGELOG.map(([v, d, items], i) => `<div class="clog-i"><div><div class="clog-v ${i ? '' : 'now'}">${v}</div><div class="clog-d">${d.slice(5)}</div></div>
      <ul class="clog-t">${items.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`).join('')}</div>`);
}
(function(){ const paint = () => { const c = document.getElementById('verChip'); if(c) c.innerHTML = `${APP_VER}<span> · 更新日志</span>`; };
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paint); else paint(); })();

/* 页面切换淡入 + 看板大数字滚动（系统开了「减少动态效果」就不做） */
(function(){
  const calm = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const _go = go;
  go = function(t){ const prev = S.tab; _go(t); if(calm() || prev === S.tab) return; const v = document.getElementById('view'); if(!v) return;
    v.classList.remove('v-enter'); void v.offsetWidth; v.classList.add('v-enter'); setTimeout(() => v.classList.remove('v-enter'), 400); };
  const RE = /^(¥?)(\d[\d,]*)(\.\d+)?$/;
  const run = el => { const m = RE.exec(el.textContent.trim()); if(!m) return; const to = Number(m[2].replace(/,/g, '')); if(!to || to < 2) return;
    const key = el.textContent.trim(); if(el.dataset.cu === key) return; el.dataset.cu = key;
    const comma = m[2].includes(','), t0 = performance.now(), D = 600;
    const step = now => { if(el.dataset.cu !== key) return; const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3), n = Math.round(to * e);
      el.textContent = k < 1 ? m[1] + (comma ? n.toLocaleString('en-US') : String(n)) : key; if(k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step); };
  let seen = '';
  const scan = () => { if(calm() || S.tab !== 'home') { seen = ''; return; } /* 带 .cu 的数字归 kfCount 滚，这里不再碰：两套一起滚时，这一套会把滚到半路的数当成终点，数字就停在一个错的数上（手机、平板掉帧时容易出） */
    const els = [...document.querySelectorAll('#view .kb-kpi .v')].filter(e => !e.children.length && !e.classList.contains('cu'));
    const sig = els.map(e => e.dataset.cu || e.textContent.trim()).join('|'); if(sig === seen) return; seen = sig; els.forEach(run); };
  const start = () => { const v = document.getElementById('view'); if(!v) return; let tm = 0; new MutationObserver(() => { clearTimeout(tm); tm = setTimeout(scan, 30); }).observe(v, { childList: true, subtree: true }); };
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

(function(){ const _r = render; render = function(){ _r(); const v = document.getElementById('view'); if(!v) return;
  const home = S.tab === 'home'; v.classList.toggle('kb-fitpage', home); if(!home) delete v.dataset.kb;
  if(typeof kbRangePaint === 'function') kbRangePaint(); if(typeof closeUserMenu === 'function') closeUserMenu(); }; })();

/* 客户相关的保存成功后，自动刷新详情后面的那一页（见 custRefreshBehind） */
/* 成交及之后阶段的客户不再做跟进提醒（逾期 / 今日待跟进）：接口返回的名单在这里统一去掉 */
function noFollowStage(st){ const i = (S.stages || []).indexOf('成交'), k = (S.stages || []).indexOf(st); return i >= 0 ? k >= i : ['成交', '下单', '生产', '交付', '验收'].includes(st); }
function dashNoFollow(d){ if(!d || typeof d !== 'object') return;
  ['overdue', 'todoDue'].forEach(k => { if(Array.isArray(d[k])){ if(d[k].length >= 30) d[k === 'overdue' ? '_odFull' : '_tdFull'] = true; d[k] = d[k].filter(c => !noFollowStage(c.stage)); } }); }
(function(){ const _api = api; api = async function(path, opt){ const r = await _api(path, opt);
  try{ if(/^\/(dashboard|me\?dash=1)/.test(path)){ const d = r && r.dash ? r.dash : r; dashNoFollow(d); if(d && typeof d === 'object'){ S.bell = d; S.bellAt = Date.now(); if(typeof paintBell === 'function') paintBell(); } } }catch(e){}
  try{ const m = opt && opt.method; if(m && m !== 'GET' && /^\/(customers|reservoir|finance|pools|transfers|trash)\b/.test(path) && typeof bellSoon === 'function') bellSoon(); }catch(e){}
  try{ const m = opt && opt.method; if(m && m !== 'GET' && /^\/(customers|reservoir)\b/.test(path) && typeof custRefreshBehind === 'function') custRefreshBehind(); }catch(e){}
  return r; }; })();


/* ================= v2.5 新增：跟进期限、报价版本、意向金退款、全部数据导出导入 ================= */
function custDeadline(c){
  if(!c || !c.next_follow_at || noFollowStage(c.stage) || (c.pool && c.pool !== '正常' && c.pool !== '待跟进')) return { txt: '' };
  const d = dt(c.next_follow_at), t = cnToday();
  if(d < t) return { txt: '跟进已逾期 ' + kbDays(t, d) + ' 天', od: 1 };
  if(d === t) return { txt: '今天要写跟进', od: 0 };
  return { txt: '跟进期限 ' + d.slice(5), od: 0 };
}
async function addQuoteVer(id){
  const amount = Number($('#qvAmt').value) || 0;
  if(!(amount > 0)){ toast('全款金额必填', 'bad'); return; }
  if(window.__qv) return; window.__qv = 1;
  const f = $('#qvFile') && $('#qvFile').files[0];
  try{
    let file_key = null, file_name = null;
    if(f){
      if(f.size > 12 * 1024 * 1024) throw new Error('报价单文件太大（超过 12MB）');
      toast('报价单上传中…');
      const fd = new FormData(); fd.append('file', f); fd.append('cid', String(id));
      const up = await api('/upload', { method: 'POST', body: fd, headers: { 'x-sid': S.sid || '' } });
      file_key = up.key; file_name = f.name;
    }
    await api('/customers/' + id + '/quote-versions', { method: 'POST', body: JSON.stringify({ amount, file_key, file_name, note: ($('#qvNote').value || '').trim() }) });
    toast('报价已保存', 'ok'); S.dash = null; await openCust(id, 'quote');
  }catch(e){ toast(e.message, 'bad'); }
  finally{ window.__qv = 0; }
}
async function delQuoteVer(id, vid, ver){
  const reason = prompt('删除 V' + ver + ' 的原因');
  if(reason === null) return;
  if(!reason.trim()){ toast('要填原因', 'bad'); return; }
  try{ await api('/customers/' + id + '/quote-versions/' + vid, { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) });
    toast('已删除 V' + ver, 'ok'); S.dash = null; await openCust(id, 'quote');
  }catch(e){ toast(e.message, 'bad'); }
}
function askYxRefund(cid, pid, max){
  openModal(`<div class="mhead"><h3>申请退意向金</h3></div>
    <label>退款金额（元）*</label><input id="yxAmt" type="number" inputmode="decimal" value="${max}">
    <label>退款原因 *</label><input id="yxReason" placeholder="如：客户不做了">
    <div style="margin-top:16px;display:flex;gap:8px"><button class="pri" onclick="yxRefundGo(${cid},${pid})">提交申请</button><button class="ghost" onclick="openCust(${cid},'pay')">取消</button></div>`);
}
async function yxRefundGo(cid, pid){
  const amount = Number($('#yxAmt').value) || 0, reason = ($('#yxReason').value || '').trim();
  if(!(amount > 0)){ toast('金额必须大于 0', 'bad'); return; } if(!reason){ toast('请填原因', 'bad'); return; }
  if(window.__yx) return; window.__yx = 1;
  try{ await api('/finance/refund-request', { method: 'POST', body: JSON.stringify({ customer_id: cid, payment_id: pid, amount, reason }) });
    toast('已提交退款申请，等待审批', 'ok'); await openCust(cid, 'pay');
  }catch(e){ toast(e.message, 'bad'); }
  finally{ window.__yx = 0; }
}
async function yxRefundAct(cid, rid, act){
  const body = {};
  if(act === 'approve'){ if(!confirm('通过并退款？会记一笔冲销，已收金额相应减少。')) return; body.execute = true; }
  if(act === 'reject'){ const v = prompt('驳回原因'); if(v === null) return; if(!v.trim()){ toast('驳回要填原因', 'bad'); return; } body.note = v.trim(); }
  try{ await api('/finance/refunds/' + rid + '/' + act, { method: 'POST', body: JSON.stringify(body) });
    toast(act === 'reject' ? '已驳回' : '已退款', 'ok'); S.dash = null;
    // 提醒补丁二：财务只看得到有钱款的客户，意向金退完这位客户他就看不到了——那就直接关掉，不留一个「无权查看」的空抽屉
    let still = true; try{ await api('/customers/' + cid); }catch(e){ still = false; }
    if(still) await openCust(cid, 'pay'); else { closeModal(); if(S.tab === 'list' && typeof teamLoad === 'function') teamLoad(); }
  }catch(e){ toast(e.message, 'bad'); await openCust(cid, 'pay'); }
}
/* 全部数据：导出一个 .kfdata 文件；导入 = 分段上传 → 校验 → 确认 → 自动快照 → 整体替换 */
function dlAll(){ toast('正在打包全部数据，稍等…'); window.location.href = '/api/data/export'; }
const IMP_NAMES = { customers: '客户', followups: '跟进记录', quote_versions: '报价', payments: '收款', contracts: '合同', projects: '交付项目', photos: '上传的文件', users: '账号' };
async function impChosen(inp){
  const f = inp.files && inp.files[0]; inp.value = ''; if(!f) return;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => b.toString(16).padStart(2, '0')).join('');
  const CH = 8 * 1024 * 1024, n = Math.max(1, Math.ceil(f.size / CH));
  openModal(`<div class="mhead"><h3>导入数据</h3></div><p id="impMsg">正在上传文件…</p>`);
  try{
    for(let i = 0; i < n; i++){
      const r = await fetch('/api/data/import/chunk?id=' + id + '&i=' + i, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-sid': S.sid || '' }, body: f.slice(i * CH, (i + 1) * CH) });
      const j = await r.json().catch(() => ({}));
      if(!r.ok) throw new Error(j.error || ('上传失败 ' + r.status));
      const m = $('#impMsg'); if(m) m.textContent = '正在上传文件… ' + Math.round((i + 1) / n * 100) + '%';
    }
    const m = $('#impMsg'); if(m) m.textContent = '正在检查文件…';
    const ck = await api('/data/import/check', { method: 'POST', body: JSON.stringify({ id }) });
    const fc = (ck.file && ck.file.counts) || {}, cc = ck.current || {};
    const accs = ((ck.file && ck.file.accounts) || []).map(a => a.username + (a.name ? '（' + a.name + '）' : ''));
    openModal(`<div class="mhead"><h3>确认导入</h3></div>
      <p style="margin:0 0 10px">文件：${esc(f.name)}（${(f.size / 1048576).toFixed(2)} MB），导出于 ${esc(String((ck.file && ck.file.at) || '').slice(0, 16).replace('T', ' '))}</p>
      <table><thead><tr><th>内容</th><th>现在</th><th>导入后</th></tr></thead><tbody>
        ${Object.keys(IMP_NAMES).map(k => `<tr><td>${IMP_NAMES[k]}</td><td>${cc[k] == null ? '—' : cc[k]}</td><td><b>${fc[k] == null ? 0 : fc[k]}</b></td></tr>`).join('')}</tbody></table>
      <div class="err" style="margin-top:12px">现在系统里的全部数据都会被这个文件替换：客户、跟进、报价、收款和退款、合同、设计、交付、上传的文件、账号和角色权限、规则设置。导入前会自动存一份快照，导错了可以在本页「导入前的快照」里恢复。</div>
      <p style="margin:10px 0 0">${ck.admin_kept ? '管理员账号 admin 的密码保持现在这个，不会被文件里的覆盖；其他账号的密码以文件里的为准。' : ''}${ck.me === 'admin' && ck.admin_kept ? '导入后不用重新登录。' : (ck.keep_login ? '你现在的账号 ' + esc(ck.me || '') + ' 在文件里也有，导入后不用重新登录；密码以文件里的为准。' : '文件里没有你现在的账号 ' + esc(ck.me || '') + '，导入后要用文件里的账号重新登录。')}</p>
      <p style="margin:6px 0 0">导入后能登录的账号：${esc(accs.join('、') || '—')}</p>
      <label style="margin-top:12px">输入「导入」两个字确认</label><input id="impOk" autocomplete="off">
      <div style="margin-top:16px;display:flex;gap:8px"><button class="danger" id="impGo" onclick="impGo('${id}')">替换全部数据</button><button class="ghost" onclick="closeModal()">取消</button></div>`);
  }catch(e){ closeModal(); toast(e.message, 'bad'); }
}
async function impGo(id){
  if(($('#impOk').value || '').trim() !== '导入'){ toast('请先输入「导入」两个字', 'bad'); return; }
  const b = $('#impGo'); if(b){ if(b.disabled) return; b.disabled = true; b.textContent = '导入中，别关页面…'; }
  try{
    const r = await api('/data/import', { method: 'POST', body: JSON.stringify({ id, confirm: 'IMPORT' }) });
    alert('导入完成。导入前的数据已存成快照 ' + r.snapshot + (r.relogin ? '。现在请用文件里的账号重新登录。' : '。'));
    if(r.relogin){ try{ localStorage.removeItem('sid'); }catch(e){} }
    location.reload();
  }catch(e){ if(e.expired) return; toast(e.message, 'bad'); if(b){ b.disabled = false; b.textContent = '替换全部数据'; } }
}
async function loadSnaps(){
  const el = document.getElementById('snapList'); if(!el) return;
  try{
    const r = await api('/data/snapshots'), rows = r.rows || [];
    el.innerHTML = rows.length ? `<h3 style="margin:16px 0 8px;font-size:14px">导入前的快照 · ${rows.length}</h3>` + rows.map(x => `<div style="display:flex;gap:12px;align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid var(--line2)"><span>${esc(x.at)} · ${Math.round((x.size || 0) / 1024)} KB</span><button class="sm" onclick="snapRestore('${esc(x.name)}','${esc(x.at)}')">恢复到这份</button></div>`).join('') : '';
  }catch(e){ el.innerHTML = ''; }
}
async function snapRestore(name, at){
  if(!confirm('把全部数据恢复成 ' + at + ' 导入之前的样子？现在的数据会先再存一份快照。')) return;
  try{
    const r = await api('/data/snapshots/restore', { method: 'POST', body: JSON.stringify({ name, confirm: 'RESTORE' }) });
    alert('已恢复。' + (r.relogin ? '请重新登录。' : ''));
    if(r.relogin){ try{ localStorage.removeItem('sid'); }catch(e){} }
    location.reload();
  }catch(e){ if(e.expired) return; toast(e.message, 'bad'); }
}


/* ================= v2.8：精尺（人 + 日期）、交付四步、方案 / 深化的时间节点、提示音 ================= */
(function(){ if(document.getElementById('v28Style')) return; const st = document.createElement('style'); st.id = 'v28Style';
  st.textContent = `
.jc-row,.dv-form{display:grid;gap:12px;align-items:end}
.jc-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto}
.jc-row label,.dv-form label{display:block;font-size:12px;color:var(--fg2);margin-bottom:4px}
.jc-row select,.jc-row input,.dv-form input,.dv-form textarea{width:100%;min-width:0;height:36px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--c-card);color:var(--fg);font-size:13.5px;box-sizing:border-box}
.dv-form textarea{height:64px;padding:8px 10px;resize:vertical;font-family:inherit}
.jc-ro{display:flex;gap:24px;flex-wrap:wrap;font-size:13.5px;color:var(--fg2)}.jc-ro b{color:var(--fg);margin-left:6px}
.dv-strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:2px 0 4px}
.dv-st{position:relative;min-width:0;padding:0 4px;text-align:center}
.dv-st:before{content:"";position:absolute;top:11px;left:-50%;width:100%;height:2px;background:#E8EAEE}
.dv-st:first-child:before{display:none}.dv-st.done:before,.dv-st.cur:before{background:#2563EB}
.dv-st>i{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#fff;border:2px solid #E8EAEE;color:#6B7280;font-style:normal;font-size:12px;font-weight:600;box-sizing:border-box}
.dv-st.done>i{background:#2563EB;border-color:#2563EB;color:#fff}.dv-st.cur>i{border-color:#2563EB;color:#2563EB}
.dv-st>b{display:block;margin-top:6px;font-size:13px;color:#111827}.dv-st:not(.done)>b{color:#4B5563;font-weight:500}
.dv-st>span{display:block;margin-top:2px;font-size:12px;color:#111827;font-variant-numeric:tabular-nums;white-space:nowrap}
.dv-st:not(.done)>span{color:#6B7280}
.dv-st>em{display:block;margin-top:1px;font-size:11.5px;font-style:normal;color:#6B7280;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dv-more{display:flex;gap:12px;align-items:flex-start;margin-top:12px;padding-top:12px;border-top:1px solid var(--line2);font-size:13px;color:var(--fg)}
.dv-more img{width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--line);flex:0 0 auto}
.dv-more p{margin:0;white-space:pre-wrap;word-break:break-word;min-width:0}.dv-more p b{display:block;font-size:12px;color:var(--fg2);font-weight:500;margin-bottom:2px}
.dv-bar{display:flex;justify-content:flex-end;margin-top:12px}
.dv-form{grid-template-columns:repeat(2,minmax(0,1fr));margin-top:12px;padding-top:12px;border-top:1px solid var(--line2)}
.dv-form .w2{grid-column:1/-1}.dv-form h4{grid-column:1/-1;margin:4px 0 -4px;font-size:12.5px;color:var(--fg);font-weight:600}
.dv-form .dv-act{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px}
.dv-old{margin-top:12px;padding-top:10px;border-top:1px solid var(--line2);font-size:13px}.dv-old summary{cursor:pointer;color:var(--fg2)}
.dz-lines{margin-top:10px;padding-top:10px;border-top:1px solid var(--line2);display:grid;gap:8px}
.dz-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--fg2);min-height:30px}
.dz-line>b{color:var(--fg);flex:0 0 auto}.dz-line>span{font-variant-numeric:tabular-nums}.dz-line>span b{color:var(--fg);font-weight:600}
.dz-line .dz-ok{color:#0c9d3f;font-weight:600}.dz-line .dz-wait{color:#b45309;font-weight:600}
.dz-line button{margin-left:auto;white-space:nowrap;flex:0 0 auto}.dz-line a{margin-left:auto;font-size:12px;color:var(--fg2);cursor:pointer;white-space:nowrap}
.tm-db{display:inline-flex;align-items:center;height:24px;padding:0 9px;margin-left:8px;border-radius:6px;background:#2563EB;color:#fff;font-size:12px;font-weight:500;white-space:nowrap;cursor:pointer;vertical-align:middle}
.tm-db:hover{background:#1d4fd8}.tm-m4{display:flex;gap:8px;margin-top:6px}.tm-m4 .tm-db{margin-left:0;height:28px;padding:0 12px}
.kdz{padding:6px 8px 10px 0}.kdz-r{display:flex;align-items:center;gap:8px;min-width:0;padding:5px 0;font-size:13px}
.kdz-r>b{flex:0 0 72px;min-width:0;color:#111827;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}.kdz-r>b small{font-weight:400;color:#6B7280;margin-left:4px;font-size:11.5px}
.kdz-b{flex:1 1 auto;min-width:20px;height:14px;border-radius:4px;background:#F0F1F4;overflow:hidden}.kdz-b i{display:block;height:100%;border-radius:4px;background:#2563EB;transition:width .5s cubic-bezier(.2,.7,.2,1)}
.kdz-b.late i{background:#d97706}.kdz-r>em{flex:0 0 auto;flex-shrink:0;white-space:nowrap;padding-right:2px;margin-right:2px;font-style:normal;color:#4B5563;font-variant-numeric:tabular-nums}.kdz-r>em b{color:#111827}
@media(max-width:640px){.jc-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.jc-row .btncell{grid-column:1/-1;display:flex;justify-content:flex-end}
  .dv-st>span{font-size:11.5px}.dv-st>b{font-size:12.5px}.kdz-r{gap:8px}.kdz-r>b{flex-basis:64px}}
`; document.head.appendChild(st); })();

function custCanEdit(c){ return hasPerm('cust.edit') && (Number(c.owner_id) === Number(S.me && S.me.id) || hasPerm('cust.edit_other')); }
function v28Today(){ return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); }
function v28Days(a, b){ const d = x => Date.parse(String(x || '').slice(0, 10) + 'T00:00:00Z'); const n = Math.round((d(b) - d(a)) / 864e5); return isFinite(n) && n > 0 ? n : 0; }
async function v28Refresh(cid){
  try{ S.cache.cust = (await api('/customers/' + cid)).customer; }catch(e){ return; }
  if(document.getElementById('cdPage')) custTab('overview');
  if(S.tab === 'list' && document.getElementById('listBody')) teamLoad();
}

/* ---- 精尺：只有人和日期 ---- */
function jcSecHtml(c){
  if(!custCanEdit(c)) return `<div class="card"><div class="jc-ro"><span>精尺人<b>${esc(c.jc_user_name || '未定')}</b></span><span>精尺日期<b>${esc(c.jc_date || '未定')}</b></span></div></div>`;
  if(!S.cache.assignees && !S.cache.jcTried){ S.cache.jcTried = 1; api('/assignees').then(a => { S.cache.assignees = a.rows || []; if(S.cache.cust && S.cache.cust.id === c.id && document.getElementById('cdPage')) custTab('overview'); }).catch(() => {}); }
  const people = (S.cache.assignees || []).slice();
  if(c.jc_user_id && !people.some(u => Number(u.id) === Number(c.jc_user_id))) people.push({ id: c.jc_user_id, name: c.jc_user_name || '账号 #' + c.jc_user_id });
  return `<div class="card"><div class="jc-row">
    <div><label>精尺人</label><select id="jcUser"><option value="">未定</option>${people.map(u => `<option value="${u.id}" ${Number(u.id) === Number(c.jc_user_id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
    <div><label>精尺日期</label><input id="jcDate" type="date" value="${esc(c.jc_date || '')}"></div>
    <div class="btncell"><button class="sm pri" onclick="jcSave(${c.id})">保存</button></div></div></div>`;
}
async function jcSave(cid){
  if(window.__jcBusy) return; window.__jcBusy = 1;
  try{ const r = await api('/customers/' + cid + '/jingchi', { method: 'POST', body: JSON.stringify({ user_id: $('#jcUser').value, date: $('#jcDate').value }) });
    toast(r.changed ? '精尺已保存' : '没有变化', r.changed ? 'ok' : undefined); if(r.changed) await v28Refresh(cid);
  }catch(e){ toast(e.message, 'bad'); }
  finally{ window.__jcBusy = 0; }
}

/* ---- 交付四步：下单 → 送货 → 安装 → 验收，填了日期这一步就算走完 ---- */
const DV_STEPS = [['下单', 'dv_order_date'], ['送货', 'dv_ship_date'], ['安装', 'dv_install_date'], ['验收', 'dv_accept_date']];
function dvHas(c){ return ['dv_order_date', 'dv_arrive_date', 'dv_ship_date', 'dv_install_date', 'dv_installer', 'dv_accept_date', 'dv_accept_photo', 'dv_issue'].some(k => c[k]); }
function dvSummary(c){
  if(!dvHas(c)) return (c.deliveries || []).length ? `以前的进场记录 ${c.deliveries.length} 次` : '';
  const done = DV_STEPS.filter(s => c[s[1]]), last = done[done.length - 1];
  return last ? `<b>${last[0]} ${esc(String(c[last[1]]).slice(5))}</b>${done.length} / 4 步` : '已填写，还没开始';
}
function dvSecHtml(c, canDeliver){
  const can = custCanEdit(c), open = S.cache.dvOpen === c.id;
  const cur = DV_STEPS.findIndex(s => !c[s[1]]);
  const sub = i => i === 0 ? (c.dv_arrive_date ? '到货 ' + esc(String(c.dv_arrive_date).slice(5)) : '') : i === 2 ? esc(c.dv_installer || '') : i === 3 ? (c.dv_issue ? '有遗留 / 补件' : '') : '';
  const strip = `<div class="dv-strip">${DV_STEPS.map((s, i) => `<div class="dv-st${c[s[1]] ? ' done' : i === cur ? ' cur' : ''}"><i>${i + 1}</i><b>${s[0]}</b><span>${c[s[1]] ? esc(c[s[1]]) : '未填'}</span>${sub(i) ? `<em>${sub(i)}</em>` : ''}</div>`).join('')}</div>`;
  const more = (c.dv_accept_photo || c.dv_issue) ? `<div class="dv-more">${c.dv_accept_photo ? `<a href="/api/file?key=${encodeURIComponent(c.dv_accept_photo)}" target="_blank" rel="noopener"><img src="/api/file?key=${encodeURIComponent(c.dv_accept_photo)}" alt="验收单"></a>` : ''}${c.dv_issue ? `<p><b>遗留问题 / 补件</b>${esc(c.dv_issue)}</p>` : ''}</div>` : '';
  const inp = (id, label, v, type) => `<div><label>${label}</label><input id="${id}" type="${type || 'date'}" value="${esc(v || '')}"${type === 'text' ? ' maxlength="40"' : ''}></div>`;
  const form = can && open ? `<div class="dv-form">
      <h4>1 下单</h4>${inp('dvOrder', '下单日期', c.dv_order_date)}${inp('dvArrive', '预计到货', c.dv_arrive_date)}
      <h4>2 送货</h4>${inp('dvShip', '送货日期', c.dv_ship_date)}<div></div>
      <h4>3 安装</h4>${inp('dvInstall', '安装日期', c.dv_install_date)}${inp('dvInstaller', '安装师傅', c.dv_installer, 'text')}
      <h4>4 验收</h4>${inp('dvAccept', '验收日期', c.dv_accept_date)}<div><label>验收单照片${c.dv_accept_photo ? '（已有，重选会替换）' : ''}</label><input id="dvPhoto" type="file" accept="image/*" style="padding:6px 8px"></div>
      <div class="w2"><label>遗留问题 / 补件</label><textarea id="dvIssue" maxlength="1000">${esc(c.dv_issue || '')}</textarea></div>
      <div class="dv-act"><button class="sm" onclick="dvToggle(${c.id})">取消</button><button class="sm pri" onclick="dvSave(${c.id})">保存</button></div></div>` : '';
  const old = (c.deliveries || []).length ? `<details class="dv-old"><summary>以前的进场记录 · ${c.deliveries.length} 次</summary>${c.deliveries.map(d => `<div class="tl-item">
        <div class="th"><b>第 ${d.times} 次 · ${esc(d.kind || '')}</b><span>${dt(d.at)} · ${esc(d.checker || '')}</span></div><p class="tc">${esc(d.note || '')}</p>
        ${d.photo_key ? `<a href="/api/file?key=${encodeURIComponent(d.photo_key)}" target="_blank" rel="noopener"><img class="thumb" src="/api/file?key=${encodeURIComponent(d.photo_key)}"></a>` : ''}
        ${canDeliver ? `<div class="ta"><button class="sm ghost" onclick="delSub(${c.id},'deliveries',${d.id},'第 ${d.times} 次进场记录')">删除这条</button></div>` : ''}</div>`).join('')}</details>` : '';
  return custProjCard(c) + `<div class="card">${strip}${more}${can && !open ? `<div class="dv-bar"><button class="sm" onclick="dvToggle(${c.id})">${dvHas(c) ? '修改' : '填写'}</button></div>` : ''}${form}${old}</div>` + confBlockCard('accept', '安装验收', c, 'dlv');
}
function dvToggle(cid){ S.cache.dvOpen = S.cache.dvOpen === cid ? 0 : cid; (S.cache.cdOpen = S.cache.cdOpen || {}).dlv = true; custTab('overview'); }
async function dvSave(cid){
  if(window.__dvBusy) return; window.__dvBusy = 1;
  try{
    const body = { dv_order_date: $('#dvOrder').value, dv_arrive_date: $('#dvArrive').value, dv_ship_date: $('#dvShip').value, dv_install_date: $('#dvInstall').value,
      dv_installer: ($('#dvInstaller').value || '').trim(), dv_accept_date: $('#dvAccept').value, dv_issue: ($('#dvIssue').value || '').trim() };
    const pf = $('#dvPhoto') && $('#dvPhoto').files[0];
    if(pf){ toast('照片上传中…'); body.dv_accept_photo = await upPhoto(pf, cid); body.dv_accept_photo_name = pf.name || ''; }
    const r = await api('/customers/' + cid + '/delivery-steps', { method: 'POST', body: JSON.stringify(body) });
    toast(r.changed ? '交付进度已保存' : '没有变化', r.changed ? 'ok' : undefined);
    S.cache.dvOpen = 0; await v28Refresh(cid);
  }catch(e){ toast(e.message, 'bad'); }
  finally{ window.__dvBusy = 0; }
}

/* ---- 方案 / 深化：指派日期 → 完成日期，一个按钮「已完成」 ---- */
const DZ_KINDS = [['scheme', '方案'], ['detail', '深化']];
function dzMine(c){ const me = Number(S.me && S.me.id); return DZ_KINDS.map(k => k[0]).filter(k => Number(c[k + '_user_id']) === me && c[k + '_assigned_at']); }
function dzRowBtns(c){ return dzMine(c).filter(k => !c[k + '_done_at']).map(k => `<span class="tm-db" role="button" onclick="event.stopPropagation();dzDone(${c.id},'${k}')">${k === 'scheme' ? '方案' : '深化'}已完成</span>`).join(''); }
function dzLines(c){
  const me = Number(S.me && S.me.id), top = meTop();
  const rows = DZ_KINDS.filter(([k]) => c[k + '_user_id']).map(([k, label]) => {
    const asg = c[k + '_assigned_at'], done = c[k + '_done_at'], mine = Number(c[k + '_user_id']) === me || top;
    const yr = v28Today().slice(0, 4), d = x => { const s = String(x).slice(0, 10); return esc(s.slice(0, 4) === yr ? s.slice(5) : s); };
    let txt, act = '';
    if(done){ const n = v28Days(asg || done, done); txt = `<span>${asg ? d(asg) + ' 指派 → ' : ''}<b>${d(done)}</b> 完成</span><span class="dz-ok">${n ? '用了 ' + n + ' 天' : '当天完成'}</span>`;
      if(mine) act = `<a onclick="dzDone(${c.id},'${k}',1)">改回未完成</a>`; }
    else if(asg){ const n = v28Days(asg, v28Today()); txt = `<span>${d(asg)} 指派</span><span class="dz-wait">${n ? '已等 ' + n + ' 天' : '今天指派'}</span>`;
      if(mine) act = `<button class="sm pri" onclick="dzDone(${c.id},'${k}')">${label}已完成</button>`; }
    else { txt = '<span>没有时间记录</span>'; if(mine) act = `<button class="sm" onclick="dzDone(${c.id},'${k}')">${label}已完成</button>`; }
    return `<div class="dz-line" id="dz-${k}"><b>${label}</b>${txt}${act}</div>`; });
  return rows.length ? `<div class="dz-lines">${rows.join('')}</div>` : '';
}
async function dzDone(cid, kind, undo){
  const label = kind === 'scheme' ? '方案' : '深化';
  if(!confirm(undo ? `把${label}改回未完成？` : `确认${label}已完成？会提醒这位客户的销售。`)) return;
  if(window.__dzBusy) return; window.__dzBusy = 1;
  try{ await api('/customers/' + cid + '/design-done', { method: 'POST', body: JSON.stringify({ kind, undo: undo ? 1 : 0 }) });
    toast(undo ? '已改回未完成' : label + '已完成，已提醒销售', 'ok');
    if(document.getElementById('cdPage') && S.cache.cust && S.cache.cust.id === cid){ const el = $('#custFlow'); if(el) delete el.dataset.loaded; await v28Refresh(cid); }
    else if(S.tab === 'list') teamLoad();
    S.cache.kbDz = null;
  }catch(e){ toast(e.message, 'bad'); }
  finally{ window.__dzBusy = 0; }
}
/* 看板（管理员 / 店长）：每位方案 / 深化手上没完成的单数和最久等了几天；没有就不显示 */
function kbDzHtml(){
  const rows = S.cache.kbDz || []; if(!rows.length || !hasPerm('cust.view_all')) return '';
  const mx = Math.max(1, ...rows.map(r => Number(r.open) || 0));
  return `<div class="kbw-h">方案 / 深化在手 · ${rows.reduce((a, r) => a + (Number(r.open) || 0), 0)}</div><div class="kdz">${rows.map(r => `<div class="kdz-r"><b title="${esc(r.name || '')}">${esc(r.name || '')}<small>${r.kind === 'scheme' ? '方案' : '深化'}</small></b><div class="kdz-b${Number(r.days) >= 7 ? ' late' : ''}"><i style="width:${Math.max(8, Math.round((Number(r.open) || 0) / mx * 100))}%"></i></div><em><b>${r.open}</b> 单 · 最久 <b>${r.days}</b> 天</em></div>`).join('')}</div>`;
}

/* ---- 提示音：WebAudio 现合成两个音，不用音频文件；开关存在账号上（/me/prefs） ---- */
const SND = { on: 1, uid: null, ctx: null };
function sndCtx(){ try{ if(!SND.ctx){ const C = window.AudioContext || window.webkitAudioContext; if(!C) return null; SND.ctx = new C(); } if(SND.ctx.state === 'suspended') SND.ctx.resume().catch(() => {}); return SND.ctx; }catch(e){ return null; } }
document.addEventListener('pointerdown', () => { sndCtx(); }, { passive: true });
document.addEventListener('keydown', () => { sndCtx(); }, { passive: true });
async function sndLoad(){ SND.uid = S.me && S.me.id; try{ const r = await api('/me/prefs'); SND.on = r.notify_sound ? 1 : 0; }catch(e){} }
function sndPlay(force){
  if(!SND.on && !force) return; const ctx = SND.ctx; if(!ctx || ctx.state !== 'running') return;
  try{ const t0 = ctx.currentTime + 0.02;
    [[880, 0], [1174.66, 0.16]].forEach(([hz, at]) => { const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = hz; g.gain.setValueAtTime(0.0001, t0 + at); g.gain.exponentialRampToValueAtTime(0.14, t0 + at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.42);
      o.connect(g); g.connect(ctx.destination); o.start(t0 + at); o.stop(t0 + at + 0.45); });
    window.__sndCount = (window.__sndCount || 0) + 1;
  }catch(e){}
}
async function sndToggle(btn){
  const on = SND.on ? 0 : 1;
  try{ await api('/me/prefs', { method: 'POST', body: JSON.stringify({ notify_sound: on }) }); SND.on = on; SND.uid = S.me && S.me.id;
    const sp = btn && btn.querySelector('span'); if(sp) sp.textContent = on ? '已开' : '已关';
    if(on){ sndCtx(); setTimeout(() => sndPlay(true), 60); }
    toast(on ? '提示音已打开' : '提示音已关闭', 'ok');
  }catch(e){ toast(e.message, 'bad'); }
}

/* ===== 「看全店客户进度（隐藏客户信息）」cust.view_lite：别人名下的客户只有名字 + 进度 + 金额，只读 =====
 * 服务端只给白名单字段（c.lite = 1），这里不是遮挡，是真的没有数据 */
const LITE_ICO = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const LITE_LOCK = '<span class="lite-lk" title="客户信息已隐藏"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>已隐藏</span>';
(function(){ const st = document.createElement('style'); st.id = 'liteStyle';
  st.textContent = `.lite-lk{display:inline-flex;align-items:center;gap:4px;color:#6B7280;font-size:12px;font-weight:400;white-space:nowrap}
.lite-ban{display:flex;align-items:center;gap:8px;margin:0 0 12px;padding:8px 12px;border-radius:8px;background:#F6F7F9;color:#4B5563;font-size:12.5px}
.lite-ban svg{flex:none}
.lite-tb{width:100%;border-collapse:collapse;font-size:13.5px;font-variant-numeric:tabular-nums}.lite-tb td,.lite-tb th{padding:7px 8px 7px 0;text-align:left;border-bottom:1px solid #F0F1F4;white-space:nowrap}.lite-tb th{font-size:12px;font-weight:500;color:#6B7280}
.lite-fu{display:flex;gap:10px;align-items:center;padding:7px 0;border-bottom:1px solid #F0F1F4;font-size:13px;font-variant-numeric:tabular-nums}.lite-fu:last-child{border-bottom:0}.lite-fu b{font-weight:500}.lite-fu span:last-child{margin-left:auto;color:#6B7280}
.lite-st{display:grid;margin:4px 0 2px}.lite-st div{position:relative;min-width:0;text-align:center;padding:0 1px}
.lite-st div:before{content:"";position:absolute;top:10px;left:-50%;width:100%;height:2px;background:#E8EAEE}.lite-st div:first-child:before{display:none}.lite-st div.done:before,.lite-st div.cur:before{background:#2563EB}
.lite-st i{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#fff;border:2px solid #E8EAEE;color:#6B7280;font-style:normal;font-size:11px;font-weight:600;box-sizing:border-box}
.lite-st div.done i{background:#2563EB;border-color:#2563EB;color:#fff}.lite-st div.cur i{border-color:#2563EB;color:#2563EB}
.lite-st b{display:block;margin-top:5px;font-size:11px;font-weight:400;color:#6B7280;line-height:1.3;word-break:break-all;max-width:4.2em;margin-left:auto;margin-right:auto}.lite-st div.cur b{color:#111827;font-weight:600}.lite-st div.done b{color:#4B5563}
@media(max-width:600px){.lite-st b{font-size:10.5px;max-width:3.1em}}`;
  document.head.appendChild(st); })();
function custLiteHtml(c){
  const d10 = x => esc(String(x || '').slice(0, 10)), d16 = x => esc(String(x || '').slice(0, 16).replace('T', ' ').slice(2));
  const m2 = n => '¥' + money(n || 0), amt = !!c.see_amount, dl = custDeadline(c);
  const ci = (S.stages || []).indexOf(c.stage);
  const dz = (k, label) => { const nm = c[k + '_user_name']; if(!nm) return '—';
    return esc(nm) + (c[k + '_done_at'] ? ` · ${label}已完成 ${d10(c[k + '_done_at']).slice(5)}` : c[k + '_assigned_at'] ? ' · 进行中' : ''); };
  const kvs = [['负责人', esc(c.owner_name || (c.pool && c.pool !== '正常' ? poolName(c.pool) : '未分配'))], ['渠道', esc(c.channel || '—')], ['产品', esc(prodTxt(c) || '—')],
    ['方案', dz('scheme', '方案')], ['深化', dz('detail', '深化')],
    ['精尺', (c.jc_user_name || c.jc_date) ? esc([c.jc_user_name || '未定人', c.jc_date || '未定日期'].join(' · ')) : '—'],
    ['跟进期限', c.next_follow_at && !noFollowStage(c.stage) ? d10(c.next_follow_at) : '—'], ['最近跟进', c.last_follow_at ? d10(c.last_follow_at) : '—'], ['录入', d10(c.created_at)]];
  const cur = DV_STEPS.findIndex(s => !c[s[1]]);
  const sub = i => i === 0 ? (c.dv_arrive_date ? '到货 ' + esc(String(c.dv_arrive_date).slice(5)) : '') : i === 2 ? esc(c.dv_installer || '') : '';
  const strip = `<div class="dv-strip">${DV_STEPS.map((s, i) => `<div class="dv-st${c[s[1]] ? ' done' : i === cur ? ' cur' : ''}"><i>${i + 1}</i><b>${s[0]}</b><span>${c[s[1]] ? esc(c[s[1]]) : '未填'}</span>${sub(i) ? `<em>${sub(i)}</em>` : ''}</div>`).join('')}</div>`;
  const CTS = { draft: '草稿', active: '生效', changed: '变更', done: '完成', cancelled: '已取消' };
  const pays = c.payments || [], cts = (c.contracts || []).filter(x => x.status !== 'cancelled'), fus = c.followups || [];
  const lock4 = ['电话', '微信', '地址 / 小区', '备注'].map(k => `<div class="k"><label>${k}</label><b>${LITE_LOCK}</b></div>`).join('');
  return `<div id="cdPage" data-cid="${c.id}" data-lite="1">
  <div class="mhead cd-head"><div class="cd-top">
    <div class="avlg cd-av">${esc((c.name || '客').slice(0, 1))}</div>
    <div class="cd-id"><h3>${esc(c.name)}${c.grade ? `<span class="grade ${esc(c.grade)}">${esc(c.grade)}</span>` : ''}<span class="tag ${stageCls(c.stage)}">${esc(c.stage)}</span>${c.pool && c.pool !== '正常' ? `<span class="tag ${poolTag(c.pool)}">${esc(poolName(c.pool))}</span>` : ''}</h3>
      <div class="cd-meta"><span>销售 ${esc(c.owner_name || '未分配')}</span>${dl.txt ? `<b class="${dl.od ? 'od' : ''}">${dl.txt}</b>` : ''}</div></div>
    <button class="ghost cd-x" aria-label="关闭" onclick="closeModal()">✕</button></div></div>
  <div class="lite-ban">${LITE_ICO}<span>这位客户不在你名下：只能看进度${amt ? '和金额' : ''}，联系方式、地址、跟进内容和文件已隐藏，不能修改</span></div>
  <div class="cd-cols"><div class="cd-l">
    ${amt ? `<div class="kpis money cd-money"><div class="kpi"><div class="l">报价</div><div class="v">${m2(c.quote ? c.quote.amount : c.quote_amount)}</div></div>
      <div class="kpi"><div class="l">已收</div><div class="v">${m2(c.paid_amount)}</div></div>
      <div class="kpi"><div class="l">跟进</div><div class="v">${fus.length} 次</div></div></div>` : ''}
    <div class="card"><h3>进度</h3><div class="lite-st" style="grid-template-columns:repeat(${(S.stages || []).length || 1},minmax(0,1fr))">${(S.stages || []).map((s, i) => `<div class="${i < ci ? 'done' : i === ci ? 'cur' : ''}"><i>${i < ci ? '✓' : i + 1}</i><b>${esc(s)}</b></div>`).join('')}</div>
      <div class="kv" style="margin-top:14px">${kvs.map(([k, v]) => `<div class="k"><label>${k}</label><b>${v}</b></div>`).join('')}</div></div>
    <div class="card"><h3>交付</h3>${strip}</div>
    <div class="card"><h3>跟进 · ${fus.length} 次</h3>${fus.length ? fus.slice(0, 12).map(f => `<div class="lite-fu"><b>${d16(f.at)}</b><span class="tag acc">${esc(f.method || '记录')}</span><span>${esc(f.uname || '')}</span><span class="lite-lk">${LITE_ICO}内容已隐藏</span></div>`).join('') + (fus.length > 12 ? `<p class="hint" style="margin:8px 0 0">更早的 ${fus.length - 12} 次没有列出</p>` : '') : emptyBox('还没有跟进记录')}</div>
  </div><div class="cd-r">
    ${amt ? `<div class="card"><h3>收款 · ${pays.length} 笔</h3>${pays.length ? `<table class="lite-tb"><thead><tr><th>日期</th><th>类型</th><th>金额</th></tr></thead><tbody>${pays.map(p => `<tr><td>${d10(p.pay_date)}</td><td>${esc(p.kind || '—')}</td><td>${m2(p.amount)}</td></tr>`).join('')}</tbody></table>` : emptyBox('还没有收款')}</div>
    <div class="card"><h3>合同 · ${cts.length} 份</h3>${cts.length ? `<table class="lite-tb"><thead><tr><th>签订日期</th><th>状态</th><th>金额</th></tr></thead><tbody>${cts.map(x => `<tr><td>${d10(x.sign_date) || '—'}</td><td>${esc(CTS[x.status] || x.status || '—')}</td><td>${m2(x.amount)}</td></tr>`).join('')}</tbody></table>` : emptyBox('还没有合同')}</div>` : ''}
    <div class="card"><h3>客户档案</h3><div class="kv">${lock4}</div></div>
  </div></div></div>`;
}

/* ================= v2.17：客户池独立页 / 交付进度总览 / 单户毛利 / 美容结算 / 客户确认留底 ================= */

/* ---- 客户池：公共池 / 蓄水池 / 无效客户 统一管理 ---- */
function poolRunNow(){ runPools(); }
async function poolInvalidRestore(cid){
  const reason = (prompt('把这位无效客户恢复回正常，原因：') || '').trim();
  if(!reason){ toast('必须填写原因', 'bad'); return; }
  try{ await api('/customers/' + cid, { method: 'PATCH', body: JSON.stringify({ pool: '正常', reason }) });
    toast('已恢复回正常', 'ok'); S.dash = null; if(S.tab === 'pool') viewPool($('#view'));
  }catch(e){ toast(e.message, 'bad'); }
}
async function viewPool(v){
  v.innerHTML = loadingBox();
  let res, inv;
  try{ [res, inv] = await Promise.all([api('/reservoir'), api('/customers?pool=' + encodeURIComponent('无效')).catch(() => ({ rows: [] }))]); }
  catch(e){ v.innerHTML = phead('客户池') + `<div class="err">${esc(e.message)}</div>`; return; }
  if(S.tab !== 'pool') return;
  plSetRes(res); S.cache.resRows = res.rows || [];
  const invRows = inv.rows || [];
  const pub = res.rows || [], rsv = res.reserve || [], ks = res.claims || [];
  const hot = Number(res.hotDays) || 14;
  const pend = p => ks.filter(k => k.status === 'pending' && k.pool === p).length;
  const pubHot = pub.filter(c => (Number(c.idle_days) || 0) >= hot).length;
  const claimBox = ks.length ? `<div class="card pool-claims" style="margin-bottom:12px">${poolClaimsHtml()}</div>` : '';
  const tables = poolCardHtml({ rows: pub, reserve: rsv, claims: [], load: res.load || [], hotDays: hot });
  const invHtml = `<div class="card" id="poolInvCard"><h3>无效客户 · ${invRows.length} <span class="hint" style="font-weight:400">电话空号 / 已在他家成交 / 明确不做的客户；可以从这里恢复回正常</span></h3>
    ${invRows.length ? `<div class="logwrap"><table class="mob"><thead><tr><th>客户</th><th>阶段</th><th>负责人</th><th>报价</th><th>操作</th></tr></thead><tbody>${invRows.map(c => `<tr style="--sc:#c9cdd4"><td class="t" data-l="客户"><b>${esc(c.name)}</b><span class="sub">${esc([c.community, c.house_type, c.invalid_reason ? '原因：' + c.invalid_reason : ''].filter(Boolean).join(' · '))}</span></td>
      <td data-l="阶段"><span class="tag ${stageCls(c.stage)}">${esc(c.stage)}</span></td>
      <td data-l="负责人">${esc(c.owner_name || '无')}</td>
      <td data-l="报价">${moneyOr(c.quote_amount) ? '¥' + money(c.quote_amount) : '—'}</td>
      <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">${hasPerm('cust.pool') ? `<button class="sm" onclick="poolInvalidRestore(${c.id})">回正常</button>` : ''}<button class="sm ghost" onclick="openCust(${c.id})">打开</button></span></td></tr>`).join('')}</tbody></table></div>` : emptyBox('没有无效客户')}</div>`;
  v.innerHTML = phead('客户池', `公共池 ${pub.length} · 蓄水池 ${rsv.length} · 无效 ${invRows.length}`,
      (hasPerm('cust.pool') || hasPerm('cust.assign')) ? `<button class="sm" onclick="runPools()">立即跑一次流转规则</button>` : '')
    + `<div class="kpis" style="margin-bottom:12px">
        ${kpiCard(String(pub.length), `公共池 · 待认领 ${pend('蓄水池')} 户`, KIC.warn, C.pri, C.priSoft)}
        ${kpiCard(String(pubHot), `公共池超期未认领（>${hot} 天）`, KIC.clock, C.bad, C.badSoft)}
        ${kpiCard(String(rsv.length), `蓄水池 · 待认领 ${pend('储备池')} 户`, KIC.proj, C.violet, C.violetSoft)}
        ${kpiCard(String(invRows.length), '无效客户 · 可恢复回正常', KIC.list, '#6b7280', '#f1f2f4')}
      </div>` + claimBox + tables + invHtml;
}

/* ---- 交付：全店订单的工厂下单 / 分批到货 / 安装验收进度总览 ---- */
const DLV_PHASES = [['', '全部'], ['factory', '工厂下单'], ['arrival', '分批到货'], ['install', '待安装'], ['accept', '待验收'], ['done', '已完成']];
async function viewDlv(v){
  if(!S.cache.dlvF) S.cache.dlvF = { phase: '', q: '' };
  v.innerHTML = loadingBox();
  let d;
  try{ d = await api('/delivery/overview'); }catch(e){ v.innerHTML = phead('交付') + `<div class="err">${esc(e.message)}</div>`; return; }
  if(S.tab !== 'dlv') return;
  S.cache.dlvData = d; dlvPaint();
}
function dlvSet(k){ S.cache.dlvF = S.cache.dlvF || {}; S.cache.dlvF.phase = k; dlvPaint(); }
function dlvSearch(){ const el = $('#dlvQ'); S.cache.dlvF = S.cache.dlvF || {}; S.cache.dlvF.q = el ? el.value.trim() : ''; dlvPaint(); }
function dlvPaint(){
  const v = $('#view'); if(!v) return;
  const d = S.cache.dlvData || {}; const f = S.cache.dlvF || (S.cache.dlvF = { phase: '', q: '' });
  const rowsAll = d.rows || [], counts = d.counts || {};
  const q = String(f.q || '').trim().toLowerCase();
  const rows = rowsAll.filter(r => (!f.phase || r.phase === f.phase) && (!q || [r.customer_name, r.project_name, r.customer_code, r.owner_name, r.assignee_name].some(x => String(x || '').toLowerCase().includes(q))));
  const cnt = k => k === '' ? rowsAll.length : (counts[k] || 0);
  const PH = { factory: ['工厂下单', 's2'], arrival: ['分批到货', 'p3'], install: ['待安装', 'p4'], accept: ['待验收', 'p7'], done: ['已完成', 'ok'] };
  const step = (label, date, extra) => `<span class="dlv-s${date ? ' on' : ''}"><i></i><b>${label}</b><em>${date ? esc(String(date).slice(5, 10)) : (extra || '—')}</em></span>`;
  const foTxt = r => Number(r.fo_total) ? `${r.fo_total} 张工厂单：待下单 ${r.fo_pending || 0} · 生产中 ${r.fo_making || 0} · 发货 ${r.fo_shipped || 0} · 部分到 ${r.fo_partial || 0} · 已到 ${r.fo_arrived || 0}` : '还没工厂下单';
  const row = r => {
    const ph = PH[r.phase] || ['—', 'p1'];
    const arriveDate = r.dv_arrive_date || r.arr_last || '';
    const acceptDate = r.dv_accept_date || r.acc_last || '';
    return `<tr onclick="openProj(${r.project_id})" class="${r.deadline_overdue ? 'od-red' : ''}" style="--sc:${r.phase === 'done' ? '#0c9d3f' : (r.fo_overdue || r.overdue ? '#dc3227' : '#2f6bff')};cursor:pointer">
      <td class="t" data-l="客户 / 项目"><b>${esc(r.customer_name)} · ${esc(r.project_name)}</b><span class="sub">${esc([r.customer_code, r.stage_name || r.stage, '负责人 ' + (r.owner_name || '—')].filter(Boolean).join(' · '))}</span>${r.due_date ? `<span class="sub"${r.overdue ? ' style="color:var(--bad)"' : ''}>约定交付 ${esc(r.due_date)}${r.overdue ? ' · 已逾期' : ''}</span>` : ''}${r.deadline_overdue ? `<span class="sub"><span class="od-tag">节点超期 ${r.deadline_overdue_days||''} 天${r.dl_due_date ? ' · 截止 ' + esc(r.dl_due_date) : ''}</span></span>` : ''}</td>
      <td data-l="安装验收进度"><div class="dlv-steps">${step('下单', r.dv_order_date, Number(r.fo_total) ? (r.fo_total + ' 单') : '')}${step('到货', arriveDate, Number(r.arr_batches) ? ('到货 ' + r.arr_batches + ' 批') : '')}${step('安装', r.dv_install_date, r.dv_installer || '')}${step('验收', acceptDate, Number(r.acc_count) ? ('验收 ' + r.acc_count + ' 次') : '')}</div></td>
      <td class="hm" data-l="工厂下单"><span class="${Number(r.fo_total) ? '' : 'hint'}">${esc(foTxt(r))}</span>${r.fo_expected ? `<span class="sub"${r.fo_overdue ? ' style="color:var(--bad)"' : ''}>${r.fo_overdue ? '预计到货已逾期 · ' : '预计到货 '}${esc(String(r.fo_expected).slice(10) ? r.fo_expected : r.fo_expected)}</span>` : ''}${Number(r.fo_exception) ? `<span class="sub" style="color:var(--bad)">异常 ${r.fo_exception} 单</span>` : ''}</td>
      <td data-l="到货 / 异常"><span>${Number(r.arr_batches) ? `<span style="white-space:nowrap">${esc(String(r.arr_last || '').slice(0, 10))}</span> · 到货 ${r.arr_batches} 批` : '<span class="hint">还没到货记录</span>'}</span>${Number(r.open_parts) ? `<span class="sub" style="color:var(--bad)">待补件 ${r.open_parts}</span>` : ''}${Number(r.open_issues) ? `<span class="sub" style="color:var(--bad)">未关闭问题 ${r.open_issues}</span>` : ''}${r.dv_issue ? `<span class="sub">${esc(String(r.dv_issue).slice(0, 30))}</span>` : ''}</td>
      <td data-l="状态"><span class="tag ${ph[1]}">${ph[0]}</span>${Number(r.conf_accept) ? `<span class="sub">验收留底 ${r.conf_accept} 张</span>` : ''}</td>
    </tr>`;
  };
  v.innerHTML = phead('交付', `${rowsAll.length} 个交付项目 · 工厂下单 / 分批到货 / 安装验收进度，点一行直达项目`, hasPerm('project.create') ? `<button class="sm pri" onclick="askNewProject()">＋ 创建交付项目</button>` : '')
    + `<div class="card" style="margin-bottom:12px"><div class="finbar dlv-bar">
        <div class="seg dlv-seg">${DLV_PHASES.map(([k, n]) => `<button class="${(f.phase || '') === k ? 'pri' : ''}" onclick="dlvSet('${k}')">${n} ${cnt(k)}</button>`).join('')}</div>
        <input id="dlvQ" value="${esc(f.q || '')}" placeholder="搜客户 / 项目 / 负责人（回车）" onkeydown="if(event.key==='Enter')dlvSearch()" style="max-width:220px">
        <button class="sm" onclick="dlvSearch()">搜索</button>${f.q ? `<button class="sm ghost" onclick="S.cache.dlvF.q='';dlvPaint()">清除</button>` : ''}
      </div>
      ${rows.length ? `<div class="logwrap lw-tall"><table class="mob dlv-tb"><thead><tr><th>客户 / 项目</th><th>安装验收进度</th><th>工厂下单</th><th>到货 / 异常</th><th>状态</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : emptyBox('当前筛选下没有交付项目')}
    </div>`;
}

/* ---- 财务 · 单户毛利 ---- */
function gpOpt(v){ return v == null ? '<span class="gp-null" title="还没录，不是 0">未录</span>' : '¥' + money(v); }
function gpCostCell(v, sub){
  return v == null ? `<span class="gp-null" title="还没录，不是 0">未录</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}` : `<span>¥${money(v)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
}
async function viewFinProfit(v){
  v.innerHTML = loadingBox();
  if(!S.cache.finGp) S.cache.finGp = { q: '' };
  const f = S.cache.finGp;
  let d;
  try{ d = await api('/finance/gross-profit' + (f.q ? '?q=' + encodeURIComponent(f.q) : '')); }catch(e){ v.innerHTML = finHead('profit') + `<div class="err">${esc(e.message)}</div>`; return; }
  if(S.tab !== 'finance') return;
  const rows = d.rows || [], sm = d.summary || {}, canW = !!d.can_write;
  const row = r => {
    const miss = r.missing || [];
    const sub = (e, t) => Number(e) > 0 ? `已录 ${e}/${t}` : '';
    const gross = r.gross == null ? '<span class="gp-null">未录</span>' : `<b style="color:${r.gross >= 0 ? 'var(--ok)' : 'var(--bad)'}">¥${money(r.gross)}</b>`;
    const margin = r.margin == null ? '<span class="gp-null">—</span>' : `<b style="color:${r.margin >= 0 ? 'var(--ok)' : 'var(--bad)'}">${r.margin}%</b>`;
    return `<tr style="--sc:${r.gross != null && r.gross < 0 ? '#dc3227' : '#2f6bff'}">
      <td class="t" data-l="客户"><b>${esc(r.customer_name)}</b>${miss.length ? `<span class="sub" style="color:#b45309">未录：${esc(miss.join('、'))}</span>` : '<span class="sub" style="color:var(--ok)">成本已录齐</span>'}<span class="sub">${esc([r.customer_code, r.community, r.owner_name].filter(Boolean).join(' · '))}</span></td>
      <td data-l="合同额">${r.contract_net == null ? '<span class="gp-null">未录合同</span>' : `<b>¥${money(r.contract_net)}</b>`}<span class="sub">合同 ${r.contract_base == null ? '未录' : '¥' + money(r.contract_base)}${Number(r.addons) ? ' · 增项 ' + (r.addons < 0 ? '−¥' + money(-r.addons) : '+¥' + money(r.addons)) : ''}${Number(r.refunds) ? ' · 退款 −¥' + money(r.refunds) : ''}</span></td>
      <td data-l="工厂成本">${gpCostCell(r.factory_cost, sub(r.factory_entered, r.factory_orders))}</td>
      <td data-l="安装成本">${gpCostCell(r.install_cost, sub(r.install_entered, r.projects_count))}</td>
      <td data-l="补件成本">${gpCostCell(r.parts_cost, sub(r.parts_entered, r.parts_count))}</td>
      <td data-l="问题单费用">${gpCostCell(r.issue_cost, Number(r.issue_entered) ? ('已录 ' + r.issue_entered + ' 条' + (Number(r.beauty_cost) ? ' · 美容 ¥' + money(r.beauty_cost) : '')) : '')}</td>
      <td data-l="已录成本合计">${r.cost_total == null ? '<span class="gp-null">未录</span>' : '¥' + money(r.cost_total)}</td>
      <td data-l="毛利">${gross}</td>
      <td data-l="毛利率">${margin}</td>
      <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">${canW ? `<button class="sm" onclick="gpCosts(${r.customer_id})">录成本</button>` : ''}<button class="sm ghost" onclick="openCust(${r.customer_id})">客户</button></span></td>
    </tr>`;
  };
  const m2 = x => x == null ? '—' : '¥' + money(x);
  v.innerHTML = finHead('profit')
    + `<div class="card" style="margin-bottom:12px"><div class="finbar">
        <span class="hint" style="flex:1;min-width:220px;line-height:1.6">毛利 = 合同额（含已批增项减退款）− 已录工厂/采购成本 − 安装成本 − 补件成本 − 问题单费用（计入项目成本的）。<b>「未录」= 这项还没人填，不是 0</b>；有未录项时毛利只按已录的成本算，不能当成最终利润。</span>
        <input id="gpQ" value="${esc(f.q || '')}" placeholder="搜客户 / 编号 / 小区 / 电话" onkeydown="if(event.key==='Enter'){S.cache.finGp.q=this.value.trim();viewFinProfit($('#view'))}" style="max-width:200px">
        <button class="sm" onclick="S.cache.finGp.q=($('#gpQ').value || '').trim();viewFinProfit($('#view'))">搜索</button>${f.q ? `<button class="sm ghost" onclick="S.cache.finGp.q='';viewFinProfit($('#view'))">清除</button>` : ''}
      </div></div>
    <div class="kpis" style="margin-bottom:12px">
      ${kpiCard(m2(sm.contract_total), '合同额合计（含增项减退款）', KIC.quote, C.pri, C.priSoft)}
      ${kpiCard(m2(sm.cost_total), '已录成本合计', KIC.cash, C.warn, C.warnSoft)}
      ${kpiCard(m2(sm.gross_total), '毛利合计（仅按已录成本）', KIC.deal, C.ok, C.okSoft)}
      ${kpiCard(`${sm.complete_count || 0} / ${sm.count || 0}`, `成本已录齐户数 · ${sm.incomplete_count || 0} 户有未录项`, KIC.warn, C.bad, C.badSoft)}
    </div>
    <div class="card"><h3>单户毛利 <span class="hint" style="font-weight:400">${rows.length} 户</span></h3>
      ${rows.length ? `<div class="logwrap lw-tall"><table class="mob gp-tb"><thead><tr><th>客户</th><th>合同额</th><th>工厂成本</th><th>安装成本</th><th>补件成本</th><th>问题单费用</th><th>已录成本</th><th>毛利</th><th>毛利率</th><th>操作</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : emptyBox('还没有带合同或项目的客户')}
    </div>`;
}
async function gpCosts(cid){
  let d; try{ d = await api('/finance/costs?customer_id=' + cid); }catch(e){ toast(e.message, 'bad'); return; }
  S.cache.gpCosts = d; gpCostsPaint();
}
function gpCostsPaint(){
  const d = S.cache.gpCosts; if(!d) return;
  const canW = !!d.can_write;
  const line = (kind, id, v, title, sub) => `<div class="gp-cost-r"><div class="gp-cost-t"><b>${esc(title)}</b>${sub ? `<span class="hint">${esc(sub)}</span>` : ''}</div><input type="number" inputmode="decimal" min="0" step="0.01" id="gpc_${kind}_${id}" value="${v == null ? '' : esc(v)}" placeholder="未录" ${canW ? '' : 'disabled'}><button class="sm pri" ${canW ? '' : 'disabled'} onclick="gpCostSave('${kind}',${id})">保存</button></div>`;
  const fo = (d.factory_orders || []).map(r => line('factory', r.id, r.cost_amount, `${r.code || ''} · ${r.factory_name || '工厂'}`, [r.project_name, r.category, r.order_date].filter(Boolean).join(' · '))).join('') || '<p class="hint">还没有工厂订单（下单后在这里录工厂成本）</p>';
  const prj = (d.projects || []).map(r => line('install', r.id, r.install_cost, `${r.name || '项目'} · 安装成本`, [r.installer_name, r.install_at].filter(Boolean).join(' · '))).join('') || '<p class="hint">还没有交付项目</p>';
  const pt = (d.parts || []).map(r => line('part', r.id, r.cost_amount, `${r.code || ''} · ${r.name || '补件'}`, [r.project_name, r.factory, r.qty ? '×' + r.qty : ''].filter(Boolean).join(' · '))).join('') || '<p class="hint">没有补件单</p>';
  openModal(`<div class="mhead" style="display:flex;align-items:center;justify-content:space-between;gap:12px"><h3 style="margin:0">录成本 · ${esc(d.customer.name)} <span class="hint" style="font-weight:400">留空 = 未录，不是 0</span></h3>
      <button class="ghost" style="flex:0 0 auto;width:36px;height:36px;padding:0;border-radius:9px;color:var(--mut);font-size:16px;line-height:1" onclick="closeModal();if(S.tab==='finance')viewFinProfit($('#view'))">✕</button></div>
    <div class="gp-cost-sec"><h4>工厂 / 采购成本（按工厂订单）</h4>${fo}</div>
    <div class="gp-cost-sec"><h4>安装成本（按交付项目）</h4>${prj}</div>
    <div class="gp-cost-sec"><h4>补件成本（按补件单）</h4>${pt}</div>
    <p class="hint" style="margin-top:10px">问题单费用（含美容 / 补件赔付）在问题单里录「实际费用」，计入项目成本的会自动算进单户毛利；客户承担的（不计入项目成本）不算。</p>`);
}
async function gpCostSave(kind, id){
  const el = document.getElementById('gpc_' + kind + '_' + id); if(!el) return;
  const raw = String(el.value || '').trim();
  if(raw !== '' && !(Number(raw) >= 0)){ toast('金额不能小于 0，留空表示未录', 'bad'); return; }
  try{
    await api('/finance/costs', { method: 'POST', body: JSON.stringify({ kind, id, cost_amount: raw === '' ? null : Number(raw) }) });
    toast(raw === '' ? '已清空为未录' : '已保存', 'ok');
    S.cache.gpCosts = await api('/finance/costs?customer_id=' + S.cache.gpCosts.customer.id);
    gpCostsPaint();
  }catch(e){ toast(e.message, 'bad'); }
}

/* ---- 财务 · 外部美容师傅按月结算 ---- */
async function viewFinBeauty(v){
  v.innerHTML = loadingBox();
  if(!S.cache.finBt) S.cache.finBt = { month: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7) };
  const f = S.cache.finBt;
  let d; try{ d = await api('/finance/beauty-settlement?month=' + encodeURIComponent(f.month)); }catch(e){ v.innerHTML = finHead('beauty') + `<div class="err">${esc(e.message)}</div>`; return; }
  if(S.tab !== 'finance') return;
  const rows = d.rows || [], sm = d.summary || {};
  const m2 = x => x == null ? '—' : '¥' + money(x);
  const months = (() => { const base = Date.parse(f.month + '-01T00:00:00Z'); const set = new Set(); for(let i = 0; i < 12; i++){ const dd = new Date(base); dd.setUTCMonth(dd.getUTCMonth() - i); set.add(dd.toISOString().slice(0, 7)); } return [...set]; })();
  const row = r => `<tr style="--sc:#7a2fd6">
    <td class="t" data-l="工单 / 客户"><b>#${r.id} · ${esc(r.customer_name || '')}</b><span class="sub">${esc([r.project_name, r.type_name, r.room, r.cabinet].filter(Boolean).join(' · '))}</span><span class="sub">${esc(r.descr || '')}</span></td>
    <td data-l="外部师傅 / 单位"><b>${esc(r.master || '未填')}</b><span class="sub">${esc([r.resp_label, r.handle_name].filter(Boolean).join(' · '))}</span>${r.cost_note ? `<span class="sub">${esc(r.cost_note)}</span>` : ''}</td>
    <td data-l="金额">${r.cost_final == null ? '<span class="gp-null">未录</span>' : '¥' + money(r.cost_final)}</td>
    <td data-l="结算状态">${r.settled == null ? '—' : (r.settled ? '<span class="tag ok">已结算</span>' : '<span class="tag s2">未结算</span>')}${r.cost_settled_at ? `<span class="sub">${esc(String(r.cost_settled_at).slice(0, 10))}</span>` : ''}</td>
    <td data-l="日期">${esc(String(r.created_at || '').slice(0, 10))}</td>
    <td data-l="操作"><span style="display:flex;gap:6px;flex-wrap:wrap">${d.can_cost && r.cost_final == null ? `<button class="sm" onclick="beautyAmount(${r.id})">填金额</button>` : ''}${(d.can_settle && r.settled != null) ? (r.settled ? `<button class="sm" onclick="beautySettle(${r.id},0)">改回未结算</button>` : `<button class="sm pri" onclick="beautySettle(${r.id},1)">标记已结算</button>`) : ''}</span></td>
  </tr>`;
  v.innerHTML = finHead('beauty')
    + `<div class="card" style="margin-bottom:12px"><div class="finbar dlv-bar">
      <label class="hint" style="margin:0">月份</label>
      <select style="width:auto" aria-label="月份" onchange="S.cache.finBt.month=this.value;viewFinBeauty($('#view'))">${months.map(m => `<option value="${m}" ${m === f.month ? 'selected' : ''}>${m.slice(0, 4)} 年 ${Number(m.slice(5, 7))} 月</option>`).join('')}</select>
      <span style="flex:1"></span>
      <button class="sm ghost" onclick="location.href='/api/finance/beauty-settlement?month=${encodeURIComponent(f.month)}&format=csv'">导出 CSV</button>
    </div>
    <p class="hint" style="margin:8px 0 0;line-height:1.6">汇总每月「现场美容 / 美容修复 / 责任方 = 外部美容」的问题单：金额取问题单里录入的实际费用，结算状态记在问题单上；导出 CSV 已防公式注入（= + - @ 开头的单元格前加单引号）。</p></div>
    <div class="kpis" style="margin-bottom:12px">
      ${kpiCard(String(sm.count || 0), '本月美容工单', KIC.warn, C.violet, C.violetSoft)}
      ${kpiCard(m2(sm.total), '金额合计', KIC.cash, C.pri, C.priSoft)}
      ${kpiCard(m2(sm.unsettled_amount), `未结算 · ${sm.unsettled_count || 0} 单`, KIC.clock, C.warn, C.warnSoft)}
      ${kpiCard(m2(sm.settled_amount), `已结算 · ${sm.settled_count || 0} 单`, KIC.deal, C.ok, C.okSoft)}
    </div>
    <div class="card"><h3>美容师傅结算清单 <span class="hint" style="font-weight:400">${esc(f.month)} · ${rows.length} 张工单${Number(sm.missing_count) ? ' · ' + sm.missing_count + ' 张金额未录' : ''}</span></h3>
      ${rows.length ? `<div class="logwrap"><table class="mob"><thead><tr><th>工单 / 客户</th><th>外部师傅 / 单位</th><th>金额</th><th>结算状态</th><th>日期</th><th>操作</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : emptyBox('这个月没有美容工单')}
    </div>`;
}
async function beautySettle(id, on){
  if(!confirm(on ? '标记为已结算？' : '改回未结算？')) return;
  try{ await api('/finance/beauty-settlement/' + id + '/settle', { method: 'POST', body: JSON.stringify({ settled: !!on }) }); toast(on ? '已标记已结算' : '已改回未结算', 'ok'); viewFinBeauty($('#view')); }
  catch(e){ toast(e.message, 'bad'); }
}
async function beautyAmount(id){
  const v = prompt('这笔美容费用的金额（元）');
  if(v === null) return;
  const n = Number(String(v).trim()); if(String(v).trim() === '' || !(n >= 0)){ toast('金额不能小于 0', 'bad'); return; }
  try{ await api('/finance/beauty-settlement/' + id + '/settle', { method: 'POST', body: JSON.stringify({ amount: n }) }); toast('已保存金额', 'ok'); viewFinBeauty($('#view')); }
  catch(e){ toast(e.message, 'bad'); }
}

/* ---- 客户确认留底（报价定稿 / 深化图确认 / 安装验收） ---- */
const CONF_NODES_UI = [['quote', '报价定稿'], ['design', '深化图确认'], ['accept', '安装验收']];
function confData(){ return (S.cache.custConf && S.cache.cust && S.cache.custConf.cid === S.cache.cust.id) ? S.cache.custConf : null; }
async function loadCustConf(cid){
  try{ const r = await api('/customers/' + cid + '/confirmations'); S.cache.custConf = { cid: Number(cid), nodes: r.nodes || {}, can_edit: !!r.can_edit, max: r.max || 4 }; }
  catch(e){ S.cache.custConf = { cid: Number(cid), nodes: {}, can_edit: false, max: 4, err: e.message }; }
}
function confCanEdit(c){ const d = confData(); if(d) return !!d.can_edit; return !!(meTop() || hasPerm('cust.edit') || hasPerm('project.edit') || hasPerm('project.create') || hasPerm('cust.assign_design') || hasPerm('issue.handle') || hasPerm('deal.deliver')); }
function confCounts(node){ const d = confData(); return (d && d.nodes && d.nodes[node]) || []; }
function confView(key, title){
  let box = document.getElementById('cfBox'); if(box) box.remove();
  box = document.createElement('div'); box.id = 'cfBox'; box.className = 'cf-box';
  box.innerHTML = `<div class="cf-box-in"><div class="cf-box-h"><b>${esc(title || '确认留底')}</b><button class="ghost" onclick="document.getElementById('cfBox').remove()">✕</button></div><img src="/api/file?key=${encodeURIComponent(key)}" alt="确认留底"><div class="cf-box-f"><a href="/api/file?key=${encodeURIComponent(key)}" target="_blank" rel="noopener">在新窗口打开原图</a></div></div>`;
  box.addEventListener('click', e => { if(e.target === box) box.remove(); });
  document.body.appendChild(box);
}
function confBlockHtml(node, label, c, ctx){
  const d = confData(); const items = confCounts(node); const max = (d && d.max) || 4;
  const can = confCanEdit(c);
  const thumbs = items.map(it => `<span class="cf-th"><img src="/api/file?key=${encodeURIComponent(it.key)}" alt="留底" loading="lazy" onclick="confView('${esc(it.key)}','${esc(label)}')">${can ? `<button class="cf-del" title="删除这张" onclick="event.stopPropagation();confDel('${node}',${it.id})">✕</button>` : ''}</span>`).join('');
  const status = items.length ? `<span class="cf-ok">已留底 ${items.length} 张</span>` : `<span class="cf-no">暂无确认凭证</span>`;
  const uid = `confF_${node}_${ctx}`;
  const up = can ? (items.length < max ? `<span class="cf-up"><input type="file" id="${uid}" accept="image/*" multiple onchange="confUpload('${node}','${ctx}')" style="display:none"><button class="sm" onclick="document.getElementById('${uid}').click()">${items.length ? '补传图片' : '上传留底'}</button></span>` : `<span class="hint">已满 ${max} 张</span>`) : '';
  return `<div class="cf-row" data-node="${node}"><span class="cf-lb">${esc(label)}</span>${status}<span class="cf-thumbs">${thumbs}</span>${up}</div>`;
}
function confBlockCard(node, label, c, ctx){
  return `<div class="cf-card"><div class="cf-h"><b>客户确认留底 · ${esc(label)}</b><span class="hint">微信确认截图 / 纸质签字照，最多 4 张</span></div>${confBlockHtml(node, label, c, ctx)}</div>`;
}
// v2.18：总览卡只做轻量状态摘要（已留底 N 张 / 暂无 + 快捷跳转到对应阶段），上传 / 删除只在报价 / 深化 / 交付区各留一处，消除同一屏两套上传框
const CONF_SEC = { quote: 'quote', design: 'design', accept: 'dlv' };
function cdJump(sec){
  const el = document.getElementById('cdsec-' + sec); if(!el) return;
  el.open = true; (S.cache.cdOpen = S.cache.cdOpen || {})[sec] = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function confSummaryCard(c){
  const d = confData();
  const rows = CONF_NODES_UI.map(([k, l]) => {
    const n = confCounts(k).length;
    return `<div class="cf-row"><span class="cf-lb">${esc(l)}</span>${n ? `<span class="cf-ok">已留底 ${n} 张</span>` : `<span class="cf-no">暂无</span>`}
      <button class="sm ghost" style="margin-left:auto" onclick="cdJump('${CONF_SEC[k]}')">${n ? '去查看' : '去上传'}</button></div>`;
  }).join('');
  return `<div class="card cf-sum"><h3 style="justify-content:space-between;flex-wrap:wrap;gap:6px"><span>客户确认留底</span><span class="hint" style="font-weight:400">报价定稿 / 深化图确认 / 安装验收，各 1–4 张</span></h3>
    ${d && d.err ? `<div class="err" style="margin:0">${esc(d.err)}</div>` : rows}
  </div>`;
}
async function confUpload(node, ctx){
  const c = S.cache.cust; if(!c) return;
  const el = document.getElementById('confF_' + node + '_' + ctx); const files = el && el.files ? [...el.files] : [];
  if(!files.length) return;
  const label = (CONF_NODES_UI.find(x => x[0] === node) || [, '留底'])[1];
  const have = confCounts(node).length, max = (confData() && confData().max) || 4;
  if(files.length > 4){ toast('一次最多选 4 张', 'bad'); el.value = ''; return; }
  if(have + files.length > max){ toast(`「${label}」最多留底 ${max} 张，已有 ${have} 张，还能传 ${Math.max(0, max - have)} 张`, 'bad'); el.value = ''; return; }
  for(const f of files){ if(!f.type || !f.type.startsWith('image/') || /svg/i.test(f.type) || /\.svgz?$/i.test(f.name)){ toast('只支持 PNG / JPG 等图片，不支持 SVG', 'bad'); el.value = ''; return; } }
  if(window.__cfBusy) return; window.__cfBusy = 1;
  try{
    const keys = [];
    for(const f of files){ toast('图片上传中…'); keys.push(await upPhoto(f, c.id)); }
    const r = await api('/customers/' + c.id + '/confirmations', { method: 'POST', body: JSON.stringify({ node, keys }) });
    S.cache.custConf = { cid: Number(c.id), nodes: r.nodes || {}, can_edit: !!r.can_edit, max: r.max || 4 };
    toast(`${label}已留底 ${r.added || keys.length} 张`, 'ok');
    if(document.getElementById('cdPage')) custTab('overview');
  }catch(e){ toast(e.message, 'bad'); }
  finally{ window.__cfBusy = 0; const el2 = document.getElementById('confF_' + node + '_' + ctx); if(el2) el2.value = ''; }
}
async function confDel(node, attId){
  const c = S.cache.cust; if(!c) return;
  if(!confirm('删除这张确认留底？')) return;
  try{
    const r = await api('/customers/' + c.id + '/confirmations/' + attId, { method: 'DELETE' });
    S.cache.custConf = { cid: Number(c.id), nodes: r.nodes || {}, can_edit: !!r.can_edit, max: r.max || 4 };
    toast('已删除', 'ok');
    if(document.getElementById('cdPage')) custTab('overview');
  }catch(e){ toast(e.message, 'bad'); }
}


/* ---------- v2.19 订单时间节点（领导设截止日 / 超期整笔标红 / 每两天站内提醒） ---------- */
const DL_STATE = { overdue: '已超期', soon: '临近截止', normal: '正常', unset: '未设节点' };
function custDlCard(c){
  setTimeout(() => loadCustDeadlines(c.id), 30);
  return `<div class="card" id="custDl">${loadingBox()}</div>`;
}
async function loadCustDeadlines(cid){
  const el = $('#custDl'); if(!el) return;
  let r;
  try{ r = await api('/customers/' + cid + '/deadlines'); }
  catch(e){ el.innerHTML = `<h3>订单时间节点</h3><div class="err">${esc(e.message)} <button class="sm" onclick="loadCustDeadlines(${cid})">重试</button></div>`; return; }
  if(!$('#custDl')) return;
  const rows = r.rows || [], nodes = r.nodes || [], canSet = !!r.can_set;
  const meId = S.me && S.me.id;
  const curNode = r.current_node || '';
  const actRows = rows.filter(x => x.status === 'active'), histRows = rows.filter(x => x.status !== 'active');
  const dueTxt = x => x.due_date ? esc(x.due_date) : '—';
  const stTag = x => x.state === 'overdue' ? `<span class="od-tag">已超期 ${x.overdue_days || ''} 天</span>` : x.state === 'soon' ? `<span class="od-soon">临近截止</span>` : x.status === 'done' ? '<span class="tag ok">已完成</span>' : x.status === 'cancelled' ? '<span class="tag">已取消</span>' : '<span class="tag">正常</span>';
  const acts = x => {
    const b = [];
    if(x.status === 'active' && (canSet || Number(x.responsible_id) === Number(meId))) b.push(`<button class="sm pri" onclick="dlPatch(${x.id},${cid},{status:'done'})">完成</button>`);
    if(x.status === 'active' && canSet) b.push(`<button class="sm" onclick="dlEdit(${cid},${x.id},'${esc(x.node_key)}','${esc(x.due_date)}')">改期</button>`, `<button class="sm ghost" onclick="dlPatch(${x.id},${cid},{status:'cancelled'})">取消</button>`);
    return b.join(' ');
  };
  const rowHtml = x => `<div class="tl-item" id="dl-${x.id}" style="padding:8px 0${x.overdue ? ';background:var(--bad-soft);border-radius:8px;padding-left:8px' : ''}">
    <div class="th"><b>${esc(x.label || x.node_key)}${x.for_current_stage ? '（当前阶段）' : ''}</b> ${stTag(x)} <span>截止 ${dueTxt(x)}</span>${x.responsible_name ? `<span>责任人 ${esc(x.responsible_name)}</span>` : ''}</div>
    <div class="tn" style="font-size:12px;color:var(--fg2)">${x.note ? esc(x.note) + ' · ' : ''}${x.set_by_name ? '由 ' + esc(x.set_by_name) + ' 设定' : ''}${x.updated_by_name ? ' · ' + esc(x.updated_by_name) + ' 改期' : ''}${x.remind_count ? ' · 已提醒 ' + x.remind_count + ' 次' : ''}${x.done_note ? ' · ' + esc(x.done_note) : ''}</div>
    <div class="ta" style="margin-top:4px">${acts(x)}</div></div>`;
  const nodeOpts = nodes.map(n => `<option value="${esc(n.key)}"${n.key === curNode ? ' selected' : ''}>${esc(n.label)}（${esc(n.stage)}）</option>`).join('');
  el.innerHTML = `<h3 style="justify-content:space-between"><span>订单时间节点</span>${r.overdue ? `<span class="od-tag">已超期 ${r.overdue_days || ''} 天</span>` : ''}</h3>
    ${actRows.length ? actRows.map(rowHtml).join('') : '<p class="hint">还没有设定节点。' + (canSet ? '在下面给当前阶段设一个截止日期，超期后会每两天站内提醒一次。' : '由管理员 / 董事长设定截止日期。') + '</p>'}
    ${histRows.length ? `<details class="cd-old"><summary>已结束节点 · ${histRows.length}</summary>${histRows.slice(0, 10).map(rowHtml).join('')}</details>` : ''}
    ${canSet ? `<div class="row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line2)">
      <div><label>节点</label><select id="dlNode">${nodeOpts}</select></div>
      <div><label>截止日期</label><input id="dlDue" type="date" value="${esc(r.today || '')}"></div>
      <div><label>备注</label><input id="dlNote" placeholder="可不填"></div>
      <div class="btncell"><button class="sm pri" onclick="dlSave(${cid})">保存节点</button></div></div>` : ''}`;
}
async function dlSave(cid){
  const body = { node_key: $('#dlNode').value, due_date: $('#dlDue').value, note: $('#dlNote').value || '' };
  if(!body.due_date){ toast('请选择截止日期', 'warn'); return; }
  try{ await api('/customers/' + cid + '/deadlines', { method: 'POST', body: JSON.stringify(body) }); toast('节点已保存', 'ok'); S.dash = null; await openCust(cid); custRefreshBehind(cid); }
  catch(e){ toast(e.message, 'bad'); }
}
async function dlPatch(id, cid, body){
  try{ await api('/deadlines/' + id, { method: 'PATCH', body: JSON.stringify(body) }); toast('已更新', 'ok'); S.dash = null; await openCust(cid); custRefreshBehind(cid); }
  catch(e){ toast(e.message, 'bad'); }
}
async function dlEdit(cid, id, node, due){
  const d = prompt('新的截止日期（YYYY-MM-DD）', due || ''); if(!d) return;
  await dlPatch(id, cid, { due_date: d.trim() });
}
async function markOrderPlaced(cid){
  try{ const r = await api('/customers/' + cid + '/place-order', { method: 'POST', body: JSON.stringify({}) }); toast('已标记下单：' + String(r.order_placed_at || '').slice(0, 10), 'ok'); S.dash = null; await openCust(cid); custRefreshBehind(cid); }
  catch(e){ toast(e.message, 'bad'); }
}
