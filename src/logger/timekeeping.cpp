// timekeeping.cpp — copy of src/gateway/timekeeping.cpp for the logger: the ESP32 clock (UTC),
// seeded from the DS3231 (stores UTC) or, on the first boot of a new firmware, from the build
// time; NTP corrects it whenever Wi-Fi is up and writes the result back to the DS3231.
#include "logger.h"
#include <RTClib.h>
#include <Preferences.h>
#include <sys/time.h>
#include "esp_sntp.h"
#include "build_time.h"                      // BUILD_UNIX, written by scripts/build_time.py on every build

#define UPLOAD_LAG_S 20

static RTC_DS3231 rtc;
static bool rtcOk = false;
static volatile bool ntpFresh = false;

static void onNtpSync(struct timeval*) { ntpFresh = true; }

void clockBegin(bool busOk) {
  setenv("TZ", "ICT-7", 1);                  // Asia/Bangkok, no DST
  tzset();
  rtcOk = busOk && rtc.begin(&Wire);
  time_t rtcT = 0;
  if (rtcOk && !rtc.lostPower()) {
    DateTime d = rtc.now();
    if (d.year() >= 2024) rtcT = (time_t)d.unixtime();
  }

  Preferences tp;
  tp.begin("time", false);
  bool firstBoot = tp.getULong("build", 0) != BUILD_UNIX;
  if (firstBoot) tp.putULong("build", BUILD_UNIX);
  tp.end();
  time_t buildT = (time_t)BUILD_UNIX + UPLOAD_LAG_S;
  if (firstBoot && rtcT < buildT) {
    struct timeval tv = {buildT, 0};
    settimeofday(&tv, nullptr);
    if (rtcOk) rtc.adjust(DateTime((uint32_t)buildT));
    Serial.println("[TIME] first boot of this firmware: clock set from build time — NTP will fine-tune it");
  } else if (rtcT) {
    struct timeval tv = {rtcT, 0};
    settimeofday(&tv, nullptr);
  }
  sntp_set_time_sync_notification_cb(onNtpSync);
  configTzTime("ICT-7", "pool.ntp.org", "time.google.com");
  Serial.printf("[TIME] DS3231 %s, clock %s\n", rtcOk ? "ok" : "NOT FOUND (time lost on power-off without Wi-Fi!)",
                timeValid() ? "valid" : "unknown until NTP");
}

void clockService() {
  if (!ntpFresh) return;
  ntpFresh = false;
  if (rtcOk && timeValid() && xSemaphoreTake(gBoxI2c, pdMS_TO_TICKS(500)) == pdTRUE) {
    rtc.adjust(DateTime((uint32_t)time(nullptr)));
    xSemaphoreGive(gBoxI2c);
    Serial.println("[TIME] NTP sync -> DS3231 updated");
  }
}

bool timeValid() { return time(nullptr) > 1700000000; }
time_t nowUtc() { return time(nullptr); }

void isoLocal(time_t t, char* out, size_t cap) {
  struct tm lt;
  localtime_r(&t, &lt);
  strftime(out, cap, "%Y-%m-%dT%H:%M:%S+07:00", &lt);
}
