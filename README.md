# Doomclock

นาฬิกาปลุก + กล่องขังมือถือ ปลดล็อกเมื่อ AI ยืนยันว่าลุกจากเตียงจริงครบ 30 นาที
Embedded System (CEDT) Final Project 2026

## Branch `data_collection`: เครื่องเก็บข้อมูลการนอน

ใช้ ESP32 ตัวเดียว อ่านเซนเซอร์เอง บันทึกลง flash ของ ESP32 เอง (LittleFS ไม่ต้องใช้ SD card) ส่งไฟล์ทั้งคืนเข้า Discord และส่งขึ้น NETPIE ไว้ดูข้อมูลสด ไม่มี ESP-NOW และไม่มีจอ ใช้เก็บข้อมูลที่มี label ไปเทรน AI ด้วย `tools/ai/train.py`
โค้ดอยู่ที่ `src/logger/` อัปโหลดด้วย `pio run -e logger -t upload -t monitor` ซึ่งเป็น env ตั้งต้นของ branch นี้
คู่มือฉบับเต็ม (ภาษาอังกฤษ มีรูปวงจรและตำแหน่งติดตั้ง): [`docs/data_collection_manual.pdf`](docs/data_collection_manual.pdf) (ต้นฉบับ `docs/manual_src/data_collection_manual.html`)

### อุปกรณ์และการต่อสาย (ESP32 DevKit V1)
ESP32, BH1750, DS3231, buzzer และปุ่มหนึ่งปุ่ม อยู่ในกล่องบนโต๊ะข้างเตียง บนเตียงมีแค่ IMU กับสาย ทั้งหมดใช้ไฟ 3.3V จึงไม่ช็อต แต่ต้องเดินสายให้ไม่โดนนอนทับจนหลุด

| อุปกรณ์ | ขา |
|---|---|
| บัส I2C ในกล่อง (400 kHz): BH1750 0x23, DS3231 0x68 | SDA 21, SCL 22 |
| บัส I2C สายยาวไปเตียง (50 kHz): MPU6050 0x68, VL53L0X 0x29 | SDA 32, SCL 33 |
| Passive buzzer (ต่อตัวต้านทาน 100–330 Ω อนุกรม) | + → GPIO 13, − → GND (แบบโมดูล 3 ขาต้องต่อ VCC → 3V3 ด้วย) |
| ปุ่ม KY-004 (ปุ่มเดียว): S / + / − | GPIO 25 / 3V3 / GND (ห้ามต่อ 5V) |
| ไฟเลี้ยงเซนเซอร์ | 3V3 + GND |

- **บัส I2C แยกสองชุด:** MPU6050 กับ DS3231 ใช้ address 0x68 เหมือนกันจึงต้องอยู่คนละบัส และสายยาวก็ไม่ไปรบกวนเซนเซอร์ในกล่อง สายไปเตียงยาวได้ 1–2 m ใช้สาย LAN หรือสายบิดเกลียว (SDA คู่กับ GND, SCL คู่กับ 3V3)
- **BH1750:** ให้ช่องรับแสงโผล่ออกนอกกล่อง หันเข้าหาห้อง

### การติดตั้ง
- **MPU6050:** ใส่กล่องหรือซองแบนๆ วางบนที่นอนใต้ผ้าปู ตรงช่วงลำตัว ไม่ต้องแปะติดอะไร อย่าวางใต้ฟูก (ฟูกหนาซับการขยับหมด) และอย่าวางหลวมๆ ข้างเตียง ถ้าไม่สะดวกให้ใส่ในปลอกหมอนแทน ทดสอบโดยพลิกตัวแล้วดูว่า `jerk` ใน `[WIN]` พุ่งขึ้น
- **VL53L0X:** วางบนกองหนังสือหรือของข้างเตียง สูงประมาณระดับลำตัว เล็งไปที่หน้าอกหรือสะโพก ตัวคนควรอยู่ห่างไม่เกินประมาณ 80 cm–1 m (เกินนั้นค่าไม่นิ่ง)
  - วิธีจัดมุม: พิมพ์ `t` ใน Serial เพื่อดูระยะสด
  - เตียงว่าง: ส่วนใหญ่เป็น out of range
  - นอนอยู่: ได้ระยะถึงตัว และสัดส่วนค่าที่อ่านได้ (`ok/50`) สูงขึ้น

### การกดปุ่มแต่ละคืน (label)
มีปุ่มเดียว: **กดสั้น** = "อยู่บนเตียงและตื่นอยู่" ส่วน **กดค้าง 1.5 วินาที** = ลุกจากเตียง (มีเสียงดังตอนครบเวลาทั้งที่ยังกดอยู่ ได้ยินแล้วค่อยปล่อย) และ **ดับเบิลคลิกหลังกดค้าง** = จบคืนแล้วส่งเลย

| กด | ตอนไหน | ผล |
|---|---|---|
| สั้น (ปี๊บยาวเสียงต่ำ) | ตอนกลางวัน (IDLE) ปิดไฟจะนอน | เริ่มคืนใหม่ เป็น ASLEEP ทันที (สมมติ) เวลาหลับจริงดูจาก Apple Watch ตอนเทรน |
| สั้น (ปิ๊บสั้นหนึ่งที) | กลางคืน ตื่นแล้วยังนอนอยู่ หรือตอบ probe | AWAKE_IN_BED จากนั้น buzzer จะดังเบาๆ ทุก 4 นาที ให้กดสั้นภายใน 30 วินาที ถ้าไม่กดถือว่าหลับต่อ |
| สั้น (ปิ๊บสั้นหนึ่งที) | หลังลุกไปแล้วกลับมานอน | BACK_IN_BED แล้ว probe ต่อ (คืนเดิม) |
| **ค้าง** (ปิ๊บสั้นสามที) | ลุกจากเตียง | UP |
| **ดับเบิลคลิก** (เสียงไล่ขึ้นสามโน้ต) | หลังกดค้างแล้ว ตื่นจริง | ปิดคืนแล้วส่ง Discord ทันที (`NIGHT_END_BUTTON`) ถ้าไม่ได้กดค้างมาก่อน จะนับเป็นกดสั้นธรรมดา |

- firmware ดูเองตอนบูตว่าโมดูลกดแล้วได้ LOW หรือ HIGH (ดูบรรทัด `[BTN]` ใน Serial) ตอนเสียบไฟอย่ากดปุ่มค้างไว้
- กดสั้นจะทำงานหลังปล่อยปุ่มราว 0.45 วินาที เพราะต้องรอดูก่อนว่าจะเป็นดับเบิลคลิกไหม
- เสียงบูต: ปิ๊บสั้นหนึ่งทีตอนเสียบไฟ พิมพ์ `b` ใน Serial เพื่อฟังเสียงทั้งหมด หรือ `bz` เพื่อทดสอบ buzzer แบบไม่ผ่านตัวสร้างเสียง (เงียบทั้งสองแบบ = ปัญหาที่สายหรือตัว buzzer) ปรับความดังที่ `BZ_VOL_*` ใน `config.h`
- **ปลุกด้วยโทรศัพท์:** buzzer ไม่ปลุกแล้ว (`ALARM_ENABLE 0` ใน `config.h`) แต่ยังควรพิมพ์ `W07:30` ใน Serial ให้ตรงกับเวลาปลุกในโทรศัพท์ เพราะทุกแถวเก็บ `wake_rel_min` (นาทีเทียบกับเวลาปลุก) ไว้ให้ AI
- ถ้าลืมกดปุ่ม ให้จดเวลาในแอป Notes แล้วใส่เสริมทีหลังด้วย `--labels` (ดู `tools/ai/manual_labels.example.csv`)

### คืนละไฟล์ แล้วส่งเข้า Discord
บันทึกเฉพาะตอนกลางคืน เมื่อยืนยันได้ว่าตื่นแล้ว จะส่งข้อมูลทั้งคืนเข้า Discord เป็นไฟล์เดียว

```
IDLE (ไม่บันทึก) --กดสั้น--> RECORDING --กดค้าง (UP)--> UP_PENDING (ยังบันทึก เพื่อเก็บข้อมูล UP)
UP_PENDING --กดสั้นภายใน 30 นาที--> RECORDING (แค่ไปห้องน้ำ คืนเดิม)
UP_PENDING --ไม่กลับมา 30 นาที หรือดับเบิลคลิก--> ปิดไฟล์ ส่งเข้า Discord แล้วกลับไป IDLE
```
**ตอนเช้า:** กดค้าง (ปิ๊บสามที) ตอนลุก รอสักนาทีสองนาทีให้มีแถว UP แล้วดับเบิลคลิก (เสียงไล่ขึ้น) รอจนไฟล์ขึ้นใน Discord ค่อยถอดปลั๊ก
- ไฟล์ที่ส่งไม่สำเร็จ (เช่น เน็ตหลุด) จะลองส่งใหม่ทุกนาที จำไว้ใน flash ได้สูงสุด 4 คืน ไฟดับก็ไม่หาย
- ไฟดับกลางคืน (ไม่ถึง 2 ชั่วโมง): บูตแล้วบันทึกต่อในไฟล์เดิม และคืนค่า label เดิมให้
- **ถอดปลั๊กตอนเช้าแล้วเสียบใหม่:** ตอนบูตจะดูเวลาจาก DS3231 ถ้ากดค้างไปแล้วเกิน 30 นาที หรือแถวสุดท้ายในไฟล์เก่ากว่า 2 ชั่วโมง (`RESUME_MAX_GAP_MIN`) จะถือว่าคืนนั้นจบแล้ว ปิดไฟล์และส่งเข้า Discord ทันทีที่ต่อ Wi-Fi ได้ (`NIGHT_END_AFTER_POWER_OFF`) ถ้ากดค้างไปยังไม่ถึง 30 นาทีจะนับต่อจากเวลาที่กดค้างจริง ต้องมีถ่านใน DS3231 ไม่งั้นจะบันทึกต่อไฟล์เดิม
- คิวที่ค้างส่งจะลองส่งทันทีหลังบูต ไม่ต้องรอนาทีแรก
- ใช้ `DISCORD_WEBHOOK_URL` ตัวเดียวกับ gateway ใน `include/secrets.h`
- พิมพ์ `e` ใน Serial เพื่อจบคืนและส่งทันที (ใช้ทดสอบ) พิมพ์ `s` เพื่อดูสถานะ `[NIGHT]`
- ใน Serial จะมีบรรทัด `[DISCORD]` บอกทุกครั้ง: ส่งสำเร็จคือ `[DISCORD] HTTP 200` ถ้าไม่ส่ง จะบอกเหตุผล เช่น ไม่มี webhook, รอ Wi-Fi, connect ไม่ได้, `reply: (none — timed out)`

### ไฟล์ใน flash (LittleFS ~1.9 MB)
- **`/night_YYYYMMDD_HHMM.csv`:** หนึ่ง session ต่อหนึ่งไฟล์ เวลาในชื่อไฟล์คือตอนเริ่ม session แถวละ 10 วินาที ใช้ชื่อคอลัมน์เดียวกับที่ gateway ส่งขึ้น NETPIE คืนหนึ่งประมาณ 0.5 MB พอ Discord รับแล้วจะลบออกจาก flash ทันที
- **`/ev_YYYYMMDD.csv`:** บันทึกการกดปุ่ม, probe, NIGHT_START/NIGHT_END/NIGHT_END_BUTTON/NIGHT_END_AFTER_POWER_OFF ใช้ตรวจ label ย้อนหลัง ไฟล์ใหม่เริ่มตอนเที่ยงวัน
- **flash เต็ม:** ตอนเริ่มคืนใหม่ถ้าเหลือที่ไม่ถึง 700 KB จะลบไฟล์เก่าสุดทิ้ง (รวมคืนที่ยังส่งไม่ได้ด้วย จะมี WARNING ใน Serial) เก็บได้ราว 3 คืนถ้าเน็ตไม่มีเลย
- **ดึงไฟล์ทาง USB:** พิมพ์ `ls` ใน Serial เพื่อดูไฟล์ และ `cat /night_....csv` เพื่อพิมพ์ทั้งไฟล์ออกมา (ก๊อปส่วนระหว่าง `BEGIN`/`END` ไปเซฟเป็น .csv)
- **อัปโหลดครั้งแรกหลังเปลี่ยน partition เป็น `no_ota.csv`** flash จะถูก format ใหม่เอง

**ไฟ LED บนบอร์ด:** ระหว่างคืนกระพริบสั้นๆ ทุกครั้งที่บันทึกข้อมูลหนึ่งแถว ช่วง IDLE (กลางวัน) ไม่กระพริบ ถ้ากระพริบเร็วตลอดแปลว่า mount LittleFS ไม่ได้

**เทรน:** `python3 tools/ai/train.py ~/Downloads/night_*.csv` (ไฟล์ที่โหลดจาก Discord) ต้องมีข้อมูลอย่างน้อย 3 คืน หรือเปิด `docs/ML/train_sleep_model.ipynb` คืนใหม่ใช้ label ตามลำดับ ปุ่มที่กดจริง > Apple Watch (`--labels`) > เริ่มบันทึกจนนาฬิกาบอกหลับ = ตื่นบนเตียง > ตัดทิ้ง

**NETPIE:** ให้สร้าง device ใหม่สำหรับ logger แล้วใส่ `LOGGER_MQTT_CLIENT_ID/TOKEN/SECRET` ใน `include/secrets.h` (ดูตัวอย่างใน `secrets.example.h`) ถ้าไม่ใส่ logger จะบันทึกลง flash แล้วส่ง Discord อย่างเดียว และใช้ Wi-Fi แค่ตั้งเวลา NTP

## โครงสร้าง

```
include/doom_protocol.h   รูปแบบ packet ESP-NOW (node และ gateway ใช้ไฟล์เดียวกัน)
include/secrets.example.h ต้นแบบ secrets.h (ห้าม commit secrets.h)
src/node/                 firmware ของ bed sensor node
src/gateway/              firmware ของนาฬิกา (จอ, state machine, AI, cloud)
src/logger/               (branch data_collection) เครื่องเก็บข้อมูลตัวเดียว: เซนเซอร์ + flash + Discord + NETPIE + ปุ่ม label
tools/ai/                 script เทรนโมเดล AI จากข้อมูลบน NETPIE แล้วสร้าง src/gateway/ai_model.h
Arduino_Code/main.ino     ร่างแรกของฝั่ง cloud (เก็บไว้อ้างอิง ไม่ได้ build)
```

## เริ่มใช้

1. คัดลอก `include/secrets.example.h` เป็น `include/secrets.h` แล้วใส่ Wi-Fi, NETPIE key, Discord webhook
2. Upload:
   - `pio run -e node -t upload`
   - `pio run -e gateway -t upload`
   (ใน VS Code เลือก env ได้จากแถบล่างของ PlatformIO)
3. เปิด Serial Monitor (115200) ทั้งสองบอร์ด
   - node จะพิมพ์ `[WIN] ...` ทุก 10 วินาที
   - gateway จะพิมพ์ `[LINK] gateway ...` เมื่อเจอกัน
   - พิมพ์ `s` ที่ gateway เพื่อดูสถิติ

node จะสแกนหา channel ของ gateway เอง เพราะ gateway ใช้ channel เดียวกับ hotspot ที่ต่ออยู่ ไม่ต้องตั้ง channel ด้วยมือ

- Wi-Fi ต้องเป็น 2.4 GHz (ถ้าใช้ hotspot ของ iPhone ให้เปิด Maximize Compatibility)
- ห้ามใช้ key NETPIE ชุดเดียวกับบอร์ดอื่นที่เปิดอยู่ ไม่งั้นจะเตะกันหลุด
- ถ้า upload แล้วขึ้น `Waiting for packet header` ให้กดปุ่ม BOOT ค้างตอนที่ขึ้น `Connecting...`

## Gateway: เช็กว่าทำงานปกติ

ตอนบูตควรเห็นใน Serial Monitor:

```
[HW] BH1750 ok, hall baseline 1950
[TIME] DS3231 ok, clock set from RTC     (ครั้งแรกอาจเป็น unknown until NTP)
[CLOUD] NETPIE connected
[TIME] NTP sync -> DS3231 updated
[DISCORD] HTTP 204                       (204 = ส่งสำเร็จ)
```

หลังจากนั้น gateway ส่ง record ขึ้น NETPIE ทุก 10 วินาที gateway ไม่พิมพ์อะไรทุกครั้งที่ได้รับ packet จาก node ให้พิมพ์ `s` แล้วดูว่า `rx` เพิ่มขึ้นไหม

| คำสั่ง Serial | ผล |
|---|---|
| `s` | สถิติทั้งหมด (sensor, ถาด, node, rx/lost/dup, cloud, คิวออฟไลน์, ข้อมูลเตียงล่าสุด) |
| `h` | ค่าดิบ Hall เทียบกับ baseline |
| `c` | บันทึก baseline ของ Hall (ทำตอนแม่เหล็กอยู่ห่าง) |
| `d` | ทดสอบ Discord |
| `A` | เดโม: เลื่อนเวลาปลุกครั้งถัดไปมาเป็นอีก 2 นาที |
| `v` | ทดสอบ servo ดึงลิ้นล็อก |
| `b` | ทดสอบเสียงปลุก |

| อาการ | สาเหตุที่น่าจะเป็น |
|---|---|
| `Wi-Fi reconnecting` วนไม่หยุด | SSID/รหัสผิด หรือเป็น Wi-Fi 5 GHz |
| `NETPIE connect failed, state 4` หรือ `5` | client ID / token / secret ผิด |
| `state -2` | ต่อ server ไม่ได้ (เน็ตไม่ออก หรือ TLS ล้มเหลว) |
| connected แล้วหลุดวนไปมา | มีบอร์ดอื่นใช้ key NETPIE ชุดเดียวกัน |
| `BH1750 / DS3231 NOT FOUND` | สาย SDA/SCL สลับหรือหลวม |
| `tempCelsius` เป็น null | DHT11 อ่านไม่ได้ (เช็กขา 27) |
| `time_local` เป็นปี 1970 | ยังไม่เคยตั้งเวลาและยังไม่ได้ sync NTP |
| `[DISCORD] HTTP 401/404` | URL ของ webhook ผิด |

## ต่อสาย

### Bed node (ESP32 DevKit V1)

| อุปกรณ์ | ขา | ESP32 |
|---|---|---|
| MPU6050 | SDA / SCL / VCC / GND | 21 / 22 / 3V3 / GND |
| VL53L0X | SDA / SCL / VIN / GND | 21 / 22 / 3V3 / GND |
| KY-038 (ถ้าใช้) | AO | 34 |
| SD module (ถ้าใช้) | CS / SCK / MISO / MOSI | 5 / 18 / 19 / 23 |

ตอนบูต node จะ scan I2C และพิมพ์ address ที่เจอ ต้องเห็น 0x68 (MPU6050) และ 0x29 (VL53L0X)
- ถ้าไม่เจอ 0x29 แปลว่าตัวที่ยืมมาไม่ใช่ VL53L0X
- ไมค์กับ SD เปิดได้ที่ `ENABLE_MIC` / `ENABLE_SD` ใน `src/node/main.cpp`
- ช่วง 1 วินาทีแรกหลังเสียบไฟ อย่าขยับฟูก เพราะ node กำลังวัด gyro bias

### Gateway (ESP32 DevKit V1)

| อุปกรณ์ | ขา | ESP32 |
|---|---|---|
| BH1750 (GY-302) | SDA / SCL | 21 / 22 |
| DS3231 | SDA / SCL | 21 / 22 |
| DHT11 | DATA | 27 |
| KY-024 | AO / DO / **+ ต่อ 3V3 เท่านั้น** | 34 / 35 |
| KY-040 (ไฟ 3V3) | CLK / DT / SW | 32 / 33 / 25 |
| KY-004 | S | 26 |
| KY-006 | S | 13 |
| MG90S | signal (ไฟ 5 V แยก + C 470 µF) | 16 |
| ILI9488 SPI | SCK / MOSI / CS / DC / RST / LED | 18 / 23 / 5 / 2 / 4 / 3V3 |
| XPT2046 touch | T_CLK / T_DIN / T_DO / T_CS | 18 / 23 / 19 / 15 (T_IRQ ไม่ต้องต่อ) |

ขาของจอตั้งไว้ใน `platformio.ini` (build_flags ของ TFT_eSPI) ส่วนขาอื่นอยู่ใน `src/gateway/config.h`

**ILI9488:** อย่าต่อขา SDO(MISO) ของจอ ให้ต่อแค่ T_DO ของทัชเข้าขา 19 เพราะ ILI9488 ไม่ปล่อยสาย MISO ทำให้ทัชอ่านค่าไม่ได้

**ตั้งค่า Hall:** ยกถาดขึ้น (ไม่มีแม่เหล็กใกล้ sensor) แล้วพิมพ์ `c` ที่ gateway เพื่อบันทึก baseline
- พิมพ์ `h` เพื่อดูค่าดิบ
- ถ้าดันถาดลงแล้ว `phoneInserted` ไม่เปลี่ยน ให้ลด `HALL_ON_DELTA` ใน `src/gateway/config.h`

## ข้อมูลที่ส่งขึ้น NETPIE (`@shadow/data/update`)

ส่งทุก 10 วินาที 1 record (`action: "bed"`) ประกอบด้วย
- ข้อมูลจาก gateway: `tempCelsius`, `humidityPercent`, `lightIntensity`, `hallRaw`, `phoneInserted`
- ข้อมูลเตียงจาก node: `bed_*` เช่น `bed_move_count`, `bed_jerk_mg`, `bed_tof_mm` ฯลฯ
- สถิติการส่ง: `link_rx`, `link_lost`, `link_pdr` (packet delivery rate %) ใช้เป็น metric ในรายงานได้เลย
- สถานะกลางคืนและ AI: `state`, `ai`, `ai_conf`, `ai_src`, `label` (เฉพาะโหมดเก็บข้อมูล), `wake_rel_min`, `up_min`

record แบบอื่น:
- `telemetry` เมื่อ node ไม่ได้ส่งข้อมูลมา
- event: `phoneInserted`, `phoneRemoved`, `nodeOnline`, `nodeOffline`, `powerOn`, `reboot`, `state` (ทุกครั้งที่เปลี่ยนสถานะ), `label`, `earlyUnlock`, `emergencyUnlock`, `releaseFailed`, `settings`

ฝั่ง NETPIE ต้องตั้ง Device Schema ให้เก็บ field ที่ต้องการลง feed เพื่อให้ dashboard วาดกราฟย้อนหลังได้

ตอนเน็ตหลุด gateway เก็บ record ลง LittleFS (ประมาณ 2.5 ชั่วโมง) แล้วส่งย้อนหลังเมื่อต่อได้ ทุก record มี `timestamp` (epoch ms) ระดับบนสุดของ payload ตามที่ NETPIE รองรับ ข้อมูลที่ส่งย้อนหลังจึงลงจุดเวลาจริงบนกราฟ และไม่ไปทับค่าปัจจุบันใน shadow เวลาแบบอ่านง่ายอยู่ใน field `time_local`

บน NETPIE มี project `Doomclock` และอุปกรณ์ `gateway` แล้ว Device Schema ตั้งให้เก็บทุก field ลง Feed

## Root CA สำหรับ E5

ถ้าไม่ใส่ CA, TLS จะเข้ารหัสแต่ไม่ verify server หา CA ได้จาก:

```
openssl s_client -showcerts -connect mqtt.netpie.io:1884 </dev/null
openssl s_client -showcerts -connect discord.com:443 </dev/null
```

เอา certificate ตัวสุดท้ายในสาย (root/intermediate) ใส่ใน `NETPIE_ROOT_CA` / `DISCORD_ROOT_CA` ใน `secrets.h`

## ใช้นาฬิกา

**เปิดเครื่องครั้งแรก:**
1. จอให้แตะลูกศรตามมุมเพื่อ calibrate ทัช
2. จอตั้งค่า: ตั้งเวลาปลุกครบ 7 วัน (แตะเวลาแล้วหมุนลูกบิด, แตะ RING/SILENT เพื่อสลับ) และเป้าหมายชั่วโมงนอน แล้วกด SAVE

**การใช้งานปกติ:**
- **หน้าแรก:** หน้าปัด flip clock, สถานะ และเวลาปลุกครั้งถัดไป
- **ลูกบิด:** หมุน = เลื่อนเวลาปลุกครั้งถัดไปทีละ 5 นาที, กด = เปิดหน้าตั้งค่า
- **เวลาปลุก − (เป้านอน + 30 นาที):** ถ้าถาดยังว่าง นาฬิกาจะเตือนจนกว่าจะใส่มือถือ ใส่แล้วล็อกทันที
- **ใส่มือถือก่อนช่วงนั้น:** จอถามว่าจะล็อกเลยไหม (LOCK / EJECT) กดปุ่มก็ eject ได้
- **ตอนเช้า:** ปลุก (วัน SILENT ไม่มีเสียง) → ต้องลุกสะสมครบ 30 นาที → servo ปลด ถาดเด้งขึ้น ถ้ากลับขึ้นเตียงแล้ว AI บอกว่าหลับรวม 2 นาที จะปลุกซ้ำ ถ้า AI บอกว่าตื่นอยู่ จะหยุดนับเวลาแต่ยังไม่ปลุก จนกว่าจะอยู่บนเตียงครบ 10 นาที
- **ปลดก่อนเวลา:** กดปุ่มค้าง 2 นาที (มีแถบความคืบหน้าบนจอ และแจ้ง Discord)
- **ฉุกเฉิน:** ใช้เข็มดันลิ้นล็อกผ่านรูด้านหลัง ระบบตรวจจับได้และแจ้ง Discord
- **ไฟดับระหว่างล็อก:** เปิดเครื่องกลับมาแล้วยังคงล็อกต่อ

**โหมดเก็บข้อมูล (ตั้งค่า → Data collection ON):** ใช้เก็บข้อมูลไปเทรน AI
- กด **BED** ตอนปิดไฟนอน
- พอปลุกให้กด **I'M AWAKE** หลังจากนั้นทุก 4 นาทีจะมีเสียงเบา ๆ ให้แตะจอภายใน 30 วินาที ถ้าไม่แตะ ระบบถือว่าหลับไปแล้ว
- กดปุ่ม KY-004 ตอนลุกจากเตียงจริง
- ถ้าลุกแล้วกลับขึ้นเตียง กด **BACK IN BED**

ระหว่างโหมดนี้ การล็อก/ปลดล็อกใช้ label ที่กดแทน AI และ label ทุกตัวถูกส่งขึ้น NETPIE ใน field `label`

## AI

`ai_model.h` ที่มากับ repo ยังไม่ได้เทรน ระหว่างนี้ใช้กฎง่าย ๆ แทนไปก่อน (dashboard จะขึ้น `ai_src = placeholder`) ซึ่งตามเกณฑ์วิชาไม่นับเป็น AI

**ขั้นตอนเทรน:**
1. เก็บข้อมูลด้วยโหมดเก็บข้อมูลหลายคืน จากผู้นอนหลายคน
2. Export จาก NETPIE: Device `gateway` → Feed → Export ได้ไฟล์ CSV
3. ติดตั้งและรัน:
   ```
   pip install -r tools/ai/requirements.txt
   python3 tools/ai/test_parity.py            # เช็กว่า feature ใน Python ตรงกับบน ESP32
   python3 tools/ai/train.py data/*.csv       # (+ --labels ไฟล์จดเวลาด้วยมือ ถ้ามี)
   ```
4. Script จะพิมพ์ accuracy แบบ leave-one-night-out (ทดสอบกับคืนที่โมเดลไม่เคยเห็น) ใช้เป็น metric ในรายงานได้ แล้วเขียนทับ `src/gateway/ai_model.h`
5. upload gateway ใหม่ dashboard จะขึ้น `ai_src = model`

ตัวอย่างไฟล์จดเวลาด้วยมือ: `tools/ai/manual_labels.example.csv`

## Dashboard

NETPIE → project Doomclock → Console → Dashboard → **Doomclock** มี 7 แผง:
- **สถานะ:** state, AI, label, นาทีที่ลุก, มือถืออยู่ในกล่องไหม
- **ห้อง:** อุณหภูมิ, ความชื้น, แสง
- **ลิงก์:** node online, packet delivery rate
- **กราฟ 12 ชั่วโมง:** การขยับบนเตียง, ระยะ ToF, ห้อง, และความคืบหน้าตอนตื่น
