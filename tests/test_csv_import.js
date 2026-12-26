/* Tests for the CSV bank statement import (static/js/csv-import.js), the same file the Transactions page uses.
   Run:  node tests/test_csv_import.js        (check_features.py runs it too)
   Each check has an ID (CSV-xx) used in the functional test table. */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");
const C = require("../static/js/csv-import.js");
const T = require("../static/js/tracker-core.js");

const TODAY = "2026-12-26";                 // fixed date, so the results are the same on every run
let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`OK  ${name}`); }
  catch (e) { console.log(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
}
const DC = { mode: "debitcredit", date: 0, description: 1, debit: 2, credit: 3, amount: -1 };
const AM = { mode: "amount", date: 0, description: 1, amount: 2, debit: -1, credit: -1 };
const build = (csv, mapping, extra = {}, existing = []) => {
  const p = C.parseCsv(csv);
  assert.ok(!p.error, p.error);
  return C.buildImport(p.rows, { header: true, mapping, dateFormat: "DD/MM/YYYY", sign: "negativeOut", ...extra }, existing, TODAY);
};

// ---------------------------------------------------------------- file limits
check("CSV-01 file type: only .csv (any case); .xlsx, .pdf and no extension are refused with a message", () => {
  assert.equal(C.checkFile({ name: "statement.csv", size: 1200 }), null);
  assert.equal(C.checkFile({ name: "STATEMENT.CSV", size: 1200 }), null);
  for (const name of ["statement.xlsx", "statement.pdf", "statement"]) assert.match(C.checkFile({ name, size: 1200 }), /not a CSV file/);
});

check("CSV-02 file size: empty refused; exactly 2 MB accepted; 2 MB + 1 byte refused with the size in the message", () => {
  assert.match(C.checkFile({ name: "a.csv", size: 0 }), /empty/);
  assert.equal(C.checkFile({ name: "a.csv", size: 2 * 1024 * 1024 }), null);
  assert.match(C.checkFile({ name: "a.csv", size: 2 * 1024 * 1024 + 1 }), /2\.0 MB\. The limit is 2 MB/);
});

check("CSV-03 row limit: 5,000 data rows accepted, 5,001 refused; a header with no rows refused", () => {
  const rows = (n) => [["Date", "Description", "Amount"], ...Array.from({ length: n }, () => ["01/12/2026", "X", "-1"])];
  assert.equal(C.checkRowCount(rows(5000), true), null);
  assert.match(C.checkRowCount(rows(5001), true), /5,001 rows\. The limit is 5,000/);
  assert.match(C.checkRowCount(rows(0), true), /no transactions/);
  assert.match(build("Date,Description,Amount\n" + "01/12/2026,X,-1\n".repeat(5001), AM).error, /The limit is 5,000/);
});

// ---------------------------------------------------------------- CSV parsing
check("CSV-04 parsing: quoted cells with commas, \"\" inside quotes, line breaks in quotes, CRLF, BOM and empty lines", () => {
  const p = C.parseCsv('\uFEFFDate,Description,Amount\r\n01/12/2026,"IKEA, HOME ""BIG"" SALE","-1,245.90"\r\n\r\n02/12/2026,"TWO\nLINES",-5\r\n');
  assert.equal(p.delimiter, ",");
  assert.deepEqual(p.rows, [["Date", "Description", "Amount"], ["01/12/2026", 'IKEA, HOME "BIG" SALE', "-1,245.90"], ["02/12/2026", "TWO\nLINES", "-5"]]);
});

check("CSV-05 parsing: semicolon and tab separators are detected; an unclosed quote is an error naming the line", () => {
  assert.equal(C.parseCsv("Date;Description;Amount\n01/12/2026;KFC;-10").rows[1][1], "KFC");
  assert.equal(C.parseCsv("Date\tDescription\tAmount\n01/12/2026\tKFC\t-10").rows[1][2], "-10");
  assert.match(C.parseCsv('Date,Description\n01/12/2026,"KFC\n02/12/2026,GRAB').error, /Line 2 opens a quote/);
  assert.match(C.parseCsv("  \n\n").error, /no rows/);
});

// ---------------------------------------------------------------- dates
check("CSV-06 dates: DD/MM/YYYY, YYYY-MM-DD and DD-MM-YYYY (1- or 2-digit day and month; a time after the date is ignored)", () => {
  assert.deepEqual(C.parseDate("05/11/2026", "DD/MM/YYYY"), { value: "2026-11-05" });
  assert.deepEqual(C.parseDate("5/1/2026", "DD/MM/YYYY"), { value: "2026-01-05" });
  assert.deepEqual(C.parseDate("2026-11-05", "YYYY-MM-DD"), { value: "2026-11-05" });
  assert.deepEqual(C.parseDate("2026-11-05T14:32:00", "YYYY-MM-DD"), { value: "2026-11-05" });
  assert.deepEqual(C.parseDate("05-11-2026", "DD-MM-YYYY"), { value: "2026-11-05" });
  assert.deepEqual(C.parseDate("05/11/2026 14:32", "DD/MM/YYYY"), { value: "2026-11-05" });
});

check("CSV-07 dates: impossible dates, the wrong format and empty cells are errors", () => {
  assert.match(C.parseDate("31/11/2026", "DD/MM/YYYY").error, /not a real date/);
  assert.match(C.parseDate("29/02/2026", "DD/MM/YYYY").error, /not a real date/);
  assert.match(C.parseDate("2026-11-05", "DD/MM/YYYY").error, /not a date in the format DD\/MM\/YYYY/);
  assert.match(C.parseDate("05/11/2026", "DD-MM-YYYY").error, /not a date in the format DD-MM-YYYY/);
  assert.match(C.parseDate("", "DD/MM/YYYY").error, /No date/);
});

check("CSV-08 date format guess: the format that reads most values; ties go to DD/MM/YYYY", () => {
  assert.equal(C.guessDateFormat(["2026-11-05", "2026-11-06"]), "YYYY-MM-DD");
  assert.equal(C.guessDateFormat(["05-11-2026", "06-11-2026"]), "DD-MM-YYYY");
  assert.equal(C.guessDateFormat(["05/11/2026", "13/11/2026"]), "DD/MM/YYYY");
  assert.equal(C.guessDateFormat(["no date"]), "DD/MM/YYYY");
});

// ---------------------------------------------------------------- amounts
check("CSV-09 amounts: commas, \"RM\" / \"MYR\" before or after, a leading +", () => {
  assert.deepEqual(C.parseMoney("1,250.50"), { value: 1250.5 });
  assert.deepEqual(C.parseMoney("RM 1,250.50"), { value: 1250.5 });
  assert.deepEqual(C.parseMoney("RM1,250.50"), { value: 1250.5 });
  assert.deepEqual(C.parseMoney("1,250.50 RM"), { value: 1250.5 });
  assert.deepEqual(C.parseMoney("MYR 5"), { value: 5 });
  assert.deepEqual(C.parseMoney("+3,200.00"), { value: 3200 });
  assert.deepEqual(C.parseMoney("1,000,000.00"), { value: 1000000 });
});

check("CSV-10 amounts: negative (-12.50, 12.50-, -RM 12.50, RM -12.50), bracketed ((12.50), (RM 12.50)) and DR / CR suffixes", () => {
  for (const s of ["-12.50", "12.50-", "-RM 12.50", "RM -12.50", "(12.50)", "(RM 12.50)", "12.50 DR", "12.50DR"]) assert.deepEqual(C.parseMoney(s), { value: -12.5 }, s);
  assert.deepEqual(C.parseMoney("12.50 CR"), { value: 12.5 });
  assert.deepEqual(C.parseMoney("0.00"), { value: 0 });
});

check("CSV-11 amounts: empty and \"-\" mean no amount; more than 2 decimals, misplaced commas and text are errors", () => {
  assert.deepEqual(C.parseMoney(""), { empty: true });
  assert.deepEqual(C.parseMoney(" - "), { empty: true });
  assert.match(C.parseMoney("12.345").error, /more than 2 decimal places/);
  assert.match(C.parseMoney("1,25.00").error, /commas only as thousands separators/);
  assert.match(C.parseMoney("abc").error, /not an amount/);
  assert.match(C.parseMoney("RM").error, /not an amount/);
});

// ---------------------------------------------------------------- header and column guesses
check("CSV-12 column guess: Date / Description / Debit / Credit / Balance -> debit and credit columns; Balance never picked", () => {
  assert.deepEqual(C.guessMapping(["Date", "Description", "Debit", "Credit", "Balance"]),
    { mode: "debitcredit", date: 0, description: 1, debit: 2, credit: 3, amount: -1 });
  assert.deepEqual(C.guessMapping(["Transaction Date", "Details", "Amount (RM)", "Balance"]),
    { mode: "amount", date: 0, description: 1, amount: 2, debit: -1, credit: -1 });
  assert.deepEqual(C.guessMapping(["Tarikh", "Keterangan", "Amaun", "Baki"]),
    { mode: "amount", date: 0, description: 1, amount: 2, debit: -1, credit: -1 });
  assert.deepEqual(C.guessMapping(["Posting Date", "Withdrawal (DR)", "Deposit (CR)", "Transaction Description"]),
    { mode: "debitcredit", date: 0, description: 3, debit: 1, credit: 2, amount: -1 });
  assert.deepEqual(C.guessMapping(["A", "B", "C"]), { mode: "amount", date: -1, description: -1, amount: -1, debit: -1, credit: -1 });
});

check("CSV-13 header guess: column names -> header; a first row with a date or an amount -> no header", () => {
  assert.equal(C.guessHeader([["Date", "Description", "Amount"]]), true);
  assert.equal(C.guessHeader([["05/11/2026", "KFC", "-10.00"]]), false);
  assert.equal(C.guessHeader([["KFC", "-10.00"]]), false);
});

check("CSV-14 column choices are checked: date, description and amount (or two different Debit / Credit columns) are needed", () => {
  const rows = [["Date", "Description", "Debit", "Credit"], ["01/12/2026", "KFC", "10", ""]];
  const go = (mapping) => C.buildImport(rows, { header: true, mapping, dateFormat: "DD/MM/YYYY" }, [], TODAY).error;
  assert.match(go({ ...DC, date: -1 }), /column with the date/);
  assert.match(go({ ...DC, description: -1 }), /column with the description/);
  assert.match(go({ ...DC, credit: 2 }), /two different columns/);
  assert.match(go({ ...AM, amount: -1 }), /column with the amount/);
});

// ---------------------------------------------------------------- money in / money out
check("CSV-15 debit / credit: Debit = expense (money out), Credit = income (money in); a negative Debit is still money out", () => {
  const r = build("Date,Description,Debit,Credit\n01/12/2026,KFC,10.00,\n02/12/2026,SALARY,,\"3,200.00\"\n03/12/2026,GRAB,-15.60,", DC);
  assert.deepEqual(r.rows.map((x) => [x.type, x.amount, x.category]), [["expense", 10, "Food"], ["income", 3200, "Salary"], ["expense", 15.6, "Transport"]]);
  assert.equal(r.errors.length, 0);
});

check("CSV-16 debit / credit: both empty, or both with an amount, are errors with the reason; 0.00 counts as empty", () => {
  const r = build("Date,Description,Debit,Credit\n01/12/2026,BALANCE B/F,,\n02/12/2026,ODD,5.00,5.00\n03/12/2026,KFC,0.00,0.00\n04/12/2026,TNB,98.40,0.00", DC);
  assert.deepEqual(r.errors.map((e) => [e.line, e.reason]), [[2, "No amount in Debit or Credit."],
    [3, "Both Debit and Credit have an amount, so it is not clear whether money went out or came in."], [4, "No amount in Debit or Credit."]]);
  assert.deepEqual(r.rows.map((x) => [x.line, x.type, x.amount]), [[5, "expense", 98.4]]);
});

check("CSV-17 one amount column: negative or bracketed = expense, positive = income; 'positive = money out' flips it", () => {
  const csv = "Date,Description,Amount\n01/12/2026,KFC,-24.50\n02/12/2026,GRAB,(15.60)\n03/12/2026,SALARY,\"RM 3,200.00\"";
  assert.deepEqual(build(csv, AM).rows.map((x) => [x.type, x.amount]), [["expense", 24.5], ["expense", 15.6], ["income", 3200]]);
  assert.deepEqual(build(csv, AM, { sign: "positiveOut" }).rows.map((x) => x.type), ["income", "income", "expense"]);
});

check("CSV-18 bad rows: no amount, RM 0, a bad date, a bad amount, a future date and more than RM 1,000,000 are errors with the reason", () => {
  const r = build("Date,Description,Amount\n01/12/2026,A,\n01/12/2026,B,0.00\n31/11/2026,C,-5\n01/12/2026,D,12.3.4\n27/12/2026,E,-5\n"
    + "01/12/2026,F,\"-1,000,000.01\"\n01/12/2026,G,-5", AM);
  assert.deepEqual(r.errors.map((e) => [e.line, e.reason]), [[2, "No amount."], [3, "The amount is RM 0."], [4, '"31/11/2026" is not a real date (DD/MM/YYYY).'],
    [5, '"12.3.4" is not an amount.'], [6, "The date cannot be in the future."], [7, "The amount must be RM 1,000,000 or less."]]);
  assert.deepEqual(r.rows.map((x) => x.line), [8]);
  assert.equal(r.total, 7);
});

check("CSV-19 descriptions longer than 60 characters are cut to 60 for the note (and marked); spaces are tidied", () => {
  const long = "PAYMENT TO " + "X".repeat(70);
  const r = build(`Date,Description,Amount\n01/12/2026,${long},-5\n02/12/2026,  KFC    SUNWAY ,-5`, AM);
  assert.equal(r.rows[0].note.length, 60); assert.equal(r.rows[0].cut, true);
  assert.equal(r.rows[1].note, "KFC SUNWAY"); assert.equal(r.rows[1].cut, false);
});

// ---------------------------------------------------------------- category suggestion (keyword rules)
check("CSV-20 keyword rules: GRAB, TNG -> Transport; TNB, UNIFI, TM -> Bills; MCD, KFC, FOOD -> Food; SALARY, GAJI -> Salary", () => {
  const cat = (d, type = "expense") => C.suggestCategory(d, type).category;
  for (const d of ["GRAB*RIDE KL", "TNG EWALLET RELOAD"]) assert.equal(cat(d), "Transport", d);
  for (const d of ["TNB BILL PAYMENT", "UNIFI HOME FIBRE", "TM BILL DEC"]) assert.equal(cat(d), "Bills", d);
  for (const d of ["MCD SS15", "KFC SUNWAY", "FOOD COURT"]) assert.equal(cat(d), "Food", d);
  for (const d of ["SALARY NOV 2026", "GAJI DISEMBER"]) assert.equal(cat(d, "income"), "Salary", d);
});

check("CSV-21 keyword rules: whole words only (ATM is not TM), case ignored, GRABFOOD is Food, defaults Others / Other income", () => {
  const s = (d, type = "expense") => C.suggestCategory(d, type);
  assert.deepEqual(s("ATM WITHDRAWAL"), { category: "Others", keyword: null });
  assert.deepEqual(s("grab ride"), { category: "Transport", keyword: "GRAB" });
  assert.deepEqual(s("GRABFOOD ORDER"), { category: "Food", keyword: "GRABFOOD" });
  assert.deepEqual(s("REFUND SHOPEE", "income"), { category: "Other income", keyword: null });   // expense words do not apply to money in
  assert.deepEqual(s("SALARY ADVANCE REPAYMENT"), { category: "Others", keyword: null });         // income words do not apply to money out
  assert.equal(s("PTPTN ALLOWANCE", "income").category, "Allowance");
  assert.ok(C.KEYWORD_RULES.every((r) => (r.type === "income" ? T.INCOME_CATEGORIES : T.EXPENSE_CATEGORIES).includes(r.category)));
});

// ---------------------------------------------------------------- duplicates
check("CSV-22 duplicates: same date, amount and description (case and spaces ignored) as a transaction in Fynex -> skipped", () => {
  const existing = [{ id: "a", type: "expense", amount: 24.5, category: "Food", date: "2026-12-01", note: "kfc  sunway" }];
  const r = build("Date,Description,Amount\n01/12/2026,KFC SUNWAY,-24.50\n01/12/2026,KFC SUNWAY,-24.60\n02/12/2026,KFC SUNWAY,-24.50\n01/12/2026,KFC,-24.50", AM, {}, existing);
  assert.deepEqual(r.duplicates.map((d) => d.line), [2]);
  assert.deepEqual(r.rows.map((x) => x.line), [3, 4, 5]);       // another amount, another date or another description: imported
});

// ---------------------------------------------------------------- confirming
check("CSV-23 saving: a changed category is checked again; a category of the wrong type is refused; ids and times are set", () => {
  const r = build("Date,Description,Amount\n01/12/2026,ATM WITHDRAWAL,-200\n02/12/2026,TRANSFER,150", AM);
  let n = 0;
  const ok = C.toTransactions(r.rows.map((x, i) => (i === 0 ? { ...x, category: "Shopping" } : x)), TODAY, () => `id-${++n}`, 1000);
  assert.deepEqual(ok.value, [{ type: "expense", amount: 200, category: "Shopping", date: "2026-12-01", note: "ATM WITHDRAWAL", id: "id-1", added: 1000 },
    { type: "income", amount: 150, category: "Other income", date: "2026-12-02", note: "TRANSFER", id: "id-2", added: 1001 }]);
  assert.match(C.toTransactions([{ ...r.rows[1], category: "Food" }], TODAY, () => "x").errors[0], /^Line 3: Choose a category for this income/);
});

// ---------------------------------------------------------------- the sample file in the project
const SAMPLE = path.join(__dirname, "..", "static", "samples", "sample_bank_statement.csv");
const sampleText = fs.readFileSync(SAMPLE, "utf-8");
const parsed = C.parseCsv(sampleText);
const header = C.guessHeader(parsed.rows), mapping = C.guessMapping(parsed.rows[0]);
const fmt = C.guessDateFormat(parsed.rows.slice(1).map((r) => r[mapping.date]));
const first = C.buildImport(parsed.rows, { header, mapping, dateFormat: fmt, sign: "negativeOut" }, [], TODAY);
const sum = (type) => Math.round(first.rows.filter((x) => x.type === type).reduce((a, x) => a + Math.round(x.amount * 100), 0)) / 100;
const byCat = first.rows.reduce((a, x) => ({ ...a, [x.category]: (a[x.category] || 0) + 1 }), {});

check("CSV-24 sample file: guesses header, Date / Description / Debit / Credit and DD/MM/YYYY; 26 rows -> 24 to import, 0 duplicates, 2 errors", () => {
  assert.equal(header, true);
  assert.deepEqual(mapping, { mode: "debitcredit", date: 0, description: 1, debit: 2, credit: 3, amount: -1 });
  assert.equal(fmt, "DD/MM/YYYY");
  assert.equal(first.total, 26);
  assert.equal(first.rows.length, 24); assert.equal(first.duplicates.length, 0);
  assert.deepEqual(first.errors.map((e) => [e.line, e.cells[1], e.reason]), [[2, "BALANCE B/F", "No amount in Debit or Credit."], [27, "BALANCE C/F", "No amount in Debit or Credit."]]);
  assert.equal(first.rows.filter((x) => x.type === "expense").length, 19);
  assert.equal(first.rows.filter((x) => x.type === "income").length, 5);
  // opening balance RM 1,500.00 + income - expenses = the file's closing balance RM 5,413.90
  assert.equal(sum("expense"), 3181.1); assert.equal(sum("income"), 7095);
  assert.equal(Math.round((1500 + sum("income") - sum("expense")) * 100) / 100, 5413.9);
  assert.deepEqual(byCat, { Salary: 2, Bills: 5, Transport: 3, Food: 5, Shopping: 3, Entertainment: 2, "Other income": 2, Others: 1, Allowance: 1 });
  assert.equal(first.rows.find((x) => x.note === "IKEA DAMANSARA, HOME ITEMS").amount, 1245.9);   // quoted comma and thousands comma
});

check("CSV-25 sample file imported twice: the second time all 24 are 'already in Fynex' and nothing new is imported", () => {
  let n = 0;
  const saved = C.toTransactions(first.rows, TODAY, () => `s-${++n}`).value;
  const again = C.buildImport(parsed.rows, { header, mapping, dateFormat: fmt, sign: "negativeOut" }, saved, TODAY);
  assert.equal(again.rows.length, 0); assert.equal(again.duplicates.length, 24); assert.equal(again.errors.length, 2);
});

console.log(`\nSample file ${path.relative(path.join(__dirname, ".."), SAMPLE).replace(/\\/g, "/")}: ${first.total} rows -> ${first.rows.length} to import `
  + `(${first.rows.filter((x) => x.type === "expense").length} expenses RM ${sum("expense").toFixed(2)}, ${first.rows.filter((x) => x.type === "income").length} income RM ${sum("income").toFixed(2)}), `
  + `${first.duplicates.length} already in Fynex, ${first.errors.length} errors`);
console.log(process.exitCode ? `\nSome CSV import tests FAILED (${passed} passed).` : `\nAll ${passed} CSV import tests passed.`);
