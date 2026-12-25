/* Insights (/insights): a view-only page built from the transactions on this device. There is no input form: spending
   and income are added on Transactions (or with the "+ Add expense" button) only.
   - Financial Health Score and savings rate for the month being predicted (at the top).
   - Spending by category for a chosen month (default: this month; earlier months with expenses can be picked): total
     spent, chart and list, largest category and its share, share of income spent, the month before per category and the
     written insights. The category totals come from Tracker.insightsRequest (tested in tests/test_tracker.js) and are
     analysed by the existing POST /api/categories (spending_core.category_insights), unchanged.
   - Month to month: spending and income per month (arithmetic on the monthly totals).
   PRIVACY: as everywhere in the tracker, single transactions stay on this device. Only the category totals of the
   chosen month (and the month before) go to POST /api/categories, and only monthly totals to POST /api/forecast. */
"use strict";

(() => {
  const root = document.getElementById("insights");
  if (!root) return;
  const { money, signed, pct, esc, icon } = FA;
  const T = TR.T;
  let chosen = null, run = 0, catRun = 0;      // run: the whole page; catRun: the category part (month selector)

  // ------------------------------------------------------------ spending by category
  function pickerHtml(st, opts) {
    const hasHistory = st.totals.complete.some((r) => r.source === "history");
    return `<section class="card ins-pick" aria-labelledby="insPickTitle">
      <div class="ins-pick-row">
        <div><h2 class="card-title" id="insPickTitle" style="margin:0">${icon("pie_chart")}Spending by category</h2>
          <span class="caption">Added up from your transactions.${hasHistory ? " Months from your starting history have totals only, so they are not listed." : ""}
            To add spending or income, use <a href="/transactions">Transactions</a>.</span></div>
        <div class="field ins-month"><label for="insMonth">Month</label>
          <div class="cell text"><select id="insMonth">${opts.map((r) => `<option value="${r.month}" ${r.month === chosen ? "selected" : ""}>${esc(r.label)}${
            r.month === st.totals.current.month ? " (this month)" : ""}</option>`).join("")}</select></div></div>
      </div>
    </section><div id="insCats" class="grid" aria-live="polite"></div>`;
  }

  const noExpenses = (st, opts) => `<section class="card" aria-labelledby="insNone">
      <div class="empty-state"><span class="ms" aria-hidden="true">receipt_long</span>
        <h3 id="insNone" style="margin:0">No expenses this month yet</h3>
        <p>${opts.length > 1 ? "Add what you spend as you go, or pick an earlier month above." : "Add what you spend as you go and your categories appear here."}</p>
        <div class="btn-row" style="justify-content:center">
          <button class="btn btn-primary" type="button" data-open-add>${icon("add")}Add expense</button>
          ${st.hasData ? "" : `<button class="btn" type="button" id="insDemo">${icon("science")}Load demo data</button>`}</div></div>
    </section>`;

  async function renderCategories(st, opts, my) {
    const box = document.getElementById("insCats");
    const req = T.insightsRequest(st.totals, chosen);
    if (!req) { box.innerHTML = noExpenses(st, opts); bindDemo(box); return; }
    box.innerHTML = FA.skeleton("Working out where your money went...", ["row"]);
    const r = await FA.api("/api/categories", req);
    if (my !== catRun) return;
    if (!r.ok) { box.innerHTML = FA.errorList(r.errors); return; }
    FA.categoryResults(box, { ...r.data, latest: req.latest, previous: req.previous || null }, { heading: false });
  }

  function bindDemo(el) {
    el.querySelector("#insDemo")?.addEventListener("click", async (e) => {
      e.target.disabled = true; const n = await TR.loadDemo(); FA.toast(`Loaded ${n} demo transactions. These are made-up numbers.`);
    });
  }

  // ------------------------------------------------------------ month to month (arithmetic on the monthly totals)
  function monthToMonth(st) {
    const cm = st.totals.complete.slice(-6), n = cm.length;
    if (!n && !(st.totals.current.spend > 0 || st.totals.current.income > 0)) return "";
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const net = cm.map((r) => r.income - r.spend);
    const kpis = n ? `<div class="grid g-4">
        ${FA.kpi({ icon: "shopping_cart", label: `Avg monthly spending · ${n} mo`, value: money(avg(cm.map((r) => r.spend))) })}
        ${FA.kpi({ icon: "account_balance_wallet", color: "green", label: `Avg monthly income · ${n} mo`, value: money(avg(cm.map((r) => r.income))) })}
        ${FA.kpi({ icon: "swap_vert", color: "amber", label: `Left over in ${cm[n - 1].label}`, value: signed(net[n - 1]),
          deltaHtml: n > 1 ? FA.changeBadge(net[n - 1] - net[n - 2], "RM", true) : "", note: n > 1 ? "vs the month before" : "" })}
        ${FA.kpi({ icon: "verified", color: "pink", label: "Months with money left", value: `${net.filter((v) => v > 0).length} of ${n}`,
          note: "you earned more than you spent" })}
      </div>` : "";
    const months = [...cm, st.totals.current];
    const list = [...months].reverse();
    return `<h2 class="section-title">${icon("compare_arrows")}Month to month</h2>
      ${kpis}
      <div class="grid g-32">
        <div class="card"><div class="card-title">${icon("bar_chart")}Spending and income per month</div>
          <div class="chart-box"><canvas id="mmChart" aria-label="Spending and income for ${esc(months[0].label)} to ${esc(st.totals.current.label)} (this month so far)"></canvas></div></div>
        <div class="card"><div class="card-title">${icon("receipt_long")}Your months so far
            <a class="link" href="/transactions">Transactions ${icon("arrow_forward", "sm")}</a></div>
          <div class="activity">${list.map((r) => {
            const [mon, yr] = r.label.split(" "), left = r.income - r.spend, cur = r.month === st.totals.current.month;
            return `<div class="activity-row"><div class="month-badge">${esc(mon.toUpperCase())}</div>
              <div class="activity-main"><div class="activity-title">${esc(mon)} ${esc(yr)}${cur ? " (so far)" : ""}</div>
                <div class="activity-sub">Income ${money(r.income)} · ${cur ? `${r.count} transactions` : r.source === "history" ? "starting history"
                  : r.source === "empty" ? "no data (RM 0)" : `${r.count} transactions`}</div></div>
              <div class="amount"><b>${money(r.spend)}</b><span class="${left >= 0 ? "pos" : "neg"}">${signed(left)}</span></div></div>`;
          }).join("")}</div></div>
      </div>`;
  }
  function drawMonthToMonth(st) {
    if (!document.getElementById("mmChart")) return;
    const months = [...st.totals.complete.slice(-6), st.totals.current];
    const labels = months.map((r) => (r.month === st.totals.current.month ? `${r.label} (so far)` : r.label));
    FA.bars("mmChart", labels, [
      { label: "Spending", data: months.map((r) => r.spend), backgroundColor: FA.BLUE },
      { label: "Income", data: months.map((r) => r.income), backgroundColor: FA.hexA(FA.GREEN, .35), borderColor: FA.GREEN, borderWidth: 1.5 },
    ]);
  }

  // ------------------------------------------------------------ Financial Health Score and savings rate
  function savingsCard(f) {
    const sav = f.savings;
    return `<div class="card">
      <div class="card-title" style="margin-bottom:4px">${icon("savings")}Savings rate</div>
      <span class="caption" style="margin:0 0 10px">The share of your income you would keep in ${esc(f.month_label)}.</span>
      <div class="gauge"><canvas id="gauge"></canvas><div class="gauge-center"><b id="gaugeValue"></b><span id="gaugeLabel"></span></div></div>
      ${sav.savings < 0
        ? FA.alertBox("error", `Prediction is <strong>${money(-sav.savings)} above</strong> your income.`, "money_off")
        : FA.alertBox("success", `On course to save about <strong>${money(sav.savings)}</strong>.`, "savings")}
      <div class="note" style="margin-top:10px">${icon("flag")}Target: 20% of income (${money(0.2 * sav.income)}) is a common goal.</div>
    </div>`;
  }
  async function renderHealth(st, my) {
    const box = document.getElementById("insHealth");
    if (!st.status.ready) { box.innerHTML = `<div class="grid g-2">${TR.healthCard(null)}</div>`; return; }
    box.innerHTML = FA.skeleton("Running the model on your monthly totals...", ["row"]);
    const fr = await TR.forecast(st);
    if (my !== run) return;
    if (!fr.ok) { box.innerHTML = FA.errorList(fr.errors); return; }
    const f = fr.data;
    await TR.withHealth(f, fr.rows, st.budgets, TR.typedBudget(f));   // the same Budget-fit rule as Home and Forecast details
    if (my !== run) return;
    box.innerHTML = `<p class="muted" style="margin:0">For the month being predicted, ${esc(f.month_label)}.
        <a href="/forecast">Forecast details ${icon("arrow_forward", "sm")}</a></p>
      <div class="grid g-2">${TR.healthCard(f, "tracker")}${savingsCard(f)}</div>`;
    const s = FA.gauge("gauge", f.savings.rate);
    document.getElementById("gaugeValue").textContent = f.savings.rate === null ? "–" : pct(f.savings.rate);
    const gl = document.getElementById("gaugeLabel");
    gl.textContent = s.label; gl.style.color = s.css;
  }

  // ------------------------------------------------------------ page
  async function render() {
    const my = ++run;
    let st;
    try { st = await TR.load(); } catch (e) { root.innerHTML = FA.alertBox("error", esc(e.message)); return; }
    if (my !== run) return;
    const opts = T.insightsMonths(st.totals);              // this month first, then earlier months with expenses
    if (!opts.some((r) => r.month === chosen)) chosen = st.totals.current.month;
    root.innerHTML = `${TR.demoBanner(st)}
      <h2 class="section-title">${icon("health_and_safety")}Financial health</h2>
      <div id="insHealth" class="grid"></div>
      ${pickerHtml(st, opts)}
      ${monthToMonth(st)}`;
    TR.bindDemoButtons(root);
    document.getElementById("insMonth").addEventListener("change", (e) => { chosen = e.target.value; renderCategories(st, opts, ++catRun); });
    drawMonthToMonth(st);
    await Promise.all([renderCategories(st, opts, ++catRun), renderHealth(st, my)]);
  }

  TR.subscribe(render);                                    // transactions or budgets changed (this tab or another)
  render();
})();
