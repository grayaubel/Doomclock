// config.h — data-collection logger: one ESP32, sensors + flash (LittleFS) + NETPIE, labels from 1 button.
#pragma once

// ---------------- pins (ESP32 DevKit V1) ----------------
// Box bus (short wires, 400 kHz): BH1750 0x23, DS3231 0x68
#define PIN_SDA            21
#define PIN_SCL            22
// Bed bus (1-2 m cable, 100 kHz): MPU6050 0x68, VL53L0X 0x29.
// A separate bus keeps the long cable away from the box sensors and avoids the
// MPU6050 / DS3231 address clash (both 0x68).
#define PIN_BED_SDA        32
#define PIN_BED_SCL        33
#define BED_I2C_HZ         100000
#define PIN_BUZZER         13     // passive buzzer (LEDC)
// Buzzer loudness = PWM duty out of 1023 (512 = loudest). Raise if you can't hear it (e.g. with a
// 220-330 ohm series resistor). Serial "b" plays every sound at these levels.
#define BZ_VOL_PRESS       300    // button feedback
#define BZ_VOL_PROBE       80     // "still awake?" probe: soft, but you must hear it lying down
#define BZ_VOL_ALARM       512
#define PIN_BTN            25     // one button (KY-004 module: S -> 25, + -> 3V3, - -> GND; never 5V).
                                  // Active level is read at boot, so LOW- and HIGH-when-pressed modules both work.
#define HOLD_UP_MS         1500   // hold this long = UP (a beep says it registered; let go after it)
#define DOUBLE_MS          450    // second press within this after a release = double click (after UP: send now)
#define PIN_LED            2      // on-board LED: blink = row saved, fast blink = flash (LittleFS) problem

// ---------------- sensing ----------------
#define MOVE_JERK_MG       20.0f  // same thresholds as the bed node
#define MOVE_GYRO_DPS      3.0f

// ---------------- labelling (same rules as the gateway's data mode) ----------------
#define ASLEEP_AFTER_BED_MIN 30   // BED pressed and nothing else for 30 min -> ASLEEP (assumed)
#define PROBE_INTERVAL_S   240    // after AWAKE, ask again every 4 min ...
#define PROBE_WINDOW_S     30     // ... 30 s to press AWAKE, otherwise ASLEEP
#define ALARM_ENABLE       0      // 1 = buzzer rings at the wake time until pressed. 0: phone alarm instead (W still sets wake_rel_min)
#define ALARM_MAX_MIN      10     // give up ringing after this long
#define DEFAULT_WAKE_H     7      // wake time for every day until set with serial "W07:30"
#define DEFAULT_WAKE_M     0
#define UP_CONFIRM_MIN     30     // UP and not back in bed for this long = night over: file sent to Discord
#define RESUME_MAX_GAP_MIN 120    // after a power-off, a night whose last row is older than this is ended and sent

// ---------------- storage / cloud ----------------
#define NIGHT_ROLL_HOUR    12     // ev_YYYYMMDD.csv runs from noon to noon (night files are per session)
#define MQTT_SERVER        "mqtt.netpie.io"
#define MQTT_PORT          1884   // MQTTS (TLS)
#define MQTT_TOPIC         "@shadow/data/update"
