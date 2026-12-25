/* Fynex expense tracker - browser side, shared by the pages: reads the data on this device (FDB), builds the
   monthly totals (Tracker), runs the forecast from them, and draws the shared pieces (budget alerts,
   "This month so far", demo banner, confirmation dialog).

   PRIVACY: single transactions never leave this device. Only monthly totals (month, spending, income, number of
   spending transactions, balance on the last row) are sent to the existing POST /api/forecast. The starting history
   (monthly totals typed in for past months) is also kept on this device and merged in by Tracker.monthlyTotals. */
"use strict";

const TR = (() => {
  const T = window.Tracker;
  const { money, esc, icon, pct } = FA;
  const fmt2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  /** RM with sen, for single transactions: "RM 12.50". */
  const money2 = (v) => (v < 0 ? "-" : "") + "RM " + fmt2.format(Math.abs(v));
  const today = () => T.isoDate(new Date());

  const CAT_ICON = { Food: "restaurant", Transport: "directions_car", Bills: "receipt_long", Shopping: "shopping_bag",
    Entertainment: "theaters", Others: "category", Salary: "payments", Allowance: "account_balance_wallet", "Other income": "add_card" };
  const catIcon = (c) => CAT_ICON[c] || "sell";

  // ------------------------------------------------------------ data
  /** Everything the pages need, read once from this device. */
  async function load() {
    const [txs, budgets, balance, hist, goal] = await Promise.all([FDB.all("transactions"), FDB.get("budgets", {}), FDB.get("balance", null),
      FDB.get("history", {}), FDB.get("goal", null)]);
    const t = today(), history = hist || {};
    const totals = T.monthlyTotals(txs, t, history);
    const historyCount = Object.keys(history).length;
    return { today: t, txs, budgets: budgets || {}, balance, history, historyCount, goal: goal || null, hasData: txs.length > 0 || historyCount > 0,
      totals, sources: T.sourceCounts(totals), status: T.forecastStatus(totals),
      demoCount: txs.filter((x) => x.demo).length, ownCount: txs.filter((x) => !x.demo).length };
  }

  /** "6 complete months: 4 from transactions, 2 from starting history". */
  function sourcesText(state) {
    const c = state.sources, parts = [];
    if (c.transactions) parts.push(`${c.transactions} from transactions`);
    if (c.history) parts.push(`${c.history} from starting history`);
    if (c.empty) parts.push(`${c.empty} with no data (RM 0)`);
    return parts.join(", ");
  }

  /** Keep the starting-history total for a month that also has transactions (useHistory = true), or go back to the
   *  transactions (the default). */
  async function setHistoryChoice(month, useHistory) {
    const h = (await FDB.get("history", {})) || {};
    if (!h[month]) return;
    if (useHistory) h[month].useHistory = true; else delete h[month].useHistory;
    await FDB.set("history", h);
    notify();
    FA.toast(useHistory ? `${T.monthLabel(month, true)}: using your starting-history total` : `${T.monthLabel(month, true)}: using your transactions`);
  }

  /** Forecast for THIS month from the complete months. Resolves to null when there are fewer than 6 complete months.
   *  Sends only the monthly totals built by Tracker.forecastRows. */
  async function forecast(state) {
    const end = state.balance === null || state.balance === undefined ? null : T.endBalance(state.balance, state.totals.current);
    const rows = T.forecastRows(state.totals, end ? end.value : null);
    if (!rows) return null;
    const r = await FA.api("/api/forecast", { rows });
    return r.ok ? { ok: true, data: r.data, rows, end } : { ok: false, errors: r.errors, rows, end };
  }

  // ------------------------------------------------------------ Financial Health Score: which budget is used
  /** The amount typed in the Budget check of the forecast from transactions, kept in this tab only (sessionStorage,
   *  like the Quick forecast's) and only for the month it was typed for. */
  function typedBudget(f) {
    const t = FA.store.get("trackerBudget");
    return t && f && t.month === f.month_label && typeof t.amount === "number" ? t.amount : null;
  }
  function setTypedBudget(f, amount) {
    if (amount === null) FA.store.remove("trackerBudget"); else FA.store.set("trackerBudget", { month: f.month_label, amount });
  }
  const healthBudgetUsed = (h) => (h && h.budget_used ? h.components.find((c) => c.key === "budget").value : null);

  /** Make f.health use the budget picked by Tracker.healthBudget (category budgets, else the Budget check, else none).
   *  The forecast's own score has no budget; when one applies, the same monthly totals plus that one amount are sent
   *  to POST /api/health. Sets f.healthBudget to what f.health actually uses. Returns f. */
  async function withHealth(f, rows, budgets, typed) {
    if (!f || !f.health) return f;
    const want = T.healthBudget(budgets, typed);
    if (want.amount !== healthBudgetUsed(f.health)) {
      const r = await FA.api("/api/health", { rows, budget: want.amount });
      if (r.ok) f.health = r.data.health;
    }
    const used = healthBudgetUsed(f.health);
    f.healthBudget = used === want.amount ? want : T.healthBudget({}, used);     // a failed request keeps the old score
    return f;
  }

  /** One line saying which budget the Budget-fit part used. */
  function healthBudgetText(hb) {
    if (!hb || hb.source === null) return "No category budgets set and no amount in the Budget check, so Budget fit is left out.";
    if (hb.source === "categories") return `Budget fit uses your category budgets added up: ${money2(hb.amount)} (${hb.count} of ${T.EXPENSE_CATEGORIES.length} categories, from the Budgets page).`;
    return `Budget fit uses the amount in the Budget check: ${money2(hb.amount)}.`;
  }

  /** Small Financial Health Score card (Insights, Home welcome): the score and band after a forecast, an empty state before one. */
  function healthCard(f, source = "quick") {
    const h = f && f.health;
    if (!h) {
      return `<section class="card health-card" aria-labelledby="hcTitle">
        <div class="health-ring sm empty" aria-hidden="true"><div><b>–</b><span>out of 100</span></div></div>
        <div><h3 id="hcTitle">Financial Health Score</h3>
          <p class="muted" style="margin:0">after your first forecast</p>
          <span class="caption">One score from 0 to 100 for the month being forecast, with the parts that make it up and tips.</span></div>
        ${f ? `<a class="btn" href="/forecast#input">${icon("arrow_forward")}Run the forecast again</a>`
          : `<a class="btn" href="/transactions">${icon("arrow_forward")}Start tracking</a>`}
      </section>`;
    }
    return `<section class="card health-card" aria-labelledby="hcTitle">
      ${FA.healthRing(h, true)}
      <div><h3 id="hcTitle">Financial Health Score · ${esc(f.month_label)}</h3>
        ${FA.healthBand(h)}
        <span class="caption">${esc(healthBudgetText(f.healthBudget || T.healthBudget({}, null)))} ${esc(h.tips[0])}</span></div>
      <a class="btn" href="${source === "tracker" ? "/forecast?tab=health" : "/forecast?tab=health#results"}">${icon("health_and_safety")}See the breakdown</a>
    </section>`;
  }

  // ------------------------------------------------------------ savings goal (stored on this device only)
  const GOAL_STATUS = {
    "On track": { tone: "success", icon: "verified", chip: "good" },
    "At risk": { tone: "warning", icon: "warning", chip: "warn" },
    "Off track": { tone: "error", icon: "error", chip: "bad" },
  };
  /** The goal checked against a forecast and projected from it, all in the browser (the goal never leaves the device).
   *  Returns null without a goal, { errors, goal } if it no longer fits this forecast (e.g. the target month has
   *  passed), otherwise { goal, proj, forecastMonth, targetMonth }. */
  function goalResult(f, goal) {
    if (!goal || !f) return null;
    const fm = T.monthFromLabel(f.month_label);
    const v = T.validateGoal(goal, fm);
    if (v.errors) return { errors: v.errors, goal, forecastMonth: fm };
    const g = v.value;
    const proj = T.goalProjection(f.savings.income, f.prediction, f.low, f.high, g.target, g.saved, T.goalMonthsLeft(fm, g.month));
    return { goal: g, proj, forecastMonth: fm, targetMonth: g.month };
  }
  function goalStatusHtml(proj) {
    const s = GOAL_STATUS[proj.status];
    return `<span class="health-band goal-chip" data-tone="${s.chip}">${icon(s.icon, "fill")}${esc(proj.status)}</span>`;
  }
  async function saveGoal(value) { await FDB.set("goal", value); notify({ local: false }); }
  async function deleteGoal() { await FDB.unset("goal"); notify({ local: false }); }

  // ------------------------------------------------------------ changes (this tab and other tabs)
  const channel = "BroadcastChannel" in window ? new BroadcastChannel("fynex") : null;
  /** Tell other tabs (and, unless local is false, this page) that the data changed. */
  function notify({ local = true } = {}) {
    channel?.postMessage("changed");
    if (local) document.dispatchEvent(new Event("tr:change"));
  }
  function subscribe(fn) {
    channel?.addEventListener("message", fn);
    document.addEventListener("tr:change", fn);
  }

  // ------------------------------------------------------------ demo data
  async function loadDemo() {
    const tx = T.demoTransactions(today());
    await FDB.putMany("transactions", tx);
    notify();
    return tx.length;
  }
  async function removeDemo() {
    const ids = (await FDB.all("transactions")).filter((x) => x.demo).map((x) => x.id);
    await FDB.removeMany("transactions", ids);
    notify();
    return ids.length;
  }

  // ------------------------------------------------------------ dialog (not a browser alert)
  /** Modal confirmation. Resolves true only if the confirm button is pressed (Escape / Cancel = false). */
  function confirmDialog({ title, body, confirmText, danger = false, cancelText = "Cancel" }) {
    return new Promise((resolve) => {
      const d = document.createElement("dialog");
      const id = "dlg" + Math.random().toString(36).slice(2, 7);
      d.className = "modal";
      d.setAttribute("aria-labelledby", id + "t");
      d.innerHTML = `<form method="dialog">
        <h2 id="${id}t" class="modal-title">${icon(danger ? "warning" : "help", "fill")}${esc(title)}</h2>
        <div class="modal-body">${body}</div>
        <div class="modal-actions">
          <button class="btn" value="cancel">${esc(cancelText)}</button>
          <button class="btn ${danger ? "btn-danger" : "btn-primary"}" value="ok">${esc(confirmText)}</button>
        </div></form>`;
      document.body.appendChild(d);
      d.addEventListener("close", () => { resolve(d.returnValue === "ok"); d.remove(); });
      d.showModal();
      d.querySelector('button[value="cancel"]').focus();
    });
  }

  // ------------------------------------------------------------ shared page pieces
  /** "Demo data is loaded" banner with a Remove button (the page re-renders through subscribe()). */
  function demoBanner(state) {
    if (!state.demoCount) return "";
    return `<div class="alert info demo-banner">${icon("science")}<div><strong>Demo data is loaded:</strong> ${state.demoCount} made-up
      transactions for a Malaysian young adult. They are not your own numbers.${state.ownCount ? ` Your own ${state.ownCount} transactions are kept.` : ""}</div>
      <button class="btn" type="button" data-remove-demo>${icon("delete_sweep")}Remove demo data</button></div>`;
  }
  /** Wire every "Remove demo data" button inside `root`. */
  function bindDemoButtons(root = document) {
    root.querySelectorAll("[data-remove-demo]").forEach((b) => {
      if (b.dataset.bound) return;
      b.dataset.bound = "1";
      b.addEventListener("click", async () => {
        b.disabled = true;
        const n = await removeDemo();
        FA.toast(`Removed ${n} demo transactions`);
      });
    });
  }

  /** In-app alert banners for categories at 80% and 100% of their monthly budget (this month so far). */
  function alertsHtml(state, { link = true } = {}) {
    const alerts = T.budgetAlerts(state.totals.current.byCategory, state.budgets);
    const month = T.monthLabel(state.totals.current.month, true);
    return alerts.map((a) => {
      const used = `${money2(a.spent)} of your ${money(a.limit)} budget spent in ${esc(month)} (${pct(a.ratio)})`;
      const text = a.level === "limit"
        ? (a.over ? `<strong>${esc(a.category)} is over budget:</strong> ${used}.` : `<strong>${esc(a.category)} has reached its budget:</strong> ${used}.`)
        : `<strong>${esc(a.category)} is near its limit:</strong> ${used}.`;
      return FA.alertBox(a.level === "limit" ? "error" : "warning",
        `${text}${link ? ` <a href="/budgets">See budgets</a>` : ""}`, a.level === "limit" ? "error" : "warning");
    }).join("");
  }

  /** "This month so far": spent so far vs the model's predicted total for the month, plus the simple pace estimate. */
  function thisMonthHtml(state, f) {
    const cur = state.totals.current, day = T.dayOfMonth(state.today), days = T.daysInMonth(cur.month);
    const month = T.monthLabel(cur.month, true);
    const paced = T.pace(cur.spend, day, days);
    const share = f && f.prediction > 0 ? cur.spend / f.prediction : null;
    return `<section class="card month-card" aria-labelledby="tmTitle">
      <div class="card-title" id="tmTitle">${icon("calendar_month")}This month so far · ${esc(month)}
        <a class="link" href="/transactions">Transactions ${icon("arrow_forward", "sm")}</a></div>
      <div class="month-grid">
        <div><span class="muted">Spent so far</span><b class="kpi-value sm">${money2(cur.spend)}</b>
          <span class="caption">${cur.n_spend_tx} expense${cur.n_spend_tx === 1 ? "" : "s"} · day ${day} of ${days}</span></div>
        <div><span class="muted">Earned so far</span><b class="kpi-value sm">${money2(cur.income)}</b>
          <span class="caption">Income recorded this month</span></div>
        <div><span class="muted">Predicted total for ${esc(month)}</span><b class="kpi-value sm">${f ? money(f.prediction) : "–"}</b>
          <span class="caption">${f ? `From the machine learning model (likely ${money(f.low)} – ${money(f.high)})`
            : state.status.ready ? "Needs a connection to the Fynex server" : "Needs 6 complete months (transactions or starting history)"}</span></div>
        <div><span class="muted">Simple pace estimate</span><b class="kpi-value sm">${money(paced)}</b>
          <span class="caption">${money2(cur.spend)} ÷ ${day} day${day === 1 ? "" : "s"} × ${days} days. Simple arithmetic, not the machine learning model.</span></div>
      </div>
      ${share === null ? "" : `<div class="so-far" role="img" aria-label="${pct(share)} of the predicted total spent so far">
        <div class="so-far-bar"><i style="width:${Math.min(share, 1) * 100}%"></i><span class="so-far-day" style="left:${day / days * 100}%"></span></div>
        <div class="so-far-text"><span><strong>${pct(share)}</strong> of the predicted total spent so far</span>
          <span>${cur.spend <= f.prediction ? `${money(f.prediction - cur.spend)} left before you reach it` : `${money(cur.spend - f.prediction)} above it already`}</span></div>
        <span class="caption">The line on the bar marks how far through the month you are (${pct(day / days)}).</span></div>`}
    </section>`;
  }

  /** Card shown while there are fewer than 6 complete months: how many more are needed, and how to get a forecast now
   *  (starting history, or the Quick forecast). `startHref` is where "Enter my past months" goes. */
  function statusHtml(state, { startHref = "/forecast#start" } = {}) {
    const s = state.status;
    const first = state.totals.firstMonth;
    return `<section class="card" aria-labelledby="stTitle">
      <div class="card-title" id="stTitle">${icon("hourglass_top")}Forecast from your monthly totals</div>
      <div class="progress-label"><strong>${s.have} of ${T.MIN_MONTHS} complete months</strong>
        <span class="muted">${s.need} more month${s.need === 1 ? "" : "s"} needed</span></div>
      <div class="progress" role="progressbar" aria-label="Complete months" aria-valuemin="0" aria-valuemax="${T.MIN_MONTHS}" aria-valuenow="${s.have}">
        <i style="width:${s.have / T.MIN_MONTHS * 100}%"></i></div>
      ${s.have ? `<span class="caption">${esc(sourcesText(state))}.</span>` : ""}
      <p style="margin-top:12px">The model needs ${T.MIN_MONTHS} complete months. ${first ? `Your months start in
        ${esc(T.monthLabel(first, true))}, and` : "The"} the current month only counts once it is over.
        <strong>To get a forecast now</strong>, type in your spending and income for past months (your <em>starting history</em>), for example
        from your bank app. Or keep adding transactions: each month that ends adds one, so without more starting history the first
        forecast will be for <strong>${esc(T.monthLabel(s.firstForecast, true))}</strong>.</p>
      <div class="btn-row">
        <a class="btn btn-primary" href="${startHref}" data-start-history>${icon("history")}Enter my past months</a>
        <a class="btn" href="/transactions">${icon("add")}Add transactions</a>
        <a class="btn btn-ghost" href="/forecast?quick=1#input">${icon("edit_note")}Quick forecast (manual entry)</a>
      </div>
    </section>`;
  }

  /** Table of the complete months used by the forecast, newest first, with where each one came from: transactions,
   *  starting history, or no data (RM 0). A month that has both shows a note and a button to switch. */
  function sourcesHtml(state, { id = "srcTitle", editHref = "/settings#history" } = {}) {
    const rows = [...state.totals.complete].reverse();
    if (!rows.length) return "";
    const chip = (r) => r.source === "transactions" ? `<span class="src-chip" data-src="tx">${icon("receipt_long", "sm")}Transactions</span>`
      : r.source === "history" ? `<span class="src-chip" data-src="hist">${icon("history", "sm")}Starting history</span>`
        : `<span class="src-chip" data-src="empty">${icon("block", "sm")}No data: RM 0</span>`;
    const note = (r) => {
      if (!r.both) return "";
      const m = esc(r.month), name = esc(T.monthLabel(r.month, true));
      const text = r.source === "transactions"
        ? `${name} has ${r.count} transaction${r.count === 1 ? "" : "s"} and a starting-history total (${money2(r.history.spending)} spent,
           ${money2(r.history.income)} earned). The forecast uses the <strong>transactions</strong>. If you only started logging part-way
           through ${name}, keep the starting-history total instead.`
        : `You chose to keep your <strong>starting-history</strong> total for ${name}. Its ${r.count} transaction${r.count === 1 ? "" : "s"}
           (${money2(r.tx.spend)} spent, ${money2(r.tx.income)} earned) ${r.count === 1 ? "is" : "are"} kept but not used for the forecast.`;
      const btn = r.source === "transactions"
        ? `<button class="btn sm" type="button" data-use-history="${m}">${icon("history")}Keep starting history instead</button>`
        : `<button class="btn sm" type="button" data-use-tx="${m}">${icon("receipt_long")}Use transactions instead</button>`;
      return `<tr class="src-both"><td colspan="5"><div class="src-note">${icon("info", "sm")}<span>${text}</span>${btn}</div></td></tr>`;
    };
    return `<section class="card" aria-labelledby="${id}">
      <div class="card-title" id="${id}">${icon("table_rows")}Months used by the forecast
        ${editHref ? `<a class="link" href="${editHref}">Starting history ${icon("arrow_forward", "sm")}</a>` : ""}</div>
      <p class="card-sub">${rows.length} complete month${rows.length === 1 ? "" : "s"}: ${esc(sourcesText(state))}. A month with transactions uses
        them; a month without uses your starting history.</p>
      <div class="table-wrap"><table class="data src-table"><caption class="sr-only">Monthly totals and where they came from</caption>
        <thead><tr><th scope="col">Month</th><th class="num" scope="col">Spending</th><th class="num" scope="col">Income</th>
          <th class="num" scope="col">No. of expenses</th><th scope="col">Source</th></tr></thead>
        <tbody>${rows.map((r) => `<tr class="src-row"><th scope="row">${esc(r.label)}</th><td class="num" data-label="Spending">${money2(r.spend)}</td>
          <td class="num" data-label="Income">${money2(r.income)}</td>
          <td class="num" data-label="Expenses">${r.source === "history" ? `<span title="Not known for starting-history months">–</span>` : r.n_spend_tx}</td>
          <td class="src-cell">${chip(r)}</td></tr>${note(r)}`).join("")}</tbody></table></div>
      <span class="caption">No. of expenses = the number of spending transactions, which the model uses for the latest month. For a
        starting-history month it is not known (–); if the latest month is one, the bank data's typical number is used and the forecast says so.</span>
    </section>`;
  }
  /** Wire the "Keep starting history instead" / "Use transactions instead" buttons inside `root`. */
  function bindSources(root = document) {
    root.querySelectorAll("[data-use-history], [data-use-tx]").forEach((b) => {
      if (b.dataset.bound) return;
      b.dataset.bound = "1";
      b.addEventListener("click", () => { b.disabled = true; setHistoryChoice(b.dataset.useHistory || b.dataset.useTx, !!b.dataset.useHistory); });
    });
  }

  /** Warnings about complete months with no transactions and no starting history (they count as RM 0 for the model). */
  function emptyMonthWarnings(state) {
    const empty = state.totals.complete.filter((r) => r.empty).map((r) => r.label);
    if (!empty.length) return [];
    return [`No transactions and no starting history were recorded for ${empty.join(", ")}, so ${empty.length === 1 ? "that month counts" : "those months count"}
      as RM 0 spending and RM 0 income, the same way the training data fills months without transactions. If you did spend money then, add those
      transactions or enter the month's totals in your starting history.`];
  }

  return { T, money2, today, catIcon, load, forecast, GOAL_STATUS, goalResult, goalStatusHtml, saveGoal, deleteGoal, typedBudget, setTypedBudget, withHealth, healthBudgetText, healthCard, notify, subscribe, loadDemo, removeDemo, confirmDialog, demoBanner,
    bindDemoButtons, alertsHtml, thisMonthHtml, statusHtml, emptyMonthWarnings, sourcesText, sourcesHtml, bindSources, setHistoryChoice };
})();
