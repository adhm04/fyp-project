/* "+ Add" bottom sheet (every page) and the "More" sheet (phones).
   The sheet saves a transaction with exactly the same checks and storage as the Transactions page
   (Tracker.validateTransaction, then IndexedDB on this device), then tells the other pages (TR.notify).
   Phones get an on-screen number pad; with a mouse and keyboard the amount is typed as usual. */
"use strict";

(() => {
  const T = window.Tracker;
  const { esc, icon } = FA;
  const $ = (id) => document.getElementById(id);
  const padMq = window.matchMedia("(max-width: 640px), (pointer: coarse)");
  let type = "expense", cat = "", opener = null;

  // ------------------------------------------------------------ markup (built once)
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"];
  document.body.insertAdjacentHTML("beforeend", `
    <dialog class="sheet" id="addSheet" aria-labelledby="addSheetTitle">
      <form class="sheet-body" id="qaForm" novalidate>
        <div class="sheet-grab" aria-hidden="true"></div>
        <div class="sheet-head"><h2 id="addSheetTitle">Add expense</h2>
          <button class="icon-btn" type="button" data-close aria-label="Close">${icon("close")}</button></div>
        <div class="seg seg-wide" id="qaType" aria-label="Type">
          <button type="button" class="on" data-v="expense">${icon("arrow_upward")}Expense</button>
          <button type="button" data-v="income">${icon("arrow_downward")}Income</button>
        </div>
        <label class="sr-only" for="qaAmount">Amount (RM)</label>
        <div class="qa-amount"><span class="cur" aria-hidden="true">RM</span>
          <input id="qaAmount" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" aria-describedby="qaAmount-err"></div>
        <div class="field-error" id="qaAmount-err" role="alert"></div>
        <div class="qa-pad" role="group" aria-label="Number pad">${keys.map((k) => k === "back"
          ? `<button type="button" data-key="back" aria-label="Delete last digit">${icon("backspace")}</button>`
          : `<button type="button" data-key="${k}">${k === "." ? "." : k}</button>`).join("")}</div>
        <div class="field">
          <span class="field-label" id="qaCatLabel">Category</span>
          <div class="qa-cats" id="qaCats" role="radiogroup" aria-labelledby="qaCatLabel" aria-describedby="qaCategory-err"></div>
          <div class="field-error" id="qaCategory-err" role="alert"></div>
        </div>
        <div class="qa-row">
          <div class="field"><label for="qaDate">Date</label>
            <div class="cell text"><input id="qaDate" type="date" aria-describedby="qaDate-err"></div>
            <div class="field-error" id="qaDate-err" role="alert"></div></div>
          <div class="field"><label for="qaNote">Note <em>(optional)</em></label>
            <div class="cell text"><input id="qaNote" type="text" autocomplete="off" placeholder="e.g. Nasi lemak" aria-describedby="qaNote-err"></div>
            <div class="field-error" id="qaNote-err" role="alert"></div></div>
        </div>
        <button class="btn btn-primary btn-block" type="submit" id="qaSave">${icon("check")}Save</button>
      </form>
    </dialog>`);
  const sheet = $("addSheet"), amount = $("qaAmount");

  function renderCats() {
    const cats = type === "income" ? T.INCOME_CATEGORIES : T.EXPENSE_CATEGORIES;
    if (!cats.includes(cat)) cat = "";
    $("qaCats").innerHTML = cats.map((c) => `<button type="button" role="radio" aria-checked="${c === cat}" data-cat="${esc(c)}"
      class="qa-cat ${c === cat ? "on" : ""}"><span class="cat-swatch" data-cat="${esc(c)}" aria-hidden="true">${icon(TR.catIcon(c))}</span><span>${esc(c)}</span></button>`).join("");
  }
  const ERR = { amount: "qaAmount", category: "qaCategory", date: "qaDate", note: "qaNote", type: "qaAmount" };
  function showErrors(errors = {}) {
    ["amount", "category", "date", "note"].forEach((k) => { $(`${ERR[k]}-err`).textContent = errors[k] || ""; });
    amount.closest(".qa-amount").classList.toggle("invalid", !!errors.amount);
    if (errors.amount) amount.setAttribute("aria-invalid", "true"); else amount.removeAttribute("aria-invalid");
  }

  // ------------------------------------------------------------ open / close
  function open(from) {
    opener = from || document.activeElement;
    type = "expense"; cat = "";
    sheet.querySelectorAll("#qaType button").forEach((b) => {
      const on = b.dataset.v === "expense";
      b.classList.toggle("on", on); b.setAttribute("aria-checked", on); b.tabIndex = on ? 0 : -1;
    });
    amount.value = ""; $("qaNote").value = "";
    $("qaDate").value = TR.today(); $("qaDate").max = TR.today();
    amount.setAttribute("inputmode", padMq.matches ? "none" : "decimal");   // phones: use the big pad, not the system keyboard
    $("addSheetTitle").textContent = "Add expense";
    renderCats(); showErrors();
    sheet.showModal();
    amount.focus({ preventScroll: true });
  }
  function close() { if (sheet.open) sheet.close(); }
  sheet.addEventListener("close", () => opener?.focus?.());
  sheet.addEventListener("click", (e) => { if (e.target === sheet || e.target.closest("[data-close]")) close(); });   // tap outside the sheet closes it
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-open-add]");
    if (b) { e.preventDefault(); open(b); }
  });
  // the installed app's "Add expense" shortcut opens /?add=1: open the sheet, then drop the parameter
  if (new URLSearchParams(location.search).get("add") === "1") {
    history.replaceState(null, "", location.pathname + location.hash);
    open(null);
  }

  // ------------------------------------------------------------ type, number pad, categories
  FA.bindSeg($("qaType"), (v) => { type = v; $("addSheetTitle").textContent = v === "income" ? "Add income" : "Add expense"; renderCats(); });
  sheet.querySelector(".qa-pad").addEventListener("click", (e) => {
    const k = e.target.closest("[data-key]")?.dataset.key;
    if (!k) return;
    let v = amount.value;
    if (k === "back") v = v.slice(0, -1);
    else if (k === ".") { if (!v.includes(".")) v = (v || "0") + "."; }
    else {
      const [whole, dec] = v.split(".");
      if (dec !== undefined && dec.length >= 2) return;       // sen: two decimals at most
      if (dec === undefined && whole.replace(/^0+/, "").length >= 7) return;
      v = v === "0" ? k : v + k;
    }
    amount.value = v;
    showErrors();
  });
  $("qaCats").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cat].qa-cat");
    if (!b) return;
    cat = b.dataset.cat;
    $("qaCats").querySelectorAll(".qa-cat").forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-checked", on); });
    $("qaCategory-err").textContent = "";
  });
  $("qaCats").addEventListener("keydown", (e) => {                // arrow keys move between categories
    const list = [...$("qaCats").querySelectorAll(".qa-cat")], i = list.indexOf(document.activeElement);
    const k = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (i < 0 || !k) return;
    e.preventDefault(); list[(i + k + list.length) % list.length].focus();
  });

  // ------------------------------------------------------------ save (the same rules as the Transactions page)
  $("qaForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = T.validateTransaction({ type, amount: amount.value, category: cat, date: $("qaDate").value, note: $("qaNote").value }, TR.today());
    showErrors(r.errors || {});
    if (r.errors) {
      const first = ["amount", "category", "date", "note"].find((k) => r.errors[k]);
      (first === "category" ? $("qaCats").querySelector(".qa-cat") : $(ERR[first]))?.focus();
      return;
    }
    const tx = { ...r.value, id: FDB.newId(), added: Date.now() };
    const btn = $("qaSave");
    btn.disabled = true;
    try { await FDB.put("transactions", tx); }
    catch (err) { FA.toast(`Could not save: ${err.message}`, "error"); btn.disabled = false; return; }
    btn.disabled = false;
    close();
    FA.toast(`Saved · ${tx.category} ${TR.money2(tx.amount)}`);
    TR.notify();
  });

  // ------------------------------------------------------------ "More" sheet (phones)
  const more = $("moreSheet"), moreBtn = $("moreBtn");
  if (more && moreBtn) {
    moreBtn.addEventListener("click", () => { more.showModal(); moreBtn.setAttribute("aria-expanded", "true"); });
    more.addEventListener("close", () => { moreBtn.setAttribute("aria-expanded", "false"); moreBtn.focus(); });
    more.addEventListener("click", (e) => { if (e.target === more || e.target.closest("[data-close]")) more.close(); });
  }
})();
