"""
Step 3: Exploratory Data Analysis (EDA) for Chapter 4.

Input  : data/processed/monthly_spending.csv, data/processed/category_spending.csv
Output : figures/*.png and figures/eda_summary.txt

Run:  python 02_eda.py
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")  # save images without opening windows
import matplotlib.pyplot as plt
import pandas as pd

DATA_DIR = Path("data/processed")
FIG_DIR = Path("figures")
FIG_DIR.mkdir(exist_ok=True)

plt.rcParams.update({"figure.dpi": 150, "font.size": 10, "axes.spines.top": False, "axes.spines.right": False})
BLUE = "#2F6DB5"

monthly = pd.read_csv(DATA_DIR / "monthly_spending.csv")
category = pd.read_csv(DATA_DIR / "category_spending.csv")
monthly["month"] = pd.PeriodIndex(monthly["month"], freq="M")
monthly = monthly.sort_values(["account_id", "month"])

lines = []


def save(fig, name, title):
    fig.tight_layout()
    fig.savefig(FIG_DIR / name)
    plt.close(fig)
    lines.append(f"Saved {name}: {title}")


# ---------------------------------------------------------------- 1. Descriptive statistics
desc = monthly[["spend", "income", "n_spend_tx"]].describe().round(0)
lines.append("=== Descriptive statistics (per account per month) ===")
lines.append(desc.to_string())
lines.append(f"\nMonths with zero spending: {(monthly['spend'] == 0).mean():.1%}")
lines.append(f"Months per account: min {monthly.groupby('account_id').size().min()}, "
             f"max {monthly.groupby('account_id').size().max()}")

# ---------------------------------------------------------------- 2. Average spending over time
trend = monthly.groupby("month").agg(avg_spend=("spend", "mean"), accounts=("account_id", "nunique"))
fig, ax = plt.subplots(figsize=(8, 3.5))
ax.plot(trend.index.to_timestamp(), trend["avg_spend"], color=BLUE, linewidth=1.8)
ax.set_title("Average monthly spending per account")
ax.set_ylabel("Spending (CZK)")
save(fig, "fig1_spending_trend.png", "average spending over time")

# ---------------------------------------------------------------- 3. Distribution of monthly spending
fig, ax = plt.subplots(figsize=(7, 3.5))
cap = monthly["spend"].quantile(0.99)
ax.hist(monthly["spend"].clip(upper=cap), bins=60, color=BLUE)
ax.axvline(monthly["spend"].median(), color="black", linestyle="--", linewidth=1, label="Median")
ax.axvline(monthly["spend"].mean(), color="#C0392B", linestyle="--", linewidth=1, label="Mean")
ax.set_title("Distribution of monthly spending (top 1% capped)")
ax.set_xlabel("Spending (CZK)")
ax.set_ylabel("Number of account-months")
ax.legend(frameon=False)
save(fig, "fig2_spending_distribution.png", "right-skewed distribution")

# ---------------------------------------------------------------- 4. Spending by category
cat_total = category.groupby("category")["amount"].sum().sort_values()
fig, ax = plt.subplots(figsize=(7, 3.8))
ax.barh(cat_total.index, cat_total.values / 1e6, color=BLUE)
ax.set_title("Total spending by category")
ax.set_xlabel("Spending (million CZK)")
for i, v in enumerate(cat_total.values / 1e6):
    ax.text(v, i, f" {v:,.0f}", va="center", fontsize=8)
save(fig, "fig3_category_spending.png", "category breakdown")
share = (cat_total / cat_total.sum() * 100).sort_values(ascending=False).round(1)
lines.append("\n=== Share of spending by category (%) ===")
lines.append(share.to_string())

# ---------------------------------------------------------------- 5. Seasonality (month of year)
monthly["month_of_year"] = monthly["month"].dt.month
season = monthly.groupby("month_of_year")["spend"].mean()
fig, ax = plt.subplots(figsize=(7, 3.5))
ax.bar(season.index, season.values, color=BLUE)
ax.set_xticks(range(1, 13), ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])
ax.set_title("Average spending by month of year")
ax.set_ylabel("Spending (CZK)")
save(fig, "fig4_seasonality.png", "month-of-year pattern")

# ---------------------------------------------------------------- 6. This month vs next month (justifies lag features)
monthly["next_spend"] = monthly.groupby("account_id")["spend"].shift(-1)
pair = monthly.dropna(subset=["next_spend"])
corr_lag1 = pair["spend"].corr(pair["next_spend"])
sample = pair.sample(min(5000, len(pair)), random_state=42)
fig, ax = plt.subplots(figsize=(5, 5))
ax.scatter(sample["spend"], sample["next_spend"], s=4, alpha=0.3, color=BLUE)
lim = pair["spend"].quantile(0.99)
ax.set_xlim(0, lim)
ax.set_ylim(0, lim)
ax.set_title(f"This month vs next month spending (r = {corr_lag1:.2f})")
ax.set_xlabel("Spending this month (CZK)")
ax.set_ylabel("Spending next month (CZK)")
save(fig, "fig5_lag_relationship.png", "lag-1 relationship")

# ---------------------------------------------------------------- 7. Income vs spending
corr_income = monthly["income"].corr(monthly["spend"])
sample = monthly.sample(min(5000, len(monthly)), random_state=42)
fig, ax = plt.subplots(figsize=(5, 5))
ax.scatter(sample["income"], sample["spend"], s=4, alpha=0.3, color=BLUE)
ax.set_xlim(0, monthly["income"].quantile(0.99))
ax.set_ylim(0, monthly["spend"].quantile(0.99))
ax.set_title(f"Monthly income vs spending (r = {corr_income:.2f})")
ax.set_xlabel("Income (CZK)")
ax.set_ylabel("Spending (CZK)")
save(fig, "fig6_income_vs_spending.png", "income relationship")

lines.append("\n=== Correlations ===")
lines.append(f"Spending this month vs next month: r = {corr_lag1:.3f}")
lines.append(f"Income vs spending (same month)  : r = {corr_income:.3f}")
for lag in (2, 3):
    lagged = monthly.groupby("account_id")["spend"].shift(lag)
    lines.append(f"Spending vs spending {lag} months earlier: r = {monthly['spend'].corr(lagged):.3f}")

report = "\n".join(lines)
(FIG_DIR / "eda_summary.txt").write_text(report, encoding="utf-8")
print(report)
print(f"\nAll figures saved to {FIG_DIR.resolve()}")
