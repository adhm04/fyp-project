"""
Step 7 (extra experiment): Tune the models' settings on a separate validation year.

In Step 5 every model used fixed, hand-picked settings and the best model was chosen on the
1998 test set. Here the settings are tuned properly, without touching the test set:

  1. Split the training data by time:
       fit set        target months 1993-08 to 1996-12
       validation set target months 1997-01 to 1997-12
  2. Random search: try N settings per model (plus the Step 5 settings, for a fair comparison),
     fit each on the fit set and score it on the 1997 validation set (MAE).
  3. Pick each model's best settings on 1997, and pick the best MODEL on 1997 as well.
  4. Retrain the best settings on ALL training data (up to 1997-12) and test ONCE on 1998.

This script does not change any earlier result, the saved app model or the app. It writes
new files only, so the Step 5 results can be compared with the tuned ones side by side.

Input  : data/processed/train.csv, data/processed/test.csv, results/model_comparison.csv
Output : results/tuning_search.csv     (every setting tried and its 1997 validation MAE)
         results/tuning_results.csv    (Step 5 vs tuned, validation and 1998 test scores)
         models/tuned_model.joblib     (best tuned model, NOT used by the app)
         figures/fig11_tuning.png      (1998 test MAE, Step 5 settings vs tuned)

Run:  python 06_tuning.py            (about 30-60 minutes)
      python 06_tuning.py --quick    (a few settings only, to check the script works)
"""

import sys
import time
from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from joblib import Parallel, delayed
from sklearn.base import clone
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import ParameterSampler
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeRegressor

QUICK = "--quick" in sys.argv
DATA_DIR = Path("data/processed")
RESULT_DIR = Path("results")
MODEL_DIR = Path("models")
FIG_DIR = Path("figures")
for d in (RESULT_DIR, MODEL_DIR, FIG_DIR):
    d.mkdir(exist_ok=True)

plt.rcParams.update({"figure.dpi": 150, "font.size": 10, "axes.spines.top": False, "axes.spines.right": False})
BLUE, GREY = "#2F6DB5", "#A6A6A6"

FEATURES = [  # same 12 features as Step 4 and 5
    "spend_lag0", "spend_lag1", "spend_lag2",
    "spend_roll3_mean", "spend_roll6_mean", "spend_roll3_std",
    "income_lag0", "income_roll3_mean",
    "n_tx_lag0", "balance_end", "months_history", "target_month_of_year",
]
TARGET = "target_spend"
VALID_START = "1997-01"  # target months from here to the end of the training data are the validation year
SEED = 42

# ---------------------------------------------------------------- Models, Step 5 settings and search spaces
# STEP5 = the hand-picked settings used in 04_train_models.py (always tried as one of the candidates).
MODELS = {
    "Decision Tree": {
        "model": DecisionTreeRegressor(random_state=SEED),
        "step5": {"max_depth": 8, "min_samples_leaf": 50},
        "space": {"max_depth": [4, 6, 8, 10, 12, 15, None],
                  "min_samples_leaf": [10, 20, 50, 100, 200],
                  "max_features": [None, 0.8, 0.5]},
        "n_iter": 30,
    },
    "Random Forest": {
        "model": RandomForestRegressor(random_state=SEED, n_jobs=-1),
        "step5": {"n_estimators": 200, "max_depth": 12, "min_samples_leaf": 20},
        "space": {"n_estimators": [100, 200, 300],
                  "max_depth": [8, 10, 12, 15, 20, None],
                  "min_samples_leaf": [5, 10, 20, 50],
                  "max_features": [1.0, 0.7, 0.5, 0.33]},
        "n_iter": 20,
    },
    "Gradient Boosting": {
        "model": GradientBoostingRegressor(random_state=SEED),
        "step5": {"n_estimators": 300, "learning_rate": 0.05, "max_depth": 4, "subsample": 0.8},
        "space": {"n_estimators": [200, 300, 500],
                  "learning_rate": [0.03, 0.05, 0.1],
                  "max_depth": [3, 4, 5, 6],
                  "subsample": [0.7, 0.8, 1.0],
                  "min_samples_leaf": [1, 20, 50]},
        "n_iter": 16,
    },
}
if QUICK:
    for spec in MODELS.values():
        spec["n_iter"] = 2

# ---------------------------------------------------------------- Data
train = pd.read_csv(DATA_DIR / "train.csv")
test = pd.read_csv(DATA_DIR / "test.csv")
fit_part = train[train["target_month"] < VALID_START]
valid = train[train["target_month"] >= VALID_START]

X_fit, y_fit = fit_part[FEATURES], fit_part[TARGET]
X_val, y_val = valid[FEATURES], valid[TARGET]
X_train, y_train = train[FEATURES], train[TARGET]
X_test, y_test = test[FEATURES], test[TARGET]

print("=== Time-based split for tuning ===")
print(f"Fit        : {len(fit_part):,} rows (target months {fit_part['target_month'].min()} to {fit_part['target_month'].max()})")
print(f"Validation : {len(valid):,} rows (target months {valid['target_month'].min()} to {valid['target_month'].max()})")
print(f"Test       : {len(test):,} rows (target months {test['target_month'].min()} to {test['target_month'].max()})  - used once at the end")
if QUICK:
    print("\nQUICK MODE: only a few settings per model, results are NOT meaningful.")


def scores(y_true, y_pred):
    mse = mean_squared_error(y_true, y_pred)
    return {"MAE": mean_absolute_error(y_true, y_pred), "MSE": mse, "RMSE": np.sqrt(mse), "R2": r2_score(y_true, y_pred)}


def validate(base, params):
    """Fit one setting on the fit set and return its MAE on the 1997 validation set."""
    model = clone(base).set_params(**params)
    start = time.time()
    model.fit(X_fit, y_fit)
    pred = np.clip(model.predict(X_val), 0, None)  # spending can't be negative
    return mean_absolute_error(y_val, pred), time.time() - start


# ---------------------------------------------------------------- 1. Random search on the validation year
search_rows = []
best = {}
for name, spec in MODELS.items():
    candidates = [spec["step5"]] + list(ParameterSampler(spec["space"], n_iter=spec["n_iter"], random_state=SEED))
    # drop duplicates of the Step 5 settings (keep the first, which is labelled "Step 5")
    seen, unique = set(), []
    for c in candidates:
        key = tuple(sorted(c.items(), key=lambda kv: kv[0]))
        if key not in seen:
            seen.add(key)
            unique.append(c)

    print(f"\nTuning {name}: {len(unique)} settings ...", flush=True)
    start = time.time()
    if name == "Random Forest":  # already uses every CPU core inside each fit
        out = [validate(spec["model"], p) for p in unique]
    else:                        # single-core models: try several settings at the same time
        out = Parallel(n_jobs=-1)(delayed(validate)(spec["model"], p) for p in unique)
    print(f"  done in {time.time() - start:.0f}s")

    for i, (params, (mae, secs)) in enumerate(zip(unique, out)):
        search_rows.append({"Model": name, "Candidate": "Step 5 settings" if i == 0 else f"Random {i}",
                            "Validation MAE": mae, "Fit time (s)": round(secs, 1), "Settings": params})
    rows = [r for r in search_rows if r["Model"] == name]
    win = min(rows, key=lambda r: r["Validation MAE"])
    best[name] = {"params": win["Settings"], "val_mae": win["Validation MAE"], "step5_val_mae": rows[0]["Validation MAE"]}
    print(f"  Step 5 settings : validation MAE {rows[0]['Validation MAE']:,.0f}")
    print(f"  Best settings   : validation MAE {win['Validation MAE']:,.0f}  {win['Settings']}")

search = pd.DataFrame(search_rows).sort_values(["Model", "Validation MAE"])
search["Settings"] = search["Settings"].astype(str)
search.to_csv(RESULT_DIR / "tuning_search.csv", index=False)

# Linear Regression has no settings to tune; it is scored on the validation year for reference.
lr = make_pipeline(StandardScaler(), LinearRegression()).fit(X_fit, y_fit)
lr_val = mean_absolute_error(y_val, np.clip(lr.predict(X_val), 0, None))

# ---------------------------------------------------------------- 2. Choose the model on the VALIDATION year
chosen = min(best, key=lambda n: best[n]["val_mae"])
print(f"\nModel chosen on the 1997 validation year: {chosen} (validation MAE {best[chosen]['val_mae']:,.0f})")

# ---------------------------------------------------------------- 3. Retrain on all training data, test ONCE on 1998
step5 = pd.read_csv(RESULT_DIR / "model_comparison.csv").set_index("Model")
result_rows, fitted = [], {}
for name, spec in MODELS.items():
    model = clone(spec["model"]).set_params(**best[name]["params"]).fit(X_train, y_train)
    fitted[name] = model
    t = scores(y_test, np.clip(model.predict(X_test), 0, None))
    result_rows.append({
        "Model": name,
        "Step 5 validation MAE": best[name]["step5_val_mae"], "Tuned validation MAE": best[name]["val_mae"],
        "Step 5 test MAE": step5.loc[name, "MAE"], "Tuned test MAE": t["MAE"],
        "Step 5 test RMSE": step5.loc[name, "RMSE"], "Tuned test RMSE": t["RMSE"],
        "Step 5 test R2": step5.loc[name, "R2"], "Tuned test R2": t["R2"],
        "Change in test MAE": t["MAE"] / step5.loc[name, "MAE"] - 1,
        "Chosen on validation": name == chosen,
        "Tuned settings": str(best[name]["params"]),
    })
lr_full = make_pipeline(StandardScaler(), LinearRegression()).fit(X_train, y_train)
t = scores(y_test, np.clip(lr_full.predict(X_test), 0, None))
result_rows.append({
    "Model": "Linear Regression",
    "Step 5 validation MAE": lr_val, "Tuned validation MAE": lr_val,
    "Step 5 test MAE": step5.loc["Linear Regression", "MAE"], "Tuned test MAE": t["MAE"],
    "Step 5 test RMSE": step5.loc["Linear Regression", "RMSE"], "Tuned test RMSE": t["RMSE"],
    "Step 5 test R2": step5.loc["Linear Regression", "R2"], "Tuned test R2": t["R2"],
    "Change in test MAE": t["MAE"] / step5.loc["Linear Regression", "MAE"] - 1,
    "Chosen on validation": False, "Tuned settings": "(nothing to tune)",
})
results = pd.DataFrame(result_rows).sort_values("Tuned validation MAE")
results.to_csv(RESULT_DIR / "tuning_results.csv", index=False)
joblib.dump({"model": fitted[chosen], "features": FEATURES, "name": chosen, "settings": best[chosen]["params"]},
            MODEL_DIR / "tuned_model.joblib")

# ---------------------------------------------------------------- Report
pd.set_option("display.width", 200)
show = results[["Model", "Step 5 validation MAE", "Tuned validation MAE", "Step 5 test MAE", "Tuned test MAE",
                "Change in test MAE", "Tuned test R2"]].copy()
for c in ("Step 5 validation MAE", "Tuned validation MAE", "Step 5 test MAE", "Tuned test MAE"):
    show[c] = show[c].map("{:,.0f}".format)
show["Change in test MAE"] = show["Change in test MAE"].map("{:+.1%}".format)
show["Tuned test R2"] = show["Tuned test R2"].map("{:.3f}".format)
print("\n=== Step 5 settings vs tuned settings (MAE in CZK) ===")
print(show.to_string(index=False))
print(f"\nChosen on validation: {chosen}  {best[chosen]['params']}")
print(f"Step 5 app model    : Random Forest, 1998 test MAE {step5.loc['Random Forest', 'MAE']:,.0f}")
print(f"Tuned {chosen:<14}: 1998 test MAE {results.set_index('Model').loc[chosen, 'Tuned test MAE']:,.0f}")
if chosen != "Random Forest":
    print("NOTE: the app's likely range uses the Random Forest's individual trees, so switching the app to "
          f"{chosen} would need a different way to compute the range.")
print("\nThe app still uses models/best_model.joblib. Nothing from Steps 1-6 was changed.")

# ---------------------------------------------------------------- Figure
fig, ax = plt.subplots(figsize=(7, 3.6))
order = results.sort_values("Tuned test MAE", ascending=False)
y = np.arange(len(order))
ax.barh(y + 0.2, order["Step 5 test MAE"], height=0.38, color=GREY, label="Step 5 settings")
ax.barh(y - 0.2, order["Tuned test MAE"], height=0.38, color=BLUE, label="Tuned on 1997")
for i, (a, b) in enumerate(zip(order["Step 5 test MAE"], order["Tuned test MAE"])):
    ax.text(a, i + 0.2, f" {a:,.0f}", va="center", fontsize=7)
    ax.text(b, i - 0.2, f" {b:,.0f}", va="center", fontsize=7)
ax.set_yticks(y, order["Model"])
ax.set_xlabel("1998 test MAE (CZK, lower is better)")
ax.set_title("Step 5 settings vs settings tuned on 1997")
ax.legend(loc="lower right", fontsize=8)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig11_tuning.png")
plt.close(fig)
print(f"Saved results/tuning_search.csv, results/tuning_results.csv, models/tuned_model.joblib, figures/fig11_tuning.png")
