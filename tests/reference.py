"""
Independent check of the Timing Review maths.

Reads the fictional example store's CSV with pandas, applies the same
business rules, and works out the headline figures with lifelines (a
standard survival-analysis library). The output is saved as
tests/reference.json and tests/engine.test.js compares the JavaScript
engine against it.

Usage:
    node tests/make-sample-csv.js /tmp/example-orders.csv
    python3 tests/reference.py /tmp/example-orders.csv > tests/reference.json
"""
import json
import sys

import numpy as np
import pandas as pd
from lifelines import KaplanMeierFitter

DAY = np.timedelta64(1, "D")
HORIZON = 365
PCT = [0.50, 0.80, 0.95]


def km_curve(durations, events, upto):
    """Cumulative share with the event by each whole day 0..upto, plus 95% range."""
    kmf = KaplanMeierFitter()
    kmf.fit(durations, event_observed=events, timeline=np.arange(0, upto + 1))
    surv = kmf.survival_function_.iloc[:, 0].to_numpy()
    ci = kmf.confidence_interval_.to_numpy()  # lower, upper of survival
    return 1 - surv, 1 - ci[:, 1], 1 - ci[:, 0]


def cond_quantile(F, p, horizon):
    target = p * F[horizon]
    return int(np.argmax(F[: horizon + 1] >= target - 1e-12))


def naive_quantile(gaps, p):
    counts = np.bincount(gaps, minlength=HORIZON + 1)[: HORIZON + 1]
    cum = np.cumsum(counts)
    return int(np.argmax(cum >= p * cum[-1] - 1e-9))


def still_back(F, t, horizon):
    t = np.asarray(t)
    out = np.zeros(len(t))
    ok = t < horizon
    ft = F[np.minimum(t, horizon)]
    out[ok] = np.maximum(0, (F[horizon] - ft[ok]) / (1 - ft[ok]))
    return out


def main(path):
    df = pd.read_csv(path, dtype=str, keep_default_na=False)
    rows_read = len(df)
    head = df.drop_duplicates("Name", keep="first").set_index("Name")
    o = pd.DataFrame(index=head.index)
    o["email"] = head["Email"].str.strip().str.lower()
    o["t"] = pd.to_datetime(head["Created at"], format="%Y-%m-%d %H:%M:%S %z", utc=True)
    o["month"] = head["Created at"].str.slice(0, 7)
    o["total"] = head["Total"].astype(float)
    o["cancelled"] = head["Cancelled at"] != ""
    o["refunded"] = head["Financial Status"].isin(["refunded", "voided", "expired"])
    o["noemail"] = o["email"] == ""
    o["zero"] = o["total"] <= 0
    o["renewal"] = head["Tags"].str.contains("recurring|renewal|rebill", case=False, regex=True) | (
        head["Source"].str.lower() == "subscription_contract"
    )
    o["name"] = o.index

    end = o["t"].max()
    subscribers = set(o.loc[o["renewal"] & ~o["noemail"], "email"])
    is_sub = o["email"].isin(subscribers)

    left = {}
    keep = np.ones(len(o), dtype=bool)
    for label, mask in [("cancelled", o["cancelled"]), ("refunded", o["refunded"]), ("noCustomer", o["noemail"]),
                        ("zero", o["zero"]), ("subscriberOrders", is_sub)]:
        hit = keep & mask.to_numpy()
        left[label] = int(hit.sum())
        keep &= ~mask.to_numpy()
    used = o[keep].sort_values(["t", "name"], kind="mergesort").copy()
    used["seq"] = used.groupby("email").cumcount()
    used["n"] = used.groupby("email")["email"].transform("size")

    g = used.groupby("email", sort=False)
    t1 = g["t"].first()
    n = g.size()
    last = g["t"].last()
    spent = g["total"].sum()
    second = used[used["seq"] == 1].set_index("email")["t"]

    # ---- first order to second order ----
    dur = ((end - t1) / DAY).apply(np.floor).astype(int)
    gap2 = ((second - t1.loc[second.index]) / DAY).apply(np.floor).astype(int)
    dur.loc[gap2.index] = gap2
    evt = n.loc[dur.index] > 1
    F, lo, hi = km_curve(dur.to_numpy(), evt.to_numpy(), HORIZON)
    marks = [cond_quantile(F, p, HORIZON) for p in PCT]
    marks[1] = max(marks[1], marks[0] + 1)
    marks[2] = max(marks[2], marks[1] + 1)
    seen = gap2[gap2 <= HORIZON].to_numpy()

    # ---- later gaps ----
    rep = used[used["n"] > 1].copy()
    rep["next"] = rep.groupby("email")["t"].shift(-1)
    later = rep[rep["seq"] >= 1]
    rdur = np.where(later["next"].notna(), np.floor((later["next"] - later["t"]) / DAY), np.floor((end - later["t"]) / DAY)).astype(int)
    revt = later["next"].notna().to_numpy()
    RF, _, _ = km_curve(rdur, revt, HORIZON)
    rmarks = [cond_quantile(RF, p, HORIZON) for p in PCT]
    rmarks[1] = max(rmarks[1], rmarks[0] + 1)
    rmarks[2] = max(rmarks[2], rmarks[1] + 1)

    # ---- zones today ----
    since = ((end - last) / DAY).apply(np.floor).astype(int)

    def zones(mask, m, curve):
        d = since[mask].to_numpy()
        s = spent[mask].to_numpy()
        z = np.where(d <= m[0], 0, np.where(d <= m[1], 1, np.where(d <= m[2], 2, 3)))
        back = still_back(curve, d, HORIZON)
        return [{"customers": int((z == i).sum()), "revenue": float(s[z == i].sum()), "expectedBack": float(back[z == i].sum())} for i in range(4)]

    one = (n == 1)

    # ---- cohorts ----
    firsts = used[used["seq"] == 0].set_index("email")
    cohort = pd.DataFrame({"month": firsts["month"], "t1": firsts["t"], "gap": gap2.reindex(firsts.index)})
    cohorts = []
    for month, grp in cohort.groupby("month", sort=True):
        watched = (end - grp["t1"].max()) / DAY
        row = {"month": month, "n": int(len(grp)), "rate": []}
        for w in [30, 60, 90, 180, 365]:
            row["rate"].append(float((grp["gap"] <= w).sum() / len(grp)) if watched >= w + 1 else None)
        cohorts.append(row)

    # ---- products: first-order reorder rate within 90 days ----
    lines = df[["Name", "Lineitem name"]].copy()
    lines["product"] = lines["Lineitem name"].str.replace(r" - [^-]{0,40}$", "", regex=True)
    first_names = firsts["name"]
    fl = lines[lines["Name"].isin(set(first_names))].drop_duplicates(["Name", "product"])
    name_to_email = pd.Series(first_names.index, index=first_names.to_numpy())
    fl = fl.assign(email=fl["Name"].map(name_to_email))
    full = ((end - t1) / DAY) >= 91
    back90 = dur.where(evt, np.inf) <= 90
    fl = fl.assign(full=fl["email"].map(full), back=fl["email"].map(back90))
    prod = fl[fl["full"]].groupby("product")["back"].agg(["sum", "size"])
    products = {k: float(v["sum"] / v["size"]) for k, v in prod.iterrows()}
    store_rate = float(back90[full].sum() / full.sum())

    # ---- same-product rebuy for the tea ----
    tea = "Calm Blend Loose Leaf Tea"
    tl = lines[lines["product"] == tea].drop_duplicates(["Name"])
    tl = tl[tl["Name"].isin(set(used["name"]))]
    tl = tl.assign(email=tl["Name"].map(used["email"]), t=tl["Name"].map(used["t"])).sort_values(["email", "t", "Name"], kind="mergesort")
    tl["next"] = tl.groupby("email")["t"].shift(-1)
    tdur = np.where(tl["next"].notna(), np.floor((tl["next"] - tl["t"]) / DAY), np.floor((end - tl["t"]) / DAY)).astype(int)
    tevt = tl["next"].notna().to_numpy()
    TF, _, _ = km_curve(tdur, tevt, HORIZON)

    out = {
        "rowsRead": rows_read, "ordersRead": int(len(o)), "ordersUsed": int(len(used)), "customers": int(len(n)),
        "excluded": left, "subscribers": len(subscribers), "revenue": float(used["total"].sum()),
        "first": {
            "n": int(len(dur)), "events": int(evt.sum()),
            "F": {str(d): float(F[d]) for d in [0, 7, 30, 60, 90, 180, 365]},
            "range365": [float(lo[365]), float(hi[365])],
            "marks": marks, "naive": [naive_quantile(seen, p) for p in PCT],
            "sameDayShare": float((gap2 == 0).sum() / evt.sum()),
        },
        "repeat": {"n": int(len(rdur)), "events": int(revt.sum()), "F": {str(d): float(RF[d]) for d in [30, 90, 365]}, "marks": rmarks},
        "zones": {"oneTime": zones(one, marks, F), "repeat": zones(~one, rmarks, RF)},
        "cohorts": cohorts, "productRate90": products, "storeRate90": store_rate,
        "teaRebuy": {"buyers": int(tl["email"].nunique()), "rebuys": int(tevt.sum()), "within365": float(TF[365]),
                     "p25": cond_quantile(TF, 0.25, HORIZON), "p50": cond_quantile(TF, 0.5, HORIZON), "p75": cond_quantile(TF, 0.75, HORIZON)},
    }
    json.dump(out, sys.stdout, indent=1)


if __name__ == "__main__":
    main(sys.argv[1])
