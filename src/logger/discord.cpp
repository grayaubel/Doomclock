// discord.cpp — when a night session ends, upload its whole CSV file to the Discord webhook
// (DISCORD_WEBHOOK_URL in include/secrets.h) as one message with a short summary.
//
// Finished nights wait in NVS (up to NIGHT_SLOTS), so a night is still sent after a reboot or a
// Wi-Fi outage. Retried every minute until Discord answers 2xx. Runs at the lowest priority on
// core 0: the TLS upload never delays sensing, the buttons or the flash writes.
// After Discord accepts a night (2xx) the file is deleted from flash to make room for the next.
//
// The file is streamed from flash in 2 KB chunks (it is ~0.5 MB for a night, Discord's
// webhook limit is 10 MB), first once to build the summary, then once into the upload.
#include "logger.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include "secrets.h"

#ifndef DISCORD_WEBHOOK_URL
#define DISCORD_WEBHOOK_URL ""
#endif

#define NIGHT_SLOTS     4
#define MAX_UPLOAD      (9500L * 1024L)    // stay under Discord's 10 MB attachment limit
#define CHUNK           2048

static Preferences np;
static SemaphoreHandle_t nmx;
static TaskHandle_t task = nullptr;
static uint8_t buf[CHUNK];

static bool webhookConfigured() {
  return strstr(DISCORD_WEBHOOK_URL, "/api/webhooks/") != nullptr && strstr(DISCORD_WEBHOOK_URL, "/xxx/") == nullptr;
}

// ---------------- queue of finished nights (NVS keys p0..p3) ----------------
void discordBegin() {
  nmx = xSemaphoreCreateMutex();
  np.begin("discord", false);
  int n = discordPendingNights();
  if (n) Serial.printf("[DISCORD] %d night file(s) still waiting to be sent\n", n);
  if (!webhookConfigured()) Serial.println("[DISCORD] DISCORD_WEBHOOK_URL not set in secrets.h — night files stay in flash only (serial ls / cat)");
}

void discordQueueNight(const char* path) {
  xSemaphoreTake(nmx, portMAX_DELAY);
  char k[4];
  int slot = -1;
  for (int i = 0; i < NIGHT_SLOTS && slot < 0; i++) {
    snprintf(k, sizeof(k), "p%d", i);
    if (!np.isKey(k)) slot = i;
  }
  if (slot < 0) {
    Serial.println("[DISCORD] send queue full — oldest waiting night dropped (still in flash)");
    slot = 0;
  }
  snprintf(k, sizeof(k), "p%d", slot);
  np.putString(k, path);
  xSemaphoreGive(nmx);
  Serial.printf("[DISCORD] queued %s\n", path);
  if (task) xTaskNotifyGive(task);
}

int discordPendingNights() {
  xSemaphoreTake(nmx, portMAX_DELAY);
  int n = 0;
  char k[4];
  for (int i = 0; i < NIGHT_SLOTS; i++) { snprintf(k, sizeof(k), "p%d", i); if (np.isKey(k)) n++; }
  xSemaphoreGive(nmx);
  return n;
}

static bool slotPath(int i, char* out, size_t cap) {
  char k[4];
  snprintf(k, sizeof(k), "p%d", i);
  xSemaphoreTake(nmx, portMAX_DELAY);
  bool has = np.isKey(k);
  if (has) np.getString(k, out, cap);
  xSemaphoreGive(nmx);
  return has;
}

static void clearSlot(int i) {
  char k[4];
  snprintf(k, sizeof(k), "p%d", i);
  xSemaphoreTake(nmx, portMAX_DELAY);
  np.remove(k);
  xSemaphoreGive(nmx);
}

// ---------------- summary: one pass over the file ----------------
// Row layout (record.cpp): timestamp,time_local,seq,label,...
static void fmtDur(char* out, size_t cap, uint32_t rows) {
  uint32_t min = rows * (DOOM_WINDOW_MS / 1000) / 60;
  snprintf(out, cap, "%luh %02lum", (unsigned long)(min / 60), (unsigned long)(min % 60));
}

static bool summarize(const char* path, long size, char* out, size_t cap) {
  uint32_t rows = 0, byLabel[4] = {0, 0, 0, 0};          // ASLEEP, AWAKE_IN_BED, UP, none
  char first[20] = "", last[20] = "";
  char line[160];
  size_t ln = 0;
  bool header = true;
  for (long off = 0; off < size;) {
    int n = storageReadChunk(path, (uint32_t)off, buf, CHUNK);
    if (n <= 0) return false;
    off += n;
    for (int i = 0; i < n; i++) {
      char c = (char)buf[i];
      if (c != '\n') { if (ln < sizeof(line) - 1) line[ln++] = c; continue; }
      line[ln] = 0;
      ln = 0;
      if (header) { header = false; continue; }
      // fields: 0 timestamp, 1 time_local, 2 seq, 3 label
      char* f[4] = {line, nullptr, nullptr, nullptr};
      int fi = 1;
      for (char* p = line; *p && fi < 4; p++) if (*p == ',') { *p = 0; f[fi++] = p + 1; }
      if (fi < 4) continue;
      char* lab = f[3];
      char* e = strchr(lab, ',');
      if (e) *e = 0;
      rows++;
      if (!strcmp(lab, "ASLEEP")) byLabel[0]++;
      else if (!strcmp(lab, "AWAKE_IN_BED")) byLabel[1]++;
      else if (!strcmp(lab, "UP")) byLabel[2]++;
      else byLabel[3]++;
      if (f[1][0]) {                                       // "2026-11-16T22:41:10+07:00" -> "2026-11-16 22:41"
        char t[20];
        snprintf(t, sizeof(t), "%.10s %.5s", f[1], f[1] + 11);
        if (!first[0]) strcpy(first, t);
        strcpy(last, t);
      }
    }
  }
  char a[16], w[16], u[16], x[16];
  fmtDur(a, sizeof(a), byLabel[0]); fmtDur(w, sizeof(w), byLabel[1]);
  fmtDur(u, sizeof(u), byLabel[2]); fmtDur(x, sizeof(x), byLabel[3]);
  snprintf(out, cap,
           "Night %s -> %s\n%lu rows (10 s each)\nASLEEP %s | AWAKE_IN_BED %s | UP %s | no label %s",
           first[0] ? first : "?", last[0] ? last : "?", (unsigned long)rows, a, w, u, x);
  return true;
}

// ---------------- upload: multipart/form-data, payload_json + files[0] ----------------
static bool writeAll(WiFiClientSecure& c, const uint8_t* p, size_t n) {
  uint32_t stall = millis();
  while (n) {
    size_t k = c.write(p, n);
    if (k) { p += k; n -= k; stall = millis(); continue; }
    if (!c.connected() || millis() - stall > 15000) return false;
    vTaskDelay(pdMS_TO_TICKS(20));
  }
  return true;
}
static bool writeStr(WiFiClientSecure& c, const String& s) { return writeAll(c, (const uint8_t*)s.c_str(), s.length()); }

static String jsonEscape(const char* s) {
  String o;
  for (; *s; s++) {
    if (*s == '"' || *s == '\\') { o += '\\'; o += *s; }
    else if (*s == '\n') o += "\\n";
    else if ((uint8_t)*s >= 0x20) o += *s;
  }
  return o;
}

static int upload(const char* path, long size, const char* text) {
  // https://discord.com/api/webhooks/<id>/<token> -> host + path
  const char* url = DISCORD_WEBHOOK_URL;
  const char* h = strstr(url, "://");
  h = h ? h + 3 : url;
  const char* slash = strchr(h, '/');
  if (!slash) return -1;
  String host(h, slash - h);
  const char* fname = path[0] == '/' ? path + 1 : path;

  static const char* B = "----doomclockNightFile7MA4YWxkTrZu0gW";
  String head = String("--") + B + "\r\n"
                "Content-Disposition: form-data; name=\"payload_json\"\r\n"
                "Content-Type: application/json\r\n\r\n"
                "{\"content\":\"" + jsonEscape(text) + "\"}\r\n"
                "--" + B + "\r\n"
                "Content-Disposition: form-data; name=\"files[0]\"; filename=\"" + fname + "\"\r\n"
                "Content-Type: text/csv\r\n\r\n";
  String tail = String("\r\n--") + B + "--\r\n";
  unsigned long len = head.length() + (unsigned long)size + tail.length();

  WiFiClientSecure c;
#ifdef DISCORD_ROOT_CA
  c.setCACert(DISCORD_ROOT_CA);
#else
  c.setInsecure();
#endif
  c.setHandshakeTimeout(20);
  if (!c.connect(host.c_str(), 443)) {
    char err[100] = "";
    c.lastError(err, sizeof(err));
    Serial.printf("[DISCORD] connect to %s failed: %s (free heap %u)\n", host.c_str(), err, (unsigned)ESP.getFreeHeap());
    return -1;
  }

  String req = String("POST ") + slash + " HTTP/1.1\r\n"
               "Host: " + host + "\r\n"
               "User-Agent: doomclock-logger\r\n"
               "Content-Type: multipart/form-data; boundary=" + B + "\r\n"
               "Content-Length: " + String(len) + "\r\n"
               "Connection: close\r\n\r\n";
  bool ok = writeStr(c, req) && writeStr(c, head);
  for (long off = 0; ok && off < size;) {
    int n = storageReadChunk(path, (uint32_t)off, buf, CHUNK);
    if (n <= 0) { Serial.println("[DISCORD] flash read failed during upload"); ok = false; break; }
    ok = writeAll(c, buf, n);
    off += n;
  }
  ok = ok && writeStr(c, tail);
  if (!ok) { c.stop(); Serial.println("[DISCORD] upload interrupted"); return -1; }

  uint32_t t0 = millis();
  while (!c.available() && c.connected() && millis() - t0 < 20000) vTaskDelay(pdMS_TO_TICKS(50));
  String status = c.readStringUntil('\n');                 // "HTTP/1.1 200 OK"
  status.trim();
  Serial.printf("[DISCORD] reply: %s\n", status.length() ? status.c_str() : "(none — timed out)");
  c.stop();
  int code = status.length() > 12 ? status.substring(9, 12).toInt() : -1;
  return code;
}

// ---------------- task ----------------
void TaskDiscord(void*) {
  task = xTaskGetCurrentTaskHandle();
  xTaskNotifyGive(task);                                  // first pass right away (nights left from before a reboot)
  static char path[32], text[300];
  for (;;) {
    ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(60000));      // woken by a finished night, else retry every minute
    int waiting = discordPendingNights();
    if (!waiting) continue;
    if (!webhookConfigured()) { Serial.printf("[DISCORD] %d night(s) waiting, but DISCORD_WEBHOOK_URL is not set\n", waiting); continue; }
    if (WiFi.status() != WL_CONNECTED) { Serial.printf("[DISCORD] %d night(s) waiting for Wi-Fi (retry every minute)\n", waiting); continue; }
    for (int i = 0; i < NIGHT_SLOTS; i++) {
      if (!slotPath(i, path, sizeof(path))) continue;
      if (!gFsOk) { Serial.println("[DISCORD] flash not mounted"); break; }
      long size = storageFileSize(path);
      if (size < 0) {
        Serial.printf("[DISCORD] %s not in flash — dropped from the send queue\n", path);
        clearSlot(i);
        continue;
      }
      if (!summarize(path, size, text, sizeof(text))) { Serial.printf("[DISCORD] could not read %s, retry in a minute\n", path); break; }
      if (size > MAX_UPLOAD) {
        strncat(text, "\n(file too big for Discord — it stays in flash, get it with serial cat)", sizeof(text) - strlen(text) - 1);
        size = 0;
      }
      Serial.printf("[DISCORD] sending %s (%ld bytes)...\n", path, size);
      int code = upload(path, size, text);
      Serial.printf("[DISCORD] HTTP %d\n", code);
      if (code >= 200 && code < 300) {
        if (size > 0) storageRemove(path);                // sent: free the flash for the next night
        clearSlot(i);
        continue;
      }
      if (code >= 400 && code < 500 && code != 429) {     // rejected (bad webhook / too big): retrying won't help
        Serial.printf("[DISCORD] %s rejected — kept in flash, removed from the send queue\n", path);
        clearSlot(i);
        continue;
      }
      break;                                              // network / rate limit: try again in a minute
    }
  }
}
