"""Python mirror of src/gateway/ai_features.c — keep the two identical (test_parity.py checks it)."""
import math

AIF_N = 6
AIF_HIST = 90                 # 15 min of 10 s windows
AIF_GAP_RESET_S = 120.0
AIF_ACTIVE_JERK_MG = 15.0     # ~2.5x the still level (6 mg: MPU6500 under the mattress, Dec 2026; was 30 for the old 16 mg)
AIF_SHORT_S = 300.0
AIF_LONG_S = 900.0

FEATURE_NAMES = ["ljm_5m", "ljm_15m", "active_frac_5m", "active_frac_15m", "tilt_path_5m", "ljm_ratio"]


class FeatureState:
    def __init__(self):
        self.reset()

    def reset(self):
        self.hist = []        # (t, ljm, active, tilt_step), newest last, at most AIF_HIST
        self.last_t = 0.0
        self.have = False
        self.tx = self.ty = 0.0

    def step(self, t, jerk_max_mg, tilt_x, tilt_y):
        if (not self.have) or (t - self.last_t > AIF_GAP_RESET_S) or (t < self.last_t):
            self.reset()
            self.have = True
            self.tx, self.ty = tilt_x, tilt_y
        dx, dy = tilt_x - self.tx, tilt_y - self.ty
        self.hist.append((t, math.log1p(jerk_max_mg), 1.0 if jerk_max_mg > AIF_ACTIVE_JERK_MG else 0.0,
                          math.sqrt(dx * dx + dy * dy)))
        if len(self.hist) > AIF_HIST:
            self.hist.pop(0)
        self.tx, self.ty, self.last_t = tilt_x, tilt_y, t

        s = [h for h in self.hist if h[0] > t - AIF_SHORT_S]
        l = [h for h in self.hist if h[0] > t - AIF_LONG_S]
        l5 = sum(h[1] for h in s) / len(s)
        l15 = sum(h[1] for h in l) / len(l)
        return [l5, l15, sum(h[2] for h in s) / len(s), sum(h[2] for h in l) / len(l),
                sum(h[3] for h in s), l5 - l15]
