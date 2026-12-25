"""
Step 6: Compare classical time-series models (ARIMA, Prophet) with the ML models.

ARIMA and Prophet fit one model per account, which is slow, so we use a random
sample of accounts. For each account and each test month, the model is fitted on
all months BEFORE the target month and forecasts one month ahead (rolling
one-step-ahead forecast). This matches how the ML models were tested.

Input  : data/processed/monthly_spending.csv, results/test_predictions.csv
Output : results/time_series_comparison.csv
         figures/fig10_ts_vs_ml.png

Run:  python 05_time_series_models.py   (about 5-15 minutes)
"""

import logging
import time
import warnings
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from statsmodels.tsa.arima.model import ARIMA

warnings.filterwarnings("ignore")
logging.getLogger("prophet").setLevel(logging.ERROR)
logging.getLogger("cmdstanpy").disabled = True

N_ACCOUNTS = 100  # increase for a bigger comparison (slower)
ARIMA_ORDER = (1, 0, 1)
RESULT_DIR, FIG_DIR = Path("results"), Path("figures")
plt.rcParams.update({"figure.dpi": 150, "font.size": 10, "axes.spines.top": False, "axes.spines.right": False})

try:
    from prophet import Prophet
    HAS_PROPHET = True
except ImportError:
    HAS_PROPHET = False
    print("Prophet is not installed, so only ARIMA will run. Install it with: pip install prophet\n")

monthly = pd.read_csv("data/processed/monthly_spending.csv")
monthly["month"] = pd.PeriodIndex(monthly["month"], freq="M")
ml = pd.read_csv(RESULT_DIR / "test_predictions.csv")
ml["target_month"] = pd.PeriodIndex(ml["target_month"], freq="M")

rng = np.random.default_rng(42)
accounts = rng.choice(ml["account_id"].unique(), size=min(N_ACCOUNTS, ml["account_id"].nunique()), replace=False)
sample = ml[ml["account_id"].isin(accounts)].sort_values(["account_id", "target_month"]).reset_index(drop=True)
print(f"Comparing on {len(sample):,} predictions from {len(accounts)} accounts\n")


def arima_forecast(history):
    try:
        fit = ARIMA(history.values, order=ARIMA_ORDER, trend="c").fit()
        return float(fit.forecast(1)[0])
    except Exception:
        return float(history.tail(3).mean())  # fall back to 3-month average if ARIMA fails


def prophet_forecast(history):
    df = pd.DataFrame({"ds": history.index.to_timestamp(), "y": history.values})
    # Yearly seasonality needs at least 2 years of data, otherwise forecasts blow up.
    # A low changepoint_prior_scale keeps the trend stable on short, noisy series.
    m = Prophet(
        yearly_seasonality=len(history) >= 24,
        weekly_seasonality=False,
        daily_seasonality=False,
        changepoint_prior_scale=0.01,
    )
    m.fit(df)
    future = pd.DataFrame({"ds": [(history.index[-1] + 1).to_timestamp()]})
    return float(m.predict(future)["yhat"].iloc[0])


arima_pred, prophet_pred = [], []
start = time.time()
series_by_acc = {a: g.set_index("month")["spend"] for a, g in monthly[monthly["account_id"].isin(accounts)].groupby("account_id")}
for i, row in sample.iterrows():
    series = series_by_acc[row["account_id"]]
    history = series[series.index < row["target_month"]]
    arima_pred.append(arima_forecast(history))
    if HAS_PROPHET:
        prophet_pred.append(prophet_forecast(history))
    if (i + 1) % 100 == 0:
        print(f"  {i + 1:,}/{len(sample):,} forecasts done ({time.time() - start:.0f}s)")

sample["ARIMA"] = np.clip(arima_pred, 0, None)
if HAS_PROPHET:
    sample["Prophet"] = np.clip(prophet_pred, 0, None)

methods = ["Linear Regression", "Decision Tree", "Random Forest", "Gradient Boosting", "ARIMA"]
if HAS_PROPHET:
    methods.append("Prophet")
y = sample["target_spend"]
rows = []
for mname in methods:
    mse = mean_squared_error(y, sample[mname])
    rows.append({"Model": mname, "MAE": mean_absolute_error(y, sample[mname]), "MSE": mse,
                 "RMSE": np.sqrt(mse), "R2": r2_score(y, sample[mname])})
res = pd.DataFrame(rows).sort_values("MAE")
res.to_csv(RESULT_DIR / "time_series_comparison.csv", index=False)

show = res.copy()
for c in ("MAE", "MSE", "RMSE"):
    show[c] = show[c].map("{:,.0f}".format)
show["R2"] = show["R2"].map("{:.3f}".format)
print(f"\n=== Same {len(sample):,} test predictions, {len(accounts)} accounts ===")
print(show.to_string(index=False))
print(f"\nTotal time: {time.time() - start:.0f}s")

fig, ax = plt.subplots(figsize=(7, 3.5))
order = res.sort_values("MAE", ascending=False)
colors = ["#2F6DB5" if m in ("ARIMA", "Prophet") else "#A6A6A6" for m in order["Model"]]
ax.barh(order["Model"], order["MAE"], color=colors)
for i, v in enumerate(order["MAE"]):
    ax.text(v, i, f" {v:,.0f}", va="center", fontsize=8)
ax.set_title(f"Time-series vs ML models (MAE, {len(accounts)}-account sample)")
ax.set_xlabel("MAE (CZK)")
fig.tight_layout()
fig.savefig(FIG_DIR / "fig10_ts_vs_ml.png")
plt.close(fig)
print(f"Saved results/time_series_comparison.csv and figures/fig10_ts_vs_ml.png")
