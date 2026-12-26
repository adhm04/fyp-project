"""
Quick check: does the app build EXACTLY the same features as training?

For a few random rows of data/processed/features.csv, we take that account's monthly
history up to the row's month, rebuild the 12 features with spending_core.build_features(),
and compare. For 1998 test rows we also check the model gives the same prediction as
results/test_predictions.csv. Finally, a few small checks of the app's helper rules.

Run:  python check_features.py
"""

from pathlib import Path

import joblib
import numpy as np
import pandas as pd

import spending_core as core

BASE = Path(__file__).parent
N_ROWS = 20

monthly = pd.read_csv(BASE / "data/processed/monthly_spending.csv")
features = pd.read_csv(BASE / "data/processed/features.csv")
test_pred = pd.read_csv(BASE / "results/test_predictions.csv")
bundle = joblib.load(BASE / "models/best_model.joblib")
model = bundle["model"]

assert bundle["features"] == core.FEATURES, "Feature list in the model differs from spending_core.FEATURES"
print(f"OK  feature list matches the saved model ({len(core.FEATURES)} features)")

# ---------------------------------------------------------------- 1. Features match features.csv
sample = features.sample(N_ROWS, random_state=1)
worst = 0.0
for _, row in sample.iterrows():
    hist = monthly[(monthly["account_id"] == row["account_id"]) & (monthly["month"] <= row["month"])]
    built = core.build_features(hist).iloc[0]
    diff = np.abs(built.values - row[core.FEATURES].values.astype(float)).max()
    worst = max(worst, diff)
    assert np.allclose(built.values, row[core.FEATURES].values.astype(float)), \
        f"Mismatch for account {row['account_id']} month {row['month']}"
print(f"OK  features match features.csv for {N_ROWS} random rows (largest difference {worst:.2e})")

# ---------------------------------------------------------------- 2. Predictions match test_predictions.csv
test_rows = features[features["target_month"] >= "1998-01"].sample(N_ROWS, random_state=2)
for _, row in test_rows.iterrows():
    hist = monthly[(monthly["account_id"] == row["account_id"]) & (monthly["month"] <= row["month"])]
    pred = core.predict(model, hist)["prediction"]
    saved = test_pred[(test_pred["account_id"] == row["account_id"])
                      & (test_pred["target_month"] == row["target_month"])][bundle["name"]].iloc[0]
    assert abs(pred - saved) <= 1, f"Prediction {pred:.0f} differs from saved {saved:.0f}"
print(f"OK  predictions match results/test_predictions.csv for {N_ROWS} test rows (within 1 CZK rounding)")

# ---------------------------------------------------------------- 3. Helper rules used by the app
defaults = {"n_spend_tx": 3.0, "end_balance": 40000.0}


def table(months, spend, income):
    return pd.DataFrame({"Month": months, "Spending": spend, "Income": income,
                         "Transactions": [None] * len(months), "Balance": [None] * len(months)})


six = ["Apr 2026", "May 2026", "Jun 2026", "Jul 2026", "Aug 2026", "Sep 2026"]
hist, errors, _, used = core.validate_user_table(table(six, [2000] * 6, [3500] * 6), defaults)
assert not errors and used == ["transactions", "balance"]
_, errors, _, _ = core.validate_user_table(table(six[:5], [2000] * 5, [3500] * 5), defaults)
assert any("at least 6" in e for e in errors)
_, errors, _, _ = core.validate_user_table(table(six, [2000, -5, 2000, 2000, 2000, 2000], [3500] * 6), defaults)
assert any("negative" in e for e in errors)
_, errors, _, _ = core.validate_user_table(table(six[:5] + ["Apr 2026"], [2000] * 6, [3500] * 6), defaults)
assert any("only appear once" in e for e in errors)
print("OK  input validation (6 months, negatives, duplicates, defaults)")

scaled, scale = core.scale_history(hist, 10920.0, has_balance=False, default_balance=40000.0)
assert np.isclose(scale, 10920.0 / 2000) and np.isclose(scaled["spend"].iloc[0], 10920.0)
print("OK  scale normalisation (dataset median / user median)")

assert core.budget_risk(50, 100, 150, 200)[0] == "High risk of overspending"
assert core.budget_risk(120, 100, 150, 200)[0] == "Likely to exceed budget"
assert core.budget_risk(170, 100, 150, 200)[0] == "Probably within budget"
assert core.budget_risk(250, 100, 150, 200)[0] == "Comfortably within budget"
assert core.compare_message(115, 100)[0] == "higher" and core.compare_message(85, 100)[0] == "lower"
assert core.compare_message(105, 100)[0] == "similar"
print("OK  budget risk levels and higher/lower/similar message")

sav = core.projected_savings(3000, 2400, 2100, 2800)
assert np.isclose(sav["savings"], 600) and np.isclose(sav["rate"], 0.2)
assert np.isclose(sav["low"], 200) and np.isclose(sav["high"], 900)
assert core.projected_savings(0, 100, 50, 150)["rate"] is None
print("OK  projected savings (income - prediction, rate and range)")

base = core.predict(model, scaled, scale)
same = core.what_if(model, scaled, scale, "spend", 0, has_balance=False)
assert np.isclose(same["prediction"], base["prediction"])
less = core.what_if(model, scaled, scale, "income", -500, has_balance=False)
assert less["prediction"] <= base["prediction"] + 1e-6, "Less income should not raise the prediction here"
floor = core.what_if(model, scaled, scale, "spend", -10 ** 6, has_balance=False)  # can't go below 0 spending
assert floor["X"][["spend_lag0", "spend_lag1", "spend_lag2"]].eq(0).all(axis=None)
print(f"OK  what-if (no change = same prediction; RM 500 less income -> {less['prediction'] - base['prediction']:+.0f} RM)")

cats = pd.DataFrame({"Category": ["Food", "Bills", "Transport", "Others"],
                     "Latest": [700, 560, 300, None], "Previous": [600, 560, 400, None]})
clean, errors = core.validate_categories(cats)
assert not errors and clean["Category"].tolist() == ["Food", "Bills", "Transport"]
text = " ".join(core.category_insights(clean, 2000, "Sep 2026", "Aug 2026"))
assert "Food** is your largest expense" in text and "35% of your income" in text
assert "biggest increase was **Food**" in text and "biggest decrease was **Transport**" in text
_, errors = core.validate_categories(cats.assign(Latest=[700, -1, 300, None]))
assert any("negative" in e for e in errors)
_, errors = core.validate_categories(cats.assign(Category=["Food", "food", "Transport", "Others"]))
assert any("only appear once" in e for e in errors)
print("OK  category validation and insights")

# ---------------------------------------------------------------- 4. Financial Health Score
trees = core.tree_predictions(model, base["X"], scale)
assert len(trees) == len(model.estimators_) == 200
assert np.isclose(trees.mean(), model.predict(base["X"])[0] / scale), "tree average should equal the forest prediction"
print("OK  tree predictions (200 trees, average = forest prediction, back in RM)")

# (a) the score stays between 0 and 100, for random and extreme inputs
rng = np.random.default_rng(7)
for _ in range(500):
    inc = float(rng.choice([0, rng.uniform(1, 20000)]))
    pred = float(rng.uniform(0, 30000))
    lo, hi = sorted(rng.uniform(0, 30000, 2))
    sp = rng.uniform(0, 20000, int(rng.integers(1, 13)))
    bud = None if rng.random() < 0.5 else float(rng.uniform(0, 40000))
    hs = core.health_score(inc, pred, lo, hi, rng.uniform(0, 30000, 200), sp, bud)
    assert 0 <= hs["score"] <= 100 and 0 <= hs["total"] <= 100 and 1 <= len(hs["tips"]) <= 3
for args in [(0, 0, 0, 0, [0] * 200, [0] * 6, None), (1e9, 0, 0, 0, [0] * 200, [5] * 6, 1e9),
             (1, 1e9, 1e9, 1e9, [1e9] * 200, [0, 1e9], 0)]:
    hs = core.health_score(*args)
    assert 0 <= hs["score"] <= 100
print("OK  (a) score stays between 0 and 100 (500 random + 3 extreme cases)")

# (b) each component matches its formula on a hand-calculated example
#   income 3000, prediction 2700 -> savings rate 10%          -> 0.10 / 0.20 x 40       = 20.0
#   50 of 200 trees above 3000 -> share 25%                   -> (1 - 0.25) x 30        = 22.5
#   spending 1000,1000,1000,1000,1300,700 -> sd = sqrt(180000/5) = 189.737, CV = 0.18974
#                                                              -> (0.50 - CV) / 0.40 x 20 = 15.51317
#   budget 2800, likely range 2400-3100 -> inside the range   -> half of 10             = 5.0
#   total 63.01317 -> score 63 -> Fair
hand_trees = [3500] * 50 + [2500] * 150
hand_spend = [1000, 1000, 1000, 1000, 1300, 700]
hs = core.health_score(3000, 2700, 2400, 3100, hand_trees, hand_spend, budget=2800)
pts = {c["key"]: c["points"] for c in hs["components"]}
cv = np.sqrt(180000 / 5) / 1000
assert np.isclose(pts["savings"], 20.0) and np.isclose(pts["trees"], 22.5)
assert np.isclose(pts["stability"], (0.50 - cv) / 0.40 * 20) and np.isclose(pts["stability"], 15.51316702)
assert np.isclose(pts["budget"], 5.0)
assert np.isclose(hs["total"], 63.01316702) and hs["score"] == 63 and hs["band"] == "Fair"
assert hs["budget_used"] and hs["max_points"] == 100 and not hs["rescaled"]
one = lambda **kw: {c["key"]: c["points"] for c in core.health_score(**{**dict(
    income=3000, prediction=2700, low=2400, high=3100, tree_preds=hand_trees, spending=hand_spend, budget=2800), **kw})["components"]}
assert np.isclose(one(prediction=2250)["savings"], 40)          # 25% -> capped at full points
assert np.isclose(one(prediction=3300)["savings"], 0)           # -10% -> 0
assert np.isclose(one(prediction=2850)["savings"], 10)          # 5% -> quarter of 40
assert np.isclose(one(income=0)["savings"], 0)                  # no income -> 0
assert np.isclose(one(tree_preds=[2000] * 200)["trees"], 30)    # 0% of trees above income
assert np.isclose(one(tree_preds=[4000] * 200)["trees"], 0)     # 100% of trees above income
assert np.isclose(one(spending=[950, 1050] * 3)["stability"], 20)                 # CV 0.055 -> full
assert np.isclose(one(spending=[400, 1600] * 3)["stability"], 0)                  # CV 0.657 -> 0
d = 150 * np.sqrt(2)                                                              # mean 1000, sd 300 -> CV 0.30
assert np.isclose(one(spending=[1000 - d, 1000 + d])["stability"], 10)            # halfway -> 10 of 20
assert np.isclose(one(spending=[1000])["stability"], 20)                          # one month: sd 0 -> full
assert np.isclose(one(budget=2400)["budget"], 5) and np.isclose(one(budget=3100)["budget"], 10)
assert np.isclose(one(budget=2399.99)["budget"], 0) and np.isclose(one(budget=5000)["budget"], 10)
print("OK  (b) each component matches its formula (hand example 20 + 22.5 + 15.51 + 5 = 63.01 -> 63 Fair, plus edge cases)")

# (c) no budget: the other three parts are rescaled from 90 to 100
hs = core.health_score(3000, 2700, 2400, 3100, hand_trees, hand_spend, budget=None)
budget_part = next(c for c in hs["components"] if c["key"] == "budget")
assert budget_part["points"] is None and not hs["budget_used"] and hs["rescaled"] and hs["max_points"] == 90
assert np.isclose(hs["points"], 20 + 22.5 + 15.51316702)
assert np.isclose(hs["total"], (20 + 22.5 + 15.51316702) / 90 * 100) and hs["score"] == 64 and hs["band"] == "Fair"
assert any("enter a budget in the Budget check" in t for t in core.health_score(3000, 2250, 2400, 3100, [2000] * 200, [1000] * 6)["tips"])
print(f"OK  (c) no budget: 58.01 of 90 points -> {hs['total']:.2f} -> {hs['score']} {hs['band']}")

# (d) band boundaries
assert [core.health_band(s) for s in (0, 39, 40, 59, 60, 79, 80, 100)] == \
       ["At risk", "At risk", "Needs attention", "Needs attention", "Fair", "Fair", "Healthy", "Healthy"]
print("OK  (d) band boundaries 39/40, 59/60, 79/80 (At risk / Needs attention / Fair / Healthy)")

# ---------------------------------------------------------------- 5. Expense tracker (browser logic + forecast from transactions)
# The tracker's monthly totals, pace and budget suggestion are JavaScript (static/js/tracker-core.js), tested in Node by
# tests/test_tracker.js. That script also writes tests/tracker_demo_fixture.json (demo transactions for a fixed date and
# the monthly totals the browser builds from them), which is checked here with pandas and the real forecast API.
import json
import shutil
import subprocess

BASE = Path(__file__).parent
node = shutil.which("node")
if node:
    run = subprocess.run([node, str(BASE / "tests/test_tracker.js")], capture_output=True, text=True, encoding="utf-8")
    print("\n".join("    " + line for line in run.stdout.strip().splitlines()))
    assert run.returncode == 0, "tracker tests failed:\n" + run.stdout + run.stderr
    print("OK  tracker logic tests in Node (tests/test_tracker.js)")
    # CSV bank statement import (static/js/csv-import.js): parsing, dates, amounts, debit/credit, keyword categories,
    # duplicates, bad rows, limits and the sample file static/samples/sample_bank_statement.csv. Browser only: no server.
    run = subprocess.run([node, str(BASE / "tests/test_csv_import.js")], capture_output=True, text=True, encoding="utf-8")
    print("\n".join("    " + line for line in run.stdout.strip().splitlines()))
    assert run.returncode == 0, "CSV import tests failed:\n" + run.stdout + run.stderr
    print("OK  CSV import tests in Node (tests/test_csv_import.js)")
else:
    print("SKIP  tracker logic tests in Node: Node.js is not installed (the checks below use the saved fixture)")

fixture = json.loads((BASE / "tests/tracker_demo_fixture.json").read_text(encoding="utf-8"))

# The same totals, worked out again with pandas the way 01_prepare_monthly_spending.py builds the training data:
# group by month, sum expenses / income, count expenses, fill months without transactions with 0.
tx = pd.DataFrame(fixture["transactions"])
tx["month"] = pd.PeriodIndex(tx["date"], freq="M")
current = pd.Period(fixture["today"], freq="M")
exp, inc = tx[tx["type"] == "expense"], tx[tx["type"] == "income"]
by = pd.DataFrame({"spend": exp.groupby("month")["amount"].sum(), "income": inc.groupby("month")["amount"].sum(),
                   "n_spend_tx": exp.groupby("month").size()})
by = by.reindex(pd.period_range(tx["month"].min(), current - 1, freq="M")).fillna(0)   # complete months only
js = pd.DataFrame(fixture["complete"])
assert [m.strftime("%b %Y") for m in by.index] == js["label"].tolist()
assert np.allclose(by["spend"], js["spend"], atol=0.005) and np.allclose(by["income"], js["income"], atol=0.005)
assert by["n_spend_tx"].astype(int).tolist() == js["n_spend_tx"].tolist()
assert current.strftime("%b %Y") not in js["label"].tolist(), "the current month must not be an input"
print(f"OK  demo monthly totals: browser = pandas for {len(js)} complete months "
      f"({js['label'].iloc[0]} - {js['label'].iloc[-1]}; {fixture['current']['label']} left out as unfinished)")

# The forecast from the transactions equals the forecast from typing the same monthly totals into the Quick forecast
# (spending and income per month, and the latest month's number of transactions in its optional extra detail).
import app as web  # noqa: E402  (loads the same model the app serves)

client = web.app.test_client()
from_tx = client.post("/api/forecast", json={"rows": fixture["rows"]}).get_json()
typed = [{"month": m.strftime("%b %Y"), "spending": round(float(r.spend), 2), "income": round(float(r.income), 2),
          "transactions": int(r.n_spend_tx) if i == len(by) - 1 else None, "balance": None}
         for i, (m, r) in enumerate(by.iterrows())]
manual = client.post("/api/forecast", json={"rows": typed}).get_json()
assert from_tx["ok"] and manual["ok"], (from_tx, manual)
# Equal to within RM 0.000001: the forest adds up its 200 trees in parallel threads, so the last binary digit can differ
# from one call to the next even for the same input.
same = lambda a, b: bool(np.isclose(a, b, rtol=0, atol=1e-6))  # noqa: E731
assert from_tx["month_label"] == manual["month_label"] == f"{current.strftime('%B %Y')}"   # predicts the CURRENT month
for key in ("prediction", "low", "high", "recent_avg"):
    assert same(from_tx[key], manual[key]), key
assert all(same(from_tx["savings"][k], manual["savings"][k]) for k in ("savings", "rate", "low", "high"))
assert from_tx["health"]["score"] == manual["health"]["score"] and same(from_tx["risk"]["probability"], manual["risk"]["probability"])
assert [r["sentence"] for r in from_tx["explanation"]["reasons"]] == [r["sentence"] for r in manual["explanation"]["reasons"]]
print(f"OK  forecast from demo transactions = forecast from the same totals typed in: {from_tx['month_label']} "
      f"RM {from_tx['prediction']:,.2f} (likely RM {from_tx['low']:,.2f} - RM {from_tx['high']:,.2f})")

# Starting history (cold start). The merge rule, worked out again in pandas for the mixed fixture: a month with
# transactions uses them unless the user chose to keep its starting-history total (useHistory); a month without
# transactions uses the starting history; a month with neither counts as 0. The number of transactions is the real
# count only for months built from transactions (None for starting-history months, so the server's default is used).
mixed = fixture["mixed"]
hist = {pd.Period(m, freq="M"): e for m, e in mixed["history"].items()}
first = min(min(hist), tx["month"].min())
merged = []
for m in pd.period_range(first, current - 1, freq="M"):
    has_tx = m in by.index and (tx["month"] == m).any()
    h = hist.get(m)
    if h is not None and (not has_tx or h.get("useHistory")):
        merged.append((m.strftime("%b %Y"), h["spending"], h["income"], None, "history"))
    elif has_tx:
        merged.append((m.strftime("%b %Y"), by.loc[m, "spend"], by.loc[m, "income"], int(by.loc[m, "n_spend_tx"]), "transactions"))
    else:
        merged.append((m.strftime("%b %Y"), 0.0, 0.0, 0, "empty"))
mjs = mixed["rows"]
assert [r[0] for r in merged] == [r["month"] for r in mjs]
assert np.allclose([r[1] for r in merged], [r["spending"] for r in mjs], atol=0.005)
assert np.allclose([r[2] for r in merged], [r["income"] for r in mjs], atol=0.005)
assert [r[3] for r in merged] == [r["transactions"] for r in mjs]
assert [r[4] for r in merged] == mixed["sources"]
n_src = {k: mixed["sources"].count(k) for k in ("transactions", "history", "empty")}
from_mixed = client.post("/api/forecast", json={"rows": mjs}).get_json()
assert from_mixed["ok"], from_mixed
print(f"OK  merge rule: browser = pandas for {len(mjs)} complete months ({n_src['transactions']} from transactions, "
      f"{n_src['history']} from starting history; Jun 2026 has both and uses its transactions, Aug 2026 keeps its starting history): "
      f"{from_mixed['month_label']} RM {from_mixed['prediction']:,.2f}")

# Cold start: the demo's monthly totals typed in as starting history, with no transactions, give a forecast straight away.
# The latest month comes from starting history, so its number of transactions is left out and the server uses its
# default (and says so). The only difference from the forecast from the transactions is that number.
cold = fixture["cold"]
assert all(r["transactions"] is None for r in cold["rows"]) and len(cold["rows"]) >= 6
from_cold = client.post("/api/forecast", json={"rows": cold["rows"]}).get_json()
typed_cold = [{**r, "transactions": None} for r in typed]
manual_cold = client.post("/api/forecast", json={"rows": typed_cold}).get_json()
assert from_cold["ok"] and manual_cold["ok"], (from_cold, manual_cold)
assert "number of transactions" in from_cold["defaults_note"], from_cold["defaults_note"]
for key in ("prediction", "low", "high", "recent_avg"):
    assert same(from_cold[key], manual_cold[key]), key
print(f"OK  cold start: {len(cold['rows'])} months of starting history only -> {from_cold['month_label']} "
      f"RM {from_cold['prediction']:,.2f} (likely RM {from_cold['low']:,.2f} - RM {from_cold['high']:,.2f}), "
      f"same as typing them into the Quick forecast; typical number of transactions used "
      f"(from transactions: RM {from_tx['prediction']:,.2f})")

# Financial Health Score from the tracker. The browser picks the budget for "Budget fit" (Tracker.healthBudget, tested in
# Node): the category budgets added up, else the Budget check amount, else none. Only that one amount is sent, with the
# same monthly totals, to /api/health. Here: the score for each choice equals the pure function with that budget, and
# the tips name the forecast month (in the tracker it is the current month, so not "next month").
fb = fixture["health_budget"]
assert fb == {"amount": 3100.5, "source": "categories", "count": 6}, fb
hist_tx, scaled_tx, scale_tx = web.user_history(fixture["rows"])[0][:3]
res_tx = core.predict(web.MODEL, scaled_tx, scale_tx)
trees_tx = core.tree_predictions(web.MODEL, res_tx["X"], scale_tx)
suggested = round(from_tx["prediction"] / 10) * 10          # "Suggest budgets" categories add up to this (Node test)
scores = {}
for name, budget in [("no budget", None), ("Budget check RM 2,800", 2800.0), (f"category budgets RM {fb['amount']:,.2f}", fb["amount"]),
                     (f"suggested category budgets RM {suggested:,.0f}", float(suggested))]:
    api_h = client.post("/api/health", json={"rows": fixture["rows"], "budget": budget}).get_json()["health"]
    pure = core.health_score(float(hist_tx["income"].iloc[-1]), res_tx["prediction"], res_tx["low"], res_tx["high"], trees_tx,
                             hist_tx["spend"].astype(float), budget, "RM", when="in " + from_tx["month_label"])
    assert api_h["score"] == pure["score"] and abs(api_h["total"] - pure["total"]) < 1e-6 and api_h["tips"] == pure["tips"], name
    assert api_h["budget_used"] == (budget is not None)
    scores[name] = api_h
assert from_tx["health"]["score"] == scores["no budget"]["score"]          # the forecast's own score has no budget
tips = " ".join(scores["no budget"]["tips"])
assert f"in {from_tx['month_label']}" in tips and "next month" not in tips, tips
assert any("next month" in t for t in core.health_score(3000, 2700, 2400, 3100, hand_trees, hand_spend)["tips"])  # default wording
print("OK  tracker Health Score (" + from_tx["month_label"] + "): " + "; ".join(
    f"{k} -> {v['score']} {v['band']}" for k, v in scores.items()) + "; tips name the month")

# Insights (view only, from the transactions). For a known demo month the category totals the browser sends
# (Tracker.insightsRequest) equal the demo transactions added up with pandas, for that month and the month before, and
# the real /api/categories answer (the existing validation and written insights) adds up to the same total spent.
ins = fixture["insights"]
req = ins["request"]
m_ins = pd.Period(ins["month"], freq="M")
def cats_of(period):  # expense total per category of one month, from the raw transactions
    s = exp[exp["month"] == period].groupby("category")["amount"].sum()
    return {c: round(float(s.get(c, 0.0)), 2) for c in core.CATEGORIES}
latest_pd, prev_pd = cats_of(m_ins), cats_of(m_ins - 1)
assert [r["category"] for r in req["rows"]] == core.CATEGORIES
assert all(abs(r["latest"] - latest_pd[r["category"]]) < 0.005 for r in req["rows"]), (req["rows"], latest_pd)
assert all(abs(r["previous"] - prev_pd[r["category"]]) < 0.005 for r in req["rows"]), (req["rows"], prev_pd)
assert abs(req["income"] - float(inc[inc["month"] == m_ins]["amount"].sum())) < 0.005
assert (req["latest"], req["previous"]) == (m_ins.strftime("%b %Y"), (m_ins - 1).strftime("%b %Y"))
ans = client.post("/api/categories", json=req).get_json()
assert ans["ok"], ans
spent_pd = float(exp[exp["month"] == m_ins]["amount"].sum())
assert abs(ans["total"] - spent_pd) < 0.005 and abs(ans["previous_total"] - float(exp[exp["month"] == m_ins - 1]["amount"].sum())) < 0.005
top_pd = max(latest_pd, key=latest_pd.get)
assert ans["rows"][0]["category"] == top_pd and ans["insights"][0].startswith(f"<strong>{top_pd}</strong> is your largest expense in {req['latest']}")
clean_pd, _ = core.validate_categories(pd.DataFrame({"Category": list(latest_pd), "Latest": list(latest_pd.values()),
                                                     "Previous": [prev_pd[c] for c in latest_pd]}))
assert ans["insights"] == [web.bold_md(t) for t in core.category_insights(clean_pd, req["income"], req["latest"], req["previous"])]
print(f"OK  Insights for {req['latest']}: category totals = demo transactions in pandas (and {req['previous']}); "
      f"/api/categories total RM {ans['total']:,.2f} = RM {spent_pd:,.2f} spent, largest {top_pd} "
      f"({ans['rows'][0]['latest'] / ans['total']:.0%}), {len(ans['insights'])} insights from the existing logic")

# ---------------------------------------------------------------- 6. Savings goal
# The goal stays in the browser (IndexedDB) and is never sent to the server, so the browser runs the rules itself
# (tracker-core.js validateGoal / goalProjection). spending_core.validate_goal / goal_projection are the reference.
print("\n6. Savings goal")
gp = core.goal_projection

# (a) projections match the formulas on a hand-calculated example
#   income 3000, prediction 2500, likely range 2300-2800, target 2000, already saved 300, 6 months left
#   monthly saving: expected 3000-2500 = 500, pessimistic 3000-2800 = 200, optimistic 3000-2300 = 700
#   projected: 300 + 500x6 = 3300, 300 + 200x6 = 1500, 300 + 700x6 = 4500
#   needed each month = (2000-300)/6 = 283.33; months needed = ceil(1700/500) = 4; gap = max(283.33-500, 0) = 0
g = gp(3000, 2500, 2300, 2800, 2000, 300, 6)
assert g["monthly"] == {"expected": 500, "pessimistic": 200, "optimistic": 700}
assert g["projected"] == {"expected": 3300, "pessimistic": 1500, "optimistic": 4500}
assert np.isclose(g["required"], 1700 / 6) and g["months_needed"] == 4 and g["gap"] == 0 and g["status"] == "On track"
assert g["path"]["expected"] == [300, 800, 1300, 1800, 2300, 2800, 3300]
g2 = gp(3000, 2800, 2600, 3100, 2000, 300, 6)          # pessimistic saving -100: 300 - 600 -> kept at the 300 already saved
assert g2["projected"] == {"expected": 1500, "pessimistic": 300, "optimistic": 2700} and g2["months_needed"] == 9
assert np.isclose(g2["gap"], 1700 / 6 - 200)
assert core.goal_months_left("2026-12", "2027-06") == 6
print("OK  (a) projections match the formulas (500 / 200 / 700 a month -> RM 3,300 / 1,500 / 4,500; needed RM 283.33 a month; "
      "4 months; never below what is already saved)")

# (b) each status
cases = {"On track": gp(3000, 2500, 2300, 2800, 2000, 300, 6), "At risk": gp(3000, 2800, 2600, 3100, 2000, 300, 6),
         "Off track": gp(3000, 2900, 2850, 3100, 2000, 300, 6), "saving <= 0": gp(2500, 3072, 2668, 3514, 2000, 300, 6)}
assert [c["status"] for c in cases.values()] == ["On track", "At risk", "Off track", "Off track"]
assert [c["cannot_reach"] for c in cases.values()] == [False, False, False, True]
assert cases["saving <= 0"]["months_needed"] is None and cases["saving <= 0"]["projected"]["expected"] == 300
assert np.isclose(cases["saving <= 0"]["gap"], 1700 / 6 + 572)
assert gp(3000, 3000, 2900, 3100, 2000, 300, 6)["cannot_reach"]                       # saving exactly 0
assert gp(3000, 2700, 2600, 2800, 2100, 300, 6)["status"] == "On track"               # reaches the target exactly
done = gp(3000, 2500, 2300, 2800, 2000, 2000, 6)
assert done["status"] == "On track" and done["months_needed"] == 0 and done["required"] == 0 and done["gap"] == 0
print("OK  (b) statuses: On track, At risk (only the optimistic case reaches it), Off track, and saving RM 0 or less "
      "(cannot be reached, months needed = none)")

# (c) input validation
vg = lambda **kw: core.validate_goal({**dict(name="New laptop", target="2000", saved="300", month="2027-06"), **kw}, "2026-12")  # noqa: E731
assert vg()["value"] == {"name": "New laptop", "target": 2000.0, "saved": 300.0, "month": "2027-06"}
assert vg(target="0")["errors"]["target"] == "The amount must be more than RM 0."
assert vg(target="-5")["errors"]["target"] == "The amount must be more than RM 0."
assert vg(target="")["errors"]["target"] == "Enter a target amount."
assert vg(saved="2500")["errors"]["saved"] == "The amount already saved cannot be more than the target."
assert vg(saved="2000")["value"]["saved"] == 2000 and vg(saved="")["value"]["saved"] == 0
assert vg(month="2026-12")["errors"]["month"] == "The target month must be after the forecast month (December 2026)."
assert vg(month="2026-05")["errors"]["month"] == "The target month must be after the forecast month (December 2026)."
assert vg(month="2029-12")["value"]["month"] == "2029-12"                                # 36 months: allowed
assert vg(month="2030-01")["errors"]["month"] == ("The target month can be at most 36 months after the forecast month "
                                                  "(December 2029 at the latest).")
assert vg(name="  ")["errors"]["name"] == "Enter a name for your goal."
assert vg(name="")["errors"]["name"] == "Enter a name for your goal."
assert vg(name="x" * 41)["errors"]["name"] == "Keep the goal name to 40 characters or fewer (it has 41)." and "value" in vg(name="x" * 40)
print("OK  (c) validation: target 0 or below, saved above the target, target month not after the forecast month or more than "
      "36 months after it, empty or too long name")

# (d) the browser gives the same results (tests/test_tracker.js wrote them to the fixture)
gfx = fixture["goal"]
for c in gfx["cases"]:
    py, js_r = gp(*c["args"]), c["result"]
    assert py["status"] == js_r["status"] and py["cannot_reach"] == js_r["cannot_reach"] and py["months_needed"] == js_r["months_needed"]
    for k in ("required", "remaining", "gap"):
        assert abs(py[k] - js_r[k]) < 1e-9, k
    for k in ("monthly", "projected"):
        assert all(abs(py[k][x] - js_r[k][x]) < 1e-9 for x in py[k]), k
    assert all(np.allclose(py["path"][x], js_r["path"][x], rtol=0, atol=1e-9) for x in py["path"])
for c in gfx["inputs"]:
    assert core.validate_goal(c["input"], gfx["forecast_month"]) == c["result"], c
print(f"OK  (d) browser = Python: {len(gfx['cases'])} projections and {len(gfx['inputs'])} form inputs give the same results and messages")

# (e) worked example: the app's "Example numbers" (as shown on 25 Dec 2026: Jun-Nov 2026, forecast for December 2026),
# goal RM 2,000, already saved RM 300, target month 6 months after the forecast month (June 2027)
ex_rows = [{"month": m, "spending": sp, "income": inc, "transactions": None, "balance": None} for m, sp, inc in zip(
    ["Jun 2026", "Jul 2026", "Aug 2026", "Sep 2026", "Oct 2026", "Nov 2026"],
    [2100, 1850, 2400, 2250, 1980, 2600], [2400, 2400, 2400, 2500, 2500, 2500])]
ex = client.post("/api/forecast", json={"rows": ex_rows}).get_json()
fm = pd.Period(ex["month_label"], freq="M")
goal_in = {"name": "New laptop", "target": "2000", "saved": "300", "month": str(fm + 6)}
gv = core.validate_goal(goal_in, str(fm))["value"]
we = gp(ex["savings"]["income"], ex["prediction"], ex["low"], ex["high"], gv["target"], gv["saved"],
        core.goal_months_left(str(fm), gv["month"]))
m_ = we["monthly"]
print(f"OK  (e) Example numbers: forecast {ex['month_label']} RM {ex['prediction']:,.2f} (likely RM {ex['low']:,.2f} - "
      f"RM {ex['high']:,.2f}), income RM {ex['savings']['income']:,.2f}; goal RM 2,000, saved RM 300, target {(fm + 6).strftime('%B %Y')} "
      f"({we['months_left']} months)")
print(f"        monthly saving: expected RM {m_['expected']:,.2f}, pessimistic RM {m_['pessimistic']:,.2f}, optimistic RM {m_['optimistic']:,.2f}")
print(f"        projected: expected RM {we['projected']['expected']:,.2f}, pessimistic RM {we['projected']['pessimistic']:,.2f}, "
      f"optimistic RM {we['projected']['optimistic']:,.2f}")
print(f"        needed each month RM {we['required']:,.2f}; status {we['status']}; cannot be reached at the predicted spending: "
      f"{we['cannot_reach']}; months needed: {we['months_needed']}; gap RM {we['gap']:,.2f} a month")

# ---------------------------------------------------------------- 7. Installable app (PWA)
# The manifest, the icons and the service worker as the app serves them (Flask test client; no browser needed).
import os  # noqa: E402
import re  # noqa: E402
import struct  # noqa: E402
print("\n7. Installable app (PWA)")
r = client.get("/manifest.webmanifest")
assert r.status_code == 200 and r.mimetype == "application/manifest+json", (r.status_code, r.mimetype)
mf = r.get_json(force=True)
assert (mf["name"], mf["short_name"], mf["display"], mf["start_url"], mf["scope"]) == ("Fynex", "Fynex", "standalone", "/", "/"), mf
assert mf["theme_color"] == "#0F1B2D" and mf["background_color"] == "#F5F7FA"


def png_size(data):
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", data[16:24])


sizes = {}
for ic in mf["icons"]:
    data = client.get(ic["src"]).data
    w, h = png_size(data)
    assert f"{w}x{h}" == ic["sizes"] and ic["type"] == "image/png", ic
    sizes.setdefault(ic["purpose"], set()).add(w)
assert {192, 512} <= sizes["any"] and 512 in sizes["maskable"], sizes
print(f"OK  (a) manifest: name and short name Fynex, display standalone, start URL / (Dashboard), theme {mf['theme_color']}, "
      f"background {mf['background_color']}; icons 'any' {sorted(sizes['any'])} px and 'maskable' {sorted(sizes['maskable'])} px "
      f"(PNG sizes checked)")

html = client.get("/").get_data(as_text=True)
apple = re.search(r'rel="apple-touch-icon" href="([^"]+)"', html).group(1)
assert '<link rel="manifest" href="/manifest.webmanifest">' in html and png_size(client.get(apple).data) == (180, 180)
assert "viewport-fit=cover" in html and 'src="/static/js/pwa.js' in html and 'class="bottom-nav"' in html
print("OK  (b) every page links the manifest, the 180 px apple-touch-icon, pwa.js (service worker, install button) and the bottom bar")

r = client.get("/sw.js")
sw = r.get_data(as_text=True)
assert r.status_code == 200 and r.mimetype == "text/javascript" and r.headers["Cache-Control"] == "no-cache"
version, pages, shell = (json.loads(re.search(rf"const {k} = (.+);", sw).group(1)) for k in ("VERSION", "PAGES", "SHELL"))
static_files = [p for p in (BASE / "static").rglob("*") if p.is_file() and p.name != "manifest.webmanifest"]
assert set(pages) == {href for _, items in web.NAV for _, href, _, _ in items}
assert len(shell) == len(static_files) + 1 and all(client.get(u).status_code == 200 for u in pages + shell)
for must in ("/static/js/common.js?v=", "/static/vendor/chart.umd.min.js?v=", "/static/css/app.css?v=",
             "/static/img/icons/icon-192.png?v=", "/static/vendor/fonts/inter-latin.woff2?v="):
    assert any(u.startswith(must) for u in shell), must
for page in pages:                                            # the cached URLs are the ones the pages really use
    used = re.findall(r'(?:src|href)="(/static/[^"]+)"', client.get(page).get_data(as_text=True))
    assert set(used) <= set(shell), (page, set(used) - set(shell))
assert client.get("/sw.js").get_data(as_text=True) == sw      # same files -> same version
# a changed file gives a new version (and so a new cache): touch one file, compare, put its time back
css = BASE / "static/css/app.css"
st = css.stat()
os.utime(css, (st.st_atime, st.st_mtime + 2))
try:
    with web.app.test_request_context():
        assert web.app_shell()[0] != version
finally:
    os.utime(css, (st.st_atime, st.st_mtime))
assert all(k in sw for k in ('k.startsWith("fynex-") && k !== CACHE', "caches.delete", "skipWaiting", "clients.claim"))
print(f"OK  (c) service worker /sw.js (no-cache): cache fynex-{version} with {len(pages)} pages and {len(shell)} files "
      f"(all answer 200, and every file a page uses is included); a changed file gives a new version; old fynex- caches are deleted")

off = re.search(r"function needsServer[\s\S]+?\n  }", (BASE / "static/js/common.js").read_text(encoding="utf-8")).group(0)
assert '"Forecast needs a connection to the Fynex server."' in off and "offline: true" in sw and "status: 503" in sw
print('OK  (d) offline: the service worker answers /api/ with 503 {offline: true}; the pages show '
      '"Forecast needs a connection to the Fynex server."')

print("\nAll checks passed.")
