"""
Step 5: Train and compare machine learning models for next-month spending.

Models : Linear Regression, Decision Tree, Random Forest, Gradient Boosting
Compare: against the naive baselines from Step 4
Metrics: MAE, MSE, RMSE, R-squared (on the 1998 test set)

Input  : data/processed/train.csv, data/processed/test.csv
Output : results/model_comparison.csv
         results/test_predictions.csv
         models/best_model.joblib
         figures/fig7_model_comparison.png
         figures/fig8_feature_importance.png
         figures/fig9_actual_vs_predicted.png

Run:  python 04_train_models.py   (takes a few minutes)
"""

import time
from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeRegressor

DATA_DIR = Path("data/processed")
RESULT_DIR = Path("results")
MODEL_DIR = Path("models")
FIG_DIR = Path("figures")
for d in (RESULT_DIR, MODEL_DIR, FIG_DIR):
    d.mkdir(exist_ok=True)

plt.rcParams.update({"figure.dpi": 150, "font.size": 10, "axes.spines.top": False, "axes.spines.right": False})
BLUE, GREY = "#2F6DB5", "#A6A6A6"

FEATURES = [
    "spend_lag0", "spend_lag1", "spend_lag2",
    "spend_roll3_mean", "spend_roll6_mean", "spend_roll3_std",
    "income_lag0", "income_roll3_mean",
    "n_tx_lag0", "balance_end", "months_history", "target_month_of_year",
]
TARGET = "target_spend"

train = pd.read_csv(DATA_DIR / "train.csv")
test = pd.read_csv(DATA_DIR / "test.csv")
X_train, y_train = train[FEATURES], train[TARGET]
X_test, y_test = test[FEATURES], test[TARGET]
print(f"Train: {len(train):,} rows | Test: {len(test):,} rows\n")

MODELS = {
    "Linear Regression": make_pipeline(StandardScaler(), LinearRegression()),
    "Decision Tree": DecisionTreeRegressor(max_depth=8, min_samples_leaf=50, random_state=42),
    "Random Forest": RandomForestRegressor(
        n_estimators=200, max_depth=12, min_samples_leaf=20, n_jobs=-1, random_state=42
    ),
    "Gradient Boosting": GradientBoostingRegressor(
        n_estimators=300, learning_rate=0.05, max_depth=4, subsample=0.8, random_state=42
    ),
}


def scores(name, y_true, y_pred, seconds=None):
    mse = mean_squared_error(y_true, y_pred)
    return {
        "Model": name,
        "MAE": mean_absolute_error(y_true, y_pred),
        "MSE": mse,
        "RMSE": np.sqrt(mse),
        "R2": r2_score(y_true, y_pred),
        "Train time (s)": seconds,
    }


rows = [
    scores("Baseline: this month", y_test, X_test["spend_lag0"]),
    scores("Baseline: 3-month avg", y_test, X_test["spend_roll3_mean"]),
]
predictions = test[["account_id", "target_month", TARGET]].copy()
fitted = {}

for name, model in MODELS.items():
    print(f"Training {name} ...", end=" ", flush=True)
    start = time.time()
    model.fit(X_train, y_train)
    seconds = time.time() - start
    pred = np.clip(model.predict(X_test), 0, None)  # spending can't be negative
    rows.append(scores(name, y_test, pred, round(seconds, 1)))
    predictions[name] = pred.round(0)
    fitted[name] = model
    print(f"done in {seconds:.1f}s")

results = pd.DataFrame(rows)
results.to_csv(RESULT_DIR / "model_comparison.csv", index=False)
predictions.to_csv(RESULT_DIR / "test_predictions.csv", index=False)

# ---------------------------------------------------------------- Pick best model by MAE
ml_results = results[results["Model"].isin(MODELS)]
best_name = ml_results.sort_values("MAE").iloc[0]["Model"]
best_baseline_mae = results.iloc[:2]["MAE"].min()
best_mae = ml_results["MAE"].min()
joblib.dump({"model": fitted[best_name], "features": FEATURES, "name": best_name}, MODEL_DIR / "best_model.joblib")

pd.set_option("display.float_format", "{:,.3f}".format)
show = results.copy()
for c in ("MAE", "MSE", "RMSE"):
    show[c] = show[c].map("{:,.0f}".format)
print("\n=== Model comparison on 1998 test set ===")
print(show.to_string(index=False))
print(f"\nBest model: {best_name}")
print(f"Improvement over best baseline (MAE): {(1 - best_mae / best_baseline_mae):.1%}")
print(f"Saved model to {(MODEL_DIR / 'best_model.joblib').resolve()}")

# ---------------------------------------------------------------- Figures
fig, ax = plt.subplots(figsize=(7, 3.8))
order = results.sort_values("MAE", ascending=False)
colors = [BLUE if m == best_name else GREY for m in order["Model"]]
ax.barh(order["Model"], order["MAE"], color=colors)
for i, v in enumerate(order["MAE"]):
    ax.text(v, i, f" {v:,.0f}", va="center", fontsize=8)
ax.set_title("Test MAE by model (lower is better)")
ax.set_xlabel("MAE (CZK)")
fig.tight_layout()
fig.savefig(FIG_DIR / "fig7_model_comparison.png")
plt.close(fig)

tree_name = best_name if best_name in ("Random Forest", "Gradient Boosting", "Decision Tree") else "Random Forest"
imp = pd.Series(fitted[tree_name].feature_importances_, index=FEATURES).sort_values()
fig, ax = plt.subplots(figsize=(7, 4))
ax.barh(imp.index, imp.values, color=BLUE)
ax.set_title(f"Feature importance ({tree_name})")
ax.set_xlabel("Importance")
fig.tight_layout()
fig.savefig(FIG_DIR / "fig8_feature_importance.png")
plt.close(fig)

sample = predictions.sample(min(5000, len(predictions)), random_state=42)
lim = predictions[TARGET].quantile(0.99)
fig, ax = plt.subplots(figsize=(5, 5))
ax.scatter(sample[TARGET], sample[best_name], s=4, alpha=0.3, color=BLUE)
ax.plot([0, lim], [0, lim], color="black", linewidth=1, linestyle="--", label="Perfect prediction")
ax.set_xlim(0, lim)
ax.set_ylim(0, lim)
ax.set_title(f"Actual vs predicted ({best_name})")
ax.set_xlabel("Actual next-month spending (CZK)")
ax.set_ylabel("Predicted (CZK)")
ax.legend(frameon=False)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig9_actual_vs_predicted.png")
plt.close(fig)

print(f"Saved results to {RESULT_DIR.resolve()} and figures to {FIG_DIR.resolve()}")
