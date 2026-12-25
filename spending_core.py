"""
Shared logic for the Flask web app (app.py) and the feature check (check_features.py).

Everything here matches the training pipeline:
  - build_features()  = the same 12 features as 03_features_and_split.py
  - scale_history()   = the same scale normalisation as the original API (old_flask_api.py)
  - predict()         = prediction + likely range from the Random Forest trees
  - overspend_risk()  = chance of overspending from the classifier (07_classification.py)
  - health_score()    = Financial Health Score (0-100) for the forecast month, from the forecast outputs
  - validate_goal() / goal_projection() = Savings goal: checks the goal and projects it from the forecast

No web code in this file, so it can be tested on its own.
"""

import math
import re
from datetime import datetime

import numpy as np
import pandas as pd

MIN_MONTHS = 6  # the rolling features need 6 months of history
CHANGE_THRESHOLD = 10  # % difference that counts as "higher" or "lower" than the recent average

# Must stay identical to 03_features_and_split.py and 04_train_models.py
FEATURES = [
    "spend_lag0", "spend_lag1", "spend_lag2",
    "spend_roll3_mean", "spend_roll6_mean", "spend_roll3_std",
    "income_lag0", "income_roll3_mean",
    "n_tx_lag0", "balance_end", "months_history", "target_month_of_year",
]

MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July",
               "August", "September", "October", "November", "December"]


# ---------------------------------------------------------------- Features
def build_features(history: pd.DataFrame) -> pd.DataFrame:
    """Build the 12 training features describing the LAST month of `history`.

    history: one row per month, oldest first, with columns
             month (YYYY-MM), spend, income, n_spend_tx, end_balance
    Returns a one-row DataFrame used to predict the month after the last one.
    """
    spend, income = history["spend"].astype(float), history["income"].astype(float)
    last_month = pd.Period(str(history["month"].iloc[-1]), freq="M")
    row = {
        "spend_lag0": spend.iloc[-1],                      # this month
        "spend_lag1": spend.iloc[-2],                      # last month
        "spend_lag2": spend.iloc[-3],
        "spend_roll3_mean": spend.iloc[-3:].mean(),
        "spend_roll6_mean": spend.iloc[-6:].mean(),
        "spend_roll3_std": spend.iloc[-3:].std(),          # sample std (ddof=1), same as rolling().std()
        "income_lag0": income.iloc[-1],
        "income_roll3_mean": income.iloc[-3:].mean(),
        "n_tx_lag0": float(history["n_spend_tx"].iloc[-1]),
        "balance_end": float(history["end_balance"].iloc[-1]),
        "months_history": len(history),
        "target_month_of_year": (last_month + 1).month,   # calendar month is known in advance
    }
    return pd.DataFrame([row])[FEATURES]


# ---------------------------------------------------------------- Prediction
def predict(model, history: pd.DataFrame, scale: float = 1.0) -> dict:
    """Predict next month's spending.

    history is in model space (CZK-like amounts). scale converts amounts back to the
    user's own currency (1.0 for dataset accounts). All returned amounts are in user units.
    """
    X = build_features(history)
    value = max(float(model.predict(X)[0]), 0.0)  # spending can't be negative

    # Likely range: 10th-90th percentile of the individual trees' predictions
    tree_preds = np.array([t.predict(X.values)[0] for t in model.estimators_])
    low, high = np.percentile(tree_preds, [10, 90])

    recent_avg = float(X["spend_roll3_mean"].iloc[0])
    return {
        "X": X,  # model-space features (used by the SHAP explanation)
        "predicted_month": pd.Period(str(history["month"].iloc[-1]), freq="M") + 1,
        "prediction": value / scale,
        "low": max(low, 0.0) / scale,
        "high": high / scale,
        "recent_avg": recent_avg / scale,
    }


RISK_BANDS = [(0.50, "High"), (0.25, "Moderate"), (0.0, "Low")]  # corrected probability -> level


def overspend_risk(classifier, X: pd.DataFrame, train_rate: float) -> dict:
    """Chance that next month's spending is more than 10% above the 3-month average.

    classifier: the model saved by 07_classification.py; X: model-space features from predict().
    The classifier was trained with balanced class weights, so its raw probability is corrected
    back to the real training rate of overspend months (prior correction, see 07_classification.py).
    """
    raw = float(np.clip(classifier.predict_proba(X[FEATURES])[0, 1], 1e-6, 1 - 1e-6))
    odds = raw / (1 - raw) * train_rate / (1 - train_rate)
    prob = odds / (1 + odds)
    level = next(name for cut, name in RISK_BANDS if prob >= cut)
    return {"probability": prob, "level": level}


def compare_message(prediction: float, recent_avg: float) -> tuple[str, str]:
    """Plain-language comparison with the recent 3-month average. Returns (direction, message)."""
    if recent_avg <= 0:
        return "similar", "Your recent spending was zero, so there is no average to compare with."
    change = (prediction - recent_avg) / recent_avg * 100
    if change > CHANGE_THRESHOLD:
        return "higher", f"Your spending next month is likely to be about {change:.0f}% higher than your recent average."
    if change < -CHANGE_THRESHOLD:
        return "lower", f"Your spending next month is likely to be about {abs(change):.0f}% lower than your recent average."
    return "similar", "Your spending next month is likely to be similar to your recent average."


def budget_risk(budget: float, low: float, prediction: float, high: float) -> tuple[str, str]:
    """Compare a planned budget with the likely range. Returns (level, explanation)."""
    if budget < low:
        return "High risk of overspending", "Your budget is below even the low end of the likely range."
    if budget < prediction:
        return "Likely to exceed budget", "Your budget is inside the likely range but below the predicted amount."
    if budget < high:
        return "Probably within budget", "Your budget is above the predicted amount but below the high end of the range."
    return "Comfortably within budget", "Your budget is above the high end of the likely range."


def projected_savings(income: float, prediction: float, low: float, high: float) -> dict:
    """Income minus predicted spending, assuming next month's income equals `income`.

    Also gives a range from the likely spending range (high spending -> low savings).
    """
    savings = income - prediction
    rate = savings / income if income > 0 else None
    return {"savings": savings, "rate": rate, "low": income - high, "high": income - low}


WHAT_IF_MONTHS = 3  # the what-if changes the last 3 months, which feed the 3-month averages


def what_if(model, scaled_history: pd.DataFrame, scale: float, column: str, change: float,
            has_balance: bool) -> dict:
    """Prediction if `column` ("spend" or "income") had been `change` higher (+) or lower (-) in each of
    the last WHAT_IF_MONTHS months. `change` is in user units; amounts can't go below 0.

    Keeps the SAME scale as the original prediction, so the two predictions can be compared directly.
    If the user gave a balance, it moves by the total extra money kept (less spending or more income).
    """
    h = scaled_history.copy()
    rows = h.index[-WHAT_IF_MONTHS:]
    old = h.loc[rows, column].astype(float)
    new = (old + change * scale).clip(lower=0.0)
    h.loc[rows, column] = new
    if has_balance:
        kept = (new - old).sum()
        h.loc[h.index[-1], "end_balance"] += kept if column == "income" else -kept
    return predict(model, h, scale)


# ---------------------------------------------------------------- Financial Health Score
# A forward-looking guide from 0 to 100 for NEXT month, built only from the forecast outputs
# (prediction, likely range, the individual trees) and the numbers the user entered.
# Every weight and threshold below was chosen by the developer; none is learned from data.
HEALTH_MAX = {"savings": 40, "trees": 30, "stability": 20, "budget": 10}   # points per component
SAVINGS_ZERO, SAVINGS_FULL = 0.0, 0.20   # savings rate: 0 points at <= 0%, full points at >= 20%
CV_FULL, CV_ZERO = 0.10, 0.50            # spending CV: full points at <= 0.10, 0 points at >= 0.50
HEALTH_BANDS = [(80, "Healthy"), (60, "Fair"), (40, "Needs attention"), (0, "At risk")]


def tree_predictions(model, X: pd.DataFrame, scale: float = 1.0) -> np.ndarray:
    """Each tree's prediction for the one-row X, in user units (the same trees and inputs predict() uses)."""
    return np.array([t.predict(X.values)[0] for t in model.estimators_]) / scale


def health_band(score: float) -> str:
    """80-100 Healthy, 60-79 Fair, 40-59 Needs attention, below 40 At risk."""
    return next(name for cut, name in HEALTH_BANDS if score >= cut)


def _linear(x: float, zero_at: float, full_at: float) -> float:
    """Share of the points (0-1) on a straight line from `zero_at` (0) to `full_at` (1), clipped at both ends."""
    return float(min(max((x - zero_at) / (full_at - zero_at), 0.0), 1.0))


def _pct(v: float) -> str:
    return f"{v * 100:.0f}%"


def health_score(income: float, prediction: float, low: float, high: float, tree_preds, spending,
                 budget: float | None = None, currency: str = "RM", when: str = "next month") -> dict:
    """Financial Health Score (0-100) for the forecast month. Pure function: no model, no I/O.

    income      the user's latest monthly income (assumed to continue next month)
    prediction  predicted spending for next month; low/high = the likely range (10th-90th tree percentile)
    tree_preds  every tree's prediction, in the same units as income (see tree_predictions)
    spending    the monthly spending the user entered (all months)
    budget      the planned budget (the category budgets added up, else the budget check), or None if neither
    when        how the tips name the forecast month, e.g. "next month" or "in December 2026" (text only)

    Components (points = maximum x share):
      1. savings   (40): rate = (income - prediction) / income; linear 0 at <= 0%, full at >= 20%.
                         No income (income <= 0) -> no rate, 0 points.
      2. trees     (30): share of trees predicting spending above income; linear full at 0%, 0 at 100%.
                         This is the share of the model's trees, NOT a calibrated probability.
      3. stability (20): CV = sample standard deviation (ddof=1) / mean of `spending`;
                         linear full at <= 0.10, 0 at >= 0.50. Mean 0 (no spending at all) -> CV 0.
      4. budget    (10): full if budget >= high, half if low <= budget < high, 0 if budget < low.
                         Not entered -> left out, and the other three are rescaled from 90 to 100.
    total = points / maximum points x 100; score = total rounded half up to a whole number;
    band from the whole-number score.
    """
    money = lambda v: fmt_money(v, currency)  # noqa: E731
    tree_preds = np.asarray(tree_preds, dtype=float)
    s = np.asarray(spending, dtype=float)

    # 1. predicted savings rate
    rate = (income - prediction) / income if income > 0 else None
    savings_share = _linear(rate, SAVINGS_ZERO, SAVINGS_FULL) if rate is not None else 0.0

    # 2. share of trees predicting spending above income
    above = int((tree_preds > income).sum())
    tree_share = above / len(tree_preds)
    trees_share_pts = 1.0 - tree_share

    # 3. spending stability
    mean = float(s.mean())
    sd = float(s.std(ddof=1)) if len(s) > 1 else 0.0
    cv = sd / mean if mean > 0 else 0.0
    stability_share = _linear(cv, CV_ZERO, CV_FULL)

    # 4. budget fit
    budget_used = budget is not None
    if budget_used:
        budget_share = 1.0 if budget >= high else 0.5 if budget >= low else 0.0
        where = ("at or above the high end of" if budget >= high else
                 "inside" if budget >= low else "below the low end of")

    components = [
        {"key": "savings", "name": "Predicted savings rate", "max": HEALTH_MAX["savings"],
         "points": HEALTH_MAX["savings"] * savings_share, "share": savings_share, "value": rate,
         "text": (f"Predicted savings rate {_pct(rate)}: {money(income)} income minus {money(prediction)} predicted spending"
                  if rate is not None else "No income entered for the latest month, so there is no savings rate"),
         "rule": "Full points at 20% or more, 0 points at 0% or below."},
        {"key": "trees", "name": "Share of model trees predicting spending above income", "max": HEALTH_MAX["trees"],
         "points": HEALTH_MAX["trees"] * trees_share_pts, "share": trees_share_pts, "value": tree_share,
         "text": f"{above} of {len(tree_preds)} trees ({_pct(tree_share)}) predict spending above your income of {money(income)}",
         "rule": "Full points at 0% of trees, 0 points at 100%. This is not a true probability."},
        {"key": "stability", "name": "Spending stability", "max": HEALTH_MAX["stability"],
         "points": HEALTH_MAX["stability"] * stability_share, "share": stability_share, "value": cv,
         "text": (f"Your monthly spending varies by {_pct(cv)} of its average (CV {cv:.2f}, "
                  f"from {money(s.min())} to {money(s.max())})"),
         "rule": "Full points at a CV of 0.10 or less, 0 points at 0.50 or more."},
        {"key": "budget", "name": "Budget fit", "max": HEALTH_MAX["budget"],
         "points": HEALTH_MAX["budget"] * budget_share if budget_used else None,
         "share": budget_share if budget_used else None, "value": budget,
         "text": (f"Your budget of {money(budget)} is {where} the likely range ({money(low)} – {money(high)})"
                  if budget_used else "No category budgets set and no budget entered in the Budget check"),
         "rule": "Full points at or above the high end of the likely range, half inside it, 0 below it."},
    ]
    used = [c for c in components if c["points"] is not None]
    points = sum(c["points"] for c in used)
    max_points = sum(c["max"] for c in used)
    total = points / max_points * 100
    score = int(np.floor(total + 0.5))

    # ---- tips: simple rules for the weakest components (lowest share of their points first)
    tips = []
    for c in sorted(used, key=lambda c: c["share"]):
        if c["share"] >= 1:
            continue
        if c["key"] == "savings":
            if rate is None:
                tips.append("Add your income for the latest month to see your predicted savings rate.")
            else:
                target = 0.0 if rate < 0 else 0.10 if rate < 0.10 else SAVINGS_FULL
                cut = prediction - income * (1 - target)   # spending needed for `target` = income x (1 - target)
                goal = "break even (0%)" if target == 0 else f"reach {_pct(target)}"
                tips.append(f"Your predicted savings rate is {_pct(rate)}. Spending {money(cut)} less than the predicted "
                            f"{money(prediction)} {when} would {goal}.")
        elif c["key"] == "trees":
            tips.append(f"{_pct(tree_share)} of the model's trees predict spending above your income. Spending under "
                        f"{money(income)} {when} would keep you from spending more than you earn.")
        elif c["key"] == "stability":
            tips.append(f"Your spending moved between {money(s.min())} and {money(s.max())} a month. Planning ahead for "
                        "the bigger months would make your spending steadier.")
        elif c["key"] == "budget":
            tips.append(f"Your budget of {money(budget)} is below the high end of the likely range. A budget of "
                        f"{money(high)} or more would cover the whole likely range.")
    if not budget_used:
        tips.append("Set category budgets on the Budgets page, or enter a budget in the Budget check, to add the "
                    "budget-fit part to your score.")
    if len(tips) < 2:
        tips.append("Every part of the score is at full points. Run the forecast again each month to see if it stays that way.")
    tips = tips[:3]

    return {
        "score": score, "total": float(total), "band": health_band(score),
        "points": float(points), "max_points": max_points, "budget_used": budget_used,
        "rescaled": not budget_used,
        "components": [{**c, "points": None if c["points"] is None else float(c["points"]),
                        "value": None if c["value"] is None else float(c["value"])} for c in components],
        "tips": tips,
    }


# ---------------------------------------------------------------- Savings goal
# The goal itself stays in the browser (IndexedDB) and is never sent to the server, so the browser runs the same rules
# in static/js/tracker-core.js (validateGoal, goalProjection). These Python versions are the reference: check_features.py
# tests them and checks that the browser gives the same results.
GOAL_NAME_MAX = 40          # characters
GOAL_MAX_MONTHS = 36        # the target month can be at most 36 months after the forecast month
GOAL_MAX_AMOUNT = 1_000_000  # RM, the same limit as every other amount in the tracker
_TOL = 1e-6                 # RM; a projection this close to the target counts as reaching it (floating-point noise)


def _month_index(month: str) -> int | None:
    """'YYYY-MM' -> months since year 0 (None if it is not a valid month)."""
    m = re.fullmatch(r"(\d{4})-(\d{2})", str(month or ""))
    if not m or not 1 <= int(m.group(2)) <= 12:
        return None
    return int(m.group(1)) * 12 + int(m.group(2)) - 1


def _month_text(index: int) -> str:
    return f"{MONTH_NAMES[index % 12]} {index // 12}"


def parse_amount(value, allow_zero: bool = False) -> tuple[float | None, str | None]:
    """The tracker's amount rules (tracker-core.js parseAmount): above 0 (0 allowed with allow_zero), at most 2 decimal
    places, at most RM 1,000,000, commas only as thousands separators. Returns (value, None) or (None, message)."""
    raw = str(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else str(value if value is not None else "").strip()
    if "," in raw and not re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", raw):
        return None, "Enter the amount as a number, for example 1,250.50."
    s = raw.replace(",", "")
    if s == "":
        return None, "Enter an amount."
    if s.startswith("-"):
        return None, "The amount cannot be negative." if allow_zero else "The amount must be more than RM 0."
    if not (re.fullmatch(r"\d+(\.\d+)?", s) or re.fullmatch(r"\.\d+", s)):
        return None, "Enter the amount as a number, for example 12.50."
    if not re.fullmatch(r"\d*(\.\d{1,2})?", s):
        return None, "Use at most 2 decimal places (sen), for example 12.50."
    n = float(s)
    if not allow_zero and not n > 0:
        return None, "The amount must be more than RM 0."
    if n > GOAL_MAX_AMOUNT:
        return None, "The amount must be RM 1,000,000 or less."
    return n, None


def validate_goal(goal: dict, forecast_month: str | None) -> dict:
    """Check a savings goal. Pure function.

    goal            {"name", "target", "saved", "month"} as typed (strings or numbers); month is 'YYYY-MM'
    forecast_month  the month being forecast ('YYYY-MM'). None = check the goal on its own (a backup file), without
                    the two rules that depend on the forecast month.
    Rules: name required, at most 40 characters; target required, above RM 0; already saved optional (empty = 0),
    0 or more and not more than the target; target month required, after the forecast month and at most 36 months after.
    Returns {"value": {name, target, saved, month}} or {"errors": {field: message}}.
    """
    errors = {}
    name = str(goal.get("name") if goal.get("name") is not None else "").strip()
    if not name:
        errors["name"] = "Enter a name for your goal."
    elif len(name) > GOAL_NAME_MAX:
        errors["name"] = f"Keep the goal name to {GOAL_NAME_MAX} characters or fewer (it has {len(name)})."

    raw_target = goal.get("target")
    if raw_target is None or str(raw_target).strip() == "":
        target, errors["target"] = None, "Enter a target amount."
    else:
        target, err = parse_amount(raw_target)
        if err:
            errors["target"] = err

    raw_saved = goal.get("saved")
    if raw_saved is None or str(raw_saved).strip() == "":
        saved = 0.0
    else:
        saved, err = parse_amount(raw_saved, allow_zero=True)
        if err:
            errors["saved"] = err
    if "target" not in errors and "saved" not in errors and saved > target:
        errors["saved"] = "The amount already saved cannot be more than the target."

    month = str(goal.get("month") if goal.get("month") is not None else "").strip()
    idx = _month_index(month)
    if not month:
        errors["month"] = "Choose a target month."
    elif idx is None:
        errors["month"] = "Choose a target month in the form YYYY-MM."
    elif forecast_month is not None:
        f = _month_index(forecast_month)
        if idx <= f:
            errors["month"] = f"The target month must be after the forecast month ({_month_text(f)})."
        elif idx - f > GOAL_MAX_MONTHS:
            errors["month"] = (f"The target month can be at most {GOAL_MAX_MONTHS} months after the forecast month "
                               f"({_month_text(f + GOAL_MAX_MONTHS)} at the latest).")
    if errors:
        return {"errors": errors}
    return {"value": {"name": name, "target": target, "saved": saved, "month": month}}


def goal_months_left(forecast_month: str, target_month: str) -> int:
    """Months of saving counted for the goal: from the forecast month up to (not including) the target month,
    e.g. December 2026 -> June 2027 = 6 (December to May), so the projection is what is saved when the target month starts."""
    return _month_index(target_month) - _month_index(forecast_month)


def goal_projection(income: float, prediction: float, low: float, high: float,
                    target: float, saved: float, months_left: int) -> dict:
    """Will the savings goal be reached? Pure function: no model, no I/O.

    The model predicts only ONE month ahead. The projection assumes every month until the target month saves the same
    as the forecast month (the model is not run again for later months).
      monthly saving   expected = income - prediction; pessimistic = income - high (90th pct); optimistic = income - low (10th pct)
      projected        = saved + monthly saving x months_left, never below `saved` (for each of the three cases)
      required         = (target - saved) / months_left
      status           "On track" if the expected projection reaches the target, "At risk" if only the optimistic one
                       does, "Off track" if not even the optimistic one does
      cannot_reach     the expected monthly saving is RM 0 or less (and the target is not reached yet)
      months_needed    ceil((target - saved) / expected saving) when the expected saving is above 0 (0 if already reached)
      gap              max(required - expected saving, 0): spending this much less each month would put you on track
      path             for the chart: the amount saved after 0, 1, ..., months_left months, for each case
    """
    remaining = target - saved
    monthly = {"expected": income - prediction, "pessimistic": income - high, "optimistic": income - low}
    projected = {k: max(saved + v * months_left, saved) for k, v in monthly.items()}
    reaches = {k: v >= target - _TOL for k, v in projected.items()}
    status = "On track" if reaches["expected"] else "At risk" if reaches["optimistic"] else "Off track"
    expected = monthly["expected"]
    if remaining <= 0:
        months_needed = 0
    elif expected > 0:
        months_needed = math.ceil(remaining / expected - 1e-9)
    else:
        months_needed = None
    required = remaining / months_left
    return {
        "monthly": monthly, "projected": projected, "reaches": reaches, "status": status,
        "required": required, "remaining": remaining, "months_left": months_left,
        "cannot_reach": bool(expected <= 0 and remaining > 0),
        "months_needed": months_needed,
        "gap": max(required - expected, 0.0),
        "path": {k: [max(saved + v * i, saved) for i in range(months_left + 1)] for k, v in monthly.items()},
    }


# ---------------------------------------------------------------- Category analysis
CATEGORIES = ["Food", "Transport", "Bills", "Shopping", "Entertainment", "Others"]


def validate_categories(table: pd.DataFrame) -> tuple[pd.DataFrame | None, list]:
    """Check the category table (columns Category, Latest, Previous).

    Empty amounts count as 0. Returns (clean table, errors); the table is None when there are errors.
    """
    errors = []
    t = table.copy()
    t["Category"] = t["Category"].astype("string").str.strip().replace("", pd.NA)
    t = t.dropna(how="all")
    for col in ("Latest", "Previous"):
        t[col] = pd.to_numeric(t[col], errors="coerce")
    if t["Category"].isna().any():
        errors.append("Every row with an amount needs a category name.")
    if (t[["Latest", "Previous"]] < 0).any().any():
        errors.append("Amounts cannot be negative.")
    dupes = t["Category"].dropna()[t["Category"].dropna().str.lower().duplicated()].unique()
    if len(dupes):
        errors.append("Each category can only appear once. Duplicated: " + ", ".join(dupes) + ".")
    if not errors and t["Latest"].fillna(0).sum() == 0:
        errors.append("Enter at least one amount for the latest month.")
    if errors:
        return None, errors
    has_previous = t["Previous"].notna().any()
    t["Latest"] = t["Latest"].fillna(0.0)
    t["Previous"] = t["Previous"].fillna(0.0) if has_previous else np.nan
    t = t[(t["Latest"] > 0) | (t["Previous"].fillna(0) > 0)]
    return t.sort_values("Latest", ascending=False).reset_index(drop=True), errors


def category_insights(t: pd.DataFrame, income: float | None, latest: str, previous: str,
                      currency: str = "RM") -> list[str]:
    """Plain-language insights from a validated category table (see validate_categories)."""
    total = t["Latest"].sum()
    top = t.iloc[0]
    out = [f"**{top['Category']}** is your largest expense in {latest} "
           f"({fmt_money(top['Latest'], currency)}, {top['Latest'] / total:.0%} of your spending)."]
    if len(t) >= 3:
        top2 = t["Latest"].iloc[:2].sum() / total
        out.append(f"Your top two categories, {t['Category'].iloc[0]} and {t['Category'].iloc[1]}, "
                   f"make up {top2:.0%} of your spending.")

    if income:
        out.append(f"{top['Category']} takes **{top['Latest'] / income:.0%} of your income**.")
        left = income - total
        if left >= 0:
            out.append(f"Altogether you spent {total / income:.0%} of your income, "
                       f"leaving {fmt_money(left, currency)} ({left / income:.0%}).")
        else:
            out.append(f"You spent **{fmt_money(-left, currency)} more than your income** in {latest}.")

    if t["Previous"].notna().any():
        prev_total = t["Previous"].sum()
        diff = total - prev_total
        if prev_total > 0 and abs(diff) / prev_total >= 0.01:
            word = "up" if diff > 0 else "down"
            out.append(f"Your total spending went **{word} by {fmt_money(abs(diff), currency)}** "
                       f"({abs(diff) / prev_total:.0%}) compared with {previous}.")
        elif prev_total > 0:
            out.append(f"Your total spending was about the same as in {previous}.")
        change = t["Latest"] - t["Previous"]
        up, down = change.idxmax(), change.idxmin()
        if change[up] > 0:
            out.append(f"The biggest increase was **{t.loc[up, 'Category']}** "
                       f"(+{fmt_money(change[up], currency)}).")
        if change[down] < 0:
            out.append(f"The biggest decrease was **{t.loc[down, 'Category']}** "
                       f"(-{fmt_money(-change[down], currency)}).")
    return out


# ---------------------------------------------------------------- User input
def parse_month(text) -> pd.Period | None:
    """Accept 'Apr 2026', 'April 2026', '2026-04', '04/2026'. Returns None if not a month."""
    text = str(text).strip()
    for fmt in ("%b %Y", "%B %Y", "%Y-%m", "%m/%Y", "%Y/%m"):
        try:
            return pd.Period(datetime.strptime(text, fmt), freq="M")
        except ValueError:
            continue
    return None


def validate_user_table(table: pd.DataFrame, defaults: dict) -> tuple[pd.DataFrame | None, list, list, list]:
    """Check the user's table and turn it into a monthly history (in the user's currency).

    table columns: Month, Spending, Income, Transactions (optional), Balance (optional)
    defaults: dataset medians for n_spend_tx and end_balance
    Returns (history, errors, warnings, defaults_used). history is None when there are errors.
    """
    errors, warnings = [], []
    t = table.copy()
    t["Month"] = t["Month"].astype("string").str.strip().replace("", pd.NA)
    t = t.dropna(how="all")  # ignore completely empty rows

    rows = []
    for i, r in enumerate(t.itertuples(index=False), start=1):
        month = parse_month(r.Month) if pd.notna(r.Month) else None
        if month is None:
            errors.append(f"Row {i}: '{r.Month if pd.notna(r.Month) else ''}' is not a valid month. "
                          "Use a format like 'Apr 2026' or '2026-04'.")
            continue
        label = month.strftime("%b %Y")
        if pd.isna(r.Spending) or pd.isna(r.Income):
            errors.append(f"{label}: please enter both spending and income.")
            continue
        for name in ("Spending", "Income", "Transactions", "Balance"):
            value = getattr(r, name)
            if pd.notna(value) and value < 0:
                errors.append(f"{label}: {name.lower()} cannot be negative.")
        rows.append({"month": month, "spend": float(r.Spending), "income": float(r.Income),
                     "n_spend_tx": r.Transactions, "end_balance": r.Balance})

    hist = pd.DataFrame(rows, columns=["month", "spend", "income", "n_spend_tx", "end_balance"])
    dupes = hist["month"][hist["month"].duplicated()].unique()
    if len(dupes):
        errors.append("Each month can only appear once. Duplicated: "
                      + ", ".join(m.strftime("%b %Y") for m in dupes) + ".")
    if len(hist) < MIN_MONTHS and not errors:
        errors.append(f"Please enter at least {MIN_MONTHS} months. You entered {len(hist)}.")
    if not errors and hist["spend"].sum() == 0:
        errors.append("At least one month must have spending above 0.")
    if errors:
        return None, errors, warnings, []

    hist = hist.sort_values("month").reset_index(drop=True)
    expected = pd.period_range(hist["month"].iloc[0], hist["month"].iloc[-1], freq="M")
    if len(expected) != len(hist):
        warnings.append("Some months are missing between your first and last month. "
                        "The model assumes the months follow each other, so the estimate may be less accurate.")

    # Only the latest month's transactions and balance are used by the model.
    # If missing, use the dataset median and tell the user.
    defaults_used = []
    last = hist.index[-1]
    if pd.isna(hist.loc[last, "n_spend_tx"]):
        defaults_used.append("transactions")
    if pd.isna(hist.loc[last, "end_balance"]):
        defaults_used.append("balance")
    hist["n_spend_tx"] = pd.to_numeric(hist["n_spend_tx"]).fillna(defaults["n_spend_tx"]).astype(float)
    hist["end_balance"] = pd.to_numeric(hist["end_balance"]).astype(float)
    hist["month"] = hist["month"].astype(str)
    return hist, errors, warnings, defaults_used


def scale_history(hist: pd.DataFrame, dataset_median_spend: float, has_balance: bool,
                  default_balance: float) -> tuple[pd.DataFrame, float]:
    """Scale normalisation, exactly as in app.py.

    The model was trained on CZK amounts, so the user's amounts (RM) are multiplied so that
    their typical (median) spending matches the dataset's median spending. Predictions are
    later divided by the same scale to get back to RM.
    """
    user_typical = float(hist["spend"].median()) or float(hist["spend"].mean())
    scale = dataset_median_spend / user_typical if user_typical > 0 else 1.0
    scaled = hist.copy()
    scaled["spend"] *= scale
    scaled["income"] *= scale
    if has_balance:
        scaled["end_balance"] *= scale
    else:
        scaled["end_balance"] = default_balance  # dataset median, already in model space
    return scaled, scale


# ---------------------------------------------------------------- SHAP explanation
MONEY_FEATURES = {"spend_lag0", "spend_lag1", "spend_lag2", "spend_roll3_mean", "spend_roll6_mean",
                  "spend_roll3_std", "income_lag0", "income_roll3_mean", "balance_end"}
# {o} = "Your" or "This account's", {v} = value, {m0}/{m1}/{m2} = latest month and the two before it
FEATURE_TEXT = {
    "spend_lag0": "{o} spending in {m0} was {v}",
    "spend_lag1": "{o} spending in {m1} was {v}",
    "spend_lag2": "{o} spending in {m2} was {v}",
    "spend_roll3_mean": "{o} last 3 months averaged {v}",
    "spend_roll6_mean": "{o} last 6 months averaged {v}",
    "spend_roll3_std": "{o} spending changed by about {v} from month to month (last 3 months)",
    "income_lag0": "{o} income in {m0} was {v}",
    "income_roll3_mean": "{o} income averaged {v} over the last 3 months",
    "n_tx_lag0": "{o} number of spending transactions in {m0} was {v}",
    "balance_end": "{o} balance at the end of {m0} was {v}",
    "months_history": "{o} history covers {v} months",
    "target_month_of_year": "The month being predicted is {v}",
}


def fmt_money(value: float, currency: str) -> str:
    sign = "-" if value < 0 else ""
    return f"{sign}{currency} {abs(value):,.0f}"


def explain(explainer, X: pd.DataFrame, months: list, scale: float = 1.0, currency: str = "RM",
            owner: str = "Your", hidden=(), top: int = 3) -> dict:
    """Top reasons behind one prediction, from SHAP values (in the user's currency).

    months: month strings of the history, oldest first (used for names like "September 1998").
    hidden: features to leave out, e.g. ones filled with dataset medians.
    """
    contrib = np.asarray(explainer.shap_values(X)).reshape(-1)
    base = float(np.asarray(explainer.expected_value).reshape(-1)[0])
    names = [pd.Period(m, freq="M").strftime("%B %Y") for m in months[-3:]]
    m2, m1, m0 = names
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
        text = FEATURE_TEXT[feature].format(o=owner, v=v, m0=m0, m1=m1, m2=m2)
        verb = "raised" if effect >= 0 else "lowered"
        reasons.append({"feature": feature, "effect": effect,
                        "sentence": f"{text}, which {verb} the prediction by about {fmt_money(abs(effect), currency)}."})
    reasons.sort(key=lambda r: abs(r["effect"]), reverse=True)
    other = float(contrib.sum()) / scale - sum(r["effect"] for r in reasons[:top])
    return {"typical": base / scale, "reasons": reasons[:top], "other": other}
