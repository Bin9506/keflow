/* 安装排期日历（规划 12.1）：日 / 周 / 月三视图 + 师傅冲突 / 超期提醒。
 * 只依赖页面已有全局：api / esc / dt / hasPerm / openModal / closeModal / toast / emptyBox（点卡片打开项目详情用 openProj）。
 * 用法：在交付页需要展示排期的位置执行 renderScheduleSection()，返回容器 HTML；内部自行请求 /schedule 并渲染。
 * 录入安装安排仍在项目详情里（POST /projects/:id/install-plan），这里只读。
 */
let SCH = { view: "week", anchor: "", open: "", alerts: null };   // anchor=当前定位日；open=月视图展开的日期
const SCH_WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const schToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const schAdd = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const schDow = (d) => (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7;       // 周一=0
const schWeek = (d) => { const a = schAdd(d, -schDow(d)); return Array.from({ length: 7 }, (_, i) => schAdd(a, i)); };
const schMonth = (d) => {
  const y = +d.slice(0, 4), mo = +d.slice(5, 7), first = d.slice(0, 7) + "-01";
  const start = schAdd(first, -schDow(first)), last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((schDow(first) + last) / 7) * 7 }, (_, i) => schAdd(start, i));
};
/* 当前视图对应的查询区间：月视图按整张 7×N 网格取（含首尾相邻月份），保证每个格子的数量都有数据 */
const schRange = (d) => {
  if (SCH.view === "day") return [d, d];
  if (SCH.view === "week") { const w = schWeek(d); return [w[0], w[6]]; }
  const a = schMonth(d); return [a[0], a[a.length - 1]];
};
const schLabel = (d) => {
  if (SCH.view === "day") return d;
  if (SCH.view === "week") { const w = schWeek(d); return w[0] + " ~ " + w[6]; }
  return d.slice(0, 7);
};
const schMove = (n) => {
  let d;
  if (SCH.view === "day") d = schAdd(SCH.anchor, n);
  else if (SCH.view === "week") d = schAdd(SCH.anchor, n * 7);
  else {   // 月视图按月翻页，日期取 min(原日, 目标月天数)
    const first = new Date(Date.UTC(+SCH.anchor.slice(0, 4), +SCH.anchor.slice(5, 7) - 1 + n, 1));
    const dim = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    d = first.toISOString().slice(0, 7) + "-" + String(Math.min(+SCH.anchor.slice(8, 10), dim)).padStart(2, "0");
  }
  SCH.anchor = d; SCH.open = ""; schLoad();
};
const schGo = () => { SCH.anchor = schToday(); SCH.open = ""; schLoad(); };
const schView = (v) => { SCH.view = v; SCH.open = ""; schLoad(); };
const schOpen = (id) => { if (typeof openProj === "function") openProj(id); };

/* 项目卡：客户 · 项目 / 阶段 / 是否已进场 / 师傅·电话 / 地址 / 时间 */
const schCard = (r) => `<div class="sch-card${r.entered ? " done" : ""}" onclick="schOpen(${r.id})">
  <div class="sch-ct"><b>${esc(r.customer_name)}</b><span>·</span>${esc(r.name)}<span class="tag acc">${esc(r.stage_name)}</span>${r.entered ? '<span class="tag s3">已进场</span>' : ""}</div>
  <div class="sch-cm">${esc(r.installer_name || "未指定师傅")}${r.installer_phone ? " " + esc(r.installer_phone) : ""}</div>
  <div class="sch-cm">${r.install_address ? esc(r.install_address) + " · " : ""}${esc(String(r.install_at || "").slice(11, 16))}</div>
</div>`;
const schCards = (rows) => rows.length ? rows.map(schCard).join("") : '<div class="sch-none">暂无安装安排</div>';

async function schLoad() {
  const body = document.getElementById("schBody"), lab = document.getElementById("schLabel");
  if (!body) return;
  if (!SCH.anchor) SCH.anchor = schToday();
  const [from, to] = schRange(SCH.anchor);
  if (lab) lab.textContent = schLabel(SCH.anchor);
  let d; try { d = await api("/schedule?from=" + from + "&to=" + to + "&view=" + SCH.view); }
  catch (e) { body.innerHTML = '<div class="err">' + esc(e.message) + "</div>"; return; }
  const today = schToday();
  const rowsOf = (day) => (d.rows || []).filter((r) => r.install_date === day);
  const countOf = (day) => { const x = (d.days || []).find((y) => y.date === day); return x ? x.count : 0; };

  if (SCH.view === "day") {
    body.innerHTML = `<div class="sch-day${SCH.anchor === today ? " today" : ""}"><h5>${esc(SCH.anchor)}${SCH.anchor === today ? " · 今天" : ""}<span>${rowsOf(SCH.anchor).length} 单</span></h5>${schCards(rowsOf(SCH.anchor))}</div>`;
  } else if (SCH.view === "week") {
    body.innerHTML = '<div class="sch-week">' + schWeek(SCH.anchor).map((day) => {
      const list = rowsOf(day);
      return `<div class="sch-day${day === today ? " today" : ""}"><h5>${SCH_WEEK[schDow(day)]} ${esc(day.slice(5))}<span>${list.length}</span></h5>${schCards(list)}</div>`;
    }).join("") + "</div>";
  } else {
    const days = schMonth(SCH.anchor), open = SCH.open && days.includes(SCH.open) ? SCH.open : "";
    body.innerHTML = '<div class="sch-month">' + SCH_WEEK.map((w) => `<div class="sch-mh">${w}</div>`).join("") + days.map((day) => {
      const n = countOf(day), out = day.slice(0, 7) !== SCH.anchor.slice(0, 7);
      return `<div class="sch-cell${out ? " out" : ""}${day === today ? " today" : ""}${day === open ? " on" : ""}" onclick="SCH.open='${day}';schLoad()">
        <b>${esc(day.slice(8))}</b>${n ? `<span class="n">${n}</span>` : ""}</div>`;
    }).join("") + "</div>"
      + (open ? `<div class="sch-list"><h4>${esc(open)} 的安装（${rowsOf(open).length} 单）</h4>${schCards(rowsOf(open))}</div>` : '<p class="hint" style="margin:8px 0 0">点击日期查看当天安排</p>');
  }
  schAlerts(from, to);
}

/* 顶部提醒：超期（任何视图都提示）+ 当前区间内的师傅冲突，点击弹窗看明细 */
async function schAlerts(from, to) {
  let d; try { d = await api("/schedule/conflicts?from=" + from + "&to=" + to); } catch { return; }
  SCH.alerts = d;
  const box = document.getElementById("schAlert"); if (!box) return;
  const parts = [];
  if (d.overdue_count) parts.push(`<div class="sch-alert bad" onclick="schShow('overdue')">⏰ ${d.overdue_count} 个安装已超期未进场<span>查看 ›</span></div>`);
  if (d.conflict_count) parts.push(`<div class="sch-alert warn" onclick="schShow('conflicts')">⚠ ${d.conflict_count} 组师傅同日排期冲突<span>查看 ›</span></div>`);
  box.innerHTML = parts.join("");
}

function schShow(kind) {
  const d = SCH.alerts || {};
  let html = "";
  if (kind === "conflicts") {
    html = (d.conflicts || []).map((g) => `<div class="sch-group"><div class="sch-gt">⚠ ${esc(g.installer_name)} · ${esc(g.date)} <b>${g.count} 单</b></div>${g.projects.map(schCard).join("")}</div>`).join("");
  } else {
    html = (d.overdue || []).map((r) => `<div class="sch-group"><div class="sch-gt">⏰ 超期 ${r.days_over} 天 · 约定 ${esc(r.install_at || "")}</div>${schCard(r)}</div>`).join("");
  }
  openModal(`<div class="mhead"><h3>${kind === "conflicts" ? "师傅排期冲突" : "超期未进场"}</h3></div>
    <div style="padding:16px">${html || emptyBox("没有需要处理的提醒")}</div>
    <div style="padding:0 16px 16px"><button class="ghost" onclick="closeModal()">关闭</button></div>`);
}

/* 入口：返回容器 HTML（样式只注入一次） */
function renderScheduleSection() {
  if (!document.getElementById("schStyle")) {
    const st = document.createElement("style"); st.id = "schStyle"; st.textContent = SCH_CSS; document.head.appendChild(st);
  }
  if (!SCH.anchor) SCH.anchor = schToday();
  SCH.open = "";
  setTimeout(schLoad, 30);   // 容器插入 DOM 后再拉数据
  const seg = [["day", "日"], ["week", "周"], ["month", "月"]].map(([v, n]) => `<button class="${SCH.view === v ? "pri" : ""}" onclick="schView('${v}')">${n}</button>`).join("");
  return `<div class="sch">
    <div class="sch-bar"><div class="seg">${seg}</div>
      <div class="sch-nav"><button class="sm" onclick="schMove(-1)">‹</button><button class="sm" onclick="schGo()">今天</button><button class="sm" onclick="schMove(1)">›</button></div>
      <b id="schLabel"></b><span class="hint">${hasPerm("project.view_all") ? "本店全部" : "我的范围"}</span></div>
    <div id="schAlert"></div><div id="schBody">${emptyBox("加载中…")}</div></div>
  </div>`;
}

const SCH_CSS = `
.sch{display:flex;flex-direction:column;gap:10px}
.sch-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.sch-bar b{font-size:15px}
.sch-nav{display:inline-flex;gap:4px}
.sch-alert{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 12px;border-radius:8px;font-size:13px;cursor:pointer;margin-bottom:8px}
.sch-alert span{font-size:12px;opacity:.8}
.sch-alert.bad{background:var(--bad-soft,#FEEEEE);color:var(--bad,#DC2626)}
.sch-alert.warn{background:var(--warn-soft,#FFF6E5);color:var(--warn,#B45309)}
.sch-week{display:grid;grid-template-columns:repeat(7,1fr);gap:8px}
.sch-day{min-height:120px;background:#fbfcfe;border:1px solid var(--line2,#e5e7eb);border-radius:10px;padding:8px}
.sch-day.today{border-color:var(--acc,#2563EB)}
.sch-day h5{margin:0 0 6px;font-size:12.5px;font-weight:500;color:var(--mut,#667085);display:flex;justify-content:space-between}
.sch-card{background:#fff;border:1px solid var(--line2,#e5e7eb);border-left:3px solid var(--acc,#2563EB);border-radius:8px;padding:7px 9px;margin-bottom:6px;cursor:pointer;font-size:12.5px}
.sch-card.done{border-left-color:var(--ok,#16A34A)}
.sch-card:hover{box-shadow:var(--sh,0 1px 3px rgba(0,0,0,.08))}
.sch-ct{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.sch-cm{color:var(--mut,#667085);font-size:12px;margin-top:2px}
.sch-none{color:var(--mut,#667085);font-size:12px;padding:6px 0}
.sch-month{display:grid;grid-template-columns:repeat(7,1fr);gap:6px}
.sch-mh{text-align:center;font-size:12px;color:var(--mut,#667085);padding:4px 0}
.sch-cell{min-height:64px;border:1px solid var(--line2,#e5e7eb);border-radius:8px;padding:6px;cursor:pointer;background:#fff;font-size:13px}
.sch-cell:hover,.sch-cell.on{border-color:var(--acc,#2563EB);background:var(--acc-soft,#EAF1FE)}
.sch-cell.today{box-shadow:inset 0 0 0 1px var(--acc,#2563EB)}
.sch-cell.out{opacity:.45}
.sch-cell .n{display:inline-flex;min-width:20px;height:20px;align-items:center;justify-content:center;border-radius:10px;background:var(--acc,#2563EB);color:#fff;font-size:11px;padding:0 6px;margin-top:6px}
.sch-list{margin-top:10px}
.sch-list h4,.sch-gt{font-size:13px;margin:0 0 8px}
.sch-gt{font-weight:600;padding:6px 0}
.sch-group{margin-bottom:12px}
@media (max-width:720px){.sch-week{grid-template-columns:1fr}.sch-day{min-height:0}.sch-month{gap:3px}.sch-cell{min-height:44px;padding:3px;font-size:12px}.sch-mh{font-size:11px}}
`;
