// settings.cpp — the alarm (one wake time, every day), sleep goal and data mode, kept in NVS.
// The alarm is set with the knob on the clock screen (app.cpp); the rest on the touch Settings screen.
#include "shared.h"
#include <Preferences.h>

Settings gSettings;
static Preferences prefs;

void settingsBegin() {
  prefs.begin("dcset", false);
  memset(&gSettings, 0, sizeof(gSettings));
  if (prefs.getBytesLength("s") == sizeof(Settings)) prefs.getBytes("s", &gSettings, sizeof(Settings));
  if (gSettings.magic != SETTINGS_MAGIC || gSettings.wakeHour > 23 || gSettings.wakeMinute > 59) {
    gSettings = {};                              // first boot, or the old 7-day layout: defaults
    gSettings.wakeHour = 7;
    gSettings.wakeMinute = 0;
    gSettings.sleepGoalMin = 8 * 60;
  }
}

void settingsSave() {
  gSettings.magic = SETTINGS_MAGIC;
  prefs.putBytes("s", &gSettings, sizeof(Settings));
}

time_t nextWake(time_t now) {
  struct tm lt;
  localtime_r(&now, &lt);
  lt.tm_hour = gSettings.wakeHour;
  lt.tm_min = gSettings.wakeMinute;
  lt.tm_sec = 0;
  lt.tm_isdst = -1;
  time_t w = mktime(&lt);
  if (w <= now) w += 24 * 3600;                  // Asia/Bangkok: no DST, a day is always 24 h
  return w;
}
