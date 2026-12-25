"""
Step 8: Overspending-risk classifier.

Question : Will next month's spending be MORE THAN 10% ABOVE the account's recent
           3-month average?  (yes = overspend, no = not)
           10% is the same threshold the app uses for "higher than your recent average"
           (CHANGE_THRESHOLD in spending_core.py).

Data     : the same features and the same time-based split as the regression models
           (train = target months before 1998, test = target months in 1998).
Models   : Logistic Regression, Decision Tree, Random Forest, Gradient Boosting
Baselines: 1) always "no"  (majority class)
           2) "trend continues": overspend if this month was >10% above the 3-month average
           3) "from regression": overspend if the Random Forest REGRESSION prediction
              (Step 5) is >10% above the 3-month average
Metrics  : Accuracy, Precision, Recall, F1 (for the "overspend" class), ROC-AUC

Input  : data/processed/train.csv, data/processed/test.csv, results/test_predictions.csv
Output : results/classification_comparison.csv
         results/classification_predictions.csv
         results/classification_report.txt
         models/risk_classifier.joblib
         figures/fig12_classifier_comparison.png
         figures/fig13_confusion_matrix.png
         figures/fig14_roc_curves.png
         figures/fig15_classifier_importance.png
         figures/fig16_calibration.png

The app loads models/risk_classifier.joblib to show "Overspending risk" on the forecast page.
This script does not change the regression model or any earlier output.

Run:  python 07_classification.py   (takes a few minutes)
"""

import time
from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (ConfusionMatrixDisplay, accuracy_score, brier_score_loss, classification_report,
                             confusion_matrix,
                             f1_score, precision_score, recall_score, roc_auc_score, roc_curve)
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier
from sklearn.utils.class_weight import compute_sample_weight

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
THRESHOLD = 0.10  # "overspend" = more than 10% above the recent 3-month average
LABEL = "overspend"


def add_label(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df[LABEL] = (df["target_spend"] > (1 + THRESHOLD) * df["spend_roll3_mean"]).astype(int)
    return df


def ratio(a: pd.Series, b: pd.Series) -> np.ndarray:
    """a / b, safe when b is 0 (used as a score for the rule baselines)."""
    return ((a + 1) / (b + 1)).to_numpy()


train = add_label(pd.read_csv(DATA_DIR / "train.csv"))
test = add_label(pd.read_csv(DATA_DIR / "test.csv"))
X_train, y_train = train[FEATURES], train[LABEL]
X_test, y_test = test[FEATURES], test[LABEL]
print(f"Train: {len(train):,} rows ({y_train.mean():.1%} overspend) | "
      f"Test: {len(test):,} rows ({y_test.mean():.1%} overspend)\n")


def scores(name, y_true, y_pred, y_score=None, seconds=None):
    return {
        "Model": name,
        "Accuracy": accuracy_score(y_true, y_pred),
        "Precision": precision_score(y_true, y_pred, zero_division=0),
        "Recall": recall_score(y_true, y_pred),
        "F1": f1_score(y_true, y_pred),
        "ROC-AUC": roc_auc_score(y_true, y_score) if y_score is not None else np.nan,
        "Train time (s)": seconds,
    }


# ---------------------------------------------------------------- Baselines
reg = pd.read_csv(RESULT_DIR / "test_predictions.csv")[["account_id", "target_month", "Random Forest"]]
test = test.merge(reg, on=["account_id", "target_month"], how="left", validate="one_to_one")
assert test["Random Forest"].notna().all(), "test_predictions.csv does not match test.csv - rerun Step 5"

trend_score = ratio(test["spend_lag0"], test["spend_roll3_mean"])
reg_score = ratio(test["Random Forest"], test["spend_roll3_mean"])
rows = [
    scores("Baseline: always no", y_test, np.zeros(len(test), dtype=int)),
    scores("Baseline: trend continues", y_test, (trend_score > 1 + THRESHOLD).astype(int), trend_score),
    scores("Baseline: from regression", y_test, (reg_score > 1 + THRESHOLD).astype(int), reg_score),
]

# ---------------------------------------------------------------- Models
# class_weight="balanced": overspend months are the minority (~35%), so mistakes on them count more.
MODELS = {
    "Logistic Regression": make_pipeline(StandardScaler(),
                                         LogisticRegression(max_iter=1000, class_weight="balanced")),
    "Decision Tree": DecisionTreeClassifier(max_depth=8, min_samples_leaf=50, class_weight="balanced",
                                            random_state=42),
    "Random Forest": RandomForestClassifier(n_estimators=200, max_depth=12, min_samples_leaf=20,
                                            class_weight="balanced", n_jobs=-1, random_state=42),
    "Gradient Boosting": GradientBoostingClassifier(n_estimators=300, learning_rate=0.05, max_depth=4,
                                                    subsample=0.8, random_state=42),
}
weights = compute_sample_weight("balanced", y_train)  # same balancing for Gradient Boosting

predictions = test[["account_id", "target_month", "target_spend", "spend_roll3_mean", LABEL]].copy()
probs, fitted = {}, {}
for name, model in MODELS.items():
    print(f"Training {name} ...", end=" ", flush=True)
    start = time.time()
    if name == "Gradient Boosting":
        model.fit(X_train, y_train, sample_weight=weights)
    else:
        model.fit(X_train, y_train)
    seconds = time.time() - start
    prob = model.predict_proba(X_test)[:, 1]
    pred = (prob >= 0.5).astype(int)
    rows.append(scores(name, y_test, pred, prob, round(seconds, 1)))
    predictions[f"{name} prob"] = prob.round(4)
    probs[name], fitted[name] = prob, model
    print(f"done in {seconds:.1f}s")

results = pd.DataFrame(rows)
results.to_csv(RESULT_DIR / "classification_comparison.csv", index=False)

# ---------------------------------------------------------------- Pick best model by F1
ml_results = results[results["Model"].isin(MODELS)]
best_name = ml_results.sort_values("F1", ascending=False).iloc[0]["Model"]
best_pred = (probs[best_name] >= 0.5).astype(int)
predictions["predicted"] = best_pred
predictions.to_csv(RESULT_DIR / "classification_predictions.csv", index=False)
joblib.dump({"model": fitted[best_name], "features": FEATURES, "name": best_name,
             "threshold": THRESHOLD, "label": "next month > 10% above 3-month average",
             "train_rate": float(y_train.mean())},  # used to correct the balanced probabilities (see below)
            MODEL_DIR / "risk_classifier.joblib")

# ---------------------------------------------------------------- Probability calibration
# class_weight="balanced" makes the model treat both classes as equally common, so its raw
# probabilities are too high (it was trained as if 50% of months were overspend months).
# The standard prior correction puts the real training rate back:
#   corrected odds = raw odds x (train_rate / (1 - train_rate))
# The app shows this corrected probability (spending_core.overspend_risk does the same).
def correct(prob, rate):
    odds = prob / (1 - prob) * rate / (1 - rate)
    return odds / (1 + odds)


raw_prob = probs[best_name]
cal_prob = correct(np.clip(raw_prob, 1e-6, 1 - 1e-6), y_train.mean())
bins = np.linspace(0, 1, 11)
calibration = []
for kind, p in (("Raw", raw_prob), ("Corrected", cal_prob)):
    b = pd.cut(p, bins, include_lowest=True)
    t = pd.DataFrame({"pred": p, "actual": y_test.to_numpy(), "bin": b}).groupby("bin", observed=True).agg(
        n=("actual", "size"), mean_predicted=("pred", "mean"), actual_rate=("actual", "mean"))
    calibration.append((kind, t, brier_score_loss(y_test, p)))

pd.set_option("display.float_format", "{:,.3f}".format)
best_baseline = results[results["Model"].str.startswith("Baseline")].sort_values("F1").iloc[-1]
report = [
    "=== Overspending-risk classifier (1998 test set) ===",
    f"Label: overspend = next month's spending > {1 + THRESHOLD:.2f} x last 3-month average",
    f"Train rows: {len(train):,} ({y_train.mean():.1%} overspend) | "
    f"Test rows: {len(test):,} ({y_test.mean():.1%} overspend)",
    "",
    results.to_string(index=False),
    "",
    f"Best model (by F1): {best_name}",
    f"Best baseline (by F1): {best_baseline['Model']} (F1 {best_baseline['F1']:.3f})",
    "",
    f"Classification report - {best_name}:",
    classification_report(y_test, best_pred, target_names=["Not overspend", "Overspend"], digits=3),
    "Confusion matrix (rows = actual, columns = predicted; order: not overspend, overspend):",
    str(confusion_matrix(y_test, best_pred)),
    "",
    f"Probability calibration - {best_name} (training overspend rate {y_train.mean():.3f}):",
]
for kind, t, brier in calibration:
    report += ["", f"{kind} probabilities (Brier score {brier:.4f}, lower is better):", t.to_string()]
(RESULT_DIR / "classification_report.txt").write_text("\n".join(report), encoding="utf-8")
print("\n" + "\n".join(report))
print(f"\nSaved model to {(MODEL_DIR / 'risk_classifier.joblib').resolve()}")

# ---------------------------------------------------------------- Figures
fig, ax = plt.subplots(figsize=(7, 3.8))
order = results.sort_values("F1")
colors = [BLUE if m == best_name else GREY for m in order["Model"]]
ax.barh(order["Model"], order["F1"], color=colors)
for i, v in enumerate(order["F1"]):
    ax.text(v, i, f" {v:.3f}", va="center", fontsize=8)
ax.set_title("Test F1 for 'overspend' by model (higher is better)")
ax.set_xlabel("F1 score")
ax.set_xlim(0, 1)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig12_classifier_comparison.png")
plt.close(fig)

fig, ax = plt.subplots(figsize=(5.4, 4.4))
ConfusionMatrixDisplay(confusion_matrix(y_test, best_pred), display_labels=["Not overspend", "Overspend"]).plot(
    ax=ax, cmap="Blues", values_format=",", colorbar=False)
ax.set_title(f"Confusion matrix ({best_name})")
fig.subplots_adjust(left=0.25, right=0.97, bottom=0.14, top=0.92)
fig.savefig(FIG_DIR / "fig13_confusion_matrix.png")
plt.close(fig)

fig, ax = plt.subplots(figsize=(5.5, 5))
for name, prob in probs.items():
    fpr, tpr, _ = roc_curve(y_test, prob)
    ax.plot(fpr, tpr, linewidth=2 if name == best_name else 1,
            label=f"{name} (AUC {roc_auc_score(y_test, prob):.3f})")
fpr, tpr, _ = roc_curve(y_test, reg_score)
ax.plot(fpr, tpr, color="black", linestyle=":", linewidth=1,
        label=f"Baseline: from regression (AUC {roc_auc_score(y_test, reg_score):.3f})")
ax.plot([0, 1], [0, 1], color=GREY, linestyle="--", linewidth=1, label="Random guess")
ax.set_title("ROC curves - overspending risk")
ax.set_xlabel("False positive rate")
ax.set_ylabel("True positive rate (recall)")
ax.legend(frameon=False, fontsize=7, loc="lower right")
fig.tight_layout()
fig.savefig(FIG_DIR / "fig14_roc_curves.png")
plt.close(fig)

tree_name = best_name if best_name != "Logistic Regression" else "Random Forest"
imp = pd.Series(fitted[tree_name].feature_importances_, index=FEATURES).sort_values()
fig, ax = plt.subplots(figsize=(7, 4))
ax.barh(imp.index, imp.values, color=BLUE)
ax.set_title(f"Feature importance - overspending classifier ({tree_name})")
ax.set_xlabel("Importance")
fig.tight_layout()
fig.savefig(FIG_DIR / "fig15_classifier_importance.png")
plt.close(fig)

fig, ax = plt.subplots(figsize=(5, 5))
for (kind, t, brier), style in zip(calibration, (dict(color=GREY, linestyle="-"), dict(color=BLUE, linewidth=2))):
    ax.plot(t["mean_predicted"], t["actual_rate"], marker="o", markersize=4, label=f"{kind} (Brier {brier:.3f})", **style)
ax.plot([0, 1], [0, 1], color="black", linestyle="--", linewidth=1, label="Perfectly calibrated")
ax.set_title(f"Calibration - overspending risk ({best_name})")
ax.set_xlabel("Predicted probability")
ax.set_ylabel("Actual share of overspend months")
ax.legend(frameon=False, fontsize=8)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig16_calibration.png")
plt.close(fig)

print(f"Saved results to {RESULT_DIR.resolve()} and figures to {FIG_DIR.resolve()}")
