/* Transactions page: add, edit and delete transactions (stored on this device, IndexedDB), and a list grouped
   by month with search and filters. Nothing on this page is sent to the server. */
"use strict";

(() => {
  const T = Tracker;
  const { esc, icon, money, signed } = FA;
  const { money2 } = TR;
  const $ = (id) => document.getElementById(id);
  const typeSeg = $("txType");
  let state = null, editing = null, confirmId = null;
  const FIRST_MONTHS = 2, MORE_MONTHS = 3;                // a long history opens with the newest months only
  let monthsShown = FIRST_MONTHS;

  // ------------------------------------------------------------ form
  const currentType = () => typeSeg.querySelector("button.on").dataset.v;
  function fillCategories(selected = "") {
    const cats = currentType() === "income" ? T.INCOME_CATEGORIES : T.EXPENSE_CATEGORIES;
    $("txCategory").innerHTML = `<option value="">Choose a category</option>` +
      cats.map((c) => `<option ${c === selected ? "selected" : ""}>${esc(c)}</option>`).join("");
  }
  FA.bindSeg(typeSeg, () => { fillCategories(); setError("category", ""); });

  const FIELDS = { amount: "txAmount", category: "txCategory", date: "txDate", note: "txNote" };
  function setError(field, message) {
    const input = $(FIELDS[field]);
    $(`${FIELDS[field]}-err`).textContent = message || "";
    input.closest(".money, .cell").classList.toggle("invalid", !!message);
    if (message) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
  }
  function showErrors(errors) { Object.keys(FIELDS).forEach((f) => setError(f, errors[f])); }

  function setToday() {
    const t = TR.today();
    $("txDate").max = t;
    if (!$("txDate").value) $("txDate").value = t;
  }

  function noteCount() {
    const n = [...$("txNote").value.trim()].length;
    const c = $("txNote-count");
    c.textContent = `${n} / ${T.NOTE_MAX} characters`;
    c.classList.toggle("over", n > T.NOTE_MAX);
  }
  $("txNote").addEventListener("input", () => { noteCount(); if ([...$("txNote").value.trim()].length <= T.NOTE_MAX) setError("note", ""); });
  ["txAmount", "txCategory", "txDate"].forEach((id) => $(id).addEventListener("input", () => {
    const field = Object.keys(FIELDS).find((k) => FIELDS[k] === id);
    if ($(`${id}-err`).textContent) setError(field, "");
  }));

  function startEdit(t) {
    editing = t;
    typeSeg.querySelector(`button[data-v="${t.type}"]`).click();
    fillCategories(t.category);
    $("txAmount").value = String(t.amount);
    $("txDate").value = t.date;
    $("txNote").value = t.note || "";
    noteCount(); showErrors({});
    $("formTitleText").textContent = "Edit transaction";
    $("formIcon").textContent = "edit";
    $("txSubmit").innerHTML = `${icon("check")}Save changes`;
    $("txCancel").classList.remove("hidden");
    $("txForm").scrollIntoView({ behavior: "smooth", block: "center" });
    $("txAmount").focus({ preventScroll: true });
  }
  function stopEdit() {
    editing = null;
    $("formTitleText").textContent = "Add expense or income";
    $("formIcon").textContent = "add_circle";
    $("txSubmit").innerHTML = `${icon("add")}Add transaction`;
    $("txCancel").classList.add("hidden");
    $("txAmount").value = ""; $("txNote").value = ""; noteCount(); showErrors({});
  }
  $("txCancel").addEventListener("click", () => { stopEdit(); $("txAmount").focus(); });

  $("txForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = { type: currentType(), amount: $("txAmount").value, category: $("txCategory").value,
      date: $("txDate").value, note: $("txNote").value };
    const r = T.validateTransaction(input, TR.today());
    showErrors(r.errors || {});
    if (r.errors) {
      const first = Object.keys(FIELDS).find((f) => r.errors[f]);
      $(FIELDS[first]).focus();
      return;
    }
    const tx = { ...r.value, id: editing ? editing.id : FDB.newId(), added: editing ? (editing.added || Date.now()) : Date.now() };
    if (editing && editing.demo) tx.demo = true;           // still removed by "Remove demo data"
    try {
      await FDB.put("transactions", tx);
    } catch (err) {
      FA.toast(`Could not save: ${err.message}`, "error");
      return;
    }
    const was = editing;
    stopEdit();
    FA.toast(`${was ? "Saved" : "Added"}: ${tx.category} ${money2(tx.amount)} on ${dayLabel(tx.date)}`);
    TR.notify();
    $("txAmount").focus();
  });

  // ------------------------------------------------------------ list
  const dayLabel = (date) => {
    const [y, m, d] = date.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  };
  const sortTx = (a, b) => b.date.localeCompare(a.date) || (b.added || 0) - (a.added || 0) || b.id.localeCompare(a.id);

  function fillFilters() {
    const keep = (id) => $(id).value;
    const cat = keep("fCat") || "all", month = keep("fMonth") || "all";
    $("fCat").innerHTML = `<option value="all">All</option><optgroup label="Expenses">${T.EXPENSE_CATEGORIES.map((c) => `<option>${c}</option>`).join("")}</optgroup>
      <optgroup label="Income">${T.INCOME_CATEGORIES.map((c) => `<option>${c}</option>`).join("")}</optgroup>`;
    $("fCat").value = cat;
    const months = [...new Set(state.txs.map((t) => T.monthOf(t.date)))].sort().reverse();
    $("fMonth").innerHTML = `<option value="all">All</option>` + months.map((m) => `<option value="${m}">${T.monthLabel(m, true)}</option>`).join("");
    $("fMonth").value = months.includes(month) ? month : "all";
  }
  ["fSearch", "fType", "fCat", "fMonth"].forEach((id) => $(id).addEventListener("input", () => { monthsShown = FIRST_MONTHS; renderList(); }));

  function filtered() {
    const q = $("fSearch").value.trim().toLowerCase();
    const type = $("fType").value, cat = $("fCat").value, month = $("fMonth").value;
    return state.txs.filter((t) => (type === "all" || t.type === type) && (cat === "all" || t.category === cat)
      && (month === "all" || T.monthOf(t.date) === month)
      && (!q || (t.note || "").toLowerCase().includes(q) || t.category.toLowerCase().includes(q)
        || String(t.amount).includes(q) || money2(t.amount).toLowerCase().includes(q)));
  }

  function monthTotals(month) {
    let spend = 0, income = 0;
    state.txs.forEach((t) => { if (T.monthOf(t.date) === month) { if (t.type === "expense") spend += Math.round(t.amount * 100); else income += Math.round(t.amount * 100); } });
    return { spend: spend / 100, income: income / 100 };
  }

  function rowHtml(t) {
    const sign = t.type === "expense" ? "−" : "+";
    const what = `${t.category} ${money2(t.amount)} on ${dayLabel(t.date)}`;
    const actions = confirmId === t.id
      ? `<div class="tx-confirm" role="group" aria-label="Delete ${esc(what)}?"><span>Delete?</span>
          <button class="btn btn-danger sm" type="button" data-yes="${esc(t.id)}">Delete</button>
          <button class="btn sm" type="button" data-no="${esc(t.id)}">Keep</button></div>`
      : `<div class="tx-act"><button class="icon-btn edit" type="button" data-edit="${esc(t.id)}" aria-label="Edit ${esc(what)}" title="Edit">${icon("edit")}</button>
          <button class="icon-btn" type="button" data-del="${esc(t.id)}" aria-label="Delete ${esc(what)}" title="Delete">${icon("delete")}</button></div>`;
    return `<li class="tx-row ${t.type}">
      <span class="cat-swatch ${t.type}" data-cat="${esc(t.category)}" aria-hidden="true"><span class="ms">${TR.catIcon(t.category)}</span></span>
      <div class="tx-main"><b>${esc(t.category)}</b>${t.demo ? `<span class="tag demo">Demo</span>` : ""}
        <span class="tx-sub">${esc(dayLabel(t.date))}${t.note ? ` · ${esc(t.note)}` : ""}</span></div>
      <span class="tx-amt ${t.type}"><span class="sr-only">${t.type === "expense" ? "Expense" : "Income"} </span>${sign}${money2(t.amount)}</span>
      ${actions}</li>`;
  }

  function renderList() {
    const list = $("txList");
    if (!state.txs.length) {
      $("txCount").textContent = "";
      list.innerHTML = `<div class="empty-state">${icon("receipt_long")}<h3>No transactions yet</h3>
        <p class="muted">Add your first one with the form. Or load demo data to see how Fynex works: made-up transactions for 7 complete months and this month.</p>
        <div class="btn-row" style="justify-content:center"><button class="btn" type="button" data-load-demo>${icon("science")}Load demo data</button>
        ${state.historyCount ? "" : `<a class="btn" href="/forecast#start">${icon("history")}Enter past months first</a>`}</div>
        ${state.historyCount ? `<p class="caption" style="margin-top:10px">Your starting history (${state.historyCount} months) is used for the months without transactions.</p>` : ""}</div>`;
      bindLoadDemo(list);
      return;
    }
    const rows = filtered().sort(sortTx);
    const active = rows.length !== state.txs.length;
    $("txCount").textContent = active ? `Showing ${rows.length} of ${state.txs.length} transactions` : `${state.txs.length} transactions`;
    if (!rows.length) { list.innerHTML = `<p class="muted" style="margin-top:16px">No transactions match. Try another search or filter.</p>`; return; }
    const groups = new Map();
    rows.forEach((t) => { const m = T.monthOf(t.date); if (!groups.has(m)) groups.set(m, []); groups.get(m).push(t); });
    const current = T.monthOf(state.today);
    const all = [...groups.entries()], hidden = all.length - monthsShown;
    list.innerHTML = all.slice(0, monthsShown).map(([m, items]) => {
      const tot = monthTotals(m), left = tot.income - tot.spend;
      const shown = items.reduce((a, t) => a + (t.type === "expense" ? -1 : 1) * Math.round(t.amount * 100), 0) / 100;
      return `<section class="tx-group" aria-label="${esc(T.monthLabel(m, true))}">
        <header class="tx-group-head">
          <h3>${esc(T.monthLabel(m, true))}${m === current ? ` <span class="tag soft">this month so far</span>` : ""}</h3>
          <dl class="tx-totals">
            <div><dt>Spent</dt><dd>${money2(tot.spend)}</dd></div>
            <div><dt>Earned</dt><dd>${money2(tot.income)}</dd></div>
            <div><dt>Left over</dt><dd class="${left >= 0 ? "pos" : "neg"}">${left >= 0 ? "+" : "−"}${money2(Math.abs(left))}</dd></div>
          </dl>
          ${active ? `<p class="small muted tx-shown">Month totals include every transaction. Shown here: ${items.length}, net ${shown >= 0 ? "+" : "−"}${money2(Math.abs(shown))}.</p>` : ""}
        </header>
        <ul class="tx-list">${items.map(rowHtml).join("")}</ul></section>`;
    }).join("") + (hidden > 0 ? `<button class="btn btn-block tx-more" type="button" data-more>${icon("expand_more")}Show older months
      (${hidden} more month${hidden === 1 ? "" : "s"}: ${all.slice(monthsShown).reduce((a, [, it]) => a + it.length, 0)} transactions)</button>` : "");
  }

  $("txList").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const find = (id) => state.txs.find((t) => t.id === id);
    if (b.hasAttribute("data-more")) {
      const first = monthsShown;
      monthsShown += MORE_MONTHS; renderList();
      $("txList").querySelectorAll(".tx-group")[first]?.querySelector("h3")?.setAttribute("tabindex", "-1");
      $("txList").querySelectorAll(".tx-group")[first]?.querySelector("h3")?.focus();
    }
    else if (b.dataset.edit) startEdit(find(b.dataset.edit));
    else if (b.dataset.del) { confirmId = b.dataset.del; renderList(); $("txList").querySelector(`[data-no="${CSS.escape(confirmId)}"]`)?.focus(); }
    else if (b.dataset.no) { const id = b.dataset.no; confirmId = null; renderList(); $("txList").querySelector(`[data-del="${CSS.escape(id)}"]`)?.focus(); }
    else if (b.dataset.yes) {
      const t = find(b.dataset.yes);
      confirmId = null;
      await FDB.remove("transactions", t.id);
      if (editing && editing.id === t.id) stopEdit();
      FA.toast(`Deleted: ${t.category} ${money2(t.amount)} on ${dayLabel(t.date)}`);
      TR.notify();
    }
  });

  // ------------------------------------------------------------ demo data
  function bindLoadDemo(root) {
    root.querySelectorAll("[data-load-demo]").forEach((b) => b.addEventListener("click", async () => {
      if (state.ownCount && !(await TR.confirmDialog({ title: "Add demo data?", confirmText: "Add demo data",
        body: `<p>You already have ${state.ownCount} transactions of your own. The demo adds made-up transactions next to them, so the totals and the
          forecast will mix both until you press <strong>Remove demo data</strong>. Your own transactions are never removed by that button.</p>` }))) return;
      b.disabled = true;
      const n = await TR.loadDemo();
      FA.toast(`Loaded ${n} demo transactions`);
    }));
  }
  function renderDemoActions() {
    const box = $("demoActions");
    box.innerHTML = state.demoCount
      ? `<button class="btn btn-ghost sm" type="button" data-remove-demo>${icon("delete_sweep")}Remove demo data</button>`
      : `<button class="btn btn-ghost sm" type="button" data-load-demo>${icon("science")}Load demo data</button>`;
    TR.bindDemoButtons(box); bindLoadDemo(box);
  }

  // ------------------------------------------------------------ top of page and status
  function renderTop() {
    const top = $("txTop");
    top.innerHTML = TR.demoBanner(state) + TR.alertsHtml(state);
    top.classList.toggle("hidden", !top.innerHTML.trim());
    TR.bindDemoButtons(top);
    const s = state.status;
    $("txStatus").innerHTML = !state.hasData ? "" : s.ready
      ? `<div class="note">${icon("check_circle")}<span>${s.have} complete months (${esc(TR.sourcesText(state))}). Your forecast for
          ${esc(T.monthLabel(state.totals.current.month, true))} comes from these monthly totals. <a href="/forecast">See the forecast</a></span></div>`
      : `<div class="note">${icon("hourglass_top")}<span>${s.have} of ${T.MIN_MONTHS} complete months. To get a forecast now,
          <a href="/forecast#start">enter your past months</a> (starting history); from transactions alone the first forecast is for
          ${esc(T.monthLabel(s.firstForecast, true))}.</span></div>`;
  }

  async function refresh() {
    try {
      state = await TR.load();
    } catch (err) {
      $("txList").innerHTML = FA.alertBox("error", esc(err.message));
      return;
    }
    if (editing && !state.txs.some((t) => t.id === editing.id)) stopEdit();
    setToday(); fillFilters(); renderDemoActions(); renderTop(); renderList();
  }

  fillCategories();
  noteCount();
  TR.subscribe(refresh);
  refresh();
})();
