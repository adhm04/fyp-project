"""
Financial Assistant for Expense Analysis and Spending Prediction - Flask web app.

Flask serves the pages (templates/) and a small JSON API. There is no login and no server database:
the expense tracker's transactions, starting history, budgets and settings stay on the user's device (IndexedDB in the
browser), and the Quick forecast's typed numbers stay in the tab (sessionStorage). The browser sends
only MONTHLY TOTALS to the API (never single transactions), which uses spending_core.py, the same
logic that check_features.py tests against training.

Pages                              API (JSON)
  /             Home                 POST /api/forecast     next-month prediction (+ overspending risk) from the user's months
  /transactions Transactions         POST /api/whatif       prediction with changed spending or income
  /budgets      Budgets              POST /api/budget       budget vs likely range
  /forecast     Forecast details     POST /api/categories   category validation + insights (used by Insights)
  /insights     Insights (view only; /analysis redirects here)  GET /api/accounts  sample account IDs
  /settings     Settings             GET  /api/accounts/<id> history, prediction, backtest
  /accounts     Sample accounts      POST /api/health       Financial Health Score (with or without a budget)
  /performance  Model performance
  /about        About
  /manifest.webmanifest, /sw.js     installable app: web app manifest and the service worker (offline pages)

Run:  python app.py      then open http://127.0.0.1:5000
      FA_HOST=0.0.0.0 python app.py   also reachable from a phone on the same Wi-Fi (see README)
"""

import hashlib
import os
import re
import socket
import threading
import webbrowser
from datetime import date
from functools import lru_cache
from html import escape
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from flask import Flask, Response, abort, jsonify, redirect, render_template, request, send_from_directory, url_for

import spending_core as core

BASE = Path(__file__).parent
DATA_DIR, RESULTS_DIR, FIG_DIR = BASE / "data/processed", BASE / "results", BASE / "figures"

app = Flask(__name__)
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 60 * 60 * 24 * 365  # browser keeps CSS/JS/fonts; pages open instantly


@app.url_defaults
def _static_version(endpoint, values):
    """Add ?v=<file mtime> to static URLs, so the long cache never serves an outdated file."""
    if endpoint == "static" and "filename" in values:
        try:
            values["v"] = int((Path(app.static_folder) / values["filename"]).stat().st_mtime)
        except OSError:
            pass

# ---------------------------------------------------------------- Data and model (loaded once)
bundle = joblib.load(BASE / "models/best_model.joblib")
assert bundle["features"] == core.FEATURES, "Model features differ from spending_core.FEATURES"
MODEL, MODEL_NAME = bundle["model"], bundle["name"]

# Overspending-risk classifier from 07_classification.py (optional: the forecast works without it)
RISK = None
if (BASE / "models/risk_classifier.joblib").exists():
    RISK = joblib.load(BASE / "models/risk_classifier.joblib")
    assert RISK["features"] == core.FEATURES, "Risk classifier features differ from spending_core.FEATURES"

MONTHLY = pd.read_csv(DATA_DIR / "monthly_spending.csv").sort_values(["account_id", "month"])
CATEGORY = pd.read_csv(DATA_DIR / "category_spending.csv")
TEST_PREDS = pd.read_csv(RESULTS_DIR / "test_predictions.csv")
MODEL_COMPARISON = pd.read_csv(RESULTS_DIR / "model_comparison.csv")
TS_COMPARISON = pd.read_csv(RESULTS_DIR / "time_series_comparison.csv")
ACCOUNTS = MONTHLY["account_id"].drop_duplicates().tolist()

TYPICAL = {  # dataset medians: scale normalisation and missing optional inputs
    "spend": float(MONTHLY["spend"].median()),
    "n_spend_tx": float(MONTHLY["n_spend_tx"].median()),
    "end_balance": float(MONTHLY["end_balance"].median()),
}

FIGURES = [
    ("fig1_spending_trend.png", "Average monthly spending over time"),
    ("fig2_spending_distribution.png", "Distribution of monthly spending (right-skewed)"),
    ("fig3_category_spending.png", "Spending by category"),
    ("fig4_seasonality.png", "Month-of-year pattern (seasonality)"),
    ("fig5_lag_relationship.png", "This month vs next month's spending"),
    ("fig6_income_vs_spending.png", "Income vs spending"),
    ("fig7_model_comparison.png", "Test MAE by model"),
    ("fig8_feature_importance.png", "Feature importance (Random Forest)"),
    ("fig9_actual_vs_predicted.png", "Actual vs predicted (Random Forest)"),
    ("fig10_ts_vs_ml.png", "Time-series models vs ML models"),
]


@lru_cache(maxsize=1)
def explainer():
    import shap  # imported on first use so the server starts quickly
    return shap.TreeExplainer(MODEL)


# ---------------------------------------------------------------- Helpers
def bold_md(text):
    """Escape text and turn **bold** markers (used by spending_core) into <strong>."""
    return re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", escape(text))


def num(value):
    """JSON value -> float, or NaN when empty. Raises ValueError for text that is not a number."""
    if value is None or (isinstance(value, str) and value.strip() == ""):
        return np.nan
    return float(value)


def label(month, fmt="%b %Y"):
    return pd.Period(str(month), freq="M").strftime(fmt)


def bad_request(errors):
    return jsonify({"ok": False, "errors": errors if isinstance(errors, list) else [errors]}), 400


def user_history(rows):
    """Validate the user's monthly rows. Returns (hist, scaled, scale, warnings, defaults_used) or errors."""
    try:
        table = pd.DataFrame([{
            "Month": r.get("month"), "Spending": num(r.get("spending")), "Income": num(r.get("income")),
            "Transactions": num(r.get("transactions")), "Balance": num(r.get("balance")),
        } for r in rows], columns=["Month", "Spending", "Income", "Transactions", "Balance"])
    except (TypeError, ValueError, AttributeError):
        return None, ["Amounts must be numbers."]
    hist, errors, warnings, defaults_used = core.validate_user_table(table, TYPICAL)
    if errors:
        return None, errors
    scaled, scale = core.scale_history(hist, TYPICAL["spend"], "balance" not in defaults_used,
                                       TYPICAL["end_balance"])
    return (hist, scaled, scale, warnings, defaults_used), None


def prediction_json(res):
    return {"prediction": res["prediction"], "low": res["low"], "high": res["high"],
            "recent_avg": res["recent_avg"],
            "month_label": res["predicted_month"].strftime("%B %Y"),
            "month_short": res["predicted_month"].strftime("%b %Y")}


def health_json(hist, res, scale, budget=None):
    """Financial Health Score for the user's forecast (spending_core.health_score), all amounts in RM."""
    trees = core.tree_predictions(MODEL, res["X"], scale)
    return core.health_score(float(hist["income"].iloc[-1]), res["prediction"], res["low"], res["high"],
                             trees, hist["spend"].astype(float), budget, "RM",
                             when="in " + res["predicted_month"].strftime("%B %Y"))


def reasons_json(res, months, scale, currency, owner, hidden=()):
    exp = core.explain(explainer(), res["X"], list(months), scale, currency, owner, hidden)
    return {"typical": exp["typical"], "other": exp["other"],
            "reasons": [{"effect": r["effect"], "sentence": r["sentence"]} for r in exp["reasons"]]}


# ---------------------------------------------------------------- Pages
# The Model performance page is hidden for now (menu link, dashboard link and About bullet, and /performance
# returns 404). Its code, template and data are all kept: set this back to True to bring the page back.
SHOW_PERFORMANCE = False

# Tracker first: the four everyday pages, then "More" (the same split as the phone bottom bar and its More sheet).
NAV = [
    ("Your money", [("dashboard", "/", "Home", "home"),
                    ("transactions", "/transactions", "Transactions", "receipt_long"),
                    ("budgets", "/budgets", "Budgets", "donut_small"),
                    ("insights", "/insights", "Insights", "insights")]),
    ("More", [("forecast", "/forecast", "Forecast details", "online_prediction"),
              ("accounts", "/accounts", "Sample accounts", "account_balance"),
              ("performance", "/performance", "Model performance", "monitoring"),
              ("about", "/about", "About", "info"),
              ("settings", "/settings", "Settings", "settings")]),
]
if not SHOW_PERFORMANCE:
    NAV = [(name, [item for item in items if item[0] != "performance"]) for name, items in NAV]


@app.context_processor
def layout_context():
    return {"nav": NAV, "today": date.today().strftime("%d %b %Y"), "model_name": MODEL_NAME,
            "show_performance": SHOW_PERFORMANCE}


@app.template_filter("money")
def money_filter(value, currency="CZK"):
    return core.fmt_money(float(value), currency)


@app.route("/")
def dashboard():
    return render_template("dashboard.html", page="dashboard", section="Your money", title="Home",
                           subtitle="Track your spending. See next month before it happens.")


@app.route("/transactions")
def transactions_page():
    return render_template("transactions.html", page="transactions", section="Your money", title="Transactions",
                           subtitle="Add what you spend and earn as you go. It stays on this device.")


@app.route("/budgets")
def budgets_page():
    return render_template("budgets.html", page="budgets", section="Your money", title="Budgets",
                           subtitle="Monthly limits per category, and how this month is going")


@app.route("/settings")
def settings_page():
    return render_template("settings.html", page="settings", section="More", title="Settings",
                           subtitle="Your balance, and your data on this device: back it up, restore it or delete it")


@app.route("/forecast")
def forecast_page():
    return render_template("forecast.html", page="forecast", section="More", title="Forecast details",
                           subtitle="Your spending prediction in full: likely range, savings, the reasons, what-if, Health Score and goal")


@app.route("/insights")
def insights_page():
    """Insights (view only): the Health Score, spending by category for a chosen month and month to month, from the
    transactions on this device (insights.js). There is no input form; spending and income are added on Transactions."""
    return render_template("insights.html", page="insights", section="Your money", title="Insights",
                           subtitle="Where your money goes: categories, month to month and your Financial Health Score",
                           categories=core.CATEGORIES)


@app.route("/analysis")
def analysis_page():
    """The old Expense analysis address (bookmarks, the old page's links): Insights."""
    return redirect(url_for("insights_page"))


@app.route("/accounts")
def accounts_page():
    return render_template("accounts.html", page="accounts", section="More", title="Sample accounts",
                           subtitle="Real Berka bank accounts: history, forecast and predicted vs actual",
                           currency="CZK", n_accounts=len(ACCOUNTS))


@app.route("/performance")
def performance_page():
    if not SHOW_PERFORMANCE:
        abort(404)
    comp = MODEL_COMPARISON.copy()
    chosen = comp.set_index("Model").loc[MODEL_NAME]
    best_base = comp[comp["Model"].str.startswith("Baseline")].sort_values("MAE").iloc[0]
    split = {}
    for name in ("train", "test"):
        t = pd.read_csv(DATA_DIR / f"{name}.csv", usecols=["account_id", "target_month"])
        split[name] = {"rows": len(t), "accounts": t["account_id"].nunique(),
                       "from": t["target_month"].min(), "to": t["target_month"].max()}
    gb = comp.set_index("Model").loc["Gradient Boosting"] if "Gradient Boosting" in set(comp["Model"]) else None

    def group(m, ts=False):
        if m == MODEL_NAME:
            return "Selected model"
        if m.startswith("Baseline"):
            return "Baseline"
        return "Time-series models" if ts and m in ("ARIMA", "Prophet") else "Other ML models"

    def records(df, ts=False):
        return [{"model": r["Model"], "mae": r["MAE"], "rmse": r["RMSE"], "r2": r["R2"],
                 "time": None if "Train time (s)" not in df or pd.isna(r.get("Train time (s)")) else r["Train time (s)"],
                 "group": group(r["Model"], ts)} for _, r in df.iterrows()]

    summary = FIG_DIR / "eda_summary.txt"
    return render_template(
        "performance.html", page="performance", section="More", title="Model performance",
        subtitle="How the models were trained, tested and compared", currency="CZK",
        chosen={"mae": chosen["MAE"], "r2": chosen["R2"], "time": chosen["Train time (s)"]},
        gain=1 - chosen["MAE"] / best_base["MAE"], best_base=best_base["Model"], split=split,
        gb=None if gb is None else {"r2": gb["R2"], "time": gb["Train time (s)"]},
        comparison=records(comp), ts_comparison=records(TS_COMPARISON, ts=True),
        figures=[(f, c) for f, c in FIGURES if (FIG_DIR / f).exists()],
        eda_summary=summary.read_text(encoding="utf-8") if summary.exists() else None)


@app.route("/about")
def about_page():
    mae = MODEL_COMPARISON.set_index("Model").loc[MODEL_NAME, "MAE"]
    return render_template("about.html", page="about", section="More", title="About",
                           subtitle="What the app does, the data behind it and its limits",
                           n_accounts=MONTHLY["account_id"].nunique(), n_rows=len(MONTHLY),
                           first=MONTHLY["month"].min(), last=MONTHLY["month"].max(), mae=mae)


# ---------------------------------------------------------------- Installable app (PWA)
@app.get("/manifest.webmanifest")
def manifest():
    return send_from_directory(app.static_folder, "manifest.webmanifest", mimetype="application/manifest+json",
                               max_age=0)


def app_shell():
    """Everything the service worker keeps for offline use: the pages and every file in static/, with the same
    ?v=<mtime> URLs the pages use. The cache name comes from these URLs and the template and app.py file times, so
    any change to the app gives a new cache (and the old one is deleted when the new service worker starts)."""
    static = Path(app.static_folder)
    files = sorted(p for p in static.rglob("*") if p.is_file() and p.name != "manifest.webmanifest")
    shell = [url_for("static", filename=p.relative_to(static).as_posix()) for p in files] + ["/manifest.webmanifest"]
    pages = [href for _, items in NAV for _, href, _, _ in items]
    stamp = [f"{p.name}:{int(p.stat().st_mtime)}" for p in sorted((BASE / "templates").glob("*"))]
    stamp += [f"app.py:{int(Path(__file__).stat().st_mtime)}", f"manifest:{int((static / 'manifest.webmanifest').stat().st_mtime)}"]
    version = hashlib.sha1("\n".join(pages + shell + stamp).encode()).hexdigest()[:10]
    return version, pages, shell


@app.get("/sw.js")
def service_worker():
    version, pages, shell = app_shell()
    body = render_template("sw.js", version=version, pages=pages, shell=shell)
    return Response(body, mimetype="text/javascript",
                    headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})


@app.route("/figures/<path:name>")
def figure(name):
    if name not in {f for f, _ in FIGURES}:
        abort(404)
    return send_from_directory(FIG_DIR, name)


# ---------------------------------------------------------------- API: the user's own numbers
@app.post("/api/forecast")
def api_forecast():
    data = request.get_json(silent=True) or {}
    out, errors = user_history(data.get("rows") or [])
    if errors:
        return bad_request(errors)
    hist, scaled, scale, warnings, defaults_used = out
    res = core.predict(MODEL, scaled, scale)
    income = float(hist["income"].iloc[-1])
    sav = core.projected_savings(income, res["prediction"], res["low"], res["high"])
    direction, message = core.compare_message(res["prediction"], res["recent_avg"])

    defaults_note = None
    if defaults_used:
        given = {"transactions": "the number of transactions", "balance": "your balance"}
        used = {"transactions": f"number of transactions = {TYPICAL['n_spend_tx']:.0f}",
                "balance": "end-of-month balance = the dataset's typical balance"}
        defaults_note = ("You did not give " + " and ".join(given[d] for d in defaults_used)
                         + " for your latest month, so typical dataset values were used ("
                         + "; ".join(used[d] for d in defaults_used) + ").")
    hidden = [{"transactions": "n_tx_lag0", "balance": "balance_end"}[d] for d in defaults_used]
    recent_income = hist["income"].iloc[-3:].mean()
    return jsonify({
        "ok": True,
        "months": [label(m) for m in hist["month"]],
        "spend": hist["spend"].tolist(), "income": hist["income"].tolist(),
        **prediction_json(res),
        "compare": {"direction": direction, "message": message},
        "risk": ({**core.overspend_risk(RISK["model"], res["X"], RISK["train_rate"]), "model": RISK["name"]}
                 if RISK else None),
        "savings": {**sav, "income": income, "latest_label": label(hist["month"].iloc[-1], "%B %Y")},
        "explanation": reasons_json(res, hist["month"], scale, "RM", "Your", hidden),
        "health": health_json(hist, res, scale),          # no budget yet: /api/health adds it
        "warnings": warnings, "defaults_note": defaults_note,
        "high_income_note": bool(res["recent_avg"] > 0 and recent_income > 1.3 * hist["spend"].iloc[-3:].mean()),
    })


@app.post("/api/health")
def api_health():
    """Financial Health Score for the user's months, with the budget from the budget check (or none)."""
    data = request.get_json(silent=True) or {}
    budget = data.get("budget")
    if budget is not None:
        try:
            budget = float(budget)
        except (TypeError, ValueError):
            return bad_request("budget must be a number.")
        if not np.isfinite(budget) or budget < 0:
            return bad_request("budget must be 0 or more.")
    out, errors = user_history(data.get("rows") or [])
    if errors:
        return bad_request(errors)
    hist, scaled, scale, _, _ = out
    res = core.predict(MODEL, scaled, scale)
    return jsonify({"ok": True, "health": health_json(hist, res, scale, budget)})


@app.post("/api/whatif")
def api_whatif():
    data = request.get_json(silent=True) or {}
    column = data.get("column")
    if column not in ("spend", "income"):
        return bad_request("column must be 'spend' or 'income'.")
    try:
        change = float(data.get("change", 0))
    except (TypeError, ValueError):
        return bad_request("change must be a number.")
    out, errors = user_history(data.get("rows") or [])
    if errors:
        return bad_request(errors)
    hist, scaled, scale, _, defaults_used = out
    base = core.predict(MODEL, scaled, scale)
    new = core.what_if(MODEL, scaled, scale, column, change, has_balance="balance" not in defaults_used)
    n = core.WHAT_IF_MONTHS
    recent = hist[column].iloc[-n:].astype(float)
    income = float(hist["income"].iloc[-1])
    new_income = max(income + change, 0.0) if column == "income" else income
    return jsonify({
        "ok": True, "months_changed": n,
        "period": f"{label(hist['month'].iloc[-n])} – {label(hist['month'].iloc[-1])}",
        "recent_min": float(recent.min()),
        "new_avg": float((recent + change).clip(lower=0).mean()),
        "prediction": base["prediction"], "new_prediction": new["prediction"],
        "diff": new["prediction"] - base["prediction"],
        "new_savings": new_income - new["prediction"],
        "savings_diff": (new_income - new["prediction"]) - (income - base["prediction"]),
        "has_balance": "balance" not in defaults_used,
    })


@app.post("/api/budget")
def api_budget():
    data = request.get_json(silent=True) or {}
    try:
        amount, low, pred, high = (float(data[k]) for k in ("amount", "low", "prediction", "high"))
    except (KeyError, TypeError, ValueError):
        return bad_request("amount, low, prediction and high must be numbers.")
    level, text = core.budget_risk(amount, low, pred, high)
    tone = {"High risk of overspending": "error", "Likely to exceed budget": "warning",
            "Probably within budget": "info", "Comfortably within budget": "success"}[level]
    return jsonify({"ok": True, "level": level, "text": text, "tone": tone})


@app.post("/api/categories")
def api_categories():
    data = request.get_json(silent=True) or {}
    try:
        table = pd.DataFrame([{"Category": r.get("category"), "Latest": num(r.get("latest")),
                               "Previous": num(r.get("previous"))} for r in data.get("rows") or []],
                             columns=["Category", "Latest", "Previous"])
        income = num(data.get("income"))
    except (TypeError, ValueError, AttributeError):
        return bad_request("Amounts must be numbers.")
    income = None if np.isnan(income) or income <= 0 else income
    clean, errors = core.validate_categories(table)
    if errors:
        return bad_request(errors)
    latest, previous = str(data.get("latest") or "this month"), str(data.get("previous") or "last month")
    has_prev = bool(clean["Previous"].notna().any())
    return jsonify({
        "ok": True, "income": income, "has_previous": has_prev,
        "rows": [{"category": r["Category"], "latest": float(r["Latest"]),
                  "previous": float(r["Previous"]) if has_prev else None} for _, r in clean.iterrows()],
        "total": float(clean["Latest"].sum()),
        "previous_total": float(clean["Previous"].sum()) if has_prev else None,
        "insights": [bold_md(line) for line in core.category_insights(clean, income, latest, previous)],
    })


# ---------------------------------------------------------------- API: sample accounts (CZK)
@app.get("/api/accounts")
def api_accounts():
    return jsonify({"accounts": ACCOUNTS})


@app.get("/api/accounts/<int:account_id>")
def api_account(account_id):
    hist = MONTHLY[MONTHLY["account_id"] == account_id].reset_index(drop=True)
    if hist.empty:
        return jsonify({"ok": False, "errors": [f"Account {account_id} was not found."]}), 404
    top = hist.loc[hist["spend"].idxmax()]
    cats = (CATEGORY[CATEGORY["account_id"] == account_id].groupby("category")["amount"].sum()
            .sort_values(ascending=False))
    res = core.predict(MODEL, hist)

    rows = TEST_PREDS[TEST_PREDS["account_id"] == account_id].sort_values("target_month")
    backtest = None
    if not rows.empty:
        backtest = {"months": [label(m) for m in rows["target_month"]],
                    "actual": rows["target_spend"].tolist(), "predicted": rows[MODEL_NAME].tolist(),
                    "account_mae": float((rows["target_spend"] - rows[MODEL_NAME]).abs().mean()),
                    "overall_mae": float(MODEL_COMPARISON.set_index("Model").loc[MODEL_NAME, "MAE"])}
    return jsonify({
        "ok": True, "account_id": account_id,
        "months": [label(m) for m in hist["month"]],
        "spend": hist["spend"].tolist(), "income": hist["income"].tolist(),
        "summary": {"avg_spend": float(hist["spend"].mean()), "avg_income": float(hist["income"].mean()),
                    "top_spend": float(top["spend"]), "top_month": label(top["month"]),
                    "n_months": len(hist), "first": label(hist["month"].iloc[0]),
                    "last": label(hist["month"].iloc[-1])},
        "categories": [{"category": c, "amount": float(a), "share": float(a / cats.sum())} for c, a in cats.items()],
        **prediction_json(res),
        "explanation": reasons_json(res, hist["month"], 1.0, "CZK", "This account's"),
        "backtest": backtest,
    })


# ---------------------------------------------------------------- Run
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    # FA_HOST=0.0.0.0 also lets a phone on the same Wi-Fi open the app (default: this computer only)
    host = os.environ.get("FA_HOST", "127.0.0.1")
    url = f"http://127.0.0.1:{port}"
    print(f"\n  Financial Assistant is running at {url}  (press Ctrl+C to stop)")
    if host == "0.0.0.0":
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect(("10.255.255.255", 1))      # no packet is sent: this only picks the Wi-Fi address
                lan = s.getsockname()[0]
            print(f"  On a phone on the same Wi-Fi, open  http://{lan}:{port}")
            print("  (installing and offline use need HTTPS or localhost: see README, 'Use it on your phone')")
        except OSError:
            pass
    print()
    if os.environ.get("FA_NO_BROWSER") != "1":
        threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    app.run(host=host, port=port, debug=False)
