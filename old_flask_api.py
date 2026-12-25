"""
OLD VERSION, kept for reference only. The current app is app.py (Flask pages + JSON API using spending_core.py).
This file was previously named app.py; "python app.py" below now starts the new app instead.

Step 7: Flask API for the Financial Assistant.

Loads the trained model (models/best_model.joblib) and the processed data, and
serves spending analysis and next-month spending prediction to the Flutter app.

Endpoints
  GET  /                               the web app (files in web/)
  GET  /api                            list of API endpoints
  GET  /health                         check the API is running
  GET  /accounts?limit=20              list sample account IDs (for the demo)
  GET  /accounts/<id>/summary          monthly history + category breakdown
  GET  /accounts/<id>/predict          next-month prediction for a dataset account
  GET  /accounts/<id>/backtest         the model's 1998 test-set predictions vs what was actually spent
  POST /predict                        next-month prediction from the user's own monthly data

Run:  python app.py          then open http://127.0.0.1:5000 in a browser
"""

from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import shap
from flask import Flask, jsonify, request, send_from_directory

DATA_DIR = Path("data/processed")
RESULTS_DIR = Path("results")
MIN_MONTHS = 6  # the rolling features need 6 months of history

bundle = joblib.load("models/best_model.joblib")
MODEL, FEATURES, MODEL_NAME = bundle["model"], bundle["features"], bundle["name"]

monthly = pd.read_csv(DATA_DIR / "monthly_spending.csv")
monthly = monthly.sort_values(["account_id", "month"])
category = pd.read_csv(DATA_DIR / "category_spending.csv")

# Typical values, used only when the user does not provide transactions or balance
DEFAULTS = {
    "n_spend_tx": float(monthly["n_spend_tx"].median()),
    "end_balance": float(monthly["end_balance"].median()),
}
DATASET_MEDIAN_SPEND = float(monthly["spend"].median())

# SHAP explains how each feature pushed a single prediction up or down
EXPLAINER = shap.TreeExplainer(MODEL)

# Test-set (1998) predictions from 04_train_models.py, for the predicted-vs-actual chart
test_predictions = pd.read_csv(RESULTS_DIR / "test_predictions.csv")
model_mae = pd.read_csv(RESULTS_DIR / "model_comparison.csv").set_index("Model")["MAE"]

WEB_DIR = Path(__file__).parent / "web"
app = Flask(__name__, static_folder=str(WEB_DIR), static_url_path="/static")


@app.after_request
def allow_cors(resp):
    # Lets Flutter web / other origins call the API during development
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return resp


def error(message, status=400):
    return jsonify({"error": message}), status


# ---------------------------------------------------------------- Feature building
def build_features(history: pd.DataFrame) -> pd.DataFrame:
    """Build the same features used in training (03_features_and_split.py).

    history: one row per month, oldest first, with columns
             month (YYYY-MM), spend, income, n_spend_tx, end_balance
    Returns a single-row DataFrame describing the LAST month, used to predict the next month.
    """
    spend, income = history["spend"].astype(float), history["income"].astype(float)
    last_month = pd.Period(history["month"].iloc[-1], freq="M")
    row = {
        "spend_lag0": spend.iloc[-1],
        "spend_lag1": spend.iloc[-2],
        "spend_lag2": spend.iloc[-3],
        "spend_roll3_mean": spend.iloc[-3:].mean(),
        "spend_roll6_mean": spend.iloc[-6:].mean(),
        "spend_roll3_std": spend.iloc[-3:].std(),  # sample std, same as pandas rolling().std()
        "income_lag0": income.iloc[-1],
        "income_roll3_mean": income.iloc[-3:].mean(),
        "n_tx_lag0": float(history["n_spend_tx"].iloc[-1]),
        "balance_end": float(history["end_balance"].iloc[-1]),
        "months_history": len(history),
        "target_month_of_year": (last_month + 1).month,
    }
    return pd.DataFrame([row])[FEATURES]


# Plain-language descriptions of each feature. {v} is the feature value.
MONEY_FEATURES = {"spend_lag0", "spend_lag1", "spend_lag2", "spend_roll3_mean", "spend_roll6_mean",
                  "spend_roll3_std", "income_lag0", "income_roll3_mean", "balance_end"}
FEATURE_TEXT = {
    "spend_lag0": "Your spending last month was {v}",
    "spend_lag1": "Your spending 2 months ago was {v}",
    "spend_lag2": "Your spending 3 months ago was {v}",
    "spend_roll3_mean": "Your last 3 months averaged {v}",
    "spend_roll6_mean": "Your last 6 months averaged {v}",
    "spend_roll3_std": "Your spending changed by about {v} from month to month",
    "income_lag0": "Your income last month was {v}",
    "income_roll3_mean": "Your income averaged {v} over the last 3 months",
    "n_tx_lag0": "You made {v} spending transactions last month",
    "balance_end": "Your balance at the end of last month was {v}",
    "months_history": "You have {v} months of history",
    "target_month_of_year": "Spending patterns for {v}",
}
MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July",
               "August", "September", "October", "November", "December"]


def fmt_money(value: float, currency: str) -> str:
    sign = "-" if value < 0 else ""
    return f"{sign}{currency} {abs(value):,.0f}"


def explain(X: pd.DataFrame, scale: float, currency: str, hidden=(), top=3) -> dict:
    """Top reasons behind one prediction, from SHAP values.

    scale converts model-space (CZK) amounts back to the user's currency.
    hidden: features to leave out, e.g. ones filled with dataset defaults.
    """
    contrib = np.asarray(EXPLAINER.shap_values(X)).reshape(-1)
    base = float(np.asarray(EXPLAINER.expected_value).reshape(-1)[0])
    reasons = []
    for feature, c in zip(FEATURES, contrib):
        if feature in hidden:
            continue
        raw = float(X[feature].iloc[0])
        if feature in MONEY_FEATURES:
            v = fmt_money(raw / scale, currency)
        elif feature == "target_month_of_year":
            v = MONTH_NAMES[int(raw) - 1]
        else:
            v = f"{raw:.0f}"
        effect = float(c) / scale
        reasons.append({
            "feature": feature,
            "text": FEATURE_TEXT.get(feature, feature).format(v=v),
            "effect": round(effect, 2),
            "effect_text": f"{'+' if effect >= 0 else '-'}{currency} {abs(effect):,.0f}",
        })
    reasons.sort(key=lambda r: abs(r["effect"]), reverse=True)
    # typical_prediction + all effects = this prediction; "other" is everything outside the top reasons
    other = float(contrib.sum()) / scale - sum(r["effect"] for r in reasons[:top])
    return {"typical_prediction": round(base / scale, 2), "reasons": reasons[:top], "other_effect": round(other, 2)}


def predict(history: pd.DataFrame, scale: float = 1.0, currency: str = "CZK", hidden=()) -> dict:
    """Predict next month's spending. history is in model space (CZK amounts);
    scale converts amounts back to the user's currency (1.0 for dataset accounts)."""
    X = build_features(history)
    value = max(float(MODEL.predict(X)[0]), 0.0)

    result = {"model": MODEL_NAME, "currency": currency,
              "predicted_month": str(pd.Period(history["month"].iloc[-1], freq="M") + 1),
              "predicted_spending": round(value / scale, 2)}

    # Likely range from the individual trees (Random Forest only)
    if hasattr(MODEL, "estimators_") and isinstance(MODEL.estimators_, list):
        tree_preds = np.array([t.predict(X.values)[0] for t in MODEL.estimators_])
        low, high = np.percentile(tree_preds, [10, 90])
        result["likely_range"] = {"low": round(max(low, 0) / scale, 2), "high": round(high / scale, 2)}

    # Plain-language comparison with the user's recent average
    recent_avg = float(X["spend_roll3_mean"].iloc[0])
    result["recent_3_month_average"] = round(recent_avg / scale, 2)
    if recent_avg > 0:
        change = (value - recent_avg) / recent_avg * 100
        result["change_vs_recent_pct"] = round(change, 1)
        if change > 10:
            msg = f"Your spending next month is likely to be about {change:.0f}% higher than your recent average."
        elif change < -10:
            msg = f"Your spending next month is likely to be about {abs(change):.0f}% lower than your recent average."
        else:
            msg = "Your spending next month is likely to be similar to your recent average."
        result["message"] = msg

    result["explanation"] = explain(X, scale, currency, hidden)
    result["note"] = ("This is an estimate based on past spending patterns, not a guaranteed amount. "
                      "It is for financial awareness only and is not financial advice.")
    return result


def account_history(account_id: int) -> pd.DataFrame:
    return monthly[monthly["account_id"] == account_id]


# ---------------------------------------------------------------- Routes
@app.get("/")
def web_app():
    return send_from_directory(WEB_DIR, "index.html")


@app.get("/api")
def index():
    return jsonify({
        "service": "Financial Assistant API",
        "endpoints": [
            "GET  /health",
            "GET  /accounts?limit=20",
            "GET  /accounts/<id>/summary",
            "GET  /accounts/<id>/predict",
            "GET  /accounts/<id>/backtest",
            "POST /predict",
        ],
    })


@app.get("/health")
def health():
    return jsonify({"status": "ok", "model": MODEL_NAME, "accounts": int(monthly["account_id"].nunique())})


@app.get("/accounts")
def list_accounts():
    limit = request.args.get("limit", default=20, type=int)
    ids = monthly["account_id"].drop_duplicates().head(max(1, min(limit, 500))).tolist()
    return jsonify({"accounts": [int(i) for i in ids]})


@app.get("/accounts/<int:account_id>/summary")
def account_summary(account_id):
    hist = account_history(account_id)
    if hist.empty:
        return error(f"Account {account_id} not found", 404)
    cats = (category[category["account_id"] == account_id]
            .groupby("category")["amount"].sum().sort_values(ascending=False))
    total = float(cats.sum())
    return jsonify({
        "account_id": account_id,
        "currency": "CZK",
        "months": int(len(hist)),
        "period": {"from": hist["month"].iloc[0], "to": hist["month"].iloc[-1]},
        "average_monthly_spending": round(float(hist["spend"].mean()), 2),
        "average_monthly_income": round(float(hist["income"].mean()), 2),
        "highest_spending_month": {
            "month": hist.loc[hist["spend"].idxmax(), "month"],
            "amount": round(float(hist["spend"].max()), 2),
        },
        "monthly_history": [
            {"month": r.month, "spending": round(r.spend, 2), "income": round(r.income, 2)}
            for r in hist.itertuples()
        ],
        "category_breakdown": [
            {"category": c, "amount": round(float(a), 2), "share_pct": round(a / total * 100, 1) if total else 0}
            for c, a in cats.items()
        ],
    })


@app.get("/accounts/<int:account_id>/predict")
def account_predict(account_id):
    hist = account_history(account_id)
    if hist.empty:
        return error(f"Account {account_id} not found", 404)
    if len(hist) < MIN_MONTHS:
        return error(f"At least {MIN_MONTHS} months of history are needed")
    result = predict(hist)
    result["account_id"] = account_id
    return jsonify(result)


@app.get("/accounts/<int:account_id>/backtest")
def account_backtest(account_id):
    rows = test_predictions[test_predictions["account_id"] == account_id].sort_values("target_month")
    if rows.empty:
        return error(f"Account {account_id} has no test-set predictions", 404)
    actual, predicted = rows["target_spend"], rows[MODEL_NAME]
    return jsonify({
        "account_id": account_id,
        "currency": "CZK",
        "model": MODEL_NAME,
        "months": [
            {"month": m, "actual": round(float(a), 2), "predicted": round(float(p), 2)}
            for m, a, p in zip(rows["target_month"], actual, predicted)
        ],
        "account_mae": round(float((actual - predicted).abs().mean()), 2),
        "overall_mae": round(float(model_mae[MODEL_NAME]), 2),
    })


@app.route("/predict", methods=["POST", "OPTIONS"])
def predict_from_input():
    """Body example:
    {
      "currency": "RM",
      "months": [
        {"month": "2026-03", "spending": 2100, "income": 3500},
        ... at least 6 months, oldest first ...
      ]
    }
    Optional per month: "transactions" (number of spending transactions), "balance" (end-of-month balance),
    "categories" ({"Food & Dining": 600, "Transport": 250, ...}). When categories are given,
    "spending" may be left out and is taken as their total.
    """
    if request.method == "OPTIONS":
        return "", 204
    body = request.get_json(silent=True)
    if not body or not isinstance(body.get("months"), list):
        return error('Send JSON with a "months" list')
    months = body["months"]
    if len(months) < MIN_MONTHS:
        return error(f"At least {MIN_MONTHS} months of data are needed, got {len(months)}")

    rows, cat_rows, defaulted = [], [], set()
    for i, m in enumerate(months):
        cats = m.get("categories") if isinstance(m, dict) else None
        try:
            month = str(pd.Period(str(m["month"]), freq="M"))
            income = float(m["income"])
            if cats:
                cats = {str(k): float(v) for k, v in cats.items()}
                spend = sum(cats.values())
            else:
                spend = float(m["spending"])
        except (KeyError, TypeError, ValueError, AttributeError):
            return error(f'Month {i + 1} needs a valid "month" (YYYY-MM), "spending" (or "categories") and "income"')
        if spend < 0 or income < 0 or (cats and min(cats.values()) < 0):
            return error(f"Month {i + 1}: spending and income cannot be negative")
        for c, a in (cats or {}).items():
            cat_rows.append({"month": month, "category": c, "amount": a})
        tx = m.get("transactions")
        bal = m.get("balance")
        if tx is None:
            defaulted.add("transactions")
        if bal is None:
            defaulted.add("balance")
        rows.append({
            "month": month, "spend": spend, "income": income,
            "n_spend_tx": float(tx) if tx is not None else DEFAULTS["n_spend_tx"],
            "end_balance": float(bal) if bal is not None else DEFAULTS["end_balance"],
        })

    hist = pd.DataFrame(rows).sort_values("month")
    if hist["month"].duplicated().any():
        return error("Each month can only appear once")

    # Scale normalisation: the model was trained on CZK amounts, so the user's amounts
    # (e.g. RM) are rescaled so their typical spending matches the dataset's typical
    # spending. The prediction is then converted back to the user's own currency.
    user_typical = float(hist["spend"].median()) or float(hist["spend"].mean())
    scale = DATASET_MEDIAN_SPEND / user_typical if user_typical > 0 else 1.0
    scaled = hist.copy()
    scaled["spend"] *= scale
    scaled["income"] *= scale
    has_balance = "balance" not in defaulted
    if has_balance:
        scaled["end_balance"] *= scale

    # Features filled with dataset defaults say nothing about this user, so they are not shown as reasons
    hidden = {"transactions": "n_tx_lag0", "balance": "balance_end"}
    result = predict(scaled, scale, str(body.get("currency", "RM")), [hidden[d] for d in defaulted])
    if defaulted:
        result["defaults_used"] = sorted(defaulted)
    if cat_rows:
        result.update(category_insights(pd.DataFrame(cat_rows), hist["month"].iloc[-1]))
    return jsonify(result)


def category_insights(cats: pd.DataFrame, last_month: str) -> dict:
    """Breakdown of the user's own category spending, plus which category moved most last month."""
    n_months = cats["month"].nunique()
    totals = cats.groupby("category")["amount"].sum().sort_values(ascending=False)
    total = float(totals.sum())
    last = cats[cats["month"] == last_month].groupby("category")["amount"].sum()
    earlier = cats[cats["month"] != last_month]
    earlier_avg = earlier.groupby("category")["amount"].sum() / max(earlier["month"].nunique(), 1)

    breakdown, biggest_rise = [], None
    for c, a in totals.items():
        item = {
            "category": c,
            "amount": round(float(a), 2),
            "monthly_average": round(float(a) / n_months, 2),
            "share_pct": round(float(a) / total * 100, 1) if total else 0,
            "last_month": round(float(last.get(c, 0.0)), 2),
        }
        avg = float(earlier_avg.get(c, 0.0))
        if avg > 0:
            item["change_vs_average_pct"] = round((item["last_month"] - avg) / avg * 100, 1)
            # Only flag rises that are both relatively and absolutely meaningful
            rise = item["last_month"] - avg
            if item["change_vs_average_pct"] > 15 and (biggest_rise is None or rise > biggest_rise[1]):
                biggest_rise = (c, rise, item["change_vs_average_pct"])
        breakdown.append(item)

    insights = []
    if breakdown and total:
        top = breakdown[0]
        insights.append(f"{top['category']} is your biggest spending category at {top['share_pct']:.0f}% of the total.")
    if biggest_rise:
        insights.append(f"{biggest_rise[0]} spending in {last_month} was {biggest_rise[2]:.0f}% above your earlier average.")
    return {"category_breakdown": breakdown, "category_insights": insights}


if __name__ == "__main__":
    print(f"Loaded {MODEL_NAME} with {len(FEATURES)} features")
    # host="0.0.0.0" lets a phone on the same Wi-Fi reach the API
    app.run(host="0.0.0.0", port=5000, debug=True)
