"""
Step 10 (extra experiment): Do owner age or derived money features improve the Random Forest?

This script does NOT change the app, the saved models or any earlier result. It saves no model.
It retrains the Step 5 Random Forest (same settings, same time-based split) with four feature sets:

  (a) base     the current 12 features
  (b) +age     + owner_age: the account OWNER's age (whole years) at the end of month t,
               from client.birth_number (YYMMDD; women have 50 added to MM) via disp (type OWNER)
  (c) +derived + spend_income_ratio   spend / income in month t
               + spend_income_ratio3  3-month spend / 3-month income (months t-2..t)
               + savings_lag1         income - spend in month t-1 ("last month")
               + income_roll3_std     std of income over months t-2..t
  (d) +both    (b) and (c) together

Ratios: when income is 0 the ratio is set to the cap (or 0 if spending is also 0); ratios are capped
at RATIO_CAP so a tiny income does not create extreme values. Every feature uses months <= t only.

Leakage checks:
  1. Truncation test: for random rows, the new features are recomputed from the account's history
     CUT at month t; they must equal the values computed from the full history.
  2. Age uses only the fixed birth date and the calendar month t.
  3. The rebuilt base features must equal train.csv / test.csv, and (a) must reproduce Step 5's MAE.

Input  : data/processed/monthly_spending.csv, train.csv, test.csv, data/raw/client.csv, disp.csv
Output : results/feature_experiment.csv             (MAE, RMSE, R2 per feature set)
         results/feature_experiment_importance.csv  (impurity importance per feature set, permutation for (d))

Run:  python 09_feature_experiment.py   (about 5-10 minutes)
"""

import time
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from sklearn.inspection import permutation_importance
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

DATA_DIR, RAW_DIR, RESULT_DIR = Path("data/processed"), Path("data/raw"), Path("results")
TARGET = "target_spend"
VALID_START = "1997-01"
RATIO_CAP = 10.0
SEEDS = [42, 7, 123, 2024, 31337]  # 42 = the Step 5 seed; the others show run-to-run noise
RF_SETTINGS = dict(n_estimators=200, max_depth=12, min_samples_leaf=20, n_jobs=-1)  # Step 5 settings

BASE = [
    "spend_lag0", "spend_lag1", "spend_lag2",
    "spend_roll3_mean", "spend_roll6_mean", "spend_roll3_std",
    "income_lag0", "income_roll3_mean",
    "n_tx_lag0", "balance_end", "months_history", "target_month_of_year",
]
AGE = ["owner_age"]
DERIVED = ["spend_income_ratio", "spend_income_ratio3", "savings_lag1", "income_roll3_std"]
SETS = {"(a) base 12": BASE, "(b) + age": BASE + AGE, "(c) + derived": BASE + DERIVED, "(d) + both": BASE + AGE + DERIVED}


def safe_ratio(num, den):
    out = np.where(den > 0, num / np.where(den > 0, den, 1), np.where(num > 0, RATIO_CAP, 0.0))
    return np.clip(out, 0, RATIO_CAP)


def add_features(df, birth):
    """df: monthly rows (account_id, month Period, spend, income, ...), sorted. Adds base + new features."""
    g = df.groupby("account_id")
    df["spend_lag0"] = df["spend"]
    df["spend_lag1"] = g["spend"].shift(1)
    df["spend_lag2"] = g["spend"].shift(2)
    df["spend_roll3_mean"] = g["spend"].transform(lambda s: s.rolling(3).mean())
    df["spend_roll6_mean"] = g["spend"].transform(lambda s: s.rolling(6).mean())
    df["spend_roll3_std"] = g["spend"].transform(lambda s: s.rolling(3).std())
    df["income_lag0"] = df["income"]
    df["income_roll3_mean"] = g["income"].transform(lambda s: s.rolling(3).mean())
    df["n_tx_lag0"] = df["n_spend_tx"]
    df["balance_end"] = df["end_balance"]
    df["months_history"] = g.cumcount() + 1
    df["target_month_of_year"] = (df["month"] + 1).dt.month
    # new: derived (months <= t only)
    df["spend_income_ratio"] = safe_ratio(df["spend"].values, df["income"].values)
    df["spend_income_ratio3"] = safe_ratio(df["spend_roll3_mean"].values, df["income_roll3_mean"].values)
    df["savings_lag1"] = g["income"].shift(1) - g["spend"].shift(1)
    df["income_roll3_std"] = g["income"].transform(lambda s: s.rolling(3).std())
    # new: owner age at the end of month t (birthday counted as passed within its month)
    b = birth.reindex(df["account_id"].values)
    year, month = df["month"].dt.year.values, df["month"].dt.month.values
    df["owner_age"] = year - b["birth_year"].values - (b["birth_month"].values > month)
    return df


# ---------------------------------------------------------------- 1. Owner birth dates
client = pd.read_csv(RAW_DIR / "client.csv", sep=";", dtype={"birth_number": str})
disp = pd.read_csv(RAW_DIR / "disp.csv", sep=";")
bn = client["birth_number"].str.zfill(6)
client["birth_year"] = 1900 + bn.str[:2].astype(int)
mm = bn.str[2:4].astype(int)
client["birth_month"] = np.where(mm > 50, mm - 50, mm)
client["female"] = mm > 50
owner = disp[disp["type"] == "OWNER"].merge(client, on="client_id")
assert owner["account_id"].is_unique, "each account must have exactly one OWNER"
birth = owner.set_index("account_id")[["birth_year", "birth_month"]]

# ---------------------------------------------------------------- 2. Features
monthly = pd.read_csv(DATA_DIR / "monthly_spending.csv")
monthly["month"] = pd.PeriodIndex(monthly["month"], freq="M")
monthly = monthly.sort_values(["account_id", "month"]).reset_index(drop=True)
assert monthly["account_id"].isin(birth.index).all(), "every modelled account needs an owner"
full = add_features(monthly.copy(), birth)
full["month_str"] = full["month"].astype(str)

new_cols = AGE + DERIVED
train0 = pd.read_csv(DATA_DIR / "train.csv")
test0 = pd.read_csv(DATA_DIR / "test.csv")


def attach(frame):
    """Keep exactly the Step 4 rows; add the new columns; check the rebuilt base features match."""
    m = frame.merge(full[["account_id", "month_str"] + BASE + new_cols].rename(columns={"month_str": "month"}),
                    on=["account_id", "month"], how="left", suffixes=("", "_re"), validate="one_to_one")
    worst = max(float(np.nanmax(np.abs(m[c] - m[c + "_re"]))) for c in BASE)
    assert m[new_cols].notna().all().all(), "new features missing for some Step 4 rows"
    return m.drop(columns=[c + "_re" for c in BASE]), worst


train, d1 = attach(train0)
test, d2 = attach(test0)
print(f"Rows: train {len(train):,}, test {len(test):,} (same rows as Step 4)")
print(f"Rebuilt base features vs train/test.csv: largest difference {max(d1, d2):.2e}")

# ---------------------------------------------------------------- 3. Leakage check: truncate history at t
sample = pd.concat([train, test]).sample(3000, random_state=0)
by_acc = {a: g for a, g in monthly.groupby("account_id")}
worst_trunc = 0.0
for acc, mon in zip(sample["account_id"], sample["month"]):
    hist = by_acc[acc]
    cut = add_features(hist[hist["month"] <= pd.Period(mon, freq="M")].copy(), birth).iloc[-1]
    ref = full[(full["account_id"] == acc) & (full["month_str"] == mon)].iloc[0]
    worst_trunc = max(worst_trunc, max(abs(float(cut[c]) - float(ref[c])) for c in new_cols + BASE))
print(f"Truncation test (3,000 rows, history cut at month t): largest difference {worst_trunc:.2e}")

# ---------------------------------------------------------------- 4. Describe the new features
allrows = pd.concat([train, test])
print("\nNew features on the modelling rows:")
print(allrows[new_cols].describe().T[["mean", "50%", "min", "max"]].round(2).to_string())
print(f"Ratio rows at the cap {RATIO_CAP:g}: month {np.mean(allrows['spend_income_ratio'] >= RATIO_CAP):.2%}, "
      f"3-month {np.mean(allrows['spend_income_ratio3'] >= RATIO_CAP):.2%}")
corr = allrows[new_cols + [TARGET]].corr(method="spearman")[TARGET].drop(TARGET)
print("Spearman correlation with next-month spending:", corr.round(3).to_dict())


# ---------------------------------------------------------------- 5. Train and score
def scores(y, p):
    mse = mean_squared_error(y, p)
    return mean_absolute_error(y, p), np.sqrt(mse), r2_score(y, p)


fit_part, valid = train[train["target_month"] < VALID_START], train[train["target_month"] >= VALID_START]
rows, imp_rows, seed_mae = [], [], {}
models42 = {}
for name, feats in SETS.items():
    maes = []
    for seed in SEEDS:
        start = time.time()
        rf = RandomForestRegressor(random_state=seed, **RF_SETTINGS).fit(train[feats], train[TARGET])
        pred = np.clip(rf.predict(test[feats]), 0, None)
        mae, rmse, r2 = scores(test[TARGET], pred)
        maes.append(mae)
        if seed == 42:
            models42[name] = rf
            main = (mae, rmse, r2)
            for f, v in zip(feats, rf.feature_importances_):
                imp_rows.append({"Feature set": name, "Feature": f, "Impurity importance": v})
        print(f"{name:<14} seed {seed:<6} test MAE {mae:,.1f}  ({time.time() - start:.0f}s)", flush=True)
    seed_mae[name] = np.array(maes)
    # validation year (fit <=1996 targets, score 1997), seed 42: how the set would be chosen without the test set
    rfv = RandomForestRegressor(random_state=42, **RF_SETTINGS).fit(fit_part[feats], fit_part[TARGET])
    val_mae = mean_absolute_error(valid[TARGET], np.clip(rfv.predict(valid[feats]), 0, None))
    rows.append({"Feature set": name, "Features": len(feats), "Test MAE": main[0], "Test RMSE": main[1],
                 "Test R2": main[2], "Validation 1997 MAE": val_mae,
                 "Test MAE mean (5 seeds)": np.mean(maes), "Test MAE sd (5 seeds)": np.std(maes, ddof=1)})

base_maes = seed_mae["(a) base 12"]
for r in rows:
    diff = seed_mae[r["Feature set"]] - base_maes
    r["MAE change vs (a), mean"] = diff.mean()
    r["MAE change vs (a), range"] = f"{diff.min():+.1f} to {diff.max():+.1f}"
    r["Seeds better than (a)"] = int((diff < 0).sum()) if r["Feature set"] != "(a) base 12" else None
results = pd.DataFrame(rows)

# permutation importance on the 1998 test set for (d), seed 42 (MAE increase when a feature is shuffled)
feats_d = SETS["(d) + both"]
perm = permutation_importance(models42["(d) + both"], test[feats_d], test[TARGET], scoring="neg_mean_absolute_error",
                              n_repeats=5, random_state=0, n_jobs=1)
imp = pd.DataFrame(imp_rows).pivot(index="Feature", columns="Feature set", values="Impurity importance")
imp = imp.reindex(BASE + AGE + DERIVED)
imp["(d) permutation: test MAE increase"] = pd.Series(perm.importances_mean, index=feats_d)
imp["(d) permutation sd"] = pd.Series(perm.importances_std, index=feats_d)

results.to_csv(RESULT_DIR / "feature_experiment.csv", index=False)
imp.to_csv(RESULT_DIR / "feature_experiment_importance.csv")

pd.set_option("display.width", 220)
pd.set_option("display.max_columns", 20)
print("\n=== Results on the 1998 test set (seed 42 = Step 5 setup) ===")
print(results.round(4).to_string(index=False))
print("\n=== Feature importance (impurity, seed 42) and permutation importance for (d) ===")
print(imp.round(4).to_string())
step5 = pd.read_csv(RESULT_DIR / "model_comparison.csv").set_index("Model").loc["Random Forest"]
print(f"\nStep 5 Random Forest test MAE {step5['MAE']:.4f}; (a) here {results.iloc[0]['Test MAE']:.4f}")
print("No model was saved; the app still uses models/best_model.joblib.")
