# Financial Assistant for Expense Analysis and Spending Prediction

A Flask web app that predicts next month's spending with a Random Forest model trained on the
Berka Czech bank dataset (PKDD'99, 1993-1998, amounts in CZK).

## Install (Windows, VS Code terminal)

```powershell
cd "D:\DEGREE\Sem 5\Final Year Project\fyp project"
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

If PowerShell blocks `activate`, run this once and try again:
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

## Run

```powershell
python check_features.py        # quick check: app features match training (should say "All checks passed")
python app.py                   # starts the app and opens http://127.0.0.1:5000 in your browser
```

Press `Ctrl + C` in the terminal to stop it. To use another port: `$env:PORT=5050; python app.py`.
Add `?demo=1` to any page address (e.g. http://127.0.0.1:5000/?demo=1) to open it filled with demo data.
Chart.js and the fonts are bundled in `static/vendor/` (no internet needed). Fynex is also an installable app (PWA):
see *Use it on your phone* below.

## Use it on your phone (install as an app)

Fynex has a web app manifest (`/manifest.webmanifest`) and a service worker (`/sw.js`). Once installed it opens from
the home screen, full screen. The pages, styles, scripts, Chart.js, the fonts and the icons are saved on the device, so
the pages open without a connection. Transactions, budgets, starting history, balance and the savings goal are in
IndexedDB, so they work offline too. The forecast (and Insights, Sample accounts) needs the Fynex server. Offline,
these show *Forecast needs a connection to the Fynex server.* instead of an error.

**Open it from a phone on the same Wi-Fi** (to look at it; no installing, no offline):

```powershell
$env:FA_HOST="0.0.0.0"; python app.py   # the terminal prints the address for the phone, e.g. http://192.168.1.20:5000
```

If Windows Firewall asks, allow Python on **Private networks** only. Do not do this on public Wi-Fi.

**Installing and offline use need HTTPS or localhost.** Browsers allow service workers and installing only on a
secure address: `https://...`, or `http://localhost` / `http://127.0.0.1` on the same device. A plain Wi-Fi
address such as `http://192.168.1.20:5000` is not secure to the browser. Over that address the app works while
connected, but there is no offline copy and no *Install Fynex* button (Settings, *Use Fynex as an app*, says so).
On iPhone, *Add to Home Screen* still adds an icon, but it does not open offline.

Ways to show installing and offline in a demo, safest first:

1. **On the laptop (simplest; nothing leaves the computer).** Run `python app.py`, open http://127.0.0.1:5000 in
   Chrome or Edge and click **Install Fynex** in the top bar (or the install icon in the address bar). To show offline
   use, stop the server (`Ctrl + C`) or tick *Offline* in DevTools (F12 > Network), then open the pages.
2. **Android phone over a USB cable (safe; nothing is exposed to the network).** On the phone, turn on *Developer
   options* > *USB debugging* and connect it to the laptop. On the laptop, open `chrome://inspect/#devices` (Edge:
   `edge://inspect/#devices`), click **Port forwarding**, add `5000` -> `localhost:5000`, tick *Enable port forwarding*
   and click Done. On the phone, open http://localhost:5000 in Chrome and tap **Install Fynex** (or *⋮* >
   *Install app*). The phone counts it as localhost, so offline use works. The forecast works while the cable is connected.
3. **iPhone (or Android without a cable): a temporary HTTPS tunnel.** For example, a Cloudflare quick tunnel:
   `cloudflared tunnel --url http://localhost:5000` prints an `https://<random>.trycloudflare.com` address. Open it
   in Safari, then *Share* > *Add to Home Screen*. While the tunnel runs, anyone who has that address can open the app.
   They do not see your data, which stays on each device, and the server saves nothing. Do not share the address,
   and stop the tunnel (`Ctrl + C`) after the demo. Each run gives a new address, and the installed app and its data
   belong to that address, so install it again for the next demo.

For the demo, use option 1 on the laptop and option 2 for an Android phone. Use option 3 only to show an iPhone.

**Updates.** The service worker's cache is named `fynex-<version>`. `app.py` makes the version from the file list
and file times, so after any change the browser installs the new service worker, which saves the new files and
deletes the old cache. The pages are always fetched from the server first and the saved copy is used only offline,
so a new version shows up on the next page you open.

## Pages

| Page | Address | What it shows |
|------|---------|---------------|
| Home | `/` | Tracker first: *This month* (spent, earned, left over, spending against your budgets), budget bars (top 3, *See all*), recent transactions (last 5, *See all*) and the **prediction card** for the month being predicted (predicted total, likely range bar, one-line comparison with the last month, links to *Why?* and *Health*), or *Add 6 months of history to unlock your forecast* with a button to the starting history. Below: savings goal, money tip, quick actions. Before any data: a welcome screen with **Load demo data**. An **Add expense** button (sidebar on desktop, raised **+** in the phone bar) opens a bottom sheet on every page. |
| Transactions | `/transactions` | Add, edit and delete expenses and income; list grouped by month with search, filters and month totals; **Load demo data** / **Remove demo data**. **Import bank statement (CSV)**: read only in the browser (never uploaded); preview and column mapping (Date, Description, Amount or Debit/Credit), date formats DD/MM/YYYY, YYYY-MM-DD, DD-MM-YYYY; categories suggested by keyword rules (editable); duplicates and rows with errors listed; nothing saved until confirmed; CSV only, 2 MB, 5,000 rows. Sample: `static/samples/sample_bank_statement.csv`. |
| Budgets | `/budgets` | Monthly limit per expense category, progress and state (On track / Near limit / Over budget), simple pace estimate, **Suggest budgets from my forecast**. |
| Forecast details (More) | `/forecast` | From your monthly totals: this month's prediction, worked out automatically once there are 6 complete months (from transactions and/or the **starting history**: totals typed in for up to 12 past months; first use shows this step at `/forecast#start`). **Quick forecast (manual entry)** (`/forecast?quick=1`): editable months table with a live preview, then next month's prediction, likely range, projected savings, the reasons (SHAP), a what-if tool and a budget check. Both views have **Health** (Financial Health Score) and **Goal** tabs: a savings goal projected from the forecast (expected / pessimistic / optimistic, On track / At risk / Off track), worked out in the browser. |
| Insights | `/insights` | View only, built from your transactions (no input form: spending and income are added on Transactions). Financial Health Score and savings rate at the top; then a month selector (default: this month; earlier months with expenses can be picked) with total spent, spending by category (donut, bars, details table), largest category and its share, share of income spent, each category compared with the month before, and the written insights (`/api/categories`); month to month (KPIs, spending and income chart, your months so far). A month without expenses shows *No expenses this month yet* with **Add expense**. `/analysis` (the former Expense analysis) redirects here. |
| Settings | `/settings` | Optional current account balance; starting history and the source of each month; data summary (including the savings goal); **Export my data**, **Import backup**, **Delete all my data**. |
| Sample accounts | `/accounts` | Real Berka accounts (CZK): history, categories, prediction, reasons and predicted vs actual for 1998. |
| Model performance | `/performance` | Model comparison, time-based split, ARIMA/Prophet comparison and figures. |
| About | `/about` | What the app does, the data, how the prediction works, limitations. |
| (app files) | `/manifest.webmanifest`, `/sw.js` | Installable app: manifest (name, colours, icons) and the service worker (offline copy of the pages). |

## How it is built

```
Browser (HTML + CSS + JavaScript, Chart.js)
   |  transactions, starting history, budgets and balance are stored only on the device (IndexedDB, db.js);
   |  tracker-core.js adds them up and only monthly / category totals are sent as JSON;
   |  Quick forecast numbers are kept in the tab (sessionStorage)
   v
Flask (app.py)  ->  spending_core.py  ->  models/best_model.joblib (Random Forest) + SHAP
```

| API endpoint | Purpose |
|--------------|---------|
| `POST /api/forecast` | Validate the user's months, predict next month, savings, comparison, SHAP reasons |
| `POST /api/whatif` | Prediction with spending or income changed over the last 3 months |
| `POST /api/budget` | Compare a planned budget with the likely range |
| `POST /api/categories` | Validate the category table and produce insights |
| `GET /api/accounts`, `GET /api/accounts/<id>` | Sample account list, and one account's history, prediction and 1998 backtest |

## Files

| File / folder | Purpose |
|---------------|---------|
| `01`-`05_*.py` | Data preparation, EDA, features and split, model training, time-series models |
| `spending_core.py` | Shared feature building, scaling, prediction range, validation, budget rules, SHAP text |
| `app.py` | The Flask web app (pages + JSON API) |
| `templates/` | HTML pages (`base.html` holds the sidebar and top bar) |
| `static/css/app.css` | All styling |
| `static/js/` | `common.js` (helpers, charts, demo data), `db.js` (IndexedDB storage), `tracker-core.js` (pure tracker rules: validation, monthly totals, pace, budget states, suggestions, demo data), `tracker.js` (shared tracker UI), `history.js` (starting-history form) and one script per page |
| `tests/test_tracker.js` | Automated tests for `tracker-core.js` (`node tests/test_tracker.js`; also run by `check_features.py`) |
| `static/js/pwa.js`, `templates/sw.js`, `static/manifest.webmanifest`, `static/img/icons/` | Installable app: service worker registration, *Install Fynex* button, iPhone hint and online / offline state; the service worker (rendered by `app.py` with the file list and version); manifest; icons |
| `tools/make_icons.py` | Draws the app icons (192, 512, maskable, apple-touch-icon) from the logo's shapes: `python tools/make_icons.py` |
| `static/vendor/` | Chart.js 4.4.1 (MIT), Inter, Space Grotesk (SIL OFL, licence in `tools/licenses/`) and Material Symbols fonts (open licences) |
| `tools/subset_icons.py` | Trims the icon font to the icons the app uses (3 MB to about 107 KB). Re-run after adding a new icon: `pip install fonttools brotli`, then `python tools/subset_icons.py` |
| `check_features.py` | Checks the app builds the same features and predictions as training, runs the tracker tests and checks that the forecast from the demo transactions equals the forecast from the same totals typed in |
| `old_flask_api.py` | The original Flask API for the Flutter app (previously `app.py`), kept for reference only |

The app uses the existing `models/best_model.joblib`, `data/processed/*.csv`, `results/*.csv` and
`figures/*.png`. It does not retrain anything.

## How user amounts (RM) are handled

The model was trained on CZK amounts. The app rescales the user's numbers so that their median monthly
spending equals the dataset's median (scale = dataset median / user median). It predicts, then divides
the result by the same scale to get back to RM. If the latest month's number of transactions or balance
is missing, the dataset median is used and the user is told.

**Privacy:** there is no login and no server database. Your transactions and savings goal never leave the device; they stay
there after the tab or browser is closed, until you use *Delete all my data* (Settings) or clear the site's data.

**Limitation:** this is an estimate only. The model was trained on Czech bank data from the 1990s, where
people spent almost all of their income. It is not financial advice.
