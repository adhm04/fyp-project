"""
Step 9: Spender types - K-means clustering of accounts (unsupervised learning).

Question : Which TYPES of spenders are in the data, and does the forecast work equally
           well for every type?

Profile  : one row per account, built ONLY from months before 1998 (the training period),
           for accounts with at least 6 months of history:
             avg_spend        average monthly spending
             spend_cv         spending volatility (std / mean of monthly spending)
             spend_to_income  total spending / total income
             cash_share       share of spending taken as cash or card withdrawals
             bills_share      share of spending on household, insurance and loan payments
             avg_tx           average number of spending transactions per month
Method   : log of the skewed columns, standardise, K-means for k = 2..8.
           k is chosen by the silhouette score among k >= 3 (at least 3 groups, so the
           segments say more than "high vs low"); the elbow curve is shown as a check.
Link     : for each group, the 1998 regression error (Random Forest MAE, Step 5) and the
           1998 overspend rate and classifier F1 (Step 8).

Input  : data/processed/monthly_spending.csv, data/processed/category_spending.csv,
         results/test_predictions.csv, results/classification_predictions.csv
Output : results/account_clusters.csv
         results/cluster_profiles.csv
         results/clustering_report.txt
         models/clustering.joblib
         figures/fig17_cluster_selection.png
         figures/fig18_cluster_map.png
         figures/fig19_cluster_profiles.png
         figures/fig20_cluster_performance.png

This script only writes NEW files: the models and the app are not changed.

Run:  python 08_clustering.py   (under a minute)
"""

from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.metrics import davies_bouldin_score, f1_score, silhouette_score
from sklearn.preprocessing import StandardScaler

DATA_DIR = Path("data/processed")
RESULT_DIR = Path("results")
MODEL_DIR = Path("models")
FIG_DIR = Path("figures")
for d in (RESULT_DIR, MODEL_DIR, FIG_DIR):
    d.mkdir(exist_ok=True)

plt.rcParams.update({"figure.dpi": 150, "font.size": 10, "axes.spines.top": False, "axes.spines.right": False})
BLUE, GREY = "#2F6DB5", "#A6A6A6"
PALETTE = ["#2F6DB5", "#E08A2E", "#3A9E6F", "#C0392B", "#8E5BB5", "#7F8C8D", "#D4A017", "#1ABC9C"]

CUTOFF = "1998-01"  # profiles use the training period only
MIN_MONTHS = 6
K_RANGE = range(2, 9)
PROFILE = ["avg_spend", "spend_cv", "spend_to_income", "cash_share", "bills_share", "avg_tx"]
LOG_COLS = ["avg_spend", "avg_tx"]  # right-skewed, so clustered on a log scale

# ---------------------------------------------------------------- Account profiles
monthly = pd.read_csv(DATA_DIR / "monthly_spending.csv")
category = pd.read_csv(DATA_DIR / "category_spending.csv")
pre = monthly[monthly["month"] < CUTOFF]
pre = pre[pre.groupby("account_id")["month"].transform("size") >= MIN_MONTHS]

g = pre.groupby("account_id")
prof = pd.DataFrame({
    "months": g.size(),
    "avg_spend": g["spend"].mean(),
    "spend_cv": g["spend"].std() / g["spend"].mean().replace(0, np.nan),
    "spend_to_income": g["spend"].sum() / g["income"].sum().replace(0, np.nan),
    "avg_tx": g["n_spend_tx"].mean(),
})
cat = category[(category["month"] < CUTOFF) & category["account_id"].isin(prof.index)]
cat = cat.pivot_table(index="account_id", columns="category", values="amount", aggfunc="sum", fill_value=0)
total = cat.sum(axis=1).replace(0, np.nan)
prof["cash_share"] = cat.reindex(columns=["Cash Withdrawal", "Card Withdrawal"], fill_value=0).sum(axis=1) / total
prof["bills_share"] = cat.reindex(columns=["Household", "Insurance", "Loan Payment"], fill_value=0).sum(axis=1) / total

before = len(prof)
prof = prof.replace([np.inf, -np.inf], np.nan).dropna()
prof["spend_to_income"] = prof["spend_to_income"].clip(upper=3)  # a few accounts spend far more than they receive
print(f"Accounts profiled: {len(prof):,} (dropped {before - len(prof)} with no spending or no income)")

X = prof[PROFILE].copy()
for c in LOG_COLS:
    X[c] = np.log1p(X[c])
scaler = StandardScaler().fit(X)
Z = scaler.transform(X)

# ---------------------------------------------------------------- Choose k
rows = []
for k in K_RANGE:
    km = KMeans(n_clusters=k, n_init=10, random_state=42).fit(Z)
    rows.append({"k": k, "inertia": km.inertia_, "silhouette": silhouette_score(Z, km.labels_),
                 "davies_bouldin": davies_bouldin_score(Z, km.labels_)})
selection = pd.DataFrame(rows)
best_k = int(selection[selection["k"] >= 3].sort_values("silhouette", ascending=False).iloc[0]["k"])
kmeans = KMeans(n_clusters=best_k, n_init=10, random_state=42).fit(Z)

# Number clusters 1..k from lowest to highest average spending, so the numbering is stable and readable
order = pd.Series(prof["avg_spend"].values).groupby(kmeans.labels_).mean().sort_values().index
relabel = {old: new for new, old in enumerate(order, start=1)}
prof["cluster"] = [relabel[c] for c in kmeans.labels_]

# ---------------------------------------------------------------- Describe each cluster
centres = prof.groupby("cluster")[PROFILE].median()
overall = prof[PROFILE].median()


def describe(row) -> str:
    """Short plain-language name from how the cluster's medians compare with all accounts."""
    if row["avg_spend"] > 1.5 * overall["avg_spend"]:
        level = "High spenders"
    elif row["avg_spend"] < 0.67 * overall["avg_spend"]:
        level = "Low spenders"
    else:
        level = "Average spenders"
    traits = ["volatile" if row["spend_cv"] > 1.25 * overall["spend_cv"] else "steady"]
    if row["cash_share"] > overall["cash_share"] + 0.15:
        traits.append("cash-heavy")
    if row["bills_share"] > overall["bills_share"] + 0.15:
        traits.append("bill-heavy")
    if row["spend_to_income"] > 1.0:
        traits.append("spend more than income")
    return f"{level}, {', '.join(traits)}"


names = {c: f"C{c}: {describe(r)}" for c, r in centres.iterrows()}
prof["cluster_name"] = prof["cluster"].map(names)

# ---------------------------------------------------------------- Link to 1998 results
reg = pd.read_csv(RESULT_DIR / "test_predictions.csv")
reg["abs_error"] = (reg["target_spend"] - reg["Random Forest"]).abs()
cls = pd.read_csv(RESULT_DIR / "classification_predictions.csv")
reg = reg.merge(prof[["cluster"]], left_on="account_id", right_index=True)
cls = cls.merge(prof[["cluster"]], left_on="account_id", right_index=True)

summary = prof.groupby("cluster").agg(accounts=("avg_spend", "size")).join(centres.round(3))
summary.insert(0, "name", summary.index.map(names))
summary["share_of_accounts"] = (summary["accounts"] / summary["accounts"].sum()).round(3)
summary["test_months_1998"] = reg.groupby("cluster").size()
summary["avg_spend_1998"] = reg.groupby("cluster")["target_spend"].mean().round(0)
summary["rf_mae_1998"] = reg.groupby("cluster")["abs_error"].mean().round(0)
summary["rf_mae_pct_of_spend"] = (summary["rf_mae_1998"] / summary["avg_spend_1998"]).round(3)
summary["overspend_rate_1998"] = cls.groupby("cluster")["overspend"].mean().round(3)
summary["classifier_f1_1998"] = cls.groupby("cluster")[["overspend", "predicted"]].apply(
    lambda t: f1_score(t["overspend"], t["predicted"])).round(3)

prof.reset_index().to_csv(RESULT_DIR / "account_clusters.csv", index=False)
summary.to_csv(RESULT_DIR / "cluster_profiles.csv")
joblib.dump({"kmeans": kmeans, "scaler": scaler, "profile": PROFILE, "log_cols": LOG_COLS,
             "relabel": relabel, "names": names}, MODEL_DIR / "clustering.joblib")

pd.set_option("display.width", 200)
pd.set_option("display.max_columns", 30)
report = [
    "=== Spender types: K-means clustering of accounts ===",
    f"Profiles from months before {CUTOFF}, accounts with >= {MIN_MONTHS} months: {len(prof):,} accounts",
    f"Profile columns: {', '.join(PROFILE)} (log scale: {', '.join(LOG_COLS)}; all standardised)",
    "",
    "Choosing k (higher silhouette = better separated; lower Davies-Bouldin = better):",
    selection.round(3).to_string(index=False),
    f"\nChosen k = {best_k} (best silhouette among k >= 3)",
    "",
    "Cluster profiles (medians of the profile columns, then 1998 results):",
    summary.T.to_string(),
]
(RESULT_DIR / "clustering_report.txt").write_text("\n".join(report), encoding="utf-8")
print("\n".join(report))

# ---------------------------------------------------------------- Figures
fig, (a1, a2) = plt.subplots(1, 2, figsize=(9, 3.6))
a1.plot(selection["k"], selection["inertia"], marker="o", color=BLUE)
a1.set_title("Elbow: within-cluster sum of squares")
a1.set_xlabel("k (number of clusters)")
a2.plot(selection["k"], selection["silhouette"], marker="o", color=BLUE)
a2.axvline(best_k, color="black", linestyle="--", linewidth=1, label=f"chosen k = {best_k}")
a2.set_title("Silhouette score (higher is better)")
a2.set_xlabel("k (number of clusters)")
a2.legend(frameon=False)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig17_cluster_selection.png")
plt.close(fig)

pca = PCA(n_components=2, random_state=42).fit(Z)
P = pca.transform(Z)
fig, ax = plt.subplots(figsize=(7, 5.2))
for c in sorted(names):
    m = prof["cluster"].to_numpy() == c
    ax.scatter(P[m, 0], P[m, 1], s=6, alpha=0.5, color=PALETTE[c - 1], label=f"{names[c]} ({m.sum():,})")
ax.set_title("Spender types (accounts projected onto 2 principal components)")
ax.set_xlabel(f"PC1 ({pca.explained_variance_ratio_[0]:.0%} of variance)")
ax.set_ylabel(f"PC2 ({pca.explained_variance_ratio_[1]:.0%} of variance)")
ax.legend(frameon=False, fontsize=7, markerscale=2.5, loc="best")
fig.tight_layout()
fig.savefig(FIG_DIR / "fig18_cluster_map.png")
plt.close(fig)

# Standardised cluster means: how far each cluster sits above/below the average account
zmeans = pd.DataFrame(Z, columns=PROFILE).groupby(prof["cluster"].to_numpy()).mean()
fig, ax = plt.subplots(figsize=(8, 0.6 * best_k + 2))
im = ax.imshow(zmeans.values, cmap="RdBu_r", vmin=-2, vmax=2, aspect="auto")
ax.set_xticks(range(len(PROFILE)), PROFILE, rotation=20, ha="right")
ax.set_yticks(range(best_k), [names[c] for c in zmeans.index], fontsize=8)
for i in range(zmeans.shape[0]):
    for j in range(zmeans.shape[1]):
        ax.text(j, i, f"{zmeans.iat[i, j]:+.1f}", ha="center", va="center", fontsize=8)
ax.set_title("Cluster profiles (standard deviations from the average account)")
fig.colorbar(im, ax=ax, shrink=0.8)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig19_cluster_profiles.png")
plt.close(fig)

fig, (a1, a2) = plt.subplots(1, 2, figsize=(10, 0.55 * best_k + 2.2), sharey=True)
labels = [names[c] for c in summary.index]
colors = [PALETTE[c - 1] for c in summary.index]
a1.barh(labels, summary["rf_mae_pct_of_spend"], color=colors)
for i, v in enumerate(summary["rf_mae_pct_of_spend"]):
    a1.text(v, i, f" {v:.0%}", va="center", fontsize=8)
a1.set_title("1998 regression error (MAE as % of spending)")
a1.invert_yaxis()
a2.barh(labels, summary["classifier_f1_1998"], color=colors)
for i, v in enumerate(summary["classifier_f1_1998"]):
    a2.text(v, i, f" {v:.2f}", va="center", fontsize=8)
a2.set_title("1998 overspend classifier F1")
a2.set_xlim(0, 1)
fig.tight_layout()
fig.savefig(FIG_DIR / "fig20_cluster_performance.png")
plt.close(fig)

print(f"\nSaved results to {RESULT_DIR.resolve()} and figures to {FIG_DIR.resolve()}")
