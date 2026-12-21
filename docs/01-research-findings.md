# 01 — Research findings

Sources consulted on 2026-12-18 (UTC) for the planning pass: Analog Devices MAX98357A/MAX98357B
datasheet and application note AN6643, Espressif ESP-IDF "Inter-IC Sound (I2S)" documentation for
ESP32-S3, Espressif ESP32-S3-WROOM-1 datasheet, Foster Electric's vibration-actuator product pages,
the ADACHACY-hapStak repository and product page (Japanese, translated), the FabScene hapStak
article, the Web Bluetooth documentation from Chrome and MDN.

Status marks: ✅ **verified** against a primary source in this table; ⬜ **inferred** from related
evidence but not yet measured or directly stated; ❓ **unknown**, needs a bench test or owner input.

## 1. The parts

### 1.1 FOSTER 643235 (PS5 DualSense grip actuator) — ❓ unknown datasheet; coil DC resistance measured

| Claim | Status | Evidence |
|---|---|---|
| The PS5 DualSense controller uses voice-coil actuators for its two grip haptics, not spinning-weight ERM motors | ✅ | PCGamingWiki, "Controller:DualSense" — voice-coil-actuator-based haptic feedback |
| FOSTER 643235 is the DualSense grip motor and is a voice-coil actuator ("like a small speaker") | ⬜ | Owner's identification of the part marking; DualSense teardown descriptions. No vendor page or datasheet for 643235 was found in searches (English or Japanese) |
| Coil DC resistance (Rdc) of FOSTER 643235 | ✅ measured | Owner 2-wire DMM measurement, 2026-12-18: **5.5 Ω to 5.1 Ω across 3 motors**. Probe-lead offset not recorded or zeroed; 4th motor and terminal-to-frame insulation not reported. Supports treating 643235 as the same low-impedance voice-coil class as the 639897 reference |
| Other electrical/mechanical limits for 643235 (AC impedance, rated voltage/power, resonance/frequency response, F0, mass, travel) | ❓ | Not published in the sources searched and not measured. Keep the 639897 provisional reference (5.7 Ω, 1.0 Vrms → 0.175 W), ≤10 % initial digital amplitude and on-device temperature checks (H5) |

Nearest published Foster actuator for comparison (hapStak's actuator, not the DualSense one) —
Foster Electric product page "バイブレーションアクチュエーター" (`foster.co.jp/products/vibration-actuator/other.html`):

| Part | Impedance | Rated drive | F0 | Output | Mass | Status |
|---|---|---|---|---|---|---|
| **639897** (ACOUSTICHAPTIC®, used by hapStak) | 5.7 Ω | 1.0 Vrms | 65 Hz | 2.61 Gp-p @ 65 Hz (200 g) | 28.0 g | ✅ |
| 646752 | 6.7 Ω | 1.5 Vrms | 60 Hz | 3.5 Gp-p | 28.0 g | ✅ |
| 576865 | 6 Ω | 5 W | 75 Hz | — | 60 g | ✅ |

Arithmetic from the 639897 row: 1.0 Vrms across 5.7 Ω is 0.175 W average, 0.175 A rms. **That is a
reference figure for a different part, not a rating for 643235**, and it remains the provisional drive
reference. The measured 643235 Rdc range (5.1–5.5 Ω across 3 motors) is 3.5–10.5 % below 5.7 Ω
(approximately the 5–12 % delta bracket noted in issue #59). At 1.0 Vrms, P = V²/R gives
1/5.1 = 0.196 W to 1/5.5 = 0.182 W, i.e. ≈ +4–12 % vs 0.175 W at 5.7 Ω. For the same 0.175 W
continuous reference power, Vrms = sqrt(0.175 × R) = 0.945 V at 5.1 Ω to 0.981 V at 5.5 Ω (≈5 %
below 1.0 Vrms). The provisional continuous rating remains 1.0 Vrms / 0.175 W until H5 empirical
thermal checks; resonance/frequency response and rated power of 643235 are still unverified. Initial
drive is capped at a conservative ≤10 % digital full scale, and on-device temperature checks (H5)
replace further bench measurements; raise nothing unless those checks show margin.

### 1.2 MAX98357A amplifier breakout — ✅ datasheet

Source: Analog Devices, "MAX98357A/MAX98357B — Tiny, Low-Cost, PCM Class D Amplifier with Class AB
Performance", Rev 16 (19-6779), 38 pages
(`analog.com/media/en/technical-documentation/data-sheets/max98357a-max98357b.pdf`). The copy used
for text extraction was mirrored at `github.com/Xinyuan-LilyGO/LilyGo-HAL/MAX98357A/`; page numbers
below are from that 38-page document.

| Fact | Value | Status |
|---|---|---|
| Supply / output | 2.5–5.5 V; 3.2 W into 4 Ω at 5 V; 92 % efficiency at 8 Ω, 1 W | ✅ |
| Digital interface | I2S (MAX98357A) or left-justified (MAX98357B); **no MCLK**; 8–96 kHz | ✅ |
| Supported LRCLK rates | **Only** 8, 16, 32, 44.1, 48, 88.2, 96 kHz. 11.025, 12, 22.05 and 24 kHz are **not** supported | ✅ p.19 |
| TDM support | 8-channel TDM, 16-bit or 32-bit data; auto-detected by the short frame-sync pulse on LRCLK; frame must be **128 BCLK (16-bit mode) or 256 BCLK (32-bit mode)** | ✅ p.19 |
| TDM gain | Fixed at **12 dB** | ✅ p.19, AN6643 |
| I2S/LJ channel select | SD_MODE directly high → left; pull-up through RSMALL → right; pull-up through RLARGE → (L+R)/2; low → shutdown | ✅ p.17, Table 5 |
| SD_MODE trip points | B2 1.4 V, B1 0.77 V, B0 0.16 V typ; RSMALL = 94.0·VDDIO − 100 kΩ, RLARGE = 222.2·VDDIO − 100 kΩ (e.g. 1.8 V → 69.8 k / 300 k; 3.3 V → 210.2 k / 634 k) | ✅ p.17–18, Tables 5–6 |
| TDM channel select | Combination of SD_MODE and GAIN_SLOT; see table below | ✅ p.19 Table 7; AN6643 Table 2 |
| Digital filter | −3 dB cutoff 0.446 × fLRCLK when fLRCLK < 30 kHz (≈ 7.1 kHz at 16 kHz); stopband 0.464 × fLRCLK | ✅ p.17 Table 4 |
| Protection | Short-circuit and thermal protection, speaker current limit | ✅ Features / p.28 |

**TDM channel selection (Table 7 / AN6643 Table 2):**

| SD_MODE | GAIN_SLOT (GAIN pin) | Channel | Bits |
|---|---|---|---|
| Low | X | off | — |
| VDD (direct high) | GND | 0 | 16/32 |
| VDD | VDD with 0 Ω | 1 | 16/32 |
| VDD | Float | 2 | 16/32 |
| VDD | VDD with 100 kΩ | 3 | 16/32 |
| VDD | GND with 100 kΩ | 4 | 16/32 |
| VDD through RLARGE | GND | 5 | 16/32 |
| VDD through RLARGE | Float | 6 | 16/32 |
| VDD through RLARGE | VDD | 7 | 16/32 |

**Consequence for the user's proposed wiring.** The proposed plan was: all boards share LRC, BCLK,
DIN, VIN, SD and GND; board 1 `GAIN`→GND, board 2 `GAIN`→VIN, board 3 `GAIN` floating. That works
for TDM, with three corrections/clarifications:

1. **The boards will be TDM channels 0, 1 and 2 — not 1, 2 and 3.** (GAIN=GND, VDD, float under
   SD_MODE=VDD.) Channel numbering in this project is motor 1 → slot 0, motor 2 → slot 1,
   motor 3 → slot 2.
2. **`SD` must be tied directly to VDD (high), on every board.** A pull-up resistor on the module
   (common on breakouts) may put SD_MODE in the RLARGE band instead, which selects channels 5/6/7
   from GAIN=GND/float/VDD. Tying the `SD` pin straight to the `VIN` pin shorts any on-board
   pull-up and gives the direct-high state. The breakouts on hand are generic AliExpress boards whose
   on-board SD/GAIN resistors are unverified (owner decision, 2026-12-18); the Table 7 strap table is
   assumed for generic modules and verification is deferred to F4's empirical channel-isolation test.
   Wrong-channel remedies (check Table 7 straps, try the alternate SD pull-up band, or fall back to
   ADR 0001's two-bus standard-I2S plan) are in `docs/05-hardware.md` section 3.
3. **TDM is only active when the firmware sends a TDM frame** (128 BCLK/frame, 16-bit, 1-BCLK WS
   pulse). In standard 2-slot I2S bring-up the same wiring makes the same board output the left
   channel (SD high), and GAIN then selects gain rather than channel. No rewiring is needed when
   switching to TDM; only the I2S backend and frame format change.
4. The user's "TDM requires only one shared data line" is correct, and the ESP32-S3 does support
   TDM on its I2S peripheral — but with the slot-width limit in §1.4.

**MAX98357A TDM frame must be 8 slots of 16 bits.** With 16 kHz LRCLK and 8 × 16-bit slots, BCLK
= 128 × 16 kHz = 2.048 MHz; WS is a 1-BCLK pulse every 62.5 µs. Channels 3/4 would need 100 kΩ
straps on GAIN; channels 5–7 need the RLARGE pull-up on SD. We use 0/1/2.

### 1.3 ADACHACY-hapStak (reference design) — ✅

- hapStak is a Bit Trade One haptic module built around **FOSTER ACOUSTICHAPTIC 639897**.
- Two versions: digital (I2S input, on-board **NS4168** amplifier, connectors for M5Stack Atom or
  Arduino MKRZero) and analog (3.5 mm stereo input, L/R selection jumper, on-board amp).
- hapStak product page lists ~1 W required power, actuator ~30 g, digital board ~45 g with case.
- The example code `HapstackTest/HapstackTest.ino` uses the legacy ESP-IDF I2S driver on an
  M5Stack Atom: `sample_rate = 16000`, `I2S_BITS_PER_SAMPLE_16BIT`, `I2S_CHANNEL_FMT_ALL_RIGHT`,
  I2S format, `tx_desc_auto_clear = true`; audio is a 16 kHz mono 16-bit PCM WAV converted to a C
  byte array by their `wav2c.HTML` tool.
- The FabScene article (Japanese, 2025-12-19) reports the official demo setup is old (Arduino IDE
  1.8.19, ESP32 core 1.0.6, ESP8266Audio 1.9.5) and recommends matching it; it also notes that
  abrupt waveform ends produce an audible/feelable click, so fade-in and fade-out matter. HapStak
  playback is clip playback, not a parametric synth; it confirms that driving these actuators with
  I2S class-D amps and 16 kHz 16-bit PCM works well.

### 1.4 ESP32-S3, ESP-IDF, and the WeAct Core N16R8 — ✅ datasheet / docs; board pinout ⬜

Source: ESP-IDF stable docs "Inter-IC Sound (I2S)" for ESP32-S3 (docs site serving v6.1.1 at the
time of research).

| Fact | Status |
|---|---|
| ESP32-S3 has **two** I2S peripherals; each has independent TX and RX channels | ✅ |
| Modes: standard (2-slot), TDM, PDM; standard mode supports 8/16/24/32-bit slots | ✅ |
| TDM supports up to 16 slots via `slot_mask`, any data width in principle… | ✅ |
| …but **hardware limits by slot width: at most 4 slots at 32-bit, 8 slots at 16-bit, 16 slots at 8-bit**. Practical maximum frame is therefore 128 bits per frame on this peripheral | ✅ docs, "TDM Mode" |
| TDM slot config exposes `data_bit_width`, `slot_bit_width`, `slot_mask`, `total_slot`, `ws_width`, `skip_mask`; `I2S_TDM_PCM_SHORT_SLOT_DEFAULT_CONFIG` gives the 1-BCLK WS pulse that MAX98357A TDM expects | ✅ docs, "TDM Mode" and API reference |
| `skip_mask = true` sends only enabled slots; to emit a fixed 8-slot frame we must leave it false, enable all 8 slots, and zero slots 3–7 | ✅ API reference |
| ESP32-S3-WROOM-1-**N16R8** carries 16 MB Quad-SPI flash and 8 MB **Octal-SPI** PSRAM | ✅ WROOM-1 datasheet Table 1-1 |
| GPIO35–37 are consumed by the octal PSRAM on N16R8 modules; GPIO26–32 are the module's internal SPI flash and not on the headers; GPIO19/20 are USB D−/D+, GPIO43/44 are UART0, GPIO0/3/45/46 are strapping pins, GPIO48 drives the on-board WS2812B RGB LED, GPIO45 also has the on-board USER key | ✅ WeAct Studio ESP32-S3-AorB schematics (`ESP32_S3_A_Sch.pdf`, `ESP32_S3_B_Sch .pdf`) and board drawing; recorded in docs/05-hardware.md section 2. A physical silkscreen check is optional, not a gate |
| Candidate I2S pins: **GPIO4 = WS/LRCLK, GPIO5 = BCLK, GPIO6 = DIN** (pure GPIOs, no strapping, no PSRAM, no USB/UART conflict; order matches MAX98357A LRC, BCLK, DIN per issue #96) | ✅ broken out on WeAct left header pins 4, 5, 6 per vendor schematic/pin documentation; module esptool-identified as ESP32-S3, 16 MB flash, 8 MB embedded PSRAM. Recorded in docs/05-hardware.md section 2; physical silkscreen check optional, not a gate |

**Hardware limit consequence.** A MAX98357A TDM 8-channel frame at 32-bit slots is 256 BCLK, i.e.
8 slots of 32 bits — **not supported by the ESP32-S3 hardware** (it allows at most 4 × 32-bit).
MAX98357A TDM at 16-bit slots is 8 slots × 16 bits = 128 BCLK, which is supported (8 slots at
16-bit is the documented maximum). So the design fixes the TDM frame at **8 × 16-bit, 16 kHz,
128 BCLK/frame, frame sync = 1-BCLK PCM-short pulse**.

### 1.5 Web Bluetooth and GitHub Pages — ✅

- The Web Bluetooth API is available only in a **secure context**; Chrome documentation states
  "HTTPS only", and `navigator.bluetooth.requestDevice()` must be called from a **user gesture**
  (e.g. `click`/`pointerup`). GitHub Pages serves HTTPS, satisfying this; `http://localhost` also
  counts as a secure context for local development. (MDN "Web Bluetooth API"; Chrome for Developers
  "Communicating with Bluetooth devices over JavaScript".)
- The browser does not expose the negotiated ATT MTU, and default ATT payloads can be as small as
  20 bytes. The protocol is therefore designed around small chunked writes with framing and CRC
  (see ADR 0003 and issue W1) rather than relying on large single writes.
- No audio streaming: BLE GATT throughput/latency is unsuitable and Web Bluetooth exposes no audio
  transport; the design sends control commands and sequences, and the ESP32 synthesises (R2).

## 2. What this research changes in the plan

| Finding | Change to the plan |
|---|---|
| MAX98357A TDM is real but selects channels via **SD_MODE + GAIN_SLOT**, and only 8/16-bit frame sizes are usable on ESP32-S3 | Use **one** I2S bus in 8×16-bit TDM; motors on slots 0/1/2; fix wiring in docs/05 and assume generic-module straps (H2 is a closed not-planned decision record) with F4's empirical channel-isolation test. ADR 0001 records the two-bus standard-I2S fallback. |
| Same wiring works for I2S STD bring-up and TDM | Bring up one motor in STD 2-slot mode (F1), then switch the firmware backend to TDM when motors 2–3 are attached (F4); no rewiring. |
| TDM fixes gain at 12 dB; class-D amp can deliver watts while the reference actuator is rated 0.175 W | Firmware amplitude clamp + soft ramps + lease-on-disconnect are mandatory (R8); start at ≤10 % digital full scale and use on-device temperature checks (H5) before raising ceilings (H1 closed not planned; 643235 coil Rdc measured 5.1–5.5 Ω, other limits unmeasured). |
| hapStak uses 16 kHz 16-bit mono I2S with fade in/out and an NS4168 amp | Adopt 16 kHz/16-bit as the engine rate and enforce smooth fades; NS4168 is only a reference, our kit uses MAX98357A. |
| No public datasheet for FOSTER 643235 | Record datasheet limits as unverified (H1 is a closed not-planned decision record); coil Rdc measured 5.1–5.5 Ω across 3 motors (2-wire DMM, lead offset not zeroed); use 639897's 5.7 Ω / 1.0 Vrms only as a provisional reference (≈5–12 % delta), start at ≤10 % digital amplitude, and rely on on-device temperature checks (H5); H3 proceeds from vendor pin docs and provisional limits. |
| Sand patterning by these LRAs on a small plate is not established by any source found | Add an early sand-on-plate feasibility spike (M1) in M2 and treat pattern work as a milestone with its own experiments (M2–M3), not as a guaranteed outcome. |
| Web Bluetooth requires HTTPS + user gesture, has no MTU guarantee | Static GitHub Pages app; binary protocol with ≤20-byte-safe chunks and CRC; connect only on click; explain unsupported browsers. |
| ESP32-S3 has two I2S peripherals | One is enough for TDM; the second stays unused (or is the fallback bus if TDM fails). |

## 3. Unknowns to resolve on the bench

| Unknown | Owner |
|---|---|
| Actual DCR, impedance, polarity, mass of the 4 FOSTER 643235 motors; usable voltage/frequency range | Coil DCR measured 5.1–5.5 Ω across 3 motors (owner 2-wire DMM, 2026-12-18; probe-lead offset not zeroed; 4th motor and terminal-frame insulation unmeasured). AC impedance/resonance, polarity, mass and usable voltage/frequency range still unmeasured (H1 closed as not-planned decision record). Provisional 639897 reference (≈5–12 % delta) and ≤10 % initial digital amplitude in docs/05; on-device temperature checks in H5 |
| WeAct ESP32-S3 Core N16R8 header pinout mapping for GPIO4/5/6 (WS/LRC, BCLK, DIN per #96) | Resolved by H3 in docs/05-hardware.md section 2 from WeAct vendor schematic/pin documentation and the esptool-identified module; physical silkscreen check optional, not a gate |
| Breakout-board revision: which resistors are fitted on SD, GAIN, VIN; whether 5 V VIN is clean and decoupled; whether speaker outputs are differential '+'/'−' | Generic AliExpress boards assumed to follow MAX98357A Table 7; H2 closed as not-planned decision record; F4 empirical channel-isolation test verifies |
| Whether ESP32-S3 TDM (PCM-short, 8×16-bit) is auto-detected and decoded on slots 0/1/2 by these MAX98357A boards without audible pop/click | F4 |
| Motor temperature versus digital amplitude and frequency over several minutes (on-device/temperature checks); safe continuous ceiling | H5 |
| Whether visible sand motion/patterns occur, at which frequencies/amplitudes, and with which plate material/thickness/medium | M1 (spike), M3 |

## 4. Sources

- Analog Devices, *MAX98357A/MAX98357B — Tiny, Low-Cost, PCM Class D Amplifier with Class AB
  Performance*, Rev 16, 19-6779; 2/26 (38 pp.):
  https://www.analog.com/media/en/technical-documentation/data-sheets/max98357a-max98357b.pdf
  (text-extracted copy: https://github.com/Xinyuan-LilyGO/LilyGo-HAL/tree/HEAD/MAX98357A).
- Analog Devices, *Optimize Cost, Size, and Performance with MAX98357 WLP* (AN6643):
  https://www.analog.com/en/resources/design-notes/optimize-cost-size-and-performance-with-max98357-wlp.html
- Espressif, *Inter-IC Sound (I2S)*, ESP-IDF Programming Guide (ESP32-S3):
  https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/peripherals/i2s.html
- Espressif, *ESP32-S3-WROOM-1 & ESP32-S3-WROOM-1U Datasheet* v1.8:
  https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf
- WeAct Studio, *WeActStudio.ESP32S3-AorB* repository, schematics `ESP32S3-A/Hardware/ESP32_S3_A_Sch.pdf`
  and `ESP32S3-B/Hardware/ESP32_S3_B_Sch .pdf`:
  https://github.com/WeActStudio/WeActStudio.ESP32S3-AorB
- Foster Electric, *バイブレーションアクチュエーター*:
  https://www.foster.co.jp/products/vibration-actuator/other.html
- Bit Trade One, *ADACHACY-hapStak* repository (README, FAQ.md, Samples/HapstackTest):
  https://github.com/bit-trade-one/ADACHACY-hapStak
- Bit Trade One, *hapStak* product page (English): https://bit-trade-one.co.jp/hapstak/
- FabScene, *うなれ煩悩！響け触感！──hapStakでつくるハンディ除夜の鐘* (2025-12-19):
  https://fabscene.com/new/pr/hapstack-handy-joya-no-kane-haptic-device/
- PCGamingWiki, *Controller:DualSense*: https://www.pcgamingwiki.com/wiki/Controller:DualSense
- MDN, *Web Bluetooth API*: https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API
- Chrome for Developers, *Communicating with Bluetooth devices over JavaScript*:
  https://developer.chrome.com/docs/capabilities/bluetooth
