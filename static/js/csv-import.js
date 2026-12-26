/* Fynex - CSV bank statement import: pure logic (no page, no storage, no server).
   Used by the Transactions page (window.CsvImport, transactions-import.js) and by tests/test_csv_import.js (Node), so the
   same code is tested. The file is read ONLY in the browser: nothing here, and nothing in the page, sends it anywhere.

   Steps: checkFile (CSV only, 2 MB) -> parseCsv (rows of cells) -> checkRowCount (5,000 rows) -> guessHeader / guessMapping /
   guessDateFormat (the user can change every guess) -> buildImport (each row becomes an expense or income with a
   suggested category, or a duplicate, or an error with its reason) -> toTransactions (only when the user confirms).
   Every transaction still passes Tracker.validateTransaction, the same rules as the Add form. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./tracker-core.js"));
  else root.CsvImport = factory(root.Tracker);
})(typeof self !== "undefined" ? self : this, function (T) {
  "use strict";

  const MAX_BYTES = 2 * 1024 * 1024;   // 2 MB
  const MAX_ROWS = 5000;               // data rows (the header row is not counted)
  const PREVIEW_ROWS = 10;
  const DATE_FORMATS = ["DD/MM/YYYY", "YYYY-MM-DD", "DD-MM-YYYY"];

  // ------------------------------------------------------------ file checks
  /** CSV only, not empty, at most 2 MB. `file` is { name, size } (a browser File has both). Returns a message or null. */
  function checkFile(file) {
    const name = String((file && file.name) || "");
    if (!/\.csv$/i.test(name)) {
      return `"${name || "This file"}" is not a CSV file. Fynex can import .csv files only: in your bank's website or app, download `
        + "the statement as CSV (Excel .xlsx and PDF statements cannot be read).";
    }
    if (!(file.size > 0)) return "This file is empty.";
    if (file.size > MAX_BYTES) {
      return `This file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 2 MB: download a shorter date range (for example one or two months) and import each file.`;
    }
    return null;
  }

  // ------------------------------------------------------------ CSV text -> rows
  /** The separator: comma, semicolon or tab, whichever appears most in the first line (outside quotes). */
  function guessDelimiter(text) {
    const first = [];
    let inQ = false;
    for (const ch of text) {
      if (ch === '"') inQ = !inQ;
      else if (!inQ && (ch === "\n" || ch === "\r")) break;
      else if (!inQ) first.push(ch);
    }
    const count = (d) => first.filter((c) => c === d).length;
    return [",", ";", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best), ",");
  }

  /** Split CSV text into rows of trimmed cells (RFC 4180: "quoted, cells", "" inside quotes, line breaks inside quotes,
   *  CRLF or LF). A byte-order mark is removed and empty lines are dropped.
   *  Returns { rows, delimiter } or { error }. */
  function parseCsv(text) {
    const src = String(text ?? "").replace(/^\uFEFF/, "");
    if (!src.trim()) return { error: "This file has no rows." };
    const delimiter = guessDelimiter(src);
    const rows = [];
    let row = [], cell = "", inQ = false, line = 1, quoteLine = 0;
    const endCell = () => { row.push(cell.trim()); cell = ""; };
    const endRow = () => { endCell(); if (row.some((c) => c !== "")) rows.push(row); row = []; };
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQ) {
        if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
        else { if (ch === "\n") line++; cell += ch; }
      } else if (ch === '"') { inQ = true; quoteLine = line; }
      else if (ch === delimiter) endCell();
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && src[i + 1] === "\n") i++;
        endRow(); line++;
      } else cell += ch;
    }
    if (inQ) return { error: `Line ${quoteLine} opens a quote (") that is never closed, so the file cannot be read. Check the file in a text editor.` };
    endRow();
    if (!rows.length) return { error: "This file has no rows." };
    return { rows, delimiter };
  }

  /** At most 5,000 data rows. Returns a message or null. */
  function checkRowCount(rows, header) {
    const n = rows.length - (header ? 1 : 0);
    if (n < 1) return "This file has column names but no transactions.";
    if (n > MAX_ROWS) return `This file has ${n.toLocaleString("en-US")} rows. The limit is ${MAX_ROWS.toLocaleString("en-US")}: download a shorter date range and import each file.`;
    return null;
  }

  // ------------------------------------------------------------ guesses (the user can change all of them)
  const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const HEADERS = {
    date: /\b(date|tarikh)\b/,
    description: /\b(description|details?|particulars|narration|narrative|transaction|reference|keterangan|butiran|merchant|payee|memo|remarks?)\b/,
    debit: /\b(debit|debits|dr|withdrawals?|money out|paid out|keluar|pengeluaran)\b/,
    credit: /\b(credit|credits|cr|deposits?|money in|paid in|masuk|kemasukan)\b/,
    amount: /\b(amount|amaun|jumlah|value)\b/,
    skip: /\b(balance|baki)\b/,
  };

  /** True when the first row looks like column names: no cell in it is a date or an amount, and at least one cell has letters. */
  function guessHeader(rows) {
    const first = rows[0] || [];
    const looksData = first.some((c) => DATE_FORMATS.some((f) => parseDate(c, f).value) || (c !== "" && parseMoney(c).value !== undefined));
    return !looksData && first.some((c) => /[a-z]/i.test(c));
  }

  /** Column indexes (or -1) from common header names: Date, Description, Debit, Credit, Amount (and a few variants,
   *  including Malay). A column named Balance is never picked. mode is "debitcredit" when both a Debit and a Credit
   *  column are found, else "amount". */
  function guessMapping(headers) {
    const h = headers.map(norm);
    const used = new Set();
    const pick = (re) => {
      const i = h.findIndex((x, k) => !used.has(k) && x && re.test(x) && !HEADERS.skip.test(x));
      if (i >= 0) used.add(i);
      return i;
    };
    const date = pick(HEADERS.date);
    const debit = pick(HEADERS.debit), credit = pick(HEADERS.credit);
    const amount = pick(HEADERS.amount);
    const description = pick(HEADERS.description);
    const mode = debit >= 0 && credit >= 0 ? "debitcredit" : "amount";
    return { mode, date, description, amount, debit: mode === "debitcredit" ? debit : -1, credit: mode === "debitcredit" ? credit : -1 };
  }

  /** The date format that reads the most of these values (ties: the order of DATE_FORMATS). */
  function guessDateFormat(values) {
    const sample = values.filter((v) => String(v).trim()).slice(0, 50);
    let best = DATE_FORMATS[0], bestN = -1;
    DATE_FORMATS.forEach((f) => {
      const n = sample.filter((v) => parseDate(v, f).value).length;
      if (n > bestN) { best = f; bestN = n; }
    });
    return best;
  }

  // ------------------------------------------------------------ cells
  /** A date in one of DATE_FORMATS -> "YYYY-MM-DD". Day and month may have 1 or 2 digits; a time after the date
   *  ("05/11/2026 14:32" or "2026-11-05T14:32") is ignored. Returns { value } or { error }. */
  function parseDate(input, format) {
    const s = String(input ?? "").trim().split(/[\sT]/)[0];
    if (!s) return { error: "No date." };
    const sep = format === "DD/MM/YYYY" ? "/" : "-";
    const m = format === "YYYY-MM-DD" ? s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) : s.match(new RegExp(`^(\\d{1,2})\\${sep}(\\d{1,2})\\${sep}(\\d{4})$`));
    if (!m) return { error: `"${s}" is not a date in the format ${format}.` };
    const [y, mo, d] = format === "YYYY-MM-DD" ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
    const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (!T.isValidDate(iso)) return { error: `"${s}" is not a real date (${format}).` };
    return { value: iso };
  }

  /** An amount cell -> a signed number in RM. Accepts "RM" or "MYR" (before or after), thousands commas, a minus sign
   *  (before or after the number), brackets for a negative amount, a leading "+", and a "DR" (money out, negative) or
   *  "CR" (money in, positive) suffix. Empty or "-" means no amount. Returns { value }, { empty: true } or { error }. */
  function parseMoney(input) {
    let s = String(input ?? "").trim();
    if (s === "" || s === "-") return { empty: true };
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
    s = s.replace(/\s+/g, "");
    const suffix = s.match(/(DR|CR)$/i);
    if (suffix) { if (suffix[1].toUpperCase() === "DR") neg = !neg; s = s.slice(0, -2); }
    s = s.replace(/^(RM|MYR)/i, "").replace(/(RM|MYR)$/i, "");
    if (/^-/.test(s)) { neg = !neg; s = s.slice(1); } else if (/-$/.test(s)) { neg = !neg; s = s.slice(0, -1); } else if (/^\+/.test(s)) s = s.slice(1);
    s = s.replace(/^(RM|MYR)/i, "");
    if (s === "") return { error: `"${String(input).trim()}" is not an amount.` };
    if (s.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return { error: `"${String(input).trim()}" is not an amount (commas only as thousands separators, e.g. 1,250.50).` };
    s = s.replace(/,/g, "");
    if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return { error: `"${String(input).trim()}" is not an amount.` };
    if (/\.\d{3,}$/.test(s)) return { error: `"${String(input).trim()}" has more than 2 decimal places.` };
    const value = Math.round(Number(s) * 100) / 100;
    return { value: neg && value !== 0 ? -value : value };
  }

  // ------------------------------------------------------------ category suggestion (keyword rules, not AI)
  /** Checked in this order; the first rule with a keyword in the description wins. A keyword matches whole words only
   *  ("TM" matches "TM UNIFI" but not "ATM"), case does not matter, and punctuation counts as a space
   *  ("GRAB*RIDE" -> GRAB RIDE). Expense rules are used for money out, income rules for money in. No match:
   *  Others (expense) or Other income (income). */
  const KEYWORD_RULES = [
    { type: "expense", category: "Food", keywords: ["GRABFOOD", "GRAB FOOD", "FOODPANDA", "SHOPEEFOOD", "MCD", "MCDONALD", "MCDONALDS", "KFC",
      "FOOD", "RESTORAN", "RESTAURANT", "CAFE", "KOPITIAM", "MAMAK", "NASI", "STARBUCKS", "TEALIVE", "ZUS", "SUBWAY", "PIZZA", "DOMINOS",
      "MARRYBROWN", "TESCO", "LOTUS", "LOTUSS", "GIANT", "MYDIN", "JAYA GROCER", "SPEEDMART", "7 ELEVEN", "7ELEVEN", "FAMILYMART", "GROCER", "GROCERY"] },
    { type: "expense", category: "Transport", keywords: ["GRAB", "TNG", "TOUCH N GO", "TOUCHNGO", "PETRONAS", "SHELL", "PETRON", "CALTEX", "BHP",
      "LRT", "MRT", "RAPIDKL", "KTM", "TOLL", "PARKING", "PARKIR", "MYCAR", "AIRASIA RIDE", "BOLT"] },
    { type: "expense", category: "Bills", keywords: ["TNB", "TENAGA", "UNIFI", "TM", "TELEKOM", "MAXIS", "CELCOM", "DIGI", "UMOBILE", "U MOBILE",
      "ASTRO", "SYABAS", "AIR SELANGOR", "INDAH WATER", "IWK", "BILL", "INSURANCE", "TAKAFUL", "RENT", "SEWA"] },
    { type: "expense", category: "Shopping", keywords: ["SHOPEE", "LAZADA", "ZALORA", "UNIQLO", "IKEA", "MR DIY", "MRDIY", "WATSONS", "GUARDIAN",
      "AEON", "PADINI", "DECATHLON", "SEPHORA", "TAOBAO"] },
    { type: "expense", category: "Entertainment", keywords: ["NETFLIX", "SPOTIFY", "YOUTUBE", "DISNEY", "GSC", "TGV", "CINEMA", "MBO",
      "STEAM", "PLAYSTATION", "NINTENDO", "KARAOKE"] },
    { type: "income", category: "Salary", keywords: ["SALARY", "GAJI", "PAYROLL", "WAGES"] },
    { type: "income", category: "Allowance", keywords: ["ALLOWANCE", "ELAUN", "PTPTN", "BIASISWA", "SCHOLARSHIP", "STIPEND"] },
  ];
  const words = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  const RULES = KEYWORD_RULES.map((r) => ({ ...r, phrases: r.keywords.map(words) }));
  const hasPhrase = (tokens, phrase) => tokens.some((_, i) => phrase.every((p, k) => tokens[i + k] === p));

  /** { category, keyword } for a description; keyword is null when no rule matched (the default category). */
  function suggestCategory(description, type) {
    const tokens = words(description);
    for (const r of RULES) {
      if (r.type !== type) continue;
      const k = r.phrases.findIndex((p) => hasPhrase(tokens, p));
      if (k >= 0) return { category: r.category, keyword: r.keywords[k] };
    }
    return { category: type === "income" ? "Other income" : "Others", keyword: null };
  }

  // ------------------------------------------------------------ rows -> transactions to import
  const noteOf = (description) => [...String(description ?? "").replace(/\s+/g, " ").trim()].slice(0, T.NOTE_MAX).join("");
  /** Same date, same amount (to the sen) and the same description (case and spacing ignored) = the same transaction. */
  const dupKey = (date, amount, note) => `${date}|${Math.round(Number(amount) * 100)}|${String(note ?? "").replace(/\s+/g, " ").trim().toLowerCase()}`;

  /** Check the column choices. Returns a message or null. */
  function checkMapping(m, nCols) {
    const ok = (i) => Number.isInteger(i) && i >= 0 && i < nCols;
    if (!ok(m.date)) return "Choose the column with the date.";
    if (!ok(m.description)) return "Choose the column with the description.";
    if (m.mode === "debitcredit") {
      if (!ok(m.debit) || !ok(m.credit)) return "Choose both the Debit (money out) and the Credit (money in) column.";
      if (m.debit === m.credit) return "Debit and Credit must be two different columns.";
    } else if (!ok(m.amount)) return "Choose the column with the amount.";
    return null;
  }

  /** Turn the file's rows into transactions to import, duplicates and errors. Nothing is saved here.
   *  opts: { header, mapping: { mode, date, description, amount, debit, credit }, dateFormat,
   *          sign: "negativeOut" (negative or bracketed = money out; the default) | "positiveOut" (one amount column only) }
   *  existing: the transactions already in Fynex. line = the row's number in the file (the header is line 1).
   *  Returns { rows: [{ line, date, type, amount, category, keyword, note, cut }], duplicates: [{ line, date, type, amount, note }],
   *            errors: [{ line, reason, cells }], total } or { error }. */
  function buildImport(allRows, opts, existing, today) {
    const header = !!opts.header, m = opts.mapping || {};
    const nCols = Math.max(0, ...allRows.map((r) => r.length));
    const bad = checkMapping(m, nCols) || checkRowCount(allRows, header);
    if (bad) return { error: bad };
    if (!DATE_FORMATS.includes(opts.dateFormat)) return { error: "Choose a date format." };
    const seen = new Set((existing || []).map((t) => dupKey(t.date, t.amount, t.note)));
    const out = { rows: [], duplicates: [], errors: [], total: 0 };
    allRows.slice(header ? 1 : 0).forEach((cells, k) => {
      const line = k + (header ? 2 : 1);
      out.total += 1;
      const cell = (i) => (cells[i] ?? "").trim();
      const fail = (reason) => out.errors.push({ line, reason, cells });
      const d = parseDate(cell(m.date), opts.dateFormat);
      if (d.error) return fail(d.error);
      let signed;
      if (m.mode === "debitcredit") {
        const dr = parseMoney(cell(m.debit)), cr = parseMoney(cell(m.credit));
        if (dr.error) return fail(`Debit: ${dr.error}`);
        if (cr.error) return fail(`Credit: ${cr.error}`);
        const out_ = dr.empty ? 0 : Math.abs(dr.value), in_ = cr.empty ? 0 : Math.abs(cr.value);
        if (!out_ && !in_) return fail("No amount in Debit or Credit.");
        if (out_ && in_) return fail("Both Debit and Credit have an amount, so it is not clear whether money went out or came in.");
        signed = out_ ? -out_ : in_;
      } else {
        const a = parseMoney(cell(m.amount));
        if (a.error) return fail(a.error);
        if (a.empty) return fail("No amount.");
        if (a.value === 0) return fail("The amount is RM 0.");
        signed = opts.sign === "positiveOut" ? -a.value : a.value;
      }
      const type = signed < 0 ? "expense" : "income";
      const description = cell(m.description).replace(/\s+/g, " ");
      const note = noteOf(description);
      const s = suggestCategory(description, type);
      const v = T.validateTransaction({ type, amount: Math.abs(signed), category: s.category, date: d.value, note }, today);
      if (v.errors) return fail(Object.values(v.errors).join(" "));
      const t = v.value;
      if (seen.has(dupKey(t.date, t.amount, t.note))) return out.duplicates.push({ line, date: t.date, type, amount: t.amount, note: t.note });
      out.rows.push({ line, date: t.date, type, amount: t.amount, category: t.category, keyword: s.keyword, note: t.note,
        cut: [...description].length > T.NOTE_MAX });
    });
    return out;
  }

  /** The rows the user confirmed (with any category they changed) -> transactions to store, each checked again with
   *  the Add form's rules. Returns { value: [...] } or { errors: [...] }. */
  function toTransactions(rows, today, newId, now = Date.now()) {
    const value = [], errors = [];
    rows.forEach((r, i) => {
      const v = T.validateTransaction(r, today);
      if (v.errors) errors.push(`Line ${r.line}: ${Object.values(v.errors).join(" ")}`);
      else value.push({ ...v.value, id: newId(), added: now + i });
    });
    return errors.length ? { errors } : { value };
  }

  return { MAX_BYTES, MAX_ROWS, PREVIEW_ROWS, DATE_FORMATS, KEYWORD_RULES, checkFile, guessDelimiter, parseCsv, checkRowCount,
    guessHeader, guessMapping, guessDateFormat, parseDate, parseMoney, suggestCategory, dupKey, checkMapping, buildImport, toTransactions };
});
