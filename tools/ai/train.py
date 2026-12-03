"""Train the Doomclock sleep/wake classifier and export it for the ESP32.

    pip install -r tools/ai/requirements.txt
    python3 tools/ai/train.py docs/ML/data/raw/*.csv [--labels watch_labels.csv] [--no-session]

Input: night files from the logger (or the gateway's records exported from NETPIE), CSV or JSON.
Every file is one night / session.

Labels, per night (docs/ML/data/nights.csv says which scheme; a night that is not listed is "reference"):
  reference  real button press > --labels file (Apple Watch) > start of the recording until the watch first says
             asleep, and the watch's last asleep until the hold (UP) = AWAKE_IN_BED, see onset_labels() and
             morning_labels() > dropped. The ASLEEP the logger sets by itself (BED, 30 min
             rule of older firmware, missed probe) is not a press and never counts; see button_labels().
  session    nights recorded before there was any reference: assumed from the time in the file, see session_labels().
Nights with a reference are the test set; session nights only add training data (drop them with --no-session).
Until a reference night exists the session nights are tested on each other, and the output says so.

Model: logistic regression on the 6 features of features.py (mirrors the firmware, see test_parity.py),
P(awake) > threshold -> AWAKE_IN_BED, else ASLEEP. UP is not a model class (ToF rule in ai.cpp).
Evaluation is leave-one-night-out; the threshold is picked on the training nights only (nested).
"""
import argparse, json, math, os, sys
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from features import FeatureState, FEATURE_NAMES  # noqa: E402

CLASSES = ["ASLEEP", "AWAKE_IN_BED", "UP"]
TZ = timezone(timedelta(hours=7))                 # Asia/Bangkok
BOUNDARY_EXCLUDE_S = 60                           # drop windows this close to a label change
PROBE_EXCLUDE_S = 270                             # awake can be confirmed only up to the last answered probe (240 + 30 s)
PROBE_INTERVAL_S = 240                            # config.h of the logger
ASLEEP_RECALL = 0.95                              # operating point: catch people who fall asleep again
COLD_STARTS, COLD_WINDOWS = 12, 42                # per training night, see cold_starts()
LR_C = 0.1
TIME_COLS = ["timestamp", "time", "ts", "datetime", "date", "Time", "Timestamp", "Date"]


# ---------------------------------------------------------------- loading
def _to_epoch(series):
    s = series.dropna()
    if s.empty:
        return pd.Series(dtype=float)
    if pd.api.types.is_numeric_dtype(series):
        v = series.astype(float)
        return np.where(v > 1e12, v / 1000.0, v)                 # ms or s
    dt = pd.to_datetime(series, errors="coerce", utc=False)
    if getattr(dt.dt, "tz", None) is None:
        dt = dt.dt.tz_localize(TZ)
    return dt.dt.tz_convert("UTC").astype("int64") / 1e9


def load_file(path):
    if path.lower().endswith(".json"):
        with open(path) as f:
            raw = json.load(f)
        if isinstance(raw, dict):
            for key in ("data", "records", "items", "series"):
                if key in raw:
                    raw = raw[key]
                    break
        if isinstance(raw, list) and raw and isinstance(raw[0], dict) and "values" in raw[0]:
            rows = []                                            # [{"name":..., "values":[[ts, v], ...]}]
            for s in raw:
                for ts, v in s["values"]:
                    rows.append({"t": ts, "name": s.get("name") or s.get("attr"), "value": v})
            df = pd.DataFrame(rows)
        else:
            df = pd.json_normalize(raw)
            df.columns = [c.split(".")[-1] for c in df.columns]
    else:
        df = pd.read_csv(path)

    tcol = next((c for c in df.columns if c in TIME_COLS or c == "t"), None)
    if tcol is None:
        raise SystemExit(f"{path}: no time column (looked for {TIME_COLS})")
    namecol = next((c for c in df.columns if c.lower() in ("name", "datatag", "attr", "key", "field")), None)
    if namecol and "value" in [c.lower() for c in df.columns]:  # long format -> wide
        vcol = [c for c in df.columns if c.lower() == "value"][0]
        df = df.pivot_table(index=tcol, columns=namecol, values=vcol, aggfunc="last").reset_index()
    df["t"] = _to_epoch(df[tcol])
    return df


def load_all(paths):
    frames = []
    for p in paths:
        f = load_file(p)
        f["src"] = os.path.basename(p)                          # which file / session each window came from
        frames.append(f)
    df = pd.concat(frames, ignore_index=True, sort=False)
    df = df.dropna(subset=["t"]).sort_values("t").drop_duplicates(subset=["t"], keep="last")
    need = ["bed_jerk_max_mg", "bed_tilt_x", "bed_tilt_y"]
    missing = [c for c in need if c not in df.columns]
    if missing:
        raise SystemExit(f"export is missing fields {missing}; check the NETPIE schema / export columns")
    df = df.dropna(subset=need).reset_index(drop=True)
    for c in need:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    return df


# ---------------------------------------------------------------- features + labels
def features_of(rows):
    """rows: array of (t, jerk_max, tilt_x, tilt_y) of one continuous recording."""
    st = FeatureState()
    return np.array([st.step(*map(float, r)) for r in rows], dtype=np.float64)


def raw_rows(df):
    return df[["t", "bed_jerk_max_mg", "bed_tilt_x", "bed_tilt_y"]].values.astype(float)


def clean_imu_glitches(d):
    """Windows holding a corrupted IMU read (an all-zero I2C read, night of 2 Dec 2026): a fake ~0.5-2.5 g step in
    and back, with the gyro at its bias (zero read) or at full scale, and only the 2-8 "moving" samples the step
    itself makes. Real movement this hard always turns the gyro and moves many samples. The true jerk_max of such a
    window is unknown: it becomes the night's quiet level, or its typical movement level if the window moved too.
    Returns (cleaned copy, number of windows). The driver drops these reads since then (src/node/mpu6050.cpp)."""
    need = ["bed_jerk_max_mg", "bed_acc_dev_max_mg", "bed_gyro_max_cdps", "bed_move_count"]
    if any(c not in d.columns for c in need):
        return d, 0
    num = {c: pd.to_numeric(d[c], errors="coerce") for c in need}
    g = num["bed_gyro_max_cdps"]
    bad = ((num["bed_jerk_max_mg"] >= 400) & (num["bed_acc_dev_max_mg"] >= 400) & (num["bed_move_count"] <= 10) &
           ((g < 1000) | (g >= 24000))).values
    if not bad.any():
        return d, 0
    d = d.copy()
    d["bed_jerk_max_mg"] = num["bed_jerk_max_mg"].astype(float)
    j, mc = num["bed_jerk_max_mg"].values, num["bed_move_count"].values
    quiet = np.nanmedian(j[~bad]) if (~bad).any() else 6.0
    moving = j[~bad & (mc > 3)]
    d.loc[bad, "bed_jerk_max_mg"] = np.where(mc[bad] > 3, np.nanmedian(moving) if len(moving) else quiet, quiet)
    return d, int(bad.sum())


def session_labels(t, a, tail_awake_min):
    """min 0..skip was removed already; ..awake = AWAKE; ..drop unknown; then ASLEEP until tail_drop before
    the end; unknown until tail_awake before the end; the rest AWAKE (0 = the end is not known to be awake)."""
    m, e = (t - t[0]) / 60.0 + a.skip_min, (t[-1] - t) / 60.0
    y = np.full(len(t), -1)
    y[m < a.awake_min] = 1
    y[(m >= a.drop_min) & (e >= a.tail_drop_min)] = 0
    y[e < tail_awake_min] = 1
    return y


def button_labels(df):
    """Only what a press of the button proves (src/logger/labels.cpp), -1 elsewhere. From the rows alone:
    * UP is always a hold, and lasts until the press that brings the label back to AWAKE_IN_BED.
    * ASLEEP is never a press (BED / ASLEEP_ASSUMED / PROBE_MISS): always -1.
    * A change to AWAKE_IN_BED during the night is always a press and starts probes every 4 min. The run is
      confirmed to its end if a hold (UP) ended it, otherwise up to PROBE_EXCLUDE_S before its end (missed
      probe, file end or reboot: the last probe is unanswered).
    * BED (the first run; AWAKE_IN_BED with firmware before Dec 2026, ASLEEP since) proves nothing. A probe in it means AWAKE was
      pressed at least PROBE_INTERVAL_S earlier; it is confirmed from there.
    * After a reboot the label is restored, not pressed: and probes restart on their own: confirmed only from
      the first probe on, same end rule."""
    y = np.full(len(df), -1)
    if "label" not in df.columns or not len(df):
        return y
    lab = df["label"].astype(str).str.upper().map({c: i for i, c in enumerate(CLASSES)}).fillna(-1).astype(int).values
    t = df["t"].values.astype(float)
    num = lambda c: pd.to_numeric(df[c], errors="coerce").fillna(0).values if c in df.columns else np.zeros(len(df))
    probe, boot = num("probe") > 0, num("boot_id")
    y[lab == 2] = 2
    start = np.where(np.r_[True, (lab[1:] != lab[:-1]) | (boot[1:] != boot[:-1])])[0]
    end = np.r_[start[1:], len(df)]
    for i, j in zip(start, end):
        if lab[i] != 1:
            continue
        if i > 0 and lab[i - 1] in (0, 2) and boot[i - 1] == boot[i]:
            t0 = t[i]                                             # pressed
        elif probe[i:j].any():
            t0 = t[i + np.argmax(probe[i:j])]                     # reboot: probes restart without a press
            if i == 0:
                t0 -= PROBE_INTERVAL_S                            # BED: the probe proves an AWAKE press
        else:
            continue
        held = j < len(df) and lab[j] == 2 and boot[j] == boot[j - 1]
        t1 = t[j - 1] + 1 if held else t[j - 1] - PROBE_EXCLUDE_S
        k = np.arange(i, j)
        y[k[(t[k] >= t0) & (t[k] < t1)]] = 1
    return y


def labels_from_intervals(df, path):
    y = np.full(len(df), -1)
    if not path:
        return y
    iv = pd.read_csv(path)
    for r in iv.itertuples(index=False):
        s = pd.Timestamp(r.start).tz_localize(TZ).timestamp()
        e = pd.Timestamp(r.end).tz_localize(TZ).timestamp()
        c = CLASSES.index(str(r.label).strip().upper())
        y[(df["t"].values >= s) & (df["t"].values < e)] = c
    return y


def onset_labels(df, watch, max_min):
    """Lights out (first row) until the watch first says asleep = AWAKE_IN_BED. Returns (labels, minutes, used).
    Not used when the watch was already asleep at the first row, never says asleep, or says it only after max_min:
    then it was probably put on late, and the gap may be real sleep."""
    y = np.full(len(df), -1)
    t, hit = df["t"].values.astype(float), np.where(watch == 0)[0]
    if len(hit) == 0:
        return y, float("nan"), False
    onset = (t[hit[0]] - t[0]) / 60
    used = 0 < onset <= max_min
    if used:
        y[:hit[0]] = 1
    return y, onset, used


def morning_labels(df, watch, button, max_min):
    """The watch's last asleep until the hold (UP) that follows it = AWAKE_IN_BED: awake, still in bed. The watch
    writes nothing after the final wake, so without this the morning, where the clock has to work, has no awake
    labels. Not used when there is no hold after the last sleep, or the gap is longer than max_min (the watch may
    have been taken off). Returns (labels, minutes)."""
    y = np.full(len(df), -1)
    t, hit = df["t"].values.astype(float), np.where(watch == 0)[0]
    if len(hit) == 0:
        return y, float("nan")
    last = hit[-1]
    up = np.where((button == 2) & (np.arange(len(df)) > last))[0]
    if len(up) == 0:
        return y, float("nan")
    gap = (t[up[0]] - t[last]) / 60
    if 0 < gap <= max_min:
        y[last + 1:up[0]] = 1
    return y, gap


def drop_boundaries(t, y):
    y = y.copy()
    change = np.where((y[1:] != y[:-1]) & (y[1:] >= 0) & (y[:-1] >= 0))[0]
    for i in change:
        y[np.abs(t - t[i + 1]) < BOUNDARY_EXCLUDE_S] = -1
    return y


# ---------------------------------------------------------------- model
def make_model(kind):
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    if kind == "lr":
        return make_pipeline(StandardScaler(), LogisticRegression(class_weight="balanced", C=LR_C, max_iter=1000))
    return RandomForestClassifier(15, max_depth=4, min_samples_leaf=40, class_weight="balanced", random_state=0)


def cold_starts(rows, y, rng):
    """Restart the history at random points of real sleep. Otherwise "short history" only ever happens at the
    start of a file, where the label is AWAKE, and the model could learn the position instead of movement."""
    idx = np.where(y == 0)[0]
    if len(idx) == 0:
        return np.zeros((0, len(FEATURE_NAMES)))
    # whole segment inside real sleep (a reference night has gaps and awakenings in between)
    ok = np.r_[0, np.cumsum(y == 0)]
    idx = idx[idx + COLD_WINDOWS <= idx[-1]]
    idx = idx[ok[idx + COLD_WINDOWS] - ok[idx] == COLD_WINDOWS]
    if len(idx) == 0:
        return np.zeros((0, len(FEATURE_NAMES)))
    return np.vstack([features_of(rows[s:s + COLD_WINDOWS])
                      for s in rng.choice(idx, min(COLD_STARTS, len(idx)), replace=False)])


def fit_on(nights, ids, kind="lr", cols=None):
    cols = list(range(len(FEATURE_NAMES))) if cols is None else cols
    X = np.vstack([nights[i]["X"][nights[i]["y"] >= 0] for i in ids] + [nights[i]["cold"] for i in ids])[:, cols]
    y = np.concatenate([nights[i]["y"][nights[i]["y"] >= 0] for i in ids] +
                       [np.zeros(len(nights[i]["cold"])) for i in ids])
    return make_model(kind).fit(X, y)


def p_awake(model, X, cols=None):
    return model.predict_proba(X if cols is None else X[:, cols])[:, 1]


def pick_threshold(nights, ids, kind="lr", cols=None, recall=ASLEEP_RECALL):
    """Lowest threshold that keeps `recall` of the sleep windows, on held-out predictions within `ids`.
    Held out are the reference nights in `ids` if there are two or more, else all of them."""
    ref = [i for i in ids if nights[i]["scheme"] == "reference" and (nights[i]["y"] == 0).any()]
    s = []
    for v in ref if len(ref) >= 2 else ids:
        rest = [i for i in ids if i != v]
        if trainable(nights, rest):
            s.append(p_awake(fit_on(nights, rest, kind, cols), nights[v]["X"][nights[v]["y"] == 0], cols))
    s = np.concatenate(s) if s else np.zeros(0)
    if len(s) == 0:
        raise SystemExit("not enough labelled nights to pick a threshold")
    return float(np.quantile(s, recall))


def trainable(nights, ids):
    """The nights together have both classes."""
    return all(any((nights[i]["y"] == c).any() for i in ids) for c in (0, 1))


def smooth3(pred):
    out = pred.copy()
    for i in range(2, len(pred)):
        if pred[i - 1] == pred[i - 2] and pred[i - 1] != pred[i]:
            out[i] = pred[i - 1]
    return out


def score(pred, y, t):
    mid = t.mean()
    rec = lambda sel, c: float((pred[sel] == c).mean()) if sel.any() else float("nan")
    r = {"asleep_recall": rec(y == 0, 0), "awake_recall": rec(y == 1, 1),
         "awake_recall_start": rec((y == 1) & (t < mid), 1), "awake_recall_morning": rec((y == 1) & (t > mid), 1)}
    r["balanced_acc"] = (r["asleep_recall"] + r["awake_recall"]) / 2
    return r


def test_ids(nights):
    """Nights with a reference; as long as there are none, every night (then the labels are assumptions)."""
    ref = [i for i, n in enumerate(nights) if n["scheme"] == "reference" and (n["y"] >= 0).any()]
    return ref or list(range(len(nights)))


def evaluate(nights, kind="lr", cols=None):
    """Leave-one-night-out over test_ids(nights). Scores at the recall-first threshold and at 0.5."""
    from sklearn.metrics import roc_auc_score
    out = []
    for te in test_ids(nights):
        tr = [i for i in range(len(nights)) if i != te]
        thr = pick_threshold(nights, tr, kind, cols)
        n = nights[te]
        model = fit_on(nights, tr, kind, cols)
        p = p_awake(model, n["X"], cols)
        k = n["y"] >= 0
        both = len(set(n["y"][k])) == 2
        row = {"night": n["name"], "auc": float(roc_auc_score(n["y"][k], p[k])) if both else float("nan"),
               "threshold": thr}
        row.update(score(smooth3((p > thr).astype(int)), n["y"], n["t"]))
        row["at_0.5"] = score(smooth3((p > 0.5).astype(int)), n["y"], n["t"])
        row.update(_i=te)
        out.append((row, model))
    return [r for r, _ in out], [m for _, m in out]


def latency_min(nights, models, rows_eval, per_night=15, horizon=180):
    """Splice the awake end of a night onto real sleep of the same night (unseen by the model) and time how long
    it takes to collect 2 min of ASLEEP, i.e. until app.cpp would ring again (BACK_TO_BED_S)."""
    rng, L = np.random.default_rng(1), []
    for m, r in zip(models, rows_eval):
        n = nights[r["_i"]]
        tail = n["rows"][n["y"] == 1]
        tail = tail[tail[:, 0] > n["t"].mean()][-60:]            # at most the last 10 min awake
        idx = np.where(n["y"] == 0)[0]
        idx = idx[idx + horizon < len(n["y"])]
        ok = np.r_[0, np.cumsum(n["y"] == 1)]
        idx = idx[ok[idx + horizon] == ok[idx]] if len(idx) else idx   # no known awakening in the spliced sleep
        if len(tail) < 12 or len(idx) < per_night:
            continue
        for s in rng.choice(idx, per_night, replace=False):
            z = np.vstack([tail, n["rows"][s:s + horizon]])
            z[:, 0] = 1e9 + 10.0 * np.arange(len(z))
            pred = smooth3((p_awake(m, features_of(z)) > r["threshold"]).astype(int))[len(tail):]
            hit = np.where(np.cumsum(pred == 0) >= 12)[0]
            L.append((hit[0] + 1) / 6 if len(hit) else np.inf)
    if not L:
        return None
    L = np.array(L)
    return {"median": float(np.median(L)), "p90": float(np.sort(L)[int(0.9 * len(L))]),
            "over_10_min": float((L > 10).mean()), "n": len(L)}


# ---------------------------------------------------------------- export
def export_header(model, thr, path, info):
    sc, lr = model.named_steps["standardscaler"], model.named_steps["logisticregression"]
    w = lr.coef_[0] / sc.scale_                              # fold the standardisation into the weights
    b = float(lr.intercept_[0] - (w * sc.mean_).sum())
    f9 = lambda x: f"{x:.9g}f" if ("." in f"{x:.9g}" or "e" in f"{x:.9g}") else f"{x:.9g}.0f"
    with open(path, "w") as f:
        f.write("/* ai_model.h — GENERATED by tools/ai/train.py. Do not edit by hand.\n")
        f.write(f" * {info}\n * features: {', '.join(FEATURE_NAMES)}\n */\n")
        f.write("#pragma once\n#include <math.h>\n\n#define AI_MODEL_TRAINED 1\n")
        f.write(f"#define AI_MODEL_N {len(w)}\n")
        f.write(f"#define AI_AWAKE_THRESHOLD {f9(thr)}   /* P(awake) above this -> AWAKE_IN_BED */\n")
        f.write(f"static const float AI_W[AI_MODEL_N] = {{{', '.join(f9(x) for x in w)}}};\n")
        f.write(f"static const float AI_B = {f9(b)};\n")
        f.write("static inline float aiPAwake(const float* f) {\n  float z = AI_B;\n"
                "  for (int i = 0; i < AI_MODEL_N; i++) z += AI_W[i] * f[i];\n"
                "  return 1.0f / (1.0f + expf(-z));\n}\n")
        f.write(f'static const char AI_MODEL_INFO[] = "{info}";\n')


# ---------------------------------------------------------------- main
def load_manifest(path):
    if not path or not os.path.exists(path):
        return {}
    m = pd.read_csv(path)
    bad = set(m["scheme"]) - {"session", "reference"}
    if bad:
        raise SystemExit(f"{path}: unknown scheme {bad}")
    return {r["file"]: r for r in m.to_dict("records")}


def load_nights(a):
    df = load_all(a.data)
    manifest = load_manifest(a.nights)
    rng = np.random.default_rng(0)
    nights = []
    for src in sorted(df["src"].unique()):
        info = manifest.get(src, {})
        scheme = info.get("scheme", "reference")
        if scheme == "session" and a.no_session:
            continue
        d, glitches = clean_imu_glitches(df[df["src"] == src].reset_index(drop=True))
        button = button_labels(d)                             # these need the whole file, so before the trim
        watch = labels_from_intervals(d, a.labels)
        onset, onset_min, onset_used = onset_labels(d, watch, a.onset_max_min)
        morning, morning_min = morning_labels(d, watch, button, a.onset_max_min)
        onset = np.where(onset >= 0, onset, morning)              # both are "awake around the watch's sleep"
        keep = (d["t"] >= d["t"].iloc[0] + a.skip_min * 60).values                  # getting into bed
        d, button, watch, onset = d[keep].reset_index(drop=True), button[keep], watch[keep], onset[keep]
        if d.empty:
            print(f"{src}: shorter than {a.skip_min} min, skipped")
            continue
        t = d["t"].values.astype(float)
        if scheme == "session":
            y = session_labels(t, a, float(info.get("tail_awake_min", 0)))
        else:
            y = np.where(button >= 0, button, np.where(watch >= 0, watch, onset))
        y = drop_boundaries(t, y)
        y[y == 2] = -1                                        # UP is decided by the ToF, not by the model
        rows = raw_rows(d)
        nights.append({"name": src, "scheme": scheme, "t": t, "y": y, "rows": rows, "X": features_of(rows),
                       "button": button, "watch": watch, "onset": onset, "onset_min": onset_min, "onset_used": onset_used, "morning_min": morning_min,
                       "glitches": glitches,
                       "cold": cold_starts(rows, y, rng)})
    return nights


def label_report(nights):
    """Minutes per night: final labels, where they came from, and how often watch and button disagree."""
    out = []
    for n in nights:
        b, w, mins = n["button"], n["watch"], lambda sel: round(float(sel.sum()) / 6, 1)
        both = (b == 1) & (w >= 0)
        out.append({"night": n["name"], "scheme": n["scheme"], "asleep_min": mins(n["y"] == 0),
                    "awake_min": mins(n["y"] == 1), "unused_min": mins(n["y"] < 0),
                    "button_awake_min": mins(b == 1), "button_up_min": mins(b == 2),
                    "imu_glitch_windows": n["glitches"], "watch_onset_min": round(n["onset_min"], 1),
                    "watch_wake_to_up_min": round(n["morning_min"], 1),
                    "onset_awake_min": mins((n["onset"] == 1) & (b < 0) & (w < 0)) if n["scheme"] == "reference" else 0.0,
                    "watch_min": mins(w >= 0), "watch_asleep_but_button_awake_min": mins(both & (w == 0))})
    return pd.DataFrame(out)


def arg_parser():
    ap = argparse.ArgumentParser()
    ap.add_argument("data", nargs="+")
    ap.add_argument("--labels", help="CSV start,end,label (apple_sleep.py output, or a paper log)")
    ap.add_argument("--nights", default=os.path.join(HERE, "..", "..", "docs", "ML", "data", "nights.csv"),
                    help="manifest file,scheme,tail_awake_min; nights not listed use the reference scheme")
    ap.add_argument("--no-session", action="store_true", help="leave the nights without a reference out completely")
    ap.add_argument("--skip-min", type=float, default=3, help="drop the first N min (and keep them out of the history)")
    ap.add_argument("--onset-max-min", type=float, default=90,
                    help="lights out -> first watch sleep, and last watch sleep -> hold (UP), count as awake only if at "
                         "most this long")
    ap.add_argument("--awake-min", type=float, default=10, help="session nights only, like the next two")
    ap.add_argument("--drop-min", type=float, default=40)
    ap.add_argument("--tail-drop-min", type=float, default=20)
    ap.add_argument("--unevaluated", action="store_true",
                    help="with only 2 labelled nights: export a model anyway (no leave-one-night-out score)")
    ap.add_argument("--out", default=os.path.join(HERE, "..", "..", "src", "gateway", "ai_model.h"))
    ap.add_argument("--metrics", default=os.path.join(HERE, "metrics.json"))
    return ap


def mean_of(rows, key):
    v = [r[key] for r in rows if not math.isnan(r[key])]
    return float(np.mean(v)) if v else float("nan")


def summarize(rows):
    s = {k: mean_of(rows, k) for k in ("auc", "balanced_acc", "asleep_recall", "awake_recall")}
    s["balanced_acc_at_0.5"] = mean_of([r["at_0.5"] for r in rows], "balanced_acc")
    s["nights_tested"] = len(rows)
    return s


def can_evaluate(nights):
    """Enough nights for leave-one-out with the nested threshold, whichever night is held out."""
    if len(nights) < 3:
        return False
    for te in test_ids(nights):
        tr = [i for i in range(len(nights)) if i != te]
        if not any((nights[v]["y"] == 0).any() and trainable(nights, [i for i in tr if i != v]) for v in tr):
            return False
    return True


def compare(nights):
    """(summary table, rows and models of the logistic regression)."""
    from sklearn.metrics import roc_auc_score
    summary, main_rows, main_models = {}, None, None
    for name, kind, cols in [("logistic regression", "lr", None), ("random forest", "rf", None),
                             ("LR without ljm_ratio", "lr", [0, 1, 2, 3, 4]), ("LR 5 min features only", "lr", [0, 2, 4])]:
        rows, models = evaluate(nights, kind, cols)
        summary[name] = summarize(rows)
        if name == "logistic regression":
            main_rows, main_models = rows, models
    ref = [n for n in nights if n["scheme"] == "reference"]
    if ref and len(ref) < len(nights) and can_evaluate(ref):  # do the old assumed nights help or hurt?
        summary["LR, reference nights only"] = summarize(evaluate(ref)[0])
    summary["always ASLEEP"] = {"auc": 0.5, "balanced_acc": 0.5, "asleep_recall": 1.0, "awake_recall": 0.0}
    leak = []
    for i in test_ids(nights):                                # label leakage check: position in the file, no sensor
        n = nights[i]
        m, k = n["t"] - n["t"][0], n["y"] >= 0
        if len(set(n["y"][k])) == 2:
            leak.append(roc_auc_score(n["y"][k], -np.minimum(m, m[-1] - m)[k]))
    summary["time in file only (leak check)"] = {"auc": float(np.mean(leak)) if leak else float("nan")}
    return pd.DataFrame(summary).T, main_rows, main_models


def per_night_table(rows):
    return pd.DataFrame([{**{k: v for k, v in r.items() if k not in ("at_0.5", "_i")},
                          "BA@0.5": r["at_0.5"]["balanced_acc"], "asleep@0.5": r["at_0.5"]["asleep_recall"],
                          "awake@0.5": r["at_0.5"]["awake_recall"]} for r in rows])


def export(nights, rows, summary, lat, a):
    ids = list(range(len(nights)))
    model, thr = fit_on(nights, ids), pick_threshold(nights, ids)
    s = summary.loc["logistic regression"]
    n_ref = sum(n["scheme"] == "reference" for n in nights)
    info = (f"logistic regression, {sum(int((n['y'] >= 0).sum()) for n in nights)} windows, {len(nights)} nights "
            f"({n_ref} with a reference), trained {datetime.now(TZ).strftime('%Y-%m-%d %H:%M')}, "
            f"leave-one-night-out AUC {s['auc']:.2f}, asleep recall {s['asleep_recall']:.2f}, "
            f"awake recall {s['awake_recall']:.2f}")
    export_header(model, thr, a.out, info)
    clean = lambda o: ({k: clean(v) for k, v in o.items() if k != "_i"} if isinstance(o, dict) else
                       [clean(v) for v in o] if isinstance(o, list) else
                       None if isinstance(o, float) and not math.isfinite(o) else o)
    with open(a.metrics, "w") as f:
        json.dump(clean({"info": info, "nights": {n["name"]: n["scheme"] for n in nights}, "threshold": thr,
                         "summary": {k: {c: float(x) for c, x in v.items()} for k, v in summary.T.to_dict().items()},
                         "per_night": rows, "latency_min": lat}), f, indent=2)
    return model, thr


def main():
    a = arg_parser().parse_args()
    nights = load_nights(a)
    print("labels used (minutes):")
    print(label_report(nights).to_string(index=False))
    for n in nights:
        if n["scheme"] == "reference" and not (n["y"] >= 0).any():
            print(f"WARNING {n['name']}: no button or watch label at all, it adds nothing (--labels missing?)")
        if n["scheme"] == "reference" and n["onset_min"] > a.onset_max_min:
            print(f"WARNING {n['name']}: the watch first says asleep {n['onset_min']:.0f} min after the start; watch put on "
                  "late? That gap is not counted as awake (--onset-max-min)")
    if not can_evaluate(nights):
        if not (a.unevaluated and len(nights) >= 2 and trainable(nights, list(range(len(nights))))):
            raise SystemExit("not enough labelled nights: need at least 3, with both classes left whichever one is "
                             "held out (--unevaluated exports a model from 2 nights anyway, without any score)")
        ids = list(range(len(nights)))
        model, thr = fit_on(nights, ids), pick_threshold(nights, ids)
        info = (f"logistic regression, {sum(int((n['y'] >= 0).sum()) for n in nights)} windows, {len(nights)} nights, "
                f"trained {datetime.now(TZ).strftime('%Y-%m-%d %H:%M')}, NOT EVALUATED (fewer than 3 nights)")
        export_header(model, thr, a.out, info)
        with open(a.metrics, "w") as f:
            json.dump({"info": info, "nights": {n["name"]: n["scheme"] for n in nights}, "threshold": thr}, f, indent=2)
        print(f"\nNOT EVALUATED: {info}\nthreshold {thr:.3f}; wrote {os.path.relpath(a.out)} — retrain with 3+ nights")
        return
    summary, rows, models = compare(nights)
    kind = "reference nights" if any(nights[r["_i"]]["scheme"] == "reference" for r in rows) else \
        "ASSUMED labels (no reference night yet), so this measures agreement with the assumption"
    print(f"\nmean over held-out nights, tested on {kind}:")
    print(summary.astype(float).round(2).to_string())
    print("\nlogistic regression, each night unseen, 3-window smoothing, recall-first threshold:")
    print(per_night_table(rows).round(2).to_string(index=False))
    lat = latency_min(nights, models, rows)
    print("\nlatency to 2 min of ASLEEP after falling asleep again (min):",
          {k: round(v, 2) for k, v in lat.items()} if lat else "n/a (no morning awake stretch)")
    model, thr = export(nights, rows, summary, lat, a)
    print("\nstandardised weights:", dict(zip(FEATURE_NAMES, map(float, model.named_steps["logisticregression"].coef_[0].round(2)))))
    print(f"\nthreshold {thr:.3f}; wrote {os.path.relpath(a.out)} — rebuild and upload the gateway")


if __name__ == "__main__":
    main()
