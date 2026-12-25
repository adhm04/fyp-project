/* Forecast details page (the full spending prediction), two sources:
     - From my transactions (default): the monthly totals of the tracker's complete months (on this device) predict
       the current month, automatically, once there are 6 complete months.
     - Quick forecast (manual entry): a quick-entry table of months with a live preview (kept in this tab).
   Both show the forecast summary (prediction + budget check first) and the Trend / Savings / Health / Why? / What if? tabs. */
"use strict";

(() => {
  const { money, signed, pct, esc, icon } = FA;
  const body = document.getElementById("monthRows");
  const table = document.getElementById("monthTable");

  const emptyRows = () => FA.lastMonths(6).map((m) => ({ month: m, spending: null, income: null, transactions: null, balance: null }));
  let rows = FA.store.get("forecastRows") || emptyRows();

  // Two views: the input form (#input) and the results (#results). The browser Back button moves between them.
  const views = FA.twoViews({
    input: document.getElementById("inputView"),
    results: document.getElementById("resultsView"),
    hasResult: () => !!FA.store.get("forecast"),
    onChange: () => updateSteps(),
  });

  const isNum = (v) => typeof v === "number" && !isNaN(v);
  const isFilled = (r) => !!r.month && isNum(r.spending) && isNum(r.income);
  const val = (v) => (isNum(v) ? v : "");

  function netHtml(r) {
    if (!isNum(r.spending) || !isNum(r.income)) return `<span class="left-over zero">–</span>`;
    const n = r.income - r.spending;
    return `<span class="left-over ${n >= 0 ? "pos" : "neg"}">${signed(n)}</span>`;
  }

  function cell(i, key, label, value, placeholder) {
    const name = rows[i].month || `month ${i + 1}`;
    return `<div class="cell num"><b aria-hidden="true">RM</b>
      <input data-row="${i}" data-key="${key}" type="number" inputmode="decimal" min="0" step="any" value="${val(value)}"
        placeholder="${placeholder}" aria-label="${label} for ${esc(name)} (RM)"></div>`;
  }

  // ------------------------------------------------------------ month table
  function renderTable() {
    body.innerHTML = rows.map((r, i) => `
      <tr class="${isFilled(r) ? "filled" : ""}" data-card="${i}">
        <td class="idx"><span class="row-no" data-no="${i}" aria-hidden="true">${isFilled(r) ? "✓" : i + 1}</span></td>
        <td class="name"><div class="cell text"><input data-row="${i}" data-key="month" type="text" value="${esc(r.month || "")}"
          placeholder="e.g. Apr 2026" aria-label="Month name, row ${i + 1}" autocomplete="off"></div></td>
        <td class="val" data-label="Spending (RM)">${cell(i, "spending", "Spending", r.spending, "Amount")}</td>
        <td class="val" data-label="Income (RM)">${cell(i, "income", "Income", r.income, "Amount")}</td>
        <td class="out num" data-label="Left over" data-net="${i}">${netHtml(r)}</td>
        <td class="act"><button class="icon-btn" type="button" data-del="${i}" aria-label="Remove ${esc(r.month || "row " + (i + 1))}"
          title="Remove this month">${icon("close")}</button></td>
      </tr>`).join("");
    document.getElementById("addRowText").textContent = nextMonth() ? `Add a month (${nextMonth()})` : "Add a month";
    renderExtra();
  }

  function renderExtra() {
    const i = rows.length - 1;
    const last = rows[i];
    const box = document.getElementById("extraBody");
    document.getElementById("extraMonth").textContent = last && last.month ? last.month : "the latest month";
    if (!last) { box.innerHTML = ""; return; }
    const f = (key, label, ph, unit) => `<div class="field"><label for="extra-${key}">${label}</label>
      <div class="cell num">${unit ? `<b aria-hidden="true">${unit}</b>` : ""}<input id="extra-${key}" data-row="${i}" data-key="${key}" type="number"
        inputmode="decimal" min="0" step="any" value="${val(last[key])}" placeholder="${ph}"></div></div>`;
    box.innerHTML = `<p class="note"><span class="ms" aria-hidden="true">info</span>If you know them, these make the forecast a little more personal.
        Leave them empty and the app uses typical values.</p>
      ${f("transactions", "Number of transactions", "e.g. 25", "")}
      ${f("balance", "End-of-month balance", "e.g. 1,500", "RM")}`;
    if (isNum(last.transactions) || isNum(last.balance)) document.getElementById("extra").open = true;
  }

  function onInput(e) {
    const el = e.target;
    if (!el.dataset.key) return;
    const i = +el.dataset.row, key = el.dataset.key, v = el.value.trim();
    rows[i][key] = key === "month" ? v : (v === "" ? null : Number(v));
    // update just this row (no re-render, so typing keeps focus)
    const tr = body.querySelector(`[data-card="${i}"]`);
    if (tr) {
      tr.classList.toggle("filled", isFilled(rows[i]));
      body.querySelector(`[data-no="${i}"]`).textContent = isFilled(rows[i]) ? "✓" : i + 1;
      body.querySelector(`[data-net="${i}"]`).innerHTML = netHtml(rows[i]);
    }
    if (key === "month" && i === rows.length - 1) {
      document.getElementById("extraMonth").textContent = v || "the latest month";
      document.getElementById("addRowText").textContent = nextMonth() ? `Add a month (${nextMonth()})` : "Add a month";
    }
    save();
  }
  table.addEventListener("input", onInput);
  document.getElementById("extraBody").addEventListener("input", onInput);
  table.addEventListener("click", (e) => {
    const b = e.target.closest("[data-del]");
    if (!b) return;
    const i = +b.dataset.del;
    rows.splice(i, 1);
    renderTable(); save();
    (body.querySelector(`[data-del="${Math.min(i, rows.length - 1)}"]`) || document.getElementById("addRow")).focus();
  });
  FA.enterMovesDown(table, () => {
    const gen = document.getElementById("generateBtn");
    (gen.disabled ? document.getElementById("addRow") : gen).focus();
  });

  function addMonth() {
    rows.push({ month: nextMonth(), spending: null, income: null, transactions: null, balance: null });
    renderTable(); save();
    body.querySelector(`[data-card="${rows.length - 1}"] input[data-key="spending"]`)?.focus();
  }
  document.getElementById("addRow").addEventListener("click", addMonth);
  function nextMonth() {
    const last = rows.length ? rows[rows.length - 1].month : "";
    const m = /^([A-Za-z]{3})[a-z]* (\d{4})$/.exec(last || "");
    if (!m) return "";
    let idx = FA.MONTHS.findIndex((x) => x.toLowerCase() === m[1].toLowerCase()), year = +m[2];
    if (idx < 0) return "";
    idx += 1; if (idx === 12) { idx = 0; year += 1; }
    return `${FA.MONTHS[idx]} ${year}`;
  }

  document.getElementById("exampleBtn").addEventListener("click", () => {
    rows = FA.example.forecastRows(); renderTable(); save(); FA.toast("Example numbers filled in");
  });
  document.getElementById("clearBtn").addEventListener("click", () => {
    rows = emptyRows(); renderTable(); save();
    FA.store.remove("forecast"); FA.store.remove("forecastInput"); FA.store.remove("demo"); FA.store.remove("budget");
    document.getElementById("resultsBody").innerHTML = ""; updateSteps();
  });

  // results view buttons
  document.getElementById("editBtn").addEventListener("click", () => views.go("input"));
  document.getElementById("startOverBtn").addEventListener("click", () => {
    if (!window.confirm("Start over? This clears all your monthly figures and this forecast.")) return;
    document.getElementById("clearBtn").click();          // same as the Clear button on the form
    views.go("input");
    FA.toast("Cleared. Enter your figures to start again.", "info");
  });

  // same income popover
  const pop = document.getElementById("sameIncomePop"), popBtn = document.getElementById("sameIncomeBtn");
  document.getElementById("sameIncomeField").innerHTML = FA.moneyInput({ id: "sameIncome", label: "Monthly income", placeholder: "e.g. 2500" });
  FA.bindSteppers(pop);
  const setPop = (open) => {
    pop.classList.toggle("hidden", !open); popBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) document.getElementById("sameIncome").focus();
  };
  popBtn.addEventListener("click", (e) => { e.stopPropagation(); setPop(pop.classList.contains("hidden")); });
  document.addEventListener("click", (e) => { if (!pop.contains(e.target)) setPop(false); });
  pop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { setPop(false); popBtn.focus(); }
    if (e.key === "Enter" && e.target.id === "sameIncome") { e.preventDefault(); document.getElementById("applyIncome").click(); }
  });
  document.getElementById("applyIncome").addEventListener("click", () => {
    const v = parseFloat(document.getElementById("sameIncome").value);
    if (isNaN(v) || v < 0) { FA.toast("Type an income first", "info"); return; }
    rows.forEach((r) => { r.income = v; });
    renderTable(); save(); setPop(false); popBtn.focus();
    FA.toast(`Income set to ${money(v)} for every month`);
  });

  // ------------------------------------------------------------ live preview
  const complete = () => rows.filter(isFilled);

  function save() { FA.store.set("forecastRows", rows); updatePreview(); }

  // Step 1 is active on the form, step 3 on the results; there, steps 1 and 2 link back to the form.
  function updateSteps() {
    const onResults = views.current() === "results";
    document.getElementById("steps").innerHTML = FA.steps(["Enter your figures", "Generate forecast", "Explore your results"],
      onResults ? 2 : 0, onResults ? ["#input", "#input"] : null);
  }

  let lastCount = -1;
  function updatePreview() {
    const c = complete(), n = c.length;
    if (n !== lastCount) {                       // only touch the live region when the count changes
      lastCount = n;
      document.getElementById("progressLabel").innerHTML = `<strong>${Math.min(n, 6)} of 6 months complete</strong>${n > 6 ? ` (+${n - 6} extra)` : ""}`;
      document.getElementById("progressHint").textContent = n >= 6 ? "Ready to generate your forecast" : `${6 - n} more to go`;
      const bar = document.getElementById("progress");
      bar.setAttribute("aria-valuenow", Math.min(n, 6));
      bar.classList.toggle("done", n >= 6);
      document.getElementById("progressBar").style.width = `${Math.min(n / 6, 1) * 100}%`;
    }
    const stats = document.getElementById("miniStats");
    if (n) {
      const avg = (k) => c.reduce((a, r) => a + r[k], 0) / n;
      document.getElementById("miniChartBox").classList.remove("hidden");
      FA.bars("miniChart", c.map((r) => r.month.split(" ")[0]), [
        { label: "Spending", data: c.map((r) => r.spending), backgroundColor: FA.BLUE },
        { label: "Income", data: c.map((r) => r.income), backgroundColor: FA.hexA(FA.GREEN, .85) }]);
      const left = avg("income") - avg("spending");
      stats.innerHTML = [["shopping_cart", "", "Average spending", money(avg("spending"))],
        ["account_balance_wallet", "green", "Average income", money(avg("income"))],
        ["savings", left >= 0 ? "green" : "red", "Average left over", signed(left)]]
        .map(([ic, color, l, v]) => `<div class="mini-stat"><span class="kpi-icon ${color}">${icon(ic)}</span>
          <div><div class="small muted">${l}</div><b>${v}</b></div></div>`).join("");
    } else {
      document.getElementById("miniChartBox").classList.add("hidden");
      stats.innerHTML = `<p class="muted">Your spending and income will appear here as you type.</p>`;
    }
    const last = rows.filter((r) => r.month).slice(-1)[0] || {};
    // required item first; the optional ones look different (dash, grey) so they don't read as unfinished work
    const items = [[n >= 6, "At least 6 months of spending and income", false],
      [isNum(last.transactions), "Latest month's transactions <em>(optional, skip if unsure)</em>", true],
      [isNum(last.balance), "Latest month's end balance <em>(optional, skip if unsure)</em>", true]];
    document.getElementById("checklist").innerHTML = items.map(([ok, t, opt]) =>
      `<li class="${ok ? "ok" : ""} ${opt ? "opt" : ""}">${icon(ok ? "check_circle" : opt ? "do_not_disturb_on" : "radio_button_unchecked")}<span>${t}<span class="sr-only">${ok ? " (done)" : opt ? " (optional, not given)" : " (not yet)"}</span></span></li>`).join("");
    const btn = document.getElementById("generateBtn");
    btn.disabled = n < 6;
    document.getElementById("generateHint").textContent = n < 6 ? "Fill in spending and income for at least 6 months first." : "";
    updateSteps();
  }

  // ------------------------------------------------------------ generate
  document.getElementById("generateBtn").addEventListener("click", async () => {
    const btn = document.getElementById("generateBtn");
    const errBox = document.getElementById("formErrors");
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>Running the model...`;
    errBox.innerHTML = "";
    const input = rows.filter((r) => r.month || r.spending !== null || r.income !== null);
    const r = await FA.api("/api/forecast", { rows: input });
    btn.innerHTML = `${icon("query_stats")}Generate my forecast`;
    btn.disabled = false;
    if (!r.ok) { errBox.innerHTML = FA.errorList(r.errors); return; }
    FA.store.remove("demo");                               // the user's own forecast from now on
    FA.store.remove("budget");                             // a new forecast starts without a budget
    FA.store.set("forecast", r.data);
    FA.store.set("forecastInput", input);
    renderResults(r.data);
    views.go("results");                                   // hide the form, show only the results, scroll to the top
    FA.toast("Forecast ready");
  });

  // ------------------------------------------------------------ results
  const RISK_LEVELS = [["error", "High risk"], ["warning", "Likely over"], ["info", "Probably within"], ["success", "Comfortably within"]];

  /** Number line: likely range (band), prediction, 3-month average and (if typed) the budget. */
  function rangeBar(f, budget) {
    const pts = [f.low, f.high, f.prediction, f.recent_avg].concat(isNum(budget) ? [budget] : []);
    let lo = Math.min(...pts), hi = Math.max(...pts);
    const pad = (hi - lo) * 0.12 || hi * 0.1 || 1;
    lo = Math.max(0, lo - pad); hi += pad;
    const x = (v) => `${((v - lo) / (hi - lo)) * 100}%`;
    return `<div class="rangebar" aria-hidden="true"><div class="track"></div>
        <div class="band" style="left:${x(f.low)};width:calc(${x(f.high)} - ${x(f.low)})"></div>
        <div class="mark avg" style="left:${x(f.recent_avg)}"></div>
        ${isNum(budget) ? `<div class="mark budget" style="left:${x(budget)}"></div>` : ""}
        <div class="mark" style="left:${x(f.prediction)}"></div></div>
      <div class="range-legend" aria-hidden="true"><span><i class="band"></i>Likely range</span><span><i class="mark"></i>Prediction</span>
        <span><i class="avg"></i>3-month average</span>${isNum(budget) ? `<span><i class="budget"></i>Your budget</span>` : ""}</div>`;
  }

  /** The answer in one sentence, before any numbers: what you'll spend, how that compares, what's left. */
  function answerHtml(f) {
    const sav = f.savings, dir = f.compare.direction;
    const ic = { higher: "trending_up", lower: "trending_down", similar: "trending_flat" }[dir];
    const left = sav.income <= 0
      ? `You entered no income for ${esc(sav.latest_label)}, so there is nothing to compare it with.`
      : sav.savings >= 0
        ? `That would leave you about <strong>${money(sav.savings)}</strong> from your income (you keep ${pct(sav.rate)}).`
        : `That is about <strong>${money(-sav.savings)} more than your income</strong>.`;
    return `<section class="answer ${dir}" aria-labelledby="answerMain">
      <span class="answer-icon">${icon(ic)}</span>
      <div><div class="answer-main" id="answerMain">You'll probably spend about ${money(f.prediction)} in ${esc(f.month_label)}.</div>
        <p>${esc(f.compare.message)}</p><p>${left}</p></div></section>`;
  }

  /** Health tab: score ring + band, the four parts with their points, and the rule-based tips. */
  function healthHtml(f) {
    const h = f.health;
    if (!h) return FA.alertBox("info", "Generate your forecast again to see your Financial Health Score.");
    const pts = (v) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "");
    const bands = [["good", "80–100", "Healthy"], ["fair", "60–79", "Fair"], ["warn", "40–59", "Needs attention"], ["bad", "below 40", "At risk"]];
    return `
      <p class="panel-q">How healthy does ${esc(f.month_label)} look?</p>
      <span class="caption">One score from 0 to 100, worked out from the forecast for ${esc(f.month_label)} (the prediction, its likely range
        and your income), not only from past months.</span>
      <div class="health">
        ${FA.healthRing(h)}
        <div class="health-sum">
          ${FA.healthBand(h)}
          <p class="health-total">${h.rescaled
            ? `<strong>${pts(h.points)} of 90 points.</strong> No budget is set, so the other three parts are scaled up to 100:
               ${pts(h.points)} ÷ 90 × 100 = <strong>${h.score} out of 100</strong>.`
            : `<strong>${pts(h.points)} of 100 points</strong> = <strong>${h.score} out of 100</strong>.`}</p>
          <p class="health-src">${icon(h.budget_used ? "account_balance_wallet" : "info")}<span>${esc(TR.healthBudgetText(f.healthBudget
            || TR.T.healthBudget({}, h.budget_used ? h.components.find((c) => c.key === "budget").value : null)))}</span></p>
          <ul class="health-key" aria-label="Score bands">${bands.map(([t, r, n]) =>
            `<li data-tone="${t}" class="${n === h.band ? "on" : ""}"><b>${r}</b> ${n}${n === h.band ? '<span class="sr-only"> (your band)</span>' : ""}</li>`).join("")}</ul>
        </div>
      </div>
      <ul class="health-parts">${h.components.map((c) => `
        <li class="${c.points === null ? "off" : ""}">
          <div class="hp-head"><b>${esc(c.name)}</b>
            <span class="hp-pts">${c.points === null ? `not used (max ${c.max})` : `${pts(c.points)} / ${c.max} points`}</span></div>
          <div class="hp-bar" aria-hidden="true"><i style="width:${c.points === null ? 0 : (c.points / c.max) * 100}%"></i></div>
          <span class="caption">${esc(c.text)}. ${esc(c.rule)}</span></li>`).join("")}</ul>
      <h3 class="card-title" style="margin:20px 0 8px">${icon("lightbulb")}Tips</h3>
      <ul class="insights">${h.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      <div class="note" style="margin-top:12px">${icon("info")}The score and tips come from simple rules chosen by the developer. They are a guide
        for financial awareness only and are not financial advice.</div>`;
  }

  // Where a result came from. Quick forecast: the rows are kept in this tab (sessionStorage).
  // From my transactions: the monthly totals built on this device (opts.rows); nothing is stored in the tab.
  const QUICK = { source: "quick" };
  const inputRows = (opts) => opts.rows || FA.store.get("forecastInput");

  // Category budgets from the Budgets page (on this device). The tracker view gets them with its data (opts.budgets);
  // the Quick forecast reads them here, so both use the same "Budget fit" rule (Tracker.healthBudget).
  let quickBudgets = {};
  const loadBudgets = async () => { try { return (await FDB.get("budgets", {})) || {}; } catch (e) { return {}; } };
  const budgetsFor = (opts) => (opts.source === "tracker" ? opts.budgets : quickBudgets);
  let shownQuick = null;                                   // the Quick forecast on screen, re-scored when the budgets change

  // Re-score when the budget changes (the budget is the only part the server can't know yet). `typed` is the amount in
  // the Budget check; the category budgets, if set, come first (TR.withHealth). `save` = the user typed it.
  let healthSeq = 0;
  async function refreshHealth(f, typed, opts = QUICK, save = true) {
    if (opts.source === "quick") FA.store.set("budget", typed);
    else if (save) TR.setTypedBudget(f, typed);
    const seq = ++healthSeq;
    const tmp = await TR.withHealth({ health: f.health }, inputRows(opts), budgetsFor(opts), typed);
    if (seq !== healthSeq) return;                                           // a newer budget is on its way
    f.health = tmp.health; f.healthBudget = tmp.healthBudget;
    if (opts.source === "quick") FA.store.set("forecast", f);
    const box = document.getElementById("healthBody");
    if (box) box.innerHTML = healthHtml(f);
  }

  function renderResults(f, opts = QUICK) {
    const el = opts.el || document.getElementById("resultsBody");
    const tracker = opts.source === "tracker";
    const rows = inputRows(opts);
    const sav = f.savings;
    const cmp = { higher: ["warning", "trending_up", "bad"], lower: ["success", "trending_down", "good"], similar: ["info", "trending_flat", "flat"] }[f.compare.direction];
    const e = f.explanation;
    const riskTone = f.risk ? { High: "bad", Moderate: "flat", Low: "good" }[f.risk.level] : "";
    el.innerHTML = `
      <h2 class="section-title" id="resultsTitle">${icon("insights")}Your forecast for ${esc(f.month_label)}</h2>
      ${tracker ? `<p class="lead-note">Worked out automatically from your monthly totals:
        ${esc(rows[0].month)} – ${esc(rows[rows.length - 1].month)} (${rows.length} complete months: ${esc(opts.sourcesText || "")}).
        ${esc(f.month_label)} itself is not an input, because it is not over yet.</p>` : FA.demoBanner()}
      ${[...f.warnings, ...(opts.warnings || [])].map((w) => FA.alertBox("warning", esc(w))).join("")}
      ${answerHtml(f)}

      <section class="card summary" aria-labelledby="predLabel">
        <div class="summary-main">
          <div class="eyebrow" id="predLabel">Predicted spending for ${esc(f.month_label)}</div>
          <div class="big-number">${money(f.prediction)}</div>
          <div class="summary-band">${FA.bandSpark(f.spend, f)}</div>
          <div class="range-line">Likely range: <strong>${money(f.low)} – ${money(f.high)}</strong></div>
          <span class="caption">The model's estimates for you mostly fall in this range. The wider it is, the less certain the forecast.</span>
          <div id="rangeBar">${rangeBar(f)}</div>
          <div class="summary-facts">
            <div class="fact"><span>Your usual spending</span><b>${money(f.recent_avg)}</b><br>
              ${FA.delta(f.compare.direction === "similar" ? "next month: similar" : `next month: ${f.compare.direction}`, cmp[2], cmp[1])}
              <span class="caption">Average of your last 3 months.</span></div>
            <div class="fact"><span>Left over after spending</span><b class="${sav.savings < 0 ? "neg-text" : ""}">${money(sav.savings)}</b><br>
              ${sav.rate === null ? FA.delta("no income entered", "flat") : FA.delta(`${pct(sav.rate)} of income`, sav.savings >= 0 ? "good" : "bad")}
              <span class="caption">Your latest income minus the prediction.</span></div>
            ${f.risk ? `<div class="fact"><span>Chance of a spending jump</span><b>${pct(f.risk.probability)}</b><br>
              ${FA.delta(`${f.risk.level.toLowerCase()} chance`, riskTone, { High: "warning", Moderate: "remove", Low: "check" }[f.risk.level])}
              <span class="caption">Chance you spend more than 10% above your usual amount.</span></div>` : ""}
          </div>
        </div>
        <div class="summary-side">
          <h3 class="card-title" style="margin-bottom:4px">${icon("account_balance_wallet")}Budget check</h3>
          <span class="caption" style="margin:0 0 14px">Have a budget in mind? Type it in to see whether it is realistic.</span>
          ${FA.moneyInput({ id: "budgetAmount", label: `Your planned budget for ${f.month_label}`, placeholder: "e.g. 2300", step: 50 })}
          ${opts.budgetNote ? `<span class="caption">${opts.budgetNote}</span>` : ""}
          <div id="budgetOut" aria-live="polite">
            <div class="risk empty">${icon("edit")}<div><b>Enter a budget</b><p>See how likely you are to stay within it.</p></div></div>
          </div>
          <div class="risk-scale-label" aria-hidden="true">Where your budget lands:</div>
          <div class="risk-scale" id="riskScale" aria-hidden="true">${RISK_LEVELS.map(([t, l]) => `<span data-tone="${t}">${l}</span>`).join("")}</div>
        </div>
      </section>
      ${!f.defaults_note ? "" : tracker
        ? [rows[rows.length - 1].balance === null || rows[rows.length - 1].balance === undefined
            ? `<div class="note">${icon("info")}<span>No current account balance is saved, so the bank data's typical balance was used.
              <a href="/settings">Add your balance in Settings</a> to make the forecast a little more personal.</span></div>` : "",
          rows[rows.length - 1].transactions === null
            ? `<div class="note">${icon("info")}<span>${esc(rows[rows.length - 1].month)} comes from your starting history, so its number of
              transactions is not known and the bank data's typical number was used.</span></div>` : ""].join("")
        : `<div class="note">${icon("info")}<span>You left the optional details empty, so typical values were used for them.
        See <em>How is this worked out?</em> below.</span></div>`}

      <section class="card" id="resultTabs" aria-label="Forecast details">
        <div class="tabs">
          <button class="on" data-tab="trend"><span class="ms" aria-hidden="true">show_chart</span>Trend</button>
          <button data-tab="savings"><span class="ms" aria-hidden="true">savings</span>Savings</button>
          <button data-tab="health"><span class="ms" aria-hidden="true">health_and_safety</span>Health</button>
          <button data-tab="goal"><span class="ms" aria-hidden="true">flag</span>Goal</button>
          <button data-tab="why"><span class="ms" aria-hidden="true">psychology</span>Why this number?</button>
          <button data-tab="whatif"><span class="ms" aria-hidden="true">tune</span>What if?</button>
        </div>

        <div class="tab-panel on" data-tab="trend">
          <p class="panel-q">How does next month compare with your past months?</p>
          <span class="caption">Your past spending (solid line), next month's prediction (dashed line, diamond) and its likely range (shaded bar).</span>
          <div class="chart-box"><canvas id="trendChart"></canvas></div>
          ${f.high_income_note ? `<div class="note" style="margin-top:12px">${icon("info")}Your income is much higher than your
            spending. In the bank data the model learned from, people spent almost all of their income, so the model may expect
            your spending to rise towards your income.</div>` : ""}
        </div>

        <div class="tab-panel" data-tab="savings">
          <p class="panel-q">How much of your income will you keep?</p>
          <span class="caption">Assumes your income in ${esc(f.month_label)} is the same as in ${esc(sav.latest_label)} (${money(sav.income)}).</span>
          <div class="grid g-23">
            <div class="card flat">
              <h3 class="card-title">${icon("speed")}Savings rate</h3>
              <div class="gauge"><canvas id="savGauge"></canvas><div class="gauge-center"><b id="savValue"></b><span id="savLabel"></span></div></div>
              <span class="caption" style="text-align:center">A full gauge means keeping 40% or more of your income. 20% is a common goal.</span>
            </div>
            <div class="grid">
              ${FA.kpi({ icon: "savings", color: "green", label: `Left over in ${f.month_label}`, value: money(sav.savings),
                note: "income minus predicted spending" })}
              ${FA.kpi({ icon: "swap_vert", color: "amber", label: "Could be anywhere between", value: `${money(sav.low)} and ${money(sav.high)}`,
                small: true, note: "depending on where spending lands in the likely range" })}
            </div>
          </div>
          <div style="margin-top:16px">${sav.income <= 0
            ? FA.alertBox("info", `Your income for ${esc(sav.latest_label)} was RM 0, so there is no savings rate to show.`)
            : sav.savings >= 0
              ? FA.alertBox("success", `You're likely to save about <strong>${money(sav.savings)}</strong> (${pct(sav.rate)} of your income) in ${esc(f.month_label)}.`, "savings")
              : FA.alertBox("error", `You're likely to spend about <strong>${money(-sav.savings)} more than your income</strong> in ${esc(f.month_label)}.`, "money_off")}</div>
        </div>

        <div class="tab-panel" data-tab="health"><div id="healthBody">${healthHtml(f)}</div></div>

        <div class="tab-panel" data-tab="goal"><div id="goalBody"></div></div>

        <div class="tab-panel" data-tab="why">
          <p class="panel-q">Why this number?</p>
          <span class="caption">The model starts from an average and adjusts it using your own numbers. These made the biggest difference:</span>
          <ol class="steps-sum">
            <li class="start"><span class="reason-icon base">${icon("flag")}</span>
              <div><strong>Starting point:</strong> the average prediction across all bank customers, scaled to your amounts</div>
              <span class="amt base">${money(e.typical)}</span></li>
            ${e.reasons.map((r) => `<li><span class="reason-icon ${r.effect >= 0 ? "up" : "down"}">${icon(r.effect >= 0 ? "arrow_upward" : "arrow_downward")}</span>
              <div><span class="sr-only">${r.effect >= 0 ? "Raised the prediction: " : "Lowered the prediction: "}</span>${esc(r.sentence)}</div>
              <span class="amt ${r.effect >= 0 ? "up" : "down"}">${signed(r.effect)}</span></li>`).join("")}
            <li><span class="reason-icon base">${icon("more_horiz")}</span><div>All your other numbers together</div>
              <span class="amt ${Math.round(e.other) === 0 ? "base" : e.other > 0 ? "up" : "down"}">${signed(e.other)}</span></li>
            <li class="total"><span class="reason-icon base">${icon("equal")}</span><div>Your prediction for ${esc(f.month_label)}</div>
              <span class="amt base">${money(f.prediction)}</span></li>
          </ol>
        </div>

        <div class="tab-panel" data-tab="whatif">
          <p class="panel-q">What if things had been different?</p>
          <span class="caption">Pick a change and see how the forecast for ${esc(f.month_label)} moves. The change is applied to
            <strong>each of your last 3 months</strong>.</span>
          <div class="sentence">
            <span>What if my</span>
            <div class="seg" id="wiWhat" aria-label="Change my"><button class="on" data-v="spend">spending</button><button data-v="income">income</button></div>
            <span>had been</span>
            <div class="seg" id="wiDir" aria-label="Direction"><button class="on" data-v="-1">less</button><button data-v="1">more</button></div>
            <span>by</span>
            ${FA.moneyInput({ id: "wiAmount", label: "", value: 300, step: 50 })}
            <span>a month?</span>
          </div>
          <div id="wiOut" aria-live="polite"></div>
          <div class="note" style="margin-top:12px">${icon("info")}Why does income matter more than spending? In the bank data
            the model learned from, people spent almost all of their income, so recent income turned out to be the best predictor of
            next month's spending. The model is re-run with the same scale as your original prediction.</div>
        </div>
      </section>

      ${tracker ? `<div class="next-step">
        <div><b>Next: set a limit for each category</b><span>Budgets can be suggested from this forecast, and show how ${esc(f.month_label)} is going.</span></div>
        <a class="btn btn-primary" href="/budgets">${icon("donut_small")}Open budgets</a>
      </div>` : `<div class="next-step">
        <div><b>Next: see where your money goes</b><span>Record what you spend on Transactions, and Insights shows it by category such as food, bills and transport.</span></div>
        <a class="btn btn-primary" href="/transactions">${icon("receipt_long")}Open Transactions</a>
      </div>`}

      <details class="extra howto">
        <summary>${icon("science")}<span>How is this worked out?</span></summary>
        <ul class="insights">
          <li><strong>Prediction:</strong> a Random Forest (200 decision trees) learned from about 4,500 real bank accounts. Your RM amounts are
            rescaled to the bank data's level, and the result is converted back to RM.</li>
          <li><strong>Likely range:</strong> 10th to 90th percentile of the 200 decision trees in the Random Forest.</li>
          ${f.risk ? `<li><strong>Chance of a spending jump:</strong> chance that your spending in ${esc(f.month_label)} is more than 10% above your
            recent 3-month average. Estimated by a separate classification model (${esc(f.risk.model)}) trained on the same bank data.</li>` : ""}
          <li><strong>Why this number?</strong> SHAP (TreeExplainer), which splits a prediction into the contribution of each input.</li>
          ${tracker ? `<li><strong>Monthly totals:</strong> a month with logged transactions uses them: spending = all expenses added up,
            income = all income added up, number of transactions = the number of expenses. A month without transactions uses your
            starting history (the totals you typed in), and its number of transactions is not known. A month with neither counts as RM 0,
            like the training data. Only these monthly totals are sent to the server; single transactions stay on this device.</li>
            <li><strong>Balance:</strong> ${opts.end ? `end of ${esc(rows[rows.length - 1].month)} = balance today − money in this month + money out
              this month = ${TR.money2(opts.end.raw)}${opts.end.clipped ? " (below 0, so RM 0 was used)" : ""}.` : "not saved in Settings, so the typical balance was used."}</li>` : ""}
          ${f.defaults_note ? `<li><strong>Optional details:</strong> ${esc(f.defaults_note)}</li>` : ""}
        </ul>
      </details>
      <div class="note boxed">${icon("warning")}<span><strong>Limitations:</strong> this is an estimate based on your past
        spending pattern, not a guaranteed amount. The model was trained on Czech bank data from the 1990s (amounts in CZK) and your
        numbers are rescaled to match it, so treat the result as a rough guide. It is for financial awareness only and is not
        financial advice.</span></div>`;

    FA.historyChart("trendChart", f.months, f.spend, f);
    const s = FA.gauge("savGauge", sav.rate);
    document.getElementById("savValue").textContent = sav.rate === null ? "–" : pct(sav.rate);
    const sl = document.getElementById("savLabel"); sl.textContent = s.label; sl.style.color = s.css;
    FA.bindTabs(document.getElementById("resultTabs"));
    document.getElementById("wiAmount").setAttribute("aria-label", "Amount per month (RM)");
    FA.bindSteppers(el);
    bindWhatIf(f, opts);
    bindBudget(f, opts);
    bindGoal(f);
    // a budget typed earlier in this tab (Quick forecast), or for From my transactions the category budgets added up,
    // else the amount typed for this month. Its input event also re-scores the Health tab; with nothing to fill in, the
    // score is still checked once, because category budgets set on the Budgets page count too.
    const budget = tracker ? opts.budget : FA.store.get("budget");
    if (!tracker) shownQuick = f;
    if (isNum(budget)) {
      const input = document.getElementById("budgetAmount");
      input.value = budget;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else refreshHealth(f, null, opts, false);
    const tab = new URLSearchParams(location.search).get("tab");   // e.g. the dashboard's "See the breakdown"
    if (["trend", "savings", "health", "goal", "why", "whatif"].includes(tab)) {
      document.querySelector(`#resultTabs .tabs button[data-tab="${tab}"]`).click();
    }
  }

  // ------------------------------------------------------------ savings goal (Goal tab)
  // The goal is kept on this device (IndexedDB, key "goal") and worked out here in the browser with Tracker.validateGoal /
  // goalProjection (the same rules as spending_core.py). It is never sent to the server.
  const GOAL_FIELDS = { name: "goalName", target: "goalTarget", saved: "goalSaved", month: "goalMonth" };
  const ml = (m) => TR.T.monthLabel(m, true);

  function goalFormHtml(goal, fm) {
    const months = TR.T.goalMonths(fm);
    const list = (goal && goal.month && !months.includes(goal.month) ? [goal.month] : []).concat(months);
    const field = (key, label, input, hint = "") => `<div class="field"><label for="${GOAL_FIELDS[key]}">${label}</label>${input}
      ${hint ? `<span class="caption">${hint}</span>` : ""}<div class="field-error" id="${GOAL_FIELDS[key]}-err"></div></div>`;
    const money = (key, value, ph) => `<div class="money"><span class="cur" aria-hidden="true">RM</span><input id="${GOAL_FIELDS[key]}" type="text"
      inputmode="decimal" autocomplete="off" placeholder="${ph}" value="${value ?? ""}" aria-describedby="${GOAL_FIELDS[key]}-err"></div>`;
    return `<form class="goal-form" id="goalForm" novalidate>
      ${field("name", "Goal name", `<div class="cell text"><input id="goalName" type="text" autocomplete="off" placeholder="e.g. New laptop"
        value="${esc(goal?.name ?? "")}" aria-describedby="goalName-err"></div>`, `Up to ${TR.T.GOAL_NAME_MAX} characters.`)}
      ${field("target", "Target amount", money("target", goal?.target, "e.g. 2000"))}
      ${field("saved", "Already saved <em>(optional)</em>", money("saved", goal ? goal.saved : "", "0"), "Leave empty for RM 0.")}
      ${field("month", "Target month", `<div class="cell select"><select id="goalMonth" aria-describedby="goalMonth-err">
        <option value="">Choose a month</option>${list.map((m) => `<option value="${m}" ${goal?.month === m ? "selected" : ""}>${ml(m)}</option>`).join("")}
        </select></div>`, `After ${ml(fm)}, up to ${TR.T.GOAL_MAX_MONTHS} months ahead.`)}
      <div class="btn-row">
        <button class="btn btn-primary" type="submit">${icon("check")}${goal ? "Update goal" : "Save goal"}</button>
        ${goal ? `<button class="btn btn-ghost" type="button" id="goalDelete">${icon("delete")}Delete goal</button>` : ""}
      </div>
      <div id="goalFormMsg" aria-live="polite"></div>
    </form>`;
  }

  function goalOutHtml(f, r) {
    if (!r) return `<div class="risk empty">${icon("flag")}<div><b>No savings goal yet</b>
      <p>Fill in the form to see whether you are likely to reach it, based on this forecast.</p></div></div>`;
    if (r.errors) return `<div class="risk error">${icon("error", "fill")}<div><b>Your goal needs updating.</b>
      <p>${Object.values(r.errors).map(esc).join(" ")} Change it above and save it again.</p></div></div>`;
    const g = r.goal, p = r.proj, m = p.monthly, fm = r.forecastMonth, tm = r.targetMonth;
    const s = TR.GOAL_STATUS[p.status];
    const lastSaving = ml(TR.T.addMonths(tm, -1));
    const plural = (n) => `${n} month${n === 1 ? "" : "s"}`;
    let msg;
    if (p.remaining <= 0) msg = `You have already saved the full ${money(g.target)}.`;
    else if (p.status === "On track") msg = `At the predicted saving of ${money(m.expected)} a month you would have about
      <strong>${money(p.projected.expected)}</strong> by the start of ${ml(tm)}, enough for your ${money(g.target)} target.`;
    else if (p.status === "At risk") msg = `At the predicted saving you would have about <strong>${money(p.projected.expected)}</strong> by the start of
      ${ml(tm)}, short of ${money(g.target)}. You would reach it only if your spending stays near the low end of the likely range
      (saving ${money(m.optimistic)} a month).`;
    else msg = `Even if your spending stays at the low end of the likely range, you would have about <strong>${money(p.projected.optimistic)}</strong>
      by the start of ${ml(tm)}, short of ${money(g.target)}.`;
    if (p.cannot_reach) msg = `<strong>This goal cannot be reached at the current predicted spending:</strong> you are predicted to spend
      ${m.expected < 0 ? `${money(-m.expected)} more than your income` : "all of your income"} in ${esc(f.month_label)}, so nothing is left to save. ` + msg;
    const share = g.target > 0 ? Math.min(g.saved / g.target, 1) : 0;
    const row = (name, what, k) => `<tr><th scope="row">${name}</th><td>${what}</td><td class="num">${money(m[k])}</td>
      <td class="num">${money(p.projected[k])}</td><td>${p.reaches[k] ? `${icon("check_circle", "fill")} Yes` : `${icon("cancel")} No`}</td></tr>`;
    return `
      <div class="risk ${s.tone}">${icon(s.icon, "fill")}<div><b>${esc(p.status)}${p.cannot_reach ? " · cannot be reached at the predicted spending" : ""}</b>
        <p>${esc(g.name)}: ${money(g.target)} by the start of ${ml(tm)}.</p><p>${msg}</p></div></div>
      <div class="goal-progress">
        <div class="progress-label"><span><strong>${money(g.saved)}</strong> of ${money(g.target)} saved so far</span><span>${pct(share)}</span></div>
        <div class="progress ${share >= 1 ? "done" : ""}" role="progressbar" aria-label="Already saved" aria-valuemin="0" aria-valuemax="100"
          aria-valuenow="${Math.round(share * 100)}"><i style="width:${share * 100}%"></i></div>
      </div>
      <div class="table-wrap" style="margin-top:16px"><table class="data goal-table">
        <caption class="sr-only">Monthly saving and projected savings for the three cases</caption>
        <thead><tr><th>Case</th><th>Spending each month</th><th class="num">Monthly saving</th><th class="num">Saved by start of ${TR.T.monthLabel(tm)}</th><th>Reaches target?</th></tr></thead>
        <tbody>${row("Expected", `predicted ${money(f.prediction)}`, "expected")}${row("Pessimistic", `high end ${money(f.high)}`, "pessimistic")}${row("Optimistic", `low end ${money(f.low)}`, "optimistic")}</tbody>
      </table></div>
      <span class="caption">Monthly saving = your latest income (${money(f.savings.income)}) minus the spending in that column.
        Projected = already saved + monthly saving × ${plural(p.months_left)}, never less than what you have already saved.</span>
      <div class="grid g-3 goal-facts">
        ${FA.kpi({ icon: "calendar_month", label: "Needed each month", value: money(p.required),
          note: `(${money(g.target)} − ${money(g.saved)}) ÷ ${plural(p.months_left)}` })}
        ${FA.kpi({ icon: "hourglass_top", color: "amber", label: "Months needed at the expected saving",
          value: p.months_needed === null ? "Not possible" : plural(p.months_needed),
          note: p.months_needed === null ? "the predicted saving is RM 0 or less" : p.months_needed === 0 ? "already reached"
            : `by the start of ${ml(TR.T.addMonths(fm, p.months_needed))}` })}
        ${FA.kpi({ icon: "trending_down", color: "green", label: "Gap per month", value: money(p.gap),
          note: p.gap > 0 ? "needed each month − expected saving" : "none: the expected saving is enough" })}
      </div>
      ${p.gap > 0 ? `<div class="goal-gap">${FA.alertBox("info", `Spending <strong>${money(p.gap)} less per month</strong> than predicted would put you
          on track: you need ${money(p.required)} a month and are predicted to ${m.expected > 0 ? `save ${money(m.expected)}`
          : m.expected === 0 ? "save nothing" : `spend ${money(-m.expected)} more than your income`}.`, "lightbulb")}
        <button class="btn" type="button" data-goal-whatif="${Math.round(p.gap)}">${icon("tune")}See lower spending in What if?</button>
        <span class="caption">The gap is simple arithmetic on the forecast. What if? re-runs the model as if each of your last 3 months had
          ${money(p.gap)} less spending, to show how the prediction itself responds.</span></div>` : ""}
      <h3 class="card-title" style="margin:20px 0 4px">${icon("show_chart")}Projected savings to ${ml(tm)}</h3>
      <span class="caption">Amount saved at the start of each month: ${ml(fm)} is what you have saved now. The shaded band runs from the
        pessimistic to the optimistic case; the long-dashed line is your target.</span>
      <div class="chart-box"><canvas id="goalChart"></canvas></div>
      <div class="note boxed" style="margin-top:12px">${icon("warning")}<span><strong>Assumption:</strong> the model predicts only one month ahead
        (${esc(f.month_label)}). This projection assumes that every month from ${ml(fm)} to ${lastSaving} (${plural(p.months_left)}) saves the same
        as ${ml(fm)}: your latest income minus the predicted spending (or the ends of the likely range for the pessimistic and optimistic
        cases). The model is not run again for later months, and your income, prices and habits may change, so treat this as a rough
        guide. It is for financial awareness only and is not financial advice.</span></div>`;
  }

  async function bindGoal(f) {
    const body = document.getElementById("goalBody");
    if (!body) return;
    const fm = TR.T.monthFromLabel(f.month_label);
    let goal = null;
    try { goal = await FDB.get("goal", null); } catch (e) { /* storage blocked: the form still works for this visit */ }
    const $ = (id) => document.getElementById(id);
    function setErrors(errors = {}) {
      Object.entries(GOAL_FIELDS).forEach(([k, id]) => {
        const input = $(id), msg = errors[k] || "";
        $(`${id}-err`).textContent = msg;
        input.closest(".money, .cell").classList.toggle("invalid", !!msg);
        if (msg) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
      });
    }
    function draw() {
      body.innerHTML = `<p class="panel-q">Will you reach your savings goal?</p>
        <span class="caption">Set a goal and Fynex checks it against the forecast for ${esc(f.month_label)}. Your goal is kept on this device
          only and is never sent to the server.</span>
        <div class="goal-grid"><div class="card flat">${goalFormHtml(goal, fm)}</div><div id="goalOut" aria-live="polite"></div></div>`;
      const r = TR.goalResult(f, goal);
      $("goalOut").innerHTML = goalOutHtml(f, r);
      if (r && r.errors) setErrors(r.errors);
      if (r && r.proj) FA.goalChart("goalChart", TR.T.monthsBetween(fm, r.targetMonth).map((m) => TR.T.monthLabel(m)), r.proj.path, r.goal.target);
      $("goalForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = { name: $("goalName").value, target: $("goalTarget").value, saved: $("goalSaved").value, month: $("goalMonth").value };
        const v = TR.T.validateGoal(input, fm);
        if (v.errors) {
          setErrors(v.errors);
          const n = Object.keys(v.errors).length;
          $("goalFormMsg").innerHTML = FA.alertBox("error", `Please check the ${n === 1 ? "field" : `${n} fields`} marked below. Nothing was saved.`);
          $(GOAL_FIELDS[Object.keys(GOAL_FIELDS).find((k) => v.errors[k])]).focus();
          return;
        }
        try { await TR.saveGoal(v.value); } catch (err) { FA.toast(`Could not save: ${err.message}`, "error"); return; }
        goal = v.value; draw();
        FA.toast(`Goal saved: ${goal.name}`);
        $("goalOut").scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      Object.values(GOAL_FIELDS).forEach((id) => $(id).addEventListener("input", () => {
        $(`${id}-err`).textContent = ""; $(id).closest(".money, .cell").classList.remove("invalid"); $(id).removeAttribute("aria-invalid");
      }));
      $("goalDelete")?.addEventListener("click", async () => {
        const ok = await TR.confirmDialog({ title: "Delete your savings goal?", danger: true, confirmText: "Delete goal",
          body: `<p>This removes “${esc(goal.name)}” from this device.</p>` });
        if (!ok) return;
        await TR.deleteGoal(); goal = null; draw(); FA.toast("Goal deleted");
      });
      body.querySelector("[data-goal-whatif]")?.addEventListener("click", (e) => {
        document.querySelector('#wiWhat button[data-v="spend"]').click();
        document.querySelector('#wiDir button[data-v="-1"]').click();
        const a = $("wiAmount"); a.value = e.currentTarget.dataset.goalWhatif; a.dispatchEvent(new Event("input", { bubbles: true }));
        const tab = document.querySelector('#resultTabs .tabs button[data-tab="whatif"]');
        tab.click(); tab.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    draw();
  }

  // ------------------------------------------------------------ what-if
  function bindWhatIf(f, opts = QUICK) {
    const segVal = (id) => document.querySelector(`#${id} button.on`).dataset.v;
    FA.bindSeg(document.getElementById("wiWhat"), run);
    FA.bindSeg(document.getElementById("wiDir"), run);
    let timer;
    document.getElementById("wiAmount").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 350); });

    async function run() {
      const out = document.getElementById("wiOut");
      const amount = parseFloat(document.getElementById("wiAmount").value) || 0;
      const column = segVal("wiWhat"), dir = +segVal("wiDir");
      if (amount <= 0) { out.innerHTML = FA.alertBox("info", "Enter an amount to see how the prediction changes.", "edit"); return; }
      out.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Re-running the model...</div>`;
      const r = await FA.api("/api/whatif", { rows: inputRows(opts), column, change: dir * amount });
      if (!r.ok) { out.innerHTML = FA.errorList(r.errors); return; }
      const w = r.data;
      const what = column === "spend" ? "spending" : "income";
      const verb = column === "spend" ? "Spending" : "Earning";
      const word = dir < 0 ? "less" : "more";
      out.innerHTML = `
        ${dir < 0 && amount > w.recent_min ? `<div class="note" style="margin-bottom:10px">${icon("info")}Amounts can't go below RM 0, so months under ${money(amount)} are set to RM 0.</div>` : ""}
        <div class="grid g-3">
          ${FA.kpi({ icon: column === "spend" ? "shopping_cart" : "account_balance_wallet", label: `Average ${what}, last 3 months`,
            value: money(w.new_avg), deltaHtml: FA.changeBadge(dir * amount, "RM", column === "income") })}
          ${FA.kpi({ icon: "online_prediction", color: "amber", label: `New prediction for ${f.month_label}`, value: money(w.new_prediction),
            deltaHtml: FA.changeBadge(w.diff, "RM", false) })}
          ${FA.kpi({ icon: "savings", color: "green", label: "New projected savings", value: money(w.new_savings),
            deltaHtml: FA.changeBadge(w.savings_diff, "RM", true) })}
        </div>
        <div style="margin-top:12px">${Math.abs(w.diff) < 1
          ? FA.alertBox("info", `${verb} ${money(amount)} ${word} per month would hardly change the prediction.`, "trending_flat")
          : FA.alertBox("info", `${verb} ${money(amount)} ${word} per month would make the prediction for ${esc(f.month_label)}
             <strong>${money(Math.abs(w.diff))} ${w.diff < 0 ? "lower" : "higher"}</strong> (about <strong>${pct(Math.abs(w.diff) / amount)}</strong>
             of the change per month).`, w.diff < 0 ? "trending_down" : "trending_up")}</div>`;
    }
    run();
  }

  // ------------------------------------------------------------ budget check (shown at the top, next to the prediction)
  function bindBudget(f, opts = QUICK) {
    let timer;
    const scale = document.getElementById("riskScale");
    const setScale = (tone) => scale.querySelectorAll("span").forEach((s) => {
      const on = s.dataset.tone === tone; s.classList.toggle("on", on); s.classList.toggle(s.dataset.tone, on);
    });
    document.getElementById("budgetAmount").addEventListener("input", (e) => {
      clearTimeout(timer);
      const typedByUser = e.isTrusted;                     // not the amount filled in when the page draws
      timer = setTimeout(async () => {
        const out = document.getElementById("budgetOut");
        const amount = parseFloat(e.target.value);
        if (isNaN(amount)) {
          out.innerHTML = `<div class="risk empty">${icon("edit")}<div><b>Enter a budget</b><p>See how likely you are to stay within it.</p></div></div>`;
          setScale(null); document.getElementById("rangeBar").innerHTML = rangeBar(f);
          refreshHealth(f, null, opts, typedByUser);
          return;
        }
        const r = await FA.api("/api/budget", { amount, low: f.low, prediction: f.prediction, high: f.high });
        if (!r.ok) { out.innerHTML = FA.errorList(r.errors); return; }
        refreshHealth(f, amount, opts, typedByUser);
        const ic = { error: "dangerous", warning: "warning", info: "thumb_up", success: "verified" }[r.data.tone];
        out.innerHTML = `<div class="risk ${r.data.tone}">${icon(ic, "fill")}<div><b>${esc(r.data.level)}.</b>
          <p>${esc(r.data.text)}</p><p>Budget ${money(amount)} vs likely range ${money(f.low)} – ${money(f.high)} (predicted ${money(f.prediction)}).</p></div></div>`;
        setScale(r.data.tone);
        document.getElementById("rangeBar").innerHTML = rangeBar(f, amount);
      }, 300);
    });
  }

  // ------------------------------------------------------------ From my transactions
  const params = new URLSearchParams(location.search);
  const mode = params.get("quick") === "1" || params.get("mine") === "1" || params.get("demo") === "1"
    || ["#input", "#results"].includes(location.hash) ? "quick" : "tracker";
  document.getElementById(mode === "quick" ? "srcQuick" : "srcTracker").setAttribute("aria-current", "page");
  document.getElementById(mode === "quick" ? "quickMode" : "trackerView").classList.remove("hidden");

  /** The starting-history form, focused and scrolled to when the address ends in #start. */
  function mountHistory(box, st) {
    const slot = box.querySelector("#histSlot");
    if (!slot) return;
    slot.innerHTML = HIST.formHtml(st, { id: "start" });
    HIST.bind(slot, st);
    box.querySelectorAll("[data-start-history]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault(); history.replaceState(null, "", "#start"); focusHistory();
    }));
  }
  function focusHistory() {
    const card = document.getElementById("start");
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
    const inputs = [...card.querySelectorAll("input")];
    (inputs.find((i) => !i.value) || inputs[0] || card).focus({ preventScroll: true });
  }

  async function renderTracker() {
    const box = document.getElementById("trackerView");
    let st;
    try { st = await TR.load(); } catch (err) { box.innerHTML = FA.alertBox("error", esc(err.message)); return; }
    const top = TR.demoBanner(st) + TR.alertsHtml(st);
    if (!st.hasData) {                                     // first use: the starting-history step
      box.innerHTML = `<section class="card start-intro" aria-labelledby="noTx">
        <div class="start-steps">
          <div><span class="step-no">1</span><div><h2 id="noTx">Enter your past months</h2>
            <p class="muted">Total spending and income for the last ${T_MIN()} months or more (up to ${TR.T.HISTORY_MONTHS}). Your forecast for
            ${esc(TR.T.monthLabel(TR.T.monthOf(st.today), true))} appears as soon as you save.</p></div></div>
          <div><span class="step-no">2</span><div><h3>Log transactions as you go</h3>
            <p class="muted">From then on, each month with transactions uses them, and the forecast updates by itself.</p></div></div>
        </div>
        <div class="btn-row">
          <a class="btn" href="/transactions">${icon("add")}Add transactions instead</a>
          <button class="btn" type="button" id="fcDemo">${icon("science")}Load demo data</button>
          <a class="btn btn-ghost" href="/forecast?quick=1#input">${icon("edit_note")}Quick forecast (manual entry)</a></div></section>
        <div id="histSlot"></div>`;
      mountHistory(box, st);
      document.getElementById("fcDemo").addEventListener("click", async (e) => {
        e.target.disabled = true; const n = await TR.loadDemo(); FA.toast(`Loaded ${n} demo transactions`);
      });
      if (location.hash === "#start") focusHistory();
      return;
    }
    if (!st.status.ready) {
      box.innerHTML = top + TR.statusHtml(st) + `<div id="histSlot"></div>` + TR.thisMonthHtml(st, null) + TR.sourcesHtml(st, { editHref: "#start" });
      TR.bindDemoButtons(box); TR.bindSources(box);
      mountHistory(box, st);
      if (location.hash === "#start") focusHistory();
      return;
    }
    if (!box.querySelector("#trackerResults")) box.innerHTML = top + FA.skeleton("Running the model...", ["row", "hero", "row"]);
    const fr = await TR.forecast(st);
    if (!fr.ok) { box.innerHTML = top + FA.errorList(fr.errors); TR.bindDemoButtons(box); return; }
    const f = fr.data;
    const typed = TR.typedBudget(f);
    await TR.withHealth(f, fr.rows, st.budgets, typed);   // Budget fit: category budgets, else the Budget check, else none
    box.innerHTML = top + TR.thisMonthHtml(st, f) + `<div id="trackerResults" class="grid"></div>` + TR.sourcesHtml(st);
    TR.bindDemoButtons(box); TR.bindSources(box);
    const cats = TR.T.healthBudget(st.budgets, null);
    renderResults(f, { source: "tracker", el: document.getElementById("trackerResults"), rows: fr.rows, end: fr.end,
      warnings: TR.emptyMonthWarnings(st), budget: cats.amount ?? typed, budgets: st.budgets, sourcesText: TR.sourcesText(st),
      budgetNote: cats.amount === null ? "" : `Filled in with your category budgets added up (${cats.count} of ${TR.T.EXPENSE_CATEGORIES.length} categories).
        Change it to try another amount here; the Health Score keeps using your category budgets.` });
  }
  const T_MIN = () => TR.T.MIN_MONTHS;

  // ------------------------------------------------------------ start
  if (mode === "tracker") {
    TR.subscribe(renderTracker);                           // transactions changed (this tab or another): run it again
    renderTracker();
    return;
  }
  (async () => {
    // "Use my own numbers" (from the example banner): drop the example so the form starts empty
    if (new URLSearchParams(location.search).get("mine") === "1") {
      if (FA.clearDemo()) rows = emptyRows();
      history.replaceState(null, "", location.pathname + location.hash);
    }
    if (new URLSearchParams(location.search).get("demo") === "1" && !FA.store.get("forecast")) {
      await FA.loadDemo();
      rows = FA.store.get("forecastRows") || rows;
      FA.store.set("forecastInput", rows);
    }
    quickBudgets = await loadBudgets();
    TR.subscribe(async () => {                             // category budgets changed (here or in another tab)
      quickBudgets = await loadBudgets();
      if (shownQuick && document.getElementById("healthBody")) refreshHealth(shownQuick, FA.store.get("budget"), QUICK, false);
    });
    renderTable();
    updatePreview();
    const saved = FA.store.get("forecast");
    if (saved) renderResults(saved);
    views.start();                                         // saved result -> results view, otherwise the form
  })();
})();
