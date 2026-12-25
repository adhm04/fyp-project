/* Home (tracker first), in this order of preference:
     1. data on this device (transactions or starting history): "This month" (spent, earned, left over, spent vs budget),
        budget bars (top 3), recent transactions (last 5), then the prediction card for the month being forecast
        (or "Add 6 months of history to unlock your forecast" while fewer than 6 complete months exist);
     2. no data on this device but a Quick forecast typed in this tab: the same cards, with that forecast;
     3. otherwise the welcome screen.
   Below them: savings goal, money tip and quick actions. Category charts, month-to-month figures, the savings-rate
   gauge and the Health Score card are on Insights; the trend chart and every forecast tab are on Forecast details. */
"use strict";

(() => {
  const root = document.getElementById("dashboard");
  const { money, signed, pct, esc } = FA;

  const TIPS = [
    ["Try the 50/30/20 rule", "Aim for about 50% of income on needs, 30% on wants and 20% on savings."],
    ["Small things add up", "RM 8 a day on drinks and snacks is about RM 240 a month, or RM 2,900 a year."],
    ["Pay yourself first", "Move your savings out on payday, before you start spending."],
    ["Know your biggest category", "Cutting your largest expense by 10% usually beats cutting small ones."],
    ["Build an emergency fund", "A common goal is 3 to 6 months of expenses kept somewhere safe."],
    ["Watch the festive months", "Plan ahead for Raya, CNY, Deepavali and Christmas, when spending jumps."],
    ["Wait 24 hours", "For non-essential buys, waiting a day often removes the urge."],
  ];
  let tip = Math.floor(Date.now() / 86400000) % TIPS.length;

  function tipCard() {
    const [t, text] = TIPS[tip];
    return `<div class="card" id="tipCard">
      <div class="card-title"><span class="ms" aria-hidden="true">tips_and_updates</span>Money tip</div>
      <h3>${esc(t)}</h3><p class="muted">${esc(text)}</p>
      <button class="btn btn-ghost" id="nextTip"><span class="ms" aria-hidden="true">refresh</span>Next tip</button></div>`;
  }
  function bindTip() {
    document.getElementById("nextTip")?.addEventListener("click", () => {
      tip = (tip + 1) % TIPS.length;
      document.getElementById("tipCard").outerHTML = tipCard();
      bindTip();
    });
  }

  /** Small savings-goal card: status in words, progress, the expected projection. Empty states before a forecast and
   *  before a goal. The goal comes from this device and is worked out here (it is never sent to the server). */
  function goalCard(f, goal, source = "quick") {
    const href = source === "tracker" ? "/forecast?tab=goal" : "/forecast?tab=goal#results";
    const head = (title) => `<div class="goal-card-head"><h3 id="gcTitle" style="margin:0">${title}</h3>`;
    if (!f) return `<section class="card goal-card" aria-labelledby="gcTitle">${head(`${FA.icon("flag")} Savings goal`)}</div>
      <p class="muted" style="margin:8px 0 0">after your first forecast</p>
      <span class="caption">Set a goal, such as RM 2,000 for a laptop, and see whether the forecast puts you on track.</span></section>`;
    const r = TR.goalResult(f, goal);
    if (!r) return `<section class="card goal-card" aria-labelledby="gcTitle">${head(`${FA.icon("flag")} Savings goal`)}</div>
      <p class="muted" style="margin:8px 0 12px">No savings goal yet. Set one to see whether you are on track for it.</p>
      <a class="btn" href="${href}">${FA.icon("add")}Set a goal</a></section>`;
    if (r.errors) return `<section class="card goal-card" aria-labelledby="gcTitle">${head(`Savings goal · ${esc(goal.name || "")}`)}</div>
      <p style="margin:8px 0 12px">${FA.icon("error")} Your goal needs updating: ${Object.values(r.errors).map(esc).join(" ")}</p>
      <a class="btn" href="${href}">${FA.icon("edit")}Edit the goal</a></section>`;
    const g = r.goal, p = r.proj, share = Math.min(g.saved / g.target, 1);
    const when = TR.T.monthLabel(r.targetMonth, true);
    return `<section class="card goal-card" aria-labelledby="gcTitle">
      ${head(`Savings goal · ${esc(g.name)}`)}${TR.goalStatusHtml(p)}</div>
      <div class="progress ${share >= 1 ? "done" : ""}" role="progressbar" aria-label="Already saved" aria-valuemin="0" aria-valuemax="100"
        aria-valuenow="${Math.round(share * 100)}"><i style="width:${share * 100}%"></i></div>
      <span class="caption"><strong>${money(g.saved)}</strong> of ${money(g.target)} saved (${FA.pct(share)}). Expected by the start of ${when}:
        <strong>${money(p.projected.expected)}</strong>.${p.cannot_reach ? " It cannot be reached at the predicted spending." : ""}
        ${p.gap > 0 ? `Spending ${money(p.gap)} less per month than predicted would put you on track.` : ""}</span>
      <a class="btn" href="${href}" style="margin-top:12px">${FA.icon("flag")}See the goal</a></section>`;
  }

  const T = () => TR.T;
  const signedRM = (v) => `${v >= 0 ? "+" : "−"}${TR.money2(Math.abs(v))}`;

  // ------------------------------------------------------------ 1. This month
  /** Spent, earned and left over this month so far, and the spending in the categories that have a budget against
   *  those budgets added up (status in words; the line marks how far through the month you are). */
  function monthCard(st) {
    const cur = st.totals.current, day = T().dayOfMonth(st.today), days = T().daysInMonth(cur.month);
    const left = cur.income - cur.spend;
    const cats = T().EXPENSE_CATEGORIES.filter((c) => st.budgets[c] > 0);
    const spentB = cats.reduce((a, c) => a + (cur.byCategory[c] || 0), 0), limitB = cats.reduce((a, c) => a + st.budgets[c], 0);
    const s = cats.length ? T().budgetState(spentB, limitB) : null;
    const which = cats.length === T().EXPENSE_CATEGORIES.length ? "all categories" : `${cats.length} of ${T().EXPENSE_CATEGORIES.length} categories`;
    return `<section class="card month-home" aria-labelledby="hmTitle">
      <div class="card-title" id="hmTitle">${FA.icon("calendar_month")}This month · ${esc(T().monthLabel(cur.month, true))}
        <a class="link" href="/transactions">Transactions ${FA.icon("arrow_forward", "sm")}</a></div>
      <div class="hm-stats">
        <div><span class="muted">Spent</span><b class="stat-value">${TR.money2(cur.spend)}</b>
          <span class="caption">${cur.n_spend_tx} expense${cur.n_spend_tx === 1 ? "" : "s"} · day ${day} of ${days}</span></div>
        <div><span class="muted">Earned</span><b class="stat-value">${TR.money2(cur.income)}</b>
          <span class="caption">Income recorded this month</span></div>
        <div><span class="muted">Left over</span><b class="stat-value ${left >= 0 ? "pos" : "neg"}">${signedRM(left)}</b>
          <span class="caption">Earned minus spent, so far</span></div>
      </div>
      ${s ? `<div class="hm-budget">
          <div class="bud-head"><b>Spent so far vs budget</b><span class="state-chip" data-tone="${s.tone}">${esc(s.state)}</span></div>
          <div class="bg-bar" role="progressbar" aria-label="Spent so far vs budget: ${esc(s.state)}, ${pct(s.ratio)} of the budget used"
            aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(Math.min(s.ratio, 1) * 100)}"><i data-tone="${s.tone}"
            style="width:${Math.min(s.ratio, 1) * 100}%"></i><span class="so-far-day" style="left:${day / days * 100}%" aria-hidden="true"></span></div>
          <div class="bud-nums"><span>${TR.money2(spentB)}</span><span>of ${money(limitB)} budget (${which})</span></div>
          <span class="caption">The line marks how far through the month you are (${pct(day / days)}).</span></div>`
        : `<div class="hm-budget none">${FA.icon("donut_small")}<span>No monthly budget yet. Set a limit per category to see spending against it.</span>
            <a class="btn sm" href="/budgets">${FA.icon("add")}Set budgets</a></div>`}
    </section>`;
  }

  // ------------------------------------------------------------ 2. Budgets (top 3)
  /** Budget bars for the categories with a limit, this month so far: the 3 closest to (or over) their limit, then
   *  "See all". The state is always written (On track / Near limit / Over budget); the colour only repeats it. */
  function budgetsCard(st) {
    const cats = st ? T().EXPENSE_CATEGORIES.filter((c) => st.budgets[c] > 0) : [];
    const head = (extra = "") => `<div class="card-title" id="bcTitle"><span class="ms" aria-hidden="true">donut_small</span>Budgets${extra}
      <a class="link" href="/budgets">See all <span class="ms sm" aria-hidden="true">arrow_forward</span></a></div>`;
    if (!cats.length) return `<section class="card budgets-card" aria-labelledby="bcTitle">${head()}
      <div class="empty-state"><span class="ms" aria-hidden="true">donut_small</span><p>No monthly limits yet.</p>
        <a class="btn" href="/budgets"><span class="ms" aria-hidden="true">add</span>Set budgets</a></div></section>`;
    const cur = st.totals.current;
    const rows = cats.map((c) => ({ c, spent: cur.byCategory[c] || 0, limit: st.budgets[c] }))
      .map((r) => ({ ...r, s: T().budgetState(r.spent, r.limit) })).sort((a, b) => b.s.ratio - a.s.ratio);
    return `<section class="card budgets-card" aria-labelledby="bcTitle">${head(` · ${esc(T().monthLabel(cur.month))}`)}
      <ul class="bud-list">${rows.slice(0, 3).map(({ c, spent, limit, s }) => `<li data-cat="${esc(c)}">
          <div class="bud-head"><span class="cat-swatch" aria-hidden="true"><span class="ms">${TR.catIcon(c)}</span></span>
            <b>${esc(c)}</b><span class="state-chip" data-tone="${s.tone}">${esc(s.state)}</span></div>
          <div class="bg-bar" role="progressbar" aria-label="${esc(c)}: ${esc(s.state)}, ${pct(s.ratio)} of the limit used" aria-valuemin="0"
            aria-valuemax="100" aria-valuenow="${Math.round(Math.min(s.ratio, 1) * 100)}"><i data-tone="${s.tone}" style="width:${Math.min(s.ratio, 1) * 100}%"></i></div>
          <div class="bud-nums"><span>${TR.money2(spent)}</span><span>of ${money(limit)}</span></div></li>`).join("")}</ul>
      ${rows.length > 3 ? `<a class="btn btn-ghost see-all" href="/budgets">See all ${rows.length} budgets ${FA.icon("arrow_forward", "sm")}</a>` : ""}
    </section>`;
  }

  // ------------------------------------------------------------ 3. Recent transactions (last 5)
  function recentCard(st) {
    const list = st ? [...st.txs].sort((a, b) => (b.date + (b.added || 0)).localeCompare(a.date + (a.added || 0))).slice(0, 5) : [];
    const day = (d) => { const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
    return `<section class="card recent-card" aria-labelledby="rtTitle">
      <div class="card-title" id="rtTitle"><span class="ms" aria-hidden="true">receipt_long</span>Recent transactions
        <a class="link" href="/transactions">See all <span class="ms sm" aria-hidden="true">arrow_forward</span></a></div>
      ${list.length ? `<ul class="tx-list">${list.map((t) => `<li class="tx-row ${t.type}">
          <span class="cat-swatch ${t.type}" data-cat="${esc(t.category)}" aria-hidden="true"><span class="ms">${TR.catIcon(t.category)}</span></span>
          <div class="tx-main"><b>${esc(t.note || t.category)}</b><span class="tx-sub">${esc(t.category)} · ${day(t.date)}</span></div>
          <span class="tx-amt ${t.type}"><span class="sr-only">${t.type === "expense" ? "Expense" : "Income"} </span>${t.type === "expense" ? "−" : "+"}${TR.money2(t.amount)}</span></li>`).join("")}</ul>`
        : `<div class="empty-state"><span class="ms" aria-hidden="true">receipt_long</span><p>No transactions yet.</p>
            <button class="btn" type="button" data-open-add><span class="ms" aria-hidden="true">add</span>Add expense</button></div>`}
    </section>`;
  }

  // ------------------------------------------------------------ 4. The prediction (the highlight)
  /** Likely range as a number line: the band from low to high, and the prediction. */
  function rangeLine(f) {
    const pad = (f.high - f.low) * 0.35 || f.prediction * 0.1 || 1, lo = Math.max(0, f.low - pad), hi = f.high + pad;
    const x = (v) => `${((v - lo) / (hi - lo)) * 100}%`;
    return `<div class="rangebar fc-range" aria-hidden="true"><div class="track"></div>
        <div class="band" style="left:${x(f.low)};width:calc(${x(f.high)} - ${x(f.low)})"></div>
        <div class="mark" style="left:${x(f.prediction)}"></div></div>
      <div class="fc-ends" aria-hidden="true"><span>${money(f.low)}</span><span>${money(f.high)}</span></div>`;
  }
  /** One line: the prediction against the last complete month's spending (simple arithmetic on the shown numbers). */
  function compareLine(f) {
    const n = f.months.length, prev = f.spend[n - 1], label = f.months[n - 1];
    if (!(prev > 0)) return "";
    const r = f.prediction / prev - 1;
    const [ic, text] = Math.abs(r) < 0.005 ? ["trending_flat", `About the same as ${esc(label)}`]
      : r > 0 ? ["trending_up", `${pct(r)} more than ${esc(label)}`] : ["trending_down", `${pct(-r)} less than ${esc(label)}`];
    return `<p class="fc-compare" data-dir="${r > 0.005 ? "up" : r < -0.005 ? "down" : "flat"}">${FA.icon(ic)}<span><strong>${text}</strong>
      (${money(prev)} spent)</span></p>`;
  }
  const fcHead = (month, ic = "auto_awesome") => `<div class="card-title" id="fcTitle">${FA.icon(ic)}Prediction for ${esc(month)}
      <span class="ai-chip">Machine learning</span></div>`;

  function forecastCard(f, { source, st }) {
    const tracker = source === "tracker", hash = tracker ? "" : "#results";
    let soFar = "";
    if (tracker && st) {
      const cur = st.totals.current, day = T().dayOfMonth(st.today), days = T().daysInMonth(cur.month);
      const share = f.prediction > 0 ? cur.spend / f.prediction : 0;
      soFar = `<div class="so-far hero-sofar" role="img" aria-label="Spent so far: ${TR.money2(cur.spend)}, ${pct(share)} of the prediction, day ${day} of ${days}">
        <div class="so-far-text" aria-hidden="true"><span>Spent so far <strong>${TR.money2(cur.spend)}</strong></span><span>${pct(share)} of the prediction · day ${day} of ${days}</span></div>
        <div class="so-far-bar" aria-hidden="true"><i style="width:${Math.min(share, 1) * 100}%"></i><span class="so-far-day" style="left:${day / days * 100}%"></span></div></div>`;
    }
    const h = f.health;
    return `<section class="card fc-card" aria-labelledby="fcTitle">
      ${fcHead(f.month_label)}
      <div class="hero-value">${money(f.prediction)}</div>
      ${compareLine(f)}
      ${rangeLine(f)}
      <p class="fc-likely">Likely between <strong>${money(f.low)}</strong> and <strong>${money(f.high)}</strong></p>
      <div class="hero-band fc-band"><canvas id="heroBand"></canvas></div>
      <div class="band-key" aria-hidden="true"><span><i class="k-past"></i>Your spending</span><span><i class="k-fc"></i>Prediction</span><span><i class="k-range"></i>Likely range</span></div>
      ${soFar}
      <div class="fc-links">
        <a class="btn" href="/forecast?tab=why${hash}">${FA.icon("psychology")}Why?</a>
        <a class="btn" href="/forecast?tab=health${hash}">${FA.icon("health_and_safety")}Health${h ? ` · ${h.score}/100` : ""}</a>
        <a class="btn btn-ghost" href="/forecast${hash}">Forecast details ${FA.icon("arrow_forward", "sm")}</a>
      </div>
      ${tracker ? "" : `<span class="caption">From your Quick forecast (manual entry) in this tab.</span>`}
    </section>`;
  }
  /** Fewer than 6 complete months: what is missing, and a button to the starting history. */
  function lockedCard(st) {
    const s = st.status, MIN = T().MIN_MONTHS;
    return `<section class="card fc-card fc-locked" aria-labelledby="fcTitle">
      ${fcHead(T().monthLabel(st.totals.current.month, true), "lock")}
      <div class="fc-lock"><span class="ms" aria-hidden="true">lock</span>
        <div><b>Add ${MIN} months of history to unlock your forecast</b>
          <span class="caption">The model needs ${MIN} complete months. Type in your past months' totals (your starting history), or keep
            adding expenses: each month that ends adds one.</span></div></div>
      <div class="progress-label"><strong>${s.have} of ${MIN} complete months</strong><span class="muted">${s.need} more needed</span></div>
      <div class="progress" role="progressbar" aria-label="Complete months" aria-valuemin="0" aria-valuemax="${MIN}" aria-valuenow="${s.have}">
        <i style="width:${s.have / MIN * 100}%"></i></div>
      ${s.have ? `<span class="caption">${esc(TR.sourcesText(st))}.</span>` : ""}
      <div class="fc-links">
        <a class="btn btn-primary" href="/forecast#start" data-start-history>${FA.icon("history")}Add starting history</a>
        <a class="btn btn-ghost" href="/forecast?quick=1#input">${FA.icon("edit_note")}Quick forecast (manual entry)</a>
      </div>
    </section>`;
  }
  const waitCard = (month) => `<section class="card fc-card" aria-labelledby="fcTitle" aria-busy="true">${fcHead(month)}
      ${FA.skeleton("Running the model on your monthly totals...", ["row"])}</section>`;
  const errorCard = (month, errors) => `<section class="card fc-card" aria-labelledby="fcTitle">${fcHead(month)}${FA.errorList(errors)}</section>`;

  // ------------------------------------------------------------ below the four cards
  function quickActions() {
    return `<div class="card">
      <div class="card-title"><span class="ms" aria-hidden="true">bolt</span>Quick actions</div>
      <div class="links">
        <a href="/transactions" data-open-add><span class="ms" aria-hidden="true">add</span>Add expense</a>
        <a href="/budgets"><span class="ms" aria-hidden="true">donut_small</span>Set category budgets</a>
        <a href="/insights"><span class="ms" aria-hidden="true">insights</span>See where your money goes</a>
        <a href="/forecast"><span class="ms" aria-hidden="true">online_prediction</span>Forecast details</a>
        <a href="/forecast?quick=1#input"><span class="ms" aria-hidden="true">edit_note</span>Quick forecast (manual entry)</a>
        <a href="/accounts"><span class="ms" aria-hidden="true">account_balance</span>Try a sample bank account</a>
        ${document.querySelector('a.nav-link[href="/performance"]') ? `<a href="/performance"><span class="ms" aria-hidden="true">monitoring</span>Check model accuracy</a>` : ""}
      </div>
    </div>`;
  }

  /** Paint Home: the four cards (the prediction card passed in), the budget alerts, then goal, tip and quick actions, then
   *  warnings. The alerts come after the cards so that "This month" is the first thing on a phone. */
  function paint(st, fc, f, { source = "tracker", top = "", alerts = "", warnings = [] } = {}) {
    root.innerHTML = `${top}
      <div class="home-grid">${st ? monthCard(st) : ""}${budgetsCard(st)}${recentCard(st)}${fc}</div>
      ${alerts}
      <div class="grid g-3">${goalCard(f, st ? st.goal : null, source)}${tipCard()}${quickActions()}</div>
      ${warnings.map((w) => FA.alertBox("warning", esc(w))).join("")}`;
    if (f && document.getElementById("heroBand")) FA.bandChart("heroBand", f.months, f.spend, f, { mini: true });
    bindTip();
    TR.bindDemoButtons(root);
  }

  async function trackerHome(st) {
    const top = TR.demoBanner(st), alerts = TR.alertsHtml(st), month = T().monthLabel(st.totals.current.month, true);
    if (!st.status.ready) return paint(st, lockedCard(st), null, { top, alerts, warnings: TR.emptyMonthWarnings(st) });
    if (!root.querySelector(".home-grid")) paint(st, waitCard(month), null, { top, alerts });
    const fr = await TR.forecast(st);
    // offline (or the server is not running): everything on this device still shows; the card says the forecast needs the server
    if (!fr.ok) return paint(st, errorCard(month, fr.errors), null, { top, alerts });
    // the same Budget-fit rule as the forecast page: category budgets, else this month's Budget check amount, else none
    await TR.withHealth(fr.data, fr.rows, st.budgets, TR.typedBudget(fr.data));
    paint(st, forecastCard(fr.data, { source: "tracker", st }), fr.data,
      { top, alerts, warnings: [...fr.data.warnings, ...TR.emptyMonthWarnings(st)] });
  }

  async function render() {
    let st = null, err = null;
    try { st = await TR.load(); } catch (e) { err = e; }
    if (st && st.hasData) return trackerHome(st);
    const f = FA.store.get("forecast");
    if (f) {                                               // Quick forecast: category budgets on this device count too
      const input = FA.store.get("forecastInput");
      if (input) {
        await TR.withHealth(f, input, st ? st.budgets : {}, FA.store.get("budget"));
        FA.store.set("forecast", f);
      }
      return paint(st, forecastCard(f, { source: "quick" }), f,
        { source: "quick", top: FA.demoBanner() + (err ? FA.alertBox("error", esc(err.message)) : ""), warnings: f.warnings });
    }
    welcome(err);
  }

  // ------------------------------------------------------------ empty state (first visit)
  // One obvious first step, what you need before you start, and what you will get - shown as examples.
  function welcome(err) {
    const more = [
      ["edit_note", "green", "Quick forecast (manual entry)", "/forecast?quick=1#input",
        "No transactions yet? Type in your spending and income for the last 6 months and get a forecast now."],
      ["account_balance", "amber", "Sample accounts", "/accounts",
        "Check how accurate the forecasts are on real bank customers, where the answer is already known."],
    ];
    root.innerHTML = `
      ${err ? FA.alertBox("error", `${esc(err.message)} You can still use the Quick forecast (manual entry).`) : ""}
      <section class="welcome">
        <div>
          <span class="kicker"><span class="ms sm" aria-hidden="true">waving_hand</span>New here? Start with this</span>
          <h2>Track your spending. See next month before it happens.</h2>
          <p>Add what you spend and earn as you go, set a budget for each category and see where your money goes. From your
             last 6 months, Fynex's machine learning model then predicts what the month will cost you in total, with a likely range,
             what you would have left and the reasons in plain words. Have your past months' totals? Type them in and the
             prediction starts straight away.</p>
          <div class="actions">
            <a class="btn btn-primary" href="/transactions" data-open-add><span class="ms" aria-hidden="true">add</span>Add my first expense</a>
            <a class="btn" href="/forecast#start"><span class="ms" aria-hidden="true">history</span>Enter my past months</a>
            <button class="btn" id="demoBtn"><span class="ms" aria-hidden="true">science</span>Load demo data</button>
          </div>
          <div class="fine"><span class="ms sm" aria-hidden="true">lock</span>Your data stays on this device until you delete it. The server saves nothing.</div>
        </div>
        <div class="need">
          <h3>What you'll need</h3>
          <ul>
            <li><span class="ms" aria-hidden="true">check_circle</span><span>What you <strong>spend</strong>: food, bills, transport, shopping and more</span></li>
            <li><span class="ms" aria-hidden="true">check_circle</span><span>What you <strong>earn</strong>: salary, allowance, PTPTN, part-time pay</span></li>
            <li><span class="ms" aria-hidden="true">check_circle</span><span>Your bank app's history helps you fill in past months quickly.</span></li>
          </ul>
        </div>
      </section>

      <h2 class="section-title"><span class="ms" aria-hidden="true">auto_awesome</span>What you'll get</h2>
      <div class="grid g-2">${TR.healthCard(null)}${goalCard(null)}</div>
      <div class="grid g-3">
        <div class="card"><span class="example-tag">Example</span>
          <h3>Prediction for this month</h3>
          <div class="example-value">RM 2,420</div>
          <span class="caption">Likely between RM 2,180 and RM 2,690. A range, because no one can know the exact amount.</span>
        </div>
        <div class="card"><span class="example-tag">Example</span>
          <h3>What you'll have left</h3>
          <div class="example-value">RM 380</div>
          <span class="caption">Your income minus the predicted spending: 15% of your income kept.</span>
        </div>
        <div class="card"><span class="example-tag">Example</span>
          <h3>Why, in plain words</h3>
          <div class="example-reason"><span class="reason-icon up"><span class="ms" aria-hidden="true">arrow_upward</span></span>
            Your spending in May was RM 2,600, which raised the prediction by about RM 140.</div>
          <span class="caption">The things in your own numbers that pushed the prediction up or down.</span>
        </div>
      </div>

      <h2 class="section-title"><span class="ms" aria-hidden="true">explore</span>Other things you can try</h2>
      <div class="grid g-2">${more.map(([icon, color, title, href, text]) => `
        <a class="card" href="${href}" style="color:inherit;text-decoration:none">
          <div class="explain"><div class="feature-icon ${color}"><span class="ms" aria-hidden="true">${icon}</span></div>
            <div><h3>${title}</h3><p class="muted">${text}</p>
              <span class="btn-link">Open ${title.replace(" (manual entry)", "").toLowerCase()} <span class="ms sm" aria-hidden="true">arrow_forward</span></span></div></div>
        </a>`).join("")}</div>`;
    document.getElementById("demoBtn").addEventListener("click", runDemo);
  }

  async function runDemo() {
    const btn = document.getElementById("demoBtn");
    if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>Preparing demo...`; }
    const n = await TR.loadDemo();                        // re-renders through TR.subscribe
    FA.toast(`Loaded ${n} demo transactions. These are made-up numbers.`);
  }

  (async () => {
    if (new URLSearchParams(location.search).get("demo") === "1" && !FA.store.get("forecast")) {
      await FA.loadDemo();                                 // the Quick forecast example (this tab only), as before
    }
    TR.subscribe(render);                                  // transactions or budgets changed: update the dashboard
    render();
  })();
})();
