/* Tests for the expense tracker's logic (static/js/tracker-core.js), the same file the browser uses.
   Run:  node tests/test_tracker.js        (check_features.py runs it too)

   It also writes tests/tracker_demo_fixture.json: the demo transactions for a fixed date and the monthly totals the
   browser builds from them. check_features.py then checks those totals with pandas and checks that the forecast from
   them equals the forecast from typing the same monthly totals into the Quick forecast. */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");
const T = require("../static/js/tracker-core.js");

const REF_TODAY = "2026-12-24";             // fixed date, so the fixture is the same on every run
let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`OK  ${name}`); }
  catch (e) { console.log(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
}
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const tx = (date, type, amount, category = type === "expense" ? "Food" : "Salary", note = "") => ({ id: `${date}-${type}-${amount}-${category}`, date, type, amount, category, note });

// ---------------------------------------------------------------- monthly totals
check("totals: spending = sum of expenses, income = sum of income, transactions = count of expenses (sen-exact)", () => {
  const t = T.monthlyTotals([tx("2026-03-02", "expense", 0.1), tx("2026-03-03", "expense", 0.2), tx("2026-03-04", "expense", 10.05, "Bills"),
    tx("2026-03-25", "income", 2500), tx("2026-03-28", "income", 100.5, "Other income")], "2026-04-10");
  const mar = t.complete[0];
  assert.equal(mar.month, "2026-03");
  assert.equal(mar.spend, 10.35);                 // 0.1 + 0.2 + 10.05 exactly, no floating-point drift
  assert.equal(mar.income, 2600.5);
  assert.equal(mar.n_spend_tx, 3);                // the two income transactions are not counted
  assert.equal(mar.byCategory.Food, 0.3);
  assert.equal(mar.byCategory.Bills, 10.05);
});

check("totals: a month with no transactions between the first and last complete month counts as 0 (gap filled)", () => {
  const t = T.monthlyTotals([tx("2026-01-15", "expense", 100), tx("2026-01-25", "income", 900), tx("2026-03-09", "expense", 50)], "2026-05-02");
  assert.deepEqual(t.complete.map((r) => r.label), ["Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026"]);
  const feb = t.complete[1], apr = t.complete[3];
  assert.equal(feb.spend, 0); assert.equal(feb.income, 0); assert.equal(feb.n_spend_tx, 0); assert.equal(feb.empty, true);
  assert.equal(apr.empty, true);                  // after the last transaction, up to the last complete month
  assert.equal(t.complete[2].spend, 50);
});

check("totals: the current, unfinished month is not an input (only 'this month so far')", () => {
  const t = T.monthlyTotals([tx("2026-11-30", "expense", 40), tx("2026-12-01", "expense", 70), tx("2026-12-24", "income", 3000)], "2026-12-24");
  assert.deepEqual(t.complete.map((r) => r.month), ["2026-11"]);
  assert.equal(t.lastComplete, "2026-11");
  assert.equal(t.current.month, "2026-12");
  assert.equal(t.current.spend, 70); assert.equal(t.current.income, 3000);
  const onlyThisMonth = T.monthlyTotals([tx("2026-12-01", "expense", 70)], "2026-12-24");
  assert.equal(onlyThisMonth.complete.length, 0);
});

check("totals: transactions dated after today are ignored", () => {
  const t = T.monthlyTotals([tx("2026-12-24", "expense", 10), tx("2026-12-25", "expense", 99), tx("2027-01-03", "expense", 5)], "2026-12-24");
  assert.equal(t.current.spend, 10); assert.equal(t.ignoredFuture, 2);
});

// ---------------------------------------------------------------- the 6-month minimum and the forecast rows
const months = (n, endMonth) => Array.from({ length: n }, (_, i) => T.addMonths(endMonth, i - n + 1));
check("6-month minimum: 5 complete months -> no forecast, 1 more needed; 6 -> forecast rows", () => {
  const five = T.monthlyTotals(months(5, "2026-11").map((m) => tx(`${m}-10`, "expense", 1000)), "2026-12-24");
  assert.equal(T.forecastRows(five), null);
  assert.deepEqual(T.forecastStatus(five), { have: 5, need: 1, ready: false, firstForecast: "2027-01" });
  const six = T.monthlyTotals(months(6, "2026-11").map((m) => tx(`${m}-10`, "expense", 1000)), "2026-12-24");
  const rows = T.forecastRows(six);
  assert.equal(rows.length, 6);
  assert.deepEqual(T.forecastStatus(six), { have: 6, need: 0, ready: true, firstForecast: "2026-12" });
  assert.deepEqual(rows[5], { month: "Nov 2026", spending: 1000, income: 0, transactions: 1, balance: null });
  const none = T.forecastStatus(T.monthlyTotals([], "2026-12-24"));
  assert.deepEqual(none, { have: 0, need: 6, ready: false, firstForecast: "2027-06" });
});

check("forecast rows: the real number of spending transactions, balance on the last row only", () => {
  const list = months(7, "2026-11").flatMap((m, i) => [tx(`${m}-02`, "expense", 100 + i), tx(`${m}-03`, "expense", 5), tx(`${m}-25`, "income", 2000)]);
  const rows = T.forecastRows(T.monthlyTotals(list, "2026-12-24"), 1234.5);
  assert.equal(rows.length, 7);
  assert.ok(rows.every((r) => r.transactions === 2));
  assert.deepEqual(rows.map((r) => r.balance), [null, null, null, null, null, null, 1234.5]);
});

check("balance: end of last month = balance today - money in this month + money out this month (0 if below 0)", () => {
  const cur = { income: 3200, spend: 1000 };
  assert.deepEqual(T.endBalance(5000, cur), { value: 2800, raw: 2800, clipped: false });
  assert.deepEqual(T.endBalance(1500, cur), { value: 0, raw: -700, clipped: true });
});

// ---------------------------------------------------------------- pace
check("pace on day 1: spent so far x days in the month", () => {
  close(T.pace(50, 1, 31), 1550);
  close(T.pace(12.5, 1, 28), 350);
});
check("pace on the last day: equals what was spent", () => {
  close(T.pace(900, 31, 31), 900);
  close(T.pace(640.4, 30, 30), 640.4);
});
check("pace in between, and invalid days are refused", () => {
  close(T.pace(1947, 24, 31), 1947 / 24 * 31);
  assert.throws(() => T.pace(10, 0, 31));
  assert.throws(() => T.pace(10, 32, 31));
});

// ---------------------------------------------------------------- budget states and alerts
check("budget states: below 80% On track, 80%-100% Near limit, above 100% Over budget", () => {
  assert.equal(T.budgetState(79.99, 100).state, "On track");
  assert.equal(T.budgetState(80, 100).state, "Near limit");
  assert.equal(T.budgetState(100, 100).state, "Near limit");
  assert.equal(T.budgetState(100.01, 100).state, "Over budget");
  assert.equal(T.budgetState(0, 100).state, "On track");
  assert.equal(T.budgetState(50, 0), null);
  assert.equal(T.budgetState(50, undefined), null);
});
check("budget alerts at 80% and 100%", () => {
  const spent = { Food: 480, Transport: 160, Bills: 900, Shopping: 79, Entertainment: 130, Others: 10 };
  const budgets = { Food: 600, Transport: 200, Bills: 900, Shopping: 100, Entertainment: 100 };
  const a = T.budgetAlerts(spent, budgets);
  assert.deepEqual(a.map((x) => [x.category, x.level, x.over]),
    [["Entertainment", "limit", true], ["Bills", "limit", false], ["Food", "near", false], ["Transport", "near", false]]);
});

// ---------------------------------------------------------------- budget suggestion
const cats = (o) => ({ byCategory: { Food: 0, Transport: 0, Bills: 0, Shopping: 0, Entertainment: 0, Others: 0, ...o }, label: "x" });
check("budget split: total = prediction rounded to RM 10, split by 3-month shares, every amount a multiple of RM 10", () => {
  const s = T.suggestBudgets(2763.4, [cats({ Food: 700, Transport: 200, Bills: 900, Shopping: 300, Entertainment: 100, Others: 300 }),
    cats({ Food: 690, Transport: 210, Bills: 910, Shopping: 280, Entertainment: 110, Others: 300 }),
    cats({ Food: 720, Transport: 190, Bills: 905, Shopping: 350, Entertainment: 90, Others: 310 })]);
  assert.equal(s.total, 2760);
  assert.equal(s.rows.reduce((a, r) => a + r.amount, 0), 2760);
  assert.ok(s.rows.every((r) => r.amount % 10 === 0));
  close(s.rows.reduce((a, r) => a + r.share, 0), 1, 1e-12);
});
check("budget split rounding: leftover RM 10 steps go to the largest remainders (ties: category order)", () => {
  // three equal shares of RM 1,000: 333.33 each -> 330, 330, 330 and the last RM 10 to Food (first in order)
  const eq = T.suggestBudgets(1004, [cats({ Food: 100, Transport: 100, Bills: 100 })]);
  assert.equal(eq.total, 1000);
  assert.deepEqual(eq.rows.slice(0, 3).map((r) => r.amount), [340, 330, 330]);
  // shares 0.55 / 0.30 / 0.15 of 123 steps of RM 10: 67.65, 36.9, 18.45 -> 67 + 36 + 18 = 121 steps; the 2 leftover steps go to
  // the largest remainders, Transport (.9) and Food (.65) -> Food 680, Transport 370, Bills 180 (= RM 1,230)
  const r = T.suggestBudgets(1234, [cats({ Food: 550, Transport: 300, Bills: 150 })]);
  assert.equal(r.total, 1230);
  assert.deepEqual(r.rows.slice(0, 3).map((x) => x.amount), [680, 370, 180]);
  // the total rounds half up: RM 2,995 -> RM 3,000
  assert.equal(T.suggestBudgets(2995, [cats({ Food: 1 })]).total, 3000);
  assert.equal(T.suggestBudgets(2994.9, [cats({ Food: 1 })]).total, 2990);
  // no prediction or no spending -> no suggestion
  assert.equal(T.suggestBudgets(0, [cats({ Food: 1 })]), null);
  assert.equal(T.suggestBudgets(2000, [cats({})]), null);
});

// ---------------------------------------------------------------- validation
check("validation: amount above 0, at most 2 decimals, at most RM 1,000,000", () => {
  const amount = (v) => T.validateTransaction({ type: "expense", amount: v, category: "Food", date: "2026-12-01" }, REF_TODAY);
  assert.equal(amount("12.5").value.amount, 12.5);
  assert.equal(amount("1,250.50").value.amount, 1250.5);
  assert.equal(amount(0.01).value.amount, 0.01);
  for (const bad of ["", "0", "0.00", "-5", "12.345", "abc", "1e3", "1,2,5", "1000000.01"]) assert.ok(amount(bad).errors.amount, `"${bad}" should fail`);
  assert.equal(amount("1000000").value.amount, 1000000);
});
check("validation: category must match the type, date valid and not in the future, note at most 60 characters", () => {
  const v = (o) => T.validateTransaction({ type: "expense", amount: "10", category: "Food", date: "2026-12-24", note: "", ...o }, REF_TODAY);
  assert.ok(v({}).value);
  assert.ok(v({ type: "income", category: "Food" }).errors.category);
  assert.ok(v({ type: "income", category: "Salary" }).value);
  assert.ok(v({ category: "" }).errors.category);
  assert.ok(v({ type: "transfer" }).errors.type);
  assert.ok(v({ date: "2026-12-25" }).errors.date);           // tomorrow
  assert.ok(v({ date: "2026-02-30" }).errors.date);           // not a real date
  assert.ok(v({ date: "" }).errors.date);
  assert.ok(v({ note: "x".repeat(60) }).value);
  assert.ok(v({ note: "x".repeat(61) }).errors.note);
  assert.equal(v({ note: "  Nasi lemak  " }).value.note, "Nasi lemak");
});

// ---------------------------------------------------------------- backup file
check("backup: export then import gives the same data; a wrong file is refused", () => {
  const list = [tx("2026-11-02", "expense", 12.5, "Food", "Lunch"), { ...tx("2026-11-25", "income", 3200), demo: true }];
  const b = JSON.parse(JSON.stringify(T.makeBackup(list, { Food: 600 }, 1500, "2026-12-24T00:00:00.000Z")));
  const r = T.validateBackup(b, REF_TODAY);
  assert.deepEqual(r.value.transactions.map((t) => [t.id, t.amount, t.category, t.note, !!t.demo]),
    [[list[0].id, 12.5, "Food", "Lunch", false], [list[1].id, 3200, "Salary", "", true]]);
  assert.deepEqual(r.value.budgets, { Food: 600 }); assert.equal(r.value.balance, 1500);
  assert.ok(T.validateBackup({ hello: 1 }, REF_TODAY).errors);
  assert.ok(T.validateBackup({ ...b, transactions: [{ ...b.transactions[0], amount: -1 }] }, REF_TODAY).errors);
  assert.ok(T.validateBackup({ ...b, budgets: { Rent: 500 } }, REF_TODAY).errors);
});

// ---------------------------------------------------------------- starting history (cold start) and the merge rule
const H = (spending, income, extra = {}) => ({ spending, income, ...extra });
check("cold start: 6 months of starting history only -> forecast straight away; transaction count left out (server default)", () => {
  const history = Object.fromEntries(months(6, "2026-11").map((m, i) => [m, H(2000 + i * 10, 3000)]));
  const t = T.monthlyTotals([], REF_TODAY, history);
  assert.deepEqual(t.complete.map((r) => r.source), Array(6).fill("history"));
  assert.ok(T.forecastStatus(t).ready);
  const rows = T.forecastRows(t);
  assert.deepEqual(rows.map((r) => r.spending), [2000, 2010, 2020, 2030, 2040, 2050]);
  assert.deepEqual(rows.map((r) => r.transactions), Array(6).fill(null));
  assert.equal(t.complete[5].byCategory, null, "typed-in totals have no category split");
  const five = T.monthlyTotals([], REF_TODAY, Object.fromEntries(months(5, "2026-11").map((m) => [m, H(2000, 3000)])));
  assert.equal(T.forecastStatus(five).need, 1); assert.equal(T.forecastRows(five), null);
});
check("merge rule: a month with transactions uses them, a month without uses starting history, neither = RM 0", () => {
  const history = { "2026-05": H(2100, 3000), "2026-06": H(2200, 3000), "2026-07": H(2300.5, 3100) };
  const list = [tx("2026-08-03", "expense", 40), tx("2026-08-09", "expense", 60.25, "Bills"), tx("2026-08-25", "income", 3200),
    tx("2026-10-02", "expense", 15), tx("2026-11-02", "expense", 30), tx("2026-12-01", "expense", 5)];
  const t = T.monthlyTotals(list, REF_TODAY, history);
  assert.equal(t.firstMonth, "2026-05", "the range starts at the earliest month of either kind");
  assert.deepEqual(t.complete.map((r) => [r.label, r.source]), [["May 2026", "history"], ["Jun 2026", "history"], ["Jul 2026", "history"],
    ["Aug 2026", "transactions"], ["Sep 2026", "empty"], ["Oct 2026", "transactions"], ["Nov 2026", "transactions"]]);
  assert.deepEqual(t.complete.map((r) => r.spend), [2100, 2200, 2300.5, 100.25, 0, 15, 30]);
  assert.deepEqual(t.complete.map((r) => r.income), [3000, 3000, 3100, 3200, 0, 0, 0]);
  assert.deepEqual(T.forecastRows(t).map((r) => r.transactions), [null, null, null, 2, 0, 1, 1],
    "real count only for months built from transactions (0 for the empty month, like the gap filling)");
  assert.deepEqual(T.sourceCounts(t), { transactions: 3, history: 3, empty: 1 });
});
check("merge rule: a month with both uses the transactions (with a note), unless the user keeps the starting history", () => {
  const list = [tx("2026-11-20", "expense", 100), tx("2026-11-25", "income", 3200)];
  const both = T.monthlyTotals(list, REF_TODAY, { "2026-11": H(2000, 3000) }).complete.at(-1);
  assert.equal(both.source, "transactions"); assert.ok(both.both);
  assert.deepEqual([both.spend, both.income, both.n_spend_tx], [100, 3200, 1]);
  assert.deepEqual(both.history, { spending: 2000, income: 3000 }, "the starting-history total is kept for the note");
  const kept = T.monthlyTotals(list, REF_TODAY, { "2026-11": H(2000, 3000, { useHistory: true }) });
  const k = kept.complete.at(-1);
  assert.equal(k.source, "history"); assert.ok(k.both);
  assert.deepEqual([k.spend, k.income, k.n_spend_tx, k.byCategory], [2000, 3000, null, null]);
  assert.deepEqual(k.tx, { spend: 100, income: 3200, n_spend_tx: 1 }, "the transactions are kept, only not used");
  assert.equal(T.forecastRows({ ...kept, complete: Array(5).fill(kept.complete[0]).concat(kept.complete) }).at(-1).transactions, null);
});
check("merge rule: starting history for this month or later is ignored; this month uses transactions only", () => {
  const t = T.monthlyTotals([tx("2026-12-02", "expense", 20)], REF_TODAY, { "2026-12": H(999, 999), "2027-01": H(5, 5), "2026-11": H(1000, 2000) });
  assert.deepEqual(t.complete.map((r) => r.label), ["Nov 2026"]);
  assert.equal(t.current.source, "transactions"); assert.equal(t.current.spend, 20); assert.equal(t.current.history, null);
});
check("starting-history form: both totals needed (0 allowed), 2 decimals, and no empty month up to last month", () => {
  const form = (vals) => months(6, "2026-11").map((m, i) => ({ month: m, spending: vals[i]?.[0] ?? "", income: vals[i]?.[1] ?? "" }));
  const ok = T.validateHistory(form([["2,100", "3000"], ["0", "0"], ["2200.5", "3000"], ["2300", "3000"], ["2400", "3000"], ["2500", "3000"]]), REF_TODAY);
  assert.equal(ok.entered, 6); assert.deepEqual(ok.value["2026-06"], { spending: 2100, income: 3000 }); assert.deepEqual(ok.value["2026-07"], { spending: 0, income: 0 });
  const bad = T.validateHistory(form([["2100", ""], ["12.345", "3000"], ["-5", "3000"], ["2300", "3000"]]), REF_TODAY);
  assert.ok(bad.errors["2026-06"].income); assert.ok(bad.errors["2026-07"].spending); assert.ok(bad.errors["2026-08"].spending);
  assert.ok(bad.errors["2026-10"].row && bad.errors["2026-11"].row, "Oct and Nov are empty: refused, so they do not count as RM 0 by mistake");
  const covered = T.validateHistory(form([["2100", "3000"], ["2200", "3000"], ["2300", "3000"], ["2400", "3000"]]), REF_TODAY, {},
    [tx("2026-10-05", "expense", 10), tx("2026-11-05", "expense", 10)]);
  assert.equal(covered.entered, 4, "months covered by transactions need no starting history");
  assert.deepEqual(T.validateHistory(form([]), REF_TODAY), { value: {}, entered: 0 }, "all empty = no starting history");
  const kept = T.validateHistory(form([["1", "1"], ["1", "1"], ["1", "1"], ["1", "1"], ["1", "1"], ["2", "2"]]), REF_TODAY, { "2026-11": H(9, 9, { useHistory: true }) });
  assert.deepEqual(kept.value["2026-11"], { spending: 2, income: 2, useHistory: true }, "the 'keep starting history' choice is kept");
  assert.deepEqual(T.historyMonths(REF_TODAY), months(12, "2026-11"), "the form offers the 12 months before this month");
  assert.equal(T.historyMonths(REF_TODAY, { "2025-06": H(1, 1) })[0], "2025-06", "older saved months are still shown");
});
check("backup: starting history is exported and imported; format 1 files still import; a bad month is refused", () => {
  const history = { "2026-10": H(2000, 3000), "2026-11": H(2100.5, 3000, { useHistory: true }) };
  const b = JSON.parse(JSON.stringify(T.makeBackup([], {}, null, "2026-12-24T00:00:00.000Z", history)));
  assert.equal(b.format, 3);
  assert.deepEqual(T.validateBackup(b, REF_TODAY).value.history, history);
  const old = { app: "Fynex", format: 1, transactions: [], budgets: {}, balance: null };
  assert.deepEqual(T.validateBackup(old, REF_TODAY).value.history, {});
  assert.ok(T.validateBackup({ ...b, history: { "2026-12": H(1, 1) } }, REF_TODAY).errors, "this month is not over");
  assert.ok(T.validateBackup({ ...b, history: { "2026-13": H(1, 1) } }, REF_TODAY).errors);
  assert.ok(T.validateBackup({ ...b, history: { "2026-10": H(-1, 1) } }, REF_TODAY).errors);
});
check("budget suggestion months: the last 3 complete months built from transactions; none -> this month so far", () => {
  const history = Object.fromEntries(months(6, "2026-11").map((m) => [m, H(2000, 3000)]));
  const onlyHist = T.monthlyTotals([tx("2026-12-03", "expense", 50, "Food")], REF_TODAY, history);
  assert.deepEqual(T.suggestionMonths(onlyHist).map((r) => r.label), ["Dec 2026"]);
  assert.deepEqual(T.suggestBudgets(2000, T.suggestionMonths(onlyHist)).rows.find((r) => r.category === "Food").amount, 2000);
  assert.deepEqual(T.suggestionMonths(T.monthlyTotals([], REF_TODAY, history)), []);
  const mixed = T.monthlyTotals([tx("2026-07-03", "expense", 50), tx("2026-08-03", "expense", 50), tx("2026-09-03", "expense", 50),
    tx("2026-10-03", "expense", 50)], REF_TODAY, history);
  assert.deepEqual(T.suggestionMonths(mixed).map((r) => r.label), ["Aug 2026", "Sep 2026", "Oct 2026"]);
});

// ---------------------------------------------------------------- Financial Health Score: which budget "Budget fit" uses
const HEALTH_BUDGETS = { Food: 1000, Transport: 350, Bills: 900, Shopping: 400, Entertainment: 250, Others: 200.5 };
check("health budget: category budgets added up first, else the Budget check amount, else none (rescaled)", () => {
  assert.deepEqual(T.healthBudget(HEALTH_BUDGETS, 2800), { amount: 3100.5, source: "categories", count: 6 });
  assert.deepEqual(T.healthBudget({ Food: 0.1, Bills: 0.2 }, null), { amount: 0.3, source: "categories", count: 2 }, "sen-exact sum");
  assert.deepEqual(T.healthBudget({ Food: 0, Bills: null }, 2800), { amount: 2800, source: "check", count: 0 }, "0 = no budget for that category");
  assert.deepEqual(T.healthBudget({}, 0), { amount: 0, source: "check", count: 0 }, "a Budget check of RM 0 counts");
  assert.deepEqual(T.healthBudget({ Rent: 500 }, null), { amount: null, source: null, count: 0 }, "unknown categories are ignored");
  for (const typed of [null, undefined, NaN, -5, "2800"]) assert.equal(T.healthBudget(undefined, typed).amount, null);
});

// ---------------------------------------------------------------- savings goal
// [income, prediction, low, high, target, saved, months left]: hand-calculated in the comments, re-checked in Python
const GOAL_CASES = [
  [3000, 2500, 2300, 2800, 2000, 300, 6],   // saving 500 / 200 / 700 -> 3300 / 1500 / 4500: On track
  [3000, 2800, 2600, 3100, 2000, 300, 6],   // saving 200 / -100 / 400 -> 1500 / 300 / 2700: At risk
  [3000, 2900, 2850, 3100, 2000, 300, 6],   // saving 100 / -100 / 150 -> 900 / 300 / 1200: Off track
  [2500, 3072, 2668, 3514, 2000, 300, 6],   // saving -572 / -1014 / -168 -> 300 each: cannot be reached
  [3000, 2500, 2300, 2800, 2000, 2000, 6],  // already saved the target
];
const GOAL_INPUTS = [
  { name: "New laptop", target: "2000", saved: "300", month: "2027-06" },
  { name: "New laptop", target: "2,000.50", saved: "", month: "2029-12" },
  { name: "   ", target: "2000", saved: "300", month: "2027-06" },
  { name: "x".repeat(41), target: "2000", saved: "300", month: "2027-06" },
  { name: "Trip", target: "0", saved: "", month: "2027-06" },
  { name: "Trip", target: "-5", saved: "", month: "2027-06" },
  { name: "Trip", target: "", saved: "", month: "2027-06" },
  { name: "Trip", target: "12.345", saved: "abc", month: "2027-06" },
  { name: "Trip", target: "2000", saved: "2500", month: "2027-06" },
  { name: "Trip", target: "2000", saved: "-1", month: "2027-06" },
  { name: "Trip", target: "2000", saved: "2000", month: "2027-06" },
  { name: "Trip", target: "2000", saved: "", month: "2026-12" },
  { name: "Trip", target: "2000", saved: "", month: "2026-05" },
  { name: "Trip", target: "2000", saved: "", month: "2030-01" },
  { name: "Trip", target: "2000", saved: "", month: "" },
  { name: "Trip", target: "2000", saved: "", month: "2027-13" },
];
const GOAL_FORECAST_MONTH = "2026-12";
const near = (a, b) => Math.abs(a - b) < 1e-9;
check("savings goal: monthly savings, projections, needed each month, months needed and gap match the formulas", () => {
  const p = T.goalProjection(...GOAL_CASES[0]);
  assert.deepEqual(p.monthly, { expected: 500, pessimistic: 200, optimistic: 700 });
  assert.deepEqual(p.projected, { expected: 3300, pessimistic: 1500, optimistic: 4500 });
  assert.ok(near(p.required, 1700 / 6)); assert.equal(p.months_needed, 4); assert.equal(p.gap, 0);
  assert.deepEqual(p.path.expected, [300, 800, 1300, 1800, 2300, 2800, 3300]);
  const q = T.goalProjection(...GOAL_CASES[1]);
  assert.deepEqual(q.projected, { expected: 1500, pessimistic: 300, optimistic: 2700 }, "never below what is already saved");
  assert.equal(q.months_needed, 9); assert.ok(near(q.gap, 1700 / 6 - 200));
});
check("savings goal: On track, At risk, Off track, and saving RM 0 or less = cannot be reached", () => {
  const st = GOAL_CASES.map((c) => T.goalProjection(...c));
  assert.deepEqual(st.map((p) => p.status), ["On track", "At risk", "Off track", "Off track", "On track"]);
  assert.deepEqual(st.map((p) => p.cannot_reach), [false, false, false, true, false]);
  assert.equal(st[3].months_needed, null); assert.ok(near(st[3].gap, 1700 / 6 + 572));
  assert.deepEqual(st[3].projected, { expected: 300, pessimistic: 300, optimistic: 300 });
  assert.equal(st[4].months_needed, 0); assert.equal(st[4].required, 0); assert.equal(st[4].gap, 0);
  assert.equal(T.goalProjection(3000, 3000, 2900, 3100, 2000, 300, 6).cannot_reach, true, "saving exactly RM 0");
  assert.equal(T.goalProjection(3000, 2700, 2600, 2800, 2100, 300, 6).status, "On track", "300 x 6 + 300 = 2100 exactly");
});
check("savings goal form: name 1-40 characters, target above 0, saved 0 to target, month 1-36 months after the forecast month", () => {
  const r = GOAL_INPUTS.map((g) => T.validateGoal(g, GOAL_FORECAST_MONTH));
  assert.deepEqual(r[0].value, { name: "New laptop", target: 2000, saved: 300, month: "2027-06" });
  assert.deepEqual(r[1].value, { name: "New laptop", target: 2000.5, saved: 0, month: "2029-12" }, "36 months ahead is allowed; empty saved = 0");
  assert.equal(r[2].errors.name, "Enter a name for your goal.");
  assert.equal(r[3].errors.name, "Keep the goal name to 40 characters or fewer (it has 41).");
  assert.equal(r[4].errors.target, "The amount must be more than RM 0.");
  assert.equal(r[6].errors.target, "Enter a target amount.");
  assert.equal(r[8].errors.saved, "The amount already saved cannot be more than the target.");
  assert.ok(r[10].value, "saved = target is allowed");
  assert.equal(r[11].errors.month, "The target month must be after the forecast month (December 2026).");
  assert.equal(r[12].errors.month, "The target month must be after the forecast month (December 2026).");
  assert.equal(r[13].errors.month, "The target month can be at most 36 months after the forecast month (December 2029 at the latest).");
  assert.equal(r[14].errors.month, "Choose a target month.");
  assert.equal(T.goalMonthsLeft("2026-12", "2027-06"), 6);
  assert.equal(T.monthFromLabel("December 2026"), "2026-12");
  assert.deepEqual(T.goalMonths("2026-12").slice(0, 2), ["2027-01", "2027-02"]); assert.equal(T.goalMonths("2026-12").length, 36);
});
check("backup: the savings goal is exported and imported; format 2 files still import; a bad goal is refused", () => {
  const goal = { name: "New laptop", target: 2000, saved: 300, month: "2027-06" };
  const b = JSON.parse(JSON.stringify(T.makeBackup([], {}, null, "2026-12-24T00:00:00.000Z", {}, goal)));
  assert.equal(b.format, 3);
  assert.deepEqual(T.validateBackup(b, REF_TODAY).value.goal, goal);
  assert.equal(T.validateBackup({ ...b, format: 2, goal: undefined }, REF_TODAY).value.goal, null);
  assert.ok(T.validateBackup({ ...b, goal: { ...goal, saved: 5000 } }, REF_TODAY).errors);
  assert.ok(T.validateBackup({ ...b, goal: "laptop" }, REF_TODAY).errors);
  assert.ok(T.validateBackup({ ...b, format: 4 }, REF_TODAY).errors);
});

// ---------------------------------------------------------------- demo data
const demo = T.demoTransactions(REF_TODAY);
const demoTotals = T.monthlyTotals(demo, REF_TODAY);
check("demo data: same every time (fixed seed), 7 complete months + this month, all valid, none in the future", () => {
  assert.deepEqual(T.demoTransactions(REF_TODAY), demo);
  assert.deepEqual(demoTotals.complete.map((r) => r.label), ["May 2026", "Jun 2026", "Jul 2026", "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026"]);
  assert.ok(demoTotals.current.count > 0);
  assert.ok(demo.every((t) => t.demo === true && t.date <= REF_TODAY));
  assert.ok(demo.every((t) => T.validateTransaction(t, REF_TODAY).value), "every demo transaction passes the form's rules");
  assert.equal(new Set(demo.map((t) => t.id)).size, demo.length);
  assert.ok(T.forecastStatus(demoTotals).ready);
});

// ---------------------------------------------------------------- Insights (view only, from the transactions)
// Worked out again here straight from the raw demo transactions (in sen, so no floating-point drift), not from the
// monthly totals, and compared with what the Insights page sends to /api/categories.
const rawMonth = (list, month) => {
  const cats = Object.fromEntries(T.EXPENSE_CATEGORIES.map((c) => [c, 0]));
  let income = 0;
  list.filter((t) => t.date.slice(0, 7) === month).forEach((t) => {
    const sen = Math.round(t.amount * 100);
    if (t.type === "expense") cats[t.category] += sen; else income += sen;
  });
  return { cats: Object.fromEntries(Object.entries(cats).map(([c, v]) => [c, v / 100])),
    spend: Object.values(cats).reduce((a, b) => a + b, 0) / 100, income: income / 100 };
};
const INSIGHTS_MONTH = "2026-11";                         // a known complete demo month (and Oct 2026 before it)

check("insights: category totals of a known demo month (Nov 2026) and the month before equal the transactions", () => {
  const req = T.insightsRequest(demoTotals, INSIGHTS_MONTH);
  const nov = rawMonth(demo, "2026-11"), oct = rawMonth(demo, "2026-10");
  assert.deepEqual(req.rows.map((r) => r.category), T.EXPENSE_CATEGORIES);
  req.rows.forEach((r) => { assert.equal(r.latest, nov.cats[r.category], `${r.category} Nov`); assert.equal(r.previous, oct.cats[r.category], `${r.category} Oct`); });
  close(req.rows.reduce((a, r) => a + r.latest, 0), nov.spend, 1e-6);
  assert.equal(req.income, nov.income);
  assert.equal(req.latest, "Nov 2026"); assert.equal(req.previous, "Oct 2026");
  assert.ok(nov.spend > 0 && oct.spend > 0);
});

check("insights: this month (the default) is 'so far' and compared with last month; months offered newest first", () => {
  const req = T.insightsRequest(demoTotals, demoTotals.current.month), dec = rawMonth(demo, "2026-12");
  req.rows.forEach((r) => assert.equal(r.latest, dec.cats[r.category], r.category));
  assert.equal(req.latest, "Dec 2026 so far"); assert.equal(req.previous, "Nov 2026");
  const months = T.insightsMonths(demoTotals).map((r) => r.month);
  assert.equal(months[0], "2026-12");
  assert.deepEqual(months, ["2026-12", "2026-11", "2026-10", "2026-09", "2026-08", "2026-07", "2026-06", "2026-05"]);
});

check("insights: no expenses this month -> no request (empty state); starting-history months are not offered", () => {
  const t = T.monthlyTotals([tx("2026-11-03", "expense", 25, "Transport"), tx("2026-12-02", "income", 3000)], REF_TODAY,
    { "2026-10": H(2400, 3000) });
  assert.equal(T.insightsRequest(t, "2026-12"), null);            // only income this month
  assert.deepEqual(T.insightsMonths(t).map((r) => r.month), ["2026-12", "2026-11"]);
  assert.equal(T.insightsRequest(t, "2026-10"), null);            // typed-in total: no categories
  const nov = T.insightsRequest(t, "2026-11");
  assert.equal(nov.rows.find((r) => r.category === "Transport").latest, 25);
  assert.equal(nov.previous, "");                                  // Oct is starting history: nothing to compare per category
  assert.ok(nov.rows.every((r) => r.previous === null));
  assert.equal(nov.income, null);
  assert.equal(T.insightsRequest(T.monthlyTotals([], REF_TODAY), "2026-12"), null);
});

// ---------------------------------------------------------------- fixture for check_features.py
const fixture = {
  about: "Written by tests/test_tracker.js. Demo transactions for a fixed date and the monthly totals tracker-core.js builds from them.",
  today: REF_TODAY, seed: T.DEMO_SEED, n_transactions: demo.length,
  transactions: demo.map(({ date, type, amount, category }) => ({ date, type, amount, category })),
  complete: demoTotals.complete.map((r) => ({ label: r.label, spend: r.spend, income: r.income, n_spend_tx: r.n_spend_tx, byCategory: r.byCategory })),
  current: { label: demoTotals.current.label, spend: demoTotals.current.spend, income: demoTotals.current.income, n_spend_tx: demoTotals.current.n_spend_tx },
  rows: T.forecastRows(demoTotals),
  // what Insights sends to /api/categories for a known demo month, re-checked in Python and against the real API
  insights: { month: INSIGHTS_MONTH, request: T.insightsRequest(demoTotals, INSIGHTS_MONTH) },
  health_budgets: HEALTH_BUDGETS, health_budget: T.healthBudget(HEALTH_BUDGETS, 2800),
  goal: { forecast_month: GOAL_FORECAST_MONTH, cases: GOAL_CASES.map((c) => ({ args: c, result: T.goalProjection(...c) })),
    inputs: GOAL_INPUTS.map((g) => ({ input: g, result: T.validateGoal(g, GOAL_FORECAST_MONTH) })) },
  // starting history + demo transactions (the merge rule), re-checked in Python by check_features.py
  mixed: (() => {
    const history = { "2025-12": H(2600, 3200), "2026-01": H(2450, 3200), "2026-02": H(2380, 3200), "2026-03": H(2710, 3300),
      "2026-04": H(2520, 3200), "2026-06": H(2500, 3570), "2026-08": H(3000, 3200, { useHistory: true }) };
    const t = T.monthlyTotals(demo, REF_TODAY, history);
    return { history, sources: t.complete.map((r) => r.source), rows: T.forecastRows(t) };
  })(),
  // cold start: the demo's complete-month totals typed in as starting history, with no transactions at all
  cold: (() => {
    const history = Object.fromEntries(demoTotals.complete.map((r) => [r.month, H(r.spend, r.income)]));
    return { history, rows: T.forecastRows(T.monthlyTotals([], REF_TODAY, history)) };
  })(),
};
fs.writeFileSync(path.join(__dirname, "tracker_demo_fixture.json"), JSON.stringify(fixture, null, 1) + "\n");
check("fixture written: tests/tracker_demo_fixture.json", () => assert.ok(fs.existsSync(path.join(__dirname, "tracker_demo_fixture.json"))));

console.log(process.exitCode ? `\nSome tracker tests FAILED (${passed} passed).` : `\nAll ${passed} tracker tests passed.`);
