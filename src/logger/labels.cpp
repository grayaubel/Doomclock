// labels.cpp — ground-truth labels from ONE bedside button, with buzzer probes.
// Short press means "I'm in bed and awake", what it does depends on the state:
//   IDLE        = BED: lights out -> AWAKE_IN_BED; no press for 30 min -> ASLEEP (assumed)
//   RECORDING   = AWAKE: -> AWAKE_IN_BED, then a soft probe every 4 min: press within 30 s or
//                 it becomes ASLEEP (PROBE_MISS). During a probe the press is the answer (PROBE_OK).
//   UP_PENDING  = BACK_IN_BED -> AWAKE_IN_BED + probes
// Hold (HOLD_UP_MS) = UP: out of bed. The UP tone plays while still held, so let go after it.
// Wake time: the alarm rings until the button is pressed (either kind).
// Same labels as the gateway's data-collection mode (src/gateway/app.cpp).
// Night session (what gets saved and sent):
//   IDLE        nothing saved. A short press starts a new night file -> RECORDING
//   RECORDING   every 10 s row saved. Hold -> UP_PENDING
//   UP_PENDING  still saving (UP rows for training). Short press -> RECORDING (toilet, water);
//               UP_CONFIRM_MIN without coming back -> night over: file closed, sent to Discord, IDLE
// The session and the label survive a reboot (NVS), so a power cut at 3 am does not end the night.
// Every press gives its own short tone so the user knows what registered, in the dark.
#include "logger.h"
#include <Preferences.h>

const char* labelName(Label l) {
  switch (l) {
    case LB_ASLEEP: return "ASLEEP";
    case LB_AWAKE_IN_BED: return "AWAKE_IN_BED";
    case LB_UP: return "UP";
    default: return "";
  }
}

// ---------------- buzzer (patterns as in src/gateway/io.cpp, plus a volume per step) ----------------
#define BZ_CH 6
struct Step { uint16_t hz, ms; uint16_t vol; };     // vol: LEDC duty out of 1023 (512 = loudest)
// Told apart by COUNT, easy in the dark: 1 long low = night started, 1 short high = awake,
// 3 short high = UP. Frequencies stay near the 2-4 kHz where small buzzers are loudest.
static const Step P_ALARM[] = {{2200, 150, BZ_VOL_ALARM}, {0, 90, 0}, {2200, 150, BZ_VOL_ALARM}, {0, 90, 0}, {2600, 220, BZ_VOL_ALARM}, {0, 600, 0}};
static const Step P_PROBE[] = {{2000, 90, BZ_VOL_PROBE}, {0, 120, 0}, {2600, 90, BZ_VOL_PROBE}};   // soft two-note chirp
static const Step P_BED[]   = {{1500, 350, BZ_VOL_PRESS}};                                        // one long, lower
static const Step P_AWAKE[] = {{2700, 70, BZ_VOL_PRESS}};                                         // one short pip
static const Step P_UP[]    = {{2700, 70, BZ_VOL_PRESS}, {0, 80, 0}, {2700, 70, BZ_VOL_PRESS}, {0, 80, 0}, {2700, 70, BZ_VOL_PRESS}};
static const Step P_SENT[]  = {{1500, 120, BZ_VOL_PRESS}, {0, 40, 0}, {2000, 120, BZ_VOL_PRESS}, {0, 40, 0}, {2700, 400, BZ_VOL_PRESS}};  // rising: night closed, sending
static const Step* bzSteps = nullptr;
static uint8_t bzLen = 0, bzIdx = 0;
static bool bzLoop = false;
static uint32_t bzUntil = 0;

static void bzApply() {
  const Step& s = bzSteps[bzIdx];
  if (s.hz) { ledcWriteTone(BZ_CH, s.hz); ledcWrite(BZ_CH, s.vol); }
  else ledcWrite(BZ_CH, 0);
  bzUntil = millis() + s.ms;
}
static void buzz(const Step* p, uint8_t n, bool loop = false) { bzSteps = p; bzLen = n; bzIdx = 0; bzLoop = loop; bzApply(); }
static void buzzOff() { bzSteps = nullptr; ledcWrite(BZ_CH, 0); }
static void buzzTick() {
  if (!bzSteps || (int32_t)(millis() - bzUntil) < 0) return;
  if (++bzIdx >= bzLen) { if (!bzLoop) { buzzOff(); return; } bzIdx = 0; }
  bzApply();
}
#define BUZZ(p) buzz(p, sizeof(p) / sizeof(p[0]))

// ---------------- state ----------------
static SemaphoreHandle_t mx;
static Label label = LB_UNKNOWN;
static bool probesOn = false, probeActive = false;
static uint32_t nextProbeMs = 0, probeDeadlineMs = 0;
static time_t bedAt = 0;                      // BED pressed (start of the night), for the 30 min rule
static bool ringing = false;
static uint32_t ringStartMs = 0;
static int lastAlarmYday = -1;
static int wakeH = DEFAULT_WAKE_H, wakeM = DEFAULT_WAKE_M;
static Preferences prefs;
static volatile uint32_t ledPulseUntil = 0;
static int btnActive = LOW;                   // level when pressed, found at boot

enum Sess : uint8_t { SS_IDLE = 0, SS_RECORDING = 1, SS_UP_PENDING = 2 };
static volatile Sess sess = SS_IDLE;
static uint32_t upAtMs = 0;
static volatile bool endRequested = false;

Label currentLabel(bool* probe) {
  xSemaphoreTake(mx, portMAX_DELAY);
  Label l = label;
  if (probe) *probe = probeActive;
  xSemaphoreGive(mx);
  return l;
}

static void setLabel(Label l, const char* event) {
  xSemaphoreTake(mx, portMAX_DELAY);
  label = l;
  xSemaphoreGive(mx);
  prefs.putChar("lab", l);                 // a few writes a night: restored after a reboot
  Serial.printf("[LABEL] %s -> %s\n", event, labelName(l)[0] ? labelName(l) : "unknown");
  storageWriteEvent(event, l);
  char j[256];
  eventJson(j, sizeof(j), timeValid() ? nowUtc() : 0, event, l);
  cloudPost(j);
}

static void note(const char* event) {     // event without a label change
  Label l = currentLabel(nullptr);
  Serial.printf("[LABEL] %s\n", event);
  storageWriteEvent(event, l);
  char j[256];
  eventJson(j, sizeof(j), timeValid() ? nowUtc() : 0, event, l);
  cloudPost(j);
}

// This night's wake time: the first wake time after (t - 12 h), i.e. the coming morning.
static time_t nightWake(time_t t) {
  time_t base = t - 12 * 3600;
  struct tm lt;
  localtime_r(&base, &lt);
  lt.tm_hour = wakeH; lt.tm_min = wakeM; lt.tm_sec = 0;
  time_t w = mktime(&lt);
  if (w <= base) w += 24 * 3600;
  return w;
}

float wakeRelMinutes(time_t t) {
  if (!t) return NAN;
  return (float)((double)t - (double)nightWake(t)) / 60.0f;
}

void setWakeTime(int h, int m) {
  wakeH = h; wakeM = m;
  prefs.putUChar("wh", h); prefs.putUChar("wm", m);
  Serial.printf("[ALARM] wake time %02d:%02d every day\n", h, m);
}

void ledPulse() { ledPulseUntil = millis() + 60; }

void labelsPrintStatus() {
  bool p; Label l = currentLabel(&p);
  Serial.printf("[LABEL] now %s%s, probes %s, wake %02d:%02d, alarm %s\n", labelName(l)[0] ? labelName(l) : "unknown",
                p ? " (probe waiting)" : "", probesOn ? "on" : "off", wakeH, wakeM, ringing ? "RINGING" : "idle");
  char path[32];
  storageSessionPath(path, sizeof(path));
  Serial.printf("[NIGHT] %s%s%s", sessionName(), path[0] ? " -> " : "", path);
  if (sess == SS_UP_PENDING)
    Serial.printf(" (night ends in %lu min unless the button is pressed)",
                  (unsigned long)((UP_CONFIRM_MIN * 60000UL - (millis() - upAtMs)) / 60000UL + 1));
  Serial.printf(", %d night file(s) waiting for Discord\n", discordPendingNights());
}

// ---------------- night session ----------------
const char* sessionName() {
  switch (sess) {
    case SS_RECORDING: return "RECORDING";
    case SS_UP_PENDING: return "UP_PENDING";
    default: return "IDLE";
  }
}
bool sessionRecording() { return sess != SS_IDLE; }
void sessionEndNow() { endRequested = true; }

static void setSess(Sess s) { sess = s; prefs.putUChar("sess", s); }

static void sessionStart(time_t now) {            // BED / AWAKE while IDLE
  storageStartSession(now);
  char path[32];
  storageSessionPath(path, sizeof(path));
  prefs.putString("spath", path);
  setSess(SS_RECORDING);
  note("NIGHT_START");
}

static void sessionEnd(const char* why) {
  char path[32];
  bool had = storageEndSession(path, sizeof(path));
  setSess(SS_IDLE);
  prefs.remove("spath");
  note(why);
  if (had) {
    Serial.printf("[NIGHT] over: %s closed, sending to Discord\n", path);
    discordQueueNight(path);
  }
}

void sessionRestore() {                            // after storageBegin()
  Sess s = (Sess)prefs.getUChar("sess", SS_IDLE);
  String path = prefs.getString("spath", "");
  if (s == SS_IDLE || path.length() == 0) { sess = SS_IDLE; return; }
  storageResumeSession(path.c_str());
  sess = s;
  upAtMs = millis();                               // UP_PENDING without a known time: the 30 min start again

  // Unplugged in the morning and plugged in again later? Then that night is over: send it now,
  // so the next night does not continue in the same file.
  time_t now = timeValid() ? nowUtc() : 0;
  if (now) {
    time_t lastRow = storageLastRowTime(path.c_str());
    time_t upAt = (time_t)prefs.getUInt("upat", 0);
    if (s == SS_UP_PENDING && upAt && now >= upAt) {
      if (now - upAt >= UP_CONFIRM_MIN * 60) {
        Serial.printf("[NIGHT] powered off after UP (%ld min ago): night over\n", (long)((now - upAt) / 60));
        label = LB_UP;
        sessionEnd("NIGHT_END_AFTER_POWER_OFF");
        return;
      }
      upAtMs = millis() - (uint32_t)(now - upAt) * 1000UL;   // keep counting from the real UP time
    } else if (lastRow && now >= lastRow && now - lastRow >= RESUME_MAX_GAP_MIN * 60) {
      Serial.printf("[NIGHT] last row was %ld min ago: night over\n", (long)((now - lastRow) / 60));
      label = (Label)prefs.getChar("lab", LB_UNKNOWN);
      sessionEnd("NIGHT_END_AFTER_POWER_OFF");
      return;
    }
  }
  Label l = (Label)prefs.getChar("lab", LB_UNKNOWN);
  label = l;
  if (l == LB_AWAKE_IN_BED) {                      // can't know if still awake: let the probes find out
    probesOn = true;
    nextProbeMs = millis() + PROBE_INTERVAL_S * 1000UL;
  }
  Serial.printf("[NIGHT] resumed %s, label %s\n", sessionName(), labelName(l)[0] ? labelName(l) : "unknown");
  note("REBOOT_RESUME");
}

void labelsBegin() {
  mx = xSemaphoreCreateMutex();
  prefs.begin("logger", false);
  wakeH = prefs.getUChar("wh", DEFAULT_WAKE_H);
  wakeM = prefs.getUChar("wm", DEFAULT_WAKE_M);
  // KY-004 style modules carry their own 10k resistor, pulling S either up or down. The internal
  // pull-up (~45k) is weaker, so the idle level at boot is the module's: pressed = the other level.
  pinMode(PIN_BTN, INPUT_PULLUP);
  delay(20);
  int highs = 0;
  for (int i = 0; i < 10; i++) { highs += digitalRead(PIN_BTN); delay(2); }
  btnActive = highs >= 5 ? LOW : HIGH;
  Serial.printf("[BTN] GPIO %d idle %s -> pressed = %s (hold %d ms = UP)%s\n", PIN_BTN, highs >= 5 ? "HIGH" : "LOW",
                btnActive == LOW ? "LOW" : "HIGH", HOLD_UP_MS,
                btnActive == HIGH ? "  [if the button was held during boot, reboot without touching it]" : "");
  pinMode(PIN_LED, OUTPUT);
  ledcSetup(BZ_CH, 2000, 10);
  ledcAttachPin(PIN_BUZZER, BZ_CH);
  ledcWrite(BZ_CH, 0);
}

// serial "b": play every sound once, ~1 s apart, so you can check you hear them
static volatile int8_t testStep = -1;
static uint32_t testNextMs = 0;
void buzzerTest() { testStep = 0; testNextMs = 0; }

// serial "bz": bypass LEDC and toggle the pin by hand, 2 kHz for 1 s, then steady HIGH for 1 s.
// Sound here but not with "b" = software; silent here too = wiring / buzzer type.
void buzzerRawTest() {
  Serial.printf("[BZ] raw test on GPIO %d: 1 s tone (2 kHz square wave)...\n", PIN_BUZZER);
  ledcDetachPin(PIN_BUZZER);
  pinMode(PIN_BUZZER, OUTPUT);
  for (int i = 0; i < 2000; i++) { digitalWrite(PIN_BUZZER, i & 1); delayMicroseconds(250); }
  Serial.println("[BZ] ...then 1 s steady HIGH (only an ACTIVE buzzer beeps here; a passive one just clicks)");
  digitalWrite(PIN_BUZZER, HIGH);
  delay(1000);
  digitalWrite(PIN_BUZZER, LOW);
  ledcAttachPin(PIN_BUZZER, BZ_CH);
  Serial.println("[BZ] raw test done");
}
static void testTick(uint32_t ms) {
  static const struct { const Step* p; uint8_t n; const char* name; } T[] = {
      {P_BED, 1, "night start: 1 long"}, {P_AWAKE, 1, "short press: 1 pip"}, {P_UP, 5, "hold = UP: 3 pips"},
      {P_PROBE, 3, "probe: soft chirp"}, {P_SENT, 5, "double click after UP: night sent (rising)"}};
  if (testStep < 0 || (int32_t)(ms - testNextMs) < 0) return;
  if (testStep >= 5) { testStep = -1; Serial.println("[BZ] test done (too quiet? raise BZ_VOL_* in config.h)"); return; }
  Serial.printf("[BZ] %s\n", T[testStep].name);
  buzz(T[testStep].p, T[testStep].n);
  testStep++;
  testNextMs = ms + 1200;
}

// ---------------- button: polled every 20 ms, 3 stable samples = debounced ----------------
// Short = fired on release (if the hold never fired). Hold = fired as soon as HOLD_UP_MS is reached.
// A short press waits DOUBLE_MS after release: a second press in that time makes it a double click.
enum Press { PR_NONE, PR_SHORT, PR_HOLD, PR_DOUBLE };
static uint8_t btnCnt = 0;
static bool btnDown = false, holdFired = false, shortPending = false, secondDown = false;
static uint32_t downAtMs = 0, shortAtMs = 0;

static Press pollButton(uint32_t ms) {
  bool raw = digitalRead(PIN_BTN) == btnActive;
  if (raw != btnDown) {
    if (++btnCnt >= 3) {
      btnDown = raw; btnCnt = 0;
      if (raw) {
        downAtMs = ms; holdFired = false;
        if (shortPending && ms - shortAtMs <= DOUBLE_MS) { shortPending = false; secondDown = true; }
      } else if (!holdFired) {
        if (secondDown) { secondDown = false; return PR_DOUBLE; }
        shortPending = true; shortAtMs = ms;
      }
    }
  } else btnCnt = 0;
  if (btnDown && !holdFired && ms - downAtMs >= HOLD_UP_MS) {
    holdFired = true; shortPending = secondDown = false;
    return PR_HOLD;
  }
  if (shortPending && !btnDown && ms - shortAtMs > DOUBLE_MS) { shortPending = false; return PR_SHORT; }
  return PR_NONE;
}

static void stopAlarm() { if (ringing) { ringing = false; buzzOff(); } }

void TaskUi(void*) {
  TickType_t last = xTaskGetTickCount();
  for (;;) {
    vTaskDelayUntil(&last, pdMS_TO_TICKS(20));
    uint32_t ms = millis();
    time_t now = timeValid() ? nowUtc() : 0;
    buzzTick();
    testTick(ms);
    static bool booted = false;
    if (!booted) { booted = true; BUZZ(P_AWAKE); }        // one pip at boot: the buzzer works

    Press pr = pollButton(ms);
    if (pr == PR_DOUBLE && sess != SS_UP_PENDING) pr = PR_SHORT;   // double click only means "send" after UP
    switch (pr) {
      case PR_DOUBLE:                                            // up for the day: end the night and send it now
        stopAlarm();
        Serial.println("[NIGHT] double click after UP: ending the night now");
        sessionEnd("NIGHT_END_BUTTON");
        BUZZ(P_SENT);
        break;
      case PR_SHORT:
        if (sess == SS_IDLE && ringing) { stopAlarm(); note("ALARM_OFF"); break; }   // no night running
        if (sess == SS_IDLE) {                                   // first press of the night = lights out
          sessionStart(now);
          probesOn = false; probeActive = false; bedAt = now ? now : 1;
          setLabel(LB_AWAKE_IN_BED, "BED");
          BUZZ(P_BED);
          break;
        }
        stopAlarm();
        if (sess == SS_UP_PENDING) {                             // back from the toilet: same night
          setSess(SS_RECORDING);
          probeActive = false;
          setLabel(LB_AWAKE_IN_BED, "BACK_IN_BED");
        } else if (probeActive) {
          probeActive = false;
          note("PROBE_OK");
        } else setLabel(LB_AWAKE_IN_BED, "AWAKE");
        bedAt = 0;
        probesOn = true;
        nextProbeMs = ms + PROBE_INTERVAL_S * 1000UL;
        BUZZ(P_AWAKE);
        break;
      case PR_HOLD:                                              // UP
        stopAlarm();
        probesOn = probeActive = false; bedAt = 0;
        if (sess != SS_IDLE) { setSess(SS_UP_PENDING); upAtMs = ms; prefs.putUInt("upat", (uint32_t)now); }
        setLabel(LB_UP, "UP");
        BUZZ(P_UP);
        break;
      default: break;
    }

    // out of bed and not back for UP_CONFIRM_MIN -> the night is over
    if (sess == SS_UP_PENDING && ms - upAtMs >= UP_CONFIRM_MIN * 60000UL) sessionEnd("NIGHT_END");
    if (endRequested) {
      endRequested = false;
      if (sess != SS_IDLE) sessionEnd("NIGHT_END_MANUAL");
      else Serial.println("[NIGHT] no night running (IDLE) — short press to start one first, nothing to send");
    }

    // lights out + 30 min with no other button -> asleep (assumed)
    if (bedAt && currentLabel(nullptr) == LB_AWAKE_IN_BED &&
        ((now && bedAt > 1 && now - bedAt >= ASLEEP_AFTER_BED_MIN * 60) )) {
      bedAt = 0;
      setLabel(LB_ASLEEP, "ASLEEP_ASSUMED");
    }

    // probes while awake in bed
    if (probesOn && !probeActive && currentLabel(nullptr) == LB_AWAKE_IN_BED && (int32_t)(ms - nextProbeMs) >= 0) {
      probeActive = true;
      probeDeadlineMs = ms + PROBE_WINDOW_S * 1000UL;
      if (!ringing) BUZZ(P_PROBE);
      note("PROBE");
    }
    if (probeActive && (int32_t)(ms - probeDeadlineMs) >= 0) {
      probeActive = probesOn = false;
      setLabel(LB_ASLEEP, "PROBE_MISS");
    }

    // alarm at the wake time, once a day, unless already up
    if (ALARM_ENABLE && now) {
      struct tm lt;
      localtime_r(&now, &lt);
      if (lt.tm_hour == wakeH && lt.tm_min == wakeM && lt.tm_yday != lastAlarmYday) {
        lastAlarmYday = lt.tm_yday;
        if (currentLabel(nullptr) != LB_UP) {
          ringing = true; ringStartMs = ms;
          buzz(P_ALARM, sizeof(P_ALARM) / sizeof(P_ALARM[0]), true);
          note("ALARM");
        }
      }
      if (ringing && ms - ringStartMs > ALARM_MAX_MIN * 60000UL) { stopAlarm(); note("ALARM_TIMEOUT"); }
    }

    // LED: short blink per saved row; fast blink while the flash file system is not mounted
    bool led = (int32_t)(ledPulseUntil - ms) > 0;
    if (!gFsOk) led = (ms / 125) % 2;
    digitalWrite(PIN_LED, led);
  }
}
