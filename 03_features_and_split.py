"""
Step 4: Build leakage-free features and a time-based train/test split.

Each row = one account at the end of month t.
Features use ONLY information up to month t.
Target   = the account's spending in month t+1 (next month).

Input  : data/processed/monthly_spending.csv
Output : data/processed/features.csv  (all rows)
         data/processed/train.csv     (target month 1993-1997)
         data/processed/test.csv      (target month 1998)

Run:  python 03_features_and_split.py
"""

from pathlib import Path

import pandas as pd

DATA_DIR = Path("data/processed")
TEST_START = pd.Period("1998-01", freq="M")  # target months from here on are the test set
MIN_HISTORY = 6  # need 6 past months to build the rolling features

df = pd.read_csv(DATA_DIR / "monthly_spending.csv")
df["month"] = pd.PeriodIndex(df["month"], freq="M")
df = df.sort_values(["account_id", "month"]).reset_index(drop=True)
g = df.groupby("account_id")

# ---------------------------------------------------------------- Features (known at end of month t)
df["spend_lag0"] = df["spend"]                 # this month
df["spend_lag1"] = g["spend"].shift(1)         # last month
df["spend_lag2"] = g["spend"].shift(2)
df["spend_roll3_mean"] = g["spend"].transform(lambda s: s.rolling(3).mean())
df["spend_roll6_mean"] = g["spend"].transform(lambda s: s.rolling(6).mean())
df["spend_roll3_std"] = g["spend"].transform(lambda s: s.rolling(3).std())
df["income_lag0"] = df["income"]
df["income_roll3_mean"] = g["income"].transform(lambda s: s.rolling(3).mean())
df["n_tx_lag0"] = df["n_spend_tx"]
df["balance_end"] = df["end_balance"]
df["months_history"] = g.cumcount() + 1

# ---------------------------------------------------------------- Target (month t+1)
df["target_month"] = df["month"] + 1
df["target_spend"] = g["spend"].shift(-1)
df["target_month_of_year"] = df["target_month"].dt.month  # calendar month is known in advance

FEATURES = [
    "spend_lag0", "spend_lag1", "spend_lag2",
    "spend_roll3_mean", "spend_roll6_mean", "spend_roll3_std",
    "income_lag0", "income_roll3_mean",
    "n_tx_lag0", "balance_end", "months_history", "target_month_of_year",
]

out = df[["account_id", "month", "target_month"] + FEATURES + ["target_spend"]]
out = out[out["months_history"] >= MIN_HISTORY].dropna()

# ---------------------------------------------------------------- Time-based split
train = out[out["target_month"] < TEST_START]
test = out[out["target_month"] >= TEST_START]

for frame in (out, train, test):
    frame.loc[:, "month"] = frame["month"].astype(str)
    frame.loc[:, "target_month"] = frame["target_month"].astype(str)

out.to_csv(DATA_DIR / "features.csv", index=False)
train.to_csv(DATA_DIR / "train.csv", index=False)
test.to_csv(DATA_DIR / "test.csv", index=False)

print("=== Feature dataset ===")
print(f"Total rows : {len(out):,} from {out['account_id'].nunique():,} accounts")
print(f"Train rows : {len(train):,}  (target months {train['target_month'].min()} to {train['target_month'].max()})")
print(f"Test rows  : {len(test):,}  (target months {test['target_month'].min()} to {test['target_month'].max()})")
print(f"Train/test : {len(train) / len(out):.0%} / {len(test) / len(out):.0%}")
print(f"\nFeatures ({len(FEATURES)}): {', '.join(FEATURES)}")
print("Target     : target_spend (next month's spending)")

# Simple baseline: "next month = this month". Every model must beat this.
naive_mae = (test["target_spend"] - test["spend_lag0"]).abs().mean()
roll3_mae = (test["target_spend"] - test["spend_roll3_mean"]).abs().mean()
print("\n=== Naive baselines on the test set (MAE, CZK) ===")
print(f"Next month = this month        : {naive_mae:,.0f}")
print(f"Next month = last 3-month avg  : {roll3_mae:,.0f}")
