/* Sample accounts page: pick a Berka account, see its history, forecast, reasons and 1998 backtest (CZK). */
"use strict";

(() => {
  const CUR = "CZK";
  const money = (v) => FA.money(v, CUR);
  const { esc, pct } = FA;
  const input = document.getElementById("accountInput");
  const root = document.getElementById("account");
  let accounts = [];

  async function load(id) {
    root.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Loading account ${esc(id)}...</div>`;
    const r = await FA.api(`/api/accounts/${encodeURIComponent(id)}`);
    if (!r.ok) { root.innerHTML = FA.errorList(r.errors); return; }
    FA.store.set("account", id);
    render(r.data);
  }

  function render(a) {
    const s = a.summary, e = a.explanation, b = a.backtest;
    root.innerHTML = `
      <div class="grid g-4">
        ${FA.kpi({ icon: "shopping_cart", label: "Average monthly spending", value: money(s.avg_spend), spark: "spS" })}
        ${FA.kpi({ icon: "account_balance_wallet", color: "green", label: "Average monthly income", value: money(s.avg_income), spark: "spI" })}
        ${FA.kpi({ icon: "trending_up", color: "amber", label: "Highest spending month", value: money(s.top_spend), note: s.top_month })}
        ${FA.kpi({ icon: "calendar_month", color: "pink", label: "Months of history", value: String(s.n_months), note: `${s.first} to ${s.last}` })}
      </div>
      <div class="grid g-32">
        <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">show_chart</span>Monthly spending and income</div>
          <div class="chart-box"><canvas id="hist"></canvas></div></div>
        <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">category</span>Spending by category</div>
          <div class="chart-box"><canvas id="cats"></canvas></div></div>
      </div>

      <h2 class="section-title"><span class="ms" aria-hidden="true">trending_up</span>Next-month prediction</h2>
      <div class="note"><span class="ms" aria-hidden="true">info</span>Uses the account's history up to ${esc(s.last)}. ${esc(a.month_label)} is after the dataset
        ends, so there is no actual value to compare with.</div>
      <div class="grid g-3">
        ${FA.kpi({ icon: "online_prediction", label: `Predicted spending for ${a.month_label}`, value: money(a.prediction) })}
        ${FA.kpi({ icon: "swap_vert", color: "amber", label: "Likely range (CZK)", value: `${FA.num(a.low)} – ${FA.num(a.high)}`,
          help: "10th to 90th percentile of the 200 decision trees in the Random Forest." })}
        ${FA.kpi({ icon: "history", color: "green", label: "Recent 3-month average", value: money(a.recent_avg) })}
      </div>
      <div class="grid g-32">
        <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">insights</span>History and forecast</div>
          <div class="chart-box"><canvas id="fc"></canvas></div></div>
        <div class="card"><div class="card-title"><span class="ms" aria-hidden="true">psychology</span>Why this prediction?</div>
          <p class="small">The model starts from the average prediction across all accounts, <strong>${money(e.typical)}</strong>, and adjusts it using
            this account's own numbers. These made the biggest difference:</p>
          <ul class="reasons">${e.reasons.map((r) => `<li><span class="reason-icon ${r.effect >= 0 ? "up" : "down"}">
            <span class="ms" aria-hidden="true">${r.effect >= 0 ? "arrow_upward" : "arrow_downward"}</span></span><div class="small">${esc(r.sentence)}</div></li>`).join("")}</ul>
          <div class="note" style="margin-top:10px"><span class="ms" aria-hidden="true">science</span>Other inputs: ${money(e.other)}. Method: SHAP (TreeExplainer).</div></div>
      </div>

      <h2 class="section-title"><span class="ms" aria-hidden="true">fact_check</span>Predicted vs actual (1998 test set)</h2>
      ${b ? `<p class="caption" style="margin:-6px 0 0">How far off was the forecast? Each month of 1998 was predicted without seeing it first,
          then compared with what the customer really spent.</p>
        <div class="grid g-2">
          ${FA.kpi({ icon: "target", label: "This account's average error (MAE)", value: money(b.account_mae),
            deltaHtml: FA.delta(b.account_mae <= b.overall_mae ? "better than average" : "worse than average", b.account_mae <= b.overall_mae ? "good" : "bad"),
            note: "off by this much per month, on average" })}
          ${FA.kpi({ icon: "groups", color: "amber", label: "Average error over all test accounts", value: money(b.overall_mae),
            note: "the same, over every test customer" })}
        </div>
        <div class="card"><div class="chart-box"><canvas id="bt"></canvas></div>
          <div class="note" style="margin-top:10px"><span class="ms" aria-hidden="true">info</span>Each month of 1998 was predicted using only data from before that
            month, so the model never saw the answer in advance.</div></div>`
        : FA.alertBox("info", "This account has no 1998 test predictions.")}`;

    FA.sparkline("spS", a.spend, FA.BLUE);
    FA.sparkline("spI", a.income, FA.GREEN);
    FA.lines("hist", a.months, [
      { label: "Spending", data: a.spend, borderColor: FA.BLUE, backgroundColor: FA.fillGradient(FA.BLUE, .18), fill: true, pointRadius: 0 },
      { label: "Income", data: a.income, borderColor: FA.GREEN, borderDash: [2, 3], pointRadius: 0 }], CUR);
    FA.bars("cats", a.categories.map((c) => c.category), [{ label: "Total", data: a.categories.map((c) => c.amount),
      backgroundColor: a.categories.map((_, i) => FA.PALETTE[i % FA.PALETTE.length]) }], { horizontal: true, cur: CUR, legend: false });
    FA.historyChart("fc", a.months, a.spend, a, CUR);
    if (b) FA.lines("bt", b.months, [
      { label: "Actual", data: b.actual, borderColor: FA.BLUE, pointRadius: 4 },
      { label: "Predicted", data: b.predicted, borderColor: FA.AMBER, borderDash: [6, 5], pointRadius: 5, pointStyle: "rectRot" }], CUR);
  }

  function step(dir) {
    const i = accounts.indexOf(Number(input.value));
    const next = accounts[Math.min(Math.max((i < 0 ? 0 : i) + dir, 0), accounts.length - 1)];
    input.value = next; load(next);
  }
  document.getElementById("prevAcc").addEventListener("click", () => step(-1));
  document.getElementById("nextAcc").addEventListener("click", () => step(1));
  input.addEventListener("change", () => {
    const id = Number(input.value);
    if (accounts.includes(id)) load(id);
    else root.innerHTML = FA.alertBox("warning", `Account ${esc(input.value)} is not in the list. Pick one of the suggestions.`);
  });

  (async () => {
    const r = await FA.api("/api/accounts");
    accounts = r.ok ? r.data.accounts : [];
    document.getElementById("accountList").innerHTML = accounts.map((id) => `<option value="${id}">`).join("");
    const first = FA.store.get("account") ?? accounts[0];
    input.value = first;
    if (first !== undefined) load(first);
  })();
})();
