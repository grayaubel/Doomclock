/*
 * Doomclock — DATA-COLLECTION LOGGER (branch data_collection)
 *
 * One ESP32 DevKit V1 in a bedside box records labelled sleep data for training the AI:
 *   bed:  MPU6050 on the mattress (under the sheet, at the torso) + VL53L0X above the bed,
 *         both on a 1-2 m cable (own I2C bus, 100 kHz)
 *   box:  BH1750 (room light), DS3231 (time without Wi-Fi), passive buzzer,
 *         one button (short = in bed / awake, hold = UP)
 *   out:  /night_YYYYMMDD_HHMM.csv in the ESP32's flash (LittleFS), one file per night, sent whole
 *         to Discord once the night is over (UP + 30 min away), then deleted; NETPIE (live view)
 * Rows use the gateway's field names, so tools/ai/train.py reads the night files directly:
 *   python3 tools/ai/train.py ~/Downloads/night_*.csv
 *
 * Serial: s = status   t = live ToF readings on/off (aim the sensor)
 *         W07:30 = wake time (every day)   e = end the night now and send it
 *         ls = files in flash   cat /night_....csv = print a file (copy it out of the monitor)
 */
#include "logger.h"

SemaphoreHandle_t gBoxI2c;

static const char* HELP =
    "Commands: s = status, t = live ToF, W07:30 = wake time (alarm test: set it to the next minute),\n"
    "          e = end the night now and send the file to Discord,\n"
    "          ls = files in flash, cat /night_....csv = print a file, b = buzzer test";
QueueHandle_t gWindowQ, gCloudQ;

static void scanBus(TwoWire& w, const char* name, const char* expect) {
  Serial.printf("[I2C] %s:", name);
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) {
    w.beginTransmission(a);
    if (w.endTransmission() == 0) { Serial.printf(" 0x%02X", a); n++; }
  }
  Serial.printf("%s  (expected %s)\n", n ? "" : " nothing", expect);
}

static void TaskLog(void*) {
  Window w;
  for (;;) {
    if (xQueueReceive(gWindowQ, &w, portMAX_DELAY) != pdTRUE) continue;
    bool probe;
    Label lb = currentLabel(&probe);
    float rel = wakeRelMinutes(w.tEnd);
    if (sessionRecording() && !w.tEnd)
      Serial.println("[LOG] WARNING: clock unknown — row saved without a timestamp (train.py will skip it)");
    if (storageWriteWindow(w, lb, probe, rel)) ledPulse();     // saves only during a night session
    static char json[900];
    recordJson(json, sizeof(json), w, lb, probe, rel);
    cloudPost(json);
  }
}

static void printStatus() {
  Serial.printf("[STAT] IMU %s, ToF %s, lux %s, flash %s (saved %lu, failed %lu), cloud %s, time %s\n",
                gImuOk ? "ok" : "MISSING", gTofOk ? "ok" : "MISSING", gLuxOk ? "ok" : "MISSING",
                gFsOk ? "ok" : "MISSING", (unsigned long)gRowsSaved, (unsigned long)gRowsFailed,
                gCloudOk ? "ok" : "down", timeValid() ? "valid" : "unknown");
  if (timeValid()) {
    char ts[32];
    isoLocal(nowUtc(), ts, sizeof(ts));
    Serial.printf("[STAT] now %s, wake_rel %.1f min\n", ts, wakeRelMinutes(nowUtc()));
  }
  labelsPrintStatus();
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== Doomclock data-collection logger ===");

  gBoxI2c = xSemaphoreCreateMutex();
  gWindowQ = xQueueCreate(6, sizeof(Window));
  gCloudQ = xQueueCreate(4, sizeof(CloudMsg));

  Wire.begin(PIN_SDA, PIN_SCL, 400000);
  Wire.setTimeOut(20);
  Wire1.begin(PIN_BED_SDA, PIN_BED_SCL, BED_I2C_HZ);
  Wire1.setTimeOut(20);
  scanBus(Wire, "box bus (21/22)", "BH1750 0x23, DS3231 0x68 + EEPROM 0x57");
  scanBus(Wire1, "bed bus (32/33)", "MPU6050 0x68, VL53L0X 0x29");

  labelsBegin();
  clockBegin(true);
  storageBegin();
  discordBegin();              // before sessionRestore(): it may end a night and queue it
  sessionRestore();
  senseBegin();
  cloudBegin();

  xTaskCreatePinnedToCore(TaskSense, "sense", 4096, nullptr, 3, nullptr, 1);
  xTaskCreatePinnedToCore(TaskLog,   "log",   8192, nullptr, 2, nullptr, 1);
  xTaskCreatePinnedToCore(TaskUi,    "ui",    4096, nullptr, 2, nullptr, 1);
  xTaskCreatePinnedToCore(TaskCloud, "cloud", 8192, nullptr, 1, nullptr, 0);
  xTaskCreatePinnedToCore(TaskDiscord, "discord", 10240, nullptr, 0, nullptr, 0);
  Serial.println(HELP);
}

void loop() {
  // Collect characters until Enter (CR or LF), echoing them: the PlatformIO monitor sends each key
  // as it is typed and shows nothing, so a timeout-based read would split slow typing in pieces.
  static String buf;
  bool done = false;
  while (Serial.available() && !done) {
    char c = (char)Serial.read();
    if (c == '\r' || c == '\n') { if (buf.length()) done = true; }
    else if (c == 8 || c == 127) { if (buf.length()) { buf.remove(buf.length() - 1); Serial.print("\b \b"); } }
    else if (buf.length() < 80) { buf += c; Serial.print(c); }
  }
  if (done) {
    Serial.println();
    String line = buf;
    buf = "";
    line.trim();
    line.replace("w", "W");                      // w07:30 works too
    int h, m;
    if (line == "s") printStatus();
    else if (line == "e") sessionEndNow();
    else if (line == "b") buzzerTest();
    else if (line == "bz") buzzerRawTest();
    else if (line == "ls") storageList();
    else if (line.startsWith("cat ")) storageDump(line.c_str() + 4);
    else if (line == "t") { gTofLive = !gTofLive; Serial.printf("[TOF] live %s\n", gTofLive ? "on" : "off"); }
    else if (line.startsWith("W") && sscanf(line.c_str() + 1, "%d:%d", &h, &m) == 2 && h >= 0 && h < 24 && m >= 0 && m < 60)
      setWakeTime(h, m);
    else if (line.length()) Serial.println(HELP);
  }
  vTaskDelay(pdMS_TO_TICKS(50));
}
