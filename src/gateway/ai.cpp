// ai.cpp — on-device sleep/wake classifier (E7): features -> logistic regression -> smoothed class.
// Runs on the gateway for every bed window. Classes: 0 ASLEEP, 1 AWAKE_IN_BED, 2 UP.
#include "shared.h"
#include "ai_features.h"
#include "ai_model.h"
#if AI_MODEL_N != AIF_N
#error "ai_model.h was trained with another feature set: run tools/ai/train.py"
#endif

AiState gAi;
static AifState feat;
static WakeClass hist[3] = {WC_UNKNOWN, WC_UNKNOWN, WC_UNKNOWN};
static uint8_t histN = 0;

// P(awake) from the model, with the trained threshold mapped onto 0.5 so the larger of the two wins.
static void modelPredict(const float* f, float prob[3]) {
  const float p = aiPAwake(f), th = AI_AWAKE_THRESHOLD;
  const float awake = p > th ? 0.5f + 0.5f * (p - th) / (1.0f - th) : 0.5f * p / th;
  prob[WC_AWAKE_IN_BED] = awake;
  prob[WC_ASLEEP] = 1.0f - awake;
  prob[WC_UP] = 0;
}

static inline float tofValidFrac(const BedPacket& p) { return p.tof_n ? (float)p.tof_valid / p.tof_n : 0.0f; }

// Placeholder used only while ai_model.h is untrained. A fixed rule, NOT the AI component:
// it exists so the clock is usable while the group collects and labels data.
static void placeholderPredict(const float* f, const BedPacket& p, float lux, float prob[3]) {
  prob[0] = prob[1] = prob[2] = 0;
  if (tofValidFrac(p) < 0.3f) prob[WC_UP] = 1;                              // body not in front of the ToF
  else if (f[2] == 0.0f && !(lux >= 9.0f)) prob[WC_ASLEEP] = 1;   // dark and still for 5 min
  else prob[WC_AWAKE_IN_BED] = 1;
}

// The training data so far has no labelled UP windows (nobody pressed UP in the morning), so the model
// only separates ASLEEP from AWAKE_IN_BED. Whether anyone is in bed at all comes from the ToF: almost no
// valid readings, or a distance farther than the sleeper can be (AI_BED_EMPTY_MM in config.h).
static bool bedLooksEmpty(const BedPacket& p) {
  return tofValidFrac(p) < AI_UP_TOF_VALID_MAX || (p.tof_valid && p.tof_mean_mm > AI_BED_EMPTY_MM);
}

void aiPushWindow(const BedPacket& p, time_t windowEnd, float lux, float wakeRelMin) {
  AifInput in = {(double)windowEnd, (float)p.jerk_max_mg, (float)p.tilt_x_deg, (float)p.tilt_y_deg};
  float f[AIF_N], prob[3];
  aif_step(&feat, &in, f);
  if (!AI_MODEL_TRAINED) placeholderPredict(f, p, lux, prob);
  else if (bedLooksEmpty(p)) { prob[0] = prob[1] = 0; prob[WC_UP] = 1; }   // nobody in front of the ToF -> UP
  else modelPredict(f, prob);                                              // someone in bed: AI decides asleep/awake

  int best = 0;
  for (int c = 1; c < 3; c++) if (prob[c] > prob[best]) best = c;
  WakeClass raw = (WakeClass)best;

  // smoothing: majority of the last 3 windows (30 s), ties go to the newest
  hist[2] = hist[1]; hist[1] = hist[0]; hist[0] = raw;
  if (histN < 3) histN++;
  WakeClass dec = raw;
  if (histN == 3) {
    if (hist[1] == hist[2] && hist[1] != hist[0]) dec = hist[1];
  }

  lockState();
  gAi.raw = raw;
  gAi.cls = dec;
  gAi.conf = prob[best];
  gAi.trained = AI_MODEL_TRAINED;
  gAi.atMs = millis();
  unlockState();
}

void aiMarkStale() {
  lockState();
  gAi.cls = gAi.raw = WC_UNKNOWN;
  gAi.conf = 0;
  unlockState();
  histN = 0;
}
