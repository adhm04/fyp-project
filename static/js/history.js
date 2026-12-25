/* Fynex - "Starting history" form (cold start), shared by the forecast page (first use) and Settings.
   The user types in total spending and income for up to 12 past months, so the forecast works straight away instead
   of after 6 months of logged transactions. The totals are saved on this device only (IndexedDB, settings key
   "history"); the rules are in Tracker.validateHistory and the merge with transactions in Tracker.monthlyTotals. */
"use strict";

const HIST = (() => {
  const T = window.Tracker;
  const { esc, icon, money } = FA;
  const { money2 } = TR;

  /** The form as HTML. Months newest first; each row shows whether that month already has transactions. */
  function formHtml(state, { id = "hist", title = "Starting history", intro = true } = {}) {
    const months = T.historyMonths(state.today, state.history).reverse();
    const info = Object.fromEntries(state.totals.complete.map((r) => [r.month, r]));
    const val = (v) => (v === undefined || v === null ? "" : Number.isInteger(v) ? String(v) : Number(v).toFixed(2));
    const row = (m) => {
      const h = state.history[m] || {}, r = info[m], name = T.monthLabel(m, true);
      const src = r && r.count > 0
        ? `<span class="tag soft">${r.count} transaction${r.count === 1 ? "" : "s"}</span>
           <span class="caption">${money2(r.tx.spend)} spent. ${r.source === "history" ? "Uses this starting history (your choice)." : "The forecast uses these."}</span>`
        : `<span class="muted">None</span>`;
      return `<tr data-month="${m}">
        <th scope="row">${esc(T.monthLabel(m))}</th>
        <td data-label="Spending (RM)"><div class="money"><span class="cur" aria-hidden="true">RM</span>
          <input type="text" inputmode="decimal" autocomplete="off" data-k="spending" value="${esc(val(h.spending))}" placeholder="Spending"
            aria-label="Spending in ${esc(name)} (RM)" aria-describedby="${id}-e-${m}"></div></td>
        <td data-label="Income (RM)"><div class="money"><span class="cur" aria-hidden="true">RM</span>
          <input type="text" inputmode="decimal" autocomplete="off" data-k="income" value="${esc(val(h.income))}" placeholder="Income"
            aria-label="Income in ${esc(name)} (RM)" aria-describedby="${id}-e-${m}"></div></td>
        <td class="hist-src" data-label="Transactions logged">${src}</td>
      </tr>
      <tr class="hist-err hidden" data-err="${m}"><td colspan="4"><div class="field-error" id="${id}-e-${m}" role="alert"></div></td></tr>`;
    };
    return `<section class="card hist-card" id="${id}" aria-labelledby="${id}Title" tabindex="-1">
      <h2 class="card-title" id="${id}Title">${icon("history")}${esc(title)}</h2>
      ${intro ? `<p class="card-sub">Type in your <strong>total spending and income</strong> for past months (up to ${T.HISTORY_MONTHS}), for example
        from your bank app. With ${T.MIN_MONTHS} complete months the forecast works straight away. Fill in the newest months first; leave
        older months empty if you do not know them.</p>` : ""}
      <form class="hist-form" novalidate>
        <div class="hist-wrap"><table class="hist-table">
          <caption class="sr-only">Starting history: spending and income per past month</caption>
          <thead><tr><th scope="col">Month</th><th scope="col">Spending (RM)</th><th scope="col">Income (RM)</th><th scope="col">Transactions logged</th></tr></thead>
          <tbody>${months.map(row).join("")}</tbody></table></div>
        <div class="hist-out" aria-live="polite"></div>
        <div class="hist-foot">
          <div class="hist-count" aria-live="polite"></div>
          <div class="btn-row">
            <button class="btn btn-primary" type="submit">${icon("save")}Save starting history</button>
            ${state.historyCount ? `<button class="btn btn-ghost" type="button" data-hist-clear>${icon("delete_sweep")}Clear starting history</button>` : ""}
          </div>
        </div>
        <p class="note" style="margin-top:12px">${icon("info")}<span>Spending = everything you spent that month; income = everything you received.
          0 is allowed. If a month also has logged transactions, the forecast uses the transactions (you can choose to keep your total instead).
          Saved on this device only, like your transactions.</span></p>
      </form>
    </section>`;
  }

  /** Read the form: [{ month, spending, income }] as typed. */
  function readInputs(root) {
    return [...root.querySelectorAll("tr[data-month]")].map((tr) => ({ month: tr.dataset.month,
      spending: tr.querySelector('[data-k="spending"]').value, income: tr.querySelector('[data-k="income"]').value }));
  }

  /** Show the errors from Tracker.validateHistory next to their months (or clear them). */
  function showErrors(root, errors = {}) {
    root.querySelectorAll("tr[data-month]").forEach((tr) => {
      const m = tr.dataset.month, e = errors[m] || {};
      const msgs = [e.spending && `Spending: ${e.spending}`, e.income && `Income: ${e.income}`, e.row].filter(Boolean);
      ["spending", "income"].forEach((k) => {
        const bad = !!(e[k] || e.row), input = tr.querySelector(`[data-k="${k}"]`);
        input.closest(".money").classList.toggle("invalid", bad);
        if (bad) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
      });
      const er = root.querySelector(`[data-err="${m}"]`);
      er.querySelector(".field-error").textContent = msgs.join(" ");
      er.classList.toggle("hidden", !msgs.length);
      tr.classList.toggle("has-err", !!msgs.length);
    });
  }

  /** Live count: how many complete months the forecast would have with what is typed now. */
  function updateCount(root, state) {
    const draft = {};
    readInputs(root).forEach((r) => {
      const s = T.parseAmount(r.spending, { allowZero: true }), i = T.parseAmount(r.income, { allowZero: true });
      if (!s.error && !i.error) draft[r.month] = { spending: s.value, income: i.value, useHistory: !!(state.history[r.month] || {}).useHistory };
    });
    // months with data (starting history or transactions); empty months in between do not count, because saving refuses them
    const totals = T.monthlyTotals(state.txs, state.today, draft), have = totals.complete.filter((r) => !r.empty).length;
    const ok = have >= T.MIN_MONTHS;
    root.querySelector(".hist-count").innerHTML = ok
      ? `${icon("check_circle", "fill")}<span><strong>${have} complete months</strong>: enough for a forecast (needs ${T.MIN_MONTHS})</span>`
      : `${icon("hourglass_top", "fill")}<span><strong>${have} of ${T.MIN_MONTHS}</strong> complete months: ${T.MIN_MONTHS - have} more needed</span>`;
    root.querySelector(".hist-count").dataset.ok = ok ? "1" : "";
  }

  /** Wire the form inside `root`: live count, save (validate, then store on this device) and clear. */
  function bind(root, state) {
    const form = root.querySelector(".hist-form");
    if (!form || form.dataset.bound) return;
    form.dataset.bound = "1";
    updateCount(form, state);
    form.addEventListener("input", (e) => {
      const tr = e.target.closest("tr[data-month]");
      if (tr && tr.classList.contains("has-err")) {           // clear this month's message while the user fixes it
        const er = form.querySelector(`[data-err="${tr.dataset.month}"]`);
        er.classList.add("hidden"); tr.classList.remove("has-err");
        tr.querySelectorAll(".money").forEach((m) => m.classList.remove("invalid"));
        tr.querySelectorAll("input").forEach((i) => i.removeAttribute("aria-invalid"));
      }
      form.dataset.dirty = "1";
      updateCount(form, state);
    });
    form.addEventListener("keydown", (e) => {                 // Enter moves down the column, like the Quick forecast
      if (e.key !== "Enter" || !e.target.matches("input[data-k]")) return;
      e.preventDefault();
      const rows = [...form.querySelectorAll("tr[data-month]")], i = rows.indexOf(e.target.closest("tr"));
      const next = rows[i + 1]?.querySelector(`[data-k="${e.target.dataset.k}"]`);
      if (next) next.focus(); else form.querySelector('button[type="submit"]').focus();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const out = form.querySelector(".hist-out");
      const r = T.validateHistory(readInputs(form), state.today, state.history, state.txs);
      if (r.errors) {
        showErrors(form, r.errors);
        out.innerHTML = FA.alertBox("error", `Please check ${r.count} month${r.count === 1 ? "" : "s"} marked below. Nothing was saved.`);
        form.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }
      showErrors(form, {});
      out.innerHTML = "";
      if (r.entered) await FDB.set("history", r.value); else await FDB.unset("history");
      form.dataset.dirty = "";
      FA.toast(r.entered ? `Starting history saved: ${r.entered} month${r.entered === 1 ? "" : "s"}` : "Starting history cleared", r.entered ? "success" : "info");
      TR.notify();
    });
    form.querySelector("[data-hist-clear]")?.addEventListener("click", async () => {
      const ok = await TR.confirmDialog({ title: "Clear your starting history?", confirmText: "Clear starting history", danger: true,
        body: `<p>This removes the totals you typed in for ${state.historyCount} month${state.historyCount === 1 ? "" : "s"} from this device.
          Your transactions, budgets and balance are kept.</p>` });
      if (!ok) return;
      await FDB.unset("history");
      FA.toast("Starting history cleared", "info");
      TR.notify();
    });
  }

  /** True while the form has typed changes that are not saved yet (pages then do not redraw it). */
  const isDirty = (root) => !!root?.querySelector(".hist-form")?.dataset.dirty;

  return { formHtml, bind, readInputs, isDirty };
})();
