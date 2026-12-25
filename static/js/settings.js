/* Settings page: optional current account balance, the starting history (monthly totals typed in for past months),
   and the data on this device: export (JSON backup), import,
   and "Delete all my data" (with an in-page confirmation dialog). Nothing here is sent to the server. */
"use strict";

(() => {
  const T = Tracker;
  const { esc, icon, money } = FA;
  const { money2 } = TR;
  const $ = (id) => document.getElementById(id);
  let state = null;
  const nTx = (n) => `${n} transaction${n === 1 ? "" : "s"}`;

  // ------------------------------------------------------------ balance
  function setBalanceError(msg) {
    $("balance-err").textContent = msg || "";
    $("balance").closest(".money").classList.toggle("invalid", !!msg);
    if (msg) $("balance").setAttribute("aria-invalid", "true"); else $("balance").removeAttribute("aria-invalid");
  }
  $("balForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = $("balance").value.trim();
    if (v === "") { await clearBalance(); return; }
    const a = T.parseAmount(v, { allowZero: true });
    if (a.error) { setBalanceError(a.error); $("balance").focus(); return; }
    setBalanceError("");
    await FDB.set("balance", a.value);
    FA.toast(`Balance saved: ${money2(a.value)}`);
    TR.notify();
  });
  async function clearBalance() {
    await FDB.unset("balance");
    $("balance").value = ""; setBalanceError("");
    FA.toast("Balance cleared. The forecast uses the typical balance.", "info");
    TR.notify();
  }
  $("balClear").addEventListener("click", clearBalance);
  $("balance").addEventListener("input", () => setBalanceError(""));

  function renderBalanceInfo() {
    const box = $("balInfo");
    if (state.balance === null) { box.innerHTML = `<div class="note">${icon("info")}<span>No balance saved: the forecast uses the typical balance from the bank data.</span></div>`; return; }
    const cur = state.totals.current, end = T.endBalance(state.balance, cur);
    const last = T.monthLabel(state.totals.lastComplete, true);
    box.innerHTML = `<div class="calc"><span class="muted">Balance at the end of ${esc(last)} used by the forecast</span>
      <b>${money2(end.value)}</b>
      <span class="caption">${money2(state.balance)} today − ${money2(cur.income)} money in this month + ${money2(cur.spend)} money out this month
        = ${money2(end.raw)}${end.clipped ? ", below 0, so RM 0 is used" : ""}.</span></div>`;
  }

  // ------------------------------------------------------------ summary
  function renderSummary() {
    const s = state, months = [...new Set(s.txs.map((t) => T.monthOf(t.date)))].sort();
    const nBudgets = Object.keys(s.budgets).filter((c) => s.budgets[c] > 0).length;
    const tab = Object.keys(sessionStorage).filter((k) => k.startsWith("fa.") && k !== "fa.ui.sidebar").length;
    $("dataSummary").innerHTML = `<dl class="data-list">
      <div><dt>Transactions</dt><dd>${s.txs.length ? `${s.ownCount} of your own${s.demoCount ? `, ${s.demoCount} demo` : ""}` : "None"}</dd></div>
      <div><dt>Months covered</dt><dd>${months.length ? `${esc(T.monthLabel(months[0], true))} – ${esc(T.monthLabel(months[months.length - 1], true))}` : "–"}</dd></div>
      <div><dt>Starting history</dt><dd>${s.historyCount ? `${s.historyCount} month${s.historyCount === 1 ? "" : "s"} (${esc(histRange(s.history))})` : "None"}</dd></div>
      <div><dt>Complete months for the forecast</dt><dd>${s.status.have} (needs ${T.MIN_MONTHS})${s.status.have ? `<br><span class="caption">${esc(TR.sourcesText(s))}</span>` : ""}</dd></div>
      <div><dt>Category budgets</dt><dd>${nBudgets ? `${nBudgets} set` : "None"}</dd></div>
      <div><dt>Balance</dt><dd>${s.balance === null ? "Not set" : money2(s.balance)}</dd></div>
      <div><dt>Savings goal</dt><dd>${s.goal ? goalText(s.goal) : "None"}</dd></div>
      <div><dt>Quick forecast in this tab</dt><dd>${tab ? "Yes (cleared when the tab closes)" : "None"}</dd></div>
    </dl>`;
  }

  const goalText = (g) => `${esc(g.name)}: ${money2(g.target)} by ${esc(T.monthLabel(g.month, true))} (${money2(g.saved)} saved)`;

  function histRange(h) {
    const m = Object.keys(h).sort();
    return m.length ? `${T.monthLabel(m[0])} – ${T.monthLabel(m[m.length - 1])}` : "";
  }

  // ------------------------------------------------------------ starting history
  function renderHistory() {
    const box = $("histBox");
    if (!HIST.isDirty(box)) {                              // do not throw away months the user is still typing
      box.innerHTML = HIST.formHtml(state, { id: "history" });
      HIST.bind(box, state);
    }
    $("srcBox").innerHTML = TR.sourcesHtml(state, { editHref: "" });
    TR.bindSources($("srcBox"));
  }

  // ------------------------------------------------------------ export
  $("exportBtn").addEventListener("click", async () => {
    const s = await TR.load();
    const backup = T.makeBackup(s.txs, s.budgets, s.balance, new Date().toISOString(), s.history, s.goal);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `fynex-backup-${s.today}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    FA.toast(`Exported ${s.txs.length} transactions${s.historyCount ? `, ${s.historyCount} months of starting history` : ""}${s.goal ? " and your savings goal" : ""}`);
  });

  // ------------------------------------------------------------ import
  $("importLabel").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("importFile").click(); } });
  $("importFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    const out = $("importOut");
    if (!file) return;
    let obj;
    try { obj = JSON.parse(await file.text()); } catch (err) { out.innerHTML = FA.errorList([`${file.name} is not a JSON file.`]); return; }
    const r = T.validateBackup(obj, TR.today());
    if (r.errors) { out.innerHTML = FA.errorList(r.errors); return; }
    const v = r.value, nB = Object.keys(v.budgets).length, nH = Object.keys(v.history).length;
    const ok = await TR.confirmDialog({ title: "Replace the data on this device?", confirmText: "Replace with this backup",
      body: `<p><strong>${esc(file.name)}</strong> has ${nTx(v.transactions.length)}, ${nH ? `${nH} month${nH === 1 ? "" : "s"} of starting history` : "no starting history"},
        ${nB} category budget${nB === 1 ? "" : "s"}, ${v.balance === null ? "no balance" : `a balance of ${money2(v.balance)}`}
        and ${v.goal ? `the savings goal ${goalText(v.goal)}` : "no savings goal"}.</p>
        <p>Importing <strong>replaces</strong> what is on this device now (${nTx(state.txs.length)}${state.historyCount ? `, ${state.historyCount} months of starting history` : ""}${state.goal ? ", your savings goal" : ""}).
        Export first if you want to keep it.</p>` });
    if (!ok) { out.innerHTML = ""; return; }
    await FDB.replaceAll(v.transactions, { budgets: v.budgets, balance: v.balance, history: nH ? v.history : null, goal: v.goal });
    $("histBox").innerHTML = "";                           // show the imported starting history, not what was typed before
    out.innerHTML = FA.alertBox("success", `Imported ${nTx(v.transactions.length)}${nH ? `, ${nH} months of starting history` : ""}${v.goal ? " and your savings goal" : ""} from ${esc(file.name)}.`);
    TR.notify();
  });

  // ------------------------------------------------------------ delete everything
  $("deleteBtn").addEventListener("click", async () => {
    const ok = await TR.confirmDialog({ title: "Delete all your data?", confirmText: "Yes, delete everything", danger: true,
      body: `<p>This removes from this device:</p><ul><li>${state.txs.length} transaction${state.txs.length === 1 ? "" : "s"}</li>
        <li>your starting history (${state.historyCount} month${state.historyCount === 1 ? "" : "s"})</li><li>your category budgets and balance</li>${state.goal ? `<li>your savings goal (${esc(state.goal.name)})</li>` : ""}
        <li>the Quick forecast numbers in this tab</li></ul>
        <p><strong>This cannot be undone.</strong> Your light or dark mode choice is kept.</p>` });
    if (!ok) return;
    try {
      await FDB.destroy();
    } catch (err) { FA.toast(`Could not delete: ${err.message}`, "error"); return; }
    Object.keys(sessionStorage).filter((k) => k.startsWith("fa.") && k !== "fa.ui.sidebar").forEach((k) => sessionStorage.removeItem(k));
    $("balance").value = "";
    $("importOut").innerHTML = "";
    $("histBox").innerHTML = "";
    FA.toast("All your data was deleted from this device");
    TR.notify();
  });

  async function refresh() {
    try { state = await TR.load(); } catch (err) { $("dataSummary").innerHTML = FA.alertBox("error", esc(err.message)); return; }
    if (document.activeElement !== $("balance")) $("balance").value = state.balance ?? "";
    renderBalanceInfo(); renderSummary(); renderHistory();
  }
  TR.subscribe(refresh);
  refresh().then(() => { if (location.hash === "#history") $("history")?.scrollIntoView({ block: "start" }); });
})();
