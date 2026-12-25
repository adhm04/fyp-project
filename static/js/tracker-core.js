/* Fynex expense tracker - pure logic: no page, no storage, no server.
   Used by the browser (window.Tracker) and by tests/test_tracker.js (Node), so the same code is tested.

   Dates are "YYYY-MM-DD" strings and months are "YYYY-MM" strings, both in the user's local time.
   Amounts are added up in whole sen (cents) so that totals have no floating-point error. */
(function (root, factory) {
  const T = factory();
  if (typeof module === "object" && module.exports) module.exports = T; else root.Tracker = T;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const EXPENSE_CATEGORIES = ["Food", "Transport", "Bills", "Shopping", "Entertainment", "Others"];
  const INCOME_CATEGORIES = ["Salary", "Allowance", "Other income"];
  const NOTE_MAX = 60;            // characters
  const MAX_AMOUNT = 1000000;     // RM, guards against typing errors such as an extra 0s
  const MIN_MONTHS = 6;           // complete months needed for a forecast (same as spending_core.MIN_MONTHS)
  const NEAR_LIMIT = 0.8;         // budget: 80% or more of the limit = "Near limit"
  const SUGGEST_MONTHS = 3;       // budget suggestion: category shares over the last 3 complete months
  const ROUND_TO = 10;            // budget suggestion: rounded to RM 10
  const DEMO_SEED = 2026;         // fixed seed: the demo data is the same every time for the same date
  const DEMO_COMPLETE_MONTHS = 7; // demo data: 7 complete months + the current month up to today
  const HISTORY_MONTHS = 12;      // starting history: totals for up to 12 past (complete) months
  const GOAL_NAME_MAX = 40;       // savings goal: characters in its name
  const GOAL_MAX_MONTHS = 36;     // savings goal: target month at most 36 months after the forecast month

  const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  // ------------------------------------------------------------ dates and months
  const pad = (n) => String(n).padStart(2, "0");
  const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const monthOf = (date) => String(date).slice(0, 7);
  const parts = (month) => month.split("-").map(Number);
  function addMonths(month, n) {
    const [y, m] = parts(month);
    const t = y * 12 + (m - 1) + n;
    return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
  }
  function daysInMonth(month) { const [y, m] = parts(month); return new Date(y, m, 0).getDate(); }
  function monthLabel(month, long = false) { const [y, m] = parts(month); return `${(long ? LONG : SHORT)[m - 1]} ${y}`; }
  function monthsBetween(first, last) {            // inclusive, oldest first
    const out = [];
    for (let m = first; m <= last; m = addMonths(m, 1)) out.push(m);
    return out;
  }
  function isValidDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
    const [y, m, d] = String(s).split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return y >= 1900 && dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  const cents = (v) => Math.round(Number(v) * 100);
  const fromCents = (c) => c / 100;

  // ------------------------------------------------------------ validation
  /** Amount in RM: above 0 (or 0 and above with allowZero, for the balance), at most 2 decimal places,
   *  at most RM 1,000,000. Commas are allowed as thousands separators. Returns { value } or { error }. */
  function parseAmount(input, { allowZero = false } = {}) {
    const raw = typeof input === "number" ? String(input) : String(input ?? "").trim();
    if (raw.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) return { error: "Enter the amount as a number, for example 1,250.50." };
    const s = raw.replace(/,/g, "");
    if (s === "") return { error: "Enter an amount." };
    if (/^-/.test(s)) return { error: allowZero ? "The amount cannot be negative." : "The amount must be more than RM 0." };
    if (!/^\d+(\.\d+)?$/.test(s) && !/^\.\d+$/.test(s)) return { error: "Enter the amount as a number, for example 12.50." };
    if (!/^\d*(\.\d{1,2})?$/.test(s)) return { error: "Use at most 2 decimal places (sen), for example 12.50." };
    const n = Number(s);
    if (!allowZero && !(n > 0)) return { error: "The amount must be more than RM 0." };
    if (n > MAX_AMOUNT) return { error: "The amount must be RM 1,000,000 or less." };
    return { value: n };
  }

  /** Check one transaction. Returns { value } (cleaned) or { errors: { field: message } }. */
  function validateTransaction(t, today) {
    const errors = {};
    const type = t.type;
    if (type !== "expense" && type !== "income") errors.type = "Choose Expense or Income.";
    const a = parseAmount(t.amount);
    if (a.error) errors.amount = a.error;
    if (!errors.type) {
      const cats = type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
      if (!cats.includes(t.category)) errors.category = `Choose a category for this ${type}.`;
    }
    const date = String(t.date ?? "");
    if (!isValidDate(date)) errors.date = "Enter a valid date.";
    else if (date > today) errors.date = "The date cannot be in the future.";
    const note = String(t.note ?? "").trim();
    const length = [...note].length;
    if (length > NOTE_MAX) errors.note = `Keep the note to ${NOTE_MAX} characters or fewer (it has ${length}).`;
    if (Object.keys(errors).length) return { errors };
    return { value: { type, amount: a.value, category: t.category, date, note } };
  }

  // ------------------------------------------------------------ backup file (Settings > Export / Import)
  const BACKUP_FORMAT = 3;          // 3 = with the savings goal, 2 = with starting history; formats 1 and 2 are still read
  function makeBackup(transactions, budgets, balance, exported, history = {}, goal = null) {
    return { app: "Fynex", format: BACKUP_FORMAT, exported,
      transactions: transactions.map((t) => ({ id: t.id, type: t.type, amount: t.amount, category: t.category, date: t.date, note: t.note || "",
        ...(t.demo ? { demo: true } : {}), ...(Number.isFinite(t.added) ? { added: t.added } : {}) })),
      budgets: budgets || {}, balance: balance ?? null, history: history || {}, goal: goal || null };
  }
  /** Check a backup with the same rules as the form. Nothing is imported if anything is wrong.
   *  Returns { value: { transactions, budgets, balance, history, goal } } or { errors: [...] } (at most 6 messages). */
  function validateBackup(obj, today) {
    if (!obj || typeof obj !== "object" || obj.app !== "Fynex" || !Array.isArray(obj.transactions))
      return { errors: ["This is not a Fynex backup (a file made with Export my data)."] };
    if (![1, 2, BACKUP_FORMAT].includes(obj.format)) return { errors: [`This backup has format ${obj.format}; this version of Fynex reads formats 1 to ${BACKUP_FORMAT}.`] };
    const errors = [], transactions = [], seen = new Set();
    obj.transactions.forEach((t, i) => {
      const r = validateTransaction(t && typeof t === "object" ? t : {}, today);
      if (r.errors) { errors.push(`Transaction ${i + 1}: ${Object.values(r.errors).join(" ")}`); return; }
      let id = typeof t.id === "string" && t.id.trim() ? t.id : `imported-${i + 1}`;
      while (seen.has(id)) id += "-b";
      seen.add(id);
      transactions.push({ ...r.value, id, ...(t.demo === true ? { demo: true } : {}), ...(Number.isFinite(t.added) ? { added: t.added } : {}) });
    });
    const budgets = {};
    if (obj.budgets !== undefined && obj.budgets !== null) {
      if (typeof obj.budgets !== "object" || Array.isArray(obj.budgets)) errors.push("Budgets must be a list of category limits.");
      else Object.entries(obj.budgets).forEach(([c, v]) => {
        const a = parseAmount(v);
        if (!EXPENSE_CATEGORIES.includes(c)) errors.push(`Budget for "${c}": not an expense category.`);
        else if (a.error) errors.push(`Budget for ${c}: ${a.error}`);
        else budgets[c] = a.value;
      });
    }
    let balance = null;
    if (obj.balance !== undefined && obj.balance !== null) {
      const a = parseAmount(obj.balance, { allowZero: true });
      if (a.error) errors.push(`Balance: ${a.error}`); else balance = a.value;
    }
    let history = {};
    if (obj.history !== undefined && obj.history !== null) {
      const h = checkHistoryObject(obj.history, today);
      if (h.errors) errors.push(...h.errors); else history = h.value;
    }
    let goal = null;
    if (obj.goal !== undefined && obj.goal !== null) {       // checked on its own: the forecast month is not known here
      const g = obj.goal && typeof obj.goal === "object" && !Array.isArray(obj.goal) ? validateGoal(obj.goal, null) : { errors: { goal: "not a goal." } };
      if (g.errors) errors.push(`Savings goal: ${Object.values(g.errors).join(" ")}`); else goal = g.value;
    }
    if (errors.length) return { errors: errors.length > 6 ? [...errors.slice(0, 5), `…and ${errors.length - 5} more problems.`] : errors };
    return { value: { transactions, budgets, balance, history, goal } };
  }

  // ------------------------------------------------------------ starting history (cold start)
  /* Stored on the device as { "YYYY-MM": { spending, income, useHistory? } }: monthly totals the user typed in for past
     months, so a forecast is possible before 6 months of transactions have been logged. useHistory = true means
     "this month also has transactions, but keep my starting-history total" (the user's choice). */
  const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m)) && Number(String(m).slice(0, 4)) >= 1900;

  /** Months shown in the starting-history form, oldest first: the 12 months before the current month, plus any
   *  older months already saved (so nothing saved is ever hidden). */
  function historyMonths(today, history = {}) {
    const last = addMonths(monthOf(today), -1);
    let first = addMonths(monthOf(today), -HISTORY_MONTHS);
    Object.keys(history || {}).forEach((m) => { if (isMonth(m) && m < first) first = m; });
    return monthsBetween(first, last);
  }

  /** Check a starting history read from a backup file. Returns { value } or { errors: [...] }. */
  function checkHistoryObject(obj, today) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { errors: ["Starting history must be a list of months."] };
    const current = monthOf(today), errors = [], value = {};
    Object.entries(obj).forEach(([m, e]) => {
      const name = isMonth(m) ? monthLabel(m) : `"${m}"`;
      if (!isMonth(m)) { errors.push(`Starting history ${name}: not a month (use YYYY-MM).`); return; }
      if (m >= current) { errors.push(`Starting history ${name}: only months that are over can be used.`); return; }
      if (!e || typeof e !== "object") { errors.push(`Starting history ${name}: enter spending and income.`); return; }
      const sp = parseAmount(e.spending, { allowZero: true }), inc = parseAmount(e.income, { allowZero: true });
      if (sp.error) { errors.push(`Starting history ${name}, spending: ${sp.error}`); return; }
      if (inc.error) { errors.push(`Starting history ${name}, income: ${inc.error}`); return; }
      value[m] = { spending: sp.value, income: inc.value, ...(e.useHistory === true ? { useHistory: true } : {}) };
    });
    return errors.length ? { errors } : { value };
  }

  /** Check the starting-history form.
   *   inputs   [{ month: "YYYY-MM", spending: text, income: text }] as typed (one per form row)
   *   previous the starting history saved now (keeps each month's "keep starting history" choice)
   *   transactions the transactions on this device (for the "no empty months" rule)
   * Rules: a month counts as entered when spending or income is typed; then both are needed (0 is allowed), each 0 or
   * more, at most 2 decimals, at most RM 1,000,000. Every month from the earliest entered month to the last
   * complete month must have starting history or transactions, so no month silently counts as RM 0.
   * Returns { value: history, entered: n } or { errors: { month: { spending?, income?, row? } }, count }. */
  function validateHistory(inputs, today, previous = {}, transactions = []) {
    const current = monthOf(today), last = addMonths(current, -1);
    const errors = {}, value = {};
    const err = (m, k, msg) => { (errors[m] = errors[m] || {})[k] = msg; };
    const inForm = new Set();
    for (const r of inputs) {
      const m = r.month;
      inForm.add(m);
      const sTxt = String(r.spending ?? "").trim(), iTxt = String(r.income ?? "").trim();
      if (sTxt === "" && iTxt === "") continue;
      if (!isMonth(m) || m >= current) { err(m, "row", "Only months that are over can be entered."); continue; }
      const sp = sTxt === "" ? { error: "Enter spending too (0 is allowed), or leave both empty." } : parseAmount(sTxt, { allowZero: true });
      const inc = iTxt === "" ? { error: "Enter income too (0 is allowed), or leave both empty." } : parseAmount(iTxt, { allowZero: true });
      if (sp.error) err(m, "spending", sp.error);
      if (inc.error) err(m, "income", inc.error);
      if (sp.error || inc.error) continue;
      value[m] = { spending: sp.value, income: inc.value, ...(previous[m] && previous[m].useHistory === true ? { useHistory: true } : {}) };
    }
    // months saved before but not in the form (not possible with historyMonths(), kept to be safe)
    Object.entries(previous || {}).forEach(([m, e]) => { if (!inForm.has(m) && isMonth(m) && m < current) value[m] = e; });
    const entered = Object.keys(value).sort();
    if (entered.length) {
      const txMonths = new Set(transactions.filter((t) => t.date <= today).map((t) => monthOf(t.date)));
      for (const m of monthsBetween(entered[0], last)) {
        if (value[m] || txMonths.has(m) || (errors[m] && (errors[m].spending || errors[m].income))) continue;
        err(m, "row", `Enter this month too (0 is allowed). Every month from ${monthLabel(entered[0])} to ${monthLabel(last)} needs totals, here or from transactions.`);
      }
    }
    const count = Object.keys(errors).length;
    return count ? { errors, count } : { value, entered: entered.length };
  }

  // ------------------------------------------------------------ monthly totals (the forecast's input)
  /** Monthly totals from the transactions and the starting history.
   *   From transactions: spend = sum of expenses, income = sum of income, n_spend_tx = number of expenses.
   *   Merge rule for each complete month:
   *     - it has logged transactions          -> source "transactions" (their sums)
   *       ...unless it also has a starting-history total and the user chose to keep that (useHistory)
   *     - otherwise it has a starting history -> source "history" (the typed totals; n_spend_tx = null, so the
   *                                              forecast uses the existing default for the number of transactions)
   *     - otherwise                           -> source "empty": RM 0, 0 transactions, like the gap filling in
   *                                              01_prepare_monthly_spending.py
   *   complete = every month from the first month with transactions or starting history up to LAST month (the last
   *              complete month). The current, unfinished month is never in this list and never uses starting history.
   *   current  = this month so far, from transactions only (not a forecast input).
   *   Transactions dated after `today`, and starting history for this month or later, are ignored. */
  function monthlyTotals(transactions, today, history = {}) {
    const current = monthOf(today);
    const by = new Map();
    let firstTx = null, ignoredFuture = 0;
    for (const t of transactions) {
      if (t.date > today) { ignoredFuture++; continue; }
      const m = monthOf(t.date);
      if (!by.has(m)) by.set(m, { spend: 0, income: 0, n_spend_tx: 0, count: 0, cats: {} });
      const s = by.get(m), c = cents(t.amount);
      if (t.type === "expense") { s.spend += c; s.n_spend_tx += 1; s.cats[t.category] = (s.cats[t.category] || 0) + c; }
      else s.income += c;
      s.count += 1;
      if (firstTx === null || m < firstTx) firstTx = m;
    }
    const hist = {};
    Object.entries(history || {}).forEach(([m, e]) => {
      if (isMonth(m) && m < current && e && Number.isFinite(Number(e.spending)) && Number.isFinite(Number(e.income))
        && Number(e.spending) >= 0 && Number(e.income) >= 0) hist[m] = { spending: Number(e.spending), income: Number(e.income), useHistory: e.useHistory === true };
    });
    const firstHistory = Object.keys(hist).sort()[0] || null;
    const first = [firstTx, firstHistory].filter(Boolean).sort()[0] || null;
    const row = (m) => {
      const s = by.get(m) || { spend: 0, income: 0, n_spend_tx: 0, count: 0, cats: {} };
      const h = m < current ? hist[m] || null : null;
      const hasTx = s.count > 0;
      const source = h && (!hasTx || h.useHistory) ? "history" : hasTx ? "transactions" : "empty";
      const cats = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c, fromCents(s.cats[c] || 0)]));
      const fromHistory = source === "history";
      return { month: m, label: monthLabel(m), source,
        spend: fromHistory ? h.spending : fromCents(s.spend),
        income: fromHistory ? h.income : fromCents(s.income),
        n_spend_tx: fromHistory ? null : s.n_spend_tx,
        count: s.count,                                         // transactions logged in this month
        empty: source === "empty",
        byCategory: fromHistory ? null : cats,                  // no category split for typed-in totals
        tx: hasTx ? { spend: fromCents(s.spend), income: fromCents(s.income), n_spend_tx: s.n_spend_tx } : null,
        history: h ? { spending: h.spending, income: h.income } : null,
        both: hasTx && !!h };
    };
    const lastComplete = addMonths(current, -1);
    const complete = first !== null && first <= lastComplete ? monthsBetween(first, lastComplete).map(row) : [];
    return { today, current: row(current), complete, firstMonth: first, firstTxMonth: firstTx, firstHistoryMonth: firstHistory,
      lastComplete, ignoredFuture };
  }

  /** How many complete months came from transactions, from starting history, or were empty. */
  function sourceCounts(totals) {
    const n = { transactions: 0, history: 0, empty: 0 };
    totals.complete.forEach((r) => { n[r.source] += 1; });
    return n;
  }

  // ------------------------------------------------------------ Insights (view only, from the transactions)
  /** The months the Insights month selector offers, newest first: this month (always, even with no expenses yet) and every
   *  earlier month with expenses recorded as transactions. Starting-history months are totals only (no categories). */
  function insightsMonths(totals) {
    const past = totals.complete.filter((r) => r.byCategory && r.tx && r.tx.spend > 0).reverse();
    return [totals.current, ...past];
  }

  /** What Insights sends to POST /api/categories for one month: the expense total per category of that month and of the
   *  month before (from transactions; null when the month before has no transactions or only starting history), its
   *  income, and the two month labels.
   *  Returns null when the month has no expenses (Insights then shows "No expenses this month yet"). */
  function insightsRequest(totals, month) {
    const all = [...totals.complete, totals.current];
    const row = all.find((r) => r.month === month);
    if (!row || !row.byCategory || !row.tx || !(row.tx.spend > 0)) return null;
    const prevKey = addMonths(month, -1);
    const prev = all.find((r) => r.month === prevKey && r.byCategory && r.count > 0) || null;
    const latest = month === totals.current.month ? `${row.label} so far` : row.label;
    return {
      rows: EXPENSE_CATEGORIES.map((c) => ({ category: c, latest: row.byCategory[c], previous: prev ? prev.byCategory[c] : null })),
      income: row.tx.income > 0 ? row.tx.income : null,
      latest, previous: prev ? prev.label : "",
    };
  }

  /** How close the tracker is to a forecast: complete months so far, months still needed, and the first month
   *  that can be forecast (each month that ends adds one complete month). */
  function forecastStatus(totals) {
    const have = totals.complete.length, need = Math.max(0, MIN_MONTHS - have);
    return { have, need, ready: need === 0, firstForecast: addMonths(monthOf(totals.today), need) };
  }

  /** Balance at the end of the last complete month, from the current balance set in Settings:
   *  current balance - money in this month so far + money out this month so far (0 if that is below 0). */
  function endBalance(currentBalance, current) {
    const raw = fromCents(cents(currentBalance) - cents(current.income) + cents(current.spend));
    return { value: Math.max(raw, 0), raw, clipped: raw < 0 };
  }

  /** Rows for POST /api/forecast (the same shape as the manual Quick forecast form): one per complete month,
   *  the balance on the last row only. The number of spending transactions is the real count only for months built
   *  from transactions (0 for an empty month); for a starting-history month it is left out (null), so the server uses
   *  its existing default and says so. null if under 6 months. */
  function forecastRows(totals, balance = null) {
    if (totals.complete.length < MIN_MONTHS) return null;
    const n = totals.complete.length;
    return totals.complete.map((r, i) => ({ month: r.label, spending: r.spend, income: r.income,
      transactions: r.source === "history" ? null : r.n_spend_tx,
      balance: i === n - 1 && balance !== null ? balance : null }));
  }

  // ------------------------------------------------------------ savings goal
  /* Same rules and wording as spending_core.validate_goal / goal_projection (check_features.py compares them).
     The goal is stored on the device only (IndexedDB settings key "goal") and is never sent to the server. */
  const monthIndex = (month) => {
    const m = /^(\d{4})-(\d{2})$/.exec(String(month ?? ""));
    return m && +m[2] >= 1 && +m[2] <= 12 ? +m[1] * 12 + +m[2] - 1 : null;
  };
  const monthText = (i) => `${LONG[i % 12]} ${Math.floor(i / 12)}`;
  const monthFromIndex = (i) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
  /** "December 2026" (the forecast's month_label) -> "2026-12"; null if it is not one. */
  function monthFromLabel(label) {
    const m = /^([A-Za-z]+) (\d{4})$/.exec(String(label ?? "").trim());
    const i = m ? LONG.indexOf(m[1]) : -1;
    return i < 0 ? null : `${m[2]}-${pad(i + 1)}`;
  }
  /** Months the goal form offers: the 36 months after the forecast month. */
  const goalMonths = (forecastMonth) => Array.from({ length: GOAL_MAX_MONTHS }, (_, k) => addMonths(forecastMonth, k + 1));

  /** Check a savings goal: { name, target, saved, month } as typed. forecastMonth = the month being forecast ("YYYY-MM"),
   *  or null to check the goal on its own (a backup file). Returns { value } or { errors: { field: message } }. */
  function validateGoal(goal, forecastMonth) {
    const errors = {};
    const name = String(goal.name ?? "").trim(), len = [...name].length;
    if (!name) errors.name = "Enter a name for your goal.";
    else if (len > GOAL_NAME_MAX) errors.name = `Keep the goal name to ${GOAL_NAME_MAX} characters or fewer (it has ${len}).`;

    let target = null, saved = 0;
    if (goal.target === null || goal.target === undefined || String(goal.target).trim() === "") errors.target = "Enter a target amount.";
    else { const a = parseAmount(goal.target); if (a.error) errors.target = a.error; else target = a.value; }
    if (!(goal.saved === null || goal.saved === undefined || String(goal.saved).trim() === "")) {
      const a = parseAmount(goal.saved, { allowZero: true });
      if (a.error) errors.saved = a.error; else saved = a.value;
    }
    if (!errors.target && !errors.saved && saved > target) errors.saved = "The amount already saved cannot be more than the target.";

    const month = String(goal.month ?? "").trim(), idx = monthIndex(month);
    if (!month) errors.month = "Choose a target month.";
    else if (idx === null) errors.month = "Choose a target month in the form YYYY-MM.";
    else if (forecastMonth !== null && forecastMonth !== undefined) {
      const f = monthIndex(forecastMonth);
      if (idx <= f) errors.month = `The target month must be after the forecast month (${monthText(f)}).`;
      else if (idx - f > GOAL_MAX_MONTHS) errors.month = `The target month can be at most ${GOAL_MAX_MONTHS} months after the forecast month (${monthText(f + GOAL_MAX_MONTHS)} at the latest).`;
    }
    if (Object.keys(errors).length) return { errors };
    return { value: { name, target, saved, month } };
  }

  /** Months of saving counted: the forecast month up to (not including) the target month. Dec 2026 -> Jun 2027 = 6. */
  const goalMonthsLeft = (forecastMonth, targetMonth) => monthIndex(targetMonth) - monthIndex(forecastMonth);

  /** Projection of the goal from the forecast. The model predicts ONE month ahead; every later month is assumed to
   *  save the same as the forecast month (the model is not run again). See spending_core.goal_projection. */
  function goalProjection(income, prediction, low, high, target, saved, monthsLeft) {
    const TOL = 1e-6;
    const remaining = target - saved;
    const monthly = { expected: income - prediction, pessimistic: income - high, optimistic: income - low };
    const projected = {}, reaches = {}, path = {};
    for (const k of Object.keys(monthly)) {
      projected[k] = Math.max(saved + monthly[k] * monthsLeft, saved);
      reaches[k] = projected[k] >= target - TOL;
      path[k] = Array.from({ length: monthsLeft + 1 }, (_, i) => Math.max(saved + monthly[k] * i, saved));
    }
    const status = reaches.expected ? "On track" : reaches.optimistic ? "At risk" : "Off track";
    const e = monthly.expected;
    const monthsNeeded = remaining <= 0 ? 0 : e > 0 ? Math.ceil(remaining / e - 1e-9) : null;
    const required = remaining / monthsLeft;
    return { monthly, projected, reaches, status, required, remaining, months_left: monthsLeft,
      cannot_reach: e <= 0 && remaining > 0, months_needed: monthsNeeded, gap: Math.max(required - e, 0), path };
  }

  // ------------------------------------------------------------ budgets and pace
  /** Simple pace estimate (arithmetic, NOT the machine learning model):
   *  spent so far / days elapsed x days in the month. `day` counts today as elapsed (day 1 = the 1st). */
  function pace(spent, day, days) {
    if (!(day >= 1) || !(days >= day)) throw new Error("day must be between 1 and the number of days in the month");
    return spent / day * days;
  }
  const dayOfMonth = (today) => Number(String(today).slice(8, 10));

  /** Budget state from the unrounded share used: below 80% On track, 80%-100% Near limit, above 100% Over budget. */
  function budgetState(spent, limit) {
    if (!(limit > 0)) return null;
    const ratio = spent / limit;
    const state = ratio > 1 ? "Over budget" : ratio >= NEAR_LIMIT ? "Near limit" : "On track";
    const tone = ratio > 1 ? "bad" : ratio >= NEAR_LIMIT ? "warn" : "good";
    return { ratio, state, tone };
  }

  /** Alerts for categories that have reached 80% ("near") or 100% ("limit") of their budget, highest share first. */
  function budgetAlerts(byCategory, budgets) {
    const out = [];
    for (const c of EXPENSE_CATEGORIES) {
      const limit = budgets && budgets[c], spent = byCategory[c] || 0;
      if (!(limit > 0)) continue;
      const ratio = spent / limit;
      if (ratio >= 1) out.push({ category: c, level: "limit", over: spent > limit, ratio, spent, limit });
      else if (ratio >= NEAR_LIMIT) out.push({ category: c, level: "near", over: false, ratio, spent, limit });
    }
    return out.sort((a, b) => b.ratio - a.ratio);
  }

  /** Budget used by the Financial Health Score's "Budget fit" part, in this order:
   *   1. the category budgets from the Budgets page added up (if at least one is set),
   *   2. otherwise the amount typed in the Budget check (`typed`; 0 is allowed),
   *   3. otherwise none: the score leaves Budget fit out and rescales the other parts (done by the server).
   *  Returns { amount, source: "categories" | "check" | null, count } (count = categories with a budget). */
  function healthBudget(budgets, typed) {
    const set = EXPENSE_CATEGORIES.filter((c) => budgets && budgets[c] > 0);
    if (set.length) return { amount: fromCents(set.reduce((a, c) => a + cents(budgets[c]), 0)), source: "categories", count: set.length };
    if (typeof typed === "number" && Number.isFinite(typed) && typed >= 0) return { amount: typed, source: "check", count: 0 };
    return { amount: null, source: null, count: 0 };
  }

  /** Months whose category split is used by "Suggest budgets": the last 3 complete months built from transactions
   *  that have spending (starting-history months have no categories). If there are none yet: this month so far,
   *  if it has spending. Otherwise none. */
  function suggestionMonths(totals) {
    const rows = totals.complete.filter((r) => r.source === "transactions" && r.spend > 0).slice(-SUGGEST_MONTHS);
    if (rows.length) return rows;
    return totals.current.spend > 0 ? [totals.current] : [];
  }

  /** "Suggest budgets from my forecast".
   *   total    = the model's predicted spending for this month, rounded to the nearest RM 10
   *   split    = each category's share of spending over the given months (the last 3 complete months)
   *   rounding = every category gets a multiple of RM 10; the leftover RM 10 steps go to the categories with the
   *              largest remainders (ties: category order), so the categories add up exactly to the total.
   *   Returns null if there is no prediction or no spending in those months. */
  function suggestBudgets(prediction, months) {
    const sums = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c, months.reduce((a, r) => a + cents(r.byCategory[c] || 0), 0)]));
    const all = Object.values(sums).reduce((a, b) => a + b, 0);
    if (!(prediction > 0) || all === 0) return null;
    const units = Math.round(prediction / ROUND_TO);
    const rows = EXPENSE_CATEGORIES.map((c, i) => {
      const exact = units * sums[c] / all;
      const whole = Math.floor(exact + 1e-9);
      return { category: c, order: i, share: sums[c] / all, exact, whole, spent: fromCents(sums[c]) };
    });
    let left = units - rows.reduce((a, r) => a + r.whole, 0);
    [...rows].sort((a, b) => (b.exact - b.whole) - (a.exact - a.whole) || a.order - b.order)
      .forEach((r) => { if (left > 0) { r.whole += 1; left -= 1; } });
    return {
      prediction, total: units * ROUND_TO, months: months.map((m) => m.label),
      rows: rows.map((r) => ({ category: r.category, share: r.share, spent: r.spent, amount: r.whole * ROUND_TO })),
    };
  }

  // ------------------------------------------------------------ demo data
  /** Small fast random number generator with a seed (mulberry32): the same seed gives the same numbers. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** One well-mixed seed per month from the fixed seed (murmur3 finaliser), so neighbouring months are not alike. */
  function monthSeed(seed, k) {
    let h = (Math.imul(seed, 31) + k + 1) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  /** Made-up transactions for a Malaysian young adult in their first job (room rent in the Klang Valley, LRT pass,
   *  PTPTN repayment, money for parents): the last 7 complete months and this month up to `today`.
   *  Each month uses its own fixed seed, so the data is the same every time for the same `today`. */
  function demoTransactions(today, seed = DEMO_SEED) {
    const current = monthOf(today);
    const out = [];
    for (let k = DEMO_COMPLETE_MONTHS; k >= 0; k--) {
      const month = addMonths(current, -k);
      const [y, mo] = parts(month);
      const rnd = mulberry32(monthSeed(seed, k));
      const days = daysInMonth(month);
      const chance = (p) => rnd() < p;
      const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
      const amt = (a, b, step) => Math.round(Math.round((a + rnd() * (b - a)) / step) * step * 100) / 100;
      const pick = (list) => list[Math.floor(rnd() * list.length)];
      const list = [];
      const add = (day, type, category, amount, note) => list.push({ type, category, amount, date: `${month}-${pad(day)}`, note });

      // income
      add(25, "income", "Salary", 3200, "Monthly salary");
      if (chance(0.4)) add(int(6, 20), "income", "Other income", amt(120, 380, 10), "Freelance design job");
      // bills
      add(1, "expense", "Bills", 600, "Room rent");
      add(5, "expense", "Bills", 58, "Phone bill (postpaid)");
      add(10, "expense", "Bills", amt(42, 88, 0.1), "Electricity and water (my share)");
      add(12, "expense", "Bills", 45, "Home Wi-Fi (my share)");
      add(15, "expense", "Bills", 150, "PTPTN repayment");
      // transport
      add(1, "expense", "Transport", 50, "My50 LRT/MRT pass");
      for (let i = int(3, 6); i > 0; i--) add(int(1, days), "expense", "Transport", amt(11, 32, 0.1), "Grab ride");
      add(int(5, 20), "expense", "Transport", 50, "Touch 'n Go reload");
      // food, day by day
      for (let d = 1; d <= days; d++) {
        const wd = new Date(y, mo - 1, d).getDay(), weekend = wd === 0 || wd === 6;
        if (!weekend && chance(0.7)) add(d, "expense", "Food", amt(8.5, 16, 0.5),
          pick(["Nasi lemak and teh tarik", "Economy rice", "Chicken rice", "Mee goreng mamak", "Roti canai set"]));
        if (chance(0.45)) add(d, "expense", "Food", amt(9, 22, 0.5), pick(["Mamak dinner", "Tom yam dinner", "Hawker stall dinner", "Kopitiam dinner"]));
        if (wd === 6) add(d, "expense", "Food", amt(45, 95, 0.1), "Weekly groceries");
        if (chance(0.08)) add(d, "expense", "Food", amt(9, 14, 0.5), "Bubble tea");
        if (wd === 3 && chance(0.5)) add(d, "expense", "Entertainment", int(8, 12), "Futsal court");
      }
      // shopping
      for (let i = int(2, 4); i > 0; i--) add(int(1, days), "expense", "Shopping", amt(25, 160, 0.1),
        pick(["Online shopping order", "Toiletries", "Household items", "Phone accessories"]));
      if (chance(0.3)) add(int(1, days), "expense", "Shopping", int(60, 150), "New clothes");
      // entertainment
      add(3, "expense", "Entertainment", 15.9, "Music streaming");
      add(18, "expense", "Entertainment", 55, "Video streaming");
      if (chance(0.5)) add(int(1, days), "expense", "Entertainment", int(16, 24), "Cinema ticket");
      // others
      add(26, "expense", "Others", 300, "Money for parents");
      if (chance(0.7)) add(int(1, days), "expense", "Others", int(15, 30), "Haircut");
      if (chance(0.25)) add(int(1, days), "expense", "Others", 5 * int(4, 12), "Gift or donation");
      // a one-off: going home for a family wedding
      if (k === 4) {
        add(int(10, 20), "expense", "Transport", 180, "Bus tickets: balik kampung");
        add(int(10, 20), "expense", "Others", 150, "Wedding gift (kenduri)");
      }
      list.sort((a, b) => a.date.localeCompare(b.date));
      list.forEach((t, i) => out.push({ id: `demo-${month}-${pad(i)}`, ...t, demo: true }));
    }
    return out.filter((t) => t.date <= today);
  }

  return {
    EXPENSE_CATEGORIES, INCOME_CATEGORIES, NOTE_MAX, MAX_AMOUNT, MIN_MONTHS, NEAR_LIMIT, SUGGEST_MONTHS, ROUND_TO,
    DEMO_SEED, DEMO_COMPLETE_MONTHS, HISTORY_MONTHS,
    isoDate, monthOf, addMonths, daysInMonth, monthLabel, monthsBetween, isValidDate, dayOfMonth, isMonth,
    parseAmount, validateTransaction, BACKUP_FORMAT, makeBackup, validateBackup,
    historyMonths, checkHistoryObject, validateHistory, monthlyTotals, sourceCounts, insightsMonths, insightsRequest, forecastStatus, endBalance, forecastRows,
    GOAL_NAME_MAX, GOAL_MAX_MONTHS, monthFromLabel, monthFromIndex, goalMonths, validateGoal, goalMonthsLeft, goalProjection,
    pace, budgetState, budgetAlerts, healthBudget, suggestionMonths, suggestBudgets, mulberry32, monthSeed, demoTransactions,
  };
});
