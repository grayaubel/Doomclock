// logger.h — shared declarations for the data-collection logger.
//
// Tasks:
//   TaskSense prio 3 core 1  MPU6050 25 Hz + VL53L0X 5 Hz + BH1750 1 Hz -> one 10 s window
//   TaskLog   prio 2 core 1  window + current label -> flash row (+ JSON for NETPIE)
//   TaskUi    prio 2 core 1  button (short / hold), buzzer, probes, alarm, LED (20 ms tick)
//   TaskCloud prio 1 core 0  Wi-Fi, NETPIE MQTT (live view only), NTP
//   TaskDiscord prio 0 core 0  uploads each finished night file to Discord
//
// Night session (labels.cpp): IDLE --short press--> RECORDING --hold (UP)--> UP_PENDING
//   UP_PENDING --short press--> RECORDING (only out of bed for a while)
//   UP_PENDING --UP_CONFIRM_MIN without returning--> close the file, send it to Discord, IDLE
// Rows are saved to flash (LittleFS) only while RECORDING / UP_PENDING; NETPIE gets them all the time.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <time.h>
#include "config.h"
#include "doom_protocol.h"     // BedPacket: same window features as the bed node

struct Window {
  BedPacket p;                 // feature window (only the sensor fields are used)
  time_t tEnd;                 // UTC at window end, 0 = clock unknown
  float lux;                   // mean of the window, NAN if no BH1750
};

enum Label : int8_t { LB_UNKNOWN = -1, LB_ASLEEP = 0, LB_AWAKE_IN_BED = 1, LB_UP = 2 };
const char* labelName(Label l);           // "ASLEEP" / "AWAKE_IN_BED" / "UP" / ""

extern SemaphoreHandle_t gBoxI2c;         // box bus (BH1750, DS3231)
extern QueueHandle_t gWindowQ;            // TaskSense -> TaskLog
extern QueueHandle_t gCloudQ;             // JSON lines -> TaskCloud
struct CloudMsg { char json[900]; };

// sense.cpp
void senseBegin();
void TaskSense(void*);
extern volatile bool gTofLive;            // serial 't': print every ToF reading
extern bool gImuOk, gTofOk, gLuxOk;

// labels.cpp
void labelsBegin();
void TaskUi(void*);
Label currentLabel(bool* probeActive);
float wakeRelMinutes(time_t t);           // minutes after this night's wake time (negative before)
void setWakeTime(int h, int m);
void labelsPrintStatus();
void ledPulse();                          // called after a row is saved
void sessionRestore();                    // after storageBegin(): continue a night cut by a reboot
bool sessionRecording();                  // rows go to the night file
const char* sessionName();                // "IDLE" / "RECORDING" / "UP_PENDING"
void sessionEndNow();                     // serial "e": end the night now and send it
void buzzerTest();                        // serial "b": play every sound once
void buzzerRawTest();                     // serial "bz": square wave by hand, no LEDC

// storage.cpp
void storageBegin();
bool storageWriteWindow(const Window& w, Label lb, bool probe, float wakeRel);
void storageWriteEvent(const char* event, Label lb);
void storageStartSession(time_t t);       // new /night_YYYYMMDD_HHMM.csv
void storageResumeSession(const char* path);
bool storageEndSession(char* pathOut, size_t cap);   // false if no session was running
void storageSessionPath(char* out, size_t cap);      // "" when not recording
long storageFileSize(const char* path);   // -1 if missing
int storageReadChunk(const char* path, uint32_t offset, uint8_t* buf, size_t cap);
time_t storageLastRowTime(const char* path);   // epoch s of the last row, 0 if unknown
void storageRemove(const char* path);     // after Discord accepted it (never the running session)
void storageList();                       // serial "ls"
void storageDump(const char* path);       // serial "cat /night_....csv"
extern volatile bool gFsOk;
extern volatile uint32_t gRowsSaved, gRowsFailed;

// record.cpp: one row, written as CSV (flash) or JSON (NETPIE) with the gateway's field names
size_t recordCsvHeader(char* out, size_t cap);
size_t recordCsv(char* out, size_t cap, const Window& w, Label lb, bool probe, float wakeRel);
size_t recordJson(char* out, size_t cap, const Window& w, Label lb, bool probe, float wakeRel);
size_t eventJson(char* out, size_t cap, time_t t, const char* event, Label lb);

// cloud.cpp
void cloudBegin();
void TaskCloud(void*);
void cloudPost(const char* json);        // non-blocking, dropped when offline / queue full
extern volatile bool gCloudOk;

// discord.cpp
void discordBegin();
void TaskDiscord(void*);
void discordQueueNight(const char* path); // kept in NVS until Discord accepts it
int discordPendingNights();

// timekeeping.cpp
void clockBegin(bool rtcBusOk);
void clockService();
bool timeValid();
time_t nowUtc();
void isoLocal(time_t t, char* out, size_t cap);
