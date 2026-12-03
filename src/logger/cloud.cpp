// cloud.cpp — Wi-Fi + NETPIE MQTT over TLS, live view only (same connection logic as
// src/gateway/cloud.cpp). No offline queue: the flash already keeps every night row, so when the
// network is down rows are simply not published.
// Credentials: LOGGER_MQTT_CLIENT_ID / _TOKEN / _SECRET in include/secrets.h — a NETPIE device of
// its own (sharing the gateway's key makes the two kick each other off). Without them the logger
// still records to flash and uses Wi-Fi only for NTP.
#include "logger.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include "secrets.h"

#if defined(LOGGER_MQTT_CLIENT_ID) && defined(LOGGER_MQTT_TOKEN) && defined(LOGGER_MQTT_SECRET)
#define HAVE_NETPIE 1
#else
#define HAVE_NETPIE 0
#endif

static WiFiClientSecure tls;
static PubSubClient mqtt(tls);
volatile bool gCloudOk = false;

void cloudPost(const char* json) {
  if (!HAVE_NETPIE || !gCloudQ) return;
  CloudMsg m;
  strncpy(m.json, json, sizeof(m.json) - 1);
  m.json[sizeof(m.json) - 1] = 0;
  xQueueSend(gCloudQ, &m, 0);              // full / offline: dropped, the night file has it
}

void cloudBegin() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
#ifdef NETPIE_ROOT_CA
  tls.setCACert(NETPIE_ROOT_CA);
#else
  tls.setInsecure();
#endif
  tls.setHandshakeTimeout(15);
  mqtt.setServer(MQTT_SERVER, MQTT_PORT);
  mqtt.setBufferSize(1024);
  mqtt.setKeepAlive(30);
  mqtt.setSocketTimeout(5);
  Serial.printf("[CLOUD] Wi-Fi \"%s\", NETPIE %s\n", WIFI_SSID,
                HAVE_NETPIE ? "on" : "OFF (add LOGGER_MQTT_* to secrets.h) — flash + Discord only");
}

void TaskCloud(void*) {
  uint32_t lastWifiTry = millis(), lastMqttTry = 0;
  for (;;) {
    uint32_t now = millis();
    if (WiFi.status() != WL_CONNECTED) {
      if (now - lastWifiTry > 15000) {
        lastWifiTry = now;
        WiFi.disconnect();
        WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
      }
    }
#if HAVE_NETPIE
    else if (!mqtt.connected() && now - lastMqttTry > 5000) {
      lastMqttTry = now;
      if (mqtt.connect(LOGGER_MQTT_CLIENT_ID, LOGGER_MQTT_TOKEN, LOGGER_MQTT_SECRET)) Serial.println("[CLOUD] NETPIE connected");
      else Serial.printf("[CLOUD] NETPIE connect failed, state %d\n", mqtt.state());
    }
    mqtt.loop();
    gCloudOk = WiFi.status() == WL_CONNECTED && mqtt.connected();
    CloudMsg m;
    while (xQueueReceive(gCloudQ, &m, 0) == pdTRUE)
      if (gCloudOk) mqtt.publish(MQTT_TOPIC, m.json);
#endif
    clockService();                         // NTP -> DS3231
    vTaskDelay(pdMS_TO_TICKS(50));
  }
}
