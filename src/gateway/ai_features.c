/* ai_features.c — see ai_features.h. Mirrored by tools/ai/features.py (parity-tested). */
#include "ai_features.h"
#include <math.h>
#include <string.h>

void aif_reset(AifState* s) { memset(s, 0, sizeof(*s)); }

void aif_step(AifState* s, const AifInput* in, float out[AIF_N]) {
  /* a gap (node off / out of range) or time going backwards starts a fresh history */
  if (!s->have || in->t - s->lastT > AIF_GAP_RESET_S || in->t < s->lastT) {
    aif_reset(s);
    s->have = 1;
    s->tx = in->tilt_x;
    s->ty = in->tilt_y;
  }
  float dx = in->tilt_x - s->tx, dy = in->tilt_y - s->ty;
  AifHist* w = &s->h[s->head];
  w->t = in->t;
  w->ljm = log1pf(in->jerk_max_mg);
  w->active = in->jerk_max_mg > AIF_ACTIVE_JERK_MG ? 1.0f : 0.0f;
  w->tiltStep = sqrtf(dx * dx + dy * dy);
  s->head = (s->head + 1) % AIF_HIST;
  if (s->n < AIF_HIST) s->n++;
  s->tx = in->tilt_x;
  s->ty = in->tilt_y;
  s->lastT = in->t;

  float l5 = 0, l15 = 0, a5 = 0, a15 = 0, tp = 0;
  int n5 = 0, n15 = 0;
  for (int i = 0; i < s->n; i++) {
    const AifHist* e = &s->h[i];
    if (e->t > in->t - AIF_LONG_S)  { l15 += e->ljm; a15 += e->active; n15++; }
    if (e->t > in->t - AIF_SHORT_S) { l5 += e->ljm; a5 += e->active; tp += e->tiltStep; n5++; }
  }
  /* the window just added always counts, so n5 and n15 are at least 1 */
  out[0] = l5 / n5;
  out[1] = l15 / n15;
  out[2] = a5 / n5;
  out[3] = a15 / n15;
  out[4] = tp;
  out[5] = out[0] - out[1];
}
