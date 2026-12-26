/* Transactions page: "Import bank statement (CSV)". Three steps in one panel above the form and the list:
     1. Choose a file      CSV only, 2 MB, 5,000 rows. The file is read with the browser's File API and stays in this
                           page: it is never uploaded, and nothing from it is sent to the server.
     2. Match the columns  preview of the first 10 rows; Date, Description and Amount (or Debit and Credit) columns and
                           the date format are guessed from the file, and every guess can be changed.
     3. Review and import  each row becomes an expense (money out) or income (money in) with a category suggested by
                           keyword rules (editable); duplicates and rows with errors are listed with the reason.
                           Nothing is saved until "Import N transactions" is pressed; then the rows are checked again with
                           the Add form's rules and saved in one IndexedDB transaction.
   The parsing and every rule are in csv-import.js (tested by tests/test_csv_import.js). */
"use strict";

(() => {
  const C = CsvImport, T = Tracker;
  const { esc, icon } = FA;
  const { money2 } = TR;
  const $ = (id) => document.getElementById(id);
  const panel = $("impPanel"), openBtn = $("impOpen");
  const STEPS = ["Choose a file", "Match the columns", "Review and import"];
  const SAMPLE = "/static/samples/sample_bank_statement.csv";
  const MODES = { amount: "One amount column", debitcredit: "Debit and Credit columns" };
  let s = null;                     // { file, rows, delimiter, header, mapping, dateFormat, sign, result, cats }

  const dayLabel = (date) => { const [y, m, d] = date.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
  const columns = () => {
    const n = Math.max(...s.rows.map((r) => r.length));
    return Array.from({ length: n }, (_, i) => (s.header && s.rows[0][i] ? s.rows[0][i] : `Column ${i + 1}`));
  };

  function frame(step, body) {
    panel.innerHTML = `<div class="imp-head">
        <h2 class="card-title" id="impTitle" style="margin:0">${icon("upload_file")}Import a bank statement (CSV)</h2>
        <button class="icon-btn" type="button" data-imp-close aria-label="Close the import" title="Close">${icon("close")}</button></div>
      <nav class="steps imp-steps" aria-label="Import steps">${FA.steps(STEPS, step)}</nav>
      ${body}
      <div id="impErr" aria-live="polite"></div>`;
  }
  const showError = (msg) => { $("impErr").innerHTML = msg ? FA.alertBox("error", esc(msg)) : ""; if (msg) $("impErr").scrollIntoView({ block: "nearest" }); };

  // ------------------------------------------------------------ open / close
  function open() {
    panel.classList.remove("hidden");
    openBtn.setAttribute("aria-expanded", "true");
    if (!s) chooseStep();
    panel.scrollIntoView({ behavior: FA.REDUCED ? "auto" : "smooth", block: "start" });
    panel.focus({ preventScroll: true });
  }
  function close() {
    s = null; panel.innerHTML = ""; panel.classList.add("hidden");
    openBtn.setAttribute("aria-expanded", "false"); openBtn.focus();
  }
  openBtn.addEventListener("click", open);
  panel.addEventListener("click", (e) => { if (e.target.closest("[data-imp-close]")) close(); });

  // ------------------------------------------------------------ step 1: choose a file
  function chooseStep(message = "") {
    s = null;
    frame(0, `${FA.alertBox("info", "<strong>Read only on this device.</strong> The file is opened in this browser and never uploaded: only the transactions you confirm are saved, on this device, like the ones you add by hand.", "lock")}
      <div class="field imp-file"><label for="impFile">Bank statement (CSV file)</label>
        <input type="file" id="impFile" accept=".csv,text/csv"></div>
      <ul class="imp-facts small muted">
        <li>CSV files only (in your bank's website or app, download the statement as CSV), up to 2 MB and ${C.MAX_ROWS.toLocaleString("en-US")} rows.</li>
        <li>Dates as DD/MM/YYYY, YYYY-MM-DD or DD-MM-YYYY. Amounts may have commas, "RM", a minus sign or brackets.</li>
        <li>One amount column, or separate Debit (money out) and Credit (money in) columns.</li></ul>
      <p class="small" style="margin:0">No statement at hand? <a href="${SAMPLE}" download>Download the sample CSV</a> (26 made-up rows) and choose it here.</p>`);
    $("impFile").addEventListener("change", (e) => readFile(e.target.files[0]));
    if (message) showError(message);
  }

  async function readFile(file) {
    if (!file) return;
    const bad = C.checkFile(file);
    if (bad) { showError(bad); $("impFile").value = ""; return; }
    let text;
    try { text = await file.text(); } catch (err) { showError(`The file could not be read: ${err.message}`); return; }
    const p = C.parseCsv(text);
    if (p.error) { showError(p.error); $("impFile").value = ""; return; }
    const header = C.guessHeader(p.rows);
    const tooMany = C.checkRowCount(p.rows, header);
    if (tooMany) { showError(tooMany); $("impFile").value = ""; return; }
    const mapping = header ? C.guessMapping(p.rows[0]) : { mode: "amount", date: -1, description: -1, amount: -1, debit: -1, credit: -1 };
    s = { file: { name: file.name, size: file.size }, rows: p.rows, delimiter: p.delimiter, header, mapping, sign: "negativeOut", dateFormat: C.DATE_FORMATS[0] };
    guessDates();
    mapStep();
  }
  function guessDates() {
    if (s.mapping.date >= 0) s.dateFormat = C.guessDateFormat(s.rows.slice(s.header ? 1 : 0).map((r) => r[s.mapping.date] || ""));
  }

  // ------------------------------------------------------------ step 2: match the columns
  const ROLE = () => {
    const m = s.mapping, r = {};
    if (m.date >= 0) r[m.date] = "Date";
    if (m.description >= 0) r[m.description] = (r[m.description] ? `${r[m.description]}, ` : "") + "Description";
    if (m.mode === "amount" && m.amount >= 0) r[m.amount] = (r[m.amount] ? `${r[m.amount]}, ` : "") + "Amount";
    if (m.mode === "debitcredit") {
      if (m.debit >= 0) r[m.debit] = (r[m.debit] ? `${r[m.debit]}, ` : "") + "Debit (money out)";
      if (m.credit >= 0) r[m.credit] = (r[m.credit] ? `${r[m.credit]}, ` : "") + "Credit (money in)";
    }
    return r;
  };
  function previewHtml() {
    const cols = columns(), role = ROLE();
    const data = s.rows.slice(s.header ? 1 : 0, (s.header ? 1 : 0) + C.PREVIEW_ROWS);
    return `<table class="data imp-preview"><caption class="sr-only">First ${data.length} rows of ${esc(s.file.name)}</caption>
      <thead><tr>${cols.map((c, i) => `<th scope="col"><span>${esc(c)}</span>${role[i] ? `<span class="tag imp-role">${esc(role[i])}</span>` : ""}</th>`).join("")}</tr></thead>
      <tbody>${data.map((r) => `<tr>${cols.map((_, i) => `<td>${esc(r[i] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }
  const colSelect = (id, label, value, help = "") => `<div class="field"><label for="${id}">${label}</label>
      <div class="cell select"><select id="${id}"><option value="-1">Choose a column</option>${columns().map((c, i) =>
        `<option value="${i}" ${i === value ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></div>${help ? `<span class="caption">${help}</span>` : ""}</div>`;

  function mapStep(focusId) {
    const m = s.mapping, n = s.rows.length - (s.header ? 1 : 0);
    const delim = { ",": "comma", ";": "semicolon", "\t": "tab" }[s.delimiter];
    frame(1, `<div class="imp-file-line"><span>${icon("description")}<b>${esc(s.file.name)}</b> · ${plural(n, "row")} · ${delim}-separated</span>
        <button class="btn btn-ghost sm" type="button" id="impAnother">${icon("swap_horiz")}Choose another file</button></div>
      <label class="imp-check"><input type="checkbox" id="impHeader" ${s.header ? "checked" : ""}> The first row has column names</label>
      <h3 class="imp-sub">Preview: the first ${Math.min(n, C.PREVIEW_ROWS)} rows</h3>
      <div class="table-wrap imp-preview-wrap" id="impPreview" tabindex="0" aria-label="Preview of the file">${previewHtml()}</div>
      <h3 class="imp-sub">Which column is which?</h3>
      <p class="small muted" style="margin:0 0 4px">Guessed from the column names${s.header ? "" : " (none in this file, so choose each one)"}. Change any that are wrong.</p>
      <div class="imp-map">
        ${colSelect("impDate", "Date", m.date)}
        <div class="field"><label for="impFormat">Date format</label>
          <div class="cell select"><select id="impFormat">${C.DATE_FORMATS.map((f) => `<option ${f === s.dateFormat ? "selected" : ""}>${f}</option>`).join("")}</select></div>
          <span class="caption">${m.date >= 0 ? `Guessed from the dates in the file.` : "Choose the date column first."}</span></div>
        ${colSelect("impDesc", "Description", m.description)}
      </div>
      <div class="field"><span class="field-label" id="impModeLabel">Amounts</span>
        <div class="seg" id="impMode" aria-labelledby="impModeLabel">${Object.entries(MODES).map(([k, v]) => `<button data-v="${k}" class="${k === m.mode ? "on" : ""}">${v}</button>`).join("")}</div></div>
      <div class="imp-map">
        ${m.mode === "amount"
          ? `${colSelect("impAmount", "Amount", m.amount)}
             <div class="field"><label for="impSign">Which amounts are money out?</label>
               <div class="cell select"><select id="impSign">
                 <option value="negativeOut" ${s.sign === "negativeOut" ? "selected" : ""}>Negative or (bracketed) amounts are money out</option>
                 <option value="positiveOut" ${s.sign === "positiveOut" ? "selected" : ""}>Positive amounts are money out (e.g. card statements)</option></select></div>
               <span class="caption">A "DR" after an amount always means money out, and "CR" money in.</span></div>`
          : `${colSelect("impDebit", "Debit (money out)", m.debit, "Becomes an expense.")}
             ${colSelect("impCredit", "Credit (money in)", m.credit, "Becomes income.")}`}
      </div>
      <div class="btn-row">
        <button class="btn btn-primary" type="button" id="impReview">${icon("fact_check")}Review rows</button>
        <button class="btn btn-ghost" type="button" data-imp-close>Cancel</button></div>`);
    $("impAnother").addEventListener("click", () => chooseStep());
    $("impHeader").addEventListener("change", (e) => {
      s.header = e.target.checked;
      s.mapping = s.header ? C.guessMapping(s.rows[0]) : { ...s.mapping };
      const tooMany = C.checkRowCount(s.rows, s.header);
      guessDates(); mapStep("impHeader");
      if (tooMany) showError(tooMany);
    });
    const num = (id, key, after) => $(id)?.addEventListener("change", (e) => {
      s.mapping[key] = Number(e.target.value);
      if (after) after();
      $("impPreview").innerHTML = previewHtml(); showError("");
    });
    num("impDate", "date", () => { guessDates(); $("impFormat").value = s.dateFormat; });
    num("impDesc", "description"); num("impAmount", "amount"); num("impDebit", "debit"); num("impCredit", "credit");
    $("impFormat").addEventListener("change", (e) => { s.dateFormat = e.target.value; });
    $("impSign")?.addEventListener("change", (e) => { s.sign = e.target.value; });
    FA.bindSeg($("impMode"), () => {
      s.mapping.mode = $("impMode").querySelector("button.on").dataset.v;
      if (s.mapping.mode === "debitcredit" && s.header) {          // offer the guessed Debit / Credit columns, if any
        const g = C.guessMapping(s.rows[0]);
        if (s.mapping.debit < 0) s.mapping.debit = g.debit >= 0 ? g.debit : -1;
        if (s.mapping.credit < 0) s.mapping.credit = g.credit >= 0 ? g.credit : -1;
      }
      mapStep(); $("impMode").querySelector("button.on").focus();
    });
    $("impReview").addEventListener("click", review);
    if (focusId) $(focusId)?.focus();
  }

  // ------------------------------------------------------------ step 3: review and import
  async function review() {
    let state;
    try { state = await TR.load(); } catch (err) { showError(err.message); return; }
    const r = C.buildImport(s.rows, { header: s.header, mapping: s.mapping, dateFormat: s.dateFormat, sign: s.sign }, state.txs, TR.today());
    if (r.error) { showError(r.error); return; }
    s.result = r;
    reviewStep();
  }

  const ruleList = () => `<ul class="imp-rules">${C.KEYWORD_RULES.map((r) => `<li><b>${esc(r.category)}</b> <span class="muted">(${r.type === "income" ? "money in" : "money out"})</span>:
      ${r.keywords.map(esc).join(", ")}</li>`).join("")}
      <li><b>No keyword found:</b> Others (money out) or Other income (money in).</li></ul>`;

  function reviewStep() {
    const r = s.result, nOut = r.rows.filter((x) => x.type === "expense").length, nIn = r.rows.length - nOut;
    const catOptions = (x, i) => (x.type === "income" ? T.INCOME_CATEGORIES : T.EXPENSE_CATEGORIES)
      .map((c) => `<option ${c === x.category ? "selected" : ""}>${esc(c)}</option>`).join("");
    const rowsHtml = r.rows.map((x, i) => `<tr>
        <td class="num">${x.line}</td><td>${esc(dayLabel(x.date))}</td>
        <td class="imp-desc">${esc(x.note) || `<span class="muted">(no description)</span>`}${x.cut ? ` <span class="tag soft">cut to ${T.NOTE_MAX} characters</span>` : ""}</td>
        <td><span class="tag ${x.type === "expense" ? "out" : "in"}">${x.type === "expense" ? "Expense" : "Income"}</span></td>
        <td class="num">${x.type === "expense" ? "−" : "+"}${money2(x.amount)}</td>
        <td><div class="cell select"><select data-row="${i}" aria-label="Category for line ${x.line}: ${esc(x.note)}">${catOptions(x, i)}</select></div>
          <span class="caption">${x.keyword ? `Keyword: ${esc(x.keyword)}` : "No keyword: default"}</span></td></tr>`).join("");
    const lineRows = (list, cols) => list.map((x) => `<tr>${cols(x).map((c, k) => `<td class="${k === 0 ? "num" : ""}">${c}</td>`).join("")}</tr>`).join("");
    frame(2, `<div class="grid g-3 imp-sum">
        ${FA.kpi({ icon: "playlist_add_check", color: "green", label: "To import", value: r.rows.length.toLocaleString("en-US"), note: `${plural(nOut, "expense")}, ${nIn} income` })}
        ${FA.kpi({ icon: "content_copy", color: "amber", label: "Already in Fynex", value: r.duplicates.length.toLocaleString("en-US"), note: "skipped: same date, amount and description" })}
        ${FA.kpi({ icon: "error", color: "red", label: "Rows with errors", value: r.errors.length.toLocaleString("en-US"), note: "not imported; reasons below" })}
      </div>
      <p class="small muted" style="margin:0">${esc(s.file.name)}: ${plural(r.total, "row")} read. Nothing is saved until you press Import.</p>
      ${r.rows.length ? `<div class="note boxed">${icon("rule")}<span><strong>Categories are suggested by keyword rules, not AI:</strong> Fynex looks for
          words such as GRAB, TNB or KFC in the description. Check each category and change any that are wrong before importing.</span></div>
        <details class="extra imp-rules-box"><summary>${icon("list")}See the keyword rules</summary><div class="imp-rules-body">${ruleList()}</div></details>
        <h3 class="imp-sub">To import (${r.rows.length.toLocaleString("en-US")})</h3>
        <div class="table-wrap imp-review-wrap"><table class="data imp-table"><caption class="sr-only">Transactions to import</caption>
          <thead><tr><th class="num" scope="col">Line</th><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Type</th><th class="num" scope="col">Amount</th><th scope="col">Category</th></tr></thead>
          <tbody>${rowsHtml}</tbody></table></div>`
        : FA.alertBox("warning", "There is nothing new to import from this file.")}
      ${r.duplicates.length ? `<details class="extra"><summary>${icon("content_copy")}Already in Fynex: ${plural(r.duplicates.length, "row")} skipped</summary>
        <div class="table-wrap imp-list-wrap"><table class="data"><thead><tr><th class="num" scope="col">Line</th><th scope="col">Date</th><th scope="col">Description</th><th class="num" scope="col">Amount</th></tr></thead>
          <tbody>${lineRows(r.duplicates, (x) => [x.line, esc(dayLabel(x.date)), esc(x.note), `${x.type === "expense" ? "−" : "+"}${money2(x.amount)}`])}</tbody></table></div></details>` : ""}
      ${r.errors.length ? `<details class="extra" ${r.errors.length <= 20 ? "open" : ""}><summary>${icon("error")}Rows with errors: ${plural(r.errors.length, "row")} not imported</summary>
        <div class="table-wrap imp-list-wrap"><table class="data"><thead><tr><th class="num" scope="col">Line</th><th scope="col">Reason</th><th scope="col">Row in the file</th></tr></thead>
          <tbody>${lineRows(r.errors, (x) => [x.line, esc(x.reason), `<span class="muted">${esc(x.cells.join(" | "))}</span>`])}</tbody></table></div></details>` : ""}
      <div class="btn-row">
        <button class="btn btn-primary" type="button" id="impSave" ${r.rows.length ? "" : "disabled"}>${icon("download_done")}Import ${plural(r.rows.length, "transaction")}</button>
        <button class="btn" type="button" id="impBack">${icon("arrow_back")}Back to the columns</button>
        <button class="btn btn-ghost" type="button" data-imp-close>Cancel</button></div>`);
    panel.querySelectorAll("select[data-row]").forEach((sel) => sel.addEventListener("change", (e) => { r.rows[Number(e.target.dataset.row)].category = e.target.value; }));
    $("impBack").addEventListener("click", () => mapStep());
    $("impSave").addEventListener("click", save);
    panel.scrollIntoView({ behavior: FA.REDUCED ? "auto" : "smooth", block: "start" });
  }

  async function save() {
    const r = s.result, btn = $("impSave");
    const t = C.toTransactions(r.rows, TR.today(), FDB.newId);
    if (t.errors) { $("impErr").innerHTML = FA.errorList(t.errors); return; }
    btn.disabled = true;
    try {
      await FDB.putMany("transactions", t.value);              // one IndexedDB transaction: all rows or none
    } catch (err) { btn.disabled = false; showError(`Could not save: ${err.message}`); return; }
    const name = s.file.name, dup = r.duplicates.length, bad = r.errors.length, n = t.value.length;
    frame(3, `${FA.alertBox("success", `<strong>Imported ${plural(n, "transaction")}</strong> from ${esc(name)}.
        ${dup ? `${plural(dup, "row")} already in Fynex ${dup === 1 ? "was" : "were"} skipped.` : ""}
        ${bad ? `${plural(bad, "row")} with errors ${bad === 1 ? "was" : "were"} not imported.` : ""}
        They are in the list below and count towards your totals, budgets and forecast like transactions added by hand.`)}
      <div class="btn-row"><button class="btn" type="button" id="impAgain">${icon("upload_file")}Import another file</button>
        <button class="btn btn-ghost" type="button" data-imp-close>Close</button></div>`);
    $("impAgain").addEventListener("click", () => chooseStep());
    s = { done: true };
    FA.toast(`Imported ${plural(n, "transaction")} from ${name}`);
    TR.notify();
  }
})();
