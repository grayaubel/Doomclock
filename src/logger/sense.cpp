// sense.cpp — the bed sensing of the node (src/node/main.cpp TaskSense), on a single board.
// MPU6050 at 25 Hz and VL53L0X at 5 Hz on the bed bus (Wire1), BH1750 every second on the box
// bus. Every 10 s the samples become one feature window (same maths as the node, so the data
// matches what the real system will see).
#include "logger.h"
#include <VL53L0X.h>
#include <BH1750.h>
#include <math.h>
#include "../node/mpu6050.h"

static Mpu6050 imu;
static VL53L0X tof;
static BH1750 light;
bool gImuOk = false, gTofOk = false, gLuxOk = false;
volatile bool gTofLive = false;
static float gBias[3] = {0, 0, 0};          // gyro bias, deg/s
static uint16_t bootId;

static inline uint16_t u16c(float v) { return v <= 0 ? 0 : v >= 65535.0f ? 65535 : (uint16_t)(v + 0.5f); }
static inline int8_t i8c(float v) { return v <= -127 ? -127 : v >= 127 ? 127 : (int8_t)lroundf(v); }

void senseBegin() {
  bootId = (uint16_t)(esp_random() & 0xFFFF);

  gImuOk = imu.begin(Wire1, 0x68) || imu.begin(Wire1, 0x69);
  if (gImuOk) {
    Serial.printf("[IMU] WHO_AM_I = 0x%02X%s — keep the bed still for 1 s (gyro bias)\n", imu.whoAmI(),
                  imu.whoAmI() == 0x68 ? "" : imu.whoAmI() == 0x70 ? " (MPU6500)" : " (clone chip, usually fine)");
    float s[3] = {0, 0, 0}; int n = 0;
    for (int i = 0; i < 50; i++) {
      Mpu6050::Raw r;
      if (imu.read(r)) { s[0] += r.gx; s[1] += r.gy; s[2] += r.gz; n++; }
      delay(20);
    }
    for (int k = 0; k < 3 && n; k++) gBias[k] = s[k] / n / Mpu6050::GYRO_LSB_PER_DPS;
  } else Serial.println("[IMU] MPU6050 NOT FOUND on the bed bus (SDA 32, SCL 33)");

  tof.setBus(&Wire1);
  tof.setTimeout(100);
  gTofOk = tof.init();
  if (gTofOk) {
    tof.setSignalRateLimit(0.1f);              // longer range (wall/stand ~0.6-1.2 m above the mattress)
    tof.setVcselPulsePeriod(VL53L0X::VcselPeriodPreRange, 18);
    tof.setVcselPulsePeriod(VL53L0X::VcselPeriodFinalRange, 14);
    tof.setMeasurementTimingBudget(100000);    // 100 ms: steadier readings, still faster than 5 Hz
    tof.startContinuous(0);
  }
  Serial.printf("[TOF] VL53L0X %s\n", gTofOk ? "ok (long-range mode)" : "NOT FOUND on the bed bus");

  if (xSemaphoreTake(gBoxI2c, pdMS_TO_TICKS(200)) == pdTRUE) {
    gLuxOk = light.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x23, &Wire);
    xSemaphoreGive(gBoxI2c);
  }
  Serial.printf("[LUX] BH1750 %s\n", gLuxOk ? "ok" : "NOT FOUND (lux will be empty)");
}

struct WindowAcc {
  uint16_t n, moves;
  float accDevSum, accDevMax, jerkSum, jerkMax, gyroSum, gyroMax, tiltXSum, tiltYSum;
  uint8_t tofN, tofValid;
  uint32_t tofSum; uint64_t tofSq; uint16_t tofMin, tofMax;
  float luxSum; uint16_t luxN;
  void reset() { memset(this, 0, sizeof(*this)); tofMin = 0xFFFF; }
};

void TaskSense(void*) {
  const TickType_t period = pdMS_TO_TICKS(1000 / DOOM_IMU_HZ);
  const int tofEvery = DOOM_IMU_HZ / DOOM_TOF_HZ;
  TickType_t last = xTaskGetTickCount();
  WindowAcc w; w.reset();
  uint32_t winStart = millis(), seq = 0;
  float pax = 0, pay = 0, paz = 0, aBase = 1.0f;
  bool havePrev = false;
  int tick = 0;

  for (;;) {
    vTaskDelayUntil(&last, period);
    tick++;

    // ---- IMU @ 25 Hz (identical to the node) ----
    Mpu6050::Raw r;
    if (gImuOk && imu.read(r)) {
      float ax = r.ax / Mpu6050::ACC_LSB_PER_G, ay = r.ay / Mpu6050::ACC_LSB_PER_G, az = r.az / Mpu6050::ACC_LSB_PER_G;
      float gx = r.gx / Mpu6050::GYRO_LSB_PER_DPS - gBias[0];
      float gy = r.gy / Mpu6050::GYRO_LSB_PER_DPS - gBias[1];
      float gz = r.gz / Mpu6050::GYRO_LSB_PER_DPS - gBias[2];
      float amag = sqrtf(ax * ax + ay * ay + az * az);
      float gmag = sqrtf(gx * gx + gy * gy + gz * gz);
      if (!havePrev) aBase = amag;
      aBase += (amag - aBase) / (DOOM_IMU_HZ * 60.0f);
      float dev = fabsf(amag - aBase) * 1000.0f;
      float jerk = havePrev ? sqrtf((ax - pax) * (ax - pax) + (ay - pay) * (ay - pay) + (az - paz) * (az - paz)) * 1000.0f : 0;
      pax = ax; pay = ay; paz = az; havePrev = true;
      if (gmag < 1.0f) {
        gBias[0] += (r.gx / Mpu6050::GYRO_LSB_PER_DPS - gBias[0]) * 0.001f;
        gBias[1] += (r.gy / Mpu6050::GYRO_LSB_PER_DPS - gBias[1]) * 0.001f;
        gBias[2] += (r.gz / Mpu6050::GYRO_LSB_PER_DPS - gBias[2]) * 0.001f;
      }
      w.n++;
      w.accDevSum += dev;  if (dev > w.accDevMax) w.accDevMax = dev;
      w.jerkSum += jerk;   if (jerk > w.jerkMax) w.jerkMax = jerk;
      w.gyroSum += gmag;   if (gmag > w.gyroMax) w.gyroMax = gmag;
      w.tiltXSum += atan2f(ay, az) * 57.2958f;
      w.tiltYSum += atan2f(-ax, sqrtf(ay * ay + az * az)) * 57.2958f;
      if (jerk > MOVE_JERK_MG || gmag > MOVE_GYRO_DPS) w.moves++;
    }

    // ---- ToF @ 5 Hz ----
    if (gTofOk && tick % tofEvery == 0) {
      w.tofN++;
      if (tof.readReg(VL53L0X::RESULT_INTERRUPT_STATUS) & 0x07) {
        uint16_t mm = tof.readRangeContinuousMillimeters();
        bool ok = !tof.timeoutOccurred() && mm < 8000;
        if (ok) {
          w.tofValid++; w.tofSum += mm; w.tofSq += (uint64_t)mm * mm;
          if (mm < w.tofMin) w.tofMin = mm;
          if (mm > w.tofMax) w.tofMax = mm;
        }
        if (gTofLive) Serial.printf("[TOF] %s\n", ok ? String(mm).c_str() : "out of range");
      }
    }

    // ---- BH1750 @ 1 Hz (box bus, shared with the RTC) ----
    if (gLuxOk && tick % DOOM_IMU_HZ == 3 && xSemaphoreTake(gBoxI2c, 0) == pdTRUE) {
      float lux = light.readLightLevel();
      xSemaphoreGive(gBoxI2c);
      if (lux >= 0) { w.luxSum += lux; w.luxN++; }
    }

    // ---- close the window ----
    if (millis() - winStart >= DOOM_WINDOW_MS) {
      winStart += DOOM_WINDOW_MS;
      Window out; memset(&out, 0, sizeof(out));
      BedPacket& p = out.p;
      p.magic = DOOM_MAGIC; p.ver = DOOM_PROTO_VER; p.type = DOOM_PKT_BED;
      p.boot_id = bootId; p.seq = seq++;
      p.flags = (gImuOk ? BED_F_IMU_OK : 0) | (gTofOk ? BED_F_TOF_OK : 0);
      p.imu_n = w.n; p.move_count = w.moves;
      if (w.n) {
        p.acc_dev_mean_mg = u16c(w.accDevSum / w.n); p.acc_dev_max_mg = u16c(w.accDevMax);
        p.jerk_mean_mg = u16c(w.jerkSum / w.n);      p.jerk_max_mg = u16c(w.jerkMax);
        p.gyro_mean_cdps = u16c(w.gyroSum / w.n * 100); p.gyro_max_cdps = u16c(w.gyroMax * 100);
        p.tilt_x_deg = i8c(w.tiltXSum / w.n);         p.tilt_y_deg = i8c(w.tiltYSum / w.n);
      }
      p.tof_n = w.tofN; p.tof_valid = w.tofValid;
      if (w.tofValid) {
        float mean = (float)w.tofSum / w.tofValid;
        float var = (float)w.tofSq / w.tofValid - mean * mean;
        p.tof_mean_mm = u16c(mean); p.tof_min_mm = w.tofMin; p.tof_max_mm = w.tofMax;
        p.tof_std_mm = u16c(var > 0 ? sqrtf(var) : 0);
      }
      out.lux = w.luxN ? w.luxSum / w.luxN : NAN;
      out.tEnd = timeValid() ? nowUtc() : 0;
      Serial.printf("[WIN] seq=%lu imu=%u moves=%u jerk=%u/%u mg gyro=%u cdps tof=%u mm (%u/%u ok) lux=%.0f\n",
                    (unsigned long)p.seq, p.imu_n, p.move_count, p.jerk_mean_mg, p.jerk_max_mg,
                    p.gyro_mean_cdps, p.tof_mean_mm, p.tof_valid, p.tof_n, out.lux);
      if (xQueueSend(gWindowQ, &out, 0) != pdTRUE) Serial.println("[WIN] queue full, window lost");
      w.reset();
    }
  }
}
