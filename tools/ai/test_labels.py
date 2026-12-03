"""Checks which windows a press of the button proves (train.button_labels), and the order button > watch > onset > dropped.
Run:  python3 tools/ai/test_labels.py
"""
import os, sys, tempfile

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import train  # noqa: E402

T0 = 1_796_144_400                                # 2026-12-02 00:00 +07
BASE = dict(bed_jerk_max_mg=16, bed_tilt_x=-20, bed_tilt_y=-40)


def night(*runs):
    """runs: (label, minutes[, boot[, probe minutes within the run]]) -> one 10 s row per window."""
    rows = []
    for r in runs:
        lab, mins, boot, probes = (*r, 1, ())[:4] if len(r) < 4 else r
        for k in range(int(mins * 6)):
            rows.append(dict(label=lab, boot_id=boot, probe=int(any(0 <= k / 6 - p < 0.5 for p in probes)), **BASE))
    df = pd.DataFrame(rows)
    df["t"] = T0 + 10.0 * np.arange(len(df))
    df["timestamp"] = (df["t"] * 1000).astype("int64")
    return df


def mins(y, c):
    return (y == c).sum() / 6


def check(name, cond):
    print(("ok   " if cond else "FAIL ") + name)
    if not cond:
        sys.exit(1)


def main():
    B = train.button_labels
    A, S, U = "AWAKE_IN_BED", "ASLEEP", "UP"

    y = B(night((A, 30), (S, 300)))
    check("BED then ASLEEP_ASSUMED proves nothing (the old nights)", (y == -1).all())

    y = B(night((A, 30), (S, 300), (A, 12, 1, (4, 8)), (U, 10)))
    check("press in the morning, then hold: the whole awake run counts", mins(y, 1) == 12 and mins(y, 2) == 10)
    check("ASLEEP set by the logger is never a press", mins(y, 0) == 0 and (y[:30 * 6 + 300 * 6] == -1).all())

    y = B(night((A, 30), (S, 300), (A, 12.5, 1, (4, 8, 12)), (S, 60)))
    check("run ended by a missed probe: the last 4.5 min do not count", abs(mins(y, 1) - 8) <= 0.5)

    y = B(night((A, 20, 1, (14, 18.5)), (S, 60)))
    check("probe during BED: confirmed from 4 min before it, not from the start",
          (y[:10 * 6] == -1).all() and (y[10 * 6:15 * 6] == 1).all())

    y = B(night((A, 20), (A, 4.5, 2, (4,)), (S, 60)))
    check("reboot restores AWAKE without a press and the probe is missed: nothing", (y == -1).all())

    y = B(night((A, 30), (S, 200), (U, 5), (A, 10, 1, (4, 8)), (U, 10)))
    check("UP, back in bed, UP again", mins(y, 2) == 15 and mins(y, 1) == 10)

    y = B(night((A, 30), (S, 200), (A, 12)))
    check("file cut while awake: the last 4.5 min do not count", 7 <= mins(y, 1) <= 7.6)

    # firmware since Dec 2026: BED is ASLEEP at once
    y = B(night((S, 300), (U, 10)))
    check("new firmware, BED only: nothing but UP", (y[:300 * 6] == -1).all() and mins(y, 2) == 10)

    y = B(night((S, 1), (A, 12.5, 1, (4, 8, 12)), (S, 300), (U, 10)))
    check("new firmware, pressed again at lights out: awake from that press", (y[:6] == -1).all() and abs(mins(y, 1) - 8) <= 0.5)

    # corrupted IMU reads (all-zero I2C read): fake 1 g steps with the gyro at its bias
    g = night((S, 10))
    g["bed_acc_dev_max_mg"], g["bed_gyro_max_cdps"], g["bed_move_count"] = 4, 600, 0
    g.loc[[5, 20], ["bed_jerk_max_mg", "bed_acc_dev_max_mg", "bed_move_count"]] = [1046, 980, 2]
    g.loc[30, ["bed_jerk_max_mg", "bed_acc_dev_max_mg", "bed_gyro_max_cdps", "bed_move_count"]] = [1500, 900, 9000, 60]
    c, k = train.clean_imu_glitches(g)
    check("IMU glitches replaced by the quiet level, real movement kept",
          k == 2 and c.loc[5, "bed_jerk_max_mg"] == 16 and c.loc[30, "bed_jerk_max_mg"] == 1500)

    # lights out until the watch first says asleep
    d = night((S, 300))
    w = np.full(len(d), -1); w[25 * 6:] = 0
    y, m, used = train.onset_labels(d, w, 90)
    check("onset: awake until the first watch sleep", used and m == 25 and mins(y, 1) == 25 and (y[25 * 6:] == -1).all())
    check("onset too late (watch put on late): not used", not train.onset_labels(d, w, 20)[2])
    check("watch asleep from the first row: not used", not train.onset_labels(d, np.zeros(len(d)), 90)[2])
    check("no watch: not used", (train.onset_labels(d, np.full(len(d), -1), 90)[0] == -1).all())

    # last watch sleep until the hold = awake in bed
    d = night((S, 300), (U, 10))
    w = np.full(len(d), -1); w[:280 * 6] = 0
    b = train.button_labels(d)
    y, m = train.morning_labels(d, w, b, 90)
    check("morning: watch wake to the hold is awake", abs(m - 20) < 0.5 and mins(y, 1) == 20 and (y[300 * 6:] == -1).all())
    check("morning: no hold, nothing", np.isnan(train.morning_labels(d, w, np.full(len(d), -1), 90)[1]))
    check("morning: gap too long, nothing", (train.morning_labels(d, w, b, 15)[0] == -1).all())

    # button > watch > onset > dropped, through load_nights
    d = night((A, 30), (S, 300), (A, 12, 1, (4, 8)), (U, 10))
    with tempfile.TemporaryDirectory() as tmp:
        f, lab = os.path.join(tmp, "night_x.csv"), os.path.join(tmp, "watch.csv")
        d.to_csv(f, index=False)
        with open(lab, "w") as h:                  # says asleep for min 40..352: over the awake press and over UP
            h.write("start,end,label\n2026-12-02 00:40:00,2026-12-02 05:52:00,ASLEEP\n")
        a = train.arg_parser().parse_args([f, "--labels", lab, "--nights", ""])
        n = train.load_nights(a)[0]
        m = (n["t"] - T0) / 60
        check("not in the manifest = reference", n["scheme"] == "reference")
        check("lights out to watch sleep is awake, the first 3 min are skipped", (n["y"][m < 38.5] == 1).all() and m[0] >= 3)
        a2 = train.arg_parser().parse_args([f, "--labels", lab, "--nights", "", "--onset-max-min", "20"])
        n2 = train.load_nights(a2)[0]
        check("no button, no watch, no onset: dropped", (n2["y"][m < 40] == -1).all())
        check("watch fills the rest", (n["y"][(m > 41) & (m < 328)] == 0).all())
        check("button beats the watch when awake", (n["y"][(m > 331.2) & (m < 341)] == 1).all())
        check("UP from the button beats the watch", (n["y"][m >= 342] == -1).all())
        rep = train.label_report([n]).iloc[0]
        check("the disagreement is reported", 10 < rep["watch_asleep_but_button_awake_min"] <= 12)


if __name__ == "__main__":
    main()
