"""
Step 2: Turn Berka bank transactions into monthly spending per account.

Input  : data/raw/trans.asc (or trans.csv)  - the Berka transaction table
Output : data/processed/monthly_spending.csv   - one row per account per month
         data/processed/category_spending.csv  - spending per account, month and category

Run:  python 01_prepare_monthly_spending.py
"""

from pathlib import Path

import pandas as pd

RAW_DIR = Path("data/raw")
OUT_DIR = Path("data/processed")
OUT_DIR.mkdir(parents=True, exist_ok=True)

MIN_MONTHS = 12  # drop accounts with less than 12 months of history


def read_berka(name: str) -> pd.DataFrame:
    """Berka files are semicolon-separated. Some copies end in .asc, some in .csv."""
    for ext in (".asc", ".csv"):
        path = RAW_DIR / f"{name}{ext}"
        if path.exists():
            return pd.read_csv(path, sep=";", low_memory=False)
    raise FileNotFoundError(f"Could not find {name}.asc or {name}.csv in {RAW_DIR}")


# ---------------------------------------------------------------- 1. Load
trans = read_berka("trans")
print(f"Loaded {len(trans):,} transactions from {trans['account_id'].nunique():,} accounts")

# Dates are stored as YYMMDD (e.g. 930101). Some re-uploads already use YYYY-MM-DD.
raw_date = trans["date"].astype(str)
if raw_date.str.fullmatch(r"\d{6}").all():
    trans["date"] = pd.to_datetime(raw_date, format="%y%m%d")
else:
    trans["date"] = pd.to_datetime(raw_date)
trans["month"] = trans["date"].dt.to_period("M")

# ---------------------------------------------------------------- 2. Clean
before = len(trans)
trans = trans.drop_duplicates(subset="trans_id")
trans = trans[trans["amount"] > 0]
print(f"Removed {before - len(trans):,} duplicate or invalid rows")

# PRIJEM = money in, VYDAJ = money out, VYBER = cash withdrawal (also money out)
trans["is_spend"] = trans["type"].isin(["VYDAJ", "VYBER"])
trans["spend"] = trans["amount"].where(trans["is_spend"], 0)
trans["income"] = trans["amount"].where(trans["type"] == "PRIJEM", 0)

# English spending categories (for the dashboard), from k_symbol then operation
K_SYMBOL = {
    "SIPO": "Household",
    "POJISTNE": "Insurance",
    "UVER": "Loan Payment",
    "SLUZBY": "Bank Fees",
    "SANKC. UROK": "Penalty Interest",
}
OPERATION = {
    "VYBER KARTOU": "Card Withdrawal",
    "VYBER": "Cash Withdrawal",
    # This copy of the data uses "PREVOD NA UCET" for all outgoing transfers; other copies
    # split them into another account at the same bank / at another bank.
    "PREVOD NA UCET": "Transfer to Other Account",
    "PREVOD NA JINY UCET": "Transfer to Other Account",
    "PREVOD NA JINOU BANKU": "Transfer to Other Account",
}
k_sym = trans["k_symbol"].astype(str).str.strip()
oper = trans["operation"].astype(str).str.strip()
trans["category"] = k_sym.map(K_SYMBOL).fillna(oper.map(OPERATION)).fillna("Other")

# ---------------------------------------------------------------- 3. Monthly totals
monthly = (
    trans.groupby(["account_id", "month"])
    .agg(
        spend=("spend", "sum"),
        income=("income", "sum"),
        n_spend_tx=("is_spend", "sum"),
        end_balance=("balance", "last"),
    )
    .reset_index()
)

# Fill months with no transactions as 0 spending, so every account has a continuous series
filled = []
for acc, g in monthly.groupby("account_id"):
    months = pd.period_range(g["month"].min(), g["month"].max(), freq="M")
    g = g.set_index("month").reindex(months)
    g[["spend", "income", "n_spend_tx"]] = g[["spend", "income", "n_spend_tx"]].fillna(0)
    g["end_balance"] = g["end_balance"].ffill()
    g["account_id"] = acc
    filled.append(g.iloc[1:])  # drop first month: account opened mid-month, so it is partial
monthly = pd.concat(filled).rename_axis("month").reset_index()

# Keep accounts with enough history to learn from
counts = monthly.groupby("account_id")["month"].transform("count")
monthly = monthly[counts >= MIN_MONTHS]

monthly["month"] = monthly["month"].astype(str)
monthly = monthly[["account_id", "month", "spend", "income", "n_spend_tx", "end_balance"]]
monthly = monthly.sort_values(["account_id", "month"])
monthly.to_csv(OUT_DIR / "monthly_spending.csv", index=False)

# ---------------------------------------------------------------- 4. Category breakdown
kept = set(monthly["account_id"])
category = (
    trans[trans["is_spend"] & trans["account_id"].isin(kept)]
    .groupby(["account_id", "month", "category"])["amount"]
    .sum()
    .reset_index()
)
category["month"] = category["month"].astype(str)
category.to_csv(OUT_DIR / "category_spending.csv", index=False)

# ---------------------------------------------------------------- 5. Summary
print("\n=== Summary ===")
print(f"Accounts kept      : {monthly['account_id'].nunique():,}")
print(f"Monthly records    : {len(monthly):,}")
print(f"Period             : {monthly['month'].min()} to {monthly['month'].max()}")
print(f"Avg monthly spend  : {monthly['spend'].mean():,.0f} CZK")
print(f"Median monthly spend: {monthly['spend'].median():,.0f} CZK")
print("\nSpending by category (whole dataset):")
print(category.groupby("category")["amount"].sum().sort_values(ascending=False).map("{:,.0f}".format))
print(f"\nSaved files to {OUT_DIR.resolve()}")
