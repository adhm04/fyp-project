/* Budgets page: a monthly limit per expense category (saved on this device), progress for the current month with the
   state written in words, a simple pace estimate, and "Suggest budgets from my forecast". */
"use strict";

(() => {
  const T = Tracker;
  const { esc, icon, money, pct } = FA;
  const { money2 } = TR;
  const $ = (id) => document.getElementById(id);
  let state = null, fc = null, suggestion = null;

  const timing = () => {
    const cur = state.totals.current;
    const day = T.dayOfMonth(state.today), days = T.daysInMonth(cur.month);
    const [y, m] = cur.month.split("-").map(Number);
    const end = new Date(y, m - 1, days).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    return { day, days, end, month: T.monthLabel(cur.month, true) };
  };

  // ------------------------------------------------------------ one category
  function progressHtml(spent, limit) {
    const { day, days, end, month } = timing();
    const paced = T.pace(spent, day, days);
    const paceText = `Simple pace estimate: <strong>${money(paced)}</strong> by ${esc(end)}`;
    const st = T.budgetState(spent, limit);
    if (!st) return { chip: `<span class="state-chip" data-tone="none">No limit</span>`,
      body: `<p class="bg-text">${money2(spent)} spent so far in ${esc(month)}. ${paceText}.</p>` };
    const paceRatio = paced / limit;
    return {
      chip: `<span class="state-chip" data-tone="${st.tone}">${icon({ good: "check_circle", warn: "warning", bad: "error" }[st.tone], "fill")}${st.state}</span>`,
      body: `<div class="bg-bar" aria-hidden="true"><i data-tone="${st.tone}" style="width:${Math.min(st.ratio, 1) * 100}%"></i><span class="near" title="80%"></span></div>
        <p class="bg-text"><strong>${money2(spent)}</strong> of ${money(limit)} spent in ${esc(month)} (${pct(st.ratio)}).
          ${paceText}, ${paceRatio > 1 ? `${pct(paceRatio)} of the limit` : `within the limit (${pct(paceRatio)})`}.</p>`,
    };
  }

  function rowHtml(c) {
    const spent = state.totals.current.byCategory[c] || 0, limit = state.budgets[c];
    const p = progressHtml(spent, limit);
    return `<li class="bg-row" data-cat="${c}">
      <div class="bg-head"><span class="cat-swatch" aria-hidden="true"><span class="ms">${TR.catIcon(c)}</span></span>
        <b id="bgName-${c}">${c}</b><span data-chip>${p.chip}</span></div>
      <div class="field bg-input">
        <label for="bg-${c}" class="sr-only">Monthly limit for ${c} (RM)</label>
        <div class="money"><span class="cur" aria-hidden="true">RM</span>
          <input id="bg-${c}" data-cat="${c}" type="text" inputmode="decimal" autocomplete="off" placeholder="No limit"
            value="${limit > 0 ? limit : ""}" aria-describedby="bg-${c}-err"></div>
        <div class="field-error" id="bg-${c}-err"></div>
      </div>
      <div class="bg-progress" data-progress>${p.body}</div>
    </li>`;
  }

  function renderList() {
    $("limitsTitleText").textContent = `Monthly limits · ${timing().month}`;
    $("bgList").innerHTML = T.EXPENSE_CATEGORIES.map(rowHtml).join("");
  }
  function updateRow(c) {
    const li = $("bgList").querySelector(`[data-cat="${c}"]`);
    const p = progressHtml(state.totals.current.byCategory[c] || 0, state.budgets[c]);
    li.querySelector("[data-chip]").innerHTML = p.chip;
    li.querySelector("[data-progress]").innerHTML = p.body;
  }

  // autosave: a valid amount is saved, an empty box removes the limit, anything else shows a message
  let timer;
  $("bgList").addEventListener("input", (e) => {
    const input = e.target.closest("input[data-cat]");
    if (!input) return;
    clearTimeout(timer);
    timer = setTimeout(() => saveOne(input), 500);
  });
  $("bgList").addEventListener("focusout", (e) => { const input = e.target.closest("input[data-cat]"); if (input) { clearTimeout(timer); saveOne(input); } });

  async function saveOne(input) {
    const c = input.dataset.cat, v = input.value.trim(), err = $(`bg-${c}-err`);
    let next;
    if (v === "") next = null;
    else {
      const a = T.parseAmount(v);
      if (a.error) { err.textContent = a.error; input.setAttribute("aria-invalid", "true"); input.closest(".money").classList.add("invalid"); return; }
      next = a.value;
    }
    err.textContent = ""; input.removeAttribute("aria-invalid"); input.closest(".money").classList.remove("invalid");
    if ((state.budgets[c] ?? null) === next) return;
    const budgets = { ...state.budgets };
    if (next === null) delete budgets[c]; else budgets[c] = next;
    await FDB.set("budgets", budgets);
    state.budgets = budgets;
    updateRow(c); renderTotal(); renderTop();
    TR.notify({ local: false });                          // other tabs refresh; this page keeps your cursor
    FA.toast(next === null ? `No limit for ${c}` : `Saved: ${c} ${money(next)} a month`);
  }

  // ------------------------------------------------------------ total
  function renderTotal() {
    const { day, days, end, month } = timing();
    const cats = T.EXPENSE_CATEGORIES.filter((c) => state.budgets[c] > 0);
    const limit = cats.reduce((a, c) => a + state.budgets[c], 0);
    const spentAll = state.totals.current.spend;
    const spentBudgeted = cats.reduce((a, c) => a + (state.totals.current.byCategory[c] || 0), 0);
    const paced = T.pace(spentAll, day, days);
    const st = T.budgetState(spentBudgeted, limit);
    const f = fc && fc.ok ? fc.data : null;
    $("bgTotal").innerHTML = `
      <h2 class="card-title" id="totalTitle">${icon("functions")}Total for ${esc(month)}</h2>
      <div class="month-grid two">
        <div><span class="muted">Spent so far</span><b class="kpi-value sm">${money2(spentAll)}</b><span class="caption">All categories, day ${day} of ${days}</span></div>
        <div><span class="muted">Simple pace estimate</span><b class="kpi-value sm">${money(paced)}</b><span class="caption">${money2(spentAll)} ÷ ${day} × ${days}, by ${esc(end)}</span></div>
        <div><span class="muted">Your limits added up</span><b class="kpi-value sm">${limit > 0 ? money(limit) : "–"}</b>
          <span class="caption">${cats.length ? `${cats.length} of ${T.EXPENSE_CATEGORIES.length} categories have a limit` : "No limits set yet"}</span></div>
        <div><span class="muted">Model's prediction</span><b class="kpi-value sm">${f ? money(f.prediction) : "–"}</b>
          <span class="caption">${f ? `Machine learning forecast for the whole month` : "Needs 6 complete months of transactions"}</span></div>
      </div>
      ${st ? `<div class="bg-total-state"><span class="state-chip" data-tone="${st.tone}">${icon({ good: "check_circle", warn: "warning", bad: "error" }[st.tone], "fill")}${st.state}</span>
        <span>${money2(spentBudgeted)} of ${money(limit)} spent in the categories with a limit (${pct(st.ratio)}).</span></div>` : ""}
      ${f && limit > 0 ? `<p class="caption" style="margin-top:10px">${limit >= f.prediction
        ? `Your limits add up to ${money(limit - f.prediction)} more than the model's prediction.`
        : `Your limits add up to ${money(f.prediction - limit)} less than the model's prediction, so keeping to them means spending less than usual.`}</p>` : ""}`;
  }

  // ------------------------------------------------------------ suggestion
  function renderSuggest() {
    const box = $("bgSuggest");
    const head = `<h2 class="card-title" id="suggestTitle">${icon("auto_awesome")}Suggest budgets from my forecast</h2>`;
    if (!fc) {
      box.innerHTML = `${head}<p class="muted">This needs a forecast, so at least ${T.MIN_MONTHS} complete months (from transactions or your
        starting history). You have ${state.status.have}.</p>
        <div class="btn-row"><a class="btn" href="/forecast#start">${icon("history")}Enter my past months</a>
        <a class="btn" href="/transactions">${icon("receipt_long")}Go to transactions</a></div>`;
      return;
    }
    if (!fc.ok) { box.innerHTML = head + FA.errorList(fc.errors); return; }
    const f = fc.data, month = timing().month;
    const last = T.suggestionMonths(state.totals);
    suggestion = T.suggestBudgets(f.prediction, last);
    if (!suggestion) { box.innerHTML = `${head}<p class="muted">The split by category comes from your logged expenses, and there are none yet in the
      complete months or this month. Your starting history has totals only, without categories.
      <a href="/transactions">Add some transactions</a> and the suggestion appears here.</p>`; return; }
    const span = last[0] === state.totals.current ? `${last[0].label} so far` : last.length === 1 ? last[0].label
      : `${suggestion.months[0]} – ${suggestion.months[suggestion.months.length - 1]}`;
    const why = last[0] === state.totals.current ? " (no complete month has logged expenses yet)"
      : last.length < T.SUGGEST_MONTHS || last[last.length - 1].month !== state.totals.lastComplete
        || last.some((r, i) => i && r.month !== T.addMonths(last[i - 1].month, 1))
        ? ` (the last ${T.SUGGEST_MONTHS} complete months with logged expenses; starting-history months have no categories)` : "";
    box.innerHTML = `${head}
      <p>The total is the model's predicted spending for ${esc(month)}: <strong>${money(f.prediction)}</strong>, rounded to
        <strong>${money(suggestion.total)}</strong>. It is split by each category's share of your spending in
        ${esc(span)}${esc(why)}, in steps of RM ${T.ROUND_TO}.</p>
      <div class="table-wrap"><table class="data"><caption class="sr-only">Suggested monthly budgets</caption>
        <thead><tr><th>Category</th><th class="num">Share</th><th class="num">Suggested</th></tr></thead>
        <tbody>${suggestion.rows.map((r) => `<tr><td>${esc(r.category)}</td><td class="num">${pct(r.share)}</td><td class="num">${r.amount > 0 ? money(r.amount) : "–"}</td></tr>`).join("")}
          <tr class="highlight"><td>Total</td><td class="num">100%</td><td class="num">${money(suggestion.total)}</td></tr></tbody></table></div>
      <div class="note" style="margin:12px 0">${icon("info")}<span>Because these come from the forecast of what you are <em>likely</em> to spend, they are
        realistic rather than optimistic: they describe your usual pattern, not a savings goal. To save more, lower some of them after you use them.</span></div>
      <button class="btn btn-primary" type="button" id="useSuggest">${icon("check")}Use these budgets</button>
      <span class="caption">This replaces your current limits. You can still edit each one afterwards.</span>`;
    $("useSuggest").addEventListener("click", async () => {
      const budgets = Object.fromEntries(suggestion.rows.filter((r) => r.amount > 0).map((r) => [r.category, r.amount]));
      await FDB.set("budgets", budgets);
      state.budgets = budgets;
      renderList(); renderTotal(); renderTop();
      TR.notify({ local: false });
      FA.toast("Budgets saved. You can still edit any of them.");
      $(`bg-${T.EXPENSE_CATEGORIES[0]}`).focus();
    });
  }

  function renderTop() {
    const top = $("bgTop");
    top.innerHTML = TR.demoBanner(state) + TR.alertsHtml(state, { link: false });
    top.classList.toggle("hidden", !top.innerHTML.trim());
    TR.bindDemoButtons(top);
  }

  async function refresh() {
    try { state = await TR.load(); } catch (err) { $("bgList").innerHTML = FA.alertBox("error", esc(err.message)); return; }
    renderList(); renderTop(); renderTotal();
    $("bgSuggest").innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Checking your forecast...</div>`;
    fc = await TR.forecast(state);
    renderTotal(); renderSuggest();
  }
  TR.subscribe(refresh);
  refresh();
})();
