// storage.cpp — the night files live in the ESP32's own flash (LittleFS, ~1.9 MB with no_ota.csv).
// No SD card: Discord is where the nights end up, the flash only holds them until they are sent.
//   /night_YYYYMMDD_HHMM.csv  one file per night session (BED -> confirmed up), one row per 10 s
//                             window; the name is the local time the session started. When the
//                             session ends, discord.cpp uploads the whole file and then deletes it.
//   /ev_YYYYMMDD.csv          button presses / probes / alarm / session start+end, for checking the
//                             labels afterwards (date = the evening the night started; rolls at noon)
// Every row is open-append-close, so pulling the power loses at most the row being written.
// A night is ~0.5 MB, so the flash holds about 3. When a new night starts with less than
// FS_RESERVE free, the oldest files are deleted (unsent nights included — a warning is printed).
// Files can also be pulled over USB: serial "ls" and "cat /night_....csv" (main.cpp).
#include "logger.h"
#include <LittleFS.h>

#define FS_RESERVE (700L * 1024L)       // free space wanted at the start of a night

volatile bool gFsOk = false;
volatile uint32_t gRowsSaved = 0, gRowsFailed = 0;
static SemaphoreHandle_t fsMx;
static char sessPath[32] = "";          // file of the session being recorded, "" = not recording

static long freeBytes() { return (long)(LittleFS.totalBytes() - LittleFS.usedBytes()); }

void storageBegin() {
  fsMx = xSemaphoreCreateMutex();
  gFsOk = LittleFS.begin(true);         // true: format on first boot / after a partition change
  if (gFsOk) Serial.printf("[FS] flash ok, %ld KB free of %lu KB\n", freeBytes() / 1024, (unsigned long)(LittleFS.totalBytes() / 1024));
  else Serial.println("[FS] LittleFS mount FAILED — check board_build.partitions = no_ota.csv");
}

// "/ev_20261116.csv": the date of (t - NIGHT_ROLL_HOUR), local time. Time unknown -> /ev_unknown.csv
static void eventFileName(char* out, size_t cap, time_t t) {
  if (!t) { snprintf(out, cap, "/ev_unknown.csv"); return; }
  time_t base = t - NIGHT_ROLL_HOUR * 3600;
  struct tm lt;
  localtime_r(&base, &lt);
  snprintf(out, cap, "/ev_%04d%02d%02d.csv", lt.tm_year + 1900, lt.tm_mon + 1, lt.tm_mday);
}

static bool appendLine(const char* path, const char* header, const char* line) {
  bool fresh = !LittleFS.exists(path);
  File f = LittleFS.open(path, FILE_APPEND);
  if (!f) return false;
  if (fresh && header) f.println(header);
  size_t n = f.println(line);
  f.close();
  return n > 0;
}

// Deletes the file with the oldest last-write time (never the running session). false = nothing left.
static bool deleteOldest() {
  File root = LittleFS.open("/");
  if (!root) return false;
  char oldest[40] = "";
  time_t oldestT = 0;
  for (File f = root.openNextFile(); f; f = root.openNextFile()) {
    char p[40];
    snprintf(p, sizeof(p), "%s%s", f.name()[0] == '/' ? "" : "/", f.name());
    time_t t = f.getLastWrite();
    bool dir = f.isDirectory();
    f.close();
    if (dir || !strcmp(p, sessPath)) continue;
    if (!oldest[0] || t < oldestT) { strcpy(oldest, p); oldestT = t; }
  }
  root.close();
  if (!oldest[0]) return false;
  Serial.printf("[FS] flash low — deleted %s%s\n", oldest,
                strncmp(oldest, "/night_", 7) == 0 ? " (WARNING: night file; if it was never sent it is lost)" : "");
  LittleFS.remove(oldest);
  return true;
}

// ---------------- night sessions ----------------
void storageStartSession(time_t t) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  if (t) {
    struct tm lt;
    localtime_r(&t, &lt);
    snprintf(sessPath, sizeof(sessPath), "/night_%04d%02d%02d_%02d%02d.csv", lt.tm_year + 1900, lt.tm_mon + 1,
             lt.tm_mday, lt.tm_hour, lt.tm_min);
  } else {
    snprintf(sessPath, sizeof(sessPath), "/night_unknown_%08lx.csv", (unsigned long)esp_random());
  }
  if (gFsOk) while (freeBytes() < FS_RESERVE && deleteOldest()) {}
  long fb = gFsOk ? freeBytes() : 0;
  xSemaphoreGive(fsMx);
  Serial.printf("[FS] night session started: %s (%ld KB free)\n", sessPath, fb / 1024);
}

void storageResumeSession(const char* path) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  strncpy(sessPath, path, sizeof(sessPath) - 1);
  sessPath[sizeof(sessPath) - 1] = 0;
  xSemaphoreGive(fsMx);
  Serial.printf("[FS] night session resumed after reboot: %s\n", sessPath);
}

bool storageEndSession(char* pathOut, size_t cap) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  bool had = sessPath[0] != 0;
  if (had) { strncpy(pathOut, sessPath, cap - 1); pathOut[cap - 1] = 0; }
  sessPath[0] = 0;
  xSemaphoreGive(fsMx);
  return had;
}

void storageSessionPath(char* out, size_t cap) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  strncpy(out, sessPath, cap - 1);
  out[cap - 1] = 0;
  xSemaphoreGive(fsMx);
}

// Adds the window to the session file (when a session is running). true = row saved.
bool storageWriteWindow(const Window& w, Label lb, bool probe, float wakeRel) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  bool ok = false;
  if (sessPath[0] && gFsOk) {
    static char head[700], line[400];
    recordCsvHeader(head, sizeof(head));
    recordCsv(line, sizeof(line), w, lb, probe, wakeRel);
    ok = appendLine(sessPath, head, line);
    if (ok) gRowsSaved++;
    else { gRowsFailed++; Serial.printf("[FS] write failed (flash full? %ld KB free)\n", freeBytes() / 1024); }
  }
  xSemaphoreGive(fsMx);
  return ok;
}

void storageWriteEvent(const char* event, Label lb) {
  time_t t = timeValid() ? nowUtc() : 0;
  char path[32], ts[32] = "", line[160];
  eventFileName(path, sizeof(path), t);
  if (t) isoLocal(t, ts, sizeof(ts));
  snprintf(line, sizeof(line), "%llu,%s,%s,%s", (unsigned long long)t * 1000ULL, ts, event, labelName(lb));
  xSemaphoreTake(fsMx, portMAX_DELAY);
  if (gFsOk) appendLine(path, "timestamp,time_local,event,label", line);
  xSemaphoreGive(fsMx);
}

// ---------------- reading a finished night back (Discord upload, serial dump) ----------------
long storageFileSize(const char* path) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  long n = -1;
  if (gFsOk && LittleFS.exists(path)) {
    File f = LittleFS.open(path, FILE_READ);
    if (f) { n = (long)f.size(); f.close(); }
  }
  xSemaphoreGive(fsMx);
  return n;
}

// Reads up to cap bytes at offset. The mutex is held for this chunk only, so the buttons and
// the event log are never blocked for the length of an upload. Returns bytes read, -1 on error.
int storageReadChunk(const char* path, uint32_t offset, uint8_t* buf, size_t cap) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  int n = -1;
  if (gFsOk) {
    File f = LittleFS.open(path, FILE_READ);
    if (f) {
      if (f.seek(offset)) n = f.read(buf, cap);
      f.close();
    }
  }
  xSemaphoreGive(fsMx);
  return n;
}

// Time of the last row in a night file (its first column, epoch ms), 0 if unknown.
time_t storageLastRowTime(const char* path) {
  long size = storageFileSize(path);
  if (size <= 0) return 0;
  static char tail[513];
  uint32_t off = size > 512 ? (uint32_t)(size - 512) : 0;
  int n = storageReadChunk(path, off, (uint8_t*)tail, 512);
  if (n <= 0) return 0;
  tail[n] = 0;
  while (n > 0 && (tail[n - 1] == '\n' || tail[n - 1] == '\r')) tail[--n] = 0;   // drop the final newline
  char* line = strrchr(tail, '\n');
  line = line ? line + 1 : tail;
  unsigned long long ms = strtoull(line, nullptr, 10);
  return ms > 1700000000000ULL ? (time_t)(ms / 1000ULL) : 0;   // header or empty timestamp -> 0
}

void storageRemove(const char* path) {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  if (gFsOk && strcmp(path, sessPath) != 0) LittleFS.remove(path);
  xSemaphoreGive(fsMx);
}

// serial "ls"
void storageList() {
  xSemaphoreTake(fsMx, portMAX_DELAY);
  if (gFsOk) {
    File root = LittleFS.open("/");
    for (File f = root.openNextFile(); f; f = root.openNextFile()) {
      Serial.printf("  %-34s %7lu bytes\n", f.name(), (unsigned long)f.size());
      f.close();
    }
    root.close();
    Serial.printf("  %ld KB free of %lu KB\n", freeBytes() / 1024, (unsigned long)(LittleFS.totalBytes() / 1024));
  } else Serial.println("[FS] not mounted");
  xSemaphoreGive(fsMx);
}

// serial "cat /path": prints the file between marker lines, so it can be copied out of the monitor
void storageDump(const char* path) {
  long size = storageFileSize(path);
  if (size < 0) { Serial.printf("[FS] %s not found (try ls)\n", path); return; }
  static uint8_t b[512];
  Serial.printf("----- BEGIN %s (%ld bytes) -----\n", path, size);
  for (long off = 0; off < size;) {
    int n = storageReadChunk(path, (uint32_t)off, b, sizeof(b));
    if (n <= 0) break;
    Serial.write(b, n);
    off += n;
  }
  Serial.printf("----- END %s -----\n", path);
}
