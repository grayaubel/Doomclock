"""Replays the night files through the firmware's C code (ai_features.c + ai_model.h) on this computer and
checks that P(awake) and the decision match the sklearn model on every window.
Run:  python3 tools/ai/test_model.py docs/ML/data/raw/*.csv   (same arguments as the train.py run)
"""
import ctypes, os, subprocess, sys, tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import train  # noqa: E402

SHIM = '''#include "ai_features.c"
#include "ai_model.h"
static AifState st;
void t_reset(void) { aif_reset(&st); }
float t_step(double t, float j, float x, float y) {
  AifInput in = {t, j, x, y}; float f[AIF_N]; aif_step(&st, &in, f); return aiPAwake(f);
}
float t_threshold(void) { return AI_AWAKE_THRESHOLD; }
int t_state_bytes(void) { return (int)sizeof(AifState); }
'''


def main():
    a = train.arg_parser().parse_args()
    nights = train.load_nights(a)
    model = train.fit_on(nights, list(range(len(nights))))
    with tempfile.TemporaryDirectory() as tmp:
        src, lib = os.path.join(tmp, "shim.c"), os.path.join(tmp, "lib.so")
        open(src, "w").write(SHIM)
        subprocess.check_call(["cc", "-O2", "-shared", "-fPIC", "-I", os.path.join(HERE, "..", "..", "src", "gateway"),
                               "-o", lib, src, "-lm"])
        c = ctypes.CDLL(lib)
        c.t_step.restype = c.t_threshold.restype = ctypes.c_float
        c.t_step.argtypes = [ctypes.c_double] + [ctypes.c_float] * 3
        thr, n, worst, wrong = c.t_threshold(), 0, 0.0, 0
        for g in nights:
            c.t_reset()
            pc = np.array([c.t_step(*map(float, r)) for r in g["rows"]])
            ps = train.p_awake(model, g["X"])
            worst = max(worst, float(np.abs(pc - ps).max()))
            wrong += int(((pc > thr) != (ps > thr)).sum())
            n += len(pc)
        print(f"{n} windows: {wrong} decisions differ, worst |dP| {worst:.1e}; AifState = {c.t_state_bytes()} bytes")
        sys.exit(1 if wrong or worst > 1e-3 else 0)


if __name__ == "__main__":
    main()
