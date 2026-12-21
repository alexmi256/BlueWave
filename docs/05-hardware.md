# 05 — Hardware notes

> **Board scope: WeAct Studio ESP32-S3 Core N16R8 (U1) only.** Sections 2–4 (including §4.6
> single-motor and §4.8–§4.13 three-motor harness/power) are the **ESP32-S3 WeAct** instructions.
> For the **ESP32-H2 SuperMini**, use the separate guide
> [06 — ESP32-H2 SuperMini board and wiring guide](06-esp32-h2-supermini.md). Shared MAX98357A strap
> rules (§3), drive limits (§4.1), BTL/decoupling rules and motor/harness conventions apply to both
> boards, but the GPIO pin map, USB/flashing port and board power path differ — follow the guide for
> the board in hand.

This file is the working hardware reference for the ESP32-S3 WeAct build. Owner measurement (2026-12-18): FOSTER
643235 coil DC resistance measured with a 2-wire DMM at **5.1–5.5 Ω across 3 motors** (probe-lead
offset not recorded/zeroed; 4th motor and terminal-to-frame insulation not reported). Other motor
limits (AC impedance, resonance/frequency response, rated power) are unmeasured and thermal limits
are single-motor empirical screening only (H5, section 4.1), and the generic AliExpress MAX98357A
breakouts' on-board straps are assumed until F4's empirical
channel-isolation test. The
pin map source is WeAct Studio vendor schematic/pin documentation plus the esptool-identified
module; a physical silkscreen check is optional, not a gate. For the first single-motor bring-up the
owner has no separate bench PSU: A1 `VIN` is powered from U1's board `5V` pin on USB bus power, with
one amp and one motor only (section 4.3). The three-motor TDM bus wiring, harness plan, BOM,
power budget and pre-power build-gate checklist are in sections 4.8–4.13 (H4). Items marked
**assumed/provisional** are replaced only when an empirical check (F4, H5) records a result here.

**Board scope:** sections 2, 4.3, 4.6–4.7 and the three-motor TDM bus in §4.8–§4.13 are the
**WeAct ESP32-S3 Core N16R8 (`BW_BOARD=s3`)** instructions. For the **ESP32-H2 SuperMini
(`BW_BOARD=h2`, I2S GPIO10/11/12)**, including its header pinout, single/three-motor wiring,
build/flash/console steps, battery cautions and H2 pre-power checklist, see
[`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md). The shared drive limits and electrical
rules (§4.1, §4.2, §4.4, §4.5) and the MAX98357A strap/BTL rules (§3) apply to both boards;
board-specific pins, power paths, wiring and checklists differ.

## 1. Parts

| Ref | Part | Qty | Notes |
|---|---|---|---|
| U1 | WeAct Studio ESP32-S3 Core N16R8 (ESP32-S3-WROOM-1-N16R8) | 1 | BLE, synthesis, I2S master. ESP32-S3, 16 MB flash, 8 MB embedded PSRAM; pin map from WeAct vendor schematic/pin docs + esptool module identity |
| A1–A3 | MAX98357A I2S mono class-D amplifier breakout | 3 of 5 | Generic AliExpress boards; one per motor; I2S/TDM input, BTL speaker output, no MCLK needed. On-board SD/GAIN resistors unverified; Table 7 strap wiring assumed, verified empirically in F4 |
| M1–M3 | FOSTER 643235 PS5 DualSense voice-coil actuator | 3 of 4 | Mirror-and-coil LRA driven like a small speaker. No public datasheet found. **Coil DC resistance measured 5.1–5.5 Ω across 3 motors** (owner 2-wire DMM, 2026-12-18; probe-lead offset not zeroed; 4th motor and terminal-frame insulation unmeasured); resonance/frequency response and rated power unverified. Provisional 639897 reference: 5.7 Ω, 1.0 Vrms, 65 Hz, 28 g (≈5–12 % delta; see §4.1); production ceiling 100 % with firmware continuous limits >50 %/5 s → ≤50 % and >75 %/2.5 s → ≤75 % (H5 2026-12-19, §4.1) |
| PS1 | External 5 V supply, ≥3 A (final three-motor rating from sections 4.2 and 4.10; brief Q4 default) | 1 | Final/three-motor path: barrel/screw-terminal or USB-C input, not a laptop USB port. First single-motor bring-up uses USB bus power via U1 `5V` pin (owner 2026-12-18: no separate bench PSU); a current-limited bench supply is optional if available |

## 2. Pin map (WeAct ESP32-S3 N16R8 only; vendor schematic/pin docs + esptool-identified module)

This section's header/pin map is for **U1 = WeAct Studio ESP32-S3 Core N16R8 only**. The
ESP32-H2 SuperMini pin map is in
[06 — ESP32-H2 SuperMini board and wiring guide](06-esp32-h2-supermini.md#2-pin-map).

**Board scope:** this section is the **WeAct ESP32-S3 Core N16R8** pin map only. The ESP32-H2
SuperMini uses BCLK GPIO10 / WS GPIO11 / DIN GPIO12 and has a different header; see
[`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md) §2 for its complete header pinout and
pin-avoidance notes.

### 2.1 Board identity and sources

Source: WeAct Studio `WeActStudio/WeActStudio.ESP32S3-AorB` repository, vendor schematics:
`ESP32S3-A/Hardware/ESP32_S3_A_Sch.pdf`
(`https://github.com/WeActStudio/WeActStudio.ESP32S3-AorB/blob/main/ESP32S3-A/Hardware/ESP32_S3_A_Sch.pdf`)
and `ESP32S3-B/Hardware/ESP32_S3_B_Sch .pdf`
(`https://github.com/WeActStudio/WeActStudio.ESP32S3-AorB/blob/main/ESP32S3-B/Hardware/ESP32_S3_B_Sch%20.pdf`),
checked 2026-12-18. Variant A is built around the ESP32-S3-WROOM-1 module; variant B uses the bare
ESP32-S3R8 with external flash (per the repo README and schematic); both schematics have the same
22 + 22 header mapping and the same GPIO45/GPIO48 assignments. The esptool-identified module is
**ESP32-S3 with 16 MB flash and 8 MB embedded (octal) PSRAM**, matching ESP32-S3-WROOM-1-N16R8.
A physical silkscreen check is optional and not a gate; no multimeter measurement is required.

Correction to the earlier section 2 draft: **U1 has no pin named `VIN`.** The vendor header has
`5V` (schematic net `+5V`) on the left header pin 21; the MAX98357A breakout's supply pin is named
`VIN`. Connect A1 `VIN` to U1 `5V` (or to external PS1 +5 V), never to the `3V3` pins. Also
confirmed by the vendor schematics: GPIO48 is the on-board WS2812B RGB LED data pin (DIN through
0 Ω R11; LED powered from +5 V), and GPIO45 is both a strapping pin and the on-board USER key
(SW3, 10 kΩ pull-down to GND, pressing connects it to VCC_3V3).

The 22-pin headers are numbered top-to-bottom in the vendor drawing: left header pin 1 at the `3V3`
end down to pin 22 at `GND`; right header pin 1 at `GND` (next to the antenna end) down to pin 22 at
`GND` (near the USB-C end).

### 2.2 Final I2S and amplifier pin table

| Signal | ESP32-S3 GPIO | U1 pin name / header position | Amp pin (A1; shared A1–A3 at M3) | Notes |
|---|---|---|---|---|
| BCLK | GPIO4 | `4` (GPIO4), left header pin 4 | `BCLK` | I2S bit clock, 3.3 V CMOS master output |
| WS / LRCLK / LRC | GPIO5 | `5` (GPIO5), left header pin 5 | `LRC` (datasheet `LRCLK`) | Word select / frame sync, 3.3 V CMOS |
| DIN (data out) | GPIO6 | `6` (GPIO6), left header pin 6 | `DIN` | Serial data from U1 to the amps, 3.3 V CMOS |
| MCLK | not assigned | — | — | MAX98357A does not need MCLK |
| GND | — | `GND`: left header pin 22; right header pins 1, 21, 22 | `GND` | Common ground; star at bulk cap/supply |
| 5 V rail | — (not a GPIO) | `5V` (net `+5V`), left header pin 21 | `VIN` | USB single-motor path or external PS1; not `3V3` |
| SD strap | — (not an ESP32 GPIO) | A1 `SD` → A1 `VIN` directly | `SD` / `SD_MODE` | Datasheet direct-high (VDD); assumed for generic modules, F4 verifies |
| GAIN strap | — (not an ESP32 GPIO) | A1 `GAIN` → `GND` | `GAIN` / `GAIN_SLOT` | TDM channel 0 / std left; A2 `VIN`, A3 float later; assumed, F4 verifies/fallback §3 |

GPIO4, GPIO5 and GPIO6 are confirmed broken out on the WeAct left header pins 4, 5 and 6 and have
no PSRAM, USB, UART or strapping conflict. They are the same pins in `std_bringup` and `tdm8_16`.

### 2.3 Full WeAct header pin map

Silkscreen labels are from the vendor board drawing; the parenthesised net/GPIO is from the
schematic. Only pins marked **use** are used by this guide; the rest are listed to keep the map
unambiguous.

| Header pin | Left header (top → bottom) | Right header (top → bottom) |
|---|---|---|
| 1 | `3V3` (VCC_3V3) | `GND` (GND) |
| 2 | `3V3` (VCC_3V3) | `TX` (U0TXD / GPIO43) |
| 3 | `RST` (CHIP_PU / EN) | `RX` (U0RXD / GPIO44) |
| 4 | `4` (GPIO4) — **BCLK use** | `1` (GPIO1) |
| 5 | `5` (GPIO5) — **WS/LRC use** | `2` (GPIO2) |
| 6 | `6` (GPIO6) — **DIN use** | `42` (GPIO42) |
| 7 | `7` (GPIO7) | `41` (GPIO41) |
| 8 | `15` (GPIO15) | `40` (GPIO40) |
| 9 | `16` (GPIO16) | `39` (GPIO39) |
| 10 | `17` (GPIO17) | `38` (GPIO38) |
| 11 | `18` (GPIO18) | `37` (GPIO37 — PSRAM, avoid) |
| 12 | `8` (GPIO8) | `36` (GPIO36 — PSRAM, avoid) |
| 13 | `3` (GPIO3 — strapping, avoid) | `35` (GPIO35 — PSRAM, avoid) |
| 14 | `46` (GPIO46 — strapping, avoid) | `0` (GPIO0 — BOOT/strapping, avoid) |
| 15 | `9` (GPIO9) | `45` (GPIO45 — USER key/strapping, avoid) |
| 16 | `10` (GPIO10) | `48` (GPIO48 — RGB LED, reserve) |
| 17 | `11` (GPIO11) | `47` (GPIO47) |
| 18 | `12` (GPIO12) | `21` (GPIO21) |
| 19 | `13` (GPIO13) | `20` (GPIO20 — USB D+, avoid) |
| 20 | `14` (GPIO14) | `19` (GPIO19 — USB D−, avoid) |
| 21 | `5V` (+5V supply rail) — **amp VIN use** | `GND` (GND) |
| 22 | `GND` (GND) — **common ground use** | `GND` (GND) |

### 2.4 Power, boot, USB and LED pins

| Function | U1 pin / location | Notes |
|---|---|---|
| 3V3 output | Left header pins 1–2 (`3V3`, VCC_3V3) | 3.3 V LDO output. Not used to power the amps; do not connect amp `VIN` here |
| Reset / EN | Left header pin 3 (`RST`, CHIP_PU) | Active-low reset; on-board `RESET` button pulls it low. Avoid as a GPIO |
| 5 V rail | Left header pin 21 (`5V`, net `+5V`) | Board's +5 V rail from USB VBUS through onboard diodes (D1 from the `UART` USB-C port, D5 from the `USB` USB-C port on the ESP32S3-A schematic, labelled `ESP USB` in the schematic block), or external 5 V applied here. Feeds A1 `VIN` in the USB single-motor path; not a GPIO and not named `VIN` |
| Ground | Left header pin 22; right header pins 1, 21, 22 (`GND`) | All common ground; connects to A1 `GND`, decoupling returns and supply/USB negative |
| BOOT button | Right header pin 14 (`0`, GPIO0) | `BOOT` pulls GPIO0 low; enter download mode by holding BOOT, pressing/releasing RESET, then releasing BOOT. Strapping pin |
| USER key | Right header pin 15 (`45`, GPIO45) | On-board KEY@USER (SW3) with 10 kΩ pull-down to GND; pressing connects to VCC_3V3. Strapping pin, avoid for I2S |
| USB-UART port | USB-C labelled `UART` (CH343P bridge) | Connects to U0TXD/U0RXD (GPIO43/44) for flashing/serial console; also supplies board VBUS |
| Native USB port | USB-C labelled `USB` (ESP32S3-A board drawing; `ESP USB` schematic block) | ESP32-S3 native USB on GPIO19 (D−)/GPIO20 (D+); also supplies board VBUS |
| On-board RGB LED | Right header pin 16 (`48`, GPIO48) | WS2812B data via 0 Ω R11; powered from +5 V; reserve for status LED, avoid for I2S |
| On-board red LED | 3V3 rail (hardwired via resistor) | Power indicator only, not a GPIO |

### 2.5 Pin avoidance list with reasons

- **GPIO35, GPIO36, GPIO37** (right header pins 13, 12, 11): consumed by the octal PSRAM on the
  N16R8 module; do not use.
- **GPIO26–GPIO32**: module-internal SPI flash; not exposed on the headers.
- **GPIO19, GPIO20** (right header pins 20, 19): native USB D−/D+ (`USB` USB-C port); avoid.
- **GPIO43, GPIO44** (`TX`/`RX`, right header pins 2, 3): UART0 to the CH343P `UART` USB-C
  bridge/flashing/console; avoid.
- **GPIO0** (right header pin 14): strapping pin and on-board `BOOT` button; do not load or pull.
- **GPIO3, GPIO45, GPIO46** (left pin 13, right pin 15, left pin 14): strapping pins; GPIO45 also
  has the on-board USER key (10 kΩ pull-down, pressed = 3V3). Do not put a load or pull on
  strapping pins.
- **GPIO48** (right header pin 16): on-board WS2812B RGB LED data; reserve for LED use, do not use
  for I2S.
- **5V** (left pin 21), **3V3** (left pins 1–2), **RST/CHIP_PU** (left pin 3): power/reset pins,
  not GPIOs; never connect them to signal pins or amp logic inputs.
- Do not connect any amp logic input to 5 V: the ESP32-driven inputs are 3.3 V only (section 4.5).
- In TDM the ESP32-S3 only needs one I2S peripheral for all three motors. Its second I2S peripheral
  is unused (it is the fallback in ADR 0001 if TDM fails on hardware).

## 3. MAX98357A wiring and channel strapping

**The strap table is assumed for generic AliExpress breakout boards.** Owner decision (2026-12-18):
H2 is a closed as-not-planned decision record; the boards' on-board `SD`/`GAIN` resistors are
unverified and no continuity/resistance bench measurement is taken. The wiring follows the
MAX98357A datasheet Table 7 / AN6643 Table 2 assuming `SD_MODE` direct high; F4's empirical
channel-isolation test is the verification.

Every board is wired the same way except for the `GAIN` pin:

| Board | Motor | `SD` pin | `GAIN` pin | TDM channel selected (with SD high) |
|---|---|---|---|---|
| A1 | Motor 1 | directly to `VIN` | `GND` | 0 |
| A2 | Motor 2 | directly to `VIN` | `VIN` (0 Ω) | 1 |
| A3 | Motor 3 | directly to `VIN` | floating (no connection) | 2 |

- **Why `SD` tied directly to `VIN`:** in TDM mode the channel is chosen by `SD_MODE` *and*
  `GAIN_SLOT` together (datasheet Table 7, AN6643 Table 2). With SD_MODE high (= VDD), GAIN to
  GND/VDD/float selects channels 0/1/2. If SD ends up pulled up through a resistor (e.g. a module's
  on-board pull-up) the voltage can fall into the `RLARGE` band, where the same GAIN states select
  channels 5–7 instead (Table 7: GAIN GND → 5, float → 6, VDD → 7). Wiring the `SD` pin straight
  to `VIN` is assumed to bypass any on-board pull-up on generic modules; no physical board check
  is a gate.
- **Assume, do not measure (H2 closed):** the generic breakouts are assumed to have standard
  MAX98357A pinouts, work with `SD` tied directly to `VIN`, and have differential BTL `+`/`−`
  speaker terminals. No trace cutting, resistor removal or board inspection is required before the
  build; record any board difference noticed during assembly. F4 verifies the actual channel
  selection on hardware.
- **If a board selects the wrong TDM channel (F4 / bring-up):** stop and check, in order:
  1. Verify the wiring and `SD_MODE`/`GAIN_SLOT` combination against MAX98357A datasheet Table 7 /
     AN6643 Table 2 (`SD` tied directly to `VIN`; `GAIN` GND / `VIN` / float for channels 0 / 1 / 2),
     plus BCLK/LRCLK/frame-sync timing and 3.3 V logic levels.
  2. Try the alternate SD pull-up band only as a firmware-assisted workaround: if the module's
     on-board network places `SD_MODE` in the `RLARGE` band, Table 7 maps GAIN GND → channel 5,
     float → 6, VDD → 7. The current A1/A2/A3 GAIN wiring (GND / VIN / float) therefore selects
     channels 5 / 7 / 6, not 0 / 1 / 2. Using those channels requires changing `tdm8_16`'s slot
     mask from slots 0–2 to slots 5–7 and updating the motor-to-slot mapping in firmware (or
     re-strapping GAIN to match the desired order), and recording both the strap wiring and
     profile change. If that change is not practical, continue to step 3.
  3. If TDM still does not decode or isolate correctly, stop, record the failing evidence, and fall
     back to ADR 0001's two-bus standard-I2S plan (I2S0 stereo L/R for motors 1–2 and I2S1 left for
     motor 3) rather than hacking around it.
- **Speaker output:** connect the motor's two leads between the board's `+` and `−` speaker
  terminals. Never connect either lead to ground. Assign a polarity convention (e.g. red = `+`) and
  keep it identical for M1–M3 so phase offsets are meaningful; if a motor is wired reversed,
  note it so software can compensate with a 180° phase offset.
- **Gain in TDM is fixed at 12 dB** regardless of the `GAIN` strap (the strap only selects the
  channel). In the standard-I2S bring-up mode, GAIN instead selects gain (GND = 12 dB for A1; VDD =
  6 dB for A2; float = 9 dB for A3).
- **Bring-up and final wiring are the same.** In 2-slot standard I2S, SD high selects the left
  channel on all boards; with only A1 populated it receives whatever the standard backend puts in
  the left slot. No rewire is needed when switching to TDM.

### 3.1 TDM frame format (firmware backend `tdm8_16`, issue #15)

| Parameter | Value | Why |
|---|---|---|
| Sample rate (LRCLK) | 16 000 Hz | Supported by MAX98357A (valid LRCLK list: 8/16/32/44.1/48/88.2/96 kHz); enough for the haptic band and the synth ceiling; matches hapStak's clips |
| Data bit width / slot bit width | 16 / 16 | TDM mode requires 16- or 32-bit slots |
| Total slots per frame | 8 | MAX98357A TDM is 8-channel; also the ESP32-S3 maximum for 16-bit slots |
| Slot mask | slots 0, 1, 2 enabled (`0x07`) | Motor 1/2/3 = board A1/A2/A3 |
| Slots 3–7 | zero | Inactive TDM slots transmit zero (`tx_tdm_chanN_en = 0`); DMA holds only the enabled slots because `skip_mask` is false |
| `skip_mask` | false | Keep a fixed 8-slot (128 BCLK) frame |
| Frame sync format | PCM-short, 1-BCLK WS pulse (`ws_width = 1`) | Matches MAX98357A TDM auto-detection ("short channel sync pulse on LRCLK") |
| Frame length | 128 BCLK; BCLK = 2.048 MHz | 8 × 16 bits × 16 kHz |
| Active mask reported in `INFO`/status | `0x07` | Motors 1–3 fitted; `std_bringup` reports `0x01` |
| Gain | 12 dB fixed | MAX98357A TDM mode |

Firmware implementation status (2026-12-19, issue #15):

- **✅ Implemented (build/host-tested, hardware bench pending):** `firmware/components/i2s_out`
  provides the compile-time `std_bringup` (default) and `tdm8_16` profiles, sharing the three-voice
  synth render seam on `I2S0` master TX, GPIO4 BCLK / GPIO5 WS / GPIO6 DIN, no MCLK, 16 kHz,
  16-bit data/slots, 8 total slots, PCM-short (`ws_width = 1`), `slot_mask = 0x07`,
  `skip_mask = false`, `total_slot = 8`, `mclk_multiple = 384` (BCLK 2.048 MHz exact). The driver
  DMA stream carries the three enabled slot samples per frame (6 B/frame) and the peripheral forces
  slots 3–7 to zero; host tests assert 128 BCLK/frame, 2.048 MHz BCLK, slot mapping 0–2 and zeros
  in 3–7, and `active_mask` `0x01` vs `0x07`. Build with `idf.py -DBW_I2S_PROFILE=tdm8_16 build`
  from `firmware/` (default remains `std_bringup` until the bench check passes).
- **⬜ Pending bench verification (F4/#15):** wire the #9 harness (section 4.8), run the
  channel-isolation test and capture BCLK/WS/DIN if an analyzer is available; record method,
  build commit, wiring, observations and date in `docs/media/F4/README.md` and `docs/media/F4/`.
  The `SD`/`GAIN` strap table in section 3 remains assumed until that isolation table is
  recorded; no logic-analyzer capture or isolation result is claimed yet.

Note the ESP32-S3 limit: it supports at most 4 slots at 32-bit width (and 8 at 16-bit), so the
MAX98357A's 32-bit-slot TDM mode (256 BCLK/frame) is **not** available on this chip. Do not
"upgrade" the slots to 32-bit without reopening ADR 0001.

### 3.2 Bring-up format (firmware backend `std_bringup`)

Standard I2S (Philips), stereo 2-slot frame, 16-bit, 16 kHz, mono data placed in the left slot, MCLK
unused. `active_mask = 0x01`. Motor 1/A1 only. This exists to prove the chain (F1) and is not the
final multi-motor mode. Both profiles are compile-time selected by `BW_I2S_PROFILE` (`std_bringup`
default until F4 bench validation) with identical GPIO4/5/6 wiring.

## 4. Power, electrical, single-motor bring-up and three-motor TDM bus notes (H3 documents; H4 finalises)

This section's power path, single-motor bring-up and three-motor harness tables are for **U1 = WeAct
Studio ESP32-S3 Core N16R8**. The ESP32-H2 SuperMini equivalents (GPIO10/11/12, native USB-C, separate
board power) are in [06 — ESP32-H2 SuperMini board and wiring guide](06-esp32-h2-supermini.md); the
drive limits (§4.1) and decoupling/BTL rules (§4.4–§4.5) are shared.

### 4.1 Drive limits and motor status (H5 empirical thermal data, 2026-12-19)

- **Measured 643235 coil resistance (2026-12-18).** Owner 2-wire DMM measurement across 3 of the 4
  FOSTER 643235 motors ranged **5.5 Ω to 5.1 Ω**. Probe-lead offset was not recorded or zeroed; the
  4th motor and terminal-to-frame insulation were not reported. This supports treating 643235 as the
  same low-impedance voice-coil class as the 639897 reference, but resonance and frequency response
  remain unverified.
- **Drive level reference (provisional planning figure only).** Foster 639897 is rated 1.0 Vrms into
  5.7 Ω → 0.175 W, 0.175 A rms. It is a **different part**, not a FOSTER 643235 rating. Comparison
  arithmetic using the measured 643235 Rdc (5.7 Ω − 5.1–5.5 Ω = 3.5–10.5 % lower resistance, ≈5–12 %
  delta bracket): at 1.0 Vrms, P = V²/R = 1/5.1 = **0.196 W** to 1/5.5 = **0.182 W**, i.e.
  **≈ +4–12 % vs 0.175 W** at 5.7 Ω; for the same 0.175 W continuous reference, Vrms =
  sqrt(0.175 × R) = **0.945 V** at 5.1 Ω to **0.981 V** at 5.5 Ω (≈5 % below 1.0 Vrms). The
  MAX98357A can deliver watts into 4 Ω, far more than a small voice coil's rated dissipation; the
  amp's own current limit protects the amp, not the actuator. Firmware limits are the primary
  protection. The 639897 reference remains useful as a planning input but is not the 643235 rating.

#### 4.1.1 H5 owner bench measurements (2026-12-19)

Owner DMM/thermal-camera screening on **single A1/M1** (A1 = MAX98357A, M1 = FOSTER 643235),
USB-powered, ambient **~20 °C**, Pulse waveform. These are single-unit empirical observations, not a
datasheet rating or a three-motor qualification.

| Run / condition | Setting | Duration | Post-run M1 DMM | ΔR vs cold 5.2 Ω | Estimated winding ΔT | Thermal camera ESP32 / MAX / motor |
|---|---|---|---|---|---|---|
| Cold baseline | — | — | **5.2 Ω** @ ~20 °C | — | — | — |
| Idle | nothing running | — | — | — | — | **33 °C / 20 °C / 19 °C** |
| 1 | Pulse 65 Hz, 10 % | 180 s | 5.4 Ω | +0.2 Ω | ≈ +9.8 °C | not recorded |
| 2 | Pulse 65 Hz, 20 % | 180 s | 5.4 Ω | +0.2 Ω | ≈ +9.8 °C | not recorded |
| 3 | Pulse 65 Hz, 20 % | 300 s (5 min) | not recorded | — | — | **37 °C / 29 °C / 20 °C** (earlier corrected run: 36 / 21 / 18 °C) |
| 4 | Pulse 20 Hz, 20 % | 120 s | not recorded | — | — | **34 °C / 22 °C / 19 °C** |
| 5 | Pulse 65 Hz, 50 % | 120 s | **5.6 Ω** | +0.4 Ω | ≈ +20 °C (cooling/contact-lag estimate) | not recorded |
| 6 | Pulse 65 Hz, 50 % | 300 s (5 min) | owner reports thermal results same as the 120 s run (exact camera readings not supplied) | — | — | no failure, smoke, brownout or harshness reported |

The winding ΔT estimate uses copper α ≈ 0.393 %/°C on the cold 5.2 Ω baseline; DMM resolution is
0.1 Ω (≈ ±4.9 °C at 5.2 Ω).

**Caveats (recorded with the data):**

- Hot M1 DMM readings were taken after USB unplug and motor-lead disconnect, so cooling, cable and
  contact lag make the ΔR/ΔT estimates approximate lower bounds/screening values.
- The thermal camera under-reads the plastic motor housing surface because of low emissivity.
- The table is single-motor empirical screening, not a rated specification; three-motor thermal
  behaviour is not yet bench-measured.
- The 50 % 300 s run is an **owner report** that thermal results matched the 120 s run; exact
  camera readings were not supplied, so only "no failure/smoke/brownout/harshness reported" is
  recorded for that run (not fabricated numbers). The 50 % 5-minute evidence therefore consists of
  the owner-reported 300 s run plus the 120 s DMM observation (5.6 Ω, +0.4 Ω).
- 20 % continuous Pulse was validated for 5 minutes at 65 Hz (motor ≈ ambient, amp up to 29 °C,
  ESP32 ≤ 37 °C) and for 2 minutes at the 20 Hz floor (motor 19 °C, amp 22 °C, ESP32 34 °C),
  showing large thermal margin at both ends of the intended band.
- **50 % 5-minute evidence report (2026-12-19):** single A1/M1, USB-powered, ambient ~20 °C, Pulse
  65 Hz 50 % for 300 s. Owner reports the thermal results were the same as the 120 s run (exact
  thermal-camera readings were not supplied) and that there was no failure, smoke, brownout or
  harshness. The 120 s DMM observation at the same setting was 5.6 Ω (+0.4 Ω vs cold 5.2 Ω,
  ≈ +20 °C estimate with the cooling/contact-lag caveat). This is recorded as owner report plus the
  120 s measurement, not as fabricated 300 s camera numbers; the production limiter still caps > 50 %
  to ≤ 50 % after 5 s and treats 75 %/2.5 s and 100 % as short supervised bursts.

#### 4.1.2 Final firmware drive constants and rationale (H5, issue #10)

The production default maximum amplitude ceiling is **100 %** (`BW_AMPLITUDE_CEILING_DEFAULT_PCT
100u`; `INFO.max_amplitude_pct = 100`), replacing the provisional 10 % bench ceiling; no temporary
bench-build override is needed. Continuous thermal protection is enforced per motor by the firmware
limiter in `firmware/components/synth/include/safety_limits.h`:

| Constant | Value | Behaviour |
|---|---|---|
| `BW_AMPLITUDE_CEILING_DEFAULT_PCT` | **100 %** | Hard maximum effective amplitude after all scaling; reported in `INFO` |
| `BW_HIGH_AMP_LIMIT_PCT` / `BW_HIGH_AMP_MAX_MS` | **50 % / 5000 ms** | Requested/effective pre-limiter amplitude **above 50 %** may run continuously for at most 5 s per motor; at 5 s the effective output is capped to **≤ 50 %** |
| `BW_PEAK_AMP_LIMIT_PCT` / `BW_PEAK_AMP_MAX_MS` | **75 % / 2500 ms** | Requested/effective pre-limiter amplitude **above 75 %** may run continuously for at most 2.5 s per motor; at 2.5 s the effective output is capped to **≤ 75 %**, then the > 50 % rule caps it to **≤ 50 %** at 5 s total above 50 % |
| `BW_LIMIT_RAMP_MS` | **20 ms** | De-click gain ramp; the cap pre-ramps so it is at/below the allowed cap by the deadline with bounded sample-to-sample changes |

- **Per-motor and pre-limiter.** Limits are independent per motor 1/2/3 and track the instantaneous
  glided requested/effective pre-limiter amplitude **after** master amplitude scaling, mute/off,
  pattern envelope/mix scaling and the ceiling, before the limiter's own clamp, so the limiter can
  never reset its own timer and a timer reset cannot open the cap ahead of the amplitude ramp. Live control, firmware patterns, sequences and boot autoplay all pass through the same
  limiter. Stored target values and `Status.motors[]` reported parameters are unchanged; only the
  effective output is limited.
- **Continuous timer reset rules.** Dropping to **≤ 50 %** resets both timers; dropping to **≤ 75 %**
  resets the > 75 % timer while the > 50 % continuous run continues. A motor that is off, silent,
  muted/stopped or unfitted resets its timers. Timers restart fresh after a reset.
- **No bypass.** Hard mute, master scaling, amplitude ceiling, minimum 20 ms ramps and live/sequence/
  pattern preemption remain in force; the limiter only lowers effective output. The 20 ms de-click
  ramp preserves the no-click/no-step invariant (I1) at both deadlines.
- **Margin rationale.** At 20 % continuous the 5-minute 65 Hz run and 20 Hz run showed the motor
  essentially at ambient and the amp/ESP32 at normal safe temperatures (≤ 29 °C amp, ≤ 37 °C ESP32).
  At 50 % the 120 s DMM change (+0.4 Ω, ≈ +20 °C estimate with lag caveat) and the owner-reported
  300 s run with no failure/brownout/harshness support allowing a 5-minute continuous ceiling of
  50 % with margin for short-term drive; 50 % is the validated continuous ceiling, not 75 % or 100 %.
  The 75 % / 2.5 s and 100 % / 2.5 s (then 75 %) rules are deliberately short supervised-burst
  allowances; > 50 % is auto-limited to ≤ 50 % after 5 s, so unattended/long patterns cannot sustain
  above 50 %. Treat 100 % as a short supervised burst capability only.
- **Frequency and ramp recommendations (protocol limits unchanged).** Valid drive range is
  **20–1000 Hz** (0 Hz = silence/off; never DC or < 20 Hz); the **tactile UI band is 20–250 Hz**.
  Minimum ramp/glide is **20 ms**, default **50 ms**; first power-on/bring-up uses a conservative
  start (e.g. ≤ 10 %) and ≥ 100 ms ramp where practical (section 4.7).
- **Duty / long-run guidance.** Continuous ≤ 50 % is the validated long-run regime (5-minute
  evidence above; 20 % demonstrated at both 65 Hz and 20 Hz with large margin). > 50 % auto-limits
  to 50 % after 5 s; > 75 % auto-limits to 75 % after 2.5 s and 50 % at 5 s; 100 % only short
  supervised bursts. For unattended, sand-pattern, or long runs stay at ≤ 50 %, check motor/amp/board
  warmth periodically, and stop on any failure symptom below.
- **Failure-symptom list — stop immediately (all-stop or remove power) on:** harsh buzz/rattle,
  coil rubbing/scraping, burning smell, smoke, discoloration, uncomfortable/unexpected heat (motor,
  amp or board), USB brownout/port current limit, ESP32 reset/brownout, supply current limit trip, or
  a motor not stopping when commanded/on link loss. Do not retry at higher amplitude; find and fix
  the cause and record the observation. Never rewire a powered circuit.

### 4.2 Power budget and final PSU rating (default 5 V ≥3 A, brief Q4)

The arithmetic below uses the provisional 639897 reference (1.0 Vrms / 5.7 Ω → 0.175 W) as the
planning baseline; it is **not** a 643235 rating. Owner-measured 643235 Rdc is lower (5.1–5.5 Ω,
§4.1), so at 1.0 Vrms dissipation would be 0.182–0.196 W (+4–12 %), while the same 0.175 W reference
corresponds to 0.945–0.981 Vrms; the ≥3 A supply still retains ≈2.4× margin. Normal bring-up runs at
≤50 % continuous (the H5 validated long-run regime, section 4.1) draws far less. No additional bench measurement is required or gated.

| Item | Arithmetic | Result |
|---|---|---|
| Provisional motor reference (639897) | 1.0 Vrms / 5.7 Ω = 0.175 A rms; 1.0² / 5.7 = 0.175 W | 0.175 W, 0.175 A rms per motor |
| Three motors at reference | 3 × 0.175 W = 0.526 W; 3 × 0.175 A = 0.526 A rms | 0.53 W motor output, 0.53 A rms |
| MAX98357A loss allowance (conservative 85 % efficiency vs 92 % best-case datasheet figure) | 0.526 W / 0.85 = 0.619 W; 0.619 W / 5 V = 0.124 A | ≈0.62 W, ≈0.12 A from 5 V |
| ESP32-S3 + board peak allowance (BLE radio + CPU + board LDO; planning bound, unmeasured on our kit) | 0.5 A × 5 V | 2.5 W, 0.5 A |
| Subtotal (ESP32 peak + three amps at reference) | 0.124 A + 0.500 A; 0.62 W + 2.5 W | ≈0.62 A, ≈3.1 W |
| Transient/start-up/tolerance headroom (100 % of subtotal for in-phase peaks, cable/connector drop and 643235 unit variation) | 0.62 A headroom → 1 × subtotal + 1 × headroom = 2 × 0.62 A | ≈1.25 A total design budget |
| **Final external PSU PS1 (brief Q4)** | 5 V × 3 A = 15 W; 3 A / 1.25 A ≈ 2.4× margin | **5 V ≥3 A** |

- ESP32-S3 peak source: Espressif ESP32-S3 Series datasheet v2.2 Tables 5-7/5-8 (Wi-Fi TX peak
  340 mA, BLE TX peak 335 mA at 3.3 V) and ESP32-S3-WROOM-1 datasheet Tables 6-4/6-5 (355 mA Wi-Fi,
  344 mA BLE). 0.5 A at 5 V is a conservative planning allowance for radio + CPU + board LDO, not a
  measurement on our kit.
- The **final three-motor PSU rating is 5 V ≥3 A** (15 W), barrel/screw-terminal or USB-C input, not
  a laptop USB port (brief Q4). H4's final three-motor budget and the confirmed fuse/connector
  ratings are in section 4.10; this is a planning calculation, not a bench result.
- The amp's class-D switching can draw short transient current spikes above the average; the 470 µF
  bulk capacitor and local decoupling (section 4.4) supply those locally, and the 3 A rating leaves
  margin.

### 4.3 Single-motor bring-up power path (USB bus power; owner bench fact 2026-12-18)

Owner hardware facts for H3 (2026-12-18): the ESP32-S3 board is currently **bare**; the owner has
**no separate bench PSU**; the first single-motor bring-up powers A1 `VIN` from **U1's board `5V`
pin** (USB bus power) with common GND and **one amp and one motor only**. A current-limited bench
supply is optional if one becomes available, not required.

| Path | Source | Load allowed | Rules |
|---|---|---|---|
| **First single-motor bring-up (default owner path)** | USB 5 V bus → U1 USB-C (`UART` or `USB`) → U1 `5V` pin → A1 `VIN` | **One** A1 + **one** M1 only; start at a low amplitude (e.g. ≤10 % for first power-on), short runs; production firmware enforces the H5 continuous limits (>50 %/5 s, >75 %/2.5 s, §4.1) | Use a known-good short USB cable and capable USB port/charger; add the 470 µF bulk + local decoupling; watch for resets/brownouts; never add A2/A3 or use USB bus power for sustained/high-amplitude runs |
| Optional bench supply (if available) | Current-limited 5 V supply to U1 `5V` and A1 `VIN`, common GND | One A1 + one M1 for first bring-up | Set 5.0 V and a conservative current limit; use **one** 5 V source at a time (disconnect USB power/back-feed path); no bench measurement gate |
| **Final three-motor path** | External PS1 5 V ≥3 A to U1 `5V` and A1–A3 `VIN`, common GND (H4 harness, sections 4.8–4.13) | Three amps/motors per H4 | Brief Q4 default; USB bus power is not sized for three amps or high amplitude |

USB power cautions and what **not** to do:

- USB 2.0 ports are typically 500 mA class; BLE radio peaks plus amp transients can sag a weak port
  or long/thin cable. If U1 resets, brownout messages appear, the USB port current-limits, or the
  amp cuts out, **stop** and use a known-good 5 V source (or current-limited bench supply if
  available) rather than raising anything.
- Do **not** run three amps/motors or sustained/high-amplitude drive on USB bus power. Start first
  power-on conservatively (e.g. ≤10 %); the H5 production limiter (section 4.1) is not a substitute
  for a supply sized for the load. Do **not** connect an external 5 V supply to the `5V` pin while a
  USB cable is supplying power (two sources/back-feed); use one 5 V source at a time.
- Do **not** power A1 `VIN` from U1 `3V3` or from a GPIO. Do **not** connect either motor lead to
  ground, `5V`, or `3V3`.
- **Future battery direction (not designed here):** a tracked future issue will cover running the
  amps and ESP32 from a **3.7 V Li-ion battery with BMS** once software/hardware are further along.
  H3 does not design the battery path; do not power this guide's build from a bare Li-ion cell.

### 4.4 Decoupling placement

- Place the **bulk capacitance (e.g. 470 µF low-ESR, polarity marked)** across the 5 V rail and GND
  at the amp `VIN` distribution point — for the single-motor build, right next to A1 `VIN`/`GND`
  where the U1 `5V` lead arrives. Keep its loop to A1 `VIN`/`GND` as short as possible.
- Place **local ceramic decoupling (10 µF + 0.1 µF)** across A1 `VIN`–`GND`, physically as close as
  possible to the amplifier board's `VIN` and `GND` pins, with short leads; repeat per amp at M3.
- Keep the high-current 5 V and ground loop short and separate from the I2S lines; star ground at
  the supply/bulk cap. Check electrolytic/bulk capacitor polarity before power-on.
- Keep filterless class-D motor leads short and twisted, away from the I2S clock lines where
  practical. The voice-coil inductance and plate act as the load; no output LC filter is required
  by the datasheet.
- For the three-motor harness, place the single 470 µF bulk capacitor at the 5 V distribution
  point (star with PS1/U1/amp returns) and repeat the 10 µF + 0.1 µF local decoupling at each of
  A1–A3, directly at each board's `VIN`/`GND` pins (sections 4.8–4.9).

### 4.5 Logic levels, BTL output rule and assumed straps

- **Logic levels.** BCLK, LRC and DIN are 3.3 V outputs from U1 and connect directly to the
  MAX98357A digital inputs. **No ESP32-driven amp input exceeds 3.3 V**; never connect a 5 V signal
  or the `5V` rail to BCLK/LRC/DIN. `SD` and `GAIN` are static strap pins, not ESP32 GPIO-driven
  inputs: `SD` is tied directly to A1 `VIN` (5 V), the datasheet direct-high `SD_MODE = VDD`
  condition; `GAIN` is tied to GND (or VIN/float on A2/A3 later) per datasheet Table 7. Do not
  drive `SD` from a 3.3 V GPIO through a resistor without revisiting the Table 5/7 resistor
  calculations.
- **BTL speaker connection rule.** Each MAX98357A output is differential bridge-tied load (BTL).
  Connect the motor's two leads **only** between that board's `+` and `−` speaker terminals —
  never either lead to ground, `5V`, `3V3`, or the other board's output. Assign a polarity
  convention (e.g. red = `+`) and keep it identical for M1–M3; if a motor is wired reversed, note
  it so software can compensate with a 180° phase offset. Keep the pair short/twisted.
- **Assumed generic-module straps (H2 closed decision record).** The AliExpress MAX98357A
  breakouts' on-board `SD`/`GAIN` resistors are unverified and assumed to follow datasheet Table 7 /
  AN6643 Table 2. No board inspection, trace cutting or resistor measurement is a gate. **F4
  (issue #15)** runs the empirical channel-isolation test; if A1 selects the wrong channel, follow
  the step-by-step wrong-channel fallback in section 3 (re-check Table 7 straps; alternate
  `RLARGE` band GAIN GND/float/VDD → channels 5/6/7 only with matching `tdm8_16` slot-mask/mapping
  change; otherwise fall back to ADR 0001's two-bus standard-I2S plan).
- **No DC, no audio input.** These amps are digital-input only; there is no analog path. Firmware
  must never output DC and frequency starts at 20 Hz; soft start/stop and glides are mandatory
  (AGENTS.md safety rules).

### 4.6 Single-motor wiring table (U1 + USB/5 V supply + A1 + M1 + decoupling)

**Board scope:** this table is for the **WeAct ESP32-S3** board (I2S GPIO4/5/6; U1 `5V` pin as
the USB single-motor path). For the **ESP32-H2 SuperMini** single-motor wiring and bench power
options, see [`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md) §3.

This is the complete single-motor wiring for **A1 (motor 1) only**. **The single-motor wiring is
identical to the TDM-ready wiring** — `SD` tied directly to `VIN`, A1 `GAIN` to `GND` — so **no
rewire is required at M3**; A2/A3, their GAIN straps and the shared bus are added later (H4/F4) and
only the firmware backend changes to `tdm8_16`. Coil DCR is measured at 5.1–5.5 Ω and H5 recorded
single-motor thermal screening in section 4.1: start first power-on conservatively (e.g. **≤10 %**),
and production firmware enforces the per-motor continuous limits (>50 %/5 s, >75 %/2.5 s).

| Net / connection | From (U1 / supply) | To (A1 / M1 / decoupling) | Notes / voltage |
|---|---|---|---|
| I2S bit clock | U1 left header pin 4 (`4`, GPIO4) | A1 `BCLK` | 3.3 V CMOS; direct |
| I2S word select | U1 left header pin 5 (`5`, GPIO5) | A1 `LRC` (WS/LRCLK) | 3.3 V CMOS; direct |
| I2S serial data | U1 left header pin 6 (`6`, GPIO6) | A1 `DIN` | 3.3 V CMOS; U1 → amp; never 5 V |
| 5 V rail | U1 left header pin 21 (`5V`, net `+5V`) from USB VBUS, **or** external PS1 +5 V (one source at a time) | A1 `VIN`; bulk capacitor `+`; local 10 µF/0.1 µF positive side | 5 V rail (slightly below 5 V on USB through board diode) within MAX98357A 2.5–5.5 V; never `3V3` |
| Common ground | U1 `GND` (left pin 22, or right pins 1/21/22); USB/PS1 negative | A1 `GND`; bulk capacitor `−`; local decoupling ground; M1 is **not** grounded | Star at supply/bulk cap; keep high-current loop short |
| `SD` strap | A1 `VIN` node (same 5 V rail) | A1 `SD` directly (no resistor) | Static `SD_MODE = VDD`; not an ESP32 GPIO; assumed generic-module strap, F4 verifies |
| `GAIN` strap | A1 `GND` (0 Ω) | A1 `GAIN` | Selects TDM channel 0 / std 2-slot left; assumed generic-module strap; wrong-channel fallback §3 |
| BTL speaker `+` | A1 `+` speaker terminal | M1 lead marked `+` (e.g. red) | Differential; never ground or 5 V |
| BTL speaker `−` | A1 `−` speaker terminal | M1 other lead (marked `−`) | Differential; never ground or 5 V; keep pair short/twisted |
| Bulk decoupling | 5 V rail / GND at A1 | 470 µF low-ESR capacitor across A1 `VIN`–`GND` | Polarity marked; placed at distribution point |
| Local decoupling | 5 V rail / GND at A1 | 10 µF + 0.1 µF ceramic across A1 `VIN`–`GND` | Placed immediately at A1 `VIN`/`GND` pins |
| USB supply/flashing (not to amp signals) | Host USB port / 5 V USB adapter → U1 USB-C `UART` (CH343) or `USB` (native USB) | U1 board `+5V` rail via board OR-ing diode | Supplies board and, via U1 `5V` pin, A1 `VIN`; one USB cable/source only |
| Unused U1 pins | U1 `3V3` (left pins 1–2), `RST`/CHIP_PU (left pin 3), other GPIOs | Not connected to A1/M1 | Leave `3V3` unconnected to amp; no amp input driven >3.3 V |

No amp logic input exceeds 3.3 V: BCLK/LRC/DIN are 3.3 V from U1, and `SD`/`GAIN` are static
straps tied to A1 `VIN`/GND per datasheet Table 7 (not GPIO signals). No motor lead is grounded;
the motor connects only between A1 `+` and `−`.

### 4.7 Power-on and single-motor bring-up checklist (H3)

This checklist is for **single-motor F1/H5 bring-up only** (one A1 + one M1, USB or optional bench
supply). For the three-motor bus used by F4/M3, use the bus pre-power inspection checklist in
section 4.13 instead.

Pre-power visual checks (no multimeter resistance measurements required):

1. **Confirm the setup is bare and single-motor.** U1 is not carrying other wiring; only one amp
   (A1) and one motor (M1) are connected; A2/A3 are absent. Check every wire against the pin table
   in section 2.2/2.3 and the wiring table in section 4.6; confirm BCLK→pin 4, LRC→pin 5, DIN→pin 6,
   `5V`→A1 `VIN`, GND→A1 `GND`, A1 `SD`→A1 `VIN`, A1 `GAIN`→GND.
2. **Check for shorts and polarity visually.** No stray strands or solder bridges between 5 V and
   GND, and no bridge between A1 `+` and `−`; bulk capacitor polarity correct; motor leads labelled
   `+`/`−` matching A1 `+`/`−`; neither motor lead touches GND, 5 V, 3V3 or the opposite speaker
   terminal. Confirm no amp logic wire is connected to 5 V and A1 is not powered from `3V3`. A
   physical silkscreen check is optional.
3. **Confirm the power path and limit.** USB single-motor path: known-good short USB cable and
   capable USB port/charger into one U1 USB-C port, U1 `5V` pin feeding A1 `VIN`, common GND. If a
   current-limited bench supply is used, set **5.0 V** and a conservative current limit and isolate
   the USB power path (never two 5 V sources at once). Do not connect three amps on USB power.
4. **Configure the bring-up firmware before power.** Use the `std_bringup` profile on GPIO4/5/6,
   a conservative first-power-on amplitude (e.g. **≤10 % of full scale**), frequency in the
   20–1000 Hz range (e.g. 60–65 Hz), a comfortably long fade/ramp (e.g. ≥100 ms; protocol minimum is
   20 ms), and output silent at boot/stop. Keep external hands clear of moving parts during first
   power. Production firmware enforces the H5 continuous limits (section 4.1) regardless of UI.

First power and low-amplitude run:

5. **Power U1 with the firmware silent.** Watch the ESP32 boot/log (or LED) and note whether the
   USB port limits current or U1 resets/browns out. Abort if U1 resets repeatedly, the supply
   current jumps or trips, anything smells hot/burning, or any component heats unexpectedly.
6. **Verify silence at boot and on stop.** No motor motion, no click/pop at boot, and A1 should
   remain cool. If there is immediate motion or a click, power down and re-check firmware/wiring.
7. **Start the lowest-amplitude sine (e.g. ≤10 %) briefly.** Confirm M1 vibrates gently and smoothly;
   check start/stop is faded with no sharp click. If there is no response, power down and check
   A1 `GAIN`=GND, A1 `SD`=`VIN`, the three I2S wires, and that firmware outputs the left slot
   (section 3).
8. **Observe and note expected behaviour.** Motor responds at the configured frequency; changing
   to a second frequency value changes the felt pitch; only M1 moves; U1 remains stable with no
   supply brownout or resets. Record any harsh buzz/rattle/coil rubbing as a fault, not normal
   operation.
9. **Temperature check after short runs.** After a short run (e.g. 30–60 s) power down and check
   motor, A1 and U1 by touch for unusual warmth; compare with ambient. Stop if the motor or amp is
   uncomfortably hot to touch or temperatures keep rising; allow cooling before another run. Keep
   first-power-on runs conservative (≤10 % start); for longer runs follow the H5 duty guidance in
   section 4.1 (continuous ≤50 %, >50 %/>75 % auto-limited by firmware; 100 % only short supervised
   bursts).
10. **Abort conditions.** Immediately disconnect power (USB/supply) for any of: smoke, burning
    smell, discoloration, uncomfortably hot motor/amp/board, U1 repeated reset/brownout, USB port
    shutting down or supply current limit tripping, harsh rattle/buzz/coil rubbing, motor not
    stopping when commanded or on link loss, or any suspected short/reversed wiring. Do not retry
    at higher amplitude; find and fix the cause, and record the failed observation.
11. **Power down before any change.** Never rewire a powered circuit; unplug USB/remove supply and
    let the bulk capacitor discharge before moving a wire or motor. Re-run the visual checks if
    wiring changes.
12. **Record the result.** For the first single-motor bring-up (F1, #12), record the build commit,
    wiring used (USB single-motor path or optional bench supply), instrument/supply, observations
    (motor response at two distinct frequencies, faded start/stop, <= 10 % amplitude), the captured
    serial boot log, temperature checks, abort/fix notes and date in the issue comment, and attach
    any useful photos under `docs/media/F1/` (redact identifying details). No logic-analyzer or
    oscilloscope is available; scope captures are not required for F1 and must not be fabricated.
    H5 temperature runs are recorded in `docs/05-hardware.md` and `docs/media/H5/` with the same
    fields. Record any breakout-board difference noticed during assembly in the issue comment and
    section 3.

### 4.8 Three-motor TDM bus wiring table (H4)

**Board scope:** this three-motor TDM wiring table, harness plan, BOM, power budget and pre-power
checklist (§4.8–§4.13) are for the **WeAct ESP32-S3 Core N16R8** (`BW_BOARD=s3`, I2S GPIO4/5/6,
U1 powered from the PS1 `5V` distribution). For the **ESP32-H2 SuperMini** (`BW_BOARD=h2`, I2S
GPIO10/11/12, H2 board powered separately via USB-C or B+/B− battery with common ground to the
PS1 amp rail), see [`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md) §4–§6 for the pin
taps, wiring table and H2 checklist; the harness/power principles below still apply.

This table is the complete net-by-net build reference for the three-motor TDM rig: U1 (WeAct
ESP32-S3 Core N16R8), A1–A3 (MAX98357A breakouts), M1–M3 (FOSTER 643235 actuators), PS1 (external
5 V supply) and the decoupling/fuse. The single-motor path in section 4.6 is the same A1 wiring;
M3 adds A2/A3, the shared I2S bus, the external PS1 rail and the distribution point. No breakout
board inspection, rework or measurement is required: the generic-module `SD`/`GAIN` straps are
assumed per section 3, and F4 (issue #15) verifies channel isolation on hardware.

| Net | From | To | Notes / rating |
|---|---|---|---|
| `PS1_5V` | PS1 `+5 V` output | Fuse F1 input | External 5 V ≥3 A only (not a laptop USB port); 22 AWG red; one 5 V source at a time |
| `5V` (fused distribution rail) | Fuse F1 output (distribution node) | Bulk capacitor `+`; U1 left header pin 21 (`5V`, net `+5V`); A1 `VIN`; A2 `VIN`; A3 `VIN`; positive sides of all three local 10 µF + 0.1 µF pairs | 22 AWG red, star at distribution point; MAX98357A supply 2.5–5.5 V; never connect `3V3` here |
| `GND` | PS1 `−` output (via the distribution/bulk-cap GND star) | Bulk capacitor `−`; U1 `GND` (left header pin 22, or right pins 1/21/22); A1 `GND`; A2 `GND`; A3 `GND`; negative sides of all local 10 µF + 0.1 µF pairs; optional TP_GND | 22 AWG black; common ground star at distribution/bulk cap; keep high-current loop short; motor leads are not grounded |
| `BCLK` | U1 left header pin 4 (`4`, GPIO4) | A1 `BCLK`; A2 `BCLK`; A3 `BCLK`; optional TP_BCLK | 3.3 V CMOS shared bus; 24 AWG white; all three boards in parallel |
| `LRC` / `WS` | U1 left header pin 5 (`5`, GPIO5) | A1 `LRC` (WS/LRCLK); A2 `LRC`; A3 `LRC`; optional TP_LRC | 3.3 V CMOS shared bus; 24 AWG yellow; all three boards in parallel |
| `DIN` | U1 left header pin 6 (`6`, GPIO6) | A1 `DIN`; A2 `DIN`; A3 `DIN`; optional TP_DIN | 3.3 V CMOS shared bus, U1 → amps only; 24 AWG blue; never 5 V |
| `SD_A1` | A1 `VIN` node (same 5 V rail) | A1 `SD` directly (no resistor) | Static `SD_MODE = VDD`; not an ESP32 GPIO; assumed generic-module strap, F4 verifies |
| `SD_A2` | A2 `VIN` node | A2 `SD` directly (no resistor) | Same; assumed generic-module strap, F4 verifies |
| `SD_A3` | A3 `VIN` node | A3 `SD` directly (no resistor) | Same; assumed generic-module strap, F4 verifies |
| `GAIN_A1` | A1 `GND` | A1 `GAIN` | 0 Ω to GND; TDM channel 0 / motor 1; assumed, F4 verifies; fallback section 3 |
| `GAIN_A2` | A2 `VIN` node | A2 `GAIN` | 0 Ω to VIN/VDD; TDM channel 1 / motor 2; assumed, F4 verifies; fallback section 3 |
| `GAIN_A3` | — (no connection) | A3 `GAIN` floating | Insulate the pin/lead so it touches nothing; TDM channel 2 / motor 3; assumed, F4 verifies; fallback section 3 |
| `M1+` | A1 `+` speaker terminal | M1 `+` lead (red) | Differential BTL; never ground, 5 V or 3V3 |
| `M1−` | A1 `−` speaker terminal | M1 `−` lead (black) | Differential BTL; twisted with `M1+`; never ground |
| `M2+` | A2 `+` speaker terminal | M2 `+` lead (red) | Differential BTL; never ground, 5 V or 3V3 |
| `M2−` | A2 `−` speaker terminal | M2 `−` lead (black) | Differential BTL; twisted with `M2+`; never ground |
| `M3+` | A3 `+` speaker terminal | M3 `+` lead (red) | Differential BTL; never ground, 5 V or 3V3 |
| `M3−` | A3 `−` speaker terminal | M3 `−` lead (black) | Differential BTL; twisted with `M3+`; never ground |
| Bulk decoupling | `5V` / `GND` at distribution point | 470 µF low-ESR electrolytic across `5V`–`GND` | Marked polarity; placed at the distribution node/star point |
| Local decoupling A1 | A1 `VIN` / `GND` at the board | 10 µF + 0.1 µF ceramic across A1 `VIN`–`GND` | Physically as close as possible to A1 pins with short leads |
| Local decoupling A2 | A2 `VIN` / `GND` at the board | 10 µF + 0.1 µF ceramic across A2 `VIN`–`GND` | Physically as close as possible to A2 pins with short leads |
| Local decoupling A3 | A3 `VIN` / `GND` at the board | 10 µF + 0.1 µF ceramic across A3 `VIN`–`GND` | Physically as close as possible to A3 pins with short leads |
| Optional test points | Shared `BCLK`, `LRC`, `DIN`, `GND` nodes | TP_BCLK, TP_LRC, TP_DIN, TP_GND | Short tap stubs to a 4-pin 2.54 mm header or wire loops; not in series; optional, no analyzer or meter gate |
| Unused U1 pins | U1 `3V3` (left pins 1–2), `RST` (left pin 3), other GPIOs | Not connected to A1–A3/M1–M3 | No amp logic input may exceed 3.3 V; `SD`/`GAIN` are static straps, never GPIO-driven |
| USB/flashing (not a three-motor supply) | Host USB-C → U1 `UART` or `USB` port | U1 board USB VBUS only | Do not connect USB and PS1 at once; for USB flashing on the built harness disconnect PS1 and isolate the A1–A3 `5V` branches at the distribution block so USB cannot feed three amps |

The strap table above is identical to section 3: A1 `SD`→`VIN`, `GAIN`→`GND` (channel 0); A2
`SD`→`VIN`, `GAIN`→`VIN` with 0 Ω (channel 1); A3 `SD`→`VIN`, `GAIN` floating (channel 2). These
are assumed generic-module straps; F4 (#15) performs the empirical channel-isolation test. If a
board selects the wrong channel, follow section 3's fallback order: re-check Table 7 wiring and
timing; only as a firmware-assisted workaround for the alternate `RLARGE` SD band, use the
Table 7 mapping GAIN GND/float/VDD → channels 5/6/7 with the matching `tdm8_16` slot-mask/
motor-mapping change (not a like-for-like 0/1/2 remap); otherwise fall back to ADR 0001's two-bus
standard-I2S plan. Coil DCR is measured at 5.1–5.5 Ω; resonance/rated power are unverified and H5
thermal screening is single-motor only (section 4.1). Start first power-on at a low amplitude (e.g.
**≤10 %**) and rely on the per-motor H5 firmware limiter for continuous protection (section 4.1).

### 4.9 Harness plan (H4)

**Wire colours and labels.** Use stranded wire throughout. Keep a single colour convention and
label every cable at both ends so the build can be checked visually against section 4.8:

| Harness | Wire colour / gauge | Labels / polarity | Approx. length |
|---|---|---|---|
| 5 V power | Red, 22 AWG | `5V` / branch labels at distribution (`U1-5V`, `A1-VIN`, `A2-VIN`, `A3-VIN`) | PS1 pigtail ~150 mm; distribution→U1 ~150 mm; each amp branch ~150–250 mm |
| Power ground | Black, 22 AWG | `GND` at both ends | Same runs as 5 V power (~150–250 mm each) |
| I2S bus | White (BCLK), yellow (LRC), blue (DIN), 24 AWG; black 24 AWG signal return in the same bundle | `BCLK`, `LRC`, `DIN`, `GND` at U1 and each amp tap | U1→bus junction ~150 mm; bus trunk across A1–A3 ~250–300 mm; each amp tap ~50–80 mm |
| Motor pairs | Red (`+`) and black (`−`), 24 AWG, twisted pair | `M1`/`M2`/`M3` plus `+`/`−` at both motor and amp ends | ~200–250 mm per motor pair, cut to fit the 120° plate layout with a small service loop |
| Straps | Short insulated wire or 0 Ω link, heat-shrunk | `A1 SD-VIN`, `A1 GAIN-GND`, `A2 SD-VIN`, `A2 GAIN-VIN`, `A3 SD-VIN`; A3 `GAIN` left insulated/floating | As short as practical at each board |
| Optional test points | 4× 2.54 mm male header pins or wire loops | `TP_BCLK`, `TP_LRC`, `TP_DIN`, `TP_GND` | Short stubs near the bus junction |

**Polarity convention.** Red is motor `+` and connects to the amplifier's BTL `+` terminal; black
is motor `−` and connects to the amplifier's BTL `−` terminal. Use the same convention on M1, M2
and M3. Never connect either motor lead to ground, `5V`, `3V3`, or another amplifier's output. If a
motor has to be wired reversed for mechanical/lead-length reasons, mark and record it so software
can apply a 180° phase offset and keep phase-offset commands meaningful (section 3).

**Motor pairs.** Twist each red/black motor pair along its whole length (roughly 1–2 twists per cm)
to keep the pair close together, and keep the runs short and away from the I2S clock/data lines and
the 5 V trunk where practical. The plate/voice-coil load needs no output LC filter; do not add one
or ground either conductor.

**Connectors and strain relief.** Use 2.54 mm female header sockets for the U1 tap (left pins
4/5/6 and 21/22) and for each amplifier breakout header; use a small protoboard/screw-terminal
distribution block (rated ≥3 A) for the 5 V/GND star point, with a 2-way screw terminal for the PS1
input and a 2 A time-lag fuse in an inline holder on the PS1 `+5 V` lead before the distribution
node. Terminate each motor pair in a keyed 2-pin JST-XH connector pair (rated 3 A) at the amplifier
end, with the motor leads soldered/crimped to a short 24 AWG pigtail; label both sides `+`/`−`.
Secure the power trunk at the distribution block, anchor each motor cable near the motor and near
the amplifier, and add a cable tie/heat-shrink strain relief within ~20–30 mm of every connector
and solder joint. Leave a small service loop at the plate and at U1 so no wire tension reaches a
pin, header, crimp or solder joint.

**Optional logic-analyzer test points.** If convenient, bring out a 4-pin 2.54 mm header or four
wire loops on the shared bus: `TP_BCLK`, `TP_LRC`, `TP_DIN` and `TP_GND` (signal return). Tap them
as short stubs (not in series) so they do not load or detune the bus. They are optional: no logic
analyzer, oscilloscope or multimeter is required on the owner's bench, and continuity/resistance
checks are not a build gate.

### 4.10 Final three-motor power budget and ratings (H4)

The arithmetic uses the provisional FOSTER 639897 reference (1.0 Vrms / 5.7 Ω → 0.175 W,
0.175 A rms per motor; **not** a 643235 rating) exactly as in section 4.2, extended to show both
typical (three motors at reference) and peak planning cases. The owner-measured 643235 Rdc range is
5.1–5.5 Ω across 3 motors (§4.1): at 1.0 Vrms that is 0.182–0.196 W (+4–12 % vs 0.175 W), and the
same 0.175 W reference needs 0.945–0.981 Vrms. This 1.0 Vrms / 0.175 W figure is a provisional
planning reference only; the production thermal protection is the H5 empirical ceiling/limiter in
section 4.1.

| Step | Arithmetic | Result |
|---|---|---|
| Per-motor provisional reference (639897) | 1.0 Vrms / 5.7 Ω = 0.1754 A rms ≈ 0.175 A rms; 1.0² / 5.7 = 0.1754 W ≈ 0.175 W | 0.175 W, 0.175 A rms per motor |
| Three motors at reference (typical drive) | 3 × 0.1754 W = 0.526 W; 3 × 0.1754 A = 0.526 A rms on the motor side | 0.53 W, 0.53 A rms |
| Amp input at conservative 85 % efficiency | 0.526 W / 0.85 = 0.619 W; 0.619 W / 5 V = 0.124 A | 0.62 W, 0.12 A from the 5 V rail |
| ESP32-S3 + board typical planning allowance (BLE connected/idle; unmeasured) | 0.15 A × 5 V | 0.75 W, 0.15 A |
| **Typical total at reference** | 0.124 A + 0.15 A; 0.62 W + 0.75 W | **≈0.27 A, ≈1.4 W** |
| ESP32-S3 + board peak planning allowance (radio TX + CPU + board LDO; unmeasured on this kit) | 0.50 A × 5 V | 2.5 W, 0.50 A |
| Peak subtotal (ESP32 peak + three amps at reference) | 0.124 A + 0.500 A; 0.62 W + 2.5 W | ≈0.62 A, ≈3.1 W |
| Transient/start-up/tolerance headroom (100 % of subtotal for in-phase peaks, cable/connector drop and 643235 unit variation) | 2 × 0.624 A; 2 × 3.12 W | **≈1.25 A, ≈6.2 W design budget** |
| **Selected PS1 (brief Q4)** | 5 V × 3 A = 15 W; 3 A / 1.25 A ≈ 2.4× margin over design budget | **5 V ≥3 A (15 W)** |

The class-D amps can draw short switching-current spikes above the average; the 470 µF bulk
capacitor and local 10 µF + 0.1 µF decoupling supply those locally, and the 3 A supply plus the
headroom above cover the planning peak.

| Item | Selected rating | Confirmation against budget |
|---|---|---|
| PS1 supply | 5 V DC ≥3 A (≥15 W), barrel/screw-terminal or USB-C output, not a laptop USB port; matching connector/cable rated ≥3 A | 3 A ≥ 1.25 A design budget (≈2.4×); 15 W ≥ 6.2 W |
| Fuse F1 (series with PS1 `+5 V`) | 2 A time-lag (slow-blow), e.g. 5×20 mm, voltage rating ≥5 V DC (standard 250 V part is fine); holder rated ≥2 A | 2 A > 1.25 A design budget (≈1.6×) and below the 3 A supply limit; time-lag tolerates the 470 µF charge inrush; all downstream wire/connectors rated ≥2 A |
| 5 V/GND power wire | 22 AWG stranded, conservatively rated ≥3 A chassis / used under the 2 A fuse | Fuse-limited to 2 A; U1 branch ≤0.5 A peak; each amp branch ≈0.04 A average at reference |
| Distribution terminals | Screw terminals rated ≥3 A; 470 µF bulk cap ≥10 V, polarity marked | ≥2 A fuse rating and ≥3 A supply rating |
| Motor connectors | 2-pin JST-XH, rated 3 A | 0.175 A rms reference per motor |
| Motor pair wire | 24 AWG stranded pair, conservatively rated ≥2 A | 0.175 A rms reference per motor |
| Signal/amp headers | 2.54 mm headers, ~3 A per contact standard; signal currents negligible, U1 `5V` branch carries ≤0.5 A peak | ≥0.5 A U1 branch; I2S lines are 3.3 V logic only |
| Local decoupling | 10 µF + 0.1 µF per amp, voltage rating ≥10 V | Across 5 V rail within MAX98357A 2.5–5.5 V range |

**Motor limits in the three-motor build.** Coil DCR is measured at 5.1–5.5 Ω across 3 motors (2-wire
DMM, 2026-12-18; lead offset not zeroed; 4th motor and insulation unmeasured); resonance/frequency
response and rated power are unverified, and H5 thermal screening (section 4.1) is single A1/M1
only, so three-motor combined heating is not yet bench-verified. The reference above is a different
part (639897, 5.7 Ω; ≈5–12 % delta), not a FOSTER 643235 rating. Start the harness at a low
amplitude (e.g. **≤10 %** for first power-on), with soft start/stop and glides; production firmware
applies the H5 per-motor continuous limits (>50 %/5 s → ≤50 %, >75 %/2.5 s → ≤75 %) from one limits
header (section 4.1).

### 4.11 BOM additions for the three-motor harness (H4)

These are the additions on top of the existing kit (U1, A1–A3, M1–M3 in section 1). PS1 is listed
here so the final supply/connector selection is explicit.

| Item | Specification | Qty | Use / notes |
|---|---|---|---|
| PS1 external supply | 5 V DC ≥3 A (15 W), barrel/screw-terminal or USB-C input; not a laptop USB port; matching connector/cable rated ≥3 A | 1 | Final three-motor supply; one source at a time with USB |
| Fuse F1 + holder | 2 A time-lag (slow-blow) fuse, voltage rating ≥5 V DC; inline holder rated ≥2 A | 1 fuse + 1 holder | In series with PS1 `+5 V` before the distribution node |
| Bulk capacitor | 470 µF low-ESR electrolytic, ≥10 V, polarity marked | 1 | Across 5 V/GND at distribution point |
| Local decoupling capacitor | 10 µF ceramic, ≥10 V, X5R/X7R | 3 | One per A1–A3, close to `VIN`/`GND` pins |
| Local decoupling capacitor | 0.1 µF ceramic, ≥10 V | 3 | One per A1–A3, close to `VIN`/`GND` pins |
| 5 V/GND power wire | 22 AWG stranded; red (5 V) and black (GND) | 1.5 m each | PS1 pigtail, distribution→U1, three amp branches |
| I2S bus wire | 24 AWG stranded: white (BCLK), yellow (LRC), blue (DIN), black (GND return) | 1 m each | Shared bus from U1 to A1–A3 with taps |
| Motor pair wire | 24 AWG stranded: red (`+`) and black (`−`), twisted | 1 m each | Three twisted motor pairs (~200–250 mm each) |
| U1 header/interface | 2.54 mm female header strip (1×40 breakaway, or 1×3 + 1×2 housings) plus contacts | 1 set | Mates with U1 left pins 4/5/6 and 21/22 |
| Amplifier header sockets | 2.54 mm female header sockets, 1×8 breakaway cut to each board's pin count | 3 | Mate with A1–A3 headers (or solder direct with strain relief) |
| Distribution block | Protoboard/perfboard ~3×5 cm with screw terminals rated ≥3 A: 1×2 PS1 input + 1×6 5 V/GND branches | 1 set | Star point for PS1, U1, A1–A3, bulk cap and fuse |
| PS1 input connector | Matching barrel jack (e.g. 5.5×2.1 mm) or screw-terminal adapter rated ≥3 A; or USB-C plug/cable rated 5 V/3 A | 1 | Match the chosen PS1; barrel/screw-terminal preferred |
| Motor connectors | 2-pin JST-XH connector pair (board header + plug with crimp contacts), rated 3 A | 3 pairs | One per motor at A1–A3 / M1–M3, keyed and labelled `+`/`−` |
| Optional test points | 2.54 mm male header pins or wire loops | 4 | TP_BCLK, TP_LRC, TP_DIN, TP_GND |
| Labels / heat-shrink / ties | Wire markers or flag labels, 2–6 mm heat-shrink tubing, small cable ties and adhesive mounts/P-clips | 1 assorted pack each | `M1`/`M2`/`M3` and `+`/`−` labels, strain relief, harness anchoring |

### 4.12 Assembly order (H4)

Work unpowered (PS1 disconnected, no USB cable) and check each step against section 4.8 before
moving on:

1. **Lay out and inspect the kit.** Identify and label U1, A1–A3, M1–M3 and PS1; confirm the 22 AWG
   power wire, 24 AWG signal/motor wire, 470 µF bulk capacitor, 3 × (10 µF + 0.1 µF), 2 A fuse +
   holder, headers, motor connectors and distribution block are on hand. Keep the spare amp/motor
   aside.
2. **Build the power distribution point.** Mount the 470 µF bulk capacitor across the distribution
   `5V`/`GND` terminals (check `+`/`−`), fit the 2-way PS1 input terminal, the inline 2 A fuse on
   the PS1 `+5 V` lead, and the 5 V/GND branch terminals for U1 and A1–A3. Keep the loop short.
3. **Prepare the U1 interface.** Fit the 2.54 mm female headers on U1 left pins 4 (BCLK), 5 (LRC),
   6 (DIN), 21 (`5V`) and 22 (`GND`). Do not connect `3V3` or `RST` to the amps. Fit optional test
   point pins if using them.
4. **Prepare A1–A3.** Solder/attach header pins if needed; place the 10 µF + 0.1 µF local decoupling
   across each amp's `VIN`/`GND` as close to the pins as possible; label each board A1/A2/A3. Wire
   `SD` directly to `VIN` on all three boards. Strap `GAIN`: A1→GND, A2→VIN (0 Ω), A3 left floating
   and insulated.
5. **Build the motor pairs.** Twist each red/black M1/M2/M3 pair; attach the 2-pin JST-XH connector
   at the amp end and label both ends `M1`/`M2`/`M3` and `+`/`−`. Keep red = `+` and black = `−` on
   all three.
6. **Build the shared I2S bus.** Route white BCLK, yellow LRC, blue DIN and a black GND return from
   U1 to A1–A3, with short taps to each board. Keep the bus away from the 5 V trunk and motor pairs
   where practical; add the optional test points as short stubs.
7. **Route and strain-relieve.** Anchor the power trunk at the distribution block, anchor each motor
   cable near the motor and near the amp, and secure every cable with ties/heat-shrink within
   ~20–30 mm of connectors. Leave service loops; no wire tension on pins, crimps or solder joints.
8. **Connect power and loads, still unpowered.** Connect PS1 (through the fuse) to the distribution
   block, distribution `5V`/`GND` to U1 pin 21/pin 22, and the A1–A3 `VIN`/`GND` branches. Connect
   A1–A3 to the I2S bus and M1→A1, M2→A2, M3→A3. Do not plug in USB and PS1 together.
9. **Run the pre-power inspection checklist (section 4.13).** Do not apply power until every
   visual check passes. An optional continuity check is not a gate.

### 4.13 Three-motor pre-power inspection checklist (M3 build gate; H4)

This checklist is the build gate for the three-motor harness and the M3 tests. It is a **visual
inspection against section 4.8**; no multimeter measurement is required, and an optional continuity
check is not a gate. Work with PS1 disconnected, no USB cable attached, and the bulk capacitor
discharged (power down before touching any wire).

1. **Unpowered and counted.** PS1 and USB are disconnected. U1, A1–A3, M1–M3 and PS1 are present
   and labelled; the 470 µF bulk cap and three 10 µF + 0.1 µF local pairs are fitted; the 2 A
   time-lag fuse is fitted in its holder on the PS1 `+5 V` lead.
2. **Shared I2S lines.** U1 left pin 4 (GPIO4) goes to `BCLK` on **all** A1, A2 and A3; pin 5
   (GPIO5) goes to `LRC` on all three; pin 6 (GPIO6) goes to `DIN` on all three. Confirm there is
   no bridge/cross-connection between BCLK, LRC and DIN, no I2S wire touches `5V` or GND, and no amp
   logic input is wired to `5V`. Check U1 `3V3` and `RST` are not connected to the amps.
3. **5 V rail and decoupling.** PS1 `+5 V` goes through the fuse to the distribution `5V` node,
   then to U1 left pin 21 (`5V`) and A1/A2/A3 `VIN`. Confirm no branch goes to U1 `3V3`; the 470 µF
   bulk cap and all three 10 µF + 0.1 µF pairs are across `5V`/`GND` with correct polarity and
   close to their boards. Visually check terminals, solder joints and wire strands for a short
   between `5V` and `GND` or between adjacent pins.
4. **Common ground.** PS1 `−`, distribution `GND`, bulk cap `−`, U1 `GND` (left pin 22 or right
   pins 1/21/22), all A1–A3 `GND` pins and the local decoupling grounds meet at the distribution/
   bulk-cap star. No motor lead is connected to ground.
5. **Straps (assumed generic-module table, section 3).** On every board `SD` is tied directly to
   that board's `VIN` with no resistor and no GPIO connection. `GAIN` is A1→`GND`, A2→`VIN` (0 Ω),
   A3 floating and insulated. Confirm the straps are not reversed or swapped between boards; F4
   (#15) verifies the resulting channels empirically.
6. **Motor outputs (BTL rule).** A1 `+`/`−` goes only to M1 `+`/`−`; A2 to M2; A3 to M3. Red/`+`
   goes to `+`, black/`−` goes to `−` on all three, pairs are twisted, and no motor lead touches
   ground, `5V`, `3V3` or another amp's output. No bridge between an amp's `+` and `−`.
7. **Harness and strain relief.** All connectors are fully seated/keyed; `M1`/`M2`/`M3` and `+`/`−`
   labels are present at both ends; cable ties/heat-shrink anchor the power trunk and motor cables
   with no tension on pins, crimps or solder joints; optional test points (if fitted) are short
   stubs on BCLK/LRC/DIN/GND only.
8. **One 5 V source and firmware settings.** PS1 is a 5 V ≥3 A supply (not a laptop USB port); USB
   is disconnected while PS1 is connected. Before applying power, firmware is configured for
   `tdm8_16` (or F4's channel-isolation build) with output silent at boot, a conservative initial
   amplitude (e.g. **≤10 % of full scale** for first power-on), frequency 20–1000 Hz, and a
   ≥100 ms ramp (e.g. 250 ms). Coil DCR is measured at 5.1–5.5 Ω; thermal screening is single-motor
   H5 data (section 4.1) and production firmware enforces the per-motor continuous limits.
9. **Power-on gate and first observation.** Apply PS1 only after steps 1–8 pass. Abort immediately
   for smoke, burning smell, discolouration, unexpected heat, supply current limiting/voltage sag,
   U1 resets/brownout, or a motor moving with no command (same abort conditions as section 4.7
   step 10). Confirm silence at boot, then run each motor briefly at a low amplitude (e.g. ≤10 %)
   and a low frequency (e.g. 60–65 Hz) and verify only the selected motor moves; check motor/amp/U1 warmth
   after a short run and power down before any rewiring.
10. **Record the result.** For F4/M3 record the build commit, wiring/harness used (PS1 path, strap
    positions), instrument/supply, observations (per-motor response, channel isolation, silence,
    temperatures), abort/fix notes and date in the issue comment and `docs/media/F4/` (or the
    relevant issue media directory). No multimeter, continuity or logic-analyzer result is required
    or invented.

## 5. Mechanical interface (planned; ME1/ME2)

- Motors sit on a circle under the plate, **120° apart**, with a consistent vibration axis and
  polarity (plan assumption Q2: axis normal to the plate; revisit after ME1's spike). Each motor is
  rigidly coupled to the plate (clamp, bracket or adhesive chosen in ME1/ME2) so vibration reaches
  the plate rather than the frame.
- Motor leads are labelled M1/M2/M3 with polarity marked; the harness plan is in sections 4.8–4.12 (H4).
- Plate material, thickness, size and media (salt/sand) start as described in the brief's open
  questions and are refined by the spike (ME1) and catalogue experiments (ME3).

## 6. Where the numbers live

| Data | Owner | Location / status |
|---|---|---|
| Motor DCR, dimensions, polarity, thermal | Coil DCR measured 5.1–5.5 Ω across 3 motors (2-wire DMM, 2026-12-18; lead offset not zeroed; 4th motor and insulation unmeasured); dimensions, polarity, mass, resonance and rated power unverified (H1 closed as not-planned decision record); H5 thermal screening single A1/M1 2026-12-19 | Section 4.1 of this file (measured Rdc and P/V comparison vs 639897; provisional 1.0 Vrms / 0.175 W reference, ≈5–12 % delta; H5 measured table/caveats; production ceiling 100 % + continuous limiter >50 %/5 s, >75 %/2.5 s); polarity convention applied at wiring (section 3) |
| Breakout revision & strap verification | Assumed generic modules (H2 closed as not-planned decision record) | This file section 3 (assumed Table 7 straps, wrong-channel fallback); F4 empirical channel-isolation table in docs/media/F4/ |
| Pin map | H3 | Section 2 of this file (WeAct vendor schematic/pin docs + esptool-identified module; silkscreen check optional, not a gate) |
| ESP32-H2 SuperMini board guide | Issue #93 | [`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md) (board overview, header pinout, H2 single/three-motor wiring, build/flash/console, battery/power cautions; H2 hardware validation pending) |
| Power path, budget & bring-up checklist | H3 | Section 4.2–4.7 of this file (USB single-motor bring-up path; final external 5 V ≥3 A; checklist with abort/recording steps; no bench measurement gate) |
| Three-motor TDM bus wiring, harness, BOM, power budget & pre-power checklist | H4 | Sections 4.8–4.13 of this file (net table, harness plan, final power budget/ratings, BOM additions, assembly order, M3 pre-power checklist; no bench measurement gate) |
| Drive ceilings (amplitude %, freq limits, duty) | H5 | This file section 4.1 (measured table/caveats 2026-12-19, production ceiling 100 %, continuous limits 50 %/5 s and 75 %/2.5 s, 20 ms de-click ramp, 20–1000 Hz valid / 20–250 Hz tactile UI, min ramp 20 ms default 50 ms) + `firmware/components/synth/include/safety_limits.h` |
| Preset NVS namespace, partition and budget | F7 (#18) | `firmware/partitions.csv` (256 KiB `nvs` at `0x310000`), namespace `bw_presets` (`slot00`..`slot15`, `autoplay`), budget in `docs/02-architecture.md` §3.6 |
| TDM frame scope captures & channel isolation | F4 (#15) | Pending bench: docs/media/F4/README.md + issue comment |
| Plate feasibility & pattern catalogue | ME1, ME3 | docs/07-plate-feasibility.md (ME1), docs/08-pattern-catalogue.md (ME3) |
