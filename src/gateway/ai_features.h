/* ai_features.h — feature extraction for the sleep/wake classifier.
 *
 * Plain C on purpose: the SAME file is compiled into the firmware and into a host library that
 * tools/ai/test_parity.py loads, so training (Python) and inference (ESP32) provably compute
 * identical features. If you change anything here, change tools/ai/features.py the same way
 * and run the parity test.
 *
 * Accelerometer only: the gyro (and move_count, which uses it) is off by several deg/s for a whole
 * night when the sensor moves during the boot-time bias calibration.
 *
 * One call per 10 s bed window, in time order, looking back only. While the history is still short
 * the means cover what there is. Features:
 *   0 ljm_5m          mean of log(1 + jerk_max_mg) over 5 min
 *   1 ljm_15m         ... over 15 min
 *   2 active_frac_5m  share of windows with jerk_max_mg > AIF_ACTIVE_JERK_MG over 5 min
 *   3 active_frac_15m ... over 15 min
 *   4 tilt_path_5m    summed change of the tilt angle over 5 min, deg (turning over)
 *   5 ljm_ratio       ljm_5m - ljm_15m (log ratio: > 0 getting busier, < 0 settling down)
 */
#pragma once
#ifdef __cplusplus
extern "C" {
#endif

#define AIF_N 6
#define AIF_HIST 90
#define AIF_GAP_RESET_S 120.0
#define AIF_ACTIVE_JERK_MG 15.0f   /* ~2.5x the still level of jerk_max (features.py says why) */
#define AIF_SHORT_S 300.0
#define AIF_LONG_S 900.0

typedef struct { double t; float ljm, active, tiltStep; } AifHist;

typedef struct {
  AifHist h[AIF_HIST];
  int n, head;
  double lastT;
  float tx, ty;
  int have;
} AifState;

typedef struct {
  double t;             /* window end, unix seconds */
  float jerk_max_mg;
  float tilt_x, tilt_y; /* deg */
} AifInput;

void aif_reset(AifState* s);
void aif_step(AifState* s, const AifInput* in, float out[AIF_N]);

#ifdef __cplusplus
}
#endif
