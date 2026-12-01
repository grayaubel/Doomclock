// record.cpp — one row per 10 s window, in the gateway's field names (src/gateway/record.cpp),
// so tools/ai/train.py reads the night files and the NETPIE export the same way.
// The same field list is emitted as a CSV line (flash) or as JSON (NETPIE).
#include "logger.h"
#include <math.h>

namespace {
// Writes either "k1,k2,..." (header), "v1,v2,..." (csv) or {"k1":v1,...} (json).
struct Sink {
  enum Mode { HEADER, CSV, JSON } mode;
  char* b; size_t cap; size_t n = 0; bool first = true;
  Sink(Mode m, char* buf, size_t c) : mode(m), b(buf), cap(c) { b[0] = 0; }
  void raw(const char* s) { while (*s && n + 1 < cap) b[n++] = *s++; b[n] = 0; }
  void sep() { if (!first) raw(","); first = false; }
  void key(const char* k) {
    sep();
    if (mode == HEADER) raw(k);
    else if (mode == JSON) { raw("\""); raw(k); raw("\":"); }
  }
  void str(const char* k, const char* v) {
    if (mode == JSON && !*v) return;               // omit empty strings in JSON
    key(k);
    if (mode == HEADER) return;
    if (mode == JSON) raw("\"");
    for (; *v && n + 2 < cap; v++) if (*v != '"' && *v != ',' && (uint8_t)*v >= 0x20) b[n++] = *v;
    b[n] = 0;
    if (mode == JSON) raw("\"");
  }
  void num(const char* k, double v, int dec) {
    if (mode == JSON && isnan(v)) return;           // NETPIE schema types these as number
    key(k);
    if (mode == HEADER || isnan(v)) return;         // CSV: empty cell
    char t[32]; snprintf(t, sizeof(t), "%.*f", dec, v); raw(t);
  }
  void i(const char* k, long long v) { key(k); if (mode == HEADER) return; char t[24]; snprintf(t, sizeof(t), "%lld", v); raw(t); }
};

void fields(Sink& s, const Window* w, Label lb, bool probe, float wakeRel) {
  static const Window zero = {};
  const Window& W = w ? *w : zero;
  const BedPacket& p = W.p;
  char ts[32] = "";
  if (W.tEnd) isoLocal(W.tEnd, ts, sizeof(ts));
  if (s.mode != Sink::JSON) s.num("timestamp", W.tEnd ? (double)W.tEnd * 1000.0 : NAN, 0);   // epoch ms (NETPIE puts it top-level)
  s.str("time_local", ts);
  s.i("seq", (long long)p.seq);
  s.str("label", labelName(lb));
  s.i("probe", probe ? 1 : 0);
  s.num("wake_rel_min", wakeRel, 1);
  s.num("lightIntensity", W.lux, 1);
  s.i("bed_imu_n", p.imu_n);
  s.i("bed_move_count", p.move_count);
  s.i("bed_acc_dev_mg", p.acc_dev_mean_mg);
  s.i("bed_acc_dev_max_mg", p.acc_dev_max_mg);
  s.i("bed_jerk_mg", p.jerk_mean_mg);
  s.i("bed_jerk_max_mg", p.jerk_max_mg);
  s.i("bed_gyro_cdps", p.gyro_mean_cdps);
  s.i("bed_gyro_max_cdps", p.gyro_max_cdps);
  s.i("bed_tilt_x", p.tilt_x_deg);
  s.i("bed_tilt_y", p.tilt_y_deg);
  s.i("bed_tof_n", p.tof_n);
  s.i("bed_tof_valid", p.tof_valid);
  s.i("bed_tof_mm", p.tof_mean_mm);
  s.i("bed_tof_min_mm", p.tof_min_mm);
  s.i("bed_tof_max_mm", p.tof_max_mm);
  s.i("bed_tof_std_mm", p.tof_std_mm);
  s.i("boot_id", p.boot_id);
}
}  // namespace

size_t recordCsvHeader(char* out, size_t cap) {
  Sink s(Sink::HEADER, out, cap);
  fields(s, nullptr, LB_UNKNOWN, false, NAN);
  return s.n;
}

size_t recordCsv(char* out, size_t cap, const Window& w, Label lb, bool probe, float wakeRel) {
  Sink s(Sink::CSV, out, cap);
  fields(s, &w, lb, probe, wakeRel);
  return s.n;
}

size_t recordJson(char* out, size_t cap, const Window& w, Label lb, bool probe, float wakeRel) {
  Sink s(Sink::JSON, out, cap);
  s.raw("{\"data\":{");
  s.str("action", "bed");
  fields(s, &w, lb, probe, wakeRel);
  s.raw("}");
  if (w.tEnd) { char t[40]; snprintf(t, sizeof(t), ",\"timestamp\":%llu", (unsigned long long)w.tEnd * 1000ULL); s.raw(t); }
  s.raw("}");
  return s.n;
}

size_t eventJson(char* out, size_t cap, time_t t, const char* event, Label lb) {
  Sink s(Sink::JSON, out, cap);
  char ts[32] = "";
  if (t) isoLocal(t, ts, sizeof(ts));
  s.raw("{\"data\":{");
  s.str("action", "label");
  s.str("note", event);
  s.str("label", labelName(lb));
  s.str("time_local", ts);
  s.raw("}");
  if (t) { char x[40]; snprintf(x, sizeof(x), ",\"timestamp\":%llu", (unsigned long long)t * 1000ULL); s.raw(x); }
  s.raw("}");
  return s.n;
}
